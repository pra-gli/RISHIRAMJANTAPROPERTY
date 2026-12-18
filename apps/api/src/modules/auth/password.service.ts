import { BadRequestException, Injectable } from '@nestjs/common';
import argon2 from 'argon2';

@Injectable()
export class PasswordService {
  assertStrongPassword(password: string): void {
    if (password.length < 10 || password.length > 128) {
      throw new BadRequestException(
        'Password must be between 10 and 128 characters.',
      );
    }
    if (
      !/[a-z]/.test(password) ||
      !/[A-Z]/.test(password) ||
      !/\d/.test(password)
    ) {
      throw new BadRequestException(
        'Password must include at least one uppercase letter, one lowercase letter, and one digit.',
      );
    }
  }

  async hashPassword(plainPassword: string): Promise<string> {
    this.assertStrongPassword(plainPassword);
    return argon2.hash(plainPassword, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });
  }

  async verifyPassword(
    passwordHash: string,
    plainPassword: string,
  ): Promise<boolean> {
    if (!passwordHash || !plainPassword) {
      return false;
    }
    try {
      return await argon2.verify(passwordHash, plainPassword);
    } catch {
      return false;
    }
  }
}
