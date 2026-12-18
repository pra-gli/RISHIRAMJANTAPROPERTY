# Database Setup Guide — Rishi Ram Janta Property

This guide covers the local PostgreSQL 17 + PostGIS 3.7 database environment for **Rishi Ram Janta Property**.

---

## 1. Prerequisites

- **Docker** and **Docker Compose** (v2+ / Docker Desktop on Windows/macOS, or Docker Engine + Compose plugin on Linux).
- Verify installation:
  ```bash
  docker --version
  docker compose version
  ```
- Ensure port `5432` on `127.0.0.1` is not already in use by another PostgreSQL instance.

---

## 2. Database Configuration

| Setting | Value |
| --- | --- |
| Docker Image | `postgis/postgis:17-3.7` |
| PostgreSQL Version | 17 |
| PostGIS Version | 3.7 |
| Container Name | `rrjp-postgres` |
| Database Name | `rishi_property` |
| Database User | `rrjp_app` |
| Host Binding | `127.0.0.1:5432` (localhost only) |
| Persistent Volume | `rrjp_postgres_data` |
| Restart Policy | `unless-stopped` |
| Init SQL Path | `infrastructure/database/init/01-extensions.sql` |

### Enabled Extensions

Initialized automatically on first volume creation via `infrastructure/database/init/01-extensions.sql`:

- `postgis` — Spatial types, indexing, and GIS functions for cadastral/Kitta boundaries and property locations.
- `pgcrypto` — Cryptographic functions and UUID generation utilities.

---

## 3. Environment Variables

Configuration is loaded from `.env` (ignored by Git). A template is committed at `.env.example`.

1. Copy the template if `.env` does not already exist:
   ```bash
   cp .env.example .env
   ```
   On Windows PowerShell:
   ```powershell
   Copy-Item .env.example .env
   ```
2. Set a strong, unique `POSTGRES_PASSWORD` in `.env` and update `DATABASE_URL` to match.

### Variable Reference

- `POSTGRES_DB`: Target database name (`rishi_property`).
- `POSTGRES_USER`: Application database role (`rrjp_app`).
- `POSTGRES_PASSWORD`: Password for `POSTGRES_USER` (required; no fallback in `docker-compose.yml`).
- `POSTGRES_HOST`: Host interface (`127.0.0.1`).
- `POSTGRES_PORT`: Localhost port mapped to container port `5432` (`5432`).
- `DATABASE_URL`: Connection URI for application and migration tools.

> **Security Note:** Never commit `.env` or any file containing real credentials. Only `.env.example` with placeholder values should be tracked in Git.

---

## 4. Starting and Stopping the Database

### Start (in background)
```bash
docker compose up -d
```

### Stop (preserves container and data)
```bash
docker compose stop
```

### Stop and remove container (preserves data volume)
```bash
docker compose down
```

### Restart
```bash
docker compose restart postgres
```

---

## 5. Checking Container Health and Logs

### Check container status & health
```bash
docker compose ps
```

### Inspect detailed health status
```bash
docker inspect --format "{{.State.Health.Status}}" rrjp-postgres
```

### View database logs
```bash
docker compose logs -f postgres
```

### Check readiness directly with `pg_isready`
```bash
docker exec rrjp-postgres pg_isready -U rrjp_app -d rishi_property
```

---

## 6. Connecting Through Terminal

### Using `psql` inside the container
```bash
docker exec -it rrjp-postgres psql -U rrjp_app -d rishi_property
```

### Using a local `psql` client
```bash
psql -h 127.0.0.1 -p 5432 -U rrjp_app -d rishi_property
```

---

## 7. Testing PostGIS

Run the following SQL queries after connecting via `psql` (or with `docker exec`):

```sql
-- Check PostgreSQL version
SELECT version();

-- Check installed extensions
SELECT extname, extversion FROM pg_extension WHERE extname IN ('postgis', 'pgcrypto');

-- Check full PostGIS build and library versions
SELECT PostGIS_Full_Version();

-- Basic geometry test (WGS 84 / SRID 4326 point)
SELECT ST_AsText(ST_SetSRID(ST_MakePoint(85.3240, 27.7172), 4326)) AS sample_point;
```

One-liner from terminal:
```bash
docker exec rrjp-postgres psql -U rrjp_app -d rishi_property -c "SELECT PostGIS_Full_Version();"
```

---

## 8. Backup and Restore

### Create a logical backup (custom format, recommended)
```bash
docker exec -t rrjp-postgres pg_dump -U rrjp_app -d rishi_property -Fc > rrjp_backup_$(date +%Y%m%d_%H%M%S).dump
```

PowerShell equivalent:
```powershell
$ts = Get-Date -Format "yyyyMMdd_HHmmss"
docker exec rrjp-postgres pg_dump -U rrjp_app -d rishi_property -Fc | Set-Content -Encoding Byte "rrjp_backup_$ts.dump"
```
*(In PowerShell 7+, use `-AsByteStream` instead of `-Encoding Byte`, or run `pg_dump` to a file inside the container and `docker cp` it out to avoid shell encoding conversion.)*

Safest cross-platform backup via container temp file:
```bash
docker exec rrjp-postgres pg_dump -U rrjp_app -d rishi_property -Fc -f /tmp/rrjp_backup.dump
docker cp rrjp-postgres:/tmp/rrjp_backup.dump ./rrjp_backup.dump
docker exec rrjp-postgres rm /tmp/rrjp_backup.dump
```

### Restore from a custom-format backup
```bash
docker cp ./rrjp_backup.dump rrjp-postgres:/tmp/rrjp_backup.dump
docker exec rrjp-postgres pg_restore -U rrjp_app -d rishi_property --clean --if-exists /tmp/rrjp_backup.dump
docker exec rrjp-postgres rm /tmp/rrjp_backup.dump
```

### Plain SQL backup & restore
```bash
# Backup
docker exec rrjp-postgres pg_dump -U rrjp_app -d rishi_property > rrjp_backup.sql

# Restore
docker exec -i rrjp-postgres psql -U rrjp_app -d rishi_property < rrjp_backup.sql
```

---

## 9. Important Warnings About Persistent Volumes

1. **NEVER run `docker compose down -v` unless you intend to permanently destroy all database data.** The `-v` flag removes the `rrjp_postgres_data` volume.
2. **Initialization scripts run only once.** Files in `infrastructure/database/init/` (mounted to `/docker-entrypoint-initdb.d`) are executed by PostgreSQL's Docker entrypoint **only when `rrjp_postgres_data` is empty** (first initialization).
   - If you add new schema or extension SQL scripts later after the volume already exists, apply them manually or via a migration tool—do **not** delete the volume to re-trigger `/docker-entrypoint-initdb.d`.
3. **Host binding is restricted to `127.0.0.1:5432`.** Do not change the port binding to `0.0.0.0:5432` in shared or untrusted networks.
