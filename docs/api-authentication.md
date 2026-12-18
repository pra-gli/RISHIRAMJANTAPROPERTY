# API Authentication & Account Endpoints (`/api/v1`)

## 1. Public Authentication Endpoints

| Method | Path | Protection | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/v1/auth/register` | `@Public()`, Throttled (`10/min`) | Register unified customer account (email and/or `+977`/E.164 phone) |
| `POST` | `/api/v1/auth/login` | `@Public()`, Throttled (`15/min`) | Authenticate active verified user; returns access JWT + sets `HttpOnly` refresh & CSRF cookies |
| `POST` | `/api/v1/auth/refresh` | `@Public()`, `CsrfGuard`, Throttled (`20/min`) | Atomic single-use refresh token rotation |
| `POST` | `/api/v1/auth/logout` | `@Public()`, `CsrfGuard` | Revoke current `UserSession` + `RefreshToken`s and clear cookies |
| `POST` | `/api/v1/auth/verify-email` | `@Public()`, Throttled (`10/min`) | Verify email token & activate `PENDING_VERIFICATION` account |
| `POST` | `/api/v1/auth/verify-phone` | `@Public()`, Throttled (`10/min`) | Verify 6-digit phone OTP (max 5 attempts) & activate `PENDING_VERIFICATION` account |
| `POST` | `/api/v1/auth/resend-verification` | `@Public()`, Throttled (`5/min`) | Dispatch fresh verification token/OTP (uniform `200` response) |
| `POST` | `/api/v1/auth/forgot-password` | `@Public()`, Throttled (`5/min`) | Dispatch password reset token (uniform `200` response) |
| `POST` | `/api/v1/auth/reset-password` | `@Public()`, Throttled (`10/min`) | Consume reset token, update Argon2id hash, revoke all active sessions |

---

## 2. Authenticated User Self-Service (`/api/v1/users/me`)

Requires `Authorization: Bearer <accessToken>` (`JwtAuthGuard`):

- `GET /api/v1/users/me` — Get own sanitized account, profile, and active non-expired roles.
- `PATCH /api/v1/users/me/profile` — Update name, Nepali name, language, avatar URL, and Nepal address.
- `PATCH /api/v1/users/me/account-mode` — Switch `activeMode` (`BUYER` | `SELLER`).
- `PATCH /api/v1/users/me/password` — Change password (throttled `5/min`). Revokes **ALL** active sessions (including the current session) and all active refresh tokens, invalidates existing access JWTs immediately, and returns `{ message, reauthenticationRequired: true }`; the user must authenticate again with the new password.
- `GET /api/v1/users/me/sessions` — List own sessions (`isCurrent` flag; no token hashes).
- `DELETE /api/v1/users/me/sessions/:sessionId` — Revoke own session (`404` for other users' sessions).

---

## 3. Internal Admin Endpoints (`/api/v1/admin`)

Requires `JwtAuthGuard` + `PermissionsGuard` (`userCategory = INTERNAL` + active role permissions):

- `GET /api/v1/admin/users` (`users:read`) — Paginated user search/filter.
- `GET /api/v1/admin/users/:userId` (`users:read`) — User detail, profile, and role history.
- `PATCH /api/v1/admin/users/:userId/status` (`users:manage_status`) — Activate/suspend/deactivate user (revokes sessions on suspend/deactivate).
- `POST /api/v1/admin/users/:userId/roles` (`roles:assign`) — Assign `BROKER` / `STAFF` / `ADMIN` / `SUPER_ADMIN` (optionally scoped to `branchId`).
- `DELETE /api/v1/admin/users/:userId/roles/:userRoleId` (`roles:revoke`) — Revoke internal role; reverts to `CUSTOMER` + revokes sessions if last active role.
- `GET /api/v1/admin/branches` (`branches:read`) — List branches (`PUNARBAS-HQ` first).
- `GET /api/v1/admin/audit-logs` (`audit:read`) — Query immutable `AuditLog` entries.
- `GET /api/v1/admin/security-events` (`security_events:read`) — Query `SecurityEvent` telemetry.
