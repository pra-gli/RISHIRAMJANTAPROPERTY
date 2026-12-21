import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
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
  AssignmentScope,
  InquiryStatus,
  ListingPurpose,
} from '../../../generated/prisma/enums.js';

/**
 * Authoritative open-inquiry statuses matching PostgreSQL partial unique index
 * `uq_property_inquiries_open_per_buyer` and `chk_property_inquiries_closure_consistency`.
 */
export const OPEN_INQUIRY_STATUSES = [
  InquiryStatus.NEW,
  InquiryStatus.ACKNOWLEDGED,
  InquiryStatus.BROKER_ASSIGNED,
  InquiryStatus.SITE_VISIT_REQUESTED,
  InquiryStatus.IN_PROGRESS,
] as const;

export const CLOSED_INQUIRY_STATUSES = [
  InquiryStatus.CLOSED_CONVERTED,
  InquiryStatus.CLOSED_NOT_INTERESTED,
  InquiryStatus.SPAM_REJECTED,
] as const;

export const OPEN_INQUIRY_STATUS_SET = new Set<InquiryStatus>(
  OPEN_INQUIRY_STATUSES,
);

export const CLOSED_INQUIRY_STATUS_SET = new Set<InquiryStatus>(
  CLOSED_INQUIRY_STATUSES,
);

const preserveScalarString = ({
  obj,
  key,
}: {
  obj: Record<string, unknown>;
  key: string;
}): unknown => obj[key];

export class CreateInquiryDto {
  @IsUUID('4')
  propertyId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  message!: string;

  @IsOptional()
  @IsDateString()
  preferredVisitDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  preferredContactWindow?: string;
}

export class ListMyInquiriesQueryDto {
  @IsOptional()
  @Transform(preserveScalarString)
  @IsEnum(InquiryStatus)
  status?: InquiryStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(512)
  cursor?: string;
}

export class ListAdminInquiriesQueryDto {
  @IsOptional()
  @Transform(preserveScalarString)
  @IsUUID('4')
  branchId?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsUUID('4')
  propertyId?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsEnum(InquiryStatus)
  status?: InquiryStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(512)
  cursor?: string;
}

export class UpdateInquiryStatusDto {
  @IsEnum(InquiryStatus)
  status!: InquiryStatus;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  internalNote?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  closedReason?: string;
}

export class AssignBrokerDto {
  @IsUUID('4')
  propertyId!: string;

  @IsOptional()
  @IsUUID('4')
  inquiryId?: string;

  @IsUUID('4')
  assignedToUserId!: string;

  @IsEnum(AssignmentScope)
  scope!: AssignmentScope;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  assignmentNote?: string;
}

export class ReassignBrokerDto {
  @IsUUID('4')
  assignedToUserId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  unassignReason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  assignmentNote?: string;
}

export class ListBrokerAssignmentsQueryDto {
  @IsOptional()
  @Transform(preserveScalarString)
  @IsUUID('4')
  propertyId?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsUUID('4')
  inquiryId?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsEnum(AssignmentScope)
  scope?: AssignmentScope;

  @IsOptional()
  @Transform(({ obj, key }) => {
    const raw = (obj as Record<string, unknown>)[key];
    if (raw === undefined) return undefined;
    if (raw === 'true' || raw === true) return true;
    if (raw === 'false' || raw === false) return false;
    return raw;
  })
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export interface CustomerInquiryResponseDto {
  readonly id: string;
  readonly inquiryCode: string;
  readonly status: InquiryStatus;
  readonly message: string;
  readonly preferredVisitDate: string | null;
  readonly preferredContactWindow: string | null;
  readonly closedReason: string | null;
  readonly closedAt: string | null;
  readonly property: {
    readonly propertyCode: string;
    readonly slug: string;
    readonly title: string;
    readonly purpose: ListingPurpose;
  };
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BrokerAssignmentResponseDto {
  readonly id: string;
  readonly propertyId: string;
  readonly inquiryId: string | null;
  readonly branchId: string;
  readonly assignedToUserId: string;
  readonly assignedByUserId: string;
  readonly scope: AssignmentScope;
  readonly isActive: boolean;
  readonly assignedAt: string;
  readonly assignmentNote: string | null;
  readonly unassignedAt: string | null;
  readonly unassignedByUserId: string | null;
  readonly unassignReason: string | null;
}

export interface InternalInquiryResponseDto extends CustomerInquiryResponseDto {
  readonly propertyId: string;
  readonly buyerUserId: string;
  readonly branchId: string;
  readonly internalNote: string | null;
  readonly closedByUserId: string | null;
  readonly activeAssignment: BrokerAssignmentResponseDto | null;
}

export interface InquiryRecordForMapping {
  readonly id: string;
  readonly inquiryCode: string;
  readonly propertyId: string;
  readonly buyerUserId: string;
  readonly branchId: string;
  readonly status: InquiryStatus;
  readonly message: string;
  readonly preferredVisitDate: Date | null;
  readonly preferredContactWindow: string | null;
  readonly internalNote: string | null;
  readonly closedReason: string | null;
  readonly closedAt: Date | null;
  readonly closedByUserId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly property: {
    readonly propertyCode: string;
    readonly slug: string;
    readonly title: string;
    readonly purpose: ListingPurpose;
  };
  readonly brokerAssignments?: readonly BrokerAssignmentRecordForMapping[];
}

export interface BrokerAssignmentRecordForMapping {
  readonly id: string;
  readonly propertyId: string;
  readonly inquiryId: string | null;
  readonly branchId: string;
  readonly assignedToUserId: string;
  readonly assignedByUserId: string;
  readonly scope: AssignmentScope;
  readonly isActive: boolean;
  readonly assignedAt: Date;
  readonly assignmentNote: string | null;
  readonly unassignedAt: Date | null;
  readonly unassignedByUserId: string | null;
  readonly unassignReason: string | null;
}

export const InquiryAssignmentMapper = {
  toCustomerDto(record: InquiryRecordForMapping): CustomerInquiryResponseDto {
    return {
      id: record.id,
      inquiryCode: record.inquiryCode,
      status: record.status,
      message: record.message,
      preferredVisitDate: record.preferredVisitDate
        ? record.preferredVisitDate.toISOString().slice(0, 10)
        : null,
      preferredContactWindow: record.preferredContactWindow,
      closedReason: record.closedReason,
      closedAt: record.closedAt ? record.closedAt.toISOString() : null,
      property: {
        propertyCode: record.property.propertyCode,
        slug: record.property.slug,
        title: record.property.title,
        purpose: record.property.purpose,
      },
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  },

  toInternalDto(record: InquiryRecordForMapping): InternalInquiryResponseDto {
    const active = record.brokerAssignments?.find((a) => a.isActive) ?? null;
    return {
      ...InquiryAssignmentMapper.toCustomerDto(record),
      propertyId: record.propertyId,
      buyerUserId: record.buyerUserId,
      branchId: record.branchId,
      internalNote: record.internalNote,
      closedByUserId: record.closedByUserId,
      activeAssignment: active
        ? InquiryAssignmentMapper.toAssignmentDto(active)
        : null,
    };
  },

  toAssignmentDto(
    record: BrokerAssignmentRecordForMapping,
  ): BrokerAssignmentResponseDto {
    return {
      id: record.id,
      propertyId: record.propertyId,
      inquiryId: record.inquiryId,
      branchId: record.branchId,
      assignedToUserId: record.assignedToUserId,
      assignedByUserId: record.assignedByUserId,
      scope: record.scope,
      isActive: record.isActive,
      assignedAt: record.assignedAt.toISOString(),
      assignmentNote: record.assignmentNote,
      unassignedAt: record.unassignedAt
        ? record.unassignedAt.toISOString()
        : null,
      unassignedByUserId: record.unassignedByUserId,
      unassignReason: record.unassignReason,
    };
  },
} as const;
