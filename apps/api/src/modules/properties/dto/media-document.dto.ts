import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  DocumentVerificationStatus,
  LegalHoldScope,
  MediaModerationStatus,
  PropertyDocumentType,
  PropertyMediaType,
  UploadTargetKind,
} from '../../../generated/prisma/enums.js';

export class CreateUploadSessionDto {
  @IsEnum(UploadTargetKind)
  targetKind!: UploadTargetKind;

  @IsEnum(PropertyMediaType)
  @IsOptional()
  declaredMediaType?: PropertyMediaType;

  @IsEnum(PropertyDocumentType)
  @IsOptional()
  declaredDocumentType?: PropertyDocumentType;

  @IsString()
  @MinLength(3)
  @MaxLength(100)
  declaredMimeType!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(255)
  declaredFileName!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20 * 1024 * 1024)
  declaredSizeBytes!: number;

  @IsBoolean()
  @IsOptional()
  useMultipart?: boolean;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @IsOptional()
  partCount?: number;

  @IsString()
  @MaxLength(150)
  @IsOptional()
  title?: string;

  @IsString()
  @MaxLength(100)
  @IsOptional()
  documentNumber?: string;

  @IsDateString()
  @IsOptional()
  issuedDate?: string;

  @IsString()
  @MaxLength(150)
  @IsOptional()
  issuingOffice?: string;

  @IsBoolean()
  @IsOptional()
  isCover?: boolean;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1000)
  @IsOptional()
  sortOrder?: number;

  @IsString()
  @MaxLength(250)
  @IsOptional()
  altText?: string;
}

export class CompletedMultipartPartDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  partNumber!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  etag!: string;
}

export class CompleteUploadSessionDto {
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  @IsOptional()
  completionIdempotencyKey?: string;

  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => CompletedMultipartPartDto)
  @IsOptional()
  parts?: CompletedMultipartPartDto[];

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  expectedVersion?: number;
}

export class AbortUploadSessionDto {
  @IsString()
  @MaxLength(300)
  @IsOptional()
  reason?: string;
}

export class UpdateMediaMetadataDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsBoolean()
  @IsOptional()
  isCover?: boolean;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1000)
  @IsOptional()
  sortOrder?: number;

  @IsString()
  @MaxLength(250)
  @IsOptional()
  altText?: string | null;
}

export class ModerateMediaDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsEnum(MediaModerationStatus)
  decision!: MediaModerationStatus;

  @IsString()
  @MaxLength(500)
  @IsOptional()
  note?: string;
}

export class VerifyDocumentDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsEnum(DocumentVerificationStatus)
  decision!: DocumentVerificationStatus;

  @IsString()
  @MaxLength(500)
  @IsOptional()
  note?: string;
}

export class ArchiveOrDeleteAssetDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;

  @IsBoolean()
  @IsOptional()
  requestPurge?: boolean;
}

export class ApplyLegalHoldDto {
  @IsEnum(LegalHoldScope)
  scope!: LegalHoldScope;

  @IsUUID()
  @IsOptional()
  propertyDocumentId?: string;

  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(128)
  @IsOptional()
  idempotencyKey?: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  expectedVersion?: number;
}

export class ReleaseLegalHoldDto {
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;
}

export class CancelLegalHoldReleaseDto {
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;
}

export class ClearCircuitBreakerDto {
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;
}

export interface SafePropertyMediaDto {
  readonly id: string;
  readonly propertyId: string;
  readonly mediaType: PropertyMediaType;
  readonly mimeType: string;
  readonly fileSizeBytes: number;
  readonly widthPx: number | null;
  readonly heightPx: number | null;
  readonly scanStatus: string;
  readonly processingStatus: string;
  readonly moderationStatus: MediaModerationStatus;
  readonly exifStripped: boolean;
  readonly isCover: boolean;
  readonly sortOrder: number;
  readonly altText: string | null;
  readonly hasSanitizedAsset: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SafePropertyDocumentDto {
  readonly id: string;
  readonly propertyId: string;
  readonly documentType: PropertyDocumentType;
  readonly title: string;
  readonly documentNumber: string | null;
  readonly issuedDate: string | null;
  readonly issuingOffice: string | null;
  readonly mimeType: string;
  readonly fileSizeBytes: number;
  readonly pageCount: number | null;
  readonly scanStatus: string;
  readonly cdrApplied: boolean;
  readonly verificationStatus: DocumentVerificationStatus;
  readonly hasSanitizedDerivative: boolean;
  readonly isArchived: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}
