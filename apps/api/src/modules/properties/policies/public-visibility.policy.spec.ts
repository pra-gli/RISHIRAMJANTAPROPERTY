import { describe, expect, it } from 'vitest';
import {
  ListingPurpose,
  MediaModerationStatus,
  MediaProcessingStatus,
  MeasurementSystem,
  PriceUnit,
  PropertyCategory,
  PropertyMediaType,
  PublicLocationPrecision,
  PublicationStatus,
  TransactionStatus,
} from '../../../generated/prisma/enums.js';
import { LandMeasurementService } from '../services/land-measurement.service.js';
import { PublicPropertyMapper } from '../dto/public-marketplace.dto.js';
import {
  PublicVisibilityPolicy,
  type PropertyMediaVisibilitySnapshot,
  type PropertyVisibilitySnapshot,
} from './public-visibility.policy.js';

describe('PublicVisibilityPolicy & Stage 3.5 Unit Contracts', () => {
  const policy = new PublicVisibilityPolicy();
  const landService = new LandMeasurementService();

  const lifecycleMatrix: Array<{
    name: string;
    snapshot: PropertyVisibilitySnapshot;
    active: boolean;
    showcase: boolean;
    detailMode: 'ACTIVE' | 'SOLD_SHOWCASE' | 'HIDDEN';
  }> = [
    {
      name: 'DRAFT / NONE',
      snapshot: {
        deletedAt: null,
        publicationStatus: PublicationStatus.DRAFT,
        transactionStatus: TransactionStatus.NONE,
        purpose: ListingPurpose.SALE,
        allowPublicSoldShowcase: true,
      },
      active: false,
      showcase: false,
      detailMode: 'HIDDEN',
    },
    {
      name: 'SUBMITTED / NONE',
      snapshot: {
        deletedAt: null,
        publicationStatus: PublicationStatus.SUBMITTED,
        transactionStatus: TransactionStatus.NONE,
        purpose: ListingPurpose.SALE,
        allowPublicSoldShowcase: true,
      },
      active: false,
      showcase: false,
      detailMode: 'HIDDEN',
    },
    {
      name: 'UNDER_REVIEW / NONE',
      snapshot: {
        deletedAt: null,
        publicationStatus: PublicationStatus.UNDER_REVIEW,
        transactionStatus: TransactionStatus.NONE,
        purpose: ListingPurpose.SALE,
        allowPublicSoldShowcase: true,
      },
      active: false,
      showcase: false,
      detailMode: 'HIDDEN',
    },
    {
      name: 'REJECTED / NONE',
      snapshot: {
        deletedAt: null,
        publicationStatus: PublicationStatus.REJECTED,
        transactionStatus: TransactionStatus.NONE,
        purpose: ListingPurpose.SALE,
        allowPublicSoldShowcase: true,
      },
      active: false,
      showcase: false,
      detailMode: 'HIDDEN',
    },
    {
      name: 'APPROVED / AVAILABLE',
      snapshot: {
        deletedAt: null,
        publicationStatus: PublicationStatus.APPROVED,
        transactionStatus: TransactionStatus.AVAILABLE,
        purpose: ListingPurpose.SALE,
        allowPublicSoldShowcase: true,
      },
      active: false,
      showcase: false,
      detailMode: 'HIDDEN',
    },
    {
      name: 'PUBLISHED / AVAILABLE',
      snapshot: {
        deletedAt: null,
        publicationStatus: PublicationStatus.PUBLISHED,
        transactionStatus: TransactionStatus.AVAILABLE,
        purpose: ListingPurpose.SALE,
        allowPublicSoldShowcase: true,
      },
      active: true,
      showcase: false,
      detailMode: 'ACTIVE',
    },
    {
      name: 'PUBLISHED / IN_NEGOTIATION',
      snapshot: {
        deletedAt: null,
        publicationStatus: PublicationStatus.PUBLISHED,
        transactionStatus: TransactionStatus.IN_NEGOTIATION,
        purpose: ListingPurpose.SALE,
        allowPublicSoldShowcase: true,
      },
      active: true,
      showcase: false,
      detailMode: 'ACTIVE',
    },
    {
      name: 'PUBLISHED / UNDER_OFFER',
      snapshot: {
        deletedAt: null,
        publicationStatus: PublicationStatus.PUBLISHED,
        transactionStatus: TransactionStatus.UNDER_OFFER,
        purpose: ListingPurpose.SALE,
        allowPublicSoldShowcase: true,
      },
      active: true,
      showcase: false,
      detailMode: 'ACTIVE',
    },
    {
      name: 'PAUSED / AVAILABLE',
      snapshot: {
        deletedAt: null,
        publicationStatus: PublicationStatus.PAUSED,
        transactionStatus: TransactionStatus.AVAILABLE,
        purpose: ListingPurpose.SALE,
        allowPublicSoldShowcase: true,
      },
      active: false,
      showcase: false,
      detailMode: 'HIDDEN',
    },
    {
      name: 'WITHDRAWN / OFF_MARKET',
      snapshot: {
        deletedAt: null,
        publicationStatus: PublicationStatus.WITHDRAWN,
        transactionStatus: TransactionStatus.OFF_MARKET,
        purpose: ListingPurpose.SALE,
        allowPublicSoldShowcase: true,
      },
      active: false,
      showcase: false,
      detailMode: 'HIDDEN',
    },
    {
      name: 'EXPIRED / OFF_MARKET',
      snapshot: {
        deletedAt: null,
        publicationStatus: PublicationStatus.EXPIRED,
        transactionStatus: TransactionStatus.OFF_MARKET,
        purpose: ListingPurpose.SALE,
        allowPublicSoldShowcase: true,
      },
      active: false,
      showcase: false,
      detailMode: 'HIDDEN',
    },
    {
      name: 'PUBLISHED / SOLD / SALE / opt-in',
      snapshot: {
        deletedAt: null,
        publicationStatus: PublicationStatus.PUBLISHED,
        transactionStatus: TransactionStatus.SOLD,
        purpose: ListingPurpose.SALE,
        allowPublicSoldShowcase: true,
      },
      active: false,
      showcase: true,
      detailMode: 'SOLD_SHOWCASE',
    },
    {
      name: 'PUBLISHED / SOLD / SALE / opt-out',
      snapshot: {
        deletedAt: null,
        publicationStatus: PublicationStatus.PUBLISHED,
        transactionStatus: TransactionStatus.SOLD,
        purpose: ListingPurpose.SALE,
        allowPublicSoldShowcase: false,
      },
      active: false,
      showcase: false,
      detailMode: 'HIDDEN',
    },
    {
      name: 'WITHDRAWN / SOLD / SALE / opt-out',
      snapshot: {
        deletedAt: null,
        publicationStatus: PublicationStatus.WITHDRAWN,
        transactionStatus: TransactionStatus.SOLD,
        purpose: ListingPurpose.SALE,
        allowPublicSoldShowcase: false,
      },
      active: false,
      showcase: false,
      detailMode: 'HIDDEN',
    },
    {
      name: 'WITHDRAWN / LEASED / RENT',
      snapshot: {
        deletedAt: null,
        publicationStatus: PublicationStatus.WITHDRAWN,
        transactionStatus: TransactionStatus.LEASED,
        purpose: ListingPurpose.RENT,
        allowPublicSoldShowcase: true,
      },
      active: false,
      showcase: false,
      detailMode: 'HIDDEN',
    },
    {
      name: 'PUBLISHED / LEASED (defense in depth)',
      snapshot: {
        deletedAt: null,
        publicationStatus: PublicationStatus.PUBLISHED,
        transactionStatus: TransactionStatus.LEASED,
        purpose: ListingPurpose.RENT,
        allowPublicSoldShowcase: true,
      },
      active: false,
      showcase: false,
      detailMode: 'HIDDEN',
    },
    {
      name: 'Soft-deleted property',
      snapshot: {
        deletedAt: new Date('2026-12-20T00:00:00.000Z'),
        publicationStatus: PublicationStatus.PUBLISHED,
        transactionStatus: TransactionStatus.AVAILABLE,
        purpose: ListingPurpose.SALE,
        allowPublicSoldShowcase: true,
      },
      active: false,
      showcase: false,
      detailMode: 'HIDDEN',
    },
  ];

  it.each(lifecycleMatrix)(
    'evaluates full visibility matrix accurately for $name',
    ({ snapshot, active, showcase, detailMode }) => {
      expect(policy.isActiveMarketplaceEligible(snapshot)).toBe(active);
      expect(policy.isSoldShowcaseEligible(snapshot)).toBe(showcase);
      expect(policy.resolvePublicDetailMode(snapshot)).toBe(detailMode);
      expect(policy.isPublicMediaParentEligible(snapshot)).toBe(
        active || showcase,
      );
    },
  );

  it('enforces featured eligibility and featuredUntil expiration strictly', () => {
    const now = new Date('2026-12-21T06:00:00.000Z');
    const base: PropertyVisibilitySnapshot = {
      deletedAt: null,
      publicationStatus: PublicationStatus.PUBLISHED,
      transactionStatus: TransactionStatus.AVAILABLE,
      isFeatured: true,
      featuredUntil: null,
    };
    expect(policy.isFeaturedEligible(base, now)).toBe(true);
    expect(
      policy.isFeaturedEligible(
        { ...base, featuredUntil: new Date('2026-12-22T00:00:00.000Z') },
        now,
      ),
    ).toBe(true);
    expect(
      policy.isFeaturedEligible(
        { ...base, featuredUntil: new Date('2026-12-21T06:00:00.000Z') },
        now,
      ),
    ).toBe(false);
    expect(
      policy.isFeaturedEligible(
        { ...base, transactionStatus: TransactionStatus.SOLD },
        now,
      ),
    ).toBe(false);
  });

  it('enforces all Stage 3.4 media safety gates alongside parent visibility', () => {
    const activeParent: PropertyVisibilitySnapshot = {
      deletedAt: null,
      publicationStatus: PublicationStatus.PUBLISHED,
      transactionStatus: TransactionStatus.AVAILABLE,
      purpose: ListingPurpose.SALE,
      allowPublicSoldShowcase: true,
    };
    const validMedia: PropertyMediaVisibilitySnapshot = {
      deletedAt: null,
      processingStatus: MediaProcessingStatus.PROCESSED,
      moderationStatus: MediaModerationStatus.APPROVED,
      exifStripped: true,
      cleanBucket: 'rrjp-public-media-clean',
      cleanObjectKey: 'clean/prop/img.jpg',
    };

    expect(
      policy.isPublicMediaEligible({
        property: activeParent,
        media: validMedia,
      }),
    ).toBe(true);
    expect(
      policy.isPublicMediaEligible({
        property: activeParent,
        media: { ...validMedia, exifStripped: false },
      }),
    ).toBe(false);
    expect(
      policy.isPublicMediaEligible({
        property: activeParent,
        media: {
          ...validMedia,
          moderationStatus: MediaModerationStatus.PENDING,
        },
      }),
    ).toBe(false);
    expect(
      policy.isPublicMediaEligible({
        property: activeParent,
        media: {
          ...validMedia,
          processingStatus: MediaProcessingStatus.FAILED,
        },
      }),
    ).toBe(false);
    expect(
      policy.isPublicMediaEligible({
        property: activeParent,
        media: { ...validMedia, deletedAt: new Date() },
      }),
    ).toBe(false);
    expect(
      policy.isPublicMediaEligible({
        property: activeParent,
        media: { ...validMedia, cleanObjectKey: null },
      }),
    ).toBe(false);
  });

  it('converts all 9 land measurement filter units to canonical DECIMAL(18,6) sq meters using PropertyDecimal', () => {
    expect(
      landService.convertFilterAreaToCanonicalSqMeters('1', 'ROPANI'),
    ).toBe('508.737047');
    expect(landService.convertFilterAreaToCanonicalSqMeters('4', 'AANA')).toBe(
      '127.184262',
    );
    expect(landService.convertFilterAreaToCanonicalSqMeters('2', 'PAISA')).toBe(
      '15.898033',
    );
    expect(landService.convertFilterAreaToCanonicalSqMeters('4', 'DAAM')).toBe(
      '7.949016',
    );
    expect(landService.convertFilterAreaToCanonicalSqMeters('1', 'BIGHA')).toBe(
      '6772.631616',
    );
    expect(
      landService.convertFilterAreaToCanonicalSqMeters('2.5', 'KATTHA'),
    ).toBe('846.578952');
    expect(landService.convertFilterAreaToCanonicalSqMeters('10', 'DHUR')).toBe(
      '169.315790',
    );
    expect(
      landService.convertFilterAreaToCanonicalSqMeters('1000', 'SQ_FT'),
    ).toBe('92.903040');
    expect(
      landService.convertFilterAreaToCanonicalSqMeters('250.1234', 'SQ_METER'),
    ).toBe('250.123400');

    expect(() =>
      landService.convertFilterAreaToCanonicalSqMeters('1e3', 'AANA'),
    ).toThrow();
    expect(() =>
      landService.convertFilterAreaToCanonicalSqMeters('-1', 'ROPANI'),
    ).toThrow();
  });

  it('maps PublicSoldShowcaseDto without askingPriceNpr, priceUnit, or private fields and forces NONE public location privacy', () => {
    const sample = {
      id: '00000000-0000-4000-8000-000000000999',
      propertyCode: 'RRJP-202612-AAA11111',
      slug: 'sample-land-aaa11111',
      title: 'Sample Land Plot',
      titleNe: 'नमुना जग्गा',
      description: 'Clean plot facing south road',
      descriptionNe: null,
      purpose: ListingPurpose.SALE,
      askingPriceNpr: '1500000.00',
      priceUnit: PriceUnit.PER_AANA,
      isNegotiable: true,
      rentalPeriod: null,
      paymentFrequency: null,
      securityDepositNpr: null,
      minimumLeaseMonths: null,
      canonicalAreaSqMeters: '508.737047',
      derivedAreaSqFeet: '5476.0000',
      areaDisplaySummary: '1-0.00-0.00-0.00 (R-A-P-D) · 508.737047 sq m',
      builtUpAreaSqFeet: null,
      builtUpAreaSqMeters: null,
      carpetAreaSqFeet: null,
      bedrooms: null,
      bathrooms: null,
      floors: null,
      roadWidthFeet: '20.00',
      facingDirection: 'South',
      transactionStatus: TransactionStatus.SOLD,
      publicSoldMonth: '2026-12',
      isFeatured: false,
      publishedAt: new Date('2026-12-01T10:00:00.000Z'),
      propertyType: {
        id: '00000000-0000-4000-8000-000000000001',
        code: 'RESIDENTIAL_LAND',
        nameEn: 'Residential Land',
        nameNe: 'आवासीय जग्गा',
        category: PropertyCategory.LAND,
        requiresLandMeasurement: true,
        requiresBuiltUpMeasurement: false,
      },
      address: {
        province: 'Sudurpashchim Province',
        district: 'Kanchanpur',
        municipality: 'Punarbas',
        wardNumber: 6,
        toleLocality: 'Tribhuvanbasti',
        landmark: 'Near Main Chowk',
        publicPrecision: PublicLocationPrecision.NONE,
        isAdministrativeReferencePin: false,
        publicLatitude: '28.5000000',
        publicLongitude: '80.1000000',
        publicRadiusMeters: 500,
      },
      media: [
        {
          id: '00000000-0000-4000-8000-000000000777',
          mediaType: PropertyMediaType.IMAGE,
          isCover: true,
          sortOrder: 0,
          altText: 'Road view',
          widthPx: 1200,
          heightPx: 800,
        },
      ],
      landParcels: [
        {
          id: '00000000-0000-4000-8000-000000000888',
          parcelLabel: 'Plot 1',
          measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
          ropani: 1,
          aana: '0.00',
          paisa: '0.00',
          daam: '0.00',
          bigha: null,
          kattha: null,
          dhur: null,
          enteredAreaValue: null,
          derivedAreaSqFeet: '5476.0000',
          canonicalAreaSqMeters: '508.737047',
          sortOrder: 0,
        },
      ],
      amenities: [],
    };

    const soldDto = PublicPropertyMapper.toSoldShowcaseDto(sample);
    const soldRecord = soldDto as unknown as Record<string, unknown>;
    expect(soldDto.detailType).toBe('SOLD_SHOWCASE');
    expect(soldDto.publicSoldMonth).toBe('2026-12');
    expect(soldRecord.askingPriceNpr).toBeUndefined();
    expect(soldRecord.priceUnit).toBeUndefined();
    expect(soldRecord.soldAt).toBeUndefined();
    expect(soldDto.publicAddress?.publicLatitude).toBeNull();
    expect(soldDto.publicAddress?.publicLongitude).toBeNull();
    expect(soldDto.publicAddress?.publicRadiusMeters).toBeNull();
    expect(soldDto.publicAddress?.hideExactPinPublicly).toBe(true);
    expect(soldDto.coverMedia?.accessPath).toBe(
      '/api/v1/public/properties/00000000-0000-4000-8000-000000000999/media/00000000-0000-4000-8000-000000000777/access',
    );

    const activeDto = PublicPropertyMapper.toActiveDetailDto(sample);
    expect(activeDto.parcels[0]).not.toHaveProperty('kittaNumber');
    expect(activeDto.parcels[0]).not.toHaveProperty('sheetNumber');
  });
});
