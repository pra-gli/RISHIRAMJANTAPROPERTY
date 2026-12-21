import { RequestTimeoutException } from '@nestjs/common';

export class AsyncSemaphore {
  private active = 0;
  private peak = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly maxConcurrency: number) {
    if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
      throw new Error(
        `AsyncSemaphore maxConcurrency must be >= 1, got ${maxConcurrency}`,
      );
    }
  }

  get activeCount(): number {
    return this.active;
  }

  get peakActive(): number {
    return this.peak;
  }

  get waitingCount(): number {
    return this.queue.length;
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    throwIfAborted(signal);

    if (this.active < this.maxConcurrency) {
      this.active += 1;
      if (this.active > this.peak) {
        this.peak = this.active;
      }
      return () => this.release();
    }

    return new Promise<() => void>((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) {
          return;
        }
        settled = true;
        const idx = this.queue.indexOf(grant);
        if (idx >= 0) {
          this.queue.splice(idx, 1);
        }
        reject(toAbortError(signal?.reason, 'Worker semaphore wait aborted.'));
      };

      const grant = () => {
        if (settled) {
          return;
        }
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        this.active += 1;
        if (this.active > this.peak) {
          this.peak = this.active;
        }
        resolve(() => this.release());
      };

      signal?.addEventListener('abort', onAbort, { once: true });
      this.queue.push(grant);
    });
  }

  async runExclusive<T>(
    fn: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const release = await this.acquire(signal);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) {
      next();
    }
  }
}

export async function runWithTimeoutAndAbort<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  label: string,
  parentSignal?: AbortSignal,
): Promise<T> {
  throwIfAborted(parentSignal);
  const controller = new AbortController();

  const onParentAbort = () => {
    controller.abort(parentSignal?.reason);
  };
  parentSignal?.addEventListener('abort', onParentAbort, { once: true });

  let abortReject: ((reason?: unknown) => void) | undefined;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    abortReject = reject;
  });

  const onAbortReject = () => {
    abortReject?.(toAbortError(controller.signal.reason, `${label} aborted.`));
  };
  controller.signal.addEventListener('abort', onAbortReject, { once: true });

  const timer = setTimeout(() => {
    controller.abort(
      new RequestTimeoutException(
        `${label} exceeded timeout (${timeoutMs}ms).`,
      ),
    );
  }, timeoutMs);

  try {
    return await Promise.race([fn(controller.signal), abortPromise]);
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener('abort', onParentAbort);
    controller.signal.removeEventListener('abort', onAbortReject);
  }
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw toAbortError(signal.reason, 'Processing aborted.');
  }
}

function toAbortError(reason: unknown, fallbackMessage: string): Error {
  if (reason instanceof Error) {
    return reason;
  }
  return new RequestTimeoutException(fallbackMessage);
}
