import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  AccountStatus,
  RefreshTokenStatus,
  SecurityEventType,
  SecuritySeverity,
  UserCategory,
} from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import type { RequestMeta } from '../auth/auth.service.js';
import type {
  AssignRoleDto,
  RevokeRoleDto,
} from './dto/role-assignment.dto.js';
import { RoleAssignmentPolicy } from './policies/role-assignment.policy.js';

export interface EffectiveUserAccess {
  userCategory: UserCategory;
  roleCodes: Set<string>;
  permissionCodes: Set<string>;
  assignments: Array<{
    id: string;
    roleCode: string;
    branchCode: string | null;
    expiresAt: Date | null;
  }>;
}

export interface BranchScopedAssignment {
  assignmentId: string;
  roleCode: string;
  branchId: string | null;
  branchCode: string | null;
  branchIsActive: boolean | null;
  isGlobal: boolean;
  expiresAt: Date | null;
  permissionCodes: ReadonlySet<string>;
}

export interface BranchScopedAccess {
  userId: string;
  userCategory: UserCategory;
  assignments: readonly BranchScopedAssignment[];
}

@Injectable()
export class AuthorizationService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Inject(RoleAssignmentPolicy)
    private readonly roleAssignmentPolicy: RoleAssignmentPolicy,
  ) {}

  async getEffectiveAccessForUser(
    userId: string,
  ): Promise<EffectiveUserAccess> {
    const now = new Date();
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        userCategory: true,
        deletedAt: true,
        status: true,
        userRoles: {
          where: {
            revokedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
          select: {
            id: true,
            expiresAt: true,
            branch: {
              select: { code: true },
            },
            role: {
              select: {
                code: true,
                permissions: {
                  select: {
                    permission: {
                      select: { code: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (
      !user ||
      user.deletedAt !== null ||
      user.status !== AccountStatus.ACTIVE
    ) {
      return {
        userCategory: UserCategory.CUSTOMER,
        roleCodes: new Set(),
        permissionCodes: new Set(),
        assignments: [],
      };
    }

    const roleCodes = new Set<string>();
    const permissionCodes = new Set<string>();
    const assignments: EffectiveUserAccess['assignments'] = [];

    for (const assignment of user.userRoles) {
      roleCodes.add(assignment.role.code);
      assignments.push({
        id: assignment.id,
        roleCode: assignment.role.code,
        branchCode: assignment.branch?.code ?? null,
        expiresAt: assignment.expiresAt,
      });

      for (const rp of assignment.role.permissions) {
        permissionCodes.add(rp.permission.code);
      }
    }

    return {
      userCategory: user.userCategory,
      roleCodes,
      permissionCodes,
      assignments,
    };
  }

  /**
   * Resolves active, non-expired internal role assignments while keeping each
   * assignment's branch scope and permission set isolated to prevent cross-branch bleed.
   */
  async getBranchScopedAssignments(
    userId: string,
  ): Promise<BranchScopedAccess> {
    const now = new Date();
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        userCategory: true,
        deletedAt: true,
        status: true,
        userRoles: {
          where: {
            revokedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
          select: {
            id: true,
            branchId: true,
            expiresAt: true,
            branch: {
              select: {
                id: true,
                code: true,
                isActive: true,
              },
            },
            role: {
              select: {
                code: true,
                permissions: {
                  select: {
                    permission: {
                      select: { code: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (
      !user ||
      user.deletedAt !== null ||
      user.status !== AccountStatus.ACTIVE ||
      user.userCategory !== UserCategory.INTERNAL
    ) {
      return {
        userId,
        userCategory: user?.userCategory ?? UserCategory.CUSTOMER,
        assignments: [],
      };
    }

    const assignments: BranchScopedAssignment[] = user.userRoles.map(
      (assignment) => {
        const permissionCodes = new Set(
          assignment.role.permissions.map((rp) => rp.permission.code),
        );

        // Only SUPER_ADMIN without a branch restriction holds explicit global scope.
        // Never infer global cross-branch access from branchId = null on other roles.
        const isGlobal =
          assignment.role.code === 'SUPER_ADMIN' &&
          assignment.branchId === null;

        return {
          assignmentId: assignment.id,
          roleCode: assignment.role.code,
          branchId: assignment.branchId,
          branchCode: assignment.branch?.code ?? null,
          branchIsActive: assignment.branch ? assignment.branch.isActive : null,
          isGlobal,
          expiresAt: assignment.expiresAt,
          permissionCodes,
        };
      },
    );

    return {
      userId: user.id,
      userCategory: user.userCategory,
      assignments,
    };
  }

  hasBranchScopedPermission(
    access: BranchScopedAccess,
    permissionCode: string,
    targetBranchId: string,
  ): boolean {
    if (access.userCategory !== UserCategory.INTERNAL) {
      return false;
    }

    return access.assignments.some((assignment) => {
      if (!assignment.permissionCodes.has(permissionCode)) {
        return false;
      }

      if (assignment.isGlobal) {
        return true;
      }

      return (
        assignment.branchId === targetBranchId &&
        assignment.branchIsActive === true
      );
    });
  }

  private async finalizeExpiredRolesInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    now: Date,
  ): Promise<{ expiredCount: number; demoted: boolean }> {
    const expiredUpdate = await tx.userRole.updateMany({
      where: {
        userId,
        revokedAt: null,
        expiresAt: { lte: now },
      },
      data: {
        revokedAt: now,
        revokeReason: 'ROLE_EXPIRED',
      },
    });

    if (expiredUpdate.count === 0) {
      return { expiredCount: 0, demoted: false };
    }

    const remainingActive = await tx.userRole.count({
      where: {
        userId,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
    });

    let demoted = false;
    if (remainingActive === 0) {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { userCategory: true },
      });

      if (user?.userCategory === UserCategory.INTERNAL) {
        await tx.user.update({
          where: { id: userId },
          data: { userCategory: UserCategory.CUSTOMER },
        });

        await tx.userSession.updateMany({
          where: { userId, revokedAt: null },
          data: {
            revokedAt: now,
            revokeReason: 'INTERNAL_ROLE_EXPIRED',
          },
        });

        await tx.refreshToken.updateMany({
          where: { userId, status: RefreshTokenStatus.ACTIVE },
          data: {
            status: RefreshTokenStatus.REVOKED,
            revokedAt: now,
            revokeReason: 'INTERNAL_ROLE_EXPIRED',
          },
        });

        await this.auditService.logAction(
          {
            actorUserId: null,
            action: 'INTERNAL_ROLE_EXPIRED',
            targetType: 'User',
            targetId: userId,
            metadata: {
              expiredRolesCount: expiredUpdate.count,
              demotedToCustomer: true,
            },
          },
          tx,
        );

        await this.auditService.logSecurityEvent(
          {
            userId,
            eventType: SecurityEventType.PRIVILEGE_REVOKED,
            severity: SecuritySeverity.MEDIUM,
            description:
              'Last active internal role expired; account reverted to CUSTOMER and active sessions revoked.',
            metadata: { expiredRolesCount: expiredUpdate.count },
          },
          tx,
        );

        demoted = true;
      }
    }

    return { expiredCount: expiredUpdate.count, demoted };
  }

  /**
   * Idempotent, concurrency-safe background cleanup of expired UserRole assignments.
   * Uses the same canonical lock order (app.users FOR UPDATE -> app.user_roles -> sessions/tokens)
   * as assignRole() and revokeRole() to prevent deadlocks and races.
   */
  async expireStaleRoles(): Promise<{
    processedUsers: number;
    expiredRoles: number;
    demotedUsers: number;
  }> {
    const now = new Date();
    const candidateRows = await this.prisma.$queryRaw<
      Array<{ user_id: string }>
    >`
      SELECT DISTINCT user_id
      FROM app.user_roles
      WHERE revoked_at IS NULL
        AND expires_at IS NOT NULL
        AND expires_at <= ${now}
      ORDER BY user_id
    `;

    let expiredRoles = 0;
    let demotedUsers = 0;

    for (const row of candidateRows) {
      const outcome = await this.prisma.$transaction(async (tx) => {
        const lockRows = await tx.$queryRaw<Array<{ locked: boolean }>>`
          SELECT pg_try_advisory_xact_lock(hashtext(${row.user_id})) AS locked
        `;
        if (!lockRows[0]?.locked) {
          return { expiredCount: 0, demoted: false };
        }

        const userRows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id
          FROM app.users
          WHERE id = ${row.user_id}::uuid
          FOR UPDATE
        `;
        if (!userRows[0]) {
          return { expiredCount: 0, demoted: false };
        }

        return this.finalizeExpiredRolesInTx(tx, row.user_id, new Date());
      });

      expiredRoles += outcome.expiredCount;
      if (outcome.demoted) {
        demotedUsers += 1;
      }
    }

    return {
      processedUsers: candidateRows.length,
      expiredRoles,
      demotedUsers,
    };
  }

  async assignRole(params: {
    actorUserId: string;
    targetUserId: string;
    dto: AssignRoleDto;
    meta: RequestMeta;
  }) {
    const actorAccess = await this.getEffectiveAccessForUser(
      params.actorUserId,
    );

    try {
      this.roleAssignmentPolicy.assertCanAssignRole({
        actorUserId: params.actorUserId,
        actorRoleCodes: actorAccess.roleCodes,
        targetUserId: params.targetUserId,
        targetRoleCode: params.dto.roleCode,
      });
    } catch (err) {
      await this.auditService.logSecurityEvent({
        userId: params.actorUserId,
        eventType: SecurityEventType.PRIVILEGE_ESCALATION_ATTEMPT,
        severity: SecuritySeverity.HIGH,
        description: `Blocked unauthorized attempt to assign role ${params.dto.roleCode} to user ${params.targetUserId}.`,
        ipAddress: params.meta.ipAddress ?? null,
      });
      throw err;
    }

    const now = new Date();
    const expiresAt = params.dto.expiresAt
      ? new Date(params.dto.expiresAt)
      : null;

    if (expiresAt && expiresAt <= now) {
      throw new BadRequestException('expiresAt must be in the future.');
    }

    return this.prisma.$transaction(async (tx) => {
      const userRows = await tx.$queryRaw<
        Array<{
          id: string;
          user_category: UserCategory;
          status: AccountStatus;
          deleted_at: Date | null;
        }>
      >`
        SELECT id, user_category, status, deleted_at
        FROM app.users
        WHERE id = ${params.targetUserId}::uuid
        FOR UPDATE
      `;

      const targetUser = userRows[0];
      if (
        !targetUser ||
        targetUser.deleted_at !== null ||
        targetUser.status === AccountStatus.DEACTIVATED
      ) {
        throw new NotFoundException('Target user account not found.');
      }

      if (targetUser.status !== AccountStatus.ACTIVE) {
        throw new BadRequestException(
          'Internal roles may only be assigned to active user accounts.',
        );
      }

      const role = await tx.role.findUnique({
        where: { code: params.dto.roleCode },
        select: { id: true, code: true, name: true },
      });
      if (!role) {
        throw new NotFoundException(`Role ${params.dto.roleCode} not found.`);
      }

      let branch: {
        id: string;
        code: string;
        name: string;
        isActive: boolean;
      } | null = null;
      if (params.dto.branchId) {
        branch = await tx.branch.findUnique({
          where: { id: params.dto.branchId },
          select: { id: true, code: true, name: true, isActive: true },
        });
        if (!branch) {
          throw new NotFoundException('Branch not found.');
        }
        if (!branch.isActive) {
          throw new BadRequestException(
            'Cannot assign role to an inactive branch.',
          );
        }
      }

      // Finalize any expired assignments first so reassigning an expired role+branch succeeds cleanly.
      await tx.userRole.updateMany({
        where: {
          userId: params.targetUserId,
          revokedAt: null,
          expiresAt: { lte: now },
        },
        data: {
          revokedAt: now,
          revokeReason: 'ROLE_EXPIRED',
        },
      });

      const duplicate = await tx.userRole.findFirst({
        where: {
          userId: params.targetUserId,
          roleId: role.id,
          branchId: params.dto.branchId ?? null,
          revokedAt: null,
        },
        select: { id: true },
      });

      if (duplicate) {
        throw new ConflictException(
          'User already holds this active role assignment for the specified branch.',
        );
      }

      const created = await tx.userRole.create({
        data: {
          userId: params.targetUserId,
          roleId: role.id,
          branchId: params.dto.branchId ?? null,
          assignedById: params.actorUserId,
          assignedAt: now,
          expiresAt,
        },
        select: {
          id: true,
          userId: true,
          assignedAt: true,
          expiresAt: true,
          role: { select: { code: true, name: true } },
          branch: { select: { id: true, code: true, name: true } },
        },
      });

      if (targetUser.user_category !== UserCategory.INTERNAL) {
        await tx.user.update({
          where: { id: params.targetUserId },
          data: { userCategory: UserCategory.INTERNAL },
        });
      }

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: 'ROLE_ASSIGNED',
          targetType: 'UserRole',
          targetId: created.id,
          metadata: {
            targetUserId: params.targetUserId,
            roleCode: role.code,
            branchCode: branch?.code ?? null,
            expiresAt: expiresAt?.toISOString() ?? null,
          },
          ipAddress: params.meta.ipAddress ?? null,
          userAgent: params.meta.userAgent ?? null,
        },
        tx,
      );

      return created;
    });
  }

  async revokeRole(params: {
    actorUserId: string;
    targetUserId: string;
    userRoleId: string;
    dto: RevokeRoleDto;
    meta: RequestMeta;
  }) {
    const actorAccess = await this.getEffectiveAccessForUser(
      params.actorUserId,
    );
    const now = new Date();

    const txResult = await this.prisma.$transaction(
      async (
        tx,
      ): Promise<
        | { kind: 'OK'; message: string; demotedToCustomer: boolean }
        | { kind: 'FORBIDDEN'; roleCode: string; message: string }
      > => {
        const userRows = await tx.$queryRaw<
          Array<{ id: string; user_category: UserCategory }>
        >`
          SELECT id, user_category
          FROM app.users
          WHERE id = ${params.targetUserId}::uuid
          FOR UPDATE
        `;

        const targetUser = userRows[0];
        if (!targetUser) {
          throw new NotFoundException('Target user account not found.');
        }

        const assignment = await tx.userRole.findFirst({
          where: {
            id: params.userRoleId,
            userId: params.targetUserId,
            revokedAt: null,
          },
          select: {
            id: true,
            roleId: true,
            role: { select: { code: true } },
          },
        });

        if (!assignment) {
          throw new NotFoundException('Active role assignment not found.');
        }

        try {
          this.roleAssignmentPolicy.assertCanRevokeRole({
            actorUserId: params.actorUserId,
            actorRoleCodes: actorAccess.roleCodes,
            targetUserId: params.targetUserId,
            targetRoleCode: assignment.role.code,
          });
        } catch (err) {
          const message =
            err instanceof Error
              ? err.message
              : 'Insufficient privileges to revoke role.';
          return {
            kind: 'FORBIDDEN',
            roleCode: assignment.role.code,
            message,
          };
        }

        if (assignment.role.code === 'SUPER_ADMIN') {
          const otherActiveSuperAdmins = await tx.userRole.count({
            where: {
              id: { not: assignment.id },
              revokedAt: null,
              OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
              role: { code: 'SUPER_ADMIN' },
              user: {
                deletedAt: null,
                status: AccountStatus.ACTIVE,
              },
            },
          });

          if (otherActiveSuperAdmins === 0) {
            throw new ForbiddenException(
              'Cannot revoke the last active SUPER_ADMIN role in the system.',
            );
          }
        }

        const reason = params.dto.reason?.trim() || 'ADMIN_REVOKED';
        await tx.userRole.update({
          where: { id: assignment.id },
          data: {
            revokedAt: now,
            revokedById: params.actorUserId,
            revokeReason: reason,
          },
        });

        // Also finalize any expired assignments for the user before checking remaining active count.
        await tx.userRole.updateMany({
          where: {
            userId: params.targetUserId,
            revokedAt: null,
            expiresAt: { lte: now },
          },
          data: {
            revokedAt: now,
            revokeReason: 'ROLE_EXPIRED',
          },
        });

        const remainingActive = await tx.userRole.count({
          where: {
            userId: params.targetUserId,
            revokedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
        });

        let demotedToCustomer = false;
        if (remainingActive === 0) {
          if (targetUser.user_category !== UserCategory.CUSTOMER) {
            await tx.user.update({
              where: { id: params.targetUserId },
              data: { userCategory: UserCategory.CUSTOMER },
            });
          }

          await tx.userSession.updateMany({
            where: { userId: params.targetUserId, revokedAt: null },
            data: {
              revokedAt: now,
              revokeReason: 'INTERNAL_ROLE_REVOKED',
            },
          });

          await tx.refreshToken.updateMany({
            where: {
              userId: params.targetUserId,
              status: RefreshTokenStatus.ACTIVE,
            },
            data: {
              status: RefreshTokenStatus.REVOKED,
              revokedAt: now,
              revokeReason: 'INTERNAL_ROLE_REVOKED',
            },
          });

          await this.auditService.logSecurityEvent(
            {
              userId: params.targetUserId,
              eventType: SecurityEventType.PRIVILEGE_REVOKED,
              severity: SecuritySeverity.MEDIUM,
              description:
                'Last internal role revoked; account reverted to CUSTOMER and all active sessions revoked.',
              metadata: {
                revokedByUserId: params.actorUserId,
                roleCode: assignment.role.code,
              },
              ipAddress: params.meta.ipAddress ?? null,
            },
            tx,
          );

          demotedToCustomer = true;
        }

        await this.auditService.logAction(
          {
            actorUserId: params.actorUserId,
            action: 'ROLE_REVOKED',
            targetType: 'UserRole',
            targetId: assignment.id,
            metadata: {
              targetUserId: params.targetUserId,
              roleCode: assignment.role.code,
              reason,
              demotedToCustomer,
            },
            ipAddress: params.meta.ipAddress ?? null,
            userAgent: params.meta.userAgent ?? null,
          },
          tx,
        );

        return {
          kind: 'OK',
          message: 'Role assignment revoked.',
          demotedToCustomer,
        };
      },
    );

    if (txResult.kind === 'FORBIDDEN') {
      await this.auditService.logSecurityEvent({
        userId: params.actorUserId,
        eventType: SecurityEventType.PRIVILEGE_ESCALATION_ATTEMPT,
        severity: SecuritySeverity.HIGH,
        description: `Blocked unauthorized attempt to revoke role ${txResult.roleCode} from user ${params.targetUserId}.`,
        ipAddress: params.meta.ipAddress ?? null,
      });
      throw new ForbiddenException(txResult.message);
    }

    return {
      message: txResult.message,
      demotedToCustomer: txResult.demotedToCustomer,
    };
  }
}
