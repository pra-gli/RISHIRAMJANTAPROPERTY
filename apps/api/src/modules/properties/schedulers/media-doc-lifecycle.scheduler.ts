import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { LegalHoldService } from '../services/legal-hold.service.js';
import { ObjectDeletionService } from '../services/object-deletion.service.js';
import { PropertyUploadMediaService } from '../services/property-upload-media.service.js';

export const MEDIA_DOC_WORKER_INTERVAL_NAME = 'stage34-media-doc-lifecycle';

@Injectable()
export class MediaDocLifecycleSchedulerService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(MediaDocLifecycleSchedulerService.name);
  private readonly intervalMs: number;
  private readonly enabled: boolean;
  private isTickRunning = false;
  private tickCount = 0;

  constructor(
    @Inject(LegalHoldService)
    private readonly legalHoldService: LegalHoldService,
    @Inject(ObjectDeletionService)
    private readonly objectDeletionService: ObjectDeletionService,
    @Inject(PropertyUploadMediaService)
    private readonly uploadMediaService: PropertyUploadMediaService,
    @Inject(ConfigService) configService: ConfigService,
    @Inject(SchedulerRegistry)
    private readonly schedulerRegistry: SchedulerRegistry,
  ) {
    this.intervalMs =
      configService.get<number>('mediaDocs.workerIntervalMs') ?? 30_000;
    this.enabled =
      configService.get<boolean>('mediaDocs.schedulerEnabled') ?? true;
  }

  onModuleInit(): void {
    if (!this.enabled) {
      this.logger.log(
        `${MEDIA_DOC_WORKER_INTERVAL_NAME} disabled (MEDIA_DOC_SCHEDULER_ENABLED=false).`,
      );
      return;
    }

    const interval = setInterval(() => {
      void this.handleScheduledTick();
    }, this.intervalMs);

    this.schedulerRegistry.addInterval(
      MEDIA_DOC_WORKER_INTERVAL_NAME,
      interval,
    );
    this.logger.log(
      `Registered ${MEDIA_DOC_WORKER_INTERVAL_NAME} worker every ${this.intervalMs}ms`,
    );
  }

  onModuleDestroy(): void {
    if (
      this.schedulerRegistry.doesExist(
        'interval',
        MEDIA_DOC_WORKER_INTERVAL_NAME,
      )
    ) {
      this.schedulerRegistry.deleteInterval(MEDIA_DOC_WORKER_INTERVAL_NAME);
    }
  }

  async handleScheduledTick(): Promise<void> {
    if (!this.enabled || this.isTickRunning) {
      return;
    }

    this.isTickRunning = true;
    try {
      this.tickCount += 1;
      await this.uploadMediaService.processQueuedUploadSessions(8);
      await this.objectDeletionService.reapExpiredUploadSessions(20);
      await this.legalHoldService.syncPendingHoldCoverages(20);
      await this.objectDeletionService.processPendingDeletionJobs(10);

      // Periodic bounded reconciliation sweep every 10th tick
      if (this.tickCount % 10 === 0) {
        await this.objectDeletionService.reconcileStagingBucketOrphans();
        await this.objectDeletionService.runExclusiveReconciliation(null);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Stage 3.4 lifecycle worker tick failed: ${msg}`);
    } finally {
      this.isTickRunning = false;
    }
  }
}
