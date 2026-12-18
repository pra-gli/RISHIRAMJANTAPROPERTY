import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  generateNumericOtp,
  generateOpaqueToken,
  hmacSha256Hex,
  timingSafeEqualHex,
} from '../../common/utils/crypto.util.js';
import { PrismaService } from '../../database/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { VerificationPurpose } from '../../generated/prisma/enums.js';
import {
  VERIFICATION_DELIVERY,
  type VerificationDeliveryPort,
  type VerificationDispatchPayload,
} from './delivery/verification-delivery.interface.js';

export const MAX_OTP_ATTEMPTS = 5;

export interface IssueVerificationInput {
  userId: string;
  purpose: VerificationPurpose;
  target: string;
  ttlMinutes: number;
  isOtp?: boolean;
}

@Injectable()
export class VerificationService {
  private readonly pepper: string;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ConfigService) configService: ConfigService,
    @Inject(VERIFICATION_DELIVERY)
    private readonly delivery: VerificationDeliveryPort,
  ) {
    const pepper = configService.get<string>('auth.refreshTokenPepper');
    if (!pepper) {
      throw new Error('auth.refreshTokenPepper is not configured');
    }
    this.pepper = pepper;
  }

  /**
   * Persists a hashed verification token inside the caller's transaction
   * and returns the dispatch payload to send ONLY after transaction commit.
   */
  async createTokenInTx(
    input: IssueVerificationInput,
    tx: Prisma.TransactionClient,
  ): Promise<VerificationDispatchPayload> {
    const rawSecret = input.isOtp
      ? generateNumericOtp(6)
      : generateOpaqueToken(32);
    const tokenHash = hmacSha256Hex(rawSecret, this.pepper);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + input.ttlMinutes * 60_000);

    await tx.verificationToken.updateMany({
      where: {
        userId: input.userId,
        purpose: input.purpose,
        consumedAt: null,
      },
      data: {
        consumedAt: now,
      },
    });

    await tx.verificationToken.create({
      data: {
        userId: input.userId,
        purpose: input.purpose,
        target: input.target,
        tokenHash,
        expiresAt,
      },
    });

    return {
      userId: input.userId,
      purpose: input.purpose,
      target: input.target,
      tokenOrOtp: rawSecret,
      expiresAt,
    };
  }

  async dispatchPayloads(
    payloads: VerificationDispatchPayload[],
  ): Promise<void> {
    for (const payload of payloads) {
      await this.delivery.dispatch(payload);
    }
  }

  async issueToken(
    input: IssueVerificationInput,
  ): Promise<{ expiresAt: Date }> {
    const payload = await this.prisma.$transaction((tx) =>
      this.createTokenInTx(input, tx),
    );
    await this.dispatchPayloads([payload]);
    return { expiresAt: payload.expiresAt };
  }

  async consumeOpaqueToken(
    purpose: VerificationPurpose,
    rawToken: string,
    tx?: Prisma.TransactionClient,
  ): Promise<{ userId: string; target: string }> {
    const tokenHash = hmacSha256Hex(rawToken.trim(), this.pepper);
    const now = new Date();

    const executeConsume = async (client: Prisma.TransactionClient) => {
      const record = await client.verificationToken.findFirst({
        where: {
          purpose,
          tokenHash,
          consumedAt: null,
          expiresAt: { gt: now },
        },
        select: {
          id: true,
          userId: true,
          target: true,
        },
      });

      if (!record) {
        throw new BadRequestException(
          'Verification or reset token is invalid or expired.',
        );
      }

      const updated = await client.verificationToken.updateMany({
        where: {
          id: record.id,
          consumedAt: null,
        },
        data: {
          consumedAt: now,
        },
      });

      if (updated.count !== 1) {
        throw new BadRequestException(
          'Verification or reset token has already been used.',
        );
      }

      return { userId: record.userId, target: record.target };
    };

    if (tx) {
      return executeConsume(tx);
    }

    return this.prisma.$transaction((trx) => executeConsume(trx));
  }

  /**
   * Verifies a phone OTP atomically with FOR UPDATE locking.
   * Failed attempt increments are committed before throwing BadRequestException
   * so MAX_OTP_ATTEMPTS = 5 persists across requests and concurrent attempts.
   * On success, `onVerified` executes inside the same transaction so OTP
   * consumption and user activation remain atomic.
   */
  async verifyAndConsumePhoneOtp<T>(
    phoneE164: string,
    otp: string,
    onVerified: (
      tx: Prisma.TransactionClient,
      consumed: { userId: string; target: string },
    ) => Promise<T>,
  ): Promise<T> {
    const now = new Date();
    const candidateHash = hmacSha256Hex(otp.trim(), this.pepper);

    const outcome = await this.prisma.$transaction(
      async (tx): Promise<{ ok: true; value: T } | { ok: false }> => {
        const rows = await tx.$queryRaw<
          Array<{
            id: string;
            user_id: string;
            target: string;
            token_hash: string;
            attempts: number;
            expires_at: Date;
          }>
        >`
          SELECT id, user_id, target, token_hash, attempts, expires_at
          FROM app.verification_tokens
          WHERE purpose = ${VerificationPurpose.PHONE_VERIFY}::"app"."VerificationPurpose"
            AND target = ${phoneE164}
            AND consumed_at IS NULL
          ORDER BY created_at DESC
          LIMIT 1
          FOR UPDATE
        `;

        const record = rows[0];
        if (!record || record.expires_at <= now) {
          return { ok: false };
        }

        if (record.attempts >= MAX_OTP_ATTEMPTS) {
          await tx.verificationToken.update({
            where: { id: record.id },
            data: { consumedAt: now },
          });
          return { ok: false };
        }

        const matches = timingSafeEqualHex(candidateHash, record.token_hash);
        if (!matches) {
          const nextAttempts = record.attempts + 1;
          await tx.verificationToken.update({
            where: { id: record.id },
            data: {
              attempts: nextAttempts,
              ...(nextAttempts >= MAX_OTP_ATTEMPTS ? { consumedAt: now } : {}),
            },
          });
          // Return { ok: false } instead of throwing so the transaction commits
          // the incremented attempt counter before the caller throws 400.
          return { ok: false };
        }

        await tx.verificationToken.update({
          where: { id: record.id },
          data: { consumedAt: now },
        });

        const value = await onVerified(tx, {
          userId: record.user_id,
          target: record.target,
        });

        return { ok: true, value };
      },
    );

    if (!outcome.ok) {
      throw new BadRequestException(
        'Phone verification code is invalid or expired.',
      );
    }

    return outcome.value;
  }
}
