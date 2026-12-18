import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type {
  SecurityEventType,
  SecuritySeverity,
} from '../../generated/prisma/enums.js';
import type {
  QueryAuditLogsDto,
  QuerySecurityEventsDto,
} from './dto/query-audit.dto.js';

export interface AuditLogInput {
  actorUserId?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  metadata?: Prisma.InputJsonValue;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface SecurityEventInput {
  userId?: string | null;
  eventType: SecurityEventType;
  severity: SecuritySeverity;
  description: string;
  metadata?: Prisma.InputJsonValue;
  ipAddress?: string | null;
}

export interface LoginAttemptInput {
  userId?: string | null;
  identifier: string;
  success: boolean;
  failureReason?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

@Injectable()
export class AuditService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async logAction(
    input: AuditLogInput,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const client = tx ?? this.prisma;
    await client.auditLog.create({
      data: {
        actorUserId: input.actorUserId ?? null,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId ?? null,
        metadata: input.metadata,
        ipAddress: input.ipAddress ?? null,
        userAgent: input.userAgent ?? null,
      },
    });
  }

  async logSecurityEvent(
    input: SecurityEventInput,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const client = tx ?? this.prisma;
    await client.securityEvent.create({
      data: {
        userId: input.userId ?? null,
        eventType: input.eventType,
        severity: input.severity,
        description: input.description,
        metadata: input.metadata,
        ipAddress: input.ipAddress ?? null,
      },
    });
  }

  async logLoginAttempt(
    input: LoginAttemptInput,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const client = tx ?? this.prisma;
    await client.loginHistory.create({
      data: {
        userId: input.userId ?? null,
        identifier: input.identifier,
        success: input.success,
        failureReason: input.failureReason ?? null,
        ipAddress: input.ipAddress ?? null,
        userAgent: input.userAgent ?? null,
      },
    });
  }

  async queryAuditLogs(query: QueryAuditLogsDto) {
    const where: Prisma.AuditLogWhereInput = {
      ...(query.actorUserId ? { actorUserId: query.actorUserId } : {}),
      ...(query.action ? { action: query.action } : {}),
      ...(query.targetType ? { targetType: query.targetType } : {}),
      ...((query.from || query.to) && {
        createdAt: {
          ...(query.from ? { gte: new Date(query.from) } : {}),
          ...(query.to ? { lte: new Date(query.to) } : {}),
        },
      }),
    };

    const skip = (query.page - 1) * query.limit;
    const [items, total] = await this.prisma.$transaction([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.auditLog.count({ where }),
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

  async querySecurityEvents(query: QuerySecurityEventsDto) {
    const where: Prisma.SecurityEventWhereInput = {
      ...(query.severity ? { severity: query.severity } : {}),
      ...(query.eventType ? { eventType: query.eventType } : {}),
      ...(query.userId ? { userId: query.userId } : {}),
      ...((query.from || query.to) && {
        createdAt: {
          ...(query.from ? { gte: new Date(query.from) } : {}),
          ...(query.to ? { lte: new Date(query.to) } : {}),
        },
      }),
    };

    const skip = (query.page - 1) * query.limit;
    const [items, total] = await this.prisma.$transaction([
      this.prisma.securityEvent.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.securityEvent.count({ where }),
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
}
