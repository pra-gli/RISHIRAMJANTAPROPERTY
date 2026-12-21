import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  AccountStatus,
  PublicationStatus,
  TransactionStatus,
  UserCategory,
} from '../../../generated/prisma/enums.js';
import type { BranchScopedAccess } from '../../authorization/authorization.service.js';
import {
  PropertyAccessPolicy,
  type PolicyPropertyState,
} from './property-access.policy.js';

const USER_1 = '11111111-1111-4111-8111-111111111111';
const USER_2 = '22222222-2222-4222-8222-222222222222';
const BRANCH_A = '33333333-3333-4333-8333-333333333333';
const BRANCH_B = '44444444-4444-4444-8444-444444444444';
const PROP_ID = '55555555-5555-4555-8555-555555555555';

describe('PropertyAccessPolicy (unit)', () => {
  const policy = new PropertyAccessPolicy();

  const baseProperty: PolicyPropertyState = {
    id: PROP_ID,
    ownerUserId: USER_1,
    branchId: BRANCH_A,
    publicationStatus: PublicationStatus.DRAFT,
    transactionStatus: TransactionStatus.NONE,
    deletedAt: null,
  };

  it('allows active CUSTOMER actors and rejects INTERNAL/inactive accounts', () => {
    expect(() =>
      policy.assertActiveCustomerActor({
        id: USER_1,
        userCategory: UserCategory.CUSTOMER,
        status: AccountStatus.ACTIVE,
        deletedAt: null,
      }),
    ).not.toThrow();

    expect(() =>
      policy.assertActiveCustomerActor({
        id: USER_1,
        userCategory: UserCategory.INTERNAL,
        status: AccountStatus.ACTIVE,
        deletedAt: null,
      }),
    ).toThrow(ForbiddenException);

    expect(() =>
      policy.assertActiveCustomerActor({
        id: USER_1,
        userCategory: UserCategory.CUSTOMER,
        status: AccountStatus.SUSPENDED,
        deletedAt: null,
      }),
    ).toThrow(ForbiddenException);
  });

  it('masks cross-owner IDOR and deleted properties as 404 NotFoundException', () => {
    expect(() =>
      policy.assertCustomerOwnsActiveProperty(baseProperty, USER_2),
    ).toThrow(NotFoundException);

    expect(() =>
      policy.assertCustomerOwnsActiveProperty(
        { ...baseProperty, deletedAt: new Date() },
        USER_1,
      ),
    ).toThrow(NotFoundException);
  });

  it('enforces same-assignment branch permission and active target branch even for global SUPER_ADMIN', () => {
    const splitBranchAccess: BranchScopedAccess = {
      userId: USER_2,
      userCategory: UserCategory.INTERNAL,
      assignments: [
        {
          assignmentId: 'a1',
          roleCode: 'BROKER',
          branchId: BRANCH_A,
          branchCode: 'PUNARBAS-HQ',
          branchIsActive: true,
          isGlobal: false,
          expiresAt: null,
          permissionCodes: new Set(['property:read:internal']),
        },
        {
          assignmentId: 'a2',
          roleCode: 'ADMIN',
          branchId: BRANCH_B,
          branchCode: 'DHANGADHI',
          branchIsActive: true,
          isGlobal: false,
          expiresAt: null,
          permissionCodes: new Set(['property:delete', 'property:restore']),
        },
      ],
    };

    // Cannot combine read in branchA with delete in branchB
    expect(() =>
      policy.assertInternalBranchPermission(
        splitBranchAccess,
        'property:delete',
        BRANCH_A,
        { id: BRANCH_A, isActive: true },
      ),
    ).toThrow(ForbiddenException);

    // Global SUPER_ADMIN still fails on missing or inactive target branch
    const superAccess: BranchScopedAccess = {
      userId: USER_2,
      userCategory: UserCategory.INTERNAL,
      assignments: [
        {
          assignmentId: 'a-super',
          roleCode: 'SUPER_ADMIN',
          branchId: null,
          branchCode: null,
          branchIsActive: null,
          isGlobal: true,
          expiresAt: null,
          permissionCodes: new Set([
            'property:create:on_behalf',
            'property:restore',
          ]),
        },
      ],
    };

    expect(() =>
      policy.assertInternalBranchPermission(
        superAccess,
        'property:create:on_behalf',
        BRANCH_A,
        { id: BRANCH_A, isActive: false },
      ),
    ).toThrow(ForbiddenException);

    expect(() =>
      policy.assertInternalBranchPermission(
        superAccess,
        'property:create:on_behalf',
        BRANCH_A,
        null,
      ),
    ).toThrow(NotFoundException);
  });

  it('restricts STAFF soft-delete to DRAFT only while allowing ADMIN on REJECTED/WITHDRAWN/EXPIRED and blocking active/closed deals', () => {
    const staffAccess: BranchScopedAccess = {
      userId: USER_2,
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
          permissionCodes: new Set(['property:delete']),
        },
      ],
    };

    // STAFF allowed on DRAFT
    expect(() =>
      policy.assertSoftDeleteAuthorizedAndEligible({
        property: baseProperty,
        mode: 'INTERNAL',
        actorUserId: USER_2,
        access: staffAccess,
        branch: { id: BRANCH_A, isActive: true },
      }),
    ).not.toThrow();

    // STAFF blocked on REJECTED
    expect(() =>
      policy.assertSoftDeleteAuthorizedAndEligible({
        property: {
          ...baseProperty,
          publicationStatus: PublicationStatus.REJECTED,
        },
        mode: 'INTERNAL',
        actorUserId: USER_2,
        access: staffAccess,
        branch: { id: BRANCH_A, isActive: true },
      }),
    ).toThrow(ForbiddenException);

    // ADMIN allowed on WITHDRAWN/OFF_MARKET, blocked on SOLD or IN_NEGOTIATION
    const adminAccess: BranchScopedAccess = {
      userId: USER_2,
      userCategory: UserCategory.INTERNAL,
      assignments: [
        {
          assignmentId: 'a-admin',
          roleCode: 'ADMIN',
          branchId: BRANCH_A,
          branchCode: 'PUNARBAS-HQ',
          branchIsActive: true,
          isGlobal: false,
          expiresAt: null,
          permissionCodes: new Set(['property:delete', 'property:restore']),
        },
      ],
    };

    expect(() =>
      policy.assertSoftDeleteAuthorizedAndEligible({
        property: {
          ...baseProperty,
          publicationStatus: PublicationStatus.WITHDRAWN,
          transactionStatus: TransactionStatus.OFF_MARKET,
        },
        mode: 'INTERNAL',
        actorUserId: USER_2,
        access: adminAccess,
        branch: { id: BRANCH_A, isActive: true },
      }),
    ).not.toThrow();

    expect(() =>
      policy.assertSoftDeleteAuthorizedAndEligible({
        property: {
          ...baseProperty,
          publicationStatus: PublicationStatus.WITHDRAWN,
          transactionStatus: TransactionStatus.SOLD,
        },
        mode: 'INTERNAL',
        actorUserId: USER_2,
        access: adminAccess,
        branch: { id: BRANCH_A, isActive: true },
      }),
    ).toThrow(ConflictException);
  });

  it('enforces owner vs internal read contracts and active queue branch scope', () => {
    const activeCustomer = {
      id: USER_1,
      userCategory: UserCategory.CUSTOMER,
      status: AccountStatus.ACTIVE,
      deletedAt: null,
    };

    expect(() =>
      policy.assertCanReadOwnPropertyReviews(
        activeCustomer,
        baseProperty,
        USER_1,
      ),
    ).not.toThrow();

    expect(() =>
      policy.assertCanReadOwnPropertyHistory(
        activeCustomer,
        baseProperty,
        USER_2,
      ),
    ).toThrow(NotFoundException);

    expect(() =>
      policy.assertCanReadOwnPropertyReviews(
        { ...activeCustomer, status: AccountStatus.SUSPENDED },
        baseProperty,
        USER_1,
      ),
    ).toThrow(ForbiddenException);

    const staffAccess: BranchScopedAccess = {
      userId: USER_2,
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
    };

    expect(() =>
      policy.assertCanReadInternalPropertyReviews(staffAccess, baseProperty, {
        id: BRANCH_A,
        isActive: true,
      }),
    ).not.toThrow();

    // Soft-deleted property masked as 404 for STAFF
    expect(() =>
      policy.assertCanReadInternalPropertyHistory(
        staffAccess,
        { ...baseProperty, deletedAt: new Date() },
        { id: BRANCH_A, isActive: true },
      ),
    ).toThrow(NotFoundException);

    const queueScope = policy.resolveReadableQueueBranchScope({
      access: staffAccess,
    });
    expect(queueScope).toEqual({
      hasGlobalRead: false,
      allowedBranchIds: [BRANCH_A],
    });
  });
});
