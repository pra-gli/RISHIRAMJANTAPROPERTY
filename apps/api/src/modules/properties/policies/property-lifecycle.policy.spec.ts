import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  AccountStatus,
  ListingPurpose,
  PublicationStatus,
  TransactionStatus,
  UserCategory,
} from '../../../generated/prisma/enums.js';
import type { BranchScopedAccess } from '../../authorization/authorization.service.js';
import { PropertyAccessPolicy } from './property-access.policy.js';
import {
  PropertyLifecyclePolicy,
  type LifecyclePropertySnapshot,
  type SubmissionCompletenessFacts,
} from './property-lifecycle.policy.js';

const OWNER_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_USER_ID = '00000000-0000-4000-8000-000000000002';
const ADMIN_ID = '00000000-0000-4000-8000-000000000003';
const BRANCH_ID = '00000000-0000-4000-8000-000000000010';
const PROP_ID = '00000000-0000-4000-8000-000000000100';
const REVIEW_ID = '00000000-0000-4000-8000-000000000200';

function baseCompleteness(
  overrides: Partial<SubmissionCompletenessFacts> = {},
): SubmissionCompletenessFacts {
  return {
    hasValidAddress: true,
    requiresLandMeasurement: true,
    requiresBuiltUpMeasurement: false,
    landParcelCount: 1,
    hasPositiveLandArea: true,
    hasPositiveBuiltUpArea: false,
    isPriceUnitCompatible: true,
    hasProcessedSubmissionImage: true,
    hasApprovedPublicationImage: true,
    hasNonRejectedPrimaryOwnershipDoc: true,
    hasVerifiedPrimaryOwnershipDoc: true,
    hasVerifiedAuthorizationLetter: true,
    ...overrides,
  };
}

function baseProperty(
  overrides: Partial<LifecyclePropertySnapshot> = {},
): LifecyclePropertySnapshot {
  return {
    id: PROP_ID,
    ownerUserId: OWNER_ID,
    createdByUserId: OWNER_ID,
    submittedByUserId: null,
    branchId: BRANCH_ID,
    purpose: ListingPurpose.SALE,
    publicationStatus: PublicationStatus.DRAFT,
    transactionStatus: TransactionStatus.NONE,
    approvedReviewId: null,
    expiresAt: null,
    allowPublicSoldShowcase: true,
    deletedAt: null,
    ...overrides,
  };
}

function makeInternalAccess(
  permissionCodes: string[],
  roleCode = 'ADMIN',
  branchIsActive = true,
): BranchScopedAccess {
  return {
    userId: ADMIN_ID,
    userCategory: UserCategory.INTERNAL,
    assignments: [
      {
        assignmentId: '00000000-0000-4000-8000-000000000099',
        roleCode,
        branchId: roleCode === 'SUPER_ADMIN' ? null : BRANCH_ID,
        branchCode: roleCode === 'SUPER_ADMIN' ? null : 'PUNARBAS-HQ',
        branchIsActive: roleCode === 'SUPER_ADMIN' ? null : branchIsActive,
        isGlobal: roleCode === 'SUPER_ADMIN',
        expiresAt: null,
        permissionCodes: new Set(permissionCodes),
      },
    ],
  };
}

describe('PropertyLifecyclePolicy (Stage 3.3.1 foundation)', () => {
  const accessPolicy = new PropertyAccessPolicy();
  const policy = new PropertyLifecyclePolicy(accessPolicy);

  it('enforces self-service verified phone & declarations while allowing verified assisted submission without owner phone', () => {
    const property = baseProperty();
    const activeOwnerNoPhone = {
      id: OWNER_ID,
      userCategory: UserCategory.CUSTOMER,
      status: AccountStatus.ACTIVE,
      deletedAt: null,
      phoneVerifiedAt: null,
    };

    expect(() =>
      policy.assertSubmissionEligibility({
        property,
        mode: 'SELF',
        actorUserId: OWNER_ID,
        actorUser: activeOwnerNoPhone,
        ownerUser: activeOwnerNoPhone,
        declarationAccepted: true,
        completeness: baseCompleteness(),
      }),
    ).toThrow(ForbiddenException);

    // Self-service succeeds once phoneVerifiedAt is populated
    expect(() =>
      policy.assertSubmissionEligibility({
        property,
        mode: 'SELF',
        actorUserId: OWNER_ID,
        actorUser: { ...activeOwnerNoPhone, phoneVerifiedAt: new Date() },
        ownerUser: { ...activeOwnerNoPhone, phoneVerifiedAt: new Date() },
        declarationAccepted: true,
        completeness: baseCompleteness(),
      }),
    ).not.toThrow();

    // Assisted submission succeeds without owner phone when AUTHORIZATION_LETTER is VERIFIED
    expect(() =>
      policy.assertSubmissionEligibility({
        property,
        mode: 'ASSISTED',
        actorUserId: ADMIN_ID,
        actorUser: {
          id: ADMIN_ID,
          userCategory: UserCategory.INTERNAL,
          status: AccountStatus.ACTIVE,
          deletedAt: null,
          phoneVerifiedAt: null,
        },
        ownerUser: activeOwnerNoPhone,
        access: makeInternalAccess(['property:submit:on_behalf'], 'BROKER'),
        branch: { id: BRANCH_ID, isActive: true },
        declarationAccepted: true,
        completeness: baseCompleteness(),
      }),
    ).not.toThrow();

    // Assisted submission fails without VERIFIED AUTHORIZATION_LETTER
    expect(() =>
      policy.assertSubmissionEligibility({
        property,
        mode: 'ASSISTED',
        actorUserId: ADMIN_ID,
        actorUser: null,
        ownerUser: activeOwnerNoPhone,
        access: makeInternalAccess(['property:submit:on_behalf'], 'BROKER'),
        branch: { id: BRANCH_ID, isActive: true },
        declarationAccepted: true,
        completeness: baseCompleteness({
          hasVerifiedAuthorizationLetter: false,
        }),
      }),
    ).toThrow(ConflictException);
  });

  it('enforces COI prevention, verified doc, and approved media before approval, separated from publication', () => {
    const underReview = baseProperty({
      publicationStatus: PublicationStatus.UNDER_REVIEW,
      createdByUserId: ADMIN_ID,
      submittedByUserId: ADMIN_ID,
    });

    // Assisted creator/submitter cannot approve own assisted listing
    expect(() =>
      policy.assertReviewTransitionEligibility({
        action: 'APPROVE',
        property: underReview,
        actorUserId: ADMIN_ID,
        access: makeInternalAccess(['property:approve']),
        branch: { id: BRANCH_ID, isActive: true },
        hasOpenReview: true,
        completeness: baseCompleteness(),
      }),
    ).toThrow(ForbiddenException);

    // Distinct ADMIN with unverified doc or unapproved media is blocked
    expect(() =>
      policy.assertReviewTransitionEligibility({
        action: 'APPROVE',
        property: baseProperty({
          publicationStatus: PublicationStatus.UNDER_REVIEW,
        }),
        actorUserId: OTHER_USER_ID,
        access: makeInternalAccess(['property:approve']),
        branch: { id: BRANCH_ID, isActive: true },
        hasOpenReview: true,
        completeness: baseCompleteness({
          hasVerifiedPrimaryOwnershipDoc: false,
        }),
      }),
    ).toThrow(ConflictException);

    // Publication blocked if only UNDER_REVIEW (approval != publication)
    expect(() =>
      policy.assertPublicationEligibility({
        property: baseProperty({
          publicationStatus: PublicationStatus.UNDER_REVIEW,
        }),
        access: makeInternalAccess(['property:publish']),
        branch: { id: BRANCH_ID, isActive: true },
        hasApprovedPublicationImage: true,
      }),
    ).toThrow(ConflictException);

    // Approved listing publishes when approvedReviewId & approved image exist
    expect(() =>
      policy.assertPublicationEligibility({
        property: baseProperty({
          publicationStatus: PublicationStatus.APPROVED,
          transactionStatus: TransactionStatus.AVAILABLE,
          approvedReviewId: REVIEW_ID,
        }),
        access: makeInternalAccess(['property:publish']),
        branch: { id: BRANCH_ID, isActive: true },
        hasApprovedPublicationImage: true,
      }),
    ).not.toThrow();
  });

  it('allows WITHDRAWN + OFF_MARKET reopening while blocking SOLD, LEASED, and active deal closure shortcuts', () => {
    // D3.3-2: WITHDRAWN + OFF_MARKET allowed for owner
    expect(() =>
      policy.assertReopenEligibility({
        property: baseProperty({
          publicationStatus: PublicationStatus.WITHDRAWN,
          transactionStatus: TransactionStatus.OFF_MARKET,
        }),
        mode: 'OWNER',
        actorUserId: OWNER_ID,
        actorUser: {
          id: OWNER_ID,
          userCategory: UserCategory.CUSTOMER,
          status: AccountStatus.ACTIVE,
          deletedAt: null,
        },
      }),
    ).not.toThrow();

    // WITHDRAWN + SOLD cannot reopen
    expect(() =>
      policy.assertReopenEligibility({
        property: baseProperty({
          publicationStatus: PublicationStatus.WITHDRAWN,
          transactionStatus: TransactionStatus.SOLD,
        }),
        mode: 'INTERNAL',
        actorUserId: ADMIN_ID,
        access: makeInternalAccess(['property:create:on_behalf']),
        branch: { id: BRANCH_ID, isActive: true },
      }),
    ).toThrow(ConflictException);

    // D3.3-3: Direct AVAILABLE -> SOLD is prohibited
    expect(() =>
      policy.assertDealClosureEligibility({
        property: baseProperty({
          publicationStatus: PublicationStatus.PUBLISHED,
          transactionStatus: TransactionStatus.AVAILABLE,
          approvedReviewId: REVIEW_ID,
        }),
        outcome: 'SOLD',
        access: makeInternalAccess(['property:transaction:close']),
        branch: { id: BRANCH_ID, isActive: true },
        reason: 'Completed sale',
      }),
    ).toThrow(ConflictException);

    // Purpose mismatch prohibited (SALE cannot be LEASED)
    expect(() =>
      policy.assertDealClosureEligibility({
        property: baseProperty({
          publicationStatus: PublicationStatus.PUBLISHED,
          transactionStatus: TransactionStatus.UNDER_OFFER,
          purpose: ListingPurpose.SALE,
          approvedReviewId: REVIEW_ID,
        }),
        outcome: 'LEASED',
        access: makeInternalAccess(['property:transaction:close']),
        branch: { id: BRANCH_ID, isActive: true },
        reason: 'Completed lease',
      }),
    ).toThrow(BadRequestException);

    // Valid UNDER_OFFER -> SOLD allowed + Asia/Kathmandu YYYY-MM formatting
    expect(() =>
      policy.assertDealClosureEligibility({
        property: baseProperty({
          publicationStatus: PublicationStatus.PUBLISHED,
          transactionStatus: TransactionStatus.UNDER_OFFER,
          purpose: ListingPurpose.SALE,
          approvedReviewId: REVIEW_ID,
        }),
        outcome: 'SOLD',
        access: makeInternalAccess(['property:transaction:close']),
        branch: { id: BRANCH_ID, isActive: true },
        reason: 'Deed registered',
      }),
    ).not.toThrow();

    expect(
      policy.formatPublicSoldMonthInKathmandu(
        new Date('2026-12-31T19:00:00.000Z'),
      ),
    ).toBe('2027-01');
  });

  it('evaluates material edit reapproval rules while protecting active and completed deals', () => {
    expect(
      policy.evaluateMaterialEditEffect({
        property: baseProperty({
          publicationStatus: PublicationStatus.PUBLISHED,
          transactionStatus: TransactionStatus.AVAILABLE,
        }),
        isMaterialEdit: true,
      }),
    ).toBe('REAPPROVE_TO_DRAFT');

    expect(
      policy.evaluateMaterialEditEffect({
        property: baseProperty({
          publicationStatus: PublicationStatus.PUBLISHED,
          transactionStatus: TransactionStatus.AVAILABLE,
        }),
        isMaterialEdit: false,
      }),
    ).toBe('IN_PLACE');

    expect(() =>
      policy.evaluateMaterialEditEffect({
        property: baseProperty({
          publicationStatus: PublicationStatus.PUBLISHED,
          transactionStatus: TransactionStatus.IN_NEGOTIATION,
        }),
        isMaterialEdit: true,
      }),
    ).toThrow(ConflictException);
  });
});
