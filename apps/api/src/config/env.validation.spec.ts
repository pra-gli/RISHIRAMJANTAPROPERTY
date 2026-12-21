import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import configuration from './configuration.js';
import { validateEnv } from './env.validation.js';

const DUMMY_TEST_DB_URL =
  'postgresql://user:pass@127.0.0.1:5432/rishi_property_test';

function baseValidEnv(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    DATABASE_URL: DUMMY_TEST_DB_URL,
    JWT_ACCESS_SECRET: 'a'.repeat(32),
    REFRESH_TOKEN_PEPPER: 'b'.repeat(32),
    ...overrides,
  };
}

describe('Listing expiry scheduler configuration validation', () => {
  const originalDbUrl = process.env.DATABASE_URL;
  const originalInterval = process.env.LISTING_EXPIRY_SWEEP_INTERVAL_MS;
  const originalEnabled = process.env.LISTING_EXPIRY_SCHEDULER_ENABLED;

  beforeEach(() => {
    process.env.DATABASE_URL = DUMMY_TEST_DB_URL;
  });

  afterEach(() => {
    if (originalDbUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDbUrl;
    }
    if (originalInterval === undefined) {
      delete process.env.LISTING_EXPIRY_SWEEP_INTERVAL_MS;
    } else {
      process.env.LISTING_EXPIRY_SWEEP_INTERVAL_MS = originalInterval;
    }
    if (originalEnabled === undefined) {
      delete process.env.LISTING_EXPIRY_SCHEDULER_ENABLED;
    } else {
      process.env.LISTING_EXPIRY_SCHEDULER_ENABLED = originalEnabled;
    }
  });

  it('applies safe defaults when expiry scheduler variables are omitted or empty', () => {
    const validated = validateEnv(baseValidEnv());
    expect(validated.LISTING_EXPIRY_SWEEP_INTERVAL_MS).toBe(60_000);
    expect(validated.LISTING_EXPIRY_SCHEDULER_ENABLED).toBe(true);

    const validatedBlank = validateEnv(
      baseValidEnv({
        LISTING_EXPIRY_SWEEP_INTERVAL_MS: '   ',
        LISTING_EXPIRY_SCHEDULER_ENABLED: '',
      }),
    );
    expect(validatedBlank.LISTING_EXPIRY_SWEEP_INTERVAL_MS).toBe(60_000);
    expect(validatedBlank.LISTING_EXPIRY_SCHEDULER_ENABLED).toBe(true);

    delete process.env.LISTING_EXPIRY_SWEEP_INTERVAL_MS;
    delete process.env.LISTING_EXPIRY_SCHEDULER_ENABLED;
    const cfg = configuration();
    expect(cfg.properties.listingExpirySweepIntervalMs).toBe(60_000);
    expect(cfg.properties.listingExpirySchedulerEnabled).toBe(true);
  });

  it('accepts valid explicit interval bounds (1000..86400000) and disabled boolean values', () => {
    const minConfig = validateEnv(
      baseValidEnv({
        LISTING_EXPIRY_SWEEP_INTERVAL_MS: '1000',
        LISTING_EXPIRY_SCHEDULER_ENABLED: 'false',
      }),
    );
    expect(minConfig.LISTING_EXPIRY_SWEEP_INTERVAL_MS).toBe(1000);
    expect(minConfig.LISTING_EXPIRY_SCHEDULER_ENABLED).toBe(false);

    const maxConfig = validateEnv(
      baseValidEnv({
        LISTING_EXPIRY_SWEEP_INTERVAL_MS: 86_400_000,
        LISTING_EXPIRY_SCHEDULER_ENABLED: ' TRUE ',
      }),
    );
    expect(maxConfig.LISTING_EXPIRY_SWEEP_INTERVAL_MS).toBe(86_400_000);
    expect(maxConfig.LISTING_EXPIRY_SCHEDULER_ENABLED).toBe(true);

    process.env.LISTING_EXPIRY_SWEEP_INTERVAL_MS = '300000';
    process.env.LISTING_EXPIRY_SCHEDULER_ENABLED = 'false';
    const cfg = configuration();
    expect(cfg.properties.listingExpirySweepIntervalMs).toBe(300_000);
    expect(cfg.properties.listingExpirySchedulerEnabled).toBe(false);
  });

  it('rejects out-of-bounds, non-integer, or malformed interval values', () => {
    for (const invalidInterval of [
      '0',
      '999',
      '-1000',
      '86400001',
      '1500.5',
      '60000ms',
      'abc',
    ]) {
      expect(() =>
        validateEnv(
          baseValidEnv({ LISTING_EXPIRY_SWEEP_INTERVAL_MS: invalidInterval }),
        ),
      ).toThrow(/LISTING_EXPIRY_SWEEP_INTERVAL_MS/);
    }
  });

  it('strictly rejects malformed boolean strings instead of coercing them to true', () => {
    for (const invalidBool of ['yes', 'no', '1', '0', 'invalid', 'enabled']) {
      expect(() =>
        validateEnv(
          baseValidEnv({ LISTING_EXPIRY_SCHEDULER_ENABLED: invalidBool }),
        ),
      ).toThrow(/LISTING_EXPIRY_SCHEDULER_ENABLED/);

      process.env.LISTING_EXPIRY_SCHEDULER_ENABLED = invalidBool;
      expect(() => configuration()).toThrow(
        /Invalid boolean configuration value/,
      );
    }
  });

  it('validates Stage 3.4 bounded worker limits and rejects invalid bounds', () => {
    const valid = validateEnv(
      baseValidEnv({
        MEDIA_DOC_PROCESSING_CONCURRENCY: '2',
        PDF_CDR_CONCURRENCY: '1',
        MEDIA_PROCESSING_TIMEOUT_MS: '30000',
        PDF_CDR_TIMEOUT_MS: '45000',
        PDF_CDR_MAX_PAGE_RENDER_MS: '5000',
        PDF_CDR_MAX_TOTAL_RENDER_PIXELS: '60000000',
        UPLOAD_PROMOTION_LEASE_MS: '60000',
        UPLOAD_PROMOTION_MAX_ATTEMPTS: '3',
      }),
    );
    expect(valid.PDF_CDR_CONCURRENCY).toBe(1);
    expect(valid.MEDIA_DOC_PROCESSING_CONCURRENCY).toBe(2);

    expect(() =>
      validateEnv(baseValidEnv({ PDF_CDR_CONCURRENCY: '0' })),
    ).toThrow(/PDF_CDR_CONCURRENCY/);
    expect(() =>
      validateEnv(baseValidEnv({ PDF_CDR_CONCURRENCY: '9' })),
    ).toThrow(/PDF_CDR_CONCURRENCY/);
    expect(() =>
      validateEnv(baseValidEnv({ MEDIA_DOC_PROCESSING_CONCURRENCY: '99' })),
    ).toThrow(/MEDIA_DOC_PROCESSING_CONCURRENCY/);
    expect(() =>
      validateEnv(baseValidEnv({ PDF_CDR_MAX_TOTAL_RENDER_PIXELS: '100' })),
    ).toThrow(/PDF_CDR_MAX_TOTAL_RENDER_PIXELS/);
  });
});
