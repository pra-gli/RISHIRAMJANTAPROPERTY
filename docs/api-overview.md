# API Overview — Rishi Ram Janta Property

- **Base URL (local):** `http://127.0.0.1:3000/api/v1`
- **Global Prefix:** `/api/v1`
- **Response Format:** `application/json`

---

## 1. Health Endpoints

### `GET /api/v1/health`

Returns application status and runtime metadata without touching the database.

**Example Response (`200 OK`):**
```json
{
  "status": "ok",
  "application": "Rishi Ram Janta Property API",
  "version": "0.1.0",
  "environment": "development",
  "timestamp": "2026-12-18T11:40:14.531Z"
}
```

### `GET /api/v1/health/database`

Executes a live query against PostgreSQL via `PrismaService` to verify connectivity, database name, PostgreSQL version, and PostGIS availability. Never returns credentials or connection strings.

**Example Response (`200 OK`):**
```json
{
  "status": "up",
  "database": "rishi_property",
  "postgresqlVersion": "PostgreSQL 17.12 (Debian 17.12-1.pgdg13+1) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit",
  "postgisVersion": "3.7 USE_GEOS=1 USE_PROJ=1 USE_STATS=1",
  "timestamp": "2026-12-18T11:40:14.846Z"
}
```

**Failure Response (`503 Service Unavailable`):**
```json
{
  "statusCode": 503,
  "error": "Service Unavailable",
  "message": "Database connection check failed.",
  "timestamp": "2026-12-18T11:40:14.846Z",
  "path": "/api/v1/health/database"
}
```

---

## 2. Standard Error Format

All HTTP and unhandled exceptions pass through `AllExceptionsFilter` (`apps/api/src/common/filters/all-exceptions.filter.ts`) and return a sanitized payload:

```json
{
  "statusCode": 404,
  "error": "Not Found",
  "message": "Cannot GET /api/v1/example",
  "timestamp": "2026-12-18T11:40:14.846Z",
  "path": "/api/v1/example"
}
```

---

## 3. Request Validation & Security Headers

- **Validation:** Global `ValidationPipe` strips unknown properties (`whitelist: true`), rejects extra fields (`forbidNonWhitelisted: true`), and transforms payloads (`transform: true`).
- **Security Headers:** Enabled via `helmet`.
- **CORS:** Restricted to origins listed in `CORS_ORIGINS`.
