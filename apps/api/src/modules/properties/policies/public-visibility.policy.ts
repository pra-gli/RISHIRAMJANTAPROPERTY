import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  ListingPurpose,
  MediaModerationStatus,
  MediaProcessingStatus,
  PublicationStatus,
  TransactionStatus,
} from '../../../generated/prisma/enums.js';

export const ACTIVE_PUBLIC_TRANSACTION_STATUSES = [
  TransactionStatus.AVAILABLE,
  TransactionStatus.IN_NEGOTIATION,
  TransactionStatus.UNDER_OFFER,
] as const;

const ACTIVE_PUBLIC_TRANSACTION_STATUS_SET = new Set<TransactionStatus>(
  ACTIVE_PUBLIC_TRANSACTION_STATUSES,
);

export interface PropertyVisibilitySnapshot {
  readonly deletedAt: Date | null;
  readonly publicationStatus: PublicationStatus;
  readonly transactionStatus: TransactionStatus;
  readonly purpose?: ListingPurpose;
  readonly allowPublicSoldShowcase?: boolean;
  readonly isFeatured?: boolean;
  readonly featuredUntil?: Date | null;
}

export interface PropertyMediaVisibilitySnapshot {
  readonly deletedAt: Date | null;
  readonly processingStatus: MediaProcessingStatus;
  readonly moderationStatus: MediaModerationStatus;
  readonly exifStripped: boolean;
  readonly cleanBucket: string | null;
  readonly cleanObjectKey: string | null;
}

export type PublicDetailVisibilityMode = 'ACTIVE' | 'SOLD_SHOWCASE' | 'HIDDEN';

/**
 * Parameter-free SQL predicate fragments referencing `p` (`"app"."properties"`)
 * and `pm` (`"app"."property_media"`). Every raw PostGIS/search query MUST use
 * these fragments rather than reimplementing ad-hoc visibility checks.
 */
export const PUBLIC_VISIBILITY_SQL = {
  ACTIVE_PROPERTY_ALIAS_P: `
    p."deleted_at" IS NULL
    AND p."publication_status" = 'PUBLISHED'::"app"."PublicationStatus"
    AND p."transaction_status" IN (
      'AVAILABLE'::"app"."TransactionStatus",
      'IN_NEGOTIATION'::"app"."TransactionStatus",
      'UNDER_OFFER'::"app"."TransactionStatus"
    )
  `,
  SOLD_SHOWCASE_ALIAS_P: `
    p."deleted_at" IS NULL
    AND p."publication_status" = 'PUBLISHED'::"app"."PublicationStatus"
    AND p."transaction_status" = 'SOLD'::"app"."TransactionStatus"
    AND p."purpose" = 'SALE'::"app"."ListingPurpose"
    AND p."allow_public_sold_showcase" = TRUE
  `,
  APPROVED_MEDIA_ALIAS_PM: `
    pm."deleted_at" IS NULL
    AND pm."processing_status" = 'PROCESSED'::"app"."MediaProcessingStatus"
    AND pm."exif_stripped" = TRUE
    AND pm."moderation_status" = 'APPROVED'::"app"."MediaModerationStatus"
    AND pm."clean_bucket" IS NOT NULL
    AND pm."clean_object_key" IS NOT NULL
  `,
  PUBLIC_LOCATION_ALIAS_PA: `
    pa."public_location" IS NOT NULL
    AND pa."public_precision" <> 'NONE'::"app"."PublicLocationPrecision"
  `,
} as const;

export function isPropertyActiveMarketplaceEligible(
  property: PropertyVisibilitySnapshot | null | undefined,
): boolean {
  if (!property) {
    return false;
  }
  return (
    property.deletedAt === null &&
    property.publicationStatus === PublicationStatus.PUBLISHED &&
    ACTIVE_PUBLIC_TRANSACTION_STATUS_SET.has(property.transactionStatus)
  );
}

export function isPropertySoldShowcaseEligible(
  property: PropertyVisibilitySnapshot | null | undefined,
): boolean {
  if (!property) {
    return false;
  }
  return (
    property.deletedAt === null &&
    property.publicationStatus === PublicationStatus.PUBLISHED &&
    property.transactionStatus === TransactionStatus.SOLD &&
    property.purpose === ListingPurpose.SALE &&
    property.allowPublicSoldShowcase === true
  );
}

export function resolvePropertyPublicDetailMode(
  property: PropertyVisibilitySnapshot | null | undefined,
): PublicDetailVisibilityMode {
  if (isPropertyActiveMarketplaceEligible(property)) {
    return 'ACTIVE';
  }
  if (isPropertySoldShowcaseEligible(property)) {
    return 'SOLD_SHOWCASE';
  }
  return 'HIDDEN';
}

export function isMediaItemPubliclyDeliverable(
  media: PropertyMediaVisibilitySnapshot | null | undefined,
): boolean {
  if (!media) {
    return false;
  }
  return (
    media.deletedAt === null &&
    media.processingStatus === MediaProcessingStatus.PROCESSED &&
    media.exifStripped === true &&
    media.moderationStatus === MediaModerationStatus.APPROVED &&
    media.cleanBucket !== null &&
    media.cleanBucket.trim() !== '' &&
    media.cleanObjectKey !== null &&
    media.cleanObjectKey.trim() !== ''
  );
}

/**
 * Single authoritative Stage 3.5 Public Visibility Policy shared across all public
 * search, map, featured, sold-showcase, detail, and public media delivery paths.
 */
@Injectable()
export class PublicVisibilityPolicy {
  isActiveMarketplaceEligible(
    property: PropertyVisibilitySnapshot | null | undefined,
  ): boolean {
    return isPropertyActiveMarketplaceEligible(property);
  }

  isSoldShowcaseEligible(
    property: PropertyVisibilitySnapshot | null | undefined,
  ): boolean {
    return isPropertySoldShowcaseEligible(property);
  }

  isFeaturedEligible(
    property: PropertyVisibilitySnapshot | null | undefined,
    now: Date = new Date(),
  ): boolean {
    if (!this.isActiveMarketplaceEligible(property)) {
      return false;
    }
    if (!property?.isFeatured) {
      return false;
    }
    return (
      property.featuredUntil === null ||
      property.featuredUntil === undefined ||
      property.featuredUntil.getTime() > now.getTime()
    );
  }

  resolvePublicDetailMode(
    property: PropertyVisibilitySnapshot | null | undefined,
  ): PublicDetailVisibilityMode {
    return resolvePropertyPublicDetailMode(property);
  }

  isPublicMediaParentEligible(
    property: PropertyVisibilitySnapshot | null | undefined,
  ): boolean {
    return this.resolvePublicDetailMode(property) !== 'HIDDEN';
  }

  isPublicMediaEligible(params: {
    readonly property: PropertyVisibilitySnapshot | null | undefined;
    readonly media: PropertyMediaVisibilitySnapshot | null | undefined;
  }): boolean {
    return (
      this.isPublicMediaParentEligible(params.property) &&
      isMediaItemPubliclyDeliverable(params.media)
    );
  }

  buildActiveMarketplaceWhere(): Prisma.PropertyWhereInput {
    return {
      deletedAt: null,
      publicationStatus: PublicationStatus.PUBLISHED,
      transactionStatus: {
        in: [...ACTIVE_PUBLIC_TRANSACTION_STATUSES],
      },
    };
  }

  buildFeaturedWhere(now: Date = new Date()): Prisma.PropertyWhereInput {
    return {
      ...this.buildActiveMarketplaceWhere(),
      isFeatured: true,
      OR: [{ featuredUntil: null }, { featuredUntil: { gt: now } }],
    };
  }

  buildSoldShowcaseWhere(publicSoldMonth?: string): Prisma.PropertyWhereInput {
    return {
      deletedAt: null,
      publicationStatus: PublicationStatus.PUBLISHED,
      transactionStatus: TransactionStatus.SOLD,
      purpose: ListingPurpose.SALE,
      allowPublicSoldShowcase: true,
      ...(publicSoldMonth !== undefined ? { publicSoldMonth } : {}),
    };
  }

  buildPublicMediaWhere(): Prisma.PropertyMediaWhereInput {
    return {
      deletedAt: null,
      processingStatus: MediaProcessingStatus.PROCESSED,
      exifStripped: true,
      moderationStatus: MediaModerationStatus.APPROVED,
      cleanBucket: { not: null },
      cleanObjectKey: { not: null },
    };
  }
}
