import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  AccountStatus,
  AssignmentScope,
  UserCategory,
} from '../../../generated/prisma/enums.js';
import { AuditService } from '../../audit/audit.service.js';
import type { RequestMeta } from '../../auth/auth.service.js';
import { AuthorizationService } from '../../authorization/authorization.service.js';
import {
  InquiryAssignmentMapper,
  type AssignBrokerDto,
  type BrokerAssignmentResponseDto,
  type ListBrokerAssignmentsQueryDto,
  type ReassignBrokerDto,
} from '../dto/inquiry-assignment.dto.js';
import { PropertyAccessPolicy } from '../policies/property-access.policy.js';
import {
  assertUuid,
  normalizeOptionalText,
  normalizeRequiredText,
} from '../policies/property-readiness.helper.js';

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'P2002'
  );
}

@Injectable()
export class BrokerAssignmentsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthorizationService)
    private readonly authorizationService: AuthorizationService,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Inject(PropertyAccessPolicy)
    private readonly accessPolicy: PropertyAccessPolicy,
  ) {}

  async assignBroker(
    actorUserId: string,
    dto: AssignBrokerDto,
    requestMeta?: RequestMeta,
  ): Promise<BrokerAssignmentResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(dto.propertyId, 'propertyId');
    assertUuid(dto.assignedToUserId, 'assignedToUserId');
    if (dto.inquiryId !== undefined) {
      assertUuid(dto.inquiryId, 'inquiryId');
    }

    if (dto.scope === AssignmentScope.INQUIRY_HANDLING && !dto.inquiryId) {
      throw new BadRequestException(
        'inquiryId is required when scope is INQUIRY_HANDLING.',
      );
    }
    if (dto.scope !== AssignmentScope.INQUIRY_HANDLING && dto.inquiryId) {
      throw new BadRequestException(
        'inquiryId must be omitted unless scope is INQUIRY_HANDLING.',
      );
    }

    const assignmentNote = normalizeOptionalText(
      dto.assignmentNote,
      'assignmentNote',
      500,
    );

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const created = await this.prisma.$transaction(async (tx) => {
      // Parent-first lock on app.properties
      await tx.$queryRaw`
        SELECT "id"
        FROM "app"."properties"
        WHERE "id" = ${dto.propertyId}::uuid
        FOR UPDATE
      `;

      const property = await tx.property.findUnique({
        where: { id: dto.propertyId },
        select: {
          id: true,
          propertyCode: true,
          branchId: true,
          deletedAt: true,
        },
      });

      if (!property || property.deletedAt !== null) {
        throw new NotFoundException('Property not found.');
      }

      const branch = await tx.branch.findUnique({
        where: { id: property.branchId },
        select: { id: true, isActive: true },
      });

      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:assign_broker',
        property.branchId,
        branch,
      );

      if (dto.inquiryId) {
        await tx.$queryRaw`
          SELECT "id"
          FROM "app"."property_inquiries"
          WHERE "id" = ${dto.inquiryId}::uuid
          FOR UPDATE
        `;
        const inquiry = await tx.propertyInquiry.findUnique({
          where: { id: dto.inquiryId },
          select: { id: true, propertyId: true, branchId: true },
        });
        if (!inquiry || inquiry.propertyId !== property.id) {
          throw new NotFoundException(
            'Inquiry not found for the specified property.',
          );
        }
      }

      await this.assertEligibleTargetBroker(
        tx,
        dto.assignedToUserId,
        property.branchId,
      );

      let saved;
      try {
        saved = await tx.brokerAssignment.create({
          data: {
            propertyId: property.id,
            inquiryId: dto.inquiryId ?? null,
            branchId: property.branchId,
            assignedToUserId: dto.assignedToUserId,
            assignedByUserId: actorUserId,
            scope: dto.scope,
            isActive: true,
            assignmentNote,
          },
        });
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ConflictException(
            'An active broker assignment already exists for this scope.',
          );
        }
        throw error;
      }

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'BROKER_ASSIGNED',
          targetType: 'BROKER_ASSIGNMENT',
          targetId: saved.id,
          metadata: {
            propertyId: property.id,
            inquiryId: saved.inquiryId,
            branchId: property.branchId,
            assignedToUserId: saved.assignedToUserId,
            scope: saved.scope,
          },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return saved;
    });

    return InquiryAssignmentMapper.toAssignmentDto(created);
  }

  async reassignBroker(
    actorUserId: string,
    assignmentId: string,
    dto: ReassignBrokerDto,
    requestMeta?: RequestMeta,
  ): Promise<BrokerAssignmentResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(assignmentId, 'assignmentId');
    assertUuid(dto.assignedToUserId, 'assignedToUserId');

    const unassignReason = normalizeRequiredText(
      dto.unassignReason,
      'unassignReason',
      255,
    );
    const assignmentNote = normalizeOptionalText(
      dto.assignmentNote,
      'assignmentNote',
      500,
    );

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const created = await this.prisma.$transaction(async (tx) => {
      const lookup = await tx.brokerAssignment.findUnique({
        where: { id: assignmentId },
        select: { id: true, propertyId: true },
      });
      if (!lookup) {
        throw new NotFoundException('Broker assignment not found.');
      }

      // Parent-first lock order: Property -> BrokerAssignment
      await tx.$queryRaw`
        SELECT "id"
        FROM "app"."properties"
        WHERE "id" = ${lookup.propertyId}::uuid
        FOR UPDATE
      `;
      await tx.$queryRaw`
        SELECT "id"
        FROM "app"."broker_assignments"
        WHERE "id" = ${assignmentId}::uuid
        FOR UPDATE
      `;

      const existing = await tx.brokerAssignment.findUnique({
        where: { id: assignmentId },
      });

      if (!existing) {
        throw new NotFoundException('Broker assignment not found.');
      }

      if (!existing.isActive) {
        throw new ConflictException(
          'Cannot reassign an already inactive historical assignment.',
        );
      }

      const branch = await tx.branch.findUnique({
        where: { id: existing.branchId },
        select: { id: true, isActive: true },
      });

      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:assign_broker',
        existing.branchId,
        branch,
      );

      if (existing.assignedToUserId === dto.assignedToUserId) {
        throw new ConflictException(
          'New assigned broker must differ from the currently assigned broker.',
        );
      }

      await this.assertEligibleTargetBroker(
        tx,
        dto.assignedToUserId,
        existing.branchId,
      );

      const now = new Date();
      await tx.brokerAssignment.update({
        where: { id: existing.id },
        data: {
          isActive: false,
          unassignedAt: now,
          unassignedByUserId: actorUserId,
          unassignReason,
        },
      });

      const replacement = await tx.brokerAssignment.create({
        data: {
          propertyId: existing.propertyId,
          inquiryId: existing.inquiryId,
          branchId: existing.branchId,
          assignedToUserId: dto.assignedToUserId,
          assignedByUserId: actorUserId,
          scope: existing.scope,
          isActive: true,
          assignmentNote,
        },
      });

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'BROKER_REASSIGNED',
          targetType: 'BROKER_ASSIGNMENT',
          targetId: replacement.id,
          metadata: {
            previousAssignmentId: existing.id,
            previousBrokerUserId: existing.assignedToUserId,
            newBrokerUserId: replacement.assignedToUserId,
            propertyId: existing.propertyId,
            inquiryId: existing.inquiryId,
            branchId: existing.branchId,
            scope: existing.scope,
            unassignReason,
          },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return replacement;
    });

    return InquiryAssignmentMapper.toAssignmentDto(created);
  }

  async listAssignments(
    actorUserId: string,
    query: ListBrokerAssignmentsQueryDto,
  ): Promise<{ items: readonly BrokerAssignmentResponseDto[] }> {
    assertUuid(actorUserId, 'actorUserId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const hasGlobal = access.assignments.some(
      (a) => a.isGlobal && a.permissionCodes.has('property:read:internal'),
    );

    const branchIds = access.assignments
      .filter(
        (a) =>
          !a.isGlobal &&
          a.branchIsActive &&
          a.branchId !== null &&
          a.permissionCodes.has('property:read:internal'),
      )
      .map((a) => a.branchId as string);

    if (!hasGlobal && branchIds.length === 0) {
      throw new ForbiddenException(
        'Insufficient branch-scoped permission (property:read:internal).',
      );
    }

    const where: Prisma.BrokerAssignmentWhereInput = {
      ...(!hasGlobal ? { branchId: { in: [...new Set(branchIds)] } } : {}),
      ...(query.propertyId !== undefined
        ? { propertyId: query.propertyId }
        : {}),
      ...(query.inquiryId !== undefined ? { inquiryId: query.inquiryId } : {}),
      ...(query.scope !== undefined ? { scope: query.scope } : {}),
      ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
    };

    const rows = await this.prisma.brokerAssignment.findMany({
      where,
      orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }],
      take: query.limit ?? 20,
    });

    return {
      items: rows.map((r) => InquiryAssignmentMapper.toAssignmentDto(r)),
    };
  }

  private async assertEligibleTargetBroker(
    tx: Prisma.TransactionClient,
    targetUserId: string,
    branchId: string,
  ): Promise<void> {
    const targetUser = await tx.user.findUnique({
      where: { id: targetUserId },
      select: {
        id: true,
        userCategory: true,
        status: true,
        deletedAt: true,
      },
    });

    if (
      !targetUser ||
      targetUser.deletedAt !== null ||
      targetUser.status !== AccountStatus.ACTIVE ||
      targetUser.userCategory !== UserCategory.INTERNAL
    ) {
      throw new BadRequestException(
        'Target broker must be an active internal user.',
      );
    }

    const brokerAccess =
      await this.authorizationService.getBranchScopedAssignments(targetUserId);
    const eligibleInBranch = brokerAccess.assignments.some(
      (a) =>
        (a.isGlobal || (a.branchId === branchId && a.branchIsActive)) &&
        (a.permissionCodes.has('property:read:internal') ||
          a.permissionCodes.has('inquiry:read:internal')),
    );

    if (!eligibleInBranch) {
      throw new BadRequestException(
        'Target broker does not hold an active internal role in the property branch.',
      );
    }
  }
}
