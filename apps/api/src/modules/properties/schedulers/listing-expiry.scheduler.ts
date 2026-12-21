import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { PropertyExpiryService } from '../services/property-expiry.service.js';

export const LISTING_EXPIRY_INTERVAL_NAME = 'expire-stale-listings';

@Injectable()
export class ListingExpirySchedulerService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(ListingExpirySchedulerService.name);
  private readonly intervalMs: number;
  private readonly enabled: boolean;
  private isSweeping = false;

  constructor(
    @Inject(PropertyExpiryService)
    private readonly propertyExpiryService: PropertyExpiryService,
    @Inject(ConfigService) configService: ConfigService,
    @Inject(SchedulerRegistry)
    private readonly schedulerRegistry: SchedulerRegistry,
  ) {
    this.intervalMs =
      configService.get<number>('properties.listingExpirySweepIntervalMs') ??
      60_000;
    this.enabled =
      configService.get<boolean>('properties.listingExpirySchedulerEnabled') ??
      true;
  }

  onModuleInit(): void {
    if (!this.enabled) {
      return;
    }

    const interval = setInterval(() => {
      void this.handleScheduledSweep();
    }, this.intervalMs);

    this.schedulerRegistry.addInterval(LISTING_EXPIRY_INTERVAL_NAME, interval);
    this.logger.log(
      `Registered ${LISTING_EXPIRY_INTERVAL_NAME} scheduler every ${this.intervalMs}ms`,
    );
  }

  onModuleDestroy(): void {
    if (
      this.schedulerRegistry.doesExist('interval', LISTING_EXPIRY_INTERVAL_NAME)
    ) {
      this.schedulerRegistry.deleteInterval(LISTING_EXPIRY_INTERVAL_NAME);
    }
  }

  async handleScheduledSweep(): Promise<void> {
    if (this.isSweeping) {
      return;
    }

    this.isSweeping = true;
    try {
      const result = await this.propertyExpiryService.expireStaleListings();
      if (
        result.expiredCount > 0 ||
        result.reminder7dQueuedCount > 0 ||
        result.reminder14dQueuedCount > 0
      ) {
        this.logger.log(
          `Listing expiry sweep completed: expired=${result.expiredCount}, reminders7d=${result.reminder7dQueuedCount}, reminders14d=${result.reminder14dQueuedCount}.`,
        );
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Listing expiry sweep failed: ${msg}`);
    } finally {
      this.isSweeping = false;
    }
  }
}
