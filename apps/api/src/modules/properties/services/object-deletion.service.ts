import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../database/prisma/prisma.service.js';
import {
  ObjectDeletionJobStatus,
  ObjectDeletionReason,
  ObjectKeyStatus,
  SecurityEventType,
  SecuritySeverity,
  UploadSessionStatus,
} from '../../../generated/prisma/enums.js';
import { AuditService } from '../../audit/audit.service.js';
import type { RequestMeta } from '../../auth/auth.service.js';
import { AuthorizationService } from '../../authorization/authorization.service.js';
import type { ClearCircuitBreakerDto } from '../dto/media-document.dto.js';
import { PropertyAccessPolicy } from '../policies/property-access.policy.js';
import {
  assertUuid,
  normalizeRequiredText,
} from '../policies/property-readiness.helper.js';
import {
  OBJECT_STORAGE_PORT,
  type ObjectStoragePort,
} from '../storage/object-storage.port.js';

const DELETION_LEASE_MS = 60_000;
const CONSECUTIVE_FAILURE_TRIP_THRESHOLD = 5;

interface ClaimedDeletionJob {
  readonly id: string;
  readonly objectKeyId: string;
  readonly bucket: string;
  readonly objectKey: string;
  readonly reason: ObjectDeletionReason;
  readonly leaseToken: string;
  readonly attemptCount: number;
  readonly maxAttempts: number;
}

@Injectable()
export class ObjectDeletionService {
  private readonly stagingTombstoneGraceMs: number;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Inject(AuthorizationService)
    private readonly authorizationService: AuthorizationService,
    @Inject(PropertyAccessPolicy)
    private readonly accessPolicy: PropertyAccessPolicy,
    @Inject(OBJECT_STORAGE_PORT)
    private readonly storage: ObjectStoragePort,
    @Optional() @Inject(ConfigService) configService?: ConfigService,
  ) {
    this.stagingTombstoneGraceMs =
      configService?.get<number>('mediaDocs.stagingTombstoneGraceMs') ??
      300_000;
  }

  async processPendingDeletionJobs(batchSize = 10): Promise<{
    readonly claimedCount: number;
    readonly completedCount: number;
    readonly cancelledCount: number;
    readonly retriedCount: number;
    readonly breakerTripped: boolean;
  }> {
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + DELETION_LEASE_MS);

    // TX1: Rank 7A (FOR SHARE) -> Rank 7B (FOR UPDATE SKIP LOCKED)
    const tx1 = await this.prisma.$transaction(async (tx) => {
      const breakerRows = await tx.$queryRaw<Array<{ is_tripped: boolean }>>`
        SELECT "is_tripped" FROM "app"."deletion_circuit_breaker"
        WHERE "id" = 1
        FOR SHARE
      `;
      if (breakerRows[0]?.is_tripped) {
        return {
          breakerTripped: true as const,
          jobs: [] as ClaimedDeletionJob[],
        };
      }

      // Transition exhausted expired-lease PROCESSING jobs to FAILED first
      await tx.$executeRaw`
        WITH expired_exhausted AS (
          SELECT "id"
          FROM "app"."object_deletion_jobs"
          WHERE "status" = 'PROCESSING'::"app"."ObjectDeletionJobStatus"
            AND "lease_expires_at" <= ${now}::timestamptz
            AND "attempt_count" >= "max_attempts"
          ORDER BY "created_at" ASC, "id" ASC
          LIMIT ${batchSize}::integer
          FOR UPDATE SKIP LOCKED
        )
        UPDATE "app"."object_deletion_jobs" AS j
        SET
          "status" = 'FAILED'::"app"."ObjectDeletionJobStatus",
          "failed_at" = ${now}::timestamptz,
          "lease_token" = NULL,
          "lease_expires_at" = NULL,
          "last_error" = COALESCE(j."last_error", 'DELETION_MAX_ATTEMPTS_EXCEEDED_AFTER_LEASE_EXPIRY'),
          "updated_at" = ${now}::timestamptz
        FROM expired_exhausted
        WHERE j."id" = expired_exhausted."id"
      `;

      const claimed = await tx.$queryRaw<ClaimedDeletionJob[]>`
        WITH claimable AS (
          SELECT "id"
          FROM "app"."object_deletion_jobs"
          WHERE (
            (
              "status" = 'PENDING'::"app"."ObjectDeletionJobStatus"
              AND ("next_attempt_at" IS NULL OR "next_attempt_at" <= ${now}::timestamptz)
            )
            OR (
              "status" = 'PROCESSING'::"app"."ObjectDeletionJobStatus"
              AND "lease_expires_at" <= ${now}::timestamptz
              AND "attempt_count" < "max_attempts"
            )
          )
          ORDER BY "created_at" ASC, "id" ASC
          LIMIT ${batchSize}::integer
          FOR UPDATE SKIP LOCKED
        )
        UPDATE "app"."object_deletion_jobs" AS j
        SET
          "status" = 'PROCESSING'::"app"."ObjectDeletionJobStatus",
          "lease_token" = gen_random_uuid(),
          "lease_expires_at" = ${leaseExpiresAt}::timestamptz,
          "attempt_count" = j."attempt_count" + 1,
          "updated_at" = ${now}::timestamptz
        FROM claimable
        WHERE j."id" = claimable."id"
        RETURNING
          j."id" AS "id",
          j."object_key_id" AS "objectKeyId",
          j."bucket" AS "bucket",
          j."object_key" AS "objectKey",
          j."reason" AS "reason",
          j."lease_token"::text AS "leaseToken",
          j."attempt_count" AS "attemptCount",
          j."max_attempts" AS "maxAttempts"
      `;

      return { breakerTripped: false as const, jobs: claimed };
    });

    if (tx1.breakerTripped) {
      return {
        claimedCount: 0,
        completedCount: 0,
        cancelledCount: 0,
        retriedCount: 0,
        breakerTripped: true,
      };
    }

    let completedCount = 0;
    let cancelledCount = 0;
    let retriedCount = 0;

    for (const job of tx1.jobs) {
      const outcome = await this.executeSingleDeletionJob(job);
      if (outcome === 'COMPLETED') completedCount += 1;
      else if (outcome === 'CANCELLED') cancelledCount += 1;
      else retriedCount += 1;
    }

    return {
      claimedCount: tx1.jobs.length,
      completedCount,
      cancelledCount,
      retriedCount,
      breakerTripped: false,
    };
  }

  async executeSingleDeletionJob(
    job: ClaimedDeletionJob,
  ): Promise<'COMPLETED' | 'CANCELLED' | 'RETRY_SCHEDULED'> {
    const stagingBucket = this.storage.getBucketName('STAGING');

    try {
      // Step 1 (Outside DB): For staging keys, abort multipart & verify BOTH ListMultipartUploads and ListParts
      if (job.bucket === stagingBucket) {
        const activeMultipart = await this.storage.listActiveMultipartUploads({
          role: 'STAGING',
          objectKey: job.objectKey,
        });
        for (const mp of activeMultipart) {
          await this.storage.abortStagingMultipartUpload({
            objectKey: job.objectKey,
            uploadId: mp.uploadId,
          });
        }

        const relatedSession = await this.prisma.uploadSession.findFirst({
          where: {
            stagingBucket: job.bucket,
            stagingObjectKey: job.objectKey,
            multipartUploadId: { not: null },
          },
          select: { multipartUploadId: true },
        });
        if (relatedSession?.multipartUploadId) {
          const mpParts = await this.storage.listMultipartUploadParts({
            objectKey: job.objectKey,
            uploadId: relatedSession.multipartUploadId,
          });
          if (mpParts.exists) {
            await this.storage.abortStagingMultipartUpload({
              objectKey: job.objectKey,
              uploadId: relatedSession.multipartUploadId,
            });
            const recheckParts = await this.storage.listMultipartUploadParts({
              objectKey: job.objectKey,
              uploadId: relatedSession.multipartUploadId,
            });
            if (recheckParts.exists) {
              await this.rescheduleOrFailJob(
                job,
                'Multipart upload still present in ListParts after abort.',
                false,
              );
              return 'RETRY_SCHEDULED';
            }
          }
        }

        if (activeMultipart.length > 0) {
          const remaining = await this.storage.listActiveMultipartUploads({
            role: 'STAGING',
            objectKey: job.objectKey,
          });
          if (remaining.length > 0) {
            await this.rescheduleOrFailJob(
              job,
              'Active multipart upload still present on staging key.',
              false,
            );
            return 'RETRY_SCHEDULED';
          }
        }
      }

      // Step 2 (Outside DB): Complete ListObjectVersions enumeration & pagination validation
      const preEnum = await this.storage.listObjectVersionsComplete({
        bucket: job.bucket,
        objectKey: job.objectKey,
      });

      // Compare provider versions against DB registry; register ANY unknown version before deletion!
      const registeredBefore = await this.prisma.objectVersionRegistry.findMany(
        {
          where: { objectKeyId: job.objectKeyId },
          select: { versionId: true, isDeleteMarker: true },
        },
      );
      const dbSet = new Set(registeredBefore.map((v) => v.versionId));

      const unknownEntries = preEnum.entries.filter(
        (e) => !dbSet.has(e.versionId),
      );
      if (unknownEntries.length > 0 && preEnum.entries.length > 0) {
        await this.prisma.$executeRaw`
          SELECT "app"."stage34_register_object_versions"(
            ${JSON.stringify(
              preEnum.entries.map((e) => ({
                bucket: e.bucket,
                object_key: e.objectKey,
                version_id: e.versionId,
                is_delete_marker: e.isDeleteMarker,
              })),
            )}::jsonb
          )
        `;
      }

      // Step 3 (TX2): Canonical pre-delete recheck (Rank 2 -> 6A -> 6B -> 7A FOR SHARE -> 7B)
      const recheck = await this.prisma.$transaction(async (tx) => {
        const keyRows = await tx.$queryRaw<
          Array<{
            id: string;
            status: string;
            active_ref_count: number;
            writer_sealed: boolean;
            capability_usable_until: Date | null;
          }>
        >`
          SELECT "id", "status", "active_ref_count", "writer_sealed", "capability_usable_until"
          FROM "app"."stage34_lock_object_key_by_id"(${job.objectKeyId}::uuid)
        `;
        const k = keyRows[0];
        if (!k || k.status === ObjectKeyStatus.DELETED) {
          return { action: 'CANCEL' as const, reason: 'KEY_ALREADY_DELETED' };
        }
        if (k.active_ref_count > 0) {
          return {
            action: 'CANCEL' as const,
            reason: 'KEY_RE_REFERENCED_BY_SOURCE',
          };
        }

        const now = new Date();
        if (
          !k.writer_sealed &&
          (!k.capability_usable_until || k.capability_usable_until > now)
        ) {
          return {
            action: 'RETRY' as const,
            reason: 'UPLOAD_CAPABILITY_WINDOW_STILL_OPEN',
          };
        }

        const versions = await tx.$queryRaw<
          Array<{ id: string; version_id: string }>
        >`
          SELECT "id", "version_id"
          FROM "app"."stage34_lock_object_versions_for_key"(${k.id}::uuid)
        `;

        // Verify zero unknown provider entries remain unregistered
        const regSet = new Set(versions.map((v) => v.version_id));
        if (preEnum.entries.some((e) => !regSet.has(e.versionId))) {
          return {
            action: 'RETRY' as const,
            reason: 'UNREGISTERED_PROVIDER_VERSION_DETECTED',
          };
        }

        const holdBlocks = await tx.legalHoldCoverage.count({
          where: {
            objectVersionId: { in: versions.map((v) => v.id) },
            coverageStatus: {
              in: ['ACTIVE', 'RELEASE_PENDING', 'RELEASE_FAILED'],
            },
          },
        });
        if (holdBlocks > 0) {
          await tx.$executeRaw`
            SELECT "app"."stage34_restore_key_active"(${job.bucket}, ${job.objectKey})
          `;
          await tx.objectDeletionJob.updateMany({
            where: {
              id: job.id,
              status: ObjectDeletionJobStatus.PROCESSING,
              leaseToken: job.leaseToken,
            },
            data: {
              status: ObjectDeletionJobStatus.CANCELLED,
              cancelledReason: 'LEGAL_HOLD_COVERAGE_BLOCKS_DELETION',
              cancelledAt: new Date(),
              leaseToken: null,
              leaseExpiresAt: null,
            },
          });
          return { action: 'CANCELLED' as const, reason: 'LEGAL_HOLD_BLOCKED' };
        }

        // Rank 7A (FOR SHARE)
        const breakerRows = await tx.$queryRaw<Array<{ is_tripped: boolean }>>`
          SELECT "is_tripped" FROM "app"."deletion_circuit_breaker"
          WHERE "id" = 1
          FOR SHARE
        `;
        if (breakerRows[0]?.is_tripped) {
          return {
            action: 'RETRY' as const,
            reason: 'DELETION_CIRCUIT_BREAKER_TRIPPED',
          };
        }

        // Rank 7B lease validation
        const jobRows = await tx.$queryRaw<
          Array<{
            status: string;
            lease_token: string | null;
            lease_expires_at: Date | null;
          }>
        >`
          SELECT "status"::text, "lease_token"::text, "lease_expires_at"
          FROM "app"."object_deletion_jobs"
          WHERE "id" = ${job.id}::uuid
          FOR UPDATE
        `;
        const jr = jobRows[0];
        if (
          !jr ||
          jr.status !== ObjectDeletionJobStatus.PROCESSING ||
          jr.lease_token !== job.leaseToken ||
          !jr.lease_expires_at ||
          jr.lease_expires_at <= now
        ) {
          return {
            action: 'RETRY' as const,
            reason: 'DELETION_LEASE_EXPIRED_OR_STALE',
          };
        }

        return {
          action: 'PROCEED' as const,
          writerSealed: k.writer_sealed,
          capabilityUsableUntil: k.capability_usable_until,
          registeredVersionIds: versions.map((v) => v.version_id),
        };
      });

      if (recheck.action === 'CANCEL' || recheck.action === 'CANCELLED') {
        if (recheck.action === 'CANCEL') {
          await this.prisma.objectDeletionJob.updateMany({
            where: { id: job.id, leaseToken: job.leaseToken },
            data: {
              status: ObjectDeletionJobStatus.CANCELLED,
              cancelledReason: recheck.reason,
              cancelledAt: new Date(),
              leaseToken: null,
              leaseExpiresAt: null,
            },
          });
        }
        return 'CANCELLED';
      }

      if (recheck.action === 'RETRY') {
        await this.rescheduleOrFailJob(job, recheck.reason, false);
        return 'RETRY_SCHEDULED';
      }

      // Step 4 (Outside DB): Delete every exact version AND delete marker discovered in S3
      const deletedVersions: string[] = [];
      for (const entry of preEnum.entries) {
        await this.storage.deleteExactObjectVersion({
          bucket: entry.bucket,
          objectKey: entry.objectKey,
          versionId: entry.versionId,
        });
        deletedVersions.push(entry.versionId);
      }

      const markList = [
        ...new Set([...deletedVersions, ...recheck.registeredVersionIds]),
      ];
      if (markList.length > 0) {
        await this.prisma.$executeRaw`
          SELECT "app"."stage34_mark_versions_deleted"(
            ${job.bucket},
            ${job.objectKey},
            ${markList}::text[]
          )
        `;
      }

      // Step 5 (Outside DB): Second independent provider verification confirming zero versions & zero delete markers
      const postVerify = await this.storage.listObjectVersionsComplete({
        bucket: job.bucket,
        objectKey: job.objectKey,
      });

      if (postVerify.entries.length > 0) {
        // Unexpected post-delete version discovered! Fail closed cleanly without marking DELETED.
        await this.prisma.$executeRaw`
          SELECT "app"."stage34_register_object_versions"(
            ${JSON.stringify(
              postVerify.entries.map((e) => ({
                bucket: e.bucket,
                object_key: e.objectKey,
                version_id: e.versionId,
                is_delete_marker: e.isDeleteMarker,
              })),
            )}::jsonb
          )
        `;

        if (recheck.writerSealed) {
          await this.auditService.logSecurityEvent({
            userId: null,
            eventType: SecurityEventType.UNEXPECTED_OBJECT_VERSION,
            severity: SecuritySeverity.CRITICAL,
            description:
              'Unexpected object version detected after purge verification on writer-sealed key; halting purge and tripping circuit breaker.',
            metadata: {
              objectKeyId: job.objectKeyId,
              detectedCount: postVerify.entries.length,
            },
          });
          await this.tripCircuitBreaker(
            'Unexpected post-verification object version on writer-sealed key.',
          );
        }

        await this.rescheduleOrFailJob(
          job,
          'POST_PURGE_VERIFICATION_NON_EMPTY',
          true,
        );
        return 'RETRY_SCHEDULED';
      }

      // Step 5B: Do NOT permanently finalize a staging key as DELETED while within quarantine tombstone grace window
      if (job.bucket === stagingBucket && recheck.capabilityUsableUntil) {
        const tombstoneUntil = new Date(
          recheck.capabilityUsableUntil.getTime() +
            this.stagingTombstoneGraceMs,
        );
        if (tombstoneUntil > new Date()) {
          await this.holdForQuarantineTombstone(job, tombstoneUntil);
          return 'RETRY_SCHEDULED';
        }
      }

      // Step 6 (TX3): Strict 6A -> 6B -> 7A (FOR SHARE) -> 7B finalization to DELETED
      await this.prisma.$executeRaw`
        SELECT "app"."stage34_finalize_key_deleted"(
          ${job.bucket},
          ${job.objectKey},
          ${job.id}::uuid,
          ${job.leaseToken}::uuid
        )
      `;

      await this.resetCircuitBreakerFailureCounter();
      return 'COMPLETED';
    } catch (err) {
      const msg =
        err instanceof Error ? err.message.slice(0, 480) : 'Deletion failure';
      await this.rescheduleOrFailJob(job, msg, true);
      return 'RETRY_SCHEDULED';
    }
  }

  /**
   * Cleans expired, aborted, or promoted staging upload sessions once capabilityUsableUntil <= now().
   */
  async reapExpiredUploadSessions(batchSize = 25): Promise<{
    readonly expiredMarked: number;
    readonly stagingPurgeQueued: number;
  }> {
    const now = new Date();

    // 1. Mark overdue PENDING_UPLOAD sessions EXPIRED
    const expiredRes = await this.prisma.uploadSession.updateMany({
      where: {
        status: UploadSessionStatus.PENDING_UPLOAD,
        presignedExpiresAt: { lte: now },
      },
      data: {
        status: UploadSessionStatus.EXPIRED,
        lastError: 'Upload session presigned window expired before completion.',
      },
    });

    // 2. Find cleanup candidates whose capability window is closed (`capabilityUsableUntil <= now`)
    const candidates = await this.prisma.uploadSession.findMany({
      where: {
        purgedAt: null,
        capabilityUsableUntil: { lte: now },
        status: {
          in: [
            UploadSessionStatus.COMPLETED,
            UploadSessionStatus.ABORTED,
            UploadSessionStatus.EXPIRED,
            UploadSessionStatus.FAILED,
          ],
        },
        stagingObjectKey: { not: null },
      },
      orderBy: { id: 'asc' },
      take: batchSize,
    });

    let stagingPurgeQueued = 0;

    for (const s of candidates) {
      if (!s.stagingBucket || !s.stagingObjectKey) {
        continue;
      }

      if (s.multipartUploadId) {
        await this.storage.abortStagingMultipartUpload({
          objectKey: s.stagingObjectKey,
          uploadId: s.multipartUploadId,
        });
        const mpParts = await this.storage.listMultipartUploadParts({
          objectKey: s.stagingObjectKey,
          uploadId: s.multipartUploadId,
        });
        if (mpParts.exists) {
          continue;
        }
        const remainingMp = await this.storage.listActiveMultipartUploads({
          role: 'STAGING',
          objectKey: s.stagingObjectKey,
        });
        if (remainingMp.length > 0) {
          continue;
        }
      }

      // Lock 3 (and 4 if media holds legacy staging pointer) -> 6A -> 7B cleanly
      const queued = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT "id" FROM "app"."upload_sessions"
          WHERE "id" = ${s.id}::uuid
          FOR UPDATE
        `;
        const fresh = await tx.uploadSession.findUnique({
          where: { id: s.id },
        });
        if (
          !fresh ||
          fresh.purgedAt !== null ||
          !fresh.stagingBucket ||
          !fresh.stagingObjectKey
        ) {
          return false;
        }

        // Lock Rank 4 (property_media) then inspect Rank 6A capability window before mutating pointers
        await tx.$queryRaw`
          SELECT "id" FROM "app"."property_media"
          WHERE "upload_session_id" = ${fresh.id}::uuid
          ORDER BY "id" ASC
          FOR UPDATE
        `;

        const initialKeyRows = await tx.$queryRaw<
          Array<{
            active_ref_count: number;
            status: string;
            writer_sealed: boolean;
            capability_usable_until: Date | null;
          }>
        >`
          SELECT "active_ref_count", "status", "writer_sealed", "capability_usable_until"
          FROM "app"."stage34_lock_object_key"(${fresh.stagingBucket}, ${fresh.stagingObjectKey})
        `;
        const initialKey = initialKeyRows[0];
        if (
          initialKey &&
          !initialKey.writer_sealed &&
          (!initialKey.capability_usable_until ||
            initialKey.capability_usable_until > now)
        ) {
          return false;
        }

        await tx.propertyMedia.updateMany({
          where: {
            uploadSessionId: fresh.id,
            sanitizedObjectKey: { not: null },
            stagingObjectKey: fresh.stagingObjectKey,
          },
          data: {
            stagingBucket: null,
            stagingObjectKey: null,
            stagingVersionId: null,
          },
        });

        await tx.uploadSession.update({
          where: { id: fresh.id },
          data: {
            stagingBucket: null,
            stagingObjectKey: null,
            stagingVersionId: null,
            purgedAt: now,
          },
        });

        const keyRows = await tx.$queryRaw<
          Array<{ active_ref_count: number; status: string }>
        >`
          SELECT "active_ref_count", "status"
          FROM "app"."stage34_lock_object_key"(${fresh.stagingBucket}, ${fresh.stagingObjectKey})
        `;
        if (
          keyRows[0] &&
          keyRows[0].active_ref_count === 0 &&
          keyRows[0].status === 'ACTIVE'
        ) {
          const reason =
            fresh.status === UploadSessionStatus.COMPLETED
              ? ObjectDeletionReason.PROMOTION_STAGING_RETIRED
              : ObjectDeletionReason.ORPHAN_STAGING;
          const keyIdRows = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "app"."stage34_prepare_key_for_deletion"(
              ${fresh.stagingBucket},
              ${fresh.stagingObjectKey}
            ) AS "id"
          `;
          await tx.$executeRaw`
            INSERT INTO "app"."object_deletion_jobs" (
              "object_key_id", "bucket", "object_key", "reason", "status", "updated_at"
            ) VALUES (
              ${keyIdRows[0].id}::uuid,
              ${fresh.stagingBucket},
              ${fresh.stagingObjectKey},
              ${reason}::"app"."ObjectDeletionReason",
              'PENDING'::"app"."ObjectDeletionJobStatus",
              now()
            )
            ON CONFLICT DO NOTHING
          `;
          return true;
        }
        return false;
      });

      if (queued) {
        stagingPurgeQueued += 1;
      }
    }

    return {
      expiredMarked: expiredRes.count,
      stagingPurgeQueued,
    };
  }

  /**
   * Bucket-level version-aware reconciliation for rrjp-staging.
   * Discovers any late single-part PUT or orphaned multipart assembly versions even after tombstone/DELETED,
   * registers exact VersionIds, reopens DELETED keys cleanly to DELETING while preserving active refs & legal holds,
   * and schedules durable RECONCILIATION_ORPHAN cleanup jobs.
   */
  async reconcileStagingBucketOrphans(prefix?: string): Promise<{
    readonly scannedVersionCount: number;
    readonly queuedJobs: number;
  }> {
    const entries = await this.storage.listBucketObjectVersions({
      role: 'STAGING',
      ...(prefix ? { prefix } : {}),
    });

    if (entries.length === 0) {
      return { scannedVersionCount: 0, queuedJobs: 0 };
    }

    await this.prisma.$executeRaw`
      SELECT "app"."stage34_register_object_versions"(
        ${JSON.stringify(
          entries.map((e) => ({
            bucket: e.bucket,
            object_key: e.objectKey,
            version_id: e.versionId,
            is_delete_marker: e.isDeleteMarker,
          })),
        )}::jsonb
      )
    `;

    const uniqueKeys = [...new Set(entries.map((e) => e.objectKey))].sort();
    const stagingBucket = this.storage.getBucketName('STAGING');
    const now = new Date();
    let queuedJobs = 0;

    for (const objectKey of uniqueKeys) {
      const enqueued = await this.prisma.$transaction(async (tx) => {
        const keyRows = await tx.$queryRaw<
          Array<{
            id: string;
            status: string;
            active_ref_count: number;
            writer_sealed: boolean;
            capability_usable_until: Date | null;
          }>
        >`
          SELECT "id", "status", "active_ref_count", "writer_sealed", "capability_usable_until"
          FROM "app"."stage34_lock_object_key"(${stagingBucket}, ${objectKey})
        `;
        const k = keyRows[0];
        if (!k) {
          return false;
        }
        if (k.active_ref_count > 0) {
          return false;
        }
        if (
          !k.writer_sealed &&
          (!k.capability_usable_until || k.capability_usable_until > now)
        ) {
          return false;
        }

        const holdBlocks = await tx.$queryRaw<Array<{ cnt: number }>>`
          SELECT COUNT(*)::integer AS cnt
            FROM "app"."object_versions" ov
            INNER JOIN "app"."legal_hold_coverages" lhc
              ON lhc."object_version_id" = ov."id"
           WHERE ov."object_key_id" = ${k.id}::uuid
             AND lhc."coverage_status" IN (
               'ACTIVE'::"app"."LegalHoldCoverageStatus",
               'RELEASE_PENDING'::"app"."LegalHoldCoverageStatus",
               'RELEASE_FAILED'::"app"."LegalHoldCoverageStatus"
             )
        `;
        if ((holdBlocks[0]?.cnt ?? 0) > 0) {
          return false;
        }

        await tx.$executeRaw`
          SELECT "app"."stage34_reopen_key_for_orphan_cleanup"(
            ${stagingBucket},
            ${objectKey}
          )
        `;

        const inserted = await tx.$executeRaw`
          INSERT INTO "app"."object_deletion_jobs" (
            "object_key_id", "bucket", "object_key", "reason", "status", "updated_at"
          ) VALUES (
            ${k.id}::uuid,
            ${stagingBucket},
            ${objectKey},
            'RECONCILIATION'::"app"."ObjectDeletionReason",
            'PENDING'::"app"."ObjectDeletionJobStatus",
            now()
          )
          ON CONFLICT DO NOTHING
        `;
        return inserted > 0;
      });
      if (enqueued) {
        queuedJobs += 1;
      }
    }

    return {
      scannedVersionCount: entries.length,
      queuedJobs,
    };
  }

  /**
   * Reconciliation Repair using single-leader advisory lock + sequential EXCLUSIVE lock hierarchy (1A..7B).
   */
  async runExclusiveReconciliation(actorUserId: string | null = null): Promise<{
    readonly executed: boolean;
    readonly skippedAlreadyRunning: boolean;
    readonly propertyHoldFlagsFixed: number;
    readonly refCountMismatchesDetected: number;
  }> {
    return this.prisma.$transaction(async (tx) => {
      const adv = await tx.$queryRaw<Array<{ locked: boolean }>>`
        SELECT pg_try_advisory_xact_lock(hashtext('rrjp_stage34_reconciliation')) AS "locked"
      `;
      if (!adv[0]?.locked) {
        return {
          executed: false,
          skippedAlreadyRunning: true,
          propertyHoldFlagsFixed: 0,
          refCountMismatchesDetected: 0,
        };
      }

      await tx.$executeRaw`SET LOCAL lock_timeout = '5000ms'`;
      await tx.$executeRaw`SET LOCAL statement_timeout = '30000ms'`;

      // Canonical EXCLUSIVE acquisition strictly 1A -> 2 -> 3 -> 4 -> 5 -> 6A -> 6B -> 7A -> 7B
      await tx.$executeRaw`LOCK TABLE "app"."properties" IN EXCLUSIVE MODE`;
      await tx.$executeRaw`LOCK TABLE "app"."legal_holds" IN EXCLUSIVE MODE`;
      await tx.$executeRaw`LOCK TABLE "app"."legal_hold_coverages" IN EXCLUSIVE MODE`;
      await tx.$executeRaw`LOCK TABLE "app"."upload_sessions" IN EXCLUSIVE MODE`;
      await tx.$executeRaw`LOCK TABLE "app"."property_media" IN EXCLUSIVE MODE`;
      await tx.$executeRaw`LOCK TABLE "app"."property_documents" IN EXCLUSIVE MODE`;
      await tx.$executeRaw`SELECT "app"."stage34_lock_registry_tables_exclusive"()`;
      await tx.$executeRaw`LOCK TABLE "app"."deletion_circuit_breaker" IN EXCLUSIVE MODE`;
      await tx.$executeRaw`LOCK TABLE "app"."object_deletion_jobs" IN EXCLUSIVE MODE`;

      // 1. Reconcile Property.legalHold cached flags against blocking PROPERTY holds
      const propFixedRows = await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE "app"."properties" p
           SET "legal_hold" = EXISTS (
             SELECT 1 FROM "app"."legal_holds" lh
              WHERE lh."property_id" = p."id"
                AND lh."scope" = 'PROPERTY'::"app"."LegalHoldScope"
                AND lh."status" IN (
                  'ACTIVE'::"app"."LegalHoldStatus",
                  'RELEASE_PENDING'::"app"."LegalHoldStatus",
                  'RELEASE_FAILED'::"app"."LegalHoldStatus"
                )
           ),
               "updated_at" = now()
         WHERE p."legal_hold" IS DISTINCT FROM EXISTS (
             SELECT 1 FROM "app"."legal_holds" lh
              WHERE lh."property_id" = p."id"
                AND lh."scope" = 'PROPERTY'::"app"."LegalHoldScope"
                AND lh."status" IN (
                  'ACTIVE'::"app"."LegalHoldStatus",
                  'RELEASE_PENDING'::"app"."LegalHoldStatus",
                  'RELEASE_FAILED'::"app"."LegalHoldStatus"
                )
           )
        RETURNING p."id"
      `;

      // 2. Compare authoritative slot counts across 3, 4, 5 vs app.object_keys.active_ref_count
      const mismatches = await tx.$queryRaw<
        Array<{ id: string; actual_refs: number; recorded_refs: number }>
      >`
        WITH all_refs AS (
          SELECT "staging_bucket" AS bucket, "staging_object_key" AS object_key FROM "app"."upload_sessions" WHERE "staging_bucket" IS NOT NULL AND "staging_object_key" IS NOT NULL
          UNION ALL
          SELECT "staging_bucket", "staging_object_key" FROM "app"."property_media" WHERE "staging_bucket" IS NOT NULL AND "staging_object_key" IS NOT NULL
          UNION ALL
          SELECT "sanitized_bucket", "sanitized_object_key" FROM "app"."property_media" WHERE "sanitized_bucket" IS NOT NULL AND "sanitized_object_key" IS NOT NULL
          UNION ALL
          SELECT "clean_bucket", "clean_object_key" FROM "app"."property_media" WHERE "clean_bucket" IS NOT NULL AND "clean_object_key" IS NOT NULL
          UNION ALL
          SELECT "pending_clean_bucket", "pending_clean_object_key" FROM "app"."property_media" WHERE "pending_clean_bucket" IS NOT NULL AND "pending_clean_object_key" IS NOT NULL
          UNION ALL
          SELECT "storage_bucket", "object_key" FROM "app"."property_documents" WHERE "storage_bucket" IS NOT NULL AND "object_key" IS NOT NULL
          UNION ALL
          SELECT "derived_sanitized_bucket", "derived_sanitized_object_key" FROM "app"."property_documents" WHERE "derived_sanitized_bucket" IS NOT NULL AND "derived_sanitized_object_key" IS NOT NULL
        ),
        counted AS (
          SELECT bucket, object_key, COUNT(*)::integer AS cnt
          FROM all_refs
          GROUP BY bucket, object_key
        )
        SELECT k."id", COALESCE(c.cnt, 0) AS actual_refs, k."active_ref_count" AS recorded_refs
        FROM "app"."object_keys" k
        LEFT JOIN counted c ON c.bucket = k."bucket" AND c.object_key = k."object_key"
        WHERE k."active_ref_count" <> COALESCE(c.cnt, 0)
      `;

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'STORAGE_REGISTRY_RECONCILIATION_COMPLETED',
          targetType: 'OBJECT_REGISTRY',
          targetId: '00000000-0000-0000-0000-000000000001',
          metadata: {
            propertyHoldFlagsFixed: propFixedRows.length,
            refCountMismatchesDetected: mismatches.length,
          },
        },
        tx,
      );

      return {
        executed: true,
        skippedAlreadyRunning: false,
        propertyHoldFlagsFixed: propFixedRows.length,
        refCountMismatchesDetected: mismatches.length,
      };
    });
  }

  async getCircuitBreakerStatus(actorUserId: string) {
    assertUuid(actorUserId, 'actorUserId');
    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);
    const hasGlobalManage = access.assignments.some(
      (a) =>
        a.roleCode === 'SUPER_ADMIN' &&
        a.permissionCodes.has('property:legal_hold:manage'),
    );
    const hasAdminBranchManage = access.assignments.some(
      (a) =>
        a.permissionCodes.has('property:legal_hold:manage') &&
        a.branchIsActive === true,
    );
    if (!hasGlobalManage && !hasAdminBranchManage) {
      throw new ForbiddenException(
        'Insufficient permission (property:legal_hold:manage) to inspect deletion circuit breaker.',
      );
    }

    const breaker = await this.prisma.deletionCircuitBreaker.findUnique({
      where: { id: 1 },
    });
    const recentFailed = await this.prisma.objectDeletionJob.findMany({
      where: { status: ObjectDeletionJobStatus.FAILED },
      orderBy: { updatedAt: 'desc' },
      take: 20,
      select: {
        id: true,
        reason: true,
        status: true,
        attemptCount: true,
        lastError: true,
        failedAt: true,
      },
    });
    return { breaker, recentFailedJobs: recentFailed };
  }

  async clearCircuitBreaker(params: {
    readonly actorUserId: string;
    readonly dto: ClearCircuitBreakerDto;
    readonly requestMeta?: RequestMeta;
  }) {
    assertUuid(params.actorUserId, 'actorUserId');
    const reason = normalizeRequiredText(params.dto.reason, 'reason', 500);

    const access = await this.authorizationService.getBranchScopedAssignments(
      params.actorUserId,
    );
    const authorized = access.assignments.some(
      (a) =>
        a.permissionCodes.has('property:legal_hold:manage') &&
        (a.isGlobal || a.branchIsActive === true),
    );
    if (!authorized) {
      throw new ForbiddenException(
        'Insufficient active permission (property:legal_hold:manage) to clear circuit breaker.',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      // Rank 7A first
      const rows = await tx.$queryRaw<Array<{ id: number }>>`
        SELECT "id" FROM "app"."deletion_circuit_breaker"
        WHERE "id" = 1
        FOR UPDATE
      `;
      if (!rows[0]) {
        throw new NotFoundException('Circuit breaker singleton row missing.');
      }

      const cleared = await tx.deletionCircuitBreaker.update({
        where: { id: 1 },
        data: {
          isTripped: false,
          consecutiveFailures: 0,
          clearedByUserId: params.actorUserId,
          clearedAt: new Date(),
        },
      });

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: 'DELETION_CIRCUIT_BREAKER_CLEARED',
          targetType: 'DELETION_CIRCUIT_BREAKER',
          targetId: '00000000-0000-0000-0000-000000000001',
          metadata: { reason },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: params.requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return cleared;
    });
  }

  private async holdForQuarantineTombstone(
    job: ClaimedDeletionJob,
    tombstoneUntil: Date,
  ): Promise<void> {
    await this.prisma.objectDeletionJob.updateMany({
      where: {
        id: job.id,
        status: ObjectDeletionJobStatus.PROCESSING,
        leaseToken: job.leaseToken,
      },
      data: {
        status: ObjectDeletionJobStatus.PENDING,
        attemptCount: Math.max(0, job.attemptCount - 1),
        nextAttemptAt: tombstoneUntil,
        leaseToken: null,
        leaseExpiresAt: null,
        lastError: 'QUARANTINE_TOMBSTONE_ACTIVE_WAITING_FOR_LATE_WRITE_HORIZON',
      },
    });
  }

  private async rescheduleOrFailJob(
    job: ClaimedDeletionJob,
    errorMsg: string,
    countTowardsBreaker: boolean,
  ): Promise<void> {
    const now = new Date();
    const exhausted = job.attemptCount >= job.maxAttempts;

    await this.prisma.objectDeletionJob.updateMany({
      where: {
        id: job.id,
        status: ObjectDeletionJobStatus.PROCESSING,
        leaseToken: job.leaseToken,
      },
      data: exhausted
        ? {
            status: ObjectDeletionJobStatus.FAILED,
            failedAt: now,
            leaseToken: null,
            leaseExpiresAt: null,
            lastError: errorMsg.slice(0, 480),
          }
        : {
            status: ObjectDeletionJobStatus.PENDING,
            nextAttemptAt: new Date(
              now.getTime() +
                Math.min(
                  600_000,
                  15_000 * 2 ** Math.max(0, job.attemptCount - 1),
                ),
            ),
            leaseToken: null,
            leaseExpiresAt: null,
            lastError: errorMsg.slice(0, 480),
          },
    });

    if (countTowardsBreaker) {
      await this.recordFailureTowardsBreaker(errorMsg);
    }
  }

  private async recordFailureTowardsBreaker(reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ consecutive_failures: number }>>`
        SELECT "consecutive_failures" FROM "app"."deletion_circuit_breaker"
        WHERE "id" = 1
        FOR UPDATE
      `;
      const next = (rows[0]?.consecutive_failures ?? 0) + 1;
      const shouldTrip = next >= CONSECUTIVE_FAILURE_TRIP_THRESHOLD;
      await tx.deletionCircuitBreaker.update({
        where: { id: 1 },
        data: {
          consecutiveFailures: next,
          ...(shouldTrip
            ? {
                isTripped: true,
                tripReason: `Tripped after ${next} consecutive deletion failures: ${reason.slice(0, 350)}`,
                trippedAt: new Date(),
              }
            : {}),
        },
      });
    });
  }

  private async tripCircuitBreaker(reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "app"."deletion_circuit_breaker"
        WHERE "id" = 1
        FOR UPDATE
      `;
      await tx.deletionCircuitBreaker.update({
        where: { id: 1 },
        data: {
          isTripped: true,
          tripReason: reason.slice(0, 500),
          trippedAt: new Date(),
        },
      });
    });
  }

  private async resetCircuitBreakerFailureCounter(): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "app"."deletion_circuit_breaker"
        WHERE "id" = 1
        FOR UPDATE
      `;
      await tx.deletionCircuitBreaker.updateMany({
        where: { id: 1, isTripped: false, consecutiveFailures: { gt: 0 } },
        data: { consecutiveFailures: 0 },
      });
    });
  }
}
