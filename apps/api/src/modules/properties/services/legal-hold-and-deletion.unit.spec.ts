import { ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../../database/prisma/prisma.service.js';
import {
  ObjectDeletionReason,
  ProviderHoldActualMode,
  ProviderHoldDesiredMode,
  ProviderHoldSyncCertainty,
  SecurityEventType,
  SecuritySeverity,
} from '../../../generated/prisma/enums.js';
import type { AuditService } from '../../audit/audit.service.js';
import type { AuthorizationService } from '../../authorization/authorization.service.js';
import { PropertyAccessPolicy } from '../policies/property-access.policy.js';
import {
  OBJECT_STORAGE_PORT,
  type ObjectStoragePort,
} from '../storage/object-storage.port.js';
import { LegalHoldService } from './legal-hold.service.js';
import { ObjectDeletionService } from './object-deletion.service.js';

const VER_ID = '00000000-0000-4000-8000-000000000501';
const KEY_ID = '00000000-0000-4000-8000-000000000401';
const JOB_ID = '00000000-0000-4000-8000-000000000601';
const LEASE_TOKEN = '00000000-0000-4000-8000-000000000701';

describe('Stage 3.4 Legal Hold Sync & Object Deletion Edge Cases (Unit)', () => {
  it('marks UNVERIFIED_LOCK and emits SecurityEvent when ambiguous prior OFF overlaps new ON sync', async () => {
    const completeCalls: unknown[] = [];
    const logSecurityEvent = vi.fn(() => Promise.resolve(undefined));

    const prismaMock = {
      $queryRaw: vi.fn((strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('stage34_claim_version_sync')) {
          return Promise.resolve([
            {
              claimed: true,
              sync_lease_token: LEASE_TOKEN,
              claimed_generation: BigInt(4),
              desired_hold_mode: ProviderHoldDesiredMode.ON,
              has_ambiguous_prior_off: true,
            },
          ]);
        }
        if (sql.includes('stage34_complete_version_sync')) {
          completeCalls.push(sql);
          return Promise.resolve([{ completed: true }]);
        }
        return Promise.resolve([]);
      }),
      objectVersionRegistry: {
        findUnique: vi.fn(() =>
          Promise.resolve({
            id: VER_ID,
            bucket: 'rrjp-docs-evidence',
            objectKey: 'docs/p1/doc1/original.pdf',
            versionId: 'v1',
            isDeleteMarker: false,
            actualProviderMode: ProviderHoldActualMode.UNVERIFIED_LOCK,
          }),
        ),
      },
    } as unknown as PrismaService;

    const storageMock: Partial<ObjectStoragePort> = {
      getBucketName: () => 'rrjp-docs-evidence',
      getObjectLegalHold: vi
        .fn()
        .mockResolvedValueOnce('OFF')
        .mockResolvedValueOnce('ON'),
      putObjectLegalHold: vi.fn(() => Promise.resolve(undefined)),
    };

    const service = new LegalHoldService(
      prismaMock,
      {
        logAction: vi.fn(),
        logSecurityEvent,
      } as unknown as AuditService,
      {} as AuthorizationService,
      new PropertyAccessPolicy(),
      storageMock as ObjectStoragePort,
    );

    const res = await service.syncSpecificVersions(
      [VER_ID],
      'test-worker',
      null,
    );

    expect(res[0]).toEqual({
      objectVersionId: VER_ID,
      synced: true,
      actualMode: ProviderHoldActualMode.UNVERIFIED_LOCK,
      certainty: ProviderHoldSyncCertainty.UNVERIFIED,
    });
    expect(logSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: SecurityEventType.LEGAL_HOLD_DRIFT_DETECTED,
        severity: SecuritySeverity.HIGH,
      }),
    );
    expect(completeCalls).toHaveLength(1);
    void OBJECT_STORAGE_PORT;
  });

  it('aborts deletion cleanly without deleting when ListObjectVersions fails or returns unexpected post-purge objects', async () => {
    const deleteCalls: unknown[] = [];
    const jobUpdates: unknown[] = [];
    const breakerUpdates: Array<{ data: { isTripped?: boolean } }> = [];
    const logSecurityEvent = vi.fn(() => Promise.resolve(undefined));

    const txMock = {
      $queryRaw: vi.fn((strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('stage34_lock_object_key_by_id')) {
          return Promise.resolve([
            {
              id: KEY_ID,
              status: 'DELETING',
              active_ref_count: 0,
              writer_sealed: true,
              capability_usable_until: new Date(0),
            },
          ]);
        }
        if (sql.includes('stage34_lock_object_versions_for_key')) {
          return Promise.resolve([{ id: VER_ID, version_id: 'v1' }]);
        }
        if (sql.includes('FROM "app"."deletion_circuit_breaker"')) {
          return Promise.resolve([
            { is_tripped: false, consecutive_failures: 0 },
          ]);
        }
        if (sql.includes('FROM "app"."object_deletion_jobs"')) {
          return Promise.resolve([
            {
              status: 'PROCESSING',
              lease_token: LEASE_TOKEN,
              lease_expires_at: new Date(Date.now() + 30_000),
            },
          ]);
        }
        return Promise.resolve([]);
      }),
      legalHoldCoverage: { count: vi.fn(() => Promise.resolve(0)) },
      deletionCircuitBreaker: {
        update: vi.fn((arg: { data: { isTripped?: boolean } }) => {
          breakerUpdates.push(arg);
          return Promise.resolve(arg);
        }),
      },
    };

    const prismaMock = {
      $transaction: vi.fn((fn: (tx: unknown) => Promise<unknown>) =>
        fn(txMock),
      ),
      $executeRaw: vi.fn(() => Promise.resolve(1)),
      objectVersionRegistry: {
        findMany: vi.fn(() =>
          Promise.resolve([{ versionId: 'v1', isDeleteMarker: false }]),
        ),
      },
      objectDeletionJob: {
        updateMany: vi.fn((arg: unknown) => {
          jobUpdates.push(arg);
          return Promise.resolve({ count: 1 });
        }),
      },
    } as unknown as PrismaService;

    const failingListStorage: Partial<ObjectStoragePort> = {
      getBucketName: () => 'rrjp-staging',
      listObjectVersionsComplete: vi
        .fn()
        .mockRejectedValue(
          new ServiceUnavailableException('Malformed pagination marker'),
        ),
      deleteExactObjectVersion: vi.fn(() => {
        deleteCalls.push(true);
        return Promise.resolve({
          deleted: true,
          alreadyAbsent: false,
          deleteMarkerCreated: false,
        });
      }),
    };

    const delServiceFail = new ObjectDeletionService(
      prismaMock,
      { logSecurityEvent } as unknown as AuditService,
      {} as AuthorizationService,
      new PropertyAccessPolicy(),
      failingListStorage as ObjectStoragePort,
    );

    const outcome1 = await delServiceFail.executeSingleDeletionJob({
      id: JOB_ID,
      objectKeyId: KEY_ID,
      bucket: 'rrjp-docs-evidence',
      objectKey: 'docs/p1/d1/orig.pdf',
      reason: ObjectDeletionReason.DOCUMENT_PURGE,
      leaseToken: LEASE_TOKEN,
      attemptCount: 1,
      maxAttempts: 5,
    });
    expect(outcome1).toBe('RETRY_SCHEDULED');
    expect(deleteCalls).toHaveLength(0);

    const postVerifyUnexpectedStorage: Partial<ObjectStoragePort> = {
      getBucketName: () => 'rrjp-staging',
      listObjectVersionsComplete: vi
        .fn()
        .mockResolvedValueOnce({
          bucket: 'rrjp-docs-evidence',
          objectKey: 'docs/p1/d1/orig.pdf',
          complete: true,
          entries: [
            {
              bucket: 'rrjp-docs-evidence',
              objectKey: 'docs/p1/d1/orig.pdf',
              versionId: 'v1',
              isDeleteMarker: false,
              isLatest: true,
              lastModified: new Date(),
              sizeBytes: 100,
            },
          ],
        })
        .mockResolvedValueOnce({
          bucket: 'rrjp-docs-evidence',
          objectKey: 'docs/p1/d1/orig.pdf',
          complete: true,
          entries: [
            {
              bucket: 'rrjp-docs-evidence',
              objectKey: 'docs/p1/d1/orig.pdf',
              versionId: 'v_rogue',
              isDeleteMarker: false,
              isLatest: true,
              lastModified: new Date(),
              sizeBytes: 100,
            },
          ],
        }),
      deleteExactObjectVersion: vi.fn(() =>
        Promise.resolve({
          deleted: true,
          alreadyAbsent: false,
          deleteMarkerCreated: false,
        }),
      ),
    };

    const delServiceRogue = new ObjectDeletionService(
      prismaMock,
      { logSecurityEvent } as unknown as AuditService,
      {} as AuthorizationService,
      new PropertyAccessPolicy(),
      postVerifyUnexpectedStorage as ObjectStoragePort,
    );

    const outcome2 = await delServiceRogue.executeSingleDeletionJob({
      id: JOB_ID,
      objectKeyId: KEY_ID,
      bucket: 'rrjp-docs-evidence',
      objectKey: 'docs/p1/d1/orig.pdf',
      reason: ObjectDeletionReason.DOCUMENT_PURGE,
      leaseToken: LEASE_TOKEN,
      attemptCount: 1,
      maxAttempts: 5,
    });
    expect(outcome2).toBe('RETRY_SCHEDULED');
    expect(logSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: SecurityEventType.UNEXPECTED_OBJECT_VERSION,
        severity: SecuritySeverity.CRITICAL,
      }),
    );
    expect(breakerUpdates.some((b) => b.data.isTripped === true)).toBe(true);
  });

  it('keeps parent hold RELEASE_FAILED while B fails OFF even when A succeeded OFF and co-hold H2 supersedes/releases A, and ignores stale worker tokens', async () => {
    const verAId = '00000000-0000-4000-8000-000000000511';
    const verBId = '00000000-0000-4000-8000-000000000512';
    const h1Id = '00000000-0000-4000-8000-000000000811';
    const h2Id = '00000000-0000-4000-8000-000000000812';
    const covH1A = '00000000-0000-4000-8000-000000000911';
    const covH1B = '00000000-0000-4000-8000-000000000912';
    const covH2A = '00000000-0000-4000-8000-000000000913';

    const covState = new Map<
      string,
      {
        id: string;
        legalHoldId: string;
        objectVersionId: string;
        coverageStatus: string;
        desiredProviderMode: ProviderHoldDesiredMode;
        supersededByHoldId: string | null;
        syncAttemptCount: number;
        lastSyncError: string | null;
        releasedAt: Date | null;
      }
    >([
      [
        covH1A,
        {
          id: covH1A,
          legalHoldId: h1Id,
          objectVersionId: verAId,
          coverageStatus: 'RELEASED',
          desiredProviderMode: ProviderHoldDesiredMode.OFF,
          supersededByHoldId: null,
          syncAttemptCount: 0,
          lastSyncError: null,
          releasedAt: new Date(),
        },
      ],
      [
        covH1B,
        {
          id: covH1B,
          legalHoldId: h1Id,
          objectVersionId: verBId,
          coverageStatus: 'RELEASE_FAILED',
          desiredProviderMode: ProviderHoldDesiredMode.OFF,
          supersededByHoldId: null,
          syncAttemptCount: 1,
          lastSyncError: 'Provider OFF failed on B',
          releasedAt: null,
        },
      ],
      [
        covH2A,
        {
          id: covH2A,
          legalHoldId: h2Id,
          objectVersionId: verAId,
          coverageStatus: 'RELEASE_PENDING',
          desiredProviderMode: ProviderHoldDesiredMode.OFF,
          supersededByHoldId: null,
          syncAttemptCount: 0,
          lastSyncError: null,
          releasedAt: null,
        },
      ],
    ]);

    const holdState = new Map<
      string,
      {
        id: string;
        propertyId: string;
        status: string;
        releaseRequestedByUserId: string | null;
        releasedAt: Date | null;
      }
    >([
      [
        h1Id,
        {
          id: h1Id,
          propertyId: VER_ID,
          status: 'RELEASE_FAILED',
          releaseRequestedByUserId: VER_ID,
          releasedAt: null,
        },
      ],
      [
        h2Id,
        {
          id: h2Id,
          propertyId: VER_ID,
          status: 'RELEASE_PENDING',
          releaseRequestedByUserId: VER_ID,
          releasedAt: null,
        },
      ],
    ]);

    const txMock = {
      $queryRaw: vi.fn((strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('stage34_lock_object_versions_by_ids')) {
          return Promise.resolve([{ id: verAId }]);
        }
        return Promise.resolve([]);
      }),
      $executeRaw: vi.fn(() => Promise.resolve(0)),
      property: {
        findUnique: vi.fn(() => Promise.resolve({ id: VER_ID, version: 1 })),
        update: vi.fn(() => Promise.resolve({})),
      },
      legalHoldCoverage: {
        count: vi.fn(({ where }: { where: { objectVersionId: string } }) =>
          Promise.resolve(
            [...covState.values()].filter(
              (c) =>
                c.objectVersionId === where.objectVersionId &&
                c.coverageStatus === 'ACTIVE',
            ).length,
          ),
        ),
        findMany: vi.fn(
          ({
            where,
          }: {
            where: {
              legalHoldId?: string;
              objectVersionId?: string;
              coverageStatus?: { in: string[] };
            };
          }) =>
            Promise.resolve(
              [...covState.values()]
                .filter((c) => {
                  if (
                    where.legalHoldId &&
                    c.legalHoldId !== where.legalHoldId
                  ) {
                    return false;
                  }
                  if (
                    where.objectVersionId &&
                    c.objectVersionId !== where.objectVersionId
                  ) {
                    return false;
                  }
                  if (
                    where.coverageStatus?.in &&
                    !where.coverageStatus.in.includes(c.coverageStatus)
                  ) {
                    return false;
                  }
                  return true;
                })
                .map((c) => ({
                  ...c,
                  legalHold: {
                    id: c.legalHoldId,
                    propertyId: holdState.get(c.legalHoldId)!.propertyId,
                  },
                })),
            ),
        ),
        updateMany: vi.fn(
          ({
            where,
            data,
          }: {
            where: { id: { in: string[] } };
            data: Partial<{ coverageStatus: string; releasedAt: Date | null }>;
          }) => {
            for (const id of where.id.in) {
              const row = covState.get(id);
              if (row) {
                Object.assign(row, data);
              }
            }
            return Promise.resolve({ count: where.id.in.length });
          },
        ),
      },
      legalHoldRecord: {
        findUniqueOrThrow: vi.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve(holdState.get(where.id)!),
        ),
        update: vi.fn(
          ({
            where,
            data,
          }: {
            where: { id: string };
            data: Partial<{ status: string; releasedAt: Date | null }>;
          }) => {
            const h = holdState.get(where.id)!;
            Object.assign(h, data);
            return Promise.resolve({
              ...h,
              coverages: [...covState.values()].filter(
                (c) => c.legalHoldId === where.id,
              ),
            });
          },
        ),
        count: vi.fn(() => Promise.resolve(0)),
      },
    };

    const prismaMock = {
      $transaction: vi.fn((fn: (tx: unknown) => Promise<unknown>) =>
        fn(txMock),
      ),
      $queryRaw: vi.fn((strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('stage34_claim_version_sync')) {
          return Promise.resolve([
            {
              claimed: true,
              sync_lease_token: LEASE_TOKEN,
              claimed_generation: BigInt(2),
              desired_hold_mode: ProviderHoldDesiredMode.OFF,
              has_ambiguous_prior_off: false,
            },
          ]);
        }
        if (sql.includes('stage34_complete_version_sync')) {
          // Return true on A release, then false on stale token test
          return Promise.resolve([{ completed: completeReturnValue }]);
        }
        return Promise.resolve([]);
      }),
      objectVersionRegistry: {
        findUnique: vi.fn(() =>
          Promise.resolve({
            id: verAId,
            bucket: 'rrjp-docs-evidence',
            objectKey: 'docs/p1/a.pdf',
            versionId: 'verA',
            isDeleteMarker: false,
            actualProviderMode: ProviderHoldActualMode.LEGAL_HOLD_ON,
          }),
        ),
      },
      legalHoldCoverage: {
        findMany: vi.fn(() =>
          Promise.resolve([{ legalHold: { propertyId: VER_ID } }]),
        ),
      },
    } as unknown as PrismaService;

    let completeReturnValue = true;
    const service = new LegalHoldService(
      prismaMock,
      {
        logAction: vi.fn(),
        logSecurityEvent: vi.fn(),
      } as unknown as AuditService,
      {} as AuthorizationService,
      new PropertyAccessPolicy(),
      {
        getBucketName: () => 'rrjp-docs-evidence',
        putObjectLegalHold: vi.fn(() => Promise.resolve(undefined)),
        getObjectLegalHold: vi.fn(() => Promise.resolve('OFF')),
      } as unknown as ObjectStoragePort,
    );

    // Finalizing OFF for A releases ONLY H2 (which covers A), while H1 stays RELEASE_FAILED because B is still RELEASE_FAILED
    await service.syncSpecificVersions([verAId], 'worker-a', VER_ID);
    expect(covState.get(covH2A)!.coverageStatus).toBe('RELEASED');
    expect(holdState.get(h2Id)!.status).toBe('RELEASED');
    expect(covState.get(covH1B)!.coverageStatus).toBe('RELEASE_FAILED');
    expect(holdState.get(h1Id)!.status).toBe('RELEASE_FAILED');

    // Stale worker whose complete_version_sync returns false must NEVER flip coverage status
    completeReturnValue = false;
    covState.get(covH1B)!.coverageStatus = 'RELEASE_PENDING';
    await service.syncSpecificVersions([verAId], 'stale-worker', VER_ID);
    expect(covState.get(covH1B)!.coverageStatus).toBe('RELEASE_PENDING');
  });
});
