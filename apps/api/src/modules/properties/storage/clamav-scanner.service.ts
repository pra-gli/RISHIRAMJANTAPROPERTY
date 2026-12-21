import net from 'node:net';
import {
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface MalwareScanResult {
  readonly status: 'CLEAN' | 'INFECTED';
  readonly signature: string | null;
  readonly rawResponse: string;
}

export const CLAMAV_SCANNER_PORT = Symbol('CLAMAV_SCANNER_PORT');

@Injectable()
export class ClamAvScannerService {
  private readonly host: string;
  private readonly port: number;
  private readonly timeoutMs: number;
  private readonly required: boolean;

  constructor(@Inject(ConfigService) configService: ConfigService) {
    this.host = configService.get<string>('clamav.host') || '127.0.0.1';
    this.port = configService.get<number>('clamav.port') ?? 3310;
    this.timeoutMs = configService.get<number>('clamav.timeoutMs') ?? 15_000;
    this.required = configService.get<boolean>('clamav.required') ?? true;
  }

  async ping(): Promise<boolean> {
    const response = await this.sendRawCommand(Buffer.from('zPING\0'));
    return response.replace(/\0/g, '').trim() === 'PONG';
  }

  async scanBuffer(buffer: Buffer): Promise<MalwareScanResult> {
    if (!this.required) {
      throw new ServiceUnavailableException(
        'Malware scanner cannot be bypassed when scanning is invoked.',
      );
    }

    const response = await this.streamScan(buffer);
    const cleaned = response.replace(/\0/g, '').trim();

    if (cleaned === 'stream: OK') {
      return {
        status: 'CLEAN',
        signature: null,
        rawResponse: cleaned,
      };
    }

    const foundMatch = /^stream:\s+(.+)\s+FOUND$/i.exec(cleaned);
    if (foundMatch) {
      return {
        status: 'INFECTED',
        signature: foundMatch[1]?.trim() || 'MALWARE',
        rawResponse: cleaned,
      };
    }

    throw new ServiceUnavailableException(
      `Unexpected malware scanner response: ${cleaned || 'EMPTY'}`,
    );
  }

  private sendRawCommand(payload: Buffer): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = new net.Socket();
      const chunks: Buffer[] = [];
      let settled = false;

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        reject(
          new ServiceUnavailableException(
            `ClamAV unreachable (${this.host}:${this.port}): ${err.message}`,
          ),
        );
      };

      socket.setTimeout(this.timeoutMs);
      socket.on('timeout', () => fail(new Error('Scan timeout')));
      socket.on('error', fail);
      socket.on('data', (d) => chunks.push(d));
      socket.on('end', () => {
        if (settled) return;
        settled = true;
        resolve(Buffer.concat(chunks).toString('utf8'));
      });

      socket.connect(this.port, this.host, () => {
        socket.write(payload);
      });
    });
  }

  private streamScan(buffer: Buffer): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = new net.Socket();
      const chunks: Buffer[] = [];
      let settled = false;

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        reject(
          new ServiceUnavailableException(`ClamAV scan failed: ${err.message}`),
        );
      };

      socket.setTimeout(this.timeoutMs);
      socket.on('timeout', () => fail(new Error('INSTREAM timeout')));
      socket.on('error', fail);
      socket.on('data', (d) => chunks.push(d));
      socket.on('end', () => {
        if (settled) return;
        settled = true;
        resolve(Buffer.concat(chunks).toString('utf8'));
      });

      socket.connect(this.port, this.host, () => {
        socket.write(Buffer.from('zINSTREAM\0'));
        const chunkSize = 64 * 1024;
        for (let offset = 0; offset < buffer.byteLength; offset += chunkSize) {
          const slice = buffer.subarray(
            offset,
            Math.min(offset + chunkSize, buffer.byteLength),
          );
          const header = Buffer.allocUnsafe(4);
          header.writeUInt32BE(slice.byteLength, 0);
          socket.write(header);
          socket.write(slice);
        }
        const eofHeader = Buffer.alloc(4, 0);
        socket.write(eofHeader);
      });
    });
  }
}
