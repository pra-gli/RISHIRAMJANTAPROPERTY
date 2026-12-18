import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  maskIdentifier,
  normalizeEmail,
  normalizeLoginIdentifier,
  normalizePhoneToE164,
} from './phone.util.js';

describe('phone.util', () => {
  it('normalizes Nepal mobile numbers to E.164', () => {
    expect(normalizePhoneToE164('9841234567')).toBe('+9779841234567');
    expect(normalizePhoneToE164('+977 980-1234567')).toBe('+9779801234567');
  });

  it('normalizes international numbers in E.164 format', () => {
    expect(normalizePhoneToE164('+1 415 555 2671')).toBe('+14155552671');
  });

  it('rejects invalid phone numbers', () => {
    expect(() => normalizePhoneToE164('12345')).toThrow(BadRequestException);
  });

  it('normalizes email and login identifiers', () => {
    expect(normalizeEmail('  Test.User@Example.COM ')).toBe(
      'test.user@example.com',
    );
    expect(normalizeLoginIdentifier('User@Example.COM')).toEqual({
      type: 'email',
      value: 'user@example.com',
    });
    expect(normalizeLoginIdentifier('9841234567')).toEqual({
      type: 'phone',
      value: '+9779841234567',
    });
  });

  it('masks identifiers safely for login history', () => {
    expect(maskIdentifier('ram@example.com')).toBe('ra***@example.com');
    expect(maskIdentifier('+9779841234567')).toBe('+977***67');
  });
});
