import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import argon2 from 'argon2';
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
  MediaModerationStatus,
  MediaProcessingStatus,
  MeasurementSystem,
  OutboxEventStatus,
  PriceUnit,
  PropertyDocumentType,
  PropertyMediaType,
  PropertyOutboxEventType,
  PublicationStatus,
  StatusHistoryActorType,
  TransactionStatus,
  UserCategory,
} from '../src/generated/prisma/enums.js';
import {
  buildExpiryOutboxIdempotencyKey,
  NotificationOutboxService,
} from '../src/modules/properties/services/notification-outbox.service.js';
import {
  LISTING_EXPIRY_SYSTEM_ACTOR,
  PropertyExpiryService,
} from '../src/modules/properties/services/property-expiry.service.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

describe('Stage 3.3.4 Listing Expiry Scheduler & Transactional Outbox (e2e on rishi_property_mig_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let expiryService: PropertyExpiryService;
  let outboxService: NotificationOutboxService;

  const runSuffix = randomUUID().slice(0, 8);
  const testPassword = 'StrongTestPassword123!';

  let hqBranchId: string;
  let landTypeId: string;
  let ownerId: string;
  let staffHqId: string;
  let adminHqId: string;

  let ownerToken: string;
  let adminHqToken: string;

  const testPropertyIds: string[] = [];
  const extraOutboxIdsToClean: string[] = [];

  async function loginForToken(email: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: testPassword })
      .expect(200);
    return (res.body as { accessToken: string }).accessToken;
  }

  async function createPublishedProperty(params: {
    readonly titleTag: string;
    readonly expiresAt?: Date;
    readonly pauseAfterPublish?: boolean;
    readonly enterDealAfterPublish?: boolean;
    readonly closeSoldAfterDeal?: boolean;
    readonly isFeatured?: boolean;
  }): Promise<{ propertyId: string; version: number; expiryCycleSeq: number }> {
    const draftRes = await request(app.getHttpServer())
      .post('/api/v1/properties')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        propertyTypeId: landTypeId,
        title: `${params.titleTag} ${runSuffix}`,
        description: `Stage 3.3.4 E2E property ${params.titleTag}.`,
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '4800000.00',
        priceUnit: PriceUnit.TOTAL,
        parcels: [
          {
            parcelLabel: 'Plot 1',
            measurementSystem: MeasurementSystem.SQ_METER,
            enteredAreaValue: '350',
          },
        ],
      })
      .expect(201);

    const propertyId = (draftRes.body as { id: string }).id;
    testPropertyIds.push(propertyId);
    let version = (draftRes.body as { version: number }).version;

    const locRes = await request(app.getHttpServer())
      .put(`/api/v1/properties/${propertyId}/location`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        expectedVersion: version,
        provinceCode: '7',
        districtCode: '709',
        localLevelCode: '70907',
        wardNumber: 6,
        toleLocality: `Ward 6 ${params.titleTag}`,
      })
      .expect(200);
    version = (locRes.body as { version: number }).version;

    await prisma.propertyMedia.create({
      data: {
        propertyId,
        uploadedByUserId: ownerId,
        mediaType: PropertyMediaType.IMAGE,
        stagingBucket: 'staging-test',
        stagingObjectKey: `staging/${propertyId}/${runSuffix}.jpg`,
        cleanBucket: 'clean-test',
        cleanObjectKey: `clean/${propertyId}/${runSuffix}.jpg`,
        mimeType: 'image/jpeg',
        fileSizeBytes: 50000,
        processingStatus: MediaProcessingStatus.PROCESSED,
        exifStripped: true,
        moderationStatus: MediaModerationStatus.APPROVED,
        moderatedByUserId: staffHqId,
        moderatedAt: new Date(),
      },
    });

    await prisma.propertyDocument.create({
      data: {
        propertyId,
        uploadedByUserId: ownerId,
        documentType: PropertyDocumentType.LALPURJA,
        title: 'Verified Lalpurja',
        storageBucket: 'docs-test',
        objectKey: `docs/${propertyId}/${runSuffix}.pdf`,
        mimeType: 'application/pdf',
        fileSizeBytes: 30000,
        verificationStatus: 'VERIFIED',
        verifiedByUserId: staffHqId,
        verifiedAt: new Date(),
      },
    });

    const subRes = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propertyId}/submit`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ expectedVersion: version, confirmAccuracyDeclaration: true })
      .expect(200);
    version = (subRes.body as { version: number }).version;

    const startRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propertyId}/reviews/start`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({ expectedVersion: version })
      .expect(200);
    version = (startRes.body as { version: number }).version;

    const appRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propertyId}/reviews/approve`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({ expectedVersion: version })
      .expect(200);
    version = (appRes.body as { version: number }).version;

    const pubRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propertyId}/publish`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({ expectedVersion: version })
      .expect(200);
    version = (pubRes.body as { version: number }).version;

    if (params.isFeatured) {
      const featRes = await request(app.getHttpServer())
        .patch(`/api/v1/admin/properties/${propertyId}/featured`)
        .set('Authorization', `Bearer ${adminHqToken}`)
        .send({
          expectedVersion: version,
          isFeatured: true,
          featuredRank: 2,
          featuredUntil: new Date(Date.now() + 30 * MS_PER_DAY).toISOString(),
        })
        .expect(200);
      version = (featRes.body as { version: number }).version;
    }

    if (params.pauseAfterPublish) {
      const pauseRes = await request(app.getHttpServer())
        .post(`/api/v1/properties/${propertyId}/pause`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ expectedVersion: version, reason: 'Paused for test' })
        .expect(200);
      version = (pauseRes.body as { version: number }).version;
    }

    if (params.enterDealAfterPublish) {
      const dealRes = await request(app.getHttpServer())
        .patch(`/api/v1/admin/properties/${propertyId}/transaction-status`)
        .set('Authorization', `Bearer ${adminHqToken}`)
        .send({
          expectedVersion: version,
          transactionStatus: TransactionStatus.IN_NEGOTIATION,
          reason: 'Active deal for test',
        })
        .expect(200);
      version = (dealRes.body as { version: number }).version;
    }

    if (params.closeSoldAfterDeal) {
      const closeRes = await request(app.getHttpServer())
        .post(`/api/v1/admin/properties/${propertyId}/close-deal`)
        .set('Authorization', `Bearer ${adminHqToken}`)
        .send({
          expectedVersion: version,
          outcome: 'SOLD',
          reason: 'Closed sold for test',
        })
        .expect(200);
      version = (closeRes.body as { version: number }).version;
    }

    if (params.expiresAt) {
      await prisma.property.update({
        where: { id: propertyId },
        data: { expiresAt: params.expiresAt },
      });
    }

    return { propertyId, version, expiryCycleSeq: 1 };
  }

  let staffHqToken: string;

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
    expiryService = app.get(PropertyExpiryService);
    outboxService = app.get(NotificationOutboxService);

    // Mandatory test database safety guard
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

    const landType = await prisma.propertyType.findUniqueOrThrow({
      where: { code: 'RESIDENTIAL_LAND' },
    });
    landTypeId = landType.id;

    const passwordHash = await argon2.hash(testPassword);

    const createTestUser = async (params: {
      prefix: string;
      userCategory: UserCategory;
      roleCode?: 'STAFF' | 'ADMIN';
      branchId?: string;
    }) => {
      const email = `${params.prefix}.${runSuffix}@example.com`.toLowerCase();
      const created = await prisma.user.create({
        data: {
          email,
          emailVerifiedAt: new Date(),
          phoneVerifiedAt: new Date(),
          passwordHash,
          status: AccountStatus.ACTIVE,
          userCategory: params.userCategory,
          profile: {
            create: {
              fullName: `S334 ${params.prefix}`,
              activeMode: AccountMode.BUYER,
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

    const owner = await createTestUser({
      prefix: 's334-owner',
      userCategory: UserCategory.CUSTOMER,
    });
    ownerId = owner.id;

    const staff = await createTestUser({
      prefix: 's334-staff',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'STAFF',
      branchId: hqBranchId,
    });
    staffHqId = staff.id;

    const admin = await createTestUser({
      prefix: 's334-admin',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'ADMIN',
      branchId: hqBranchId,
    });
    adminHqId = admin.id;

    ownerToken = await loginForToken(owner.email);
    staffHqToken = await loginForToken(staff.email);
    adminHqToken = await loginForToken(admin.email);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    if (prisma) {
      if (testPropertyIds.length > 0) {
        await prisma.notificationOutbox.deleteMany({
          where: { propertyId: { in: testPropertyIds } },
        });
      }
      if (extraOutboxIdsToClean.length > 0) {
        await prisma.notificationOutbox.deleteMany({
          where: { id: { in: extraOutboxIdsToClean } },
        });
      }
    }
    if (app) {
      await app.close();
    }
  });

  it('A & B: schedules idempotent 14d/7d reminders, excludes ineligible states, expires overdue listings, and skips renewed listings', async () => {
    const now = new Date('2026-12-20T12:00:00.000Z');

    const prop14d = await createPublishedProperty({
      titleTag: 'EXP-14D',
      expiresAt: new Date(now.getTime() + 10 * MS_PER_DAY),
    });
    const prop7d = await createPublishedProperty({
      titleTag: 'EXP-7D',
      expiresAt: new Date(now.getTime() + 5 * MS_PER_DAY),
    });
    const propPausedFuture = await createPublishedProperty({
      titleTag: 'EXP-PAUSED-FUT',
      pauseAfterPublish: true,
      expiresAt: new Date(now.getTime() + 4 * MS_PER_DAY),
    });
    const propDealOverdue = await createPublishedProperty({
      titleTag: 'EXP-DEAL',
      enterDealAfterPublish: true,
      expiresAt: new Date(now.getTime() - 60_000),
    });
    const propSoldOverdue = await createPublishedProperty({
      titleTag: 'EXP-SOLD',
      enterDealAfterPublish: true,
      closeSoldAfterDeal: true,
      expiresAt: new Date(now.getTime() - 60_000),
    });
    const propOverdue = await createPublishedProperty({
      titleTag: 'EXP-OVERDUE',
      isFeatured: true,
      expiresAt: new Date(now.getTime() - 30_000),
    });

    // Seed an earlier unclaimed PENDING 14D reminder on propOverdue to verify LISTING_EXPIRED cancels it
    await prisma.notificationOutbox.create({
      data: {
        idempotencyKey: buildExpiryOutboxIdempotencyKey({
          propertyId: propOverdue.propertyId,
          expiryCycleSeq: 1,
          eventType: PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_14D,
        }),
        propertyId: propOverdue.propertyId,
        recipientUserId: ownerId,
        eventType: PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_14D,
        expiryCycleSeq: 1,
        payloadJson: { seeded: true },
        status: OutboxEventStatus.PENDING,
      },
    });

    await expiryService.expireStaleListings({ now, batchSize: 200 });
    // Duplicate sweep immediately after must be completely idempotent
    await expiryService.expireStaleListings({ now, batchSize: 200 });

    // 14D assertions
    const db14d = await prisma.property.findUniqueOrThrow({
      where: { id: prop14d.propertyId },
    });
    expect(db14d.version).toBe(prop14d.version); // background reminder does not bump version
    expect(db14d.expiryReminder14dQueuedAt?.toISOString()).toBe(
      now.toISOString(),
    );
    expect(db14d.expiryReminder7dQueuedAt).toBeNull();
    const outbox14d = await prisma.notificationOutbox.findMany({
      where: { propertyId: prop14d.propertyId },
    });
    expect(outbox14d).toHaveLength(1);
    expect(outbox14d[0].eventType).toBe(
      PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_14D,
    );
    expect(outbox14d[0].status).toBe(OutboxEventStatus.PENDING);
    expect((outbox14d[0].payloadJson as { timezone?: string }).timezone).toBe(
      'Asia/Kathmandu',
    );

    // 7D assertions
    const db7d = await prisma.property.findUniqueOrThrow({
      where: { id: prop7d.propertyId },
    });
    expect(db7d.version).toBe(prop7d.version);
    expect(db7d.expiryReminder7dQueuedAt?.toISOString()).toBe(
      now.toISOString(),
    );
    expect(db7d.expiryReminder14dQueuedAt).toBeNull();
    const outbox7d = await prisma.notificationOutbox.findMany({
      where: { propertyId: prop7d.propertyId },
    });
    expect(outbox7d).toHaveLength(1);
    expect(outbox7d[0].eventType).toBe(
      PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_7D,
    );

    // Excluded states receive no reminders and do not auto-expire
    expect(
      await prisma.notificationOutbox.count({
        where: { propertyId: propPausedFuture.propertyId },
      }),
    ).toBe(0);
    expect(
      (
        await prisma.property.findUniqueOrThrow({
          where: { id: propDealOverdue.propertyId },
        })
      ).transactionStatus,
    ).toBe(TransactionStatus.IN_NEGOTIATION);
    expect(
      (
        await prisma.property.findUniqueOrThrow({
          where: { id: propSoldOverdue.propertyId },
        })
      ).transactionStatus,
    ).toBe(TransactionStatus.SOLD);

    // Overdue listing expired cleanly
    const dbOverdue = await prisma.property.findUniqueOrThrow({
      where: { id: propOverdue.propertyId },
    });
    expect(dbOverdue.publicationStatus).toBe(PublicationStatus.EXPIRED);
    expect(dbOverdue.transactionStatus).toBe(TransactionStatus.OFF_MARKET);
    expect(dbOverdue.isFeatured).toBe(false);
    expect(dbOverdue.featuredRank).toBeNull();
    expect(dbOverdue.featuredUntil).toBeNull();
    expect(dbOverdue.version).toBe(propOverdue.version + 1);
    expect(dbOverdue.expiryCycleSeq).toBe(1);

    const overdueHist = await prisma.propertyStatusHistory.findMany({
      where: {
        propertyId: propOverdue.propertyId,
        reasonCode: 'LISTING_EXPIRED',
      },
    });
    expect(overdueHist).toHaveLength(1);
    expect(overdueHist[0].actorType).toBe(StatusHistoryActorType.SYSTEM);
    expect(overdueHist[0].changedByUserId).toBeNull();
    expect(overdueHist[0].systemActorCode).toBe(LISTING_EXPIRY_SYSTEM_ACTOR);

    expect(
      await prisma.auditLog.count({
        where: {
          targetId: propOverdue.propertyId,
          action: 'PROPERTY_EXPIRED',
          actorUserId: null,
        },
      }),
    ).toBe(1);

    const overdueOutbox = await prisma.notificationOutbox.findMany({
      where: { propertyId: propOverdue.propertyId },
    });
    expect(overdueOutbox).toHaveLength(2);
    const oldReminder = overdueOutbox.find(
      (o) =>
        o.eventType === PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_14D,
    )!;
    const expiredEvt = overdueOutbox.find(
      (o) => o.eventType === PropertyOutboxEventType.LISTING_EXPIRED,
    )!;
    expect(oldReminder.status).toBe(OutboxEventStatus.CANCELLED);
    expect(oldReminder.cancelledReason).toBe('LISTING_EXPIRED');
    expect(expiredEvt.status).toBe(OutboxEventStatus.PENDING);

    // Stale scheduler vs renewed listing: renew expiresAt while row was candidate
    const propRenewed = await createPublishedProperty({
      titleTag: 'EXP-RENEWED',
      expiresAt: new Date(now.getTime() - 15_000),
    });
    const origFindMany = prisma.property.findMany.bind(prisma.property);
    let renewedDuringSweep = false;
    const findManySpy = vi
      .spyOn(prisma.property, 'findMany')
      .mockImplementation(((args: Parameters<typeof origFindMany>[0]) => {
        const exec = async () => {
          const res = await origFindMany(args);
          if (!renewedDuringSweep) {
            renewedDuringSweep = true;
            await prisma.property.update({
              where: { id: propRenewed.propertyId },
              data: {
                expiresAt: new Date(now.getTime() + 60 * MS_PER_DAY),
                expiryCycleSeq: 2,
                version: { increment: 1 },
              },
            });
          }
          return res;
        };
        return exec();
      }) as unknown as typeof prisma.property.findMany);
    try {
      await expiryService.expireStaleListings({ now, batchSize: 200 });
    } finally {
      findManySpy.mockRestore();
    }

    const dbRenewed = await prisma.property.findUniqueOrThrow({
      where: { id: propRenewed.propertyId },
    });
    expect(dbRenewed.publicationStatus).toBe(PublicationStatus.PUBLISHED);
    expect(dbRenewed.transactionStatus).toBe(TransactionStatus.AVAILABLE);
    expect(dbRenewed.version).toBe(propRenewed.version + 1);
  });

  it('C: prevents duplicate expiry transitions, history, audit, or outbox rows across concurrent scheduler sweeps', async () => {
    const now = new Date('2026-12-20T12:05:00.000Z');
    const propConc = await createPublishedProperty({
      titleTag: 'EXP-CONC',
      expiresAt: new Date(now.getTime() - 10_000),
    });

    await Promise.all([
      expiryService.expireStaleListings({ now, batchSize: 200 }),
      expiryService.expireStaleListings({ now, batchSize: 200 }),
    ]);

    const dbConc = await prisma.property.findUniqueOrThrow({
      where: { id: propConc.propertyId },
    });
    expect(dbConc.publicationStatus).toBe(PublicationStatus.EXPIRED);
    expect(dbConc.transactionStatus).toBe(TransactionStatus.OFF_MARKET);
    expect(dbConc.version).toBe(propConc.version + 1);

    expect(
      await prisma.propertyStatusHistory.count({
        where: {
          propertyId: propConc.propertyId,
          reasonCode: 'LISTING_EXPIRED',
        },
      }),
    ).toBe(1);
    expect(
      await prisma.auditLog.count({
        where: { targetId: propConc.propertyId, action: 'PROPERTY_EXPIRED' },
      }),
    ).toBe(1);
    expect(
      await prisma.notificationOutbox.count({
        where: {
          propertyId: propConc.propertyId,
          eventType: PropertyOutboxEventType.LISTING_EXPIRED,
        },
      }),
    ).toBe(1);
  });

  it('D: enforces atomic outbox claiming, processingToken ownership, lease recovery, retry backoff, terminal FAILED, and pre-dispatch cancellation', async () => {
    const propOutbox = await createPublishedProperty({
      titleTag: 'OUTBOX-LIFECYCLE',
      expiresAt: new Date('2026-12-28T12:00:00.000Z'),
    });

    // Clear any leftover PENDING events from unrelated properties wouldn't be touched; use old queuedAt so our row claims first cleanly
    const t0 = new Date('2026-12-20T14:00:00.000Z');
    const row1Id = randomUUID();
    const row2Id = randomUUID();
    extraOutboxIdsToClean.push(row1Id, row2Id);

    await prisma.notificationOutbox.createMany({
      data: [
        {
          id: row1Id,
          idempotencyKey: `claim-test-1-${runSuffix}`,
          propertyId: propOutbox.propertyId,
          recipientUserId: ownerId,
          eventType: PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_14D,
          expiryCycleSeq: 1,
          payloadJson: { test: 'retry-and-fail' },
          status: OutboxEventStatus.PENDING,
          queuedAt: new Date('2019-01-01T00:00:00.000Z'),
        },
        {
          id: row2Id,
          idempotencyKey: `claim-test-2-${runSuffix}`,
          propertyId: propOutbox.propertyId,
          recipientUserId: ownerId,
          eventType: PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_7D,
          expiryCycleSeq: 1,
          payloadJson: { test: 'pre-dispatch-cancel' },
          status: OutboxEventStatus.PENDING,
          queuedAt: new Date('2019-01-01T00:00:01.000Z'),
        },
      ],
    });

    // 1. Worker 1 claims oldest row1; concurrent claim does NOT double-claim row1
    const claim1 = await outboxService.claimBatch({ batchSize: 1, now: t0 });
    expect(claim1.claimed).toHaveLength(1);
    expect(claim1.claimed[0].id).toBe(row1Id);
    expect(claim1.claimed[0].attemptCount).toBe(1);
    const token1 = claim1.claimed[0].processingToken;

    const claimWhileActive = await outboxService.claimBatch({
      batchSize: 10,
      leaseTimeoutMs: 120_000,
      now: new Date(t0.getTime() + 10_000),
    });
    expect(claimWhileActive.claimed.some((c) => c.id === row1Id)).toBe(false);
    const claimedRow2 = claimWhileActive.claimed.find((c) => c.id === row2Id)!;
    expect(claimedRow2).toBeDefined();

    // Pre-dispatch check on row2 after listing enters IN_NEGOTIATION cancels cleanly without delivery
    await request(app.getHttpServer())
      .patch(
        `/api/v1/admin/properties/${propOutbox.propertyId}/transaction-status`,
      )
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: propOutbox.version,
        transactionStatus: TransactionStatus.IN_NEGOTIATION,
        reason: 'Pre-dispatch eligibility test',
      })
      .expect(200);

    const elig = await outboxService.checkPreDispatchEligibility({
      propertyId: propOutbox.propertyId,
      recipientUserId: ownerId,
      eventType: PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_7D,
      expiryCycleSeq: 1,
      now: t0,
    });
    expect(elig.eligible).toBe(false);

    const cancelPre = await outboxService.cancelClaimedPreDispatch({
      outboxId: row2Id,
      processingToken: claimedRow2.processingToken,
      reason: elig.reason!,
      now: t0,
    });
    expect(cancelPre).toEqual({
      finalized: true,
      status: OutboxEventStatus.CANCELLED,
      nextAttemptAt: null,
    });

    // 2. Advance past 120s lease -> Worker 2 recovers row1 (token2 !== token1, attemptCount = 2)
    const tLeaseExpired = new Date(t0.getTime() + 130_000);
    const recover = await outboxService.claimBatch({
      batchSize: 5,
      leaseTimeoutMs: 120_000,
      maxAttempts: 3,
      now: tLeaseExpired,
    });
    const recovered1 = recover.claimed.find((c) => c.id === row1Id)!;
    expect(recovered1).toBeDefined();
    expect(recovered1.attemptCount).toBe(2);
    expect(recovered1.processingToken).not.toBe(token1);

    // 3. Stale Worker 1 holding token1 CANNOT complete or fail row1
    expect(
      await outboxService.confirmProviderDelivered({
        outboxId: row1Id,
        processingToken: token1,
        providerMessageId: 'stale-msg',
        now: tLeaseExpired,
      }),
    ).toEqual({ finalized: false });
    expect(
      await outboxService.recordAttemptFailure({
        outboxId: row1Id,
        processingToken: token1,
        errorMessage: 'stale failure',
        now: tLeaseExpired,
      }),
    ).toEqual({ finalized: false });

    // 4. Worker 2 records transient failure -> retries PENDING with 20s backoff (10s * 2^(2-1))
    const retryRes = await outboxService.recordAttemptFailure({
      outboxId: row1Id,
      processingToken: recovered1.processingToken,
      errorMessage: 'Provider 429',
      retryable: true,
      maxAttempts: 3,
      baseBackoffMs: 10_000,
      maxBackoffMs: 60_000,
      now: tLeaseExpired,
    });
    expect(retryRes.finalized).toBe(true);
    if (retryRes.finalized) {
      expect(retryRes.status).toBe(OutboxEventStatus.PENDING);
      expect(retryRes.nextAttemptAt?.getTime()).toBe(
        tLeaseExpired.getTime() + 20_000,
      );
    }

    // Cannot re-claim before nextAttemptAt
    const beforeBackoff = await outboxService.claimBatch({
      batchSize: 10,
      now: new Date(tLeaseExpired.getTime() + 5_000),
    });
    expect(beforeBackoff.claimed.some((c) => c.id === row1Id)).toBe(false);

    // Claim attempt 3 after backoff, then exceed maxAttempts=3 -> terminal FAILED
    const tAfterBackoff = new Date(tLeaseExpired.getTime() + 25_000);
    const claim3 = await outboxService.claimBatch({
      batchSize: 10,
      maxAttempts: 3,
      now: tAfterBackoff,
    });
    const finalClaim = claim3.claimed.find((c) => c.id === row1Id)!;
    expect(finalClaim.attemptCount).toBe(3);

    const terminalRes = await outboxService.recordAttemptFailure({
      outboxId: row1Id,
      processingToken: finalClaim.processingToken,
      errorMessage: 'Permanent provider bounce',
      retryable: true,
      maxAttempts: 3,
      now: tAfterBackoff,
    });
    expect(terminalRes).toEqual({
      finalized: true,
      status: OutboxEventStatus.FAILED,
      nextAttemptAt: null,
    });

    // Terminal FAILED row is never re-claimed
    const postTerminal = await outboxService.claimBatch({
      batchSize: 10,
      now: new Date(tAfterBackoff.getTime() + 300_000),
    });
    expect(postTerminal.claimed.some((c) => c.id === row1Id)).toBe(false);
  });

  it('E & F: enforces zero HTTP expiry endpoints, PostgreSQL outbox CHECK/UNIQUE invariants, and cancellation regression', async () => {
    // Scheduler has no public or admin HTTP execution endpoint
    await request(app.getHttpServer())
      .post('/api/v1/admin/properties/expire-stale')
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({})
      .expect(404);
    await request(app.getHttpServer())
      .post('/api/v1/properties/expire-stale')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({})
      .expect(404);

    // Real PostgreSQL chk_notification_outbox_5_state_invariant rejects invalid DELIVERED without delivered_at
    const propCheck = await createPublishedProperty({
      titleTag: 'DB-CHK',
      expiresAt: new Date('2026-12-29T12:00:00.000Z'),
    });
    await expect(
      prisma.$executeRaw`
        INSERT INTO "app"."notification_outbox" (
          "idempotency_key", "property_id", "recipient_user_id",
          "event_type", "expiry_cycle_seq", "payload_json", "status", "updated_at"
        ) VALUES (
          ${`bad-chk-${runSuffix}`},
          ${propCheck.propertyId}::uuid,
          ${ownerId}::uuid,
          'LISTING_EXPIRED'::"app"."PropertyOutboxEventType",
          1,
          '{}'::jsonb,
          'DELIVERED'::"app"."OutboxEventStatus",
          NOW()
        )
      `,
    ).rejects.toThrow(/chk_notification_outbox_5_state_invariant/);

    // Unique idempotency_key constraint rejects duplicates at SQL level
    const dupKey = `dup-sql-${runSuffix}`;
    await prisma.notificationOutbox.create({
      data: {
        idempotencyKey: dupKey,
        propertyId: propCheck.propertyId,
        recipientUserId: ownerId,
        eventType: PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_14D,
        expiryCycleSeq: 1,
        payloadJson: {},
        status: OutboxEventStatus.PENDING,
      },
    });
    await expect(
      prisma.notificationOutbox.create({
        data: {
          idempotencyKey: dupKey,
          propertyId: propCheck.propertyId,
          recipientUserId: ownerId,
          eventType: PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_14D,
          expiryCycleSeq: 1,
          payloadJson: {},
          status: OutboxEventStatus.PENDING,
        },
      }),
    ).rejects.toThrow();

    expect(adminHqId).toBeTruthy();
  });
});
