import { randomUUID } from 'node:crypto';
import {
  type INestApplication,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import argon2 from 'argon2';
import { PDFDocument } from 'pdf-lib';
import pg from 'pg';
import sharp from 'sharp';
import request from 'supertest';
import { type App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { PrismaService } from '../src/database/prisma/prisma.service.js';
import {
  AccountMode,
  AccountStatus,
  LegalHoldCoverageStatus,
  LegalHoldScope,
  LegalHoldStatus,
  ListingPurpose,
  MeasurementSystem,
  ObjectKeyStatus,
  PriceUnit,
  PropertyDocumentType,
  PropertyMediaType,
  UploadSessionStatus,
  UploadTargetKind,
  UserCategory,
} from '../src/generated/prisma/enums.js';
import { LegalHoldService } from '../src/modules/properties/services/legal-hold.service.js';
import { ObjectDeletionService } from '../src/modules/properties/services/object-deletion.service.js';
import { PropertyUploadMediaService } from '../src/modules/properties/services/property-upload-media.service.js';
import {
  OBJECT_STORAGE_PORT,
  type ObjectStoragePort,
} from '../src/modules/properties/storage/object-storage.port.js';

const REQUIRED_DB = 'rishi_property_mig_test' as const;

describe('Stage 3.4.2 Closeout Adversarial Scenarios (Real PostgreSQL, MinIO & ClamAV E2E)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let migratorPool: pg.Pool;
  let storage: ObjectStoragePort;
  let deletionService: ObjectDeletionService;
  let legalHoldService: LegalHoldService;
  let uploadMediaService: PropertyUploadMediaService;

  const runSuffix = randomUUID().slice(0, 8);
  const password = 'StrongCloseoutPassword1!';

  let hqBranchId: string;
  let landTypeId: string;
  let adminHqId: string;
  let ownerToken: string;
  let adminHqToken: string;

  const createdPropertyIds: string[] = [];

  async function login(email: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password })
      .expect(200);
    return (res.body as { accessToken: string }).accessToken;
  }

  async function waitForUploadCompleted(
    propId: string,
    sessionId: string,
    token: string,
  ): Promise<{
    propertyVersion: number;
    media: { id: string } | null;
    document: { id: string } | null;
  }> {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const res = await request(app.getHttpServer())
        .get(`/api/v1/properties/${propId}/uploads/${sessionId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      const body = res.body as {
        status: string;
        propertyVersion: number;
        lastError: string | null;
        media: { id: string } | null;
        document: { id: string } | null;
      };
      if (body.status === 'COMPLETED') {
        return body;
      }
      if (body.status === 'FAILED') {
        throw new Error(`Upload ${sessionId} failed: ${body.lastError}`);
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    throw new Error(`Timed out polling upload session ${sessionId}`);
  }

  beforeAll(async () => {
    const modFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = modFixture.createNestApplication();
    configureApp(app);
    await app.init();

    prisma = app.get(PrismaService);
    const meta = await prisma.verifyDatabaseConnection();
    if (meta.database_name !== REQUIRED_DB) {
      await app.close();
      throw new Error(
        `ABORTING E2E: expected "${REQUIRED_DB}", got "${meta.database_name}".`,
      );
    }

    const migratorUrl = process.env.MIGRATOR_DATABASE_URL?.trim();
    if (!migratorUrl) {
      await app.close();
      throw new Error(
        'MIGRATOR_DATABASE_URL required for E2E time-advance helper.',
      );
    }
    const migratorDb = new URL(migratorUrl).pathname.replace(/^\//, '');
    if (migratorDb !== REQUIRED_DB) {
      await app.close();
      throw new Error(
        `ABORTING E2E: MIGRATOR_DATABASE_URL targets "${migratorDb}".`,
      );
    }
    migratorPool = new pg.Pool({ connectionString: migratorUrl });
    const migCheck = await migratorPool.query<{ db: string }>(
      'SELECT current_database() AS db',
    );
    if (migCheck.rows[0]?.db !== REQUIRED_DB) {
      await migratorPool.end();
      await app.close();
      throw new Error(`Unexpected migrator DB ${migCheck.rows[0]?.db}`);
    }

    storage = app.get<ObjectStoragePort>(OBJECT_STORAGE_PORT);
    deletionService = app.get(ObjectDeletionService);
    legalHoldService = app.get(LegalHoldService);
    uploadMediaService = app.get(PropertyUploadMediaService);

    const hq = await prisma.branch.findUniqueOrThrow({
      where: { code: 'PUNARBAS-HQ' },
    });
    hqBranchId = hq.id;

    const pt = await prisma.propertyType.findFirstOrThrow({
      where: { code: 'RESIDENTIAL_LAND' },
    });
    landTypeId = pt.id;

    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });

    const owner = await prisma.user.create({
      data: {
        email: `s34c-owner-${runSuffix}@rrjp.test`,
        passwordHash,
        userCategory: UserCategory.CUSTOMER,
        status: AccountStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        phoneVerifiedAt: new Date(),
        profile: {
          create: {
            fullName: `Closeout Owner ${runSuffix}`,
            activeMode: AccountMode.SELLER,
          },
        },
      },
    });

    const admin = await prisma.user.create({
      data: {
        email: `s34c-admin-${runSuffix}@rrjp.test`,
        passwordHash,
        userCategory: UserCategory.INTERNAL,
        status: AccountStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        phoneVerifiedAt: new Date(),
        profile: {
          create: {
            fullName: `Closeout Admin ${runSuffix}`,
            activeMode: AccountMode.SELLER,
          },
        },
      },
    });
    adminHqId = admin.id;

    const adminRole = await prisma.role.findUniqueOrThrow({
      where: { code: 'ADMIN' },
    });
    await prisma.userRole.create({
      data: {
        userId: admin.id,
        roleId: adminRole.id,
        branchId: hqBranchId,
        assignedById: admin.id,
      },
    });

    ownerToken = await login(owner.email!);
    adminHqToken = await login(admin.email!);
  }, 60_000);

  afterAll(async () => {
    try {
      for (const pid of createdPropertyIds) {
        const holds = await prisma.legalHoldRecord.findMany({
          where: { propertyId: pid },
          include: { coverages: { include: { objectVersion: true } } },
        });
        for (const h of holds) {
          for (const cov of h.coverages) {
            if (
              cov.objectVersion.bucket ===
              storage.getBucketName('DOCS_EVIDENCE')
            ) {
              await storage
                .putObjectLegalHold({
                  bucket: cov.objectVersion.bucket,
                  objectKey: cov.objectVersion.objectKey,
                  versionId: cov.objectVersion.versionId,
                  status: 'OFF',
                })
                .catch(() => undefined);
            }
          }
        }
      }
    } finally {
      await migratorPool?.end();
      await app?.close();
    }
  });

  it('enforces full H1 {A,B} + H2 {A} adversarial overlap sequence, crash/stale-token safety, and concurrent deletion blocking', async () => {
    const draftRes = await request(app.getHttpServer())
      .post('/api/v1/properties')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        propertyTypeId: landTypeId,
        title: `Adversarial Hold Overlap ${runSuffix}`,
        description: 'Testing H1 {A,B} + H2 {A} partial-overlap release',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '6500000.00',
        priceUnit: PriceUnit.TOTAL,
        parcels: [
          {
            parcelLabel: 'Plot 1',
            measurementSystem: MeasurementSystem.SQ_METER,
            enteredAreaValue: '300',
          },
        ],
      })
      .expect(201);
    const propId = (draftRes.body as { id: string }).id;
    createdPropertyIds.push(propId);
    let version = (draftRes.body as { version: number }).version;

    const samplePdf = Buffer.from(
      await (
        await PDFDocument.create().then((d) => {
          d.addPage([140, 140]);
          return d;
        })
      ).save(),
    );

    const uploadDoc = async (docType: PropertyDocumentType, title: string) => {
      const up = await request(app.getHttpServer())
        .post(`/api/v1/properties/${propId}/uploads`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({
          targetKind: UploadTargetKind.PROPERTY_DOCUMENT,
          declaredDocumentType: docType,
          declaredMimeType: 'application/pdf',
          declaredFileName: `${title.toLowerCase()}.pdf`,
          declaredSizeBytes: samplePdf.byteLength,
          title,
        })
        .expect(201);
      const b = up.body as {
        uploadSessionId: string;
        uploadUrl: string;
        requiredHeaders: Record<string, string>;
      };
      await fetch(b.uploadUrl, {
        method: 'PUT',
        headers: b.requiredHeaders,
        body: new Uint8Array(samplePdf),
      });
      await request(app.getHttpServer())
        .post(
          `/api/v1/properties/${propId}/uploads/${b.uploadSessionId}/complete`,
        )
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({})
        .expect(202);
      const done = await waitForUploadCompleted(
        propId,
        b.uploadSessionId,
        ownerToken,
      );
      version = done.propertyVersion;
      return done.document!.id;
    };

    const docAId = await uploadDoc(PropertyDocumentType.LALPURJA, 'AdvDocA');
    const docBId = await uploadDoc(
      PropertyDocumentType.OWNERSHIP_DEED,
      'AdvDocB',
    );

    const docARec = await prisma.propertyDocument.findUniqueOrThrow({
      where: { id: docAId },
    });
    const docBRec = await prisma.propertyDocument.findUniqueOrThrow({
      where: { id: docBId },
    });

    const verAOrig = await prisma.objectVersionRegistry.findFirstOrThrow({
      where: {
        bucket: docARec.storageBucket!,
        objectKey: docARec.objectKey!,
        versionId: docARec.storageVersionId!,
      },
    });
    const verBOrig = await prisma.objectVersionRegistry.findFirstOrThrow({
      where: {
        bucket: docBRec.storageBucket!,
        objectKey: docBRec.objectKey!,
        versionId: docBRec.storageVersionId!,
      },
    });

    // Apply H1 covering {A, B}
    const h1Apply = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/legal-holds`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        scope: LegalHoldScope.PROPERTY,
        reason: 'Adv Litigation H1 {A,B}',
      })
      .expect(201);
    const h1Id = (h1Apply.body as { hold: { id: string } }).hold.id;
    version += 1; // PROPERTY hold toggles property.legalHold true

    // Step 1 & 2: Request H1 release, forcing provider OFF to succeed for A (all A keys) and fail for B's original key
    const origPutHold = storage.putObjectLegalHold.bind(storage);
    const bOrigKey = docBRec.objectKey!;
    const spy = vi
      .spyOn(storage, 'putObjectLegalHold')
      .mockImplementation(async (input) => {
        if (input.objectKey === bOrigKey && input.status === 'OFF') {
          throw new ServiceUnavailableException(
            'Simulated S3 failure on version B',
          );
        }
        return origPutHold(input);
      });

    try {
      const h1RelRes = await request(app.getHttpServer())
        .post(`/api/v1/admin/properties/${propId}/legal-holds/${h1Id}/release`)
        .set('Authorization', `Bearer ${adminHqToken}`)
        .send({ reason: 'Partial fail test' })
        .expect(200);

      expect(
        (h1RelRes.body as { hold: { status: LegalHoldStatus } }).hold.status,
      ).toBe(LegalHoldStatus.RELEASE_FAILED);

      const h1CovsAfterFail = await prisma.legalHoldCoverage.findMany({
        where: { legalHoldId: h1Id },
      });
      const h1CovA = h1CovsAfterFail.find(
        (c) => c.objectVersionId === verAOrig.id,
      )!;
      const h1CovB = h1CovsAfterFail.find(
        (c) => c.objectVersionId === verBOrig.id,
      )!;
      expect(h1CovA.coverageStatus).toBe(LegalHoldCoverageStatus.RELEASED);
      expect(h1CovB.coverageStatus).toBe(
        LegalHoldCoverageStatus.RELEASE_FAILED,
      );
    } finally {
      spy.mockRestore();
    }

    // Step 3: Apply H2 to A ONLY while H1 still has unresolved B coverage
    const h2Apply = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/legal-holds`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        scope: LegalHoldScope.DOCUMENT,
        propertyDocumentId: docAId,
        reason: 'Adv Dispute H2 {A}',
      })
      .expect(201);
    const h2Id = (h2Apply.body as { hold: { id: string } }).hold.id;

    // Invariant checks: H2 protects A only; B stays RELEASE_FAILED under H1; H1 does NOT become RELEASED
    const h2Covs = await prisma.legalHoldCoverage.findMany({
      where: { legalHoldId: h2Id },
    });
    expect(h2Covs.some((c) => c.objectVersionId === verAOrig.id)).toBe(true);
    expect(h2Covs.some((c) => c.objectVersionId === verBOrig.id)).toBe(false);
    expect(
      (
        await prisma.legalHoldRecord.findUniqueOrThrow({
          where: { id: h1Id },
        })
      ).status,
    ).toBe(LegalHoldStatus.RELEASE_FAILED);

    // Concurrent deletion / archive purge attempts for A and B MUST both block 409!
    await request(app.getHttpServer())
      .delete(`/api/v1/admin/properties/${propId}/documents/${docAId}`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: version,
        reason: 'Blocked A',
        requestPurge: true,
      })
      .expect(409);
    await request(app.getHttpServer())
      .delete(`/api/v1/admin/properties/${propId}/documents/${docBId}`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: version,
        reason: 'Blocked B',
        requestPurge: true,
      })
      .expect(409);
    await deletionService.processPendingDeletionJobs(5);

    // Step 4: Release H2 while H1 still protects B -> H2 releases A cleanly, H1 remains RELEASE_FAILED protecting B!
    const h2RelRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/legal-holds/${h2Id}/release`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({ reason: 'H2 cleared cleanly' })
      .expect(200);
    expect(
      (h2RelRes.body as { hold: { status: LegalHoldStatus } }).hold.status,
    ).toBe(LegalHoldStatus.RELEASED);
    expect(
      await storage.getObjectLegalHold({
        bucket: verAOrig.bucket,
        objectKey: verAOrig.objectKey,
        versionId: verAOrig.versionId,
      }),
    ).toBe('OFF');

    // B is STILL blocked by H1!
    await request(app.getHttpServer())
      .delete(`/api/v1/admin/properties/${propId}/documents/${docBId}`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: version,
        reason: 'Still blocked by unresolved H1-B',
        requestPurge: true,
      })
      .expect(409);

    // Stale worker token protection: old token/generation fails stage34_complete_version_sync (false)
    const staleResult = await prisma.$queryRaw<Array<{ completed: boolean }>>`
      SELECT "app"."stage34_complete_version_sync"(
        ${verBOrig.id}::uuid,
        ${randomUUID()}::uuid,
        ${BigInt(999999)}::bigint,
        'SYNCED',
        'NONE'::"app"."ProviderHoldActualMode",
        'CONFIRMED'::"app"."ProviderHoldSyncCertainty",
        NULL::text,
        false
      ) AS "completed"
    `;
    expect(staleResult[0]?.completed).toBe(false);

    // Step 5 & 6: Concurrent release/retry on H1 + deletion worker concurrency -> H1 becomes RELEASED idempotently, B unlocked
    const [retryA, retryB] = await Promise.all([
      request(app.getHttpServer())
        .post(`/api/v1/admin/properties/${propId}/legal-holds/${h1Id}/release`)
        .set('Authorization', `Bearer ${adminHqToken}`)
        .send({ reason: 'Retry H1 concurrent 1' }),
      legalHoldService.retryLegalHoldSync({
        actorUserId: adminHqId,
        propertyId: propId,
        holdId: h1Id,
      }),
      deletionService.processPendingDeletionJobs(5),
    ]);
    expect(retryA.status).toBe(200);
    expect(retryB.hold.status).toBe(LegalHoldStatus.RELEASED);

    const h1Final = await prisma.legalHoldRecord.findUniqueOrThrow({
      where: { id: h1Id },
      include: { coverages: true },
    });
    expect(h1Final.status).toBe(LegalHoldStatus.RELEASED);
    expect(
      h1Final.coverages.every(
        (c) => c.coverageStatus === LegalHoldCoverageStatus.RELEASED,
      ),
    ).toBe(true);
    expect(
      await storage.getObjectLegalHold({
        bucket: verBOrig.bucket,
        objectKey: verBOrig.objectKey,
        versionId: verBOrig.versionId,
      }),
    ).toBe('OFF');

    const releaseAuditCount = await prisma.auditLog.count({
      where: { targetId: h1Id, action: 'LEGAL_HOLD_RELEASED' },
    });
    expect(releaseAuditCount).toBeGreaterThanOrEqual(1);
  }, 45_000);

  it('verifies HTTP 202 async separation, active-capability staging protection, multipart orphan reaper, and crashed lease recovery', async () => {
    const draftRes = await request(app.getHttpServer())
      .post('/api/v1/properties')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        propertyTypeId: landTypeId,
        title: `Async Worker & Reaper ${runSuffix}`,
        description: 'Testing 202 queue, multipart cleanup, and lease recovery',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '4200000.00',
        priceUnit: PriceUnit.TOTAL,
        parcels: [
          {
            parcelLabel: 'Plot 2',
            measurementSystem: MeasurementSystem.SQ_METER,
            enteredAreaValue: '200',
          },
        ],
      })
      .expect(201);
    const propId = (draftRes.body as { id: string }).id;
    createdPropertyIds.push(propId);

    // 1. Multipart upload orphan session -> active capability prevents premature deletion; expired capability reaps + aborts multipart!
    const mpCreate = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/uploads`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        targetKind: UploadTargetKind.PROPERTY_MEDIA,
        declaredMediaType: PropertyMediaType.IMAGE,
        declaredMimeType: 'image/jpeg',
        declaredFileName: 'abandoned-mp.jpg',
        declaredSizeBytes: 5120,
        useMultipart: true,
        partCount: 2,
      })
      .expect(201);
    const mpSessionId = (mpCreate.body as { uploadSessionId: string })
      .uploadSessionId;
    const mpSessionRow = await prisma.uploadSession.findUniqueOrThrow({
      where: { id: mpSessionId },
    });
    expect(mpSessionRow.multipartUploadId).not.toBeNull();

    // Active capability window blocks reaper from cleaning it
    await deletionService.reapExpiredUploadSessions(20);
    const stillPending = await prisma.uploadSession.findUniqueOrThrow({
      where: { id: mpSessionId },
    });
    expect(stillPending.status).toBe(UploadSessionStatus.PENDING_UPLOAD);
    expect(stillPending.purgedAt).toBeNull();

    // Expire presigned window AND capability window beyond 5m quarantine tombstone grace -> reaper & deletion finalize cleanly
    const pastDate = new Date(Date.now() - 600_000);
    await migratorPool.query(
      `UPDATE app.upload_sessions
         SET presigned_expires_at = $1::timestamptz,
             capability_usable_until = $1::timestamptz,
             updated_at = now()
       WHERE id = $2::uuid`,
      [pastDate, mpSessionId],
    );
    await migratorPool.query(
      `UPDATE app.object_keys
         SET capability_usable_until = $1::timestamptz,
             updated_at = now()
       WHERE bucket = $2 AND object_key = $3`,
      [pastDate, mpSessionRow.stagingBucket!, mpSessionRow.stagingObjectKey!],
    );
    for (let pass = 0; pass < 5; pass += 1) {
      const reapOut = await deletionService.reapExpiredUploadSessions(50);
      const delOut = await deletionService.processPendingDeletionJobs(50);
      if (reapOut.stagingPurgeQueued === 0 && delOut.claimedCount === 0) {
        break;
      }
    }

    const reapedMp = await prisma.uploadSession.findUniqueOrThrow({
      where: { id: mpSessionId },
    });
    expect(reapedMp.status).toBe(UploadSessionStatus.EXPIRED);
    expect(reapedMp.purgedAt).not.toBeNull();

    const activeMpLeft = await storage.listActiveMultipartUploads({
      role: 'STAGING',
      objectKey: mpSessionRow.stagingObjectKey!,
    });
    expect(activeMpLeft).toHaveLength(0);

    const reapedKey = await prisma.objectKeyRegistry.findUniqueOrThrow({
      where: {
        bucket_objectKey: {
          bucket: mpSessionRow.stagingBucket!,
          objectKey: mpSessionRow.stagingObjectKey!,
        },
      },
    });
    expect(reapedKey.status).toBe(ObjectKeyStatus.DELETED);

    // 2. HTTP 202 immediate return & crashed-lease recovery for valid staged image
    const validImg = await sharp({
      create: {
        width: 80,
        height: 60,
        channels: 3,
        background: { r: 20, g: 140, b: 90 },
      },
    })
      .jpeg()
      .toBuffer();

    const up2 = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/uploads`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        targetKind: UploadTargetKind.PROPERTY_MEDIA,
        declaredMediaType: PropertyMediaType.IMAGE,
        declaredMimeType: 'image/jpeg',
        declaredFileName: 'lease-recover.jpg',
        declaredSizeBytes: validImg.byteLength,
      })
      .expect(201);
    const up2Body = up2.body as {
      uploadSessionId: string;
      uploadUrl: string;
      requiredHeaders: Record<string, string>;
    };
    await fetch(up2Body.uploadUrl, {
      method: 'PUT',
      headers: up2Body.requiredHeaders,
      body: new Uint8Array(validImg),
    });

    // Simulate /complete returning 202 Accepted immediately
    const complete202 = await request(app.getHttpServer())
      .post(
        `/api/v1/properties/${propId}/uploads/${up2Body.uploadSessionId}/complete`,
      )
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({})
      .expect(202);
    expect((complete202.body as { status: string }).status).toBe(
      'PROCESSING_PROMOTION',
    );
    expect((complete202.body as { media: unknown }).media).toBeNull();

    // Poll until background worker completes, or simulate expired crashed lease if raced
    const done = await waitForUploadCompleted(
      propId,
      up2Body.uploadSessionId,
      ownerToken,
    );
    expect(done.media).not.toBeNull();

    // Explicitly simulate crashed worker lease on a fresh upload before kick completes
    const up3 = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/uploads`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        targetKind: UploadTargetKind.PROPERTY_MEDIA,
        declaredMediaType: PropertyMediaType.IMAGE,
        declaredMimeType: 'image/jpeg',
        declaredFileName: 'crash-sim.jpg',
        declaredSizeBytes: validImg.byteLength,
      })
      .expect(201);
    const up3Body = up3.body as {
      uploadSessionId: string;
      uploadUrl: string;
      requiredHeaders: Record<string, string>;
    };
    await fetch(up3Body.uploadUrl, {
      method: 'PUT',
      headers: up3Body.requiredHeaders,
      body: new Uint8Array(validImg),
    });
    const up3Head = await storage.headObject({
      bucket: storage.getBucketName('STAGING'),
      objectKey: (
        await prisma.uploadSession.findUniqueOrThrow({
          where: { id: up3Body.uploadSessionId },
        })
      ).stagingObjectKey!,
      credentialScope: 'PROCESSOR',
    });

    // Put session directly into crashed expired PROCESSING_PROMOTION lease (attempt 1 of 3)
    await prisma.uploadSession.update({
      where: { id: up3Body.uploadSessionId },
      data: {
        status: UploadSessionStatus.PROCESSING_PROMOTION,
        stagingVersionId: up3Head!.versionId,
        expectedEtag: up3Head!.etag,
        leaseToken: randomUUID(),
        leaseExpiresAt: new Date(Date.now() - 30_000),
        attemptCount: 1,
      },
    });

    const recoverRes = await uploadMediaService.processQueuedUploadSessions(4);
    expect(recoverRes.completedCount).toBeGreaterThanOrEqual(1);

    const recoveredSession = await prisma.uploadSession.findUniqueOrThrow({
      where: { id: up3Body.uploadSessionId },
    });
    expect(recoveredSession.status).toBe(UploadSessionStatus.COMPLETED);
    expect(recoveredSession.attemptCount).toBe(2);
  }, 45_000);
});
