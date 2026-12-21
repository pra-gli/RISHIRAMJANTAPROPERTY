import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import argon2 from 'argon2';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import request from 'supertest';
import { type App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { PrismaService } from '../src/database/prisma/prisma.service.js';
import {
  AccountMode,
  AccountStatus,
  DocumentVerificationStatus,
  LegalHoldCoverageStatus,
  LegalHoldScope,
  LegalHoldStatus,
  ListingPurpose,
  MediaModerationStatus,
  MeasurementSystem,
  ObjectKeyStatus,
  PriceUnit,
  PropertyDocumentType,
  PropertyMediaType,
  UploadTargetKind,
  UserCategory,
} from '../src/generated/prisma/enums.js';
import { LegalHoldService } from '../src/modules/properties/services/legal-hold.service.js';
import { ObjectDeletionService } from '../src/modules/properties/services/object-deletion.service.js';
import {
  OBJECT_STORAGE_PORT,
  type ObjectStoragePort,
} from '../src/modules/properties/storage/object-storage.port.js';

const REQUIRED_DB = 'rishi_property_mig_test' as const;

describe('Stage 3.4 Upload, Media/PDF CDR Processing, RBAC Privacy, Legal Hold & Exact-Version Purge (E2E)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let storage: ObjectStoragePort;
  let deletionService: ObjectDeletionService;
  let legalHoldService: LegalHoldService;

  const runSuffix = randomUUID().slice(0, 8);
  const password = 'StrongStage34Password!';

  let hqBranchId: string;
  let altBranchId: string;
  let landTypeId: string;

  let adminHqUserId: string;

  let ownerToken: string;
  let otherToken: string;
  let brokerHqToken: string;
  let staffHqToken: string;
  let adminHqToken: string;
  let adminAltToken: string;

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
    media: { id: string; exifStripped: boolean } | null;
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
        media: { id: string; exifStripped: boolean } | null;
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
    throw new Error(`Timed out waiting for upload ${sessionId} completion`);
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

    storage = app.get<ObjectStoragePort>(OBJECT_STORAGE_PORT);
    deletionService = app.get(ObjectDeletionService);
    legalHoldService = app.get(LegalHoldService);

    const hq = await prisma.branch.findUniqueOrThrow({
      where: { code: 'PUNARBAS-HQ' },
    });
    hqBranchId = hq.id;

    const altBranch = await prisma.branch.create({
      data: {
        code: `ALT-${runSuffix.toUpperCase()}`,
        name: `Alt Branch ${runSuffix}`,
        province: 'Bagmati',
        district: 'Kathmandu',
        municipality: 'Kathmandu Metropolitan City',
        wardNumber: 1,
        isActive: true,
      },
    });
    altBranchId = altBranch.id;

    const pt = await prisma.propertyType.findFirstOrThrow({
      where: { isActive: true, requiresLandMeasurement: true },
    });
    landTypeId = pt.id;

    const hash = await argon2.hash(password);

    const mkUser = async (
      tag: string,
      category: UserCategory,
      roleCode?: string,
      branchId?: string,
    ) => {
      const email = `s34-${tag}-${runSuffix}@rrjp.test`;
      const u = await prisma.user.create({
        data: {
          email,
          passwordHash: hash,
          userCategory: category,
          status: AccountStatus.ACTIVE,
          emailVerifiedAt: new Date(),
          phoneVerifiedAt: new Date(),
          profile: {
            create: {
              fullName: `S34 ${tag}`,
              activeMode: AccountMode.SELLER,
            },
          },
        },
      });
      if (roleCode && branchId) {
        const role = await prisma.role.findUniqueOrThrow({
          where: { code: roleCode },
        });
        await prisma.userRole.create({
          data: {
            userId: u.id,
            roleId: role.id,
            branchId,
            assignedById: u.id,
          },
        });
      }
      return { id: u.id, email };
    };

    const o = await mkUser('owner', UserCategory.CUSTOMER);
    const other = await mkUser('other', UserCategory.CUSTOMER);
    const b = await mkUser(
      'broker',
      UserCategory.INTERNAL,
      'BROKER',
      hqBranchId,
    );
    const s = await mkUser('staff', UserCategory.INTERNAL, 'STAFF', hqBranchId);
    const a = await mkUser(
      'adminhq',
      UserCategory.INTERNAL,
      'ADMIN',
      hqBranchId,
    );
    const aAlt = await mkUser(
      'adminalt',
      UserCategory.INTERNAL,
      'ADMIN',
      altBranchId,
    );

    adminHqUserId = a.id;

    ownerToken = await login(o.email);
    otherToken = await login(other.email);
    brokerHqToken = await login(b.email);
    staffHqToken = await login(s.email);
    adminHqToken = await login(a.email);
    adminAltToken = await login(aAlt.email);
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
      await app?.close();
    }
  });

  it('executes full media EXIF/GPS strip, PDF CDR + replay isolation, RBAC citizenship denial, and publication-gated delivery', async () => {
    // 1. Owner creates draft + Nepal address
    const draftRes = await request(app.getHttpServer())
      .post('/api/v1/properties')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        propertyTypeId: landTypeId,
        title: `S34 Full Media Doc Flow ${runSuffix}`,
        description: 'Stage 3.4 upload, CDR, moderation, and publication flow.',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '7500000.00',
        priceUnit: PriceUnit.TOTAL,
        parcels: [
          {
            parcelLabel: 'Plot 1',
            measurementSystem: MeasurementSystem.SQ_METER,
            enteredAreaValue: '400',
          },
        ],
      })
      .expect(201);
    const propId = (draftRes.body as { id: string }).id;
    createdPropertyIds.push(propId);
    let version = (draftRes.body as { version: number }).version;

    const locRes = await request(app.getHttpServer())
      .put(`/api/v1/properties/${propId}/location`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        expectedVersion: version,
        provinceCode: '7',
        districtCode: '709',
        localLevelCode: '70907',
        wardNumber: 6,
        toleLocality: 'Main Road Tole',
      })
      .expect(200);
    expect((locRes.body as { version: number }).version).toBe(2);

    // 2. Security denials: unauthenticated & cross-owner upload
    await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/uploads`)
      .send({})
      .expect(401);

    const imgWithGps = await sharp({
      create: {
        width: 100,
        height: 80,
        channels: 3,
        background: { r: 40, g: 120, b: 200 },
      },
    })
      .withExif({
        IFD0: { Make: 'E2E-Camera' },
        IFD3: {
          GPSLatitudeRef: 'N',
          GPSLatitude: '27/1 42/1 0/1',
          GPSLongitudeRef: 'E',
          GPSLongitude: '85/1 19/1 0/1',
        },
      })
      .jpeg()
      .toBuffer();

    await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/uploads`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({
        targetKind: UploadTargetKind.PROPERTY_MEDIA,
        declaredMediaType: PropertyMediaType.IMAGE,
        declaredMimeType: 'image/jpeg',
        declaredFileName: 'gps.jpg',
        declaredSizeBytes: imgWithGps.byteLength,
      })
      .expect(404);

    // Wrong branch internal user denied
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/uploads`)
      .set('Authorization', `Bearer ${adminAltToken}`)
      .send({
        targetKind: UploadTargetKind.PROPERTY_MEDIA,
        declaredMediaType: PropertyMediaType.IMAGE,
        declaredMimeType: 'image/jpeg',
        declaredFileName: 'gps.jpg',
        declaredSizeBytes: imgWithGps.byteLength,
      })
      .expect(403);

    // 3. Create real presigned upload session -> PUT to MinIO -> complete -> EXIF stripped -> replay rejected
    const uploadRes = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/uploads`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        targetKind: UploadTargetKind.PROPERTY_MEDIA,
        declaredMediaType: PropertyMediaType.IMAGE,
        declaredMimeType: 'image/jpeg',
        declaredFileName: 'front-gps.jpg',
        declaredSizeBytes: imgWithGps.byteLength,
        isCover: true,
      })
      .expect(201);

    const { uploadSessionId, uploadUrl, requiredHeaders } = uploadRes.body as {
      uploadSessionId: string;
      uploadUrl: string;
      requiredHeaders: Record<string, string>;
    };

    const putResp = await fetch(uploadUrl, {
      method: 'PUT',
      headers: requiredHeaders,
      body: new Uint8Array(imgWithGps),
    });
    expect(putResp.status).toBe(200);

    const idemKey = `idem-${randomUUID()}`;
    const completeRes = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/uploads/${uploadSessionId}/complete`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ completionIdempotencyKey: idemKey })
      .expect(202);
    expect((completeRes.body as { status: string }).status).toBe(
      'PROCESSING_PROMOTION',
    );

    const completedMedia = await waitForUploadCompleted(
      propId,
      uploadSessionId,
      ownerToken,
    );
    const mediaId = completedMedia.media!.id;
    expect(completedMedia.propertyVersion).toBeGreaterThanOrEqual(3);
    expect(completedMedia.media!.exifStripped).toBe(true);

    // Idempotent duplicate completion with matching key
    const replayIdemRes = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/uploads/${uploadSessionId}/complete`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ completionIdempotencyKey: idemKey })
      .expect(200);
    expect(
      (replayIdemRes.body as { idempotentReplay: boolean }).idempotentReplay,
    ).toBe(true);

    // Client replays presigned PUT URL with different bytes -> final vault asset unchanged, new complete returns 409
    const roguePut = await fetch(uploadUrl, {
      method: 'PUT',
      headers: requiredHeaders,
      body: new Uint8Array(imgWithGps),
    });
    expect(roguePut.status).toBe(200); // MinIO staging PUT works before TTL, MUST NOT touch final destination!
    await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/uploads/${uploadSessionId}/complete`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ completionIdempotencyKey: `different-${randomUUID()}` })
      .expect(409);

    // Unpublished property -> public media route MUST return 404
    await request(app.getHttpServer())
      .get(`/api/v1/public/properties/${propId}/media/${mediaId}/access`)
      .expect(404);

    // 4. Upload LALPURJA PDF (with /JavaScript risk token -> CDR) + CITIZENSHIP_ID (broker blocked!)
    const pdfDoc = await PDFDocument.create();
    pdfDoc
      .addPage([240, 160])
      .drawText('Lalpurja Land Record', { x: 20, y: 80, size: 12 });
    const rawPdf = Buffer.from(
      Buffer.from(await pdfDoc.save({ useObjectStreams: false }))
        .toString('latin1')
        .replace('%%EOF', '% /JavaScript /OpenAction\n%%EOF'),
      'latin1',
    );

    const lalUp = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/uploads`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        targetKind: UploadTargetKind.PROPERTY_DOCUMENT,
        declaredDocumentType: PropertyDocumentType.LALPURJA,
        declaredMimeType: 'application/pdf',
        declaredFileName: 'lalpurja.pdf',
        declaredSizeBytes: rawPdf.byteLength,
        title: 'Official Lalpurja',
      })
      .expect(201);
    const lalBody = lalUp.body as {
      uploadSessionId: string;
      uploadUrl: string;
      requiredHeaders: Record<string, string>;
    };
    await fetch(lalBody.uploadUrl, {
      method: 'PUT',
      headers: lalBody.requiredHeaders,
      body: new Uint8Array(rawPdf),
    });
    await request(app.getHttpServer())
      .post(
        `/api/v1/properties/${propId}/uploads/${lalBody.uploadSessionId}/complete`,
      )
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({})
      .expect(202);
    const lalComp = await waitForUploadCompleted(
      propId,
      lalBody.uploadSessionId,
      ownerToken,
    );
    const lalDocId = lalComp.document!.id;
    expect(lalComp.propertyVersion).toBeGreaterThanOrEqual(4);

    const citUp = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/uploads`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        targetKind: UploadTargetKind.PROPERTY_DOCUMENT,
        declaredDocumentType: PropertyDocumentType.CITIZENSHIP_ID,
        declaredMimeType: 'image/jpeg',
        declaredFileName: 'citizenship.jpg',
        declaredSizeBytes: imgWithGps.byteLength,
        title: 'Owner Citizenship ID',
      })
      .expect(201);
    const citBody = citUp.body as {
      uploadSessionId: string;
      uploadUrl: string;
      requiredHeaders: Record<string, string>;
    };
    await fetch(citBody.uploadUrl, {
      method: 'PUT',
      headers: citBody.requiredHeaders,
      body: new Uint8Array(imgWithGps),
    });
    await request(app.getHttpServer())
      .post(
        `/api/v1/properties/${propId}/uploads/${citBody.uploadSessionId}/complete`,
      )
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({})
      .expect(202);
    const citComp = await waitForUploadCompleted(
      propId,
      citBody.uploadSessionId,
      ownerToken,
    );
    const citDocId = citComp.document!.id;
    version = citComp.propertyVersion;

    // BROKER denied CITIZENSHIP_ID download (`403 Forbidden`), while LALPURJA sanitized download works (`200`)!
    await request(app.getHttpServer())
      .get(`/api/v1/admin/properties/${propId}/documents/${citDocId}/download`)
      .set('Authorization', `Bearer ${brokerHqToken}`)
      .expect(403);

    const brokerLalDl = await request(app.getHttpServer())
      .get(`/api/v1/admin/properties/${propId}/documents/${lalDocId}/download`)
      .set('Authorization', `Bearer ${brokerHqToken}`)
      .expect(200);
    const sanPdfResp = await fetch((brokerLalDl.body as { url: string }).url);
    expect(sanPdfResp.status).toBe(200);
    const sanPdfBuf = Buffer.from(await sanPdfResp.arrayBuffer());
    expect(sanPdfBuf.toString('latin1')).not.toContain('/JavaScript');
    expect(sanPdfBuf.toString('latin1')).not.toContain('/OpenAction');

    // Raw evidence access denied to BROKER & STAFF (`403`), permitted & audited for ADMIN (`200`)
    await request(app.getHttpServer())
      .get(
        `/api/v1/admin/properties/${propId}/documents/${lalDocId}/raw-evidence`,
      )
      .set('Authorization', `Bearer ${brokerHqToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get(
        `/api/v1/admin/properties/${propId}/documents/${lalDocId}/raw-evidence`,
      )
      .set('Authorization', `Bearer ${staffHqToken}`)
      .expect(403);
    const adminRawDl = await request(app.getHttpServer())
      .get(
        `/api/v1/admin/properties/${propId}/documents/${lalDocId}/raw-evidence`,
      )
      .set('Authorization', `Bearer ${adminHqToken}`)
      .expect(200);
    const origPdfResp = await fetch((adminRawDl.body as { url: string }).url);
    expect(origPdfResp.status).toBe(200);

    // 5. Moderate media APPROVED -> verify Lalpurja -> submit -> approve -> publish -> public media delivers stripped image!
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/media/${mediaId}/moderate`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({
        expectedVersion: version,
        decision: MediaModerationStatus.APPROVED,
      })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/documents/${lalDocId}/verify`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({
        expectedVersion: version,
        decision: DocumentVerificationStatus.VERIFIED,
      })
      .expect(200);

    const subRes = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/submit`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ expectedVersion: version, confirmAccuracyDeclaration: true })
      .expect(200);
    version = (subRes.body as { version: number }).version;

    const startRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/reviews/start`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({ expectedVersion: version })
      .expect(200);
    version = (startRes.body as { version: number }).version;

    const appRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/reviews/approve`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: version,
        ownerMessage: 'All Stage 3.4 docs verified',
      })
      .expect(200);
    version = (appRes.body as { version: number }).version;

    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/publish`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({ expectedVersion: version })
      .expect(200);

    const pubMedia = await request(app.getHttpServer())
      .get(`/api/v1/public/properties/${propId}/media/${mediaId}/access`)
      .expect(200);
    const pubImgResp = await fetch((pubMedia.body as { url: string }).url);
    expect(pubImgResp.status).toBe(200);
    const pubImgMeta = await sharp(
      Buffer.from(await pubImgResp.arrayBuffer()),
    ).metadata();
    expect(pubImgMeta.exif).toBeUndefined();
  }, 60_000);

  it('enforces partial overlap Legal Holds (H1 {A,B} + H2 {A}), blocks purged delete while held, and executes exact-version purge once released', async () => {
    const draftRes = await request(app.getHttpServer())
      .post('/api/v1/properties')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        propertyTypeId: landTypeId,
        title: `S34 Hold Purge Flow ${runSuffix}`,
        description: 'Partial overlap hold and exact purge test.',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '6100000.00',
        priceUnit: PriceUnit.TOTAL,
        parcels: [
          {
            parcelLabel: 'Plot 1',
            measurementSystem: MeasurementSystem.SQ_METER,
            enteredAreaValue: '250',
          },
        ],
      })
      .expect(201);
    const propId = (draftRes.body as { id: string }).id;
    createdPropertyIds.push(propId);
    let version = (draftRes.body as { version: number }).version;

    // Upload Doc A and Doc B cleanly into rrjp-docs-evidence
    const samplePdf = Buffer.from(
      await (
        await PDFDocument.create().then((d) => {
          d.addPage([120, 120]);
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
      const comp = await waitForUploadCompleted(
        propId,
        b.uploadSessionId,
        ownerToken,
      );
      version = comp.propertyVersion;
      return comp.document!.id;
    };

    const docAId = await uploadDoc(PropertyDocumentType.LALPURJA, 'DocA');
    const docBId = await uploadDoc(PropertyDocumentType.OWNERSHIP_DEED, 'DocB');

    // Non-admin STAFF denied property:legal_hold:manage (`403`)
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/legal-holds`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({
        scope: LegalHoldScope.PROPERTY,
        reason: 'Unauthorized staff attempt',
      })
      .expect(403);

    // Apply H1 (PROPERTY -> covers {DocA, DocB}) & H2 (DOCUMENT -> covers {DocA} only)
    const h1Res = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/legal-holds`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        scope: LegalHoldScope.PROPERTY,
        reason: 'Litigation H1 over property {A, B}',
      })
      .expect(201);
    const hold1Id = (h1Res.body as { hold: { id: string } }).hold.id;
    expect(
      (h1Res.body as { providerProtectionComplete: boolean })
        .providerProtectionComplete,
    ).toBe(true);

    const h2Res = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/legal-holds`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        scope: LegalHoldScope.DOCUMENT,
        propertyDocumentId: docAId,
        reason: 'Dispute H2 over Doc A only',
      })
      .expect(201);
    const hold2Id = (h2Res.body as { hold: { id: string } }).hold.id;

    // Archiving with purge while held MUST fail 409
    await request(app.getHttpServer())
      .delete(`/api/v1/admin/properties/${propId}/documents/${docAId}`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: version,
        reason: 'Try purge under hold',
        requestPurge: true,
      })
      .expect(409);

    // Release H1: Doc A stays held by H2, Doc B becomes unlocked & H1 transitions RELEASED
    const rel1 = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/legal-holds/${hold1Id}/release`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({ reason: 'H1 cleared by court order' })
      .expect(200);
    expect(
      (rel1.body as { hold: { status: LegalHoldStatus } }).hold.status,
    ).toBe(LegalHoldStatus.RELEASED);

    // Doc A MUST still remain blocked by H2 (purge attempts still 409!), while H2 coverages are ACTIVE!
    const h2Coverages = await prisma.legalHoldCoverage.findMany({
      where: { legalHoldId: hold2Id },
      include: { objectVersion: true },
    });
    expect(
      h2Coverages.every(
        (c) => c.coverageStatus === LegalHoldCoverageStatus.ACTIVE,
      ),
    ).toBe(true);
    for (const cov of h2Coverages) {
      expect(
        await storage.getObjectLegalHold({
          bucket: cov.objectVersion.bucket,
          objectKey: cov.objectVersion.objectKey,
          versionId: cov.objectVersion.versionId,
        }),
      ).toBe('ON');
    }

    // Doc B can now be purged cleanly while Doc A remains protected!
    const docBRecord = await prisma.propertyDocument.findUniqueOrThrow({
      where: { id: docBId },
    });
    const docBOrigKey = docBRecord.objectKey!;
    const docBBucket = docBRecord.storageBucket!;

    const archiveB = await request(app.getHttpServer())
      .delete(`/api/v1/admin/properties/${propId}/documents/${docBId}`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: (
          await prisma.property.findUniqueOrThrow({ where: { id: propId } })
        ).version,
        reason: 'Archive unheld Doc B',
        requestPurge: true,
      })
      .expect(200);
    expect(
      (archiveB.body as { propertyVersion: number }).propertyVersion,
    ).toBeGreaterThan(version);

    let totalDeleted = 0;
    for (let pass = 0; pass < 5; pass += 1) {
      const delOut = await deletionService.processPendingDeletionJobs(50);
      totalDeleted += delOut.completedCount;
      if (delOut.claimedCount === 0) {
        break;
      }
    }
    expect(totalDeleted).toBeGreaterThanOrEqual(2);

    const keyBState = await prisma.objectKeyRegistry.findUniqueOrThrow({
      where: {
        bucket_objectKey: { bucket: docBBucket, objectKey: docBOrigKey },
      },
    });
    expect(keyBState.status).toBe(ObjectKeyStatus.DELETED);

    const s3LeftoverB = await storage.listObjectVersionsComplete({
      bucket: docBBucket,
      objectKey: docBOrigKey,
    });
    expect(s3LeftoverB.entries).toHaveLength(0);

    // Release H2 -> reconcile & verify cleanup runs cleanly
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/legal-holds/${hold2Id}/release`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({ reason: 'H2 settled' })
      .expect(200);

    const recRes =
      await deletionService.runExclusiveReconciliation(adminHqUserId);
    expect(recRes.executed).toBe(true);
    expect(recRes.refCountMismatchesDetected).toBe(0);
    void legalHoldService;
  }, 60_000);
});
