import path from 'node:path';
import { config as loadEnv } from 'dotenv';
import { defineConfig, env } from 'prisma/config';

loadEnv({ path: path.resolve(process.cwd(), '.env') });
loadEnv({ path: path.resolve(process.cwd(), '../../.env') });

export default defineConfig({
  schema: 'prisma/schema.prisma',
  experimental: {
    externalTables: true,
  },
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
    initShadowDb: [
      'CREATE EXTENSION IF NOT EXISTS postgis;',
      'CREATE EXTENSION IF NOT EXISTS pgcrypto;',
      'CREATE SCHEMA IF NOT EXISTS app;',
    ].join('\n'),
  },
  datasource: {
    url: env('DATABASE_URL'),
  },
});
