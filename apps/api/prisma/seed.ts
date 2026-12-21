import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaPg } from '@prisma/adapter-pg';
import argon2 from 'argon2';
import { config as loadEnv } from 'dotenv';
import pg from 'pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { PropertyCategory } from '../src/generated/prisma/enums.js';

loadEnv({ path: path.resolve(process.cwd(), '.env') });
loadEnv({ path: path.resolve(process.cwd(), '../../.env') });

const SYSTEM_ROLES = [
  {
    code: 'BROKER',
    name: 'Broker',
    description:
      'Company-assigned real estate broker handling verified listings, site visits, and negotiations.',
  },
  {
    code: 'STAFF',
    name: 'Staff',
    description:
      'Internal operations staff handling customer support and listing moderation.',
  },
  {
    code: 'ADMIN',
    name: 'Administrator',
    description:
      'Operational administrator managing users, staff, brokers, and branches.',
  },
  {
    code: 'SUPER_ADMIN',
    name: 'Super Administrator',
    description:
      'Highest platform authority with governance over admins, RBAC, and security audit logs.',
  },
] as const;

const PHASE2_PERMISSIONS = [
  {
    code: 'users:read',
    resource: 'users',
    action: 'read',
    description: 'List and view user accounts and profiles.',
  },
  {
    code: 'users:manage_status',
    resource: 'users',
    action: 'manage_status',
    description: 'Activate, suspend, or deactivate user accounts.',
  },
  {
    code: 'roles:assign',
    resource: 'roles',
    action: 'assign',
    description: 'Assign internal roles to users.',
  },
  {
    code: 'roles:revoke',
    resource: 'roles',
    action: 'revoke',
    description: 'Revoke internal roles from users.',
  },
  {
    code: 'branches:read',
    resource: 'branches',
    action: 'read',
    description: 'View company branches.',
  },
  {
    code: 'audit:read',
    resource: 'audit',
    action: 'read',
    description: 'View immutable administrative audit logs.',
  },
  {
    code: 'security_events:read',
    resource: 'security_events',
    action: 'read',
    description: 'View security event telemetry.',
  },
] as const;

const PHASE3_STAFF_PERMISSIONS = [
  {
    code: 'property:create:on_behalf',
    resource: 'property',
    action: 'create:on_behalf',
    description:
      'Create property drafts on behalf of verified property owners.',
  },
  {
    code: 'property:submit:on_behalf',
    resource: 'property',
    action: 'submit:on_behalf',
    description:
      'Submit property drafts on behalf of owners with verified authorization.',
  },
  {
    code: 'property:read:internal',
    resource: 'property',
    action: 'read:internal',
    description:
      'View internal property listings and non-public review states.',
  },
  {
    code: 'property:delete',
    resource: 'property',
    action: 'delete',
    description:
      'Soft-delete eligible property listings within allowed states.',
  },
  {
    code: 'property:review:start',
    resource: 'property',
    action: 'review:start',
    description: 'Claim submitted property listings into under-review.',
  },
  {
    code: 'property:review:assign',
    resource: 'property',
    action: 'review:assign',
    description: 'Assign internal reviewers to open property review cycles.',
  },
  {
    code: 'property:review:notes',
    resource: 'property',
    action: 'review:notes',
    description: 'Record internal review notes and recommendations.',
  },
  {
    code: 'property:review:request_changes',
    resource: 'property',
    action: 'review:request_changes',
    description:
      'Request changes on open reviews and return properties to DRAFT.',
  },
  {
    code: 'property:media:moderate',
    resource: 'property',
    action: 'media:moderate',
    description: 'Approve or reject processed property media items.',
  },
  {
    code: 'property:document:read',
    resource: 'property',
    action: 'document:read',
    description: 'View private property ownership and authorization metadata.',
  },
  {
    code: 'property:document:download',
    resource: 'property',
    action: 'document:download',
    description:
      'Generate audited short-lived signed access URLs for private documents.',
  },
  {
    code: 'property:document:verify',
    resource: 'property',
    action: 'document:verify',
    description:
      'Verify or reject submitted ownership and authorization documents.',
  },
  {
    code: 'property:assign_broker',
    resource: 'property',
    action: 'assign_broker',
    description:
      'Assign and unassign internal brokers on listings and inquiries.',
  },
  {
    code: 'inquiry:read:internal',
    resource: 'inquiry',
    action: 'read:internal',
    description:
      'View customer property inquiries within authorized branch scope.',
  },
  {
    code: 'inquiry:manage',
    resource: 'inquiry',
    action: 'manage',
    description: 'Update and close customer property inquiries.',
  },
] as const;

const PHASE3_ADMIN_PERMISSIONS = [
  {
    code: 'property:approve',
    resource: 'property',
    action: 'approve',
    description: 'Formally approve under-review property listings.',
  },
  {
    code: 'property:reject',
    resource: 'property',
    action: 'reject',
    description: 'Formally reject under-review property listings.',
  },
  {
    code: 'property:publish',
    resource: 'property',
    action: 'publish',
    description:
      'Publish approved property listings to the public marketplace.',
  },
  {
    code: 'property:feature',
    resource: 'property',
    action: 'feature',
    description: 'Promote or unfeature eligible published property listings.',
  },
  {
    code: 'property:withdraw:any',
    resource: 'property',
    action: 'withdraw:any',
    description: 'Withdraw or unpublish eligible listings within branch scope.',
  },
  {
    code: 'property:restore',
    resource: 'property',
    action: 'restore',
    description:
      'Restore soft-deleted non-deal property listings back to DRAFT.',
  },
  {
    code: 'property:transaction:manage',
    resource: 'property',
    action: 'transaction:manage',
    description: 'Transition active negotiation and offer transaction states.',
  },
  {
    code: 'property:transaction:close',
    resource: 'property',
    action: 'transaction:close',
    description: 'Close completed property deals as SOLD or LEASED.',
  },
  {
    code: 'property:location:disclose_exact',
    resource: 'property',
    action: 'location:disclose_exact',
    description:
      'Approve public exact-pin disclosure when verified owner consent exists.',
  },
  {
    code: 'property:legal_hold:manage',
    resource: 'property',
    action: 'legal_hold:manage',
    description:
      'Apply, release, retry, or cancel legal holds and inspect deletion/reconciliation admin state within branch scope.',
  },
  {
    code: 'property:document:read_raw_evidence',
    resource: 'property',
    action: 'document:read_raw_evidence',
    description:
      'Download original un-sanitized evidence documents from private evidence vault with mandatory audit logging.',
  },
] as const;

export const SYSTEM_PERMISSIONS = [
  ...PHASE2_PERMISSIONS,
  ...PHASE3_STAFF_PERMISSIONS,
  ...PHASE3_ADMIN_PERMISSIONS,
] as const;

export const ROLE_PERMISSION_MATRIX: Record<string, readonly string[]> = {
  BROKER: [
    'branches:read',
    'property:create:on_behalf',
    'property:submit:on_behalf',
    'property:read:internal',
    'property:document:read',
    'property:document:download',
    'inquiry:read:internal',
  ],
  STAFF: [
    'users:read',
    'branches:read',
    ...PHASE3_STAFF_PERMISSIONS.map((p) => p.code),
  ],
  ADMIN: [
    'users:read',
    'users:manage_status',
    'roles:assign',
    'roles:revoke',
    'branches:read',
    'audit:read',
    'security_events:read',
    ...PHASE3_STAFF_PERMISSIONS.map((p) => p.code),
    ...PHASE3_ADMIN_PERMISSIONS.map((p) => p.code),
  ],
  SUPER_ADMIN: SYSTEM_PERMISSIONS.map((p) => p.code),
};

export const PROPERTY_TYPE_SEEDS = [
  {
    code: 'RESIDENTIAL_LAND',
    nameEn: 'Residential Land',
    nameNe: 'आवासीय जग्गा',
    category: PropertyCategory.LAND,
    requiresLandMeasurement: true,
    requiresBuiltUpMeasurement: false,
    sortOrder: 10,
  },
  {
    code: 'AGRICULTURAL_LAND',
    nameEn: 'Agricultural Land',
    nameNe: 'कृषि जग्गा',
    category: PropertyCategory.LAND,
    requiresLandMeasurement: true,
    requiresBuiltUpMeasurement: false,
    sortOrder: 20,
  },
  {
    code: 'COMMERCIAL_PLOT',
    nameEn: 'Commercial Plot',
    nameNe: 'व्यावसायिक घडेरी',
    category: PropertyCategory.LAND,
    requiresLandMeasurement: true,
    requiresBuiltUpMeasurement: false,
    sortOrder: 30,
  },
  {
    code: 'BUNGALOW_HOUSE',
    nameEn: 'Bungalow / Standalone House',
    nameNe: 'बंगला / एकल घर',
    category: PropertyCategory.RESIDENTIAL_HOUSE,
    requiresLandMeasurement: true,
    requiresBuiltUpMeasurement: true,
    sortOrder: 40,
  },
  {
    code: 'SEMI_DETACHED_HOUSE',
    nameEn: 'Semi-Detached House',
    nameNe: 'अर्ध-संलग्न घर',
    category: PropertyCategory.RESIDENTIAL_HOUSE,
    requiresLandMeasurement: true,
    requiresBuiltUpMeasurement: true,
    sortOrder: 50,
  },
  {
    code: 'COMMERCIAL_BUILDING',
    nameEn: 'Commercial Building',
    nameNe: 'व्यावसायिक भवन',
    category: PropertyCategory.COMMERCIAL_BUILDING,
    requiresLandMeasurement: true,
    requiresBuiltUpMeasurement: true,
    sortOrder: 60,
  },
  {
    code: 'MIXED_USE_BUILDING',
    nameEn: 'Mixed-Use Building',
    nameNe: 'मिश्रित प्रयोग भवन',
    category: PropertyCategory.MIXED_USE,
    requiresLandMeasurement: true,
    requiresBuiltUpMeasurement: true,
    sortOrder: 70,
  },
  {
    code: 'STUDIO_APARTMENT',
    nameEn: 'Studio Apartment',
    nameNe: 'स्टुडियो अपार्टमेन्ट',
    category: PropertyCategory.APARTMENT_FLAT,
    requiresLandMeasurement: false,
    requiresBuiltUpMeasurement: true,
    sortOrder: 80,
  },
  {
    code: 'RESIDENTIAL_FLAT',
    nameEn: 'Residential Flat / Apartment',
    nameNe: 'आवासीय फ्ल्याट / अपार्टमेन्ट',
    category: PropertyCategory.APARTMENT_FLAT,
    requiresLandMeasurement: false,
    requiresBuiltUpMeasurement: true,
    sortOrder: 90,
  },
  {
    code: 'COMMERCIAL_OFFICE_SPACE',
    nameEn: 'Commercial Office / Retail Unit',
    nameNe: 'व्यावसायिक कार्यालय / पसल कबल',
    category: PropertyCategory.COMMERCIAL_BUILDING,
    requiresLandMeasurement: false,
    requiresBuiltUpMeasurement: true,
    sortOrder: 100,
  },
  {
    code: 'OTHER_PROPERTY',
    nameEn: 'Other Property',
    nameNe: 'अन्य सम्पत्ति',
    category: PropertyCategory.OTHER,
    requiresLandMeasurement: false,
    requiresBuiltUpMeasurement: false,
    sortOrder: 110,
  },
] as const;

export const AMENITY_SEEDS = [
  {
    code: 'ELECTRICITY_SUPPLY',
    nameEn: 'Electricity Supply',
    nameNe: 'बिजुली आपूर्ति',
    category: 'UTILITIES',
    iconName: 'zap',
    sortOrder: 10,
  },
  {
    code: 'DRINKING_WATER',
    nameEn: 'Drinking Water Supply',
    nameNe: 'खानेपानी सुविधा',
    category: 'UTILITIES',
    iconName: 'droplet',
    sortOrder: 20,
  },
  {
    code: 'BORING_WELL',
    nameEn: 'Boring / Well Water',
    nameNe: 'बोरिङ / इनार पानी',
    category: 'UTILITIES',
    iconName: 'waves',
    sortOrder: 30,
  },
  {
    code: 'DRAINAGE_SEWERAGE',
    nameEn: 'Drainage & Sewerage',
    nameNe: 'ढल निकास',
    category: 'UTILITIES',
    iconName: 'git-merge',
    sortOrder: 40,
  },
  {
    code: 'SOLAR_WATER_HEATER',
    nameEn: 'Solar Water Heater',
    nameNe: 'सोलार तातो पानी',
    category: 'UTILITIES',
    iconName: 'sun',
    sortOrder: 50,
  },
  {
    code: 'FIBER_INTERNET',
    nameEn: 'Fiber Internet Ready',
    nameNe: 'फाइबर इन्टरनेट सुविधा',
    category: 'UTILITIES',
    iconName: 'wifi',
    sortOrder: 60,
  },
  {
    code: 'PITCHED_ROAD_ACCESS',
    nameEn: 'Pitched Road Access',
    nameNe: 'पिच बाटोको पहुँच',
    category: 'ACCESS',
    iconName: 'route',
    sortOrder: 70,
  },
  {
    code: 'GRAVEL_ROAD_ACCESS',
    nameEn: 'Gravel Road Access',
    nameNe: 'ग्राभेल बाटोको पहुँच',
    category: 'ACCESS',
    iconName: 'milestone',
    sortOrder: 80,
  },
  {
    code: 'CAR_PARKING',
    nameEn: 'Car Parking',
    nameNe: 'कार पार्किङ',
    category: 'PARKING',
    iconName: 'car',
    sortOrder: 90,
  },
  {
    code: 'BIKE_PARKING',
    nameEn: 'Motorcycle Parking',
    nameNe: 'मोटरसाइकल पार्किङ',
    category: 'PARKING',
    iconName: 'bike',
    sortOrder: 100,
  },
  {
    code: 'BOUNDARY_WALL',
    nameEn: 'Compound / Boundary Wall',
    nameNe: 'पर्खाल / कम्पाउन्ड वाल',
    category: 'SECURITY',
    iconName: 'shield',
    sortOrder: 110,
  },
  {
    code: 'SECURITY_GUARD_CCTV',
    nameEn: '24/7 Security / CCTV',
    nameNe: '२४ घण्टा सुरक्षा / सीसीटीभी',
    category: 'SECURITY',
    iconName: 'camera',
    sortOrder: 120,
  },
  {
    code: 'GARDEN_LAWN',
    nameEn: 'Garden / Open Lawn',
    nameNe: 'बगैंचा / खुला चौर',
    category: 'OUTDOOR',
    iconName: 'trees',
    sortOrder: 130,
  },
  {
    code: 'EARTHQUAKE_RESISTANT',
    nameEn: 'Earthquake-Resistant Structure',
    nameNe: 'भूकम्प प्रतिरोधी संरचना',
    category: 'STRUCTURE',
    iconName: 'building-2',
    sortOrder: 140,
  },
] as const;

export async function runSeed(prisma: PrismaClient): Promise<void> {
  // 1. Seed initial headquarters branch (Punarbas Municipality, Ward 6, Kanchanpur)
  await prisma.branch.upsert({
    where: { code: 'PUNARBAS-HQ' },
    update: {
      name: 'Punarbas Headquarters',
      nameNepali: 'पुनर्वास मुख्यालय',
      province: 'Sudurpashchim Province',
      district: 'Kanchanpur',
      municipality: 'Punarbas Municipality',
      wardNumber: 6,
      addressLine: 'Punarbas Municipality, Ward 6, Kanchanpur',
      isHeadquarters: true,
      isActive: true,
    },
    create: {
      code: 'PUNARBAS-HQ',
      name: 'Punarbas Headquarters',
      nameNepali: 'पुनर्वास मुख्यालय',
      province: 'Sudurpashchim Province',
      district: 'Kanchanpur',
      municipality: 'Punarbas Municipality',
      wardNumber: 6,
      addressLine: 'Punarbas Municipality, Ward 6, Kanchanpur',
      isHeadquarters: true,
      isActive: true,
    },
  });

  // 2. Seed roles
  const roleMap = new Map<string, string>();
  for (const roleDef of SYSTEM_ROLES) {
    const role = await prisma.role.upsert({
      where: { code: roleDef.code },
      update: {
        name: roleDef.name,
        description: roleDef.description,
        isSystem: true,
      },
      create: {
        code: roleDef.code,
        name: roleDef.name,
        description: roleDef.description,
        isSystem: true,
      },
    });
    roleMap.set(role.code, role.id);
  }

  // 3. Seed permissions
  const permissionMap = new Map<string, string>();
  for (const permDef of SYSTEM_PERMISSIONS) {
    const perm = await prisma.permission.upsert({
      where: { code: permDef.code },
      update: {
        resource: permDef.resource,
        action: permDef.action,
        description: permDef.description,
      },
      create: {
        code: permDef.code,
        resource: permDef.resource,
        action: permDef.action,
        description: permDef.description,
      },
    });
    permissionMap.set(perm.code, perm.id);
  }

  // 4. Seed role-permission mappings idempotently
  for (const [roleCode, permissionCodes] of Object.entries(
    ROLE_PERMISSION_MATRIX,
  )) {
    const roleId = roleMap.get(roleCode);
    if (!roleId) continue;

    for (const permCode of permissionCodes) {
      const permissionId = permissionMap.get(permCode);
      if (!permissionId) continue;

      await prisma.rolePermission.upsert({
        where: {
          roleId_permissionId: {
            roleId,
            permissionId,
          },
        },
        update: {},
        create: {
          roleId,
          permissionId,
        },
      });
    }
  }

  // 5. Seed PropertyType catalog (preserve locked measurement flags & category on existing rows)
  for (const typeDef of PROPERTY_TYPE_SEEDS) {
    await prisma.propertyType.upsert({
      where: { code: typeDef.code },
      update: {
        nameEn: typeDef.nameEn,
        nameNe: typeDef.nameNe,
        isActive: true,
        sortOrder: typeDef.sortOrder,
      },
      create: {
        code: typeDef.code,
        nameEn: typeDef.nameEn,
        nameNe: typeDef.nameNe,
        category: typeDef.category,
        requiresLandMeasurement: typeDef.requiresLandMeasurement,
        requiresBuiltUpMeasurement: typeDef.requiresBuiltUpMeasurement,
        isActive: true,
        sortOrder: typeDef.sortOrder,
      },
    });
  }

  // 6. Seed Amenity catalog
  for (const amenityDef of AMENITY_SEEDS) {
    await prisma.amenity.upsert({
      where: { code: amenityDef.code },
      update: {
        nameEn: amenityDef.nameEn,
        nameNe: amenityDef.nameNe,
        category: amenityDef.category,
        iconName: amenityDef.iconName,
        isActive: true,
        sortOrder: amenityDef.sortOrder,
      },
      create: {
        code: amenityDef.code,
        nameEn: amenityDef.nameEn,
        nameNe: amenityDef.nameNe,
        category: amenityDef.category,
        iconName: amenityDef.iconName,
        isActive: true,
        sortOrder: amenityDef.sortOrder,
      },
    });
  }

  // 7. Optional explicit SUPER_ADMIN bootstrap from env (never hardcoded)
  const bootstrapEmail =
    process.env.BOOTSTRAP_SUPER_ADMIN_EMAIL?.trim().toLowerCase();
  const bootstrapPassword = process.env.BOOTSTRAP_SUPER_ADMIN_PASSWORD;

  if (bootstrapEmail && bootstrapPassword) {
    if (bootstrapPassword.length < 12) {
      throw new Error(
        'BOOTSTRAP_SUPER_ADMIN_PASSWORD must be at least 12 characters.',
      );
    }

    const superAdminRoleId = roleMap.get('SUPER_ADMIN');
    if (!superAdminRoleId) {
      throw new Error('SUPER_ADMIN role was not seeded.');
    }

    const existing = await prisma.user.findUnique({
      where: { email: bootstrapEmail },
      select: { id: true },
    });

    if (!existing) {
      const passwordHash = await argon2.hash(bootstrapPassword, {
        type: argon2.argon2id,
        memoryCost: 19456,
        timeCost: 2,
        parallelism: 1,
      });

      const now = new Date();
      await prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            email: bootstrapEmail,
            passwordHash,
            userCategory: 'INTERNAL',
            status: 'ACTIVE',
            emailVerifiedAt: now,
            profile: {
              create: {
                fullName:
                  process.env.BOOTSTRAP_SUPER_ADMIN_NAME?.trim() ||
                  'System Super Administrator',
                activeMode: 'BUYER',
                preferredLanguage: 'en',
              },
            },
          },
        });

        await tx.userRole.create({
          data: {
            userId: user.id,
            roleId: superAdminRoleId,
            assignedById: user.id,
          },
        });
      });

      console.log('Bootstrapped initial SUPER_ADMIN account from environment.');
    }
  }

  // 8. Ensure DeletionCircuitBreaker singleton row exists idempotently
  await prisma.deletionCircuitBreaker.upsert({
    where: { id: 1 },
    update: {},
    create: {
      id: 1,
      isTripped: false,
      consecutiveFailures: 0,
    },
  });
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be set to run seed.');
  }

  const pool = new pg.Pool({ connectionString: databaseUrl });
  const adapter = new PrismaPg(pool, { disposeExternalPool: true });
  const prisma = new PrismaClient({ adapter });

  try {
    await prisma.$connect();
    await runSeed(prisma);
    console.log(
      'Seeded PUNARBAS-HQ branch, system roles, permissions, property types, and amenities successfully.',
    );
  } finally {
    await prisma.$disconnect();
  }
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  await main();
}
