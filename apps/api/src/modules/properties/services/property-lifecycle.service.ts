import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  ListingPurpose,
  OutboxEventStatus,
  PublicationStatus,
  SecurityEventType,
  SecuritySeverity,
  StatusHistoryActorType,
  TransactionStatus,
} from '../../../generated/prisma/enums.js';
import { AuditService } from '../../audit/audit.service.js';
import type { RequestMeta } from '../../auth/auth.service.js';
import { AuthorizationService } from '../../authorization/authorization.service.js';
import type {
  AssistedSubmitPropertyDto,
  ClosePropertyDealDto,
  PublishPropertyDto,
  ReasonPropertyActionDto,
  SubmitPropertyDto,
  UpdateFeaturedStatusDto,
  UpdateSoldShowcasePreferenceDto,
  UpdateTransactionStatusDto,
  VersionedPropertyActionDto,
} from '../dto/property-review-history.dto.js';
import {
  PropertyResponseMapper,
  type InternalPropertyDetailResponseDto,
  type OwnerPropertyDetailResponseDto,
} from '../dto/property-response.dto.js';
import {
  PropertyAccessPolicy,
  type PolicyBranchRecord,
} from '../policies/property-access.policy.js';
import { PropertyLifecyclePolicy } from '../policies/property-lifecycle.policy.js';
import { CLEAR_APPROVAL_AND_PUBLICATION_FIELDS } from '../policies/property-mutation-effects.js';
import {
  assertUuid,
  computeCompletenessFactsInLockedTx,
  isAssistedListing,
  lockPropertyForLifecycle,
  normalizeOptionalText,
  normalizeRequiredText,
} from '../policies/property-readiness.helper.js';
import { LandMeasurementService } from './land-measurement.service.js';
import { PROPERTY_DETAIL_INCLUDE } from './properties.service.js';
import { PublicCacheInvalidationService } from './public-cache-invalidation.service.js';

const MS_PER_DAY = 86_400_000;
const DEAL_CANCEL_GRACE_DAYS = 14;
const SALE_LEASE_EXPIRY_DAYS = 90;
const RENT_EXPIRY_DAYS = 60;

const OWNER_WITHDRAWABLE_STATUSES = new Set<PublicationStatus>([
  PublicationStatus.SUBMITTED,
  PublicationStatus.UNDER_REVIEW,
  PublicationStatus.APPROVED,
  PublicationStatus.PUBLISHED,
  PublicationStatus.PAUSED,
]);

const ACTIVE_OR_CLOSED_DEALS = new Set<TransactionStatus>([
  TransactionStatus.IN_NEGOTIATION,
  TransactionStatus.UNDER_OFFER,
  TransactionStatus.SOLD,
  TransactionStatus.LEASED,
]);

@Injectable()
export class PropertyLifecycleService {
  private readonly cacheInvalidation: PublicCacheInvalidationService;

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
    @Optional()
    @Inject(PublicCacheInvalidationService)
    cacheInvalidation?: PublicCacheInvalidationService,
  ) {
    this.cacheInvalidation =
      cacheInvalidation ?? new PublicCacheInvalidationService();
  }

  async submitCustomerProperty(
    actorUserId: string,
    propertyId: string,
    dto: SubmitPropertyDto,
    requestMeta?: RequestMeta,
  ): Promise<OwnerPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const updated = await this.submitInTransaction({
      actorUserId,
      propertyId,
      expectedVersion: dto.expectedVersion,
      declarationAccepted: dto.confirmAccuracyDeclaration === true,
      submissionNote: normalizeOptionalText(
        dto.submissionNote,
        'submissionNote',
        500,
      ),
      mode: 'SELF',
      requestMeta,
    });

    return PropertyResponseMapper.toOwnerDetail(updated);
  }

  async submitAssistedProperty(
    actorUserId: string,
    propertyId: string,
    dto: AssistedSubmitPropertyDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const updated = await this.submitInTransaction({
      actorUserId,
      propertyId,
      expectedVersion: dto.expectedVersion,
      declarationAccepted: dto.confirmAuthorizationDeclaration === true,
      submissionNote: normalizeOptionalText(
        dto.submissionNote,
        'submissionNote',
        500,
      ),
      mode: 'ASSISTED',
      access,
      requestMeta,
    });

    return PropertyResponseMapper.toInternalDetail(updated);
  }

  async publishProperty(
    actorUserId: string,
    propertyId: string,
    dto: PublishPropertyDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const note = normalizeOptionalText(dto.note, 'note', 500);
    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const updated = await this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, propertyId);

      const branch = await this.fetchBranch(tx, property.branchId);
      const completeness = await computeCompletenessFactsInLockedTx({
        tx,
        property,
        landMeasurementService: this.landMeasurementService,
      });

      this.lifecyclePolicy.assertPublicationEligibility({
        property,
        access,
        branch,
        hasApprovedPublicationImage: completeness.hasApprovedPublicationImage,
      });

      if (!completeness.hasValidAddress) {
        throw new ConflictException(
          'A valid PropertyAddress is required before publication.',
        );
      }

      if (!completeness.hasVerifiedPrimaryOwnershipDoc) {
        throw new ConflictException(
          'A VERIFIED primary ownership document is required before publication.',
        );
      }

      if (
        isAssistedListing(property) &&
        !completeness.hasVerifiedAuthorizationLetter
      ) {
        throw new ConflictException(
          'Assisted listing cannot be published without an active VERIFIED AUTHORIZATION_LETTER.',
        );
      }

      if (property.version !== dto.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${dto.expectedVersion}, found ${property.version}.`,
        );
      }

      const now = new Date();
      const isSoldShowcaseRepublish =
        property.publicationStatus === PublicationStatus.WITHDRAWN &&
        property.transactionStatus === TransactionStatus.SOLD;

      const expiryDays =
        property.purpose === ListingPurpose.RENT
          ? RENT_EXPIRY_DAYS
          : SALE_LEASE_EXPIRY_DAYS;

      const updateData: Prisma.PropertyUncheckedUpdateInput =
        isSoldShowcaseRepublish
          ? {
              publicationStatus: PublicationStatus.PUBLISHED,
              publishedAt: now,
              publishedByUserId: actorUserId,
              expiryCycleSeq: Math.max(property.expiryCycleSeq, 1),
              version: { increment: 1 },
            }
          : {
              publicationStatus: PublicationStatus.PUBLISHED,
              publishedAt: now,
              publishedByUserId: actorUserId,
              expiresAt: new Date(now.getTime() + expiryDays * MS_PER_DAY),
              expiryCycleSeq: { increment: 1 },
              expiryReminder14dQueuedAt: null,
              expiryReminder7dQueuedAt: null,
              version: { increment: 1 },
            };

      const saved = await tx.property.update({
        where: { id: property.id },
        data: updateData,
        include: PROPERTY_DETAIL_INCLUDE,
      });

      const reasonCode = isSoldShowcaseRepublish
        ? 'SOLD_SHOWCASE_REPUBLISHED'
        : 'PROPERTY_PUBLISHED';

      await tx.propertyStatusHistory.create({
        data: {
          propertyId: saved.id,
          actorType: StatusHistoryActorType.USER,
          changedByUserId: actorUserId,
          fromPublicationStatus: property.publicationStatus,
          toPublicationStatus: saved.publicationStatus,
          fromTransactionStatus: property.transactionStatus,
          toTransactionStatus: saved.transactionStatus,
          reasonCode,
          reasonDetail: note ?? 'Listing published by administrator',
          metadata: {
            branchId: saved.branchId,
            expiryCycleSeq: saved.expiryCycleSeq,
            version: saved.version,
          },
        },
      });

      await this.auditService.logAction(
        {
          actorUserId,
          action: reasonCode,
          targetType: 'PROPERTY',
          targetId: saved.id,
          metadata: {
            propertyCode: saved.propertyCode,
            branchId: saved.branchId,
            expiryCycleSeq: saved.expiryCycleSeq,
            expiresAt: saved.expiresAt?.toISOString() ?? null,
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
  }

  async pauseOwnerProperty(
    actorUserId: string,
    propertyId: string,
    dto: VersionedPropertyActionDto,
    requestMeta?: RequestMeta,
  ): Promise<OwnerPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const updated = await this.pauseInTransaction({
      actorUserId,
      propertyId,
      expectedVersion: dto.expectedVersion,
      reason: normalizeOptionalText(dto.reason, 'reason', 500),
      mode: 'OWNER',
      requestMeta,
    });

    await this.cacheInvalidation.invalidatePropertyPublicCaches({
      propertyId: updated.id,
      slug: updated.slug,
      propertyCode: updated.propertyCode,
      reason: 'OWNER_PAUSED',
    });

    return PropertyResponseMapper.toOwnerDetail(updated);
  }

  async pauseInternalProperty(
    actorUserId: string,
    propertyId: string,
    dto: ReasonPropertyActionDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const reason = normalizeRequiredText(dto.reason, 'reason', 500);
    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const updated = await this.pauseInTransaction({
      actorUserId,
      propertyId,
      expectedVersion: dto.expectedVersion,
      reason,
      mode: 'INTERNAL',
      access,
      requestMeta,
    });

    await this.cacheInvalidation.invalidatePropertyPublicCaches({
      propertyId: updated.id,
      slug: updated.slug,
      propertyCode: updated.propertyCode,
      reason: 'ADMIN_PAUSED',
    });

    return PropertyResponseMapper.toInternalDetail(updated);
  }

  async unpauseProperty(
    actorUserId: string,
    propertyId: string,
    dto: VersionedPropertyActionDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const reason = normalizeOptionalText(dto.reason, 'reason', 500);
    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const updated = await this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, propertyId);
      const branch = await this.fetchBranch(tx, property.branchId);
      const completeness = await computeCompletenessFactsInLockedTx({
        tx,
        property,
        landMeasurementService: this.landMeasurementService,
      });

      this.lifecyclePolicy.assertUnpauseEligibility({
        property,
        access,
        branch,
        now: new Date(),
      });

      if (!completeness.hasValidAddress) {
        throw new ConflictException(
          'A valid PropertyAddress is required before resuming publication.',
        );
      }

      if (!completeness.hasApprovedPublicationImage) {
        throw new ConflictException(
          'At least one APPROVED processed image is required before resuming publication.',
        );
      }

      if (!completeness.hasVerifiedPrimaryOwnershipDoc) {
        throw new ConflictException(
          'A VERIFIED primary ownership document is required before resuming publication.',
        );
      }

      if (
        isAssistedListing(property) &&
        !completeness.hasVerifiedAuthorizationLetter
      ) {
        throw new ConflictException(
          'Assisted listing cannot resume without an active VERIFIED AUTHORIZATION_LETTER.',
        );
      }

      if (property.version !== dto.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${dto.expectedVersion}, found ${property.version}.`,
        );
      }

      const saved = await tx.property.update({
        where: { id: property.id },
        data: {
          publicationStatus: PublicationStatus.PUBLISHED,
          version: { increment: 1 },
        },
        include: PROPERTY_DETAIL_INCLUDE,
      });

      await tx.propertyStatusHistory.create({
        data: {
          propertyId: saved.id,
          actorType: StatusHistoryActorType.USER,
          changedByUserId: actorUserId,
          fromPublicationStatus: PublicationStatus.PAUSED,
          toPublicationStatus: PublicationStatus.PUBLISHED,
          fromTransactionStatus: property.transactionStatus,
          toTransactionStatus: saved.transactionStatus,
          reasonCode: 'LISTING_UNPAUSED',
          reasonDetail: reason ?? 'Listing resumed by administrator',
          metadata: {
            branchId: saved.branchId,
            expiryCycleSeq: saved.expiryCycleSeq,
            version: saved.version,
          },
        },
      });

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'PROPERTY_UNPAUSED',
          targetType: 'PROPERTY',
          targetId: saved.id,
          metadata: {
            propertyCode: saved.propertyCode,
            branchId: saved.branchId,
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
  }

  async withdrawOwnerProperty(
    actorUserId: string,
    propertyId: string,
    dto: ReasonPropertyActionDto,
    requestMeta?: RequestMeta,
  ): Promise<OwnerPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const reason = normalizeRequiredText(dto.reason, 'reason', 500);
    const updated = await this.withdrawInTransaction({
      actorUserId,
      propertyId,
      expectedVersion: dto.expectedVersion,
      reason,
      mode: 'OWNER',
      requestMeta,
    });

    await this.cacheInvalidation.invalidatePropertyPublicCaches({
      propertyId: updated.id,
      slug: updated.slug,
      propertyCode: updated.propertyCode,
      reason: 'OWNER_WITHDRAWN',
    });

    return PropertyResponseMapper.toOwnerDetail(updated);
  }

  async withdrawInternalProperty(
    actorUserId: string,
    propertyId: string,
    dto: ReasonPropertyActionDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const reason = normalizeRequiredText(dto.reason, 'reason', 500);
    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const updated = await this.withdrawInTransaction({
      actorUserId,
      propertyId,
      expectedVersion: dto.expectedVersion,
      reason,
      mode: 'INTERNAL',
      access,
      requestMeta,
    });

    await this.cacheInvalidation.invalidatePropertyPublicCaches({
      propertyId: updated.id,
      slug: updated.slug,
      propertyCode: updated.propertyCode,
      reason: 'ADMIN_WITHDRAWN',
    });

    return PropertyResponseMapper.toInternalDetail(updated);
  }

  async reopenOwnerProperty(
    actorUserId: string,
    propertyId: string,
    dto: VersionedPropertyActionDto,
    requestMeta?: RequestMeta,
  ): Promise<OwnerPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const updated = await this.reopenInTransaction({
      actorUserId,
      propertyId,
      expectedVersion: dto.expectedVersion,
      reason: normalizeOptionalText(dto.reason, 'reason', 500),
      mode: 'OWNER',
      requestMeta,
    });

    return PropertyResponseMapper.toOwnerDetail(updated);
  }

  async reopenInternalProperty(
    actorUserId: string,
    propertyId: string,
    dto: VersionedPropertyActionDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const updated = await this.reopenInTransaction({
      actorUserId,
      propertyId,
      expectedVersion: dto.expectedVersion,
      reason: normalizeOptionalText(dto.reason, 'reason', 500),
      mode: 'INTERNAL',
      access,
      requestMeta,
    });

    return PropertyResponseMapper.toInternalDetail(updated);
  }

  async updateTransactionStatus(
    actorUserId: string,
    propertyId: string,
    dto: UpdateTransactionStatusDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const reason = normalizeOptionalText(dto.reason, 'reason', 500);
    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const updated = await this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, propertyId);
      const branch = await this.fetchBranch(tx, property.branchId);

      this.lifecyclePolicy.assertDealTransitionEligibility({
        property,
        targetStatus: dto.transactionStatus,
        access,
        branch,
        reason,
      });

      if (property.version !== dto.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${dto.expectedVersion}, found ${property.version}.`,
        );
      }

      const now = new Date();
      const enteringDeal =
        property.transactionStatus === TransactionStatus.AVAILABLE &&
        (dto.transactionStatus === TransactionStatus.IN_NEGOTIATION ||
          dto.transactionStatus === TransactionStatus.UNDER_OFFER);

      const cancellingDealToAvailable =
        (property.transactionStatus === TransactionStatus.IN_NEGOTIATION ||
          property.transactionStatus === TransactionStatus.UNDER_OFFER) &&
        dto.transactionStatus === TransactionStatus.AVAILABLE;

      const graceThreshold = new Date(
        now.getTime() + DEAL_CANCEL_GRACE_DAYS * MS_PER_DAY,
      );
      const needsExpiryGraceExtension =
        cancellingDealToAvailable &&
        property.expiresAt !== null &&
        property.expiresAt < graceThreshold;

      const updateData: Prisma.PropertyUncheckedUpdateInput = {
        transactionStatus: dto.transactionStatus,
        ...(needsExpiryGraceExtension
          ? {
              expiresAt: graceThreshold,
              expiryCycleSeq: { increment: 1 },
              expiryReminder14dQueuedAt: null,
              expiryReminder7dQueuedAt: null,
            }
          : {}),
        version: { increment: 1 },
      };

      const saved = await tx.property.update({
        where: { id: property.id },
        data: updateData,
        include: PROPERTY_DETAIL_INCLUDE,
      });

      const reasonCode = cancellingDealToAvailable
        ? 'DEAL_CANCELLED_TO_AVAILABLE'
        : 'TRANSACTION_STATUS_CHANGED';

      await tx.propertyStatusHistory.create({
        data: {
          propertyId: saved.id,
          actorType: StatusHistoryActorType.USER,
          changedByUserId: actorUserId,
          fromPublicationStatus: property.publicationStatus,
          toPublicationStatus: saved.publicationStatus,
          fromTransactionStatus: property.transactionStatus,
          toTransactionStatus: saved.transactionStatus,
          reasonCode,
          reasonDetail: reason ?? `Transitioned to ${dto.transactionStatus}`,
          metadata: {
            branchId: saved.branchId,
            expiryExtended: needsExpiryGraceExtension,
            expiryCycleSeq: saved.expiryCycleSeq,
            version: saved.version,
          },
        },
      });

      if (enteringDeal && property.expiryCycleSeq >= 1) {
        await tx.notificationOutbox.updateMany({
          where: {
            propertyId: saved.id,
            expiryCycleSeq: property.expiryCycleSeq,
            status: OutboxEventStatus.PENDING,
          },
          data: {
            status: OutboxEventStatus.CANCELLED,
            cancelledAt: now,
            cancelledReason: 'ACTIVE_DEAL_ENTERED',
          },
        });
      }

      await this.auditService.logAction(
        {
          actorUserId,
          action: cancellingDealToAvailable
            ? 'PROPERTY_TRANSACTION_CANCELLED'
            : 'PROPERTY_TRANSACTION_UPDATED',
          targetType: 'PROPERTY',
          targetId: saved.id,
          metadata: {
            propertyCode: saved.propertyCode,
            branchId: saved.branchId,
            fromTransactionStatus: property.transactionStatus,
            toTransactionStatus: saved.transactionStatus,
            expiryExtended: needsExpiryGraceExtension,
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
  }

  async closePropertyDeal(
    actorUserId: string,
    propertyId: string,
    dto: ClosePropertyDealDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const reason = normalizeRequiredText(dto.reason, 'reason', 500);
    const closedAtDate = dto.closedAt ? new Date(dto.closedAt) : new Date();
    if (Number.isNaN(closedAtDate.getTime())) {
      throw new BadRequestException('closedAt must be a valid ISO timestamp.');
    }

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const updated = await this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, propertyId);
      const branch = await this.fetchBranch(tx, property.branchId);

      this.lifecyclePolicy.assertDealClosureEligibility({
        property,
        outcome: dto.outcome,
        access,
        branch,
        reason,
      });

      if (property.version !== dto.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${dto.expectedVersion}, found ${property.version}.`,
        );
      }

      const now = new Date();
      const isSold = dto.outcome === 'SOLD';
      const targetPublicationStatus = isSold
        ? property.allowPublicSoldShowcase
          ? PublicationStatus.PUBLISHED
          : PublicationStatus.WITHDRAWN
        : PublicationStatus.WITHDRAWN;

      const publicSoldMonth = isSold
        ? this.lifecyclePolicy.formatPublicSoldMonthInKathmandu(closedAtDate)
        : null;

      const saved = await tx.property.update({
        where: { id: property.id },
        data: {
          publicationStatus: targetPublicationStatus,
          transactionStatus: isSold
            ? TransactionStatus.SOLD
            : TransactionStatus.LEASED,
          soldAt: isSold ? closedAtDate : null,
          publicSoldMonth,
          leasedAt: isSold ? null : closedAtDate,
          isFeatured: false,
          featuredRank: null,
          featuredUntil: null,
          version: { increment: 1 },
        },
        include: PROPERTY_DETAIL_INCLUDE,
      });

      const reasonCode = isSold ? 'DEAL_CLOSED_SOLD' : 'DEAL_CLOSED_LEASED';
      await tx.propertyStatusHistory.create({
        data: {
          propertyId: saved.id,
          actorType: StatusHistoryActorType.USER,
          changedByUserId: actorUserId,
          fromPublicationStatus: property.publicationStatus,
          toPublicationStatus: saved.publicationStatus,
          fromTransactionStatus: property.transactionStatus,
          toTransactionStatus: saved.transactionStatus,
          reasonCode,
          reasonDetail: reason,
          metadata: {
            branchId: saved.branchId,
            outcome: dto.outcome,
            publicSoldMonth,
            version: saved.version,
          },
        },
      });

      if (property.expiryCycleSeq >= 1) {
        await tx.notificationOutbox.updateMany({
          where: {
            propertyId: saved.id,
            expiryCycleSeq: property.expiryCycleSeq,
            status: OutboxEventStatus.PENDING,
          },
          data: {
            status: OutboxEventStatus.CANCELLED,
            cancelledAt: now,
            cancelledReason: reasonCode,
          },
        });
      }

      await this.auditService.logAction(
        {
          actorUserId,
          action: isSold ? 'PROPERTY_MARKED_SOLD' : 'PROPERTY_MARKED_LEASED',
          targetType: 'PROPERTY',
          targetId: saved.id,
          metadata: {
            propertyCode: saved.propertyCode,
            branchId: saved.branchId,
            outcome: dto.outcome,
            publicSoldMonth,
            allowPublicSoldShowcase: saved.allowPublicSoldShowcase,
            version: saved.version,
          },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return saved;
    });

    await this.cacheInvalidation.invalidatePropertyPublicCaches({
      propertyId: updated.id,
      slug: updated.slug,
      propertyCode: updated.propertyCode,
      reason:
        updated.transactionStatus === TransactionStatus.LEASED
          ? 'DEAL_CLOSED_LEASED'
          : 'DEAL_CLOSED_SOLD',
    });

    return PropertyResponseMapper.toInternalDetail(updated);
  }

  async updateOwnerSoldShowcasePreference(
    actorUserId: string,
    propertyId: string,
    dto: UpdateSoldShowcasePreferenceDto,
    requestMeta?: RequestMeta,
  ): Promise<OwnerPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const updated = await this.updateSoldShowcasePreferenceInTx({
      actorUserId,
      propertyId,
      dto,
      mode: 'OWNER',
      requestMeta,
    });

    if (!updated.allowPublicSoldShowcase) {
      await this.cacheInvalidation.invalidatePropertyPublicCaches({
        propertyId: updated.id,
        slug: updated.slug,
        propertyCode: updated.propertyCode,
        reason: 'OWNER_SOLD_SHOWCASE_OPT_OUT',
      });
    }

    return PropertyResponseMapper.toOwnerDetail(updated);
  }

  async updateInternalSoldShowcasePreference(
    actorUserId: string,
    propertyId: string,
    dto: UpdateSoldShowcasePreferenceDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const updated = await this.updateSoldShowcasePreferenceInTx({
      actorUserId,
      propertyId,
      dto,
      mode: 'INTERNAL',
      access,
      requestMeta,
    });

    if (!updated.allowPublicSoldShowcase) {
      await this.cacheInvalidation.invalidatePropertyPublicCaches({
        propertyId: updated.id,
        slug: updated.slug,
        propertyCode: updated.propertyCode,
        reason: 'ADMIN_SOLD_SHOWCASE_OPT_OUT',
      });
    }

    return PropertyResponseMapper.toInternalDetail(updated);
  }

  async updateFeaturedStatus(
    actorUserId: string,
    propertyId: string,
    dto: UpdateFeaturedStatusDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const featuredUntilDate = dto.featuredUntil
      ? new Date(dto.featuredUntil)
      : null;
    if (
      featuredUntilDate &&
      (Number.isNaN(featuredUntilDate.getTime()) ||
        featuredUntilDate <= new Date())
    ) {
      throw new BadRequestException(
        'featuredUntil must be a valid future ISO timestamp.',
      );
    }

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const updated = await this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, propertyId);
      const branch = await this.fetchBranch(tx, property.branchId);

      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:feature',
        property.branchId,
        branch,
      );

      if (property.deletedAt !== null) {
        throw new ConflictException(
          'Soft-deleted property cannot be featured.',
        );
      }

      if (
        dto.isFeatured &&
        (property.publicationStatus !== PublicationStatus.PUBLISHED ||
          property.transactionStatus === TransactionStatus.SOLD ||
          property.transactionStatus === TransactionStatus.LEASED ||
          property.transactionStatus === TransactionStatus.OFF_MARKET)
      ) {
        throw new ConflictException(
          `Cannot feature listing in state ${property.publicationStatus}/${property.transactionStatus}.`,
        );
      }

      if (property.version !== dto.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${dto.expectedVersion}, found ${property.version}.`,
        );
      }

      const saved = await tx.property.update({
        where: { id: property.id },
        data: {
          isFeatured: dto.isFeatured,
          featuredRank: dto.isFeatured ? (dto.featuredRank ?? null) : null,
          featuredUntil: dto.isFeatured ? featuredUntilDate : null,
          version: { increment: 1 },
        },
        include: PROPERTY_DETAIL_INCLUDE,
      });

      await this.auditService.logAction(
        {
          actorUserId,
          action: dto.isFeatured ? 'PROPERTY_FEATURED' : 'PROPERTY_UNFEATURED',
          targetType: 'PROPERTY',
          targetId: saved.id,
          metadata: {
            propertyCode: saved.propertyCode,
            branchId: saved.branchId,
            isFeatured: saved.isFeatured,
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
  }

  private async submitInTransaction(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly expectedVersion: number;
    readonly declarationAccepted: boolean;
    readonly submissionNote: string | null;
    readonly mode: 'SELF' | 'ASSISTED';
    readonly access?: Awaited<
      ReturnType<AuthorizationService['getBranchScopedAssignments']>
    >;
    readonly requestMeta?: RequestMeta;
  }) {
    let securityViolation: {
      readonly userId: string;
      readonly description: string;
      readonly metadata: Prisma.InputJsonValue;
    } | null = null;

    try {
      return await this.prisma.$transaction(async (tx) => {
        const property = await lockPropertyForLifecycle(tx, params.propertyId);

        if (
          params.mode === 'SELF' &&
          property.ownerUserId !== params.actorUserId
        ) {
          throw new NotFoundException('Property not found.');
        }

        const [actorUser, ownerUser, branch] = await Promise.all([
          tx.user.findUnique({
            where: { id: params.actorUserId },
            select: {
              id: true,
              userCategory: true,
              status: true,
              deletedAt: true,
              phoneVerifiedAt: true,
            },
          }),
          tx.user.findUnique({
            where: { id: property.ownerUserId },
            select: {
              id: true,
              userCategory: true,
              status: true,
              deletedAt: true,
              phoneVerifiedAt: true,
            },
          }),
          this.fetchBranch(tx, property.branchId),
        ]);

        const completeness = await computeCompletenessFactsInLockedTx({
          tx,
          property,
          landMeasurementService: this.landMeasurementService,
        });

        try {
          this.lifecyclePolicy.assertSubmissionEligibility({
            property,
            mode: params.mode,
            actorUserId: params.actorUserId,
            actorUser,
            ownerUser,
            access: params.access,
            branch,
            declarationAccepted: params.declarationAccepted,
            completeness,
          });
        } catch (err) {
          if (err instanceof ForbiddenException && params.mode === 'ASSISTED') {
            securityViolation = {
              userId: params.actorUserId,
              description: 'Unauthorized assisted property submission attempt.',
              metadata: {
                propertyId: property.id,
                branchId: property.branchId,
              },
            };
          }
          throw err;
        }

        if (property.version !== params.expectedVersion) {
          throw new ConflictException(
            `Property version conflict: expected ${params.expectedVersion}, found ${property.version}.`,
          );
        }

        const now = new Date();
        const saved = await tx.property.update({
          where: { id: property.id },
          data: {
            publicationStatus: PublicationStatus.SUBMITTED,
            submittedAt: now,
            submittedByUserId: params.actorUserId,
            version: { increment: 1 },
          },
          include: PROPERTY_DETAIL_INCLUDE,
        });

        const reasonCode =
          params.mode === 'SELF'
            ? 'PROPERTY_SUBMITTED'
            : 'PROPERTY_SUBMITTED_ON_BEHALF';

        await tx.propertyStatusHistory.create({
          data: {
            propertyId: saved.id,
            actorType: StatusHistoryActorType.USER,
            changedByUserId: params.actorUserId,
            fromPublicationStatus: PublicationStatus.DRAFT,
            toPublicationStatus: PublicationStatus.SUBMITTED,
            fromTransactionStatus: TransactionStatus.NONE,
            toTransactionStatus: TransactionStatus.NONE,
            reasonCode,
            reasonDetail:
              params.submissionNote ??
              (params.mode === 'SELF'
                ? 'Customer submitted property for administrative review'
                : 'Authorized internal user submitted property on owner behalf'),
            metadata: {
              branchId: saved.branchId,
              declarationAccepted: params.declarationAccepted,
              parcelCount: completeness.landParcelCount,
              version: saved.version,
            },
          },
        });

        await this.auditService.logAction(
          {
            actorUserId: params.actorUserId,
            action: reasonCode,
            targetType: 'PROPERTY',
            targetId: saved.id,
            metadata: {
              propertyCode: saved.propertyCode,
              branchId: saved.branchId,
              mode: params.mode,
              declarationAccepted: params.declarationAccepted,
              version: saved.version,
            },
            ipAddress: params.requestMeta?.ipAddress ?? null,
            userAgent: params.requestMeta?.userAgent ?? null,
          },
          tx,
        );

        return saved;
      });
    } catch (error) {
      if (securityViolation !== null) {
        const v = securityViolation as {
          readonly userId: string;
          readonly description: string;
          readonly metadata: Prisma.InputJsonValue;
        };
        await this.auditService.logSecurityEvent({
          userId: v.userId,
          eventType: SecurityEventType.PRIVILEGE_ESCALATION_ATTEMPT,
          severity: SecuritySeverity.MEDIUM,
          description: v.description,
          metadata: v.metadata,
          ipAddress: params.requestMeta?.ipAddress ?? null,
        });
      }
      throw error;
    }
  }

  private async pauseInTransaction(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly expectedVersion: number;
    readonly reason: string | null;
    readonly mode: 'OWNER' | 'INTERNAL';
    readonly access?: Awaited<
      ReturnType<AuthorizationService['getBranchScopedAssignments']>
    >;
    readonly requestMeta?: RequestMeta;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, params.propertyId);

      if (params.mode === 'OWNER') {
        const actor = await tx.user.findUnique({
          where: { id: params.actorUserId },
          select: {
            id: true,
            userCategory: true,
            status: true,
            deletedAt: true,
          },
        });
        this.accessPolicy.assertActiveCustomerActor(actor);
        this.accessPolicy.assertCustomerOwnsActiveProperty(
          property,
          params.actorUserId,
        );

        if (property.transactionStatus !== TransactionStatus.AVAILABLE) {
          throw new ConflictException(
            `Owners cannot pause listings while transaction status is ${property.transactionStatus}.`,
          );
        }
      } else {
        if (property.deletedAt !== null) {
          throw new ConflictException(
            'Soft-deleted property cannot be paused.',
          );
        }
        const branch = await this.fetchBranch(tx, property.branchId);
        if (!params.access) {
          throw new ForbiddenException('Internal access context required.');
        }
        this.accessPolicy.assertInternalBranchPermission(
          params.access,
          'property:withdraw:any',
          property.branchId,
          branch,
        );

        if (
          property.transactionStatus !== TransactionStatus.AVAILABLE &&
          property.transactionStatus !== TransactionStatus.IN_NEGOTIATION &&
          property.transactionStatus !== TransactionStatus.UNDER_OFFER
        ) {
          throw new ConflictException(
            `Cannot pause listing with transaction status ${property.transactionStatus}.`,
          );
        }
      }

      if (property.publicationStatus !== PublicationStatus.PUBLISHED) {
        throw new ConflictException(
          `Only PUBLISHED listings can be paused (found ${property.publicationStatus}).`,
        );
      }

      if (property.version !== params.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${params.expectedVersion}, found ${property.version}.`,
        );
      }

      const saved = await tx.property.update({
        where: { id: property.id },
        data: {
          publicationStatus: PublicationStatus.PAUSED,
          isFeatured: false,
          featuredRank: null,
          featuredUntil: null,
          version: { increment: 1 },
        },
        include: PROPERTY_DETAIL_INCLUDE,
      });

      await tx.propertyStatusHistory.create({
        data: {
          propertyId: saved.id,
          actorType: StatusHistoryActorType.USER,
          changedByUserId: params.actorUserId,
          fromPublicationStatus: PublicationStatus.PUBLISHED,
          toPublicationStatus: PublicationStatus.PAUSED,
          fromTransactionStatus: property.transactionStatus,
          toTransactionStatus: saved.transactionStatus,
          reasonCode: 'LISTING_PAUSED',
          reasonDetail: params.reason ?? 'Listing paused',
          metadata: {
            branchId: saved.branchId,
            mode: params.mode,
            version: saved.version,
          },
        },
      });

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: 'PROPERTY_PAUSED',
          targetType: 'PROPERTY',
          targetId: saved.id,
          metadata: {
            propertyCode: saved.propertyCode,
            branchId: saved.branchId,
            mode: params.mode,
            version: saved.version,
          },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: requestMetaOrNull(params.requestMeta),
        },
        tx,
      );

      return saved;
    });
  }

  private async withdrawInTransaction(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly expectedVersion: number;
    readonly reason: string;
    readonly mode: 'OWNER' | 'INTERNAL';
    readonly access?: Awaited<
      ReturnType<AuthorizationService['getBranchScopedAssignments']>
    >;
    readonly requestMeta?: RequestMeta;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, params.propertyId);

      if (params.mode === 'OWNER') {
        const actor = await tx.user.findUnique({
          where: { id: params.actorUserId },
          select: {
            id: true,
            userCategory: true,
            status: true,
            deletedAt: true,
          },
        });
        this.accessPolicy.assertActiveCustomerActor(actor);
        this.accessPolicy.assertCustomerOwnsActiveProperty(
          property,
          params.actorUserId,
        );
      } else {
        if (property.deletedAt !== null) {
          throw new ConflictException(
            'Soft-deleted property cannot be withdrawn.',
          );
        }
        const branch = await this.fetchBranch(tx, property.branchId);
        if (!params.access) {
          throw new ForbiddenException('Internal access context required.');
        }
        this.accessPolicy.assertInternalBranchPermission(
          params.access,
          'property:withdraw:any',
          property.branchId,
          branch,
        );
      }

      if (ACTIVE_OR_CLOSED_DEALS.has(property.transactionStatus)) {
        throw new ConflictException(
          `Cannot withdraw listing while transaction status is ${property.transactionStatus}.`,
        );
      }

      if (!OWNER_WITHDRAWABLE_STATUSES.has(property.publicationStatus)) {
        throw new ConflictException(
          `Property in publication status ${property.publicationStatus} cannot be withdrawn.`,
        );
      }

      if (property.version !== params.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${params.expectedVersion}, found ${property.version}.`,
        );
      }

      const now = new Date();

      // Lock and administratively close open review cycle if currently UNDER_REVIEW
      if (property.publicationStatus === PublicationStatus.UNDER_REVIEW) {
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
          select: { id: true },
        });
        if (openReview) {
          await tx.propertyReview.update({
            where: { id: openReview.id },
            data: {
              closedAt: now,
              closedReason: params.reason,
            },
          });
        }
      }

      const saved = await tx.property.update({
        where: { id: property.id },
        data: {
          publicationStatus: PublicationStatus.WITHDRAWN,
          transactionStatus: TransactionStatus.OFF_MARKET,
          isFeatured: false,
          featuredRank: null,
          featuredUntil: null,
          version: { increment: 1 },
        },
        include: PROPERTY_DETAIL_INCLUDE,
      });

      const reasonCode =
        params.mode === 'OWNER' ? 'OWNER_WITHDRAWN' : 'ADMIN_WITHDRAWN';

      await tx.propertyStatusHistory.create({
        data: {
          propertyId: saved.id,
          actorType: StatusHistoryActorType.USER,
          changedByUserId: params.actorUserId,
          fromPublicationStatus: property.publicationStatus,
          toPublicationStatus: PublicationStatus.WITHDRAWN,
          fromTransactionStatus: property.transactionStatus,
          toTransactionStatus: TransactionStatus.OFF_MARKET,
          reasonCode,
          reasonDetail: params.reason,
          metadata: {
            branchId: saved.branchId,
            version: saved.version,
          },
        },
      });

      if (property.expiryCycleSeq >= 1) {
        await tx.notificationOutbox.updateMany({
          where: {
            propertyId: saved.id,
            expiryCycleSeq: property.expiryCycleSeq,
            status: OutboxEventStatus.PENDING,
          },
          data: {
            status: OutboxEventStatus.CANCELLED,
            cancelledAt: now,
            cancelledReason: reasonCode,
          },
        });
      }

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: 'PROPERTY_WITHDRAWN',
          targetType: 'PROPERTY',
          targetId: saved.id,
          metadata: {
            propertyCode: saved.propertyCode,
            branchId: saved.branchId,
            mode: params.mode,
            fromPublicationStatus: property.publicationStatus,
            version: saved.version,
          },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: requestMetaOrNull(params.requestMeta),
        },
        tx,
      );

      return saved;
    });
  }

  private async reopenInTransaction(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly expectedVersion: number;
    readonly reason: string | null;
    readonly mode: 'OWNER' | 'INTERNAL';
    readonly access?: Awaited<
      ReturnType<AuthorizationService['getBranchScopedAssignments']>
    >;
    readonly requestMeta?: RequestMeta;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, params.propertyId);

      if (
        params.mode === 'OWNER' &&
        property.ownerUserId !== params.actorUserId
      ) {
        throw new NotFoundException('Property not found.');
      }

      const [actorUser, branch] = await Promise.all([
        params.mode === 'OWNER'
          ? tx.user.findUnique({
              where: { id: params.actorUserId },
              select: {
                id: true,
                userCategory: true,
                status: true,
                deletedAt: true,
              },
            })
          : Promise.resolve(null),
        params.mode === 'INTERNAL'
          ? this.fetchBranch(tx, property.branchId)
          : Promise.resolve(null),
      ]);

      this.lifecyclePolicy.assertReopenEligibility({
        property,
        mode: params.mode,
        actorUserId: params.actorUserId,
        actorUser,
        access: params.access,
        branch,
      });

      if (property.version !== params.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${params.expectedVersion}, found ${property.version}.`,
        );
      }

      const saved = await tx.property.update({
        where: { id: property.id },
        data: {
          ...CLEAR_APPROVAL_AND_PUBLICATION_FIELDS,
          version: { increment: 1 },
        },
        include: PROPERTY_DETAIL_INCLUDE,
      });

      const reasonCode =
        property.publicationStatus === PublicationStatus.EXPIRED
          ? 'PROPERTY_REOPENED_FOR_RENEWAL'
          : 'PROPERTY_REOPENED';

      await tx.propertyStatusHistory.create({
        data: {
          propertyId: saved.id,
          actorType: StatusHistoryActorType.USER,
          changedByUserId: params.actorUserId,
          fromPublicationStatus: property.publicationStatus,
          toPublicationStatus: PublicationStatus.DRAFT,
          fromTransactionStatus: property.transactionStatus,
          toTransactionStatus: TransactionStatus.NONE,
          reasonCode,
          reasonDetail: params.reason ?? 'Property reopened to DRAFT',
          metadata: {
            branchId: saved.branchId,
            preservedExpiryCycleSeq: saved.expiryCycleSeq,
            version: saved.version,
          },
        },
      });

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: reasonCode,
          targetType: 'PROPERTY',
          targetId: saved.id,
          metadata: {
            propertyCode: saved.propertyCode,
            branchId: saved.branchId,
            fromPublicationStatus: property.publicationStatus,
            fromTransactionStatus: property.transactionStatus,
            preservedExpiryCycleSeq: saved.expiryCycleSeq,
            version: saved.version,
          },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: requestMetaOrNull(params.requestMeta),
        },
        tx,
      );

      return saved;
    });
  }

  private async updateSoldShowcasePreferenceInTx(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly dto: UpdateSoldShowcasePreferenceDto;
    readonly mode: 'OWNER' | 'INTERNAL';
    readonly access?: Awaited<
      ReturnType<AuthorizationService['getBranchScopedAssignments']>
    >;
    readonly requestMeta?: RequestMeta;
  }) {
    const reason = normalizeOptionalText(params.dto.reason, 'reason', 500);

    return this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, params.propertyId);

      if (params.mode === 'OWNER') {
        const actor = await tx.user.findUnique({
          where: { id: params.actorUserId },
          select: {
            id: true,
            userCategory: true,
            status: true,
            deletedAt: true,
          },
        });
        this.accessPolicy.assertActiveCustomerActor(actor);
        this.accessPolicy.assertCustomerOwnsActiveProperty(
          property,
          params.actorUserId,
        );
      } else {
        if (property.deletedAt !== null) {
          throw new ConflictException(
            'Soft-deleted property cannot update showcase preference.',
          );
        }
        const branch = await this.fetchBranch(tx, property.branchId);
        if (!params.access) {
          throw new ForbiddenException('Internal access context required.');
        }
        this.accessPolicy.assertInternalBranchPermission(
          params.access,
          'property:withdraw:any',
          property.branchId,
          branch,
        );
      }

      if (
        property.purpose !== ListingPurpose.SALE ||
        property.transactionStatus !== TransactionStatus.SOLD
      ) {
        throw new ConflictException(
          'Sold showcase preference applies strictly to SOLD SALE properties.',
        );
      }

      if (property.version !== params.dto.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${params.dto.expectedVersion}, found ${property.version}.`,
        );
      }

      const nextAllow = params.dto.allowPublicSoldShowcase;
      const shouldWithdrawFromShowcase =
        !nextAllow &&
        property.publicationStatus === PublicationStatus.PUBLISHED;

      const saved = await tx.property.update({
        where: { id: property.id },
        data: {
          allowPublicSoldShowcase: nextAllow,
          ...(shouldWithdrawFromShowcase
            ? {
                publicationStatus: PublicationStatus.WITHDRAWN,
                isFeatured: false,
                featuredRank: null,
                featuredUntil: null,
              }
            : {}),
          version: { increment: 1 },
        },
        include: PROPERTY_DETAIL_INCLUDE,
      });

      if (shouldWithdrawFromShowcase) {
        await tx.propertyStatusHistory.create({
          data: {
            propertyId: saved.id,
            actorType: StatusHistoryActorType.USER,
            changedByUserId: params.actorUserId,
            fromPublicationStatus: PublicationStatus.PUBLISHED,
            toPublicationStatus: PublicationStatus.WITHDRAWN,
            fromTransactionStatus: TransactionStatus.SOLD,
            toTransactionStatus: TransactionStatus.SOLD,
            reasonCode: 'SOLD_SHOWCASE_OPT_OUT',
            reasonDetail: reason ?? 'Sold showcase opted out',
            metadata: {
              branchId: saved.branchId,
              version: saved.version,
            },
          },
        });
      }

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: shouldWithdrawFromShowcase
            ? 'PROPERTY_SOLD_SHOWCASE_OPTED_OUT'
            : 'PROPERTY_SOLD_SHOWCASE_PREFERENCE_UPDATED',
          targetType: 'PROPERTY',
          targetId: saved.id,
          metadata: {
            propertyCode: saved.propertyCode,
            branchId: saved.branchId,
            allowPublicSoldShowcase: nextAllow,
            withdrawnFromShowcase: shouldWithdrawFromShowcase,
            version: saved.version,
          },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: requestMetaOrNull(params.requestMeta),
        },
        tx,
      );

      return saved;
    });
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
}

function requestMetaOrNull(meta?: RequestMeta): string | null {
  return meta?.userAgent ?? null;
}
