import { RequestTimeoutException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { SchedulerRegistry } from '@nestjs/schedule';
import { PDFDocument, rgb } from 'pdf-lib';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../../database/prisma/prisma.service.js';
import { PropertyMediaType } from '../../../generated/prisma/enums.js';
import type { AuditService } from '../../audit/audit.service.js';
import type { AuthorizationService } from '../../authorization/authorization.service.js';
import { PropertyAccessPolicy } from '../policies/property-access.policy.js';
import { PropertyLifecyclePolicy } from '../policies/property-lifecycle.policy.js';
import { MediaDocLifecycleSchedulerService } from '../schedulers/media-doc-lifecycle.scheduler.js';
import type { LegalHoldService } from '../services/legal-hold.service.js';
import type { ObjectDeletionService } from '../services/object-deletion.service.js';
import { PropertyUploadMediaService } from '../services/property-upload-media.service.js';
import type { ClamAvScannerService } from '../storage/clamav-scanner.service.js';
import type { ObjectStoragePort } from '../storage/object-storage.port.js';
import { AsyncSemaphore } from './bounded-worker.util.js';
import { DocumentProcessorService } from './document-processor.service.js';
import { MediaProcessorService } from './media-processor.service.js';
import { Stage34RetentionPolicyService } from './retention-policy.js';

function createConfig(overrides: Record<string, unknown>): ConfigService {
  return {
    get: (key: string) => overrides[key],
  } as unknown as ConfigService;
}

describe('Stage 3.4 Bounded In-Process Worker Protections (Unit)', () => {
  it('enforces PDF_CDR_CONCURRENCY=1 serialization under concurrent PDF processing calls', async () => {
    let activeScans = 0;
    let peakScans = 0;
    const scanner = {
      scanBuffer: vi.fn(async () => {
        activeScans += 1;
        peakScans = Math.max(peakScans, activeScans);
        await new Promise((r) => setTimeout(r, 40));
        activeScans -= 1;
        return { status: 'CLEAN' as const };
      }),
    } as unknown as ClamAvScannerService;

    const cfg = createConfig({
      'mediaDocs.pdfCdrConcurrency': 1,
      'mediaDocs.pdfCdrTimeoutMs': 15_000,
      'mediaDocs.pdfCdrMaxPageRenderMs': 5_000,
      'mediaDocs.pdfCdrMaxTotalRenderPixels': 20_000_000,
    });

    const mediaProc = new MediaProcessorService(scanner, cfg);
    const docProc = new DocumentProcessorService(scanner, mediaProc, cfg);

    const doc = await PDFDocument.create();
    doc.addPage([200, 120]).drawRectangle({
      x: 10,
      y: 10,
      width: 50,
      height: 50,
      color: rgb(0.1, 0.2, 0.7),
    });
    const pdfBuf = Buffer.from(await doc.save());

    const results = await Promise.all([
      docProc.processDocumentBuffer({ rawBytes: pdfBuf }),
      docProc.processDocumentBuffer({ rawBytes: pdfBuf }),
      docProc.processDocumentBuffer({ rawBytes: pdfBuf }),
    ]);

    expect(results).toHaveLength(3);
    expect(docProc.peakConcurrentPdfJobs).toBe(1);
    expect(peakScans).toBe(1);
  }, 20_000);

  it('aborts PDF and media processing cleanly on configured timeout', async () => {
    const slowScanner = {
      scanBuffer: vi.fn(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve({ status: 'CLEAN' as const }), 1_500),
          ),
      ),
    } as unknown as ClamAvScannerService;

    const cfg = createConfig({
      'mediaDocs.mediaProcessingTimeoutMs': 150,
      'mediaDocs.pdfCdrTimeoutMs': 150,
      'mediaDocs.pdfCdrConcurrency': 1,
    });

    const mediaProc = new MediaProcessorService(slowScanner, cfg);
    const docProc = new DocumentProcessorService(slowScanner, mediaProc, cfg);

    const doc = await PDFDocument.create();
    doc.addPage([120, 120]);
    const pdfBuf = Buffer.from(await doc.save());

    await expect(
      docProc.processDocumentBuffer({ rawBytes: pdfBuf, timeoutMs: 120 }),
    ).rejects.toThrow(RequestTimeoutException);

    // 1x1 PNG header bytes (valid magic header triggers ClamAV timeout before decode)
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    await expect(
      mediaProc.processImageBuffer({
        rawBytes: pngBytes,
        mediaType: PropertyMediaType.IMAGE,
        timeoutMs: 120,
      }),
    ).rejects.toThrow(RequestTimeoutException);
  });

  it('fails stale or crashed upload sessions cleanly at max attempts without creating PROCESSED media', async () => {
    const mediaCreateCalls: unknown[] = [];
    const failedUpdates: Array<{ where: unknown; data: { status?: string } }> =
      [];
    const sessionId = '00000000-0000-4000-8000-000000000901';

    const prismaMock = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn(() =>
            Promise.resolve([{ id: sessionId, attempt_count: 3 }]),
          ),
          uploadSession: {
            update: vi.fn(
              (arg: { where: unknown; data: { status?: string } }) => {
                failedUpdates.push(arg);
                return Promise.resolve(arg);
              },
            ),
          },
          propertyMedia: { create: vi.fn(() => mediaCreateCalls.push(true)) },
        }),
      ),
    } as unknown as PrismaService;

    const cfg = createConfig({
      'mediaDocs.schedulerEnabled': true,
      'mediaDocs.processingConcurrency': 2,
      'mediaDocs.uploadPromotionLeaseMs': 60_000,
      'mediaDocs.uploadPromotionMaxAttempts': 3,
      'mediaDocs.mediaProcessingTimeoutMs': 30_000,
      'mediaDocs.pdfCdrTimeoutMs': 45_000,
    });

    const uploadService = new PropertyUploadMediaService(
      prismaMock,
      cfg,
      { logAction: vi.fn() } as unknown as AuditService,
      {} as AuthorizationService,
      new PropertyAccessPolicy(),
      new PropertyLifecyclePolicy(new PropertyAccessPolicy()),
      {} as ObjectStoragePort,
      {} as MediaProcessorService,
      {} as DocumentProcessorService,
      new Stage34RetentionPolicyService(cfg),
    );

    const sweep = await uploadService.processQueuedUploadSessions(4);
    expect(sweep.claimedCount).toBe(0);
    expect(sweep.failedCount).toBe(1);
    expect(failedUpdates[0]?.data.status).toBe('FAILED');
    expect(mediaCreateCalls).toHaveLength(0);
  });

  it('prevents background interval registration and tick execution when MEDIA_DOC_SCHEDULER_ENABLED=false', async () => {
    const processQueued = vi.fn();
    const reap = vi.fn();
    const syncHolds = vi.fn();
    const delJobs = vi.fn();
    const registryAdd = vi.fn();

    const scheduler = new MediaDocLifecycleSchedulerService(
      { syncPendingHoldCoverages: syncHolds } as unknown as LegalHoldService,
      {
        reapExpiredUploadSessions: reap,
        processPendingDeletionJobs: delJobs,
      } as unknown as ObjectDeletionService,
      {
        processQueuedUploadSessions: processQueued,
      } as unknown as PropertyUploadMediaService,
      createConfig({
        'mediaDocs.workerIntervalMs': 5_000,
        'mediaDocs.schedulerEnabled': false,
      }),
      {
        addInterval: registryAdd,
        doesExist: () => false,
      } as unknown as SchedulerRegistry,
    );

    scheduler.onModuleInit();
    await scheduler.handleScheduledTick();

    expect(registryAdd).not.toHaveBeenCalled();
    expect(processQueued).not.toHaveBeenCalled();
    expect(reap).not.toHaveBeenCalled();
    expect(syncHolds).not.toHaveBeenCalled();
    expect(delJobs).not.toHaveBeenCalled();
  });

  it('caps semaphore wait queue cancellation safely via AbortSignal', async () => {
    const sem = new AsyncSemaphore(1);
    const releaseFirst = await sem.acquire();

    const controller = new AbortController();
    const secondPromise = sem.acquire(controller.signal);
    controller.abort(new Error('Cancelled while waiting'));

    await expect(secondPromise).rejects.toThrow('Cancelled while waiting');
    expect(sem.waitingCount).toBe(0);
    releaseFirst();
    expect(sem.activeCount).toBe(0);
  });
});
