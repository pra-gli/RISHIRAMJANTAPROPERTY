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
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  BookingStatus,
  CommissionRuleType,
  CommissionStatus,
  DealCaseStatus,
  DueDiligenceItemStatus,
  OfferStatus,
  OwnershipTransferStage,
  SiteVisitStatus,
} from '../../../generated/prisma/enums.js';
import { AuditService } from '../../audit/audit.service.js';
import type { RequestMeta } from '../../auth/auth.service.js';
import { AuthorizationService } from '../../authorization/authorization.service.js';
import {
  DealTransactionMapper,
  type AddDueDiligenceItemDto,
  type AdjustCommissionDto,
  type CancelBookingDto,
  type ClaimBookingPaymentDto,
  type CommissionRecordResponseDto,
  type CounterOfferDto,
  type CreateBookingDto,
  type CreateCommissionDto,
  type CreateDealCaseDto,
  type CreateSiteVisitDto,
  type CustomerDealCaseDto,
  type DecideOfferDto,
  type FinalizeCommissionDto,
  type SettleCommissionDto,
  type SubmitOfferDto,
  type TransitionDealCaseDto,
  type UpdateOwnershipTransferDto,
  type UpdateSiteVisitDto,
  type VerifyBookingPaymentDto,
  type VerifyDueDiligenceItemDto,
} from '../dto/deal-transaction.dto.js';
import { PropertyAccessPolicy } from '../policies/property-access.policy.js';
import {
  assertUuid,
  normalizeOptionalText,
  normalizeRequiredText,
} from '../policies/property-readiness.helper.js';
import { PublicVisibilityPolicy } from '../policies/public-visibility.policy.js';
import {
  LandMeasurementService,
  PropertyDecimal,
} from './land-measurement.service.js';

export const VALID_DEAL_TRANSITIONS: Record<
  DealCaseStatus,
  readonly DealCaseStatus[]
> = {
  [DealCaseStatus.INITIATED]: [
    DealCaseStatus.OFFER_PENDING,
    DealCaseStatus.CANCELLED,
  ],
  [DealCaseStatus.OFFER_PENDING]: [
    DealCaseStatus.NEGOTIATION,
    DealCaseStatus.BOOKING_PENDING,
    DealCaseStatus.CANCELLED,
    DealCaseStatus.DISPUTED,
  ],
  [DealCaseStatus.NEGOTIATION]: [
    DealCaseStatus.BOOKING_PENDING,
    DealCaseStatus.CANCELLED,
    DealCaseStatus.DISPUTED,
  ],
  [DealCaseStatus.BOOKING_PENDING]: [
    DealCaseStatus.BOOKED,
    DealCaseStatus.CANCELLED,
    DealCaseStatus.DISPUTED,
  ],
  [DealCaseStatus.BOOKED]: [
    DealCaseStatus.DUE_DILIGENCE,
    DealCaseStatus.CANCELLED,
    DealCaseStatus.DISPUTED,
  ],
  [DealCaseStatus.DUE_DILIGENCE]: [
    DealCaseStatus.CLOSING_PENDING,
    DealCaseStatus.CANCELLED,
    DealCaseStatus.DISPUTED,
  ],
  [DealCaseStatus.CLOSING_PENDING]: [
    DealCaseStatus.CLOSED,
    DealCaseStatus.CANCELLED,
    DealCaseStatus.DISPUTED,
  ],
  [DealCaseStatus.CLOSED]: [],
  [DealCaseStatus.CANCELLED]: [],
  [DealCaseStatus.DISPUTED]: [
    DealCaseStatus.NEGOTIATION,
    DealCaseStatus.DUE_DILIGENCE,
    DealCaseStatus.CANCELLED,
  ],
};

function genCode(prefix: string): string {
  const now = new Date();
  const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const hex = randomBytes(4).toString('hex').toUpperCase();
  return `RRJP-${prefix}-${ym}-${hex}`;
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
export class DealTransactionsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthorizationService)
    private readonly authorizationService: AuthorizationService,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Inject(PropertyAccessPolicy)
    private readonly accessPolicy: PropertyAccessPolicy,
    @Inject(PublicVisibilityPolicy)
    private readonly publicVisibilityPolicy: PublicVisibilityPolicy,
    @Inject(LandMeasurementService)
    private readonly landMeasurementService: LandMeasurementService,
  ) {}

  private async assertActivePropertyDocument(
    tx: Prisma.TransactionClient,
    propertyId: string,
    documentId: string,
  ): Promise<void> {
    assertUuid(documentId, 'evidenceDocumentId');
    const doc = await tx.propertyDocument.findUnique({
      where: { id: documentId },
      select: {
        id: true,
        propertyId: true,
        isArchived: true,
        purgedAt: true,
      },
    });
    if (!doc || doc.propertyId !== propertyId) {
      throw new NotFoundException(
        'Evidence document not found for this property.',
      );
    }
    if (doc.isArchived || doc.purgedAt !== null) {
      throw new ConflictException(
        'Archived or purged documents cannot be attached as evidence.',
      );
    }
  }

  async createCustomerDealCase(
    actorUserId: string,
    dto: CreateDealCaseDto,
    requestMeta?: RequestMeta,
  ): Promise<CustomerDealCaseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(dto.propertyId, 'propertyId');
    if (dto.inquiryId !== undefined) {
      assertUuid(dto.inquiryId, 'inquiryId');
    }

    const idempotencyKey = normalizeOptionalText(
      dto.idempotencyKey,
      'idempotencyKey',
      120,
    );

    if (idempotencyKey) {
      const existing = await this.prisma.dealCase.findUnique({
        where: { idempotencyKey },
        include: { offers: true, bookings: true },
      });
      if (existing) {
        if (existing.buyerUserId !== actorUserId) {
          throw new ForbiddenException(
            'Idempotency key belongs to another user.',
          );
        }
        return DealTransactionMapper.toCustomerDealDto(existing);
      }
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const actor = await tx.user.findUnique({
        where: { id: actorUserId },
        select: { id: true, userCategory: true, status: true, deletedAt: true },
      });
      this.accessPolicy.assertActiveCustomerActor(actor);

      await tx.$queryRaw`
        SELECT "id" FROM "app"."properties" WHERE "id" = ${dto.propertyId}::uuid FOR UPDATE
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
          'Property is not currently eligible for deal initiation.',
        );
      }

      if (property.ownerUserId === actorUserId) {
        throw new ForbiddenException(
          'Property owners cannot initiate buyer deal cases on their own property.',
        );
      }

      if (dto.inquiryId) {
        const inq = await tx.propertyInquiry.findUnique({
          where: { id: dto.inquiryId },
          select: { id: true, propertyId: true, buyerUserId: true },
        });
        if (
          !inq ||
          inq.propertyId !== property.id ||
          inq.buyerUserId !== actorUserId
        ) {
          throw new NotFoundException('Inquiry not found.');
        }
      }

      const deal = await tx.dealCase.create({
        data: {
          dealCode: genCode('DEAL'),
          propertyId: property.id,
          buyerUserId: actorUserId,
          sellerUserId: property.ownerUserId,
          branchId: property.branchId,
          inquiryId: dto.inquiryId ?? null,
          status: DealCaseStatus.INITIATED,
          idempotencyKey,
        },
        include: { offers: true, bookings: true },
      });

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'DEAL_CASE_INITIATED',
          targetType: 'DEAL_CASE',
          targetId: deal.id,
          metadata: {
            dealCode: deal.dealCode,
            propertyId: property.id,
            branchId: property.branchId,
          },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return deal;
    });

    return DealTransactionMapper.toCustomerDealDto(created);
  }

  async getCustomerDealCase(
    actorUserId: string,
    dealCaseId: string,
  ): Promise<CustomerDealCaseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(dealCaseId, 'dealCaseId');

    const deal = await this.prisma.dealCase.findUnique({
      where: { id: dealCaseId },
      include: {
        offers: { orderBy: { createdAt: 'asc' } },
        bookings: { orderBy: { createdAt: 'asc' } },
      },
    });

    if (
      !deal ||
      (deal.buyerUserId !== actorUserId && deal.sellerUserId !== actorUserId)
    ) {
      throw new NotFoundException('Deal case not found.');
    }

    return DealTransactionMapper.toCustomerDealDto(deal);
  }

  async transitionDealCaseInternal(
    actorUserId: string,
    dealCaseId: string,
    dto: TransitionDealCaseDto,
    requestMeta?: RequestMeta,
  ): Promise<CustomerDealCaseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(dealCaseId, 'dealCaseId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);
    const reason = normalizeOptionalText(dto.reason, 'reason', 500);

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "app"."deal_cases" WHERE "id" = ${dealCaseId}::uuid FOR UPDATE
      `;

      const deal = await tx.dealCase.findUnique({
        where: { id: dealCaseId },
      });
      if (!deal) {
        throw new NotFoundException('Deal case not found.');
      }

      const branch = await tx.branch.findUnique({
        where: { id: deal.branchId },
        select: { id: true, isActive: true },
      });

      const perm =
        dto.targetStatus === DealCaseStatus.CLOSED
          ? 'property:transaction:close'
          : 'property:transaction:manage';
      this.accessPolicy.assertInternalBranchPermission(
        access,
        perm,
        deal.branchId,
        branch,
      );

      if (deal.version !== dto.expectedVersion) {
        throw new ConflictException(
          `Deal version conflict: expected ${dto.expectedVersion}, found ${deal.version}.`,
        );
      }

      const allowed = VALID_DEAL_TRANSITIONS[deal.status] ?? [];
      if (!allowed.includes(dto.targetStatus)) {
        throw new ConflictException(
          `Invalid deal transition from ${deal.status} to ${dto.targetStatus}.`,
        );
      }

      if (dto.targetStatus === DealCaseStatus.CLOSED) {
        const incompleteRequired = await tx.dueDiligenceItem.count({
          where: {
            dealCaseId: deal.id,
            isRequired: true,
            status: {
              notIn: [
                DueDiligenceItemStatus.VERIFIED,
                DueDiligenceItemStatus.WAIVED,
              ],
            },
          },
        });
        if (incompleteRequired > 0) {
          throw new ConflictException(
            'All required due diligence items must be VERIFIED or WAIVED before closing the deal.',
          );
        }
      }

      const now = new Date();
      let saved;
      try {
        saved = await tx.dealCase.update({
          where: { id: deal.id },
          data: {
            status: dto.targetStatus,
            version: { increment: 1 },
            ...(dto.targetStatus === DealCaseStatus.CLOSED
              ? { closedAt: now, closedByUserId: actorUserId }
              : {}),
            ...(dto.targetStatus === DealCaseStatus.CANCELLED
              ? {
                  cancelledAt: now,
                  cancelledByUserId: actorUserId,
                  cancelReason: reason ?? 'Cancelled by authorized staff',
                }
              : {}),
            ...(dto.targetStatus === DealCaseStatus.DISPUTED
              ? { disputeReason: reason ?? 'Dispute flagged' }
              : {}),
          },
          include: { offers: true, bookings: true },
        });
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ConflictException(
            'Another active booked/closing deal already exists for this property.',
          );
        }
        throw error;
      }

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'DEAL_CASE_TRANSITIONED',
          targetType: 'DEAL_CASE',
          targetId: saved.id,
          metadata: {
            dealCode: saved.dealCode,
            fromStatus: deal.status,
            toStatus: saved.status,
            version: saved.version,
          },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return saved;
    });

    return DealTransactionMapper.toCustomerDealDto(updated);
  }

  async submitOffer(
    actorUserId: string,
    dealCaseId: string,
    dto: SubmitOfferDto,
    requestMeta?: RequestMeta,
  ) {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(dealCaseId, 'dealCaseId');

    const amountNpr = this.landMeasurementService.validateMonetaryDecimal(
      dto.amountNpr,
      'amountNpr',
      false,
    );
    const proposedTerms = normalizeRequiredText(
      dto.proposedTerms,
      'proposedTerms',
      2000,
    );
    const validUntil = new Date(dto.validUntil);
    if (Number.isNaN(validUntil.getTime()) || validUntil <= new Date()) {
      throw new BadRequestException('validUntil must be a future timestamp.');
    }

    const offer = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "app"."deal_cases" WHERE "id" = ${dealCaseId}::uuid FOR UPDATE
      `;

      const deal = await tx.dealCase.findUnique({ where: { id: dealCaseId } });
      if (!deal) {
        throw new NotFoundException('Deal case not found.');
      }

      if (deal.buyerUserId !== actorUserId) {
        throw new ForbiddenException(
          'Only the deal buyer may submit an initial offer.',
        );
      }

      if (
        deal.status !== DealCaseStatus.INITIATED &&
        deal.status !== DealCaseStatus.OFFER_PENDING &&
        deal.status !== DealCaseStatus.NEGOTIATION
      ) {
        throw new ConflictException(
          `Cannot submit offer when deal status is ${deal.status}.`,
        );
      }

      const createdOffer = await tx.propertyOffer.create({
        data: {
          offerCode: genCode('OFR'),
          dealCaseId: deal.id,
          propertyId: deal.propertyId,
          buyerUserId: deal.buyerUserId,
          sellerUserId: deal.sellerUserId,
          submittedByUserId: actorUserId,
          amountNpr,
          proposedTerms,
          validUntil,
          status: OfferStatus.SUBMITTED,
          idempotencyKey: normalizeOptionalText(
            dto.idempotencyKey,
            'idempotencyKey',
            120,
          ),
        },
      });

      await tx.offerNegotiationLog.create({
        data: {
          dealCaseId: deal.id,
          offerId: createdOffer.id,
          actorUserId,
          action: 'OFFER_SUBMITTED',
          amountNpr,
          termsSnapshot: proposedTerms,
        },
      });

      if (deal.status === DealCaseStatus.INITIATED) {
        await tx.dealCase.update({
          where: { id: deal.id },
          data: {
            status: DealCaseStatus.OFFER_PENDING,
            version: { increment: 1 },
          },
        });
      }

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'OFFER_SUBMITTED',
          targetType: 'PROPERTY_OFFER',
          targetId: createdOffer.id,
          metadata: {
            offerCode: createdOffer.offerCode,
            dealCaseId: deal.id,
            amountNpr,
          },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return createdOffer;
    });

    return offer;
  }

  async counterOffer(
    actorUserId: string,
    offerId: string,
    dto: CounterOfferDto,
    requestMeta?: RequestMeta,
  ) {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(offerId, 'offerId');

    const amountNpr = this.landMeasurementService.validateMonetaryDecimal(
      dto.amountNpr,
      'amountNpr',
      false,
    );
    const proposedTerms = normalizeRequiredText(
      dto.proposedTerms,
      'proposedTerms',
      2000,
    );
    const validUntil = new Date(dto.validUntil);
    if (Number.isNaN(validUntil.getTime()) || validUntil <= new Date()) {
      throw new BadRequestException('validUntil must be a future timestamp.');
    }

    return this.prisma.$transaction(async (tx) => {
      const lookup = await tx.propertyOffer.findUnique({
        where: { id: offerId },
        select: { id: true, dealCaseId: true },
      });
      if (!lookup) {
        throw new NotFoundException('Offer not found.');
      }

      await tx.$queryRaw`
        SELECT "id" FROM "app"."deal_cases" WHERE "id" = ${lookup.dealCaseId}::uuid FOR UPDATE
      `;

      const existing = await tx.propertyOffer.findUniqueOrThrow({
        where: { id: offerId },
      });

      if (
        existing.sellerUserId !== actorUserId &&
        existing.buyerUserId !== actorUserId
      ) {
        throw new ForbiddenException(
          'Only deal participants may submit a counter-offer.',
        );
      }

      if (existing.status !== OfferStatus.SUBMITTED) {
        throw new ConflictException(
          `Cannot counter offer in status ${existing.status}.`,
        );
      }

      if (existing.validUntil <= new Date()) {
        throw new ConflictException('Expired offer cannot be countered.');
      }

      const now = new Date();
      await tx.propertyOffer.update({
        where: { id: existing.id },
        data: {
          status: OfferStatus.COUNTERED,
          decisionReason: normalizeOptionalText(dto.reason, 'reason', 500),
          decidedByUserId: actorUserId,
          decidedAt: now,
        },
      });

      const counter = await tx.propertyOffer.create({
        data: {
          offerCode: genCode('OFR'),
          dealCaseId: existing.dealCaseId,
          propertyId: existing.propertyId,
          buyerUserId: existing.buyerUserId,
          sellerUserId: existing.sellerUserId,
          parentOfferId: existing.id,
          submittedByUserId: actorUserId,
          amountNpr,
          proposedTerms,
          validUntil,
          status: OfferStatus.SUBMITTED,
        },
      });

      await tx.offerNegotiationLog.create({
        data: {
          dealCaseId: existing.dealCaseId,
          offerId: counter.id,
          actorUserId,
          action: 'COUNTER_OFFER_SUBMITTED',
          amountNpr,
          termsSnapshot: proposedTerms,
          note: normalizeOptionalText(dto.note, 'note', 1000),
          isInternalOnly: Boolean(dto.isInternalOnly),
        },
      });

      await tx.dealCase.update({
        where: { id: existing.dealCaseId },
        data: { status: DealCaseStatus.NEGOTIATION, version: { increment: 1 } },
      });

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'OFFER_COUNTERED',
          targetType: 'PROPERTY_OFFER',
          targetId: counter.id,
          metadata: {
            previousOfferId: existing.id,
            dealCaseId: existing.dealCaseId,
            amountNpr,
          },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return counter;
    });
  }

  async decideOffer(
    actorUserId: string,
    offerId: string,
    dto: DecideOfferDto,
    requestMeta?: RequestMeta,
  ) {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(offerId, 'offerId');

    return this.prisma.$transaction(async (tx) => {
      const lookup = await tx.propertyOffer.findUnique({
        where: { id: offerId },
        select: { id: true, dealCaseId: true },
      });
      if (!lookup) {
        throw new NotFoundException('Offer not found.');
      }

      await tx.$queryRaw`
        SELECT "id" FROM "app"."deal_cases" WHERE "id" = ${lookup.dealCaseId}::uuid FOR UPDATE
      `;

      const offer = await tx.propertyOffer.findUniqueOrThrow({
        where: { id: offerId },
      });

      if (dto.decision === 'WITHDRAWN') {
        if (offer.submittedByUserId !== actorUserId) {
          throw new ForbiddenException(
            'Only the offer submitter can withdraw an offer.',
          );
        }
      } else if (offer.sellerUserId !== actorUserId) {
        throw new ForbiddenException(
          'Only the property owner/seller may accept or reject an offer.',
        );
      }

      if (offer.status !== OfferStatus.SUBMITTED) {
        throw new ConflictException(
          `Offer in status ${offer.status} cannot be ${dto.decision.toLowerCase()}.`,
        );
      }

      if (offer.validUntil <= new Date()) {
        throw new ConflictException(
          'Expired offer cannot be accepted or decided.',
        );
      }

      const targetStatus = OfferStatus[dto.decision];
      let updated;
      try {
        updated = await tx.propertyOffer.update({
          where: { id: offer.id },
          data: {
            status: targetStatus,
            decisionReason: normalizeOptionalText(dto.reason, 'reason', 500),
            decidedByUserId: actorUserId,
            decidedAt: new Date(),
          },
        });
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ConflictException(
            'An accepted offer already exists for this deal case.',
          );
        }
        throw error;
      }

      await tx.offerNegotiationLog.create({
        data: {
          dealCaseId: offer.dealCaseId,
          offerId: offer.id,
          actorUserId,
          action: `OFFER_${dto.decision}`,
          amountNpr: offer.amountNpr,
          termsSnapshot: offer.proposedTerms,
          note: normalizeOptionalText(dto.reason, 'reason', 500),
        },
      });

      if (dto.decision === 'ACCEPTED') {
        await tx.dealCase.update({
          where: { id: offer.dealCaseId },
          data: {
            status: DealCaseStatus.BOOKING_PENDING,
            agreedPriceNpr: offer.amountNpr,
            version: { increment: 1 },
          },
        });
      }

      await this.auditService.logAction(
        {
          actorUserId,
          action: `OFFER_${dto.decision}`,
          targetType: 'PROPERTY_OFFER',
          targetId: offer.id,
          metadata: {
            dealCaseId: offer.dealCaseId,
            amountNpr: offer.amountNpr.toString(),
          },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return updated;
    });
  }

  async createBookingFromAcceptedOffer(
    actorUserId: string,
    dealCaseId: string,
    dto: CreateBookingDto,
    requestMeta?: RequestMeta,
  ) {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(dealCaseId, 'dealCaseId');

    const expectedAmountNpr =
      this.landMeasurementService.validateMonetaryDecimal(
        dto.expectedAmountNpr,
        'expectedAmountNpr',
        false,
      );
    const dueDate = new Date(dto.dueDate);
    if (Number.isNaN(dueDate.getTime()) || dueDate <= new Date()) {
      throw new BadRequestException('dueDate must be a future timestamp.');
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "app"."deal_cases" WHERE "id" = ${dealCaseId}::uuid FOR UPDATE
      `;

      const deal = await tx.dealCase.findUnique({ where: { id: dealCaseId } });
      if (!deal) {
        throw new NotFoundException('Deal case not found.');
      }

      if (deal.buyerUserId !== actorUserId) {
        throw new ForbiddenException(
          'Only the deal buyer may initiate a booking.',
        );
      }

      if (deal.status !== DealCaseStatus.BOOKING_PENDING) {
        throw new ConflictException(
          `Booking requires deal status BOOKING_PENDING (found ${deal.status}).`,
        );
      }

      const acceptedOffer = await tx.propertyOffer.findFirst({
        where: { dealCaseId: deal.id, status: OfferStatus.ACCEPTED },
      });
      if (!acceptedOffer) {
        throw new ConflictException(
          'An accepted offer is required before creating a booking.',
        );
      }

      let booking;
      try {
        booking = await tx.propertyBooking.create({
          data: {
            bookingCode: genCode('BKG'),
            dealCaseId: deal.id,
            propertyId: deal.propertyId,
            acceptedOfferId: acceptedOffer.id,
            buyerUserId: deal.buyerUserId,
            branchId: deal.branchId,
            status: BookingStatus.PENDING_PAYMENT,
            expectedAmountNpr,
            dueDate,
            idempotencyKey: normalizeOptionalText(
              dto.idempotencyKey,
              'idempotencyKey',
              120,
            ),
          },
        });
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ConflictException(
            'An active booking already exists for this property.',
          );
        }
        throw error;
      }

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'BOOKING_CREATED',
          targetType: 'PROPERTY_BOOKING',
          targetId: booking.id,
          metadata: {
            bookingCode: booking.bookingCode,
            dealCaseId: deal.id,
            propertyId: deal.propertyId,
            expectedAmountNpr,
          },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return booking;
    });
  }

  async claimBookingPayment(
    actorUserId: string,
    bookingId: string,
    dto: ClaimBookingPaymentDto,
    requestMeta?: RequestMeta,
  ) {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(bookingId, 'bookingId');

    const claimedPaidAmountNpr =
      this.landMeasurementService.validateMonetaryDecimal(
        dto.claimedPaidAmountNpr,
        'claimedPaidAmountNpr',
        false,
      );

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "app"."property_bookings" WHERE "id" = ${bookingId}::uuid FOR UPDATE
      `;

      const booking = await tx.propertyBooking.findUnique({
        where: { id: bookingId },
      });
      if (!booking || booking.buyerUserId !== actorUserId) {
        throw new NotFoundException('Booking not found.');
      }

      if (
        booking.status !== BookingStatus.PENDING_PAYMENT &&
        booking.status !== BookingStatus.PARTIALLY_VERIFIED
      ) {
        throw new ConflictException(
          `Cannot claim payment in booking status ${booking.status}.`,
        );
      }

      if (dto.evidenceDocumentId !== undefined) {
        await this.assertActivePropertyDocument(
          tx,
          booking.propertyId,
          dto.evidenceDocumentId,
        );
      }

      // Claiming payment NEVER sets verifiedPaidAmountNpr or CONFIRMED!
      const updated = await tx.propertyBooking.update({
        where: { id: booking.id },
        data: {
          status: BookingStatus.PAYMENT_CLAIMED,
          claimedPaidAmountNpr,
          evidenceDocumentId:
            dto.evidenceDocumentId ?? booking.evidenceDocumentId,
          paymentClaimNote: normalizeOptionalText(
            dto.paymentClaimNote,
            'paymentClaimNote',
            500,
          ),
        },
      });

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'BOOKING_PAYMENT_CLAIMED',
          targetType: 'PROPERTY_BOOKING',
          targetId: updated.id,
          metadata: {
            claimedPaidAmountNpr,
            verifiedPaidAmountNpr: updated.verifiedPaidAmountNpr.toString(),
          },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return updated;
    });
  }

  async verifyBookingPayment(
    actorUserId: string,
    bookingId: string,
    dto: VerifyBookingPaymentDto,
    requestMeta?: RequestMeta,
  ) {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(bookingId, 'bookingId');

    const verifiedPaidAmountNpr =
      this.landMeasurementService.validateMonetaryDecimal(
        dto.verifiedPaidAmountNpr,
        'verifiedPaidAmountNpr',
        false,
      );
    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    return this.prisma.$transaction(async (tx) => {
      const lookup = await tx.propertyBooking.findUnique({
        where: { id: bookingId },
        select: { id: true, dealCaseId: true },
      });
      if (!lookup) {
        throw new NotFoundException('Booking not found.');
      }

      // Canonical parent-first lock order: deal_cases -> property_bookings
      await tx.$queryRaw`
        SELECT "id" FROM "app"."deal_cases" WHERE "id" = ${lookup.dealCaseId}::uuid FOR UPDATE
      `;
      await tx.$queryRaw`
        SELECT "id" FROM "app"."property_bookings" WHERE "id" = ${bookingId}::uuid FOR UPDATE
      `;

      const booking = await tx.propertyBooking.findUnique({
        where: { id: bookingId },
      });
      if (!booking) {
        throw new NotFoundException('Booking not found.');
      }

      if (
        booking.status === BookingStatus.CANCELLED ||
        booking.status === BookingStatus.REFUND_PENDING ||
        booking.status === BookingStatus.REFUNDED ||
        booking.status === BookingStatus.CONFIRMED
      ) {
        throw new ConflictException(
          `Cannot verify payment for booking in status ${booking.status}.`,
        );
      }

      const branch = await tx.branch.findUnique({
        where: { id: booking.branchId },
        select: { id: true, isActive: true },
      });
      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:transaction:manage',
        booking.branchId,
        branch,
      );

      const nextStatus = dto.confirmBooking
        ? BookingStatus.CONFIRMED
        : BookingStatus.PARTIALLY_VERIFIED;

      const updated = await tx.propertyBooking.update({
        where: { id: booking.id },
        data: {
          status: nextStatus,
          verifiedPaidAmountNpr,
          verifiedByUserId: actorUserId,
          verifiedAt: new Date(),
        },
      });

      if (nextStatus === BookingStatus.CONFIRMED) {
        await tx.dealCase.update({
          where: { id: booking.dealCaseId },
          data: { status: DealCaseStatus.BOOKED, version: { increment: 1 } },
        });
      }

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'BOOKING_PAYMENT_VERIFIED',
          targetType: 'PROPERTY_BOOKING',
          targetId: updated.id,
          metadata: {
            verifiedPaidAmountNpr,
            status: updated.status,
          },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return updated;
    });
  }

  async cancelBooking(
    actorUserId: string,
    bookingId: string,
    dto: CancelBookingDto,
    requestMeta?: RequestMeta,
  ) {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(bookingId, 'bookingId');

    const reason = normalizeRequiredText(dto.reason, 'reason', 500);
    const refundedAmountNpr = dto.refundedAmountNpr
      ? this.landMeasurementService.validateMonetaryDecimal(
          dto.refundedAmountNpr,
          'refundedAmountNpr',
          true,
        )
      : '0.00';

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    return this.prisma.$transaction(async (tx) => {
      const lookup = await tx.propertyBooking.findUnique({
        where: { id: bookingId },
        select: { id: true, dealCaseId: true },
      });
      if (!lookup) {
        throw new NotFoundException('Booking not found.');
      }

      await tx.$queryRaw`
        SELECT "id" FROM "app"."deal_cases" WHERE "id" = ${lookup.dealCaseId}::uuid FOR UPDATE
      `;
      await tx.$queryRaw`
        SELECT "id" FROM "app"."property_bookings" WHERE "id" = ${bookingId}::uuid FOR UPDATE
      `;
      const booking = await tx.propertyBooking.findUnique({
        where: { id: bookingId },
      });
      if (!booking) {
        throw new NotFoundException('Booking not found.');
      }

      if (
        booking.status === BookingStatus.CANCELLED ||
        booking.status === BookingStatus.REFUNDED
      ) {
        throw new ConflictException(
          `Booking is already in terminal status ${booking.status}.`,
        );
      }

      if (
        new PropertyDecimal(refundedAmountNpr).gt(
          new PropertyDecimal(booking.verifiedPaidAmountNpr.toString()),
        )
      ) {
        throw new BadRequestException(
          'refundedAmountNpr cannot exceed verifiedPaidAmountNpr.',
        );
      }

      const branch = await tx.branch.findUnique({
        where: { id: booking.branchId },
        select: { id: true, isActive: true },
      });
      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:transaction:manage',
        booking.branchId,
        branch,
      );

      const updated = await tx.propertyBooking.update({
        where: { id: booking.id },
        data: {
          status: BookingStatus.CANCELLED,
          refundedAmountNpr,
          cancelledByUserId: actorUserId,
          cancelledAt: new Date(),
          cancelReason: reason,
        },
      });

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'BOOKING_CANCELLED',
          targetType: 'PROPERTY_BOOKING',
          targetId: updated.id,
          metadata: { reason, refundedAmountNpr },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return updated;
    });
  }

  async requestSiteVisit(
    actorUserId: string,
    dto: CreateSiteVisitDto,
    requestMeta?: RequestMeta,
  ) {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(dto.propertyId, 'propertyId');

    const scheduledAt = new Date(dto.scheduledAt);
    if (Number.isNaN(scheduledAt.getTime()) || scheduledAt <= new Date()) {
      throw new BadRequestException('scheduledAt must be a future timestamp.');
    }

    const visit = await this.prisma.$transaction(async (tx) => {
      const actor = await tx.user.findUnique({
        where: { id: actorUserId },
        select: { id: true, userCategory: true, status: true, deletedAt: true },
      });
      this.accessPolicy.assertActiveCustomerActor(actor);

      const property = await tx.property.findUnique({
        where: { id: dto.propertyId },
        select: {
          id: true,
          ownerUserId: true,
          branchId: true,
          publicationStatus: true,
          transactionStatus: true,
          deletedAt: true,
        },
      });
      if (
        !property ||
        !this.publicVisibilityPolicy.isActiveMarketplaceEligible(property)
      ) {
        throw new ConflictException(
          'Property is not eligible for site visit requests.',
        );
      }

      if (property.ownerUserId === actorUserId) {
        throw new ForbiddenException(
          'Property owners cannot request buyer site visits on their own property.',
        );
      }

      if (dto.dealCaseId !== undefined) {
        assertUuid(dto.dealCaseId, 'dealCaseId');
        const deal = await tx.dealCase.findUnique({
          where: { id: dto.dealCaseId },
          select: { id: true, propertyId: true, buyerUserId: true },
        });
        if (
          !deal ||
          deal.propertyId !== property.id ||
          deal.buyerUserId !== actorUserId
        ) {
          throw new NotFoundException('Deal case not found.');
        }
      }

      if (dto.inquiryId !== undefined) {
        assertUuid(dto.inquiryId, 'inquiryId');
        const inquiry = await tx.propertyInquiry.findUnique({
          where: { id: dto.inquiryId },
          select: { id: true, propertyId: true, buyerUserId: true },
        });
        if (
          !inquiry ||
          inquiry.propertyId !== property.id ||
          inquiry.buyerUserId !== actorUserId
        ) {
          throw new NotFoundException('Inquiry not found.');
        }
      }

      const created = await tx.siteVisit.create({
        data: {
          visitCode: genCode('VIS'),
          propertyId: property.id,
          dealCaseId: dto.dealCaseId ?? null,
          inquiryId: dto.inquiryId ?? null,
          buyerUserId: actorUserId,
          branchId: property.branchId,
          status: SiteVisitStatus.REQUESTED,
          scheduledAt,
          timezone: 'Asia/Kathmandu',
          participantsNote: normalizeOptionalText(
            dto.participantsNote,
            'participantsNote',
            500,
          ),
          createdByUserId: actorUserId,
        },
      });

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'SITE_VISIT_REQUESTED',
          targetType: 'SITE_VISIT',
          targetId: created.id,
          metadata: {
            visitCode: created.visitCode,
            propertyId: property.id,
            timezone: 'Asia/Kathmandu',
          },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return created;
    });

    return visit;
  }

  async getCustomerSiteVisit(actorUserId: string, visitId: string) {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(visitId, 'visitId');

    const visit = await this.prisma.siteVisit.findUnique({
      where: { id: visitId },
    });
    if (!visit || visit.buyerUserId !== actorUserId) {
      throw new NotFoundException('Site visit not found.');
    }
    return visit;
  }

  async updateSiteVisitInternal(
    actorUserId: string,
    visitId: string,
    dto: UpdateSiteVisitDto,
    requestMeta?: RequestMeta,
  ) {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(visitId, 'visitId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    return this.prisma.$transaction(async (tx) => {
      const visit = await tx.siteVisit.findUnique({ where: { id: visitId } });
      if (!visit) {
        throw new NotFoundException('Site visit not found.');
      }

      const branch = await tx.branch.findUnique({
        where: { id: visit.branchId },
        select: { id: true, isActive: true },
      });
      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:transaction:manage',
        visit.branchId,
        branch,
      );

      const updated = await tx.siteVisit.update({
        where: { id: visit.id },
        data: {
          status: dto.status,
          ...(dto.scheduledAt
            ? { scheduledAt: new Date(dto.scheduledAt) }
            : {}),
          ...(dto.outcomeNote !== undefined
            ? {
                outcomeNote: normalizeOptionalText(
                  dto.outcomeNote,
                  'outcomeNote',
                  1000,
                ),
              }
            : {}),
          ...(dto.followUpNote !== undefined
            ? {
                followUpNote: normalizeOptionalText(
                  dto.followUpNote,
                  'followUpNote',
                  500,
                ),
              }
            : {}),
          ...(dto.cancelReason !== undefined
            ? {
                cancelReason: normalizeOptionalText(
                  dto.cancelReason,
                  'cancelReason',
                  500,
                ),
              }
            : {}),
          updatedByUserId: actorUserId,
        },
      });

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'SITE_VISIT_UPDATED',
          targetType: 'SITE_VISIT',
          targetId: updated.id,
          metadata: { fromStatus: visit.status, toStatus: updated.status },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return updated;
    });
  }

  async addDueDiligenceItem(
    actorUserId: string,
    dealCaseId: string,
    dto: AddDueDiligenceItemDto,
  ) {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(dealCaseId, 'dealCaseId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);
    const deal = await this.prisma.dealCase.findUnique({
      where: { id: dealCaseId },
    });
    if (!deal) {
      throw new NotFoundException('Deal case not found.');
    }
    const branch = await this.prisma.branch.findUnique({
      where: { id: deal.branchId },
      select: { id: true, isActive: true },
    });
    this.accessPolicy.assertInternalBranchPermission(
      access,
      'property:transaction:manage',
      deal.branchId,
      branch,
    );

    return this.prisma.dueDiligenceItem.create({
      data: {
        dealCaseId: deal.id,
        propertyId: deal.propertyId,
        itemCode: normalizeRequiredText(dto.itemCode, 'itemCode', 60),
        title: normalizeRequiredText(dto.title, 'title', 150),
        isRequired: dto.isRequired ?? true,
        status: DueDiligenceItemStatus.PENDING,
      },
    });
  }

  async verifyDueDiligenceItem(
    actorUserId: string,
    itemId: string,
    dto: VerifyDueDiligenceItemDto,
    requestMeta?: RequestMeta,
  ) {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(itemId, 'itemId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    return this.prisma.$transaction(async (tx) => {
      const item = await tx.dueDiligenceItem.findUnique({
        where: { id: itemId },
        include: { dealCase: { select: { branchId: true } } },
      });
      if (!item) {
        throw new NotFoundException('Due diligence item not found.');
      }

      const branch = await tx.branch.findUnique({
        where: { id: item.dealCase.branchId },
        select: { id: true, isActive: true },
      });
      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:transaction:manage',
        item.dealCase.branchId,
        branch,
      );

      if (
        dto.status === 'VERIFIED' &&
        !dto.evidenceDocumentId &&
        !item.evidenceDocumentId
      ) {
        throw new BadRequestException(
          'evidenceDocumentId is required when marking a due diligence item VERIFIED.',
        );
      }

      if (dto.evidenceDocumentId !== undefined) {
        await this.assertActivePropertyDocument(
          tx,
          item.propertyId,
          dto.evidenceDocumentId,
        );
      }

      const updated = await tx.dueDiligenceItem.update({
        where: { id: item.id },
        data: {
          status: DueDiligenceItemStatus[dto.status],
          evidenceDocumentId: dto.evidenceDocumentId ?? item.evidenceDocumentId,
          verifiedByUserId: actorUserId,
          verifiedAt: new Date(),
          verificationNote: normalizeOptionalText(
            dto.verificationNote,
            'verificationNote',
            500,
          ),
        },
      });

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'DUE_DILIGENCE_ITEM_DECIDED',
          targetType: 'DUE_DILIGENCE_ITEM',
          targetId: updated.id,
          metadata: { status: updated.status, dealCaseId: updated.dealCaseId },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return updated;
    });
  }

  async updateOwnershipTransferCoordination(
    actorUserId: string,
    dealCaseId: string,
    dto: UpdateOwnershipTransferDto,
    requestMeta?: RequestMeta,
  ) {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(dealCaseId, 'dealCaseId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    return this.prisma.$transaction(async (tx) => {
      const deal = await tx.dealCase.findUnique({ where: { id: dealCaseId } });
      if (!deal) {
        throw new NotFoundException('Deal case not found.');
      }

      const branch = await tx.branch.findUnique({
        where: { id: deal.branchId },
        select: { id: true, isActive: true },
      });
      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:transaction:manage',
        deal.branchId,
        branch,
      );

      if (
        dto.stage === OwnershipTransferStage.EXTERNALLY_CONFIRMED &&
        (!dto.externalConfirmationSource || !dto.evidenceDocumentId)
      ) {
        throw new BadRequestException(
          'externalConfirmationSource and evidenceDocumentId are required for EXTERNALLY_CONFIRMED.',
        );
      }

      if (dto.evidenceDocumentId !== undefined) {
        await this.assertActivePropertyDocument(
          tx,
          deal.propertyId,
          dto.evidenceDocumentId,
        );
      }

      const saved = await tx.ownershipTransferCoordination.upsert({
        where: { dealCaseId: deal.id },
        update: {
          stage: dto.stage,
          officeName: normalizeOptionalText(dto.officeName, 'officeName', 150),
          submissionReference: normalizeOptionalText(
            dto.submissionReference,
            'submissionReference',
            120,
          ),
          externalConfirmationSource: normalizeOptionalText(
            dto.externalConfirmationSource,
            'externalConfirmationSource',
            200,
          ),
          evidenceDocumentId: dto.evidenceDocumentId ?? null,
          outstandingRequirements: normalizeOptionalText(
            dto.outstandingRequirements,
            'outstandingRequirements',
            500,
          ),
          updatedByUserId: actorUserId,
          ...(dto.stage === OwnershipTransferStage.EXTERNALLY_CONFIRMED
            ? { externallyConfirmedAt: new Date() }
            : {}),
        },
        create: {
          dealCaseId: deal.id,
          propertyId: deal.propertyId,
          branchId: deal.branchId,
          stage: dto.stage,
          officeName: normalizeOptionalText(dto.officeName, 'officeName', 150),
          submissionReference: normalizeOptionalText(
            dto.submissionReference,
            'submissionReference',
            120,
          ),
          externalConfirmationSource: normalizeOptionalText(
            dto.externalConfirmationSource,
            'externalConfirmationSource',
            200,
          ),
          evidenceDocumentId: dto.evidenceDocumentId ?? null,
          outstandingRequirements: normalizeOptionalText(
            dto.outstandingRequirements,
            'outstandingRequirements',
            500,
          ),
          updatedByUserId: actorUserId,
          ...(dto.stage === OwnershipTransferStage.EXTERNALLY_CONFIRMED
            ? { externallyConfirmedAt: new Date() }
            : {}),
        },
      });

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'OWNERSHIP_TRANSFER_MILESTONE_UPDATED',
          targetType: 'OWNERSHIP_TRANSFER_COORDINATION',
          targetId: saved.id,
          metadata: { dealCaseId: deal.id, stage: saved.stage },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return saved;
    });
  }

  calculateCommissionAmountNpr(params: {
    readonly ruleType: CommissionRuleType;
    readonly agreedTransactionAmountNpr: string;
    readonly ratePercent?: string;
    readonly fixedAmountNpr?: string;
  }): {
    readonly agreed: string;
    readonly ratePercent: string | null;
    readonly fixedAmountNpr: string | null;
    readonly calculatedAmountNpr: string;
  } {
    const agreed = this.landMeasurementService.validateMonetaryDecimal(
      params.agreedTransactionAmountNpr,
      'agreedTransactionAmountNpr',
      false,
    );

    if (params.ruleType === CommissionRuleType.FIXED_NPR) {
      if (!params.fixedAmountNpr) {
        throw new BadRequestException(
          'fixedAmountNpr is required for FIXED_NPR commission rule.',
        );
      }
      const fixed = this.landMeasurementService.validateMonetaryDecimal(
        params.fixedAmountNpr,
        'fixedAmountNpr',
        true,
      );
      return {
        agreed,
        ratePercent: null,
        fixedAmountNpr: fixed,
        calculatedAmountNpr: fixed,
      };
    }

    if (!params.ratePercent) {
      throw new BadRequestException(
        'ratePercent is required for PERCENTAGE commission rule.',
      );
    }
    const rateDec = this.landMeasurementService.parseDecimalString(
      params.ratePercent,
      'ratePercent',
      { maxPrecision: 5, maxScale: 2, min: '0' },
    );
    if (rateDec.gt(new PropertyDecimal('100'))) {
      throw new BadRequestException('ratePercent cannot exceed 100.');
    }
    const calc = new PropertyDecimal(agreed)
      .mul(rateDec)
      .div(new PropertyDecimal('100'))
      .toFixed(2);

    return {
      agreed,
      ratePercent: rateDec.toFixed(2),
      fixedAmountNpr: null,
      calculatedAmountNpr: calc,
    };
  }

  async createCommissionRecord(
    actorUserId: string,
    dealCaseId: string,
    dto: CreateCommissionDto,
    requestMeta?: RequestMeta,
  ): Promise<CommissionRecordResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(dealCaseId, 'dealCaseId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);
    const calc = this.calculateCommissionAmountNpr({
      ruleType: dto.ruleType,
      agreedTransactionAmountNpr: dto.agreedTransactionAmountNpr,
      ratePercent: dto.ratePercent,
      fixedAmountNpr: dto.fixedAmountNpr,
    });

    const created = await this.prisma.$transaction(async (tx) => {
      const deal = await tx.dealCase.findUnique({ where: { id: dealCaseId } });
      if (!deal) {
        throw new NotFoundException('Deal case not found.');
      }

      const branch = await tx.branch.findUnique({
        where: { id: deal.branchId },
        select: { id: true, isActive: true },
      });
      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:transaction:manage',
        deal.branchId,
        branch,
      );

      const record = await tx.commissionRecord.create({
        data: {
          commissionCode: genCode('COM'),
          dealCaseId: deal.id,
          propertyId: deal.propertyId,
          branchId: deal.branchId,
          ruleType: dto.ruleType,
          agreedTransactionAmountNpr: calc.agreed,
          ratePercent: calc.ratePercent,
          fixedAmountNpr: calc.fixedAmountNpr,
          calculatedAmountNpr: calc.calculatedAmountNpr,
          responsibleParty: normalizeRequiredText(
            dto.responsibleParty,
            'responsibleParty',
            80,
          ),
          payableParty: normalizeRequiredText(
            dto.payableParty,
            'payableParty',
            80,
          ),
          agreementReference: normalizeRequiredText(
            dto.agreementReference,
            'agreementReference',
            200,
          ),
          status: CommissionStatus.ESTIMATED,
          calculatedByUserId: actorUserId,
        },
      });

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'COMMISSION_CALCULATED',
          targetType: 'COMMISSION_RECORD',
          targetId: record.id,
          metadata: {
            commissionCode: record.commissionCode,
            dealCaseId: deal.id,
            calculatedAmountNpr: calc.calculatedAmountNpr,
          },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return record;
    });

    return DealTransactionMapper.toCommissionDto(created);
  }

  async finalizeCommission(
    actorUserId: string,
    commissionId: string,
    dto: FinalizeCommissionDto,
    requestMeta?: RequestMeta,
  ): Promise<CommissionRecordResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(commissionId, 'commissionId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "app"."commission_records" WHERE "id" = ${commissionId}::uuid FOR UPDATE
      `;
      const record = await tx.commissionRecord.findUnique({
        where: { id: commissionId },
      });
      if (!record) {
        throw new NotFoundException('Commission record not found.');
      }

      const branch = await tx.branch.findUnique({
        where: { id: record.branchId },
        select: { id: true, isActive: true },
      });
      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:transaction:close',
        record.branchId,
        branch,
      );

      if (record.isFinalized) {
        throw new ConflictException('Commission record is already finalized.');
      }

      const saved = await tx.commissionRecord.update({
        where: { id: record.id },
        data: {
          status: CommissionStatus.APPROVED,
          isFinalized: true,
          finalizedAt: new Date(),
          finalizedByUserId: actorUserId,
          settlementEvidenceNote: normalizeOptionalText(
            dto.settlementEvidenceNote,
            'settlementEvidenceNote',
            500,
          ),
        },
      });

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'COMMISSION_FINALIZED',
          targetType: 'COMMISSION_RECORD',
          targetId: saved.id,
          metadata: { commissionCode: saved.commissionCode },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return saved;
    });

    return DealTransactionMapper.toCommissionDto(updated);
  }

  async settleCommission(
    actorUserId: string,
    commissionId: string,
    dto: SettleCommissionDto,
    requestMeta?: RequestMeta,
  ): Promise<CommissionRecordResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(commissionId, 'commissionId');

    const settledAmountNpr =
      this.landMeasurementService.validateMonetaryDecimal(
        dto.settledAmountNpr,
        'settledAmountNpr',
        false,
      );
    const evidenceNote = normalizeRequiredText(
      dto.settlementEvidenceNote,
      'settlementEvidenceNote',
      500,
    );
    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "app"."commission_records" WHERE "id" = ${commissionId}::uuid FOR UPDATE
      `;
      const record = await tx.commissionRecord.findUnique({
        where: { id: commissionId },
      });
      if (!record) {
        throw new NotFoundException('Commission record not found.');
      }

      const branch = await tx.branch.findUnique({
        where: { id: record.branchId },
        select: { id: true, isActive: true },
      });
      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:transaction:close',
        record.branchId,
        branch,
      );

      if (!record.isFinalized) {
        throw new ConflictException(
          'Commission must be finalized before recording settlement.',
        );
      }

      const calcDec = new PropertyDecimal(
        record.calculatedAmountNpr.toString(),
      );
      const settledDec = new PropertyDecimal(settledAmountNpr);
      if (settledDec.gt(calcDec)) {
        throw new BadRequestException(
          'settledAmountNpr cannot exceed calculatedAmountNpr.',
        );
      }

      const nextStatus = settledDec.eq(calcDec)
        ? CommissionStatus.FULLY_SETTLED
        : CommissionStatus.PARTIALLY_SETTLED;

      const saved = await tx.commissionRecord.update({
        where: { id: record.id },
        data: {
          settledAmountNpr,
          status: nextStatus,
          settlementEvidenceNote: evidenceNote,
        },
      });

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'COMMISSION_SETTLED',
          targetType: 'COMMISSION_RECORD',
          targetId: saved.id,
          metadata: { settledAmountNpr, status: saved.status },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return saved;
    });

    return DealTransactionMapper.toCommissionDto(updated);
  }

  async adjustFinalizedCommission(
    actorUserId: string,
    commissionId: string,
    dto: AdjustCommissionDto,
    requestMeta?: RequestMeta,
  ): Promise<CommissionRecordResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(commissionId, 'commissionId');

    const newCalculatedAmountNpr =
      this.landMeasurementService.validateMonetaryDecimal(
        dto.newCalculatedAmountNpr,
        'newCalculatedAmountNpr',
        true,
      );
    const adjustmentReason = normalizeRequiredText(
      dto.adjustmentReason,
      'adjustmentReason',
      500,
    );
    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "app"."commission_records" WHERE "id" = ${commissionId}::uuid FOR UPDATE
      `;
      const record = await tx.commissionRecord.findUnique({
        where: { id: commissionId },
      });
      if (!record) {
        throw new NotFoundException('Commission record not found.');
      }

      const branch = await tx.branch.findUnique({
        where: { id: record.branchId },
        select: { id: true, isActive: true },
      });
      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:transaction:close',
        record.branchId,
        branch,
      );

      if (!record.isFinalized) {
        throw new ConflictException(
          'Only finalized commission records can be adjusted.',
        );
      }
      if (record.status === CommissionStatus.CANCELLED) {
        throw new ConflictException(
          'Cancelled commission records cannot be adjusted.',
        );
      }
      if (
        new PropertyDecimal(newCalculatedAmountNpr).lt(
          new PropertyDecimal(record.settledAmountNpr.toString()),
        )
      ) {
        throw new BadRequestException(
          'newCalculatedAmountNpr cannot be less than settledAmountNpr.',
        );
      }

      const saved = await tx.commissionRecord.update({
        where: { id: record.id },
        data: {
          calculatedAmountNpr: newCalculatedAmountNpr,
          status: CommissionStatus.ADJUSTED,
          adjustmentReason,
        },
      });

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'COMMISSION_ADJUSTED',
          targetType: 'COMMISSION_RECORD',
          targetId: saved.id,
          metadata: {
            previousAmountNpr: record.calculatedAmountNpr.toString(),
            newCalculatedAmountNpr,
            adjustmentReason,
          },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return saved;
    });

    return DealTransactionMapper.toCommissionDto(updated);
  }
}
