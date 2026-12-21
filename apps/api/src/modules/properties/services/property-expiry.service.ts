import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  PropertyOutboxEventType,
  PublicationStatus,
  StatusHistoryActorType,
  TransactionStatus,
} from '../../../generated/prisma/enums.js';
import { AuditService } from '../../audit/audit.service.js';
import {
  buildExpiryOutboxIdempotencyKey,
  NotificationOutboxService,
} from './notification-outbox.service.js';

export const LISTING_EXPIRY_SYSTEM_ACTOR = 'LISTING_EXPIRY_JOB';
export const DEFAULT_EXPIRY_SWEEP_BATCH_SIZE = 100;
export const MAX_EXPIRY_SWEEP_BATCH_SIZE = 500;

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * MS_PER_DAY;
const FOURTEEN_DAYS_MS = 14 * MS_PER_DAY;

const KATHMANDU_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kathmandu',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export interface ListingExpirySweepResult {
  readonly expiredCount: number;
  readonly reminder7dQueuedCount: number;
  readonly reminder14dQueuedCount: number;
  readonly skippedLockedCount: number;
  readonly skippedIneligibleCount: number;
}

type CandidateOutcome = 'applied' | 'skipped_locked' | 'skipped_ineligible';

const SWEEP_PROPERTY_SELECT = {
  id: true,
  propertyCode: true,
  slug: true,
  title: true,
  purpose: true,
  ownerUserId: true,
  branchId: true,
  publicationStatus: true,
  transactionStatus: true,
  expiresAt: true,
  expiryCycleSeq: true,
  expiryReminder14dQueuedAt: true,
  expiryReminder7dQueuedAt: true,
  version: true,
  deletedAt: true,
} as const;

function formatKathmanduCalendarDate(date: Date): string {
  const parts = KATHMANDU_DATE_FORMATTER.formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  if (!year || !month || !day) {
    throw new BadRequestException('Invalid expiresAt timestamp.');
  }
  return `${year}-${month}-${day}`;
}

function isEligibleForSystemExpiry(
  property: {
    readonly deletedAt: Date | null;
    readonly publicationStatus: PublicationStatus;
    readonly transactionStatus: TransactionStatus;
    readonly expiresAt: Date | null;
  },
  now: Date,
): boolean {
  return (
    property.deletedAt === null &&
    (property.publicationStatus === PublicationStatus.PUBLISHED ||
      property.publicationStatus === PublicationStatus.PAUSED) &&
    property.transactionStatus === TransactionStatus.AVAILABLE &&
    property.expiresAt !== null &&
    property.expiresAt <= now
  );
}

@Injectable()
export class PropertyExpiryService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(NotificationOutboxService)
    private readonly outboxService: NotificationOutboxService,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  /**
   * Executes the three disjoint bounded listing-expiry passes:
   * 1. Expire overdue PUBLISHED/PAUSED + AVAILABLE listings (`expiresAt <= now`)
   * 2. Queue 7-day reminders (`now < expiresAt <= now + 7d`)
   * 3. Queue 14-day reminders (`now + 7d < expiresAt <= now + 14d`)
   *
   * Strictly internal scheduler behavior (never exposed via HTTP controllers).
   */
  async expireStaleListings(options?: {
    readonly batchSize?: number;
    readonly now?: Date;
  }): Promise<ListingExpirySweepResult> {
    const batchSize = options?.batchSize ?? DEFAULT_EXPIRY_SWEEP_BATCH_SIZE;
    if (
      !Number.isSafeInteger(batchSize) ||
      batchSize < 1 ||
      batchSize > MAX_EXPIRY_SWEEP_BATCH_SIZE
    ) {
      throw new BadRequestException(
        `batchSize must be an integer between 1 and ${MAX_EXPIRY_SWEEP_BATCH_SIZE}.`,
      );
    }

    const now = options?.now ?? new Date();
    const sevenDaysFromNow = new Date(now.getTime() + SEVEN_DAYS_MS);
    const fourteenDaysFromNow = new Date(now.getTime() + FOURTEEN_DAYS_MS);

    let expiredCount = 0;
    let reminder7dQueuedCount = 0;
    let reminder14dQueuedCount = 0;
    let skippedLockedCount = 0;
    let skippedIneligibleCount = 0;

    // Pass 1: Overdue expiry (`PUBLISHED | PAUSED` + `AVAILABLE` + `expiresAt <= now`)
    const overdueCandidates = await this.prisma.property.findMany({
      where: {
        publicationStatus: {
          in: [PublicationStatus.PUBLISHED, PublicationStatus.PAUSED],
        },
        transactionStatus: TransactionStatus.AVAILABLE,
        deletedAt: null,
        expiresAt: { lte: now },
      },
      orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
      take: batchSize,
      select: { id: true },
    });

    for (const candidate of overdueCandidates) {
      const outcome = await this.processOverdueProperty(candidate.id, now);
      if (outcome === 'applied') expiredCount += 1;
      else if (outcome === 'skipped_locked') skippedLockedCount += 1;
      else skippedIneligibleCount += 1;
    }

    // Pass 2: 7-day reminders (`PUBLISHED` + `AVAILABLE`, `now < expiresAt <= now + 7d`)
    const reminder7dCandidates = await this.prisma.property.findMany({
      where: {
        publicationStatus: PublicationStatus.PUBLISHED,
        transactionStatus: TransactionStatus.AVAILABLE,
        deletedAt: null,
        expiryReminder7dQueuedAt: null,
        expiryCycleSeq: { gte: 1 },
        expiresAt: {
          gt: now,
          lte: sevenDaysFromNow,
        },
      },
      orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
      take: batchSize,
      select: { id: true },
    });

    for (const candidate of reminder7dCandidates) {
      const outcome = await this.processReminderForProperty({
        propertyId: candidate.id,
        windowType: PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_7D,
        now,
        windowMinExclusive: now,
        windowMaxInclusive: sevenDaysFromNow,
      });
      if (outcome === 'applied') reminder7dQueuedCount += 1;
      else if (outcome === 'skipped_locked') skippedLockedCount += 1;
      else skippedIneligibleCount += 1;
    }

    // Pass 3: 14-day reminders (`PUBLISHED` + `AVAILABLE`, `now + 7d < expiresAt <= now + 14d`)
    const reminder14dCandidates = await this.prisma.property.findMany({
      where: {
        publicationStatus: PublicationStatus.PUBLISHED,
        transactionStatus: TransactionStatus.AVAILABLE,
        deletedAt: null,
        expiryReminder14dQueuedAt: null,
        expiryCycleSeq: { gte: 1 },
        expiresAt: {
          gt: sevenDaysFromNow,
          lte: fourteenDaysFromNow,
        },
      },
      orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
      take: batchSize,
      select: { id: true },
    });

    for (const candidate of reminder14dCandidates) {
      const outcome = await this.processReminderForProperty({
        propertyId: candidate.id,
        windowType: PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_14D,
        now,
        windowMinExclusive: sevenDaysFromNow,
        windowMaxInclusive: fourteenDaysFromNow,
      });
      if (outcome === 'applied') reminder14dQueuedCount += 1;
      else if (outcome === 'skipped_locked') skippedLockedCount += 1;
      else skippedIneligibleCount += 1;
    }

    return {
      expiredCount,
      reminder7dQueuedCount,
      reminder14dQueuedCount,
      skippedLockedCount,
      skippedIneligibleCount,
    };
  }

  private async lockPropertySkipLocked(
    tx: Prisma.TransactionClient,
    propertyId: string,
  ): Promise<boolean> {
    const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "app"."properties"
      WHERE "id" = ${propertyId}::uuid
      FOR UPDATE SKIP LOCKED
    `;
    return lockedRows.length > 0;
  }

  private async processOverdueProperty(
    propertyId: string,
    now: Date,
  ): Promise<CandidateOutcome> {
    return this.prisma.$transaction(async (tx) => {
      const acquired = await this.lockPropertySkipLocked(tx, propertyId);
      if (!acquired) {
        return 'skipped_locked';
      }

      const property = await tx.property.findUnique({
        where: { id: propertyId },
        select: SWEEP_PROPERTY_SELECT,
      });

      if (
        !property ||
        !isEligibleForSystemExpiry(property, now) ||
        !property.expiresAt
      ) {
        return 'skipped_ineligible';
      }

      const expectedVersion = property.version;
      const updateResult = await tx.property.updateMany({
        where: {
          id: property.id,
          version: expectedVersion,
          publicationStatus: {
            in: [PublicationStatus.PUBLISHED, PublicationStatus.PAUSED],
          },
          transactionStatus: TransactionStatus.AVAILABLE,
          deletedAt: null,
        },
        data: {
          publicationStatus: PublicationStatus.EXPIRED,
          transactionStatus: TransactionStatus.OFF_MARKET,
          isFeatured: false,
          featuredRank: null,
          featuredUntil: null,
          version: { increment: 1 },
        },
      });

      if (updateResult.count !== 1) {
        throw new ConflictException(
          `Optimistic version conflict while expiring property ${property.id}.`,
        );
      }

      const nextVersion = expectedVersion + 1;

      await tx.propertyStatusHistory.create({
        data: {
          propertyId: property.id,
          actorType: StatusHistoryActorType.SYSTEM,
          changedByUserId: null,
          systemActorCode: LISTING_EXPIRY_SYSTEM_ACTOR,
          fromPublicationStatus: property.publicationStatus,
          toPublicationStatus: PublicationStatus.EXPIRED,
          fromTransactionStatus: property.transactionStatus,
          toTransactionStatus: TransactionStatus.OFF_MARKET,
          reasonCode: 'LISTING_EXPIRED',
          reasonDetail:
            'Listing expired automatically at end of validity window',
          metadata: {
            branchId: property.branchId,
            expiryCycleSeq: property.expiryCycleSeq,
            expiresAt: property.expiresAt.toISOString(),
            version: nextVersion,
          },
        },
      });

      if (property.expiryCycleSeq >= 1) {
        await this.outboxService.cancelPendingForCycleInTx(tx, {
          propertyId: property.id,
          expiryCycleSeq: property.expiryCycleSeq,
          cancelledReason: 'LISTING_EXPIRED',
          now,
        });

        await this.outboxService.enqueueEventInTx(tx, {
          idempotencyKey: buildExpiryOutboxIdempotencyKey({
            propertyId: property.id,
            expiryCycleSeq: property.expiryCycleSeq,
            eventType: PropertyOutboxEventType.LISTING_EXPIRED,
          }),
          propertyId: property.id,
          recipientUserId: property.ownerUserId,
          eventType: PropertyOutboxEventType.LISTING_EXPIRED,
          expiryCycleSeq: property.expiryCycleSeq,
          payloadJson: {
            propertyId: property.id,
            propertyCode: property.propertyCode,
            slug: property.slug,
            title: property.title,
            purpose: property.purpose,
            expiryCycleSeq: property.expiryCycleSeq,
            expiresAtIso: property.expiresAt.toISOString(),
            expiresAtKathmanduDate: formatKathmanduCalendarDate(
              property.expiresAt,
            ),
            timezone: 'Asia/Kathmandu',
          },
          now,
        });
      }

      await this.auditService.logAction(
        {
          actorUserId: null,
          action: 'PROPERTY_EXPIRED',
          targetType: 'PROPERTY',
          targetId: property.id,
          metadata: {
            propertyCode: property.propertyCode,
            branchId: property.branchId,
            systemActorCode: LISTING_EXPIRY_SYSTEM_ACTOR,
            expiryCycleSeq: property.expiryCycleSeq,
            expiresAt: property.expiresAt.toISOString(),
            version: nextVersion,
          },
        },
        tx,
      );

      return 'applied';
    });
  }

  private async processReminderForProperty(params: {
    readonly propertyId: string;
    readonly windowType:
      | typeof PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_7D
      | typeof PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_14D;
    readonly now: Date;
    readonly windowMinExclusive: Date;
    readonly windowMaxInclusive: Date;
  }): Promise<CandidateOutcome> {
    const {
      propertyId,
      windowType,
      now,
      windowMinExclusive,
      windowMaxInclusive,
    } = params;
    const is7d =
      windowType === PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_7D;

    return this.prisma.$transaction(async (tx) => {
      const acquired = await this.lockPropertySkipLocked(tx, propertyId);
      if (!acquired) {
        return 'skipped_locked';
      }

      const property = await tx.property.findUnique({
        where: { id: propertyId },
        select: SWEEP_PROPERTY_SELECT,
      });

      if (
        !property ||
        property.deletedAt !== null ||
        property.publicationStatus !== PublicationStatus.PUBLISHED ||
        property.transactionStatus !== TransactionStatus.AVAILABLE ||
        property.expiryCycleSeq < 1 ||
        property.expiresAt === null ||
        property.expiresAt <= windowMinExclusive ||
        property.expiresAt > windowMaxInclusive
      ) {
        return 'skipped_ineligible';
      }

      if (
        (is7d && property.expiryReminder7dQueuedAt !== null) ||
        (!is7d && property.expiryReminder14dQueuedAt !== null)
      ) {
        return 'skipped_ineligible';
      }

      // Stamp reminder timestamp WITHOUT bumping Property.version so background sweeps
      // never cause spurious optimistic-lock 409 conflicts against active owner edits.
      const updateResult = await tx.property.updateMany({
        where: {
          id: property.id,
          version: property.version,
          publicationStatus: PublicationStatus.PUBLISHED,
          transactionStatus: TransactionStatus.AVAILABLE,
          deletedAt: null,
          ...(is7d
            ? { expiryReminder7dQueuedAt: null }
            : { expiryReminder14dQueuedAt: null }),
        },
        data: is7d
          ? { expiryReminder7dQueuedAt: now }
          : { expiryReminder14dQueuedAt: now },
      });

      if (updateResult.count !== 1) {
        throw new ConflictException(
          `Optimistic concurrency mismatch while stamping ${windowType} on property ${property.id}.`,
        );
      }

      await this.outboxService.enqueueEventInTx(tx, {
        idempotencyKey: buildExpiryOutboxIdempotencyKey({
          propertyId: property.id,
          expiryCycleSeq: property.expiryCycleSeq,
          eventType: windowType,
        }),
        propertyId: property.id,
        recipientUserId: property.ownerUserId,
        eventType: windowType,
        expiryCycleSeq: property.expiryCycleSeq,
        payloadJson: {
          propertyId: property.id,
          propertyCode: property.propertyCode,
          slug: property.slug,
          title: property.title,
          purpose: property.purpose,
          expiryCycleSeq: property.expiryCycleSeq,
          reminderWindowDays: is7d ? 7 : 14,
          expiresAtIso: property.expiresAt.toISOString(),
          expiresAtKathmanduDate: formatKathmanduCalendarDate(
            property.expiresAt,
          ),
          timezone: 'Asia/Kathmandu',
        },
        now,
      });

      await this.auditService.logAction(
        {
          actorUserId: null,
          action: is7d
            ? 'PROPERTY_EXPIRY_REMINDER_7D_QUEUED'
            : 'PROPERTY_EXPIRY_REMINDER_14D_QUEUED',
          targetType: 'PROPERTY',
          targetId: property.id,
          metadata: {
            propertyCode: property.propertyCode,
            branchId: property.branchId,
            systemActorCode: LISTING_EXPIRY_SYSTEM_ACTOR,
            expiryCycleSeq: property.expiryCycleSeq,
            expiresAt: property.expiresAt.toISOString(),
            version: property.version,
          },
        },
        tx,
      );

      return 'applied';
    });
  }
}
