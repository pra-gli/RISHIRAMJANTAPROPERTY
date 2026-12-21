import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import argon2 from 'argon2';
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
  ListingPurpose,
  MeasurementSystem,
  ObjectKeyStatus,
  PriceUnit,
  PropertyMediaType,
  UploadSessionStatus,
  UploadTargetKind,
  UserCategory,
} from '../src/generated/prisma/enums.js';
import { ObjectDeletionService } from '../src/modules/properties/services/object-deletion.service.js';
import { PropertyUploadMediaService } from '../src/modules/properties/services/property-upload-media.service.js';
import {
  OBJECT_STORAGE_PORT,
  type ObjectStoragePort,
} from '../src/modules/properties/storage/object-storage.port.js';

const REQUIRED_DB = 'rishi_property_mig_test' as const;

describe('Stage 3.4.2 Final Upload Ordering & Staging Deletion Safety Gates (E2E)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let migratorPool: pg.Pool;
  let storage: ObjectStoragePort;
  let deletionService: ObjectDeletionService;
  let uploadMediaService: PropertyUploadMediaService;

  const runSuffix = randomUUID().slice(0, 8);
  const password = 'StrongUploadGatePassword1!';
  let landTypeId: string;
  let ownerToken: string;

  async function waitForCompleted(
    propId: string,
    sessionId: string,
    token: string,
  ): Promise<{ media: { id: string } | null }> {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const res = await request(app.getHttpServer())
        .get(`/api/v1/properties/${propId}/uploads/${sessionId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      const body = res.body as {
        status: string;
        lastError: string | null;
        media: { id: string } | null;
      };
      if (body.status === 'COMPLETED') {
        return body;
      }
      if (body.status === 'FAILED') {
        throw new Error(`Upload failed unexpectedly: ${body.lastError}`);
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    throw new Error(`Timed out waiting for session ${sessionId}`);
  }

  async function makeDraftProperty(): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/api/v1/properties')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        propertyTypeId: landTypeId,
        title: `Upload Safety Gate ${runSuffix}-${randomUUID().slice(0, 4)}`,
        description: 'Testing upload ordering & staging deletion safety',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '5000000.00',
        priceUnit: PriceUnit.TOTAL,
        parcels: [
          {
            parcelLabel: 'Plot U',
            measurementSystem: MeasurementSystem.SQ_METER,
            enteredAreaValue: '200',
          },
        ],
      })
      .expect(201);
    return (res.body as { id: string }).id;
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
      throw new Error('MIGRATOR_DATABASE_URL required');
    }
    const parsedDb = new URL(migratorUrl).pathname.replace(/^\//, '');
    if (parsedDb !== REQUIRED_DB) {
      await app.close();
      throw new Error(`ABORTING E2E: wrong migrator DB "${parsedDb}".`);
    }
    migratorPool = new pg.Pool({ connectionString: migratorUrl });
    const migCheck = await migratorPool.query<{ db: string }>(
      'SELECT current_database() AS db',
    );
    if (migCheck.rows[0]?.db !== REQUIRED_DB) {
      throw new Error(`Unexpected DB ${migCheck.rows[0]?.db}`);
    }

    storage = app.get<ObjectStoragePort>(OBJECT_STORAGE_PORT);
    deletionService = app.get(ObjectDeletionService);
    uploadMediaService = app.get(PropertyUploadMediaService);

    const pt = await prisma.propertyType.findFirstOrThrow({
      where: { code: 'RESIDENTIAL_LAND' },
    });
    landTypeId = pt.id;

    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    const owner = await prisma.user.create({
      data: {
        email: `s34gate-${runSuffix}@rrjp.test`,
        passwordHash,
        userCategory: UserCategory.CUSTOMER,
        status: AccountStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        phoneVerifiedAt: new Date(),
        profile: {
          create: {
            fullName: `Gate Owner ${runSuffix}`,
            activeMode: AccountMode.SELLER,
          },
        },
      },
    });

    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: owner.email!, password })
      .expect(200);
    ownerToken = (loginRes.body as { accessToken: string }).accessToken;
  }, 60_000);

  afterAll(async () => {
    await migratorPool?.end();
    await app?.close();
  });

  it('enforces TX1-before-S3 ordering, serializes concurrent /complete and /abort races, and recovers post-multipart crash safely', async () => {
    const propId = await makeDraftProperty();
    const img = await sharp({
      create: {
        width: 64,
        height: 64,
        channels: 3,
        background: { r: 60, g: 130, b: 200 },
      },
    })
      .jpeg()
      .toBuffer();

    // A. Prove TX1 committed PROCESSING_PROMOTION BEFORE external headObject/completeStagingMultipartUpload runs
    const up1 = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/uploads`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        targetKind: UploadTargetKind.PROPERTY_MEDIA,
        declaredMediaType: PropertyMediaType.IMAGE,
        declaredMimeType: 'image/jpeg',
        declaredFileName: 'order-check.jpg',
        declaredSizeBytes: img.byteLength,
      })
      .expect(201);
    const b1 = up1.body as {
      uploadSessionId: string;
      uploadUrl: string;
      requiredHeaders: Record<string, string>;
    };
    await fetch(b1.uploadUrl, {
      method: 'PUT',
      headers: b1.requiredHeaders,
      body: new Uint8Array(img),
    });

    let dbStatusWhenHeadCalled: string | null = null;
    const origHead = storage.headObject.bind(storage);
    const headSpy = vi
      .spyOn(storage, 'headObject')
      .mockImplementation(async (input) => {
        if (input.objectKey.includes('order-check.jpg')) {
          const row = await prisma.uploadSession.findUnique({
            where: { id: b1.uploadSessionId },
            select: { status: true },
          });
          dbStatusWhenHeadCalled = row?.status ?? null;
        }
        return origHead(input);
      });

    try {
      await request(app.getHttpServer())
        .post(
          `/api/v1/properties/${propId}/uploads/${b1.uploadSessionId}/complete`,
        )
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({})
        .expect(202);

      await waitForCompleted(propId, b1.uploadSessionId, ownerToken);
      expect(dbStatusWhenHeadCalled).toBe(
        UploadSessionStatus.PROCESSING_PROMOTION,
      );
    } finally {
      headSpy.mockRestore();
    }

    // B. Two concurrent /complete requests -> strictly one wins TX1 (202), second gets 409 Conflict
    const up2 = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/uploads`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        targetKind: UploadTargetKind.PROPERTY_MEDIA,
        declaredMediaType: PropertyMediaType.IMAGE,
        declaredMimeType: 'image/jpeg',
        declaredFileName: 'race-complete.jpg',
        declaredSizeBytes: img.byteLength,
      })
      .expect(201);
    const b2 = up2.body as {
      uploadSessionId: string;
      uploadUrl: string;
      requiredHeaders: Record<string, string>;
    };
    await fetch(b2.uploadUrl, {
      method: 'PUT',
      headers: b2.requiredHeaders,
      body: new Uint8Array(img),
    });

    const [r1, r2] = await Promise.all([
      request(app.getHttpServer())
        .post(
          `/api/v1/properties/${propId}/uploads/${b2.uploadSessionId}/complete`,
        )
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ completionIdempotencyKey: `key-a-${randomUUID()}` }),
      request(app.getHttpServer())
        .post(
          `/api/v1/properties/${propId}/uploads/${b2.uploadSessionId}/complete`,
        )
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ completionIdempotencyKey: `key-b-${randomUUID()}` }),
    ]);
    const raceStatuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(raceStatuses).toEqual([202, 409]);
    await waitForCompleted(propId, b2.uploadSessionId, ownerToken);

    // C. Completion racing with abort -> mutual serialization (one wins, one gets 409 Conflict)
    const up3 = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/uploads`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        targetKind: UploadTargetKind.PROPERTY_MEDIA,
        declaredMediaType: PropertyMediaType.IMAGE,
        declaredMimeType: 'image/jpeg',
        declaredFileName: 'race-abort.jpg',
        declaredSizeBytes: img.byteLength,
      })
      .expect(201);
    const b3 = up3.body as {
      uploadSessionId: string;
      uploadUrl: string;
      requiredHeaders: Record<string, string>;
    };
    await fetch(b3.uploadUrl, {
      method: 'PUT',
      headers: b3.requiredHeaders,
      body: new Uint8Array(img),
    });

    const [compRace, abortRace] = await Promise.all([
      request(app.getHttpServer())
        .post(
          `/api/v1/properties/${propId}/uploads/${b3.uploadSessionId}/complete`,
        )
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({}),
      request(app.getHttpServer())
        .post(
          `/api/v1/properties/${propId}/uploads/${b3.uploadSessionId}/abort`,
        )
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ reason: 'Concurrent abort race' }),
    ]);
    if (compRace.status === 202) {
      expect(abortRace.status).toBe(409);
      await waitForCompleted(propId, b3.uploadSessionId, ownerToken);
    } else {
      expect(abortRace.status).toBe(200);
      expect(compRace.status).toBe(409);
    }

    // D. Crash after multipart completion (prior worker assembled parts in MinIO, crashed before DB stagingVersionId update)
    const bigPart = Buffer.concat([img, Buffer.alloc(64)]);
    const mpInit = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/uploads`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        targetKind: UploadTargetKind.PROPERTY_MEDIA,
        declaredMediaType: PropertyMediaType.IMAGE,
        declaredMimeType: 'image/jpeg',
        declaredFileName: 'mp-crash-recover.jpg',
        declaredSizeBytes: bigPart.byteLength,
        useMultipart: true,
        partCount: 1,
      })
      .expect(201);
    const mpBody = mpInit.body as {
      uploadSessionId: string;
      uploadId: string;
      partUrls: Array<{ partNumber: number; url: string }>;
    };

    const partPut = await fetch(mpBody.partUrls[0].url, {
      method: 'PUT',
      body: new Uint8Array(bigPart),
    });
    expect(partPut.status).toBe(200);
    const etag = partPut.headers.get('etag')!;
    const mpRowBefore = await prisma.uploadSession.findUniqueOrThrow({
      where: { id: mpBody.uploadSessionId },
    });

    // Simulate external CompleteMultipartUpload already completed before DB lease crashed (stagingVersionId still null!)
    await storage.completeStagingMultipartUpload({
      objectKey: mpRowBefore.stagingObjectKey!,
      uploadId: mpBody.uploadId,
      parts: [{ partNumber: 1, etag }],
    });

    await prisma.uploadSession.update({
      where: { id: mpBody.uploadSessionId },
      data: {
        status: UploadSessionStatus.PROCESSING_PROMOTION,
        stagingVersionId: null,
        leaseToken: randomUUID(),
        leaseExpiresAt: new Date(Date.now() - 10_000),
        attemptCount: 1,
      },
    });

    const recoverOut = await uploadMediaService.processQueuedUploadSessions(5);
    expect(recoverOut.completedCount).toBeGreaterThanOrEqual(1);
    const recoveredMp = await prisma.uploadSession.findUniqueOrThrow({
      where: { id: mpBody.uploadSessionId },
    });
    expect(recoveredMp.status).toBe(UploadSessionStatus.COMPLETED);
    expect(recoveredMp.stagingVersionId).not.toBeNull();
  }, 45_000);

  it('prevents premature DELETED during single-part quarantine tombstone, discovers & deletes late PUT versions, and verifies multipart abort + ListParts retry', async () => {
    const propId = await makeDraftProperty();
    const img = await sharp({
      create: {
        width: 48,
        height: 48,
        channels: 3,
        background: { r: 210, g: 90, b: 40 },
      },
    })
      .jpeg()
      .toBuffer();

    // 1. Single-part presigned PUT tombstone hold-off + late PUT write discovery
    const upSingle = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/uploads`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        targetKind: UploadTargetKind.PROPERTY_MEDIA,
        declaredMediaType: PropertyMediaType.IMAGE,
        declaredMimeType: 'image/jpeg',
        declaredFileName: 'late-put-tombstone.jpg',
        declaredSizeBytes: img.byteLength,
      })
      .expect(201);
    const sBody = upSingle.body as {
      uploadSessionId: string;
      uploadUrl: string;
      requiredHeaders: Record<string, string>;
    };
    const sRow = await prisma.uploadSession.findUniqueOrThrow({
      where: { id: sBody.uploadSessionId },
    });

    // Advance clock just past capabilityUsableUntil (within 300s tombstone grace!)
    const withinTombstone = new Date(Date.now() - 30_000);
    await migratorPool.query(
      `UPDATE app.upload_sessions
         SET presigned_expires_at = $1::timestamptz,
             capability_usable_until = $1::timestamptz,
             updated_at = now()
       WHERE id = $2::uuid`,
      [withinTombstone, sBody.uploadSessionId],
    );
    await migratorPool.query(
      `UPDATE app.object_keys
         SET capability_usable_until = $1::timestamptz,
             updated_at = now()
       WHERE bucket = $2 AND object_key = $3`,
      [withinTombstone, sRow.stagingBucket!, sRow.stagingObjectKey!],
    );

    await deletionService.reapExpiredUploadSessions(50);
    await deletionService.processPendingDeletionJobs(50);

    // Must remain DELETING tombstone (NO premature DELETED!)
    const keyDuringTombstone = await prisma.objectKeyRegistry.findUniqueOrThrow(
      {
        where: {
          bucket_objectKey: {
            bucket: sRow.stagingBucket!,
            objectKey: sRow.stagingObjectKey!,
          },
        },
      },
    );
    expect(keyDuringTombstone.status).toBe(ObjectKeyStatus.DELETING);

    // Simulate slow single-part PUT completing LATE using the presigned URL!
    const latePutResp = await fetch(sBody.uploadUrl, {
      method: 'PUT',
      headers: sBody.requiredHeaders,
      body: new Uint8Array(img),
    });
    expect(latePutResp.status).toBe(200);

    // Bucket-level staging reconciliation discovers the late write cleanly
    const recStaging = await deletionService.reconcileStagingBucketOrphans(
      `staging/${propId}/`,
    );
    expect(recStaging.scannedVersionCount).toBeGreaterThanOrEqual(1);

    // Advance past 300s tombstone horizon -> cleanup deletes late physical version AND THEN marks DELETED
    const pastTombstone = new Date(Date.now() - 600_000);
    await migratorPool.query(
      `UPDATE app.object_keys
         SET capability_usable_until = $1::timestamptz,
             updated_at = now()
       WHERE id = $2::uuid`,
      [pastTombstone, keyDuringTombstone.id],
    );
    await migratorPool.query(
      `UPDATE app.object_deletion_jobs
         SET next_attempt_at = now() - interval '1 second',
             updated_at = now()
       WHERE object_key_id = $1::uuid AND status = 'PENDING'`,
      [keyDuringTombstone.id],
    );

    for (let pass = 0; pass < 5; pass += 1) {
      const dOut = await deletionService.processPendingDeletionJobs(50);
      if (dOut.claimedCount === 0) break;
    }

    const keyFinal = await prisma.objectKeyRegistry.findUniqueOrThrow({
      where: { id: keyDuringTombstone.id },
    });
    expect(keyFinal.status).toBe(ObjectKeyStatus.DELETED);

    const lateLeftover = await storage.listObjectVersionsComplete({
      bucket: sRow.stagingBucket!,
      objectKey: sRow.stagingObjectKey!,
    });
    expect(lateLeftover.entries).toHaveLength(0);

    // 2. Real MinIO multipart abort with part in flight + repeated abort + ListParts check + reaper retry
    const mpAbortInit = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/uploads`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        targetKind: UploadTargetKind.PROPERTY_MEDIA,
        declaredMediaType: PropertyMediaType.IMAGE,
        declaredMimeType: 'image/jpeg',
        declaredFileName: 'mp-abort-inflight.jpg',
        declaredSizeBytes: img.byteLength * 2,
        useMultipart: true,
        partCount: 2,
      })
      .expect(201);
    const mpABody = mpAbortInit.body as {
      uploadSessionId: string;
      uploadId: string;
      partUrls: Array<{ partNumber: number; url: string }>;
    };
    const mpARow = await prisma.uploadSession.findUniqueOrThrow({
      where: { id: mpABody.uploadSessionId },
    });

    // Upload part 1 while concurrently issuing repeated aborts + part 2 transfer
    const part1Put = fetch(mpABody.partUrls[0].url, {
      method: 'PUT',
      body: new Uint8Array(img),
    });
    const abortCall1 = request(app.getHttpServer())
      .post(
        `/api/v1/properties/${propId}/uploads/${mpABody.uploadSessionId}/abort`,
      )
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ reason: 'In-flight part abort 1' });
    const [p1Res, a1Res] = await Promise.all([part1Put, abortCall1]);
    expect([200, 404]).toContain(p1Res.status);
    expect(a1Res.status).toBe(200);

    // Repeated abort MUST succeed idempotently
    await request(app.getHttpServer())
      .post(
        `/api/v1/properties/${propId}/uploads/${mpABody.uploadSessionId}/abort`,
      )
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ reason: 'Repeated abort retry' })
      .expect(200);

    // Simulate reaper retry after incomplete ListParts report, then real cleanup
    await migratorPool.query(
      `UPDATE app.upload_sessions
         SET capability_usable_until = $1::timestamptz,
             updated_at = now()
       WHERE id = $2::uuid`,
      [pastTombstone, mpABody.uploadSessionId],
    );
    await migratorPool.query(
      `UPDATE app.object_keys
         SET capability_usable_until = $1::timestamptz,
             updated_at = now()
       WHERE bucket = $2 AND object_key = $3`,
      [pastTombstone, mpARow.stagingBucket!, mpARow.stagingObjectKey!],
    );

    const listPartsSpy = vi
      .spyOn(storage, 'listMultipartUploadParts')
      .mockResolvedValueOnce({
        exists: true,
        parts: [{ partNumber: 1, etag: 'pending', sizeBytes: img.byteLength }],
      });
    try {
      await deletionService.reapExpiredUploadSessions(50);
      // Session stayed unpurged because ListParts showed lingering part!
      const unpurged = await prisma.uploadSession.findUniqueOrThrow({
        where: { id: mpABody.uploadSessionId },
      });
      expect(unpurged.purgedAt).toBeNull();
    } finally {
      listPartsSpy.mockRestore();
    }

    // Retry reaper now that ListParts returns real state -> cleans up cleanly!
    for (let pass = 0; pass < 5; pass += 1) {
      const rOut = await deletionService.reapExpiredUploadSessions(50);
      const dOut = await deletionService.processPendingDeletionJobs(50);
      if (rOut.stagingPurgeQueued === 0 && dOut.claimedCount === 0) break;
    }

    const mpACheck = await storage.listMultipartUploadParts({
      objectKey: mpARow.stagingObjectKey!,
      uploadId: mpABody.uploadId,
    });
    expect(mpACheck.exists).toBe(false);
    expect(
      await storage.listActiveMultipartUploads({
        role: 'STAGING',
        objectKey: mpARow.stagingObjectKey!,
      }),
    ).toHaveLength(0);
    expect(
      (
        await storage.listObjectVersionsComplete({
          bucket: mpARow.stagingBucket!,
          objectKey: mpARow.stagingObjectKey!,
        })
      ).entries,
    ).toHaveLength(0);

    const mpAKey = await prisma.objectKeyRegistry.findUniqueOrThrow({
      where: {
        bucket_objectKey: {
          bucket: mpARow.stagingBucket!,
          objectKey: mpARow.stagingObjectKey!,
        },
      },
    });
    expect(mpAKey.status).toBe(ObjectKeyStatus.DELETED);
  }, 45_000);
});
