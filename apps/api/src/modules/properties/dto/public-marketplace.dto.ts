import { Transform } from 'class-transformer';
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
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  ListingPurpose,
  PaymentFrequency,
  PriceUnit,
  PropertyCategory,
  PropertyMediaType,
  PublicLocationPrecision,
  RentalPeriod,
  TransactionStatus,
  type MeasurementSystem,
} from '../../../generated/prisma/enums.js';
import type {
  PropertyAmenityResponseDto,
  PropertyTypeSummaryDto,
} from './property-response.dto.js';
import type { SearchAreaUnit } from '../services/land-measurement.service.js';

export const SEARCH_AREA_UNITS = [
  'ROPANI',
  'AANA',
  'PAISA',
  'DAAM',
  'BIGHA',
  'KATTHA',
  'DHUR',
  'SQ_FT',
  'SQ_METER',
] as const;

export const AMENITY_MATCH_MODES = ['ANY', 'ALL'] as const;
export type AmenityMatchMode = (typeof AMENITY_MATCH_MODES)[number];

export const PUBLIC_SEARCH_SORT_OPTIONS = [
  'newest',
  'price_asc',
  'price_desc',
  'land_area_asc',
  'land_area_desc',
  'built_up_area_asc',
  'built_up_area_desc',
] as const;
export type PublicSearchSort = (typeof PUBLIC_SEARCH_SORT_OPTIONS)[number];

export const MAX_PUBLIC_SEARCH_LIMIT = 50;
export const DEFAULT_PUBLIC_SEARCH_LIMIT = 20;
export const MAX_PUBLIC_FEATURED_LIMIT = 24;
export const DEFAULT_PUBLIC_FEATURED_LIMIT = 12;
export const MAX_PUBLIC_MAP_LIMIT = 200;
export const DEFAULT_PUBLIC_MAP_LIMIT = 100;
export const MAX_AMENITY_FILTER_IDS = 20;

type DecimalLike = { toString(): string } | string | null;

/**
 * Preserves raw query scalar strings (rejecting repeated array values and stopping
 * ValidationPipe's enableImplicitConversion from coercing strings into numbers/booleans).
 */
const preserveScalarString = ({
  obj,
  key,
}: {
  obj: Record<string, unknown>;
  key: string;
}): unknown => obj[key];

const parseStrictQueryInt = ({
  obj,
  key,
}: {
  obj: Record<string, unknown>;
  key: string;
}): unknown => {
  const raw = obj[key];
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw === 'number') {
    return raw;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^-?\d+$/.test(trimmed)) {
      return Number.parseInt(trimmed, 10);
    }
  }
  return raw;
};

const parseStrictQueryBoolean = ({
  obj,
  key,
}: {
  obj: Record<string, unknown>;
  key: string;
}): unknown => {
  const raw = obj[key];
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw === 'boolean') {
    return raw;
  }
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'true') {
      return true;
    }
    if (normalized === 'false') {
      return false;
    }
  }
  return raw;
};

const parseAmenityIdList = ({
  obj,
  key,
}: {
  obj: Record<string, unknown>;
  key: string;
}): unknown => {
  const raw = obj[key];
  if (raw === undefined) {
    return undefined;
  }
  const items: unknown[] = [];
  if (typeof raw === 'string') {
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (trimmed) {
        items.push(trimmed);
      }
    }
    return items.length > 0 ? [...new Set(items)] : [];
  }
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry !== 'string') {
        return raw;
      }
      for (const part of entry.split(',')) {
        const trimmed = part.trim();
        if (trimmed) {
          items.push(trimmed);
        }
      }
    }
    return [...new Set(items)];
  }
  return raw;
};

export class PublicCatalogQueryDto {
  @IsOptional()
  @Transform(preserveScalarString)
  @IsEnum(PropertyCategory)
  category?: PropertyCategory;
}

export class PublicAmenityCatalogQueryDto {
  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(60)
  category?: string;
}

export class PublicPropertyFilterQueryBaseDto {
  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsEnum(PropertyCategory)
  category?: PropertyCategory;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsUUID('4')
  propertyTypeId?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(60)
  propertyTypeCode?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsEnum(ListingPurpose)
  purpose?: ListingPurpose;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(16)
  provinceCode?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(80)
  province?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(16)
  districtCode?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(80)
  district?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(16)
  municipalityCode?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(120)
  municipality?: string;

  @IsOptional()
  @Transform(parseStrictQueryInt)
  @IsInt()
  @Min(1)
  @Max(35)
  wardNumber?: number;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(120)
  locality?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(32)
  minLandArea?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(32)
  maxLandArea?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsEnum(SEARCH_AREA_UNITS)
  landAreaUnit?: SearchAreaUnit;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(32)
  minBuiltUpAreaSqFeet?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(32)
  maxBuiltUpAreaSqFeet?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(32)
  minPriceNpr?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(32)
  maxPriceNpr?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsEnum(PriceUnit)
  priceUnit?: PriceUnit;

  @IsOptional()
  @Transform(parseStrictQueryBoolean)
  @IsBoolean()
  isNegotiable?: boolean;

  @IsOptional()
  @Transform(parseStrictQueryInt)
  @IsInt()
  @Min(0)
  @Max(100)
  minBedrooms?: number;

  @IsOptional()
  @Transform(parseStrictQueryInt)
  @IsInt()
  @Min(0)
  @Max(100)
  minBathrooms?: number;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(40)
  facingDirection?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(16)
  minRoadWidthFeet?: string;

  @IsOptional()
  @Transform(parseAmenityIdList)
  @IsArray()
  @ArrayMaxSize(MAX_AMENITY_FILTER_IDS)
  @IsUUID('4', { each: true })
  amenityIds?: string[];

  @IsOptional()
  @Transform(preserveScalarString)
  @IsEnum(AMENITY_MATCH_MODES)
  amenityMatch?: AmenityMatchMode;
}

export class PublicPropertySearchQueryDto extends PublicPropertyFilterQueryBaseDto {
  @IsOptional()
  @Transform(preserveScalarString)
  @IsEnum(PUBLIC_SEARCH_SORT_OPTIONS)
  sort?: PublicSearchSort;

  @IsOptional()
  @Transform(parseStrictQueryInt)
  @IsInt()
  @Min(1)
  @Max(MAX_PUBLIC_SEARCH_LIMIT)
  limit?: number;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(512)
  cursor?: string;
}

export class PublicFeaturedQueryDto {
  @IsOptional()
  @Transform(preserveScalarString)
  @IsEnum(PropertyCategory)
  category?: PropertyCategory;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsEnum(ListingPurpose)
  purpose?: ListingPurpose;

  @IsOptional()
  @Transform(parseStrictQueryInt)
  @IsInt()
  @Min(1)
  @Max(MAX_PUBLIC_FEATURED_LIMIT)
  limit?: number;
}

export class PublicSoldShowcaseQueryDto {
  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, {
    message: 'month must strictly follow YYYY-MM format (01..12).',
  })
  month?: string;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsEnum(PropertyCategory)
  category?: PropertyCategory;

  @IsOptional()
  @Transform(parseStrictQueryInt)
  @IsInt()
  @Min(1)
  @Max(MAX_PUBLIC_SEARCH_LIMIT)
  limit?: number;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(512)
  cursor?: string;
}

export class PublicPropertyMapQueryDto extends PublicPropertyFilterQueryBaseDto {
  @Transform(preserveScalarString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  west!: string;

  @Transform(preserveScalarString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  south!: string;

  @Transform(preserveScalarString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  east!: string;

  @Transform(preserveScalarString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  north!: string;

  @IsOptional()
  @Transform(parseStrictQueryInt)
  @IsInt()
  @Min(1)
  @Max(MAX_PUBLIC_MAP_LIMIT)
  limit?: number;

  @IsOptional()
  @Transform(preserveScalarString)
  @IsString()
  @MaxLength(512)
  cursor?: string;
}

export interface PublicPropertyTypeCatalogDto extends PropertyTypeSummaryDto {
  readonly sortOrder: number;
  readonly isActive: boolean;
}

export interface PublicAmenityCatalogDto {
  readonly id: string;
  readonly code: string;
  readonly nameEn: string;
  readonly nameNe: string;
  readonly category: string;
  readonly iconName: string | null;
  readonly sortOrder: number;
  readonly isActive: boolean;
}

export interface PublicMediaReferenceDto {
  readonly id: string;
  readonly mediaType: PropertyMediaType;
  readonly isCover: boolean;
  readonly sortOrder: number;
  readonly altText: string | null;
  readonly widthPx: number | null;
  readonly heightPx: number | null;
  readonly accessPath: string;
}

export interface PublicAddressSummaryDto {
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

export interface PublicParcelSummaryDto {
  readonly id: string;
  readonly parcelLabel: string;
  readonly measurementSystem: MeasurementSystem;
  readonly ropani: number | null;
  readonly aana: string | null;
  readonly paisa: string | null;
  readonly daam: string | null;
  readonly bigha: number | null;
  readonly kattha: string | null;
  readonly dhur: string | null;
  readonly enteredAreaValue: string | null;
  readonly derivedAreaSqFeet: string;
  readonly canonicalAreaSqMeters: string;
  readonly sortOrder: number;
}

export interface PublicPropertyCardDto {
  readonly propertyCode: string;
  readonly slug: string;
  readonly title: string;
  readonly titleNe: string | null;
  readonly category: PropertyCategory;
  readonly propertyType: PropertyTypeSummaryDto;
  readonly purpose: ListingPurpose;
  readonly askingPriceNpr: string;
  readonly priceUnit: PriceUnit;
  readonly isNegotiable: boolean;
  readonly canonicalAreaSqMeters: string;
  readonly derivedAreaSqFeet: string;
  readonly areaDisplaySummary: string;
  readonly builtUpAreaSqFeet: string | null;
  readonly builtUpAreaSqMeters: string | null;
  readonly carpetAreaSqFeet: string | null;
  readonly bedrooms: number | null;
  readonly bathrooms: number | null;
  readonly floors: number | null;
  readonly roadWidthFeet: string | null;
  readonly facingDirection: string | null;
  readonly transactionStatus: TransactionStatus;
  readonly isFeatured: boolean;
  readonly publishedAt: string | null;
  readonly publicAddress: PublicAddressSummaryDto | null;
  readonly coverMedia: PublicMediaReferenceDto | null;
}

export interface PublicPropertyDetailDto extends PublicPropertyCardDto {
  readonly detailType: 'ACTIVE';
  readonly description: string;
  readonly descriptionNe: string | null;
  readonly rentalPeriod: RentalPeriod | null;
  readonly paymentFrequency: PaymentFrequency | null;
  readonly securityDepositNpr: string | null;
  readonly minimumLeaseMonths: number | null;
  readonly parcels: readonly PublicParcelSummaryDto[];
  readonly amenities: readonly PropertyAmenityResponseDto[];
  readonly media: readonly PublicMediaReferenceDto[];
}

export interface PublicSoldShowcaseDto {
  readonly detailType: 'SOLD_SHOWCASE';
  readonly propertyCode: string;
  readonly slug: string;
  readonly title: string;
  readonly titleNe: string | null;
  readonly description: string;
  readonly descriptionNe: string | null;
  readonly category: PropertyCategory;
  readonly propertyType: PropertyTypeSummaryDto;
  readonly purpose: 'SALE';
  readonly publicSoldMonth: string;
  readonly canonicalAreaSqMeters: string;
  readonly derivedAreaSqFeet: string;
  readonly areaDisplaySummary: string;
  readonly builtUpAreaSqFeet: string | null;
  readonly builtUpAreaSqMeters: string | null;
  readonly carpetAreaSqFeet: string | null;
  readonly bedrooms: number | null;
  readonly bathrooms: number | null;
  readonly floors: number | null;
  readonly roadWidthFeet: string | null;
  readonly facingDirection: string | null;
  readonly publicAddress: PublicAddressSummaryDto | null;
  readonly amenities: readonly PropertyAmenityResponseDto[];
  readonly coverMedia: PublicMediaReferenceDto | null;
  readonly media: readonly PublicMediaReferenceDto[];
}

export interface PublicMapFeaturePropertiesDto {
  readonly propertyCode: string;
  readonly slug: string;
  readonly title: string;
  readonly titleNe: string | null;
  readonly category: PropertyCategory;
  readonly propertyType: PropertyTypeSummaryDto;
  readonly purpose: ListingPurpose;
  readonly askingPriceNpr: string;
  readonly priceUnit: PriceUnit;
  readonly isNegotiable: boolean;
  readonly canonicalAreaSqMeters: string;
  readonly derivedAreaSqFeet: string;
  readonly areaDisplaySummary: string;
  readonly transactionStatus: TransactionStatus;
  readonly isFeatured: boolean;
  readonly publicPrecision: PublicLocationPrecision;
  readonly publicRadiusMeters: number | null;
  readonly isAdministrativeReferencePin: boolean;
  readonly coverMedia: PublicMediaReferenceDto | null;
}

export interface PublicMapFeatureDto {
  readonly type: 'Feature';
  readonly id: string;
  readonly geometry: {
    readonly type: 'Point';
    readonly coordinates: readonly [number, number];
  };
  readonly properties: PublicMapFeaturePropertiesDto;
}

export interface PublicMapFeatureCollectionDto {
  readonly type: 'FeatureCollection';
  readonly features: readonly PublicMapFeatureDto[];
  readonly totalMappedCount: number;
  readonly unmappedMatchingCount: number;
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
  readonly limit: number;
  readonly clusteringHint: 'CLIENT_SIDE_MAPLIBRE';
}

export interface PublicSearchCursorPageInfo {
  readonly limit: number;
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
}

export interface PublicPropertySearchResponseDto {
  readonly items: readonly PublicPropertyCardDto[];
  readonly pageInfo: PublicSearchCursorPageInfo;
  readonly appliedSort: PublicSearchSort;
}

export interface PublicFeaturedResponseDto {
  readonly items: readonly PublicPropertyCardDto[];
  readonly count: number;
}

export interface PublicSoldShowcaseListResponseDto {
  readonly items: readonly PublicSoldShowcaseDto[];
  readonly pageInfo: PublicSearchCursorPageInfo;
}

export interface PublicPropertyRecordInput {
  readonly id: string;
  readonly propertyCode: string;
  readonly slug: string;
  readonly title: string;
  readonly titleNe: string | null;
  readonly description: string;
  readonly descriptionNe: string | null;
  readonly purpose: ListingPurpose;
  readonly askingPriceNpr: DecimalLike;
  readonly priceUnit: PriceUnit;
  readonly isNegotiable: boolean;
  readonly rentalPeriod: RentalPeriod | null;
  readonly paymentFrequency: PaymentFrequency | null;
  readonly securityDepositNpr: DecimalLike;
  readonly minimumLeaseMonths: number | null;
  readonly canonicalAreaSqMeters: DecimalLike;
  readonly derivedAreaSqFeet: DecimalLike;
  readonly areaDisplaySummary: string;
  readonly builtUpAreaSqFeet: DecimalLike;
  readonly builtUpAreaSqMeters: DecimalLike;
  readonly carpetAreaSqFeet: DecimalLike;
  readonly bedrooms: number | null;
  readonly bathrooms: number | null;
  readonly floors: number | null;
  readonly roadWidthFeet: DecimalLike;
  readonly facingDirection: string | null;
  readonly transactionStatus: TransactionStatus;
  readonly publicSoldMonth: string | null;
  readonly isFeatured: boolean;
  readonly publishedAt: Date | null;
  readonly propertyType: PropertyTypeSummaryDto;
  readonly address: {
    readonly province: string;
    readonly district: string;
    readonly municipality: string;
    readonly wardNumber: number;
    readonly toleLocality: string;
    readonly landmark: string | null;
    readonly publicPrecision: PublicLocationPrecision;
    readonly isAdministrativeReferencePin: boolean;
    readonly publicLatitude: DecimalLike;
    readonly publicLongitude: DecimalLike;
    readonly publicRadiusMeters: number | null;
  } | null;
  readonly media: ReadonlyArray<{
    readonly id: string;
    readonly mediaType: PropertyMediaType;
    readonly isCover: boolean;
    readonly sortOrder: number;
    readonly altText: string | null;
    readonly widthPx: number | null;
    readonly heightPx: number | null;
  }>;
  readonly landParcels?: ReadonlyArray<{
    readonly id: string;
    readonly parcelLabel: string;
    readonly measurementSystem: MeasurementSystem;
    readonly ropani: number | null;
    readonly aana: DecimalLike;
    readonly paisa: DecimalLike;
    readonly daam: DecimalLike;
    readonly bigha: number | null;
    readonly kattha: DecimalLike;
    readonly dhur: DecimalLike;
    readonly enteredAreaValue: DecimalLike;
    readonly derivedAreaSqFeet: DecimalLike;
    readonly canonicalAreaSqMeters: DecimalLike;
    readonly sortOrder: number;
  }>;
  readonly amenities?: ReadonlyArray<{
    readonly amenityId: string;
    readonly valueText: string | null;
    readonly amenity: {
      readonly code: string;
      readonly nameEn: string;
      readonly nameNe: string;
      readonly category: string;
    };
  }>;
}

function decToString(value: DecimalLike): string {
  if (value === null || value === undefined) {
    return '0';
  }
  return typeof value === 'string' ? value : value.toString();
}

function decToNullableString(value: DecimalLike): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return typeof value === 'string' ? value : value.toString();
}

export function buildPublicMediaAccessPath(
  propertyId: string,
  mediaId: string,
): string {
  return `/api/v1/public/properties/${propertyId}/media/${mediaId}/access`;
}

export function mapPublicMediaReferences(
  propertyId: string,
  media: PublicPropertyRecordInput['media'],
): readonly PublicMediaReferenceDto[] {
  return media.map((m) => ({
    id: m.id,
    mediaType: m.mediaType,
    isCover: m.isCover,
    sortOrder: m.sortOrder,
    altText: m.altText,
    widthPx: m.widthPx,
    heightPx: m.heightPx,
    accessPath: buildPublicMediaAccessPath(propertyId, m.id),
  }));
}

export function selectPublicCoverMedia(
  mediaRefs: readonly PublicMediaReferenceDto[],
): PublicMediaReferenceDto | null {
  if (mediaRefs.length === 0) {
    return null;
  }
  return mediaRefs.find((m) => m.isCover) ?? mediaRefs[0] ?? null;
}

export function mapPublicAddressSummary(
  address: PublicPropertyRecordInput['address'],
): PublicAddressSummaryDto | null {
  if (!address) {
    return null;
  }

  // Respect existing Stage 3.2 privacy policy:
  // If publicPrecision is NONE (always true for exact-coordinate opt-in under current policy),
  // force publicLatitude/publicLongitude/publicRadiusMeters = null and hideExactPinPublicly = true.
  const hasApprovedPublicPin =
    address.publicPrecision !== PublicLocationPrecision.NONE &&
    address.publicLatitude !== null &&
    address.publicLongitude !== null;

  return {
    province: address.province,
    district: address.district,
    municipality: address.municipality,
    wardNumber: address.wardNumber,
    toleLocality: address.toleLocality,
    landmark: address.landmark,
    publicPrecision: hasApprovedPublicPin
      ? address.publicPrecision
      : PublicLocationPrecision.NONE,
    hideExactPinPublicly: true,
    isAdministrativeReferencePin: hasApprovedPublicPin
      ? address.isAdministrativeReferencePin
      : false,
    publicLatitude: hasApprovedPublicPin
      ? decToNullableString(address.publicLatitude)
      : null,
    publicLongitude: hasApprovedPublicPin
      ? decToNullableString(address.publicLongitude)
      : null,
    publicRadiusMeters: hasApprovedPublicPin
      ? address.publicRadiusMeters
      : null,
  };
}

function mapPropertyTypeSummary(
  propertyType: PropertyTypeSummaryDto,
): PropertyTypeSummaryDto {
  return {
    id: propertyType.id,
    code: propertyType.code,
    nameEn: propertyType.nameEn,
    nameNe: propertyType.nameNe,
    category: propertyType.category,
    requiresLandMeasurement: propertyType.requiresLandMeasurement,
    requiresBuiltUpMeasurement: propertyType.requiresBuiltUpMeasurement,
  };
}

function mapPublicParcels(
  parcels: PublicPropertyRecordInput['landParcels'],
): readonly PublicParcelSummaryDto[] {
  return (parcels ?? []).map((p) => ({
    id: p.id,
    parcelLabel: p.parcelLabel,
    measurementSystem: p.measurementSystem,
    ropani: p.ropani,
    aana: decToNullableString(p.aana),
    paisa: decToNullableString(p.paisa),
    daam: decToNullableString(p.daam),
    bigha: p.bigha,
    kattha: decToNullableString(p.kattha),
    dhur: decToNullableString(p.dhur),
    enteredAreaValue: decToNullableString(p.enteredAreaValue),
    derivedAreaSqFeet: decToString(p.derivedAreaSqFeet),
    canonicalAreaSqMeters: decToString(p.canonicalAreaSqMeters),
    sortOrder: p.sortOrder,
  }));
}

function mapPublicAmenities(
  amenities: PublicPropertyRecordInput['amenities'],
): readonly PropertyAmenityResponseDto[] {
  return (amenities ?? []).map((a) => ({
    amenityId: a.amenityId,
    code: a.amenity.code,
    nameEn: a.amenity.nameEn,
    nameNe: a.amenity.nameNe,
    category: a.amenity.category,
    valueText: a.valueText,
  }));
}

/**
 * Pure explicit public allowlist mappers. Never exposes owner IDs, contacts,
 * internal review notes, Kitta/sheet references, exact GPS, private street notes,
 * deal prices, commissions, or raw object storage buckets/keys.
 */
export const PublicPropertyMapper = {
  toCardDto(record: PublicPropertyRecordInput): PublicPropertyCardDto {
    const mediaRefs = mapPublicMediaReferences(record.id, record.media);
    return {
      propertyCode: record.propertyCode,
      slug: record.slug,
      title: record.title,
      titleNe: record.titleNe,
      category: record.propertyType.category,
      propertyType: mapPropertyTypeSummary(record.propertyType),
      purpose: record.purpose,
      askingPriceNpr: decToString(record.askingPriceNpr),
      priceUnit: record.priceUnit,
      isNegotiable: record.isNegotiable,
      canonicalAreaSqMeters: decToString(record.canonicalAreaSqMeters),
      derivedAreaSqFeet: decToString(record.derivedAreaSqFeet),
      areaDisplaySummary: record.areaDisplaySummary,
      builtUpAreaSqFeet: decToNullableString(record.builtUpAreaSqFeet),
      builtUpAreaSqMeters: decToNullableString(record.builtUpAreaSqMeters),
      carpetAreaSqFeet: decToNullableString(record.carpetAreaSqFeet),
      bedrooms: record.bedrooms,
      bathrooms: record.bathrooms,
      floors: record.floors,
      roadWidthFeet: decToNullableString(record.roadWidthFeet),
      facingDirection: record.facingDirection,
      transactionStatus: record.transactionStatus,
      isFeatured: record.isFeatured,
      publishedAt: record.publishedAt ? record.publishedAt.toISOString() : null,
      publicAddress: mapPublicAddressSummary(record.address),
      coverMedia: selectPublicCoverMedia(mediaRefs),
    };
  },

  toActiveDetailDto(
    record: PublicPropertyRecordInput,
  ): PublicPropertyDetailDto {
    const mediaRefs = mapPublicMediaReferences(record.id, record.media);
    return {
      ...PublicPropertyMapper.toCardDto(record),
      detailType: 'ACTIVE',
      description: record.description,
      descriptionNe: record.descriptionNe,
      rentalPeriod: record.rentalPeriod,
      paymentFrequency: record.paymentFrequency,
      securityDepositNpr: decToNullableString(record.securityDepositNpr),
      minimumLeaseMonths: record.minimumLeaseMonths,
      parcels: mapPublicParcels(record.landParcels),
      amenities: mapPublicAmenities(record.amenities),
      media: mediaRefs,
    };
  },

  toSoldShowcaseDto(record: PublicPropertyRecordInput): PublicSoldShowcaseDto {
    const mediaRefs = mapPublicMediaReferences(record.id, record.media);
    return {
      detailType: 'SOLD_SHOWCASE',
      propertyCode: record.propertyCode,
      slug: record.slug,
      title: record.title,
      titleNe: record.titleNe,
      description: record.description,
      descriptionNe: record.descriptionNe,
      category: record.propertyType.category,
      propertyType: mapPropertyTypeSummary(record.propertyType),
      purpose: 'SALE',
      publicSoldMonth: record.publicSoldMonth ?? '',
      canonicalAreaSqMeters: decToString(record.canonicalAreaSqMeters),
      derivedAreaSqFeet: decToString(record.derivedAreaSqFeet),
      areaDisplaySummary: record.areaDisplaySummary,
      builtUpAreaSqFeet: decToNullableString(record.builtUpAreaSqFeet),
      builtUpAreaSqMeters: decToNullableString(record.builtUpAreaSqMeters),
      carpetAreaSqFeet: decToNullableString(record.carpetAreaSqFeet),
      bedrooms: record.bedrooms,
      bathrooms: record.bathrooms,
      floors: record.floors,
      roadWidthFeet: decToNullableString(record.roadWidthFeet),
      facingDirection: record.facingDirection,
      publicAddress: mapPublicAddressSummary(record.address),
      amenities: mapPublicAmenities(record.amenities),
      coverMedia: selectPublicCoverMedia(mediaRefs),
      media: mediaRefs,
    };
  },
} as const;
