import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import {
  ListingPurpose,
  PublicationStatus,
  ReviewDecision,
  TransactionStatus,
} from '../../../generated/prisma/enums.js';
import type { BranchScopedAccess } from '../../authorization/authorization.service.js';
import {
  PropertyAccessPolicy,
  type PolicyActorUserRecord,
  type PolicyBranchRecord,
  type PolicyPropertyState,
} from './property-access.policy.js';

export interface SubmissionOwnerRecord extends PolicyActorUserRecord {
  readonly phoneVerifiedAt: Date | null;
}

export interface SubmissionCompletenessFacts {
  readonly hasValidAddress: boolean;
  readonly requiresLandMeasurement: boolean;
  readonly requiresBuiltUpMeasurement: boolean;
  readonly landParcelCount: number;
  readonly hasPositiveLandArea: boolean;
  readonly hasPositiveBuiltUpArea: boolean;
  readonly isPriceUnitCompatible: boolean;
  readonly hasProcessedSubmissionImage: boolean;
  readonly hasApprovedPublicationImage: boolean;
  readonly hasNonRejectedPrimaryOwnershipDoc: boolean;
  readonly hasVerifiedPrimaryOwnershipDoc: boolean;
  readonly hasVerifiedAuthorizationLetter: boolean;
}

export interface LifecyclePropertySnapshot extends PolicyPropertyState {
  readonly createdByUserId: string;
  readonly submittedByUserId: string | null;
  readonly purpose: ListingPurpose;
  readonly approvedReviewId: string | null;
  readonly expiresAt: Date | null;
  readonly allowPublicSoldShowcase: boolean;
}

export type ReviewTransitionAction =
  'START_REVIEW' | 'REQUEST_CHANGES' | 'REJECT' | 'APPROVE';

export type MaterialEditTransitionEffect =
  'IN_PLACE' | 'REOPEN_REJECTED_TO_DRAFT' | 'REAPPROVE_TO_DRAFT';

const NON_BLOCKED_DEAL_STATUSES = new Set<TransactionStatus>([
  TransactionStatus.IN_NEGOTIATION,
  TransactionStatus.UNDER_OFFER,
]);

const TERMINAL_OR_ACTIVE_DEAL_STATUSES = new Set<TransactionStatus>([
  TransactionStatus.IN_NEGOTIATION,
  TransactionStatus.UNDER_OFFER,
  TransactionStatus.SOLD,
  TransactionStatus.LEASED,
]);

const MATERIAL_REAPPROVAL_PUBLICATION_STATUSES = new Set<PublicationStatus>([
  PublicationStatus.APPROVED,
  PublicationStatus.PUBLISHED,
  PublicationStatus.PAUSED,
]);

const KATHMANDU_MONTH_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kathmandu',
  year: 'numeric',
  month: '2-digit',
});

@Injectable()
export class PropertyLifecyclePolicy {
  constructor(
    @Inject(PropertyAccessPolicy)
    private readonly accessPolicy: PropertyAccessPolicy,
  ) {}

  /**
   * Formats a sale completion timestamp into YYYY-MM strictly in Asia/Kathmandu time
   * to match PostgreSQL chk_properties_sold_leased_timestamps.
   */
  formatPublicSoldMonthInKathmandu(soldAt: Date): string {
    const parts = KATHMANDU_MONTH_FORMATTER.formatToParts(soldAt);
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    if (!year || !month) {
      throw new BadRequestException('Invalid soldAt timestamp.');
    }
    return `${year}-${month}`;
  }

  /**
   * D3.3-1 submission policy foundation:
   * - Self-service: active non-deleted CUSTOMER owner + verified phone + declaration.
   * - Assisted: active branch-scoped `property:submit:on_behalf` + active owner
   *   (phone verification NOT mandatory) + VERIFIED AUTHORIZATION_LETTER + declaration.
   * - Enforces PropertyType-driven measurements, valid address, processed media, and primary ownership doc.
   */
  assertSubmissionEligibility(params: {
    readonly property: LifecyclePropertySnapshot | null;
    readonly mode: 'SELF' | 'ASSISTED';
    readonly actorUserId: string;
    readonly actorUser: SubmissionOwnerRecord | null;
    readonly ownerUser: SubmissionOwnerRecord | null;
    readonly access?: BranchScopedAccess;
    readonly branch?: PolicyBranchRecord | null;
    readonly declarationAccepted: boolean;
    readonly completeness: SubmissionCompletenessFacts;
  }): void {
    const {
      property,
      mode,
      actorUserId,
      actorUser,
      ownerUser,
      access,
      branch,
      declarationAccepted,
      completeness,
    } = params;

    if (mode === 'SELF') {
      this.accessPolicy.assertActiveCustomerActor(actorUser);
      this.accessPolicy.assertCustomerOwnsActiveProperty(property, actorUserId);

      if (!actorUser?.phoneVerifiedAt) {
        throw new ForbiddenException(
          'A verified phone number is required before self-service listing submission.',
        );
      }

      if (!declarationAccepted) {
        throw new BadRequestException(
          'Owner accuracy confirmation declaration is required to submit.',
        );
      }
    } else {
      if (!property) {
        throw new ConflictException('Property not found.');
      }
      if (property.deletedAt !== null) {
        throw new ConflictException(
          'Soft-deleted property cannot be submitted.',
        );
      }
      if (!access) {
        throw new ForbiddenException('Internal access context required.');
      }
      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:submit:on_behalf',
        property.branchId,
        branch ?? null,
      );
      this.accessPolicy.assertActiveTargetOwner(ownerUser);

      if (!completeness.hasVerifiedAuthorizationLetter) {
        throw new ConflictException(
          'A VERIFIED AUTHORIZATION_LETTER document is required for assisted submission.',
        );
      }

      if (!declarationAccepted) {
        throw new BadRequestException(
          'Assisted submission authorization declaration is required.',
        );
      }
    }

    if (
      property.publicationStatus !== PublicationStatus.DRAFT ||
      property.transactionStatus !== TransactionStatus.NONE
    ) {
      throw new ConflictException(
        `Only DRAFT/NONE listings can be submitted (found ${property.publicationStatus}/${property.transactionStatus}).`,
      );
    }

    this.assertCoreCompletenessForSubmission(completeness);
  }

  private assertCoreCompletenessForSubmission(
    completeness: SubmissionCompletenessFacts,
  ): void {
    if (!completeness.hasValidAddress) {
      throw new BadRequestException(
        'A valid PropertyAddress is required before submission.',
      );
    }

    if (completeness.requiresLandMeasurement) {
      if (
        completeness.landParcelCount < 1 ||
        !completeness.hasPositiveLandArea
      ) {
        throw new BadRequestException(
          'At least one valid LandParcel with positive area is required for this PropertyType.',
        );
      }
    } else if (
      completeness.requiresBuiltUpMeasurement &&
      completeness.landParcelCount > 0
    ) {
      throw new BadRequestException(
        'Land parcels are not permitted for unit-only PropertyTypes.',
      );
    }

    if (
      completeness.requiresBuiltUpMeasurement &&
      !completeness.hasPositiveBuiltUpArea
    ) {
      throw new BadRequestException(
        'Positive builtUpAreaSqFeet is required for this PropertyType.',
      );
    }

    if (!completeness.isPriceUnitCompatible) {
      throw new BadRequestException(
        'Asking price unit is incompatible with the property measurements or purpose.',
      );
    }

    if (!completeness.hasProcessedSubmissionImage) {
      throw new BadRequestException(
        'At least one EXIF-stripped PROCESSED property image is required before submission.',
      );
    }

    if (!completeness.hasNonRejectedPrimaryOwnershipDoc) {
      throw new BadRequestException(
        'At least one non-rejected primary ownership document (LALPURJA or OWNERSHIP_DEED) is required before submission.',
      );
    }
  }

  /**
   * Review transition and conflict-of-interest guard:
   * - Owner cannot start, request changes, reject, or approve own listing.
   * - Approver cannot be creator, assisted submitter, or active assigned broker.
   * - Approval requires APPROVED image, VERIFIED primary ownership doc, address, and measurements.
   */
  assertReviewTransitionEligibility(params: {
    readonly action: ReviewTransitionAction;
    readonly property: LifecyclePropertySnapshot;
    readonly actorUserId: string;
    readonly access: BranchScopedAccess;
    readonly branch: PolicyBranchRecord | null;
    readonly hasOpenReview: boolean;
    readonly isActorAssignedBroker?: boolean;
    readonly reasonText?: string | null;
    readonly completeness?: Pick<
      SubmissionCompletenessFacts,
      | 'hasValidAddress'
      | 'hasApprovedPublicationImage'
      | 'hasVerifiedPrimaryOwnershipDoc'
      | 'requiresLandMeasurement'
      | 'requiresBuiltUpMeasurement'
      | 'hasPositiveLandArea'
      | 'hasPositiveBuiltUpArea'
    >;
  }): void {
    const {
      action,
      property,
      actorUserId,
      access,
      branch,
      hasOpenReview,
      isActorAssignedBroker = false,
      reasonText,
      completeness,
    } = params;

    if (property.deletedAt !== null) {
      throw new ConflictException(
        'Soft-deleted property cannot undergo review transitions.',
      );
    }

    const permissionMap: Record<ReviewTransitionAction, string> = {
      START_REVIEW: 'property:review:start',
      REQUEST_CHANGES: 'property:review:request_changes',
      REJECT: 'property:reject',
      APPROVE: 'property:approve',
    };

    this.accessPolicy.assertInternalBranchPermission(
      access,
      permissionMap[action],
      property.branchId,
      branch,
    );

    if (property.ownerUserId === actorUserId) {
      throw new ForbiddenException(
        'Property owner cannot review or decide their own listing.',
      );
    }

    if (action === 'START_REVIEW') {
      if (
        property.publicationStatus !== PublicationStatus.SUBMITTED ||
        property.transactionStatus !== TransactionStatus.NONE
      ) {
        throw new ConflictException(
          'Only SUBMITTED/NONE properties can enter UNDER_REVIEW.',
        );
      }
      if (hasOpenReview) {
        throw new ConflictException(
          'An open review cycle already exists for this property.',
        );
      }
      return;
    }

    if (
      property.publicationStatus !== PublicationStatus.UNDER_REVIEW ||
      property.transactionStatus !== TransactionStatus.NONE
    ) {
      throw new ConflictException(
        'Property must be in UNDER_REVIEW/NONE to decide an open review.',
      );
    }

    if (!hasOpenReview) {
      throw new ConflictException('No open review cycle found to decide.');
    }

    if (action === 'REQUEST_CHANGES' || action === 'REJECT') {
      if (!reasonText || reasonText.trim().length === 0) {
        throw new BadRequestException(
          `A non-empty reason is required for ${action === 'REJECT' ? ReviewDecision.REJECTED : ReviewDecision.CHANGES_REQUESTED}.`,
        );
      }
      return;
    }

    // Strict Conflict-of-Interest guard for APPROVE
    if (
      (property.createdByUserId !== property.ownerUserId &&
        actorUserId === property.createdByUserId) ||
      (property.submittedByUserId !== null &&
        property.submittedByUserId !== property.ownerUserId &&
        actorUserId === property.submittedByUserId) ||
      isActorAssignedBroker
    ) {
      throw new ForbiddenException(
        'Conflict of interest: assisted creators, submitters, or assigned brokers cannot approve this listing.',
      );
    }

    if (
      !completeness ||
      !completeness.hasValidAddress ||
      !completeness.hasApprovedPublicationImage ||
      !completeness.hasVerifiedPrimaryOwnershipDoc ||
      (completeness.requiresLandMeasurement &&
        !completeness.hasPositiveLandArea) ||
      (completeness.requiresBuiltUpMeasurement &&
        !completeness.hasPositiveBuiltUpArea)
    ) {
      throw new ConflictException(
        'Approval requires valid address, measurements, at least one APPROVED image, and a VERIFIED primary ownership document.',
      );
    }
  }

  /**
   * Separates review approval from public publication (`APPROVED -> PUBLISHED`)
   * and governs re-publication of opted-in `WITHDRAWN + SOLD` showcases.
   */
  assertPublicationEligibility(params: {
    readonly property: LifecyclePropertySnapshot;
    readonly access: BranchScopedAccess;
    readonly branch: PolicyBranchRecord | null;
    readonly hasApprovedPublicationImage: boolean;
  }): void {
    const { property, access, branch, hasApprovedPublicationImage } = params;

    if (property.deletedAt !== null) {
      throw new ConflictException('Soft-deleted property cannot be published.');
    }

    this.accessPolicy.assertInternalBranchPermission(
      access,
      'property:publish',
      property.branchId,
      branch,
    );

    if (!property.approvedReviewId) {
      throw new ConflictException(
        'Property cannot be published without an approved review cycle.',
      );
    }

    const isApprovedAvailable =
      property.publicationStatus === PublicationStatus.APPROVED &&
      property.transactionStatus === TransactionStatus.AVAILABLE;

    const isSoldShowcaseRepublish =
      property.publicationStatus === PublicationStatus.WITHDRAWN &&
      property.transactionStatus === TransactionStatus.SOLD &&
      property.purpose === ListingPurpose.SALE &&
      property.allowPublicSoldShowcase === true;

    if (!isApprovedAvailable && !isSoldShowcaseRepublish) {
      throw new ConflictException(
        `Property in state ${property.publicationStatus}/${property.transactionStatus} is not eligible for publication.`,
      );
    }

    if (!hasApprovedPublicationImage) {
      throw new ConflictException(
        'At least one APPROVED processed image is required before publication.',
      );
    }
  }

  /**
   * Governs `PAUSED -> PUBLISHED` administrative resumption (`property:publish`).
   */
  assertUnpauseEligibility(params: {
    readonly property: LifecyclePropertySnapshot;
    readonly access: BranchScopedAccess;
    readonly branch: PolicyBranchRecord | null;
    readonly now: Date;
  }): void {
    const { property, access, branch, now } = params;

    if (property.deletedAt !== null) {
      throw new ConflictException('Soft-deleted property cannot be resumed.');
    }

    this.accessPolicy.assertInternalBranchPermission(
      access,
      'property:publish',
      property.branchId,
      branch,
    );

    if (
      property.publicationStatus !== PublicationStatus.PAUSED ||
      (property.transactionStatus !== TransactionStatus.AVAILABLE &&
        !NON_BLOCKED_DEAL_STATUSES.has(property.transactionStatus))
    ) {
      throw new ConflictException(
        `Property in state ${property.publicationStatus}/${property.transactionStatus} cannot be unpaused.`,
      );
    }

    if (!property.approvedReviewId) {
      throw new ConflictException('Approved review is required to unpause.');
    }

    if (
      property.transactionStatus === TransactionStatus.AVAILABLE &&
      (!property.expiresAt || property.expiresAt <= now)
    ) {
      throw new ConflictException(
        'Cannot unpause an expired listing; reopen for renewal first.',
      );
    }
  }

  /**
   * D3.3-2 reopening policy (`WITHDRAWN + OFF_MARKET`, `EXPIRED + OFF_MARKET`,
   * or `REJECTED + NONE` -> `DRAFT + NONE`). Never permitted for `SOLD`/`LEASED` or active deals.
   */
  assertReopenEligibility(params: {
    readonly property: LifecyclePropertySnapshot | null;
    readonly mode: 'OWNER' | 'INTERNAL';
    readonly actorUserId: string;
    readonly actorUser?: PolicyActorUserRecord | null;
    readonly access?: BranchScopedAccess;
    readonly branch?: PolicyBranchRecord | null;
  }): void {
    const { property, mode, actorUserId, actorUser, access, branch } = params;

    if (mode === 'OWNER') {
      this.accessPolicy.assertActiveCustomerActor(actorUser ?? null);
      this.accessPolicy.assertCustomerOwnsActiveProperty(property, actorUserId);
    } else {
      if (!property) {
        throw new ConflictException('Property not found.');
      }
      if (property.deletedAt !== null) {
        throw new ConflictException(
          'Soft-deleted property cannot be reopened.',
        );
      }
      if (!access) {
        throw new ForbiddenException('Internal access context required.');
      }
      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:create:on_behalf',
        property.branchId,
        branch ?? null,
      );
    }

    if (TERMINAL_OR_ACTIVE_DEAL_STATUSES.has(property.transactionStatus)) {
      throw new ConflictException(
        `Listings in transaction status ${property.transactionStatus} cannot be reopened to DRAFT.`,
      );
    }

    const isEligibleWithdrawn =
      property.publicationStatus === PublicationStatus.WITHDRAWN &&
      property.transactionStatus === TransactionStatus.OFF_MARKET;
    const isEligibleExpired =
      property.publicationStatus === PublicationStatus.EXPIRED &&
      property.transactionStatus === TransactionStatus.OFF_MARKET;
    const isEligibleRejected =
      property.publicationStatus === PublicationStatus.REJECTED &&
      property.transactionStatus === TransactionStatus.NONE;

    if (!isEligibleWithdrawn && !isEligibleExpired && !isEligibleRejected) {
      throw new ConflictException(
        `Property in state ${property.publicationStatus}/${property.transactionStatus} cannot be reopened to DRAFT.`,
      );
    }
  }

  /**
   * D3.3-3 active deal progression (`AVAILABLE <-> IN_NEGOTIATION <-> UNDER_OFFER`)
   * on `PUBLISHED` or `PAUSED` listings.
   */
  assertDealTransitionEligibility(params: {
    readonly property: LifecyclePropertySnapshot;
    readonly targetStatus: TransactionStatus;
    readonly access: BranchScopedAccess;
    readonly branch: PolicyBranchRecord | null;
    readonly reason?: string | null;
  }): void {
    const { property, targetStatus, access, branch, reason } = params;

    if (property.deletedAt !== null) {
      throw new ConflictException(
        'Soft-deleted property cannot change transaction status.',
      );
    }

    this.accessPolicy.assertInternalBranchPermission(
      access,
      'property:transaction:manage',
      property.branchId,
      branch,
    );

    if (
      property.publicationStatus !== PublicationStatus.PUBLISHED &&
      property.publicationStatus !== PublicationStatus.PAUSED
    ) {
      throw new ConflictException(
        'Active transaction status transitions require PUBLISHED or PAUSED publication status.',
      );
    }

    if (
      targetStatus !== TransactionStatus.AVAILABLE &&
      !NON_BLOCKED_DEAL_STATUSES.has(targetStatus)
    ) {
      throw new BadRequestException(
        `Invalid target transaction status ${targetStatus} for deal management; use deal closure for SOLD/LEASED.`,
      );
    }

    if (
      property.transactionStatus !== TransactionStatus.AVAILABLE &&
      !NON_BLOCKED_DEAL_STATUSES.has(property.transactionStatus)
    ) {
      throw new ConflictException(
        `Cannot transition transaction status from ${property.transactionStatus}.`,
      );
    }

    if (property.transactionStatus === targetStatus) {
      throw new ConflictException(
        `Property transaction status is already ${targetStatus}.`,
      );
    }

    if (
      NON_BLOCKED_DEAL_STATUSES.has(property.transactionStatus) &&
      targetStatus === TransactionStatus.AVAILABLE &&
      (!reason || reason.trim().length === 0)
    ) {
      throw new BadRequestException(
        'A non-empty cancellation reason is required when returning an active deal to AVAILABLE.',
      );
    }
  }

  /**
   * D3.3-3 deal closure policy:
   * - Strictly prohibits direct `AVAILABLE -> SOLD` or `AVAILABLE -> LEASED`.
   * - Must originate from `IN_NEGOTIATION` or `UNDER_OFFER` (`PUBLISHED` or `PAUSED`).
   * - Enforces purpose compatibility (`SALE` -> `SOLD`, `RENT`/`LEASE` -> `LEASED`).
   */
  assertDealClosureEligibility(params: {
    readonly property: LifecyclePropertySnapshot;
    readonly outcome: 'SOLD' | 'LEASED';
    readonly access: BranchScopedAccess;
    readonly branch: PolicyBranchRecord | null;
    readonly reason?: string | null;
  }): void {
    const { property, outcome, access, branch, reason } = params;

    if (property.deletedAt !== null) {
      throw new ConflictException(
        'Soft-deleted property cannot be closed as SOLD or LEASED.',
      );
    }

    this.accessPolicy.assertInternalBranchPermission(
      access,
      'property:transaction:close',
      property.branchId,
      branch,
    );

    if (
      property.publicationStatus !== PublicationStatus.PUBLISHED &&
      property.publicationStatus !== PublicationStatus.PAUSED
    ) {
      throw new ConflictException(
        'Only PUBLISHED or PAUSED listings can close an active deal.',
      );
    }

    if (!NON_BLOCKED_DEAL_STATUSES.has(property.transactionStatus)) {
      throw new ConflictException(
        `Direct deal closure from ${property.transactionStatus} is prohibited; listing must be IN_NEGOTIATION or UNDER_OFFER first.`,
      );
    }

    if (outcome === 'SOLD' && property.purpose !== ListingPurpose.SALE) {
      throw new BadRequestException('Only SALE listings can be marked SOLD.');
    }

    if (outcome === 'LEASED' && property.purpose === ListingPurpose.SALE) {
      throw new BadRequestException(
        'Only RENT or LEASE listings can be marked LEASED.',
      );
    }

    if (!reason || reason.trim().length === 0) {
      throw new BadRequestException(
        'A non-empty closure reason is required when marking a property SOLD or LEASED.',
      );
    }
  }

  /**
   * Pure material-edit reapproval rule for Stage 3.3.3 integration:
   * - Blocks edits in active/completed deal states, SUBMITTED, UNDER_REVIEW, WITHDRAWN, EXPIRED.
   * - Material edits on APPROVED/PUBLISHED/PAUSED (AVAILABLE) trigger reapproval back to DRAFT.
   */
  evaluateMaterialEditEffect(params: {
    readonly property: PolicyPropertyState;
    readonly isMaterialEdit: boolean;
  }): MaterialEditTransitionEffect {
    const { property, isMaterialEdit } = params;

    if (property.deletedAt !== null) {
      throw new ConflictException('Soft-deleted property cannot be modified.');
    }

    if (TERMINAL_OR_ACTIVE_DEAL_STATUSES.has(property.transactionStatus)) {
      throw new ConflictException(
        `Property cannot be modified while transaction status is ${property.transactionStatus}.`,
      );
    }

    if (property.publicationStatus === PublicationStatus.DRAFT) {
      return 'IN_PLACE';
    }

    if (property.publicationStatus === PublicationStatus.REJECTED) {
      return 'REOPEN_REJECTED_TO_DRAFT';
    }

    if (
      MATERIAL_REAPPROVAL_PUBLICATION_STATUSES.has(property.publicationStatus)
    ) {
      if (property.transactionStatus !== TransactionStatus.AVAILABLE) {
        throw new ConflictException(
          `Cannot modify property in ${property.publicationStatus}/${property.transactionStatus}.`,
        );
      }
      return isMaterialEdit ? 'REAPPROVE_TO_DRAFT' : 'IN_PLACE';
    }

    throw new ConflictException(
      `Property in publication status ${property.publicationStatus} cannot be edited directly.`,
    );
  }
}
