import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { PropertyCategory } from '../src/generated/prisma/enums.js';
import {
  AMENITY_SEEDS,
  PROPERTY_TYPE_SEEDS,
  ROLE_PERMISSION_MATRIX,
  SYSTEM_PERMISSIONS,
  runSeed,
} from './seed.js';

describe('Phase 3 Stage 3.1 Seed Definitions & Idempotency (unit)', () => {
  it('defines 7 Phase 2 permissions plus 26 Phase 3 permissions (33 unique codes total)', () => {
    expect(SYSTEM_PERMISSIONS).toHaveLength(33);
    const codes = new Set(SYSTEM_PERMISSIONS.map((p) => p.code));
    expect(codes.size).toBe(33);
  });

  it('enforces STAFF vs ADMIN/SUPER_ADMIN approval separation of duties in RBAC matrix', () => {
    const staffPerms = new Set(ROLE_PERMISSION_MATRIX.STAFF);
    const brokerPerms = new Set(ROLE_PERMISSION_MATRIX.BROKER);
    const adminPerms = new Set(ROLE_PERMISSION_MATRIX.ADMIN);
    const superAdminPerms = new Set(ROLE_PERMISSION_MATRIX.SUPER_ADMIN);

    const adminOnlyPropertyPerms = [
      'property:approve',
      'property:reject',
      'property:publish',
      'property:feature',
      'property:withdraw:any',
      'property:restore',
      'property:transaction:manage',
      'property:transaction:close',
      'property:location:disclose_exact',
      'property:legal_hold:manage',
      'property:document:read_raw_evidence',
    ];

    for (const perm of adminOnlyPropertyPerms) {
      expect(staffPerms.has(perm)).toBe(false);
      expect(brokerPerms.has(perm)).toBe(false);
      expect(adminPerms.has(perm)).toBe(true);
      expect(superAdminPerms.has(perm)).toBe(true);
    }

    expect(staffPerms.has('property:review:request_changes')).toBe(true);
    expect(staffPerms.has('property:document:verify')).toBe(true);
    expect(staffPerms.has('property:media:moderate')).toBe(true);
    expect(brokerPerms.has('property:document:verify')).toBe(false);
    expect(brokerPerms.has('property:media:moderate')).toBe(false);
  });

  it('covers all PropertyCategory values and all 4 measurement requirement flag pairs', () => {
    const codes = new Set(PROPERTY_TYPE_SEEDS.map((t) => t.code));
    expect(codes.size).toBe(PROPERTY_TYPE_SEEDS.length);

    const categories = new Set(PROPERTY_TYPE_SEEDS.map((t) => t.category));
    expect(categories).toEqual(new Set(Object.values(PropertyCategory)));

    const flagPairs = new Set(
      PROPERTY_TYPE_SEEDS.map(
        (t) => `${t.requiresLandMeasurement}:${t.requiresBuiltUpMeasurement}`,
      ),
    );
    expect(flagPairs).toEqual(
      new Set(['true:false', 'true:true', 'false:true', 'false:false']),
    );
  });

  it('defines unique bilingual Amenity seeds', () => {
    const codes = new Set(AMENITY_SEEDS.map((a) => a.code));
    expect(codes.size).toBe(AMENITY_SEEDS.length);
    for (const amenity of AMENITY_SEEDS) {
      expect(amenity.nameEn.trim().length).toBeGreaterThan(0);
      expect(amenity.nameNe.trim().length).toBeGreaterThan(0);
    }
  });

  it('runSeed upserts all catalogs idempotently without mutating locked PropertyType fields on update', async () => {
    interface UpsertArg {
      create: { code: string };
      update: Record<string, unknown>;
    }

    let seq = 0;
    const propertyTypeUpsert = vi.fn(({ create }: UpsertArg) =>
      Promise.resolve({
        id: `pt-${++seq}`,
        code: create.code,
      }),
    );

    const mockPrisma = {
      branch: {
        upsert: vi.fn(({ create }: UpsertArg) =>
          Promise.resolve({
            id: 'branch-hq',
            code: create.code,
          }),
        ),
      },
      role: {
        upsert: vi.fn(({ create }: UpsertArg) =>
          Promise.resolve({
            id: `role-${create.code}`,
            code: create.code,
          }),
        ),
      },
      permission: {
        upsert: vi.fn(({ create }: UpsertArg) =>
          Promise.resolve({
            id: `perm-${create.code}`,
            code: create.code,
          }),
        ),
      },
      rolePermission: {
        upsert: vi.fn(() => Promise.resolve({})),
      },
      propertyType: {
        upsert: propertyTypeUpsert,
      },
      amenity: {
        upsert: vi.fn(({ create }: UpsertArg) =>
          Promise.resolve({
            id: `amen-${create.code}`,
            code: create.code,
          }),
        ),
      },
      deletionCircuitBreaker: {
        upsert: vi.fn(() => Promise.resolve({ id: 1, isTripped: false })),
      },
    } as unknown as PrismaClient;

    await runSeed(mockPrisma);

    expect(propertyTypeUpsert).toHaveBeenCalledTimes(
      PROPERTY_TYPE_SEEDS.length,
    );
    for (const call of propertyTypeUpsert.mock.calls) {
      const arg = call[0];
      expect(arg.update).not.toHaveProperty('requiresLandMeasurement');
      expect(arg.update).not.toHaveProperty('requiresBuiltUpMeasurement');
      expect(arg.update).not.toHaveProperty('category');
      expect(arg.update).not.toHaveProperty('code');
    }
  });
});
