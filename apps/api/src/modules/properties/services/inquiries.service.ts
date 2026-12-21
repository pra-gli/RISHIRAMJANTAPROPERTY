import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { InquiryStatus } from '../../../generated/prisma/enums.js';
import { AuditService } from '../../audit/audit.service.js';
import type { RequestMeta } from '../../auth/auth.service.js';
import { AuthorizationService } from '../../authorization/authorization.service.js';
import {
  CLOSED_INQUIRY_STATUS_SET,
  InquiryAssignmentMapper,
  OPEN_INQUIRY_STATUSES,
  OPEN_INQUIRY_STATUS_SET,
  type CreateInquiryDto,
  type CustomerInquiryResponseDto,
  type InternalInquiryResponseDto,
  type ListAdminInquiriesQueryDto,
  type ListMyInquiriesQueryDto,
  type UpdateInquiryStatusDto,
} from '../dto/inquiry-assignment.dto.js';
import { PropertyAccessPolicy } from '../policies/property-access.policy.js';
import {
  assertUuid,
  normalizeOptionalText,
  normalizeRequiredText,
} from '../policies/property-readiness.helper.js';
import { PublicVisibilityPolicy } from '../policies/public-visibility.policy.js';

const INQUIRY_INCLUDE = {
  property: {
    select: {
      propertyCode: true,
      slug: true,
      title: true,
      purpose: true,
    },
  },
  brokerAssignments: {
    where: { isActive: true },
    orderBy: { assignedAt: 'desc' },
    take: 1,
  },
} as const;

function generateInquiryCode(): string {
  const now = new Date();
  const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const suffix = randomBytes(4).toString('hex').toUpperCase();
  return `RRJP-INQ-${ym}-${suffix}`;
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'P2002'
  );
}

@Injectable()
export class InquiriesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthorizationService)
    private readonly authorizationService: AuthorizationService,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Inject(PropertyAccessPolicy)
    private readonly accessPolicy: PropertyAccessPolicy,
    @Inject(PublicVisibilityPolicy)
    private readonly publicVisibilityPolicy: PublicVisibilityPolicy,
  ) {}

  async createCustomerInquiry(
    actorUserId: string,
    dto: CreateInquiryDto,
    requestMeta?: RequestMeta,
  ): Promise<CustomerInquiryResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(dto.propertyId, 'propertyId');

    const message = normalizeRequiredText(dto.message, 'message', 2000);
    const preferredContactWindow = normalizeOptionalText(
      dto.preferredContactWindow,
      'preferredContactWindow',
      80,
    );
    const preferredVisitDate = dto.preferredVisitDate
      ? new Date(dto.preferredVisitDate)
      : null;

    const created = await this.prisma.$transaction(async (tx) => {
      const actor = await tx.user.findUnique({
        where: { id: actorUserId },
        select: {
          id: true,
          userCategory: true,
          status: true,
          deletedAt: true,
        },
      });
      this.accessPolicy.assertActiveCustomerActor(actor);

      // Parent-first row lock on app.properties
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
          ownerUserId: true,
          branchId: true,
          publicationStatus: true,
          transactionStatus: true,
          deletedAt: true,
        },
      });

      if (!property || property.deletedAt !== null) {
        throw new NotFoundException('Property not found.');
      }

      if (!this.publicVisibilityPolicy.isActiveMarketplaceEligible(property)) {
        throw new ConflictException(
          'Property is not currently eligible to receive inquiries.',
        );
      }

      if (property.ownerUserId === actorUserId) {
        throw new ForbiddenException(
          'Property owners cannot submit inquiries for their own properties.',
        );
      }

      const existingOpen = await tx.propertyInquiry.findFirst({
        where: {
          propertyId: property.id,
          buyerUserId: actorUserId,
          status: { in: [...OPEN_INQUIRY_STATUSES] },
        },
        select: { id: true },
      });

      if (existingOpen) {
        throw new ConflictException(
          'You already have an open inquiry for this property.',
        );
      }

      let inquiry;
      try {
        inquiry = await tx.propertyInquiry.create({
          data: {
            inquiryCode: generateInquiryCode(),
            propertyId: property.id,
            buyerUserId: actorUserId,
            branchId: property.branchId,
            status: InquiryStatus.NEW,
            message,
            preferredVisitDate,
            preferredContactWindow,
          },
          include: INQUIRY_INCLUDE,
        });
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ConflictException(
            'You already have an open inquiry for this property.',
          );
        }
        throw error;
      }

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'INQUIRY_CREATED',
          targetType: 'PROPERTY_INQUIRY',
          targetId: inquiry.id,
          metadata: {
            inquiryCode: inquiry.inquiryCode,
            propertyId: property.id,
            propertyCode: property.propertyCode,
            branchId: property.branchId,
          },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return inquiry;
    });

    return InquiryAssignmentMapper.toCustomerDto(created);
  }

  async listCustomerInquiries(
    actorUserId: string,
    query: ListMyInquiriesQueryDto,
  ): Promise<{ items: readonly CustomerInquiryResponseDto[] }> {
    assertUuid(actorUserId, 'actorUserId');

    const actor = await this.prisma.user.findUnique({
      where: { id: actorUserId },
      select: {
        id: true,
        userCategory: true,
        status: true,
        deletedAt: true,
      },
    });
    this.accessPolicy.assertActiveCustomerActor(actor);

    const limit = query.limit ?? 20;
    const rows = await this.prisma.propertyInquiry.findMany({
      where: {
        buyerUserId: actorUserId,
        ...(query.status !== undefined ? { status: query.status } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      include: INQUIRY_INCLUDE,
    });

    return {
      items: rows.map((r) => InquiryAssignmentMapper.toCustomerDto(r)),
    };
  }

  async getCustomerInquiry(
    actorUserId: string,
    inquiryId: string,
  ): Promise<CustomerInquiryResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(inquiryId, 'inquiryId');

    const actor = await this.prisma.user.findUnique({
      where: { id: actorUserId },
      select: {
        id: true,
        userCategory: true,
        status: true,
        deletedAt: true,
      },
    });
    this.accessPolicy.assertActiveCustomerActor(actor);

    const record = await this.prisma.propertyInquiry.findUnique({
      where: { id: inquiryId },
      include: INQUIRY_INCLUDE,
    });

    if (!record || record.buyerUserId !== actorUserId) {
      throw new NotFoundException('Inquiry not found.');
    }

    return InquiryAssignmentMapper.toCustomerDto(record);
  }

  async listInternalInquiries(
    actorUserId: string,
    query: ListAdminInquiriesQueryDto,
  ): Promise<{ items: readonly InternalInquiryResponseDto[] }> {
    assertUuid(actorUserId, 'actorUserId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const authorizedBranchIds = this.resolveAuthorizedBranches(
      access,
      'inquiry:read:internal',
      query.branchId,
    );

    const where: Prisma.PropertyInquiryWhereInput = {
      ...(authorizedBranchIds !== null
        ? { branchId: { in: authorizedBranchIds } }
        : query.branchId
          ? { branchId: query.branchId }
          : {}),
      ...(query.propertyId !== undefined
        ? { propertyId: query.propertyId }
        : {}),
      ...(query.status !== undefined ? { status: query.status } : {}),
    };

    const rows = await this.prisma.propertyInquiry.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit ?? 20,
      include: INQUIRY_INCLUDE,
    });

    return {
      items: rows.map((r) => InquiryAssignmentMapper.toInternalDto(r)),
    };
  }

  async getInternalInquiry(
    actorUserId: string,
    inquiryId: string,
  ): Promise<InternalInquiryResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(inquiryId, 'inquiryId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const record = await this.prisma.propertyInquiry.findUnique({
      where: { id: inquiryId },
      include: INQUIRY_INCLUDE,
    });

    if (!record) {
      throw new NotFoundException('Inquiry not found.');
    }

    const branch = await this.prisma.branch.findUnique({
      where: { id: record.branchId },
      select: { id: true, isActive: true },
    });

    this.accessPolicy.assertInternalBranchPermission(
      access,
      'inquiry:read:internal',
      record.branchId,
      branch,
    );

    return InquiryAssignmentMapper.toInternalDto(record);
  }

  async updateInquiryStatus(
    actorUserId: string,
    inquiryId: string,
    dto: UpdateInquiryStatusDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalInquiryResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(inquiryId, 'inquiryId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id"
        FROM "app"."property_inquiries"
        WHERE "id" = ${inquiryId}::uuid
        FOR UPDATE
      `;

      const record = await tx.propertyInquiry.findUnique({
        where: { id: inquiryId },
        select: {
          id: true,
          inquiryCode: true,
          propertyId: true,
          branchId: true,
          status: true,
          internalNote: true,
        },
      });

      if (!record) {
        throw new NotFoundException('Inquiry not found.');
      }

      const branch = await tx.branch.findUnique({
        where: { id: record.branchId },
        select: { id: true, isActive: true },
      });

      this.accessPolicy.assertInternalBranchPermission(
        access,
        'inquiry:manage',
        record.branchId,
        branch,
      );

      const isClosing = CLOSED_INQUIRY_STATUS_SET.has(dto.status);
      const isOpening = OPEN_INQUIRY_STATUS_SET.has(dto.status);
      const closedReason = normalizeOptionalText(
        dto.closedReason,
        'closedReason',
        500,
      );
      const internalNote =
        dto.internalNote !== undefined
          ? normalizeOptionalText(dto.internalNote, 'internalNote', 2000)
          : record.internalNote;

      if (isClosing && !closedReason) {
        throw new BadRequestException(
          'closedReason is required when closing an inquiry.',
        );
      }
      if (isOpening && closedReason) {
        throw new BadRequestException(
          'closedReason must not be provided for an open inquiry status.',
        );
      }

      const now = new Date();
      let saved;
      try {
        saved = await tx.propertyInquiry.update({
          where: { id: record.id },
          data: {
            status: dto.status,
            internalNote,
            closedAt: isClosing ? now : null,
            closedByUserId: isClosing ? actorUserId : null,
            closedReason: isClosing ? closedReason : null,
          },
          include: INQUIRY_INCLUDE,
        });
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ConflictException(
            'Cannot reopen inquiry while another open inquiry exists for this buyer and property.',
          );
        }
        throw error;
      }

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'INQUIRY_STATUS_UPDATED',
          targetType: 'PROPERTY_INQUIRY',
          targetId: saved.id,
          metadata: {
            inquiryCode: saved.inquiryCode,
            propertyId: saved.propertyId,
            branchId: saved.branchId,
            fromStatus: record.status,
            toStatus: saved.status,
          },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return saved;
    });

    return InquiryAssignmentMapper.toInternalDto(updated);
  }

  private resolveAuthorizedBranches(
    access: Awaited<
      ReturnType<AuthorizationService['getBranchScopedAssignments']>
    >,
    permissionCode: string,
    requestedBranchId?: string,
  ): string[] | null {
    const hasGlobal = access.assignments.some(
      (a) => a.isGlobal && a.permissionCodes.has(permissionCode),
    );
    if (hasGlobal) {
      return null;
    }

    const activeBranchIds = access.assignments
      .filter(
        (a) =>
          !a.isGlobal &&
          a.branchIsActive &&
          a.branchId !== null &&
          a.permissionCodes.has(permissionCode),
      )
      .map((a) => a.branchId as string);

    if (activeBranchIds.length === 0) {
      throw new ForbiddenException(
        `Insufficient branch-scoped permission (${permissionCode}).`,
      );
    }

    if (requestedBranchId) {
      if (!activeBranchIds.includes(requestedBranchId)) {
        throw new ForbiddenException(
          `Insufficient branch-scoped permission (${permissionCode}) for target branch.`,
        );
      }
      return [requestedBranchId];
    }

    return [...new Set(activeBranchIds)];
  }
}
