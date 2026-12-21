import { ConflictException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../../database/prisma/prisma.service.js';
import {
  AccountStatus,
  ListingPurpose,
  MediaModerationStatus,
  MediaProcessingStatus,
  PriceUnit,
  PropertyDocumentType,
  PropertyMediaType,
  PublicationStatus,
  TransactionStatus,
  UserCategory,
} from '../../../generated/prisma/enums.js';
import type { AuditService } from '../../audit/audit.service.js';
import type {
  AuthorizationService,
  BranchScopedAccess,
} from '../../authorization/authorization.service.js';
import { PropertyAccessPolicy } from '../policies/property-access.policy.js';
import { PropertyLifecyclePolicy } from '../policies/property-lifecycle.policy.js';
import { LandMeasurementService } from './land-measurement.service.js';
import { PropertyLifecycleService } from './property-lifecycle.service.js';

const OWNER_ID = '00000000-0000-4000-8000-000000000001';
const ADMIN_ID = '00000000-0000-4000-8000-000000000002';
const VERIFIER_ID = '00000000-0000-4000-8000-000000000003';
const BRANCH_ID = '00000000-0000-4000-8000-000000000010';
const PROP_ID = '00000000-0000-4000-8000-000000000100';
const REVIEW_ID = '00000000-0000-4000-8000-000000000200';

describe('PropertyLifecycleService (Stage 3.3.3 unit)', () => {
  const accessPolicy = new PropertyAccessPolicy();
  const lifecyclePolicy = new PropertyLifecyclePolicy(accessPolicy);
  const landMeasurement = new LandMeasurementService();

  function createHarness(overrides?: {
    publicationStatus?: PublicationStatus;
    transactionStatus?: TransactionStatus;
    purpose?: ListingPurpose;
    approvedReviewId?: string | null;
    expiresAt?: Date | null;
    expiryCycleSeq?: number;
    expiryReminder14dQueuedAt?: Date | null;
    expiryReminder7dQueuedAt?: Date | null;
    phoneVerifiedAt?: Date | null;
    hasApprovedMedia?: boolean;
    hasVerifiedDoc?: boolean;
    failAudit?: boolean;
  }) {
    const propertyState = {
      id: PROP_ID,
      propertyCode: 'RRJP-UNIT-1',
      slug: 'rrjp-unit-1',
      ownerUserId: OWNER_ID,
      createdByUserId: OWNER_ID,
      submittedByUserId: null as string | null,
      branchId: BRANCH_ID,
      propertyTypeId: '00000000-0000-4000-8000-000000000050',
      title: 'Test Land Parcel',
      titleNe: null,
      description: 'Valid description',
      descriptionNe: null,
      purpose: overrides?.purpose ?? ListingPurpose.SALE,
      askingPriceNpr: { toString: () => '2500000.00' },
      priceUnit: PriceUnit.TOTAL,
      isNegotiable: true,
      rentalPeriod: null,
      paymentFrequency: null,
      securityDepositNpr: null,
      minimumLeaseMonths: null,
      canonicalAreaSqMeters: { toString: () => '500.000000' },
      derivedAreaSqFeet: { toString: () => '5381.9552' },
      areaDisplaySummary: '1 Ropani',
      builtUpAreaSqFeet: null,
      builtUpAreaSqMeters: null,
      carpetAreaSqFeet: null,
      bedrooms: null,
      bathrooms: null,
      floors: null,
      roadWidthFeet: null,
      facingDirection: null,
      publicationStatus:
        overrides?.publicationStatus ?? PublicationStatus.DRAFT,
      transactionStatus: overrides?.transactionStatus ?? TransactionStatus.NONE,
      submittedAt: null as Date | null,
      approvedAt: null as Date | null,
      approvedByUserId: null as string | null,
      approvedReviewId: overrides?.approvedReviewId ?? null,
      publishedAt: null as Date | null,
      publishedByUserId: null as string | null,
      expiresAt: overrides?.expiresAt ?? null,
      expiryCycleSeq: overrides?.expiryCycleSeq ?? 0,
      expiryReminder14dQueuedAt:
        overrides?.expiryReminder14dQueuedAt ?? (null as Date | null),
      expiryReminder7dQueuedAt:
        overrides?.expiryReminder7dQueuedAt ?? (null as Date | null),
      soldAt: null as Date | null,
      publicSoldMonth: null as string | null,
      leasedAt: null as Date | null,
      allowPublicSoldShowcase: true,
      isFeatured: false,
      featuredRank: null,
      featuredUntil: null,
      hideExactPinPublicly: true,
      version: 1,
      deletedAt: null,
      deletedByUserId: null,
      deletionReason: null,
      createdAt: new Date('2026-12-20T08:00:00.000Z'),
      updatedAt: new Date('2026-12-20T08:00:00.000Z'),
      propertyType: {
        id: '00000000-0000-4000-8000-000000000050',
        code: 'RESIDENTIAL_LAND',
        nameEn: 'Residential Land',
        nameNe: 'जग्गा',
        category: 'LAND',
        requiresLandMeasurement: true,
        requiresBuiltUpMeasurement: false,
        isActive: true,
      },
      address: null,
      landParcels: [],
      amenities: [],
    };

    const statusHistory: Array<Record<string, unknown>> = [];
    const outboxCancelled: Array<Record<string, unknown>> = [];
    const auditLogs: Array<Record<string, unknown>> = [];
    const openReviews = [
      {
        id: REVIEW_ID,
        decision: null as string | null,
        closedAt: null as Date | null,
        closedReason: null as string | null,
      },
    ];

    function makeTx() {
      return {
        property: {
          findUnique: vi.fn(() => Promise.resolve({ ...propertyState })),
          update: vi.fn(
            ({
              data,
            }: {
              data: Record<string, unknown> & {
                version?: { increment: number };
                expiryCycleSeq?: { increment: number };
              };
            }) => {
              const prevVersion = propertyState.version;
              const prevExpiryCycleSeq = propertyState.expiryCycleSeq;
              Object.assign(propertyState, data);
              if (data.version?.increment) {
                propertyState.version = prevVersion + data.version.increment;
              }
              if (
                data.expiryCycleSeq &&
                typeof data.expiryCycleSeq === 'object' &&
                'increment' in data.expiryCycleSeq
              ) {
                propertyState.expiryCycleSeq =
                  prevExpiryCycleSeq + data.expiryCycleSeq.increment;
              }
              return Promise.resolve({ ...propertyState });
            },
          ),
        },
        branch: {
          findUnique: vi.fn(() =>
            Promise.resolve({ id: BRANCH_ID, isActive: true }),
          ),
        },
        user: {
          findUnique: vi.fn(() =>
            Promise.resolve({
              id: OWNER_ID,
              userCategory: UserCategory.CUSTOMER,
              status: AccountStatus.ACTIVE,
              deletedAt: null,
              phoneVerifiedAt:
                overrides?.phoneVerifiedAt === undefined
                  ? new Date()
                  : overrides.phoneVerifiedAt,
            }),
          ),
        },
        propertyAddress: {
          findUnique: vi.fn(() =>
            Promise.resolve({
              id: 'addr-1',
              province: 'Sudurpashchim Province',
              district: 'Kanchanpur',
              municipality: 'Punarbas Municipality',
              wardNumber: 6,
              toleLocality: 'Main Road',
            }),
          ),
        },
        landParcel: {
          findMany: vi.fn(() =>
            Promise.resolve([
              {
                measurementSystem: 'SQ_METER',
                ropani: null,
                aana: null,
                paisa: null,
                daam: null,
                bigha: null,
                kattha: null,
                dhur: null,
                enteredAreaValue: { toString: () => '500.0000' },
                canonicalAreaSqMeters: { toString: () => '500.000000' },
                derivedAreaSqFeet: { toString: () => '5381.9552' },
              },
            ]),
          ),
        },
        propertyMedia: {
          findMany: vi.fn(() =>
            Promise.resolve([
              {
                id: 'media-1',
                mediaType: PropertyMediaType.IMAGE,
                processingStatus: MediaProcessingStatus.PROCESSED,
                exifStripped: true,
                moderationStatus:
                  overrides?.hasApprovedMedia === false
                    ? MediaModerationStatus.PENDING
                    : MediaModerationStatus.APPROVED,
                cleanBucket:
                  overrides?.hasApprovedMedia === false ? null : 'clean-bucket',
                cleanObjectKey:
                  overrides?.hasApprovedMedia === false
                    ? null
                    : 'clean/prop/img.jpg',
              },
            ]),
          ),
        },
        propertyDocument: {
          findMany: vi.fn(() =>
            Promise.resolve([
              {
                id: 'doc-1',
                documentType: PropertyDocumentType.LALPURJA,
                verificationStatus:
                  overrides?.hasVerifiedDoc === false ? 'PENDING' : 'VERIFIED',
                uploadedByUserId: OWNER_ID,
                verifiedByUserId: VERIFIER_ID,
              },
            ]),
          ),
        },
        propertyReview: {
          findFirst: vi.fn(() => Promise.resolve(openReviews[0])),
          update: vi.fn(({ data }: { data: Record<string, unknown> }) => {
            Object.assign(openReviews[0], data);
            return Promise.resolve({ ...openReviews[0] });
          }),
        },
        propertyStatusHistory: {
          create: vi.fn(({ data }: { data: Record<string, unknown> }) => {
            statusHistory.push(data);
            return Promise.resolve(data);
          }),
        },
        notificationOutbox: {
          updateMany: vi.fn((args: Record<string, unknown>) => {
            outboxCancelled.push(args);
            return Promise.resolve({ count: 1 });
          }),
        },
        $queryRaw: vi.fn(() => Promise.resolve([])),
      };
    }

    const prisma = {
      $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
        const snapProp = { ...propertyState };
        const snapHist = statusHistory.length;
        const snapOutbox = outboxCancelled.length;
        const snapAudit = auditLogs.length;
        try {
          return await cb(makeTx());
        } catch (err) {
          Object.assign(propertyState, snapProp);
          statusHistory.length = snapHist;
          outboxCancelled.length = snapOutbox;
          auditLogs.length = snapAudit;
          throw err;
        }
      }),
    } as unknown as PrismaService;

    const authService = {
      getBranchScopedAssignments: vi.fn((): Promise<BranchScopedAccess> =>
        Promise.resolve({
          userId: ADMIN_ID,
          userCategory: UserCategory.INTERNAL,
          assignments: [
            {
              assignmentId: 'a-1',
              roleCode: 'ADMIN',
              branchId: BRANCH_ID,
              branchCode: 'PUNARBAS-HQ',
              branchIsActive: true,
              isGlobal: false,
              expiresAt: null,
              permissionCodes: new Set([
                'property:submit:on_behalf',
                'property:publish',
                'property:withdraw:any',
                'property:create:on_behalf',
                'property:transaction:manage',
                'property:transaction:close',
                'property:feature',
              ]),
            },
          ],
        }),
      ),
    } as unknown as AuthorizationService;

    const auditService = {
      logAction: vi.fn((entry: Record<string, unknown>) => {
        if (overrides?.failAudit) {
          return Promise.reject(new Error('Simulated audit rollback'));
        }
        auditLogs.push(entry);
        return Promise.resolve();
      }),
      logSecurityEvent: vi.fn(() => Promise.resolve()),
    } as unknown as AuditService;

    const service = new PropertyLifecycleService(
      prisma,
      landMeasurement,
      authService,
      auditService,
      accessPolicy,
      lifecyclePolicy,
    );

    return {
      service,
      propertyState,
      statusHistory,
      outboxCancelled,
      auditLogs,
      openReviews,
    };
  }

  it('rolls back completely when transactional audit write fails during submission', async () => {
    const { service, propertyState, statusHistory } = createHarness({
      failAudit: true,
    });

    await expect(
      service.submitCustomerProperty(OWNER_ID, PROP_ID, {
        expectedVersion: 1,
        confirmAccuracyDeclaration: true,
      }),
    ).rejects.toThrow('Simulated audit rollback');

    expect(propertyState.publicationStatus).toBe(PublicationStatus.DRAFT);
    expect(propertyState.version).toBe(1);
    expect(statusHistory).toHaveLength(0);
  });

  it('enforces phone verification gate on self-service submit and closes open review on withdrawal', async () => {
    const unverified = createHarness({ phoneVerifiedAt: null });
    await expect(
      unverified.service.submitCustomerProperty(OWNER_ID, PROP_ID, {
        expectedVersion: 1,
        confirmAccuracyDeclaration: true,
      }),
    ).rejects.toThrow(ForbiddenException);

    const underReview = createHarness({
      publicationStatus: PublicationStatus.UNDER_REVIEW,
      transactionStatus: TransactionStatus.NONE,
      expiryCycleSeq: 1,
    });
    const withdrawn = await underReview.service.withdrawInternalProperty(
      ADMIN_ID,
      PROP_ID,
      { expectedVersion: 1, reason: 'Owner requested hold' },
    );

    expect(withdrawn.publicationStatus).toBe(PublicationStatus.WITHDRAWN);
    expect(withdrawn.transactionStatus).toBe(TransactionStatus.OFF_MARKET);
    expect(underReview.openReviews[0].closedReason).toBe(
      'Owner requested hold',
    );
    expect(underReview.openReviews[0].decision).toBeNull();
    expect(underReview.outboxCancelled).toHaveLength(1);
  });

  it('enforces publication prerequisites, unpause expiry window, and deal closure restrictions', async () => {
    // Missing APPROVED media blocks publication
    const pendingMedia = createHarness({
      publicationStatus: PublicationStatus.APPROVED,
      transactionStatus: TransactionStatus.AVAILABLE,
      approvedReviewId: REVIEW_ID,
      hasApprovedMedia: false,
    });
    await expect(
      pendingMedia.service.publishProperty(ADMIN_ID, PROP_ID, {
        expectedVersion: 1,
      }),
    ).rejects.toThrow(ConflictException);

    // Expired PAUSED/AVAILABLE cannot unpause
    const expiredPaused = createHarness({
      publicationStatus: PublicationStatus.PAUSED,
      transactionStatus: TransactionStatus.AVAILABLE,
      approvedReviewId: REVIEW_ID,
      expiresAt: new Date('2020-01-01T00:00:00.000Z'),
    });
    await expect(
      expiredPaused.service.unpauseProperty(ADMIN_ID, PROP_ID, {
        expectedVersion: 1,
      }),
    ).rejects.toThrow(ConflictException);

    // Direct AVAILABLE -> SOLD rejected
    const available = createHarness({
      publicationStatus: PublicationStatus.PUBLISHED,
      transactionStatus: TransactionStatus.AVAILABLE,
      approvedReviewId: REVIEW_ID,
    });
    await expect(
      available.service.closePropertyDeal(ADMIN_ID, PROP_ID, {
        expectedVersion: 1,
        outcome: 'SOLD',
        reason: 'Direct attempt',
      }),
    ).rejects.toThrow(ConflictException);

    // Valid UNDER_OFFER -> SOLD computes Asia/Kathmandu publicSoldMonth
    const underOffer = createHarness({
      publicationStatus: PublicationStatus.PUBLISHED,
      transactionStatus: TransactionStatus.UNDER_OFFER,
      approvedReviewId: REVIEW_ID,
    });
    await underOffer.service.closePropertyDeal(ADMIN_ID, PROP_ID, {
      expectedVersion: 1,
      outcome: 'SOLD',
      closedAt: '2026-12-31T19:00:00.000Z',
      reason: 'Deed registered',
    });
    expect(underOffer.propertyState.publicSoldMonth).toBe('2027-01');
  });

  it('extends expiresAt and bumps expiryCycleSeq on IN_NEGOTIATION -> AVAILABLE only when <14 days remain, and rolls back on failure', async () => {
    // 1. Less than 14 days remaining (3 days left): extends to ~14d, increments cycle + version, resets reminder flags
    const threeDaysFromNow = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    const shortRemaining = createHarness({
      publicationStatus: PublicationStatus.PUBLISHED,
      transactionStatus: TransactionStatus.IN_NEGOTIATION,
      approvedReviewId: REVIEW_ID,
      expiresAt: threeDaysFromNow,
      expiryCycleSeq: 1,
      expiryReminder14dQueuedAt: new Date('2026-12-10T00:00:00.000Z'),
      expiryReminder7dQueuedAt: new Date('2026-12-15T00:00:00.000Z'),
    });

    const beforeCancelMs = Date.now();
    const cancelledShort = await shortRemaining.service.updateTransactionStatus(
      ADMIN_ID,
      PROP_ID,
      {
        expectedVersion: 1,
        transactionStatus: TransactionStatus.AVAILABLE,
        reason: 'Buyer financing fell through',
      },
    );
    const afterCancelMs = Date.now();

    const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
    expect(cancelledShort.transactionStatus).toBe(TransactionStatus.AVAILABLE);
    expect(cancelledShort.version).toBe(2);
    expect(shortRemaining.propertyState.expiryCycleSeq).toBe(2);
    expect(shortRemaining.propertyState.expiresAt).not.toBeNull();
    expect(
      shortRemaining.propertyState.expiresAt!.getTime(),
    ).toBeGreaterThanOrEqual(beforeCancelMs + fourteenDaysMs - 1000);
    expect(
      shortRemaining.propertyState.expiresAt!.getTime(),
    ).toBeLessThanOrEqual(afterCancelMs + fourteenDaysMs + 1000);
    expect(shortRemaining.propertyState.expiryReminder14dQueuedAt).toBeNull();
    expect(shortRemaining.propertyState.expiryReminder7dQueuedAt).toBeNull();
    expect(shortRemaining.statusHistory).toHaveLength(1);
    expect(shortRemaining.statusHistory[0].reasonCode).toBe(
      'DEAL_CANCELLED_TO_AVAILABLE',
    );
    expect(shortRemaining.auditLogs).toHaveLength(1);
    expect(shortRemaining.auditLogs[0].action).toBe(
      'PROPERTY_TRANSACTION_CANCELLED',
    );
    // Cancelling back to AVAILABLE does not issue outbox cancellations (outbox was cancelled when entering deal)
    expect(shortRemaining.outboxCancelled).toHaveLength(0);

    // 2. 14+ days remaining (45 days left): preserves exact expiresAt, cycle seq, and reminder flags
    const fortyFiveDaysFromNow = new Date(
      Date.now() + 45 * 24 * 60 * 60 * 1000,
    );
    const reminder14d = new Date('2026-12-12T00:00:00.000Z');
    const longRemaining = createHarness({
      publicationStatus: PublicationStatus.PUBLISHED,
      transactionStatus: TransactionStatus.IN_NEGOTIATION,
      approvedReviewId: REVIEW_ID,
      expiresAt: fortyFiveDaysFromNow,
      expiryCycleSeq: 1,
      expiryReminder14dQueuedAt: reminder14d,
    });

    const cancelledLong = await longRemaining.service.updateTransactionStatus(
      ADMIN_ID,
      PROP_ID,
      {
        expectedVersion: 1,
        transactionStatus: TransactionStatus.AVAILABLE,
        reason: 'Buyer changed timeline',
      },
    );

    expect(cancelledLong.version).toBe(2);
    expect(longRemaining.propertyState.expiryCycleSeq).toBe(1);
    expect(longRemaining.propertyState.expiresAt?.getTime()).toBe(
      fortyFiveDaysFromNow.getTime(),
    );
    expect(
      longRemaining.propertyState.expiryReminder14dQueuedAt?.getTime(),
    ).toBe(reminder14d.getTime());
    expect(longRemaining.outboxCancelled).toHaveLength(0);

    // 3. Rollback check when audit fails on grace extension
    const failingGrace = createHarness({
      publicationStatus: PublicationStatus.PUBLISHED,
      transactionStatus: TransactionStatus.IN_NEGOTIATION,
      approvedReviewId: REVIEW_ID,
      expiresAt: threeDaysFromNow,
      expiryCycleSeq: 1,
      failAudit: true,
    });

    await expect(
      failingGrace.service.updateTransactionStatus(ADMIN_ID, PROP_ID, {
        expectedVersion: 1,
        transactionStatus: TransactionStatus.AVAILABLE,
        reason: 'Rollback test',
      }),
    ).rejects.toThrow('Simulated audit rollback');

    expect(failingGrace.propertyState.transactionStatus).toBe(
      TransactionStatus.IN_NEGOTIATION,
    );
    expect(failingGrace.propertyState.version).toBe(1);
    expect(failingGrace.propertyState.expiryCycleSeq).toBe(1);
    expect(failingGrace.propertyState.expiresAt?.getTime()).toBe(
      threeDaysFromNow.getTime(),
    );
    expect(failingGrace.statusHistory).toHaveLength(0);
  });
});
