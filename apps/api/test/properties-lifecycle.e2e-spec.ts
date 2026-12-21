import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import argon2 from 'argon2';
import request from 'supertest';
import { type App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { PrismaService } from '../src/database/prisma/prisma.service.js';
import {
  AccountMode,
  AccountStatus,
  AssignmentScope,
  ListingPurpose,
  MediaModerationStatus,
  MediaProcessingStatus,
  MeasurementSystem,
  PriceUnit,
  PropertyDocumentType,
  PropertyMediaType,
  PublicationStatus,
  ReviewDecision,
  TransactionStatus,
  UserCategory,
} from '../src/generated/prisma/enums.js';

describe('Stage 3.3.3 Property Submission, Review, Publication & Deal Lifecycle (e2e on rishi_property_mig_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  const runSuffix = randomUUID().slice(0, 8);
  const testPassword = 'StrongTestPassword123!';

  let hqBranchId: string;
  let branchBId: string;
  let inactiveBranchId: string;
  let landTypeId: string;

  let customerVerifiedId: string;
  let customerUnverifiedId: string;
  let otherCustomerId: string;
  let brokerHqId: string;
  let staffHqId: string;
  let adminHqId: string;
  let adminHq2Id: string;
  let adminBranchBId: string;

  let customerVerifiedToken: string;
  let customerUnverifiedToken: string;
  let otherCustomerToken: string;
  let brokerHqToken: string;
  let staffHqToken: string;
  let adminHqToken: string;
  let adminHq2Token: string;
  let adminBranchBToken: string;

  async function loginForToken(email: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: testPassword })
      .expect(200);
    return (res.body as { accessToken: string }).accessToken;
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();

    prisma = app.get(PrismaService);

    // Mandatory safety guard: NEVER execute against production rishi_property
    const dbCheck = await prisma.$queryRaw<Array<{ db: string }>>`
      SELECT current_database() AS db
    `;
    const activeDb = dbCheck[0]?.db;
    if (activeDb !== 'rishi_property_mig_test') {
      await app.close();
      throw new Error(
        `ABORTING E2E TEST: expected "rishi_property_mig_test", got "${String(activeDb)}"`,
      );
    }

    const hq = await prisma.branch.findFirstOrThrow({
      where: { isHeadquarters: true, isActive: true },
    });
    hqBranchId = hq.id;

    const branchB = await prisma.branch.create({
      data: {
        code: `S333-B-${runSuffix}`,
        name: `Stage 3.3.3 Branch B ${runSuffix}`,
        province: 'Bagmati Province',
        district: 'Kathmandu',
        municipality: 'Kathmandu Metropolitan City',
        wardNumber: 12,
        isHeadquarters: false,
        isActive: true,
      },
    });
    branchBId = branchB.id;

    const inactive = await prisma.branch.create({
      data: {
        code: `S333-IN-${runSuffix}`,
        name: `Stage 3.3.3 Inactive Branch ${runSuffix}`,
        province: 'Gandaki Province',
        district: 'Kaski',
        municipality: 'Pokhara Metropolitan City',
        wardNumber: 7,
        isHeadquarters: false,
        isActive: false,
      },
    });
    inactiveBranchId = inactive.id;

    const landType = await prisma.propertyType.findUniqueOrThrow({
      where: { code: 'RESIDENTIAL_LAND' },
    });
    landTypeId = landType.id;

    const passwordHash = await argon2.hash(testPassword);

    const createTestUser = async (params: {
      prefix: string;
      userCategory: UserCategory;
      activeMode?: AccountMode;
      phoneVerified?: boolean;
      roleCode?: 'BROKER' | 'STAFF' | 'ADMIN';
      branchId?: string;
    }) => {
      const email = `${params.prefix}.${runSuffix}@example.com`.toLowerCase();
      const created = await prisma.user.create({
        data: {
          email,
          emailVerifiedAt: new Date(),
          phoneVerifiedAt: params.phoneVerified ? new Date() : null,
          passwordHash,
          status: AccountStatus.ACTIVE,
          userCategory: params.userCategory,
          profile: {
            create: {
              fullName: `Test ${params.prefix}`,
              activeMode: params.activeMode ?? AccountMode.BUYER,
            },
          },
        },
      });
      if (params.roleCode && params.branchId) {
        const role = await prisma.role.findUniqueOrThrow({
          where: { code: params.roleCode },
        });
        await prisma.userRole.create({
          data: {
            userId: created.id,
            roleId: role.id,
            branchId: params.branchId,
          },
        });
      }
      return { id: created.id, email };
    };

    const custV = await createTestUser({
      prefix: 's333custv',
      userCategory: UserCategory.CUSTOMER,
      activeMode: AccountMode.BUYER, // BUYER mode still allowed to submit when phone verified
      phoneVerified: true,
    });
    customerVerifiedId = custV.id;

    const custU = await createTestUser({
      prefix: 's333custu',
      userCategory: UserCategory.CUSTOMER,
      phoneVerified: false,
    });
    customerUnverifiedId = custU.id;

    const otherC = await createTestUser({
      prefix: 's333other',
      userCategory: UserCategory.CUSTOMER,
      phoneVerified: true,
    });
    otherCustomerId = otherC.id;

    const broker = await createTestUser({
      prefix: 's333broker',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'BROKER',
      branchId: hqBranchId,
    });
    brokerHqId = broker.id;

    const staff = await createTestUser({
      prefix: 's333staff',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'STAFF',
      branchId: hqBranchId,
    });
    staffHqId = staff.id;

    const admin1 = await createTestUser({
      prefix: 's333admin1',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'ADMIN',
      branchId: hqBranchId,
    });
    adminHqId = admin1.id;

    const admin2 = await createTestUser({
      prefix: 's333admin2',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'ADMIN',
      branchId: hqBranchId,
    });
    adminHq2Id = admin2.id;

    const adminB = await createTestUser({
      prefix: 's333adminb',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'ADMIN',
      branchId: branchBId,
    });
    adminBranchBId = adminB.id;

    customerVerifiedToken = await loginForToken(custV.email);
    customerUnverifiedToken = await loginForToken(custU.email);
    otherCustomerToken = await loginForToken(otherC.email);
    brokerHqToken = await loginForToken(broker.email);
    staffHqToken = await loginForToken(staff.email);
    adminHqToken = await loginForToken(admin1.email);
    adminHq2Token = await loginForToken(admin2.email);
    adminBranchBToken = await loginForToken(adminB.email);
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('enforces self-service submission prerequisites, review cycles, COI blocks, approval/publication separation, and material-edit reapproval', async () => {
    // 1. Unverified phone owner fails self-service submission (403)
    const unverifiedDraftRes = await request(app.getHttpServer())
      .post('/api/v1/properties')
      .set('Authorization', `Bearer ${customerUnverifiedToken}`)
      .send({
        propertyTypeId: landTypeId,
        title: `Unverified Owner Draft ${runSuffix}`,
        description: 'Needs phone verification before self submission.',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '1200000.00',
        priceUnit: PriceUnit.TOTAL,
        parcels: [
          {
            parcelLabel: 'Plot U',
            measurementSystem: MeasurementSystem.SQ_METER,
            enteredAreaValue: '250',
          },
        ],
      })
      .expect(201);
    const unverifiedPropId = (unverifiedDraftRes.body as { id: string }).id;

    await request(app.getHttpServer())
      .post(`/api/v1/properties/${unverifiedPropId}/submit`)
      .set('Authorization', `Bearer ${customerUnverifiedToken}`)
      .send({ expectedVersion: 1, confirmAccuracyDeclaration: true })
      .expect(403);

    // 2. Phone-verified customer creates DRAFT and hits missing address/media/doc gates
    const draftRes = await request(app.getHttpServer())
      .post('/api/v1/properties')
      .set('Authorization', `Bearer ${customerVerifiedToken}`)
      .send({
        propertyTypeId: landTypeId,
        title: `Lifecycle Plot ${runSuffix}`,
        description: 'Full lifecycle E2E property in Punarbas.',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '3500000.00',
        priceUnit: PriceUnit.TOTAL,
        parcels: [
          {
            parcelLabel: 'Main Parcel',
            measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
            ropani: 0,
            aana: '8.00',
            paisa: '0',
            daam: '0',
          },
        ],
      })
      .expect(201);
    const propId = (draftRes.body as { id: string }).id;

    // Missing accuracy declaration -> 400
    await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/submit`)
      .set('Authorization', `Bearer ${customerVerifiedToken}`)
      .send({ expectedVersion: 1, confirmAccuracyDeclaration: false })
      .expect(400);

    // Missing address -> 400
    await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/submit`)
      .set('Authorization', `Bearer ${customerVerifiedToken}`)
      .send({ expectedVersion: 1, confirmAccuracyDeclaration: true })
      .expect(400);

    // Add valid Nepal address (version 1 -> 2)
    await request(app.getHttpServer())
      .put(`/api/v1/properties/${propId}/location`)
      .set('Authorization', `Bearer ${customerVerifiedToken}`)
      .send({
        expectedVersion: 1,
        provinceCode: '7',
        districtCode: '709',
        localLevelCode: '70907',
        wardNumber: 6,
        toleLocality: 'Punarbas Main Chowk',
      })
      .expect(200);

    // Missing EXIF-stripped processed image -> 400
    await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/submit`)
      .set('Authorization', `Bearer ${customerVerifiedToken}`)
      .send({ expectedVersion: 2, confirmAccuracyDeclaration: true })
      .expect(400);

    // Seed PROCESSED+EXIF-stripped image (moderation PENDING initially) and TAX_RECEIPT only
    const media = await prisma.propertyMedia.create({
      data: {
        propertyId: propId,
        uploadedByUserId: customerVerifiedId,
        mediaType: PropertyMediaType.IMAGE,
        stagingBucket: 'staging-test',
        stagingObjectKey: `staging/${propId}/1-${runSuffix}.jpg`,
        mimeType: 'image/jpeg',
        fileSizeBytes: 102400,
        processingStatus: MediaProcessingStatus.PROCESSED,
        exifStripped: true,
        moderationStatus: MediaModerationStatus.PENDING,
      },
    });

    await prisma.propertyDocument.create({
      data: {
        propertyId: propId,
        uploadedByUserId: customerVerifiedId,
        documentType: PropertyDocumentType.TAX_RECEIPT,
        title: 'Tax Receipt Only',
        storageBucket: 'docs-test',
        objectKey: `docs/${propId}/tax-${runSuffix}.pdf`,
        mimeType: 'application/pdf',
        fileSizeBytes: 20480,
      },
    });

    // TAX_RECEIPT alone cannot satisfy ownership prerequisite -> 400
    await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/submit`)
      .set('Authorization', `Bearer ${customerVerifiedToken}`)
      .send({ expectedVersion: 2, confirmAccuracyDeclaration: true })
      .expect(400);

    // Seed non-rejected primary ownership document (LALPURJA PENDING)
    const lalpurja = await prisma.propertyDocument.create({
      data: {
        propertyId: propId,
        uploadedByUserId: customerVerifiedId,
        documentType: PropertyDocumentType.LALPURJA,
        title: 'Lalpurja Copy',
        storageBucket: 'docs-test',
        objectKey: `docs/${propId}/lalpurja-${runSuffix}.pdf`,
        mimeType: 'application/pdf',
        fileSizeBytes: 51200,
      },
    });

    // Cross-owner submit masked as 404
    await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/submit`)
      .set('Authorization', `Bearer ${otherCustomerToken}`)
      .send({ expectedVersion: 2, confirmAccuracyDeclaration: true })
      .expect(404);

    // Concurrent duplicate submit: 1 succeeds (200, v=3), 1 fails cleanly (409)
    const [subA, subB] = await Promise.all([
      request(app.getHttpServer())
        .post(`/api/v1/properties/${propId}/submit`)
        .set('Authorization', `Bearer ${customerVerifiedToken}`)
        .send({ expectedVersion: 2, confirmAccuracyDeclaration: true }),
      request(app.getHttpServer())
        .post(`/api/v1/properties/${propId}/submit`)
        .set('Authorization', `Bearer ${customerVerifiedToken}`)
        .send({ expectedVersion: 2, confirmAccuracyDeclaration: true }),
    ]);
    expect([subA.status, subB.status].sort()).toEqual([200, 409]);

    // 3. Review cycle 1: STAFF claims SUBMITTED -> UNDER_REVIEW (v=4), notes & request-changes (v=5)
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/reviews/start`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({ expectedVersion: 3, internalNotes: 'Cycle 1 initial intake' })
      .expect(200);

    // STAFF cannot approve or reject (403)
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/reviews/approve`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({ expectedVersion: 4 })
      .expect(403);

    // Wrong-branch ADMIN cannot approve (403)
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/reviews/approve`)
      .set('Authorization', `Bearer ${adminBranchBToken}`)
      .send({ expectedVersion: 4 })
      .expect(403);

    // Material edits blocked while UNDER_REVIEW (409)
    await request(app.getHttpServer())
      .patch(`/api/v1/properties/${propId}`)
      .set('Authorization', `Bearer ${customerVerifiedToken}`)
      .send({ expectedVersion: 4, title: 'Blocked during review' })
      .expect(409);

    // STAFF requests changes -> returns to DRAFT/NONE (v=5)
    const reqChangesRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/reviews/request-changes`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({
        expectedVersion: 4,
        decisionReason: 'INTERNAL CONFIDENTIAL REASON: boundary check needed',
        ownerMessage: 'Please confirm eastern kitta number.',
      })
      .expect(200);
    expect(
      (reqChangesRes.body as { publicationStatus: PublicationStatus })
        .publicationStatus,
    ).toBe(PublicationStatus.DRAFT);

    // Owner reads sanitized review: ownerMessage present, decisionReason absent
    const ownerRevRes = await request(app.getHttpServer())
      .get(`/api/v1/properties/${propId}/reviews`)
      .set('Authorization', `Bearer ${customerVerifiedToken}`)
      .expect(200);
    const ownerRevJson = JSON.stringify(ownerRevRes.body);
    expect(ownerRevJson).toContain('Please confirm eastern kitta number.');
    expect(ownerRevJson).not.toContain('INTERNAL CONFIDENTIAL REASON');

    // Resubmit -> v=6 -> STAFF starts cycle 2 -> v=7 -> assign ADMIN -> v=8
    await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/submit`)
      .set('Authorization', `Bearer ${customerVerifiedToken}`)
      .send({ expectedVersion: 5, confirmAccuracyDeclaration: true })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/reviews/start`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({ expectedVersion: 6 })
      .expect(200);

    await request(app.getHttpServer())
      .patch(`/api/v1/admin/properties/${propId}/reviews/assign`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({ expectedVersion: 7, reviewerUserId: adminHqId })
      .expect(200);

    // Fail-closed approval checks: pending media & pending Lalpurja block approval (409)
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/reviews/approve`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({ expectedVersion: 8 })
      .expect(409);

    // Promote media to APPROVED + clean vault & verify Lalpurja (via Stage 3.4 fixture)
    await prisma.propertyMedia.update({
      where: { id: media.id },
      data: {
        moderationStatus: MediaModerationStatus.APPROVED,
        moderatedByUserId: staffHqId,
        moderatedAt: new Date(),
        cleanBucket: 'clean-test',
        cleanObjectKey: `clean/${propId}/${media.id}-${runSuffix}.jpg`,
      },
    });
    await prisma.propertyDocument.update({
      where: { id: lalpurja.id },
      data: {
        verificationStatus: 'VERIFIED',
        verifiedByUserId: staffHqId,
        verifiedAt: new Date(),
      },
    });

    // Active assigned broker (even if ADMIN role also assigned) blocked by COI check (403)
    const coiBroker = await prisma.brokerAssignment.create({
      data: {
        propertyId: propId,
        branchId: hqBranchId,
        assignedToUserId: adminHqId,
        assignedByUserId: adminHq2Id,
        scope: AssignmentScope.LISTING_MANAGEMENT,
        isActive: true,
      },
    });
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/reviews/approve`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({ expectedVersion: 8 })
      .expect(403);
    await prisma.brokerAssignment.update({
      where: { id: coiBroker.id },
      data: {
        isActive: false,
        unassignedAt: new Date(),
        unassignedByUserId: adminHq2Id,
        unassignReason: 'COI clearance',
      },
    });

    // Independent ADMIN HQ2 approves -> UNDER_REVIEW -> APPROVED/AVAILABLE (v=9); NOT automatically PUBLISHED
    const approvedRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/reviews/approve`)
      .set('Authorization', `Bearer ${adminHq2Token}`)
      .send({
        expectedVersion: 8,
        ownerMessage: 'Listing approved for publication.',
      })
      .expect(200);
    const approvedBody = approvedRes.body as {
      publicationStatus: PublicationStatus;
      transactionStatus: TransactionStatus;
      version: number;
    };
    expect(approvedBody.publicationStatus).toBe(PublicationStatus.APPROVED);
    expect(approvedBody.transactionStatus).toBe(TransactionStatus.AVAILABLE);
    expect(approvedBody.version).toBe(9);

    const dbApproved = await prisma.property.findUniqueOrThrow({
      where: { id: propId },
      select: {
        publishedAt: true,
        approvedReviewId: true,
        expiryCycleSeq: true,
      },
    });
    expect(dbApproved.publishedAt).toBeNull();
    expect(dbApproved.approvedReviewId).not.toBeNull();
    expect(dbApproved.expiryCycleSeq).toBe(0);

    // 4. Separate publication -> PUBLISHED (v=10, expiryCycleSeq=1)
    const pubRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/publish`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({ expectedVersion: 9 })
      .expect(200);
    const pubBody = pubRes.body as {
      publicationStatus: PublicationStatus;
      version: number;
    };
    expect(pubBody.publicationStatus).toBe(PublicationStatus.PUBLISHED);
    expect(pubBody.version).toBe(10);

    const dbPublished = await prisma.property.findUniqueOrThrow({
      where: { id: propId },
      select: { publishedAt: true, expiresAt: true, expiryCycleSeq: true },
    });
    expect(dbPublished.publishedAt).not.toBeNull();
    expect(dbPublished.expiresAt).not.toBeNull();
    expect(dbPublished.expiryCycleSeq).toBe(1);

    // 5. Material edit on PUBLISHED + AVAILABLE triggers REAPPROVE_TO_DRAFT in ONE version bump (v=10 -> 11)
    const matEditRes = await request(app.getHttpServer())
      .patch(`/api/v1/properties/${propId}`)
      .set('Authorization', `Bearer ${customerVerifiedToken}`)
      .send({
        expectedVersion: 10,
        askingPriceNpr: '3800000.00',
      })
      .expect(200);
    const matEditBody = matEditRes.body as {
      publicationStatus: PublicationStatus;
      transactionStatus: TransactionStatus;
      version: number;
    };
    expect(matEditBody.publicationStatus).toBe(PublicationStatus.DRAFT);
    expect(matEditBody.transactionStatus).toBe(TransactionStatus.NONE);
    expect(matEditBody.version).toBe(11);

    const dbReapproved = await prisma.property.findUniqueOrThrow({
      where: { id: propId },
      select: {
        approvedReviewId: true,
        publishedAt: true,
        expiresAt: true,
        expiryCycleSeq: true,
      },
    });
    expect(dbReapproved.approvedReviewId).toBeNull();
    expect(dbReapproved.publishedAt).toBeNull();
    expect(dbReapproved.expiresAt).toBeNull();
    expect(dbReapproved.expiryCycleSeq).toBe(1);

    // Historical reviews preserved & immutable
    const reviewCount = await prisma.propertyReview.count({
      where: { propertyId: propId },
    });
    expect(reviewCount).toBe(2);
    const rev1 = await prisma.propertyReview.findFirstOrThrow({
      where: { propertyId: propId, cycleNumber: 1 },
    });
    expect(rev1.decision).toBe(ReviewDecision.CHANGES_REQUESTED);
  });

  it('enforces assisted COI/branch checks, pause/resume/withdraw/reopen, and deal closure + sold showcase opt-out', async () => {
    // Assisted draft created by ADMIN HQ1 for customerUnverified (no phone required for assisted submission)
    const assistedRes = await request(app.getHttpServer())
      .post('/api/v1/admin/properties')
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        ownerUserId: customerUnverifiedId,
        branchId: hqBranchId,
        propertyTypeId: landTypeId,
        title: `Assisted Plot ${runSuffix}`,
        description: 'Assisted listing lifecycle test.',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '5000000.00',
        priceUnit: PriceUnit.TOTAL,
        parcels: [
          {
            parcelLabel: 'Assisted Parcel',
            measurementSystem: MeasurementSystem.SQ_METER,
            enteredAreaValue: '400',
          },
        ],
      })
      .expect(201);
    const propId = (assistedRes.body as { id: string }).id;

    // Add valid address (v=1 -> 2)
    await request(app.getHttpServer())
      .put(`/api/v1/admin/properties/${propId}/location`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: 1,
        provinceCode: '7',
        districtCode: '709',
        localLevelCode: '70907',
        wardNumber: 6,
        toleLocality: 'Assisted Locality',
      })
      .expect(200);

    // Seed verified Lalpurja + approved media, WITHOUT verified AUTHORIZATION_LETTER yet
    await prisma.propertyMedia.create({
      data: {
        propertyId: propId,
        uploadedByUserId: brokerHqId,
        mediaType: PropertyMediaType.IMAGE,
        stagingBucket: 'staging-test',
        stagingObjectKey: `staging/${propId}/img-${runSuffix}.jpg`,
        cleanBucket: 'clean-test',
        cleanObjectKey: `clean/${propId}/img-${runSuffix}.jpg`,
        mimeType: 'image/jpeg',
        fileSizeBytes: 80000,
        processingStatus: MediaProcessingStatus.PROCESSED,
        exifStripped: true,
        moderationStatus: MediaModerationStatus.APPROVED,
        moderatedByUserId: staffHqId,
        moderatedAt: new Date(),
      },
    });
    await prisma.propertyDocument.create({
      data: {
        propertyId: propId,
        uploadedByUserId: brokerHqId,
        documentType: PropertyDocumentType.LALPURJA,
        title: 'Verified Lalpurja',
        storageBucket: 'docs-test',
        objectKey: `docs/${propId}/lal-${runSuffix}.pdf`,
        mimeType: 'application/pdf',
        fileSizeBytes: 40000,
        verificationStatus: 'VERIFIED',
        verifiedByUserId: staffHqId,
        verifiedAt: new Date(),
      },
    });

    // Assisted submit without VERIFIED AUTHORIZATION_LETTER fails (409)
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/submit`)
      .set('Authorization', `Bearer ${brokerHqToken}`)
      .send({ expectedVersion: 2, confirmAuthorizationDeclaration: true })
      .expect(409);

    // Add VERIFIED AUTHORIZATION_LETTER (verified by staffHqId != brokerHqId)
    await prisma.propertyDocument.create({
      data: {
        propertyId: propId,
        uploadedByUserId: brokerHqId,
        documentType: PropertyDocumentType.AUTHORIZATION_LETTER,
        title: 'Owner Authorization Letter',
        storageBucket: 'docs-test',
        objectKey: `docs/${propId}/auth-${runSuffix}.pdf`,
        mimeType: 'application/pdf',
        fileSizeBytes: 30000,
        verificationStatus: 'VERIFIED',
        verifiedByUserId: staffHqId,
        verifiedAt: new Date(),
      },
    });

    // Wrong-branch user cannot submit (403); BROKER HQ submits even though owner phoneVerifiedAt is NULL (v=2 -> 3)
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/submit`)
      .set('Authorization', `Bearer ${adminBranchBToken}`)
      .send({ expectedVersion: 2, confirmAuthorizationDeclaration: true })
      .expect(403);

    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/submit`)
      .set('Authorization', `Bearer ${brokerHqToken}`)
      .send({ expectedVersion: 2, confirmAuthorizationDeclaration: true })
      .expect(200);

    // Start review (v=3 -> 4)
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/reviews/start`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({ expectedVersion: 3 })
      .expect(200);

    // Assisted creator adminHq1 CANNOT approve own created assisted listing (403 COI)
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/reviews/approve`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({ expectedVersion: 4 })
      .expect(403);

    // Distinct HQ adminHq2 approves (v=4 -> 5) & publishes (v=5 -> 6)
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/reviews/approve`)
      .set('Authorization', `Bearer ${adminHq2Token}`)
      .send({ expectedVersion: 4 })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/publish`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({ expectedVersion: 5 })
      .expect(200);

    // Pause (v=6 -> 7) -> Unpause (v=7 -> 8) -> Withdraw (v=8 -> 9) -> Reopen WITHDRAWN/OFF_MARKET -> DRAFT (v=9 -> 10)
    await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/pause`)
      .set('Authorization', `Bearer ${customerUnverifiedToken}`)
      .send({ expectedVersion: 6, reason: 'Temporary pause' })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/unpause`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({ expectedVersion: 7 })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/withdraw`)
      .set('Authorization', `Bearer ${customerUnverifiedToken}`)
      .send({ expectedVersion: 8, reason: 'Withdrawing temporarily' })
      .expect(200);

    const reopenedRes = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/reopen`)
      .set('Authorization', `Bearer ${customerUnverifiedToken}`)
      .send({ expectedVersion: 9, reason: 'Ready again' })
      .expect(200);
    expect(
      (reopenedRes.body as { publicationStatus: PublicationStatus })
        .publicationStatus,
    ).toBe(PublicationStatus.DRAFT);

    // Resubmit (v=10 -> 11) -> Start Review (v=11 -> 12) -> Approve (v=12 -> 13) -> Publish (v=13 -> 14)
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/submit`)
      .set('Authorization', `Bearer ${brokerHqToken}`)
      .send({ expectedVersion: 10, confirmAuthorizationDeclaration: true })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/reviews/start`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({ expectedVersion: 11 })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/reviews/approve`)
      .set('Authorization', `Bearer ${adminHq2Token}`)
      .send({ expectedVersion: 12 })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/publish`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({ expectedVersion: 13 })
      .expect(200);

    // Direct AVAILABLE -> SOLD & AVAILABLE -> LEASED strictly prohibited (409)
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/close-deal`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: 14,
        outcome: 'SOLD',
        reason: 'Direct shortcut forbidden',
      })
      .expect(409);

    // Transition AVAILABLE -> IN_NEGOTIATION (v=14 -> 15)
    await request(app.getHttpServer())
      .patch(`/api/v1/admin/properties/${propId}/transaction-status`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: 14,
        transactionStatus: TransactionStatus.IN_NEGOTIATION,
        reason: 'Buyer entered negotiation',
      })
      .expect(200);

    // Active deal blocks material edits and owner withdrawal (409)
    await request(app.getHttpServer())
      .patch(`/api/v1/properties/${propId}`)
      .set('Authorization', `Bearer ${customerUnverifiedToken}`)
      .send({ expectedVersion: 15, askingPriceNpr: '5500000.00' })
      .expect(409);
    await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/withdraw`)
      .set('Authorization', `Bearer ${customerUnverifiedToken}`)
      .send({ expectedVersion: 15, reason: 'Blocked during deal' })
      .expect(409);

    // Purpose mismatch: SALE cannot be marked LEASED (400)
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/close-deal`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: 15,
        outcome: 'LEASED',
        reason: 'Purpose mismatch test',
      })
      .expect(400);

    // Valid IN_NEGOTIATION -> SOLD (v=15 -> 16)
    const soldRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propId}/close-deal`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: 15,
        outcome: 'SOLD',
        closedAt: '2026-12-31T19:00:00.000Z',
        reason: 'Malpot deed registered',
      })
      .expect(200);
    const soldBody = soldRes.body as {
      publicationStatus: PublicationStatus;
      transactionStatus: TransactionStatus;
      version: number;
    };
    expect(soldBody.publicationStatus).toBe(PublicationStatus.PUBLISHED);
    expect(soldBody.transactionStatus).toBe(TransactionStatus.SOLD);
    expect(soldBody.version).toBe(16);

    const dbSold = await prisma.property.findUniqueOrThrow({
      where: { id: propId },
      select: { publicSoldMonth: true },
    });
    expect(dbSold.publicSoldMonth).toBe('2027-01');

    // Sold showcase opt-out transitions PUBLISHED/SOLD -> WITHDRAWN/SOLD (v=16 -> 17)
    const optOutRes = await request(app.getHttpServer())
      .patch(`/api/v1/properties/${propId}/sold-showcase-preference`)
      .set('Authorization', `Bearer ${customerUnverifiedToken}`)
      .send({ expectedVersion: 16, allowPublicSoldShowcase: false })
      .expect(200);
    expect(
      (optOutRes.body as { publicationStatus: PublicationStatus })
        .publicationStatus,
    ).toBe(PublicationStatus.WITHDRAWN);

    // SOLD property cannot reopen to DRAFT (409)
    await request(app.getHttpServer())
      .post(`/api/v1/properties/${propId}/reopen`)
      .set('Authorization', `Bearer ${customerUnverifiedToken}`)
      .send({ expectedVersion: 17 })
      .expect(409);

    // Clean check that inactive branch test fixture exists
    expect(inactiveBranchId).toBeTruthy();
    expect(otherCustomerId).toBeTruthy();
    expect(adminBranchBId).toBeTruthy();
  });
});
