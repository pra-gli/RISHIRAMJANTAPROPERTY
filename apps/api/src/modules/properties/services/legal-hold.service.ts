import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  LegalHoldCoverageStatus,
  LegalHoldScope,
  LegalHoldStatus,
  ProviderHoldActualMode,
  ProviderHoldDesiredMode,
  ProviderHoldSyncCertainty,
  ProviderHoldSyncStatus,
  SecurityEventType,
  SecuritySeverity,
} from '../../../generated/prisma/enums.js';
import { AuditService } from '../../audit/audit.service.js';
import type { RequestMeta } from '../../auth/auth.service.js';
import { AuthorizationService } from '../../authorization/authorization.service.js';
import type {
  ApplyLegalHoldDto,
  CancelLegalHoldReleaseDto,
  ReleaseLegalHoldDto,
} from '../dto/media-document.dto.js';
import { PropertyAccessPolicy } from '../policies/property-access.policy.js';
import {
  assertUuid,
  lockPropertyForLifecycle,
  normalizeRequiredText,
} from '../policies/property-readiness.helper.js';
import {
  OBJECT_STORAGE_PORT,
  type ObjectStoragePort,
} from '../storage/object-storage.port.js';

const SYNC_LEASE_MS = 15_000;
const MAX_RELEASE_SYNC_ATTEMPTS = 8;

@Injectable()
export class LegalHoldService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Inject(AuthorizationService)
    private readonly authorizationService: AuthorizationService,
    @Inject(PropertyAccessPolicy)
    private readonly accessPolicy: PropertyAccessPolicy,
    @Inject(OBJECT_STORAGE_PORT)
    private readonly storage: ObjectStoragePort,
  ) {}

  async applyLegalHold(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly dto: ApplyLegalHoldDto;
    readonly requestMeta?: RequestMeta;
  }) {
    assertUuid(params.actorUserId, 'actorUserId');
    assertUuid(params.propertyId, 'propertyId');
    const reason = normalizeRequiredText(params.dto.reason, 'reason', 500);

    if (
      params.dto.scope === LegalHoldScope.DOCUMENT &&
      !params.dto.propertyDocumentId
    ) {
      throw new BadRequestException(
        'propertyDocumentId is required for DOCUMENT legal hold.',
      );
    }
    if (
      params.dto.scope === LegalHoldScope.PROPERTY &&
      params.dto.propertyDocumentId
    ) {
      throw new BadRequestException(
        'propertyDocumentId must not be set for PROPERTY legal hold.',
      );
    }

    const access = await this.authorizationService.getBranchScopedAssignments(
      params.actorUserId,
    );

    const propInfo = await this.prisma.property.findUnique({
      where: { id: params.propertyId },
      select: { id: true, branchId: true },
    });
    if (!propInfo) {
      throw new NotFoundException('Property not found.');
    }
    const branch = await this.prisma.branch.findUnique({
      where: { id: propInfo.branchId },
      select: { id: true, isActive: true },
    });
    this.accessPolicy.assertInternalBranchPermission(
      access,
      'property:legal_hold:manage',
      propInfo.branchId,
      branch,
    );

    if (params.dto.idempotencyKey) {
      const existing = await this.prisma.legalHoldRecord.findUnique({
        where: { idempotencyKey: params.dto.idempotencyKey },
        include: { coverages: true },
      });
      if (existing) {
        return {
          idempotentReplay: true,
          hold: this.mapHoldSummary(existing),
        };
      }
    }

    const docsBucket = this.storage.getBucketName('DOCS_EVIDENCE');

    // Bounded re-enumeration passes if concurrent doc uploads attach mid-enumeration
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      // 1. Unlocked pre-enumeration & durable version registration (TX_REG: 6A -> 6B)
      const targetDocs = await this.prisma.propertyDocument.findMany({
        where: {
          propertyId: params.propertyId,
          purgedAt: null,
          ...(params.dto.scope === LegalHoldScope.DOCUMENT
            ? { id: params.dto.propertyDocumentId }
            : {}),
        },
        select: {
          id: true,
          storageBucket: true,
          objectKey: true,
          derivedSanitizedBucket: true,
          derivedSanitizedObjectKey: true,
        },
      });

      if (
        params.dto.scope === LegalHoldScope.DOCUMENT &&
        targetDocs.length === 0
      ) {
        throw new NotFoundException(
          'Target property document not found or already purged.',
        );
      }

      const targetPairs = collectDocumentKeyPairs(targetDocs);
      const enumeratedByKey = new Map<string, string[]>();

      for (const pair of targetPairs) {
        if (pair.bucket === docsBucket) {
          const listing = await this.storage.listObjectVersionsComplete({
            bucket: pair.bucket,
            objectKey: pair.objectKey,
          });
          if (listing.entries.length > 0) {
            await this.prisma.$executeRaw`
              SELECT "app"."stage34_register_object_versions"(
                ${JSON.stringify(
                  listing.entries.map((e) => ({
                    bucket: e.bucket,
                    object_key: e.objectKey,
                    version_id: e.versionId,
                    is_delete_marker: e.isDeleteMarker,
                  })),
                )}::jsonb
              )
            `;
          }
          enumeratedByKey.set(
            `${pair.bucket}\0${pair.objectKey}`,
            listing.entries
              .filter((e) => !e.isDeleteMarker)
              .map((e) => e.versionId),
          );
        } else {
          await this.prisma.$executeRaw`
            SELECT "app"."stage34_register_object_versions"(
              ${JSON.stringify([
                {
                  bucket: pair.bucket,
                  object_key: pair.objectKey,
                  version_id: 'null',
                  is_delete_marker: false,
                },
              ])}::jsonb
            )
          `;
        }
      }

      // 2. TX1: Strict Rank Order 1A -> 2 -> 5 -> 6A -> 6B -> 7B -> 8e (Class B, omits 7A)
      const txOutcome = await this.prisma.$transaction(async (tx) => {
        // Rank 1A
        const property = await lockPropertyForLifecycle(tx, params.propertyId);
        if (
          params.dto.expectedVersion !== undefined &&
          property.version !== params.dto.expectedVersion
        ) {
          throw new ConflictException(
            `Property version conflict: expected ${params.dto.expectedVersion}, found ${property.version}.`,
          );
        }

        // Rank 2
        await tx.$queryRaw`
          SELECT "id" FROM "app"."legal_holds"
          WHERE "property_id" = ${property.id}::uuid
          ORDER BY "id" ASC
          FOR UPDATE
        `;

        // Rank 5
        await tx.$queryRaw`
          SELECT "id" FROM "app"."property_documents"
          WHERE "property_id" = ${property.id}::uuid
          ORDER BY "id" ASC
          FOR UPDATE
        `;
        const lockedDocs = await tx.propertyDocument.findMany({
          where: {
            propertyId: property.id,
            purgedAt: null,
            ...(params.dto.scope === LegalHoldScope.DOCUMENT
              ? { id: params.dto.propertyDocumentId }
              : {}),
          },
          select: {
            id: true,
            storageBucket: true,
            objectKey: true,
            storageVersionId: true,
            derivedSanitizedBucket: true,
            derivedSanitizedObjectKey: true,
            derivedSanitizedVersionId: true,
          },
        });

        const lockedPairs = collectDocumentKeyPairs(lockedDocs).sort((a, b) =>
          `${a.bucket}\0${a.objectKey}`.localeCompare(
            `${b.bucket}\0${b.objectKey}`,
          ),
        );

        // Verify no newly attached doc key was missed during unlocked Step 1 enumeration
        for (const pair of lockedPairs) {
          if (
            pair.bucket === docsBucket &&
            !enumeratedByKey.has(`${pair.bucket}\0${pair.objectKey}`)
          ) {
            return { needsReEnum: true as const };
          }
        }

        const coveredVersionIds: string[] = [];
        const holdKeyStrings: Array<{ bucket: string; objectKey: string }> = [];

        // Rank 6A -> 6B deterministic locking
        for (const pair of lockedPairs) {
          const keyRows = await tx.$queryRaw<
            Array<{ id: string; status: string }>
          >`
            SELECT "id", "status"
            FROM "app"."stage34_lock_object_key"(${pair.bucket}, ${pair.objectKey})
          `;
          const keyRow = keyRows[0];
          if (!keyRow) {
            return { needsReEnum: true as const };
          }
          if (keyRow.status === 'DELETED') {
            throw new ConflictException(
              'Cannot apply legal hold to already purged object key.',
            );
          }
          holdKeyStrings.push(pair);

          const verRows = await tx.$queryRaw<
            Array<{
              id: string;
              version_id: string;
              purge_status: string;
              is_delete_marker: boolean;
            }>
          >`
            SELECT "id", "version_id", "purge_status", "is_delete_marker"
            FROM "app"."stage34_lock_object_versions_for_key"(${keyRow.id}::uuid)
          `;

          if (
            pair.bucket === docsBucket &&
            enumeratedByKey
              .get(`${pair.bucket}\0${pair.objectKey}`)!
              .some((ev) => !verRows.some((vr) => vr.version_id === ev))
          ) {
            return { needsReEnum: true as const };
          }

          for (const vr of verRows) {
            if (!vr.is_delete_marker) {
              if (vr.purge_status === 'DELETED') {
                throw new ConflictException(
                  'Cannot apply legal hold to already purged object version.',
                );
              }
              coveredVersionIds.push(vr.id);
            }
          }
        }

        // Rank 7B: Fail-closed if any deletion job for protected keys is PROCESSING; cancel PENDING
        for (const pair of holdKeyStrings) {
          const jobs = await tx.$queryRaw<
            Array<{ id: string; status: string }>
          >`
            SELECT "id", "status"::text
            FROM "app"."object_deletion_jobs"
            WHERE "bucket" = ${pair.bucket}
              AND "object_key" = ${pair.objectKey}
              AND "status" IN ('PENDING'::"app"."ObjectDeletionJobStatus", 'PROCESSING'::"app"."ObjectDeletionJobStatus")
            ORDER BY "id" ASC
            FOR UPDATE
          `;

          for (const job of jobs) {
            if (job.status === 'PROCESSING') {
              throw new ConflictException(
                'OBJECT_DELETION_IN_PROGRESS: deletion job is currently running for targeted evidence.',
              );
            }
            await tx.objectDeletionJob.update({
              where: { id: job.id },
              data: {
                status: 'CANCELLED',
                cancelledReason: 'LEGAL_HOLD_APPLIED',
                cancelledAt: new Date(),
              },
            });
          }

          await tx.$executeRaw`
            SELECT "app"."stage34_restore_key_active"(${pair.bucket}, ${pair.objectKey})
          `;
        }

        const hold = await tx.legalHoldRecord.create({
          data: {
            propertyId: property.id,
            propertyDocumentId:
              params.dto.scope === LegalHoldScope.DOCUMENT
                ? params.dto.propertyDocumentId!
                : null,
            scope: params.dto.scope,
            status: LegalHoldStatus.ACTIVE,
            reason,
            idempotencyKey: params.dto.idempotencyKey ?? null,
            appliedByUserId: params.actorUserId,
          },
        });

        const distinctVersionIds = [...new Set(coveredVersionIds)].sort();
        const affectedPriorHoldIds = new Set<string>();

        for (const verId of distinctVersionIds) {
          // Supersede any RELEASE_PENDING / RELEASE_FAILED coverage ONLY on THIS version
          const overlappingPending = await tx.legalHoldCoverage.findMany({
            where: {
              objectVersionId: verId,
              coverageStatus: {
                in: [
                  LegalHoldCoverageStatus.RELEASE_PENDING,
                  LegalHoldCoverageStatus.RELEASE_FAILED,
                ],
              },
            },
            select: { id: true, legalHoldId: true },
          });

          if (overlappingPending.length > 0) {
            await tx.legalHoldCoverage.updateMany({
              where: {
                id: { in: overlappingPending.map((c) => c.id) },
              },
              data: {
                coverageStatus: LegalHoldCoverageStatus.RELEASED,
                desiredProviderMode: ProviderHoldDesiredMode.ON,
                supersededByHoldId: hold.id,
                releasedAt: new Date(),
              },
            });
            for (const c of overlappingPending) {
              affectedPriorHoldIds.add(c.legalHoldId);
            }
          }

          await tx.legalHoldCoverage.create({
            data: {
              legalHoldId: hold.id,
              objectVersionId: verId,
              coverageStatus: LegalHoldCoverageStatus.ACTIVE,
              desiredProviderMode: ProviderHoldDesiredMode.ON,
            },
          });
        }

        // Reconcile parent status of any prior holds whose coverages on shared versions were superseded
        for (const priorHoldId of affectedPriorHoldIds) {
          await this.reconcileParentHoldStatusInTx(tx, priorHoldId, null);
        }

        if (distinctVersionIds.length > 0) {
          await tx.$executeRaw`
            SELECT "app"."stage34_recompute_version_hold_intent"(
              ${distinctVersionIds}::uuid[]
            )
          `;
        }

        if (
          params.dto.scope === LegalHoldScope.PROPERTY &&
          !property.legalHold
        ) {
          await tx.property.update({
            where: { id: property.id },
            data: { legalHold: true, version: { increment: 1 } },
          });
        }

        await this.auditService.logAction(
          {
            actorUserId: params.actorUserId,
            action: 'LEGAL_HOLD_APPLIED',
            targetType: 'LEGAL_HOLD',
            targetId: hold.id,
            metadata: {
              propertyId: property.id,
              scope: params.dto.scope,
              propertyDocumentId: params.dto.propertyDocumentId ?? null,
              coveredVersionCount: distinctVersionIds.length,
              reason,
            },
            ipAddress: params.requestMeta?.ipAddress ?? null,
            userAgent: params.requestMeta?.userAgent ?? null,
          },
          tx,
        );

        const fullHold = await tx.legalHoldRecord.findUniqueOrThrow({
          where: { id: hold.id },
          include: { coverages: true },
        });

        return {
          needsReEnum: false as const,
          hold: fullHold,
          coveredVersionIds: distinctVersionIds,
        };
      });

      if (txOutcome.needsReEnum) {
        if (attempt === 2) {
          throw new ConflictException(
            'CONCURRENT_EVIDENCE_MUTATION_RETRY: new evidence attached during legal hold enumeration.',
          );
        }
        continue;
      }

      // 3. Post-Commit Per-Version Provider Synchronization (outside DB locks!)
      const syncResults = await this.syncSpecificVersions(
        txOutcome.coveredVersionIds,
        'legal-hold-apply',
        params.actorUserId,
      );

      const refreshed = await this.prisma.legalHoldRecord.findUniqueOrThrow({
        where: { id: txOutcome.hold.id },
        include: { coverages: { include: { objectVersion: true } } },
      });

      const unconfirmedDocsVersions = refreshed.coverages.filter(
        (c) =>
          c.objectVersion.bucket === docsBucket &&
          c.objectVersion.actualProviderMode !==
            ProviderHoldActualMode.LEGAL_HOLD_ON,
      );

      return {
        idempotentReplay: false,
        hold: this.mapHoldSummary(refreshed),
        dbDeletionBlocked: true,
        providerProtectionComplete: unconfirmedDocsVersions.length === 0,
        syncSummary: syncResults,
      };
    }

    throw new ConflictException('Unable to complete legal hold enumeration.');
  }

  async requestLegalHoldRelease(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly holdId: string;
    readonly dto: ReleaseLegalHoldDto;
    readonly requestMeta?: RequestMeta;
  }) {
    assertUuid(params.actorUserId, 'actorUserId');
    assertUuid(params.propertyId, 'propertyId');
    assertUuid(params.holdId, 'holdId');
    const releaseReason = normalizeRequiredText(
      params.dto.reason,
      'reason',
      500,
    );

    const access = await this.authorizationService.getBranchScopedAssignments(
      params.actorUserId,
    );

    // TX1: Record durable DB release intent without removing S3 Object Lock yet
    const tx1Result = await this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, params.propertyId);
      const branch = await tx.branch.findUnique({
        where: { id: property.branchId },
        select: { id: true, isActive: true },
      });
      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:legal_hold:manage',
        property.branchId,
        branch,
      );

      // Rank 2: Lock holds and coverages deterministically
      await tx.$queryRaw`
        SELECT "id" FROM "app"."legal_holds"
        WHERE "property_id" = ${property.id}::uuid
        ORDER BY "id" ASC
        FOR UPDATE
      `;
      const targetHold = await tx.legalHoldRecord.findUnique({
        where: { id: params.holdId },
        include: { coverages: true },
      });
      if (!targetHold || targetHold.propertyId !== property.id) {
        throw new NotFoundException('Legal hold record not found.');
      }

      if (targetHold.status === LegalHoldStatus.RELEASED) {
        return {
          alreadyReleased: true as const,
          hold: targetHold,
          versionIdsToSync: [] as string[],
        };
      }

      const coveredVersionIds = [
        ...new Set(targetHold.coverages.map((c) => c.objectVersionId)),
      ].sort();

      // Lock co-coverages & Rank 6B versions deterministically before inspecting co-holds
      if (coveredVersionIds.length > 0) {
        await tx.$queryRaw`
          SELECT "id" FROM "app"."legal_hold_coverages"
          WHERE "object_version_id" = ANY(${coveredVersionIds}::uuid[])
          ORDER BY "id" ASC
          FOR UPDATE
        `;
        await tx.$queryRaw`
          SELECT "id" FROM "app"."stage34_lock_object_versions_by_ids"(${coveredVersionIds}::uuid[])
        `;
      }

      const docsBucket = this.storage.getBucketName('DOCS_EVIDENCE');
      const now = new Date();
      const versionRows = await tx.objectVersionRegistry.findMany({
        where: { id: { in: coveredVersionIds } },
      });
      const versionMap = new Map(versionRows.map((v) => [v.id, v]));

      const versionIdsToSync: string[] = [];

      for (const cov of targetHold.coverages) {
        if (cov.coverageStatus === LegalHoldCoverageStatus.RELEASED) {
          continue;
        }
        const ver = versionMap.get(cov.objectVersionId);
        const activeCoHold = await tx.legalHoldCoverage.findFirst({
          where: {
            objectVersionId: cov.objectVersionId,
            legalHoldId: { not: targetHold.id },
            coverageStatus: LegalHoldCoverageStatus.ACTIVE,
          },
          select: { legalHoldId: true },
          orderBy: { id: 'asc' },
        });

        if (
          activeCoHold ||
          !ver ||
          ver.bucket !== docsBucket ||
          ver.isDeleteMarker
        ) {
          // Fast-path ONLY this coverage row; never call S3 OFF while another ACTIVE hold protects it
          await tx.legalHoldCoverage.update({
            where: { id: cov.id },
            data: {
              coverageStatus: LegalHoldCoverageStatus.RELEASED,
              desiredProviderMode: activeCoHold
                ? ProviderHoldDesiredMode.ON
                : ProviderHoldDesiredMode.OFF,
              supersededByHoldId: activeCoHold?.legalHoldId ?? null,
              releasedAt: now,
              lastSyncError: null,
              nextSyncAttemptAt: null,
            },
          });
        } else {
          await tx.legalHoldCoverage.update({
            where: { id: cov.id },
            data: {
              coverageStatus: LegalHoldCoverageStatus.RELEASE_PENDING,
              desiredProviderMode: ProviderHoldDesiredMode.OFF,
              lastSyncError: null,
              nextSyncAttemptAt: null,
            },
          });
          versionIdsToSync.push(cov.objectVersionId);
        }
      }

      await tx.legalHoldRecord.update({
        where: { id: targetHold.id },
        data: {
          status: LegalHoldStatus.RELEASE_PENDING,
          releaseRequestedByUserId:
            targetHold.releaseRequestedByUserId ?? params.actorUserId,
          releaseRequestedAt: targetHold.releaseRequestedAt ?? now,
          releaseReason,
        },
      });

      if (coveredVersionIds.length > 0) {
        await tx.$executeRaw`
          SELECT "app"."stage34_recompute_version_hold_intent"(
            ${coveredVersionIds}::uuid[]
          )
        `;
      }

      const reconciled = await this.reconcileParentHoldStatusInTx(
        tx,
        targetHold.id,
        params.actorUserId,
      );

      await this.syncPropertyLegalHoldFlagInTx(tx, property.id);

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: 'LEGAL_HOLD_RELEASE_REQUESTED',
          targetType: 'LEGAL_HOLD',
          targetId: targetHold.id,
          metadata: {
            propertyId: property.id,
            reason: releaseReason,
            pendingProviderUnlockCount: versionIdsToSync.length,
          },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: params.requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return {
        alreadyReleased: false as const,
        hold: reconciled,
        versionIdsToSync: [...new Set(versionIdsToSync)].sort(),
      };
    });

    if (tx1Result.alreadyReleased) {
      return {
        idempotentReplay: true,
        hold: this.mapHoldSummary(tx1Result.hold),
      };
    }

    // Phase 2 & Phase 3 outside TX1: drive post-commit S3 OFF for versions with desired='OFF'
    if (tx1Result.versionIdsToSync.length > 0) {
      await this.syncSpecificVersions(
        tx1Result.versionIdsToSync,
        'legal-hold-release',
        params.actorUserId,
      );
    }

    const latest = await this.prisma.legalHoldRecord.findUniqueOrThrow({
      where: { id: tx1Result.hold.id },
      include: { coverages: true },
    });

    return {
      idempotentReplay: false,
      hold: this.mapHoldSummary(latest),
    };
  }

  async cancelLegalHoldRelease(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly holdId: string;
    readonly dto: CancelLegalHoldReleaseDto;
    readonly requestMeta?: RequestMeta;
  }) {
    assertUuid(params.actorUserId, 'actorUserId');
    assertUuid(params.propertyId, 'propertyId');
    assertUuid(params.holdId, 'holdId');
    const reason = normalizeRequiredText(params.dto.reason, 'reason', 500);

    const access = await this.authorizationService.getBranchScopedAssignments(
      params.actorUserId,
    );

    const res = await this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, params.propertyId);
      const branch = await tx.branch.findUnique({
        where: { id: property.branchId },
        select: { id: true, isActive: true },
      });
      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:legal_hold:manage',
        property.branchId,
        branch,
      );

      await tx.$queryRaw`
        SELECT "id" FROM "app"."legal_holds"
        WHERE "id" = ${params.holdId}::uuid
        FOR UPDATE
      `;
      const hold = await tx.legalHoldRecord.findUnique({
        where: { id: params.holdId },
        include: { coverages: true },
      });
      if (!hold || hold.propertyId !== property.id) {
        throw new NotFoundException('Legal hold record not found.');
      }

      if (hold.status === LegalHoldStatus.RELEASED) {
        throw new ConflictException(
          'Already RELEASED legal hold cannot have its release cancelled.',
        );
      }

      const unresolvedIds = hold.coverages
        .filter((c) => c.coverageStatus !== LegalHoldCoverageStatus.RELEASED)
        .map((c) => c.objectVersionId);

      await tx.legalHoldCoverage.updateMany({
        where: {
          legalHoldId: hold.id,
          coverageStatus: { not: LegalHoldCoverageStatus.RELEASED },
        },
        data: {
          coverageStatus: LegalHoldCoverageStatus.ACTIVE,
          desiredProviderMode: ProviderHoldDesiredMode.ON,
          lastSyncError: null,
        },
      });

      await tx.legalHoldRecord.update({
        where: { id: hold.id },
        data: {
          status: LegalHoldStatus.ACTIVE,
          cancelledReleaseByUserId: params.actorUserId,
          cancelledReleaseAt: new Date(),
        },
      });

      if (unresolvedIds.length > 0) {
        await tx.$executeRaw`
          SELECT "app"."stage34_recompute_version_hold_intent"(
            ${unresolvedIds}::uuid[]
          )
        `;
      }

      await this.syncPropertyLegalHoldFlagInTx(tx, property.id);

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: 'LEGAL_HOLD_RELEASE_CANCELLED',
          targetType: 'LEGAL_HOLD',
          targetId: hold.id,
          metadata: { propertyId: property.id, reason },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: params.requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return unresolvedIds;
    });

    if (res.length > 0) {
      await this.syncSpecificVersions(
        res,
        'legal-hold-cancel-release',
        params.actorUserId,
      );
    }

    const updated = await this.prisma.legalHoldRecord.findUniqueOrThrow({
      where: { id: params.holdId },
      include: { coverages: true },
    });
    return { hold: this.mapHoldSummary(updated) };
  }

  async retryLegalHoldSync(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly holdId: string;
  }) {
    assertUuid(params.propertyId, 'propertyId');
    assertUuid(params.holdId, 'holdId');
    const access = await this.authorizationService.getBranchScopedAssignments(
      params.actorUserId,
    );
    const property = await this.prisma.property.findUnique({
      where: { id: params.propertyId },
      select: { id: true, branchId: true },
    });
    if (!property) {
      throw new NotFoundException('Property not found.');
    }
    const branch = await this.prisma.branch.findUnique({
      where: { id: property.branchId },
      select: { id: true, isActive: true },
    });
    this.accessPolicy.assertInternalBranchPermission(
      access,
      'property:legal_hold:manage',
      property.branchId,
      branch,
    );

    const txPrepared = await this.prisma.$transaction(async (tx) => {
      const lockedProp = await lockPropertyForLifecycle(tx, params.propertyId);
      await tx.$queryRaw`
        SELECT "id" FROM "app"."legal_holds"
        WHERE "property_id" = ${lockedProp.id}::uuid
        ORDER BY "id" ASC
        FOR UPDATE
      `;
      const hold = await tx.legalHoldRecord.findUnique({
        where: { id: params.holdId },
        include: { coverages: true },
      });
      if (!hold || hold.propertyId !== lockedProp.id) {
        throw new NotFoundException('Legal hold record not found.');
      }
      if (hold.status === LegalHoldStatus.RELEASED) {
        return [] as string[];
      }

      const covVersionIds = [
        ...new Set(hold.coverages.map((c) => c.objectVersionId)),
      ].sort();
      if (covVersionIds.length > 0) {
        await tx.$queryRaw`
          SELECT "id" FROM "app"."legal_hold_coverages"
          WHERE "object_version_id" = ANY(${covVersionIds}::uuid[])
          ORDER BY "id" ASC
          FOR UPDATE
        `;
        await tx.$queryRaw`
          SELECT "id" FROM "app"."stage34_lock_object_versions_by_ids"(${covVersionIds}::uuid[])
        `;
      }

      const docsBucket = this.storage.getBucketName('DOCS_EVIDENCE');
      const verRows = await tx.objectVersionRegistry.findMany({
        where: { id: { in: covVersionIds } },
      });
      const verMap = new Map(verRows.map((v) => [v.id, v]));
      const now = new Date();
      const syncIds: string[] = [];

      for (const cov of hold.coverages) {
        if (cov.coverageStatus === LegalHoldCoverageStatus.RELEASED) {
          continue;
        }
        if (cov.coverageStatus === LegalHoldCoverageStatus.ACTIVE) {
          syncIds.push(cov.objectVersionId);
          continue;
        }
        const activeCoHold = await tx.legalHoldCoverage.findFirst({
          where: {
            objectVersionId: cov.objectVersionId,
            legalHoldId: { not: hold.id },
            coverageStatus: LegalHoldCoverageStatus.ACTIVE,
          },
          select: { legalHoldId: true },
          orderBy: { id: 'asc' },
        });
        const ver = verMap.get(cov.objectVersionId);
        if (
          activeCoHold ||
          !ver ||
          ver.bucket !== docsBucket ||
          ver.isDeleteMarker
        ) {
          await tx.legalHoldCoverage.update({
            where: { id: cov.id },
            data: {
              coverageStatus: LegalHoldCoverageStatus.RELEASED,
              desiredProviderMode: activeCoHold
                ? ProviderHoldDesiredMode.ON
                : ProviderHoldDesiredMode.OFF,
              supersededByHoldId: activeCoHold?.legalHoldId ?? null,
              releasedAt: now,
              lastSyncError: null,
              nextSyncAttemptAt: null,
            },
          });
        } else {
          await tx.legalHoldCoverage.update({
            where: { id: cov.id },
            data: {
              coverageStatus: LegalHoldCoverageStatus.RELEASE_PENDING,
              desiredProviderMode: ProviderHoldDesiredMode.OFF,
              lastSyncError: null,
              nextSyncAttemptAt: null,
            },
          });
          syncIds.push(cov.objectVersionId);
        }
      }

      if (covVersionIds.length > 0) {
        await tx.$executeRaw`
          SELECT "app"."stage34_recompute_version_hold_intent"(
            ${covVersionIds}::uuid[]
          )
        `;
      }
      await this.reconcileParentHoldStatusInTx(tx, hold.id, params.actorUserId);
      await this.syncPropertyLegalHoldFlagInTx(tx, lockedProp.id);
      return [...new Set(syncIds)].sort();
    });

    if (txPrepared.length > 0) {
      await this.syncSpecificVersions(
        txPrepared,
        'legal-hold-manual-retry',
        params.actorUserId,
      );
    }

    const refreshed = await this.prisma.legalHoldRecord.findUniqueOrThrow({
      where: { id: params.holdId },
      include: { coverages: true },
    });
    return { hold: this.mapHoldSummary(refreshed) };
  }

  async listPropertyLegalHolds(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
  }) {
    assertUuid(params.propertyId, 'propertyId');
    const access = await this.authorizationService.getBranchScopedAssignments(
      params.actorUserId,
    );
    const property = await this.prisma.property.findUnique({
      where: { id: params.propertyId },
      select: { id: true, branchId: true },
    });
    if (!property) {
      throw new NotFoundException('Property not found.');
    }
    const branch = await this.prisma.branch.findUnique({
      where: { id: property.branchId },
      select: { id: true, isActive: true },
    });
    this.accessPolicy.assertInternalBranchPermission(
      access,
      'property:legal_hold:manage',
      property.branchId,
      branch,
    );

    const holds = await this.prisma.legalHoldRecord.findMany({
      where: { propertyId: params.propertyId },
      include: { coverages: true },
      orderBy: { appliedAt: 'desc' },
    });
    return { items: holds.map((h) => this.mapHoldSummary(h)) };
  }

  /**
   * Background synchronization worker sweep for unresolved hold coverages & UNVERIFIED_LOCK probes.
   */
  async syncPendingHoldCoverages(batchLimit = 25): Promise<{
    readonly processedVersions: number;
  }> {
    const now = new Date();
    const docsBucket = this.storage.getBucketName('DOCS_EVIDENCE');

    const candidateVersions = await this.prisma.objectVersionRegistry.findMany({
      where: {
        bucket: docsBucket,
        isDeleteMarker: false,
        purgeStatus: 'RETAINED',
        OR: [
          {
            desiredHoldMode: ProviderHoldDesiredMode.ON,
            actualProviderMode: {
              not: ProviderHoldActualMode.LEGAL_HOLD_ON,
            },
          },
          {
            desiredHoldMode: ProviderHoldDesiredMode.OFF,
            legalHoldCoverages: {
              some: {
                OR: [
                  {
                    coverageStatus: LegalHoldCoverageStatus.RELEASE_PENDING,
                  },
                  {
                    coverageStatus: LegalHoldCoverageStatus.RELEASE_FAILED,
                    syncAttemptCount: { lt: MAX_RELEASE_SYNC_ATTEMPTS },
                    OR: [
                      { nextSyncAttemptAt: null },
                      { nextSyncAttemptAt: { lte: now } },
                    ],
                  },
                ],
              },
            },
          },
          {
            syncStatus: ProviderHoldSyncStatus.IN_FLIGHT,
            syncLeaseExpiresAt: { lte: now },
          },
        ],
      },
      select: { id: true },
      take: batchLimit,
      orderBy: [{ bucket: 'asc' }, { objectKey: 'asc' }, { versionId: 'asc' }],
    });

    if (candidateVersions.length === 0) {
      return { processedVersions: 0 };
    }

    await this.syncSpecificVersions(
      candidateVersions.map((v) => v.id),
      'legal-hold-worker',
      null,
    );

    return { processedVersions: candidateVersions.length };
  }

  async syncSpecificVersions(
    versionIds: readonly string[],
    workerId: string,
    actorUserId: string | null,
  ): Promise<
    Array<{
      readonly objectVersionId: string;
      readonly synced: boolean;
      readonly actualMode: ProviderHoldActualMode;
      readonly certainty: ProviderHoldSyncCertainty;
    }>
  > {
    const results: Array<{
      readonly objectVersionId: string;
      readonly synced: boolean;
      readonly actualMode: ProviderHoldActualMode;
      readonly certainty: ProviderHoldSyncCertainty;
    }> = [];

    const docsBucket = this.storage.getBucketName('DOCS_EVIDENCE');
    const uniqueSortedIds = [...new Set(versionIds)].sort();

    for (const versionId of uniqueSortedIds) {
      const claimRows = await this.prisma.$queryRaw<
        Array<{
          claimed: boolean;
          sync_lease_token: string | null;
          claimed_generation: bigint;
          desired_hold_mode: ProviderHoldDesiredMode;
          has_ambiguous_prior_off: boolean;
        }>
      >`
        SELECT * FROM "app"."stage34_claim_version_sync"(
          ${versionId}::uuid,
          ${workerId},
          ${SYNC_LEASE_MS}::integer
        )
      `;

      const claim = claimRows[0];
      if (!claim || !claim.claimed || !claim.sync_lease_token) {
        continue;
      }

      const ver = await this.prisma.objectVersionRegistry.findUnique({
        where: { id: versionId },
      });
      if (!ver) {
        continue;
      }

      if (ver.bucket !== docsBucket || ver.isDeleteMarker) {
        await this.prisma.$executeRaw`
          SELECT "app"."stage34_complete_version_sync"(
            ${ver.id}::uuid,
            ${claim.sync_lease_token}::uuid,
            ${claim.claimed_generation}::bigint,
            'NOT_APPLICABLE',
            'NOT_APPLICABLE'::"app"."ProviderHoldActualMode",
            'CONFIRMED'::"app"."ProviderHoldSyncCertainty",
            NULL::text,
            false
          )
        `;
        continue;
      }

      let outcome!: 'SYNCED' | 'UNKNOWN_OUTCOME' | 'FAILED';
      let actualMode!: ProviderHoldActualMode;
      let certainty!: ProviderHoldSyncCertainty;
      let syncError: string | null = null;
      let driftDetected = false;

      try {
        // Read current S3 state first if UNVERIFIED_LOCK probe or after ambiguous off
        if (claim.desired_hold_mode === ProviderHoldDesiredMode.ON) {
          if (claim.has_ambiguous_prior_off) {
            const preProbe = await this.storage.getObjectLegalHold({
              bucket: ver.bucket,
              objectKey: ver.objectKey,
              versionId: ver.versionId,
            });
            if (
              ver.actualProviderMode ===
                ProviderHoldActualMode.UNVERIFIED_LOCK &&
              preProbe === 'OFF'
            ) {
              driftDetected = true;
            }
          }

          await this.storage.putObjectLegalHold({
            bucket: ver.bucket,
            objectKey: ver.objectKey,
            versionId: ver.versionId,
            status: 'ON',
          });

          const postVerify = await this.storage.getObjectLegalHold({
            bucket: ver.bucket,
            objectKey: ver.objectKey,
            versionId: ver.versionId,
          });

          if (postVerify === 'ON') {
            outcome = 'SYNCED';
            if (claim.has_ambiguous_prior_off) {
              // Honest S3 limitation: do NOT mark CONFIRMED_LOCKED if an ambiguous OFF was in flight!
              actualMode = ProviderHoldActualMode.UNVERIFIED_LOCK;
              certainty = ProviderHoldSyncCertainty.UNVERIFIED;
            } else {
              actualMode = ProviderHoldActualMode.LEGAL_HOLD_ON;
              certainty = ProviderHoldSyncCertainty.CONFIRMED;
            }
          } else {
            outcome = 'FAILED';
            actualMode = ProviderHoldActualMode.NONE;
            certainty = ProviderHoldSyncCertainty.UNVERIFIED;
            syncError = 'Post-write GetObjectLegalHold returned OFF.';
          }
        } else {
          // desired_hold_mode === OFF
          await this.storage.putObjectLegalHold({
            bucket: ver.bucket,
            objectKey: ver.objectKey,
            versionId: ver.versionId,
            status: 'OFF',
          });

          const postVerify = await this.storage.getObjectLegalHold({
            bucket: ver.bucket,
            objectKey: ver.objectKey,
            versionId: ver.versionId,
          });

          if (postVerify === 'OFF') {
            outcome = 'SYNCED';
            actualMode = ProviderHoldActualMode.NONE;
            certainty = ProviderHoldSyncCertainty.CONFIRMED;
          } else {
            outcome = 'FAILED';
            actualMode = ProviderHoldActualMode.LEGAL_HOLD_ON;
            certainty = ProviderHoldSyncCertainty.UNVERIFIED;
            syncError = 'Post-write GetObjectLegalHold returned ON.';
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Provider S3 error';
        syncError = msg.slice(0, 480);
        if (
          err instanceof ServiceUnavailableException ||
          /timeout|abort|ECONNRESET|ETIMEDOUT/i.test(msg)
        ) {
          outcome = 'UNKNOWN_OUTCOME';
          actualMode = ProviderHoldActualMode.UNKNOWN;
          certainty = ProviderHoldSyncCertainty.UNKNOWN;
        } else {
          outcome = 'FAILED';
          actualMode = ProviderHoldActualMode.UNKNOWN;
          certainty = ProviderHoldSyncCertainty.UNVERIFIED;
        }
      }

      if (driftDetected) {
        await this.auditService.logSecurityEvent({
          userId: actorUserId,
          eventType: SecurityEventType.LEGAL_HOLD_DRIFT_DETECTED,
          severity: SecuritySeverity.HIGH,
          description:
            'Unexpected S3 Object Lock OFF drift detected for held object version; re-asserted ON.',
          metadata: {
            objectVersionId: ver.id,
          },
        });
      }

      const completeRows = await this.prisma.$queryRaw<
        Array<{ completed: boolean }>
      >`
        SELECT "app"."stage34_complete_version_sync"(
          ${ver.id}::uuid,
          ${claim.sync_lease_token}::uuid,
          ${claim.claimed_generation}::bigint,
          ${outcome},
          ${actualMode}::"app"."ProviderHoldActualMode",
          ${certainty}::"app"."ProviderHoldSyncCertainty",
          ${syncError}::text,
          false
        ) AS "completed"
      `;

      const committed = Boolean(completeRows[0]?.completed);
      if (committed) {
        await this.finalizeCoverageReleaseAfterSync({
          versionId: ver.id,
          outcome,
          desiredMode: claim.desired_hold_mode,
          syncError,
          actorUserId,
        });
      }

      results.push({
        objectVersionId: ver.id,
        synced: outcome === 'SYNCED' && committed,
        actualMode,
        certainty,
      });
    }

    return results;
  }

  private async finalizeCoverageReleaseAfterSync(params: {
    readonly versionId: string;
    readonly outcome: 'SYNCED' | 'UNKNOWN_OUTCOME' | 'FAILED';
    readonly desiredMode: ProviderHoldDesiredMode;
    readonly syncError: string | null;
    readonly actorUserId: string | null;
  }): Promise<void> {
    if (params.desiredMode !== ProviderHoldDesiredMode.OFF) {
      return;
    }

    const preCoverages = await this.prisma.legalHoldCoverage.findMany({
      where: { objectVersionId: params.versionId },
      select: { legalHold: { select: { propertyId: true } } },
    });
    const sortedPropertyIds = [
      ...new Set(preCoverages.map((c) => c.legalHold.propertyId)),
    ].sort();

    await this.prisma.$transaction(async (tx) => {
      // Strict Canonical Rank Order: 1A (properties) -> 2 (legal_holds -> legal_hold_coverages) -> 6B (object_versions)
      for (const pid of sortedPropertyIds) {
        await lockPropertyForLifecycle(tx, pid);
      }

      if (sortedPropertyIds.length > 0) {
        await tx.$queryRaw`
          SELECT "id" FROM "app"."legal_holds"
          WHERE "property_id" = ANY(${sortedPropertyIds}::uuid[])
          ORDER BY "id" ASC
          FOR UPDATE
        `;
      }

      await tx.$queryRaw`
        SELECT "id" FROM "app"."legal_hold_coverages"
        WHERE "object_version_id" = ${params.versionId}::uuid
        ORDER BY "id" ASC
        FOR UPDATE
      `;

      await tx.$queryRaw`
        SELECT "id" FROM "app"."stage34_lock_object_versions_by_ids"(ARRAY[${params.versionId}::uuid])
      `;

      // Re-verify NO ACTIVE coverage arrived concurrently before releasing coverages
      const activeCount = await tx.legalHoldCoverage.count({
        where: {
          objectVersionId: params.versionId,
          coverageStatus: LegalHoldCoverageStatus.ACTIVE,
        },
      });
      if (activeCount > 0) {
        return;
      }

      const pendingCoverages = await tx.legalHoldCoverage.findMany({
        where: {
          objectVersionId: params.versionId,
          coverageStatus: {
            in: [
              LegalHoldCoverageStatus.RELEASE_PENDING,
              LegalHoldCoverageStatus.RELEASE_FAILED,
            ],
          },
        },
        include: { legalHold: { select: { id: true, propertyId: true } } },
        orderBy: { legalHoldId: 'asc' },
      });

      if (pendingCoverages.length === 0) {
        return;
      }

      const now = new Date();
      const holdIds = [
        ...new Set(pendingCoverages.map((c) => c.legalHoldId)),
      ].sort();
      const affectedPropertyIds = [
        ...new Set([
          ...sortedPropertyIds,
          ...pendingCoverages.map((c) => c.legalHold.propertyId),
        ]),
      ].sort();

      if (params.outcome === 'SYNCED') {
        await tx.legalHoldCoverage.updateMany({
          where: { id: { in: pendingCoverages.map((c) => c.id) } },
          data: {
            coverageStatus: LegalHoldCoverageStatus.RELEASED,
            releasedAt: now,
            lastSyncError: null,
          },
        });
      } else {
        for (const cov of pendingCoverages) {
          const nextAttempts = cov.syncAttemptCount + 1;
          await tx.legalHoldCoverage.update({
            where: { id: cov.id },
            data: {
              coverageStatus: LegalHoldCoverageStatus.RELEASE_FAILED,
              syncAttemptCount: nextAttempts,
              nextSyncAttemptAt: new Date(
                now.getTime() + Math.min(300_000, 15_000 * 2 ** nextAttempts),
              ),
              lastSyncError: params.syncError ?? 'Provider OFF sync failed',
            },
          });
        }
      }

      for (const holdId of holdIds) {
        await this.reconcileParentHoldStatusInTx(
          tx,
          holdId,
          params.actorUserId,
        );
      }

      for (const pid of affectedPropertyIds) {
        await this.syncPropertyLegalHoldFlagInTx(tx, pid);
      }
    });
  }

  private async reconcileParentHoldStatusInTx(
    tx: Prisma.TransactionClient,
    holdId: string,
    releasedByUserId: string | null,
  ) {
    const existingHold = await tx.legalHoldRecord.findUniqueOrThrow({
      where: { id: holdId },
      select: {
        id: true,
        status: true,
        propertyId: true,
        releaseRequestedByUserId: true,
      },
    });

    const coverages = await tx.legalHoldCoverage.findMany({
      where: { legalHoldId: holdId },
      select: { coverageStatus: true },
    });

    const hasActive = coverages.some(
      (c) => c.coverageStatus === LegalHoldCoverageStatus.ACTIVE,
    );
    const hasFailed = coverages.some(
      (c) => c.coverageStatus === LegalHoldCoverageStatus.RELEASE_FAILED,
    );
    const hasPending = coverages.some(
      (c) => c.coverageStatus === LegalHoldCoverageStatus.RELEASE_PENDING,
    );

    let nextStatus: LegalHoldStatus;
    if (hasActive) {
      nextStatus = LegalHoldStatus.ACTIVE;
    } else if (hasFailed) {
      nextStatus = LegalHoldStatus.RELEASE_FAILED;
    } else if (hasPending) {
      nextStatus = LegalHoldStatus.RELEASE_PENDING;
    } else {
      nextStatus = LegalHoldStatus.RELEASED;
    }

    const effectiveReleasedBy =
      releasedByUserId ?? existingHold.releaseRequestedByUserId ?? null;

    const updated = await tx.legalHoldRecord.update({
      where: { id: holdId },
      data: {
        status: nextStatus,
        ...(nextStatus === LegalHoldStatus.RELEASED
          ? {
              releasedAt: new Date(),
              ...(effectiveReleasedBy
                ? { releasedByUserId: effectiveReleasedBy }
                : {}),
            }
          : { releasedAt: null }),
      },
      include: { coverages: true },
    });

    if (
      nextStatus === LegalHoldStatus.RELEASED &&
      existingHold.status !== LegalHoldStatus.RELEASED &&
      effectiveReleasedBy
    ) {
      await this.auditService.logAction(
        {
          actorUserId: effectiveReleasedBy,
          action: 'LEGAL_HOLD_RELEASED',
          targetType: 'LEGAL_HOLD',
          targetId: holdId,
          metadata: {
            propertyId: existingHold.propertyId,
            previousStatus: existingHold.status,
            coverageCount: coverages.length,
          },
        },
        tx,
      );
    }

    return updated;
  }

  private async syncPropertyLegalHoldFlagInTx(
    tx: Prisma.TransactionClient,
    propertyId: string,
  ): Promise<void> {
    const blockingPropertyHoldCount = await tx.legalHoldRecord.count({
      where: {
        propertyId,
        scope: LegalHoldScope.PROPERTY,
        status: {
          in: [
            LegalHoldStatus.ACTIVE,
            LegalHoldStatus.RELEASE_PENDING,
            LegalHoldStatus.RELEASE_FAILED,
          ],
        },
      },
    });

    await tx.property.update({
      where: { id: propertyId },
      data: { legalHold: blockingPropertyHoldCount > 0 },
    });
  }

  private mapHoldSummary(hold: {
    id: string;
    propertyId: string;
    propertyDocumentId: string | null;
    scope: LegalHoldScope;
    status: LegalHoldStatus;
    reason: string;
    appliedAt: Date;
    releaseRequestedAt: Date | null;
    releasedAt: Date | null;
    coverages?: ReadonlyArray<{
      id: string;
      objectVersionId: string;
      coverageStatus: LegalHoldCoverageStatus;
      desiredProviderMode: ProviderHoldDesiredMode;
      supersededByHoldId: string | null;
      lastSyncError: string | null;
    }>;
  }) {
    return {
      id: hold.id,
      propertyId: hold.propertyId,
      propertyDocumentId: hold.propertyDocumentId,
      scope: hold.scope,
      status: hold.status,
      reason: hold.reason,
      appliedAt: hold.appliedAt.toISOString(),
      releaseRequestedAt: hold.releaseRequestedAt?.toISOString() ?? null,
      releasedAt: hold.releasedAt?.toISOString() ?? null,
      coverages: (hold.coverages ?? []).map((c) => ({
        id: c.id,
        objectVersionId: c.objectVersionId,
        coverageStatus: c.coverageStatus,
        desiredProviderMode: c.desiredProviderMode,
        supersededByHoldId: c.supersededByHoldId,
        lastSyncError: c.lastSyncError,
      })),
    };
  }
}

function collectDocumentKeyPairs(
  docs: ReadonlyArray<{
    storageBucket: string | null;
    objectKey: string | null;
    derivedSanitizedBucket: string | null;
    derivedSanitizedObjectKey: string | null;
  }>,
): Array<{ bucket: string; objectKey: string }> {
  const seen = new Map<string, { bucket: string; objectKey: string }>();
  for (const doc of docs) {
    if (doc.storageBucket && doc.objectKey) {
      seen.set(`${doc.storageBucket}\0${doc.objectKey}`, {
        bucket: doc.storageBucket,
        objectKey: doc.objectKey,
      });
    }
    if (doc.derivedSanitizedBucket && doc.derivedSanitizedObjectKey) {
      seen.set(
        `${doc.derivedSanitizedBucket}\0${doc.derivedSanitizedObjectKey}`,
        {
          bucket: doc.derivedSanitizedBucket,
          objectKey: doc.derivedSanitizedObjectKey,
        },
      );
    }
  }
  return [...seen.values()];
}
