import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { PublicationStatus } from '../../../generated/prisma/enums.js';
import { AuthorizationService } from '../../authorization/authorization.service.js';
import type {
  ListReviewQueueQueryDto,
  PropertyHistoryQueryDto,
  PropertyReviewsQueryDto,
} from '../dto/property-review-history.dto.js';
import {
  INTERNAL_REVIEW_SELECT,
  INTERNAL_STATUS_HISTORY_SELECT,
  OWNER_REVIEW_SELECT,
  OWNER_STATUS_HISTORY_SELECT,
  PropertyReviewResponseMapper,
  PropertyStatusHistoryResponseMapper,
  type InternalPropertyReviewDto,
  type InternalPropertyStatusHistoryDto,
  type InternalReviewQueueItemDto,
  type OwnerPropertyReviewSummaryDto,
  type OwnerPropertyStatusHistoryDto,
} from '../dto/property-review-response.dto.js';
import { PropertyAccessPolicy } from '../policies/property-access.policy.js';
import { PropertyLifecyclePolicy } from '../policies/property-lifecycle.policy.js';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function assertUuid(value: string, fieldName: string): void {
  if (!UUID_REGEX.test(value)) {
    throw new BadRequestException(`${fieldName} must be a valid UUID.`);
  }
}

export interface PaginatedResult<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly limit: number;
  readonly total: number;
}

@Injectable()
export class PropertyReviewReadService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthorizationService)
    private readonly authorizationService: AuthorizationService,
    @Inject(PropertyAccessPolicy)
    private readonly accessPolicy: PropertyAccessPolicy,
    @Inject(PropertyLifecyclePolicy)
    private readonly lifecyclePolicy: PropertyLifecyclePolicy,
  ) {}

  async listOwnerPropertyReviews(
    actorUserId: string,
    propertyId: string,
    query: PropertyReviewsQueryDto,
  ): Promise<PaginatedResult<OwnerPropertyReviewSummaryDto>> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const [actor, property] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: actorUserId },
        select: {
          id: true,
          userCategory: true,
          status: true,
          deletedAt: true,
        },
      }),
      this.prisma.property.findUnique({
        where: { id: propertyId },
        select: {
          id: true,
          ownerUserId: true,
          branchId: true,
          publicationStatus: true,
          transactionStatus: true,
          deletedAt: true,
        },
      }),
    ]);

    this.accessPolicy.assertCanReadOwnPropertyReviews(
      actor,
      property,
      actorUserId,
    );

    const skip = (query.page - 1) * query.limit;
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.propertyReview.findMany({
        where: { propertyId: property.id },
        select: OWNER_REVIEW_SELECT,
        orderBy: [{ cycleNumber: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        skip,
        take: query.limit,
      }),
      this.prisma.propertyReview.count({
        where: { propertyId: property.id },
      }),
    ]);

    return {
      items: rows.map((row) =>
        PropertyReviewResponseMapper.toOwnerSummary(row),
      ),
      page: query.page,
      limit: query.limit,
      total,
    };
  }

  async listOwnerPropertyHistory(
    actorUserId: string,
    propertyId: string,
    query: PropertyHistoryQueryDto,
  ): Promise<PaginatedResult<OwnerPropertyStatusHistoryDto>> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const [actor, property] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: actorUserId },
        select: {
          id: true,
          userCategory: true,
          status: true,
          deletedAt: true,
        },
      }),
      this.prisma.property.findUnique({
        where: { id: propertyId },
        select: {
          id: true,
          ownerUserId: true,
          branchId: true,
          publicationStatus: true,
          transactionStatus: true,
          deletedAt: true,
        },
      }),
    ]);

    this.accessPolicy.assertCanReadOwnPropertyHistory(
      actor,
      property,
      actorUserId,
    );

    const skip = (query.page - 1) * query.limit;
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.propertyStatusHistory.findMany({
        where: { propertyId: property.id },
        select: OWNER_STATUS_HISTORY_SELECT,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip,
        take: query.limit,
      }),
      this.prisma.propertyStatusHistory.count({
        where: { propertyId: property.id },
      }),
    ]);

    return {
      items: rows.map((row) =>
        PropertyStatusHistoryResponseMapper.toOwner(row),
      ),
      page: query.page,
      limit: query.limit,
      total,
    };
  }

  async listInternalPropertyReviews(
    actorUserId: string,
    propertyId: string,
    query: PropertyReviewsQueryDto,
  ): Promise<PaginatedResult<InternalPropertyReviewDto>> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const property = await this.prisma.property.findUnique({
      where: { id: propertyId },
      select: {
        id: true,
        ownerUserId: true,
        branchId: true,
        publicationStatus: true,
        transactionStatus: true,
        deletedAt: true,
      },
    });

    const targetBranch = property
      ? await this.prisma.branch.findUnique({
          where: { id: property.branchId },
          select: { id: true, isActive: true },
        })
      : null;

    this.accessPolicy.assertCanReadInternalPropertyReviews(
      access,
      property,
      targetBranch,
    );

    const skip = (query.page - 1) * query.limit;
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.propertyReview.findMany({
        where: { propertyId: property.id },
        select: INTERNAL_REVIEW_SELECT,
        orderBy: [{ cycleNumber: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        skip,
        take: query.limit,
      }),
      this.prisma.propertyReview.count({
        where: { propertyId: property.id },
      }),
    ]);

    return {
      items: rows.map((row) => PropertyReviewResponseMapper.toInternal(row)),
      page: query.page,
      limit: query.limit,
      total,
    };
  }

  async listInternalPropertyHistory(
    actorUserId: string,
    propertyId: string,
    query: PropertyHistoryQueryDto,
  ): Promise<PaginatedResult<InternalPropertyStatusHistoryDto>> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const property = await this.prisma.property.findUnique({
      where: { id: propertyId },
      select: {
        id: true,
        ownerUserId: true,
        branchId: true,
        publicationStatus: true,
        transactionStatus: true,
        deletedAt: true,
      },
    });

    const targetBranch = property
      ? await this.prisma.branch.findUnique({
          where: { id: property.branchId },
          select: { id: true, isActive: true },
        })
      : null;

    this.accessPolicy.assertCanReadInternalPropertyHistory(
      access,
      property,
      targetBranch,
    );

    const skip = (query.page - 1) * query.limit;
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.propertyStatusHistory.findMany({
        where: { propertyId: property.id },
        select: INTERNAL_STATUS_HISTORY_SELECT,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip,
        take: query.limit,
      }),
      this.prisma.propertyStatusHistory.count({
        where: { propertyId: property.id },
      }),
    ]);

    return {
      items: rows.map((row) =>
        PropertyStatusHistoryResponseMapper.toInternal(row),
      ),
      page: query.page,
      limit: query.limit,
      total,
    };
  }

  async listInternalReviewQueue(
    actorUserId: string,
    query: ListReviewQueueQueryDto,
  ): Promise<PaginatedResult<InternalReviewQueueItemDto>> {
    assertUuid(actorUserId, 'actorUserId');
    if (query.branchId) {
      assertUuid(query.branchId, 'branchId');
    }

    const [access, requestedBranch] = await Promise.all([
      this.authorizationService.getBranchScopedAssignments(actorUserId),
      query.branchId
        ? this.prisma.branch.findUnique({
            where: { id: query.branchId },
            select: { id: true, isActive: true },
          })
        : Promise.resolve(null),
    ]);

    const scope = this.accessPolicy.resolveReadableQueueBranchScope({
      access,
      requestedBranchId: query.branchId,
      requestedBranch,
    });

    const where: Prisma.PropertyWhereInput = {
      deletedAt: null,
      publicationStatus: query.status
        ? query.status
        : {
            in: [PublicationStatus.SUBMITTED, PublicationStatus.UNDER_REVIEW],
          },
      ...(query.branchId
        ? { branchId: query.branchId }
        : scope.hasGlobalRead
          ? { branch: { isActive: true } }
          : { branchId: { in: scope.allowedBranchIds } }),
      ...(query.assignedToMe
        ? {
            reviews: {
              some: {
                decision: null,
                closedAt: null,
                assignedReviewerUserId: actorUserId,
              },
            },
          }
        : {}),
    };

    const skip = (query.page - 1) * query.limit;
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.property.findMany({
        where,
        select: {
          id: true,
          propertyCode: true,
          slug: true,
          title: true,
          branchId: true,
          ownerUserId: true,
          purpose: true,
          publicationStatus: true,
          transactionStatus: true,
          version: true,
          submittedAt: true,
          reviews: {
            where: { decision: null, closedAt: null },
            orderBy: [{ cycleNumber: 'desc' }],
            take: 1,
            select: {
              id: true,
              cycleNumber: true,
              assignedReviewerUserId: true,
              createdAt: true,
            },
          },
        },
        orderBy: [{ submittedAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        skip,
        take: query.limit,
      }),
      this.prisma.property.count({ where }),
    ]);

    // Exposes lifecycle policy integration readiness on review queue reads.
    void this.lifecyclePolicy;

    return {
      items: rows.map((row) => PropertyReviewResponseMapper.toQueueItem(row)),
      page: query.page,
      limit: query.limit,
      total,
    };
  }
}
