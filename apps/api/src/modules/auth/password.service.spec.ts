import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { PasswordService } from './password.service.js';

describe('PasswordService', () => {
  const service = new PasswordService();

  it('hashes and verifies strong passwords with Argon2id', async () => {
    const hash = await service.hashPassword('StrongPass123');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    await expect(service.verifyPassword(hash, 'StrongPass123')).resolves.toBe(
      true,
    );
    await expect(service.verifyPassword(hash, 'WrongPass123')).resolves.toBe(
      false,
    );
  });

  it('rejects weak passwords', async () => {
    await expect(service.hashPassword('short')).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.hashPassword('alllowercase123')).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.hashPassword('NoDigitsHere')).rejects.toThrow(
      BadRequestException,
    );
  });
});
