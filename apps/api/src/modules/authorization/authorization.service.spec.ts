import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../database/prisma/prisma.service.js';
import { AccountStatus, UserCategory } from '../../generated/prisma/enums.js';
import type { AuditService } from '../audit/audit.service.js';
import { AuthorizationService } from './authorization.service.js';
import { RoleAssignmentPolicy } from './policies/role-assignment.policy.js';

describe('AuthorizationService.getBranchScopedAssignments (unit)', () => {
  const branchAId = '11111111-1111-4111-8111-111111111111';
  const branchBId = '22222222-2222-4222-8222-222222222222';
  const inactiveBranchId = '33333333-3333-4333-8333-333333333333';

  function createService(mockUser: unknown) {
    const findUnique = vi.fn().mockResolvedValue(mockUser);
    const prisma = {
      user: { findUnique },
    } as unknown as PrismaService;
    const audit = {} as AuditService;
    const policy = new RoleAssignmentPolicy();
    const service = new AuthorizationService(prisma, audit, policy);
    return { service, findUnique };
  }

  it('prevents cross-branch permission bleed when user holds different roles across branches', async () => {
    const { service, findUnique } = createService({
      id: 'user-1',
      userCategory: UserCategory.INTERNAL,
      deletedAt: null,
      status: AccountStatus.ACTIVE,
      userRoles: [
        {
          id: 'assign-staff-a',
          branchId: branchAId,
          expiresAt: null,
          branch: { id: branchAId, code: 'PUNARBAS-HQ', isActive: true },
          role: {
            code: 'STAFF',
            permissions: [
              { permission: { code: 'property:delete' } },
              { permission: { code: 'property:read:internal' } },
            ],
          },
        },
        {
          id: 'assign-broker-b',
          branchId: branchBId,
          expiresAt: null,
          branch: { id: branchBId, code: 'DHANGADHI-BR', isActive: true },
          role: {
            code: 'BROKER',
            permissions: [{ permission: { code: 'property:read:internal' } }],
          },
        },
      ],
    });

    const access = await service.getBranchScopedAssignments('user-1');

    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(access.userCategory).toBe(UserCategory.INTERNAL);
    expect(access.assignments).toHaveLength(2);
    expect(access.assignments[0].isGlobal).toBe(false);
    expect(access.assignments[1].isGlobal).toBe(false);

    // STAFF in Branch A allows property:delete in Branch A, NOT Branch B
    expect(
      service.hasBranchScopedPermission(access, 'property:delete', branchAId),
    ).toBe(true);
    expect(
      service.hasBranchScopedPermission(access, 'property:delete', branchBId),
    ).toBe(false);

    // BROKER in Branch B allows property:read:internal in Branch B, NOT Branch C
    expect(
      service.hasBranchScopedPermission(
        access,
        'property:read:internal',
        branchBId,
      ),
    ).toBe(true);
    expect(
      service.hasBranchScopedPermission(
        access,
        'property:read:internal',
        inactiveBranchId,
      ),
    ).toBe(false);
  });

  it('never infers global cross-branch access from branchId = null on non-SUPER_ADMIN roles', async () => {
    const { service } = createService({
      id: 'user-null-branch',
      userCategory: UserCategory.INTERNAL,
      deletedAt: null,
      status: AccountStatus.ACTIVE,
      userRoles: [
        {
          id: 'assign-admin-null',
          branchId: null,
          expiresAt: null,
          branch: null,
          role: {
            code: 'ADMIN',
            permissions: [{ permission: { code: 'property:approve' } }],
          },
        },
        {
          id: 'assign-staff-null',
          branchId: null,
          expiresAt: null,
          branch: null,
          role: {
            code: 'STAFF',
            permissions: [{ permission: { code: 'property:delete' } }],
          },
        },
      ],
    });

    const access = await service.getBranchScopedAssignments('user-null-branch');

    expect(access.assignments).toHaveLength(2);
    expect(access.assignments[0].isGlobal).toBe(false);
    expect(access.assignments[1].isGlobal).toBe(false);
    expect(
      service.hasBranchScopedPermission(access, 'property:approve', branchAId),
    ).toBe(false);
    expect(
      service.hasBranchScopedPermission(access, 'property:delete', branchAId),
    ).toBe(false);
  });

  it('grants explicit global scope only to SUPER_ADMIN with branchId = null, and scopes branch-bound SUPER_ADMIN', async () => {
    const { service: globalService } = createService({
      id: 'super-global',
      userCategory: UserCategory.INTERNAL,
      deletedAt: null,
      status: AccountStatus.ACTIVE,
      userRoles: [
        {
          id: 'assign-sa-global',
          branchId: null,
          expiresAt: null,
          branch: null,
          role: {
            code: 'SUPER_ADMIN',
            permissions: [{ permission: { code: 'property:approve' } }],
          },
        },
      ],
    });

    const globalAccess =
      await globalService.getBranchScopedAssignments('super-global');
    expect(globalAccess.assignments[0].isGlobal).toBe(true);
    expect(
      globalService.hasBranchScopedPermission(
        globalAccess,
        'property:approve',
        branchAId,
      ),
    ).toBe(true);
    expect(
      globalService.hasBranchScopedPermission(
        globalAccess,
        'property:approve',
        branchBId,
      ),
    ).toBe(true);

    const { service: scopedService } = createService({
      id: 'super-branch-bound',
      userCategory: UserCategory.INTERNAL,
      deletedAt: null,
      status: AccountStatus.ACTIVE,
      userRoles: [
        {
          id: 'assign-sa-a',
          branchId: branchAId,
          expiresAt: null,
          branch: { id: branchAId, code: 'PUNARBAS-HQ', isActive: true },
          role: {
            code: 'SUPER_ADMIN',
            permissions: [{ permission: { code: 'property:approve' } }],
          },
        },
      ],
    });

    const scopedAccess =
      await scopedService.getBranchScopedAssignments('super-branch-bound');
    expect(scopedAccess.assignments[0].isGlobal).toBe(false);
    expect(
      scopedService.hasBranchScopedPermission(
        scopedAccess,
        'property:approve',
        branchAId,
      ),
    ).toBe(true);
    expect(
      scopedService.hasBranchScopedPermission(
        scopedAccess,
        'property:approve',
        branchBId,
      ),
    ).toBe(false);
  });

  it('denies inactive branch assignments and non-active / deleted / CUSTOMER accounts', async () => {
    const { service: inactiveBranchSvc } = createService({
      id: 'user-inactive-br',
      userCategory: UserCategory.INTERNAL,
      deletedAt: null,
      status: AccountStatus.ACTIVE,
      userRoles: [
        {
          id: 'assign-inactive',
          branchId: inactiveBranchId,
          expiresAt: null,
          branch: { id: inactiveBranchId, code: 'OLD-BR', isActive: false },
          role: {
            code: 'STAFF',
            permissions: [{ permission: { code: 'property:delete' } }],
          },
        },
      ],
    });

    const inactiveBrAccess =
      await inactiveBranchSvc.getBranchScopedAssignments('user-inactive-br');
    expect(
      inactiveBranchSvc.hasBranchScopedPermission(
        inactiveBrAccess,
        'property:delete',
        inactiveBranchId,
      ),
    ).toBe(false);

    const { service: customerSvc } = createService({
      id: 'cust-1',
      userCategory: UserCategory.CUSTOMER,
      deletedAt: null,
      status: AccountStatus.ACTIVE,
      userRoles: [
        {
          id: 'stale-role',
          branchId: branchAId,
          expiresAt: null,
          branch: { id: branchAId, code: 'PUNARBAS-HQ', isActive: true },
          role: {
            code: 'STAFF',
            permissions: [{ permission: { code: 'property:delete' } }],
          },
        },
      ],
    });
    const custAccess = await customerSvc.getBranchScopedAssignments('cust-1');
    expect(custAccess.assignments).toEqual([]);
    expect(
      customerSvc.hasBranchScopedPermission(
        custAccess,
        'property:delete',
        branchAId,
      ),
    ).toBe(false);

    const { service: suspendedSvc } = createService({
      id: 'susp-1',
      userCategory: UserCategory.INTERNAL,
      deletedAt: null,
      status: AccountStatus.SUSPENDED,
      userRoles: [],
    });
    const suspAccess = await suspendedSvc.getBranchScopedAssignments('susp-1');
    expect(suspAccess.assignments).toEqual([]);
  });

  it('filters out revoked and expired roles at query level and keeps getEffectiveAccessForUser intact', async () => {
    const { service, findUnique } = createService({
      id: 'user-active',
      userCategory: UserCategory.INTERNAL,
      deletedAt: null,
      status: AccountStatus.ACTIVE,
      userRoles: [
        {
          id: 'assign-1',
          branchId: branchAId,
          expiresAt: new Date(Date.now() + 60_000),
          branch: { id: branchAId, code: 'PUNARBAS-HQ', isActive: true },
          role: {
            code: 'STAFF',
            permissions: [{ permission: { code: 'users:read' } }],
          },
        },
      ],
    });

    await service.getBranchScopedAssignments('user-active');
    const queryArg = findUnique.mock.calls[0]?.[0] as {
      select: {
        userRoles: {
          where: {
            revokedAt: null;
            OR: Array<{ expiresAt: null | { gt: Date } }>;
          };
        };
      };
    };
    expect(queryArg.select.userRoles.where.revokedAt).toBeNull();
    expect(queryArg.select.userRoles.where.OR[0]).toEqual({ expiresAt: null });
    expect(queryArg.select.userRoles.where.OR[1].expiresAt).toHaveProperty(
      'gt',
    );

    const legacyAccess = await service.getEffectiveAccessForUser('user-active');
    expect(legacyAccess.userCategory).toBe(UserCategory.INTERNAL);
    expect(legacyAccess.roleCodes.has('STAFF')).toBe(true);
    expect(legacyAccess.permissionCodes.has('users:read')).toBe(true);
    expect(legacyAccess.assignments[0].branchCode).toBe('PUNARBAS-HQ');
  });
});
