-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "app";

-- CreateEnum
CREATE TYPE "app"."UserCategory" AS ENUM ('CUSTOMER', 'INTERNAL');

-- CreateEnum
CREATE TYPE "app"."AccountStatus" AS ENUM ('PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'LOCKED', 'DEACTIVATED');

-- CreateEnum
CREATE TYPE "app"."AccountMode" AS ENUM ('BUYER', 'SELLER');

-- CreateEnum
CREATE TYPE "app"."RefreshTokenStatus" AS ENUM ('ACTIVE', 'ROTATED', 'REVOKED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "app"."VerificationPurpose" AS ENUM ('EMAIL_VERIFY', 'PHONE_VERIFY', 'PASSWORD_RESET');

-- CreateEnum
CREATE TYPE "app"."SecurityEventType" AS ENUM ('LOGIN_LOCKOUT', 'REFRESH_TOKEN_REUSE_DETECTED', 'PRIVILEGE_ESCALATION_ATTEMPT', 'PRIVILEGE_REVOKED', 'ACCOUNT_SUSPENDED', 'PASSWORD_RESET_COMPLETED', 'SESSION_REVOKED');

-- CreateEnum
CREATE TYPE "app"."SecuritySeverity" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateTable
CREATE TABLE "app"."users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" VARCHAR(255),
    "phone_e164" VARCHAR(20),
    "password_hash" TEXT NOT NULL,
    "user_category" "app"."UserCategory" NOT NULL DEFAULT 'CUSTOMER',
    "status" "app"."AccountStatus" NOT NULL DEFAULT 'PENDING_VERIFICATION',
    "email_verified_at" TIMESTAMPTZ(6),
    "phone_verified_at" TIMESTAMPTZ(6),
    "failed_login_attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(6),
    "last_login_at" TIMESTAMPTZ(6),
    "password_changed_at" TIMESTAMPTZ(6),
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."user_profiles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "full_name" VARCHAR(150) NOT NULL,
    "full_name_nepali" VARCHAR(150),
    "active_mode" "app"."AccountMode" NOT NULL DEFAULT 'BUYER',
    "avatar_url" VARCHAR(500),
    "preferred_language" VARCHAR(10) NOT NULL DEFAULT 'en',
    "province" VARCHAR(80),
    "district" VARCHAR(80),
    "municipality" VARCHAR(120),
    "ward_number" INTEGER,
    "locality_street" VARCHAR(200),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "user_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."branches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "name_nepali" VARCHAR(120),
    "province" VARCHAR(80) NOT NULL,
    "district" VARCHAR(80) NOT NULL,
    "municipality" VARCHAR(120),
    "ward_number" INTEGER,
    "address_line" VARCHAR(200),
    "phone_e164" VARCHAR(20),
    "is_headquarters" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "branches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."roles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(50) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" TEXT,
    "is_system" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."permissions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(100) NOT NULL,
    "resource" VARCHAR(50) NOT NULL,
    "action" VARCHAR(50) NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."role_permissions" (
    "role_id" UUID NOT NULL,
    "permission_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("role_id","permission_id")
);

-- CreateTable
CREATE TABLE "app"."user_roles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "branch_id" UUID,
    "assigned_by_id" UUID,
    "assigned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by_id" UUID,
    "revoke_reason" VARCHAR(255),

    CONSTRAINT "user_roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."user_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "token_family_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "device_label" VARCHAR(120),
    "user_agent" VARCHAR(512),
    "ip_address" VARCHAR(45),
    "last_used_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "revoke_reason" VARCHAR(100),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "user_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."refresh_tokens" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "session_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_family_id" UUID NOT NULL,
    "token_hash" VARCHAR(128) NOT NULL,
    "parent_token_id" UUID,
    "replaced_by_token_id" UUID,
    "status" "app"."RefreshTokenStatus" NOT NULL DEFAULT 'ACTIVE',
    "used_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "revoke_reason" VARCHAR(100),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."verification_tokens" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "purpose" "app"."VerificationPurpose" NOT NULL,
    "target" VARCHAR(255) NOT NULL,
    "token_hash" VARCHAR(128) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "consumed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "verification_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."login_history" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID,
    "identifier" VARCHAR(255) NOT NULL,
    "success" BOOLEAN NOT NULL,
    "failure_reason" VARCHAR(100),
    "ip_address" VARCHAR(45),
    "user_agent" VARCHAR(512),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "login_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."audit_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "actor_user_id" UUID,
    "action" VARCHAR(100) NOT NULL,
    "target_type" VARCHAR(80) NOT NULL,
    "target_id" VARCHAR(100),
    "metadata" JSONB,
    "ip_address" VARCHAR(45),
    "user_agent" VARCHAR(512),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."security_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID,
    "event_type" "app"."SecurityEventType" NOT NULL,
    "severity" "app"."SecuritySeverity" NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "metadata" JSONB,
    "ip_address" VARCHAR(45),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "security_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "app"."users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_phone_e164_key" ON "app"."users"("phone_e164");

-- CreateIndex
CREATE INDEX "users_status_user_category_idx" ON "app"."users"("status", "user_category");

-- CreateIndex
CREATE INDEX "users_created_at_idx" ON "app"."users"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "user_profiles_user_id_key" ON "app"."user_profiles"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "branches_code_key" ON "app"."branches"("code");

-- CreateIndex
CREATE INDEX "branches_is_active_idx" ON "app"."branches"("is_active");

-- CreateIndex
CREATE UNIQUE INDEX "roles_code_key" ON "app"."roles"("code");

-- CreateIndex
CREATE UNIQUE INDEX "permissions_code_key" ON "app"."permissions"("code");

-- CreateIndex
CREATE INDEX "permissions_resource_action_idx" ON "app"."permissions"("resource", "action");

-- CreateIndex
CREATE INDEX "user_roles_user_id_revoked_at_idx" ON "app"."user_roles"("user_id", "revoked_at");

-- CreateIndex
CREATE INDEX "user_roles_revoked_at_expires_at_idx" ON "app"."user_roles"("revoked_at", "expires_at");

-- CreateIndex
CREATE INDEX "user_roles_role_id_idx" ON "app"."user_roles"("role_id");

-- CreateIndex
CREATE INDEX "user_roles_branch_id_idx" ON "app"."user_roles"("branch_id");

-- CreateIndex
CREATE UNIQUE INDEX "user_sessions_token_family_id_key" ON "app"."user_sessions"("token_family_id");

-- CreateIndex
CREATE INDEX "user_sessions_user_id_revoked_at_idx" ON "app"."user_sessions"("user_id", "revoked_at");

-- CreateIndex
CREATE INDEX "user_sessions_expires_at_idx" ON "app"."user_sessions"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "app"."refresh_tokens"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_replaced_by_token_id_key" ON "app"."refresh_tokens"("replaced_by_token_id");

-- CreateIndex
CREATE INDEX "refresh_tokens_session_id_status_idx" ON "app"."refresh_tokens"("session_id", "status");

-- CreateIndex
CREATE INDEX "refresh_tokens_token_family_id_status_idx" ON "app"."refresh_tokens"("token_family_id", "status");

-- CreateIndex
CREATE INDEX "refresh_tokens_expires_at_idx" ON "app"."refresh_tokens"("expires_at");

-- CreateIndex
CREATE INDEX "verification_tokens_token_hash_idx" ON "app"."verification_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "verification_tokens_user_id_purpose_consumed_at_idx" ON "app"."verification_tokens"("user_id", "purpose", "consumed_at");

-- CreateIndex
CREATE INDEX "verification_tokens_expires_at_idx" ON "app"."verification_tokens"("expires_at");

-- CreateIndex
CREATE INDEX "login_history_user_id_created_at_idx" ON "app"."login_history"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "login_history_identifier_created_at_idx" ON "app"."login_history"("identifier", "created_at");

-- CreateIndex
CREATE INDEX "login_history_ip_address_created_at_idx" ON "app"."login_history"("ip_address", "created_at");

-- CreateIndex
CREATE INDEX "audit_logs_actor_user_id_created_at_idx" ON "app"."audit_logs"("actor_user_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_logs_target_type_target_id_idx" ON "app"."audit_logs"("target_type", "target_id");

-- CreateIndex
CREATE INDEX "audit_logs_created_at_idx" ON "app"."audit_logs"("created_at");

-- CreateIndex
CREATE INDEX "security_events_severity_created_at_idx" ON "app"."security_events"("severity", "created_at");

-- CreateIndex
CREATE INDEX "security_events_user_id_created_at_idx" ON "app"."security_events"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "security_events_event_type_idx" ON "app"."security_events"("event_type");

-- AddForeignKey
ALTER TABLE "app"."user_profiles" ADD CONSTRAINT "user_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."role_permissions" ADD CONSTRAINT "role_permissions_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "app"."roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."role_permissions" ADD CONSTRAINT "role_permissions_permission_id_fkey" FOREIGN KEY ("permission_id") REFERENCES "app"."permissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."user_roles" ADD CONSTRAINT "user_roles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."user_roles" ADD CONSTRAINT "user_roles_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "app"."roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."user_roles" ADD CONSTRAINT "user_roles_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "app"."branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."user_roles" ADD CONSTRAINT "user_roles_assigned_by_id_fkey" FOREIGN KEY ("assigned_by_id") REFERENCES "app"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."user_roles" ADD CONSTRAINT "user_roles_revoked_by_id_fkey" FOREIGN KEY ("revoked_by_id") REFERENCES "app"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."user_sessions" ADD CONSTRAINT "user_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."refresh_tokens" ADD CONSTRAINT "refresh_tokens_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "app"."user_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."refresh_tokens" ADD CONSTRAINT "refresh_tokens_parent_token_id_fkey" FOREIGN KEY ("parent_token_id") REFERENCES "app"."refresh_tokens"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."refresh_tokens" ADD CONSTRAINT "refresh_tokens_replaced_by_token_id_fkey" FOREIGN KEY ("replaced_by_token_id") REFERENCES "app"."refresh_tokens"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."verification_tokens" ADD CONSTRAINT "verification_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."login_history" ADD CONSTRAINT "login_history_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "app"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."security_events" ADD CONSTRAINT "security_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- =============================================================================
-- PostgreSQL SQL-Only Integrity Constraints, Partial Indexes & Append-Only Triggers
-- =============================================================================

-- 1. At least one contact identifier (email or phone_e164) must be present
ALTER TABLE "app"."users"
  ADD CONSTRAINT "chk_users_contact_present"
  CHECK ("email" IS NOT NULL OR "phone_e164" IS NOT NULL);

-- 2. Email addresses must be stored normalized in lowercase
ALTER TABLE "app"."users"
  ADD CONSTRAINT "chk_users_email_lowercase"
  CHECK ("email" IS NULL OR "email" = LOWER("email"));

-- 3. Non-negative counters
ALTER TABLE "app"."users"
  ADD CONSTRAINT "chk_users_failed_login_attempts_non_negative"
  CHECK ("failed_login_attempts" >= 0);

ALTER TABLE "app"."verification_tokens"
  ADD CONSTRAINT "chk_verification_tokens_attempts_non_negative"
  CHECK ("attempts" >= 0);

-- 4. Nepal ward number bounds (1..35)
ALTER TABLE "app"."user_profiles"
  ADD CONSTRAINT "chk_user_profiles_ward_range"
  CHECK ("ward_number" IS NULL OR ("ward_number" BETWEEN 1 AND 35));

ALTER TABLE "app"."branches"
  ADD CONSTRAINT "chk_branches_ward_range"
  CHECK ("ward_number" IS NULL OR ("ward_number" BETWEEN 1 AND 35));

-- 5. Role expiration must be strictly after assignment time
ALTER TABLE "app"."user_roles"
  ADD CONSTRAINT "chk_user_roles_expires_after_assigned"
  CHECK ("expires_at" IS NULL OR "expires_at" > "assigned_at");

-- 6. Prevent duplicate active (non-revoked) role+branch assignments while retaining history
CREATE UNIQUE INDEX "uq_user_roles_active_assignment"
  ON "app"."user_roles" (
    "user_id",
    "role_id",
    COALESCE("branch_id", '00000000-0000-0000-0000-000000000000'::uuid)
  )
  WHERE "revoked_at" IS NULL;

-- 7. Partial index for active verification tokens
CREATE INDEX "idx_verification_tokens_active"
  ON "app"."verification_tokens" ("user_id", "purpose")
  WHERE "consumed_at" IS NULL;

-- 8. Append-only immutability enforcement for audit_logs and security_events
CREATE OR REPLACE FUNCTION "app"."prevent_audit_mutation"()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Rows in %.% are append-only and cannot be %d.',
    TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_audit_logs_append_only"
  BEFORE UPDATE OR DELETE ON "app"."audit_logs"
  FOR EACH ROW
  EXECUTE FUNCTION "app"."prevent_audit_mutation"();

CREATE TRIGGER "trg_security_events_append_only"
  BEFORE UPDATE OR DELETE ON "app"."security_events"
  FOR EACH ROW
  EXECUTE FUNCTION "app"."prevent_audit_mutation"();