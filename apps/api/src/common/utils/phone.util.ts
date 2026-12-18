import { BadRequestException } from '@nestjs/common';
import { parsePhoneNumberFromString } from 'libphonenumber-js';

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function normalizePhoneToE164(rawPhone: string): string {
  const trimmed = rawPhone.trim();
  const parsed = parsePhoneNumberFromString(trimmed, 'NP');

  if (!parsed || !parsed.isValid()) {
    throw new BadRequestException(
      'Invalid phone number. Provide a valid Nepali (+977) or international phone number.',
    );
  }

  return parsed.number;
}

export function looksLikeEmail(identifier: string): boolean {
  return identifier.includes('@');
}

export function normalizeLoginIdentifier(identifier: string): {
  type: 'email' | 'phone';
  value: string;
} {
  const trimmed = identifier.trim();
  if (!trimmed) {
    throw new BadRequestException('Login identifier is required.');
  }

  if (looksLikeEmail(trimmed)) {
    return { type: 'email', value: normalizeEmail(trimmed) };
  }

  return { type: 'phone', value: normalizePhoneToE164(trimmed) };
}

export function maskIdentifier(identifier: string): string {
  const trimmed = identifier.trim();
  if (trimmed.includes('@')) {
    const [local, domain] = trimmed.split('@');
    const prefix = local ? local.slice(0, 2) : '*';
    return `${prefix}***@${domain ?? ''}`;
  }
  if (trimmed.length > 4) {
    return `${trimmed.slice(0, 4)}***${trimmed.slice(-2)}`;
  }
  return '***';
}
