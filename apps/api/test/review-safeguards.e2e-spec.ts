import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import argon2 from 'argon2';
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
  TransactionStatus,
  UserCategory,
} from '../src/generated/prisma/enums.js';

describe('Stage 3.3.1 PropertyReview Safeguards, Partial Unique Index & owner_message (e2e on rishi_property_mig_test)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const runSuffix = randomUUID().slice(0, 8);
  let branchId: string;
  let propertyTypeId: string;
  let ownerId: string;
  let reviewerId: string;
  let propertyAId: string;
  let propertyBId: string;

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

    const branch = await prisma.branch.findFirstOrThrow({
      where: { isHeadquarters: true, isActive: true },
    });
    branchId = branch.id;

    const pType = await prisma.propertyType.findUniqueOrThrow({
      where: { code: 'RESIDENTIAL_LAND' },
    });
    propertyTypeId = pType.id;

    const passwordHash = await argon2.hash('StrongTestPassword123!');

    const owner = await prisma.user.create({
      data: {
        email: `s331.owner.${runSuffix}@example.com`,
        emailVerifiedAt: new Date(),
        passwordHash,
        status: AccountStatus.ACTIVE,
        userCategory: UserCategory.CUSTOMER,
        profile: {
          create: {
            fullName: 'Stage 3.3.1 Owner',
            activeMode: AccountMode.SELLER,
          },
        },
      },
    });
    ownerId = owner.id;

    const reviewer = await prisma.user.create({
      data: {
        email: `s331.reviewer.${runSuffix}@example.com`,
        emailVerifiedAt: new Date(),
        passwordHash,
        status: AccountStatus.ACTIVE,
        userCategory: UserCategory.INTERNAL,
        profile: {
          create: {
            fullName: 'Stage 3.3.1 Reviewer',
            activeMode: AccountMode.BUYER,
          },
        },
      },
    });
    reviewerId = reviewer.id;

    const propA = await prisma.property.create({
      data: {
        propertyCode: `S331A-${runSuffix}`,
        slug: `s331-prop-a-${runSuffix}`,
        ownerUserId: ownerId,
        createdByUserId: ownerId,
        branchId,
        propertyTypeId,
        title: `Stage 3.3.1 Property A ${runSuffix}`,
        description: 'Property A for partial unique review index verification.',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '1000000.00',
        priceUnit: PriceUnit.TOTAL,
        publicationStatus: PublicationStatus.DRAFT,
        transactionStatus: TransactionStatus.NONE,
      },
    });
    propertyAId = propA.id;

    const propB = await prisma.property.create({
      data: {
        propertyCode: `S331B-${runSuffix}`,
        slug: `s331-prop-b-${runSuffix}`,
        ownerUserId: ownerId,
        createdByUserId: ownerId,
        branchId,
        propertyTypeId,
        title: `Stage 3.3.1 Property B ${runSuffix}`,
        description: 'Property B for multi-property open review verification.',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '2000000.00',
        priceUnit: PriceUnit.TOTAL,
        publicationStatus: PublicationStatus.DRAFT,
        transactionStatus: TransactionStatus.NONE,
      },
    });
    propertyBId = propB.id;
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('enforces exact uq_property_reviews_single_open predicate, owner_message persistence, and post-decision/closure immutability', async () => {
    // 1. Verify exact partial unique index definition and nullable owner_message column in PostgreSQL catalog
    const indexes = await prisma.$queryRaw<Array<{ indexdef: string }>>`
      SELECT indexdef
      FROM pg_indexes
      WHERE schemaname = 'app'
        AND tablename = 'property_reviews'
        AND indexname = 'uq_property_reviews_single_open'
    `;
    expect(indexes).toHaveLength(1);
    expect(indexes[0].indexdef).toContain(
      'WHERE ((decision IS NULL) AND (closed_at IS NULL))',
    );

    // 2. Open review #1 on Property A (nullable ownerMessage) and open review #1 on Property B allowed concurrently
    const openA1 = await prisma.propertyReview.create({
      data: {
        propertyId: propertyAId,
        cycleNumber: 1,
        assignedReviewerUserId: reviewerId,
        ownerMessage: null,
        internalNotes: 'Confidential internal note cycle 1',
      },
    });
    expect(openA1.ownerMessage).toBeNull();

    const openB1 = await prisma.propertyReview.create({
      data: {
        propertyId: propertyBId,
        cycleNumber: 1,
        assignedReviewerUserId: reviewerId,
      },
    });
    expect(openB1.propertyId).toBe(propertyBId);

    // 3. Second open review on same Property A MUST be rejected by uq_property_reviews_single_open
    await expect(
      prisma.propertyReview.create({
        data: {
          propertyId: propertyAId,
          cycleNumber: 2,
          previousReviewId: openA1.id,
        },
      }),
    ).rejects.toThrow(/uq_property_reviews_single_open/);

    // 4. ownerMessage can be updated while review is open
    const updatedOpen = await prisma.propertyReview.update({
      where: { id: openA1.id },
      data: {
        ownerMessage: 'Draft clarification before decision.',
      },
    });
    expect(updatedOpen.ownerMessage).toBe(
      'Draft clarification before decision.',
    );

    // 5. Finalizing cycle 1 with CHANGES_REQUESTED keeps decisionReason internal & locks all fields
    const decidedA1 = await prisma.propertyReview.update({
      where: { id: openA1.id },
      data: {
        decision: ReviewDecision.CHANGES_REQUESTED,
        decidedByUserId: reviewerId,
        decidedAt: new Date(),
        decisionReason: 'Internal tax mismatch suspicion',
        ownerMessage: 'Please upload clearer Lalpurja scan.',
      },
    });
    expect(decidedA1.ownerMessage).toBe('Please upload clearer Lalpurja scan.');
    expect(decidedA1.decisionReason).toBe('Internal tax mismatch suspicion');

    // Attempt to mutate ownerMessage or decisionReason after decision MUST fail
    await expect(
      prisma.propertyReview.update({
        where: { id: openA1.id },
        data: { ownerMessage: 'Tampered post-decision owner message' },
      }),
    ).rejects.toThrow(/immutable/i);

    await expect(
      prisma.propertyReview.delete({
        where: { id: openA1.id },
      }),
    ).rejects.toThrow(/cannot be deleted/i);

    // 6. Multiple historical decided reviews for Property A are allowed
    const openA2 = await prisma.propertyReview.create({
      data: {
        propertyId: propertyAId,
        cycleNumber: 2,
        previousReviewId: openA1.id,
        assignedReviewerUserId: reviewerId,
      },
    });
    const decidedA2 = await prisma.propertyReview.update({
      where: { id: openA2.id },
      data: {
        decision: ReviewDecision.REJECTED,
        decidedByUserId: reviewerId,
        decidedAt: new Date(),
        decisionReason: 'Internal compliance rejection',
        ownerMessage: 'Listing cannot be accepted in current form.',
      },
    });
    expect(decidedA2.cycleNumber).toBe(2);

    // 7. Multiple administratively closed undecided reviews are allowed & ownerMessage becomes immutable on closure
    const openA3 = await prisma.propertyReview.create({
      data: {
        propertyId: propertyAId,
        cycleNumber: 3,
        previousReviewId: openA2.id,
        ownerMessage: 'Pre-withdrawal open message',
      },
    });
    const closedA3 = await prisma.propertyReview.update({
      where: { id: openA3.id },
      data: {
        closedAt: new Date(),
        closedReason: 'Owner withdrew before decision',
      },
    });
    expect(closedA3.decision).toBeNull();
    expect(closedA3.closedAt).not.toBeNull();

    // ownerMessage cannot be modified after administrative closure
    await expect(
      prisma.propertyReview.update({
        where: { id: openA3.id },
        data: { ownerMessage: 'Tampered after administrative closure' },
      }),
    ).rejects.toThrow(/immutable/i);

    // Second administratively closed undecided review cycle is also allowed
    const openA4 = await prisma.propertyReview.create({
      data: {
        propertyId: propertyAId,
        cycleNumber: 4,
        previousReviewId: openA3.id,
      },
    });
    await prisma.propertyReview.update({
      where: { id: openA4.id },
      data: {
        closedAt: new Date(),
        closedReason: 'Second early withdrawal closure',
      },
    });

    // Next open review (cycle 5) still works cleanly
    const openA5 = await prisma.propertyReview.create({
      data: {
        propertyId: propertyAId,
        cycleNumber: 5,
        previousReviewId: openA4.id,
      },
    });
    expect(openA5.cycleNumber).toBe(5);
  });
});
