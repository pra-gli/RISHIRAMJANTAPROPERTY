import type { Prisma } from '../../../generated/prisma/client.js';
import {
  PublicationStatus,
  StatusHistoryActorType,
  TransactionStatus,
} from '../../../generated/prisma/enums.js';
import type { MaterialEditTransitionEffect } from './property-lifecycle.policy.js';

export const CLEAR_APPROVAL_AND_PUBLICATION_FIELDS = {
  publicationStatus: PublicationStatus.DRAFT,
  transactionStatus: TransactionStatus.NONE,
  submittedAt: null,
  submittedByUserId: null,
  approvedAt: null,
  approvedByUserId: null,
  approvedReviewId: null,
  publishedAt: null,
  publishedByUserId: null,
  expiresAt: null,
  expiryReminder14dQueuedAt: null,
  expiryReminder7dQueuedAt: null,
  isFeatured: false,
  featuredRank: null,
  featuredUntil: null,
} as const;

export const CLEAR_REJECTION_FIELDS = {
  publicationStatus: PublicationStatus.DRAFT,
  transactionStatus: TransactionStatus.NONE,
  approvedAt: null,
  approvedByUserId: null,
  approvedReviewId: null,
} as const;

/**
 * Returns Prisma Property update fields for REOPEN_REJECTED_TO_DRAFT or REAPPROVE_TO_DRAFT.
 */
export function buildPropertyTransitionResetData(
  effect: MaterialEditTransitionEffect,
): Prisma.PropertyUncheckedUpdateInput {
  if (effect === 'REOPEN_REJECTED_TO_DRAFT') {
    return { ...CLEAR_REJECTION_FIELDS };
  }
  if (effect === 'REAPPROVE_TO_DRAFT') {
    return { ...CLEAR_APPROVAL_AND_PUBLICATION_FIELDS };
  }
  return {};
}

/**
 * Records PropertyStatusHistory and cancels unclaimed PENDING outbox reminders when a
 * material edit reverts an active listing back to DRAFT (called AFTER parent Property update).
 */
export async function finalizeMaterialEditTransitionSideEffects(params: {
  readonly tx: Prisma.TransactionClient;
  readonly effect: MaterialEditTransitionEffect;
  readonly propertyId: string;
  readonly actorUserId: string;
  readonly fromPublicationStatus: PublicationStatus;
  readonly fromTransactionStatus: TransactionStatus;
  readonly expiryCycleSeq: number;
  readonly detail: string;
}): Promise<void> {
  const {
    tx,
    effect,
    propertyId,
    actorUserId,
    fromPublicationStatus,
    fromTransactionStatus,
    expiryCycleSeq,
    detail,
  } = params;

  if (effect === 'IN_PLACE') {
    return;
  }

  const reasonCode =
    effect === 'REOPEN_REJECTED_TO_DRAFT'
      ? 'REJECTED_LISTING_REOPENED_FOR_EDIT'
      : 'MATERIAL_EDIT_REAPPROVAL_REQUIRED';

  await tx.propertyStatusHistory.create({
    data: {
      propertyId,
      actorType: StatusHistoryActorType.USER,
      changedByUserId: actorUserId,
      fromPublicationStatus,
      toPublicationStatus: PublicationStatus.DRAFT,
      fromTransactionStatus,
      toTransactionStatus: TransactionStatus.NONE,
      reasonCode,
      reasonDetail: detail,
    },
  });

  if (effect === 'REAPPROVE_TO_DRAFT' && expiryCycleSeq >= 1) {
    await tx.notificationOutbox.updateMany({
      where: {
        propertyId,
        expiryCycleSeq,
        status: 'PENDING',
      },
      data: {
        status: 'CANCELLED',
        cancelledAt: new Date(),
        cancelledReason: 'MATERIAL_EDIT_REAPPROVAL_REQUIRED',
      },
    });
  }
}
