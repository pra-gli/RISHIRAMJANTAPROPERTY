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

  const hasDatabaseUrl = Boolean(validatedConfig.DATABASE_URL?.trim());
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
  };
}
