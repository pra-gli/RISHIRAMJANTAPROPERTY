import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  ListingPurpose,
  MeasurementSystem,
  PaymentFrequency,
  PriceUnit,
  PublicationStatus,
  RentalPeriod,
} from '../../../generated/prisma/enums.js';

const preserveRawValue = ({
  obj,
  key,
}: {
  obj: Record<string, unknown>;
  key: string;
}) => obj[key];

export class ParcelInputDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  parcelLabel!: string;

  @IsEnum(MeasurementSystem)
  measurementSystem!: MeasurementSystem;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsInt()
  @Min(0)
  ropani?: number | null;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsString()
  @MaxLength(32)
  aana?: string | null;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsString()
  @MaxLength(32)
  paisa?: string | null;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsString()
  @MaxLength(32)
  daam?: string | null;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsInt()
  @Min(0)
  bigha?: number | null;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsString()
  @MaxLength(32)
  kattha?: string | null;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsString()
  @MaxLength(32)
  dhur?: string | null;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsString()
  @MaxLength(32)
  enteredAreaValue?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  sheetNumber?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  kittaNumber?: string | null;
}

export class AmenitySelectionDto {
  @IsUUID()
  amenityId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  valueText?: string | null;
}

export class CreatePropertyDraftDto {
  @IsUUID()
  propertyTypeId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  titleNe?: string | null;

  @IsString()
  @IsNotEmpty()
  @MaxLength(10000)
  description!: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  descriptionNe?: string | null;

  @IsEnum(ListingPurpose)
  purpose!: ListingPurpose;

  @Transform(preserveRawValue)
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  askingPriceNpr!: string;

  @IsEnum(PriceUnit)
  priceUnit!: PriceUnit;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsBoolean()
  isNegotiable?: boolean;

  @IsOptional()
  @IsEnum(RentalPeriod)
  rentalPeriod?: RentalPeriod | null;

  @IsOptional()
  @IsEnum(PaymentFrequency)
  paymentFrequency?: PaymentFrequency | null;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsString()
  @MaxLength(32)
  securityDepositNpr?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  minimumLeaseMonths?: number | null;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsString()
  @MaxLength(32)
  builtUpAreaSqFeet?: string | null;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsString()
  @MaxLength(32)
  carpetAreaSqFeet?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  bedrooms?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  bathrooms?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  floors?: number | null;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsString()
  @MaxLength(32)
  roadWidthFeet?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  facingDirection?: string | null;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsBoolean()
  allowPublicSoldShowcase?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ParcelInputDto)
  parcels?: ParcelInputDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => AmenitySelectionDto)
  amenities?: AmenitySelectionDto[];
}

export class InternalCreatePropertyDraftDto extends CreatePropertyDraftDto {
  @IsUUID()
  ownerUserId!: string;

  @IsUUID()
  branchId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(250)
  internalAssistanceNote?: string | null;
}

export class UpdatePropertyDraftDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsOptional()
  @IsUUID()
  propertyTypeId?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  titleNe?: string | null;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(10000)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  descriptionNe?: string | null;

  @IsOptional()
  @IsEnum(ListingPurpose)
  purpose?: ListingPurpose;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  askingPriceNpr?: string;

  @IsOptional()
  @IsEnum(PriceUnit)
  priceUnit?: PriceUnit;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsBoolean()
  isNegotiable?: boolean;

  @IsOptional()
  @IsEnum(RentalPeriod)
  rentalPeriod?: RentalPeriod | null;

  @IsOptional()
  @IsEnum(PaymentFrequency)
  paymentFrequency?: PaymentFrequency | null;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsString()
  @MaxLength(32)
  securityDepositNpr?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  minimumLeaseMonths?: number | null;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsString()
  @MaxLength(32)
  builtUpAreaSqFeet?: string | null;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsString()
  @MaxLength(32)
  carpetAreaSqFeet?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  bedrooms?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  bathrooms?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  floors?: number | null;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsString()
  @MaxLength(32)
  roadWidthFeet?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  facingDirection?: string | null;

  @IsOptional()
  @Transform(preserveRawValue)
  @IsBoolean()
  allowPublicSoldShowcase?: boolean;
}

export class InternalUpdatePropertyDraftDto extends UpdatePropertyDraftDto {
  @IsOptional()
  @IsString()
  @MaxLength(250)
  internalAssistanceNote?: string | null;
}

export class ReplacePropertyParcelsDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ParcelInputDto)
  parcels!: ParcelInputDto[];
}

export class ReplacePropertyAmenitiesDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => AmenitySelectionDto)
  amenities!: AmenitySelectionDto[];
}

export class SoftDeletePropertyDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  deletionReason!: string;
}

export class RestorePropertyDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  restorationReason?: string | null;
}

export class ListAdminPropertiesQueryDto {
  @IsOptional()
  @IsUUID()
  branchId?: string;

  @IsOptional()
  @Transform(({ obj, key }) => {
    const raw = (obj as Record<string, unknown>)[key];
    if (raw === 'true' || raw === true) return true;
    if (raw === 'false' || raw === false) return false;
    return raw;
  })
  @IsBoolean()
  includeDeleted?: boolean;

  @IsOptional()
  @IsEnum(PublicationStatus)
  publicationStatus?: PublicationStatus;
}
