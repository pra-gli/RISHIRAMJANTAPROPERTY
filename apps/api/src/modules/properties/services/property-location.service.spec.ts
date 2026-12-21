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
  PublicLocationPrecision,
  SecurityEventType,
  type SecuritySeverity,
  TransactionStatus,
  UserCategory,
} from '../../../generated/prisma/enums.js';
import { GisService } from '../../../gis/gis.service.js';
import type { AuditService } from '../../audit/audit.service.js';
import type {
  AuthorizationService,
  BranchScopedAccess,
} from '../../authorization/authorization.service.js';
import { PropertyAccessPolicy } from '../policies/property-access.policy.js';
import { PropertyLifecyclePolicy } from '../policies/property-lifecycle.policy.js';
import { LandMeasurementService } from './land-measurement.service.js';
import { NepalAdminCatalogService } from './nepal-admin-catalog.service.js';
import {
  PropertyLocationMapper,
  PropertyLocationService,
  type PropertyAddressLocationEntity,
  type PropertyLocationEntity,
} from './property-location.service.js';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_CUSTOMER_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = '33333333-3333-4333-8333-333333333333';
const SUPER_ADMIN_ID = '99999999-9999-4999-8999-999999999999';
const BROKER_ID = '44444444-4444-4444-8444-444444444444';
const BRANCH_A_ID = '55555555-5555-4555-8555-555555555555';
const BRANCH_B_ID = '66666666-6666-4666-8666-666666666666';
const INACTIVE_BRANCH_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MISSING_BRANCH_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PROPERTY_ID = '77777777-7777-4777-8777-777777777777';
const ADDRESS_ID = '88888888-8888-4888-8888-888888888888';

interface TestHarnessState {
  property: PropertyLocationEntity | null;
  address: PropertyAddressLocationEntity | null;
  branches: Map<string, { id: string; isActive: boolean }>;
  users: Map<
    string,
    { id: string; status: AccountStatus; deletedAt: Date | null }
  >;
  accessByUser: Map<string, BranchScopedAccess>;
  lockCalls: string[];
  auditLogs: Array<{
    actorUserId?: string | null;
    action: string;
    targetType: string;
    targetId?: string | null;
    metadata?: unknown;
  }>;
  securityEvents: Array<{
    userId?: string | null;
    eventType: SecurityEventType;
    severity: SecuritySeverity;
    description: string;
    metadata?: unknown;
  }>;
  failOnAudit?: boolean;
}

function createDecimalLike(value: string) {
  return { toString: () => value };
}

function toMockDecimalField(value: unknown) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'string') {
    return createDecimalLike(value);
  }
  throw new Error('Unexpected non-string decimal input in test harness');
}

function createHarness(initial?: Partial<TestHarnessState>) {
  const now = new Date('2026-12-20T08:00:00.000Z');
  const state: TestHarnessState = {
    property: {
      id: PROPERTY_ID,
      ownerUserId: OWNER_ID,
      branchId: BRANCH_A_ID,
      transactionStatus: TransactionStatus.NONE,
      hideExactPinPublicly: true,
      version: 1,
      deletedAt: null,
    },
    address: null,
    branches: new Map([
      [BRANCH_A_ID, { id: BRANCH_A_ID, isActive: true }],
      [BRANCH_B_ID, { id: BRANCH_B_ID, isActive: true }],
      [INACTIVE_BRANCH_ID, { id: INACTIVE_BRANCH_ID, isActive: false }],
    ]),
    users: new Map([
      [
        OWNER_ID,
        { id: OWNER_ID, status: AccountStatus.ACTIVE, deletedAt: null },
      ],
      [
        OTHER_CUSTOMER_ID,
        {
          id: OTHER_CUSTOMER_ID,
          status: AccountStatus.ACTIVE,
          deletedAt: null,
        },
      ],
      [
        ADMIN_ID,
        { id: ADMIN_ID, status: AccountStatus.ACTIVE, deletedAt: null },
      ],
      [
        SUPER_ADMIN_ID,
        { id: SUPER_ADMIN_ID, status: AccountStatus.ACTIVE, deletedAt: null },
      ],
      [
        BROKER_ID,
        { id: BROKER_ID, status: AccountStatus.ACTIVE, deletedAt: null },
      ],
    ]),
    accessByUser: new Map<string, BranchScopedAccess>([
      [
        OWNER_ID,
        {
          userId: OWNER_ID,
          userCategory: UserCategory.CUSTOMER,
          assignments: [],
        },
      ],
      [
        OTHER_CUSTOMER_ID,
        {
          userId: OTHER_CUSTOMER_ID,
          userCategory: UserCategory.CUSTOMER,
          assignments: [],
        },
      ],
      [
        ADMIN_ID,
        {
          userId: ADMIN_ID,
          userCategory: UserCategory.INTERNAL,
          assignments: [
            {
              assignmentId: 'assign-admin-a',
              roleCode: 'ADMIN',
              branchId: BRANCH_A_ID,
              branchCode: 'PUNARBAS-HQ',
              branchIsActive: true,
              isGlobal: false,
              expiresAt: null,
              permissionCodes: new Set([
                'property:create:on_behalf',
                'property:read:internal',
                'property:location:disclose_exact',
              ]),
            },
          ],
        },
      ],
      [
        BROKER_ID,
        {
          userId: BROKER_ID,
          userCategory: UserCategory.INTERNAL,
          assignments: [
            {
              assignmentId: 'assign-broker-a',
              roleCode: 'BROKER',
              branchId: BRANCH_A_ID,
              branchCode: 'PUNARBAS-HQ',
              branchIsActive: true,
              isGlobal: false,
              expiresAt: null,
              permissionCodes: new Set([
                'property:create:on_behalf',
                'property:read:internal',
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
              assignmentId: 'assign-super-admin',
              roleCode: 'SUPER_ADMIN',
              branchId: null,
              branchCode: null,
              branchIsActive: null,
              isGlobal: true,
              expiresAt: null,
              permissionCodes: new Set([
                'property:create:on_behalf',
                'property:read:internal',
                'property:location:disclose_exact',
              ]),
            },
          ],
        },
      ],
    ]),
    lockCalls: [],
    auditLogs: [],
    securityEvents: [],
    ...initial,
  };

  function makeDbClient(txState: TestHarnessState) {
    return {
      branch: {
        findUnique: vi.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve(txState.branches.get(where.id) ?? null),
        ),
      },
      user: {
        findUnique: vi.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve(txState.users.get(where.id) ?? null),
        ),
      },
      property: {
        findUnique: vi.fn(({ where }: { where: { id: string } }) => {
          if (!txState.property || txState.property.id !== where.id) {
            return Promise.resolve(null);
          }
          return Promise.resolve({
            ...txState.property,
            address: txState.address ? { ...txState.address } : null,
          });
        }),
        update: vi.fn(
          ({
            where,
            data,
          }: {
            where: { id: string };
            data: {
              hideExactPinPublicly?: boolean;
              version?: { increment: number };
            };
          }) => {
            if (!txState.property || txState.property.id !== where.id) {
              throw new Error('Property missing during update');
            }
            txState.property = {
              ...txState.property,
              hideExactPinPublicly:
                data.hideExactPinPublicly ??
                txState.property.hideExactPinPublicly,
              version:
                txState.property.version + (data.version?.increment ?? 0),
            };
            return Promise.resolve({ ...txState.property });
          },
        ),
      },
      propertyAddress: {
        findUnique: vi.fn(
          ({ where }: { where: { propertyId?: string; id?: string } }) => {
            if (!txState.address) return Promise.resolve(null);
            if (
              where.propertyId &&
              txState.address.propertyId !== where.propertyId
            ) {
              return Promise.resolve(null);
            }
            if (where.id && txState.address.id !== where.id) {
              return Promise.resolve(null);
            }
            return Promise.resolve({ ...txState.address });
          },
        ),
        create: vi.fn(({ data }: { data: Record<string, unknown> }) => {
          const created: PropertyAddressLocationEntity = {
            id: ADDRESS_ID,
            propertyId: data.propertyId as string,
            province: data.province as string,
            district: data.district as string,
            municipality: data.municipality as string,
            wardNumber: data.wardNumber as number,
            toleLocality: data.toleLocality as string,
            landmark: (data.landmark as string | null) ?? null,
            privateStreetNote:
              (data.privateStreetNote as string | null) ?? null,
            exactLatitude: toMockDecimalField(data.exactLatitude),
            exactLongitude: toMockDecimalField(data.exactLongitude),
            exactLocationDisclosureConsentAt: null,
            exactLocationDisclosureConsentByUserId: null,
            exactLocationDisclosureApprovedAt: null,
            exactLocationDisclosureApprovedByUserId: null,
            publicLatitude: null,
            publicLongitude: null,
            publicRadiusMeters: null,
            publicPrecision: PublicLocationPrecision.NONE,
            isAdministrativeReferencePin: false,
            createdAt: now,
            updatedAt: now,
          };
          txState.address = created;
          return Promise.resolve({ ...created });
        }),
        update: vi.fn(
          ({
            where,
            data,
          }: {
            where: { id: string };
            data: Record<string, unknown>;
          }) => {
            if (!txState.address || txState.address.id !== where.id) {
              throw new Error('PropertyAddress missing during update');
            }
            const next: PropertyAddressLocationEntity = {
              ...txState.address,
              ...(data as Partial<PropertyAddressLocationEntity>),
              exactLatitude:
                'exactLatitude' in data
                  ? toMockDecimalField(data.exactLatitude)
                  : txState.address.exactLatitude,
              exactLongitude:
                'exactLongitude' in data
                  ? toMockDecimalField(data.exactLongitude)
                  : txState.address.exactLongitude,
              publicLatitude:
                'publicLatitude' in data
                  ? toMockDecimalField(data.publicLatitude)
                  : txState.address.publicLatitude,
              publicLongitude:
                'publicLongitude' in data
                  ? toMockDecimalField(data.publicLongitude)
                  : txState.address.publicLongitude,
              updatedAt: new Date(now.getTime() + 1000),
            };
            txState.address = next;
            return Promise.resolve({ ...next });
          },
        ),
      },
      propertyStatusHistory: {
        create: vi.fn(() => Promise.resolve({ id: 'hist-mock' })),
      },
      notificationOutbox: {
        updateMany: vi.fn(() => Promise.resolve({ count: 0 })),
      },
      $queryRaw: vi.fn((strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        if (sql.includes('"app"."properties"') && sql.includes('FOR UPDATE')) {
          txState.lockCalls.push('properties_for_update');
        }
        if (
          sql.includes('"app"."property_addresses"') &&
          sql.includes('FOR UPDATE')
        ) {
          txState.lockCalls.push('property_addresses_for_update');
        }
        return Promise.resolve([{ id: PROPERTY_ID }]);
      }),
    };
  }

  const rootClient = makeDbClient(state);
  const prisma = {
    ...rootClient,
    $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
      // Snapshot state to emulate real database rollback on error
      const snapshotProperty = state.property ? { ...state.property } : null;
      const snapshotAddress = state.address ? { ...state.address } : null;
      const snapshotAuditLen = state.auditLogs.length;
      const txClient = makeDbClient(state);
      try {
        return await cb(txClient);
      } catch (err) {
        state.property = snapshotProperty;
        state.address = snapshotAddress;
        state.auditLogs.length = snapshotAuditLen;
        throw err;
      }
    }),
  } as unknown as PrismaService;

  const gisService = new GisService(prisma);
  const adminCatalog = new NepalAdminCatalogService();
  const landMeasurement = new LandMeasurementService();

  const authService = {
    getBranchScopedAssignments: vi.fn((userId: string) =>
      Promise.resolve(
        state.accessByUser.get(userId) ?? {
          userId,
          userCategory: UserCategory.CUSTOMER,
          assignments: [],
        },
      ),
    ),
    hasBranchScopedPermission: vi.fn(
      (
        access: BranchScopedAccess,
        permissionCode: string,
        targetBranchId: string,
      ) => {
        if (access.userCategory !== UserCategory.INTERNAL) return false;
        return access.assignments.some((a) => {
          if (!a.permissionCodes.has(permissionCode)) return false;
          if (a.isGlobal) return true;
          return a.branchId === targetBranchId && a.branchIsActive === true;
        });
      },
    ),
  } as unknown as AuthorizationService;

  const auditService = {
    logAction: vi.fn((input: TestHarnessState['auditLogs'][number]) => {
      if (state.failOnAudit) {
        return Promise.reject(new Error('Simulated audit failure'));
      }
      state.auditLogs.push(input);
      return Promise.resolve();
    }),
    logSecurityEvent: vi.fn(
      (input: TestHarnessState['securityEvents'][number]) => {
        state.securityEvents.push(input);
        return Promise.resolve();
      },
    ),
  } as unknown as AuditService;

  const service = new PropertyLocationService(
    prisma,
    gisService,
    adminCatalog,
    landMeasurement,
    authService,
    auditService,
    new PropertyLifecyclePolicy(new PropertyAccessPolicy()),
  );

  return { service, state };
}

describe('PropertyLocationService (unit)', () => {
  describe('Administrative address validation', () => {
    it('resolves canonical Nepal hierarchy from catalog codes for Punarbas and Dhangadhi', () => {
      const { service } = createHarness();

      const punarbas = service.validateAdministrativeAddressInput({
        provinceCode: '7',
        districtCode: '709',
        localLevelCode: '70907',
        wardNumber: 11,
        toleLocality: '  Tribhuvan Basti ',
        landmark: ' Near Campus ',
        privateStreetNote: ' ',
      });

      expect(punarbas).toEqual({
        provinceCode: '7',
        districtCode: '709',
        localLevelCode: '70907',
        province: 'Sudurpashchim Province',
        district: 'Kanchanpur',
        municipality: 'Punarbas Municipality',
        wardNumber: 11,
        toleLocality: 'Tribhuvan Basti',
        landmark: 'Near Campus',
        privateStreetNote: null,
      });

      const dhangadhi = service.validateAdministrativeAddressInput({
        provinceCode: '7',
        districtCode: '708',
        localLevelCode: '70813',
        wardNumber: 19,
        toleLocality: 'Hasanpur',
      });
      expect(dhangadhi.municipality).toBe('Dhangadhi Sub-Metropolitan City');
    });

    it('rejects mismatched parent-child codes, unknown codes, and invalid ward numbers', () => {
      const { service } = createHarness();

      // District 313 (Chitwan) does not belong to Province 7
      expect(() =>
        service.validateAdministrativeAddressInput({
          provinceCode: '7',
          districtCode: '313',
          localLevelCode: '31304',
          wardNumber: 1,
          toleLocality: 'Pulchowk',
        }),
      ).toThrow(BadRequestException);

      // Local level 70813 (Dhangadhi, Kailali) does not belong to District 709 (Kanchanpur)
      expect(() =>
        service.validateAdministrativeAddressInput({
          provinceCode: '7',
          districtCode: '709',
          localLevelCode: '70813',
          wardNumber: 1,
          toleLocality: 'Main Road',
        }),
      ).toThrow(BadRequestException);

      // Ward 0
      expect(() =>
        service.validateAdministrativeAddressInput({
          provinceCode: '7',
          districtCode: '709',
          localLevelCode: '70907',
          wardNumber: 0,
          toleLocality: 'Ward Zero',
        }),
      ).toThrow(BadRequestException);

      // Ward 12 exceeds Punarbas max 11
      expect(() =>
        service.validateAdministrativeAddressInput({
          provinceCode: '7',
          districtCode: '709',
          localLevelCode: '70907',
          wardNumber: 12,
          toleLocality: 'Out of range',
        }),
      ).toThrow(BadRequestException);

      // Unknown code
      expect(() =>
        service.validateAdministrativeAddressInput({
          provinceCode: '99',
          districtCode: '709',
          localLevelCode: '70907',
          wardNumber: 1,
          toleLocality: 'Invalid',
        }),
      ).toThrow(BadRequestException);
    });
  });

  describe('GPS coordinate validation', () => {
    it('accepts valid Nepal decimal-string coordinates and 26.0..30.6 / 80.0..88.3 boundaries without Number conversion or rounding', () => {
      const { service } = createHarness();

      const minBound = service.validateNepalCoordinatePairInput('26.0', '80.0');
      expect(minBound?.latitude).toBe('26');
      expect(minBound?.longitude).toBe('80');
      expect(minBound?.srid).toBe(4326);

      const maxBound = service.validateNepalCoordinatePairInput('30.6', '88.3');
      expect(maxBound?.latitude).toBe('30.6');
      expect(maxBound?.longitude).toBe('88.3');

      const westernKanchanpur = service.validateNepalCoordinatePairInput(
        '28.8625000',
        '80.0850000',
      );
      expect(westernKanchanpur?.latitude).toBe('28.8625');
      expect(westernKanchanpur?.longitude).toBe('80.085');

      const exactSevenDecimals = service.validateNepalCoordinatePairInput(
        '28.5812345',
        '80.4123456',
      );
      expect(exactSevenDecimals?.latitude).toBe('28.5812345');
      expect(exactSevenDecimals?.longitude).toBe('80.4123456');

      expect(service.validateNepalCoordinatePairInput(null, null)).toBeNull();
    });

    it('rejects out-of-bounds, swapped, non-decimal, NaN/Infinity, excess-precision, and half-paired coordinates without leaking raw numbers', () => {
      const { service } = createHarness();

      const invalidCases: Array<[unknown, unknown]> = [
        ['25.9999999', '84.1234567'], // south of 26.0
        ['30.6000001', '84.1234567'], // north of 30.6
        ['27.7172', '79.9999999'], // west of 80.0
        ['27.7172', '88.3000001'], // east of 88.3
        ['85.3240', '27.7172'], // swapped lat/lng
        ['27.71721234', '85.3240'], // 8 decimal places -> no silent rounding
        ['NaN', '85.3240'],
        ['Infinity', '85.3240'],
        ['27.7172e0', '85.3240'],
        [27.7172, 85.324], // numeric JS Number rejected
        ['27.7172', null], // unpaired latitude
      ];

      for (const [lat, lng] of invalidCases) {
        try {
          service.validateNepalCoordinatePairInput(lat, lng);
          throw new Error('Expected BadRequestException');
        } catch (err) {
          expect(err).toBeInstanceOf(BadRequestException);
          const msg = (err as Error).message;
          expect(msg).not.toContain('25.9999999');
          expect(msg).not.toContain('79.9999999');
          expect(msg).not.toContain('88.3000001');
          expect(msg).not.toContain('27.71721234');
          expect(msg).not.toContain('85.3240');
        }
      }
    });
  });

  describe('Consent, independent admin approval, invalidation, and privacy', () => {
    it('completes owner upsert -> owner consent -> independent internal admin approval while keeping public precision NONE and public coordinates null', async () => {
      const { service, state } = createHarness();

      const created = await service.upsertOwnerLocation(OWNER_ID, PROPERTY_ID, {
        expectedVersion: 1,
        provinceCode: '7',
        districtCode: '709',
        localLevelCode: '70907',
        wardNumber: 6,
        toleLocality: 'Tribhuvan Basti',
        privateStreetNote: 'Behind red gate',
        exactLatitude: '28.5812345',
        exactLongitude: '80.4123456',
      });

      expect(created.version).toBe(2);
      expect(created.hideExactPinPublicly).toBe(true);
      expect(created.publicPrecision).toBe(PublicLocationPrecision.NONE);
      expect(created.publicLatitude).toBeNull();
      expect(created.publicLongitude).toBeNull();
      expect(created.publicRadiusMeters).toBeNull();
      expect(created.exactLatitude).toBe('28.5812345');
      expect(state.lockCalls).toEqual([
        'properties_for_update',
        'property_addresses_for_update',
      ]);

      // Public response before consent+approval has NO exact coordinates or privateStreetNote
      const publicBefore = await service.getPublicLocation(PROPERTY_ID);
      expect(publicBefore?.publicPrecision).toBe(PublicLocationPrecision.NONE);
      expect(publicBefore?.publicLatitude).toBeNull();
      expect(publicBefore?.publicLongitude).toBeNull();
      expect(publicBefore?.publicRadiusMeters).toBeNull();
      expect(publicBefore?.hideExactPinPublicly).toBe(true);
      const beforeJson = JSON.stringify(publicBefore);
      expect(beforeJson).not.toContain('28.5812345');
      expect(beforeJson).not.toContain('80.4123456');
      expect(beforeJson).not.toContain('exactLatitude');
      expect(beforeJson).not.toContain('privateStreetNote');

      // Cannot approve before owner consent
      await expect(
        service.approveExactLocationDisclosure(ADMIN_ID, PROPERTY_ID, {
          expectedVersion: 2,
          expectedExactLatitude: '28.5812345',
          expectedExactLongitude: '80.4123456',
        }),
      ).rejects.toThrow(ConflictException);

      // Owner grants consent
      const consented = await service.grantExactLocationDisclosureConsent(
        OWNER_ID,
        PROPERTY_ID,
        {
          expectedVersion: 2,
          expectedExactLatitude: '28.5812345',
          expectedExactLongitude: '80.4123456',
        },
      );
      expect(consented.version).toBe(3);
      expect(consented.consentGranted).toBe(true);
      expect(consented.adminApproved).toBe(false);
      // Owner consent alone NEVER exposes public pin
      expect(consented.publicPrecision).toBe(PublicLocationPrecision.NONE);
      expect(consented.publicLatitude).toBeNull();
      expect(consented.publicLongitude).toBeNull();
      expect(consented.hideExactPinPublicly).toBe(true);

      // Independent branch admin approves disclosure (internal authorization only)
      const approved = await service.approveExactLocationDisclosure(
        ADMIN_ID,
        PROPERTY_ID,
        {
          expectedVersion: 3,
          expectedExactLatitude: '28.5812345',
          expectedExactLongitude: '80.4123456',
          approvalNote: 'Verified site boundaries',
        },
      );

      expect(approved.version).toBe(4);
      expect(approved.hideExactPinPublicly).toBe(true);
      expect(approved.publicPrecision).toBe(PublicLocationPrecision.NONE);
      expect(approved.publicLatitude).toBeNull();
      expect(approved.publicLongitude).toBeNull();
      expect(approved.publicRadiusMeters).toBeNull();
      expect(approved.isAdministrativeReferencePin).toBe(false);
      expect(approved.exactLocationDisclosureApprovedByUserId).toBe(ADMIN_ID);
      expect(approved.exactLocationDisclosureApprovedAt).not.toBeNull();

      // Owner response reflects consent & internal approval, while public fields stay NONE / null
      const ownerAfter = await service.getOwnerLocation(OWNER_ID, PROPERTY_ID);
      expect(ownerAfter?.consentGranted).toBe(true);
      expect(ownerAfter?.adminApproved).toBe(true);
      expect(ownerAfter?.publicPrecision).toBe(PublicLocationPrecision.NONE);
      expect(ownerAfter?.publicLatitude).toBeNull();
      expect(ownerAfter?.publicLongitude).toBeNull();
      expect(ownerAfter?.hideExactPinPublicly).toBe(true);

      // Serialized public response after BOTH consent & admin approval STILL keeps NONE + null coords + hides exact data
      const publicAfter = await service.getPublicLocation(PROPERTY_ID);
      expect(publicAfter).toEqual({
        propertyId: PROPERTY_ID,
        province: 'Sudurpashchim Province',
        district: 'Kanchanpur',
        municipality: 'Punarbas Municipality',
        wardNumber: 6,
        toleLocality: 'Tribhuvan Basti',
        landmark: null,
        publicPrecision: PublicLocationPrecision.NONE,
        hideExactPinPublicly: true,
        isAdministrativeReferencePin: false,
        publicLatitude: null,
        publicLongitude: null,
        publicRadiusMeters: null,
      });
      const afterJson = JSON.stringify(publicAfter);
      expect(afterJson).not.toContain('28.5812345');
      expect(afterJson).not.toContain('80.4123456');
      expect(afterJson).not.toContain('exactLatitude');
      expect(afterJson).not.toContain('exactLongitude');
      expect(afterJson).not.toContain('privateStreetNote');
      expect(afterJson).not.toContain('exactLocation');
      expect(afterJson).not.toContain('publicLocation');
      expect(afterJson).not.toContain(ADMIN_ID);
      expect(afterJson).not.toContain(OWNER_ID);

      // Audit logs NEVER contain coordinates
      const serializedAudit = JSON.stringify(state.auditLogs);
      expect(serializedAudit).not.toContain('28.5812345');
      expect(serializedAudit).not.toContain('80.4123456');
    });

    it('rejects broker consent impersonation, owner self-approval, wrong-branch approval, and stale coordinates', async () => {
      const { service, state } = createHarness();

      await service.upsertOwnerLocation(OWNER_ID, PROPERTY_ID, {
        expectedVersion: 1,
        provinceCode: '7',
        districtCode: '709',
        localLevelCode: '70907',
        wardNumber: 6,
        toleLocality: 'Tribhuvan Basti',
        exactLatitude: '28.5812345',
        exactLongitude: '80.4123456',
      });

      // Broker in same branch CANNOT impersonate owner consent
      await expect(
        service.grantExactLocationDisclosureConsent(BROKER_ID, PROPERTY_ID, {
          expectedVersion: 2,
          expectedExactLatitude: '28.5812345',
          expectedExactLongitude: '80.4123456',
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(state.securityEvents.at(-1)?.eventType).toBe(
        SecurityEventType.PRIVILEGE_ESCALATION_ATTEMPT,
      );

      // Admin CANNOT approve against stale coordinates
      await service.grantExactLocationDisclosureConsent(OWNER_ID, PROPERTY_ID, {
        expectedVersion: 2,
        expectedExactLatitude: '28.5812345',
        expectedExactLongitude: '80.4123456',
      });
      await expect(
        service.approveExactLocationDisclosure(ADMIN_ID, PROPERTY_ID, {
          expectedVersion: 3,
          expectedExactLatitude: '28.5899999',
          expectedExactLongitude: '80.4123456',
        }),
      ).rejects.toThrow(ConflictException);

      // Broker without property:location:disclose_exact CANNOT approve
      await expect(
        service.approveExactLocationDisclosure(BROKER_ID, PROPERTY_ID, {
          expectedVersion: 3,
          expectedExactLatitude: '28.5812345',
          expectedExactLongitude: '80.4123456',
        }),
      ).rejects.toThrow(ForbiddenException);

      // Owner holding ADMIN permission STILL CANNOT self-approve their own property disclosure
      state.accessByUser.set(OWNER_ID, {
        userId: OWNER_ID,
        userCategory: UserCategory.INTERNAL,
        assignments: [
          {
            assignmentId: 'assign-owner-admin',
            roleCode: 'ADMIN',
            branchId: BRANCH_A_ID,
            branchCode: 'PUNARBAS-HQ',
            branchIsActive: true,
            isGlobal: false,
            expiresAt: null,
            permissionCodes: new Set(['property:location:disclose_exact']),
          },
        ],
      });
      await expect(
        service.approveExactLocationDisclosure(OWNER_ID, PROPERTY_ID, {
          expectedVersion: 3,
          expectedExactLatitude: '28.5812345',
          expectedExactLongitude: '80.4123456',
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(state.securityEvents.at(-1)?.eventType).toBe(
        SecurityEventType.PRIVILEGE_ESCALATION_ATTEMPT,
      );

      // Wrong-branch admin CANNOT approve
      state.accessByUser.set(ADMIN_ID, {
        userId: ADMIN_ID,
        userCategory: UserCategory.INTERNAL,
        assignments: [
          {
            assignmentId: 'assign-admin-b',
            roleCode: 'ADMIN',
            branchId: BRANCH_B_ID,
            branchCode: 'DHANGADHI-BR',
            branchIsActive: true,
            isGlobal: false,
            expiresAt: null,
            permissionCodes: new Set(['property:location:disclose_exact']),
          },
        ],
      });
      await expect(
        service.approveExactLocationDisclosure(ADMIN_ID, PROPERTY_ID, {
          expectedVersion: 3,
          expectedExactLatitude: '28.5812345',
          expectedExactLongitude: '80.4123456',
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('invalidates prior consent and approval when coordinates change, preserves approval on no-op update, and rolls back cleanly on failure', async () => {
      const { service, state } = createHarness();

      await service.upsertOwnerLocation(OWNER_ID, PROPERTY_ID, {
        expectedVersion: 1,
        provinceCode: '7',
        districtCode: '709',
        localLevelCode: '70907',
        wardNumber: 6,
        toleLocality: 'Tribhuvan Basti',
        exactLatitude: '28.5812345',
        exactLongitude: '80.4123456',
      });
      await service.grantExactLocationDisclosureConsent(OWNER_ID, PROPERTY_ID, {
        expectedVersion: 2,
        expectedExactLatitude: '28.5812345',
        expectedExactLongitude: '80.4123456',
      });
      await service.approveExactLocationDisclosure(ADMIN_ID, PROPERTY_ID, {
        expectedVersion: 3,
        expectedExactLatitude: '28.5812345',
        expectedExactLongitude: '80.4123456',
      });

      // No-op coordinate update (e.g., landmark updated, trailing zero formatting) preserves valid internal authorization
      const noOpResult = await service.upsertOwnerLocation(
        OWNER_ID,
        PROPERTY_ID,
        {
          expectedVersion: 4,
          provinceCode: '7',
          districtCode: '709',
          localLevelCode: '70907',
          wardNumber: 6,
          toleLocality: 'Tribhuvan Basti',
          landmark: 'Updated landmark only',
          exactLatitude: '28.58123450'.slice(0, 10),
          exactLongitude: '80.4123456',
        },
      );
      expect(noOpResult.version).toBe(5);
      expect(noOpResult.consentGranted).toBe(true);
      expect(noOpResult.adminApproved).toBe(true);
      expect(noOpResult.publicPrecision).toBe(PublicLocationPrecision.NONE);
      expect(noOpResult.publicLatitude).toBeNull();
      expect(noOpResult.publicLongitude).toBeNull();
      expect(noOpResult.hideExactPinPublicly).toBe(true);

      // Failed audit transaction rolls back without partial state mutation
      state.failOnAudit = true;
      await expect(
        service.upsertOwnerLocation(OWNER_ID, PROPERTY_ID, {
          expectedVersion: 5,
          provinceCode: '7',
          districtCode: '709',
          localLevelCode: '70907',
          wardNumber: 6,
          toleLocality: 'Tribhuvan Basti',
          exactLatitude: '28.5900001',
          exactLongitude: '80.4200001',
        }),
      ).rejects.toThrow('Simulated audit failure');
      state.failOnAudit = false;
      expect(state.property?.version).toBe(5);
      expect(state.address?.exactLatitude?.toString()).toBe('28.5812345');
      expect(state.address?.exactLocationDisclosureApprovedAt).not.toBeNull();

      // Real coordinate change clears consent & approval and resets publicPrecision to NONE
      const changed = await service.upsertOwnerLocation(OWNER_ID, PROPERTY_ID, {
        expectedVersion: 5,
        provinceCode: '7',
        districtCode: '709',
        localLevelCode: '70907',
        wardNumber: 6,
        toleLocality: 'Tribhuvan Basti',
        exactLatitude: '28.5900001',
        exactLongitude: '80.4200001',
      });
      expect(changed.version).toBe(6);
      expect(changed.consentGranted).toBe(false);
      expect(changed.consentAt).toBeNull();
      expect(changed.adminApproved).toBe(false);
      expect(changed.approvedAt).toBeNull();
      expect(changed.publicPrecision).toBe(PublicLocationPrecision.NONE);
      expect(changed.publicLatitude).toBeNull();
      expect(changed.publicLongitude).toBeNull();
      expect(changed.hideExactPinPublicly).toBe(true);

      const actionNames = state.auditLogs.map((l) => l.action);
      expect(actionNames).toContain('PROPERTY_EXACT_LOCATION_CHANGED');
      expect(actionNames).toContain(
        'PROPERTY_EXACT_LOCATION_CONSENT_INVALIDATED',
      );
      expect(actionNames).toContain(
        'PROPERTY_EXACT_LOCATION_APPROVAL_INVALIDATED',
      );
      expect(JSON.stringify(state.auditLogs)).not.toContain('28.5900001');
    });

    it('enforces read privacy boundaries, active deal locks, and omits admin IDs from owner responses', async () => {
      const { service, state } = createHarness();

      await service.upsertInternalAssistedLocation(ADMIN_ID, PROPERTY_ID, {
        expectedVersion: 1,
        provinceCode: '7',
        districtCode: '709',
        localLevelCode: '70907',
        wardNumber: 6,
        toleLocality: 'Tribhuvan Basti',
        privateStreetNote: 'Confidential lane',
        exactLatitude: '28.5812345',
        exactLongitude: '80.4123456',
      });

      // Unrelated customer cannot read owner or internal location (403 direct / 404 when IDOR-shielded)
      await expect(
        service.getOwnerLocation(OTHER_CUSTOMER_ID, PROPERTY_ID),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.getOwnerLocation(OTHER_CUSTOMER_ID, PROPERTY_ID, {
          notFoundOnNonOwner: true,
        }),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.getInternalLocation(OTHER_CUSTOMER_ID, PROPERTY_ID),
      ).rejects.toThrow(ForbiddenException);

      // Internal GET with property:read:internal returns NULL exact coordinates before consent + approval
      const internalWithoutConsent = await service.getInternalLocation(
        ADMIN_ID,
        PROPERTY_ID,
      );
      expect(internalWithoutConsent?.hasExactCoordinates).toBe(true);
      expect(internalWithoutConsent?.exactLatitude).toBeNull();
      expect(internalWithoutConsent?.exactLongitude).toBeNull();

      // Internal GET STILL returns NULL exact coordinates after consent alone (no admin approval yet)
      await service.grantExactLocationDisclosureConsent(OWNER_ID, PROPERTY_ID, {
        expectedVersion: 2,
        expectedExactLatitude: '28.5812345',
        expectedExactLongitude: '80.4123456',
      });
      const internalConsentOnly = await service.getInternalLocation(
        ADMIN_ID,
        PROPERTY_ID,
      );
      expect(internalConsentOnly?.hasExactCoordinates).toBe(true);
      expect(internalConsentOnly?.exactLatitude).toBeNull();
      expect(internalConsentOnly?.exactLongitude).toBeNull();

      // Admin approves -> internal GET now authorizes internal exact GPS while public remains NONE / null
      await service.approveExactLocationDisclosure(ADMIN_ID, PROPERTY_ID, {
        expectedVersion: 3,
        expectedExactLatitude: '28.5812345',
        expectedExactLongitude: '80.4123456',
      });
      const internalApproved = await service.getInternalLocation(
        ADMIN_ID,
        PROPERTY_ID,
      );
      expect(internalApproved?.exactLatitude).toBe('28.5812345');
      expect(internalApproved?.exactLongitude).toBe('80.4123456');

      // Admin revoke returns InternalPropertyLocationResponseDto and hides exact GPS again
      const adminRevoked = await service.revokeExactLocationDisclosureAsAdmin(
        ADMIN_ID,
        PROPERTY_ID,
        {
          expectedVersion: 4,
          reason: 'Admin revoked internal disclosure',
        },
      );
      expect(adminRevoked.branchId).toBe(BRANCH_A_ID);
      expect(adminRevoked.exactLocationDisclosureConsentAt).toBeNull();
      expect(adminRevoked.exactLocationDisclosureApprovedAt).toBeNull();
      expect(adminRevoked.exactLatitude).toBeNull();
      expect(adminRevoked.exactLongitude).toBeNull();
      expect(adminRevoked.publicPrecision).toBe(PublicLocationPrecision.NONE);
      expect(adminRevoked.hideExactPinPublicly).toBe(true);

      // Owner response does NOT leak internal admin IDs or raw geometry
      const ownerView = await service.getOwnerLocation(OWNER_ID, PROPERTY_ID);
      expect(ownerView).not.toHaveProperty(
        'exactLocationDisclosureApprovedByUserId',
      );
      expect(ownerView).not.toHaveProperty('exactLocation');
      expect(ownerView).not.toHaveProperty('publicLocation');

      // Mapper safety guard: even if inconsistent DB data has EXACT_OPTED_IN / hideExactPinPublicly=false, public DTO ALWAYS stays NONE + null coords
      const forcedPublic = PropertyLocationMapper.toPublicLocationResponse(
        {
          id: PROPERTY_ID,
          hideExactPinPublicly: false,
          deletedAt: null,
        },
        {
          ...state.address!,
          publicPrecision: PublicLocationPrecision.EXACT_OPTED_IN,
          publicLatitude: createDecimalLike('28.5812345'),
          publicLongitude: createDecimalLike('80.4123456'),
          publicRadiusMeters: 0,
        },
      );
      expect(forcedPublic.publicPrecision).toBe(PublicLocationPrecision.NONE);
      expect(forcedPublic.publicLatitude).toBeNull();
      expect(forcedPublic.publicLongitude).toBeNull();
      expect(forcedPublic.publicRadiusMeters).toBeNull();
      expect(forcedPublic.hideExactPinPublicly).toBe(true);
      expect(JSON.stringify(forcedPublic)).not.toContain('28.5812345');

      // Blocked while IN_NEGOTIATION
      state.property = {
        ...state.property!,
        transactionStatus: TransactionStatus.IN_NEGOTIATION,
      };
      await expect(
        service.upsertOwnerLocation(OWNER_ID, PROPERTY_ID, {
          expectedVersion: 5,
          provinceCode: '7',
          districtCode: '709',
          localLevelCode: '70907',
          wardNumber: 6,
          toleLocality: 'Changed during deal',
        }),
      ).rejects.toThrow(ConflictException);

      // Soft-deleted or missing property throws NotFoundException
      state.property = { ...state.property, deletedAt: new Date() };
      await expect(
        service.getOwnerLocation(OWNER_ID, PROPERTY_ID),
      ).rejects.toThrow(NotFoundException);
    });

    it('enforces active target branch validation for both branch-scoped admin and global SUPER_ADMIN, and clears disclosure on revocation', async () => {
      // 1) Inactive target branch blocks both branch-scoped ADMIN and global SUPER_ADMIN
      const inactiveHarness = createHarness({
        property: {
          id: PROPERTY_ID,
          ownerUserId: OWNER_ID,
          branchId: INACTIVE_BRANCH_ID,
          transactionStatus: TransactionStatus.NONE,
          hideExactPinPublicly: true,
          version: 1,
          deletedAt: null,
        },
      });
      await inactiveHarness.service.upsertOwnerLocation(OWNER_ID, PROPERTY_ID, {
        expectedVersion: 1,
        provinceCode: '7',
        districtCode: '709',
        localLevelCode: '70907',
        wardNumber: 6,
        toleLocality: 'Tribhuvan Basti',
        exactLatitude: '28.5812345',
        exactLongitude: '80.4123456',
      });
      await inactiveHarness.service.grantExactLocationDisclosureConsent(
        OWNER_ID,
        PROPERTY_ID,
        {
          expectedVersion: 2,
          expectedExactLatitude: '28.5812345',
          expectedExactLongitude: '80.4123456',
        },
      );

      // Global SUPER_ADMIN cannot approve against an inactive branch
      await expect(
        inactiveHarness.service.approveExactLocationDisclosure(
          SUPER_ADMIN_ID,
          PROPERTY_ID,
          {
            expectedVersion: 3,
            expectedExactLatitude: '28.5812345',
            expectedExactLongitude: '80.4123456',
          },
        ),
      ).rejects.toThrow(ForbiddenException);

      // Even if a branch-scoped admin assignment pointed at that inactive branch, it is blocked
      inactiveHarness.state.accessByUser.set(ADMIN_ID, {
        userId: ADMIN_ID,
        userCategory: UserCategory.INTERNAL,
        assignments: [
          {
            assignmentId: 'assign-admin-inactive',
            roleCode: 'ADMIN',
            branchId: INACTIVE_BRANCH_ID,
            branchCode: 'INACTIVE-BR',
            branchIsActive: true,
            isGlobal: false,
            expiresAt: null,
            permissionCodes: new Set(['property:location:disclose_exact']),
          },
        ],
      });
      await expect(
        inactiveHarness.service.approveExactLocationDisclosure(
          ADMIN_ID,
          PROPERTY_ID,
          {
            expectedVersion: 3,
            expectedExactLatitude: '28.5812345',
            expectedExactLongitude: '80.4123456',
          },
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(
        inactiveHarness.state.address?.exactLocationDisclosureApprovedAt,
      ).toBeNull();

      // 2) Missing target branch blocks global SUPER_ADMIN with NotFoundException
      inactiveHarness.state.property = {
        ...inactiveHarness.state.property!,
        branchId: MISSING_BRANCH_ID,
      };
      await expect(
        inactiveHarness.service.approveExactLocationDisclosure(
          SUPER_ADMIN_ID,
          PROPERTY_ID,
          {
            expectedVersion: 3,
            expectedExactLatitude: '28.5812345',
            expectedExactLongitude: '80.4123456',
          },
        ),
      ).rejects.toThrow(NotFoundException);

      // 3) Active target branch succeeds for global SUPER_ADMIN and revocation clears disclosure cleanly
      const activeHarness = createHarness();
      await activeHarness.service.upsertOwnerLocation(OWNER_ID, PROPERTY_ID, {
        expectedVersion: 1,
        provinceCode: '7',
        districtCode: '709',
        localLevelCode: '70907',
        wardNumber: 6,
        toleLocality: 'Tribhuvan Basti',
        exactLatitude: '28.5812345',
        exactLongitude: '80.4123456',
      });
      await activeHarness.service.grantExactLocationDisclosureConsent(
        OWNER_ID,
        PROPERTY_ID,
        {
          expectedVersion: 2,
          expectedExactLatitude: '28.5812345',
          expectedExactLongitude: '80.4123456',
        },
      );
      const superApproved =
        await activeHarness.service.approveExactLocationDisclosure(
          SUPER_ADMIN_ID,
          PROPERTY_ID,
          {
            expectedVersion: 3,
            expectedExactLatitude: '28.5812345',
            expectedExactLongitude: '80.4123456',
          },
        );
      expect(superApproved.exactLocationDisclosureApprovedByUserId).toBe(
        SUPER_ADMIN_ID,
      );
      expect(superApproved.publicPrecision).toBe(PublicLocationPrecision.NONE);
      expect(superApproved.hideExactPinPublicly).toBe(true);

      const revoked = await activeHarness.service.revokeExactLocationDisclosure(
        OWNER_ID,
        PROPERTY_ID,
        {
          expectedVersion: 4,
          reason: 'Owner withdrew consent',
        },
      );
      expect(revoked.version).toBe(5);
      expect(revoked.consentGranted).toBe(false);
      expect(revoked.consentAt).toBeNull();
      expect(revoked.adminApproved).toBe(false);
      expect(revoked.approvedAt).toBeNull();
      expect(revoked.publicPrecision).toBe(PublicLocationPrecision.NONE);
      expect(revoked.hideExactPinPublicly).toBe(true);
      expect(activeHarness.state.auditLogs.map((a) => a.action)).toContain(
        'PROPERTY_EXACT_LOCATION_APPROVAL_INVALIDATED',
      );
    });
  });
});
