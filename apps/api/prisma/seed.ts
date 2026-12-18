import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaPg } from '@prisma/adapter-pg';
import argon2 from 'argon2';
import { config as loadEnv } from 'dotenv';
import pg from 'pg';
import { PrismaClient } from '../src/generated/prisma/client.js';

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

const SYSTEM_PERMISSIONS = [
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

const ROLE_PERMISSION_MATRIX: Record<string, readonly string[]> = {
  BROKER: ['branches:read'],
  STAFF: ['users:read', 'branches:read'],
  ADMIN: [
    'users:read',
    'users:manage_status',
    'roles:assign',
    'roles:revoke',
    'branches:read',
    'audit:read',
    'security_events:read',
  ],
  SUPER_ADMIN: SYSTEM_PERMISSIONS.map((p) => p.code),
};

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

  // 5. Optional explicit SUPER_ADMIN bootstrap from env (never hardcoded)
  const bootstrapEmail = process.env.BOOTSTRAP_SUPER_ADMIN_EMAIL
    ?.trim()
    .toLowerCase();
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
      'Seeded PUNARBAS-HQ branch, system roles, and permissions successfully.',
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
