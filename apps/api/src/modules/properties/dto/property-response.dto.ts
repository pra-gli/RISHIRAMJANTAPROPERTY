import type {
  ListingPurpose,
  MeasurementSystem,
  PaymentFrequency,
  PriceUnit,
  PropertyCategory,
  PublicationStatus,
  RentalPeriod,
  TransactionStatus,
} from '../../../generated/prisma/enums.js';
import {
  PropertyLocationMapper,
  type PropertyAddressLocationEntity,
} from '../services/property-location.service.js';
import type {
  InternalPropertyLocationResponseDto,
  OwnerPropertyLocationResponseDto,
} from './property-location.dto.js';

type DecimalLike = { toString(): string } | string | null;

export interface PropertyTypeSummaryDto {
  readonly id: string;
  readonly code: string;
  readonly nameEn: string;
  readonly nameNe: string;
  readonly category: PropertyCategory;
  readonly requiresLandMeasurement: boolean;
  readonly requiresBuiltUpMeasurement: boolean;
}

export interface PropertyParcelResponseDto {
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
  readonly sheetNumber: string | null;
  readonly kittaNumber: string | null;
  readonly sortOrder: number;
}

export interface PropertyAmenityResponseDto {
  readonly amenityId: string;
  readonly code: string;
  readonly nameEn: string;
  readonly nameNe: string;
  readonly category: string;
  readonly valueText: string | null;
}

export interface OwnerPropertySummaryResponseDto {
  readonly id: string;
  readonly propertyCode: string;
  readonly slug: string;
  readonly title: string;
  readonly titleNe: string | null;
  readonly purpose: ListingPurpose;
  readonly askingPriceNpr: string;
  readonly priceUnit: PriceUnit;
  readonly isNegotiable: boolean;
  readonly canonicalAreaSqMeters: string;
  readonly derivedAreaSqFeet: string;
  readonly areaDisplaySummary: string;
  readonly publicationStatus: PublicationStatus;
  readonly transactionStatus: TransactionStatus;
  readonly allowPublicSoldShowcase: boolean;
  readonly hideExactPinPublicly: boolean;
  readonly version: number;
  readonly propertyType: PropertyTypeSummaryDto;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OwnerPropertyDetailResponseDto extends OwnerPropertySummaryResponseDto {
  readonly description: string;
  readonly descriptionNe: string | null;
  readonly rentalPeriod: RentalPeriod | null;
  readonly paymentFrequency: PaymentFrequency | null;
  readonly securityDepositNpr: string | null;
  readonly minimumLeaseMonths: number | null;
  readonly builtUpAreaSqFeet: string | null;
  readonly builtUpAreaSqMeters: string | null;
  readonly carpetAreaSqFeet: string | null;
  readonly bedrooms: number | null;
  readonly bathrooms: number | null;
  readonly floors: number | null;
  readonly roadWidthFeet: string | null;
  readonly facingDirection: string | null;
  readonly location: OwnerPropertyLocationResponseDto | null;
  readonly parcels: readonly PropertyParcelResponseDto[];
  readonly amenities: readonly PropertyAmenityResponseDto[];
}

export interface InternalPropertySummaryResponseDto extends OwnerPropertySummaryResponseDto {
  readonly ownerUserId: string;
  readonly createdByUserId: string;
  readonly branchId: string;
  readonly deletedAt: string | null;
  readonly deletedByUserId: string | null;
  readonly deletionReason: string | null;
}

export interface InternalPropertyDetailResponseDto extends InternalPropertySummaryResponseDto {
  readonly description: string;
  readonly descriptionNe: string | null;
  readonly rentalPeriod: RentalPeriod | null;
  readonly paymentFrequency: PaymentFrequency | null;
  readonly securityDepositNpr: string | null;
  readonly minimumLeaseMonths: number | null;
  readonly builtUpAreaSqFeet: string | null;
  readonly builtUpAreaSqMeters: string | null;
  readonly carpetAreaSqFeet: string | null;
  readonly bedrooms: number | null;
  readonly bathrooms: number | null;
  readonly floors: number | null;
  readonly roadWidthFeet: string | null;
  readonly facingDirection: string | null;
  readonly location: InternalPropertyLocationResponseDto | null;
  readonly parcels: readonly PropertyParcelResponseDto[];
  readonly amenities: readonly PropertyAmenityResponseDto[];
}

export interface PropertyRecordForMapping {
  readonly id: string;
  readonly propertyCode: string;
  readonly slug: string;
  readonly ownerUserId: string;
  readonly createdByUserId: string;
  readonly branchId: string;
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
  readonly publicationStatus: PublicationStatus;
  readonly transactionStatus: TransactionStatus;
  readonly allowPublicSoldShowcase: boolean;
  readonly hideExactPinPublicly: boolean;
  readonly version: number;
  readonly deletedAt: Date | null;
  readonly deletedByUserId: string | null;
  readonly deletionReason: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly propertyType: PropertyTypeSummaryDto;
  readonly address?: PropertyAddressLocationEntity | null;
  readonly landParcels?: readonly {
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
    readonly sheetNumber: string | null;
    readonly kittaNumber: string | null;
    readonly sortOrder: number;
  }[];
  readonly amenities?: readonly {
    readonly amenityId: string;
    readonly valueText: string | null;
    readonly amenity: {
      readonly code: string;
      readonly nameEn: string;
      readonly nameNe: string;
      readonly category: string;
    };
  }[];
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

function mapPropertyType(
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

function mapParcels(
  parcels: PropertyRecordForMapping['landParcels'],
): readonly PropertyParcelResponseDto[] {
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
    sheetNumber: p.sheetNumber,
    kittaNumber: p.kittaNumber,
    sortOrder: p.sortOrder,
  }));
}

function mapAmenities(
  amenities: PropertyRecordForMapping['amenities'],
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
 * Pure explicit response mappers that never expose raw Prisma entities or
 * unapproved confidential fields.
 */
export const PropertyResponseMapper = {
  toOwnerSummary(
    record: PropertyRecordForMapping,
  ): OwnerPropertySummaryResponseDto {
    return {
      id: record.id,
      propertyCode: record.propertyCode,
      slug: record.slug,
      title: record.title,
      titleNe: record.titleNe,
      purpose: record.purpose,
      askingPriceNpr: decToString(record.askingPriceNpr),
      priceUnit: record.priceUnit,
      isNegotiable: record.isNegotiable,
      canonicalAreaSqMeters: decToString(record.canonicalAreaSqMeters),
      derivedAreaSqFeet: decToString(record.derivedAreaSqFeet),
      areaDisplaySummary: record.areaDisplaySummary,
      publicationStatus: record.publicationStatus,
      transactionStatus: record.transactionStatus,
      allowPublicSoldShowcase: record.allowPublicSoldShowcase,
      hideExactPinPublicly: record.hideExactPinPublicly,
      version: record.version,
      propertyType: mapPropertyType(record.propertyType),
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  },

  toOwnerDetail(
    record: PropertyRecordForMapping,
  ): OwnerPropertyDetailResponseDto {
    return {
      ...PropertyResponseMapper.toOwnerSummary(record),
      description: record.description,
      descriptionNe: record.descriptionNe,
      rentalPeriod: record.rentalPeriod,
      paymentFrequency: record.paymentFrequency,
      securityDepositNpr: decToNullableString(record.securityDepositNpr),
      minimumLeaseMonths: record.minimumLeaseMonths,
      builtUpAreaSqFeet: decToNullableString(record.builtUpAreaSqFeet),
      builtUpAreaSqMeters: decToNullableString(record.builtUpAreaSqMeters),
      carpetAreaSqFeet: decToNullableString(record.carpetAreaSqFeet),
      bedrooms: record.bedrooms,
      bathrooms: record.bathrooms,
      floors: record.floors,
      roadWidthFeet: decToNullableString(record.roadWidthFeet),
      facingDirection: record.facingDirection,
      location: record.address
        ? PropertyLocationMapper.toOwnerLocationResponse(record, record.address)
        : null,
      parcels: mapParcels(record.landParcels),
      amenities: mapAmenities(record.amenities),
    };
  },

  toInternalSummary(
    record: PropertyRecordForMapping,
  ): InternalPropertySummaryResponseDto {
    return {
      ...PropertyResponseMapper.toOwnerSummary(record),
      ownerUserId: record.ownerUserId,
      createdByUserId: record.createdByUserId,
      branchId: record.branchId,
      deletedAt: record.deletedAt ? record.deletedAt.toISOString() : null,
      deletedByUserId: record.deletedByUserId,
      deletionReason: record.deletionReason,
    };
  },

  toInternalDetail(
    record: PropertyRecordForMapping,
  ): InternalPropertyDetailResponseDto {
    return {
      ...PropertyResponseMapper.toInternalSummary(record),
      description: record.description,
      descriptionNe: record.descriptionNe,
      rentalPeriod: record.rentalPeriod,
      paymentFrequency: record.paymentFrequency,
      securityDepositNpr: decToNullableString(record.securityDepositNpr),
      minimumLeaseMonths: record.minimumLeaseMonths,
      builtUpAreaSqFeet: decToNullableString(record.builtUpAreaSqFeet),
      builtUpAreaSqMeters: decToNullableString(record.builtUpAreaSqMeters),
      carpetAreaSqFeet: decToNullableString(record.carpetAreaSqFeet),
      bedrooms: record.bedrooms,
      bathrooms: record.bathrooms,
      floors: record.floors,
      roadWidthFeet: decToNullableString(record.roadWidthFeet),
      facingDirection: record.facingDirection,
      location: record.address
        ? PropertyLocationMapper.toInternalLocationResponse(
            record,
            record.address,
          )
        : null,
      parcels: mapParcels(record.landParcels),
      amenities: mapAmenities(record.amenities),
    };
  },
} as const;
