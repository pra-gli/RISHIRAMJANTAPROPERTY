import { ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { describe, expect, it, vi } from 'vitest';
import type { AuthorizationService } from './authorization.service.js';
import { RoleAssignmentPolicy } from './policies/role-assignment.policy.js';
import {
  ROLE_EXPIRY_INTERVAL_NAME,
  RoleExpirySchedulerService,
} from './role-expiry.scheduler.js';

describe('RoleExpirySchedulerService & RoleAssignmentPolicy', () => {
  it('registers configured interval on init and removes it on destroy', () => {
    const authService = {
      expireStaleRoles: vi.fn().mockResolvedValue({
        processedUsers: 0,
        expiredRoles: 0,
        demotedUsers: 0,
      }),
    } as unknown as AuthorizationService;

    const configService = {
      get: vi.fn((key: string) => {
        if (key === 'auth.roleExpirySweepIntervalMs') return 45_000;
        if (key === 'auth.roleExpirySchedulerEnabled') return true;
        return undefined;
      }),
    } as unknown as ConfigService;

    const registry = new SchedulerRegistry();
    const scheduler = new RoleExpirySchedulerService(
      authService,
      configService,
      registry,
    );

    scheduler.onModuleInit();
    expect(registry.doesExist('interval', ROLE_EXPIRY_INTERVAL_NAME)).toBe(
      true,
    );

    scheduler.onModuleDestroy();
    expect(registry.doesExist('interval', ROLE_EXPIRY_INTERVAL_NAME)).toBe(
      false,
    );
  });

  it('prevents overlapping sweep executions', async () => {
    let resolveFirst!: () => void;
    const slowPromise = new Promise<{
      processedUsers: number;
      expiredRoles: number;
      demotedUsers: number;
    }>((resolve) => {
      resolveFirst = () =>
        resolve({ processedUsers: 1, expiredRoles: 1, demotedUsers: 1 });
    });

    const expireMock = vi.fn().mockReturnValue(slowPromise);
    const authService = {
      expireStaleRoles: expireMock,
    } as unknown as AuthorizationService;
    const configService = {
      get: vi.fn(() => false),
    } as unknown as ConfigService;
    const scheduler = new RoleExpirySchedulerService(
      authService,
      configService,
      new SchedulerRegistry(),
    );

    const first = scheduler.handleScheduledSweep();
    const second = scheduler.handleScheduledSweep();
    resolveFirst();
    await Promise.all([first, second]);

    expect(expireMock).toHaveBeenCalledTimes(1);
  });

  it('enforces ADMIN vs SUPER_ADMIN assignment boundaries', () => {
    const policy = new RoleAssignmentPolicy();

    expect(() =>
      policy.assertCanAssignRole({
        actorUserId: 'u1',
        actorRoleCodes: new Set(['ADMIN']),
        targetUserId: 'u1',
        targetRoleCode: 'BROKER',
      }),
    ).toThrow(ForbiddenException);

    expect(() =>
      policy.assertCanAssignRole({
        actorUserId: 'u1',
        actorRoleCodes: new Set(['ADMIN']),
        targetUserId: 'u2',
        targetRoleCode: 'SUPER_ADMIN',
      }),
    ).toThrow(ForbiddenException);

    expect(() =>
      policy.assertCanAssignRole({
        actorUserId: 'u1',
        actorRoleCodes: new Set(['ADMIN']),
        targetUserId: 'u2',
        targetRoleCode: 'BROKER',
      }),
    ).not.toThrow();
  });
});
