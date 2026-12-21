import { BadRequestException, ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../../database/prisma/prisma.service.js';
import {
  ListingPurpose,
  PropertyOutboxEventType,
  PublicationStatus,
  StatusHistoryActorType,
  TransactionStatus,
} from '../../../generated/prisma/enums.js';
import type { AuditService } from '../../audit/audit.service.js';
import type { NotificationOutboxService } from './notification-outbox.service.js';
import {
  LISTING_EXPIRY_SYSTEM_ACTOR,
  PropertyExpiryService,
} from './property-expiry.service.js';

const OWNER_ID = '00000000-0000-4000-8000-000000000001';
const BRANCH_ID = '00000000-0000-4000-8000-000000000010';
const PROP_ID = '00000000-0000-4000-8000-000000000100';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

interface SimulatedPropertyRow {
  id: string;
  propertyCode: string;
  slug: string;
  title: string;
  purpose: ListingPurpose;
  ownerUserId: string;
  branchId: string;
  publicationStatus: PublicationStatus;
  transactionStatus: TransactionStatus;
  expiresAt: Date | null;
  expiryCycleSeq: number;
  expiryReminder14dQueuedAt: Date | null;
  expiryReminder7dQueuedAt: Date | null;
  isFeatured: boolean;
  featuredRank: number | null;
  featuredUntil: Date | null;
  version: number;
  deletedAt: Date | null;
}

function createHarness(
  initialRow: Partial<SimulatedPropertyRow>,
  options?: {
    readonly skipLocked?: boolean;
    readonly forceVersionConflictCountZero?: boolean;
    readonly failAudit?: boolean;
    readonly now?: Date;
  },
) {
  const now = options?.now ?? new Date('2026-12-20T12:00:00.000Z');
  const state: SimulatedPropertyRow = {
    id: PROP_ID,
    propertyCode: 'RRJP-EXP-1',
    slug: 'rrjp-exp-1',
    title: 'Expiry Test Plot',
    purpose: ListingPurpose.SALE,
    ownerUserId: OWNER_ID,
    branchId: BRANCH_ID,
    publicationStatus: PublicationStatus.PUBLISHED,
    transactionStatus: TransactionStatus.AVAILABLE,
    expiresAt: new Date(now.getTime() - 1000),
    expiryCycleSeq: 1,
    expiryReminder14dQueuedAt: null,
    expiryReminder7dQueuedAt: null,
    isFeatured: true,
    featuredRank: 1,
    featuredUntil: new Date(now.getTime() + 5 * MS_PER_DAY),
    version: 3,
    deletedAt: null,
    ...initialRow,
  };

  const historyRows: Array<Record<string, unknown>> = [];
  const auditLogs: Array<Record<string, unknown>> = [];
  const outboxRows = new Map<string, Record<string, unknown>>();
  const cancelledOutboxCalls: Array<Record<string, unknown>> = [];

  function matchesPropertyWhere(where: Record<string, unknown>): boolean {
    if (where.deletedAt === null && state.deletedAt !== null) return false;
    if (where.publicationStatus) {
      if (
        typeof where.publicationStatus === 'string' &&
        state.publicationStatus !== where.publicationStatus
      ) {
        return false;
      }
      if (
        typeof where.publicationStatus === 'object' &&
        where.publicationStatus !== null &&
        'in' in where.publicationStatus
      ) {
        const allowed = (where.publicationStatus as { in: PublicationStatus[] })
          .in;
        if (!allowed.includes(state.publicationStatus)) return false;
      }
    }
    if (
      where.transactionStatus &&
      state.transactionStatus !== where.transactionStatus
    ) {
      return false;
    }
    if (
      where.expiryReminder7dQueuedAt === null &&
      state.expiryReminder7dQueuedAt !== null
    ) {
      return false;
    }
    if (
      where.expiryReminder14dQueuedAt === null &&
      state.expiryReminder14dQueuedAt !== null
    ) {
      return false;
    }
    if (
      typeof where.expiryCycleSeq === 'object' &&
      where.expiryCycleSeq !== null &&
      'gte' in where.expiryCycleSeq
    ) {
      const gteVal = (where.expiryCycleSeq as { gte: number }).gte;
      if (state.expiryCycleSeq < gteVal) return false;
    }
    if (
      typeof where.expiresAt === 'object' &&
      where.expiresAt !== null &&
      state.expiresAt !== null
    ) {
      const exp = where.expiresAt as {
        lte?: Date;
        gt?: Date;
      };
      if (exp.lte && !(state.expiresAt <= exp.lte)) return false;
      if (exp.gt && !(state.expiresAt > exp.gt)) return false;
    } else if (where.expiresAt && state.expiresAt === null) {
      return false;
    }
    return true;
  }

  const enqueueEventInTx = vi.fn(
    (
      _tx: unknown,
      input: {
        idempotencyKey: string;
        eventType: PropertyOutboxEventType;
        expiryCycleSeq: number;
        payloadJson: Record<string, unknown>;
      },
    ) => {
      if (outboxRows.has(input.idempotencyKey)) {
        return Promise.resolve({ inserted: false, id: null });
      }
      const id = `outbox-${outboxRows.size + 1}`;
      outboxRows.set(input.idempotencyKey, { id, ...input, status: 'PENDING' });
      return Promise.resolve({ inserted: true, id });
    },
  );

  const cancelPendingForCycleInTx = vi.fn(
    (_tx: unknown, params: Record<string, unknown>) => {
      cancelledOutboxCalls.push(params);
      return Promise.resolve(0);
    },
  );

  const outboxService = {
    enqueueEventInTx,
    cancelPendingForCycleInTx,
  } as unknown as NotificationOutboxService;

  const auditService = {
    logAction: vi.fn((entry: Record<string, unknown>) => {
      if (options?.failAudit) {
        return Promise.reject(new Error('Simulated audit rollback'));
      }
      auditLogs.push(entry);
      return Promise.resolve();
    }),
  } as unknown as AuditService;

  function makeTx() {
    return {
      $queryRaw: vi.fn(() =>
        Promise.resolve(options?.skipLocked ? [] : [{ id: state.id }]),
      ),
      property: {
        findUnique: vi.fn(() => Promise.resolve({ ...state })),
        updateMany: vi.fn(
          ({
            where,
            data,
          }: {
            where: Record<string, unknown>;
            data: Record<string, unknown> & { version?: { increment: number } };
          }) => {
            if (options?.forceVersionConflictCountZero) {
              return Promise.resolve({ count: 0 });
            }
            if (
              where.version !== undefined &&
              state.version !== where.version
            ) {
              return Promise.resolve({ count: 0 });
            }
            const prevVersion = state.version;
            Object.assign(state, data);
            if (data.version?.increment) {
              state.version = prevVersion + data.version.increment;
            }
            return Promise.resolve({ count: 1 });
          },
        ),
      },
      propertyStatusHistory: {
        create: vi.fn(({ data }: { data: Record<string, unknown> }) => {
          historyRows.push(data);
          return Promise.resolve(data);
        }),
      },
    };
  }

  const prisma = {
    property: {
      findMany: vi.fn(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(matchesPropertyWhere(where) ? [{ id: state.id }] : []),
      ),
    },
    $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
      const snapState = { ...state };
      const snapHist = historyRows.length;
      const snapAudit = auditLogs.length;
      const snapOutbox = new Map(outboxRows);
      const snapCancelled = cancelledOutboxCalls.length;
      try {
        return await cb(makeTx());
      } catch (err) {
        Object.assign(state, snapState);
        historyRows.length = snapHist;
        auditLogs.length = snapAudit;
        outboxRows.clear();
        for (const [k, v] of snapOutbox) outboxRows.set(k, v);
        cancelledOutboxCalls.length = snapCancelled;
        throw err;
      }
    }),
  } as unknown as PrismaService;

  const service = new PropertyExpiryService(
    prisma,
    outboxService,
    auditService,
  );
  return {
    service,
    state,
    historyRows,
    auditLogs,
    outboxRows,
    cancelledOutboxCalls,
    now,
  };
}

describe('PropertyExpiryService (Stage 3.3.4 unit)', () => {
  it('expires overdue PUBLISHED and PAUSED (AVAILABLE) listings atomically, preserves cycle idempotency, and cancels prior PENDING reminders', async () => {
    const h = createHarness({
      publicationStatus: PublicationStatus.PAUSED,
      transactionStatus: TransactionStatus.AVAILABLE,
      expiryCycleSeq: 2,
    });

    const first = await h.service.expireStaleListings({ now: h.now });
    expect(first).toEqual({
      expiredCount: 1,
      reminder7dQueuedCount: 0,
      reminder14dQueuedCount: 0,
      skippedLockedCount: 0,
      skippedIneligibleCount: 0,
    });
    expect(h.state.publicationStatus).toBe(PublicationStatus.EXPIRED);
    expect(h.state.transactionStatus).toBe(TransactionStatus.OFF_MARKET);
    expect(h.state.isFeatured).toBe(false);
    expect(h.state.featuredRank).toBeNull();
    expect(h.state.featuredUntil).toBeNull();
    expect(h.state.version).toBe(4);
    expect(h.state.expiryCycleSeq).toBe(2);

    expect(h.historyRows).toHaveLength(1);
    expect(h.historyRows[0].actorType).toBe(StatusHistoryActorType.SYSTEM);
    expect(h.historyRows[0].changedByUserId).toBeNull();
    expect(h.historyRows[0].systemActorCode).toBe(LISTING_EXPIRY_SYSTEM_ACTOR);
    expect(h.historyRows[0].reasonCode).toBe('LISTING_EXPIRED');

    expect(h.cancelledOutboxCalls).toHaveLength(1);
    expect(h.cancelledOutboxCalls[0].cancelledReason).toBe('LISTING_EXPIRED');

    const expKey = `property:${PROP_ID}:cycle:2:expired`;
    expect(h.outboxRows.get(expKey)?.eventType).toBe(
      PropertyOutboxEventType.LISTING_EXPIRED,
    );
    expect(h.auditLogs[0].action).toBe('PROPERTY_EXPIRED');
    expect(h.auditLogs[0].actorUserId).toBeNull();

    // Repeated sweep is a safe no-op
    const second = await h.service.expireStaleListings({ now: h.now });
    expect(second.expiredCount).toBe(0);
    expect(h.state.version).toBe(4);
    expect(h.historyRows).toHaveLength(1);
  });

  it('applies exact mutually exclusive 7-day and 14-day reminder windows without bumping Property.version', async () => {
    const now = new Date('2026-12-20T12:00:00.000Z');

    // Exact 7-day boundary -> 7D only
    const at7d = createHarness(
      { expiresAt: new Date(now.getTime() + 7 * MS_PER_DAY), version: 5 },
      { now },
    );
    const res7d = await at7d.service.expireStaleListings({ now });
    expect(res7d.reminder7dQueuedCount).toBe(1);
    expect(res7d.reminder14dQueuedCount).toBe(0);
    expect(at7d.state.version).toBe(5);
    expect(at7d.state.expiryReminder7dQueuedAt?.toISOString()).toBe(
      now.toISOString(),
    );
    expect(at7d.outboxRows.has(`property:${PROP_ID}:cycle:1:reminder:7d`)).toBe(
      true,
    );

    // 7d + 1ms -> 14D only
    const justOver7d = createHarness(
      {
        expiresAt: new Date(now.getTime() + 7 * MS_PER_DAY + 1),
        version: 5,
      },
      { now },
    );
    const res14d = await justOver7d.service.expireStaleListings({ now });
    expect(res14d.reminder14dQueuedCount).toBe(1);
    expect(res14d.reminder7dQueuedCount).toBe(0);
    expect(justOver7d.state.version).toBe(5);
    expect(justOver7d.state.expiryReminder14dQueuedAt?.toISOString()).toBe(
      now.toISOString(),
    );
    expect(
      justOver7d.outboxRows.has(`property:${PROP_ID}:cycle:1:reminder:14d`),
    ).toBe(true);

    // 14d + 1ms -> neither reminder queued
    const over14d = createHarness(
      {
        expiresAt: new Date(now.getTime() + 14 * MS_PER_DAY + 1),
        version: 5,
      },
      { now },
    );
    const resNone = await over14d.service.expireStaleListings({ now });
    expect(resNone.reminder14dQueuedCount).toBe(0);
    expect(resNone.reminder7dQueuedCount).toBe(0);
    expect(over14d.outboxRows.size).toBe(0);
  });

  it('excludes active deals, SOLD/LEASED, PAUSED reminders, and handles SKIP LOCKED + version conflict + rollback cleanly', async () => {
    const now = new Date('2026-12-20T12:00:00.000Z');

    for (const txStatus of [
      TransactionStatus.IN_NEGOTIATION,
      TransactionStatus.UNDER_OFFER,
      TransactionStatus.SOLD,
      TransactionStatus.LEASED,
    ]) {
      const h = createHarness(
        {
          transactionStatus: txStatus,
          expiresAt: new Date(now.getTime() - 1000),
        },
        { now },
      );
      const res = await h.service.expireStaleListings({ now });
      expect(res.expiredCount).toBe(0);
      expect(h.outboxRows.size).toBe(0);
    }

    // PAUSED/AVAILABLE inside 7d reminder window does NOT queue reminder
    const pausedFuture = createHarness(
      {
        publicationStatus: PublicationStatus.PAUSED,
        expiresAt: new Date(now.getTime() + 3 * MS_PER_DAY),
      },
      { now },
    );
    const pausedRes = await pausedFuture.service.expireStaleListings({ now });
    expect(pausedRes.reminder7dQueuedCount).toBe(0);
    expect(pausedFuture.outboxRows.size).toBe(0);

    // FOR UPDATE SKIP LOCKED skips safely without throwing
    const locked = createHarness({}, { skipLocked: true, now });
    const lockedRes = await locked.service.expireStaleListings({ now });
    expect(lockedRes.skippedLockedCount).toBe(1);
    expect(lockedRes.expiredCount).toBe(0);

    // Optimistic version conflict rejects cleanly & rolls back
    const conflict = createHarness(
      {},
      { forceVersionConflictCountZero: true, now },
    );
    await expect(conflict.service.expireStaleListings({ now })).rejects.toThrow(
      ConflictException,
    );
    expect(conflict.historyRows).toHaveLength(0);
    expect(conflict.outboxRows.size).toBe(0);

    // Audit failure rolls back property state, history, and outbox enqueue together
    const rollback = createHarness({}, { failAudit: true, now });
    await expect(rollback.service.expireStaleListings({ now })).rejects.toThrow(
      'Simulated audit rollback',
    );
    expect(rollback.state.publicationStatus).toBe(PublicationStatus.PUBLISHED);
    expect(rollback.state.version).toBe(3);
    expect(rollback.historyRows).toHaveLength(0);
    expect(rollback.outboxRows.size).toBe(0);

    // Rejects invalid batchSize bounds
    await expect(
      locked.service.expireStaleListings({ batchSize: 0 }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      locked.service.expireStaleListings({ batchSize: 501 }),
    ).rejects.toThrow(BadRequestException);
  });
});
