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
  BookingStatus,
  CommissionRuleType,
  CommissionStatus,
  DealCaseStatus,
  FileScanStatus,
  ListingPurpose,
  OfferStatus,
  OwnershipTransferStage,
  PriceUnit,
  PropertyDocumentType,
  PublicationStatus,
  ReviewDecision,
  SiteVisitStatus,
  TransactionStatus,
  UserCategory,
} from '../src/generated/prisma/enums.js';

const REQUIRED_DB = 'rishi_property_mig_test' as const;

describe('Stage 3.7 Deal, Offer, Booking, Site Visit, Due Diligence, Transfer & Commission (E2E)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  const runSuffix = randomUUID().slice(0, 8);
  const password = 'StrongStage37Password!';

  let hqBranchId: string;
  let altBranchId: string;
  let landTypeId: string;

  let ownerUserId: string;
  let adminUserId: string;

  let ownerToken: string;
  let buyerToken: string;
  let otherBuyerToken: string;
  let adminToken: string;
  let altAdminToken: string;

  let propertyId: string;
  let propertyDocId: string;
  let secondPropertyId: string;
  let otherPropertyDocId: string;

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

    const altBranch = await prisma.branch.upsert({
      where: { code: `S37-ALT-${runSuffix}`.slice(0, 32) },
      create: {
        code: `S37-ALT-${runSuffix}`.slice(0, 32),
        name: 'Stage 37 Alt Branch',
        province: 'Bagmati Province',
        district: 'Kathmandu',
        municipality: 'Kathmandu Metropolitan City',
        wardNumber: 1,
        isActive: true,
      },
      update: {},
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
    const adminRole = await prisma.role.findUniqueOrThrow({
      where: { code: 'ADMIN' },
    });

    const makeUser = async (prefix: string, cat: UserCategory) => {
      const email = `s37-${prefix}-${runSuffix}@example.com`;
      const u = await prisma.user.create({
        data: {
          email,
          passwordHash: pwHash,
          userCategory: cat,
          status: AccountStatus.ACTIVE,
          emailVerifiedAt: new Date(),
          profile: { create: { fullName: `Stage37 ${prefix}` } },
        },
        select: { id: true },
      });
      return { id: u.id, email };
    };

    const owner = await makeUser('owner', UserCategory.CUSTOMER);
    const buyer = await makeUser('buyer', UserCategory.CUSTOMER);
    const otherBuyer = await makeUser('other', UserCategory.CUSTOMER);
    const admin = await makeUser('admin', UserCategory.INTERNAL);
    const altAdmin = await makeUser('alt-admin', UserCategory.INTERNAL);

    ownerUserId = owner.id;
    adminUserId = admin.id;

    await prisma.userRole.create({
      data: { userId: adminUserId, roleId: adminRole.id, branchId: hqBranchId },
    });
    await prisma.userRole.create({
      data: {
        userId: altAdmin.id,
        roleId: adminRole.id,
        branchId: altBranchId,
      },
    });

    [ownerToken, buyerToken, otherBuyerToken, adminToken, altAdminToken] =
      await Promise.all([
        login(owner.email),
        login(buyer.email),
        login(otherBuyer.email),
        login(admin.email),
        login(altAdmin.email),
      ]);

    const prop = await prisma.property.create({
      data: {
        propertyCode: `RRJP-S37-${runSuffix}`.slice(0, 32),
        slug: `s37-land-${runSuffix}`,
        ownerUserId,
        createdByUserId: ownerUserId,
        branchId: hqBranchId,
        propertyTypeId: landTypeId,
        title: 'Stage 37 Transaction Land',
        description: 'Stage 37 full deal lifecycle test property',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '15000000.00',
        priceUnit: PriceUnit.TOTAL,
        canonicalAreaSqMeters: '508.737047',
        derivedAreaSqFeet: '5476.0000',
        areaDisplaySummary: '1 Ropani',
        publicationStatus: PublicationStatus.DRAFT,
        transactionStatus: TransactionStatus.NONE,
      },
      select: { id: true },
    });
    propertyId = prop.id;

    await prisma.propertyAddress.create({
      data: {
        propertyId,
        province: 'Sudurpashchim Province',
        district: 'Kanchanpur',
        municipality: 'Punarbas Municipality',
        wardNumber: 6,
        toleLocality: 'Tribhuvanbasti',
      },
    });

    const rev = await prisma.propertyReview.create({
      data: {
        propertyId,
        cycleNumber: 1,
        decidedByUserId: adminUserId,
        decision: ReviewDecision.APPROVED,
        decidedAt: new Date(Date.now() - 86_400_000),
      },
      select: { id: true },
    });

    await prisma.property.update({
      where: { id: propertyId },
      data: {
        publicationStatus: PublicationStatus.PUBLISHED,
        transactionStatus: TransactionStatus.AVAILABLE,
        approvedAt: new Date(Date.now() - 7200_000),
        approvedByUserId: adminUserId,
        approvedReviewId: rev.id,
        publishedAt: new Date(Date.now() - 3600_000),
        publishedByUserId: adminUserId,
        expiresAt: new Date(Date.now() + 60 * 86_400_000),
        expiryCycleSeq: 1,
      },
    });

    const propDoc = await prisma.propertyDocument.create({
      data: {
        propertyId,
        uploadedByUserId: ownerUserId,
        documentType: PropertyDocumentType.LALPURJA,
        title: 'Primary Lalpurja',
        storageBucket: 'rrjp-docs-evidence',
        objectKey: `test/s37-${runSuffix}-primary-lalpurja.pdf`,
        mimeType: 'application/pdf',
        fileSizeBytes: 1024,
        scanStatus: FileScanStatus.CLEAN,
      },
      select: { id: true },
    });
    propertyDocId = propDoc.id;

    const otherProp = await prisma.property.create({
      data: {
        propertyCode: `RRJP-S37O-${runSuffix}`.slice(0, 32),
        slug: `s37-other-land-${runSuffix}`,
        ownerUserId,
        createdByUserId: ownerUserId,
        branchId: hqBranchId,
        propertyTypeId: landTypeId,
        title: 'Stage 37 Other Property',
        description: 'Other property for cross-property document IDOR test',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '9000000.00',
        priceUnit: PriceUnit.TOTAL,
        canonicalAreaSqMeters: '508.737047',
        derivedAreaSqFeet: '5476.0000',
        areaDisplaySummary: '1 Ropani',
        publicationStatus: PublicationStatus.DRAFT,
        transactionStatus: TransactionStatus.NONE,
      },
      select: { id: true },
    });
    secondPropertyId = otherProp.id;

    await prisma.propertyAddress.create({
      data: {
        propertyId: secondPropertyId,
        province: 'Sudurpashchim Province',
        district: 'Kanchanpur',
        municipality: 'Punarbas Municipality',
        wardNumber: 6,
        toleLocality: 'Tribhuvanbasti',
      },
    });

    const otherRev = await prisma.propertyReview.create({
      data: {
        propertyId: secondPropertyId,
        cycleNumber: 1,
        decidedByUserId: adminUserId,
        decision: ReviewDecision.APPROVED,
        decidedAt: new Date(Date.now() - 86_400_000),
      },
      select: { id: true },
    });

    await prisma.property.update({
      where: { id: secondPropertyId },
      data: {
        publicationStatus: PublicationStatus.PUBLISHED,
        transactionStatus: TransactionStatus.AVAILABLE,
        approvedAt: new Date(Date.now() - 7200_000),
        approvedByUserId: adminUserId,
        approvedReviewId: otherRev.id,
        publishedAt: new Date(Date.now() - 3600_000),
        publishedByUserId: adminUserId,
        expiresAt: new Date(Date.now() + 60 * 86_400_000),
        expiryCycleSeq: 1,
      },
    });

    const otherDoc = await prisma.propertyDocument.create({
      data: {
        propertyId: secondPropertyId,
        uploadedByUserId: ownerUserId,
        documentType: PropertyDocumentType.LALPURJA,
        title: 'Foreign Lalpurja',
        storageBucket: 'rrjp-docs-evidence',
        objectKey: `test/s37-${runSuffix}-foreign-lalpurja.pdf`,
        mimeType: 'application/pdf',
        fileSizeBytes: 1024,
        scanStatus: FileScanStatus.CLEAN,
      },
      select: { id: true },
    });
    otherPropertyDocId = otherDoc.id;
  }, 60_000);

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('executes end-to-end deal initiation, offer/counter-offer/acceptance, booking payment verification, site visit, due diligence, ownership transfer, and commission settlement', async () => {
    // 1. Buyer initiates deal case (idempotent)
    const idemKey = `deal-${runSuffix}`;
    const dealRes = await request(app.getHttpServer())
      .post('/api/v1/deals')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ propertyId, idempotencyKey: idemKey })
      .expect(201);
    const deal = dealRes.body as { id: string; status: DealCaseStatus };
    expect(deal.status).toBe(DealCaseStatus.INITIATED);

    // Competing buyer IDOR -> 404
    await request(app.getHttpServer())
      .get(`/api/v1/deals/${deal.id}`)
      .set('Authorization', `Bearer ${otherBuyerToken}`)
      .expect(404);

    // 2. Buyer submits offer; Seller counters; Seller accepts counter
    const futureValidUntil = new Date(
      Date.now() + 7 * 86_400_000,
    ).toISOString();
    const offerRes = await request(app.getHttpServer())
      .post(`/api/v1/deals/${deal.id}/offers`)
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        amountNpr: '14000000.00',
        proposedTerms: '30 days closing',
        validUntil: futureValidUntil,
      })
      .expect(201);
    const offer1 = offerRes.body as { id: string };

    const counterRes = await request(app.getHttpServer())
      .post(`/api/v1/deals/offers/${offer1.id}/counter`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        amountNpr: '14500000.00',
        proposedTerms: '15 days closing',
        validUntil: futureValidUntil,
        reason: 'Countering closer to asking price',
      })
      .expect(201);
    const offer2 = counterRes.body as { id: string };

    // Buyer cannot accept seller's counter on behalf of seller? Wait: only seller accepts in decideOffer
    await request(app.getHttpServer())
      .post(`/api/v1/deals/offers/${offer2.id}/decide`)
      .set('Authorization', `Bearer ${otherBuyerToken}`)
      .send({ decision: 'ACCEPTED' })
      .expect(403);

    const acceptRes = await request(app.getHttpServer())
      .post(`/api/v1/deals/offers/${offer2.id}/decide`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ decision: 'ACCEPTED', reason: 'Agreed' })
      .expect(200);
    expect((acceptRes.body as { status: OfferStatus }).status).toBe(
      OfferStatus.ACCEPTED,
    );

    // 3. Booking creation, payment claim (does NOT verify), and admin verification
    const bookingRes = await request(app.getHttpServer())
      .post(`/api/v1/deals/${deal.id}/bookings`)
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        expectedAmountNpr: '1000000.00',
        dueDate: futureValidUntil,
      })
      .expect(201);
    const booking = bookingRes.body as { id: string };

    // Concurrent duplicate booking on same property -> 409
    await request(app.getHttpServer())
      .post(`/api/v1/deals/${deal.id}/bookings`)
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        expectedAmountNpr: '1000000.00',
        dueDate: futureValidUntil,
      })
      .expect(409);

    const claimRes = await request(app.getHttpServer())
      .post(`/api/v1/deals/bookings/${booking.id}/claim-payment`)
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        claimedPaidAmountNpr: '1000000.00',
        paymentClaimNote: 'Bank transfer ref #123',
      })
      .expect(200);
    expect(
      (claimRes.body as { verifiedPaidAmountNpr: string })
        .verifiedPaidAmountNpr,
    ).toBe('0');

    const verifyRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/deals/bookings/${booking.id}/verify-payment`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ verifiedPaidAmountNpr: '1000000.00', confirmBooking: true })
      .expect(200);
    expect((verifyRes.body as { status: BookingStatus }).status).toBe(
      BookingStatus.CONFIRMED,
    );

    // 4. Site visit request & admin update (Asia/Kathmandu)
    const visitRes = await request(app.getHttpServer())
      .post('/api/v1/site-visits')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        propertyId,
        dealCaseId: deal.id,
        scheduledAt: futureValidUntil,
        participantsNote: 'Buyer + surveyor',
      })
      .expect(201);
    const visit = visitRes.body as { id: string; timezone: string };
    expect(visit.timezone).toBe('Asia/Kathmandu');

    await request(app.getHttpServer())
      .patch(`/api/v1/admin/site-visits/${visit.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        status: SiteVisitStatus.COMPLETED,
        outcomeNote: 'Boundary pillars verified on site',
      })
      .expect(200);

    // 5. Due diligence checklist & closing gate
    const ddRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/deals/${deal.id}/due-diligence`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        itemCode: 'LALPURJA_CHECK',
        title: 'Lalpurja & Kitta Verification',
        isRequired: true,
      })
      .expect(201);
    const ddItem = ddRes.body as { id: string };

    // Transition BOOKED -> DUE_DILIGENCE -> CLOSING_PENDING
    await request(app.getHttpServer())
      .post(`/api/v1/admin/deals/${deal.id}/transition`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ targetStatus: DealCaseStatus.DUE_DILIGENCE, expectedVersion: 5 })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/api/v1/admin/deals/${deal.id}/transition`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        targetStatus: DealCaseStatus.CLOSING_PENDING,
        expectedVersion: 6,
      })
      .expect(200);

    // Closing blocked while required due diligence is PENDING -> 409
    await request(app.getHttpServer())
      .post(`/api/v1/admin/deals/${deal.id}/transition`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ targetStatus: DealCaseStatus.CLOSED, expectedVersion: 7 })
      .expect(409);

    // Waive/verify due diligence -> CLOSED succeeds
    await request(app.getHttpServer())
      .patch(`/api/v1/admin/deals/due-diligence/${ddItem.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'WAIVED', verificationNote: 'Verified in person' })
      .expect(200);

    const closedRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/deals/${deal.id}/transition`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ targetStatus: DealCaseStatus.CLOSED, expectedVersion: 7 })
      .expect(200);
    expect((closedRes.body as { status: DealCaseStatus }).status).toBe(
      DealCaseStatus.CLOSED,
    );

    // 6. Ownership transfer coordination
    const transferRes = await request(app.getHttpServer())
      .patch(`/api/v1/admin/deals/${deal.id}/ownership-transfer`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        stage: OwnershipTransferStage.SUBMITTED_TO_OFFICE,
        officeName: 'Malpot Office Kanchanpur',
        submissionReference: 'MALPOT-2083-101',
      })
      .expect(200);
    expect((transferRes.body as { stage: OwnershipTransferStage }).stage).toBe(
      OwnershipTransferStage.SUBMITTED_TO_OFFICE,
    );

    // 7. Commission calculation, finalization, and settlement (customer denied 403)
    await request(app.getHttpServer())
      .post(`/api/v1/admin/deals/${deal.id}/commissions`)
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        ruleType: CommissionRuleType.PERCENTAGE,
        agreedTransactionAmountNpr: '14500000.00',
        ratePercent: '2.00',
        responsibleParty: 'SELLER',
        payableParty: 'RRJP',
        agreementReference: 'AGR-2026-01',
      })
      .expect(403);

    const comRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/deals/${deal.id}/commissions`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        ruleType: CommissionRuleType.PERCENTAGE,
        agreedTransactionAmountNpr: '14500000.00',
        ratePercent: '2.00',
        responsibleParty: 'SELLER',
        payableParty: 'RRJP',
        agreementReference: 'AGR-2026-01',
      })
      .expect(201);
    const com = comRes.body as { id: string; calculatedAmountNpr: string };
    expect(com.calculatedAmountNpr).toBe('290000');

    await request(app.getHttpServer())
      .post(`/api/v1/admin/deals/commissions/${com.id}/finalize`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ settlementEvidenceNote: 'Approved by branch admin' })
      .expect(200);

    const settleRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/deals/commissions/${com.id}/settle`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        settledAmountNpr: '290000.00',
        settlementEvidenceNote: 'Receipt #RRJP-COM-99',
      })
      .expect(200);
    expect((settleRes.body as { status: CommissionStatus }).status).toBe(
      CommissionStatus.FULLY_SETTLED,
    );

    // 8. Cross-branch admin isolation, cross-property evidence IDOR, and commission adjustment guards
    await request(app.getHttpServer())
      .post(`/api/v1/admin/deals/${deal.id}/commissions`)
      .set('Authorization', `Bearer ${altAdminToken}`)
      .send({
        ruleType: CommissionRuleType.FIXED_NPR,
        agreedTransactionAmountNpr: '14500000.00',
        fixedAmountNpr: '100000.00',
        responsibleParty: 'SELLER',
        payableParty: 'RRJP',
        agreementReference: 'ALT-BRANCH-BLOCKED',
      })
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/api/v1/admin/deals/due-diligence/${ddItem.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        status: 'VERIFIED',
        evidenceDocumentId: otherPropertyDocId,
      })
      .expect(404);

    await request(app.getHttpServer())
      .patch(`/api/v1/admin/deals/${deal.id}/ownership-transfer`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        stage: OwnershipTransferStage.EXTERNALLY_CONFIRMED,
        externalConfirmationSource: 'Malpot Register',
        evidenceDocumentId: otherPropertyDocId,
      })
      .expect(404);

    // Adjusting settled commission below settledAmountNpr -> 400
    await request(app.getHttpServer())
      .post(`/api/v1/admin/deals/commissions/${com.id}/adjust`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        newCalculatedAmountNpr: '200000.00',
        adjustmentReason: 'Cannot drop below settled amount',
      })
      .expect(400);

    // Valid adjustment >= settledAmountNpr -> 200
    const adjustRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/deals/commissions/${com.id}/adjust`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        newCalculatedAmountNpr: '300000.00',
        adjustmentReason: 'Additional closing coordination fee',
      })
      .expect(200);
    expect((adjustRes.body as { status: CommissionStatus }).status).toBe(
      CommissionStatus.ADJUSTED,
    );
  });

  it('enforces concurrent booking lock safety, cancelled booking verification block, unfinalized commission block, and site-visit IDOR guards', async () => {
    const dealRes = await request(app.getHttpServer())
      .post('/api/v1/deals')
      .set('Authorization', `Bearer ${otherBuyerToken}`)
      .send({ propertyId: secondPropertyId })
      .expect(201);
    const deal = dealRes.body as { id: string };

    const validUntil = new Date(Date.now() + 7 * 86_400_000).toISOString();

    // Owner cannot request buyer site visit on own property -> 403
    await request(app.getHttpServer())
      .post('/api/v1/site-visits')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ propertyId: secondPropertyId, scheduledAt: validUntil })
      .expect(403);

    // Buyer A cannot attach Buyer B's dealCaseId to a site visit -> 404
    await request(app.getHttpServer())
      .post('/api/v1/site-visits')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        propertyId: secondPropertyId,
        dealCaseId: deal.id,
        scheduledAt: validUntil,
      })
      .expect(404);

    // Submit & accept offer
    const offerRes = await request(app.getHttpServer())
      .post(`/api/v1/deals/${deal.id}/offers`)
      .set('Authorization', `Bearer ${otherBuyerToken}`)
      .send({
        amountNpr: '14800000.00',
        proposedTerms: '20 days closing',
        validUntil,
      })
      .expect(201);
    const offerId = (offerRes.body as { id: string }).id;

    await request(app.getHttpServer())
      .post(`/api/v1/deals/offers/${offerId}/decide`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ decision: 'ACCEPTED' })
      .expect(200);

    // Concurrent booking creation -> exactly one 201 and one 409
    const [b1, b2] = await Promise.all([
      request(app.getHttpServer())
        .post(`/api/v1/deals/${deal.id}/bookings`)
        .set('Authorization', `Bearer ${otherBuyerToken}`)
        .send({ expectedAmountNpr: '500000.00', dueDate: validUntil }),
      request(app.getHttpServer())
        .post(`/api/v1/deals/${deal.id}/bookings`)
        .set('Authorization', `Bearer ${otherBuyerToken}`)
        .send({ expectedAmountNpr: '500000.00', dueDate: validUntil }),
    ]);
    expect([b1.status, b2.status].sort()).toEqual([201, 409]);
    const bookingId =
      b1.status === 201
        ? (b1.body as { id: string }).id
        : (b2.body as { id: string }).id;

    // Cross-property document on claimPayment -> 404
    await request(app.getHttpServer())
      .post(`/api/v1/deals/bookings/${bookingId}/claim-payment`)
      .set('Authorization', `Bearer ${otherBuyerToken}`)
      .send({
        claimedPaidAmountNpr: '500000.00',
        evidenceDocumentId: propertyDocId,
      })
      .expect(404);

    // Cancel booking -> cannot verify afterwards (409) and cannot double-cancel (409)
    await request(app.getHttpServer())
      .post(`/api/v1/admin/deals/bookings/${bookingId}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Buyer requested cancellation' })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/api/v1/admin/deals/bookings/${bookingId}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Duplicate cancel' })
      .expect(409);

    await request(app.getHttpServer())
      .post(`/api/v1/admin/deals/bookings/${bookingId}/verify-payment`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ verifiedPaidAmountNpr: '500000.00', confirmBooking: true })
      .expect(409);

    // Unfinalized commission cannot be settled or adjusted -> 409
    const comRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/deals/${deal.id}/commissions`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        ruleType: CommissionRuleType.FIXED_NPR,
        agreedTransactionAmountNpr: '14800000.00',
        fixedAmountNpr: '150000.00',
        responsibleParty: 'SELLER',
        payableParty: 'RRJP',
        agreementReference: 'AGR-UNFINALIZED',
      })
      .expect(201);
    const comId = (comRes.body as { id: string }).id;

    await request(app.getHttpServer())
      .post(`/api/v1/admin/deals/commissions/${comId}/settle`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        settledAmountNpr: '150000.00',
        settlementEvidenceNote: 'Should be blocked',
      })
      .expect(409);

    await request(app.getHttpServer())
      .post(`/api/v1/admin/deals/commissions/${comId}/adjust`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        newCalculatedAmountNpr: '160000.00',
        adjustmentReason: 'Should be blocked before finalization',
      })
      .expect(409);
  });
});
