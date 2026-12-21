import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import request from 'supertest';
import { type App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
import { UsersService } from '../src/modules/users/users.service.js';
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

  return { refreshCookie, csrfToken, cookieHeader: pairs.join('; ') };
}

describe('Phase 2.1 Security Remediation Regression (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let delivery: DevVerificationDeliveryService;
  let authzService: AuthorizationService;
  let usersService: UsersService;

  const runSuffix = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];
  const createdBranchIds: string[] = [];
  const testPassword = 'StrongPassword123';

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      // Bypass IP rate limit only in this concurrency-intensive suite;
      // auth-rbac.e2e-spec.ts keeps the real ThrottlerGuard active.
      .overrideProvider(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();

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
    delivery = moduleFixture.get(VERIFICATION_DELIVERY);
    authzService = moduleFixture.get(AuthorizationService);
    usersService = moduleFixture.get(UsersService);
  });

  afterAll(async () => {
    if (prisma) {
      if (createdUserIds.length > 0) {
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
            data: { status: AccountStatus.DEACTIVATED, deletedAt: now },
          }),
        ]);
      }
      if (createdBranchIds.length > 0) {
        await prisma.branch.deleteMany({
          where: { id: { in: createdBranchIds } },
        });
      }
    }
    if (app) {
      await app.close();
    }
  });

  it('persists failed phone OTP attempts, locks out after 5 failures, allows valid OTP before limit, handles concurrency, and rejects expired OTPs', async () => {
    // 1. Five incorrect attempts invalidate valid OTP (6th attempt with valid OTP fails)
    const phone1 = `9842${Math.floor(100000 + Math.random() * 899999)}`;
    const phone1E164 = `+977${phone1}`;
    const reg1 = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName: 'OTP Lockout User',
        phone: phone1,
        password: testPassword,
      })
      .expect(201);
    const user1Id = (reg1.body as { user: { id: string } }).user.id;
    createdUserIds.push(user1Id);

    const validOtp1 = delivery.getLatestDispatchForTest(
      VerificationPurpose.PHONE_VERIFY,
      phone1E164,
    )!.tokenOrOtp;
    const wrongOtp = validOtp1 === '000000' ? '111111' : '000000';

    for (let i = 1; i <= 5; i++) {
      await request(app.getHttpServer())
        .post('/api/v1/auth/verify-phone')
        .send({ phone: phone1, otp: wrongOtp })
        .expect(400);
    }

    const tokenAfter5 = await prisma.verificationToken.findFirst({
      where: { userId: user1Id, purpose: VerificationPurpose.PHONE_VERIFY },
      orderBy: { createdAt: 'desc' },
    });
    expect(tokenAfter5?.attempts).toBe(5);
    expect(tokenAfter5?.consumedAt).not.toBeNull();

    // 6th attempt even with the REAL OTP must fail
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-phone')
      .send({ phone: phone1, otp: validOtp1 })
      .expect(400);

    // 2. Correct OTP after 2 wrong attempts succeeds
    const phone2 = `9843${Math.floor(100000 + Math.random() * 899999)}`;
    const phone2E164 = `+977${phone2}`;
    const reg2 = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName: 'OTP Retry User',
        phone: phone2,
        password: testPassword,
      })
      .expect(201);
    const user2Id = (reg2.body as { user: { id: string } }).user.id;
    createdUserIds.push(user2Id);

    const validOtp2 = delivery.getLatestDispatchForTest(
      VerificationPurpose.PHONE_VERIFY,
      phone2E164,
    )!.tokenOrOtp;
    const wrongOtp2 = validOtp2 === '000000' ? '111111' : '000000';

    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-phone')
      .send({ phone: phone2, otp: wrongOtp2 })
      .expect(400);
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-phone')
      .send({ phone: phone2, otp: wrongOtp2 })
      .expect(400);

    const tokenBeforeSuccess = await prisma.verificationToken.findFirst({
      where: { userId: user2Id, purpose: VerificationPurpose.PHONE_VERIFY },
      orderBy: { createdAt: 'desc' },
    });
    expect(tokenBeforeSuccess?.attempts).toBe(2);
    expect(tokenBeforeSuccess?.consumedAt).toBeNull();

    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-phone')
      .send({ phone: phone2, otp: validOtp2 })
      .expect(200);

    const activated2 = await prisma.user.findUnique({ where: { id: user2Id } });
    expect(activated2?.status).toBe(AccountStatus.ACTIVE);
    expect(activated2?.phoneVerifiedAt).not.toBeNull();

    // 3. Concurrent invalid OTP attempts serialize via FOR UPDATE and consume at 5
    const phone3 = `9844${Math.floor(100000 + Math.random() * 899999)}`;
    const phone3E164 = `+977${phone3}`;
    const reg3 = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName: 'OTP Concurrency User',
        phone: phone3,
        password: testPassword,
      })
      .expect(201);
    const user3Id = (reg3.body as { user: { id: string } }).user.id;
    createdUserIds.push(user3Id);

    const validOtp3 = delivery.getLatestDispatchForTest(
      VerificationPurpose.PHONE_VERIFY,
      phone3E164,
    )!.tokenOrOtp;
    const wrongOtp3 = validOtp3 === '000000' ? '111111' : '000000';

    const concurrentRes = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app.getHttpServer())
          .post('/api/v1/auth/verify-phone')
          .send({ phone: phone3, otp: wrongOtp3 }),
      ),
    );
    expect(concurrentRes.every((r) => r.status === 400)).toBe(true);

    const tokenAfterConcurrent = await prisma.verificationToken.findFirst({
      where: { userId: user3Id, purpose: VerificationPurpose.PHONE_VERIFY },
      orderBy: { createdAt: 'desc' },
    });
    expect(tokenAfterConcurrent?.attempts).toBe(5);
    expect(tokenAfterConcurrent?.consumedAt).not.toBeNull();

    // 4. Expired OTP rejection
    const phone4 = `9845${Math.floor(100000 + Math.random() * 899999)}`;
    const phone4E164 = `+977${phone4}`;
    const reg4 = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName: 'OTP Expired User',
        phone: phone4,
        password: testPassword,
      })
      .expect(201);
    const user4Id = (reg4.body as { user: { id: string } }).user.id;
    createdUserIds.push(user4Id);

    const validOtp4 = delivery.getLatestDispatchForTest(
      VerificationPurpose.PHONE_VERIFY,
      phone4E164,
    )!.tokenOrOtp;

    await prisma.verificationToken.updateMany({
      where: { userId: user4Id, purpose: VerificationPurpose.PHONE_VERIFY },
      data: { expiresAt: new Date(Date.now() - 10_000) },
    });

    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-phone')
      .send({ phone: phone4, otp: validOtp4 })
      .expect(400);
  });

  it('revokes ALL sessions and refresh tokens on password change and requires re-authentication', async () => {
    const email = `qa.pwchange.${runSuffix}@example.com`;
    const reg = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ fullName: 'PW Change User', email, password: testPassword })
      .expect(201);
    const userId = (reg.body as { user: { id: string } }).user.id;
    createdUserIds.push(userId);

    const verifyToken = delivery.getLatestDispatchForTest(
      VerificationPurpose.EMAIL_VERIFY,
      email,
    )!.tokenOrOtp;
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send({ token: verifyToken })
      .expect(200);

    const login1 = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: testPassword })
      .expect(200);
    const access1 = (login1.body as { accessToken: string }).accessToken;
    const cookies1 = parseCookies(login1.headers['set-cookie']);

    const newPassword = 'UpdatedPassword789';
    const changeRes = await request(app.getHttpServer())
      .patch('/api/v1/users/me/password')
      .set('Authorization', `Bearer ${access1}`)
      .send({ currentPassword: testPassword, newPassword })
      .expect(200);

    expect(
      (changeRes.body as { reauthenticationRequired: boolean })
        .reauthenticationRequired,
    ).toBe(true);

    // Current session access JWT and refresh token are immediately rejected
    await request(app.getHttpServer())
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${access1}`)
      .expect(401);

    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookies1.cookieHeader)
      .set('X-CSRF-Token', cookies1.csrfToken!)
      .expect(401);

    // Old password rejected, new password succeeds
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: testPassword })
      .expect(401);

    const login2 = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: newPassword })
      .expect(200);
    const access2 = (login2.body as { accessToken: string }).accessToken;

    await request(app.getHttpServer())
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${access2}`)
      .expect(200);
  });

  it('handles concurrent duplicate registrations cleanly (409) and dispatches verification strictly post-commit', async () => {
    const dispatchSpy = vi.spyOn(delivery, 'dispatch');
    const dupEmail = `qa.dup.${runSuffix}@example.com`;

    dispatchSpy.mockClear();
    const [rA, rB] = await Promise.all([
      request(app.getHttpServer()).post('/api/v1/auth/register').send({
        fullName: 'Dup Email A',
        email: dupEmail,
        password: testPassword,
      }),
      request(app.getHttpServer()).post('/api/v1/auth/register').send({
        fullName: 'Dup Email B',
        email: dupEmail,
        password: testPassword,
      }),
    ]);

    const emailStatuses = [rA.status, rB.status].sort((a, b) => a - b);
    expect(emailStatuses).toEqual([201, 409]);

    const emailWinner = rA.status === 201 ? rA : rB;
    createdUserIds.push((emailWinner.body as { user: { id: string } }).user.id);

    // Exactly ONE dispatch occurred (for the committed transaction, never the rolled-back duplicate)
    const emailDispatches = dispatchSpy.mock.calls.filter(
      ([payload]) => payload.target === dupEmail,
    );
    expect(emailDispatches).toHaveLength(1);

    // Duplicate phone race
    const dupPhone = `9846${Math.floor(100000 + Math.random() * 899999)}`;
    const dupPhoneE164 = `+977${dupPhone}`;
    dispatchSpy.mockClear();

    const [pA, pB] = await Promise.all([
      request(app.getHttpServer()).post('/api/v1/auth/register').send({
        fullName: 'Dup Phone A',
        phone: dupPhone,
        password: testPassword,
      }),
      request(app.getHttpServer()).post('/api/v1/auth/register').send({
        fullName: 'Dup Phone B',
        phone: dupPhone,
        password: testPassword,
      }),
    ]);

    const phoneStatuses = [pA.status, pB.status].sort((a, b) => a - b);
    expect(phoneStatuses).toEqual([201, 409]);

    const phoneWinner = pA.status === 201 ? pA : pB;
    createdUserIds.push((phoneWinner.body as { user: { id: string } }).user.id);

    const phoneDispatches = dispatchSpy.mock.calls.filter(
      ([payload]) => payload.target === dupPhoneE164,
    );
    expect(phoneDispatches).toHaveLength(1);

    dispatchSpy.mockRestore();
  });

  it('counts concurrent failed logins atomically and locks at 5 attempts', async () => {
    const email = `qa.lockrace.${runSuffix}@example.com`;
    const reg = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ fullName: 'Lock Race User', email, password: testPassword })
      .expect(201);
    const userId = (reg.body as { user: { id: string } }).user.id;
    createdUserIds.push(userId);

    const verifyToken = delivery.getLatestDispatchForTest(
      VerificationPurpose.EMAIL_VERIFY,
      email,
    )!.tokenOrOtp;
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send({ token: verifyToken })
      .expect(200);

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app.getHttpServer())
          .post('/api/v1/auth/login')
          .send({ identifier: email, password: 'WrongPassword999' }),
      ),
    );

    const lockedCount = results.filter((r) => r.status === 423).length;
    const unauthCount = results.filter((r) => r.status === 401).length;
    expect(lockedCount).toBe(1);
    expect(unauthCount).toBe(4);

    const userRow = await prisma.user.findUnique({ where: { id: userId } });
    expect(userRow?.failedLoginAttempts).toBe(5);
    expect(userRow?.lockedUntil).not.toBeNull();
  });

  it('persists SecurityEvent on unauthorized revokeRole, rejects inactive branches, guards admin TOCTOU, and enforces audit deletion restrictions', async () => {
    // Setup SUPER_ADMIN, ADMIN, and target user
    const makeActiveUser = async (name: string, emailPrefix: string) => {
      const email = `qa.${emailPrefix}.${runSuffix}@example.com`;
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({ fullName: name, email, password: testPassword })
        .expect(201);
      const id = (res.body as { user: { id: string } }).user.id;
      createdUserIds.push(id);
      const tok = delivery.getLatestDispatchForTest(
        VerificationPurpose.EMAIL_VERIFY,
        email,
      )!.tokenOrOtp;
      await request(app.getHttpServer())
        .post('/api/v1/auth/verify-email')
        .send({ token: tok })
        .expect(200);
      return { id, email };
    };

    const superUser = await makeActiveUser('QA Super', 'sa21');
    const adminUser = await makeActiveUser('QA Admin', 'adm21');
    const targetUser = await makeActiveUser('QA Target', 'tgt21');

    const [superRole, adminRole] = await Promise.all([
      prisma.role.findUnique({ where: { code: 'SUPER_ADMIN' } }),
      prisma.role.findUnique({ where: { code: 'ADMIN' } }),
    ]);

    const superAssignment = await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: superUser.id },
        data: { userCategory: UserCategory.INTERNAL },
      });
      await tx.user.update({
        where: { id: adminUser.id },
        data: { userCategory: UserCategory.INTERNAL },
      });
      const saRole = await tx.userRole.create({
        data: {
          userId: superUser.id,
          roleId: superRole!.id,
          assignedById: superUser.id,
        },
      });
      await tx.userRole.create({
        data: {
          userId: adminUser.id,
          roleId: adminRole!.id,
          assignedById: superUser.id,
        },
      });
      return saRole;
    });

    const adminLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: adminUser.email, password: testPassword })
      .expect(200);
    const adminToken = (adminLogin.body as { accessToken: string }).accessToken;

    // 1. Unauthorized role-revocation persists SecurityEvent despite 403 Forbidden
    await request(app.getHttpServer())
      .delete(`/api/v1/admin/users/${superUser.id}/roles/${superAssignment.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Unauthorized attempt' })
      .expect(403);

    const escalationEvents = await prisma.securityEvent.count({
      where: {
        userId: adminUser.id,
        eventType: SecurityEventType.PRIVILEGE_ESCALATION_ATTEMPT,
      },
    });
    expect(escalationEvents).toBeGreaterThanOrEqual(1);

    // 2. Inactive branch assignment rejected
    const inactiveBranch = await prisma.branch.create({
      data: {
        code: `INACT-${runSuffix.toUpperCase()}`,
        name: 'Inactive QA Branch',
        province: 'Sudurpashchim Province',
        district: 'Kanchanpur',
        isActive: false,
      },
    });
    createdBranchIds.push(inactiveBranch.id);

    await request(app.getHttpServer())
      .post(`/api/v1/admin/users/${targetUser.id}/roles`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ roleCode: 'BROKER', branchId: inactiveBranch.id })
      .expect(400);

    // 3. Concurrent SUPER_ADMIN promotion vs ADMIN suspension (TOCTOU serialized by FOR UPDATE)
    const [promoteOutcome, suspendOutcome] = await Promise.allSettled([
      authzService.assignRole({
        actorUserId: superUser.id,
        targetUserId: targetUser.id,
        dto: { roleCode: 'SUPER_ADMIN' },
        meta: {},
      }),
      usersService.updateUserStatusForAdmin({
        actorUserId: adminUser.id,
        targetUserId: targetUser.id,
        dto: {
          status: AccountStatus.SUSPENDED,
          reason: 'Concurrent suspension race check',
        },
        meta: {},
      }),
    ]);

    const targetAfterRace = await prisma.user.findUnique({
      where: { id: targetUser.id },
      include: { userRoles: { where: { revokedAt: null } } },
    });

    expect([promoteOutcome.status, suspendOutcome.status].sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);

    if (targetAfterRace?.userRoles.length) {
      // Promotion ran first -> ADMIN suspension must have been rejected (ForbiddenException)
      expect(promoteOutcome.status).toBe('fulfilled');
      expect(suspendOutcome.status).toBe('rejected');
      expect(targetAfterRace.status).toBe(AccountStatus.ACTIVE);
    } else {
      // Suspension ran first -> promotion to non-ACTIVE account must be rejected
      expect(suspendOutcome.status).toBe('fulfilled');
      expect(promoteOutcome.status).toBe('rejected');
      expect(targetAfterRace?.status).toBe(AccountStatus.SUSPENDED);
    }

    // 4. AuditLog & SecurityEvent deletion/update restrictions
    const secEvent = await prisma.securityEvent.findFirst({
      where: { userId: adminUser.id },
    });
    expect(secEvent).toBeTruthy();

    await expect(
      prisma.$executeRaw`
        DELETE FROM app.security_events WHERE id = ${secEvent!.id}::uuid
      `,
    ).rejects.toThrow();

    await expect(
      prisma.$executeRaw`
        DELETE FROM app.users WHERE id = ${adminUser.id}::uuid
      `,
    ).rejects.toThrow();
  });
});
