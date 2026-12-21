export interface AppConfig {
  app: {
    name: string;
    version: string;
    env: string;
    host: string;
    port: number;
    corsOrigins: string[];
  };
  database: {
    url: string;
    migratorUrl?: string;
  };
  auth: {
    jwtAccessSecret: string;
    jwtAccessExpiresIn: string;
    jwtIssuer: string;
    jwtAudience: string;
    refreshTokenPepper: string;
    refreshTokenTtlDays: number;
    cookieSecure: boolean;
    roleExpirySweepIntervalMs: number;
    roleExpirySchedulerEnabled: boolean;
  };
  properties: {
    listingExpirySweepIntervalMs: number;
    listingExpirySchedulerEnabled: boolean;
  };
  storage: {
    endpoint: string;
    region: string;
    forcePathStyle: boolean;
    stagingBucket: string;
    mediaBucket: string;
    docsBucket: string;
    uploadSigner: { accessKey: string; secretKey: string };
    runtimeReader: { accessKey: string; secretKey: string };
    processor: { accessKey: string; secretKey: string };
    legalHoldSync: { accessKey: string; secretKey: string };
    deletionReconciler: { accessKey: string; secretKey: string };
    presignedUploadTtlSeconds: number;
    presignedDownloadTtlSeconds: number;
    providerTimeoutMs: number;
  };
  clamav: {
    host: string;
    port: number;
    timeoutMs: number;
    required: boolean;
  };
  mediaDocs: {
    workerIntervalMs: number;
    schedulerEnabled: boolean;
    processingConcurrency: number;
    pdfCdrConcurrency: number;
    mediaProcessingTimeoutMs: number;
    pdfCdrTimeoutMs: number;
    pdfCdrMaxPageRenderMs: number;
    pdfCdrMaxTotalRenderPixels: number;
    uploadPromotionLeaseMs: number;
    uploadPromotionMaxAttempts: number;
    stagingTombstoneGraceMs: number;
    autoPurgeCompletedTransactionEvidence: boolean;
    unsubmittedDraftRetentionDays: number;
    completedTransactionEvidenceRetentionDays: number;
  };
  cdn: {
    purgeEnabled: boolean;
    purgeWebhookUrl: string | null;
  };
}

function readConfiguredInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new Error(`Invalid integer configuration value: ${raw}`);
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Unsafe integer configuration value: ${raw}`);
  }
  return parsed;
}

function readConfiguredStrictBoolean(
  raw: string | undefined,
  fallback: boolean,
): boolean {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true') {
    return true;
  }
  if (normalized === 'false') {
    return false;
  }
  throw new Error(
    `Invalid boolean configuration value "${raw}": expected "true" or "false".`,
  );
}

/**
 * Resolves the PostgreSQL connection URL from DATABASE_URL or discrete POSTGRES_* variables,
 * URL-encoding credentials so special characters are safely preserved.
 */
export function resolveDatabaseUrl(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const directUrl =
    env.DATABASE_URL?.trim() || env.RUNTIME_DATABASE_URL?.trim();
  if (directUrl) {
    return directUrl;
  }

  const user = env.POSTGRES_USER?.trim() ?? '';
  const password = env.POSTGRES_PASSWORD ?? '';
  const host = env.POSTGRES_HOST?.trim() || '127.0.0.1';
  const port = env.POSTGRES_PORT?.trim() || '5432';
  const database = env.POSTGRES_DB?.trim() ?? '';

  if (!user || !password || !database) {
    throw new Error(
      'Unable to resolve PostgreSQL connection settings from environment.',
    );
  }

  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(database)}`;
}

export default (): AppConfig => {
  const corsRaw =
    process.env.CORS_ORIGINS ?? 'http://localhost:3000,http://127.0.0.1:3000';
  const corsOrigins = corsRaw
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  const envName = process.env.NODE_ENV ?? 'development';

  return {
    app: {
      name: process.env.APP_NAME ?? 'Rishi Ram Janta Property API',
      version: process.env.APP_VERSION ?? '0.1.0',
      env: envName,
      host: process.env.HOST ?? '127.0.0.1',
      port: Number.parseInt(process.env.PORT ?? '3000', 10),
      corsOrigins,
    },
    database: {
      url: resolveDatabaseUrl(process.env),
      migratorUrl: process.env.MIGRATOR_DATABASE_URL?.trim() || undefined,
    },
    auth: {
      jwtAccessSecret: process.env.JWT_ACCESS_SECRET ?? '',
      jwtAccessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN ?? '15m',
      jwtIssuer: 'rrjp-api',
      jwtAudience: 'rrjp-clients',
      refreshTokenPepper: process.env.REFRESH_TOKEN_PEPPER ?? '',
      refreshTokenTtlDays: Number.parseInt(
        process.env.REFRESH_TOKEN_TTL_DAYS ?? '30',
        10,
      ),
      cookieSecure:
        process.env.COOKIE_SECURE === 'true' || envName === 'production',
      roleExpirySweepIntervalMs: Number.parseInt(
        process.env.ROLE_EXPIRY_SWEEP_INTERVAL_MS ?? '60000',
        10,
      ),
      roleExpirySchedulerEnabled:
        process.env.ROLE_EXPIRY_SCHEDULER_ENABLED !== 'false',
    },
    properties: {
      listingExpirySweepIntervalMs: readConfiguredInt(
        process.env.LISTING_EXPIRY_SWEEP_INTERVAL_MS,
        60_000,
      ),
      listingExpirySchedulerEnabled: readConfiguredStrictBoolean(
        process.env.LISTING_EXPIRY_SCHEDULER_ENABLED,
        true,
      ),
    },
    storage: {
      endpoint: process.env.S3_ENDPOINT?.trim() || 'http://127.0.0.1:9000',
      region: process.env.S3_REGION?.trim() || 'us-east-1',
      forcePathStyle: readConfiguredStrictBoolean(
        process.env.S3_FORCE_PATH_STYLE,
        true,
      ),
      stagingBucket: process.env.S3_STAGING_BUCKET?.trim() || 'rrjp-staging',
      mediaBucket: process.env.S3_MEDIA_BUCKET?.trim() || 'rrjp-media-vault',
      docsBucket: process.env.S3_DOCS_BUCKET?.trim() || 'rrjp-docs-evidence',
      uploadSigner: {
        accessKey: process.env.S3_UPLOAD_ACCESS_KEY?.trim() || '',
        secretKey: process.env.S3_UPLOAD_SECRET_KEY ?? '',
      },
      runtimeReader: {
        accessKey: process.env.S3_RUNTIME_ACCESS_KEY?.trim() || '',
        secretKey: process.env.S3_RUNTIME_SECRET_KEY ?? '',
      },
      processor: {
        accessKey: process.env.S3_PROCESSOR_ACCESS_KEY?.trim() || '',
        secretKey: process.env.S3_PROCESSOR_SECRET_KEY ?? '',
      },
      legalHoldSync: {
        accessKey: process.env.S3_LEGAL_HOLD_ACCESS_KEY?.trim() || '',
        secretKey: process.env.S3_LEGAL_HOLD_SECRET_KEY ?? '',
      },
      deletionReconciler: {
        accessKey: process.env.S3_DELETION_ACCESS_KEY?.trim() || '',
        secretKey: process.env.S3_DELETION_SECRET_KEY ?? '',
      },
      presignedUploadTtlSeconds: readConfiguredInt(
        process.env.S3_PRESIGNED_UPLOAD_TTL_SECONDS,
        900,
      ),
      presignedDownloadTtlSeconds: readConfiguredInt(
        process.env.S3_PRESIGNED_DOWNLOAD_TTL_SECONDS,
        120,
      ),
      providerTimeoutMs: readConfiguredInt(
        process.env.S3_PROVIDER_TIMEOUT_MS,
        5000,
      ),
    },
    clamav: {
      host: process.env.CLAMAV_HOST?.trim() || '127.0.0.1',
      port: readConfiguredInt(process.env.CLAMAV_PORT, 3310),
      timeoutMs: readConfiguredInt(process.env.CLAMAV_TIMEOUT_MS, 15_000),
      required: readConfiguredStrictBoolean(process.env.CLAMAV_REQUIRED, true),
    },
    mediaDocs: {
      workerIntervalMs: readConfiguredInt(
        process.env.MEDIA_DOC_WORKER_INTERVAL_MS,
        30_000,
      ),
      schedulerEnabled: readConfiguredStrictBoolean(
        process.env.MEDIA_DOC_SCHEDULER_ENABLED,
        true,
      ),
      processingConcurrency: readConfiguredInt(
        process.env.MEDIA_DOC_PROCESSING_CONCURRENCY,
        2,
      ),
      pdfCdrConcurrency: readConfiguredInt(process.env.PDF_CDR_CONCURRENCY, 1),
      mediaProcessingTimeoutMs: readConfiguredInt(
        process.env.MEDIA_PROCESSING_TIMEOUT_MS,
        30_000,
      ),
      pdfCdrTimeoutMs: readConfiguredInt(
        process.env.PDF_CDR_TIMEOUT_MS,
        45_000,
      ),
      pdfCdrMaxPageRenderMs: readConfiguredInt(
        process.env.PDF_CDR_MAX_PAGE_RENDER_MS,
        5_000,
      ),
      pdfCdrMaxTotalRenderPixels: readConfiguredInt(
        process.env.PDF_CDR_MAX_TOTAL_RENDER_PIXELS,
        60_000_000,
      ),
      uploadPromotionLeaseMs: readConfiguredInt(
        process.env.UPLOAD_PROMOTION_LEASE_MS,
        60_000,
      ),
      uploadPromotionMaxAttempts: readConfiguredInt(
        process.env.UPLOAD_PROMOTION_MAX_ATTEMPTS,
        3,
      ),
      stagingTombstoneGraceMs: readConfiguredInt(
        process.env.STAGING_TOMBSTONE_GRACE_MS,
        300_000,
      ),
      autoPurgeCompletedTransactionEvidence: readConfiguredStrictBoolean(
        process.env.AUTO_PURGE_COMPLETED_TRANSACTION_EVIDENCE,
        false,
      ),
      unsubmittedDraftRetentionDays: readConfiguredInt(
        process.env.UNSUBMITTED_DRAFT_RETENTION_DAYS,
        180,
      ),
      completedTransactionEvidenceRetentionDays: readConfiguredInt(
        process.env.COMPLETED_TRANSACTION_EVIDENCE_RETENTION_DAYS,
        2555,
      ),
    },
    cdn: {
      purgeEnabled: readConfiguredStrictBoolean(
        process.env.CDN_PURGE_ENABLED,
        false,
      ),
      purgeWebhookUrl: process.env.CDN_PURGE_WEBHOOK_URL?.trim() || null,
    },
  };
};
