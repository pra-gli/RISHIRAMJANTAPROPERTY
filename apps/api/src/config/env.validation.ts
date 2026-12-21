import { plainToInstance, Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  MinLength,
  validateSync,
} from 'class-validator';

export enum Environment {
  Development = 'development',
  Test = 'test',
  Production = 'production',
}

function toBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return fallback;
}

function toStrictBooleanOrInvalid(value: unknown, fallback: boolean): unknown {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === '') {
      return fallback;
    }
    if (normalized === 'true') {
      return true;
    }
    if (normalized === 'false') {
      return false;
    }
  }
  return value;
}

function toStrictIntOrInvalid(value: unknown, fallback: number): unknown {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') {
      return fallback;
    }
    if (/^-?\d+$/.test(trimmed)) {
      return Number.parseInt(trimmed, 10);
    }
  }
  return value;
}

class EnvironmentVariables {
  @IsEnum(Environment)
  @IsOptional()
  NODE_ENV: Environment = Environment.Development;

  @IsString()
  @IsOptional()
  HOST = '127.0.0.1';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  @IsOptional()
  PORT = 3000;

  @IsString()
  @IsOptional()
  APP_NAME = 'Rishi Ram Janta Property API';

  @IsString()
  @IsOptional()
  APP_VERSION = '0.1.0';

  @IsString()
  @IsOptional()
  CORS_ORIGINS = 'http://localhost:3000,http://127.0.0.1:3000';

  @IsString()
  @IsOptional()
  DATABASE_URL?: string;

  @IsString()
  @IsOptional()
  POSTGRES_HOST = '127.0.0.1';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  @IsOptional()
  POSTGRES_PORT = 5432;

  @IsString()
  @IsOptional()
  POSTGRES_DB?: string;

  @IsString()
  @IsOptional()
  POSTGRES_USER?: string;

  @IsString()
  @IsOptional()
  POSTGRES_PASSWORD?: string;

  @IsString()
  @MinLength(32)
  JWT_ACCESS_SECRET!: string;

  @IsString()
  @IsOptional()
  JWT_ACCESS_EXPIRES_IN = '15m';

  @IsString()
  @MinLength(32)
  REFRESH_TOKEN_PEPPER!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  @IsOptional()
  REFRESH_TOKEN_TTL_DAYS = 30;

  @Transform(({ value }) => toBoolean(value, false))
  @IsBoolean()
  @IsOptional()
  COOKIE_SECURE = false;

  @Type(() => Number)
  @IsInt()
  @Min(1000)
  @Max(86_400_000)
  @IsOptional()
  ROLE_EXPIRY_SWEEP_INTERVAL_MS = 60_000;

  @Transform(({ value }) => toBoolean(value, true))
  @IsBoolean()
  @IsOptional()
  ROLE_EXPIRY_SCHEDULER_ENABLED = true;

  @Transform(({ obj, key }) =>
    toStrictIntOrInvalid((obj as Record<string, unknown>)[key], 60_000),
  )
  @IsInt()
  @Min(1000)
  @Max(86_400_000)
  @IsOptional()
  LISTING_EXPIRY_SWEEP_INTERVAL_MS = 60_000;

  @Transform(({ obj, key }) =>
    toStrictBooleanOrInvalid((obj as Record<string, unknown>)[key], true),
  )
  @IsBoolean()
  @IsOptional()
  LISTING_EXPIRY_SCHEDULER_ENABLED: boolean = true;

  @IsString()
  @IsOptional()
  RUNTIME_DATABASE_URL?: string;

  @IsString()
  @IsOptional()
  MIGRATOR_DATABASE_URL?: string;

  @IsString()
  @IsOptional()
  S3_ENDPOINT?: string;

  @IsString()
  @IsOptional()
  S3_REGION?: string;

  @Transform(({ obj, key }) =>
    toStrictBooleanOrInvalid((obj as Record<string, unknown>)[key], true),
  )
  @IsBoolean()
  @IsOptional()
  S3_FORCE_PATH_STYLE: boolean = true;

  @IsString()
  @IsOptional()
  S3_STAGING_BUCKET?: string;

  @IsString()
  @IsOptional()
  S3_MEDIA_BUCKET?: string;

  @IsString()
  @IsOptional()
  S3_DOCS_BUCKET?: string;

  @IsString()
  @IsOptional()
  S3_UPLOAD_ACCESS_KEY?: string;

  @IsString()
  @IsOptional()
  S3_UPLOAD_SECRET_KEY?: string;

  @IsString()
  @IsOptional()
  S3_RUNTIME_ACCESS_KEY?: string;

  @IsString()
  @IsOptional()
  S3_RUNTIME_SECRET_KEY?: string;

  @IsString()
  @IsOptional()
  S3_PROCESSOR_ACCESS_KEY?: string;

  @IsString()
  @IsOptional()
  S3_PROCESSOR_SECRET_KEY?: string;

  @IsString()
  @IsOptional()
  S3_LEGAL_HOLD_ACCESS_KEY?: string;

  @IsString()
  @IsOptional()
  S3_LEGAL_HOLD_SECRET_KEY?: string;

  @IsString()
  @IsOptional()
  S3_DELETION_ACCESS_KEY?: string;

  @IsString()
  @IsOptional()
  S3_DELETION_SECRET_KEY?: string;

  @Transform(({ obj, key }) =>
    toStrictIntOrInvalid((obj as Record<string, unknown>)[key], 900),
  )
  @IsInt()
  @Min(60)
  @Max(3600)
  @IsOptional()
  S3_PRESIGNED_UPLOAD_TTL_SECONDS = 900;

  @Transform(({ obj, key }) =>
    toStrictIntOrInvalid((obj as Record<string, unknown>)[key], 120),
  )
  @IsInt()
  @Min(30)
  @Max(900)
  @IsOptional()
  S3_PRESIGNED_DOWNLOAD_TTL_SECONDS = 120;

  @Transform(({ obj, key }) =>
    toStrictIntOrInvalid((obj as Record<string, unknown>)[key], 5000),
  )
  @IsInt()
  @Min(1000)
  @Max(60_000)
  @IsOptional()
  S3_PROVIDER_TIMEOUT_MS = 5000;

  @IsString()
  @IsOptional()
  CLAMAV_HOST?: string;

  @Transform(({ obj, key }) =>
    toStrictIntOrInvalid((obj as Record<string, unknown>)[key], 3310),
  )
  @IsInt()
  @Min(1)
  @Max(65535)
  @IsOptional()
  CLAMAV_PORT = 3310;

  @Transform(({ obj, key }) =>
    toStrictIntOrInvalid((obj as Record<string, unknown>)[key], 15_000),
  )
  @IsInt()
  @Min(1000)
  @Max(120_000)
  @IsOptional()
  CLAMAV_TIMEOUT_MS = 15_000;

  @Transform(({ obj, key }) =>
    toStrictBooleanOrInvalid((obj as Record<string, unknown>)[key], true),
  )
  @IsBoolean()
  @IsOptional()
  CLAMAV_REQUIRED: boolean = true;

  @Transform(({ obj, key }) =>
    toStrictIntOrInvalid((obj as Record<string, unknown>)[key], 30_000),
  )
  @IsInt()
  @Min(1000)
  @Max(86_400_000)
  @IsOptional()
  MEDIA_DOC_WORKER_INTERVAL_MS = 30_000;

  @Transform(({ obj, key }) =>
    toStrictBooleanOrInvalid((obj as Record<string, unknown>)[key], true),
  )
  @IsBoolean()
  @IsOptional()
  MEDIA_DOC_SCHEDULER_ENABLED: boolean = true;

  @Transform(({ obj, key }) =>
    toStrictIntOrInvalid((obj as Record<string, unknown>)[key], 2),
  )
  @IsInt()
  @Min(1)
  @Max(8)
  @IsOptional()
  MEDIA_DOC_PROCESSING_CONCURRENCY = 2;

  @Transform(({ obj, key }) =>
    toStrictIntOrInvalid((obj as Record<string, unknown>)[key], 1),
  )
  @IsInt()
  @Min(1)
  @Max(4)
  @IsOptional()
  PDF_CDR_CONCURRENCY = 1;

  @Transform(({ obj, key }) =>
    toStrictIntOrInvalid((obj as Record<string, unknown>)[key], 30_000),
  )
  @IsInt()
  @Min(1000)
  @Max(120_000)
  @IsOptional()
  MEDIA_PROCESSING_TIMEOUT_MS = 30_000;

  @Transform(({ obj, key }) =>
    toStrictIntOrInvalid((obj as Record<string, unknown>)[key], 45_000),
  )
  @IsInt()
  @Min(1000)
  @Max(180_000)
  @IsOptional()
  PDF_CDR_TIMEOUT_MS = 45_000;

  @Transform(({ obj, key }) =>
    toStrictIntOrInvalid((obj as Record<string, unknown>)[key], 5_000),
  )
  @IsInt()
  @Min(250)
  @Max(30_000)
  @IsOptional()
  PDF_CDR_MAX_PAGE_RENDER_MS = 5_000;

  @Transform(({ obj, key }) =>
    toStrictIntOrInvalid((obj as Record<string, unknown>)[key], 60_000_000),
  )
  @IsInt()
  @Min(1_000_000)
  @Max(250_000_000)
  @IsOptional()
  PDF_CDR_MAX_TOTAL_RENDER_PIXELS = 60_000_000;

  @Transform(({ obj, key }) =>
    toStrictIntOrInvalid((obj as Record<string, unknown>)[key], 60_000),
  )
  @IsInt()
  @Min(1000)
  @Max(300_000)
  @IsOptional()
  UPLOAD_PROMOTION_LEASE_MS = 60_000;

  @Transform(({ obj, key }) =>
    toStrictIntOrInvalid((obj as Record<string, unknown>)[key], 3),
  )
  @IsInt()
  @Min(1)
  @Max(10)
  @IsOptional()
  UPLOAD_PROMOTION_MAX_ATTEMPTS = 3;

  @Transform(({ obj, key }) =>
    toStrictIntOrInvalid((obj as Record<string, unknown>)[key], 300_000),
  )
  @IsInt()
  @Min(0)
  @Max(86_400_000)
  @IsOptional()
  STAGING_TOMBSTONE_GRACE_MS = 300_000;

  @Transform(({ obj, key }) =>
    toStrictBooleanOrInvalid((obj as Record<string, unknown>)[key], false),
  )
  @IsBoolean()
  @IsOptional()
  AUTO_PURGE_COMPLETED_TRANSACTION_EVIDENCE: boolean = false;

  @Transform(({ obj, key }) =>
    toStrictIntOrInvalid((obj as Record<string, unknown>)[key], 180),
  )
  @IsInt()
  @Min(1)
  @Max(3650)
  @IsOptional()
  UNSUBMITTED_DRAFT_RETENTION_DAYS = 180;

  @Transform(({ obj, key }) =>
    toStrictIntOrInvalid((obj as Record<string, unknown>)[key], 2555),
  )
  @IsInt()
  @Min(365)
  @Max(10950)
  @IsOptional()
  COMPLETED_TRANSACTION_EVIDENCE_RETENTION_DAYS = 2555;

  @Transform(({ obj, key }) =>
    toStrictBooleanOrInvalid((obj as Record<string, unknown>)[key], false),
  )
  @IsBoolean()
  @IsOptional()
  CDN_PURGE_ENABLED: boolean = false;

  @IsString()
  @IsOptional()
  CDN_PURGE_WEBHOOK_URL?: string;
}

export function validateEnv(
  config: Record<string, unknown>,
): Record<string, unknown> {
  const validatedConfig = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });

  const errors = validateSync(validatedConfig, {
    skipMissingProperties: false,
  });

  if (errors.length > 0) {
    const failedKeys = errors.map((e) => e.property).join(', ');
    throw new Error(
      `Invalid environment configuration for key(s): ${failedKeys}`,
    );
  }

  const hasDatabaseUrl = Boolean(
    validatedConfig.DATABASE_URL?.trim() ||
    validatedConfig.RUNTIME_DATABASE_URL?.trim(),
  );
  const hasDiscretePgConfig = Boolean(
    validatedConfig.POSTGRES_DB?.trim() &&
    validatedConfig.POSTGRES_USER?.trim() &&
    validatedConfig.POSTGRES_PASSWORD?.trim(),
  );

  if (!hasDatabaseUrl && !hasDiscretePgConfig) {
    throw new Error(
      'Database configuration missing: provide DATABASE_URL or POSTGRES_DB, POSTGRES_USER, and POSTGRES_PASSWORD.',
    );
  }

  return {
    ...config,
    NODE_ENV: validatedConfig.NODE_ENV,
    HOST: validatedConfig.HOST,
    PORT: validatedConfig.PORT,
    APP_NAME: validatedConfig.APP_NAME,
    APP_VERSION: validatedConfig.APP_VERSION,
    CORS_ORIGINS: validatedConfig.CORS_ORIGINS,
    POSTGRES_HOST: validatedConfig.POSTGRES_HOST,
    POSTGRES_PORT: validatedConfig.POSTGRES_PORT,
    JWT_ACCESS_EXPIRES_IN: validatedConfig.JWT_ACCESS_EXPIRES_IN,
    REFRESH_TOKEN_TTL_DAYS: validatedConfig.REFRESH_TOKEN_TTL_DAYS,
    COOKIE_SECURE: validatedConfig.COOKIE_SECURE,
    ROLE_EXPIRY_SWEEP_INTERVAL_MS:
      validatedConfig.ROLE_EXPIRY_SWEEP_INTERVAL_MS,
    ROLE_EXPIRY_SCHEDULER_ENABLED:
      validatedConfig.ROLE_EXPIRY_SCHEDULER_ENABLED,
    LISTING_EXPIRY_SWEEP_INTERVAL_MS:
      validatedConfig.LISTING_EXPIRY_SWEEP_INTERVAL_MS,
    LISTING_EXPIRY_SCHEDULER_ENABLED:
      validatedConfig.LISTING_EXPIRY_SCHEDULER_ENABLED,
    S3_FORCE_PATH_STYLE: validatedConfig.S3_FORCE_PATH_STYLE,
    S3_PRESIGNED_UPLOAD_TTL_SECONDS:
      validatedConfig.S3_PRESIGNED_UPLOAD_TTL_SECONDS,
    S3_PRESIGNED_DOWNLOAD_TTL_SECONDS:
      validatedConfig.S3_PRESIGNED_DOWNLOAD_TTL_SECONDS,
    S3_PROVIDER_TIMEOUT_MS: validatedConfig.S3_PROVIDER_TIMEOUT_MS,
    CLAMAV_PORT: validatedConfig.CLAMAV_PORT,
    CLAMAV_TIMEOUT_MS: validatedConfig.CLAMAV_TIMEOUT_MS,
    CLAMAV_REQUIRED: validatedConfig.CLAMAV_REQUIRED,
    MEDIA_DOC_WORKER_INTERVAL_MS: validatedConfig.MEDIA_DOC_WORKER_INTERVAL_MS,
    MEDIA_DOC_SCHEDULER_ENABLED: validatedConfig.MEDIA_DOC_SCHEDULER_ENABLED,
    MEDIA_DOC_PROCESSING_CONCURRENCY:
      validatedConfig.MEDIA_DOC_PROCESSING_CONCURRENCY,
    PDF_CDR_CONCURRENCY: validatedConfig.PDF_CDR_CONCURRENCY,
    MEDIA_PROCESSING_TIMEOUT_MS: validatedConfig.MEDIA_PROCESSING_TIMEOUT_MS,
    PDF_CDR_TIMEOUT_MS: validatedConfig.PDF_CDR_TIMEOUT_MS,
    PDF_CDR_MAX_PAGE_RENDER_MS: validatedConfig.PDF_CDR_MAX_PAGE_RENDER_MS,
    PDF_CDR_MAX_TOTAL_RENDER_PIXELS:
      validatedConfig.PDF_CDR_MAX_TOTAL_RENDER_PIXELS,
    UPLOAD_PROMOTION_LEASE_MS: validatedConfig.UPLOAD_PROMOTION_LEASE_MS,
    UPLOAD_PROMOTION_MAX_ATTEMPTS:
      validatedConfig.UPLOAD_PROMOTION_MAX_ATTEMPTS,
    STAGING_TOMBSTONE_GRACE_MS: validatedConfig.STAGING_TOMBSTONE_GRACE_MS,
    AUTO_PURGE_COMPLETED_TRANSACTION_EVIDENCE:
      validatedConfig.AUTO_PURGE_COMPLETED_TRANSACTION_EVIDENCE,
    UNSUBMITTED_DRAFT_RETENTION_DAYS:
      validatedConfig.UNSUBMITTED_DRAFT_RETENTION_DAYS,
    COMPLETED_TRANSACTION_EVIDENCE_RETENTION_DAYS:
      validatedConfig.COMPLETED_TRANSACTION_EVIDENCE_RETENTION_DAYS,
    CDN_PURGE_ENABLED: validatedConfig.CDN_PURGE_ENABLED,
    CDN_PURGE_WEBHOOK_URL: validatedConfig.CDN_PURGE_WEBHOOK_URL,
  };
}
