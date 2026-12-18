# Database Connection Guide — NestJS + Prisma 7 + PostGIS

## 1. Architecture Overview

`apps/api` connects to the `rrjp-postgres` Docker container (`rishi_property` database, user `rrjp_app`, host `127.0.0.1`, port `5432`) using **Prisma 7.10.1** and the official PostgreSQL driver adapter **`@prisma/adapter-pg`** backed by **`pg.Pool`**.

---

## 2. Prisma 7 Configuration Files

### `apps/api/prisma.config.ts`
- Loads `.env` from `apps/api/.env` (if present) and repository root `../../.env`.
- Supplies `datasource.url` via `env('DATABASE_URL')` for Prisma CLI commands (`prisma validate`, `prisma generate`, future `prisma migrate`).

### `apps/api/prisma/schema.prisma`
- Uses the Prisma 7 `prisma-client` generator (`moduleFormat = "esm"`, `importFileExtension = "js"`) outputting to `../src/generated/prisma`.
- Defines `datasource db { provider = "postgresql" }` (connection URL is managed in `prisma.config.ts`, per Prisma 7).

---

## 3. Runtime Lifecycle (`PrismaService`)

Implemented in `apps/api/src/database/prisma/prisma.service.ts`:

1. **Pool Initialization:** Reads `database.url` from `ConfigService` (resolved from `DATABASE_URL` or URL-encoded `POSTGRES_*` variables) and creates a `pg.Pool` (`max: 10`, `idleTimeoutMillis: 30000`, `connectionTimeoutMillis: 5000`).
2. **Driver Adapter:** Instantiates `new PrismaPg(pool, { disposeExternalPool: true })` and passes `{ adapter }` to `super({ adapter })`.
3. **Startup (`onModuleInit`):** Calls `await this.$connect()`.
4. **Shutdown (`onModuleDestroy`):** Enabled via `app.enableShutdownHooks()` in `src/app.setup.ts`; calls `await this.$disconnect()`, which disposes the underlying `pg.Pool`.
5. **Safe Error Logging:** Pool error listener logs `err.message` only and never logs connection URLs or passwords.

---

## 4. Credential Safety & Special Characters

- Actual credentials reside only in root `.env` (excluded by `.gitignore`).
- If `DATABASE_URL` is not explicitly set, `resolveDatabaseUrl()` in `apps/api/src/config/configuration.ts` URL-encodes username, password, and database name with `encodeURIComponent()` so special characters in passwords do not break URI parsing.
- If a password containing special characters (`@`, `:`, `/`, `#`, `%`, etc.) is placed directly inside `DATABASE_URL`, it must be percent-encoded in the URI.

---

## 5. Verification Commands

```bash
# Validate Prisma schema against prisma.config.ts
cd apps/api
npx prisma validate

# Regenerate Prisma Client
npx prisma generate

# Run live database & PostGIS e2e verification
npm run test:e2e
```
