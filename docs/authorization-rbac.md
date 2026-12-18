# Authorization & RBAC — Rishi Ram Janta Property

## 1. System Roles & Permissions

Seeded idempotently via `apps/api/prisma/seed.ts`:

- **`BROKER`**: `branches:read` (base Phase 2 permissions; listing/visit/inquiry permissions added in later phases).
- **`STAFF`**: `users:read`, `branches:read`.
- **`ADMIN`**: `users:read`, `users:manage_status`, `roles:assign`, `roles:revoke`, `branches:read`, `audit:read`, `security_events:read`.
- **`SUPER_ADMIN`**: Full permission set + exclusive authority over `ADMIN` and `SUPER_ADMIN` role assignments/revocations and `SUPER_ADMIN` account status updates.

---

## 2. Guards, Decorators & Policies

- **Global `APP_GUARD` order (`apps/api/src/app.module.ts`):**
  1. `ThrottlerGuard` (rate limiting)
  2. `JwtAuthGuard` (access JWT + live session & `ACTIVE` user check; bypassed only with `@Public()`)
  3. `PermissionsGuard` (checks `@RequirePermissions(...)` and `@RequireRoles(...)` against active non-expired DB `UserRole`s)
- **`RoleAssignmentPolicy` (`src/modules/authorization/policies/role-assignment.policy.ts`):**
  - Blocks self-assignment of roles.
  - Restricts `ADMIN`/`SUPER_ADMIN` assignment and revocation exclusively to `SUPER_ADMIN`.
  - Prevents revoking the last active `SUPER_ADMIN` in the system.
  - Unauthorized attempts log `SecurityEvent(PRIVILEGE_ESCALATION_ATTEMPT, HIGH)`.

---

## 3. Role Expiry Lifecycle (`expireStaleRoles()`)

- **Runtime Rejection:** `PermissionsGuard` and `AuthorizationService.getEffectiveAccessForUser()` filter `revokedAt IS NULL AND (expiresAt IS NULL OR expiresAt > NOW())`, immediately denying expired roles regardless of scheduler timing.
- **Mandatory Scheduled Cleanup (`RoleExpirySchedulerService`):**
  - Uses `@nestjs/schedule` (`SchedulerRegistry.addInterval`) running every `ROLE_EXPIRY_SWEEP_INTERVAL_MS` (default `60000` ms) when `ROLE_EXPIRY_SCHEDULER_ENABLED=true`.
- **Canonical Lock Ordering (`assignRole`, `revokeRole`, `expireStaleRoles`):**
  - All three acquire `SELECT ... FROM app.users WHERE id = $1 FOR UPDATE` **before** updating `app.user_roles`, `app.user_sessions`, or `app.refresh_tokens` (with `pg_try_advisory_xact_lock` in `expireStaleRoles`), preventing deadlocks and races.
  - When the last active internal role expires or is revoked: `userCategory` reverts to `CUSTOMER`, all active `UserSession`s and `RefreshToken`s are revoked, and `AuditLog` + `SecurityEvent` are recorded.
