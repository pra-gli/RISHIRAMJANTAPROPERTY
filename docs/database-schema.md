# Database Schema — Phase 2 (`app` Schema)

## 1. Schema Isolation (`app` vs `public`)

- All Phase 2 tables and enums live in PostgreSQL schema **`app`** (`schemas = ["app"]` in `apps/api/prisma/schema.prisma`).
- PostgreSQL schema **`public`** remains exclusively for PostGIS (`3.7.0`, `spatial_ref_sys`), `pgcrypto` (`1.3`), and `_prisma_migrations`.
- `apps/api/prisma.config.ts` configures `migrations.initShadowDb` with `experimental.externalTables: true` so Prisma shadow databases initialize `postgis`, `pgcrypto`, and `app`.

---

## 2. Models (13) & Enums (7)

- **Identity & Branches:** `app.users` (`User`), `app.user_profiles` (`UserProfile`), `app.branches` (`Branch`, seeded with `PUNARBAS-HQ` at Punarbas Municipality, Ward 6, Kanchanpur).
- **RBAC:** `app.roles` (`Role`), `app.permissions` (`Permission`), `app.role_permissions` (`RolePermission`), `app.user_roles` (`UserRole`).
- **Auth & Sessions:** `app.user_sessions` (`UserSession`), `app.refresh_tokens` (`RefreshToken`), `app.verification_tokens` (`VerificationToken`).
- **Audit & Security:** `app.login_history` (`LoginHistory`), `app.audit_logs` (`AuditLog`), `app.security_events` (`SecurityEvent`).
- **Enums:** `UserCategory`, `AccountStatus`, `AccountMode`, `RefreshTokenStatus`, `VerificationPurpose`, `SecurityEventType`, `SecuritySeverity`.

---

## 3. PostgreSQL SQL-Only Constraints & Triggers

Applied in `apps/api/prisma/migrations/20261218150000_init_identity_rbac_audit/migration.sql`:

- `chk_users_contact_present`: `CHECK (email IS NOT NULL OR phone_e164 IS NOT NULL)`
- `chk_users_email_lowercase`: `CHECK (email IS NULL OR email = LOWER(email))`
- `chk_users_failed_login_attempts_non_negative` & `chk_verification_tokens_attempts_non_negative`
- `chk_user_profiles_ward_range` & `chk_branches_ward_range`: `CHECK (ward_number IS NULL OR ward_number BETWEEN 1 AND 35)`
- `chk_user_roles_expires_after_assigned`: `CHECK (expires_at IS NULL OR expires_at > assigned_at)`
- `uq_user_roles_active_assignment`: Partial unique index on `(user_id, role_id, COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE revoked_at IS NULL`
- `idx_verification_tokens_active`: Partial index on `(user_id, purpose) WHERE consumed_at IS NULL`
- `trg_audit_logs_append_only` & `trg_security_events_append_only`: `BEFORE UPDATE OR DELETE` triggers enforcing append-only immutability.

Applied in `apps/api/prisma/migrations/20261218160000_restrict_audit_user_delete/migration.sql`:

- **`AuditLog.actorUser` (`audit_logs_actor_user_id_fkey`) and `SecurityEvent.user` (`security_events_user_id_fkey`):** Changed from `ON DELETE SET NULL` to `ON DELETE RESTRICT` (`ON UPDATE CASCADE`).
- **Alignment with Append-Only Triggers:** Because `trg_audit_logs_append_only` and `trg_security_events_append_only` forbid `UPDATE` and `DELETE` on audit/security rows, `ON DELETE SET NULL` would collide with the trigger during a `DELETE FROM app.users`. `ON DELETE RESTRICT` enforces non-deletion of referenced user records cleanly at the foreign-key layer while preserving immutable audit and security history (accounts use soft-deactivation via `deletedAt` and `AccountStatus.DEACTIVATED`).

---

## 4. Migration & Seed Commands

```bash
cd apps/api
npx prisma validate
npx prisma generate
npx prisma migrate deploy
npm run prisma:seed
```
