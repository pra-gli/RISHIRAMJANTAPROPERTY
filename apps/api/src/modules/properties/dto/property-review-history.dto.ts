import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  PublicationStatus,
  TransactionStatus,
} from '../../../generated/prisma/enums.js';

const strictBooleanOrInvalid = ({
  obj,
  key,
}: {
  obj: Record<string, unknown>;
  key: string;
}) => {
  const raw = obj[key];
  if (raw === true || raw === false) return raw;
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return raw;
};

const strictTrueRequired = ({
  obj,
  key,
}: {
  obj: Record<string, unknown>;
  key: string;
}) => {
  const raw = obj[key];
  if (raw === true) return true;
  if (typeof raw === 'string' && raw.trim().toLowerCase() === 'true') {
    return true;
  }
  return raw;
};

export const REVIEW_QUEUE_STATUSES = [
  PublicationStatus.SUBMITTED,
  PublicationStatus.UNDER_REVIEW,
] as const;

export const MANAGEABLE_DEAL_STATUSES = [
  TransactionStatus.AVAILABLE,
  TransactionStatus.IN_NEGOTIATION,
  TransactionStatus.UNDER_OFFER,
] as const;

export class PropertyReviewsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

export class PropertyHistoryQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

export class ListReviewQueueQueryDto {
  @IsOptional()
  @IsUUID()
  branchId?: string;

  @IsOptional()
  @IsIn(REVIEW_QUEUE_STATUSES)
  status?: PublicationStatus;

  @IsOptional()
  @Transform(strictBooleanOrInvalid)
  @IsBoolean()
  assignedToMe?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

// =============================================================================
// Stage 3.3 Request Contracts (used by Stage 3.3.3 lifecycle & review services)
// =============================================================================

export class VersionedPropertyActionDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string | null;
}

export class ReasonPropertyActionDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

export class SubmitPropertyDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @Transform(strictTrueRequired)
  @IsBoolean()
  @IsIn([true], {
    message: 'confirmAccuracyDeclaration must be true to submit.',
  })
  confirmAccuracyDeclaration!: true;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  submissionNote?: string | null;
}

export class AssistedSubmitPropertyDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @Transform(strictTrueRequired)
  @IsBoolean()
  @IsIn([true], {
    message:
      'confirmAuthorizationDeclaration must be true for assisted submission.',
  })
  confirmAuthorizationDeclaration!: true;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  submissionNote?: string | null;
}

export class UpdateSoldShowcasePreferenceDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @Transform(strictBooleanOrInvalid)
  @IsBoolean()
  allowPublicSoldShowcase!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string | null;
}

export class StartPropertyReviewDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsOptional()
  @Transform(strictBooleanOrInvalid)
  @IsBoolean()
  assignToSelf?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  internalNotes?: string | null;
}

export class AssignPropertyReviewDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsUUID()
  reviewerUserId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class UpdateReviewNotesDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsString()
  @MaxLength(5000)
  internalNotes!: string;
}

export class ReviewDecisionWithOwnerMessageDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  decisionReason!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  ownerMessage!: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  internalNotes?: string | null;
}

export class ApprovePropertyReviewDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  decisionReason?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  ownerMessage?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  internalNotes?: string | null;
}

export class PublishPropertyDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class UpdateFeaturedStatusDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @Transform(strictBooleanOrInvalid)
  @IsBoolean()
  isFeatured!: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  featuredRank?: number | null;

  @IsOptional()
  @IsDateString()
  featuredUntil?: string | null;
}

export class UpdateTransactionStatusDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsEnum(TransactionStatus)
  @IsIn(MANAGEABLE_DEAL_STATUSES)
  transactionStatus!: TransactionStatus;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string | null;
}

export class ClosePropertyDealDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsIn(['SOLD', 'LEASED'])
  outcome!: 'SOLD' | 'LEASED';

  @IsOptional()
  @IsDateString()
  closedAt?: string | null;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}
