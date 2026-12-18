import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import {
  maskIdentifier,
  normalizeEmail,
  normalizeLoginIdentifier,
  normalizePhoneToE164,
} from '../../common/utils/phone.util.js';
import { PrismaService } from '../../database/prisma/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import {
  AccountMode,
  AccountStatus,
  RefreshTokenStatus,
  SecurityEventType,
  SecuritySeverity,
  UserCategory,
  VerificationPurpose,
} from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import type { VerificationDispatchPayload } from '../verification/delivery/verification-delivery.interface.js';
import { VerificationService } from '../verification/verification.service.js';
import type {
  ForgotPasswordDto,
  ResetPasswordDto,
} from './dto/password-reset.dto.js';
import type { LoginDto } from './dto/login.dto.js';
import type { RegisterDto } from './dto/register.dto.js';
import type {
  ChangePasswordDto,
  ResendVerificationDto,
  VerifyEmailDto,
  VerifyPhoneDto,
} from './dto/verification.dto.js';
import { PasswordService } from './password.service.js';
import { type IssuedAuthTokens, TokenService } from './token.service.js';

const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MINUTES = 15;
const EMAIL_VERIFY_TTL_MINUTES = 60 * 24;
const PHONE_OTP_TTL_MINUTES = 10;
const PASSWORD_RESET_TTL_MINUTES = 30;

export interface RequestMeta {
  ipAddress?: string | null;
  userAgent?: string | null;
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PasswordService) private readonly passwordService: PasswordService,
    @Inject(TokenService) private readonly tokenService: TokenService,
    @Inject(VerificationService)
    private readonly verificationService: VerificationService,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  async register(dto: RegisterDto, meta: RequestMeta) {
    const email = dto.email ? normalizeEmail(dto.email) : null;
    const phoneE164 = dto.phone ? normalizePhoneToE164(dto.phone) : null;

    if (!email && !phoneE164) {
      throw new BadRequestException(
        'Provide at least an email address or a phone number.',
      );
    }

    const fullName = dto.fullName.trim();
    const fullNameNepali = dto.fullNameNepali?.trim() || null;
    const passwordHash = await this.passwordService.hashPassword(dto.password);

    let createdUser;
    const pendingDispatches: VerificationDispatchPayload[] = [];

    try {
      createdUser = await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            email,
            phoneE164,
            passwordHash,
            userCategory: UserCategory.CUSTOMER,
            status: AccountStatus.PENDING_VERIFICATION,
            profile: {
              create: {
                fullName,
                fullNameNepali,
                activeMode: dto.preferredMode ?? AccountMode.BUYER,
                preferredLanguage: dto.preferredLanguage?.trim() || 'en',
              },
            },
          },
          select: {
            id: true,
            email: true,
            phoneE164: true,
            userCategory: true,
            status: true,
            emailVerifiedAt: true,
            phoneVerifiedAt: true,
            createdAt: true,
            profile: {
              select: {
                fullName: true,
                fullNameNepali: true,
                activeMode: true,
                preferredLanguage: true,
              },
            },
          },
        });

        if (email) {
          pendingDispatches.push(
            await this.verificationService.createTokenInTx(
              {
                userId: user.id,
                purpose: VerificationPurpose.EMAIL_VERIFY,
                target: email,
                ttlMinutes: EMAIL_VERIFY_TTL_MINUTES,
              },
              tx,
            ),
          );
        }

        if (phoneE164) {
          pendingDispatches.push(
            await this.verificationService.createTokenInTx(
              {
                userId: user.id,
                purpose: VerificationPurpose.PHONE_VERIFY,
                target: phoneE164,
                ttlMinutes: PHONE_OTP_TTL_MINUTES,
                isOtp: true,
              },
              tx,
            ),
          );
        }

        await this.auditService.logAction(
          {
            actorUserId: user.id,
            action: 'USER_REGISTERED',
            targetType: 'User',
            targetId: user.id,
            ipAddress: meta.ipAddress ?? null,
            userAgent: meta.userAgent ?? null,
          },
          tx,
        );

        return user;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'An account with the provided email or phone number already exists.',
        );
      }
      throw error;
    }

    // Dispatch verification messages strictly after transaction commit.
    await this.verificationService.dispatchPayloads(pendingDispatches);

    return {
      message:
        'Registration successful. Verify your email or phone number to activate your account.',
      user: createdUser,
    };
  }

  async login(
    dto: LoginDto,
    meta: RequestMeta,
  ): Promise<{
    tokens: IssuedAuthTokens;
    user: {
      id: string;
      email: string | null;
      phoneE164: string | null;
      userCategory: UserCategory;
      status: AccountStatus;
      emailVerifiedAt: Date | null;
      phoneVerifiedAt: Date | null;
      profile: {
        fullName: string;
        fullNameNepali: string | null;
        activeMode: AccountMode;
        preferredLanguage: string;
      } | null;
    };
  }> {
    const normalized = normalizeLoginIdentifier(dto.identifier);
    const maskedId = maskIdentifier(normalized.value);
    const now = new Date();

    const user = await this.prisma.user.findFirst({
      where: {
        deletedAt: null,
        ...(normalized.type === 'email'
          ? { email: normalized.value }
          : { phoneE164: normalized.value }),
      },
      select: {
        id: true,
        email: true,
        phoneE164: true,
        passwordHash: true,
        userCategory: true,
        status: true,
        emailVerifiedAt: true,
        phoneVerifiedAt: true,
        failedLoginAttempts: true,
        lockedUntil: true,
        profile: {
          select: {
            fullName: true,
            fullNameNepali: true,
            activeMode: true,
            preferredLanguage: true,
          },
        },
      },
    });

    if (!user) {
      await this.auditService.logLoginAttempt({
        identifier: maskedId,
        success: false,
        failureReason: 'INVALID_CREDENTIALS',
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
      });
      throw new UnauthorizedException('Invalid credentials.');
    }

    if (user.lockedUntil && user.lockedUntil > now) {
      await this.auditService.logLoginAttempt({
        userId: user.id,
        identifier: maskedId,
        success: false,
        failureReason: 'ACCOUNT_LOCKED',
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
      });
      throw new HttpException(
        'Account is temporarily locked due to repeated failed login attempts.',
        HttpStatus.LOCKED,
      );
    }

    const passwordValid = await this.passwordService.verifyPassword(
      user.passwordHash,
      dto.password,
    );

    if (!passwordValid) {
      const { lockedOut } = await this.prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<
          Array<{
            id: string;
            failed_login_attempts: number;
            locked_until: Date | null;
          }>
        >`
          SELECT id, failed_login_attempts, locked_until
          FROM app.users
          WHERE id = ${user.id}::uuid
          FOR UPDATE
        `;

        const lockedUser = lockedRows[0];
        if (lockedUser?.locked_until && lockedUser.locked_until > now) {
          await this.auditService.logLoginAttempt(
            {
              userId: user.id,
              identifier: maskedId,
              success: false,
              failureReason: 'ACCOUNT_LOCKED',
              ipAddress: meta.ipAddress ?? null,
              userAgent: meta.userAgent ?? null,
            },
            tx,
          );
          return { lockedOut: true };
        }

        const nextAttempts = (lockedUser?.failed_login_attempts ?? 0) + 1;
        const shouldLock = nextAttempts >= MAX_FAILED_LOGINS;
        const lockedUntil = shouldLock
          ? new Date(now.getTime() + LOCKOUT_MINUTES * 60_000)
          : null;

        await tx.user.update({
          where: { id: user.id },
          data: {
            failedLoginAttempts: nextAttempts,
            lockedUntil,
          },
        });

        await this.auditService.logLoginAttempt(
          {
            userId: user.id,
            identifier: maskedId,
            success: false,
            failureReason: shouldLock ? 'LOCKOUT_TRIGGERED' : 'BAD_PASSWORD',
            ipAddress: meta.ipAddress ?? null,
            userAgent: meta.userAgent ?? null,
          },
          tx,
        );

        if (shouldLock) {
          await this.auditService.logSecurityEvent(
            {
              userId: user.id,
              eventType: SecurityEventType.LOGIN_LOCKOUT,
              severity: SecuritySeverity.MEDIUM,
              description: `Account temporarily locked for ${LOCKOUT_MINUTES} minutes after ${nextAttempts} failed login attempts.`,
              ipAddress: meta.ipAddress ?? null,
            },
            tx,
          );
        }

        return { lockedOut: shouldLock };
      });

      if (lockedOut) {
        throw new HttpException(
          'Account is temporarily locked due to repeated failed login attempts.',
          HttpStatus.LOCKED,
        );
      }

      throw new UnauthorizedException('Invalid credentials.');
    }

    if (user.status === AccountStatus.PENDING_VERIFICATION) {
      await this.auditService.logLoginAttempt({
        userId: user.id,
        identifier: maskedId,
        success: false,
        failureReason: 'ACCOUNT_NOT_VERIFIED',
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
      });
      throw new ForbiddenException({
        message: 'Account verification required before login.',
        error: 'ACCOUNT_NOT_VERIFIED',
      });
    }

    if (user.status !== AccountStatus.ACTIVE) {
      await this.auditService.logLoginAttempt({
        userId: user.id,
        identifier: maskedId,
        success: false,
        failureReason: `STATUS_${user.status}`,
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
      });
      throw new ForbiddenException('Account is not active.');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          failedLoginAttempts: 0,
          lockedUntil: null,
          lastLoginAt: now,
        },
      });

      await this.auditService.logLoginAttempt(
        {
          userId: user.id,
          identifier: maskedId,
          success: true,
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
        },
        tx,
      );
    });

    const tokens = await this.tokenService.createSessionAndTokens({
      userId: user.id,
      userCategory: user.userCategory,
      deviceLabel: dto.deviceLabel?.trim() || null,
      userAgent: meta.userAgent ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return {
      tokens,
      user: {
        id: user.id,
        email: user.email,
        phoneE164: user.phoneE164,
        userCategory: user.userCategory,
        status: user.status,
        emailVerifiedAt: user.emailVerifiedAt,
        phoneVerifiedAt: user.phoneVerifiedAt,
        profile: user.profile,
      },
    };
  }

  async refresh(
    rawRefreshToken: string | undefined,
    meta: RequestMeta,
  ): Promise<IssuedAuthTokens> {
    if (!rawRefreshToken) {
      throw new UnauthorizedException('Refresh token cookie is missing.');
    }
    return this.tokenService.rotateRefreshToken({
      rawRefreshToken,
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
    });
  }

  async logout(
    rawRefreshToken: string | undefined,
    meta: RequestMeta,
  ): Promise<void> {
    if (!rawRefreshToken) {
      return;
    }

    const userId = await this.tokenService.revokeSessionByRefreshToken(
      rawRefreshToken,
      'USER_LOGOUT',
    );

    if (userId) {
      await this.auditService.logAction({
        actorUserId: userId,
        action: 'USER_LOGOUT',
        targetType: 'UserSession',
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
      });
    }
  }

  async verifyEmail(dto: VerifyEmailDto, meta: RequestMeta) {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const consumed = await this.verificationService.consumeOpaqueToken(
        VerificationPurpose.EMAIL_VERIFY,
        dto.token,
        tx,
      );

      const user = await tx.user.findUnique({
        where: { id: consumed.userId },
        select: { id: true, email: true, status: true, deletedAt: true },
      });

      if (!user || user.deletedAt !== null || user.email !== consumed.target) {
        throw new BadRequestException(
          'Email verification target does not match account.',
        );
      }

      await tx.user.update({
        where: { id: user.id },
        data: {
          emailVerifiedAt: now,
          ...(user.status === AccountStatus.PENDING_VERIFICATION
            ? { status: AccountStatus.ACTIVE }
            : {}),
        },
      });

      await this.auditService.logAction(
        {
          actorUserId: user.id,
          action: 'EMAIL_VERIFIED',
          targetType: 'User',
          targetId: user.id,
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
        },
        tx,
      );
    });

    return { message: 'Email verified successfully.' };
  }

  async verifyPhone(dto: VerifyPhoneDto, meta: RequestMeta) {
    const phoneE164 = normalizePhoneToE164(dto.phone);
    const now = new Date();

    await this.verificationService.verifyAndConsumePhoneOtp(
      phoneE164,
      dto.otp,
      async (tx, consumed) => {
        const user = await tx.user.findUnique({
          where: { id: consumed.userId },
          select: { id: true, phoneE164: true, status: true, deletedAt: true },
        });

        if (
          !user ||
          user.deletedAt !== null ||
          user.phoneE164 !== consumed.target
        ) {
          throw new BadRequestException(
            'Phone verification target does not match account.',
          );
        }

        await tx.user.update({
          where: { id: user.id },
          data: {
            phoneVerifiedAt: now,
            ...(user.status === AccountStatus.PENDING_VERIFICATION
              ? { status: AccountStatus.ACTIVE }
              : {}),
          },
        });

        await this.auditService.logAction(
          {
            actorUserId: user.id,
            action: 'PHONE_VERIFIED',
            targetType: 'User',
            targetId: user.id,
            ipAddress: meta.ipAddress ?? null,
            userAgent: meta.userAgent ?? null,
          },
          tx,
        );
      },
    );

    return { message: 'Phone verified successfully.' };
  }

  async resendVerification(dto: ResendVerificationDto) {
    const normalized = normalizeLoginIdentifier(dto.identifier);

    const user = await this.prisma.user.findFirst({
      where: {
        deletedAt: null,
        ...(normalized.type === 'email'
          ? { email: normalized.value }
          : { phoneE164: normalized.value }),
      },
      select: {
        id: true,
        email: true,
        phoneE164: true,
        emailVerifiedAt: true,
        phoneVerifiedAt: true,
      },
    });

    if (user) {
      if (normalized.type === 'email' && user.email && !user.emailVerifiedAt) {
        await this.verificationService.issueToken({
          userId: user.id,
          purpose: VerificationPurpose.EMAIL_VERIFY,
          target: user.email,
          ttlMinutes: EMAIL_VERIFY_TTL_MINUTES,
        });
      } else if (
        normalized.type === 'phone' &&
        user.phoneE164 &&
        !user.phoneVerifiedAt
      ) {
        await this.verificationService.issueToken({
          userId: user.id,
          purpose: VerificationPurpose.PHONE_VERIFY,
          target: user.phoneE164,
          ttlMinutes: PHONE_OTP_TTL_MINUTES,
          isOtp: true,
        });
      }
    }

    return {
      message:
        'If an unverified account matches the provided identifier, a new verification message has been dispatched.',
    };
  }

  async forgotPassword(dto: ForgotPasswordDto) {
    const normalized = normalizeLoginIdentifier(dto.identifier);

    const user = await this.prisma.user.findFirst({
      where: {
        deletedAt: null,
        status: AccountStatus.ACTIVE,
        ...(normalized.type === 'email'
          ? { email: normalized.value }
          : { phoneE164: normalized.value }),
      },
      select: { id: true },
    });

    if (user) {
      await this.verificationService.issueToken({
        userId: user.id,
        purpose: VerificationPurpose.PASSWORD_RESET,
        target: normalized.value,
        ttlMinutes: PASSWORD_RESET_TTL_MINUTES,
      });
    }

    return {
      message:
        'If an active account matches the provided identifier, password reset instructions have been dispatched.',
    };
  }

  async resetPassword(dto: ResetPasswordDto, meta: RequestMeta) {
    const newHash = await this.passwordService.hashPassword(dto.newPassword);
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      const consumed = await this.verificationService.consumeOpaqueToken(
        VerificationPurpose.PASSWORD_RESET,
        dto.token,
        tx,
      );

      const user = await tx.user.findUnique({
        where: { id: consumed.userId },
        select: { id: true, deletedAt: true },
      });

      if (!user || user.deletedAt !== null) {
        throw new BadRequestException('Reset token is invalid or expired.');
      }

      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash: newHash,
          passwordChangedAt: now,
          failedLoginAttempts: 0,
          lockedUntil: null,
        },
      });

      await tx.userSession.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: now, revokeReason: 'PASSWORD_RESET' },
      });

      await tx.refreshToken.updateMany({
        where: { userId: user.id, status: RefreshTokenStatus.ACTIVE },
        data: {
          status: RefreshTokenStatus.REVOKED,
          revokedAt: now,
          revokeReason: 'PASSWORD_RESET',
        },
      });

      await this.auditService.logSecurityEvent(
        {
          userId: user.id,
          eventType: SecurityEventType.PASSWORD_RESET_COMPLETED,
          severity: SecuritySeverity.MEDIUM,
          description:
            'Password reset completed and all active sessions revoked.',
          ipAddress: meta.ipAddress ?? null,
        },
        tx,
      );

      await this.auditService.logAction(
        {
          actorUserId: user.id,
          action: 'PASSWORD_RESET',
          targetType: 'User',
          targetId: user.id,
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
        },
        tx,
      );
    });

    return { message: 'Password has been reset successfully.' };
  }

  async changePassword(
    userId: string,
    dto: ChangePasswordDto,
    meta: RequestMeta,
  ) {
    if (dto.currentPassword === dto.newPassword) {
      throw new BadRequestException(
        'New password must be different from your current password.',
      );
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, passwordHash: true, deletedAt: true },
    });

    if (!user || user.deletedAt !== null) {
      throw new UnauthorizedException('User account not found.');
    }

    const valid = await this.passwordService.verifyPassword(
      user.passwordHash,
      dto.currentPassword,
    );
    if (!valid) {
      throw new UnauthorizedException('Current password is incorrect.');
    }

    const newHash = await this.passwordService.hashPassword(dto.newPassword);
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM app.users WHERE id = ${userId}::uuid FOR UPDATE
      `;

      await tx.user.update({
        where: { id: userId },
        data: {
          passwordHash: newHash,
          passwordChangedAt: now,
        },
      });

      // Revoke ALL active sessions (including current session) so re-authentication is required.
      await tx.userSession.updateMany({
        where: {
          userId,
          revokedAt: null,
        },
        data: {
          revokedAt: now,
          revokeReason: 'PASSWORD_CHANGED',
        },
      });

      await tx.refreshToken.updateMany({
        where: {
          userId,
          status: RefreshTokenStatus.ACTIVE,
        },
        data: {
          status: RefreshTokenStatus.REVOKED,
          revokedAt: now,
          revokeReason: 'PASSWORD_CHANGED',
        },
      });

      await this.auditService.logAction(
        {
          actorUserId: userId,
          action: 'PASSWORD_CHANGED',
          targetType: 'User',
          targetId: userId,
          metadata: { allSessionsRevoked: true },
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
        },
        tx,
      );
    });

    return {
      message:
        'Password updated successfully. All sessions have been revoked; please sign in again.',
      reauthenticationRequired: true,
    };
  }
}
