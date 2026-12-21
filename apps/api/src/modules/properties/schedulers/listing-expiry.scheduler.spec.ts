import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { SchedulerRegistry } from '@nestjs/schedule';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PropertyExpiryService } from '../services/property-expiry.service.js';
import {
  LISTING_EXPIRY_INTERVAL_NAME,
  ListingExpirySchedulerService,
} from './listing-expiry.scheduler.js';

function createSchedulerHarness(options?: {
  readonly enabled?: boolean;
  readonly intervalMs?: number;
}) {
  const intervals = new Map<string, ReturnType<typeof setInterval>>();

  const addIntervalMock = vi.fn(
    (name: string, interval: ReturnType<typeof setInterval>) => {
      intervals.set(name, interval);
    },
  );
  const doesExistMock = vi.fn((type: string, name: string) =>
    type === 'interval' ? intervals.has(name) : false,
  );
  const deleteIntervalMock = vi.fn((name: string) => {
    const handle = intervals.get(name);
    if (handle) {
      clearInterval(handle);
      intervals.delete(name);
    }
  });

  const schedulerRegistry = {
    addInterval: addIntervalMock,
    doesExist: doesExistMock,
    deleteInterval: deleteIntervalMock,
  } as unknown as SchedulerRegistry;

  const configService = {
    get: vi.fn((key: string) => {
      if (key === 'properties.listingExpirySweepIntervalMs') {
        return options?.intervalMs ?? 30_000;
      }
      if (key === 'properties.listingExpirySchedulerEnabled') {
        return options?.enabled ?? true;
      }
      return undefined;
    }),
  } as unknown as ConfigService;

  const expireStaleListingsMock = vi.fn(() =>
    Promise.resolve({
      expiredCount: 1,
      reminder7dQueuedCount: 2,
      reminder14dQueuedCount: 3,
      skippedLockedCount: 0,
      skippedIneligibleCount: 0,
    }),
  );

  const propertyExpiryService = {
    expireStaleListings: expireStaleListingsMock,
  } as unknown as PropertyExpiryService;

  const scheduler = new ListingExpirySchedulerService(
    propertyExpiryService,
    configService,
    schedulerRegistry,
  );

  return {
    scheduler,
    addIntervalMock,
    deleteIntervalMock,
    expireStaleListingsMock,
    intervals,
  };
}

describe('ListingExpirySchedulerService (Stage 3.3.4 unit)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('registers interval on init when enabled and cleans up on module destroy', () => {
    const { scheduler, addIntervalMock, deleteIntervalMock, intervals } =
      createSchedulerHarness({
        enabled: true,
        intervalMs: 45_000,
      });

    scheduler.onModuleInit();
    expect(addIntervalMock).toHaveBeenCalledWith(
      LISTING_EXPIRY_INTERVAL_NAME,
      expect.any(Object),
    );
    expect(intervals.has(LISTING_EXPIRY_INTERVAL_NAME)).toBe(true);

    scheduler.onModuleDestroy();
    expect(deleteIntervalMock).toHaveBeenCalledWith(
      LISTING_EXPIRY_INTERVAL_NAME,
    );
    expect(intervals.has(LISTING_EXPIRY_INTERVAL_NAME)).toBe(false);
  });

  it('does not register interval when disabled via configuration', () => {
    const { scheduler, addIntervalMock, deleteIntervalMock, intervals } =
      createSchedulerHarness({
        enabled: false,
      });

    scheduler.onModuleInit();
    expect(addIntervalMock).not.toHaveBeenCalled();
    expect(intervals.size).toBe(0);

    scheduler.onModuleDestroy();
    expect(deleteIntervalMock).not.toHaveBeenCalled();
  });

  it('prevents overlapping sweeps and handles sweep failures gracefully without leaking lock', async () => {
    const errSpy = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    let resolveFirst!: () => void;
    const firstSweepGate = new Promise<void>((resolve) => {
      resolveFirst = resolve;
    });

    const { scheduler, expireStaleListingsMock } = createSchedulerHarness({
      enabled: false,
    });

    expireStaleListingsMock
      .mockImplementationOnce(async () => {
        await firstSweepGate;
        return {
          expiredCount: 1,
          reminder7dQueuedCount: 0,
          reminder14dQueuedCount: 0,
          skippedLockedCount: 0,
          skippedIneligibleCount: 0,
        };
      })
      .mockRejectedValueOnce(new Error('Simulated DB connectivity loss'))
      .mockResolvedValueOnce({
        expiredCount: 0,
        reminder7dQueuedCount: 1,
        reminder14dQueuedCount: 0,
        skippedLockedCount: 0,
        skippedIneligibleCount: 0,
      });

    const run1 = scheduler.handleScheduledSweep();
    const run2 = scheduler.handleScheduledSweep();
    expect(expireStaleListingsMock).toHaveBeenCalledTimes(1);

    resolveFirst();
    await Promise.all([run1, run2]);

    await scheduler.handleScheduledSweep();
    expect(errSpy).toHaveBeenCalledWith(
      expect.stringContaining('Simulated DB connectivity loss'),
    );

    // Next sweep after failure runs normally (isSweeping released in finally)
    await scheduler.handleScheduledSweep();
    expect(expireStaleListingsMock).toHaveBeenCalledTimes(3);
  });
});
