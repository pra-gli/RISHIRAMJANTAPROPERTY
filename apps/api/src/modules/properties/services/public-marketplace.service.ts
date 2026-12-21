import { createHash } from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';
import {
  ListingPurpose,
  MediaModerationStatus,
  MediaProcessingStatus,
  PriceUnit,
  PropertyCategory,
  PropertyMediaType,
  PublicLocationPrecision,
  type TransactionStatus,
} from '../../../generated/prisma/enums.js';
import {
  DEFAULT_PUBLIC_FEATURED_LIMIT,
  DEFAULT_PUBLIC_MAP_LIMIT,
  DEFAULT_PUBLIC_SEARCH_LIMIT,
  MAX_PUBLIC_FEATURED_LIMIT,
  MAX_PUBLIC_MAP_LIMIT,
  MAX_PUBLIC_SEARCH_LIMIT,
  PublicPropertyMapper,
  buildPublicMediaAccessPath,
  type AmenityMatchMode,
  type PublicAmenityCatalogDto,
  type PublicFeaturedResponseDto,
  type PublicMapFeatureCollectionDto,
  type PublicMapFeatureDto,
  type PublicMediaReferenceDto,
  type PublicPropertyCardDto,
  type PublicPropertyDetailDto,
  type PublicPropertyFilterQueryBaseDto,
  type PublicPropertyMapQueryDto,
  type PublicPropertyRecordInput,
  type PublicPropertySearchQueryDto,
  type PublicPropertySearchResponseDto,
  type PublicPropertyTypeCatalogDto,
  type PublicSearchSort,
  type PublicSoldShowcaseDto,
  type PublicSoldShowcaseListResponseDto,
  type PublicSoldShowcaseQueryDto,
  type PublicFeaturedQueryDto,
} from '../dto/public-marketplace.dto.js';
import {
  PUBLIC_VISIBILITY_SQL,
  PublicVisibilityPolicy,
} from '../policies/public-visibility.policy.js';
import { UUID_REGEX } from '../policies/property-readiness.helper.js';
import {
  COLUMN_DECIMAL_LIMITS,
  LandMeasurementService,
  PropertyDecimal,
} from './land-measurement.service.js';
import { NepalAdminCatalogService } from './nepal-admin-catalog.service.js';
import {
  NEPAL_LATITUDE_MAX,
  NEPAL_LATITUDE_MIN,
  NEPAL_LONGITUDE_MAX,
  NEPAL_LONGITUDE_MIN,
} from './property-location.service.js';

const SALE_DISALLOWED_PRICE_UNITS = new Set<PriceUnit>([
  PriceUnit.PER_MONTH,
  PriceUnit.PER_YEAR,
  PriceUnit.PER_TERM,
]);

const RENT_LEASE_ALLOWED_PRICE_UNITS = new Set<PriceUnit>([
  PriceUnit.PER_MONTH,
  PriceUnit.PER_YEAR,
  PriceUnit.PER_TERM,
  PriceUnit.TOTAL,
]);

const STRICT_ISO_DATE_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const STRICT_DECIMAL_CURSOR_REGEX = /^\d+(?:\.\d+)?$/;
const STRICT_SOLD_MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

const MAP_MAX_SPAN_LNG = new PropertyDecimal(NEPAL_LONGITUDE_MAX).minus(
  new PropertyDecimal(NEPAL_LONGITUDE_MIN),
);
const MAP_MAX_SPAN_LAT = new PropertyDecimal(NEPAL_LATITUDE_MAX).minus(
  new PropertyDecimal(NEPAL_LATITUDE_MIN),
);

interface NormalizedPublicFilters {
  readonly q?: string;
  readonly category?: PropertyCategory;
  readonly propertyTypeId?: string;
  readonly propertyTypeCode?: string;
  readonly purpose?: ListingPurpose;
  readonly resolvedProvince?: string;
  readonly resolvedDistrict?: string;
  readonly resolvedMunicipality?: string;
  readonly wardNumber?: number;
  readonly locality?: string;
  readonly minCanonicalAreaSqMeters?: string;
  readonly maxCanonicalAreaSqMeters?: string;
  readonly minBuiltUpAreaSqFeet?: string;
  readonly maxBuiltUpAreaSqFeet?: string;
  readonly minPriceNpr?: string;
  readonly maxPriceNpr?: string;
  readonly priceUnit?: PriceUnit;
  readonly isNegotiable?: boolean;
  readonly minBedrooms?: number;
  readonly minBathrooms?: number;
  readonly facingDirection?: string;
  readonly minRoadWidthFeet?: string;
  readonly amenityIds: readonly string[];
  readonly amenityMatch: AmenityMatchMode;
}

interface NormalizedMapBounds {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
  readonly westStr: string;
  readonly southStr: string;
  readonly eastStr: string;
  readonly northStr: string;
}

interface SearchCursorPayload {
  readonly v: 1;
  readonly endpoint: 'search';
  readonly s: PublicSearchSort;
  readonly f: string;
  readonly p: string | null;
  readonly t: string;
  readonly id: string;
}

interface MapCursorPayload {
  readonly v: 1;
  readonly endpoint: 'map';
  readonly f: string;
  readonly feat: boolean;
  readonly t: string;
  readonly id: string;
}

interface SoldShowcaseCursorPayload {
  readonly v: 1;
  readonly endpoint: 'sold_showcase';
  readonly f: string;
  readonly sa: string;
  readonly id: string;
}

interface RawSearchPropertyRow {
  readonly id: string;
  readonly property_code: string;
  readonly slug: string;
  readonly title: string;
  readonly title_ne: string | null;
  readonly purpose: ListingPurpose;
  readonly asking_price_npr: Prisma.Decimal | string;
  readonly price_unit: PriceUnit;
  readonly is_negotiable: boolean;
  readonly canonical_area_sq_meters: Prisma.Decimal | string;
  readonly derived_area_sq_feet: Prisma.Decimal | string;
  readonly area_display_summary: string;
  readonly built_up_area_sq_feet: Prisma.Decimal | string | null;
  readonly built_up_area_sq_meters: Prisma.Decimal | string | null;
  readonly carpet_area_sq_feet: Prisma.Decimal | string | null;
  readonly bedrooms: number | null;
  readonly bathrooms: number | null;
  readonly floors: number | null;
  readonly road_width_feet: Prisma.Decimal | string | null;
  readonly facing_direction: string | null;
  readonly transaction_status: TransactionStatus;
  readonly is_featured: boolean;
  readonly published_at: Date | null;
  readonly sort_ts: Date;
  readonly pt_id: string;
  readonly pt_code: string;
  readonly pt_name_en: string;
  readonly pt_name_ne: string;
  readonly pt_category: PropertyCategory;
  readonly pt_req_land: boolean;
  readonly pt_req_builtup: boolean;
  readonly addr_province: string | null;
  readonly addr_district: string | null;
  readonly addr_municipality: string | null;
  readonly addr_ward_number: number | null;
  readonly addr_tole_locality: string | null;
  readonly addr_landmark: string | null;
  readonly addr_public_precision: PublicLocationPrecision | null;
  readonly addr_is_admin_ref: boolean | null;
  readonly addr_public_lat: Prisma.Decimal | string | null;
  readonly addr_public_lng: Prisma.Decimal | string | null;
  readonly addr_public_radius_meters: number | null;
}

interface RawMapPropertyRow {
  readonly id: string;
  readonly property_code: string;
  readonly slug: string;
  readonly title: string;
  readonly title_ne: string | null;
  readonly purpose: ListingPurpose;
  readonly asking_price_npr: Prisma.Decimal | string;
  readonly price_unit: PriceUnit;
  readonly is_negotiable: boolean;
  readonly canonical_area_sq_meters: Prisma.Decimal | string;
  readonly derived_area_sq_feet: Prisma.Decimal | string;
  readonly area_display_summary: string;
  readonly transaction_status: TransactionStatus;
  readonly is_featured: boolean;
  readonly sort_ts: Date;
  readonly pt_id: string;
  readonly pt_code: string;
  readonly pt_name_en: string;
  readonly pt_name_ne: string;
  readonly pt_category: PropertyCategory;
  readonly pt_req_land: boolean;
  readonly pt_req_builtup: boolean;
  readonly addr_public_precision: PublicLocationPrecision;
  readonly addr_is_admin_ref: boolean;
  readonly addr_public_radius_meters: number | null;
  readonly pub_lng: number;
  readonly pub_lat: number;
}

interface RawCountRow {
  readonly count: number;
}

const PUBLIC_DETAIL_SELECT = {
  id: true,
  propertyCode: true,
  slug: true,
  title: true,
  titleNe: true,
  description: true,
  descriptionNe: true,
  purpose: true,
  askingPriceNpr: true,
  priceUnit: true,
  isNegotiable: true,
  rentalPeriod: true,
  paymentFrequency: true,
  securityDepositNpr: true,
  minimumLeaseMonths: true,
  canonicalAreaSqMeters: true,
  derivedAreaSqFeet: true,
  areaDisplaySummary: true,
  builtUpAreaSqFeet: true,
  builtUpAreaSqMeters: true,
  carpetAreaSqFeet: true,
  bedrooms: true,
  bathrooms: true,
  floors: true,
  roadWidthFeet: true,
  facingDirection: true,
  publicationStatus: true,
  transactionStatus: true,
  publicSoldMonth: true,
  allowPublicSoldShowcase: true,
  isFeatured: true,
  publishedAt: true,
  soldAt: true,
  deletedAt: true,
  propertyType: {
    select: {
      id: true,
      code: true,
      nameEn: true,
      nameNe: true,
      category: true,
      requiresLandMeasurement: true,
      requiresBuiltUpMeasurement: true,
    },
  },
  address: {
    select: {
      province: true,
      district: true,
      municipality: true,
      wardNumber: true,
      toleLocality: true,
      landmark: true,
      publicPrecision: true,
      isAdministrativeReferencePin: true,
      publicLatitude: true,
      publicLongitude: true,
      publicRadiusMeters: true,
    },
  },
  landParcels: {
    orderBy: { sortOrder: 'asc' },
    select: {
      id: true,
      parcelLabel: true,
      measurementSystem: true,
      ropani: true,
      aana: true,
      paisa: true,
      daam: true,
      bigha: true,
      kattha: true,
      dhur: true,
      enteredAreaValue: true,
      derivedAreaSqFeet: true,
      canonicalAreaSqMeters: true,
      sortOrder: true,
    },
  },
  amenities: {
    orderBy: { amenity: { sortOrder: 'asc' } },
    select: {
      amenityId: true,
      valueText: true,
      amenity: {
        select: {
          code: true,
          nameEn: true,
          nameNe: true,
          category: true,
        },
      },
    },
  },
} as const;

const PUBLIC_CARD_PRISMA_SELECT = {
  id: true,
  propertyCode: true,
  slug: true,
  title: true,
  titleNe: true,
  description: true,
  descriptionNe: true,
  purpose: true,
  askingPriceNpr: true,
  priceUnit: true,
  isNegotiable: true,
  rentalPeriod: true,
  paymentFrequency: true,
  securityDepositNpr: true,
  minimumLeaseMonths: true,
  canonicalAreaSqMeters: true,
  derivedAreaSqFeet: true,
  areaDisplaySummary: true,
  builtUpAreaSqFeet: true,
  builtUpAreaSqMeters: true,
  carpetAreaSqFeet: true,
  bedrooms: true,
  bathrooms: true,
  floors: true,
  roadWidthFeet: true,
  facingDirection: true,
  transactionStatus: true,
  publicSoldMonth: true,
  isFeatured: true,
  publishedAt: true,
  propertyType: {
    select: {
      id: true,
      code: true,
      nameEn: true,
      nameNe: true,
      category: true,
      requiresLandMeasurement: true,
      requiresBuiltUpMeasurement: true,
    },
  },
  address: {
    select: {
      province: true,
      district: true,
      municipality: true,
      wardNumber: true,
      toleLocality: true,
      landmark: true,
      publicPrecision: true,
      isAdministrativeReferencePin: true,
      publicLatitude: true,
      publicLongitude: true,
      publicRadiusMeters: true,
    },
  },
} as const;

function escapeIlikeLiteral(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function normalizeOptionalString(value?: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function computeFilterFingerprint(value: unknown): string {
  const canonical = JSON.stringify(value);
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

function encodeCursor(payload: unknown): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursorObject(rawCursor: string): Record<string, unknown> {
  if (
    typeof rawCursor !== 'string' ||
    rawCursor.length === 0 ||
    rawCursor.length > 512 ||
    !/^[A-Za-z0-9_-]+$/.test(rawCursor)
  ) {
    throw new BadRequestException('Invalid pagination cursor.');
  }

  let parsed: unknown;
  try {
    const json = Buffer.from(rawCursor, 'base64url').toString('utf8');
    parsed = JSON.parse(json);
  } catch {
    throw new BadRequestException('Invalid pagination cursor.');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new BadRequestException('Invalid pagination cursor.');
  }

  return parsed as Record<string, unknown>;
}

@Injectable()
export class PublicMarketplaceService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PublicVisibilityPolicy)
    private readonly visibilityPolicy: PublicVisibilityPolicy,
    @Inject(LandMeasurementService)
    private readonly landMeasurementService: LandMeasurementService,
    @Inject(NepalAdminCatalogService)
    private readonly nepalAdminCatalog: NepalAdminCatalogService,
  ) {}

  async listPublicPropertyTypes(
    category?: PropertyCategory,
  ): Promise<{ items: readonly PublicPropertyTypeCatalogDto[] }> {
    const items = await this.prisma.propertyType.findMany({
      where: {
        isActive: true,
        ...(category !== undefined ? { category } : {}),
      },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      select: {
        id: true,
        code: true,
        nameEn: true,
        nameNe: true,
        category: true,
        requiresLandMeasurement: true,
        requiresBuiltUpMeasurement: true,
        sortOrder: true,
        isActive: true,
      },
    });

    return { items };
  }

  async listPublicAmenities(
    category?: string,
  ): Promise<{ items: readonly PublicAmenityCatalogDto[] }> {
    const normalizedCategory = normalizeOptionalString(category);
    const items = await this.prisma.amenity.findMany({
      where: {
        isActive: true,
        ...(normalizedCategory !== undefined
          ? { category: normalizedCategory.toUpperCase() }
          : {}),
      },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      select: {
        id: true,
        code: true,
        nameEn: true,
        nameNe: true,
        category: true,
        iconName: true,
        sortOrder: true,
        isActive: true,
      },
    });

    return { items };
  }

  async searchPublicListings(
    query: PublicPropertySearchQueryDto,
  ): Promise<PublicPropertySearchResponseDto> {
    const sort: PublicSearchSort = query.sort ?? 'newest';
    const limit = query.limit ?? DEFAULT_PUBLIC_SEARCH_LIMIT;
    if (limit < 1 || limit > MAX_PUBLIC_SEARCH_LIMIT) {
      throw new BadRequestException(
        `limit must be between 1 and ${MAX_PUBLIC_SEARCH_LIMIT}.`,
      );
    }

    const filters = this.normalizeAndValidateFilters(query);
    this.validateSortCompatibility(sort, filters);

    const filterHash = computeFilterFingerprint({ filters, sort });
    const cursor = query.cursor
      ? this.decodeSearchCursor(query.cursor, sort, filterHash)
      : null;

    const whereParts: Prisma.Sql[] = [
      Prisma.raw(PUBLIC_VISIBILITY_SQL.ACTIVE_PROPERTY_ALIAS_P),
      ...this.buildNormalizedFilterSqlParts(filters),
    ];

    if (sort === 'built_up_area_asc' || sort === 'built_up_area_desc') {
      whereParts.push(Prisma.sql`p."built_up_area_sq_feet" IS NOT NULL`);
    }

    if (cursor) {
      whereParts.push(this.buildSearchCursorSql(sort, cursor));
    }

    const whereSql = Prisma.join(whereParts, ' AND ');
    const orderBySql = this.buildSearchOrderBySql(sort);

    const rows = await this.prisma.$queryRaw<RawSearchPropertyRow[]>`
      SELECT
        p."id",
        p."property_code",
        p."slug",
        p."title",
        p."title_ne",
        p."purpose",
        p."asking_price_npr",
        p."price_unit",
        p."is_negotiable",
        p."canonical_area_sq_meters",
        p."derived_area_sq_feet",
        p."area_display_summary",
        p."built_up_area_sq_feet",
        p."built_up_area_sq_meters",
        p."carpet_area_sq_feet",
        p."bedrooms",
        p."bathrooms",
        p."floors",
        p."road_width_feet",
        p."facing_direction",
        p."transaction_status",
        p."is_featured",
        p."published_at",
        COALESCE(p."published_at", p."created_at") AS sort_ts,
        pt."id" AS pt_id,
        pt."code" AS pt_code,
        pt."name_en" AS pt_name_en,
        pt."name_ne" AS pt_name_ne,
        pt."category" AS pt_category,
        pt."requires_land_measurement" AS pt_req_land,
        pt."requires_built_up_measurement" AS pt_req_builtup,
        pa."province" AS addr_province,
        pa."district" AS addr_district,
        pa."municipality" AS addr_municipality,
        pa."ward_number" AS addr_ward_number,
        pa."tole_locality" AS addr_tole_locality,
        pa."landmark" AS addr_landmark,
        pa."public_precision" AS addr_public_precision,
        pa."is_administrative_reference_pin" AS addr_is_admin_ref,
        pa."public_latitude" AS addr_public_lat,
        pa."public_longitude" AS addr_public_lng,
        pa."public_radius_meters" AS addr_public_radius_meters
      FROM "app"."properties" p
      INNER JOIN "app"."property_types" pt
        ON pt."id" = p."property_type_id"
      LEFT JOIN "app"."property_addresses" pa
        ON pa."property_id" = p."id"
      WHERE ${whereSql}
      ORDER BY ${orderBySql}
      LIMIT ${limit + 1}::integer
    `;

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const mediaByPropertyId = await this.loadApprovedPublicMediaMap(
      pageRows.map((r) => r.id),
      { coverOnly: true },
    );

    const items = pageRows.map((row) =>
      PublicPropertyMapper.toCardDto(
        this.mapRawSearchRowToInput(row, mediaByPropertyId.get(row.id) ?? []),
      ),
    );

    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor =
      hasMore && lastRow
        ? this.encodeSearchCursor(sort, filterHash, lastRow)
        : null;

    return {
      items,
      pageInfo: {
        limit,
        hasMore,
        nextCursor,
      },
      appliedSort: sort,
    };
  }

  async listFeaturedListings(
    query: PublicFeaturedQueryDto,
  ): Promise<PublicFeaturedResponseDto> {
    const limit = query.limit ?? DEFAULT_PUBLIC_FEATURED_LIMIT;
    if (limit < 1 || limit > MAX_PUBLIC_FEATURED_LIMIT) {
      throw new BadRequestException(
        `limit must be between 1 and ${MAX_PUBLIC_FEATURED_LIMIT}.`,
      );
    }

    const now = new Date();
    const rows = await this.prisma.property.findMany({
      where: {
        ...this.visibilityPolicy.buildFeaturedWhere(now),
        ...(query.purpose !== undefined ? { purpose: query.purpose } : {}),
        ...(query.category !== undefined
          ? { propertyType: { category: query.category } }
          : {}),
      },
      orderBy: [
        { featuredRank: { sort: 'asc', nulls: 'last' } },
        { publishedAt: 'desc' },
        { id: 'desc' },
      ],
      take: limit,
      select: PUBLIC_CARD_PRISMA_SELECT,
    });

    const mediaByPropertyId = await this.loadApprovedPublicMediaMap(
      rows.map((r) => r.id),
      { coverOnly: true },
    );

    const items: PublicPropertyCardDto[] = rows.map((row) =>
      PublicPropertyMapper.toCardDto({
        ...row,
        media: mediaByPropertyId.get(row.id) ?? [],
      }),
    );

    return {
      items,
      count: items.length,
    };
  }

  async listSoldShowcaseListings(
    query: PublicSoldShowcaseQueryDto,
  ): Promise<PublicSoldShowcaseListResponseDto> {
    const limit = query.limit ?? DEFAULT_PUBLIC_SEARCH_LIMIT;
    if (limit < 1 || limit > MAX_PUBLIC_SEARCH_LIMIT) {
      throw new BadRequestException(
        `limit must be between 1 and ${MAX_PUBLIC_SEARCH_LIMIT}.`,
      );
    }

    const month = normalizeOptionalString(query.month);
    if (month !== undefined && !STRICT_SOLD_MONTH_REGEX.test(month)) {
      throw new BadRequestException(
        'month must strictly follow YYYY-MM format (01..12).',
      );
    }

    const filterHash = computeFilterFingerprint({
      month: month ?? null,
      category: query.category ?? null,
    });
    const cursor = query.cursor
      ? this.decodeSoldShowcaseCursor(query.cursor, filterHash)
      : null;

    const whereClause: Prisma.PropertyWhereInput = {
      ...this.visibilityPolicy.buildSoldShowcaseWhere(month),
      ...(query.category !== undefined
        ? { propertyType: { category: query.category } }
        : {}),
      ...(cursor
        ? {
            OR: [
              { soldAt: { lt: new Date(cursor.sa) } },
              {
                AND: [
                  { soldAt: { equals: new Date(cursor.sa) } },
                  { id: { lt: cursor.id } },
                ],
              },
            ],
          }
        : {}),
    };

    const rows = await this.prisma.property.findMany({
      where: whereClause,
      orderBy: [{ soldAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: {
        ...PUBLIC_CARD_PRISMA_SELECT,
        soldAt: true,
        amenities: {
          orderBy: { amenity: { sortOrder: 'asc' } },
          select: {
            amenityId: true,
            valueText: true,
            amenity: {
              select: {
                code: true,
                nameEn: true,
                nameNe: true,
                category: true,
              },
            },
          },
        },
      },
    });

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;

    const mediaByPropertyId = await this.loadApprovedPublicMediaMap(
      pageRows.map((r) => r.id),
      { coverOnly: false },
    );

    const items: PublicSoldShowcaseDto[] = pageRows.map((row) =>
      PublicPropertyMapper.toSoldShowcaseDto({
        ...row,
        media: mediaByPropertyId.get(row.id) ?? [],
      }),
    );

    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor =
      hasMore && lastRow && lastRow.soldAt
        ? encodeCursor({
            v: 1,
            endpoint: 'sold_showcase',
            f: filterHash,
            sa: lastRow.soldAt.toISOString(),
            id: lastRow.id,
          } satisfies SoldShowcaseCursorPayload)
        : null;

    return {
      items,
      pageInfo: {
        limit,
        hasMore,
        nextCursor,
      },
    };
  }

  async getPublicPropertyDetail(
    slugOrCode: string,
  ): Promise<PublicPropertyDetailDto | PublicSoldShowcaseDto> {
    const trimmed = slugOrCode.trim();
    if (!trimmed || trimmed.length > 180 || UUID_REGEX.test(trimmed)) {
      throw new NotFoundException('Property not found.');
    }

    const normalizedCodeCandidate = trimmed.toUpperCase();
    const record = await this.prisma.property.findFirst({
      where: {
        OR: [
          { slug: trimmed },
          { propertyCode: trimmed },
          ...(normalizedCodeCandidate !== trimmed &&
          normalizedCodeCandidate.startsWith('RRJP-')
            ? [{ propertyCode: normalizedCodeCandidate }]
            : []),
        ],
      },
      select: PUBLIC_DETAIL_SELECT,
    });

    const mode = this.visibilityPolicy.resolvePublicDetailMode(record);
    if (!record || mode === 'HIDDEN') {
      throw new NotFoundException('Property not found.');
    }

    const mediaByPropertyId = await this.loadApprovedPublicMediaMap(
      [record.id],
      { coverOnly: false },
    );
    const input: PublicPropertyRecordInput = {
      ...record,
      media: mediaByPropertyId.get(record.id) ?? [],
    };

    if (mode === 'SOLD_SHOWCASE') {
      return PublicPropertyMapper.toSoldShowcaseDto(input);
    }

    return PublicPropertyMapper.toActiveDetailDto(input);
  }

  async getPublicMapGeoJson(
    query: PublicPropertyMapQueryDto,
  ): Promise<PublicMapFeatureCollectionDto> {
    const limit = query.limit ?? DEFAULT_PUBLIC_MAP_LIMIT;
    if (limit < 1 || limit > MAX_PUBLIC_MAP_LIMIT) {
      throw new BadRequestException(
        `limit must be between 1 and ${MAX_PUBLIC_MAP_LIMIT}.`,
      );
    }

    const bounds = this.normalizeAndValidateMapBounds(query);
    const filters = this.normalizeAndValidateFilters(query);

    const filterHash = computeFilterFingerprint({ filters, bounds });
    const cursor = query.cursor
      ? this.decodeMapCursor(query.cursor, filterHash)
      : null;

    const baseFilterParts: Prisma.Sql[] = [
      Prisma.raw(PUBLIC_VISIBILITY_SQL.ACTIVE_PROPERTY_ALIAS_P),
      ...this.buildNormalizedFilterSqlParts(filters),
    ];

    const unmappedWhereParts: Prisma.Sql[] = [
      ...baseFilterParts,
      Prisma.sql`(
        pa."id" IS NULL
        OR pa."public_location" IS NULL
        OR pa."public_precision" = 'NONE'::"app"."PublicLocationPrecision"
      )`,
    ];

    const bboxEnvelopeSql = Prisma.sql`ST_MakeEnvelope(${bounds.west}::double precision, ${bounds.south}::double precision, ${bounds.east}::double precision, ${bounds.north}::double precision, 4326)`;

    const mappedBaseWhereParts: Prisma.Sql[] = [
      ...baseFilterParts,
      Prisma.raw(PUBLIC_VISIBILITY_SQL.PUBLIC_LOCATION_ALIAS_PA),
      Prisma.sql`pa."public_location" && ${bboxEnvelopeSql}`,
      Prisma.sql`ST_Intersects(pa."public_location", ${bboxEnvelopeSql})`,
    ];

    const mappedPageWhereParts: Prisma.Sql[] = cursor
      ? [...mappedBaseWhereParts, this.buildMapCursorSql(cursor)]
      : mappedBaseWhereParts;

    const mappedPageWhereSql = Prisma.join(mappedPageWhereParts, ' AND ');
    const mappedCountWhereSql = Prisma.join(mappedBaseWhereParts, ' AND ');
    const unmappedWhereSql = Prisma.join(unmappedWhereParts, ' AND ');

    const [rows, mappedCountRows, unmappedCountRows] = await Promise.all([
      this.prisma.$queryRaw<RawMapPropertyRow[]>`
        SELECT
          p."id",
          p."property_code",
          p."slug",
          p."title",
          p."title_ne",
          p."purpose",
          p."asking_price_npr",
          p."price_unit",
          p."is_negotiable",
          p."canonical_area_sq_meters",
          p."derived_area_sq_feet",
          p."area_display_summary",
          p."transaction_status",
          p."is_featured",
          COALESCE(p."published_at", p."created_at") AS sort_ts,
          pt."id" AS pt_id,
          pt."code" AS pt_code,
          pt."name_en" AS pt_name_en,
          pt."name_ne" AS pt_name_ne,
          pt."category" AS pt_category,
          pt."requires_land_measurement" AS pt_req_land,
          pt."requires_built_up_measurement" AS pt_req_builtup,
          pa."public_precision" AS addr_public_precision,
          pa."is_administrative_reference_pin" AS addr_is_admin_ref,
          pa."public_radius_meters" AS addr_public_radius_meters,
          ST_X(pa."public_location") AS pub_lng,
          ST_Y(pa."public_location") AS pub_lat
        FROM "app"."properties" p
        INNER JOIN "app"."property_types" pt
          ON pt."id" = p."property_type_id"
        INNER JOIN "app"."property_addresses" pa
          ON pa."property_id" = p."id"
        WHERE ${mappedPageWhereSql}
        ORDER BY p."is_featured" DESC, COALESCE(p."published_at", p."created_at") DESC, p."id" DESC
        LIMIT ${limit + 1}::integer
      `,
      this.prisma.$queryRaw<RawCountRow[]>`
        SELECT COUNT(*)::int AS count
        FROM "app"."properties" p
        INNER JOIN "app"."property_types" pt
          ON pt."id" = p."property_type_id"
        INNER JOIN "app"."property_addresses" pa
          ON pa."property_id" = p."id"
        WHERE ${mappedCountWhereSql}
      `,
      this.prisma.$queryRaw<RawCountRow[]>`
        SELECT COUNT(*)::int AS count
        FROM "app"."properties" p
        INNER JOIN "app"."property_types" pt
          ON pt."id" = p."property_type_id"
        LEFT JOIN "app"."property_addresses" pa
          ON pa."property_id" = p."id"
        WHERE ${unmappedWhereSql}
      `,
    ]);

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const totalMappedCount = Number(mappedCountRows[0]?.count ?? 0);
    const unmappedMatchingCount = Number(unmappedCountRows[0]?.count ?? 0);

    const mediaByPropertyId = await this.loadApprovedPublicMediaMap(
      pageRows.map((r) => r.id),
      { coverOnly: true },
    );

    const features: PublicMapFeatureDto[] = pageRows.map((row) => {
      const lng = Number(row.pub_lng);
      const lat = Number(row.pub_lat);
      if (
        !Number.isFinite(lng) ||
        !Number.isFinite(lat) ||
        row.addr_public_precision === PublicLocationPrecision.NONE
      ) {
        throw new Error(
          `Invalid public map location geometry for property ${row.property_code}.`,
        );
      }

      const mediaItems = mediaByPropertyId.get(row.id) ?? [];
      const firstMedia = mediaItems[0];
      const coverMedia: PublicMediaReferenceDto | null = firstMedia
        ? {
            id: firstMedia.id,
            mediaType: firstMedia.mediaType,
            isCover: firstMedia.isCover,
            sortOrder: firstMedia.sortOrder,
            altText: firstMedia.altText,
            widthPx: firstMedia.widthPx,
            heightPx: firstMedia.heightPx,
            accessPath: buildPublicMediaAccessPath(row.id, firstMedia.id),
          }
        : null;

      return {
        type: 'Feature',
        id: row.property_code,
        geometry: {
          type: 'Point',
          coordinates: [lng, lat] as const,
        },
        properties: {
          propertyCode: row.property_code,
          slug: row.slug,
          title: row.title,
          titleNe: row.title_ne,
          category: row.pt_category,
          propertyType: {
            id: row.pt_id,
            code: row.pt_code,
            nameEn: row.pt_name_en,
            nameNe: row.pt_name_ne,
            category: row.pt_category,
            requiresLandMeasurement: row.pt_req_land,
            requiresBuiltUpMeasurement: row.pt_req_builtup,
          },
          purpose: row.purpose,
          askingPriceNpr: row.asking_price_npr.toString(),
          priceUnit: row.price_unit,
          isNegotiable: row.is_negotiable,
          canonicalAreaSqMeters: row.canonical_area_sq_meters.toString(),
          derivedAreaSqFeet: row.derived_area_sq_feet.toString(),
          areaDisplaySummary: row.area_display_summary,
          transactionStatus: row.transaction_status,
          isFeatured: row.is_featured,
          publicPrecision: row.addr_public_precision,
          publicRadiusMeters: row.addr_public_radius_meters,
          isAdministrativeReferencePin: row.addr_is_admin_ref,
          coverMedia,
        },
      };
    });

    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor =
      hasMore && lastRow
        ? encodeCursor({
            v: 1,
            endpoint: 'map',
            f: filterHash,
            feat: Boolean(lastRow.is_featured),
            t: lastRow.sort_ts.toISOString(),
            id: lastRow.id,
          } satisfies MapCursorPayload)
        : null;

    return {
      type: 'FeatureCollection',
      features,
      totalMappedCount,
      unmappedMatchingCount,
      hasMore,
      nextCursor,
      limit,
      clusteringHint: 'CLIENT_SIDE_MAPLIBRE',
    };
  }

  private normalizeAndValidateFilters(
    query: PublicPropertyFilterQueryBaseDto,
  ): NormalizedPublicFilters {
    const q = normalizeOptionalString(query.q);
    const propertyTypeCode = normalizeOptionalString(query.propertyTypeCode);
    const locality = normalizeOptionalString(query.locality);
    const facingDirection = normalizeOptionalString(query.facingDirection);

    const minPriceNpr =
      query.minPriceNpr !== undefined
        ? this.landMeasurementService.validateMonetaryDecimal(
            query.minPriceNpr,
            'minPriceNpr',
            true,
          )
        : undefined;
    const maxPriceNpr =
      query.maxPriceNpr !== undefined
        ? this.landMeasurementService.validateMonetaryDecimal(
            query.maxPriceNpr,
            'maxPriceNpr',
            true,
          )
        : undefined;

    if (
      (minPriceNpr !== undefined || maxPriceNpr !== undefined) &&
      query.priceUnit === undefined
    ) {
      throw new BadRequestException(
        'priceUnit is required when filtering by minPriceNpr or maxPriceNpr.',
      );
    }

    if (
      minPriceNpr !== undefined &&
      maxPriceNpr !== undefined &&
      new PropertyDecimal(minPriceNpr).gt(new PropertyDecimal(maxPriceNpr))
    ) {
      throw new BadRequestException(
        'minPriceNpr must be less than or equal to maxPriceNpr.',
      );
    }

    if (query.purpose !== undefined && query.priceUnit !== undefined) {
      if (
        query.purpose === ListingPurpose.SALE &&
        SALE_DISALLOWED_PRICE_UNITS.has(query.priceUnit)
      ) {
        throw new BadRequestException(
          `priceUnit ${query.priceUnit} is incompatible with SALE listings.`,
        );
      }
      if (
        (query.purpose === ListingPurpose.RENT ||
          query.purpose === ListingPurpose.LEASE) &&
        !RENT_LEASE_ALLOWED_PRICE_UNITS.has(query.priceUnit)
      ) {
        throw new BadRequestException(
          `priceUnit ${query.priceUnit} is incompatible with ${query.purpose} listings.`,
        );
      }
    }

    if (
      (query.minLandArea !== undefined || query.maxLandArea !== undefined) &&
      query.landAreaUnit === undefined
    ) {
      throw new BadRequestException(
        'landAreaUnit is required when filtering by minLandArea or maxLandArea.',
      );
    }

    const minCanonicalAreaSqMeters =
      query.minLandArea !== undefined && query.landAreaUnit !== undefined
        ? this.landMeasurementService.convertFilterAreaToCanonicalSqMeters(
            query.minLandArea,
            query.landAreaUnit,
            'minLandArea',
          )
        : undefined;
    const maxCanonicalAreaSqMeters =
      query.maxLandArea !== undefined && query.landAreaUnit !== undefined
        ? this.landMeasurementService.convertFilterAreaToCanonicalSqMeters(
            query.maxLandArea,
            query.landAreaUnit,
            'maxLandArea',
          )
        : undefined;

    if (
      minCanonicalAreaSqMeters !== undefined &&
      maxCanonicalAreaSqMeters !== undefined &&
      new PropertyDecimal(minCanonicalAreaSqMeters).gt(
        new PropertyDecimal(maxCanonicalAreaSqMeters),
      )
    ) {
      throw new BadRequestException(
        'minLandArea must be less than or equal to maxLandArea.',
      );
    }

    const minBuiltUpAreaSqFeet =
      query.minBuiltUpAreaSqFeet !== undefined
        ? this.landMeasurementService
            .parseDecimalString(
              query.minBuiltUpAreaSqFeet,
              'minBuiltUpAreaSqFeet',
              {
                ...COLUMN_DECIMAL_LIMITS.builtUpAreaSqFeet,
                min: '0',
              },
            )
            .toFixed(COLUMN_DECIMAL_LIMITS.builtUpAreaSqFeet.maxScale)
        : undefined;
    const maxBuiltUpAreaSqFeet =
      query.maxBuiltUpAreaSqFeet !== undefined
        ? this.landMeasurementService
            .parseDecimalString(
              query.maxBuiltUpAreaSqFeet,
              'maxBuiltUpAreaSqFeet',
              {
                ...COLUMN_DECIMAL_LIMITS.builtUpAreaSqFeet,
                min: '0',
              },
            )
            .toFixed(COLUMN_DECIMAL_LIMITS.builtUpAreaSqFeet.maxScale)
        : undefined;

    if (
      minBuiltUpAreaSqFeet !== undefined &&
      maxBuiltUpAreaSqFeet !== undefined &&
      new PropertyDecimal(minBuiltUpAreaSqFeet).gt(
        new PropertyDecimal(maxBuiltUpAreaSqFeet),
      )
    ) {
      throw new BadRequestException(
        'minBuiltUpAreaSqFeet must be less than or equal to maxBuiltUpAreaSqFeet.',
      );
    }

    const minRoadWidthFeet =
      query.minRoadWidthFeet !== undefined
        ? this.landMeasurementService
            .parseDecimalString(query.minRoadWidthFeet, 'minRoadWidthFeet', {
              ...COLUMN_DECIMAL_LIMITS.roadWidthFeet,
              min: '0',
            })
            .toFixed(COLUMN_DECIMAL_LIMITS.roadWidthFeet.maxScale)
        : undefined;

    const adminResolved = this.resolveAdministrativeFilters({
      provinceCode: normalizeOptionalString(query.provinceCode),
      province: normalizeOptionalString(query.province),
      districtCode: normalizeOptionalString(query.districtCode),
      district: normalizeOptionalString(query.district),
      municipalityCode: normalizeOptionalString(query.municipalityCode),
      municipality: normalizeOptionalString(query.municipality),
      wardNumber: query.wardNumber,
    });

    return {
      q,
      category: query.category,
      propertyTypeId: query.propertyTypeId,
      propertyTypeCode,
      purpose: query.purpose,
      resolvedProvince: adminResolved.province,
      resolvedDistrict: adminResolved.district,
      resolvedMunicipality: adminResolved.municipality,
      wardNumber: adminResolved.wardNumber,
      locality,
      minCanonicalAreaSqMeters,
      maxCanonicalAreaSqMeters,
      minBuiltUpAreaSqFeet,
      maxBuiltUpAreaSqFeet,
      minPriceNpr,
      maxPriceNpr,
      priceUnit: query.priceUnit,
      isNegotiable: query.isNegotiable,
      minBedrooms: query.minBedrooms,
      minBathrooms: query.minBathrooms,
      facingDirection,
      minRoadWidthFeet,
      amenityIds: query.amenityIds ? [...query.amenityIds].sort() : [],
      amenityMatch: query.amenityMatch ?? 'ANY',
    };
  }

  private resolveAdministrativeFilters(input: {
    readonly provinceCode?: string;
    readonly province?: string;
    readonly districtCode?: string;
    readonly district?: string;
    readonly municipalityCode?: string;
    readonly municipality?: string;
    readonly wardNumber?: number;
  }): {
    readonly province?: string;
    readonly district?: string;
    readonly municipality?: string;
    readonly wardNumber?: number;
  } {
    let provinceRec = input.provinceCode
      ? this.nepalAdminCatalog.getProvinceByCode(input.provinceCode)
      : null;
    if (input.provinceCode && !provinceRec) {
      throw new BadRequestException(
        `Unknown Nepal provinceCode "${input.provinceCode}".`,
      );
    }

    if (input.province) {
      const matches = this.nepalAdminCatalog.findProvinceByName(input.province);
      if (matches.length !== 1) {
        throw new BadRequestException(
          `Unknown Nepal province "${input.province}".`,
        );
      }
      if (provinceRec && matches[0].code !== provinceRec.code) {
        throw new BadRequestException(
          'provinceCode and province refer to different provinces.',
        );
      }
      provinceRec = matches[0];
    }

    let districtRec = input.districtCode
      ? this.nepalAdminCatalog.getDistrictByCode(input.districtCode)
      : null;
    if (input.districtCode && !districtRec) {
      throw new BadRequestException(
        `Unknown Nepal districtCode "${input.districtCode}".`,
      );
    }
    if (
      districtRec &&
      provinceRec &&
      districtRec.provinceCode !== provinceRec.code
    ) {
      throw new BadRequestException(
        `District "${districtRec.nameEn}" does not belong to province "${provinceRec.nameEn}".`,
      );
    }

    if (input.district) {
      const matches = this.nepalAdminCatalog.findDistrictByName(
        input.district,
        provinceRec ? { provinceCode: provinceRec.code } : undefined,
      );
      if (matches.length === 0) {
        throw new BadRequestException(
          `Unknown Nepal district "${input.district}".`,
        );
      }
      if (matches.length > 1) {
        throw new BadRequestException(
          `Ambiguous district "${input.district}"; specify provinceCode or districtCode.`,
        );
      }
      if (districtRec && matches[0].code !== districtRec.code) {
        throw new BadRequestException(
          'districtCode and district refer to different districts.',
        );
      }
      districtRec = matches[0];
    }

    if (districtRec && !provinceRec) {
      provinceRec =
        this.nepalAdminCatalog.getProvinceByCode(districtRec.provinceCode) ??
        null;
    }

    let localLevelRec = input.municipalityCode
      ? this.nepalAdminCatalog.getLocalLevelByCode(input.municipalityCode)
      : null;
    if (input.municipalityCode && !localLevelRec) {
      throw new BadRequestException(
        `Unknown Nepal municipalityCode "${input.municipalityCode}".`,
      );
    }
    if (localLevelRec) {
      if (provinceRec && localLevelRec.provinceCode !== provinceRec.code) {
        throw new BadRequestException(
          `Municipality "${localLevelRec.nameEn}" does not belong to province "${provinceRec.nameEn}".`,
        );
      }
      if (districtRec && localLevelRec.districtCode !== districtRec.code) {
        throw new BadRequestException(
          `Municipality "${localLevelRec.nameEn}" does not belong to district "${districtRec.nameEn}".`,
        );
      }
    }

    if (input.municipality) {
      const matches = this.nepalAdminCatalog.findLocalLevelByName(
        input.municipality,
        {
          ...(provinceRec ? { provinceCode: provinceRec.code } : {}),
          ...(districtRec ? { districtCode: districtRec.code } : {}),
        },
      );
      if (matches.length === 0) {
        throw new BadRequestException(
          `Unknown Nepal municipality "${input.municipality}".`,
        );
      }
      if (matches.length > 1) {
        throw new BadRequestException(
          `Ambiguous municipality "${input.municipality}"; specify district/districtCode or municipalityCode.`,
        );
      }
      if (localLevelRec && matches[0].code !== localLevelRec.code) {
        throw new BadRequestException(
          'municipalityCode and municipality refer to different municipalities.',
        );
      }
      localLevelRec = matches[0];
    }

    if (localLevelRec) {
      if (!districtRec) {
        districtRec =
          this.nepalAdminCatalog.getDistrictByCode(
            localLevelRec.districtCode,
          ) ?? null;
      }
      if (!provinceRec) {
        provinceRec =
          this.nepalAdminCatalog.getProvinceByCode(
            localLevelRec.provinceCode,
          ) ?? null;
      }
      if (input.wardNumber !== undefined) {
        if (
          input.wardNumber < 1 ||
          input.wardNumber > localLevelRec.wardCount
        ) {
          throw new BadRequestException(
            `wardNumber ${input.wardNumber} is out of bounds for ${localLevelRec.nameEn} (valid: 1..${localLevelRec.wardCount}).`,
          );
        }
      }
    }

    return {
      province: provinceRec?.nameEn,
      district: districtRec?.nameEn,
      municipality: localLevelRec?.nameEn,
      wardNumber: input.wardNumber,
    };
  }

  private validateSortCompatibility(
    sort: PublicSearchSort,
    filters: NormalizedPublicFilters,
  ): void {
    if (
      (sort === 'price_asc' || sort === 'price_desc') &&
      filters.priceUnit === undefined
    ) {
      throw new BadRequestException(
        `priceUnit is required when sorting by ${sort} so incompatible price units are not compared.`,
      );
    }

    if (
      (sort === 'built_up_area_asc' || sort === 'built_up_area_desc') &&
      filters.category === PropertyCategory.LAND
    ) {
      throw new BadRequestException(
        `Sorting by ${sort} is not applicable when category is LAND.`,
      );
    }
  }

  private normalizeAndValidateMapBounds(
    query: PublicPropertyMapQueryDto,
  ): NormalizedMapBounds {
    const westDec = this.landMeasurementService.parseDecimalString(
      query.west,
      'west',
      { maxPrecision: 12, maxScale: 7 },
    );
    const southDec = this.landMeasurementService.parseDecimalString(
      query.south,
      'south',
      { maxPrecision: 12, maxScale: 7 },
    );
    const eastDec = this.landMeasurementService.parseDecimalString(
      query.east,
      'east',
      { maxPrecision: 12, maxScale: 7 },
    );
    const northDec = this.landMeasurementService.parseDecimalString(
      query.north,
      'north',
      { maxPrecision: 12, maxScale: 7 },
    );

    if (
      westDec.lt(new PropertyDecimal('-180')) ||
      eastDec.gt(new PropertyDecimal('180')) ||
      southDec.lt(new PropertyDecimal('-90')) ||
      northDec.gt(new PropertyDecimal('90'))
    ) {
      throw new BadRequestException(
        'Bounding box coordinates exceed valid WGS84 longitude/latitude ranges.',
      );
    }

    if (westDec.gte(eastDec)) {
      throw new BadRequestException('west must be strictly less than east.');
    }
    if (southDec.gte(northDec)) {
      throw new BadRequestException('south must be strictly less than north.');
    }

    if (
      westDec.lt(new PropertyDecimal(NEPAL_LONGITUDE_MIN)) ||
      eastDec.gt(new PropertyDecimal(NEPAL_LONGITUDE_MAX)) ||
      southDec.lt(new PropertyDecimal(NEPAL_LATITUDE_MIN)) ||
      northDec.gt(new PropertyDecimal(NEPAL_LATITUDE_MAX))
    ) {
      throw new BadRequestException(
        `Map bounding box must stay within Nepal bounds (longitude ${NEPAL_LONGITUDE_MIN}..${NEPAL_LONGITUDE_MAX}, latitude ${NEPAL_LATITUDE_MIN}..${NEPAL_LATITUDE_MAX}).`,
      );
    }

    if (
      eastDec.minus(westDec).gt(MAP_MAX_SPAN_LNG) ||
      northDec.minus(southDec).gt(MAP_MAX_SPAN_LAT)
    ) {
      throw new BadRequestException(
        'Requested map bounding box exceeds maximum permitted geographic extent.',
      );
    }

    return {
      west: Number(westDec.toFixed(7)),
      south: Number(southDec.toFixed(7)),
      east: Number(eastDec.toFixed(7)),
      north: Number(northDec.toFixed(7)),
      westStr: westDec.toFixed(7),
      southStr: southDec.toFixed(7),
      eastStr: eastDec.toFixed(7),
      northStr: northDec.toFixed(7),
    };
  }

  private buildNormalizedFilterSqlParts(
    filters: NormalizedPublicFilters,
  ): Prisma.Sql[] {
    const parts: Prisma.Sql[] = [];

    if (filters.category !== undefined) {
      parts.push(
        Prisma.sql`pt."category" = ${filters.category}::"app"."PropertyCategory"`,
      );
    }
    if (filters.propertyTypeId !== undefined) {
      parts.push(
        Prisma.sql`p."property_type_id" = ${filters.propertyTypeId}::uuid`,
      );
    }
    if (filters.propertyTypeCode !== undefined) {
      parts.push(Prisma.sql`pt."code" = ${filters.propertyTypeCode}`);
    }
    if (filters.purpose !== undefined) {
      parts.push(
        Prisma.sql`p."purpose" = ${filters.purpose}::"app"."ListingPurpose"`,
      );
    }
    if (filters.resolvedProvince !== undefined) {
      parts.push(Prisma.sql`pa."province" = ${filters.resolvedProvince}`);
    }
    if (filters.resolvedDistrict !== undefined) {
      parts.push(Prisma.sql`pa."district" = ${filters.resolvedDistrict}`);
    }
    if (filters.resolvedMunicipality !== undefined) {
      parts.push(
        Prisma.sql`pa."municipality" = ${filters.resolvedMunicipality}`,
      );
    }
    if (filters.wardNumber !== undefined) {
      parts.push(Prisma.sql`pa."ward_number" = ${filters.wardNumber}::integer`);
    }
    if (filters.locality !== undefined) {
      const pattern = `%${escapeIlikeLiteral(filters.locality)}%`;
      parts.push(
        Prisma.sql`(pa."tole_locality" ILIKE ${pattern} ESCAPE '\\' OR COALESCE(pa."landmark", '') ILIKE ${pattern} ESCAPE '\\')`,
      );
    }
    if (filters.minCanonicalAreaSqMeters !== undefined) {
      parts.push(
        Prisma.sql`p."canonical_area_sq_meters" >= ${filters.minCanonicalAreaSqMeters}::numeric`,
      );
    }
    if (filters.maxCanonicalAreaSqMeters !== undefined) {
      parts.push(
        Prisma.sql`p."canonical_area_sq_meters" <= ${filters.maxCanonicalAreaSqMeters}::numeric`,
      );
    }
    if (filters.minBuiltUpAreaSqFeet !== undefined) {
      parts.push(
        Prisma.sql`p."built_up_area_sq_feet" >= ${filters.minBuiltUpAreaSqFeet}::numeric`,
      );
    }
    if (filters.maxBuiltUpAreaSqFeet !== undefined) {
      parts.push(
        Prisma.sql`p."built_up_area_sq_feet" <= ${filters.maxBuiltUpAreaSqFeet}::numeric`,
      );
    }
    if (filters.priceUnit !== undefined) {
      parts.push(
        Prisma.sql`p."price_unit" = ${filters.priceUnit}::"app"."PriceUnit"`,
      );
    }
    if (filters.minPriceNpr !== undefined) {
      parts.push(
        Prisma.sql`p."asking_price_npr" >= ${filters.minPriceNpr}::numeric`,
      );
    }
    if (filters.maxPriceNpr !== undefined) {
      parts.push(
        Prisma.sql`p."asking_price_npr" <= ${filters.maxPriceNpr}::numeric`,
      );
    }
    if (filters.isNegotiable !== undefined) {
      parts.push(
        Prisma.sql`p."is_negotiable" = ${filters.isNegotiable}::boolean`,
      );
    }
    if (filters.minBedrooms !== undefined) {
      parts.push(Prisma.sql`p."bedrooms" >= ${filters.minBedrooms}::integer`);
    }
    if (filters.minBathrooms !== undefined) {
      parts.push(Prisma.sql`p."bathrooms" >= ${filters.minBathrooms}::integer`);
    }
    if (filters.facingDirection !== undefined) {
      parts.push(
        Prisma.sql`LOWER(COALESCE(p."facing_direction", '')) = LOWER(${filters.facingDirection})`,
      );
    }
    if (filters.minRoadWidthFeet !== undefined) {
      parts.push(
        Prisma.sql`p."road_width_feet" >= ${filters.minRoadWidthFeet}::numeric`,
      );
    }
    if (filters.q !== undefined) {
      const pattern = `%${escapeIlikeLiteral(filters.q)}%`;
      parts.push(
        Prisma.sql`(
          p."title" ILIKE ${pattern} ESCAPE '\\'
          OR COALESCE(p."title_ne", '') ILIKE ${pattern} ESCAPE '\\'
          OR p."description" ILIKE ${pattern} ESCAPE '\\'
          OR COALESCE(p."description_ne", '') ILIKE ${pattern} ESCAPE '\\'
          OR pt."name_en" ILIKE ${pattern} ESCAPE '\\'
          OR pt."name_ne" ILIKE ${pattern} ESCAPE '\\'
          OR COALESCE(pa."province", '') ILIKE ${pattern} ESCAPE '\\'
          OR COALESCE(pa."district", '') ILIKE ${pattern} ESCAPE '\\'
          OR COALESCE(pa."municipality", '') ILIKE ${pattern} ESCAPE '\\'
          OR COALESCE(pa."tole_locality", '') ILIKE ${pattern} ESCAPE '\\'
        )`,
      );
    }

    if (filters.amenityIds.length > 0) {
      const amenityArraySql = Prisma.join(
        filters.amenityIds.map((id) => Prisma.sql`${id}::uuid`),
        ', ',
      );
      if (filters.amenityMatch === 'ALL') {
        parts.push(
          Prisma.sql`(
            SELECT COUNT(DISTINCT pa_am."amenity_id")
            FROM "app"."property_amenities" pa_am
            WHERE pa_am."property_id" = p."id"
              AND pa_am."amenity_id" IN (${amenityArraySql})
          ) = ${filters.amenityIds.length}::integer`,
        );
      } else {
        parts.push(
          Prisma.sql`EXISTS (
            SELECT 1
            FROM "app"."property_amenities" pa_am
            WHERE pa_am."property_id" = p."id"
              AND pa_am."amenity_id" IN (${amenityArraySql})
          )`,
        );
      }
    }

    return parts;
  }

  private buildSearchOrderBySql(sort: PublicSearchSort): Prisma.Sql {
    switch (sort) {
      case 'newest':
        return Prisma.sql`COALESCE(p."published_at", p."created_at") DESC, p."id" DESC`;
      case 'price_asc':
        return Prisma.sql`p."asking_price_npr" ASC, COALESCE(p."published_at", p."created_at") DESC, p."id" DESC`;
      case 'price_desc':
        return Prisma.sql`p."asking_price_npr" DESC, COALESCE(p."published_at", p."created_at") DESC, p."id" DESC`;
      case 'land_area_asc':
        return Prisma.sql`p."canonical_area_sq_meters" ASC, COALESCE(p."published_at", p."created_at") DESC, p."id" DESC`;
      case 'land_area_desc':
        return Prisma.sql`p."canonical_area_sq_meters" DESC, COALESCE(p."published_at", p."created_at") DESC, p."id" DESC`;
      case 'built_up_area_asc':
        return Prisma.sql`p."built_up_area_sq_feet" ASC, COALESCE(p."published_at", p."created_at") DESC, p."id" DESC`;
      case 'built_up_area_desc':
        return Prisma.sql`p."built_up_area_sq_feet" DESC, COALESCE(p."published_at", p."created_at") DESC, p."id" DESC`;
    }
  }

  private buildSearchCursorSql(
    sort: PublicSearchSort,
    cursor: SearchCursorPayload,
  ): Prisma.Sql {
    const tSql = Prisma.sql`${cursor.t}::timestamptz`;
    const idSql = Prisma.sql`${cursor.id}::uuid`;
    const tieAfterSql = Prisma.sql`(
      COALESCE(p."published_at", p."created_at") < ${tSql}
      OR (COALESCE(p."published_at", p."created_at") = ${tSql} AND p."id" < ${idSql})
    )`;

    switch (sort) {
      case 'newest':
        return tieAfterSql;
      case 'price_asc':
        return Prisma.sql`(
          p."asking_price_npr" > ${cursor.p}::numeric
          OR (p."asking_price_npr" = ${cursor.p}::numeric AND ${tieAfterSql})
        )`;
      case 'price_desc':
        return Prisma.sql`(
          p."asking_price_npr" < ${cursor.p}::numeric
          OR (p."asking_price_npr" = ${cursor.p}::numeric AND ${tieAfterSql})
        )`;
      case 'land_area_asc':
        return Prisma.sql`(
          p."canonical_area_sq_meters" > ${cursor.p}::numeric
          OR (p."canonical_area_sq_meters" = ${cursor.p}::numeric AND ${tieAfterSql})
        )`;
      case 'land_area_desc':
        return Prisma.sql`(
          p."canonical_area_sq_meters" < ${cursor.p}::numeric
          OR (p."canonical_area_sq_meters" = ${cursor.p}::numeric AND ${tieAfterSql})
        )`;
      case 'built_up_area_asc':
        return Prisma.sql`(
          p."built_up_area_sq_feet" > ${cursor.p}::numeric
          OR (p."built_up_area_sq_feet" = ${cursor.p}::numeric AND ${tieAfterSql})
        )`;
      case 'built_up_area_desc':
        return Prisma.sql`(
          p."built_up_area_sq_feet" < ${cursor.p}::numeric
          OR (p."built_up_area_sq_feet" = ${cursor.p}::numeric AND ${tieAfterSql})
        )`;
    }
  }

  private encodeSearchCursor(
    sort: PublicSearchSort,
    filterHash: string,
    row: RawSearchPropertyRow,
  ): string {
    let primary: string | null = null;
    if (sort === 'price_asc' || sort === 'price_desc') {
      primary = row.asking_price_npr.toString();
    } else if (sort === 'land_area_asc' || sort === 'land_area_desc') {
      primary = row.canonical_area_sq_meters.toString();
    } else if (sort === 'built_up_area_asc' || sort === 'built_up_area_desc') {
      primary = row.built_up_area_sq_feet?.toString() ?? '0';
    }

    const payload: SearchCursorPayload = {
      v: 1,
      endpoint: 'search',
      s: sort,
      f: filterHash,
      p: primary,
      t: row.sort_ts.toISOString(),
      id: row.id,
    };
    return encodeCursor(payload);
  }

  private decodeSearchCursor(
    rawCursor: string,
    expectedSort: PublicSearchSort,
    expectedFilterHash: string,
  ): SearchCursorPayload {
    const obj = decodeCursorObject(rawCursor);
    if (
      obj.v !== 1 ||
      obj.endpoint !== 'search' ||
      obj.s !== expectedSort ||
      obj.f !== expectedFilterHash ||
      typeof obj.t !== 'string' ||
      !STRICT_ISO_DATE_REGEX.test(obj.t) ||
      Number.isNaN(Date.parse(obj.t)) ||
      typeof obj.id !== 'string' ||
      !UUID_REGEX.test(obj.id)
    ) {
      throw new BadRequestException('Invalid or mismatched pagination cursor.');
    }

    if (expectedSort !== 'newest') {
      if (
        typeof obj.p !== 'string' ||
        !STRICT_DECIMAL_CURSOR_REGEX.test(obj.p)
      ) {
        throw new BadRequestException(
          'Invalid or mismatched pagination cursor.',
        );
      }
    } else if (obj.p !== null) {
      throw new BadRequestException('Invalid or mismatched pagination cursor.');
    }

    return {
      v: 1,
      endpoint: 'search',
      s: expectedSort,
      f: expectedFilterHash,
      p: obj.p,
      t: obj.t,
      id: obj.id,
    };
  }

  private buildMapCursorSql(cursor: MapCursorPayload): Prisma.Sql {
    const tSql = Prisma.sql`${cursor.t}::timestamptz`;
    const idSql = Prisma.sql`${cursor.id}::uuid`;
    if (cursor.feat) {
      return Prisma.sql`(
        p."is_featured" = FALSE
        OR (
          p."is_featured" = TRUE
          AND (
            COALESCE(p."published_at", p."created_at") < ${tSql}
            OR (COALESCE(p."published_at", p."created_at") = ${tSql} AND p."id" < ${idSql})
          )
        )
      )`;
    }
    return Prisma.sql`(
      p."is_featured" = FALSE
      AND (
        COALESCE(p."published_at", p."created_at") < ${tSql}
        OR (COALESCE(p."published_at", p."created_at") = ${tSql} AND p."id" < ${idSql})
      )
    )`;
  }

  private decodeMapCursor(
    rawCursor: string,
    expectedFilterHash: string,
  ): MapCursorPayload {
    const obj = decodeCursorObject(rawCursor);
    if (
      obj.v !== 1 ||
      obj.endpoint !== 'map' ||
      obj.f !== expectedFilterHash ||
      typeof obj.feat !== 'boolean' ||
      typeof obj.t !== 'string' ||
      !STRICT_ISO_DATE_REGEX.test(obj.t) ||
      Number.isNaN(Date.parse(obj.t)) ||
      typeof obj.id !== 'string' ||
      !UUID_REGEX.test(obj.id)
    ) {
      throw new BadRequestException('Invalid or mismatched map cursor.');
    }

    return {
      v: 1,
      endpoint: 'map',
      f: expectedFilterHash,
      feat: obj.feat,
      t: obj.t,
      id: obj.id,
    };
  }

  private decodeSoldShowcaseCursor(
    rawCursor: string,
    expectedFilterHash: string,
  ): SoldShowcaseCursorPayload {
    const obj = decodeCursorObject(rawCursor);
    if (
      obj.v !== 1 ||
      obj.endpoint !== 'sold_showcase' ||
      obj.f !== expectedFilterHash ||
      typeof obj.sa !== 'string' ||
      !STRICT_ISO_DATE_REGEX.test(obj.sa) ||
      Number.isNaN(Date.parse(obj.sa)) ||
      typeof obj.id !== 'string' ||
      !UUID_REGEX.test(obj.id)
    ) {
      throw new BadRequestException(
        'Invalid or mismatched sold showcase cursor.',
      );
    }

    return {
      v: 1,
      endpoint: 'sold_showcase',
      f: expectedFilterHash,
      sa: obj.sa,
      id: obj.id,
    };
  }

  private async loadApprovedPublicMediaMap(
    propertyIds: readonly string[],
    options: { readonly coverOnly: boolean },
  ): Promise<
    Map<
      string,
      Array<{
        readonly id: string;
        readonly mediaType: PropertyMediaType;
        readonly isCover: boolean;
        readonly sortOrder: number;
        readonly altText: string | null;
        readonly widthPx: number | null;
        readonly heightPx: number | null;
      }>
    >
  > {
    const result = new Map<
      string,
      Array<{
        readonly id: string;
        readonly mediaType: PropertyMediaType;
        readonly isCover: boolean;
        readonly sortOrder: number;
        readonly altText: string | null;
        readonly widthPx: number | null;
        readonly heightPx: number | null;
      }>
    >();

    if (propertyIds.length === 0) {
      return result;
    }

    const mediaRows = await this.prisma.propertyMedia.findMany({
      where: {
        propertyId: { in: [...propertyIds] },
        deletedAt: null,
        processingStatus: MediaProcessingStatus.PROCESSED,
        exifStripped: true,
        moderationStatus: MediaModerationStatus.APPROVED,
        cleanBucket: { not: null },
        cleanObjectKey: { not: null },
      },
      orderBy: [{ isCover: 'desc' }, { sortOrder: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        propertyId: true,
        mediaType: true,
        isCover: true,
        sortOrder: true,
        altText: true,
        widthPx: true,
        heightPx: true,
      },
    });

    for (const row of mediaRows) {
      let list = result.get(row.propertyId);
      if (!list) {
        list = [];
        result.set(row.propertyId, list);
      }
      if (options.coverOnly && list.length >= 1) {
        continue;
      }
      list.push({
        id: row.id,
        mediaType: row.mediaType,
        isCover: row.isCover,
        sortOrder: row.sortOrder,
        altText: row.altText,
        widthPx: row.widthPx,
        heightPx: row.heightPx,
      });
    }

    return result;
  }

  private mapRawSearchRowToInput(
    row: RawSearchPropertyRow,
    media: PublicPropertyRecordInput['media'],
  ): PublicPropertyRecordInput {
    return {
      id: row.id,
      propertyCode: row.property_code,
      slug: row.slug,
      title: row.title,
      titleNe: row.title_ne,
      description: '',
      descriptionNe: null,
      purpose: row.purpose,
      askingPriceNpr: row.asking_price_npr,
      priceUnit: row.price_unit,
      isNegotiable: row.is_negotiable,
      rentalPeriod: null,
      paymentFrequency: null,
      securityDepositNpr: null,
      minimumLeaseMonths: null,
      canonicalAreaSqMeters: row.canonical_area_sq_meters,
      derivedAreaSqFeet: row.derived_area_sq_feet,
      areaDisplaySummary: row.area_display_summary,
      builtUpAreaSqFeet: row.built_up_area_sq_feet,
      builtUpAreaSqMeters: row.built_up_area_sq_meters,
      carpetAreaSqFeet: row.carpet_area_sq_feet,
      bedrooms: row.bedrooms,
      bathrooms: row.bathrooms,
      floors: row.floors,
      roadWidthFeet: row.road_width_feet,
      facingDirection: row.facing_direction,
      transactionStatus: row.transaction_status,
      publicSoldMonth: null,
      isFeatured: row.is_featured,
      publishedAt: row.published_at,
      propertyType: {
        id: row.pt_id,
        code: row.pt_code,
        nameEn: row.pt_name_en,
        nameNe: row.pt_name_ne,
        category: row.pt_category,
        requiresLandMeasurement: row.pt_req_land,
        requiresBuiltUpMeasurement: row.pt_req_builtup,
      },
      address:
        row.addr_province &&
        row.addr_district &&
        row.addr_municipality &&
        row.addr_ward_number !== null &&
        row.addr_tole_locality
          ? {
              province: row.addr_province,
              district: row.addr_district,
              municipality: row.addr_municipality,
              wardNumber: row.addr_ward_number,
              toleLocality: row.addr_tole_locality,
              landmark: row.addr_landmark,
              publicPrecision:
                row.addr_public_precision ?? PublicLocationPrecision.NONE,
              isAdministrativeReferencePin: Boolean(row.addr_is_admin_ref),
              publicLatitude: row.addr_public_lat,
              publicLongitude: row.addr_public_lng,
              publicRadiusMeters: row.addr_public_radius_meters,
            }
          : null,
      media,
    };
  }
}
