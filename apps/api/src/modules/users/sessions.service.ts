import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma/prisma.service.js';
import {
  RefreshTokenStatus,
  SecurityEventType,
  SecuritySeverity,
} from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import type { RequestMeta } from '../auth/auth.service.js';

@Injectable()
export class SessionsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  async listOwnSessions(userId: string, currentSessionId: string) {
    const sessions = await this.prisma.userSession.findMany({
      where: { userId },
      orderBy: { lastUsedAt: 'desc' },
      take: 50,
      select: {
        id: true,
        deviceLabel: true,
        userAgent: true,
        ipAddress: true,
        lastUsedAt: true,
        expiresAt: true,
        revokedAt: true,
        revokeReason: true,
        createdAt: true,
      },
    });

    return sessions.map((session) => ({
      ...session,
      isCurrent: session.id === currentSessionId,
    }));
  }

  async revokeOwnSession(userId: string, sessionId: string, meta: RequestMeta) {
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      // Scope strictly by both id AND userId to prevent IDOR across customers.
      const session = await tx.userSession.findFirst({
        where: {
          id: sessionId,
          userId,
          revokedAt: null,
        },
        select: { id: true },
      });

      if (!session) {
        throw new NotFoundException('Active session not found.');
      }

      await tx.userSession.update({
        where: { id: session.id },
        data: {
          revokedAt: now,
          revokeReason: 'USER_SESSION_REVOKED',
        },
      });

      await tx.refreshToken.updateMany({
        where: {
          sessionId: session.id,
          status: RefreshTokenStatus.ACTIVE,
        },
        data: {
          status: RefreshTokenStatus.REVOKED,
          revokedAt: now,
          revokeReason: 'USER_SESSION_REVOKED',
        },
      });

      await this.auditService.logSecurityEvent(
        {
          userId,
          eventType: SecurityEventType.SESSION_REVOKED,
          severity: SecuritySeverity.LOW,
          description: `User revoked session ${session.id}.`,
          ipAddress: meta.ipAddress ?? null,
        },
        tx,
      );

      await this.auditService.logAction(
        {
          actorUserId: userId,
          action: 'SESSION_REVOKED',
          targetType: 'UserSession',
          targetId: session.id,
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
        },
        tx,
      );
    });

    return { message: 'Session revoked successfully.' };
  }
}
