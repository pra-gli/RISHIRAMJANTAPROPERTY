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
  };
}

/**
 * Resolves the PostgreSQL connection URL from DATABASE_URL or discrete POSTGRES_* variables,
 * URL-encoding credentials so special characters are safely preserved.
 */
export function resolveDatabaseUrl(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const directUrl = env.DATABASE_URL?.trim();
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

  return {
    app: {
      name: process.env.APP_NAME ?? 'Rishi Ram Janta Property API',
      version: process.env.APP_VERSION ?? '0.1.0',
      env: process.env.NODE_ENV ?? 'development',
      host: process.env.HOST ?? '127.0.0.1',
      port: Number.parseInt(process.env.PORT ?? '3000', 10),
      corsOrigins,
    },
    database: {
      url: resolveDatabaseUrl(process.env),
    },
  };
};
