import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  ListingPurpose,
  MediaModerationStatus,
  MediaProcessingStatus,
  PriceUnit,
  PropertyDocumentType,
  PropertyMediaType,
  type PublicationStatus,
  type TransactionStatus,
} from '../../../generated/prisma/enums.js';
import type {
  LifecyclePropertySnapshot,
  SubmissionCompletenessFacts,
} from './property-lifecycle.policy.js';
import type { LandMeasurementService } from '../services/land-measurement.service.js';

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function assertUuid(
  value: unknown,
  fieldName: string,
): asserts value is string {
  if (typeof value !== 'string' || !UUID_REGEX.test(value)) {
    throw new BadRequestException(`${fieldName} must be a valid UUID.`);
  }
}

export function normalizeRequiredText(
  value: unknown,
  fieldName: string,
  maxLength: number,
): string {
  if (typeof value !== 'string') {
    throw new BadRequestException(`${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new BadRequestException(`${fieldName} must not be empty.`);
  }
  if (trimmed.length > maxLength) {
    throw new BadRequestException(
      `${fieldName} must not exceed ${maxLength} characters.`,
    );
  }
  return trimmed;
}

export function normalizeOptionalText(
  value: unknown,
  fieldName: string,
  maxLength: number,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new BadRequestException(`${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length > maxLength) {
    throw new BadRequestException(
      `${fieldName} must not exceed ${maxLength} characters.`,
    );
  }
  return trimmed;
}

export interface LockedPropertyForLifecycle extends LifecyclePropertySnapshot {
  readonly propertyCode: string;
  readonly slug: string;
  readonly askingPriceNpr: { toString(): string };
  readonly priceUnit: PriceUnit;
  readonly canonicalAreaSqMeters: { toString(): string };
  readonly builtUpAreaSqFeet: { toString(): string } | null;
  readonly carpetAreaSqFeet: { toString(): string } | null;
  readonly approvedAt: Date | null;
  readonly approvedByUserId: string | null;
  readonly publishedAt: Date | null;
  readonly publishedByUserId: string | null;
  readonly expiryCycleSeq: number;
  readonly soldAt: Date | null;
  readonly publicSoldMonth: string | null;
  readonly leasedAt: Date | null;
  readonly isFeatured: boolean;
  readonly legalHold: boolean;
  readonly version: number;
  readonly propertyType: {
    readonly id: string;
    readonly code: string;
    readonly requiresLandMeasurement: boolean;
    readonly requiresBuiltUpMeasurement: boolean;
    readonly isActive: boolean;
  };
}

const LOCKED_PROPERTY_LIFECYCLE_SELECT = {
  id: true,
  propertyCode: true,
  slug: true,
  ownerUserId: true,
  createdByUserId: true,
  submittedByUserId: true,
  branchId: true,
  purpose: true,
  askingPriceNpr: true,
  priceUnit: true,
  canonicalAreaSqMeters: true,
  builtUpAreaSqFeet: true,
  carpetAreaSqFeet: true,
  publicationStatus: true,
  transactionStatus: true,
  approvedAt: true,
  approvedByUserId: true,
  approvedReviewId: true,
  publishedAt: true,
  publishedByUserId: true,
  expiresAt: true,
  expiryCycleSeq: true,
  soldAt: true,
  publicSoldMonth: true,
  leasedAt: true,
  allowPublicSoldShowcase: true,
  isFeatured: true,
  legalHold: true,
  version: true,
  deletedAt: true,
  propertyType: {
    select: {
      id: true,
      code: true,
      requiresLandMeasurement: true,
      requiresBuiltUpMeasurement: true,
      isActive: true,
    },
  },
} as const;

/**
 * Acquires the mandatory parent `app.properties FOR UPDATE` row lock first
 * before reading lifecycle fields or child tables.
 */
export async function lockPropertyForLifecycle(
  tx: Prisma.TransactionClient,
  propertyId: string,
): Promise<LockedPropertyForLifecycle> {
  await tx.$queryRaw`
    SELECT "id"
    FROM "app"."properties"
    WHERE "id" = ${propertyId}::uuid
    FOR UPDATE
  `;

  const property = await tx.property.findUnique({
    where: { id: propertyId },
    select: LOCKED_PROPERTY_LIFECYCLE_SELECT,
  });

  if (!property) {
    throw new NotFoundException('Property not found.');
  }

  return property;
}

/**
 * Computes fail-closed media, document, address, and measurement readiness
 * inside an active transaction that ALREADY holds `app.properties FOR UPDATE`.
 * Child tables are locked in canonical deterministic order.
 */
export async function computeCompletenessFactsInLockedTx(params: {
  readonly tx: Prisma.TransactionClient;
  readonly property: LockedPropertyForLifecycle;
  readonly landMeasurementService: LandMeasurementService;
}): Promise<SubmissionCompletenessFacts> {
  const { tx, property, landMeasurementService } = params;

  // Deterministic child lock order after parent Property lock
  await tx.$queryRaw`
    SELECT "id" FROM "app"."property_addresses"
    WHERE "property_id" = ${property.id}::uuid
    FOR UPDATE
  `;
  const address = await tx.propertyAddress.findUnique({
    where: { propertyId: property.id },
    select: {
      id: true,
      province: true,
      district: true,
      municipality: true,
      wardNumber: true,
      toleLocality: true,
    },
  });

  await tx.$queryRaw`
    SELECT "id" FROM "app"."land_parcels"
    WHERE "property_id" = ${property.id}::uuid
    ORDER BY "id" ASC
    FOR UPDATE
  `;
  const parcels = await tx.landParcel.findMany({
    where: { propertyId: property.id },
    select: {
      measurementSystem: true,
      ropani: true,
      aana: true,
      paisa: true,
      daam: true,
      bigha: true,
      kattha: true,
      dhur: true,
      enteredAreaValue: true,
      canonicalAreaSqMeters: true,
      derivedAreaSqFeet: true,
    },
  });

  await tx.$queryRaw`
    SELECT "id" FROM "app"."property_media"
    WHERE "property_id" = ${property.id}::uuid
    ORDER BY "id" ASC
    FOR UPDATE
  `;
  const mediaRows = await tx.propertyMedia.findMany({
    where: { propertyId: property.id, deletedAt: null },
    select: {
      id: true,
      mediaType: true,
      processingStatus: true,
      exifStripped: true,
      moderationStatus: true,
      cleanBucket: true,
      cleanObjectKey: true,
    },
  });

  await tx.$queryRaw`
    SELECT "id" FROM "app"."property_documents"
    WHERE "property_id" = ${property.id}::uuid
    ORDER BY "id" ASC
    FOR UPDATE
  `;
  const docRows = await tx.propertyDocument.findMany({
    where: { propertyId: property.id, isArchived: false },
    select: {
      id: true,
      documentType: true,
      verificationStatus: true,
      uploadedByUserId: true,
      verifiedByUserId: true,
    },
  });

  const hasValidAddress = Boolean(
    address &&
    address.province.trim().length > 0 &&
    address.district.trim().length > 0 &&
    address.municipality.trim().length > 0 &&
    address.wardNumber >= 1 &&
    address.wardNumber <= 35 &&
    address.toleLocality.trim().length > 0,
  );

  let areaPositive = false;
  let builtUpPositive = false;
  let priceUnitCompatible: boolean;

  try {
    const summary = landMeasurementService.computePropertyAreaSummary({
      requiresLandMeasurement: property.propertyType.requiresLandMeasurement,
      requiresBuiltUpMeasurement:
        property.propertyType.requiresBuiltUpMeasurement,
      parcels: parcels.map((p) => ({
        measurementSystem: p.measurementSystem,
        ropani: p.ropani,
        aana: p.aana?.toString() ?? null,
        paisa: p.paisa?.toString() ?? null,
        daam: p.daam?.toString() ?? null,
        bigha: p.bigha,
        kattha: p.kattha?.toString() ?? null,
        dhur: p.dhur?.toString() ?? null,
        enteredAreaValue: p.enteredAreaValue?.toString() ?? null,
        canonicalAreaSqMeters: p.canonicalAreaSqMeters.toString(),
        derivedAreaSqFeet: p.derivedAreaSqFeet.toString(),
      })),
      builtUpAreaSqFeet: property.builtUpAreaSqFeet?.toString() ?? null,
      carpetAreaSqFeet: property.carpetAreaSqFeet?.toString() ?? null,
    });

    areaPositive = Number(summary.canonicalAreaSqMeters) > 0;
    builtUpPositive =
      summary.builtUpAreaSqFeet !== null &&
      Number(summary.builtUpAreaSqFeet) > 0;

    landMeasurementService.validatePriceUnitCompatibility({
      requiresLandMeasurement: property.propertyType.requiresLandMeasurement,
      requiresBuiltUpMeasurement:
        property.propertyType.requiresBuiltUpMeasurement,
      canonicalAreaSqMeters: summary.canonicalAreaSqMeters,
      priceUnit: property.priceUnit,
    });
    priceUnitCompatible = true;
  } catch {
    priceUnitCompatible = false;
  }

  // Also check SALE vs RENT/LEASE price unit compatibility directly
  if (
    property.purpose === ListingPurpose.SALE &&
    (property.priceUnit === PriceUnit.PER_MONTH ||
      property.priceUnit === PriceUnit.PER_YEAR ||
      property.priceUnit === PriceUnit.PER_TERM)
  ) {
    priceUnitCompatible = false;
  }

  const hasProcessedSubmissionImage = mediaRows.some(
    (m) =>
      m.mediaType === PropertyMediaType.IMAGE &&
      m.processingStatus === MediaProcessingStatus.PROCESSED &&
      m.exifStripped === true,
  );

  const hasApprovedPublicationImage = mediaRows.some(
    (m) =>
      m.mediaType === PropertyMediaType.IMAGE &&
      m.processingStatus === MediaProcessingStatus.PROCESSED &&
      m.exifStripped === true &&
      m.moderationStatus === MediaModerationStatus.APPROVED &&
      m.cleanBucket !== null &&
      m.cleanObjectKey !== null,
  );

  const isPrimaryOwnershipDoc = (docType: PropertyDocumentType) =>
    docType === PropertyDocumentType.LALPURJA ||
    docType === PropertyDocumentType.OWNERSHIP_DEED;

  const hasNonRejectedPrimaryOwnershipDoc = docRows.some(
    (d) =>
      isPrimaryOwnershipDoc(d.documentType) &&
      d.verificationStatus !== 'REJECTED' &&
      d.verificationStatus !== 'EXPIRED',
  );

  const hasVerifiedPrimaryOwnershipDoc = docRows.some(
    (d) =>
      isPrimaryOwnershipDoc(d.documentType) &&
      d.verificationStatus === 'VERIFIED',
  );

  const hasVerifiedAuthorizationLetter = docRows.some(
    (d) =>
      d.documentType === PropertyDocumentType.AUTHORIZATION_LETTER &&
      d.verificationStatus === 'VERIFIED' &&
      d.verifiedByUserId !== null &&
      d.verifiedByUserId !== d.uploadedByUserId &&
      d.verifiedByUserId !== property.createdByUserId,
  );

  return {
    hasValidAddress,
    requiresLandMeasurement: property.propertyType.requiresLandMeasurement,
    requiresBuiltUpMeasurement:
      property.propertyType.requiresBuiltUpMeasurement,
    landParcelCount: parcels.length,
    hasPositiveLandArea: areaPositive,
    hasPositiveBuiltUpArea: builtUpPositive,
    isPriceUnitCompatible: priceUnitCompatible,
    hasProcessedSubmissionImage,
    hasApprovedPublicationImage,
    hasNonRejectedPrimaryOwnershipDoc,
    hasVerifiedPrimaryOwnershipDoc,
    hasVerifiedAuthorizationLetter,
  };
}

export function isAssistedListing(property: {
  readonly ownerUserId: string;
  readonly createdByUserId: string;
  readonly submittedByUserId: string | null;
}): boolean {
  return (
    property.createdByUserId !== property.ownerUserId ||
    (property.submittedByUserId !== null &&
      property.submittedByUserId !== property.ownerUserId)
  );
}

export type LifecycleEventTuple = {
  readonly publicationStatus: PublicationStatus;
  readonly transactionStatus: TransactionStatus;
};
