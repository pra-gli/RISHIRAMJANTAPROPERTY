import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../../database/prisma/prisma.service.js';
import {
  AccountStatus,
  PublicationStatus,
  ReviewDecision,
  StatusHistoryActorType,
  TransactionStatus,
  UserCategory,
} from '../../../generated/prisma/enums.js';
import type {
  AuthorizationService,
  BranchScopedAccess,
} from '../../authorization/authorization.service.js';
import { PropertyAccessPolicy } from '../policies/property-access.policy.js';
import { PropertyLifecyclePolicy } from '../policies/property-lifecycle.policy.js';
import { PropertyReviewReadService } from './property-review-read.service.js';

const OWNER_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_CUST_ID = '00000000-0000-4000-8000-000000000002';
const STAFF_ID = '00000000-0000-4000-8000-000000000003';
const ADMIN_ID = '00000000-0000-4000-8000-000000000004';
const PROP_ID = '00000000-0000-4000-8000-000000000100';
const BRANCH_A = '00000000-0000-4000-8000-000000000010';
const BRANCH_B = '00000000-0000-4000-8000-000000000020';

describe('PropertyReviewReadService (Stage 3.3.2)', () => {
  const accessPolicy = new PropertyAccessPolicy();
  const lifecyclePolicy = new PropertyLifecyclePolicy(accessPolicy);

  function createServiceHarness(options?: {
    ownerStatus?: AccountStatus;
    propertyDeletedAt?: Date | null;
    access?: BranchScopedAccess;
  }) {
    const reviews = [
      {
        id: '00000000-0000-4000-8000-000000000501',
        propertyId: PROP_ID,
        cycleNumber: 1,
        previousReviewId: null,
        assignedReviewerUserId: STAFF_ID,
        decidedByUserId: ADMIN_ID,
        decision: ReviewDecision.CHANGES_REQUESTED,
        ownerMessage: 'Please clarify road access.',
        decisionReason: 'INTERNAL RISK FLAG',
        internalNotes: 'Confidential internal note',
        decidedAt: new Date('2026-12-20T09:30:00.000Z'),
        closedAt: null,
        closedReason: null,
        createdAt: new Date('2026-12-20T09:00:00.000Z'),
        updatedAt: new Date('2026-12-20T09:30:00.000Z'),
      },
    ];

    const history = [
      {
        id: '00000000-0000-4000-8000-000000000601',
        propertyId: PROP_ID,
        actorType: StatusHistoryActorType.USER,
        changedByUserId: OWNER_ID,
        systemActorCode: null,
        fromPublicationStatus: null,
        toPublicationStatus: PublicationStatus.DRAFT,
        fromTransactionStatus: null,
        toTransactionStatus: TransactionStatus.NONE,
        reasonCode: 'PROPERTY_DRAFT_CREATED',
        reasonDetail: 'Internal detail not for owner',
        metadata: { internalIp: '10.0.0.1' },
        createdAt: new Date('2026-12-20T08:00:00.000Z'),
      },
      {
        id: '00000000-0000-4000-8000-000000000602',
        propertyId: PROP_ID,
        actorType: StatusHistoryActorType.USER,
        changedByUserId: ADMIN_ID,
        systemActorCode: null,
        fromPublicationStatus: PublicationStatus.UNDER_REVIEW,
        toPublicationStatus: PublicationStatus.DRAFT,
        fromTransactionStatus: TransactionStatus.NONE,
        toTransactionStatus: TransactionStatus.NONE,
        reasonCode: 'REVIEW_CHANGES_REQUESTED',
        reasonDetail: 'Confidential reviewer rationale',
        metadata: { reviewerId: ADMIN_ID },
        createdAt: new Date('2026-12-20T09:30:00.000Z'),
      },
    ];

    const prismaMock = {
      user: {
        findUnique: vi.fn(({ where }: { where: { id: string } }) => {
          if (where.id === OWNER_ID) {
            return Promise.resolve({
              id: OWNER_ID,
              userCategory: UserCategory.CUSTOMER,
              status: options?.ownerStatus ?? AccountStatus.ACTIVE,
              deletedAt: null,
            });
          }
          if (where.id === OTHER_CUST_ID) {
            return Promise.resolve({
              id: OTHER_CUST_ID,
              userCategory: UserCategory.CUSTOMER,
              status: AccountStatus.ACTIVE,
              deletedAt: null,
            });
          }
          return Promise.resolve(null);
        }),
      },
      property: {
        findUnique: vi.fn(({ where }: { where: { id: string } }) =>
          where.id === PROP_ID
            ? Promise.resolve({
                id: PROP_ID,
                ownerUserId: OWNER_ID,
                branchId: BRANCH_A,
                publicationStatus: PublicationStatus.DRAFT,
                transactionStatus: TransactionStatus.NONE,
                deletedAt: options?.propertyDeletedAt ?? null,
              })
            : Promise.resolve(null),
        ),
        findMany: vi.fn(() => Promise.resolve([])),
        count: vi.fn(() => Promise.resolve(0)),
      },
      branch: {
        findUnique: vi.fn(({ where }: { where: { id: string } }) =>
          where.id === BRANCH_A
            ? Promise.resolve({ id: BRANCH_A, isActive: true })
            : Promise.resolve({ id: where.id, isActive: false }),
        ),
      },
      propertyReview: {
        findMany: vi.fn(() => Promise.resolve(reviews)),
        count: vi.fn(() => Promise.resolve(reviews.length)),
      },
      propertyStatusHistory: {
        findMany: vi.fn(() => Promise.resolve(history)),
        count: vi.fn(() => Promise.resolve(history.length)),
      },
      $transaction: vi.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
    };

    const authzMock = {
      getBranchScopedAssignments: vi.fn(() =>
        Promise.resolve(
          options?.access ?? {
            userId: ADMIN_ID,
            userCategory: UserCategory.INTERNAL,
            assignments: [
              {
                assignmentId: 'a-1',
                roleCode: 'ADMIN',
                branchId: BRANCH_A,
                branchCode: 'PUNARBAS-HQ',
                branchIsActive: true,
                isGlobal: false,
                expiresAt: null,
                permissionCodes: new Set(['property:read:internal']),
              },
            ],
          },
        ),
      ),
    };

    const service = new PropertyReviewReadService(
      prismaMock as unknown as PrismaService,
      authzMock as unknown as AuthorizationService,
      accessPolicy,
      lifecyclePolicy,
    );

    return { service, prismaMock };
  }

  it('returns sanitized owner reviews & chronological history while masking cross-owner/inactive access', async () => {
    const { service, prismaMock } = createServiceHarness();

    const reviewsRes = await service.listOwnerPropertyReviews(
      OWNER_ID,
      PROP_ID,
      { page: 1, limit: 20 },
    );
    expect(reviewsRes.total).toBe(1);
    const reviewsJson = JSON.stringify(reviewsRes);
    expect(reviewsJson).toContain('Please clarify road access.');
    expect(reviewsJson).not.toContain('INTERNAL RISK FLAG');
    expect(reviewsJson).not.toContain('Confidential internal note');
    expect(reviewsJson).not.toContain(ADMIN_ID);
    expect(reviewsJson).not.toContain(STAFF_ID);

    const historyRes = await service.listOwnerPropertyHistory(
      OWNER_ID,
      PROP_ID,
      { page: 1, limit: 20 },
    );
    expect(historyRes.items).toHaveLength(2);
    expect(historyRes.items[0].toPublicationStatus).toBe(
      PublicationStatus.DRAFT,
    );
    expect(historyRes.items[1].summary).toBe(
      'Changes were requested before the listing can proceed.',
    );
    const historyJson = JSON.stringify(historyRes);
    expect(historyJson).not.toContain('Confidential reviewer rationale');
    expect(historyJson).not.toContain(ADMIN_ID);
    expect(historyJson).not.toContain('10.0.0.1');

    // Cross-owner masked as 404
    await expect(
      service.listOwnerPropertyReviews(OTHER_CUST_ID, PROP_ID, {
        page: 1,
        limit: 20,
      }),
    ).rejects.toThrow(NotFoundException);

    // Invalid UUID rejected cleanly
    await expect(
      service.listOwnerPropertyHistory(OWNER_ID, 'not-a-uuid', {
        page: 1,
        limit: 20,
      }),
    ).rejects.toThrow(BadRequestException);

    expect(prismaMock.propertyReview.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ cycleNumber: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        skip: 0,
        take: 20,
      }),
    );

    // Suspended owner blocked 403
    const { service: suspendedSvc } = createServiceHarness({
      ownerStatus: AccountStatus.SUSPENDED,
    });
    await expect(
      suspendedSvc.listOwnerPropertyReviews(OWNER_ID, PROP_ID, {
        page: 1,
        limit: 20,
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('enforces branch scope, internal DTO exposure, and queue branch filtering', async () => {
    const { service } = createServiceHarness();

    const internalReviews = await service.listInternalPropertyReviews(
      ADMIN_ID,
      PROP_ID,
      { page: 1, limit: 20 },
    );
    expect(internalReviews.items[0].decisionReason).toBe('INTERNAL RISK FLAG');
    expect(internalReviews.items[0].assignedReviewerUserId).toBe(STAFF_ID);

    // Wrong-branch internal user rejected 403
    const { service: wrongBranchSvc } = createServiceHarness({
      access: {
        userId: ADMIN_ID,
        userCategory: UserCategory.INTERNAL,
        assignments: [
          {
            assignmentId: 'a-other',
            roleCode: 'ADMIN',
            branchId: BRANCH_B,
            branchCode: 'BR-B',
            branchIsActive: true,
            isGlobal: false,
            expiresAt: null,
            permissionCodes: new Set(['property:read:internal']),
          },
        ],
      },
    });

    await expect(
      wrongBranchSvc.listInternalPropertyHistory(ADMIN_ID, PROP_ID, {
        page: 1,
        limit: 20,
      }),
    ).rejects.toThrow(ForbiddenException);

    // Soft-deleted property masked as 404 for STAFF, visible for ADMIN
    const deletedDate = new Date();
    const { service: staffDeletedSvc } = createServiceHarness({
      propertyDeletedAt: deletedDate,
      access: {
        userId: STAFF_ID,
        userCategory: UserCategory.INTERNAL,
        assignments: [
          {
            assignmentId: 'a-staff',
            roleCode: 'STAFF',
            branchId: BRANCH_A,
            branchCode: 'PUNARBAS-HQ',
            branchIsActive: true,
            isGlobal: false,
            expiresAt: null,
            permissionCodes: new Set(['property:read:internal']),
          },
        ],
      },
    });
    await expect(
      staffDeletedSvc.listInternalPropertyReviews(STAFF_ID, PROP_ID, {
        page: 1,
        limit: 20,
      }),
    ).rejects.toThrow(NotFoundException);

    const { service: adminDeletedSvc } = createServiceHarness({
      propertyDeletedAt: deletedDate,
    });
    const deletedReviews = await adminDeletedSvc.listInternalPropertyReviews(
      ADMIN_ID,
      PROP_ID,
      { page: 1, limit: 20 },
    );
    expect(deletedReviews.items).toHaveLength(1);

    // Queue query rejects inactive requested branch even for global SUPER_ADMIN
    const { service: superSvc } = createServiceHarness({
      access: {
        userId: ADMIN_ID,
        userCategory: UserCategory.INTERNAL,
        assignments: [
          {
            assignmentId: 'a-sup',
            roleCode: 'SUPER_ADMIN',
            branchId: null,
            branchCode: null,
            branchIsActive: null,
            isGlobal: true,
            expiresAt: null,
            permissionCodes: new Set(['property:read:internal']),
          },
        ],
      },
    });
    await expect(
      superSvc.listInternalReviewQueue(ADMIN_ID, {
        branchId: BRANCH_B,
        page: 1,
        limit: 20,
      }),
    ).rejects.toThrow(ForbiddenException);

    // Customer cannot query review queue
    const { service: custSvc } = createServiceHarness({
      access: {
        userId: OWNER_ID,
        userCategory: UserCategory.CUSTOMER,
        assignments: [],
      },
    });
    await expect(
      custSvc.listInternalReviewQueue(OWNER_ID, { page: 1, limit: 20 }),
    ).rejects.toThrow(ForbiddenException);
  });
});
