# Security Architecture — Rishi Ram Janta Property

## 1. Threat Controls Matrix

| Risk | Implemented Control |
| --- | --- |
| **Broken Access Control** | Global `JwtAuthGuard` (`APP_GUARD`) denies by default; explicit `@Public()` required; `PermissionsGuard` checks live active DB roles/permissions. |
| **Privilege Escalation** | `register` hard-codes `CUSTOMER` and creates 0 `UserRole` rows; global `ValidationPipe` (`forbidNonWhitelisted: true`) rejects extra fields; `RoleAssignmentPolicy` blocks self-assignment and restricts `ADMIN`/`SUPER_ADMIN` changes to `SUPER_ADMIN`. |
| **IDOR** | Customer routes derive `userId` strictly from `req.user.userId`; `DELETE /users/me/sessions/:sessionId` filters by both `id` and `userId`. |
| **Brute Force / Stuffing** | `@nestjs/throttler` global + per-route limits; Argon2id hashing; 5-failure account lockout (`lockedUntil`) + `LoginHistory`. |
| **Refresh Token Replay & Concurrency** | `RefreshToken` history table + `SELECT ... FOR UPDATE` row locking + strict single-use rotation revoking the full `tokenFamilyId` and emitting `SecurityEvent` on replay. |
| **JWT Theft / Immediate Revocation** | Short-lived 15m JWTs + live `UserSession` (`revokedAt IS NULL`) and `User.status === ACTIVE` check in `JwtAuthGuard` on every request. |
| **CSRF** | Access JWTs sent via `Authorization` header; cookie-bearing `/auth/refresh` and `/auth/logout` protected by `CsrfGuard` (`Origin`/`Referer` allowlist + double-submit `X-CSRF-Token`). |
| **XSS & Headers** | `helmet()` security headers; `HttpOnly` refresh cookies scoped to `/api/v1/auth`. |
| **SQL Injection** | Parameterized Prisma queries and tagged `$queryRaw` templates with explicit casts. |
| **Account Enumeration** | Uniform `200 OK` on `/auth/forgot-password` and `/auth/resend-verification`; uniform `Invalid credentials.` on login failure. |
| **Audit Tampering** | PostgreSQL `BEFORE UPDATE OR DELETE` triggers on `app.audit_logs` and `app.security_events`. |
| **Secret Leakage** | `.env` excluded by `.gitignore`; Prisma `select` projections omit `passwordHash` and `tokenHash`; `AllExceptionsFilter` sanitizes unhandled errors. |
