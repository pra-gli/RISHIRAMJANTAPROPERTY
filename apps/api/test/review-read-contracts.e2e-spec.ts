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
  ListingPurpose,
  PriceUnit,
  PublicationStatus,
  ReviewDecision,
  StatusHistoryActorType,
  TransactionStatus,
  UserCategory,
} from '../src/generated/prisma/enums.js';

describe('Stage 3.3.2 Owner/Internal Review & History Read Contracts (e2e on rishi_property_mig_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  const runSuffix = randomUUID().slice(0, 8);
  const testPassword = 'StrongTestPassword123!';

  let hqBranchId: string;
  let branchBId: string;
  let inactiveBranchId: string;
  let landTypeId: string;

  let ownerCustomerId: string;
  let otherCustomerId: string;
  let staffHqId: string;
  let adminHqId: string;
  let adminBranchBId: string;
  let superAdminId: string;

  let ownerToken: string;
  let otherCustomerToken: string;
  let staffHqToken: string;
  let adminHqToken: string;
  let adminBranchBToken: string;
  let superAdminToken: string;

  let propertyId: string;
  let softDeletedPropertyId: string;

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
        code: `S332-B-${runSuffix}`,
        name: `Stage 3.3.2 Branch B ${runSuffix}`,
        province: 'Bagmati Province',
        district: 'Kathmandu',
        municipality: 'Kathmandu Metropolitan City',
        wardNumber: 10,
        isHeadquarters: false,
        isActive: true,
      },
    });
    branchBId = branchB.id;

    const inactive = await prisma.branch.create({
      data: {
        code: `S332-IN-${runSuffix}`,
        name: `Stage 3.3.2 Inactive Branch ${runSuffix}`,
        province: 'Gandaki Province',
        district: 'Kaski',
        municipality: 'Pokhara Metropolitan City',
        wardNumber: 6,
        isHeadquarters: false,
        isActive: false,
      },
    });
    inactiveBranchId = inactive.id;

    const pType = await prisma.propertyType.findUniqueOrThrow({
      where: { code: 'RESIDENTIAL_LAND' },
    });
    landTypeId = pType.id;

    const passwordHash = await argon2.hash(testPassword);

    const createTestUser = async (params: {
      prefix: string;
      userCategory: UserCategory;
      activeMode?: AccountMode;
      roleCode?: 'STAFF' | 'ADMIN' | 'SUPER_ADMIN';
      branchId?: string | null;
    }) => {
      const email = `${params.prefix}.${runSuffix}@example.com`.toLowerCase();
      const created = await prisma.user.create({
        data: {
          email,
          emailVerifiedAt: new Date(),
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
      if (params.roleCode) {
        const role = await prisma.role.findUniqueOrThrow({
          where: { code: params.roleCode },
        });
        await prisma.userRole.create({
          data: {
            userId: created.id,
            roleId: role.id,
            branchId: params.branchId ?? null,
          },
        });
      }
      return { id: created.id, email };
    };

    const owner = await createTestUser({
      prefix: 's332owner',
      userCategory: UserCategory.CUSTOMER,
      activeMode: AccountMode.BUYER, // Verify BUYER mode still reads own reviews/history
    });
    ownerCustomerId = owner.id;

    const otherCust = await createTestUser({
      prefix: 's332other',
      userCategory: UserCategory.CUSTOMER,
      activeMode: AccountMode.SELLER,
    });
    otherCustomerId = otherCust.id;

    const staff = await createTestUser({
      prefix: 's332staff',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'STAFF',
      branchId: hqBranchId,
    });
    staffHqId = staff.id;

    const adminHq = await createTestUser({
      prefix: 's332adminhq',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'ADMIN',
      branchId: hqBranchId,
    });
    adminHqId = adminHq.id;

    const adminB = await createTestUser({
      prefix: 's332adminb',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'ADMIN',
      branchId: branchBId,
    });
    adminBranchBId = adminB.id;

    const sup = await createTestUser({
      prefix: 's332super',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'SUPER_ADMIN',
      branchId: null,
    });
    superAdminId = sup.id;

    // Seed property in UNDER_REVIEW with exact GPS, prior decided review, current open review, and history
    const prop = await prisma.property.create({
      data: {
        propertyCode: `S332-${runSuffix}`,
        slug: `s332-listing-${runSuffix}`,
        ownerUserId: ownerCustomerId,
        createdByUserId: ownerCustomerId,
        branchId: hqBranchId,
        propertyTypeId: landTypeId,
        title: `Stage 3.3.2 Review Read Test ${runSuffix}`,
        description: 'Property for sanitized review and history E2E tests.',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '4200000.00',
        priceUnit: PriceUnit.TOTAL,
        publicationStatus: PublicationStatus.UNDER_REVIEW,
        transactionStatus: TransactionStatus.NONE,
        submittedAt: new Date('2026-12-20T08:15:00.000Z'),
        submittedByUserId: ownerCustomerId,
        address: {
          create: {
            province: 'Sudurpashchim Province',
            district: 'Kanchanpur',
            municipality: 'Punarbas Municipality',
            wardNumber: 6,
            toleLocality: 'Main Bazaar',
            privateStreetNote: 'CONFIDENTIAL GATE CODE 999',
            exactLatitude: '28.6155000',
            exactLongitude: '80.4255000',
          },
        },
      },
    });
    propertyId = prop.id;

    const review1 = await prisma.propertyReview.create({
      data: {
        propertyId,
        cycleNumber: 1,
        assignedReviewerUserId: staffHqId,
        decidedByUserId: adminHqId,
        decision: ReviewDecision.CHANGES_REQUESTED,
        ownerMessage: 'Please verify boundary setback in Ward 6.',
        decisionReason: 'CONFIDENTIAL INTERNAL DOC DISCREPANCY',
        internalNotes: 'CONFIDENTIAL STAFF NOTE: check GPS 28.6155',
        decidedAt: new Date('2026-12-20T08:30:00.000Z'),
      },
    });

    await prisma.propertyReview.create({
      data: {
        propertyId,
        cycleNumber: 2,
        previousReviewId: review1.id,
        assignedReviewerUserId: staffHqId,
        ownerMessage: null,
        internalNotes: 'Cycle 2 open review confidential note',
      },
    });

    await prisma.propertyStatusHistory.create({
      data: {
        propertyId,
        actorType: StatusHistoryActorType.USER,
        changedByUserId: ownerCustomerId,
        fromPublicationStatus: null,
        toPublicationStatus: PublicationStatus.DRAFT,
        fromTransactionStatus: null,
        toTransactionStatus: TransactionStatus.NONE,
        reasonCode: 'PROPERTY_DRAFT_CREATED',
        reasonDetail: 'CONFIDENTIAL DRAFT SOURCE METADATA',
        metadata: { internalToken: 'secret-tag' },
        createdAt: new Date('2026-12-20T08:00:00.000Z'),
      },
    });

    await prisma.propertyStatusHistory.create({
      data: {
        propertyId,
        actorType: StatusHistoryActorType.USER,
        changedByUserId: adminHqId,
        fromPublicationStatus: PublicationStatus.UNDER_REVIEW,
        toPublicationStatus: PublicationStatus.DRAFT,
        fromTransactionStatus: TransactionStatus.NONE,
        toTransactionStatus: TransactionStatus.NONE,
        reasonCode: 'REVIEW_CHANGES_REQUESTED',
        reasonDetail: 'INTERNAL REVIEW ESCALATION SECRET',
        metadata: { reviewer: adminHqId, gps: '28.6155,80.4255' },
        createdAt: new Date('2026-12-20T08:30:00.000Z'),
      },
    });

    // Seed soft-deleted property to test STAFF 404 vs ADMIN read contract
    const deletedProp = await prisma.property.create({
      data: {
        propertyCode: `S332D-${runSuffix}`,
        slug: `s332-deleted-${runSuffix}`,
        ownerUserId: ownerCustomerId,
        createdByUserId: ownerCustomerId,
        branchId: hqBranchId,
        propertyTypeId: landTypeId,
        title: `Stage 3.3.2 Deleted Property ${runSuffix}`,
        description: 'Soft-deleted property for review read masking.',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '1500000.00',
        priceUnit: PriceUnit.TOTAL,
        publicationStatus: PublicationStatus.DRAFT,
        transactionStatus: TransactionStatus.NONE,
        deletedAt: new Date(),
        deletedByUserId: adminHqId,
        deletionReason: 'Archived for test',
      },
    });
    softDeletedPropertyId = deletedProp.id;

    ownerToken = await loginForToken(owner.email);
    otherCustomerToken = await loginForToken(otherCust.email);
    staffHqToken = await loginForToken(staff.email);
    adminHqToken = await loginForToken(adminHq.email);
    adminBranchBToken = await loginForToken(adminB.email);
    superAdminToken = await loginForToken(sup.email);
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('returns sanitized owner reviews & chronological history while hiding internal notes, reviewer IDs, decisionReason, and GPS', async () => {
    const reviewsRes = await request(app.getHttpServer())
      .get(`/api/v1/properties/${propertyId}/reviews`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);

    const reviewsText = JSON.stringify(reviewsRes.body);
    const reviewsBody = reviewsRes.body as {
      items: Array<Record<string, unknown>>;
      total: number;
      page: number;
      limit: number;
    };

    expect(reviewsBody.total).toBe(2);
    expect(reviewsBody.items).toHaveLength(2);
    expect(reviewsBody.items[0].cycleNumber).toBe(1);
    expect(reviewsBody.items[0].ownerMessage).toBe(
      'Please verify boundary setback in Ward 6.',
    );
    expect(reviewsBody.items[1].cycleNumber).toBe(2);
    expect(reviewsBody.items[1].status).toBe('OPEN');
    expect(reviewsBody.items[1].ownerMessage).toBeNull();

    for (const secret of [
      'decisionReason',
      'internalNotes',
      'assignedReviewerUserId',
      'decidedByUserId',
      'previousReviewId',
      'closedReason',
      'CONFIDENTIAL INTERNAL DOC DISCREPANCY',
      'CONFIDENTIAL STAFF NOTE',
      staffHqId,
      adminHqId,
      '28.6155',
      '80.4255',
      'CONFIDENTIAL GATE CODE 999',
    ]) {
      expect(reviewsText).not.toContain(secret);
    }

    // Chronological status history
    const historyRes = await request(app.getHttpServer())
      .get(`/api/v1/properties/${propertyId}/history?page=1&limit=10`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);

    const historyText = JSON.stringify(historyRes.body);
    const historyBody = historyRes.body as {
      items: Array<{
        toPublicationStatus: PublicationStatus;
        summary: string;
        occurredAt: string;
      }>;
      total: number;
    };

    expect(historyBody.total).toBe(2);
    expect(historyBody.items[0].summary).toBe('Property draft created.');
    expect(historyBody.items[1].summary).toBe(
      'Changes were requested before the listing can proceed.',
    );
    expect(new Date(historyBody.items[0].occurredAt).getTime()).toBeLessThan(
      new Date(historyBody.items[1].occurredAt).getTime(),
    );

    for (const secret of [
      'changedByUserId',
      'reasonDetail',
      'actorType',
      'metadata',
      'CONFIDENTIAL DRAFT SOURCE METADATA',
      'INTERNAL REVIEW ESCALATION SECRET',
      'secret-tag',
      adminHqId,
      '28.6155',
    ]) {
      expect(historyText).not.toContain(secret);
    }

    // Pagination bounds enforced
    await request(app.getHttpServer())
      .get(`/api/v1/properties/${propertyId}/history?limit=101`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(400);

    // Other customer receives 404 (privacy masked)
    await request(app.getHttpServer())
      .get(`/api/v1/properties/${propertyId}/reviews`)
      .set('Authorization', `Bearer ${otherCustomerToken}`)
      .expect(404);

    await request(app.getHttpServer())
      .get(`/api/v1/properties/${propertyId}/history`)
      .set('Authorization', `Bearer ${otherCustomerToken}`)
      .expect(404);

    // Soft-deleted property returns 404 to owner
    await request(app.getHttpServer())
      .get(`/api/v1/properties/${softDeletedPropertyId}/reviews`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(404);
  });

  it('enforces internal permissions, branch isolation, active branch check for SUPER_ADMIN, and internal DTO access', async () => {
    // Customer blocked 403 from internal review routes
    await request(app.getHttpServer())
      .get('/api/v1/admin/properties/reviews/queue')
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(403);

    await request(app.getHttpServer())
      .get(`/api/v1/admin/properties/${propertyId}/reviews`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(403);

    // Wrong-branch admin rejected 403
    await request(app.getHttpServer())
      .get(`/api/v1/admin/properties/${propertyId}/reviews`)
      .set('Authorization', `Bearer ${adminBranchBToken}`)
      .expect(403);

    await request(app.getHttpServer())
      .get(`/api/v1/admin/properties/${propertyId}/history`)
      .set('Authorization', `Bearer ${adminBranchBToken}`)
      .expect(403);

    // Inactive target branch rejected for global SUPER_ADMIN on review queue
    await request(app.getHttpServer())
      .get(
        `/api/v1/admin/properties/reviews/queue?branchId=${inactiveBranchId}`,
      )
      .set('Authorization', `Bearer ${superAdminToken}`)
      .expect(403);

    // Same-branch STAFF accesses internal reviews & queue, and soft-deleted property is 404 for STAFF vs 200 for ADMIN
    const queueRes = await request(app.getHttpServer())
      .get(
        `/api/v1/admin/properties/reviews/queue?branchId=${hqBranchId}&assignedToMe=true`,
      )
      .set('Authorization', `Bearer ${staffHqToken}`)
      .expect(200);

    const queueItems = (
      queueRes.body as { items: Array<{ propertyId: string }> }
    ).items;
    expect(queueItems.some((item) => item.propertyId === propertyId)).toBe(
      true,
    );

    const internalReviewsRes = await request(app.getHttpServer())
      .get(`/api/v1/admin/properties/${propertyId}/reviews`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .expect(200);

    const internalReviewsBody = internalReviewsRes.body as {
      items: Array<{
        decisionReason: string | null;
        internalNotes: string | null;
        assignedReviewerUserId: string | null;
      }>;
    };
    expect(internalReviewsBody.items[0].decisionReason).toBe(
      'CONFIDENTIAL INTERNAL DOC DISCREPANCY',
    );
    expect(internalReviewsBody.items[0].assignedReviewerUserId).toBe(staffHqId);

    await request(app.getHttpServer())
      .get(`/api/v1/admin/properties/${softDeletedPropertyId}/reviews`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .expect(404);

    await request(app.getHttpServer())
      .get(`/api/v1/admin/properties/${softDeletedPropertyId}/reviews`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .expect(200);

    // Verify unused test user IDs referenced cleanly
    expect(otherCustomerId).toBeTruthy();
    expect(adminBranchBId).toBeTruthy();
    expect(superAdminId).toBeTruthy();
  });
});
