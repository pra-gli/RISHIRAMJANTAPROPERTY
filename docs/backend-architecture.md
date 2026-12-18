# Backend Architecture — Rishi Ram Janta Property

## 1. Overview

The backend API lives under `apps/api/` and is built with **NestJS 12**, **TypeScript 6** (ESM / `nodenext` strict mode), **Prisma 7**, and **PostgreSQL 17 + PostGIS 3.7**.

It is designed as a modular monolith foundation for a Nepal-based real estate brokerage and land marketplace supporting four future client surfaces:
1. Public Website
2. Unified Buyer/Seller User Portal (single account able to switch between buying and selling activities, without granting administrative privileges)
3. Broker/Staff Portal
4. Super Admin Portal

At this foundation stage, only core infrastructure, health verification, security middleware, Prisma connectivity, and PostGIS GIS helpers are implemented. Business domain modules and database tables are deferred to subsequent phases.

---

## 2. Folder Structure

```text
apps/
  api/
    prisma/
      schema.prisma
    src/
      common/
        filters/
          all-exceptions.filter.ts
        interceptors/
          request-logging.interceptor.ts
        pipes/
          app-validation.pipe.ts
      config/
        configuration.ts
        env.validation.ts
      database/
        prisma/
          prisma.module.ts
          prisma.service.ts
      generated/
        prisma/                  # Generated Prisma 7 client (gitignored)
      gis/
        gis.module.ts
        gis.service.spec.ts
        gis.service.ts
        gis.types.ts
      modules/
        health/
          dto/
            health-response.dto.ts
          health.controller.spec.ts
          health.controller.ts
          health.module.ts
          health.service.ts
      app.module.ts
      app.setup.ts
      main.ts
    test/
      app.e2e-spec.ts
    eslint.config.mjs
    nest-cli.json
    package.json
    prisma.config.ts
    tsconfig.build.json
    tsconfig.json
    vitest.config.e2e.ts
    vitest.config.ts
```

---

## 3. Core Architectural Decisions

- **Global API Prefix:** All HTTP endpoints are served under `/api/v1`.
- **Environment Validation:** `ConfigModule` validates environment variables at boot using `class-validator` and `class-transformer` (`src/config/env.validation.ts`), reading `apps/api/.env` and falling back to root `.env`.
- **Security Foundation (`src/app.setup.ts`):**
  - `helmet()` security headers.
  - Explicit `CORS_ORIGINS` allowlist (`enableCors`).
  - Global `ValidationPipe` (`whitelist: true`, `forbidNonWhitelisted: true`, `transform: true`).
  - Global `AllExceptionsFilter` returning sanitized JSON error payloads without leaking stack traces or database credentials.
  - `RequestLoggingInterceptor` logging HTTP method, URL, status code, and latency without headers or bodies.
- **Prisma 7 + Driver Adapter:** `PrismaService` extends the generated `PrismaClient` using `@prisma/adapter-pg` and `pg.Pool` (`disposeExternalPool: true`) with NestJS lifecycle hooks (`onModuleInit`, `onModuleDestroy`) and `app.enableShutdownHooks()`.
- **Future Domain Module Expansion:** Future modules (`auth`, `users`, `properties`, `inquiries`, `visits`, `deals`, `commissions`, `notifications`, `audit`) will be added cleanly under `apps/api/src/modules/` without restructuring `common/`, `config/`, `database/`, or `gis/`.

---

## 4. GIS Architecture (`src/gis/`)

- PostGIS operations are isolated in `GisModule` / `GisService` (`src/gis/gis.service.ts`), separate from standard Prisma model CRUD.
- Default spatial reference system: **WGS 84 (`SRID 4326`)**.
- Parameterized raw SQL queries (`PrismaService.$queryRaw` tagged templates with explicit PostgreSQL casts) handle:
  - Coordinate & SRID bounds validation (`validateCoordinates`, `validateSrid`)
  - Point creation (`buildPoint` -> `ST_MakePoint`, `ST_SetSRID`, `ST_AsText`, `ST_AsGeoJSON`)
  - Geodetic distance calculation (`calculateDistanceMeters` -> `ST_Distance(..., ::geography)`)
  - Polygon WKT validation & geodetic area (`inspectPolygonWkt` -> `ST_GeomFromText`, `ST_IsValid`, `ST_Area`)
  - Point-in-polygon containment (`isPointInsidePolygon` -> `ST_Contains`)
- No cadastral maps, Kitta numbers, or parcel boundaries are fabricated in the foundation.

---

## 5. Known Limitations (Foundation Phase)

- **No Business Tables or Migrations Yet:** `prisma/schema.prisma` contains only the `generator` and `datasource` blocks; domain models (`User`, `Property`, `Inquiry`, etc.) will be introduced in later phases.
- **No Authentication Yet:** Auth guards, JWT/session handling, and RBAC are intentionally deferred until user and role models are designed.
- **ESM Relative Imports:** The project uses `"type": "module"` and `"moduleResolution": "nodenext"`, so internal TypeScript imports must use `.js` extensions.
- **Constructor DI:** Because Vite/Vitest runs without TypeScript `emitDecoratorMetadata`, NestJS providers and controllers use explicit `@Inject(...)` decorators on constructor dependencies and `@Type(...)` on validated numeric env fields.
