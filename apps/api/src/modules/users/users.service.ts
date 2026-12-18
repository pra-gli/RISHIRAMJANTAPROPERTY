import {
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
} from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import type { RequestMeta } from '../auth/auth.service.js';
import type {
  AdminUpdateUserStatusDto,
  QueryUsersDto,
} from './dto/admin-users.dto.js';
import type {
  UpdateAccountModeDto,
  UpdateProfileDto,
} from './dto/profile.dto.js';

@Injectable()
export class UsersService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  async getOwnProfile(userId: string) {
    const now = new Date();
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        phoneE164: true,
        userCategory: true,
        status: true,
        emailVerifiedAt: true,
        phoneVerifiedAt: true,
        lastLoginAt: true,
        createdAt: true,
        profile: {
          select: {
            fullName: true,
            fullNameNepali: true,
            activeMode: true,
            avatarUrl: true,
            preferredLanguage: true,
            province: true,
            district: true,
            municipality: true,
            wardNumber: true,
            localityStreet: true,
            updatedAt: true,
          },
        },
        userRoles: {
          where: {
            revokedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
          select: {
            id: true,
            assignedAt: true,
            expiresAt: true,
            role: { select: { code: true, name: true } },
            branch: { select: { id: true, code: true, name: true } },
          },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('User account not found.');
    }

    return user;
  }

  async updateOwnProfile(
    userId: string,
    dto: UpdateProfileDto,
    meta: RequestMeta,
  ) {
    const updated = await this.prisma.$transaction(async (tx) => {
      const profile = await tx.userProfile.update({
        where: { userId },
        data: {
          ...(dto.fullName !== undefined
            ? { fullName: dto.fullName.trim() }
            : {}),
          ...(dto.fullNameNepali !== undefined
            ? { fullNameNepali: dto.fullNameNepali.trim() }
            : {}),
          ...(dto.preferredLanguage !== undefined
            ? { preferredLanguage: dto.preferredLanguage.trim() }
            : {}),
          ...(dto.avatarUrl !== undefined ? { avatarUrl: dto.avatarUrl } : {}),
          ...(dto.province !== undefined
            ? { province: dto.province.trim() }
            : {}),
          ...(dto.district !== undefined
            ? { district: dto.district.trim() }
            : {}),
          ...(dto.municipality !== undefined
            ? { municipality: dto.municipality.trim() }
            : {}),
          ...(dto.wardNumber !== undefined
            ? { wardNumber: dto.wardNumber }
            : {}),
          ...(dto.localityStreet !== undefined
            ? { localityStreet: dto.localityStreet.trim() }
            : {}),
        },
        select: {
          fullName: true,
          fullNameNepali: true,
          activeMode: true,
          avatarUrl: true,
          preferredLanguage: true,
          province: true,
          district: true,
          municipality: true,
          wardNumber: true,
          localityStreet: true,
          updatedAt: true,
        },
      });

      await this.auditService.logAction(
        {
          actorUserId: userId,
          action: 'PROFILE_UPDATED',
          targetType: 'UserProfile',
          targetId: userId,
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
        },
        tx,
      );

      return profile;
    });

    return updated;
  }

  async updateAccountMode(
    userId: string,
    dto: UpdateAccountModeDto,
    meta: RequestMeta,
  ) {
    const updated = await this.prisma.$transaction(async (tx) => {
      const profile = await tx.userProfile.update({
        where: { userId },
        data: { activeMode: dto.activeMode },
        select: { activeMode: true, updatedAt: true },
      });

      await this.auditService.logAction(
        {
          actorUserId: userId,
          action: 'ACCOUNT_MODE_SWITCHED',
          targetType: 'UserProfile',
          targetId: userId,
          metadata: { activeMode: dto.activeMode },
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
        },
        tx,
      );

      return profile;
    });

    return updated;
  }

  async listUsersForAdmin(query: QueryUsersDto) {
    const search = query.search?.trim();
    const where: Prisma.UserWhereInput = {
      deletedAt: null,
      ...(query.status ? { status: query.status } : {}),
      ...(query.userCategory ? { userCategory: query.userCategory } : {}),
      ...(search
        ? {
            OR: [
              { email: { contains: search, mode: 'insensitive' } },
              { phoneE164: { contains: search } },
              {
                profile: {
                  fullName: { contains: search, mode: 'insensitive' },
                },
              },
            ],
          }
        : {}),
    };

    const skip = (query.page - 1) * query.limit;
    const [items, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
        select: {
          id: true,
          email: true,
          phoneE164: true,
          userCategory: true,
          status: true,
          emailVerifiedAt: true,
          phoneVerifiedAt: true,
          lastLoginAt: true,
          createdAt: true,
          profile: {
            select: {
              fullName: true,
              fullNameNepali: true,
              activeMode: true,
              province: true,
              district: true,
            },
          },
        },
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      items,
      meta: {
        total,
        page: query.page,
        limit: query.limit,
      },
    };
  }

  async getUserDetailsForAdmin(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: {
        id: true,
        email: true,
        phoneE164: true,
        userCategory: true,
        status: true,
        emailVerifiedAt: true,
        phoneVerifiedAt: true,
        failedLoginAttempts: true,
        lockedUntil: true,
        lastLoginAt: true,
        createdAt: true,
        updatedAt: true,
        profile: {
          select: {
            fullName: true,
            fullNameNepali: true,
            activeMode: true,
            avatarUrl: true,
            preferredLanguage: true,
            province: true,
            district: true,
            municipality: true,
            wardNumber: true,
            localityStreet: true,
          },
        },
        userRoles: {
          orderBy: { assignedAt: 'desc' },
          select: {
            id: true,
            assignedAt: true,
            expiresAt: true,
            revokedAt: true,
            revokeReason: true,
            role: { select: { code: true, name: true } },
            branch: { select: { id: true, code: true, name: true } },
          },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('User account not found.');
    }

    return user;
  }

  async updateUserStatusForAdmin(params: {
    actorUserId: string;
    targetUserId: string;
    dto: AdminUpdateUserStatusDto;
    meta: RequestMeta;
  }) {
    if (params.actorUserId === params.targetUserId) {
      throw new ForbiddenException(
        'Administrators cannot change their own account status.',
      );
    }

    const now = new Date();
    const shouldRevokeSessions =
      params.dto.status === AccountStatus.SUSPENDED ||
      params.dto.status === AccountStatus.DEACTIVATED;

    return this.prisma.$transaction(async (tx) => {
      const targetRows = await tx.$queryRaw<
        Array<{
          id: string;
          status: AccountStatus;
          deleted_at: Date | null;
        }>
      >`
        SELECT id, status, deleted_at
        FROM app.users
        WHERE id = ${params.targetUserId}::uuid
        FOR UPDATE
      `;

      const existing = targetRows[0];
      if (!existing || existing.deleted_at !== null) {
        throw new NotFoundException('Target user account not found.');
      }

      const [targetSuperAdminCount, actorSuperAdminCount] = await Promise.all([
        tx.userRole.count({
          where: {
            userId: params.targetUserId,
            revokedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            role: { code: 'SUPER_ADMIN' },
          },
        }),
        tx.userRole.count({
          where: {
            userId: params.actorUserId,
            revokedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            role: { code: 'SUPER_ADMIN' },
          },
        }),
      ]);

      if (targetSuperAdminCount > 0 && actorSuperAdminCount === 0) {
        throw new ForbiddenException(
          'Only SUPER_ADMIN may modify a SUPER_ADMIN account.',
        );
      }

      const updated = await tx.user.update({
        where: { id: params.targetUserId },
        data: {
          status: params.dto.status,
          ...(params.dto.status === AccountStatus.ACTIVE
            ? { failedLoginAttempts: 0, lockedUntil: null }
            : {}),
        },
        select: {
          id: true,
          status: true,
          userCategory: true,
          updatedAt: true,
        },
      });

      if (shouldRevokeSessions) {
        await tx.userSession.updateMany({
          where: { userId: params.targetUserId, revokedAt: null },
          data: {
            revokedAt: now,
            revokeReason: `ADMIN_STATUS_${params.dto.status}`,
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
            revokeReason: `ADMIN_STATUS_${params.dto.status}`,
          },
        });

        await this.auditService.logSecurityEvent(
          {
            userId: params.targetUserId,
            eventType: SecurityEventType.ACCOUNT_SUSPENDED,
            severity: SecuritySeverity.HIGH,
            description: `Account status changed to ${params.dto.status} by admin ${params.actorUserId}.`,
            metadata: { reason: params.dto.reason },
            ipAddress: params.meta.ipAddress ?? null,
          },
          tx,
        );
      }

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: 'USER_STATUS_CHANGED',
          targetType: 'User',
          targetId: params.targetUserId,
          metadata: {
            previousStatus: existing.status,
            newStatus: params.dto.status,
            reason: params.dto.reason,
          },
          ipAddress: params.meta.ipAddress ?? null,
          userAgent: params.meta.userAgent ?? null,
        },
        tx,
      );

      return updated;
    });
  }
}
