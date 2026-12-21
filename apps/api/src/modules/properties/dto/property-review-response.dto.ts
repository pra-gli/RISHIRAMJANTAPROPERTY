import type {
  ListingPurpose,
  PublicationStatus,
  ReviewDecision,
  StatusHistoryActorType,
  TransactionStatus,
} from '../../../generated/prisma/enums.js';

export type OwnerReviewPublicStatus = 'OPEN' | ReviewDecision | 'CLOSED';

export interface OwnerPropertyReviewSummaryDto {
  readonly id: string;
  readonly cycleNumber: number;
  readonly status: OwnerReviewPublicStatus;
  readonly decision: ReviewDecision | null;
  readonly ownerMessage: string | null;
  readonly decidedAt: string | null;
  readonly closedAt: string | null;
  readonly createdAt: string;
}

export interface InternalPropertyReviewDto {
  readonly id: string;
  readonly propertyId: string;
  readonly cycleNumber: number;
  readonly status: OwnerReviewPublicStatus;
  readonly previousReviewId: string | null;
  readonly assignedReviewerUserId: string | null;
  readonly decidedByUserId: string | null;
  readonly decision: ReviewDecision | null;
  readonly ownerMessage: string | null;
  readonly decisionReason: string | null;
  readonly internalNotes: string | null;
  readonly decidedAt: string | null;
  readonly closedAt: string | null;
  readonly closedReason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OwnerPropertyStatusHistoryDto {
  readonly id: string;
  readonly fromPublicationStatus: PublicationStatus | null;
  readonly toPublicationStatus: PublicationStatus;
  readonly fromTransactionStatus: TransactionStatus | null;
  readonly toTransactionStatus: TransactionStatus;
  readonly summary: string;
  readonly occurredAt: string;
}

export interface InternalPropertyStatusHistoryDto {
  readonly id: string;
  readonly propertyId: string;
  readonly actorType: StatusHistoryActorType;
  readonly changedByUserId: string | null;
  readonly systemActorCode: string | null;
  readonly fromPublicationStatus: PublicationStatus | null;
  readonly toPublicationStatus: PublicationStatus;
  readonly fromTransactionStatus: TransactionStatus | null;
  readonly toTransactionStatus: TransactionStatus;
  readonly reasonCode: string;
  readonly reasonDetail: string | null;
  readonly metadata: unknown;
  readonly createdAt: string;
}

export interface InternalReviewQueueItemDto {
  readonly propertyId: string;
  readonly propertyCode: string;
  readonly slug: string;
  readonly title: string;
  readonly branchId: string;
  readonly ownerUserId: string;
  readonly purpose: ListingPurpose;
  readonly publicationStatus: PublicationStatus;
  readonly transactionStatus: TransactionStatus;
  readonly version: number;
  readonly submittedAt: string | null;
  readonly currentOpenReview: {
    readonly id: string;
    readonly cycleNumber: number;
    readonly assignedReviewerUserId: string | null;
    readonly createdAt: string;
  } | null;
}

export interface OwnerReviewSelectRecord {
  readonly id: string;
  readonly cycleNumber: number;
  readonly decision: ReviewDecision | null;
  readonly ownerMessage: string | null;
  readonly decidedAt: Date | null;
  readonly closedAt: Date | null;
  readonly createdAt: Date;
}

export interface InternalReviewSelectRecord extends OwnerReviewSelectRecord {
  readonly propertyId: string;
  readonly previousReviewId: string | null;
  readonly assignedReviewerUserId: string | null;
  readonly decidedByUserId: string | null;
  readonly decisionReason: string | null;
  readonly internalNotes: string | null;
  readonly closedReason: string | null;
  readonly updatedAt: Date;
}

export interface OwnerStatusHistorySelectRecord {
  readonly id: string;
  readonly fromPublicationStatus: PublicationStatus | null;
  readonly toPublicationStatus: PublicationStatus;
  readonly fromTransactionStatus: TransactionStatus | null;
  readonly toTransactionStatus: TransactionStatus;
  readonly reasonCode: string;
  readonly createdAt: Date;
}

export interface InternalStatusHistorySelectRecord extends OwnerStatusHistorySelectRecord {
  readonly propertyId: string;
  readonly actorType: StatusHistoryActorType;
  readonly changedByUserId: string | null;
  readonly systemActorCode: string | null;
  readonly reasonDetail: string | null;
  readonly metadata: unknown;
}

export interface ReviewQueueSelectRecord {
  readonly id: string;
  readonly propertyCode: string;
  readonly slug: string;
  readonly title: string;
  readonly branchId: string;
  readonly ownerUserId: string;
  readonly purpose: ListingPurpose;
  readonly publicationStatus: PublicationStatus;
  readonly transactionStatus: TransactionStatus;
  readonly version: number;
  readonly submittedAt: Date | null;
  readonly reviews: readonly {
    readonly id: string;
    readonly cycleNumber: number;
    readonly assignedReviewerUserId: string | null;
    readonly createdAt: Date;
  }[];
}

export const OWNER_REVIEW_SELECT = {
  id: true,
  cycleNumber: true,
  decision: true,
  ownerMessage: true,
  decidedAt: true,
  closedAt: true,
  createdAt: true,
} as const;

export const INTERNAL_REVIEW_SELECT = {
  ...OWNER_REVIEW_SELECT,
  propertyId: true,
  previousReviewId: true,
  assignedReviewerUserId: true,
  decidedByUserId: true,
  decisionReason: true,
  internalNotes: true,
  closedReason: true,
  updatedAt: true,
} as const;

export const OWNER_STATUS_HISTORY_SELECT = {
  id: true,
  fromPublicationStatus: true,
  toPublicationStatus: true,
  fromTransactionStatus: true,
  toTransactionStatus: true,
  reasonCode: true,
  createdAt: true,
} as const;

export const INTERNAL_STATUS_HISTORY_SELECT = {
  ...OWNER_STATUS_HISTORY_SELECT,
  propertyId: true,
  actorType: true,
  changedByUserId: true,
  systemActorCode: true,
  reasonDetail: true,
  metadata: true,
} as const;

/**
 * Closed allowlist mapping internal reason codes to owner-safe status descriptions.
 * Never echoes raw reasonDetail, internal notes, actor IDs, or operational metadata.
 */
const OWNER_SAFE_HISTORY_DESCRIPTIONS: Readonly<Record<string, string>> = {
  PROPERTY_DRAFT_CREATED: 'Property draft created.',
  PROPERTY_DRAFT_CREATED_ON_BEHALF:
    'Property draft created through assisted brokerage service.',
  PROPERTY_DRAFT_UPDATED: 'Property draft details updated.',
  PROPERTY_DRAFT_REOPENED_FROM_REJECTED:
    'Property reopened as draft for updates.',
  PROPERTY_PARCELS_UPDATED: 'Land parcel measurements updated.',
  PROPERTY_AMENITIES_UPDATED: 'Property amenities updated.',
  PROPERTY_SOFT_DELETED: 'Property listing archived.',
  PROPERTY_SOFT_DELETE_RESTORED: 'Property listing restored to draft.',
  PROPERTY_SUBMITTED: 'Listing submitted for administrative review.',
  PROPERTY_SUBMITTED_ON_BEHALF:
    'Listing submitted for administrative review via authorized brokerage support.',
  REVIEW_STARTED: 'Administrative review started.',
  REVIEW_CHANGES_REQUESTED:
    'Changes were requested before the listing can proceed.',
  REVIEW_REJECTED: 'Listing was not approved during review.',
  REVIEW_APPROVED: 'Listing review approved.',
  PROPERTY_PUBLISHED: 'Listing published to the marketplace.',
  LISTING_PAUSED: 'Listing temporarily paused.',
  LISTING_UNPAUSED: 'Listing resumed on the marketplace.',
  OWNER_WITHDRAWN: 'Listing withdrawn by property owner.',
  ADMIN_WITHDRAWN: 'Listing withdrawn from active marketplace.',
  MATERIAL_EDIT_REAPPROVAL_REQUIRED:
    'Material listing changes require a fresh review.',
  PROPERTY_REOPENED: 'Listing reopened to draft for renewal.',
  PROPERTY_REOPENED_FOR_RENEWAL: 'Listing reopened to draft for renewal.',
  LISTING_EXPIRED: 'Listing expired after its active publication window.',
  TRANSACTION_STATUS_CHANGED: 'Listing deal status updated.',
  DEAL_CANCELLED_TO_AVAILABLE: 'Listing returned to available status.',
  DEAL_CLOSED_SOLD: 'Listing marked as sold.',
  DEAL_CLOSED_LEASED: 'Listing marked as leased.',
  SOLD_SHOWCASE_OPT_OUT: 'Public sold showcase visibility turned off.',
  SOLD_SHOWCASE_REPUBLISHED: 'Sold showcase listing published.',
};

function resolveReviewPublicStatus(
  record: Pick<OwnerReviewSelectRecord, 'decision' | 'closedAt'>,
): OwnerReviewPublicStatus {
  if (record.decision !== null) {
    return record.decision;
  }
  if (record.closedAt !== null) {
    return 'CLOSED';
  }
  return 'OPEN';
}

function toOwnerSafeHistorySummary(
  record: Pick<
    OwnerStatusHistorySelectRecord,
    'reasonCode' | 'toPublicationStatus'
  >,
): string {
  const mapped = OWNER_SAFE_HISTORY_DESCRIPTIONS[record.reasonCode];
  if (mapped) {
    return mapped;
  }
  return `Listing transitioned to ${record.toPublicationStatus}.`;
}

/**
 * Runtime-enforced explicit field mappers that prevent Prisma entity leaks or
 * unintended nested property exposure.
 */
export const PropertyReviewResponseMapper = {
  toOwnerSummary(
    record: OwnerReviewSelectRecord,
  ): OwnerPropertyReviewSummaryDto {
    return {
      id: record.id,
      cycleNumber: record.cycleNumber,
      status: resolveReviewPublicStatus(record),
      decision: record.decision,
      ownerMessage: record.ownerMessage ?? null,
      decidedAt: record.decidedAt ? record.decidedAt.toISOString() : null,
      closedAt: record.closedAt ? record.closedAt.toISOString() : null,
      createdAt: record.createdAt.toISOString(),
    };
  },

  toInternal(record: InternalReviewSelectRecord): InternalPropertyReviewDto {
    return {
      id: record.id,
      propertyId: record.propertyId,
      cycleNumber: record.cycleNumber,
      status: resolveReviewPublicStatus(record),
      previousReviewId: record.previousReviewId,
      assignedReviewerUserId: record.assignedReviewerUserId,
      decidedByUserId: record.decidedByUserId,
      decision: record.decision,
      ownerMessage: record.ownerMessage ?? null,
      decisionReason: record.decisionReason,
      internalNotes: record.internalNotes,
      decidedAt: record.decidedAt ? record.decidedAt.toISOString() : null,
      closedAt: record.closedAt ? record.closedAt.toISOString() : null,
      closedReason: record.closedReason,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  },

  toQueueItem(record: ReviewQueueSelectRecord): InternalReviewQueueItemDto {
    const openReview = record.reviews[0] ?? null;
    return {
      propertyId: record.id,
      propertyCode: record.propertyCode,
      slug: record.slug,
      title: record.title,
      branchId: record.branchId,
      ownerUserId: record.ownerUserId,
      purpose: record.purpose,
      publicationStatus: record.publicationStatus,
      transactionStatus: record.transactionStatus,
      version: record.version,
      submittedAt: record.submittedAt ? record.submittedAt.toISOString() : null,
      currentOpenReview: openReview
        ? {
            id: openReview.id,
            cycleNumber: openReview.cycleNumber,
            assignedReviewerUserId: openReview.assignedReviewerUserId,
            createdAt: openReview.createdAt.toISOString(),
          }
        : null,
    };
  },
} as const;

export const PropertyStatusHistoryResponseMapper = {
  toOwner(
    record: OwnerStatusHistorySelectRecord,
  ): OwnerPropertyStatusHistoryDto {
    return {
      id: record.id,
      fromPublicationStatus: record.fromPublicationStatus,
      toPublicationStatus: record.toPublicationStatus,
      fromTransactionStatus: record.fromTransactionStatus,
      toTransactionStatus: record.toTransactionStatus,
      summary: toOwnerSafeHistorySummary(record),
      occurredAt: record.createdAt.toISOString(),
    };
  },

  toInternal(
    record: InternalStatusHistorySelectRecord,
  ): InternalPropertyStatusHistoryDto {
    return {
      id: record.id,
      propertyId: record.propertyId,
      actorType: record.actorType,
      changedByUserId: record.changedByUserId,
      systemActorCode: record.systemActorCode,
      fromPublicationStatus: record.fromPublicationStatus,
      toPublicationStatus: record.toPublicationStatus,
      fromTransactionStatus: record.fromTransactionStatus,
      toTransactionStatus: record.toTransactionStatus,
      reasonCode: record.reasonCode,
      reasonDetail: record.reasonDetail,
      metadata: record.metadata,
      createdAt: record.createdAt.toISOString(),
    };
  },
} as const;
