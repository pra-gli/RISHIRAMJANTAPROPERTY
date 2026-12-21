import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../../database/prisma/prisma.service.js';
import {
  AccountStatus,
  ListingPurpose,
  MeasurementSystem,
  PriceUnit,
  PropertyCategory,
  PublicationStatus,
  StatusHistoryActorType,
  TransactionStatus,
  UserCategory,
  type PaymentFrequency,
  type RentalPeriod,
} from '../../../generated/prisma/enums.js';
import type { AuditService } from '../../audit/audit.service.js';
import type {
  AuthorizationService,
  BranchScopedAccess,
} from '../../authorization/authorization.service.js';
import { PropertyAccessPolicy } from '../policies/property-access.policy.js';
import { PropertyLifecyclePolicy } from '../policies/property-lifecycle.policy.js';
import { LandMeasurementService } from './land-measurement.service.js';
import { PropertiesService } from './properties.service.js';

const CUSTOMER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_CUSTOMER_ID = '22222222-2222-4222-8222-222222222222';
const STAFF_ID = '33333333-3333-4333-8333-333333333333';
const ADMIN_ID = '44444444-4444-4444-8444-444444444444';
const SUPER_ADMIN_ID = '55555555-5555-4555-8555-555555555555';
const HQ_BRANCH_ID = '66666666-6666-4666-8666-666666666666';
const SECOND_BRANCH_ID = '77777777-7777-4777-8777-777777777777';
const INACTIVE_BRANCH_ID = '88888888-8888-4888-8888-888888888888';
const LAND_TYPE_ID = '99999999-9999-4999-8999-999999999999';
const INACTIVE_TYPE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const UNIT_TYPE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const AMENITY_ACTIVE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const AMENITY_INACTIVE_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const PROP_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

interface MockPropertyRow {
  id: string;
  propertyCode: string;
  slug: string;
  ownerUserId: string;
  createdByUserId: string;
  branchId: string;
  propertyTypeId: string;
  title: string;
  titleNe: string | null;
  description: string;
  descriptionNe: string | null;
  purpose: ListingPurpose;
  askingPriceNpr: { toString(): string };
  priceUnit: PriceUnit;
  isNegotiable: boolean;
  rentalPeriod: RentalPeriod | null;
  paymentFrequency: PaymentFrequency | null;
  securityDepositNpr: { toString(): string } | null;
  minimumLeaseMonths: number | null;
  canonicalAreaSqMeters: { toString(): string };
  derivedAreaSqFeet: { toString(): string };
  areaDisplaySummary: string;
  builtUpAreaSqFeet: { toString(): string } | null;
  builtUpAreaSqMeters: { toString(): string } | null;
  carpetAreaSqFeet: { toString(): string } | null;
  bedrooms: number | null;
  bathrooms: number | null;
  floors: number | null;
  roadWidthFeet: { toString(): string } | null;
  facingDirection: string | null;
  publicationStatus: PublicationStatus;
  transactionStatus: TransactionStatus;
  submittedAt: Date | null;
  submittedByUserId: string | null;
  approvedAt: Date | null;
  approvedByUserId: string | null;
  approvedReviewId: string | null;
  publishedAt: Date | null;
  publishedByUserId: string | null;
  expiresAt: Date | null;
  expiryCycleSeq: number;
  expiryReminder14dQueuedAt: Date | null;
  expiryReminder7dQueuedAt: Date | null;
  allowPublicSoldShowcase: boolean;
  isFeatured: boolean;
  featuredRank: number | null;
  featuredUntil: Date | null;
  hideExactPinPublicly: boolean;
  version: number;
  deletedAt: Date | null;
  deletedByUserId: string | null;
  deletionReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function dec(v: string) {
  return { toString: () => v };
}

function toMockDec(v: unknown) {
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint') {
    return dec(`${v}`);
  }
  if (
    v !== null &&
    typeof v === 'object' &&
    typeof (v as { toString?: unknown }).toString === 'function'
  ) {
    return dec((v as { toString(): string }).toString());
  }
  throw new Error('Unexpected mock decimal input');
}

interface MockUserRecord {
  id: string;
  userCategory: UserCategory;
  status: AccountStatus;
  deletedAt: Date | null;
}

function createServiceHarness() {
  const now = new Date('2026-12-20T09:00:00.000Z');
  const users = new Map<string, MockUserRecord>([
    [
      CUSTOMER_ID,
      {
        id: CUSTOMER_ID,
        userCategory: UserCategory.CUSTOMER,
        status: AccountStatus.ACTIVE,
        deletedAt: null as Date | null,
      },
    ],
    [
      OTHER_CUSTOMER_ID,
      {
        id: OTHER_CUSTOMER_ID,
        userCategory: UserCategory.CUSTOMER,
        status: AccountStatus.ACTIVE,
        deletedAt: null as Date | null,
      },
    ],
    [
      STAFF_ID,
      {
        id: STAFF_ID,
        userCategory: UserCategory.INTERNAL,
        status: AccountStatus.ACTIVE,
        deletedAt: null as Date | null,
      },
    ],
    [
      ADMIN_ID,
      {
        id: ADMIN_ID,
        userCategory: UserCategory.INTERNAL,
        status: AccountStatus.ACTIVE,
        deletedAt: null as Date | null,
      },
    ],
    [
      SUPER_ADMIN_ID,
      {
        id: SUPER_ADMIN_ID,
        userCategory: UserCategory.INTERNAL,
        status: AccountStatus.ACTIVE,
        deletedAt: null as Date | null,
      },
    ],
  ]);

  const branches = new Map([
    [
      HQ_BRANCH_ID,
      {
        id: HQ_BRANCH_ID,
        code: 'PUNARBAS-HQ',
        isHeadquarters: true,
        isActive: true,
      },
    ],
    [
      SECOND_BRANCH_ID,
      {
        id: SECOND_BRANCH_ID,
        code: 'DHANGADHI-BR',
        isHeadquarters: false,
        isActive: true,
      },
    ],
    [
      INACTIVE_BRANCH_ID,
      {
        id: INACTIVE_BRANCH_ID,
        code: 'CLOSED-BR',
        isHeadquarters: false,
        isActive: false,
      },
    ],
  ]);

  const propertyTypes = new Map([
    [
      LAND_TYPE_ID,
      {
        id: LAND_TYPE_ID,
        code: 'RESIDENTIAL_LAND',
        nameEn: 'Residential Land',
        nameNe: 'आवासीय जग्गा',
        category: PropertyCategory.LAND,
        requiresLandMeasurement: true,
        requiresBuiltUpMeasurement: false,
        isActive: true,
      },
    ],
    [
      UNIT_TYPE_ID,
      {
        id: UNIT_TYPE_ID,
        code: 'STUDIO_APARTMENT',
        nameEn: 'Apartment / Flat',
        nameNe: 'फ्ल्याट',
        category: PropertyCategory.APARTMENT_FLAT,
        requiresLandMeasurement: false,
        requiresBuiltUpMeasurement: true,
        isActive: true,
      },
    ],
    [
      INACTIVE_TYPE_ID,
      {
        id: INACTIVE_TYPE_ID,
        code: 'LEGACY_TYPE',
        nameEn: 'Legacy Type',
        nameNe: 'पुरानो',
        category: PropertyCategory.OTHER,
        requiresLandMeasurement: true,
        requiresBuiltUpMeasurement: false,
        isActive: false,
      },
    ],
  ]);

  const amenities = new Map([
    [
      AMENITY_ACTIVE_ID,
      {
        id: AMENITY_ACTIVE_ID,
        code: 'CAR_PARKING',
        nameEn: 'Car Parking',
        nameNe: 'पार्किङ',
        category: 'PARKING',
        sortOrder: 10,
        isActive: true,
      },
    ],
    [
      AMENITY_INACTIVE_ID,
      {
        id: AMENITY_INACTIVE_ID,
        code: 'OLD_AMENITY',
        nameEn: 'Old Amenity',
        nameNe: 'पुरानो',
        category: 'OTHER',
        sortOrder: 90,
        isActive: false,
      },
    ],
  ]);

  const accessByUser = new Map<string, BranchScopedAccess>([
    [
      CUSTOMER_ID,
      {
        userId: CUSTOMER_ID,
        userCategory: UserCategory.CUSTOMER,
        assignments: [],
      },
    ],
    [
      STAFF_ID,
      {
        userId: STAFF_ID,
        userCategory: UserCategory.INTERNAL,
        assignments: [
          {
            assignmentId: 'staff-hq',
            roleCode: 'STAFF',
            branchId: HQ_BRANCH_ID,
            branchCode: 'PUNARBAS-HQ',
            branchIsActive: true,
            isGlobal: false,
            expiresAt: null,
            permissionCodes: new Set([
              'property:create:on_behalf',
              'property:read:internal',
              'property:delete',
            ]),
          },
        ],
      },
    ],
    [
      ADMIN_ID,
      {
        userId: ADMIN_ID,
        userCategory: UserCategory.INTERNAL,
        assignments: [
          {
            assignmentId: 'admin-hq',
            roleCode: 'ADMIN',
            branchId: HQ_BRANCH_ID,
            branchCode: 'PUNARBAS-HQ',
            branchIsActive: true,
            isGlobal: false,
            expiresAt: null,
            permissionCodes: new Set([
              'property:create:on_behalf',
              'property:read:internal',
              'property:delete',
              'property:restore',
            ]),
          },
        ],
      },
    ],
    [
      SUPER_ADMIN_ID,
      {
        userId: SUPER_ADMIN_ID,
        userCategory: UserCategory.INTERNAL,
        assignments: [
          {
            assignmentId: 'super-admin',
            roleCode: 'SUPER_ADMIN',
            branchId: null,
            branchCode: null,
            branchIsActive: null,
            isGlobal: true,
            expiresAt: null,
            permissionCodes: new Set([
              'property:create:on_behalf',
              'property:read:internal',
              'property:delete',
              'property:restore',
            ]),
          },
        ],
      },
    ],
  ]);

  let properties = new Map<string, MockPropertyRow>();
  let parcelsByProp = new Map<string, Array<Record<string, unknown>>>();
  let amenitiesByProp = new Map<
    string,
    Array<{ propertyId: string; amenityId: string; valueText: string | null }>
  >();
  let statusHistory: Array<Record<string, unknown>> = [];
  let auditLogs: Array<Record<string, unknown>> = [];
  const lockLog: string[] = [];
  let failNextAudit = false;

  function hydrateDetail(row: MockPropertyRow) {
    const pt = propertyTypes.get(row.propertyTypeId)!;
    const pList = parcelsByProp.get(row.id) ?? [];
    const aList = (amenitiesByProp.get(row.id) ?? []).map((a) => ({
      amenityId: a.amenityId,
      valueText: a.valueText,
      amenity: amenities.get(a.amenityId)!,
    }));
    return {
      ...row,
      propertyType: pt,
      address: null,
      landParcels: pList,
      amenities: aList,
    };
  }

  function makeDbClient() {
    return {
      user: {
        findUnique: vi.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve(users.get(where.id) ?? null),
        ),
      },
      branch: {
        findUnique: vi.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve(branches.get(where.id) ?? null),
        ),
        findMany: vi.fn(
          ({
            where,
          }: {
            where: { isHeadquarters?: boolean; isActive?: boolean };
          }) =>
            Promise.resolve(
              [...branches.values()].filter(
                (b) =>
                  (where.isHeadquarters === undefined ||
                    b.isHeadquarters === where.isHeadquarters) &&
                  (where.isActive === undefined ||
                    b.isActive === where.isActive),
              ),
            ),
        ),
      },
      propertyType: {
        findUnique: vi.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve(propertyTypes.get(where.id) ?? null),
        ),
      },
      amenity: {
        findMany: vi.fn(({ where }: { where: { id?: { in: string[] } } }) =>
          Promise.resolve(
            [...amenities.values()].filter(
              (a) => !where.id?.in || where.id.in.includes(a.id),
            ),
          ),
        ),
      },
      landParcel: {
        findMany: vi.fn(({ where }: { where: { propertyId: string } }) =>
          Promise.resolve(parcelsByProp.get(where.propertyId) ?? []),
        ),
        deleteMany: vi.fn(({ where }: { where: { propertyId: string } }) => {
          parcelsByProp.set(where.propertyId, []);
          return Promise.resolve({ count: 0 });
        }),
        createMany: vi.fn(
          ({ data }: { data: Array<Record<string, unknown>> }) => {
            if (data.length === 0) return Promise.resolve({ count: 0 });
            const pid = data[0].propertyId as string;
            const list = data.map((item, idx) => ({
              id: `00000000-0000-4000-8000-0000000000${idx + 1}`,
              ...item,
              aana: item.aana !== null ? toMockDec(item.aana) : null,
              paisa: item.paisa !== null ? toMockDec(item.paisa) : null,
              daam: item.daam !== null ? toMockDec(item.daam) : null,
              kattha: item.kattha !== null ? toMockDec(item.kattha) : null,
              dhur: item.dhur !== null ? toMockDec(item.dhur) : null,
              enteredAreaValue:
                item.enteredAreaValue !== null
                  ? toMockDec(item.enteredAreaValue)
                  : null,
              derivedAreaSqFeet: toMockDec(item.derivedAreaSqFeet),
              canonicalAreaSqMeters: toMockDec(item.canonicalAreaSqMeters),
            }));
            parcelsByProp.set(pid, list);
            return Promise.resolve({ count: list.length });
          },
        ),
      },
      propertyAmenity: {
        deleteMany: vi.fn(({ where }: { where: { propertyId: string } }) => {
          amenitiesByProp.set(where.propertyId, []);
          return Promise.resolve({ count: 0 });
        }),
        createMany: vi.fn(
          ({
            data,
          }: {
            data: Array<{
              propertyId: string;
              amenityId: string;
              valueText: string | null;
            }>;
          }) => {
            if (data.length === 0) return Promise.resolve({ count: 0 });
            amenitiesByProp.set(data[0].propertyId, [...data]);
            return Promise.resolve({ count: data.length });
          },
        ),
      },
      propertyStatusHistory: {
        create: vi.fn(({ data }: { data: Record<string, unknown> }) => {
          statusHistory.push(data);
          return Promise.resolve({ id: 'hist-1', ...data });
        }),
      },
      property: {
        create: vi.fn(
          ({
            data,
          }: {
            data: Record<string, unknown> & {
              landParcels?: { create: Array<Record<string, unknown>> };
              amenities?: {
                create: Array<{ amenityId: string; valueText: string | null }>;
              };
            };
          }) => {
            const id =
              properties.size === 0 ? PROP_ID : `prop-${properties.size + 1}`;
            const row: MockPropertyRow = {
              id,
              propertyCode: data.propertyCode as string,
              slug: data.slug as string,
              ownerUserId: data.ownerUserId as string,
              createdByUserId: data.createdByUserId as string,
              branchId: data.branchId as string,
              propertyTypeId: data.propertyTypeId as string,
              title: data.title as string,
              titleNe: (data.titleNe as string | null) ?? null,
              description: data.description as string,
              descriptionNe: (data.descriptionNe as string | null) ?? null,
              purpose: data.purpose as ListingPurpose,
              askingPriceNpr: toMockDec(data.askingPriceNpr),
              priceUnit: data.priceUnit as PriceUnit,
              isNegotiable: (data.isNegotiable as boolean) ?? true,
              rentalPeriod: (data.rentalPeriod as RentalPeriod | null) ?? null,
              paymentFrequency:
                (data.paymentFrequency as PaymentFrequency | null) ?? null,
              securityDepositNpr:
                data.securityDepositNpr !== null &&
                data.securityDepositNpr !== undefined
                  ? toMockDec(data.securityDepositNpr)
                  : null,
              minimumLeaseMonths:
                (data.minimumLeaseMonths as number | null) ?? null,
              canonicalAreaSqMeters: toMockDec(data.canonicalAreaSqMeters),
              derivedAreaSqFeet: toMockDec(data.derivedAreaSqFeet),
              areaDisplaySummary: (data.areaDisplaySummary as string) ?? '',
              builtUpAreaSqFeet: data.builtUpAreaSqFeet
                ? toMockDec(data.builtUpAreaSqFeet)
                : null,
              builtUpAreaSqMeters: data.builtUpAreaSqMeters
                ? toMockDec(data.builtUpAreaSqMeters)
                : null,
              carpetAreaSqFeet: data.carpetAreaSqFeet
                ? toMockDec(data.carpetAreaSqFeet)
                : null,
              bedrooms: (data.bedrooms as number | null) ?? null,
              bathrooms: (data.bathrooms as number | null) ?? null,
              floors: (data.floors as number | null) ?? null,
              roadWidthFeet: data.roadWidthFeet
                ? toMockDec(data.roadWidthFeet)
                : null,
              facingDirection: (data.facingDirection as string | null) ?? null,
              publicationStatus: data.publicationStatus as PublicationStatus,
              transactionStatus: data.transactionStatus as TransactionStatus,
              submittedAt: null,
              submittedByUserId: null,
              approvedAt: null,
              approvedByUserId: null,
              approvedReviewId: null,
              publishedAt: null,
              publishedByUserId: null,
              expiresAt: null,
              expiryCycleSeq: 0,
              expiryReminder14dQueuedAt: null,
              expiryReminder7dQueuedAt: null,
              allowPublicSoldShowcase:
                (data.allowPublicSoldShowcase as boolean) ?? true,
              isFeatured: false,
              featuredRank: null,
              featuredUntil: null,
              hideExactPinPublicly: true,
              version: 1,
              deletedAt: null,
              deletedByUserId: null,
              deletionReason: null,
              createdAt: now,
              updatedAt: now,
            };
            properties.set(id, row);
            if (data.landParcels?.create) {
              parcelsByProp.set(
                id,
                data.landParcels.create.map((p, idx) => ({
                  id: `parcel-${idx + 1}`,
                  ...p,
                  aana: p.aana !== null ? toMockDec(p.aana) : null,
                  paisa: p.paisa !== null ? toMockDec(p.paisa) : null,
                  daam: p.daam !== null ? toMockDec(p.daam) : null,
                  kattha: p.kattha !== null ? toMockDec(p.kattha) : null,
                  dhur: p.dhur !== null ? toMockDec(p.dhur) : null,
                  enteredAreaValue:
                    p.enteredAreaValue !== null
                      ? toMockDec(p.enteredAreaValue)
                      : null,
                  derivedAreaSqFeet: toMockDec(p.derivedAreaSqFeet),
                  canonicalAreaSqMeters: toMockDec(p.canonicalAreaSqMeters),
                })),
              );
            }
            if (data.amenities?.create) {
              amenitiesByProp.set(
                id,
                data.amenities.create.map((a) => ({
                  propertyId: id,
                  amenityId: a.amenityId,
                  valueText: a.valueText,
                })),
              );
            }
            return Promise.resolve(hydrateDetail(row));
          },
        ),
        findUnique: vi.fn(({ where }: { where: { id: string } }) => {
          const row = properties.get(where.id);
          return Promise.resolve(row ? hydrateDetail(row) : null);
        }),
        findMany: vi.fn(({ where }: { where: Record<string, unknown> }) => {
          let list = [...properties.values()];
          if (where.ownerUserId) {
            list = list.filter((p) => p.ownerUserId === where.ownerUserId);
          }
          if (where.deletedAt === null) {
            list = list.filter((p) => p.deletedAt === null);
          }
          if (where.branchId && typeof where.branchId === 'string') {
            list = list.filter((p) => p.branchId === where.branchId);
          }
          return Promise.resolve(list.map(hydrateDetail));
        }),
        update: vi.fn(
          ({
            where,
            data,
          }: {
            where: { id: string };
            data: Record<string, unknown> & { version?: { increment: number } };
          }) => {
            const current = properties.get(where.id);
            if (!current) throw new Error('Property missing');
            const updated: MockPropertyRow = {
              ...current,
              ...(data as Partial<MockPropertyRow>),
              askingPriceNpr:
                'askingPriceNpr' in data
                  ? dec(String(data.askingPriceNpr))
                  : current.askingPriceNpr,
              canonicalAreaSqMeters:
                'canonicalAreaSqMeters' in data
                  ? dec(String(data.canonicalAreaSqMeters))
                  : current.canonicalAreaSqMeters,
              derivedAreaSqFeet:
                'derivedAreaSqFeet' in data
                  ? dec(String(data.derivedAreaSqFeet))
                  : current.derivedAreaSqFeet,
              version: current.version + (data.version?.increment ?? 0),
              updatedAt: new Date(now.getTime() + 1000),
            };
            properties.set(where.id, updated);
            return Promise.resolve(hydrateDetail(updated));
          },
        ),
      },
      $queryRaw: vi.fn((strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        if (sql.includes('"app"."properties"') && sql.includes('FOR UPDATE')) {
          lockLog.push('properties_for_update');
        } else if (
          sql.includes('"app"."land_parcels"') &&
          sql.includes('FOR UPDATE')
        ) {
          lockLog.push('land_parcels_for_update');
        } else if (
          sql.includes('"app"."property_amenities"') &&
          sql.includes('FOR UPDATE')
        ) {
          lockLog.push('property_amenities_for_update');
        }
        return Promise.resolve([]);
      }),
    };
  }

  const root = makeDbClient();
  const prisma = {
    ...root,
    $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
      const snapProps = new Map(
        [...properties.entries()].map(([k, v]) => [k, { ...v }]),
      );
      const snapParcels = new Map(
        [...parcelsByProp.entries()].map(([k, v]) => [k, [...v]]),
      );
      const snapAmenities = new Map(
        [...amenitiesByProp.entries()].map(([k, v]) => [k, [...v]]),
      );
      const snapHistLen = statusHistory.length;
      const snapAuditLen = auditLogs.length;

      try {
        return await cb(makeDbClient());
      } catch (err) {
        properties = snapProps;
        parcelsByProp = snapParcels;
        amenitiesByProp = snapAmenities;
        statusHistory = statusHistory.slice(0, snapHistLen);
        auditLogs = auditLogs.slice(0, snapAuditLen);
        throw err;
      }
    }),
  } as unknown as PrismaService;

  const authService = {
    getBranchScopedAssignments: vi.fn((userId: string) =>
      Promise.resolve(
        accessByUser.get(userId) ?? {
          userId,
          userCategory: UserCategory.CUSTOMER,
          assignments: [],
        },
      ),
    ),
  } as unknown as AuthorizationService;

  const auditService = {
    logAction: vi.fn((input: Record<string, unknown>) => {
      if (failNextAudit) {
        return Promise.reject(new Error('Simulated audit persistence error'));
      }
      auditLogs.push(input);
      return Promise.resolve();
    }),
  } as unknown as AuditService;

  const accessPolicy = new PropertyAccessPolicy();
  const service = new PropertiesService(
    prisma,
    new LandMeasurementService(),
    authService,
    auditService,
    accessPolicy,
    new PropertyLifecyclePolicy(accessPolicy),
  );

  return {
    service,
    state: {
      users,
      branches,
      properties,
      parcelsByProp,
      amenitiesByProp,
      statusHistory: () => statusHistory,
      auditLogs: () => auditLogs,
      lockLog,
      setFailAudit: (v: boolean) => {
        failNextAudit = v;
      },
      getRawProperty: (id: string) => properties.get(id),
    },
  };
}

describe('PropertiesService (unit)', () => {
  it('allows CUSTOMER self-service DRAFT creation with optional initial parcels/amenities, generates identifiers, and records history + audit atomically', async () => {
    const { service, state } = createServiceHarness();

    const created = await service.createCustomerDraft(CUSTOMER_ID, {
      propertyTypeId: LAND_TYPE_ID,
      title: 'Punarbas Land Parcel',
      description: 'Clean residential land plot.',
      purpose: ListingPurpose.SALE,
      askingPriceNpr: '3500000.00',
      priceUnit: PriceUnit.PER_AANA,
      parcels: [
        {
          parcelLabel: 'Plot 1',
          measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
          ropani: 0,
          aana: '8.50',
          paisa: '0',
          daam: '0',
        },
      ],
      amenities: [{ amenityId: AMENITY_ACTIVE_ID, valueText: 'Yes' }],
    });

    expect(created.publicationStatus).toBe(PublicationStatus.DRAFT);
    expect(created.transactionStatus).toBe(TransactionStatus.NONE);
    expect(created.version).toBe(1);
    expect(created.propertyCode).toMatch(/^RRJP-\d{6}-[0-9A-F]{8}$/);
    expect(created.slug).toContain('punarbas-land-parcel-');
    expect(created.parcels).toHaveLength(1);
    expect(created.amenities).toHaveLength(1);
    expect(created).not.toHaveProperty('branchId');
    expect(created).not.toHaveProperty('ownerUserId');
    expect(state.getRawProperty(created.id)?.branchId).toBe(HQ_BRANCH_ID);
    expect(state.statusHistory()).toHaveLength(1);
    expect(state.statusHistory()[0].actorType).toBe(
      StatusHistoryActorType.USER,
    );
    expect(state.statusHistory()[0].changedByUserId).toBe(CUSTOMER_ID);
    expect(state.auditLogs()).toHaveLength(1);
  });

  it('rejects INTERNAL user on customer endpoint and enforces single active HQ invariant', async () => {
    const { service, state } = createServiceHarness();

    await expect(
      service.createCustomerDraft(ADMIN_ID, {
        propertyTypeId: LAND_TYPE_ID,
        title: 'Internal bypass attempt',
        description: 'Should be rejected.',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '1000000',
        priceUnit: PriceUnit.TOTAL,
      }),
    ).rejects.toThrow(ForbiddenException);

    // Zero active HQ branches -> fail closed
    state.branches.get(HQ_BRANCH_ID)!.isActive = false;
    await expect(
      service.createCustomerDraft(CUSTOMER_ID, {
        propertyTypeId: LAND_TYPE_ID,
        title: 'No HQ',
        description: 'Should fail.',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '1000000',
        priceUnit: PriceUnit.TOTAL,
      }),
    ).rejects.toThrow(ConflictException);

    // Ambiguous 2 active HQ branches -> fail closed
    state.branches.get(HQ_BRANCH_ID)!.isActive = true;
    state.branches.get(SECOND_BRANCH_ID)!.isHeadquarters = true;
    await expect(
      service.createCustomerDraft(CUSTOMER_ID, {
        propertyTypeId: LAND_TYPE_ID,
        title: 'Two HQs',
        description: 'Should fail.',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '1000000',
        priceUnit: PriceUnit.TOTAL,
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('validates active owner, PropertyType, Amenity, pricing rules, and branch scope on assisted creation', async () => {
    const { service, state } = createServiceHarness();

    // Inactive PropertyType rejected
    await expect(
      service.createAssistedDraft(STAFF_ID, {
        ownerUserId: CUSTOMER_ID,
        branchId: HQ_BRANCH_ID,
        propertyTypeId: INACTIVE_TYPE_ID,
        title: 'Inactive Type',
        description: 'Test',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '1000000',
        priceUnit: PriceUnit.TOTAL,
      }),
    ).rejects.toThrow(BadRequestException);

    // Inactive Amenity rejected
    await expect(
      service.createAssistedDraft(STAFF_ID, {
        ownerUserId: CUSTOMER_ID,
        branchId: HQ_BRANCH_ID,
        propertyTypeId: LAND_TYPE_ID,
        title: 'Inactive Amenity',
        description: 'Test',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '1000000',
        priceUnit: PriceUnit.TOTAL,
        amenities: [{ amenityId: AMENITY_INACTIVE_ID }],
      }),
    ).rejects.toThrow(BadRequestException);

    // RENT missing rentalPeriod / paymentFrequency rejected
    await expect(
      service.createAssistedDraft(STAFF_ID, {
        ownerUserId: CUSTOMER_ID,
        branchId: HQ_BRANCH_ID,
        propertyTypeId: UNIT_TYPE_ID,
        title: 'Missing Rent Terms',
        description: 'Test',
        purpose: ListingPurpose.RENT,
        askingPriceNpr: '25000',
        priceUnit: PriceUnit.PER_MONTH,
        builtUpAreaSqFeet: '900',
      }),
    ).rejects.toThrow(BadRequestException);

    // Wrong branch for STAFF rejected
    await expect(
      service.createAssistedDraft(STAFF_ID, {
        ownerUserId: CUSTOMER_ID,
        branchId: SECOND_BRANCH_ID,
        propertyTypeId: LAND_TYPE_ID,
        title: 'Wrong Branch',
        description: 'Test',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '1000000',
        priceUnit: PriceUnit.TOTAL,
      }),
    ).rejects.toThrow(ForbiddenException);

    // Global SUPER_ADMIN still blocked by inactive target branch
    await expect(
      service.createAssistedDraft(SUPER_ADMIN_ID, {
        ownerUserId: CUSTOMER_ID,
        branchId: INACTIVE_BRANCH_ID,
        propertyTypeId: LAND_TYPE_ID,
        title: 'Inactive Target Branch',
        description: 'Test',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '1000000',
        priceUnit: PriceUnit.TOTAL,
      }),
    ).rejects.toThrow(ForbiddenException);

    // Inactive target owner rejected
    state.users.get(OTHER_CUSTOMER_ID)!.status = AccountStatus.SUSPENDED;
    await expect(
      service.createAssistedDraft(STAFF_ID, {
        ownerUserId: OTHER_CUSTOMER_ID,
        branchId: HQ_BRANCH_ID,
        propertyTypeId: LAND_TYPE_ID,
        title: 'Suspended Owner',
        description: 'Test',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '1000000',
        priceUnit: PriceUnit.TOTAL,
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('prevents cross-owner IDOR (404), enforces parent-first locking + expectedVersion + rollback, and handles REJECTED -> DRAFT transitions', async () => {
    const { service, state } = createServiceHarness();

    const draft = await service.createCustomerDraft(CUSTOMER_ID, {
      propertyTypeId: LAND_TYPE_ID,
      title: 'Original Draft',
      description: 'Draft description.',
      purpose: ListingPurpose.SALE,
      askingPriceNpr: '2000000',
      priceUnit: PriceUnit.TOTAL,
    });

    // Another customer receives 404 NotFoundException
    await expect(
      service.getOwnerProperty(OTHER_CUSTOMER_ID, draft.id),
    ).rejects.toThrow(NotFoundException);

    // Replace parcels -> lock order is Property FOR UPDATE then LandParcel FOR UPDATE, version becomes 2
    state.lockLog.length = 0;
    const withParcels = await service.replaceOwnerParcels(
      CUSTOMER_ID,
      draft.id,
      1,
      [
        {
          parcelLabel: 'Kitta 101',
          measurementSystem: MeasurementSystem.BIGHA_SYSTEM,
          bigha: 0,
          kattha: '2.50',
          dhur: '0',
        },
      ],
    );
    expect(state.lockLog).toEqual([
      'properties_for_update',
      'land_parcels_for_update',
    ]);
    expect(withParcels.version).toBe(2);

    // Stale expectedVersion returns 409 ConflictException
    await expect(
      service.updateOwnerPropertyDraft(CUSTOMER_ID, draft.id, {
        expectedVersion: 1,
        title: 'Stale write',
      }),
    ).rejects.toThrow(ConflictException);

    // Audit failure rolls back parcel & version changes cleanly
    state.setFailAudit(true);
    await expect(
      service.replaceOwnerParcels(CUSTOMER_ID, draft.id, 2, []),
    ).rejects.toThrow('Simulated audit persistence error');
    state.setFailAudit(false);
    expect(state.getRawProperty(draft.id)?.version).toBe(2);
    expect(state.parcelsByProp.get(draft.id)).toHaveLength(1);

    // REJECTED -> DRAFT transition clears approval ref and logs PropertyStatusHistory
    const raw = state.getRawProperty(draft.id)!;
    raw.publicationStatus = PublicationStatus.REJECTED;
    raw.approvedReviewId = 'review-id-1';

    const reopened = await service.updateOwnerPropertyDraft(
      CUSTOMER_ID,
      draft.id,
      {
        expectedVersion: 2,
        title: 'Corrected After Rejection',
      },
    );
    expect(reopened.publicationStatus).toBe(PublicationStatus.DRAFT);
    expect(reopened.version).toBe(3);
    expect(state.getRawProperty(draft.id)?.approvedReviewId).toBeNull();
    expect(state.statusHistory().at(-1)?.reasonCode).toBe(
      'REJECTED_LISTING_REOPENED_FOR_EDIT',
    );
  });

  it('enforces soft-delete restrictions and admin restoration reset while preserving expiryCycleSeq', async () => {
    const { service, state } = createServiceHarness();

    const draft = await service.createCustomerDraft(CUSTOMER_ID, {
      propertyTypeId: LAND_TYPE_ID,
      title: 'Lifecycle Delete Test',
      description: 'Test',
      purpose: ListingPurpose.SALE,
      askingPriceNpr: '1000000',
      priceUnit: PriceUnit.TOTAL,
    });

    const raw = state.getRawProperty(draft.id)!;
    raw.publicationStatus = PublicationStatus.REJECTED;
    raw.expiryCycleSeq = 2;

    // STAFF cannot delete REJECTED listing (only DRAFT)
    await expect(
      service.softDeleteInternalProperty(STAFF_ID, draft.id, {
        expectedVersion: 1,
        deletionReason: 'Staff trying REJECTED delete',
      }),
    ).rejects.toThrow(ForbiddenException);

    // ADMIN can soft-delete REJECTED listing
    const deleted = await service.softDeleteInternalProperty(
      ADMIN_ID,
      draft.id,
      {
        expectedVersion: 1,
        deletionReason: 'Owner requested archive',
      },
    );
    expect(deleted.version).toBe(2);

    // Customer listing/get no longer returns deleted property
    await expect(
      service.getOwnerProperty(CUSTOMER_ID, draft.id),
    ).rejects.toThrow(NotFoundException);

    // STAFF cannot restore (no property:restore + non-admin)
    await expect(
      service.restoreProperty(STAFF_ID, draft.id, { expectedVersion: 2 }),
    ).rejects.toThrow(ForbiddenException);

    // ADMIN restores to DRAFT/NONE, clears deletion triad, preserves expiryCycleSeq = 2
    const restored = await service.restoreProperty(ADMIN_ID, draft.id, {
      expectedVersion: 2,
      restorationReason: 'Re-enabling draft after review',
    });
    expect(restored.publicationStatus).toBe(PublicationStatus.DRAFT);
    expect(restored.transactionStatus).toBe(TransactionStatus.NONE);
    expect(restored.deletedAt).toBeNull();
    expect(restored.deletedByUserId).toBeNull();
    expect(restored.deletionReason).toBeNull();
    expect(restored.version).toBe(3);
    expect(state.getRawProperty(draft.id)?.expiryCycleSeq).toBe(2);
    expect(state.statusHistory().at(-1)?.reasonCode).toBe(
      'PROPERTY_SOFT_DELETE_RESTORED',
    );
  });
});
