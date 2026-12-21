import { BadRequestException, Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../../database/prisma/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  AccountStatus,
  OutboxEventStatus,
  PropertyOutboxEventType,
  PublicationStatus,
  TransactionStatus,
} from '../../../generated/prisma/enums.js';
import {
  buildExpiryOutboxIdempotencyKey,
  computeRetryBackoffDelayMs,
  NotificationOutboxService,
} from './notification-outbox.service.js';

const PROP_ID = '00000000-0000-4000-8000-000000000101';
const USER_ID = '00000000-0000-4000-8000-000000000201';
const OUTBOX_ID = '00000000-0000-4000-8000-000000000301';
const CLAIM_TOKEN = '00000000-0000-4000-8000-000000000401';

describe('NotificationOutboxService (Stage 3.3.4 unit)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds deterministic cycle-isolated idempotency keys and validates cycle >= 1', () => {
    expect(
      buildExpiryOutboxIdempotencyKey({
        propertyId: PROP_ID,
        expiryCycleSeq: 1,
        eventType: PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_14D,
      }),
    ).toBe(`property:${PROP_ID}:cycle:1:reminder:14d`);

    expect(
      buildExpiryOutboxIdempotencyKey({
        propertyId: PROP_ID,
        expiryCycleSeq: 2,
        eventType: PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_7D,
      }),
    ).toBe(`property:${PROP_ID}:cycle:2:reminder:7d`);

    expect(
      buildExpiryOutboxIdempotencyKey({
        propertyId: PROP_ID,
        expiryCycleSeq: 3,
        eventType: PropertyOutboxEventType.LISTING_EXPIRED,
      }),
    ).toBe(`property:${PROP_ID}:cycle:3:expired`);

    expect(() =>
      buildExpiryOutboxIdempotencyKey({
        propertyId: PROP_ID,
        expiryCycleSeq: 0,
        eventType: PropertyOutboxEventType.LISTING_EXPIRED,
      }),
    ).toThrow(BadRequestException);
  });

  it('handles idempotent ON CONFLICT DO NOTHING enqueue and cycle-scoped PENDING cancellation', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ id: OUTBOX_ID }])
      .mockResolvedValueOnce([]);
    const updateMany = vi.fn().mockResolvedValue({ count: 2 });

    const tx = {
      $queryRaw: queryRaw,
      notificationOutbox: { updateMany },
    } as unknown as Prisma.TransactionClient;

    const service = new NotificationOutboxService({} as PrismaService);

    const first = await service.enqueueEventInTx(tx, {
      idempotencyKey: `property:${PROP_ID}:cycle:1:reminder:14d`,
      propertyId: PROP_ID,
      recipientUserId: USER_ID,
      eventType: PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_14D,
      expiryCycleSeq: 1,
      payloadJson: { propertyId: PROP_ID },
      now: new Date('2026-12-20T10:00:00.000Z'),
    });
    expect(first).toEqual({ inserted: true, id: OUTBOX_ID });

    const duplicate = await service.enqueueEventInTx(tx, {
      idempotencyKey: `property:${PROP_ID}:cycle:1:reminder:14d`,
      propertyId: PROP_ID,
      recipientUserId: USER_ID,
      eventType: PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_14D,
      expiryCycleSeq: 1,
      payloadJson: { propertyId: PROP_ID },
      now: new Date('2026-12-20T10:00:00.000Z'),
    });
    expect(duplicate).toEqual({ inserted: false, id: null });

    const cancelledCount = await service.cancelPendingForCycleInTx(tx, {
      propertyId: PROP_ID,
      expiryCycleSeq: 1,
      cancelledReason: 'LISTING_EXPIRED',
      now: new Date('2026-12-20T11:00:00.000Z'),
    });
    expect(cancelledCount).toBe(2);
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        propertyId: PROP_ID,
        expiryCycleSeq: 1,
        status: OutboxEventStatus.PENDING,
      },
      data: {
        status: OutboxEventStatus.CANCELLED,
        cancelledAt: new Date('2026-12-20T11:00:00.000Z'),
        cancelledReason: 'LISTING_EXPIRED',
      },
    });
  });

  it('aborts cleanly and logs structured warning when a stale processingToken loses ownership', async () => {
    const warnSpy = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([]),
    } as unknown as PrismaService;

    const service = new NotificationOutboxService(prisma);

    const cancelRes = await service.cancelClaimedPreDispatch({
      outboxId: OUTBOX_ID,
      processingToken: CLAIM_TOKEN,
      reason: 'PRE_DISPATCH_ELIGIBILITY_FAILED',
    });
    expect(cancelRes).toEqual({ finalized: false });

    const failRes = await service.recordAttemptFailure({
      outboxId: OUTBOX_ID,
      processingToken: CLAIM_TOKEN,
      errorMessage: 'Timeout',
    });
    expect(failRes).toEqual({ finalized: false });

    const deliveredRes = await service.confirmProviderDelivered({
      outboxId: OUTBOX_ID,
      processingToken: CLAIM_TOKEN,
      providerMessageId: 'ext-msg-123',
    });
    expect(deliveredRes).toEqual({ finalized: false });
    expect(warnSpy).toHaveBeenCalledTimes(3);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('OUTBOX_STALE_FINALIZATION_ABORTED'),
    );

    // Rejects fake DELIVERED completion without non-empty external providerMessageId
    await expect(
      service.confirmProviderDelivered({
        outboxId: OUTBOX_ID,
        processingToken: CLAIM_TOKEN,
        providerMessageId: '   ',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('evaluates pre-dispatch property and user account eligibility accurately and bounds exponential backoff', async () => {
    expect(computeRetryBackoffDelayMs({ attemptCount: 1 })).toBe(30_000);
    expect(computeRetryBackoffDelayMs({ attemptCount: 2 })).toBe(60_000);
    expect(computeRetryBackoffDelayMs({ attemptCount: 10 })).toBe(3_600_000);

    const now = new Date('2026-12-20T12:00:00.000Z');
    const prisma = {
      property: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({
            id: PROP_ID,
            ownerUserId: USER_ID,
            publicationStatus: PublicationStatus.PUBLISHED,
            transactionStatus: TransactionStatus.AVAILABLE,
            expiryCycleSeq: 1,
            deletedAt: null,
          })
          .mockResolvedValueOnce({
            id: PROP_ID,
            ownerUserId: USER_ID,
            publicationStatus: PublicationStatus.PUBLISHED,
            transactionStatus: TransactionStatus.IN_NEGOTIATION,
            expiryCycleSeq: 1,
            deletedAt: null,
          }),
      },
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: USER_ID,
          status: AccountStatus.ACTIVE,
          deletedAt: null,
          lockedUntil: null,
        }),
      },
    } as unknown as PrismaService;

    const service = new NotificationOutboxService(prisma);

    const ok = await service.checkPreDispatchEligibility({
      propertyId: PROP_ID,
      recipientUserId: USER_ID,
      eventType: PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_7D,
      expiryCycleSeq: 1,
      now,
    });
    expect(ok).toEqual({ eligible: true, reason: null });

    const blockedDeal = await service.checkPreDispatchEligibility({
      propertyId: PROP_ID,
      recipientUserId: USER_ID,
      eventType: PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_7D,
      expiryCycleSeq: 1,
      now,
    });
    expect(blockedDeal).toEqual({
      eligible: false,
      reason: 'PRE_DISPATCH_ELIGIBILITY_FAILED',
    });
  });
});
