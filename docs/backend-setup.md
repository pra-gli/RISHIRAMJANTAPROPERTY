# Backend Setup Guide — Rishi Ram Janta Property

## 1. Technology Versions

- **Node.js:** `v24.13.0` (LTS compatible)
- **npm:** `11.6.2`
- **NestJS (`@nestjs/core`, `@nestjs/common`, `@nestjs/platform-express`):** `12.7.3` (`^12.0.1`)
- **NestJS Config (`@nestjs/config`):** `12.1.1` (`^12.1.1`)
- **Prisma (`prisma`, `@prisma/client`, `@prisma/adapter-pg`):** `7.10.1`
- **PostgreSQL Driver (`pg`):** `8.23.1`
- **TypeScript:** `6.0.3` (`~6.0.2`)
- **Testing:** `vitest` (`4.1.2` / `4.1.12`), `supertest` (`7.0.0`)
- **Linting & Formatting:** `eslint` (`10.x`), `typescript-eslint`, `prettier` (`3.4.2`)

---

## 2. Prerequisites

1. **PostgreSQL 17 + PostGIS 3.7** Docker container (`rrjp-postgres`) running and healthy:
   ```bash
   docker compose up -d
   docker compose ps
   ```
   See [database-setup.md](file:///C:/Users/Lenovo/Desktop/RISHI%20RAM%20JANTA%20PROPERTY/docs/database-setup.md) if the container is not started.
2. **Root `.env` configured** from `.env.example` with valid database credentials and backend settings.

---

## 3. Environment Configuration

The backend loads environment variables from `apps/api/.env` (optional override) and falls back to the repository root `.env` (`../../.env`).

Variables documented in `.env.example`:

- `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_HOST`, `POSTGRES_PORT`
- `DATABASE_URL` — PostgreSQL connection URI (if omitted, `apps/api/src/config/configuration.ts` builds it from `POSTGRES_*` with URL-encoded credentials).
- `NODE_ENV` — `development` | `test` | `production` (default: `development`)
- `HOST` — Bind interface (default: `127.0.0.1`)
- `PORT` — HTTP port (default: `3000`)
- `APP_NAME` — Application display name (default: `Rishi Ram Janta Property API`)
- `APP_VERSION` — API version reported by health check (default: `0.1.0`)
- `CORS_ORIGINS` — Comma-separated list of allowed origins (e.g., `http://localhost:3000,http://127.0.0.1:3000`)

---

## 4. Installation & Prisma Client Generation

From the repository root:

```bash
cd apps/api
npm install
npx prisma validate
npx prisma generate
```

> **Note:** Prisma Client is generated into `apps/api/src/generated/prisma/` (gitignored). Always run `npx prisma generate` after installing dependencies or updating `prisma/schema.prisma`.

---

## 5. Running the Backend Server

From `apps/api/`:

```bash
# Development mode (watch)
npm run start:dev

# Standard start
npm run start

# Production build & run
npm run build
npm run start:prod
```

When running locally with default settings, the API listens on:
`http://127.0.0.1:3000/api/v1`

---

## 6. Quality, Build, and Test Commands

From `apps/api/`:

```bash
# TypeScript strict typecheck
npm run typecheck

# ESLint check
npm run lint

# Prettier formatting
npm run format

# Production build (dist/)
npm run build

# Unit tests
npm test

# End-to-end & PostgreSQL/PostGIS integration tests (requires running rrjp-postgres)
npm run test:e2e
```
