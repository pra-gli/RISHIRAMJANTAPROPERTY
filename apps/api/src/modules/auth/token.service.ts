import {
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  generateOpaqueToken,
  hmacSha256Hex,
} from '../../common/utils/crypto.util.js';
import { PrismaService } from '../../database/prisma/prisma.service.js';
import {
  AccountStatus,
  RefreshTokenStatus,
  SecurityEventType,
  SecuritySeverity,
  UserCategory,
} from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';

export interface AccessTokenPayload {
  sub: string;
  sid: string;
  cat: UserCategory;
  iat?: number;
  exp?: number;
}

export interface IssuedAuthTokens {
  accessToken: string;
  expiresIn: string;
  tokenType: 'Bearer';
  rawRefreshToken: string;
  csrfToken: string;
  sessionId: string;
  refreshExpiresAt: Date;
}

type RotateTxResult =
  | {
      kind: 'ROTATED';
      userId: string;
      sessionId: string;
      userCategory: UserCategory;
      rawRefreshToken: string;
      refreshExpiresAt: Date;
    }
  | { kind: 'INVALID' }
  | { kind: 'REUSE_DETECTED' }
  | { kind: 'EXPIRED' }
  | { kind: 'ACCOUNT_INACTIVE' };

@Injectable()
export class TokenService {
  private readonly jwtAccessSecret: string;
  private readonly jwtAccessExpiresIn: string;
  private readonly jwtIssuer: string;
  private readonly jwtAudience: string;
  private readonly refreshPepper: string;
  private readonly refreshTtlDays: number;

  constructor(
    @Inject(JwtService) private readonly jwtService: JwtService,
    @Inject(ConfigService) configService: ConfigService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {
    this.jwtAccessSecret =
      configService.get<string>('auth.jwtAccessSecret') ?? '';
    this.jwtAccessExpiresIn =
      configService.get<string>('auth.jwtAccessExpiresIn') ?? '15m';
    this.jwtIssuer = configService.get<string>('auth.jwtIssuer') ?? 'rrjp-api';
    this.jwtAudience =
      configService.get<string>('auth.jwtAudience') ?? 'rrjp-clients';
    this.refreshPepper =
      configService.get<string>('auth.refreshTokenPepper') ?? '';
    this.refreshTtlDays =
      configService.get<number>('auth.refreshTokenTtlDays') ?? 30;
  }

  async signAccessToken(payload: {
    userId: string;
    sessionId: string;
    userCategory: UserCategory;
  }): Promise<string> {
    return this.jwtService.signAsync(
      {
        sub: payload.userId,
        sid: payload.sessionId,
        cat: payload.userCategory,
      },
      {
        algorithm: 'HS256',
        secret: this.jwtAccessSecret,
        expiresIn: this
          .jwtAccessExpiresIn as `${number}${'s' | 'm' | 'h' | 'd'}`,
        issuer: this.jwtIssuer,
        audience: this.jwtAudience,
      },
    );
  }

  async verifyAccessToken(token: string): Promise<AccessTokenPayload> {
    return this.jwtService.verifyAsync<AccessTokenPayload>(token, {
      algorithms: ['HS256'],
      secret: this.jwtAccessSecret,
      issuer: this.jwtIssuer,
      audience: this.jwtAudience,
    });
  }

  async createSessionAndTokens(input: {
    userId: string;
    userCategory: UserCategory;
    deviceLabel?: string | null;
    userAgent?: string | null;
    ipAddress?: string | null;
  }): Promise<IssuedAuthTokens> {
    const rawRefreshToken = generateOpaqueToken(32);
    const csrfToken = generateOpaqueToken(24);
    const tokenHash = hmacSha256Hex(rawRefreshToken, this.refreshPepper);
    const now = new Date();
    const refreshExpiresAt = new Date(
      now.getTime() + this.refreshTtlDays * 86_400_000,
    );

    const session = await this.prisma.$transaction(async (tx) => {
      const createdSession = await tx.userSession.create({
        data: {
          userId: input.userId,
          deviceLabel: input.deviceLabel ?? null,
          userAgent: input.userAgent ?? null,
          ipAddress: input.ipAddress ?? null,
          expiresAt: refreshExpiresAt,
          lastUsedAt: now,
        },
      });

      await tx.refreshToken.create({
        data: {
          sessionId: createdSession.id,
          userId: input.userId,
          tokenFamilyId: createdSession.tokenFamilyId,
          tokenHash,
          status: RefreshTokenStatus.ACTIVE,
          expiresAt: refreshExpiresAt,
        },
      });

      return createdSession;
    });

    const accessToken = await this.signAccessToken({
      userId: input.userId,
      sessionId: session.id,
      userCategory: input.userCategory,
    });

    return {
      accessToken,
      expiresIn: this.jwtAccessExpiresIn,
      tokenType: 'Bearer',
      rawRefreshToken,
      csrfToken,
      sessionId: session.id,
      refreshExpiresAt,
    };
  }

  async rotateRefreshToken(input: {
    rawRefreshToken: string;
    ipAddress?: string | null;
    userAgent?: string | null;
  }): Promise<IssuedAuthTokens> {
    const presentedHash = hmacSha256Hex(
      input.rawRefreshToken,
      this.refreshPepper,
    );
    const now = new Date();

    const result: RotateTxResult = await this.prisma.$transaction(
      async (tx) => {
        const tokenRows = await tx.$queryRaw<
          Array<{
            id: string;
            session_id: string;
            user_id: string;
            token_family_id: string;
            status: RefreshTokenStatus;
            expires_at: Date;
          }>
        >`
          SELECT id, session_id, user_id, token_family_id, status, expires_at
          FROM app.refresh_tokens
          WHERE token_hash = ${presentedHash}
          FOR UPDATE
        `;

        const token = tokenRows[0];
        if (!token) {
          return { kind: 'INVALID' };
        }

        const sessionRows = await tx.$queryRaw<
          Array<{
            id: string;
            expires_at: Date;
            revoked_at: Date | null;
          }>
        >`
          SELECT id, expires_at, revoked_at
          FROM app.user_sessions
          WHERE id = ${token.session_id}::uuid
          FOR UPDATE
        `;

        const session = sessionRows[0];
        const userRows = await tx.$queryRaw<
          Array<{
            id: string;
            user_category: UserCategory;
            status: AccountStatus;
            deleted_at: Date | null;
          }>
        >`
          SELECT id, user_category, status, deleted_at
          FROM app.users
          WHERE id = ${token.user_id}::uuid
          FOR UPDATE
        `;

        const user = userRows[0];

        // Strict single-use detection: any rotated or revoked token triggers family revocation.
        if (
          token.status === RefreshTokenStatus.ROTATED ||
          token.status === RefreshTokenStatus.REVOKED ||
          !session ||
          session.revoked_at !== null
        ) {
          await tx.refreshToken.updateMany({
            where: {
              tokenFamilyId: token.token_family_id,
              status: RefreshTokenStatus.ACTIVE,
            },
            data: {
              status: RefreshTokenStatus.REVOKED,
              revokedAt: now,
              revokeReason: 'REUSE_DETECTED',
            },
          });

          if (session && session.revoked_at === null) {
            await tx.userSession.update({
              where: { id: session.id },
              data: {
                revokedAt: now,
                revokeReason: 'REUSE_DETECTED',
              },
            });
          }

          await this.auditService.logSecurityEvent(
            {
              userId: token.user_id,
              eventType: SecurityEventType.REFRESH_TOKEN_REUSE_DETECTED,
              severity: SecuritySeverity.HIGH,
              description:
                'Previously rotated or revoked refresh token was presented; entire token family revoked.',
              metadata: {
                tokenFamilyId: token.token_family_id,
                sessionId: token.session_id,
                presentedTokenId: token.id,
              },
              ipAddress: input.ipAddress ?? null,
            },
            tx,
          );

          return { kind: 'REUSE_DETECTED' };
        }

        if (token.expires_at <= now || session.expires_at <= now) {
          await tx.refreshToken.update({
            where: { id: token.id },
            data: {
              status: RefreshTokenStatus.EXPIRED,
            },
          });

          if (session.expires_at <= now) {
            await tx.userSession.update({
              where: { id: session.id },
              data: {
                revokedAt: now,
                revokeReason: 'SESSION_EXPIRED',
              },
            });
          }

          return { kind: 'EXPIRED' };
        }

        if (
          !user ||
          user.deleted_at !== null ||
          user.status !== AccountStatus.ACTIVE
        ) {
          await tx.refreshToken.updateMany({
            where: {
              sessionId: session.id,
              status: RefreshTokenStatus.ACTIVE,
            },
            data: {
              status: RefreshTokenStatus.REVOKED,
              revokedAt: now,
              revokeReason: 'ACCOUNT_INACTIVE',
            },
          });
          await tx.userSession.update({
            where: { id: session.id },
            data: {
              revokedAt: now,
              revokeReason: 'ACCOUNT_INACTIVE',
            },
          });

          return { kind: 'ACCOUNT_INACTIVE' };
        }

        const rawNextToken = generateOpaqueToken(32);
        const nextHash = hmacSha256Hex(rawNextToken, this.refreshPepper);
        const nextExpiresAt = session.expires_at;

        const createdNext = await tx.refreshToken.create({
          data: {
            sessionId: session.id,
            userId: user.id,
            tokenFamilyId: token.token_family_id,
            tokenHash: nextHash,
            parentTokenId: token.id,
            status: RefreshTokenStatus.ACTIVE,
            expiresAt: nextExpiresAt,
          },
        });

        await tx.refreshToken.update({
          where: { id: token.id },
          data: {
            status: RefreshTokenStatus.ROTATED,
            usedAt: now,
            replacedByTokenId: createdNext.id,
          },
        });

        await tx.userSession.update({
          where: { id: session.id },
          data: {
            lastUsedAt: now,
            ...(input.ipAddress ? { ipAddress: input.ipAddress } : {}),
            ...(input.userAgent ? { userAgent: input.userAgent } : {}),
          },
        });

        return {
          kind: 'ROTATED',
          userId: user.id,
          sessionId: session.id,
          userCategory: user.user_category,
          rawRefreshToken: rawNextToken,
          refreshExpiresAt: nextExpiresAt,
        };
      },
    );

    if (result.kind === 'INVALID' || result.kind === 'EXPIRED') {
      throw new UnauthorizedException('Refresh token is invalid or expired.');
    }

    if (result.kind === 'REUSE_DETECTED') {
      throw new UnauthorizedException(
        'Refresh token reuse detected. Session has been revoked.',
      );
    }

    if (result.kind === 'ACCOUNT_INACTIVE') {
      throw new ForbiddenException('Account is not active.');
    }

    const accessToken = await this.signAccessToken({
      userId: result.userId,
      sessionId: result.sessionId,
      userCategory: result.userCategory,
    });

    return {
      accessToken,
      expiresIn: this.jwtAccessExpiresIn,
      tokenType: 'Bearer',
      rawRefreshToken: result.rawRefreshToken,
      csrfToken: generateOpaqueToken(24),
      sessionId: result.sessionId,
      refreshExpiresAt: result.refreshExpiresAt,
    };
  }

  async revokeSessionByRefreshToken(
    rawRefreshToken: string,
    reason = 'USER_LOGOUT',
  ): Promise<string | null> {
    const tokenHash = hmacSha256Hex(rawRefreshToken, this.refreshPepper);
    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      const token = await tx.refreshToken.findUnique({
        where: { tokenHash },
        select: { id: true, sessionId: true, userId: true },
      });

      if (!token) {
        return null;
      }

      await tx.userSession.updateMany({
        where: {
          id: token.sessionId,
          revokedAt: null,
        },
        data: {
          revokedAt: now,
          revokeReason: reason,
        },
      });

      await tx.refreshToken.updateMany({
        where: {
          sessionId: token.sessionId,
          status: RefreshTokenStatus.ACTIVE,
        },
        data: {
          status: RefreshTokenStatus.REVOKED,
          revokedAt: now,
          revokeReason: reason,
        },
      });

      return token.userId;
    });
  }
}
