import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import type { PublicLocationPrecision } from '../../../generated/prisma/enums.js';

const preserveRawValue = ({
  obj,
  key,
}: {
  obj: Record<string, unknown>;
  key: string;
}) => obj[key];

export class OwnerUpsertPropertyLocationDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(16)
  provinceCode!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(16)
  districtCode!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(16)
  localLevelCode!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(35)
  wardNumber!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  toleLocality!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  landmark?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(250)
  privateStreetNote?: string | null;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsString()
  @MaxLength(32)
  exactLatitude?: string | null;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsString()
  @MaxLength(32)
  exactLongitude?: string | null;
}

export class InternalUpsertPropertyLocationDto extends OwnerUpsertPropertyLocationDto {
  @IsOptional()
  @IsString()
  @MaxLength(250)
  internalAssistanceNote?: string | null;
}

export class GrantExactLocationConsentDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @Transform(preserveRawValue)
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  expectedExactLatitude!: string;

  @Transform(preserveRawValue)
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  expectedExactLongitude!: string;
}

export class ApproveExactLocationDisclosureDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @Transform(preserveRawValue)
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  expectedExactLatitude!: string;

  @Transform(preserveRawValue)
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  expectedExactLongitude!: string;

  @IsOptional()
  @IsString()
  @MaxLength(250)
  approvalNote?: string | null;
}

export class RevokeExactLocationDisclosureDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsOptional()
  @IsString()
  @MaxLength(250)
  reason?: string | null;
}

export interface PublicPropertyLocationResponseDto {
  readonly propertyId: string;
  readonly province: string;
  readonly district: string;
  readonly municipality: string;
  readonly wardNumber: number;
  readonly toleLocality: string;
  readonly landmark: string | null;
  readonly publicPrecision: PublicLocationPrecision;
  readonly hideExactPinPublicly: boolean;
  readonly isAdministrativeReferencePin: boolean;
  readonly publicLatitude: string | null;
  readonly publicLongitude: string | null;
  readonly publicRadiusMeters: number | null;
}

export interface OwnerPropertyLocationResponseDto {
  readonly propertyId: string;
  readonly version: number;
  readonly province: string;
  readonly district: string;
  readonly municipality: string;
  readonly wardNumber: number;
  readonly toleLocality: string;
  readonly landmark: string | null;
  readonly privateStreetNote: string | null;
  readonly hasExactCoordinates: boolean;
  readonly exactLatitude: string | null;
  readonly exactLongitude: string | null;
  readonly hideExactPinPublicly: boolean;
  readonly publicPrecision: PublicLocationPrecision;
  readonly publicLatitude: string | null;
  readonly publicLongitude: string | null;
  readonly publicRadiusMeters: number | null;
  readonly isAdministrativeReferencePin: boolean;
  readonly consentGranted: boolean;
  readonly consentAt: string | null;
  readonly adminApproved: boolean;
  readonly approvedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface InternalPropertyLocationResponseDto {
  readonly propertyId: string;
  readonly branchId: string;
  readonly version: number;
  readonly province: string;
  readonly district: string;
  readonly municipality: string;
  readonly wardNumber: number;
  readonly toleLocality: string;
  readonly landmark: string | null;
  readonly privateStreetNote: string | null;
  readonly hasExactCoordinates: boolean;
  readonly exactLatitude: string | null;
  readonly exactLongitude: string | null;
  readonly hideExactPinPublicly: boolean;
  readonly publicPrecision: PublicLocationPrecision;
  readonly publicLatitude: string | null;
  readonly publicLongitude: string | null;
  readonly publicRadiusMeters: number | null;
  readonly isAdministrativeReferencePin: boolean;
  readonly exactLocationDisclosureConsentAt: string | null;
  readonly exactLocationDisclosureConsentByUserId: string | null;
  readonly exactLocationDisclosureApprovedAt: string | null;
  readonly exactLocationDisclosureApprovedByUserId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}
