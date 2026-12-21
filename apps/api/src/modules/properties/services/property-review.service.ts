import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  AccountStatus,
  PublicationStatus,
  ReviewDecision,
  SecurityEventType,
  SecuritySeverity,
  StatusHistoryActorType,
  TransactionStatus,
  UserCategory,
} from '../../../generated/prisma/enums.js';
import { AuditService } from '../../audit/audit.service.js';
import type { RequestMeta } from '../../auth/auth.service.js';
import { AuthorizationService } from '../../authorization/authorization.service.js';
import type {
  ApprovePropertyReviewDto,
  AssignPropertyReviewDto,
  ReviewDecisionWithOwnerMessageDto,
  StartPropertyReviewDto,
  UpdateReviewNotesDto,
} from '../dto/property-review-history.dto.js';
import {
  PropertyResponseMapper,
  type InternalPropertyDetailResponseDto,
} from '../dto/property-response.dto.js';
import {
  INTERNAL_REVIEW_SELECT,
  PropertyReviewResponseMapper,
  type InternalPropertyReviewDto,
} from '../dto/property-review-response.dto.js';
import {
  PropertyAccessPolicy,
  type PolicyBranchRecord,
} from '../policies/property-access.policy.js';
import { PropertyLifecyclePolicy } from '../policies/property-lifecycle.policy.js';
import {
  assertUuid,
  computeCompletenessFactsInLockedTx,
  lockPropertyForLifecycle,
  normalizeOptionalText,
  normalizeRequiredText,
} from '../policies/property-readiness.helper.js';
import { LandMeasurementService } from './land-measurement.service.js';
import { PROPERTY_DETAIL_INCLUDE } from './properties.service.js';

@Injectable()
export class PropertyReviewService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(LandMeasurementService)
    private readonly landMeasurementService: LandMeasurementService,
    @Inject(AuthorizationService)
    private readonly authorizationService: AuthorizationService,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Inject(PropertyAccessPolicy)
    private readonly accessPolicy: PropertyAccessPolicy,
    @Inject(PropertyLifecyclePolicy)
    private readonly lifecyclePolicy: PropertyLifecyclePolicy,
  ) {}

  async startReview(
    actorUserId: string,
    propertyId: string,
    dto: StartPropertyReviewDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const internalNotes = normalizeOptionalText(
      dto.internalNotes,
      'internalNotes',
      2000,
    );
    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    let securityViolation: {
      readonly userId: string;
      readonly description: string;
      readonly metadata: Prisma.InputJsonValue;
    } | null = null;

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const property = await lockPropertyForLifecycle(tx, propertyId);
        const branch = await this.fetchBranch(tx, property.branchId);

        await tx.$queryRaw`
          SELECT "id" FROM "app"."property_reviews"
          WHERE "property_id" = ${property.id}::uuid
          ORDER BY "cycle_number" ASC
          FOR UPDATE
        `;

        const existingReviews = await tx.propertyReview.findMany({
          where: { propertyId: property.id },
          orderBy: { cycleNumber: 'desc' },
          select: {
            id: true,
            cycleNumber: true,
            decision: true,
            closedAt: true,
          },
        });

        const hasOpenReview = existingReviews.some(
          (r) => r.decision === null && r.closedAt === null,
        );

        try {
          this.lifecyclePolicy.assertReviewTransitionEligibility({
            action: 'START_REVIEW',
            property,
            actorUserId,
            access,
            branch,
            hasOpenReview,
          });
        } catch (err) {
          if (err instanceof ForbiddenException) {
            securityViolation = {
              userId: actorUserId,
              description:
                'Unauthorized or self-review startReview attempt rejected.',
              metadata: {
                propertyId: property.id,
                branchId: property.branchId,
              },
            };
          }
          throw err;
        }

        if (property.version !== dto.expectedVersion) {
          throw new ConflictException(
            `Property version conflict: expected ${dto.expectedVersion}, found ${property.version}.`,
          );
        }

        const latestReview = existingReviews[0] ?? null;
        const nextCycle = (latestReview?.cycleNumber ?? 0) + 1;

        const createdReview = await tx.propertyReview.create({
          data: {
            propertyId: property.id,
            cycleNumber: nextCycle,
            previousReviewId: latestReview?.id ?? null,
            assignedReviewerUserId:
              dto.assignToSelf === false ? null : actorUserId,
            internalNotes,
          },
          select: { id: true, cycleNumber: true },
        });

        const saved = await tx.property.update({
          where: { id: property.id },
          data: {
            publicationStatus: PublicationStatus.UNDER_REVIEW,
            version: { increment: 1 },
          },
          include: PROPERTY_DETAIL_INCLUDE,
        });

        await tx.propertyStatusHistory.create({
          data: {
            propertyId: saved.id,
            actorType: StatusHistoryActorType.USER,
            changedByUserId: actorUserId,
            fromPublicationStatus: PublicationStatus.SUBMITTED,
            toPublicationStatus: PublicationStatus.UNDER_REVIEW,
            fromTransactionStatus: TransactionStatus.NONE,
            toTransactionStatus: TransactionStatus.NONE,
            reasonCode: 'REVIEW_STARTED',
            reasonDetail: `Started review cycle ${createdReview.cycleNumber}`,
            metadata: {
              branchId: saved.branchId,
              reviewId: createdReview.id,
              cycleNumber: createdReview.cycleNumber,
              version: saved.version,
            },
          },
        });

        await this.auditService.logAction(
          {
            actorUserId,
            action: 'PROPERTY_REVIEW_STARTED',
            targetType: 'PROPERTY_REVIEW',
            targetId: createdReview.id,
            metadata: {
              propertyId: saved.id,
              propertyCode: saved.propertyCode,
              branchId: saved.branchId,
              cycleNumber: createdReview.cycleNumber,
              version: saved.version,
            },
            ipAddress: requestMeta?.ipAddress ?? null,
            userAgent: requestMeta?.userAgent ?? null,
          },
          tx,
        );

        return saved;
      });

      return PropertyResponseMapper.toInternalDetail(updated);
    } catch (error) {
      await this.persistSecurityViolation(securityViolation, requestMeta);
      throw error;
    }
  }

  async assignReviewer(
    actorUserId: string,
    propertyId: string,
    dto: AssignPropertyReviewDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyReviewDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');
    assertUuid(dto.reviewerUserId, 'reviewerUserId');

    const note = normalizeOptionalText(dto.note, 'note', 500);
    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const updatedReview = await this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, propertyId);
      const branch = await this.fetchBranch(tx, property.branchId);

      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:review:assign',
        property.branchId,
        branch,
      );

      if (property.deletedAt !== null) {
        throw new ConflictException(
          'Soft-deleted property cannot be assigned for review.',
        );
      }

      if (property.publicationStatus !== PublicationStatus.UNDER_REVIEW) {
        throw new ConflictException(
          'Reviewer assignment requires property to be UNDER_REVIEW.',
        );
      }

      if (property.version !== dto.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${dto.expectedVersion}, found ${property.version}.`,
        );
      }

      if (dto.reviewerUserId === property.ownerUserId) {
        throw new ForbiddenException(
          'Property owner cannot be assigned as reviewer.',
        );
      }

      const [assignee, assigneeAccess] = await Promise.all([
        tx.user.findUnique({
          where: { id: dto.reviewerUserId },
          select: {
            id: true,
            userCategory: true,
            status: true,
            deletedAt: true,
          },
        }),
        this.authorizationService.getBranchScopedAssignments(
          dto.reviewerUserId,
        ),
      ]);

      if (
        !assignee ||
        assignee.deletedAt !== null ||
        assignee.status !== AccountStatus.ACTIVE ||
        assignee.userCategory !== UserCategory.INTERNAL
      ) {
        throw new BadRequestException(
          'Assigned reviewer must be an active INTERNAL user.',
        );
      }

      this.accessPolicy.assertInternalBranchPermission(
        assigneeAccess,
        'property:read:internal',
        property.branchId,
        branch,
      );

      await tx.$queryRaw`
        SELECT "id" FROM "app"."property_reviews"
        WHERE "property_id" = ${property.id}::uuid
        ORDER BY "cycle_number" ASC
        FOR UPDATE
      `;

      const openReview = await tx.propertyReview.findFirst({
        where: {
          propertyId: property.id,
          decision: null,
          closedAt: null,
        },
        select: { id: true, cycleNumber: true },
      });

      if (!openReview) {
        throw new ConflictException('No open review found to assign.');
      }

      const savedReview = await tx.propertyReview.update({
        where: { id: openReview.id },
        data: { assignedReviewerUserId: dto.reviewerUserId },
        select: INTERNAL_REVIEW_SELECT,
      });

      const updatedProperty = await tx.property.update({
        where: { id: property.id },
        data: { version: { increment: 1 } },
        select: { version: true },
      });

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'PROPERTY_REVIEW_ASSIGNED',
          targetType: 'PROPERTY_REVIEW',
          targetId: savedReview.id,
          metadata: {
            propertyId: property.id,
            propertyCode: property.propertyCode,
            branchId: property.branchId,
            cycleNumber: savedReview.cycleNumber,
            assignedReviewerUserId: dto.reviewerUserId,
            hasNote: note !== null,
            version: updatedProperty.version,
          },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return savedReview;
    });

    return PropertyReviewResponseMapper.toInternal(updatedReview);
  }

  async updateInternalNotes(
    actorUserId: string,
    propertyId: string,
    dto: UpdateReviewNotesDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyReviewDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const internalNotes = normalizeOptionalText(
      dto.internalNotes,
      'internalNotes',
      5000,
    );
    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const updatedReview = await this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, propertyId);
      const branch = await this.fetchBranch(tx, property.branchId);

      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:review:notes',
        property.branchId,
        branch,
      );

      if (property.ownerUserId === actorUserId) {
        throw new ForbiddenException(
          'Property owner cannot record internal review notes on their own listing.',
        );
      }

      if (property.deletedAt !== null) {
        throw new ConflictException(
          'Soft-deleted property review notes cannot be updated.',
        );
      }

      if (property.publicationStatus !== PublicationStatus.UNDER_REVIEW) {
        throw new ConflictException(
          'Internal review notes can only be updated while UNDER_REVIEW.',
        );
      }

      if (property.version !== dto.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${dto.expectedVersion}, found ${property.version}.`,
        );
      }

      await tx.$queryRaw`
        SELECT "id" FROM "app"."property_reviews"
        WHERE "property_id" = ${property.id}::uuid
        ORDER BY "cycle_number" ASC
        FOR UPDATE
      `;

      const openReview = await tx.propertyReview.findFirst({
        where: {
          propertyId: property.id,
          decision: null,
          closedAt: null,
        },
        select: { id: true, cycleNumber: true },
      });

      if (!openReview) {
        throw new ConflictException('No open review found to annotate.');
      }

      const savedReview = await tx.propertyReview.update({
        where: { id: openReview.id },
        data: { internalNotes },
        select: INTERNAL_REVIEW_SELECT,
      });

      const updatedProperty = await tx.property.update({
        where: { id: property.id },
        data: { version: { increment: 1 } },
        select: { version: true },
      });

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'PROPERTY_REVIEW_NOTES_UPDATED',
          targetType: 'PROPERTY_REVIEW',
          targetId: savedReview.id,
          metadata: {
            propertyId: property.id,
            propertyCode: property.propertyCode,
            branchId: property.branchId,
            cycleNumber: savedReview.cycleNumber,
            version: updatedProperty.version,
          },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return savedReview;
    });

    return PropertyReviewResponseMapper.toInternal(updatedReview);
  }

  async requestChanges(
    actorUserId: string,
    propertyId: string,
    dto: ReviewDecisionWithOwnerMessageDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyDetailResponseDto> {
    return this.finalizeNegativeReviewDecision({
      actorUserId,
      propertyId,
      dto,
      action: 'REQUEST_CHANGES',
      targetPublicationStatus: PublicationStatus.DRAFT,
      decision: ReviewDecision.CHANGES_REQUESTED,
      reasonCode: 'REVIEW_CHANGES_REQUESTED',
      auditAction: 'PROPERTY_REVIEW_CHANGES_REQUESTED',
      requestMeta,
    });
  }

  async rejectProperty(
    actorUserId: string,
    propertyId: string,
    dto: ReviewDecisionWithOwnerMessageDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyDetailResponseDto> {
    return this.finalizeNegativeReviewDecision({
      actorUserId,
      propertyId,
      dto,
      action: 'REJECT',
      targetPublicationStatus: PublicationStatus.REJECTED,
      decision: ReviewDecision.REJECTED,
      reasonCode: 'REVIEW_REJECTED',
      auditAction: 'PROPERTY_REVIEW_REJECTED',
      requestMeta,
    });
  }

  async approveProperty(
    actorUserId: string,
    propertyId: string,
    dto: ApprovePropertyReviewDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const decisionReason = normalizeOptionalText(
      dto.decisionReason,
      'decisionReason',
      2000,
    );
    const ownerMessage = normalizeOptionalText(
      dto.ownerMessage,
      'ownerMessage',
      2000,
    );
    const internalNotes = normalizeOptionalText(
      dto.internalNotes,
      'internalNotes',
      5000,
    );

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    let securityViolation: {
      readonly userId: string;
      readonly description: string;
      readonly metadata: Prisma.InputJsonValue;
    } | null = null;

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const property = await lockPropertyForLifecycle(tx, propertyId);
        const branch = await this.fetchBranch(tx, property.branchId);
        const completeness = await computeCompletenessFactsInLockedTx({
          tx,
          property,
          landMeasurementService: this.landMeasurementService,
        });

        await tx.$queryRaw`
          SELECT "id" FROM "app"."property_reviews"
          WHERE "property_id" = ${property.id}::uuid
          ORDER BY "cycle_number" ASC
          FOR UPDATE
        `;

        const openReview = await tx.propertyReview.findFirst({
          where: {
            propertyId: property.id,
            decision: null,
            closedAt: null,
          },
          select: { id: true, cycleNumber: true, internalNotes: true },
        });

        await tx.$queryRaw`
          SELECT "id" FROM "app"."broker_assignments"
          WHERE "property_id" = ${property.id}::uuid AND "is_active" = true
          ORDER BY "id" ASC
          FOR UPDATE
        `;

        const activeBrokerAssignment = await tx.brokerAssignment.findFirst({
          where: {
            propertyId: property.id,
            assignedToUserId: actorUserId,
            isActive: true,
          },
          select: { id: true },
        });

        try {
          this.lifecyclePolicy.assertReviewTransitionEligibility({
            action: 'APPROVE',
            property,
            actorUserId,
            access,
            branch,
            hasOpenReview: openReview !== null,
            isActorAssignedBroker: activeBrokerAssignment !== null,
            completeness,
          });
        } catch (err) {
          if (err instanceof ForbiddenException) {
            securityViolation = {
              userId: actorUserId,
              description:
                'Conflict-of-interest or unauthorized property approval attempt blocked.',
              metadata: {
                propertyId: property.id,
                branchId: property.branchId,
                isOwner: property.ownerUserId === actorUserId,
                isAssignedBroker: activeBrokerAssignment !== null,
              },
            };
          }
          throw err;
        }

        if (
          (property.createdByUserId !== property.ownerUserId ||
            (property.submittedByUserId !== null &&
              property.submittedByUserId !== property.ownerUserId)) &&
          !completeness.hasVerifiedAuthorizationLetter
        ) {
          throw new ConflictException(
            'Assisted listing requires an active VERIFIED AUTHORIZATION_LETTER for approval.',
          );
        }

        if (property.version !== dto.expectedVersion) {
          throw new ConflictException(
            `Property version conflict: expected ${dto.expectedVersion}, found ${property.version}.`,
          );
        }

        const now = new Date();

        // Update review decision FIRST so trg_properties_validate_approved_review succeeds
        await tx.propertyReview.update({
          where: { id: openReview!.id },
          data: {
            decision: ReviewDecision.APPROVED,
            decidedByUserId: actorUserId,
            decidedAt: now,
            decisionReason,
            ownerMessage,
            ...(internalNotes !== null ? { internalNotes } : {}),
          },
        });

        const saved = await tx.property.update({
          where: { id: property.id },
          data: {
            publicationStatus: PublicationStatus.APPROVED,
            transactionStatus: TransactionStatus.AVAILABLE,
            approvedAt: now,
            approvedByUserId: actorUserId,
            approvedReviewId: openReview!.id,
            version: { increment: 1 },
          },
          include: PROPERTY_DETAIL_INCLUDE,
        });

        await tx.propertyStatusHistory.create({
          data: {
            propertyId: saved.id,
            actorType: StatusHistoryActorType.USER,
            changedByUserId: actorUserId,
            fromPublicationStatus: PublicationStatus.UNDER_REVIEW,
            toPublicationStatus: PublicationStatus.APPROVED,
            fromTransactionStatus: TransactionStatus.NONE,
            toTransactionStatus: TransactionStatus.AVAILABLE,
            reasonCode: 'REVIEW_APPROVED',
            reasonDetail: `Review cycle ${openReview!.cycleNumber} approved`,
            metadata: {
              branchId: saved.branchId,
              reviewId: openReview!.id,
              cycleNumber: openReview!.cycleNumber,
              version: saved.version,
            },
          },
        });

        await this.auditService.logAction(
          {
            actorUserId,
            action: 'PROPERTY_REVIEW_APPROVED',
            targetType: 'PROPERTY_REVIEW',
            targetId: openReview!.id,
            metadata: {
              propertyId: saved.id,
              propertyCode: saved.propertyCode,
              branchId: saved.branchId,
              cycleNumber: openReview!.cycleNumber,
              version: saved.version,
            },
            ipAddress: requestMeta?.ipAddress ?? null,
            userAgent: requestMeta?.userAgent ?? null,
          },
          tx,
        );

        return saved;
      });

      return PropertyResponseMapper.toInternalDetail(updated);
    } catch (error) {
      await this.persistSecurityViolation(securityViolation, requestMeta);
      throw error;
    }
  }

  private async finalizeNegativeReviewDecision(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly dto: ReviewDecisionWithOwnerMessageDto;
    readonly action: 'REQUEST_CHANGES' | 'REJECT';
    readonly targetPublicationStatus: PublicationStatus;
    readonly decision: ReviewDecision;
    readonly reasonCode: string;
    readonly auditAction: string;
    readonly requestMeta?: RequestMeta;
  }): Promise<InternalPropertyDetailResponseDto> {
    assertUuid(params.actorUserId, 'actorUserId');
    assertUuid(params.propertyId, 'propertyId');

    const decisionReason = normalizeRequiredText(
      params.dto.decisionReason,
      'decisionReason',
      2000,
    );
    const ownerMessage = normalizeRequiredText(
      params.dto.ownerMessage,
      'ownerMessage',
      2000,
    );
    const internalNotes = normalizeOptionalText(
      params.dto.internalNotes,
      'internalNotes',
      5000,
    );

    const access = await this.authorizationService.getBranchScopedAssignments(
      params.actorUserId,
    );

    let securityViolation: {
      readonly userId: string;
      readonly description: string;
      readonly metadata: Prisma.InputJsonValue;
    } | null = null;

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const property = await lockPropertyForLifecycle(tx, params.propertyId);
        const branch = await this.fetchBranch(tx, property.branchId);

        await tx.$queryRaw`
          SELECT "id" FROM "app"."property_reviews"
          WHERE "property_id" = ${property.id}::uuid
          ORDER BY "cycle_number" ASC
          FOR UPDATE
        `;

        const openReview = await tx.propertyReview.findFirst({
          where: {
            propertyId: property.id,
            decision: null,
            closedAt: null,
          },
          select: { id: true, cycleNumber: true },
        });

        try {
          this.lifecyclePolicy.assertReviewTransitionEligibility({
            action: params.action,
            property,
            actorUserId: params.actorUserId,
            access,
            branch,
            hasOpenReview: openReview !== null,
            reasonText: decisionReason,
          });
        } catch (err) {
          if (err instanceof ForbiddenException) {
            securityViolation = {
              userId: params.actorUserId,
              description: `Unauthorized or self-review ${params.action} attempt blocked.`,
              metadata: {
                propertyId: property.id,
                branchId: property.branchId,
              },
            };
          }
          throw err;
        }

        if (property.version !== params.dto.expectedVersion) {
          throw new ConflictException(
            `Property version conflict: expected ${params.dto.expectedVersion}, found ${property.version}.`,
          );
        }

        const now = new Date();
        await tx.propertyReview.update({
          where: { id: openReview!.id },
          data: {
            decision: params.decision,
            decidedByUserId: params.actorUserId,
            decidedAt: now,
            decisionReason,
            ownerMessage,
            ...(internalNotes !== null ? { internalNotes } : {}),
          },
        });

        const saved = await tx.property.update({
          where: { id: property.id },
          data: {
            publicationStatus: params.targetPublicationStatus,
            transactionStatus: TransactionStatus.NONE,
            submittedAt: null,
            submittedByUserId: null,
            approvedAt: null,
            approvedByUserId: null,
            approvedReviewId: null,
            version: { increment: 1 },
          },
          include: PROPERTY_DETAIL_INCLUDE,
        });

        await tx.propertyStatusHistory.create({
          data: {
            propertyId: saved.id,
            actorType: StatusHistoryActorType.USER,
            changedByUserId: params.actorUserId,
            fromPublicationStatus: PublicationStatus.UNDER_REVIEW,
            toPublicationStatus: params.targetPublicationStatus,
            fromTransactionStatus: TransactionStatus.NONE,
            toTransactionStatus: TransactionStatus.NONE,
            reasonCode: params.reasonCode,
            reasonDetail: `Review cycle ${openReview!.cycleNumber}: ${params.decision}`,
            metadata: {
              branchId: saved.branchId,
              reviewId: openReview!.id,
              cycleNumber: openReview!.cycleNumber,
              version: saved.version,
            },
          },
        });

        await this.auditService.logAction(
          {
            actorUserId: params.actorUserId,
            action: params.auditAction,
            targetType: 'PROPERTY_REVIEW',
            targetId: openReview!.id,
            metadata: {
              propertyId: saved.id,
              propertyCode: saved.propertyCode,
              branchId: saved.branchId,
              cycleNumber: openReview!.cycleNumber,
              version: saved.version,
            },
            ipAddress: params.requestMeta?.ipAddress ?? null,
            userAgent: params.requestMeta?.userAgent ?? null,
          },
          tx,
        );

        return saved;
      });

      return PropertyResponseMapper.toInternalDetail(updated);
    } catch (error) {
      await this.persistSecurityViolation(
        securityViolation,
        params.requestMeta,
      );
      throw error;
    }
  }

  private async fetchBranch(
    tx: Prisma.TransactionClient,
    branchId: string,
  ): Promise<PolicyBranchRecord | null> {
    return tx.branch.findUnique({
      where: { id: branchId },
      select: { id: true, isActive: true },
    });
  }

  private async persistSecurityViolation(
    violation: {
      readonly userId: string;
      readonly description: string;
      readonly metadata: Prisma.InputJsonValue;
    } | null,
    requestMeta?: RequestMeta,
  ): Promise<void> {
    if (!violation) {
      return;
    }
    await this.auditService.logSecurityEvent({
      userId: violation.userId,
      eventType: SecurityEventType.PRIVILEGE_ESCALATION_ATTEMPT,
      severity: SecuritySeverity.HIGH,
      description: violation.description,
      metadata: violation.metadata,
      ipAddress: requestMeta?.ipAddress ?? null,
    });
  }
}
