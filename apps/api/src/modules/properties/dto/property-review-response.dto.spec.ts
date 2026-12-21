import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';
import {
  PublicationStatus,
  ReviewDecision,
  StatusHistoryActorType,
  TransactionStatus,
} from '../../../generated/prisma/enums.js';
import {
  ClosePropertyDealDto,
  ListReviewQueueQueryDto,
  PropertyHistoryQueryDto,
  PropertyReviewsQueryDto,
  ReviewDecisionWithOwnerMessageDto,
  SubmitPropertyDto,
} from './property-review-history.dto.js';
import {
  OWNER_REVIEW_SELECT,
  OWNER_STATUS_HISTORY_SELECT,
  PropertyReviewResponseMapper,
  PropertyStatusHistoryResponseMapper,
} from './property-review-response.dto.js';

describe('Stage 3.3.2 DTO validation and runtime response separation', () => {
  it('validates bounded pagination and lifecycle request DTO contracts', () => {
    const validReviewsQuery = plainToInstance(PropertyReviewsQueryDto, {
      page: '2',
      limit: '50',
    });
    expect(validateSync(validReviewsQuery)).toHaveLength(0);
    expect(validReviewsQuery.page).toBe(2);
    expect(validReviewsQuery.limit).toBe(50);

    // Bounded pagination limits (1..100)
    const oversizedHistory = plainToInstance(PropertyHistoryQueryDto, {
      limit: '101',
    });
    expect(validateSync(oversizedHistory).length).toBeGreaterThan(0);

    const zeroPage = plainToInstance(PropertyReviewsQueryDto, { page: '0' });
    expect(validateSync(zeroPage).length).toBeGreaterThan(0);

    // Queue status allows only SUBMITTED or UNDER_REVIEW; strict boolean on assignedToMe
    const invalidQueueStatus = plainToInstance(ListReviewQueueQueryDto, {
      status: PublicationStatus.PUBLISHED,
    });
    expect(validateSync(invalidQueueStatus).length).toBeGreaterThan(0);

    const invalidAssignedBool = plainToInstance(ListReviewQueueQueryDto, {
      assignedToMe: 'yes',
    });
    expect(validateSync(invalidAssignedBool).length).toBeGreaterThan(0);

    // Submission declaration must strictly be true
    const rejectedSubmit = plainToInstance(SubmitPropertyDto, {
      expectedVersion: 1,
      confirmAccuracyDeclaration: false,
    });
    expect(validateSync(rejectedSubmit).length).toBeGreaterThan(0);

    // Request changes / reject requires both decisionReason and ownerMessage
    const missingOwnerMessage = plainToInstance(
      ReviewDecisionWithOwnerMessageDto,
      {
        expectedVersion: 2,
        decisionReason: 'Internal compliance concern',
      },
    );
    expect(validateSync(missingOwnerMessage).length).toBeGreaterThan(0);

    // Deal closure rejects AVAILABLE; accepts SOLD or LEASED only
    const validDealClose = plainToInstance(ClosePropertyDealDto, {
      expectedVersion: 4,
      outcome: 'SOLD',
      reason: 'Deed registered at Malpot',
    });
    expect(validateSync(validDealClose)).toHaveLength(0);
  });

  it('strips all forbidden internal/PII/GPS fields when serializing OwnerPropertyReviewSummaryDto', () => {
    const poisonedDbRecord = {
      id: '00000000-0000-4000-8000-000000000301',
      propertyId: '00000000-0000-4000-8000-000000000100',
      cycleNumber: 2,
      previousReviewId: '00000000-0000-4000-8000-000000000300',
      assignedReviewerUserId: '00000000-0000-4000-8000-000000000099',
      decidedByUserId: '00000000-0000-4000-8000-000000000098',
      decision: ReviewDecision.CHANGES_REQUESTED,
      ownerMessage: 'Please upload a clearer Lalpurja scan.',
      decisionReason: 'SECRET INTERNAL FRAUD FLAG',
      internalNotes: 'CONFIDENTIAL REVIEWER NOTE 28.6123 80.4211',
      closedReason: 'SECRET CLOSURE NOTE',
      decidedAt: new Date('2026-12-20T10:00:00.000Z'),
      closedAt: null,
      createdAt: new Date('2026-12-20T09:00:00.000Z'),
      updatedAt: new Date('2026-12-20T10:00:00.000Z'),
      exactLatitude: '28.6123456',
      privateStreetNote: 'Behind red gate',
      documentUrl: 'https://private.bucket/lalpurja.pdf',
      assignmentId: '00000000-0000-4000-8000-000000000777',
    };

    const ownerDto =
      PropertyReviewResponseMapper.toOwnerSummary(poisonedDbRecord);
    const json = JSON.stringify(ownerDto);
    const parsed = JSON.parse(json) as Record<string, unknown>;

    expect(Object.keys(parsed).sort()).toEqual([
      'closedAt',
      'createdAt',
      'cycleNumber',
      'decidedAt',
      'decision',
      'id',
      'ownerMessage',
      'status',
    ]);
    expect(parsed.ownerMessage).toBe('Please upload a clearer Lalpurja scan.');
    expect(parsed.status).toBe(ReviewDecision.CHANGES_REQUESTED);

    for (const forbidden of [
      'decisionReason',
      'internalNotes',
      'assignedReviewerUserId',
      'decidedByUserId',
      'previousReviewId',
      'closedReason',
      'exactLatitude',
      'privateStreetNote',
      'documentUrl',
      'assignmentId',
      'SECRET INTERNAL FRAUD FLAG',
      'CONFIDENTIAL REVIEWER NOTE',
      '28.6123',
      'Behind red gate',
    ]) {
      expect(json).not.toContain(forbidden);
    }

    // Verify select projection itself excludes internal columns
    expect(OWNER_REVIEW_SELECT).not.toHaveProperty('decisionReason');
    expect(OWNER_REVIEW_SELECT).not.toHaveProperty('internalNotes');
    expect(OWNER_REVIEW_SELECT).not.toHaveProperty('assignedReviewerUserId');
    expect(OWNER_REVIEW_SELECT).not.toHaveProperty('decidedByUserId');
    expect(OWNER_REVIEW_SELECT).not.toHaveProperty('closedReason');

    // Internal DTO preserves internal operational fields cleanly
    const internalDto =
      PropertyReviewResponseMapper.toInternal(poisonedDbRecord);
    expect(internalDto.decisionReason).toBe('SECRET INTERNAL FRAUD FLAG');
    expect(internalDto.internalNotes).toContain('CONFIDENTIAL REVIEWER NOTE');
    expect(internalDto.assignedReviewerUserId).toBe(
      '00000000-0000-4000-8000-000000000099',
    );
  });

  it('maps OwnerPropertyStatusHistoryDto cleanly while blocking actor IDs, reasonDetail, and metadata', () => {
    const poisonedHistory = {
      id: '00000000-0000-4000-8000-000000000401',
      propertyId: '00000000-0000-4000-8000-000000000100',
      actorType: StatusHistoryActorType.USER,
      changedByUserId: '00000000-0000-4000-8000-000000000088',
      systemActorCode: null,
      fromPublicationStatus: PublicationStatus.UNDER_REVIEW,
      toPublicationStatus: PublicationStatus.REJECTED,
      fromTransactionStatus: TransactionStatus.NONE,
      toTransactionStatus: TransactionStatus.NONE,
      reasonCode: 'REVIEW_REJECTED',
      reasonDetail: 'INTERNAL ESCALATION: suspected forged signature',
      metadata: {
        reviewerId: '00000000-0000-4000-8000-000000000088',
        exactLatitude: '28.7001',
        ipAddress: '10.0.0.15',
      },
      createdAt: new Date('2026-12-20T11:00:00.000Z'),
    };

    const ownerHistory =
      PropertyStatusHistoryResponseMapper.toOwner(poisonedHistory);
    const json = JSON.stringify(ownerHistory);
    const parsed = JSON.parse(json) as Record<string, unknown>;

    expect(Object.keys(parsed).sort()).toEqual([
      'fromPublicationStatus',
      'fromTransactionStatus',
      'id',
      'occurredAt',
      'summary',
      'toPublicationStatus',
      'toTransactionStatus',
    ]);
    expect(parsed.summary).toBe('Listing was not approved during review.');
    expect(parsed.occurredAt).toBe('2026-12-20T11:00:00.000Z');

    for (const forbidden of [
      'changedByUserId',
      'actorType',
      'systemActorCode',
      'reasonCode',
      'reasonDetail',
      'metadata',
      '00000000-0000-4000-8000-000000000088',
      'suspected forged signature',
      '28.7001',
      '10.0.0.15',
    ]) {
      expect(json).not.toContain(forbidden);
    }

    expect(OWNER_STATUS_HISTORY_SELECT).not.toHaveProperty('changedByUserId');
    expect(OWNER_STATUS_HISTORY_SELECT).not.toHaveProperty('reasonDetail');
    expect(OWNER_STATUS_HISTORY_SELECT).not.toHaveProperty('metadata');

    const internalHistory =
      PropertyStatusHistoryResponseMapper.toInternal(poisonedHistory);
    expect(internalHistory.changedByUserId).toBe(
      '00000000-0000-4000-8000-000000000088',
    );
    expect(internalHistory.reasonDetail).toContain('suspected forged');
  });
});
