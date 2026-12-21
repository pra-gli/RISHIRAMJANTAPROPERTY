import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  AccountStatus,
  OutboxEventStatus,
  PropertyOutboxEventType,
  PublicationStatus,
  TransactionStatus,
} from '../../../generated/prisma/enums.js';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const DEFAULT_OUTBOX_CLAIM_BATCH_SIZE = 25;
export const MAX_OUTBOX_CLAIM_BATCH_SIZE = 200;
export const DEFAULT_OUTBOX_LEASE_TIMEOUT_MS = 120_000;
export const DEFAULT_OUTBOX_MAX_ATTEMPTS = 5;
export const DEFAULT_OUTBOX_BASE_BACKOFF_MS = 30_000;
export const DEFAULT_OUTBOX_MAX_BACKOFF_MS = 3_600_000;

export interface EnqueueOutboxEventInput {
  readonly idempotencyKey: string;
  readonly propertyId: string;
  readonly recipientUserId: string;
  readonly eventType: PropertyOutboxEventType;
  readonly expiryCycleSeq: number;
  readonly payloadJson: Record<string, unknown>;
  readonly now?: Date;
}

export interface EnqueueOutboxEventResult {
  readonly inserted: boolean;
  readonly id: string | null;
}

export interface ClaimedOutboxEvent {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly propertyId: string;
  readonly recipientUserId: string;
  readonly eventType: PropertyOutboxEventType;
  readonly expiryCycleSeq: number;
  readonly payloadJson: unknown;
  readonly processingToken: string;
  readonly processingStartedAt: Date;
  readonly attemptCount: number;
}

export interface ClaimOutboxBatchResult {
  readonly claimed: readonly ClaimedOutboxEvent[];
  readonly exhaustedFailedCount: number;
}

export interface PreDispatchEligibilityResult {
  readonly eligible: boolean;
  readonly reason: string | null;
}

export type OutboxFinalizationResult =
  | {
      readonly finalized: true;
      readonly status: OutboxEventStatus;
      readonly nextAttemptAt: Date | null;
    }
  | { readonly finalized: false };

function assertUuid(value: string, fieldName: string): void {
  if (!UUID_REGEX.test(value)) {
    throw new BadRequestException(`${fieldName} must be a valid UUID.`);
  }
}

function clampInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new BadRequestException(
      `Integer configuration must be between ${min} and ${max}.`,
    );
  }
  return value;
}

export function buildExpiryOutboxIdempotencyKey(params: {
  readonly propertyId: string;
  readonly expiryCycleSeq: number;
  readonly eventType: PropertyOutboxEventType;
}): string {
  assertUuid(params.propertyId, 'propertyId');
  if (
    !Number.isSafeInteger(params.expiryCycleSeq) ||
    params.expiryCycleSeq < 1
  ) {
    throw new BadRequestException(
      'expiryCycleSeq must be a positive integer (>= 1).',
    );
  }

  switch (params.eventType) {
    case PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_14D:
      return `property:${params.propertyId}:cycle:${params.expiryCycleSeq}:reminder:14d`;
    case PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_7D:
      return `property:${params.propertyId}:cycle:${params.expiryCycleSeq}:reminder:7d`;
    case PropertyOutboxEventType.LISTING_EXPIRED:
      return `property:${params.propertyId}:cycle:${params.expiryCycleSeq}:expired`;
  }
}

export function computeRetryBackoffDelayMs(params: {
  readonly attemptCount: number;
  readonly baseBackoffMs?: number;
  readonly maxBackoffMs?: number;
}): number {
  const attempt = Math.max(1, params.attemptCount);
  const base = params.baseBackoffMs ?? DEFAULT_OUTBOX_BASE_BACKOFF_MS;
  const max = params.maxBackoffMs ?? DEFAULT_OUTBOX_MAX_BACKOFF_MS;
  const exponent = Math.min(attempt - 1, 20);
  return Math.min(max, base * 2 ** exponent);
}

@Injectable()
export class NotificationOutboxService {
  private readonly logger = new Logger(NotificationOutboxService.name);

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * Idempotently enqueues a PENDING outbox event inside an existing PostgreSQL transaction.
   * Uses `ON CONFLICT (idempotency_key) DO NOTHING` so duplicate cycles/sweeps never abort
   * the enclosing property transaction.
   */
  async enqueueEventInTx(
    tx: Prisma.TransactionClient,
    input: EnqueueOutboxEventInput,
  ): Promise<EnqueueOutboxEventResult> {
    assertUuid(input.propertyId, 'propertyId');
    assertUuid(input.recipientUserId, 'recipientUserId');

    const key = input.idempotencyKey.trim();
    if (!key || key.length > 180) {
      throw new BadRequestException(
        'idempotencyKey must be between 1 and 180 characters.',
      );
    }
    if (
      !Number.isSafeInteger(input.expiryCycleSeq) ||
      input.expiryCycleSeq < 1
    ) {
      throw new BadRequestException(
        'expiryCycleSeq must be a positive integer (>= 1).',
      );
    }

    const now = input.now ?? new Date();
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO "app"."notification_outbox" (
        "idempotency_key",
        "property_id",
        "recipient_user_id",
        "event_type",
        "expiry_cycle_seq",
        "payload_json",
        "status",
        "queued_at",
        "attempt_count",
        "created_at",
        "updated_at"
      )
      VALUES (
        ${key},
        ${input.propertyId}::uuid,
        ${input.recipientUserId}::uuid,
        ${input.eventType}::"app"."PropertyOutboxEventType",
        ${input.expiryCycleSeq}::integer,
        ${JSON.stringify(input.payloadJson)}::jsonb,
        'PENDING'::"app"."OutboxEventStatus",
        ${now}::timestamptz,
        0,
        ${now}::timestamptz,
        ${now}::timestamptz
      )
      ON CONFLICT ("idempotency_key") DO NOTHING
      RETURNING "id"
    `;

    return {
      inserted: rows.length > 0,
      id: rows[0]?.id ?? null,
    };
  }

  /**
   * Cancels unclaimed PENDING outbox rows for a specific `(propertyId, expiryCycleSeq)`.
   * Preserves PROCESSING (and processingToken), DELIVERED, CANCELLED, and FAILED rows.
   */
  async cancelPendingForCycleInTx(
    tx: Prisma.TransactionClient,
    params: {
      readonly propertyId: string;
      readonly expiryCycleSeq: number;
      readonly cancelledReason: string;
      readonly now?: Date;
    },
  ): Promise<number> {
    assertUuid(params.propertyId, 'propertyId');
    const reason = params.cancelledReason.trim().slice(0, 120);
    if (!reason) {
      throw new BadRequestException('cancelledReason must not be empty.');
    }
    if (params.expiryCycleSeq < 1) {
      return 0;
    }

    const now = params.now ?? new Date();
    const res = await tx.notificationOutbox.updateMany({
      where: {
        propertyId: params.propertyId,
        expiryCycleSeq: params.expiryCycleSeq,
        status: OutboxEventStatus.PENDING,
      },
      data: {
        status: OutboxEventStatus.CANCELLED,
        cancelledAt: now,
        cancelledReason: reason,
      },
    });

    return res.count;
  }

  /**
   * Atomically claims a bounded batch of PENDING or expired-lease PROCESSING events
   * using `FOR UPDATE SKIP LOCKED` strictly on `app.notification_outbox` and commits immediately.
   * Exhausted expired leases (`attempt_count >= maxAttempts`) transition to terminal FAILED.
   */
  async claimBatch(options?: {
    readonly batchSize?: number;
    readonly leaseTimeoutMs?: number;
    readonly maxAttempts?: number;
    readonly now?: Date;
  }): Promise<ClaimOutboxBatchResult> {
    const batchSize = clampInt(
      options?.batchSize,
      DEFAULT_OUTBOX_CLAIM_BATCH_SIZE,
      1,
      MAX_OUTBOX_CLAIM_BATCH_SIZE,
    );
    const leaseTimeoutMs = clampInt(
      options?.leaseTimeoutMs,
      DEFAULT_OUTBOX_LEASE_TIMEOUT_MS,
      1_000,
      86_400_000,
    );
    const maxAttempts = clampInt(
      options?.maxAttempts,
      DEFAULT_OUTBOX_MAX_ATTEMPTS,
      1,
      50,
    );
    const now = options?.now ?? new Date();
    const leaseCutoff = new Date(now.getTime() - leaseTimeoutMs);

    return this.prisma.$transaction(async (tx) => {
      const exhaustedRows = await tx.$queryRaw<Array<{ id: string }>>`
        WITH expired_exhausted AS (
          SELECT "id"
          FROM "app"."notification_outbox"
          WHERE "status" = 'PROCESSING'::"app"."OutboxEventStatus"
            AND "processing_started_at" <= ${leaseCutoff}::timestamptz
            AND "attempt_count" >= ${maxAttempts}::integer
          ORDER BY "processing_started_at" ASC, "id" ASC
          LIMIT ${batchSize}::integer
          FOR UPDATE SKIP LOCKED
        )
        UPDATE "app"."notification_outbox" AS n
        SET
          "status" = 'FAILED'::"app"."OutboxEventStatus",
          "failed_at" = ${now}::timestamptz,
          "processing_started_at" = NULL,
          "processing_token" = NULL,
          "next_attempt_at" = NULL,
          "last_error" = 'OUTBOX_MAX_ATTEMPTS_EXCEEDED_AFTER_LEASE_EXPIRY',
          "updated_at" = ${now}::timestamptz
        FROM expired_exhausted
        WHERE n."id" = expired_exhausted."id"
        RETURNING n."id" AS "id"
      `;

      const claimed = await tx.$queryRaw<ClaimedOutboxEvent[]>`
        WITH claimable AS (
          SELECT "id"
          FROM "app"."notification_outbox"
          WHERE (
            (
              "status" = 'PENDING'::"app"."OutboxEventStatus"
              AND ("next_attempt_at" IS NULL OR "next_attempt_at" <= ${now}::timestamptz)
            )
            OR (
              "status" = 'PROCESSING'::"app"."OutboxEventStatus"
              AND "processing_started_at" <= ${leaseCutoff}::timestamptz
              AND "attempt_count" < ${maxAttempts}::integer
            )
          )
          ORDER BY "queued_at" ASC, "id" ASC
          LIMIT ${batchSize}::integer
          FOR UPDATE SKIP LOCKED
        )
        UPDATE "app"."notification_outbox" AS n
        SET
          "status" = 'PROCESSING'::"app"."OutboxEventStatus",
          "processing_started_at" = ${now}::timestamptz,
          "processing_token" = gen_random_uuid(),
          "next_attempt_at" = NULL,
          "attempt_count" = n."attempt_count" + 1,
          "updated_at" = ${now}::timestamptz
        FROM claimable
        WHERE n."id" = claimable."id"
        RETURNING
          n."id" AS "id",
          n."idempotency_key" AS "idempotencyKey",
          n."property_id" AS "propertyId",
          n."recipient_user_id" AS "recipientUserId",
          n."event_type" AS "eventType",
          n."expiry_cycle_seq" AS "expiryCycleSeq",
          n."payload_json" AS "payloadJson",
          n."processing_token"::text AS "processingToken",
          n."processing_started_at" AS "processingStartedAt",
          n."attempt_count" AS "attemptCount"
      `;

      return {
        claimed,
        exhaustedFailedCount: exhaustedRows.length,
      };
    });
  }

  /**
   * Performs an unlocked pre-dispatch check ensuring recipient User is ACTIVE/unlocked
   * and Property still matches the claimed lifecycle event and expiry cycle.
   */
  async checkPreDispatchEligibility(params: {
    readonly propertyId: string;
    readonly recipientUserId: string;
    readonly eventType: PropertyOutboxEventType;
    readonly expiryCycleSeq: number;
    readonly now?: Date;
  }): Promise<PreDispatchEligibilityResult> {
    assertUuid(params.propertyId, 'propertyId');
    assertUuid(params.recipientUserId, 'recipientUserId');
    const now = params.now ?? new Date();

    const [property, user] = await Promise.all([
      this.prisma.property.findUnique({
        where: { id: params.propertyId },
        select: {
          id: true,
          ownerUserId: true,
          publicationStatus: true,
          transactionStatus: true,
          expiryCycleSeq: true,
          deletedAt: true,
        },
      }),
      this.prisma.user.findUnique({
        where: { id: params.recipientUserId },
        select: {
          id: true,
          status: true,
          deletedAt: true,
          lockedUntil: true,
        },
      }),
    ]);

    if (
      !user ||
      user.deletedAt !== null ||
      user.status !== AccountStatus.ACTIVE ||
      (user.lockedUntil !== null && user.lockedUntil > now)
    ) {
      return { eligible: false, reason: 'RECIPIENT_ACCOUNT_INELIGIBLE' };
    }

    if (
      !property ||
      property.deletedAt !== null ||
      property.ownerUserId !== params.recipientUserId ||
      property.expiryCycleSeq !== params.expiryCycleSeq
    ) {
      return { eligible: false, reason: 'PRE_DISPATCH_ELIGIBILITY_FAILED' };
    }

    if (
      params.eventType ===
        PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_14D ||
      params.eventType === PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_7D
    ) {
      if (
        property.publicationStatus !== PublicationStatus.PUBLISHED ||
        property.transactionStatus !== TransactionStatus.AVAILABLE
      ) {
        return { eligible: false, reason: 'PRE_DISPATCH_ELIGIBILITY_FAILED' };
      }
    } else if (params.eventType === PropertyOutboxEventType.LISTING_EXPIRED) {
      if (
        property.publicationStatus !== PublicationStatus.EXPIRED ||
        property.transactionStatus !== TransactionStatus.OFF_MARKET
      ) {
        return { eligible: false, reason: 'PRE_DISPATCH_ELIGIBILITY_FAILED' };
      }
    }

    return { eligible: true, reason: null };
  }

  /**
   * Conditionally cancels a claimed PROCESSING row prior to any external dispatch.
   * Requires matching `(id, PROCESSING, processingToken)` to prevent stale worker overwrites.
   */
  async cancelClaimedPreDispatch(params: {
    readonly outboxId: string;
    readonly processingToken: string;
    readonly reason: string;
    readonly now?: Date;
  }): Promise<OutboxFinalizationResult> {
    assertUuid(params.outboxId, 'outboxId');
    assertUuid(params.processingToken, 'processingToken');

    const reason = params.reason.trim().slice(0, 120);
    if (!reason) {
      throw new BadRequestException('reason must not be empty.');
    }
    const now = params.now ?? new Date();

    const rows = await this.prisma.$queryRaw<
      Array<{ status: OutboxEventStatus }>
    >`
      UPDATE "app"."notification_outbox"
      SET
        "status" = 'CANCELLED'::"app"."OutboxEventStatus",
        "cancelled_at" = ${now}::timestamptz,
        "cancelled_reason" = ${reason},
        "processing_started_at" = NULL,
        "processing_token" = NULL,
        "next_attempt_at" = NULL,
        "updated_at" = ${now}::timestamptz
      WHERE "id" = ${params.outboxId}::uuid
        AND "status" = 'PROCESSING'::"app"."OutboxEventStatus"
        AND "processing_token" = ${params.processingToken}::uuid
      RETURNING "status" AS "status"
    `;

    if (rows.length === 0) {
      this.logStaleFinalizationAbort(params.outboxId, params.processingToken);
      return { finalized: false };
    }

    return {
      finalized: true,
      status: OutboxEventStatus.CANCELLED,
      nextAttemptAt: null,
    };
  }

  /**
   * Conditionally transitions a claimed PROCESSING event back to PENDING (retry with exponential backoff)
   * or terminal FAILED when `retryable === false` or `attempt_count >= maxAttempts`.
   * Requires matching `(id, PROCESSING, processingToken)`.
   */
  async recordAttemptFailure(params: {
    readonly outboxId: string;
    readonly processingToken: string;
    readonly errorMessage: string;
    readonly retryable?: boolean;
    readonly maxAttempts?: number;
    readonly baseBackoffMs?: number;
    readonly maxBackoffMs?: number;
    readonly now?: Date;
  }): Promise<OutboxFinalizationResult> {
    assertUuid(params.outboxId, 'outboxId');
    assertUuid(params.processingToken, 'processingToken');

    const retryable = params.retryable ?? true;
    const maxAttempts = clampInt(
      params.maxAttempts,
      DEFAULT_OUTBOX_MAX_ATTEMPTS,
      1,
      50,
    );
    const baseBackoffMs = clampInt(
      params.baseBackoffMs,
      DEFAULT_OUTBOX_BASE_BACKOFF_MS,
      100,
      3_600_000,
    );
    const maxBackoffMs = clampInt(
      params.maxBackoffMs,
      DEFAULT_OUTBOX_MAX_BACKOFF_MS,
      baseBackoffMs,
      86_400_000,
    );
    const now = params.now ?? new Date();
    const safeError =
      params.errorMessage.trim().slice(0, 500) || 'OUTBOX_DELIVERY_FAILED';

    const rows = await this.prisma.$queryRaw<
      Array<{
        status: OutboxEventStatus;
        nextAttemptAt: Date | null;
      }>
    >`
      UPDATE "app"."notification_outbox"
      SET
        "status" = CASE
          WHEN ${!retryable} OR "attempt_count" >= ${maxAttempts}::integer
            THEN 'FAILED'::"app"."OutboxEventStatus"
          ELSE 'PENDING'::"app"."OutboxEventStatus"
        END,
        "failed_at" = CASE
          WHEN ${!retryable} OR "attempt_count" >= ${maxAttempts}::integer
            THEN ${now}::timestamptz
          ELSE NULL
        END,
        "next_attempt_at" = CASE
          WHEN ${!retryable} OR "attempt_count" >= ${maxAttempts}::integer
            THEN NULL
          ELSE (
            ${now}::timestamptz + (
              LEAST(
                ${maxBackoffMs}::bigint,
                ${baseBackoffMs}::bigint * POWER(2, LEAST(GREATEST("attempt_count" - 1, 0), 20))::bigint
              ) * INTERVAL '1 millisecond'
            )
          )
        END,
        "processing_started_at" = NULL,
        "processing_token" = NULL,
        "last_error" = ${safeError},
        "updated_at" = ${now}::timestamptz
      WHERE "id" = ${params.outboxId}::uuid
        AND "status" = 'PROCESSING'::"app"."OutboxEventStatus"
        AND "processing_token" = ${params.processingToken}::uuid
      RETURNING
        "status" AS "status",
        "next_attempt_at" AS "nextAttemptAt"
    `;

    if (rows.length === 0) {
      this.logStaleFinalizationAbort(params.outboxId, params.processingToken);
      return { finalized: false };
    }

    return {
      finalized: true,
      status: rows[0].status,
      nextAttemptAt: rows[0].nextAttemptAt,
    };
  }

  /**
   * Conditional finalization helper strictly for Phase 4 delivery adapters holding a real
   * external `providerMessageId`. Rejects empty/missing provider proof and requires active
   * `(id, PROCESSING, processingToken)` ownership. Not called internally in Stage 3.3.4.
   */
  async confirmProviderDelivered(params: {
    readonly outboxId: string;
    readonly processingToken: string;
    readonly providerMessageId: string;
    readonly now?: Date;
  }): Promise<OutboxFinalizationResult> {
    assertUuid(params.outboxId, 'outboxId');
    assertUuid(params.processingToken, 'processingToken');

    const providerMsgId = params.providerMessageId.trim();
    if (!providerMsgId || providerMsgId.length > 180) {
      throw new BadRequestException(
        'A valid non-empty external providerMessageId (<= 180 chars) is required to mark DELIVERED.',
      );
    }

    const now = params.now ?? new Date();
    const rows = await this.prisma.$queryRaw<
      Array<{ status: OutboxEventStatus }>
    >`
      UPDATE "app"."notification_outbox"
      SET
        "status" = 'DELIVERED'::"app"."OutboxEventStatus",
        "delivered_at" = ${now}::timestamptz,
        "provider_message_id" = ${providerMsgId},
        "processing_started_at" = NULL,
        "processing_token" = NULL,
        "next_attempt_at" = NULL,
        "last_error" = NULL,
        "updated_at" = ${now}::timestamptz
      WHERE "id" = ${params.outboxId}::uuid
        AND "status" = 'PROCESSING'::"app"."OutboxEventStatus"
        AND "processing_token" = ${params.processingToken}::uuid
      RETURNING "status" AS "status"
    `;

    if (rows.length === 0) {
      this.logStaleFinalizationAbort(params.outboxId, params.processingToken);
      return { finalized: false };
    }

    return {
      finalized: true,
      status: OutboxEventStatus.DELIVERED,
      nextAttemptAt: null,
    };
  }

  private logStaleFinalizationAbort(
    outboxId: string,
    processingToken: string,
  ): void {
    this.logger.warn(
      JSON.stringify({
        event: 'OUTBOX_STALE_FINALIZATION_ABORTED',
        outboxId,
        processingToken,
      }),
    );
  }
}
