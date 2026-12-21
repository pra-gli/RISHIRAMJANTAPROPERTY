import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { type App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { PrismaService } from '../src/database/prisma/prisma.service.js';
import {
  AccountStatus,
  SecurityEventType,
  UserCategory,
  VerificationPurpose,
} from '../src/generated/prisma/enums.js';
import { AuthorizationService } from '../src/modules/authorization/authorization.service.js';
import type { DevVerificationDeliveryService } from '../src/modules/verification/delivery/dev-verification-delivery.service.js';
import { VERIFICATION_DELIVERY } from '../src/modules/verification/delivery/verification-delivery.interface.js';

function parseCookies(setCookieHeader: string[] | string | undefined): {
  refreshCookie?: string;
  csrfToken?: string;
  cookieHeader: string;
} {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];

  let refreshCookie: string | undefined;
  let csrfToken: string | undefined;
  const pairs: string[] = [];

  for (const raw of list) {
    const firstPart = raw.split(';')[0]?.trim();
    if (!firstPart) continue;
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx === -1) continue;
    const name = firstPart.slice(0, eqIdx);
    const val = firstPart.slice(eqIdx + 1);
    if (name === 'rrjp_refresh_token' && val) {
      refreshCookie = val;
      pairs.push(`${name}=${val}`);
    } else if (name === 'rrjp_csrf' && val) {
      csrfToken = val;
      pairs.push(`${name}=${val}`);
    }
  }

  return {
    refreshCookie,
    csrfToken,
    cookieHeader: pairs.join('; '),
  };
}

describe('Phase 2 Identity, Auth, RBAC & Security (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let authzService: AuthorizationService;
  let delivery: DevVerificationDeliveryService;

  const runSuffix = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];

  const emailOnlyEmail = `qa.email.${runSuffix}@example.com`;
  const phoneOnlyRaw = `9841${Math.floor(100000 + Math.random() * 899999)}`;
  const phoneOnlyE164 = `+977${phoneOnlyRaw}`;
  const dualEmail = `qa.dual.${runSuffix}@example.com`;
  const dualPhoneRaw = `9801${Math.floor(100000 + Math.random() * 899999)}`;
  const dualPhoneE164 = `+977${dualPhoneRaw}`;
  const superAdminEmail = `qa.superadmin.${runSuffix}@example.com`;
  const adminTargetEmail = `qa.broker.${runSuffix}@example.com`;
  const testPassword = 'StrongPassword123';

  let emailUserId = '';
  let dualUserId = '';
  let superAdminUserId = '';
  let brokerTargetUserId = '';
  let punarbasBranchId = '';

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();

    prisma = moduleFixture.get(PrismaService);
    const dbCheck = await prisma.$queryRaw<Array<{ db: string }>>`
      SELECT current_database() AS db
    `;
    if (dbCheck[0]?.db !== 'rishi_property_mig_test') {
      await app.close();
      throw new Error(
        `ABORTING E2E TEST: expected "rishi_property_mig_test", got "${String(dbCheck[0]?.db)}"`,
      );
    }
    authzService = moduleFixture.get(AuthorizationService);
    delivery = moduleFixture.get(VERIFICATION_DELIVERY);
  });

  afterAll(async () => {
    if (prisma && createdUserIds.length > 0) {
      const now = new Date();
      await prisma.$transaction([
        prisma.refreshToken.deleteMany({
          where: { userId: { in: createdUserIds } },
        }),
        prisma.userSession.deleteMany({
          where: { userId: { in: createdUserIds } },
        }),
        prisma.verificationToken.deleteMany({
          where: { userId: { in: createdUserIds } },
        }),
        prisma.userRole.deleteMany({
          where: { userId: { in: createdUserIds } },
        }),
        prisma.user.updateMany({
          where: { id: { in: createdUserIds } },
          data: {
            status: AccountStatus.DEACTIVATED,
            deletedAt: now,
          },
        }),
      ]);
    }
    if (app) {
      await app.close();
    }
  });

  it('verifies PUNARBAS-HQ seed, SQL CHECK constraints, and audit append-only trigger', async () => {
    const hq = await prisma.branch.findUnique({
      where: { code: 'PUNARBAS-HQ' },
    });
    expect(hq).toBeTruthy();
    expect(hq?.district).toBe('Kanchanpur');
    expect(hq?.municipality).toBe('Punarbas Municipality');
    expect(hq?.wardNumber).toBe(6);
    expect(hq?.isHeadquarters).toBe(true);
    punarbasBranchId = hq!.id;

    const kathmanduHq = await prisma.branch.findUnique({
      where: { code: 'KTM-HQ' },
    });
    expect(kathmanduHq).toBeNull();

    // Verify chk_users_contact_present rejects user with neither email nor phone
    await expect(
      prisma.$executeRaw`
        INSERT INTO app.users (password_hash)
        VALUES ('dummy-hash')
      `,
    ).rejects.toThrow();

    // Verify public.spatial_ref_sys remains intact
    const spatialCountRows = await prisma.$queryRaw<Array<{ cnt: bigint }>>`
      SELECT count(*)::bigint AS cnt FROM public.spatial_ref_sys
    `;
    expect(Number(spatialCountRows[0]?.cnt ?? 0)).toBeGreaterThan(0);

    // Verify append-only trigger blocks UPDATE/DELETE on app.audit_logs
    const auditRow = await prisma.auditLog.create({
      data: {
        action: 'QA_TRIGGER_CHECK',
        targetType: 'System',
      },
    });
    await expect(
      prisma.$executeRaw`
        UPDATE app.audit_logs SET action = 'TAMPERED' WHERE id = ${auditRow.id}::uuid
      `,
    ).rejects.toThrow();
    await expect(
      prisma.$executeRaw`
        DELETE FROM app.audit_logs WHERE id = ${auditRow.id}::uuid
      `,
    ).rejects.toThrow();
  });

  it('supports email-only, phone-only, and dual-contact registration with isolated verification', async () => {
    // 1. Email-only registration
    const regEmailRes = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName: 'Ram Bahadur Bist',
        fullNameNepali: 'राम बहादुर बिष्ट',
        email: emailOnlyEmail,
        password: testPassword,
      })
      .expect(201);

    const regEmailBody = regEmailRes.body as {
      user: { id: string; status: string; userCategory: string };
    };
    emailUserId = regEmailBody.user.id;
    createdUserIds.push(emailUserId);
    expect(regEmailBody.user.status).toBe(AccountStatus.PENDING_VERIFICATION);
    expect(regEmailBody.user.userCategory).toBe(UserCategory.CUSTOMER);

    // Login must be blocked while PENDING_VERIFICATION
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: emailOnlyEmail, password: testPassword })
      .expect(403);

    const emailDispatch = delivery.getLatestDispatchForTest(
      VerificationPurpose.EMAIL_VERIFY,
      emailOnlyEmail,
    );
    expect(emailDispatch?.tokenOrOtp).toBeTruthy();

    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send({ token: emailDispatch!.tokenOrOtp })
      .expect(200);

    const verifiedEmailUser = await prisma.user.findUnique({
      where: { id: emailUserId },
    });
    expect(verifiedEmailUser?.status).toBe(AccountStatus.ACTIVE);
    expect(verifiedEmailUser?.emailVerifiedAt).not.toBeNull();
    expect(verifiedEmailUser?.phoneVerifiedAt).toBeNull();

    // 2. Phone-only registration (+977)
    const regPhoneRes = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName: 'Sita Thapa',
        phone: phoneOnlyRaw,
        password: testPassword,
      })
      .expect(201);
    const phoneUserId = (regPhoneRes.body as { user: { id: string } }).user.id;
    createdUserIds.push(phoneUserId);

    const phoneDispatch = delivery.getLatestDispatchForTest(
      VerificationPurpose.PHONE_VERIFY,
      phoneOnlyE164,
    );
    expect(phoneDispatch?.tokenOrOtp).toMatch(/^\d{6}$/);

    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-phone')
      .send({ phone: phoneOnlyRaw, otp: phoneDispatch!.tokenOrOtp })
      .expect(200);

    const verifiedPhoneUser = await prisma.user.findUnique({
      where: { id: phoneUserId },
    });
    expect(verifiedPhoneUser?.status).toBe(AccountStatus.ACTIVE);
    expect(verifiedPhoneUser?.phoneVerifiedAt).not.toBeNull();
    expect(verifiedPhoneUser?.emailVerifiedAt).toBeNull();

    // 3. Dual-contact registration: verifying email activates account without verifying phone
    const regDualRes = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName: 'Hari Joshi',
        email: dualEmail,
        phone: dualPhoneRaw,
        password: testPassword,
      })
      .expect(201);
    dualUserId = (regDualRes.body as { user: { id: string } }).user.id;
    createdUserIds.push(dualUserId);

    const dualEmailDispatch = delivery.getLatestDispatchForTest(
      VerificationPurpose.EMAIL_VERIFY,
      dualEmail,
    );
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send({ token: dualEmailDispatch!.tokenOrOtp })
      .expect(200);

    const dualAfterEmail = await prisma.user.findUnique({
      where: { id: dualUserId },
    });
    expect(dualAfterEmail?.status).toBe(AccountStatus.ACTIVE);
    expect(dualAfterEmail?.emailVerifiedAt).not.toBeNull();
    expect(dualAfterEmail?.phoneVerifiedAt).toBeNull();

    // Now verify phone independently
    const dualPhoneDispatch = delivery.getLatestDispatchForTest(
      VerificationPurpose.PHONE_VERIFY,
      dualPhoneE164,
    );
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-phone')
      .send({ phone: dualPhoneE164, otp: dualPhoneDispatch!.tokenOrOtp })
      .expect(200);

    const dualAfterBoth = await prisma.user.findUnique({
      where: { id: dualUserId },
    });
    expect(dualAfterBoth?.phoneVerifiedAt).not.toBeNull();
  });

  it('rejects privilege escalation in DTOs, supports unified BUYER/SELLER mode, and prevents cross-customer IDOR', async () => {
    // Reject extra fields like userCategory on register
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName: 'Attacker',
        email: `qa.atk.${runSuffix}@example.com`,
        password: testPassword,
        userCategory: 'INTERNAL',
      })
      .expect(400);

    const loginEmailUser = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: emailOnlyEmail, password: testPassword })
      .expect(200);

    const tokenA = (loginEmailUser.body as { accessToken: string }).accessToken;

    const loginDualUser = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: dualEmail, password: testPassword })
      .expect(200);
    const tokenB = (loginDualUser.body as { accessToken: string }).accessToken;

    // Customer cannot access admin routes
    await request(app.getHttpServer())
      .get('/api/v1/admin/users')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(403);

    // Update profile with Nepali text and Nepal address
    const profileRes = await request(app.getHttpServer())
      .patch('/api/v1/users/me/profile')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        fullNameNepali: 'राम बहादुर बिष्ट',
        province: 'Sudurpashchim Province',
        district: 'Kanchanpur',
        municipality: 'Punarbas Municipality',
        wardNumber: 6,
      })
      .expect(200);
    expect((profileRes.body as { wardNumber: number }).wardNumber).toBe(6);

    // Switch BUYER <-> SELLER mode without changing userCategory
    const modeRes = await request(app.getHttpServer())
      .patch('/api/v1/users/me/account-mode')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ activeMode: 'SELLER' })
      .expect(200);
    expect((modeRes.body as { activeMode: string }).activeMode).toBe('SELLER');

    const meRes = await request(app.getHttpServer())
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    expect((meRes.body as { userCategory: string }).userCategory).toBe(
      UserCategory.CUSTOMER,
    );

    // IDOR check: User B cannot revoke User A's session
    const sessionsARes = await request(app.getHttpServer())
      .get('/api/v1/users/me/sessions')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    const sessionAId = (sessionsARes.body as { items: Array<{ id: string }> })
      .items[0].id;

    await request(app.getHttpServer())
      .delete(`/api/v1/users/me/sessions/${sessionAId}`)
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(404);
  });

  it('enforces CSRF, strict single-use rotation, concurrent refresh safety, replay family revocation, and immediate logout revocation', async () => {
    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: dualEmail, password: testPassword })
      .expect(200);

    const access1 = (loginRes.body as { accessToken: string }).accessToken;
    const c1 = parseCookies(loginRes.headers['set-cookie']);
    expect(c1.refreshCookie).toBeTruthy();
    expect(c1.csrfToken).toBeTruthy();

    // Missing CSRF header -> 403
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', c1.cookieHeader)
      .expect(403);

    // Valid rotation T1 -> T2
    const refresh1 = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', c1.cookieHeader)
      .set('X-CSRF-Token', c1.csrfToken!)
      .expect(200);
    const c2 = parseCookies(refresh1.headers['set-cookie']);
    expect(c2.refreshCookie).toBeTruthy();
    expect(c2.refreshCookie).not.toBe(c1.refreshCookie);

    // Concurrent refresh race with same T2 token -> at most 1 succeeds, other triggers family revocation (401)
    const [raceA, raceB] = await Promise.all([
      request(app.getHttpServer())
        .post('/api/v1/auth/refresh')
        .set('Cookie', c2.cookieHeader)
        .set('X-CSRF-Token', c2.csrfToken!),
      request(app.getHttpServer())
        .post('/api/v1/auth/refresh')
        .set('Cookie', c2.cookieHeader)
        .set('X-CSRF-Token', c2.csrfToken!),
    ]);

    const statuses = [raceA.status, raceB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 401]);

    // Winner's newly issued token T3 must ALSO be revoked because the family was compromised
    const winnerRes = raceA.status === 200 ? raceA : raceB;
    const c3 = parseCookies(winnerRes.headers['set-cookie']);
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', c3.cookieHeader)
      .set('X-CSRF-Token', c3.csrfToken!)
      .expect(401);

    // Prior access token is immediately rejected
    await request(app.getHttpServer())
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${access1}`)
      .expect(401);

    const reuseEvents = await prisma.securityEvent.count({
      where: {
        userId: dualUserId,
        eventType: SecurityEventType.REFRESH_TOKEN_REUSE_DETECTED,
      },
    });
    expect(reuseEvents).toBeGreaterThanOrEqual(1);

    // Fresh login -> logout -> immediate access token revocation
    const login2 = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: dualEmail, password: testPassword })
      .expect(200);
    const access2 = (login2.body as { accessToken: string }).accessToken;
    const cLogout = parseCookies(login2.headers['set-cookie']);

    await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Cookie', cLogout.cookieHeader)
      .set('X-CSRF-Token', cLogout.csrfToken!)
      .expect(200);

    await request(app.getHttpServer())
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${access2}`)
      .expect(401);
  });

  it('enforces RBAC hierarchy, role expiry scheduler, immediate expired-role rejection, reassignment, and suspension', async () => {
    // Register superAdminUser and brokerTargetUser, then promote superAdminUser directly in DB
    const regSuper = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName: 'QA Super Admin',
        email: superAdminEmail,
        password: testPassword,
      })
      .expect(201);
    superAdminUserId = (regSuper.body as { user: { id: string } }).user.id;
    createdUserIds.push(superAdminUserId);

    const superVerify = delivery.getLatestDispatchForTest(
      VerificationPurpose.EMAIL_VERIFY,
      superAdminEmail,
    );
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send({ token: superVerify!.tokenOrOtp })
      .expect(200);

    const superRole = await prisma.role.findUnique({
      where: { code: 'SUPER_ADMIN' },
    });
    await prisma.$transaction([
      prisma.user.update({
        where: { id: superAdminUserId },
        data: { userCategory: UserCategory.INTERNAL },
      }),
      prisma.userRole.create({
        data: {
          userId: superAdminUserId,
          roleId: superRole!.id,
          assignedById: superAdminUserId,
        },
      }),
    ]);

    const regTarget = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName: 'QA Target Staff',
        email: adminTargetEmail,
        password: testPassword,
      })
      .expect(201);
    brokerTargetUserId = (regTarget.body as { user: { id: string } }).user.id;
    createdUserIds.push(brokerTargetUserId);

    const targetVerify = delivery.getLatestDispatchForTest(
      VerificationPurpose.EMAIL_VERIFY,
      adminTargetEmail,
    );
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send({ token: targetVerify!.tokenOrOtp })
      .expect(200);

    const superLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: superAdminEmail, password: testPassword })
      .expect(200);
    const superToken = (superLogin.body as { accessToken: string }).accessToken;

    // SUPER_ADMIN assigns ADMIN to target -> becomes INTERNAL
    const assignAdminRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/users/${brokerTargetUserId}/roles`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        roleCode: 'ADMIN',
        branchId: punarbasBranchId,
      })
      .expect(201);
    const targetAdminRoleId = (assignAdminRes.body as { id: string }).id;

    const targetLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: adminTargetEmail, password: testPassword })
      .expect(200);
    const targetToken = (targetLogin.body as { accessToken: string })
      .accessToken;

    // ADMIN can read branches (sees PUNARBAS-HQ)
    const branchesRes = await request(app.getHttpServer())
      .get('/api/v1/admin/branches')
      .set('Authorization', `Bearer ${targetToken}`)
      .expect(200);
    expect(
      (branchesRes.body as { items: Array<{ code: string }> }).items.some(
        (b) => b.code === 'PUNARBAS-HQ',
      ),
    ).toBe(true);

    // ADMIN cannot assign SUPER_ADMIN -> 403
    await request(app.getHttpServer())
      .post(`/api/v1/admin/users/${emailUserId}/roles`)
      .set('Authorization', `Bearer ${targetToken}`)
      .send({ roleCode: 'SUPER_ADMIN' })
      .expect(403);

    // Simulate role expiry on target's only role BEFORE scheduler runs
    await prisma.userRole.update({
      where: { id: targetAdminRoleId },
      data: {
        assignedAt: new Date(Date.now() - 20_000),
        expiresAt: new Date(Date.now() - 10_000),
      },
    });

    // PermissionsGuard must immediately reject expired role with 403 before sweep
    await request(app.getHttpServer())
      .get('/api/v1/admin/users')
      .set('Authorization', `Bearer ${targetToken}`)
      .expect(403);

    // Concurrent expireStaleRoles() sweeps must be idempotent and demote user + revoke sessions
    const [sweep1, sweep2] = await Promise.all([
      authzService.expireStaleRoles(),
      authzService.expireStaleRoles(),
    ]);
    expect(sweep1.expiredRoles + sweep2.expiredRoles).toBe(1);
    expect(sweep1.demotedUsers + sweep2.demotedUsers).toBe(1);

    const demotedTarget = await prisma.user.findUnique({
      where: { id: brokerTargetUserId },
    });
    expect(demotedTarget?.userCategory).toBe(UserCategory.CUSTOMER);

    // Session revoked -> existing JWT fails immediately (401)
    await request(app.getHttpServer())
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${targetToken}`)
      .expect(401);

    // Reassigning the exact same expired (userId, roleId, branchId) must succeed cleanly
    const reassignRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/users/${brokerTargetUserId}/roles`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        roleCode: 'ADMIN',
        branchId: punarbasBranchId,
      })
      .expect(201);
    const reassignedId = (reassignRes.body as { id: string }).id;

    // Revoking last role via admin endpoint reverts userCategory to CUSTOMER
    const revokeRes = await request(app.getHttpServer())
      .delete(`/api/v1/admin/users/${brokerTargetUserId}/roles/${reassignedId}`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ reason: 'End of temporary admin assignment' })
      .expect(200);
    expect(
      (revokeRes.body as { demotedToCustomer: boolean }).demotedToCustomer,
    ).toBe(true);

    // Admin suspension immediately revokes active sessions
    const userBeforeSuspend = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: adminTargetEmail, password: testPassword })
      .expect(200);
    const suspendTargetToken = (
      userBeforeSuspend.body as { accessToken: string }
    ).accessToken;

    await request(app.getHttpServer())
      .patch(`/api/v1/admin/users/${brokerTargetUserId}/status`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        status: AccountStatus.SUSPENDED,
        reason: 'QA suspension verification test',
      })
      .expect(200);

    await request(app.getHttpServer())
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${suspendTargetToken}`)
      .expect(401);

    // Audit & security endpoints accessible to SUPER_ADMIN
    await request(app.getHttpServer())
      .get('/api/v1/admin/audit-logs')
      .set('Authorization', `Bearer ${superToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/admin/security-events')
      .set('Authorization', `Bearer ${superToken}`)
      .expect(200);
  });

  it('handles forgot-password without enumeration and revokes sessions on reset-password, plus lockout after 5 bad logins', async () => {
    // Nonexistent email returns uniform 200
    await request(app.getHttpServer())
      .post('/api/v1/auth/forgot-password')
      .send({ identifier: `nonexistent.${runSuffix}@example.com` })
      .expect(200);

    // Real account forgot-password -> reset -> revokes session
    const loginBeforeReset = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: emailOnlyEmail, password: testPassword })
      .expect(200);
    const preResetJwt = (loginBeforeReset.body as { accessToken: string })
      .accessToken;

    await request(app.getHttpServer())
      .post('/api/v1/auth/forgot-password')
      .send({ identifier: emailOnlyEmail })
      .expect(200);

    const resetDispatch = delivery.getLatestDispatchForTest(
      VerificationPurpose.PASSWORD_RESET,
      emailOnlyEmail,
    );
    expect(resetDispatch?.tokenOrOtp).toBeTruthy();

    const updatedPassword = 'NewStrongPassword456';
    await request(app.getHttpServer())
      .post('/api/v1/auth/reset-password')
      .send({
        token: resetDispatch!.tokenOrOtp,
        newPassword: updatedPassword,
      })
      .expect(200);

    await request(app.getHttpServer())
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${preResetJwt}`)
      .expect(401);

    // Lockout after 5 bad password attempts
    for (let i = 0; i < 4; i++) {
      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ identifier: emailOnlyEmail, password: 'WrongPassword999' })
        .expect(401);
    }
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: emailOnlyEmail, password: 'WrongPassword999' })
      .expect(423);
  });
});
