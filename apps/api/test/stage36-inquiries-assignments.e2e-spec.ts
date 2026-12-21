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
  AccountStatus,
  AssignmentScope,
  InquiryStatus,
  ListingPurpose,
  PriceUnit,
  PublicationStatus,
  ReviewDecision,
  TransactionStatus,
  UserCategory,
} from '../src/generated/prisma/enums.js';

const REQUIRED_DB = 'rishi_property_mig_test' as const;

describe('Stage 3.6 Authenticated Customer Inquiries & Broker Assignments (E2E)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  const runSuffix = randomUUID().slice(0, 8);
  const password = 'StrongStage36Password!';

  let hqBranchId: string;
  let altBranchId: string;
  let landTypeId: string;

  let ownerUserId: string;
  let buyerAUserId: string;
  let buyerBUserId: string;
  let staffHqUserId: string;
  let brokerHqUserId: string;
  let brokerHq2UserId: string;
  let brokerAltUserId: string;
  let inactiveBrokerUserId: string;

  let ownerToken: string;
  let buyerAToken: string;
  let buyerBToken: string;
  let staffHqToken: string;
  let brokerHqToken: string;

  let publishedPropId: string;
  let draftPropId: string;
  let pausedPropId: string;

  async function login(email: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password })
      .expect(200);
    return (res.body as { accessToken: string }).accessToken;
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
    const dbCheck = await prisma.$queryRaw<Array<{ db: string }>>`
      SELECT current_database() AS db
    `;
    if (dbCheck[0]?.db !== REQUIRED_DB) {
      await app.close();
      throw new Error(
        `ABORTING E2E TEST: expected "${REQUIRED_DB}", got "${String(dbCheck[0]?.db)}"`,
      );
    }

    const hqBranch = await prisma.branch.findUniqueOrThrow({
      where: { code: 'PUNARBAS-HQ' },
      select: { id: true },
    });
    hqBranchId = hqBranch.id;

    const altBranch = await prisma.branch.create({
      data: {
        code: `S36-ALT-${runSuffix}`,
        name: `Stage 36 Alt Branch ${runSuffix}`,
        province: 'Bagmati Province',
        district: 'Kathmandu',
        municipality: 'Kathmandu Metropolitan City',
        wardNumber: 1,
        isActive: true,
      },
      select: { id: true },
    });
    altBranchId = altBranch.id;

    const landType = await prisma.propertyType.findUniqueOrThrow({
      where: { code: 'RESIDENTIAL_LAND' },
      select: { id: true },
    });
    landTypeId = landType.id;

    const pwHash = await argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });

    const [staffRole, brokerRole] = await Promise.all([
      prisma.role.findUniqueOrThrow({ where: { code: 'STAFF' } }),
      prisma.role.findUniqueOrThrow({ where: { code: 'BROKER' } }),
    ]);

    const createUser = async (
      prefix: string,
      category: UserCategory,
      status: AccountStatus = AccountStatus.ACTIVE,
    ) => {
      const email = `s36-${prefix}-${runSuffix}@example.com`;
      const u = await prisma.user.create({
        data: {
          email,
          passwordHash: pwHash,
          userCategory: category,
          status,
          emailVerifiedAt: new Date(),
          profile: { create: { fullName: `Stage36 ${prefix}` } },
        },
        select: { id: true },
      });
      return { id: u.id, email };
    };

    const owner = await createUser('owner', UserCategory.CUSTOMER);
    const buyerA = await createUser('buyera', UserCategory.CUSTOMER);
    const buyerB = await createUser('buyerb', UserCategory.CUSTOMER);
    const staffHq = await createUser('staffhq', UserCategory.INTERNAL);
    const brokerHq = await createUser('brokerhq', UserCategory.INTERNAL);
    const brokerHq2 = await createUser('brokerhq2', UserCategory.INTERNAL);
    const brokerAlt = await createUser('brokeralt', UserCategory.INTERNAL);
    const inactiveBroker = await createUser(
      'inactivebroker',
      UserCategory.INTERNAL,
      AccountStatus.SUSPENDED,
    );

    ownerUserId = owner.id;
    buyerAUserId = buyerA.id;
    buyerBUserId = buyerB.id;
    staffHqUserId = staffHq.id;
    brokerHqUserId = brokerHq.id;
    brokerHq2UserId = brokerHq2.id;
    brokerAltUserId = brokerAlt.id;
    inactiveBrokerUserId = inactiveBroker.id;

    await prisma.userRole.createMany({
      data: [
        { userId: staffHqUserId, roleId: staffRole.id, branchId: hqBranchId },
        { userId: brokerHqUserId, roleId: brokerRole.id, branchId: hqBranchId },
        {
          userId: brokerHq2UserId,
          roleId: brokerRole.id,
          branchId: hqBranchId,
        },
        {
          userId: brokerAltUserId,
          roleId: brokerRole.id,
          branchId: altBranchId,
        },
        {
          userId: inactiveBrokerUserId,
          roleId: brokerRole.id,
          branchId: hqBranchId,
        },
      ],
    });

    [ownerToken, buyerAToken, buyerBToken, staffHqToken, brokerHqToken] =
      await Promise.all([
        login(owner.email),
        login(buyerA.email),
        login(buyerB.email),
        login(staffHq.email),
        login(brokerHq.email),
      ]);

    const makeProp = async (
      key: string,
      pub: PublicationStatus,
      tx: TransactionStatus,
    ) => {
      const p = await prisma.property.create({
        data: {
          propertyCode: `RRJP-S36-${key}-${runSuffix}`.slice(0, 32),
          slug: `s36-${key}-${runSuffix}`,
          ownerUserId,
          createdByUserId: ownerUserId,
          branchId: hqBranchId,
          propertyTypeId: landTypeId,
          title: `Stage 36 ${key} Land`,
          description: 'Stage 36 inquiry test property',
          purpose: ListingPurpose.SALE,
          askingPriceNpr: '1500000.00',
          priceUnit: PriceUnit.PER_AANA,
          canonicalAreaSqMeters: '127.184262',
          derivedAreaSqFeet: '1369.0000',
          areaDisplaySummary: '4 Aana',
          publicationStatus: PublicationStatus.DRAFT,
          transactionStatus: TransactionStatus.NONE,
        },
        select: { id: true },
      });

      await prisma.propertyAddress.create({
        data: {
          propertyId: p.id,
          province: 'Sudurpashchim Province',
          district: 'Kanchanpur',
          municipality: 'Punarbas Municipality',
          wardNumber: 6,
          toleLocality: 'Tribhuvanbasti',
        },
      });

      if (pub !== PublicationStatus.DRAFT) {
        const rev = await prisma.propertyReview.create({
          data: {
            propertyId: p.id,
            cycleNumber: 1,
            decidedByUserId: staffHqUserId,
            decision: ReviewDecision.APPROVED,
            decidedAt: new Date(Date.now() - 86_400_000),
          },
          select: { id: true },
        });
        await prisma.property.update({
          where: { id: p.id },
          data: {
            publicationStatus: pub,
            transactionStatus: tx,
            approvedAt: new Date(Date.now() - 7200_000),
            approvedByUserId: staffHqUserId,
            approvedReviewId: rev.id,
            publishedAt: new Date(Date.now() - 3600_000),
            publishedByUserId: staffHqUserId,
            expiresAt: new Date(Date.now() + 60 * 86_400_000),
            expiryCycleSeq: 1,
          },
        });
      }

      return p.id;
    };

    publishedPropId = await makeProp(
      'PUB',
      PublicationStatus.PUBLISHED,
      TransactionStatus.AVAILABLE,
    );
    draftPropId = await makeProp(
      'DRF',
      PublicationStatus.DRAFT,
      TransactionStatus.NONE,
    );
    pausedPropId = await makeProp(
      'PSD',
      PublicationStatus.PAUSED,
      TransactionStatus.AVAILABLE,
    );
  }, 60_000);

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('enforces customer inquiry creation, auth, impersonation rejection, self-inquiry, eligibility, and privacy', async () => {
    // 1. Anonymous -> 401
    await request(app.getHttpServer())
      .post('/api/v1/inquiries')
      .send({ propertyId: publishedPropId, message: 'Hello' })
      .expect(401);

    // 2. Internal user cannot use customer inquiry endpoint -> 403
    await request(app.getHttpServer())
      .post('/api/v1/inquiries')
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({ propertyId: publishedPropId, message: 'Internal misuse' })
      .expect(403);

    // 3. Submitted buyerUserId impersonation rejected -> 400 (forbidNonWhitelisted)
    await request(app.getHttpServer())
      .post('/api/v1/inquiries')
      .set('Authorization', `Bearer ${buyerAToken}`)
      .send({
        propertyId: publishedPropId,
        buyerUserId: buyerBUserId,
        message: 'Impersonation attempt',
      })
      .expect(400);

    // 4. Owner self-inquiry -> 403
    await request(app.getHttpServer())
      .post('/api/v1/inquiries')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ propertyId: publishedPropId, message: 'Own property' })
      .expect(403);

    // 5. Ineligible property states -> 409
    await request(app.getHttpServer())
      .post('/api/v1/inquiries')
      .set('Authorization', `Bearer ${buyerAToken}`)
      .send({ propertyId: draftPropId, message: 'Draft property' })
      .expect(409);
    await request(app.getHttpServer())
      .post('/api/v1/inquiries')
      .set('Authorization', `Bearer ${buyerAToken}`)
      .send({ propertyId: pausedPropId, message: 'Paused property' })
      .expect(409);

    // 6. Valid inquiry creation (does NOT increment Property.version)
    const beforeProp = await prisma.property.findUniqueOrThrow({
      where: { id: publishedPropId },
      select: { version: true },
    });

    const createdRes = await request(app.getHttpServer())
      .post('/api/v1/inquiries')
      .set('Authorization', `Bearer ${buyerAToken}`)
      .send({
        propertyId: publishedPropId,
        message: 'Interested in visiting this land plot.',
        preferredContactWindow: 'Afternoon',
      })
      .expect(201);

    const inquiry = createdRes.body as { id: string; inquiryCode: string };
    expect(inquiry.inquiryCode).toMatch(/^RRJP-INQ-/);

    const afterProp = await prisma.property.findUniqueOrThrow({
      where: { id: publishedPropId },
      select: { version: true },
    });
    expect(afterProp.version).toBe(beforeProp.version);

    // 7. Customer B IDOR -> 404
    await request(app.getHttpServer())
      .get(`/api/v1/inquiries/${inquiry.id}`)
      .set('Authorization', `Bearer ${buyerBToken}`)
      .expect(404);

    // 8. Customer A history contains only own inquiry
    const myRes = await request(app.getHttpServer())
      .get('/api/v1/inquiries/my')
      .set('Authorization', `Bearer ${buyerAToken}`)
      .expect(200);
    expect(
      (myRes.body as { items: Array<{ id: string }> }).items.some(
        (i) => i.id === inquiry.id,
      ),
    ).toBe(true);

    // 9. Duplicate open inquiry prevented -> 409
    await request(app.getHttpServer())
      .post('/api/v1/inquiries')
      .set('Authorization', `Bearer ${buyerAToken}`)
      .send({ propertyId: publishedPropId, message: 'Duplicate open' })
      .expect(409);
  });

  it('prevents concurrent duplicate open inquiries and allows new inquiry after closure', async () => {
    // Concurrent duplicate inquiry attempts by buyerB -> exactly one 201 and one 409
    const [r1, r2] = await Promise.all([
      request(app.getHttpServer())
        .post('/api/v1/inquiries')
        .set('Authorization', `Bearer ${buyerBToken}`)
        .send({ propertyId: publishedPropId, message: 'Concurrent 1' }),
      request(app.getHttpServer())
        .post('/api/v1/inquiries')
        .set('Authorization', `Bearer ${buyerBToken}`)
        .send({ propertyId: publishedPropId, message: 'Concurrent 2' }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const createdId =
      r1.status === 201
        ? (r1.body as { id: string }).id
        : (r2.body as { id: string }).id;

    // Staff closes inquiry -> buyerB can now submit a new inquiry
    await request(app.getHttpServer())
      .patch(`/api/v1/admin/inquiries/${createdId}/status`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({
        status: InquiryStatus.CLOSED_NOT_INTERESTED,
        closedReason: 'Buyer rescheduled indefinitely',
        internalNote: 'CONFIDENTIAL_STAFF_NOTE',
      })
      .expect(200);

    // Customer cannot see internalNote
    const custRead = await request(app.getHttpServer())
      .get(`/api/v1/inquiries/${createdId}`)
      .set('Authorization', `Bearer ${buyerBToken}`)
      .expect(200);
    expect(JSON.stringify(custRead.body)).not.toContain(
      'CONFIDENTIAL_STAFF_NOTE',
    );

    // New inquiry allowed after closure
    await request(app.getHttpServer())
      .post('/api/v1/inquiries')
      .set('Authorization', `Bearer ${buyerBToken}`)
      .send({ propertyId: publishedPropId, message: 'Re-inquiring later' })
      .expect(201);
  });

  it('enforces broker assignment, eligibility, branch scope, concurrency, and historical reassignment preservation', async () => {
    // CUSTOMER cannot access assignment admin -> 403
    await request(app.getHttpServer())
      .post('/api/v1/admin/broker-assignments')
      .set('Authorization', `Bearer ${buyerAToken}`)
      .send({
        propertyId: publishedPropId,
        assignedToUserId: brokerHqUserId,
        scope: AssignmentScope.LISTING_MANAGEMENT,
      })
      .expect(403);

    // BROKER without property:assign_broker -> 403
    await request(app.getHttpServer())
      .post('/api/v1/admin/broker-assignments')
      .set('Authorization', `Bearer ${brokerHqToken}`)
      .send({
        propertyId: publishedPropId,
        assignedToUserId: brokerHqUserId,
        scope: AssignmentScope.LISTING_MANAGEMENT,
      })
      .expect(403);

    // Inactive / cross-branch / CUSTOMER target broker -> 400
    await request(app.getHttpServer())
      .post('/api/v1/admin/broker-assignments')
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({
        propertyId: publishedPropId,
        assignedToUserId: inactiveBrokerUserId,
        scope: AssignmentScope.LISTING_MANAGEMENT,
      })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/v1/admin/broker-assignments')
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({
        propertyId: publishedPropId,
        assignedToUserId: brokerAltUserId,
        scope: AssignmentScope.LISTING_MANAGEMENT,
      })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/v1/admin/broker-assignments')
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({
        propertyId: publishedPropId,
        assignedToUserId: buyerAUserId,
        scope: AssignmentScope.LISTING_MANAGEMENT,
      })
      .expect(400);

    // Concurrent assignment attempts for same scope -> exactly one 201 and one 409
    const [a1, a2] = await Promise.all([
      request(app.getHttpServer())
        .post('/api/v1/admin/broker-assignments')
        .set('Authorization', `Bearer ${staffHqToken}`)
        .send({
          propertyId: publishedPropId,
          assignedToUserId: brokerHqUserId,
          scope: AssignmentScope.LISTING_MANAGEMENT,
          assignmentNote: 'Primary listing broker',
        }),
      request(app.getHttpServer())
        .post('/api/v1/admin/broker-assignments')
        .set('Authorization', `Bearer ${staffHqToken}`)
        .send({
          propertyId: publishedPropId,
          assignedToUserId: brokerHq2UserId,
          scope: AssignmentScope.LISTING_MANAGEMENT,
          assignmentNote: 'Competing assignment',
        }),
    ]);

    expect([a1.status, a2.status].sort()).toEqual([201, 409]);
    const activeId =
      a1.status === 201
        ? (a1.body as { id: string }).id
        : (a2.body as { id: string }).id;
    const otherBrokerId = a1.status === 201 ? brokerHq2UserId : brokerHqUserId;

    // Reassign preserves historical record and creates new active assignment
    await request(app.getHttpServer())
      .post(`/api/v1/admin/broker-assignments/${activeId}/reassign`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({
        assignedToUserId: otherBrokerId,
        unassignReason: 'Workload balancing',
        assignmentNote: 'Reassigned to second branch broker',
      })
      .expect(201);

    const historyRes = await request(app.getHttpServer())
      .get('/api/v1/admin/broker-assignments')
      .set('Authorization', `Bearer ${staffHqToken}`)
      .query({ propertyId: publishedPropId })
      .expect(200);

    const items = (
      historyRes.body as {
        items: Array<{
          id: string;
          isActive: boolean;
          unassignReason: string | null;
        }>;
      }
    ).items;
    expect(items).toHaveLength(2);
    expect(items.filter((i) => i.isActive)).toHaveLength(1);
    expect(items.find((i) => i.id === activeId)?.isActive).toBe(false);
    expect(items.find((i) => i.id === activeId)?.unassignReason).toBe(
      'Workload balancing',
    );
  });
});
