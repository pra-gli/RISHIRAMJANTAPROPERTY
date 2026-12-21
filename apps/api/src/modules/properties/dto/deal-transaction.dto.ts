import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';
import {
  BookingStatus,
  CommissionRuleType,
  CommissionStatus,
  DealCaseStatus,
  OfferStatus,
  OwnershipTransferStage,
  SiteVisitStatus,
} from '../../../generated/prisma/enums.js';

export class CreateDealCaseDto {
  @IsUUID('4')
  propertyId!: string;

  @IsOptional()
  @IsUUID('4')
  inquiryId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  idempotencyKey?: string;
}

export class TransitionDealCaseDto {
  @IsEnum(DealCaseStatus)
  targetStatus!: DealCaseStatus;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class SubmitOfferDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  amountNpr!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  proposedTerms!: string;

  @IsDateString()
  validUntil!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  idempotencyKey?: string;
}

export class CounterOfferDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  amountNpr!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  proposedTerms!: string;

  @IsDateString()
  validUntil!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;

  @IsOptional()
  @IsBoolean()
  isInternalOnly?: boolean;
}

export class DecideOfferDto {
  @IsEnum(['ACCEPTED', 'REJECTED', 'WITHDRAWN'])
  decision!: 'ACCEPTED' | 'REJECTED' | 'WITHDRAWN';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class CreateBookingDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  expectedAmountNpr!: string;

  @IsDateString()
  dueDate!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  idempotencyKey?: string;
}

export class ClaimBookingPaymentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  claimedPaidAmountNpr!: string;

  @IsOptional()
  @IsUUID('4')
  evidenceDocumentId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  paymentClaimNote?: string;
}

export class VerifyBookingPaymentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  verifiedPaidAmountNpr!: string;

  @IsOptional()
  @IsBoolean()
  confirmBooking?: boolean;
}

export class CancelBookingDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  refundedAmountNpr?: string;
}

export class CreateSiteVisitDto {
  @IsUUID('4')
  propertyId!: string;

  @IsOptional()
  @IsUUID('4')
  dealCaseId?: string;

  @IsOptional()
  @IsUUID('4')
  inquiryId?: string;

  @IsDateString()
  scheduledAt!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  participantsNote?: string;
}

export class UpdateSiteVisitDto {
  @IsEnum(SiteVisitStatus)
  status!: SiteVisitStatus;

  @IsOptional()
  @IsDateString()
  scheduledAt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  outcomeNote?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  followUpNote?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  cancelReason?: string;
}

export class AddDueDiligenceItemDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  itemCode!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  title!: string;

  @IsOptional()
  @IsBoolean()
  isRequired?: boolean;
}

export class VerifyDueDiligenceItemDto {
  @IsEnum(['VERIFIED', 'REJECTED', 'WAIVED'])
  status!: 'VERIFIED' | 'REJECTED' | 'WAIVED';

  @IsOptional()
  @IsUUID('4')
  evidenceDocumentId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  verificationNote?: string;
}

export class UpdateOwnershipTransferDto {
  @IsEnum(OwnershipTransferStage)
  stage!: OwnershipTransferStage;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  officeName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  submissionReference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  externalConfirmationSource?: string;

  @IsOptional()
  @IsUUID('4')
  evidenceDocumentId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  outstandingRequirements?: string;
}

export class CreateCommissionDto {
  @IsEnum(CommissionRuleType)
  ruleType!: CommissionRuleType;

  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  agreedTransactionAmountNpr!: string;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  ratePercent?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  fixedAmountNpr?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  responsibleParty!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  payableParty!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  agreementReference!: string;
}

export class FinalizeCommissionDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  settlementEvidenceNote?: string;
}

export class SettleCommissionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  settledAmountNpr!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  settlementEvidenceNote!: string;
}

export class AdjustCommissionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  newCalculatedAmountNpr!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  adjustmentReason!: string;
}

export interface CustomerOfferDto {
  readonly id: string;
  readonly offerCode: string;
  readonly dealCaseId: string;
  readonly propertyId: string;
  readonly parentOfferId: string | null;
  readonly amountNpr: string;
  readonly currency: string;
  readonly proposedTerms: string;
  readonly validUntil: string;
  readonly status: OfferStatus;
  readonly decisionReason: string | null;
  readonly decidedAt: string | null;
  readonly createdAt: string;
}

export interface CustomerBookingDto {
  readonly id: string;
  readonly bookingCode: string;
  readonly dealCaseId: string;
  readonly status: BookingStatus;
  readonly expectedAmountNpr: string;
  readonly claimedPaidAmountNpr: string;
  readonly verifiedPaidAmountNpr: string;
  readonly refundedAmountNpr: string;
  readonly dueDate: string;
  readonly createdAt: string;
}

export interface CustomerDealCaseDto {
  readonly id: string;
  readonly dealCode: string;
  readonly propertyId: string;
  readonly status: DealCaseStatus;
  readonly agreedPriceNpr: string | null;
  readonly currency: string;
  readonly version: number;
  readonly offers: readonly CustomerOfferDto[];
  readonly bookings: readonly CustomerBookingDto[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CommissionRecordResponseDto {
  readonly id: string;
  readonly commissionCode: string;
  readonly dealCaseId: string;
  readonly propertyId: string;
  readonly branchId: string;
  readonly ruleType: CommissionRuleType;
  readonly agreedTransactionAmountNpr: string;
  readonly ratePercent: string | null;
  readonly fixedAmountNpr: string | null;
  readonly calculatedAmountNpr: string;
  readonly settledAmountNpr: string;
  readonly currency: string;
  readonly responsibleParty: string;
  readonly payableParty: string;
  readonly agreementReference: string;
  readonly status: CommissionStatus;
  readonly isFinalized: boolean;
  readonly finalizedAt: string | null;
  readonly settlementEvidenceNote: string | null;
  readonly adjustmentReason: string | null;
  readonly createdAt: string;
}

export const DealTransactionMapper = {
  toCustomerDealDto(record: {
    id: string;
    dealCode: string;
    propertyId: string;
    status: DealCaseStatus;
    agreedPriceNpr: { toString(): string } | null;
    currency: string;
    version: number;
    createdAt: Date;
    updatedAt: Date;
    offers?: Array<{
      id: string;
      offerCode: string;
      dealCaseId: string;
      propertyId: string;
      parentOfferId: string | null;
      amountNpr: { toString(): string };
      currency: string;
      proposedTerms: string;
      validUntil: Date;
      status: OfferStatus;
      decisionReason: string | null;
      decidedAt: Date | null;
      createdAt: Date;
    }>;
    bookings?: Array<{
      id: string;
      bookingCode: string;
      dealCaseId: string;
      status: BookingStatus;
      expectedAmountNpr: { toString(): string };
      claimedPaidAmountNpr: { toString(): string };
      verifiedPaidAmountNpr: { toString(): string };
      refundedAmountNpr: { toString(): string };
      dueDate: Date;
      createdAt: Date;
    }>;
  }): CustomerDealCaseDto {
    return {
      id: record.id,
      dealCode: record.dealCode,
      propertyId: record.propertyId,
      status: record.status,
      agreedPriceNpr: record.agreedPriceNpr
        ? record.agreedPriceNpr.toString()
        : null,
      currency: record.currency,
      version: record.version,
      offers: (record.offers ?? []).map((o) => ({
        id: o.id,
        offerCode: o.offerCode,
        dealCaseId: o.dealCaseId,
        propertyId: o.propertyId,
        parentOfferId: o.parentOfferId,
        amountNpr: o.amountNpr.toString(),
        currency: o.currency,
        proposedTerms: o.proposedTerms,
        validUntil: o.validUntil.toISOString(),
        status: o.status,
        decisionReason: o.decisionReason,
        decidedAt: o.decidedAt ? o.decidedAt.toISOString() : null,
        createdAt: o.createdAt.toISOString(),
      })),
      bookings: (record.bookings ?? []).map((b) => ({
        id: b.id,
        bookingCode: b.bookingCode,
        dealCaseId: b.dealCaseId,
        status: b.status,
        expectedAmountNpr: b.expectedAmountNpr.toString(),
        claimedPaidAmountNpr: b.claimedPaidAmountNpr.toString(),
        verifiedPaidAmountNpr: b.verifiedPaidAmountNpr.toString(),
        refundedAmountNpr: b.refundedAmountNpr.toString(),
        dueDate: b.dueDate.toISOString(),
        createdAt: b.createdAt.toISOString(),
      })),
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  },

  toCommissionDto(record: {
    id: string;
    commissionCode: string;
    dealCaseId: string;
    propertyId: string;
    branchId: string;
    ruleType: CommissionRuleType;
    agreedTransactionAmountNpr: { toString(): string };
    ratePercent: { toString(): string } | null;
    fixedAmountNpr: { toString(): string } | null;
    calculatedAmountNpr: { toString(): string };
    settledAmountNpr: { toString(): string };
    currency: string;
    responsibleParty: string;
    payableParty: string;
    agreementReference: string;
    status: CommissionStatus;
    isFinalized: boolean;
    finalizedAt: Date | null;
    settlementEvidenceNote: string | null;
    adjustmentReason: string | null;
    createdAt: Date;
  }): CommissionRecordResponseDto {
    return {
      id: record.id,
      commissionCode: record.commissionCode,
      dealCaseId: record.dealCaseId,
      propertyId: record.propertyId,
      branchId: record.branchId,
      ruleType: record.ruleType,
      agreedTransactionAmountNpr: record.agreedTransactionAmountNpr.toString(),
      ratePercent: record.ratePercent ? record.ratePercent.toString() : null,
      fixedAmountNpr: record.fixedAmountNpr
        ? record.fixedAmountNpr.toString()
        : null,
      calculatedAmountNpr: record.calculatedAmountNpr.toString(),
      settledAmountNpr: record.settledAmountNpr.toString(),
      currency: record.currency,
      responsibleParty: record.responsibleParty,
      payableParty: record.payableParty,
      agreementReference: record.agreementReference,
      status: record.status,
      isFinalized: record.isFinalized,
      finalizedAt: record.finalizedAt ? record.finalizedAt.toISOString() : null,
      settlementEvidenceNote: record.settlementEvidenceNote,
      adjustmentReason: record.adjustmentReason,
      createdAt: record.createdAt.toISOString(),
    };
  },
} as const;
