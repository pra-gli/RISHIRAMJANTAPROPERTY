import type { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../database/prisma/prisma.service.js';
import { UserCategory } from '../../generated/prisma/enums.js';
import type { AuditService } from '../audit/audit.service.js';
import { TokenService } from './token.service.js';

describe('TokenService JWT algorithm enforcement', () => {
  const secret = '0123456789abcdef0123456789abcdef0123456789abcdef';
  const jwtService = new JwtService({});

  const configService = {
    get: vi.fn((key: string) => {
      const map: Record<string, unknown> = {
        'auth.jwtAccessSecret': secret,
        'auth.jwtAccessExpiresIn': '15m',
        'auth.jwtIssuer': 'rrjp-api',
        'auth.jwtAudience': 'rrjp-clients',
        'auth.refreshTokenPepper': secret,
        'auth.refreshTokenTtlDays': 30,
      };
      return map[key];
    }),
  } as unknown as ConfigService;

  const tokenService = new TokenService(
    jwtService,
    configService,
    {} as PrismaService,
    {} as AuditService,
  );

  it('signs access JWT explicitly with HS256', async () => {
    const token = await tokenService.signAccessToken({
      userId: '11111111-1111-1111-1111-111111111111',
      sessionId: '22222222-2222-2222-2222-222222222222',
      userCategory: UserCategory.CUSTOMER,
    });

    const headerJson = Buffer.from(token.split('.')[0], 'base64url').toString(
      'utf8',
    );
    const header = JSON.parse(headerJson) as { alg: string };
    expect(header.alg).toBe('HS256');

    const verified = await tokenService.verifyAccessToken(token);
    expect(verified.sub).toBe('11111111-1111-1111-1111-111111111111');
  });

  it('rejects tokens signed with non-HS256 algorithms such as HS512 or alg=none', async () => {
    const hs512Token = await jwtService.signAsync(
      {
        sub: '11111111-1111-1111-1111-111111111111',
        sid: '22222222-2222-2222-2222-222222222222',
        cat: UserCategory.CUSTOMER,
      },
      {
        algorithm: 'HS512',
        secret,
        expiresIn: '15m',
        issuer: 'rrjp-api',
        audience: 'rrjp-clients',
      },
    );

    await expect(tokenService.verifyAccessToken(hs512Token)).rejects.toThrow();

    const noneHeader = Buffer.from(
      JSON.stringify({ alg: 'none', typ: 'JWT' }),
    ).toString('base64url');
    const nonePayload = Buffer.from(
      JSON.stringify({
        sub: '11111111-1111-1111-1111-111111111111',
        sid: '22222222-2222-2222-2222-222222222222',
        iss: 'rrjp-api',
        aud: 'rrjp-clients',
      }),
    ).toString('base64url');
    const noneToken = `${noneHeader}.${nonePayload}.`;

    await expect(tokenService.verifyAccessToken(noneToken)).rejects.toThrow();
  });
});
