import { ConflictException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../../database/prisma/prisma.service.js';
import {
  FileScanStatus,
  MediaModerationStatus,
  MediaProcessingStatus,
  ObjectDeletionJobStatus,
  ObjectDeletionReason,
  PropertyMediaType,
  PublicationStatus,
  TransactionStatus,
  UploadSessionStatus,
  UploadTargetKind,
  UserCategory,
  AccountStatus,
} from '../../../generated/prisma/enums.js';
import type { AuditService } from '../../audit/audit.service.js';
import type { AuthorizationService } from '../../authorization/authorization.service.js';
import { PropertyAccessPolicy } from '../policies/property-access.policy.js';
import { PropertyLifecyclePolicy } from '../policies/property-lifecycle.policy.js';
import type { DocumentProcessorService } from '../processing/document-processor.service.js';
import type { MediaProcessorService } from '../processing/media-processor.service.js';
import { Stage34RetentionPolicyService } from '../processing/retention-policy.js';
import type { ObjectStoragePort } from '../storage/object-storage.port.js';
import { ObjectDeletionService } from './object-deletion.service.js';
import { PropertyUploadMediaService } from './property-upload-media.service.js';

const PROP_ID = '00000000-0000-4000-8000-000000000101';
const USER_ID = '00000000-0000-4000-8000-000000000201';
const SESSION_ID = '00000000-0000-4000-8000-000000000301';
const KEY_ID = '00000000-0000-4000-8000-000000000401';
const JOB_ID = '00000000-0000-4000-8000-000000000601';
const LEASE_TOKEN = '00000000-0000-4000-8000-000000000701';

function createConfig(): ConfigService {
  const map: Record<string, unknown> = {
    'storage.presignedUploadTtlSeconds': 900,
    'storage.presignedDownloadTtlSeconds': 120,
    'mediaDocs.schedulerEnabled': false, // worker invoked explicitly to test deterministic TX1->External->TX2 order
    'mediaDocs.processingConcurrency': 2,
    'mediaDocs.uploadPromotionLeaseMs': 60_000,
    'mediaDocs.uploadPromotionMaxAttempts': 3,
    'mediaDocs.mediaProcessingTimeoutMs': 30_000,
    'mediaDocs.pdfCdrTimeoutMs': 45_000,
    'mediaDocs.stagingTombstoneGraceMs': 300_000,
  };
  return { get: (k: string) => map[k] } as unknown as ConfigService;
}

describe('Stage 3.4.2 Upload Ordering & Staging Safety Gate (Unit)', () => {
  it('enforces exact TX1 -> external multipart/HeadObject/scan/promote -> TX2 execution order', async () => {
    const trace: string[] = [];
    let sessionStatus: UploadSessionStatus = UploadSessionStatus.PENDING_UPLOAD;
    let leaseToken: string | null = null;
    let leaseExpiresAt: Date | null = null;
    let stagingVersionId: string | null = null;
    let expectedEtag: string | null = null;

    const prismaMock = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        const res = await fn({
          $queryRaw: vi.fn((strings: TemplateStringsArray) => {
            const sql = strings.join('');
            if (sql.includes('FROM "app"."properties"')) {
              trace.push('LOCK_PROPERTY');
            } else if (sql.includes('FROM "app"."upload_sessions"')) {
              if (sql.includes('FOR UPDATE SKIP LOCKED')) {
                trace.push('CLAIM_WORKER_SKIP_LOCKED');
                return Promise.resolve([{ id: SESSION_ID, attempt_count: 0 }]);
              }
              trace.push('LOCK_UPLOAD_SESSION');
            }
            return Promise.resolve([]);
          }),
          $executeRaw: vi.fn(() => Promise.resolve(0)),
          user: {
            findUnique: vi.fn(() =>
              Promise.resolve({
                id: USER_ID,
                userCategory: UserCategory.CUSTOMER,
                status: AccountStatus.ACTIVE,
                deletedAt: null,
              }),
            ),
          },
          property: {
            findUnique: vi.fn(() =>
              Promise.resolve({
                id: PROP_ID,
                ownerUserId: USER_ID,
                branchId: '00000000-0000-4000-8000-000000000009',
                publicationStatus: PublicationStatus.DRAFT,
                transactionStatus: TransactionStatus.NONE,
                version: 1,
                deletedAt: null,
                legalHold: false,
                expiryCycleSeq: 0,
              }),
            ),
            update: vi.fn(() => Promise.resolve({ version: 2 })),
          },
          uploadSession: {
            findUnique: vi.fn(() =>
              Promise.resolve({
                id: SESSION_ID,
                propertyId: PROP_ID,
                uploadedByUserId: USER_ID,
                targetKind: UploadTargetKind.PROPERTY_MEDIA,
                declaredMediaType: PropertyMediaType.IMAGE,
                declaredMimeType: 'image/jpeg',
                declaredSizeBytes: 1024,
                stagingBucket: 'rrjp-staging',
                stagingObjectKey: 'staging/p/s/k.jpg',
                multipartUploadId: 'mp-123',
                presignedExpiresAt: new Date(Date.now() + 60_000),
                capabilityUsableUntil: new Date(Date.now() + 90_000),
                status: sessionStatus,
                leaseToken,
                leaseExpiresAt,
                stagingVersionId,
                expectedEtag,
                isCover: false,
                sortOrder: 0,
                altText: null,
              }),
            ),
            update: vi.fn(
              ({ data }: { data: Partial<Record<string, unknown>> }) => {
                if (data.status === UploadSessionStatus.PROCESSING_PROMOTION) {
                  sessionStatus = UploadSessionStatus.PROCESSING_PROMOTION;
                  trace.push('TX1_CLAIM_PROCESSING_PROMOTION');
                }
                if (data.leaseToken) {
                  leaseToken = data.leaseToken as string;
                  leaseExpiresAt = data.leaseExpiresAt as Date;
                  trace.push('WORKER_LEASE_ASSIGNED');
                }
                if (data.status === UploadSessionStatus.COMPLETED) {
                  sessionStatus = UploadSessionStatus.COMPLETED;
                  trace.push('TX2_ATTACH_AND_COMPLETE');
                }
                return Promise.resolve({
                  id: SESSION_ID,
                  status: sessionStatus,
                });
              },
            ),
          },
          propertyMedia: {
            create: vi.fn(() =>
              Promise.resolve({
                id: '00000000-0000-4000-8000-000000000999',
                propertyId: PROP_ID,
                mediaType: PropertyMediaType.IMAGE,
                mimeType: 'image/jpeg',
                fileSizeBytes: 512,
                widthPx: 80,
                heightPx: 60,
                scanStatus: FileScanStatus.CLEAN,
                processingStatus: MediaProcessingStatus.PROCESSED,
                moderationStatus: MediaModerationStatus.PENDING,
                exifStripped: true,
                isCover: false,
                sortOrder: 0,
                altText: null,
                sanitizedObjectKey: 'media/san.jpg',
                cleanObjectKey: null,
                createdAt: new Date(),
                updatedAt: new Date(),
              }),
            ),
          },
          propertyStatusHistory: { create: vi.fn() },
        });
        return res;
      }),
      uploadSession: {
        findUnique: vi.fn(() =>
          Promise.resolve({
            id: SESSION_ID,
            propertyId: PROP_ID,
            uploadedByUserId: USER_ID,
            targetKind: UploadTargetKind.PROPERTY_MEDIA,
            declaredMediaType: PropertyMediaType.IMAGE,
            declaredMimeType: 'image/jpeg',
            declaredSizeBytes: 1024,
            stagingBucket: 'rrjp-staging',
            stagingObjectKey: 'staging/p/s/k.jpg',
            multipartUploadId: 'mp-123',
            status: sessionStatus,
            leaseToken,
            leaseExpiresAt,
            stagingVersionId,
            expectedEtag,
          }),
        ),
        updateMany: vi.fn(
          ({
            data,
          }: {
            data: { stagingVersionId?: string; expectedEtag?: string };
          }) => {
            if (data.stagingVersionId) {
              stagingVersionId = data.stagingVersionId;
              expectedEtag = data.expectedEtag ?? null;
              trace.push('PIN_STAGING_VERSION');
            }
            return Promise.resolve({ count: 1 });
          },
        ),
      },
    } as unknown as PrismaService;

    const storageMock: Partial<ObjectStoragePort> = {
      getBucketName: () => 'rrjp-media-vault',
      completeStagingMultipartUpload: vi.fn(() => {
        trace.push('EXT_COMPLETE_MULTIPART');
        return Promise.resolve({ versionId: 'v-mp-1', etag: 'etag-1' });
      }),
      headObject: vi.fn(() => {
        trace.push('EXT_HEAD_OBJECT');
        return Promise.resolve({
          bucket: 'rrjp-staging',
          objectKey: 'staging/p/s/k.jpg',
          versionId: 'v-mp-1',
          etag: 'etag-1',
          contentLength: 512,
          contentType: 'image/jpeg',
        });
      }),
      readExactObjectVersionBytes: vi.fn(() => {
        trace.push('EXT_READ_BYTES');
        return Promise.resolve(Buffer.from('jpeg'));
      }),
      putServerObject: vi.fn(() => {
        trace.push('EXT_PROMOTE_DEST');
        return Promise.resolve({ versionId: 'v-dest-1', etag: 'dest-etag' });
      }),
    };

    const mediaProcMock = {
      processImageBuffer: vi.fn(() => {
        trace.push('EXT_SCAN_PROCESS');
        return Promise.resolve({
          sanitizedBuffer: Buffer.from('clean'),
          outputMimeType: 'image/jpeg',
          outputExtension: 'jpg',
          widthPx: 80,
          heightPx: 60,
          originalSha256Hex: 'a'.repeat(64),
          sanitizedSha256Hex: 'b'.repeat(64),
          exifStripped: true,
          provenance: {},
        });
      }),
    } as unknown as MediaProcessorService;

    const cfg = createConfig();
    const service = new PropertyUploadMediaService(
      prismaMock,
      cfg,
      { logAction: vi.fn() } as unknown as AuditService,
      {} as AuthorizationService,
      new PropertyAccessPolicy(),
      new PropertyLifecyclePolicy(new PropertyAccessPolicy()),
      storageMock as ObjectStoragePort,
      mediaProcMock,
      {} as DocumentProcessorService,
      new Stage34RetentionPolicyService(cfg),
    );

    const accepted = await service.completeUploadSession({
      actorUserId: USER_ID,
      propertyId: PROP_ID,
      uploadSessionId: SESSION_ID,
      dto: { parts: [{ partNumber: 1, etag: 'etag-1' }] },
      mode: 'OWNER',
    });
    expect(accepted.status).toBe(UploadSessionStatus.PROCESSING_PROMOTION);

    // Strictly ZERO external S3/processing calls occurred during TX1!
    expect(trace).toEqual([
      'LOCK_PROPERTY',
      'LOCK_UPLOAD_SESSION',
      'TX1_CLAIM_PROCESSING_PROMOTION',
    ]);

    const workerRes = await service.processQueuedUploadSessions(2);
    expect(workerRes.completedCount).toBe(1);

    expect(trace).toEqual([
      'LOCK_PROPERTY',
      'LOCK_UPLOAD_SESSION',
      'TX1_CLAIM_PROCESSING_PROMOTION',
      'CLAIM_WORKER_SKIP_LOCKED',
      'WORKER_LEASE_ASSIGNED',
      'EXT_COMPLETE_MULTIPART',
      'EXT_HEAD_OBJECT',
      'PIN_STAGING_VERSION',
      'EXT_READ_BYTES',
      'EXT_SCAN_PROCESS',
      'EXT_PROMOTE_DEST',
      'LOCK_PROPERTY',
      'LOCK_UPLOAD_SESSION',
      'TX2_ATTACH_AND_COMPLETE',
    ]);
  });

  it('rejects stale worker TX2 finalization when lease expired or was reclaimed', async () => {
    const expiredLeaseSession = {
      id: SESSION_ID,
      propertyId: PROP_ID,
      uploadedByUserId: USER_ID,
      status: UploadSessionStatus.PROCESSING_PROMOTION,
      leaseToken: LEASE_TOKEN,
      leaseExpiresAt: new Date(Date.now() - 5_000), // already expired!
      isCover: false,
      sortOrder: 0,
      altText: null,
    };
    const prismaMock = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn(() => Promise.resolve([])),
          property: {
            findUnique: vi.fn(() =>
              Promise.resolve({
                id: PROP_ID,
                ownerUserId: USER_ID,
                branchId: '00000000-0000-4000-8000-000000000009',
                publicationStatus: PublicationStatus.DRAFT,
                transactionStatus: TransactionStatus.NONE,
                version: 1,
                deletedAt: null,
                legalHold: false,
                expiryCycleSeq: 0,
              }),
            ),
          },
          uploadSession: {
            findUnique: vi.fn(() => Promise.resolve(expiredLeaseSession)),
          },
          propertyMedia: { create: vi.fn() },
        }),
      ),
    } as unknown as PrismaService;

    const cfg = createConfig();
    const service = new PropertyUploadMediaService(
      prismaMock,
      cfg,
      { logAction: vi.fn() } as unknown as AuditService,
      {} as AuthorizationService,
      new PropertyAccessPolicy(),
      new PropertyLifecyclePolicy(new PropertyAccessPolicy()),
      {} as ObjectStoragePort,
      {} as MediaProcessorService,
      {} as DocumentProcessorService,
      new Stage34RetentionPolicyService(cfg),
    );

    const finalizeInternal = service as unknown as {
      finalizeMediaAttachmentInTx2(
        input: Record<string, unknown>,
      ): Promise<unknown>;
    };

    await expect(
      finalizeInternal.finalizeMediaAttachmentInTx2({
        actorUserId: USER_ID,
        propertyId: PROP_ID,
        sessionId: SESSION_ID,
        leaseToken: LEASE_TOKEN,
        mediaId: 'm1',
        mediaType: PropertyMediaType.IMAGE,
        stagingVersionId: 'v1',
        expectedEtag: null,
        originalSha256Hex: 'a'.repeat(64),
        sanitizedBucket: 'rrjp-media-vault',
        sanitizedObjectKey: 'k',
        sanitizedVersionId: 'v2',
        sanitizedSha256Hex: 'b'.repeat(64),
        outputMimeType: 'image/jpeg',
        sanitizedSizeBytes: 100,
        widthPx: 10,
        heightPx: 10,
        provenance: {},
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('prevents premature DELETED finalization inside quarantine tombstone grace window and enforces ListParts verification', async () => {
    const finalizedCalls: unknown[] = [];
    const jobUpdates: Array<{ data: Record<string, unknown> }> = [];
    const futureExpiry = new Date(Date.now() - 10_000); // capability closed 10s ago, 290s of 300s tombstone left

    const txMock = {
      $queryRaw: vi.fn((strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('stage34_lock_object_key_by_id')) {
          return Promise.resolve([
            {
              id: KEY_ID,
              status: 'DELETING',
              active_ref_count: 0,
              writer_sealed: false,
              capability_usable_until: futureExpiry,
            },
          ]);
        }
        if (sql.includes('stage34_lock_object_versions_for_key')) {
          return Promise.resolve([{ id: 'ver-1', version_id: 'v1' }]);
        }
        if (sql.includes('FROM "app"."deletion_circuit_breaker"')) {
          return Promise.resolve([{ is_tripped: false }]);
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
    };

    const prismaMock = {
      $transaction: vi.fn((fn: (tx: unknown) => Promise<unknown>) =>
        fn(txMock),
      ),
      $executeRaw: vi.fn((strings: TemplateStringsArray) => {
        if (strings.join('').includes('stage34_finalize_key_deleted')) {
          finalizedCalls.push(true);
        }
        return Promise.resolve(1);
      }),
      uploadSession: {
        findFirst: vi.fn(() => Promise.resolve(null)),
      },
      objectVersionRegistry: {
        findMany: vi.fn(() =>
          Promise.resolve([{ versionId: 'v1', isDeleteMarker: false }]),
        ),
      },
      objectDeletionJob: {
        updateMany: vi.fn((arg: { data: Record<string, unknown> }) => {
          jobUpdates.push(arg);
          return Promise.resolve({ count: 1 });
        }),
      },
    } as unknown as PrismaService;

    const storageMock: Partial<ObjectStoragePort> = {
      getBucketName: () => 'rrjp-staging',
      listActiveMultipartUploads: vi.fn(() => Promise.resolve([])),
      listObjectVersionsComplete: vi
        .fn()
        .mockResolvedValueOnce({
          bucket: 'rrjp-staging',
          objectKey: 'staging/p/s/late.jpg',
          complete: true,
          entries: [
            {
              bucket: 'rrjp-staging',
              objectKey: 'staging/p/s/late.jpg',
              versionId: 'v1',
              isDeleteMarker: false,
              isLatest: true,
              lastModified: new Date(),
              sizeBytes: 50,
            },
          ],
        })
        .mockResolvedValueOnce({
          bucket: 'rrjp-staging',
          objectKey: 'staging/p/s/late.jpg',
          complete: true,
          entries: [],
        }),
      deleteExactObjectVersion: vi.fn(() =>
        Promise.resolve({
          deleted: true,
          alreadyAbsent: false,
          deleteMarkerCreated: false,
        }),
      ),
    };

    const deletionService = new ObjectDeletionService(
      prismaMock,
      { logSecurityEvent: vi.fn() } as unknown as AuditService,
      {} as AuthorizationService,
      new PropertyAccessPolicy(),
      storageMock as ObjectStoragePort,
      createConfig(),
    );

    const out = await deletionService.executeSingleDeletionJob({
      id: JOB_ID,
      objectKeyId: KEY_ID,
      bucket: 'rrjp-staging',
      objectKey: 'staging/p/s/late.jpg',
      reason: ObjectDeletionReason.ORPHAN_STAGING,
      leaseToken: LEASE_TOKEN,
      attemptCount: 1,
      maxAttempts: 5,
    });

    expect(out).toBe('RETRY_SCHEDULED');
    expect(finalizedCalls).toHaveLength(0);
    expect(jobUpdates[0]?.data.status).toBe(ObjectDeletionJobStatus.PENDING);
    expect(jobUpdates[0]?.data.lastError).toContain('QUARANTINE_TOMBSTONE');
  });
});
