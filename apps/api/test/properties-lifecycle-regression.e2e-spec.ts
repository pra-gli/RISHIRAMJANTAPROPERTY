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
  PaymentFrequency,
  PriceUnit,
  PropertyDocumentType,
  PropertyMediaType,
  PropertyOutboxEventType,
  PublicationStatus,
  RentalPeriod,
  ReviewDecision,
  TransactionStatus,
  UserCategory,
} from '../src/generated/prisma/enums.js';
import { AuditService } from '../src/modules/audit/audit.service.js';

describe('Stage 3.3.3 Lifecycle Regression, Edge Cases & PostgreSQL Outbox Cancellation (e2e on rishi_property_mig_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let auditService: AuditService;

  const runSuffix = randomUUID().slice(0, 8);
  const testPassword = 'StrongTestPassword123!';

  let hqBranchId: string;
  let branchBId: string;
  let landTypeId: string;
  let electricityAmenityId: string;
  let waterAmenityId: string;

  let ownerId: string;
  let brokerHqId: string;
  let staffHqId: string;
  let adminHqId: string;
  let adminHq2Id: string;
  let adminBranchBId: string;

  let ownerToken: string;
  let brokerHqToken: string;
  let staffHqToken: string;
  let adminHqToken: string;
  let adminHq2Token: string;
  let adminBranchBToken: string;

  const createdOutboxIdsToClean: string[] = [];

  async function loginForToken(email: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: testPassword })
      .expect(200);
    return (res.body as { accessToken: string }).accessToken;
  }

  async function seedFourStateOutboxRows(
    propertyId: string,
    expiryCycleSeq: number,
  ) {
    const processingToken = randomUUID();
    const processingStartedAt = new Date('2026-12-20T09:00:00.000Z');
    const deliveredAt = new Date('2026-12-20T08:00:00.000Z');
    const failedAt = new Date('2026-12-20T07:00:00.000Z');
    const uniq = randomUUID().slice(0, 8);

    const pendingRow = await prisma.notificationOutbox.create({
      data: {
        idempotencyKey: `pending-${propertyId}-${expiryCycleSeq}-${uniq}`,
        propertyId,
        recipientUserId: ownerId,
        eventType: PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_14D,
        expiryCycleSeq,
        payloadJson: { kind: 'pending', runSuffix },
        status: OutboxEventStatus.PENDING,
        attemptCount: 0,
      },
    });

    const processingRow = await prisma.notificationOutbox.create({
      data: {
        idempotencyKey: `processing-${propertyId}-${expiryCycleSeq}-${uniq}`,
        propertyId,
        recipientUserId: ownerId,
        eventType: PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_7D,
        expiryCycleSeq,
        payloadJson: { kind: 'processing', runSuffix },
        status: OutboxEventStatus.PROCESSING,
        processingStartedAt,
        processingToken,
        attemptCount: 1,
      },
    });

    const deliveredRow = await prisma.notificationOutbox.create({
      data: {
        idempotencyKey: `delivered-${propertyId}-${expiryCycleSeq}-${uniq}`,
        propertyId,
        recipientUserId: ownerId,
        eventType: PropertyOutboxEventType.LISTING_EXPIRY_REMINDER_14D,
        expiryCycleSeq,
        payloadJson: { kind: 'delivered', runSuffix },
        status: OutboxEventStatus.DELIVERED,
        deliveredAt,
        providerMessageId: `msg-${uniq}`,
        attemptCount: 1,
      },
    });

    const failedRow = await prisma.notificationOutbox.create({
      data: {
        idempotencyKey: `failed-${propertyId}-${expiryCycleSeq}-${uniq}`,
        propertyId,
        recipientUserId: ownerId,
        eventType: PropertyOutboxEventType.LISTING_EXPIRED,
        expiryCycleSeq,
        payloadJson: { kind: 'failed', runSuffix },
        status: OutboxEventStatus.FAILED,
        failedAt,
        lastError: 'Simulated transient provider error',
        attemptCount: 3,
      },
    });

    createdOutboxIdsToClean.push(
      pendingRow.id,
      processingRow.id,
      deliveredRow.id,
      failedRow.id,
    );

    return {
      pendingRow,
      processingRow,
      processingToken,
      deliveredRow,
      failedRow,
    };
  }

  /**
   * Builds a property through real HTTP endpoints (DRAFT -> SUBMITTED -> UNDER_REVIEW -> APPROVED -> optional PUBLISHED/PAUSED/DEAL),
   * seeding only Stage 3.4 media/document prerequisites that have no Stage 3.3 HTTP upload endpoints.
   */
  async function createPropertyInState(params: {
    readonly targetState:
      | 'APPROVED'
      | 'PUBLISHED'
      | 'PAUSED'
      | 'UNDER_REVIEW'
      | 'IN_NEGOTIATION'
      | 'UNDER_OFFER'
      | 'SOLD'
      | 'LEASED';
    readonly purpose?: ListingPurpose;
    readonly titleTag: string;
  }): Promise<{ propertyId: string; version: number; expiryCycleSeq: number }> {
    const purpose = params.purpose ?? ListingPurpose.SALE;
    const isRental =
      purpose === ListingPurpose.RENT || purpose === ListingPurpose.LEASE;

    const draftRes = await request(app.getHttpServer())
      .post('/api/v1/properties')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        propertyTypeId: landTypeId,
        title: `${params.titleTag} ${runSuffix}`,
        description: `Regression property ${params.titleTag} in Punarbas.`,
        purpose,
        askingPriceNpr: isRental ? '45000.00' : '4200000.00',
        priceUnit: isRental ? PriceUnit.PER_MONTH : PriceUnit.TOTAL,
        ...(isRental
          ? {
              rentalPeriod: RentalPeriod.MONTHLY,
              paymentFrequency: PaymentFrequency.MONTHLY,
              securityDepositNpr: '90000.00',
              minimumLeaseMonths: 12,
            }
          : {}),
        parcels: [
          {
            parcelLabel: 'Plot 1',
            measurementSystem: MeasurementSystem.SQ_METER,
            enteredAreaValue: '320',
          },
        ],
        amenities: [{ amenityId: electricityAmenityId, valueText: '3-phase' }],
      })
      .expect(201);

    const propertyId = (draftRes.body as { id: string }).id;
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
        fileSizeBytes: 64000,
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
        fileSizeBytes: 32000,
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
      .send({ expectedVersion: version, internalNotes: 'Intake note' })
      .expect(200);
    version = (startRes.body as { version: number }).version;

    if (params.targetState === 'UNDER_REVIEW') {
      return { propertyId, version, expiryCycleSeq: 0 };
    }

    const appRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propertyId}/reviews/approve`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({ expectedVersion: version, ownerMessage: 'Approved.' })
      .expect(200);
    version = (appRes.body as { version: number }).version;

    if (params.targetState === 'APPROVED') {
      return { propertyId, version, expiryCycleSeq: 0 };
    }

    const pubRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propertyId}/publish`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({ expectedVersion: version })
      .expect(200);
    version = (pubRes.body as { version: number }).version;

    if (params.targetState === 'PUBLISHED') {
      return { propertyId, version, expiryCycleSeq: 1 };
    }

    if (params.targetState === 'PAUSED') {
      const pauseRes = await request(app.getHttpServer())
        .post(`/api/v1/properties/${propertyId}/pause`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ expectedVersion: version, reason: 'Owner paused' })
        .expect(200);
      version = (pauseRes.body as { version: number }).version;
      return { propertyId, version, expiryCycleSeq: 1 };
    }

    const txTarget =
      params.targetState === 'UNDER_OFFER' || params.targetState === 'LEASED'
        ? TransactionStatus.UNDER_OFFER
        : TransactionStatus.IN_NEGOTIATION;

    const dealRes = await request(app.getHttpServer())
      .patch(`/api/v1/admin/properties/${propertyId}/transaction-status`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: version,
        transactionStatus: txTarget,
        reason: `Entered ${txTarget}`,
      })
      .expect(200);
    version = (dealRes.body as { version: number }).version;

    if (
      params.targetState === 'IN_NEGOTIATION' ||
      params.targetState === 'UNDER_OFFER'
    ) {
      return { propertyId, version, expiryCycleSeq: 1 };
    }

    const closeRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propertyId}/close-deal`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: version,
        outcome: params.targetState === 'SOLD' ? 'SOLD' : 'LEASED',
        reason: `Closed as ${params.targetState}`,
      })
      .expect(200);
    version = (closeRes.body as { version: number }).version;

    return { propertyId, version, expiryCycleSeq: 1 };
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
    auditService = app.get(AuditService);

    // Strict disposable test database guard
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
        code: `S333R-B-${runSuffix}`,
        name: `Stage 3.3.3 Reg Branch B ${runSuffix}`,
        province: 'Bagmati Province',
        district: 'Kathmandu',
        municipality: 'Kathmandu Metropolitan City',
        wardNumber: 12,
        isHeadquarters: false,
        isActive: true,
      },
    });
    branchBId = branchB.id;

    const landType = await prisma.propertyType.findUniqueOrThrow({
      where: { code: 'RESIDENTIAL_LAND' },
    });
    landTypeId = landType.id;

    const elec = await prisma.amenity.findUniqueOrThrow({
      where: { code: 'ELECTRICITY_SUPPLY' },
    });
    electricityAmenityId = elec.id;

    const water = await prisma.amenity.findUniqueOrThrow({
      where: { code: 'DRINKING_WATER' },
    });
    waterAmenityId = water.id;

    const passwordHash = await argon2.hash(testPassword);

    const createTestUser = async (params: {
      prefix: string;
      userCategory: UserCategory;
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
              fullName: `Regression ${params.prefix}`,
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
      prefix: 's333r-owner',
      userCategory: UserCategory.CUSTOMER,
      phoneVerified: true,
    });
    ownerId = owner.id;

    const broker = await createTestUser({
      prefix: 's333r-broker',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'BROKER',
      branchId: hqBranchId,
    });
    brokerHqId = broker.id;

    const staff = await createTestUser({
      prefix: 's333r-staff',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'STAFF',
      branchId: hqBranchId,
    });
    staffHqId = staff.id;

    const admin1 = await createTestUser({
      prefix: 's333r-admin1',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'ADMIN',
      branchId: hqBranchId,
    });
    adminHqId = admin1.id;

    const admin2 = await createTestUser({
      prefix: 's333r-admin2',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'ADMIN',
      branchId: hqBranchId,
    });
    adminHq2Id = admin2.id;

    const adminB = await createTestUser({
      prefix: 's333r-adminb',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'ADMIN',
      branchId: branchBId,
    });
    adminBranchBId = adminB.id;

    ownerToken = await loginForToken(owner.email);
    brokerHqToken = await loginForToken(broker.email);
    staffHqToken = await loginForToken(staff.email);
    adminHqToken = await loginForToken(admin1.email);
    adminHq2Token = await loginForToken(admin2.email);
    adminBranchBToken = await loginForToken(adminB.email);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    if (prisma && createdOutboxIdsToClean.length > 0) {
      await prisma.notificationOutbox.deleteMany({
        where: { id: { in: createdOutboxIdsToClean } },
      });
    }
    if (app) {
      await app.close();
    }
  });

  it('Gap 1: triggers REAPPROVE_TO_DRAFT across PUT /location, PUT /parcels, PUT /amenities from APPROVED, PUBLISHED, and PAUSED (AVAILABLE)', async () => {
    const sourceStates = ['APPROVED', 'PUBLISHED', 'PAUSED'] as const;
    const mutationPaths = [
      {
        kind: 'location',
        expectedAuditAction: 'PROPERTY_ADDRESS_UPDATED',
        execute: (propertyId: string, expectedVersion: number) =>
          request(app.getHttpServer())
            .put(`/api/v1/properties/${propertyId}/location`)
            .set('Authorization', `Bearer ${ownerToken}`)
            .send({
              expectedVersion,
              provinceCode: '7',
              districtCode: '709',
              localLevelCode: '70907',
              wardNumber: 6,
              toleLocality: 'Updated Locality Street',
            }),
      },
      {
        kind: 'parcels',
        expectedAuditAction: 'PROPERTY_PARCELS_UPDATED',
        execute: (propertyId: string, expectedVersion: number) =>
          request(app.getHttpServer())
            .put(`/api/v1/properties/${propertyId}/parcels`)
            .set('Authorization', `Bearer ${ownerToken}`)
            .send({
              expectedVersion,
              parcels: [
                {
                  parcelLabel: 'Updated Plot',
                  measurementSystem: MeasurementSystem.SQ_METER,
                  enteredAreaValue: '360',
                },
              ],
            }),
      },
      {
        kind: 'amenities',
        expectedAuditAction: 'PROPERTY_AMENITIES_UPDATED',
        execute: (propertyId: string, expectedVersion: number) =>
          request(app.getHttpServer())
            .put(`/api/v1/properties/${propertyId}/amenities`)
            .set('Authorization', `Bearer ${ownerToken}`)
            .send({
              expectedVersion,
              amenities: [
                { amenityId: waterAmenityId, valueText: 'Municipal line' },
              ],
            }),
      },
    ] as const;

    for (const sourceState of sourceStates) {
      for (const mut of mutationPaths) {
        const { propertyId, version, expiryCycleSeq } =
          await createPropertyInState({
            targetState: sourceState,
            titleTag: `G1-${sourceState}-${mut.kind}`,
          });

        const outboxFixture =
          expiryCycleSeq >= 1
            ? await seedFourStateOutboxRows(propertyId, expiryCycleSeq)
            : null;

        const historyBefore = await prisma.propertyStatusHistory.count({
          where: { propertyId },
        });
        const auditBefore = await prisma.auditLog.count({
          where: {
            targetId:
              mut.kind === 'location'
                ? (
                    await prisma.propertyAddress.findUniqueOrThrow({
                      where: { propertyId },
                      select: { id: true },
                    })
                  ).id
                : propertyId,
            action: mut.expectedAuditAction,
          },
        });

        const res = await mut.execute(propertyId, version).expect(200);
        const body = res.body as {
          publicationStatus?: PublicationStatus;
          transactionStatus?: TransactionStatus;
          version: number;
        };
        expect(body.version).toBe(version + 1);

        const afterProp = await prisma.property.findUniqueOrThrow({
          where: { id: propertyId },
          select: {
            publicationStatus: true,
            transactionStatus: true,
            submittedAt: true,
            submittedByUserId: true,
            approvedAt: true,
            approvedByUserId: true,
            approvedReviewId: true,
            publishedAt: true,
            publishedByUserId: true,
            expiresAt: true,
            expiryCycleSeq: true,
            expiryReminder14dQueuedAt: true,
            expiryReminder7dQueuedAt: true,
            isFeatured: true,
            featuredRank: true,
            featuredUntil: true,
            version: true,
          },
        });

        // Assert buildPropertyTransitionResetData('REAPPROVE_TO_DRAFT') & chk_properties_status_matrix
        expect(afterProp.publicationStatus).toBe(PublicationStatus.DRAFT);
        expect(afterProp.transactionStatus).toBe(TransactionStatus.NONE);
        expect(afterProp.submittedAt).toBeNull();
        expect(afterProp.submittedByUserId).toBeNull();
        expect(afterProp.approvedAt).toBeNull();
        expect(afterProp.approvedByUserId).toBeNull();
        expect(afterProp.approvedReviewId).toBeNull();
        expect(afterProp.publishedAt).toBeNull();
        expect(afterProp.publishedByUserId).toBeNull();
        expect(afterProp.expiresAt).toBeNull();
        expect(afterProp.expiryReminder14dQueuedAt).toBeNull();
        expect(afterProp.expiryReminder7dQueuedAt).toBeNull();
        expect(afterProp.isFeatured).toBe(false);
        expect(afterProp.featuredRank).toBeNull();
        expect(afterProp.featuredUntil).toBeNull();
        expect(afterProp.expiryCycleSeq).toBe(expiryCycleSeq);
        expect(afterProp.version).toBe(version + 1);

        const historyRows = await prisma.propertyStatusHistory.findMany({
          where: { propertyId },
          orderBy: { createdAt: 'desc' },
        });
        expect(historyRows).toHaveLength(historyBefore + 1);
        expect(historyRows[0].fromPublicationStatus).toBe(sourceState);
        expect(historyRows[0].toPublicationStatus).toBe(
          PublicationStatus.DRAFT,
        );
        expect(historyRows[0].fromTransactionStatus).toBe(
          TransactionStatus.AVAILABLE,
        );
        expect(historyRows[0].toTransactionStatus).toBe(TransactionStatus.NONE);
        expect(historyRows[0].reasonCode).toBe(
          'MATERIAL_EDIT_REAPPROVAL_REQUIRED',
        );

        const targetIdForAudit =
          mut.kind === 'location'
            ? (
                await prisma.propertyAddress.findUniqueOrThrow({
                  where: { propertyId },
                  select: { id: true },
                })
              ).id
            : propertyId;
        const auditAfter = await prisma.auditLog.count({
          where: {
            targetId: targetIdForAudit,
            action: mut.expectedAuditAction,
          },
        });
        expect(auditAfter).toBe(auditBefore + 1);

        if (outboxFixture) {
          const allOutbox = await prisma.notificationOutbox.findMany({
            where: { propertyId },
          });
          expect(allOutbox).toHaveLength(4);
          const pendingNow = allOutbox.find(
            (r) => r.id === outboxFixture.pendingRow.id,
          )!;
          const procNow = allOutbox.find(
            (r) => r.id === outboxFixture.processingRow.id,
          )!;
          const delivNow = allOutbox.find(
            (r) => r.id === outboxFixture.deliveredRow.id,
          )!;
          const failNow = allOutbox.find(
            (r) => r.id === outboxFixture.failedRow.id,
          )!;

          expect(pendingNow.status).toBe(OutboxEventStatus.CANCELLED);
          expect(pendingNow.cancelledAt).not.toBeNull();
          expect(pendingNow.cancelledReason).toBe(
            'MATERIAL_EDIT_REAPPROVAL_REQUIRED',
          );

          expect(procNow.status).toBe(OutboxEventStatus.PROCESSING);
          expect(procNow.processingToken).toBe(outboxFixture.processingToken);
          expect(delivNow.status).toBe(OutboxEventStatus.DELIVERED);
          expect(failNow.status).toBe(OutboxEventStatus.FAILED);
        }
      }
    }
  }, 40_000);

  it('Gap 1 (blocked & non-material): blocks material edits during UNDER_REVIEW/deals/terminal states and preserves PUBLISHED on non-material update', async () => {
    const blockedSpecs: Array<{
      state:
        'UNDER_REVIEW' | 'IN_NEGOTIATION' | 'UNDER_OFFER' | 'SOLD' | 'LEASED';
      purpose: ListingPurpose;
    }> = [
      { state: 'UNDER_REVIEW', purpose: ListingPurpose.SALE },
      { state: 'IN_NEGOTIATION', purpose: ListingPurpose.SALE },
      { state: 'UNDER_OFFER', purpose: ListingPurpose.SALE },
      { state: 'SOLD', purpose: ListingPurpose.SALE },
      { state: 'LEASED', purpose: ListingPurpose.RENT },
    ];

    for (const spec of blockedSpecs) {
      const { propertyId, version } = await createPropertyInState({
        targetState: spec.state,
        purpose: spec.purpose,
        titleTag: `G1-BLK-${spec.state}`,
      });

      await request(app.getHttpServer())
        .put(`/api/v1/properties/${propertyId}/location`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({
          expectedVersion: version,
          provinceCode: '7',
          districtCode: '709',
          localLevelCode: '70907',
          wardNumber: 6,
          toleLocality: 'Blocked edit',
        })
        .expect(409);

      await request(app.getHttpServer())
        .put(`/api/v1/properties/${propertyId}/parcels`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({
          expectedVersion: version,
          parcels: [
            {
              parcelLabel: 'Blocked Plot',
              measurementSystem: MeasurementSystem.SQ_METER,
              enteredAreaValue: '400',
            },
          ],
        })
        .expect(409);

      await request(app.getHttpServer())
        .put(`/api/v1/properties/${propertyId}/amenities`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({
          expectedVersion: version,
          amenities: [{ amenityId: waterAmenityId, valueText: 'Yes' }],
        })
        .expect(409);
    }

    // Non-material allowPublicSoldShowcase update on PUBLISHED/AVAILABLE keeps status intact
    const pub = await createPropertyInState({
      targetState: 'PUBLISHED',
      titleTag: 'G1-NONMAT',
    });
    const histBefore = await prisma.propertyStatusHistory.count({
      where: { propertyId: pub.propertyId },
    });

    const nonMatRes = await request(app.getHttpServer())
      .patch(`/api/v1/properties/${pub.propertyId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        expectedVersion: pub.version,
        allowPublicSoldShowcase: false,
      })
      .expect(200);

    const nonMatBody = nonMatRes.body as {
      publicationStatus: PublicationStatus;
      transactionStatus: TransactionStatus;
      allowPublicSoldShowcase: boolean;
      version: number;
    };
    expect(nonMatBody.publicationStatus).toBe(PublicationStatus.PUBLISHED);
    expect(nonMatBody.transactionStatus).toBe(TransactionStatus.AVAILABLE);
    expect(nonMatBody.allowPublicSoldShowcase).toBe(false);
    expect(nonMatBody.version).toBe(pub.version + 1);
    expect(
      await prisma.propertyStatusHistory.count({
        where: { propertyId: pub.propertyId },
      }),
    ).toBe(histBefore);
  }, 40_000);

  it('Gap 2A & 2B: enforces internal review notes, review rejection RBAC/privacy, and REJECTED -> DRAFT reopening', async () => {
    const { propertyId, version: underReviewVersion } =
      await createPropertyInState({
        targetState: 'UNDER_REVIEW',
        titleTag: 'G2-REJ-NOTES',
      });

    // BROKER and wrong-branch ADMIN cannot update internal review notes (403)
    await request(app.getHttpServer())
      .patch(`/api/v1/admin/properties/${propertyId}/reviews/notes`)
      .set('Authorization', `Bearer ${brokerHqToken}`)
      .send({ expectedVersion: underReviewVersion, internalNotes: 'Nope' })
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/api/v1/admin/properties/${propertyId}/reviews/notes`)
      .set('Authorization', `Bearer ${adminBranchBToken}`)
      .send({ expectedVersion: underReviewVersion, internalNotes: 'Nope' })
      .expect(403);

    // Stale version conflict on notes returns 409
    await request(app.getHttpServer())
      .patch(`/api/v1/admin/properties/${propertyId}/reviews/notes`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({
        expectedVersion: underReviewVersion + 99,
        internalNotes: 'Stale version',
      })
      .expect(409);

    // Same-branch STAFF updates notes (+1 version)
    const noteRes = await request(app.getHttpServer())
      .patch(`/api/v1/admin/properties/${propertyId}/reviews/notes`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({
        expectedVersion: underReviewVersion,
        internalNotes: 'CONFIDENTIAL STAFF CHECK: GPS offset verified.',
      })
      .expect(200);
    expect((noteRes.body as { internalNotes: string }).internalNotes).toContain(
      'CONFIDENTIAL STAFF CHECK',
    );
    const vAfterNotes = underReviewVersion + 1;

    // Owner cannot see internalNotes in reviews or status history
    const ownerRevMid = await request(app.getHttpServer())
      .get(`/api/v1/properties/${propertyId}/reviews`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    expect(JSON.stringify(ownerRevMid.body)).not.toContain(
      'CONFIDENTIAL STAFF CHECK',
    );
    const ownerHistMid = await request(app.getHttpServer())
      .get(`/api/v1/properties/${propertyId}/history`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    expect(JSON.stringify(ownerHistMid.body)).not.toContain(
      'CONFIDENTIAL STAFF CHECK',
    );

    // STAFF and wrong-branch ADMIN cannot reject (403)
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propertyId}/reviews/reject`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({
        expectedVersion: vAfterNotes,
        decisionReason: 'Staff forbidden',
        ownerMessage: 'Denied',
      })
      .expect(403);

    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propertyId}/reviews/reject`)
      .set('Authorization', `Bearer ${adminBranchBToken}`)
      .send({
        expectedVersion: vAfterNotes,
        decisionReason: 'Wrong branch forbidden',
        ownerMessage: 'Denied',
      })
      .expect(403);

    // Same-branch ADMIN rejects -> REJECTED/NONE (+1 version)
    const rejectRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propertyId}/reviews/reject`)
      .set('Authorization', `Bearer ${adminHq2Token}`)
      .send({
        expectedVersion: vAfterNotes,
        decisionReason: 'INTERNAL COMPLIANCE REASON: forged survey overlay',
        ownerMessage: 'Ownership map inconsistency found.',
      })
      .expect(200);
    const rejectBody = rejectRes.body as {
      publicationStatus: PublicationStatus;
      transactionStatus: TransactionStatus;
      version: number;
    };
    expect(rejectBody.publicationStatus).toBe(PublicationStatus.REJECTED);
    expect(rejectBody.transactionStatus).toBe(TransactionStatus.NONE);
    expect(rejectBody.version).toBe(vAfterNotes + 1);

    // Decided review cannot have notes updated (409)
    await request(app.getHttpServer())
      .patch(`/api/v1/admin/properties/${propertyId}/reviews/notes`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({
        expectedVersion: rejectBody.version,
        internalNotes: 'Cannot edit decided review',
      })
      .expect(409);

    // Owner reviews hide decisionReason & internalNotes, expose ownerMessage
    const ownerRevAfterReject = await request(app.getHttpServer())
      .get(`/api/v1/properties/${propertyId}/reviews`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    const ownerRevText = JSON.stringify(ownerRevAfterReject.body);
    expect(ownerRevText).toContain('Ownership map inconsistency found.');
    expect(ownerRevText).not.toContain('INTERNAL COMPLIANCE REASON');
    expect(ownerRevText).not.toContain('CONFIDENTIAL STAFF CHECK');

    // Internal reviews retain decisionReason and internalNotes
    const internalRevAfterReject = await request(app.getHttpServer())
      .get(`/api/v1/admin/properties/${propertyId}/reviews`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .expect(200);
    const internalItems = (
      internalRevAfterReject.body as {
        items: Array<{
          decision: ReviewDecision;
          decisionReason: string | null;
          internalNotes: string | null;
        }>;
      }
    ).items;
    expect(internalItems[0].decision).toBe(ReviewDecision.REJECTED);
    expect(internalItems[0].decisionReason).toBe(
      'INTERNAL COMPLIANCE REASON: forged survey overlay',
    );
    expect(internalItems[0].internalNotes).toContain(
      'CONFIDENTIAL STAFF CHECK',
    );

    // Owner reopens REJECTED -> DRAFT (+1 version), preserving historical REJECTED review + writing audit & history
    const histCountBeforeReopen = await prisma.propertyStatusHistory.count({
      where: { propertyId },
    });
    const reopenRes = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propertyId}/reopen`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        expectedVersion: rejectBody.version,
        reason: 'Fixing map discrepancy',
      })
      .expect(200);
    const reopenBody = reopenRes.body as {
      publicationStatus: PublicationStatus;
      transactionStatus: TransactionStatus;
      version: number;
    };
    expect(reopenBody.publicationStatus).toBe(PublicationStatus.DRAFT);
    expect(reopenBody.transactionStatus).toBe(TransactionStatus.NONE);
    expect(reopenBody.version).toBe(rejectBody.version + 1);

    const reviewsPreserved = await prisma.propertyReview.findMany({
      where: { propertyId },
    });
    expect(reviewsPreserved).toHaveLength(1);
    expect(reviewsPreserved[0].decision).toBe(ReviewDecision.REJECTED);

    const histRowsAfterReopen = await prisma.propertyStatusHistory.findMany({
      where: { propertyId },
      orderBy: { createdAt: 'desc' },
    });
    expect(histRowsAfterReopen).toHaveLength(histCountBeforeReopen + 1);
    expect(histRowsAfterReopen[0].reasonCode).toBe('PROPERTY_REOPENED');

    const reopenAuditCount = await prisma.auditLog.count({
      where: { targetId: propertyId, action: 'PROPERTY_REOPENED' },
    });
    expect(reopenAuditCount).toBe(1);

    // Owner edit on REJECTED listing also reopens REJECTED -> DRAFT preserving historical reviews
    const sub2 = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propertyId}/submit`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        expectedVersion: reopenBody.version,
        confirmAccuracyDeclaration: true,
      })
      .expect(200);
    const start2 = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propertyId}/reviews/start`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({ expectedVersion: (sub2.body as { version: number }).version })
      .expect(200);
    const rej2 = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propertyId}/reviews/reject`)
      .set('Authorization', `Bearer ${adminHq2Token}`)
      .send({
        expectedVersion: (start2.body as { version: number }).version,
        decisionReason: 'Second cycle rejection for edit-reopen check',
        ownerMessage: 'Still needs title edit.',
      })
      .expect(200);
    const editReopen = await request(app.getHttpServer())
      .patch(`/api/v1/properties/${propertyId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        expectedVersion: (rej2.body as { version: number }).version,
        title: `Edited After Rejection ${runSuffix}`,
      })
      .expect(200);
    const editReopenBody = editReopen.body as {
      publicationStatus: PublicationStatus;
      transactionStatus: TransactionStatus;
      version: number;
    };
    expect(editReopenBody.publicationStatus).toBe(PublicationStatus.DRAFT);
    expect(editReopenBody.transactionStatus).toBe(TransactionStatus.NONE);
    expect(editReopenBody.version).toBe(
      (rej2.body as { version: number }).version + 1,
    );
    expect(await prisma.propertyReview.count({ where: { propertyId } })).toBe(
      2,
    );
  });

  it('Gap 2C, 2D & Gap 3: enforces featured controls, deal cancellation grace (<14d vs >=14d), RENT -> LEASED closure, and expired PAUSED unpause 409', async () => {
    const rentPub = await createPropertyInState({
      targetState: 'PUBLISHED',
      purpose: ListingPurpose.RENT,
      titleTag: 'G23-RENT',
    });

    // Gap 2C: Featured RBAC, branch isolation, state validation & owner DTO isolation
    await request(app.getHttpServer())
      .patch(`/api/v1/admin/properties/${rentPub.propertyId}/featured`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({ expectedVersion: rentPub.version, isFeatured: true })
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/api/v1/admin/properties/${rentPub.propertyId}/featured`)
      .set('Authorization', `Bearer ${adminBranchBToken}`)
      .send({ expectedVersion: rentPub.version, isFeatured: true })
      .expect(403);

    const futureFeaturedUntil = new Date(
      Date.now() + 10 * 24 * 60 * 60 * 1000,
    ).toISOString();
    const featuredRes = await request(app.getHttpServer())
      .patch(`/api/v1/admin/properties/${rentPub.propertyId}/featured`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: rentPub.version,
        isFeatured: true,
        featuredRank: 3,
        featuredUntil: futureFeaturedUntil,
      })
      .expect(200);
    let currentVersion = (featuredRes.body as { version: number }).version;
    expect(currentVersion).toBe(rentPub.version + 1);

    const featuredDb = await prisma.property.findUniqueOrThrow({
      where: { id: rentPub.propertyId },
      select: { isFeatured: true, featuredRank: true, expiresAt: true },
    });
    expect(featuredDb.isFeatured).toBe(true);
    expect(featuredDb.featuredRank).toBe(3);
    expect(
      await prisma.auditLog.count({
        where: { targetId: rentPub.propertyId, action: 'PROPERTY_FEATURED' },
      }),
    ).toBe(1);

    // Owner detail DTO omits internal-only fields (ownerUserId, branchId, deletedAt, etc.) and does not expose featuredRank/featuredUntil
    const ownerDetailRes = await request(app.getHttpServer())
      .get(`/api/v1/properties/${rentPub.propertyId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    const ownerDetailJson = JSON.stringify(ownerDetailRes.body);
    expect(ownerDetailJson).not.toContain('featuredRank');
    expect(ownerDetailJson).not.toContain('featuredUntil');
    expect(ownerDetailJson).not.toContain('isFeatured');
    expect(ownerDetailJson).not.toContain(hqBranchId);

    // Gap 3A (no grace case, >= 14d remaining): AVAILABLE -> IN_NEGOTIATION -> AVAILABLE
    const deal1 = await request(app.getHttpServer())
      .patch(
        `/api/v1/admin/properties/${rentPub.propertyId}/transaction-status`,
      )
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: currentVersion,
        transactionStatus: TransactionStatus.IN_NEGOTIATION,
        reason: 'Tenant inquiry negotiation started',
      })
      .expect(200);
    currentVersion = (deal1.body as { version: number }).version;

    const cancel1 = await request(app.getHttpServer())
      .patch(
        `/api/v1/admin/properties/${rentPub.propertyId}/transaction-status`,
      )
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: currentVersion,
        transactionStatus: TransactionStatus.AVAILABLE,
        reason: 'Tenant deferred move-in',
      })
      .expect(200);
    currentVersion = (cancel1.body as { version: number }).version;

    const afterCancelLong = await prisma.property.findUniqueOrThrow({
      where: { id: rentPub.propertyId },
      select: { expiresAt: true, expiryCycleSeq: true },
    });
    expect(afterCancelLong.expiryCycleSeq).toBe(1);
    expect(afterCancelLong.expiresAt?.getTime()).toBe(
      featuredDb.expiresAt?.getTime(),
    );

    // Gap 3A (< 14d remaining): set expiresAt to now + 3 days, enter IN_NEGOTIATION, cancel -> extends ~14d & increments expiryCycleSeq
    const threeDaysFromNow = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    await prisma.property.update({
      where: { id: rentPub.propertyId },
      data: { expiresAt: threeDaysFromNow },
    });

    const outboxBeforeDeal = await seedFourStateOutboxRows(
      rentPub.propertyId,
      1,
    );
    const deal2 = await request(app.getHttpServer())
      .patch(
        `/api/v1/admin/properties/${rentPub.propertyId}/transaction-status`,
      )
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: currentVersion,
        transactionStatus: TransactionStatus.IN_NEGOTIATION,
        reason: 'Second negotiation',
      })
      .expect(200);
    currentVersion = (deal2.body as { version: number }).version;

    // Entering active deal cancelled PENDING outbox with ACTIVE_DEAL_ENTERED
    const outboxPendingAfterEnter =
      await prisma.notificationOutbox.findUniqueOrThrow({
        where: { id: outboxBeforeDeal.pendingRow.id },
      });
    expect(outboxPendingAfterEnter.status).toBe(OutboxEventStatus.CANCELLED);
    expect(outboxPendingAfterEnter.cancelledReason).toBe('ACTIVE_DEAL_ENTERED');

    const beforeGraceMs = Date.now();
    const cancel2 = await request(app.getHttpServer())
      .patch(
        `/api/v1/admin/properties/${rentPub.propertyId}/transaction-status`,
      )
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: currentVersion,
        transactionStatus: TransactionStatus.AVAILABLE,
        reason: 'Grace period cancellation',
      })
      .expect(200);
    const afterGraceMs = Date.now();
    currentVersion = (cancel2.body as { version: number }).version;

    const afterGraceDb = await prisma.property.findUniqueOrThrow({
      where: { id: rentPub.propertyId },
      select: { expiresAt: true, expiryCycleSeq: true },
    });
    const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
    expect(afterGraceDb.expiryCycleSeq).toBe(2);
    expect(afterGraceDb.expiresAt!.getTime()).toBeGreaterThanOrEqual(
      beforeGraceMs + fourteenDaysMs - 2000,
    );
    expect(afterGraceDb.expiresAt!.getTime()).toBeLessThanOrEqual(
      afterGraceMs + fourteenDaysMs + 2000,
    );

    // Direct AVAILABLE -> LEASED forbidden (409)
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${rentPub.propertyId}/close-deal`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: currentVersion,
        outcome: 'LEASED',
        reason: 'Cannot bypass active deal',
      })
      .expect(409);

    // Gap 2D: RENT + UNDER_OFFER -> LEASED
    const offerRes = await request(app.getHttpServer())
      .patch(
        `/api/v1/admin/properties/${rentPub.propertyId}/transaction-status`,
      )
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: currentVersion,
        transactionStatus: TransactionStatus.UNDER_OFFER,
        reason: 'Signed rental offer',
      })
      .expect(200);
    currentVersion = (offerRes.body as { version: number }).version;

    // Incompatible SALE outcome rejected on RENT listing (400)
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${rentPub.propertyId}/close-deal`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: currentVersion,
        outcome: 'SOLD',
        reason: 'Invalid outcome for RENT',
      })
      .expect(400);

    const outboxCycle2 = await seedFourStateOutboxRows(rentPub.propertyId, 2);
    const closedAtIso = '2026-12-28T10:00:00.000Z';
    const leasedRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${rentPub.propertyId}/close-deal`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: currentVersion,
        outcome: 'LEASED',
        closedAt: closedAtIso,
        reason: 'Lease agreement signed',
      })
      .expect(200);
    const leasedBody = leasedRes.body as {
      publicationStatus: PublicationStatus;
      transactionStatus: TransactionStatus;
      version: number;
    };
    expect(leasedBody.publicationStatus).toBe(PublicationStatus.WITHDRAWN);
    expect(leasedBody.transactionStatus).toBe(TransactionStatus.LEASED);
    expect(leasedBody.version).toBe(currentVersion + 1);

    const leasedDb = await prisma.property.findUniqueOrThrow({
      where: { id: rentPub.propertyId },
      select: {
        leasedAt: true,
        soldAt: true,
        publicSoldMonth: true,
        isFeatured: true,
      },
    });
    expect(leasedDb.leasedAt?.toISOString()).toBe(closedAtIso);
    expect(leasedDb.soldAt).toBeNull();
    expect(leasedDb.publicSoldMonth).toBeNull();
    expect(leasedDb.isFeatured).toBe(false);

    const leasedPendingOutbox =
      await prisma.notificationOutbox.findUniqueOrThrow({
        where: { id: outboxCycle2.pendingRow.id },
      });
    expect(leasedPendingOutbox.status).toBe(OutboxEventStatus.CANCELLED);
    expect(leasedPendingOutbox.cancelledReason).toBe('DEAL_CLOSED_LEASED');
    expect(
      (
        await prisma.notificationOutbox.findUniqueOrThrow({
          where: { id: outboxCycle2.processingRow.id },
        })
      ).processingToken,
    ).toBe(outboxCycle2.processingToken);

    expect(
      await prisma.auditLog.count({
        where: {
          targetId: rentPub.propertyId,
          action: 'PROPERTY_MARKED_LEASED',
        },
      }),
    ).toBe(1);
    const leaseHist = await prisma.propertyStatusHistory.findFirstOrThrow({
      where: { propertyId: rentPub.propertyId },
      orderBy: { createdAt: 'desc' },
    });
    expect(leaseHist.reasonCode).toBe('DEAL_CLOSED_LEASED');

    // Gap 2D: SALE + IN_NEGOTIATION -> SOLD with Asia/Kathmandu publicSoldMonth & outbox cancellation
    const saleNeg = await createPropertyInState({
      targetState: 'IN_NEGOTIATION',
      purpose: ListingPurpose.SALE,
      titleTag: 'G2D-SALE-SOLD',
    });
    const saleOutbox = await seedFourStateOutboxRows(
      saleNeg.propertyId,
      saleNeg.expiryCycleSeq,
    );
    const soldRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${saleNeg.propertyId}/close-deal`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: saleNeg.version,
        outcome: 'SOLD',
        closedAt: '2026-12-31T19:00:00.000Z',
        reason: 'Malpot sale registered',
      })
      .expect(200);
    const soldBody = soldRes.body as {
      publicationStatus: PublicationStatus;
      transactionStatus: TransactionStatus;
      version: number;
    };
    expect(soldBody.publicationStatus).toBe(PublicationStatus.PUBLISHED);
    expect(soldBody.transactionStatus).toBe(TransactionStatus.SOLD);
    expect(soldBody.version).toBe(saleNeg.version + 1);
    const soldDb = await prisma.property.findUniqueOrThrow({
      where: { id: saleNeg.propertyId },
      select: { publicSoldMonth: true, soldAt: true },
    });
    expect(soldDb.publicSoldMonth).toBe('2027-01');
    expect(soldDb.soldAt?.toISOString()).toBe('2026-12-31T19:00:00.000Z');
    expect(
      (
        await prisma.notificationOutbox.findUniqueOrThrow({
          where: { id: saleOutbox.pendingRow.id },
        })
      ).cancelledReason,
    ).toBe('DEAL_CLOSED_SOLD');
    expect(
      (
        await prisma.notificationOutbox.findUniqueOrThrow({
          where: { id: saleOutbox.processingRow.id },
        })
      ).status,
    ).toBe(OutboxEventStatus.PROCESSING);
    expect(
      await prisma.auditLog.count({
        where: { targetId: saleNeg.propertyId, action: 'PROPERTY_MARKED_SOLD' },
      }),
    ).toBe(1);

    // Featuring terminal LEASED listing fails (409)
    await request(app.getHttpServer())
      .patch(`/api/v1/admin/properties/${rentPub.propertyId}/featured`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({ expectedVersion: leasedBody.version, isFeatured: true })
      .expect(409);

    // Gap 3B: Expired PAUSED/AVAILABLE unpause rejected 409 without side effects
    const pausedExp = await createPropertyInState({
      targetState: 'PAUSED',
      titleTag: 'G3B-EXP-PAUSE',
    });
    await prisma.property.update({
      where: { id: pausedExp.propertyId },
      data: { expiresAt: new Date('2020-01-01T00:00:00.000Z') },
    });

    const histBeforeUnpause = await prisma.propertyStatusHistory.count({
      where: { propertyId: pausedExp.propertyId },
    });
    const auditBeforeUnpause = await prisma.auditLog.count({
      where: { targetId: pausedExp.propertyId },
    });

    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${pausedExp.propertyId}/unpause`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({ expectedVersion: pausedExp.version })
      .expect(409);

    const afterFailedUnpause = await prisma.property.findUniqueOrThrow({
      where: { id: pausedExp.propertyId },
      select: {
        publicationStatus: true,
        transactionStatus: true,
        version: true,
        expiryCycleSeq: true,
      },
    });
    expect(afterFailedUnpause.publicationStatus).toBe(PublicationStatus.PAUSED);
    expect(afterFailedUnpause.transactionStatus).toBe(
      TransactionStatus.AVAILABLE,
    );
    expect(afterFailedUnpause.version).toBe(pausedExp.version);
    expect(afterFailedUnpause.expiryCycleSeq).toBe(pausedExp.expiryCycleSeq);
    expect(
      await prisma.propertyStatusHistory.count({
        where: { propertyId: pausedExp.propertyId },
      }),
    ).toBe(histBeforeUnpause);
    expect(
      await prisma.auditLog.count({
        where: { targetId: pausedExp.propertyId },
      }),
    ).toBe(auditBeforeUnpause);
  });

  it('Gap 4: verifies real PostgreSQL outbox cancellation selectivity, transactional atomicity, and controlled rollback', async () => {
    const pub = await createPropertyInState({
      targetState: 'PUBLISHED',
      titleTag: 'G4-OUTBOX-SQL',
    });
    const outbox = await seedFourStateOutboxRows(
      pub.propertyId,
      pub.expiryCycleSeq,
    );

    const histBefore = await prisma.propertyStatusHistory.count({
      where: { propertyId: pub.propertyId },
    });
    const parcelsBefore = await prisma.landParcel.findMany({
      where: { propertyId: pub.propertyId },
      select: { parcelLabel: true },
    });

    // 1. Controlled rollback fault AFTER notificationOutbox.updateMany inside $transaction
    const spy = vi
      .spyOn(auditService, 'logAction')
      .mockRejectedValueOnce(new Error('Simulated outbox rollback failure'));

    try {
      await request(app.getHttpServer())
        .put(`/api/v1/properties/${pub.propertyId}/parcels`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({
          expectedVersion: pub.version,
          parcels: [
            {
              parcelLabel: 'Should Roll Back',
              measurementSystem: MeasurementSystem.SQ_METER,
              enteredAreaValue: '999',
            },
          ],
        })
        .expect(500);
    } finally {
      spy.mockRestore();
    }

    // Both Property mutation, LandParcel replacement, History, and Outbox cancellation rolled back together
    const propAfterRollback = await prisma.property.findUniqueOrThrow({
      where: { id: pub.propertyId },
      select: {
        publicationStatus: true,
        transactionStatus: true,
        version: true,
      },
    });
    expect(propAfterRollback.publicationStatus).toBe(
      PublicationStatus.PUBLISHED,
    );
    expect(propAfterRollback.transactionStatus).toBe(
      TransactionStatus.AVAILABLE,
    );
    expect(propAfterRollback.version).toBe(pub.version);
    expect(
      await prisma.landParcel.findMany({
        where: { propertyId: pub.propertyId },
        select: { parcelLabel: true },
      }),
    ).toEqual(parcelsBefore);
    expect(
      await prisma.propertyStatusHistory.count({
        where: { propertyId: pub.propertyId },
      }),
    ).toBe(histBefore);

    const pendingAfterRollback =
      await prisma.notificationOutbox.findUniqueOrThrow({
        where: { id: outbox.pendingRow.id },
      });
    expect(pendingAfterRollback.status).toBe(OutboxEventStatus.PENDING);
    expect(pendingAfterRollback.cancelledAt).toBeNull();
    expect(pendingAfterRollback.cancelledReason).toBeNull();

    // 2. Clean retry succeeds and cancels ONLY eligible PENDING event atomically
    await request(app.getHttpServer())
      .put(`/api/v1/properties/${pub.propertyId}/parcels`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        expectedVersion: pub.version,
        parcels: [
          {
            parcelLabel: 'Committed Plot',
            measurementSystem: MeasurementSystem.SQ_METER,
            enteredAreaValue: '410',
          },
        ],
      })
      .expect(200);

    const propCommitted = await prisma.property.findUniqueOrThrow({
      where: { id: pub.propertyId },
      select: {
        publicationStatus: true,
        transactionStatus: true,
        version: true,
      },
    });
    expect(propCommitted.publicationStatus).toBe(PublicationStatus.DRAFT);
    expect(propCommitted.transactionStatus).toBe(TransactionStatus.NONE);
    expect(propCommitted.version).toBe(pub.version + 1);

    const finalOutbox = await prisma.notificationOutbox.findMany({
      where: { propertyId: pub.propertyId },
    });
    expect(finalOutbox).toHaveLength(4);

    const pendingAfter = finalOutbox.find(
      (r) => r.id === outbox.pendingRow.id,
    )!;
    const processingAfter = finalOutbox.find(
      (r) => r.id === outbox.processingRow.id,
    )!;
    const deliveredAfter = finalOutbox.find(
      (r) => r.id === outbox.deliveredRow.id,
    )!;
    const failedAfter = finalOutbox.find((r) => r.id === outbox.failedRow.id)!;

    expect(pendingAfter.status).toBe(OutboxEventStatus.CANCELLED);
    expect(pendingAfter.cancelledAt).not.toBeNull();
    expect(pendingAfter.cancelledReason).toBe(
      'MATERIAL_EDIT_REAPPROVAL_REQUIRED',
    );

    expect(processingAfter.status).toBe(OutboxEventStatus.PROCESSING);
    expect(processingAfter.processingToken).toBe(outbox.processingToken);
    expect(processingAfter.cancelledAt).toBeNull();
    expect(processingAfter.cancelledReason).toBeNull();

    expect(deliveredAfter.status).toBe(OutboxEventStatus.DELIVERED);
    expect(deliveredAfter.providerMessageId).toBe(
      outbox.deliveredRow.providerMessageId,
    );

    expect(failedAfter.status).toBe(OutboxEventStatus.FAILED);
    expect(failedAfter.lastError).toBe(outbox.failedRow.lastError);

    expect(brokerHqId).toBeTruthy();
    expect(adminHqId).toBeTruthy();
    expect(adminHq2Id).toBeTruthy();
    expect(adminBranchBId).toBeTruthy();
  });
});
