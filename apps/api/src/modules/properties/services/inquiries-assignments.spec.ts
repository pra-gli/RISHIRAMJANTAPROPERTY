import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../../database/prisma/prisma.service.js';
import {
  AccountStatus,
  AssignmentScope,
  InquiryStatus,
  ListingPurpose,
  PublicationStatus,
  TransactionStatus,
  UserCategory,
} from '../../../generated/prisma/enums.js';
import type { AuditService } from '../../audit/audit.service.js';
import type { AuthorizationService } from '../../authorization/authorization.service.js';
import {
  CLOSED_INQUIRY_STATUSES,
  InquiryAssignmentMapper,
  OPEN_INQUIRY_STATUSES,
} from '../dto/inquiry-assignment.dto.js';
import { PropertyAccessPolicy } from '../policies/property-access.policy.js';
import { PublicVisibilityPolicy } from '../policies/public-visibility.policy.js';
import { BrokerAssignmentsService } from './broker-assignments.service.js';
import { InquiriesService } from './inquiries.service.js';

const BUYER_ID = '00000000-0000-4000-8000-000000000001';
const OWNER_ID = '00000000-0000-4000-8000-000000000002';
const STAFF_ID = '00000000-0000-4000-8000-000000000003';
const BROKER_ID = '00000000-0000-4000-8000-000000000004';
const PROP_ID = '00000000-0000-4000-8000-000000000100';
const BRANCH_ID = '00000000-0000-4000-8000-000000000010';

describe('Stage 3.6 InquiriesService & BrokerAssignmentsService (Unit)', () => {
  const accessPolicy = new PropertyAccessPolicy();
  const visibilityPolicy = new PublicVisibilityPolicy();

  it('keeps OPEN_INQUIRY_STATUSES and CLOSED_INQUIRY_STATUSES mutually exclusive and exhaustive', () => {
    const all = Object.values(InquiryStatus);
    const combined = [...OPEN_INQUIRY_STATUSES, ...CLOSED_INQUIRY_STATUSES];
    expect(new Set(combined).size).toBe(all.length);
    expect(combined).toHaveLength(all.length);
  });

  it('rejects self-inquiry when buyerUserId equals property.ownerUserId', async () => {
    const prismaMock = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          user: {
            findUnique: vi.fn().mockResolvedValue({
              id: OWNER_ID,
              userCategory: UserCategory.CUSTOMER,
              status: AccountStatus.ACTIVE,
              deletedAt: null,
            }),
          },
          property: {
            findUnique: vi.fn().mockResolvedValue({
              id: PROP_ID,
              propertyCode: 'RRJP-1',
              ownerUserId: OWNER_ID,
              branchId: BRANCH_ID,
              publicationStatus: PublicationStatus.PUBLISHED,
              transactionStatus: TransactionStatus.AVAILABLE,
              deletedAt: null,
            }),
          },
        }),
      ),
    } as unknown as PrismaService;

    const service = new InquiriesService(
      prismaMock,
      {} as AuthorizationService,
      { logAction: vi.fn() } as unknown as AuditService,
      accessPolicy,
      visibilityPolicy,
    );

    await expect(
      service.createCustomerInquiry(OWNER_ID, {
        propertyId: PROP_ID,
        message: 'Interested in my own land',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects inquiry on ineligible property state (PAUSED / SOLD / DRAFT)', async () => {
    const prismaMock = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          user: {
            findUnique: vi.fn().mockResolvedValue({
              id: BUYER_ID,
              userCategory: UserCategory.CUSTOMER,
              status: AccountStatus.ACTIVE,
              deletedAt: null,
            }),
          },
          property: {
            findUnique: vi.fn().mockResolvedValue({
              id: PROP_ID,
              propertyCode: 'RRJP-1',
              ownerUserId: OWNER_ID,
              branchId: BRANCH_ID,
              publicationStatus: PublicationStatus.PAUSED,
              transactionStatus: TransactionStatus.AVAILABLE,
              deletedAt: null,
            }),
          },
        }),
      ),
    } as unknown as PrismaService;

    const service = new InquiriesService(
      prismaMock,
      {} as AuthorizationService,
      { logAction: vi.fn() } as unknown as AuditService,
      accessPolicy,
      visibilityPolicy,
    );

    await expect(
      service.createCustomerInquiry(BUYER_ID, {
        propertyId: PROP_ID,
        message: 'Interested',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('maps CustomerInquiryResponseDto without internalNote, buyerUserId, branchId, or brokerAssignments', () => {
    const dto = InquiryAssignmentMapper.toCustomerDto({
      id: 'inq-1',
      inquiryCode: 'RRJP-INQ-202612-AAA11111',
      propertyId: PROP_ID,
      buyerUserId: BUYER_ID,
      branchId: BRANCH_ID,
      status: InquiryStatus.NEW,
      message: 'Please share site visit availability',
      preferredVisitDate: new Date('2026-12-25T00:00:00.000Z'),
      preferredContactWindow: 'Morning',
      internalNote: 'CONFIDENTIAL_INTERNAL_NOTE',
      closedReason: null,
      closedAt: null,
      closedByUserId: null,
      createdAt: new Date('2026-12-21T00:00:00.000Z'),
      updatedAt: new Date('2026-12-21T00:00:00.000Z'),
      property: {
        propertyCode: 'RRJP-1',
        slug: 'land-1',
        title: 'Kanchanpur Land',
        purpose: ListingPurpose.SALE,
      },
      brokerAssignments: [
        {
          id: 'ba-1',
          propertyId: PROP_ID,
          inquiryId: 'inq-1',
          branchId: BRANCH_ID,
          assignedToUserId: BROKER_ID,
          assignedByUserId: STAFF_ID,
          scope: AssignmentScope.INQUIRY_HANDLING,
          isActive: true,
          assignedAt: new Date('2026-12-21T00:00:00.000Z'),
          assignmentNote: 'SECRET_ASSIGNMENT_NOTE',
          unassignedAt: null,
          unassignedByUserId: null,
          unassignReason: null,
        },
      ],
    });

    const raw = JSON.stringify(dto);
    expect(raw).not.toContain('CONFIDENTIAL_INTERNAL_NOTE');
    expect(raw).not.toContain('SECRET_ASSIGNMENT_NOTE');
    expect(raw).not.toContain(BUYER_ID);
    expect(raw).not.toContain(BRANCH_ID);
    expect(raw).not.toContain(BROKER_ID);
  });

  it('validates scope vs inquiryId in BrokerAssignmentsService.assignBroker', async () => {
    const service = new BrokerAssignmentsService(
      {} as PrismaService,
      {} as AuthorizationService,
      {} as AuditService,
      accessPolicy,
    );

    await expect(
      service.assignBroker(STAFF_ID, {
        propertyId: PROP_ID,
        assignedToUserId: BROKER_ID,
        scope: AssignmentScope.INQUIRY_HANDLING,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.assignBroker(STAFF_ID, {
        propertyId: PROP_ID,
        inquiryId: '00000000-0000-4000-8000-000000000999',
        assignedToUserId: BROKER_ID,
        scope: AssignmentScope.LISTING_VERIFICATION,
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
