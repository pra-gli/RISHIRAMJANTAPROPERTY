-- CreateEnum
CREATE TYPE "app"."UploadTargetKind" AS ENUM ('PROPERTY_MEDIA', 'PROPERTY_DOCUMENT');

-- CreateEnum
CREATE TYPE "app"."UploadSessionStatus" AS ENUM ('PENDING_UPLOAD', 'PROCESSING_PROMOTION', 'COMPLETED', 'ABORTED', 'EXPIRED', 'FAILED');

-- CreateEnum
CREATE TYPE "app"."FileScanStatus" AS ENUM ('PENDING', 'SCANNING', 'CLEAN', 'INFECTED', 'FAILED');

-- CreateEnum
CREATE TYPE "app"."LegalHoldScope" AS ENUM ('PROPERTY', 'DOCUMENT');

-- CreateEnum
CREATE TYPE "app"."LegalHoldStatus" AS ENUM ('ACTIVE', 'RELEASE_PENDING', 'RELEASE_FAILED', 'RELEASED');

-- CreateEnum
CREATE TYPE "app"."LegalHoldCoverageStatus" AS ENUM ('ACTIVE', 'RELEASE_PENDING', 'RELEASE_FAILED', 'RELEASED');

-- CreateEnum
CREATE TYPE "app"."ProviderHoldDesiredMode" AS ENUM ('ON', 'OFF');

-- CreateEnum
CREATE TYPE "app"."ProviderHoldActualMode" AS ENUM ('NONE', 'LEGAL_HOLD_ON', 'UNVERIFIED_LOCK', 'UNKNOWN', 'NOT_APPLICABLE');

-- CreateEnum
CREATE TYPE "app"."ProviderHoldSyncStatus" AS ENUM ('IDLE', 'IN_FLIGHT', 'SYNCED', 'UNKNOWN_OUTCOME', 'FAILED', 'NOT_APPLICABLE');

-- CreateEnum
CREATE TYPE "app"."ProviderHoldSyncCertainty" AS ENUM ('CONFIRMED', 'UNVERIFIED', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "app"."ObjectKeyStatus" AS ENUM ('ACTIVE', 'DELETING', 'DELETED');

-- CreateEnum
CREATE TYPE "app"."ObjectVersionPurgeStatus" AS ENUM ('RETAINED', 'PENDING_DELETE', 'DELETED');

-- CreateEnum
CREATE TYPE "app"."ObjectDeletionReason" AS ENUM ('ORPHAN_STAGING', 'PROMOTION_STAGING_RETIRED', 'MEDIA_PURGE', 'DOCUMENT_PURGE', 'RECONCILIATION');

-- CreateEnum
CREATE TYPE "app"."ObjectDeletionJobStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'CANCELLED', 'FAILED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "app"."SecurityEventType" ADD VALUE 'LEGAL_HOLD_DRIFT_DETECTED';
ALTER TYPE "app"."SecurityEventType" ADD VALUE 'UNEXPECTED_OBJECT_VERSION';

-- AlterTable
ALTER TABLE "app"."properties" ADD COLUMN     "legal_hold" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "app"."property_documents" ADD COLUMN     "cdr_applied" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "cdr_provenance" JSONB,
ADD COLUMN     "derived_sanitized_bucket" VARCHAR(100),
ADD COLUMN     "derived_sanitized_mime_type" VARCHAR(100),
ADD COLUMN     "derived_sanitized_object_key" VARCHAR(500),
ADD COLUMN     "derived_sanitized_sha256_hex" VARCHAR(64),
ADD COLUMN     "derived_sanitized_size_bytes" INTEGER,
ADD COLUMN     "derived_sanitized_version_id" VARCHAR(255),
ADD COLUMN     "page_count" INTEGER,
ADD COLUMN     "purged_at" TIMESTAMPTZ(6),
ADD COLUMN     "scan_status" "app"."FileScanStatus" NOT NULL DEFAULT 'PENDING',
ADD COLUMN     "scanned_at" TIMESTAMPTZ(6),
ADD COLUMN     "storage_version_id" VARCHAR(255),
ADD COLUMN     "upload_session_id" UUID,
ALTER COLUMN "storage_bucket" DROP NOT NULL,
ALTER COLUMN "object_key" DROP NOT NULL;

-- AlterTable
ALTER TABLE "app"."property_media" ADD COLUMN     "clean_version_id" VARCHAR(255),
ADD COLUMN     "pending_clean_bucket" VARCHAR(100),
ADD COLUMN     "processing_attempt_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "processing_lease_expires_at" TIMESTAMPTZ(6),
ADD COLUMN     "processing_lease_token" UUID,
ADD COLUMN     "processing_provenance" JSONB,
ADD COLUMN     "purged_at" TIMESTAMPTZ(6),
ADD COLUMN     "sanitized_bucket" VARCHAR(100),
ADD COLUMN     "sanitized_object_key" VARCHAR(500),
ADD COLUMN     "sanitized_sha256_hex" VARCHAR(64),
ADD COLUMN     "sanitized_version_id" VARCHAR(255),
ADD COLUMN     "scan_status" "app"."FileScanStatus" NOT NULL DEFAULT 'PENDING',
ADD COLUMN     "scanned_at" TIMESTAMPTZ(6),
ADD COLUMN     "staging_version_id" VARCHAR(255),
ADD COLUMN     "upload_session_id" UUID,
ALTER COLUMN "staging_bucket" DROP NOT NULL,
ALTER COLUMN "staging_object_key" DROP NOT NULL;

-- CreateTable
CREATE TABLE "app"."upload_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "property_id" UUID NOT NULL,
    "uploaded_by_user_id" UUID NOT NULL,
    "target_kind" "app"."UploadTargetKind" NOT NULL,
    "declared_media_type" "app"."PropertyMediaType",
    "declared_document_type" "app"."PropertyDocumentType",
    "declared_mime_type" VARCHAR(100) NOT NULL,
    "declared_file_name" VARCHAR(255) NOT NULL,
    "declared_size_bytes" INTEGER NOT NULL,
    "title" VARCHAR(150),
    "document_number" VARCHAR(100),
    "issued_date" DATE,
    "issuing_office" VARCHAR(150),
    "is_cover" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "alt_text" VARCHAR(250),
    "staging_bucket" VARCHAR(100),
    "staging_object_key" VARCHAR(500),
    "staging_version_id" VARCHAR(255),
    "expected_etag" VARCHAR(128),
    "observed_sha256_hex" VARCHAR(64),
    "multipart_upload_id" VARCHAR(255),
    "presigned_expires_at" TIMESTAMPTZ(6) NOT NULL,
    "capability_usable_until" TIMESTAMPTZ(6) NOT NULL,
    "status" "app"."UploadSessionStatus" NOT NULL DEFAULT 'PENDING_UPLOAD',
    "completion_idempotency_key" VARCHAR(128),
    "lease_token" UUID,
    "lease_expires_at" TIMESTAMPTZ(6),
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "last_error" VARCHAR(500),
    "completed_at" TIMESTAMPTZ(6),
    "aborted_at" TIMESTAMPTZ(6),
    "failed_at" TIMESTAMPTZ(6),
    "purged_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "upload_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."object_keys" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "bucket" VARCHAR(100) NOT NULL,
    "object_key" VARCHAR(500) NOT NULL,
    "status" "app"."ObjectKeyStatus" NOT NULL DEFAULT 'ACTIVE',
    "active_ref_count" INTEGER NOT NULL DEFAULT 0,
    "writer_sealed" BOOLEAN NOT NULL DEFAULT false,
    "capability_usable_until" TIMESTAMPTZ(6),
    "last_full_version_enum_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "object_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."object_versions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "object_key_id" UUID NOT NULL,
    "bucket" VARCHAR(100) NOT NULL,
    "object_key" VARCHAR(500) NOT NULL,
    "version_id" VARCHAR(255) NOT NULL,
    "is_delete_marker" BOOLEAN NOT NULL DEFAULT false,
    "purge_status" "app"."ObjectVersionPurgeStatus" NOT NULL DEFAULT 'RETAINED',
    "desired_hold_mode" "app"."ProviderHoldDesiredMode" NOT NULL DEFAULT 'OFF',
    "actual_provider_mode" "app"."ProviderHoldActualMode" NOT NULL DEFAULT 'NONE',
    "sync_status" "app"."ProviderHoldSyncStatus" NOT NULL DEFAULT 'IDLE',
    "sync_certainty" "app"."ProviderHoldSyncCertainty" NOT NULL DEFAULT 'CONFIRMED',
    "has_ambiguous_prior_off" BOOLEAN NOT NULL DEFAULT false,
    "hold_generation" BIGINT NOT NULL DEFAULT 1,
    "sync_lease_owner" VARCHAR(120),
    "sync_lease_token" UUID,
    "sync_lease_expires_at" TIMESTAMPTZ(6),
    "inflight_op" "app"."ProviderHoldDesiredMode",
    "inflight_started_at" TIMESTAMPTZ(6),
    "sync_attempt_count" INTEGER NOT NULL DEFAULT 0,
    "next_sync_attempt_at" TIMESTAMPTZ(6),
    "last_sync_error" VARCHAR(500),
    "last_verified_at" TIMESTAMPTZ(6),
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "object_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."legal_holds" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "property_id" UUID NOT NULL,
    "property_document_id" UUID,
    "scope" "app"."LegalHoldScope" NOT NULL,
    "status" "app"."LegalHoldStatus" NOT NULL DEFAULT 'ACTIVE',
    "reason" VARCHAR(500) NOT NULL,
    "idempotency_key" VARCHAR(128),
    "applied_by_user_id" UUID NOT NULL,
    "applied_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "release_requested_by_user_id" UUID,
    "release_requested_at" TIMESTAMPTZ(6),
    "release_reason" VARCHAR(500),
    "released_by_user_id" UUID,
    "released_at" TIMESTAMPTZ(6),
    "cancelled_release_by_user_id" UUID,
    "cancelled_release_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "legal_holds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."legal_hold_coverages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "legal_hold_id" UUID NOT NULL,
    "object_version_id" UUID NOT NULL,
    "coverage_status" "app"."LegalHoldCoverageStatus" NOT NULL DEFAULT 'ACTIVE',
    "desired_provider_mode" "app"."ProviderHoldDesiredMode" NOT NULL DEFAULT 'ON',
    "superseded_by_hold_id" UUID,
    "sync_attempt_count" INTEGER NOT NULL DEFAULT 0,
    "next_sync_attempt_at" TIMESTAMPTZ(6),
    "last_sync_error" VARCHAR(500),
    "released_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "legal_hold_coverages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."deletion_circuit_breaker" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "is_tripped" BOOLEAN NOT NULL DEFAULT false,
    "trip_reason" VARCHAR(500),
    "tripped_at" TIMESTAMPTZ(6),
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "cleared_by_user_id" UUID,
    "cleared_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "deletion_circuit_breaker_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."object_deletion_jobs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "object_key_id" UUID NOT NULL,
    "bucket" VARCHAR(100) NOT NULL,
    "object_key" VARCHAR(500) NOT NULL,
    "reason" "app"."ObjectDeletionReason" NOT NULL,
    "status" "app"."ObjectDeletionJobStatus" NOT NULL DEFAULT 'PENDING',
    "lease_token" UUID,
    "lease_expires_at" TIMESTAMPTZ(6),
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 8,
    "next_attempt_at" TIMESTAMPTZ(6),
    "last_error" VARCHAR(500),
    "cancelled_reason" VARCHAR(200),
    "cancelled_at" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6),
    "failed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "object_deletion_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "upload_sessions_staging_object_key_key" ON "app"."upload_sessions"("staging_object_key");

-- CreateIndex
CREATE UNIQUE INDEX "upload_sessions_completion_idempotency_key_key" ON "app"."upload_sessions"("completion_idempotency_key");

-- CreateIndex
CREATE INDEX "upload_sessions_property_id_status_created_at_idx" ON "app"."upload_sessions"("property_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "upload_sessions_status_presigned_expires_at_idx" ON "app"."upload_sessions"("status", "presigned_expires_at");

-- CreateIndex
CREATE INDEX "upload_sessions_status_lease_expires_at_idx" ON "app"."upload_sessions"("status", "lease_expires_at");

-- CreateIndex
CREATE INDEX "upload_sessions_capability_usable_until_purged_at_idx" ON "app"."upload_sessions"("capability_usable_until", "purged_at");

-- CreateIndex
CREATE INDEX "object_keys_status_active_ref_count_idx" ON "app"."object_keys"("status", "active_ref_count");

-- CreateIndex
CREATE INDEX "object_keys_capability_usable_until_idx" ON "app"."object_keys"("capability_usable_until");

-- CreateIndex
CREATE UNIQUE INDEX "object_keys_bucket_object_key_key" ON "app"."object_keys"("bucket", "object_key");

-- CreateIndex
CREATE INDEX "object_versions_object_key_id_purge_status_idx" ON "app"."object_versions"("object_key_id", "purge_status");

-- CreateIndex
CREATE INDEX "object_versions_sync_status_sync_lease_expires_at_idx" ON "app"."object_versions"("sync_status", "sync_lease_expires_at");

-- CreateIndex
CREATE INDEX "object_versions_desired_hold_mode_actual_provider_mode_next_idx" ON "app"."object_versions"("desired_hold_mode", "actual_provider_mode", "next_sync_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "object_versions_bucket_object_key_version_id_key" ON "app"."object_versions"("bucket", "object_key", "version_id");

-- CreateIndex
CREATE UNIQUE INDEX "legal_holds_idempotency_key_key" ON "app"."legal_holds"("idempotency_key");

-- CreateIndex
CREATE INDEX "legal_holds_property_id_status_idx" ON "app"."legal_holds"("property_id", "status");

-- CreateIndex
CREATE INDEX "legal_holds_property_document_id_status_idx" ON "app"."legal_holds"("property_document_id", "status");

-- CreateIndex
CREATE INDEX "legal_hold_coverages_object_version_id_coverage_status_idx" ON "app"."legal_hold_coverages"("object_version_id", "coverage_status");

-- CreateIndex
CREATE INDEX "legal_hold_coverages_coverage_status_next_sync_attempt_at_idx" ON "app"."legal_hold_coverages"("coverage_status", "next_sync_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "legal_hold_coverages_legal_hold_id_object_version_id_key" ON "app"."legal_hold_coverages"("legal_hold_id", "object_version_id");

-- CreateIndex
CREATE INDEX "object_deletion_jobs_status_next_attempt_at_idx" ON "app"."object_deletion_jobs"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "object_deletion_jobs_status_lease_expires_at_idx" ON "app"."object_deletion_jobs"("status", "lease_expires_at");

-- CreateIndex
CREATE INDEX "object_deletion_jobs_object_key_id_status_idx" ON "app"."object_deletion_jobs"("object_key_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "property_documents_upload_session_id_key" ON "app"."property_documents"("upload_session_id");

-- CreateIndex
CREATE UNIQUE INDEX "property_documents_derived_sanitized_object_key_key" ON "app"."property_documents"("derived_sanitized_object_key");

-- CreateIndex
CREATE UNIQUE INDEX "property_media_upload_session_id_key" ON "app"."property_media"("upload_session_id");

-- CreateIndex
CREATE UNIQUE INDEX "property_media_sanitized_object_key_key" ON "app"."property_media"("sanitized_object_key");

-- CreateIndex
CREATE INDEX "property_media_processing_status_processing_lease_expires_a_idx" ON "app"."property_media"("processing_status", "processing_lease_expires_at");

-- AddForeignKey
ALTER TABLE "app"."property_media" ADD CONSTRAINT "property_media_upload_session_id_fkey" FOREIGN KEY ("upload_session_id") REFERENCES "app"."upload_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."property_documents" ADD CONSTRAINT "property_documents_upload_session_id_fkey" FOREIGN KEY ("upload_session_id") REFERENCES "app"."upload_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."upload_sessions" ADD CONSTRAINT "upload_sessions_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "app"."properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."upload_sessions" ADD CONSTRAINT "upload_sessions_uploaded_by_user_id_fkey" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."object_versions" ADD CONSTRAINT "object_versions_object_key_id_fkey" FOREIGN KEY ("object_key_id") REFERENCES "app"."object_keys"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."legal_holds" ADD CONSTRAINT "legal_holds_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "app"."properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."legal_holds" ADD CONSTRAINT "legal_holds_property_document_id_fkey" FOREIGN KEY ("property_document_id") REFERENCES "app"."property_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."legal_holds" ADD CONSTRAINT "legal_holds_applied_by_user_id_fkey" FOREIGN KEY ("applied_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."legal_holds" ADD CONSTRAINT "legal_holds_release_requested_by_user_id_fkey" FOREIGN KEY ("release_requested_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."legal_holds" ADD CONSTRAINT "legal_holds_released_by_user_id_fkey" FOREIGN KEY ("released_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."legal_holds" ADD CONSTRAINT "legal_holds_cancelled_release_by_user_id_fkey" FOREIGN KEY ("cancelled_release_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."legal_hold_coverages" ADD CONSTRAINT "legal_hold_coverages_legal_hold_id_fkey" FOREIGN KEY ("legal_hold_id") REFERENCES "app"."legal_holds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."legal_hold_coverages" ADD CONSTRAINT "legal_hold_coverages_object_version_id_fkey" FOREIGN KEY ("object_version_id") REFERENCES "app"."object_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."deletion_circuit_breaker" ADD CONSTRAINT "deletion_circuit_breaker_cleared_by_user_id_fkey" FOREIGN KEY ("cleared_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."object_deletion_jobs" ADD CONSTRAINT "object_deletion_jobs_object_key_id_fkey" FOREIGN KEY ("object_key_id") REFERENCES "app"."object_keys"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =============================================================================
-- Stage 3.4 SQL CHECK Constraints, Partial Indexes & Seeded Singleton Breaker
-- =============================================================================

INSERT INTO "app"."deletion_circuit_breaker" ("id", "is_tripped", "consecutive_failures", "updated_at")
VALUES (1, false, 0, now())
ON CONFLICT ("id") DO NOTHING;

ALTER TABLE "app"."deletion_circuit_breaker"
  ADD CONSTRAINT "chk_deletion_circuit_breaker_singleton"
  CHECK ("id" = 1 AND "consecutive_failures" >= 0);

ALTER TABLE "app"."object_keys"
  ADD CONSTRAINT "chk_object_keys_ref_count_non_negative"
  CHECK ("active_ref_count" >= 0);

ALTER TABLE "app"."object_keys"
  ADD CONSTRAINT "chk_object_keys_deleted_invariant"
  CHECK ("status" <> 'DELETED'::"app"."ObjectKeyStatus" OR ("deleted_at" IS NOT NULL AND "active_ref_count" = 0));

ALTER TABLE "app"."object_versions"
  ADD CONSTRAINT "chk_object_versions_version_id_non_empty"
  CHECK (length(trim("version_id")) > 0);

ALTER TABLE "app"."upload_sessions"
  ADD CONSTRAINT "chk_upload_sessions_size_positive"
  CHECK ("declared_size_bytes" > 0);

ALTER TABLE "app"."upload_sessions"
  ADD CONSTRAINT "chk_upload_sessions_target_paired"
  CHECK (
    (
      "target_kind" = 'PROPERTY_MEDIA'::"app"."UploadTargetKind"
      AND "declared_media_type" IS NOT NULL
      AND "declared_document_type" IS NULL
    )
    OR (
      "target_kind" = 'PROPERTY_DOCUMENT'::"app"."UploadTargetKind"
      AND "declared_document_type" IS NOT NULL
      AND "declared_media_type" IS NULL
      AND "title" IS NOT NULL
      AND length(trim("title")) > 0
    )
  );

ALTER TABLE "app"."upload_sessions"
  ADD CONSTRAINT "chk_upload_sessions_staging_paired"
  CHECK (
    ("staging_bucket" IS NULL AND "staging_object_key" IS NULL)
    OR ("staging_bucket" IS NOT NULL AND "staging_object_key" IS NOT NULL)
  );

ALTER TABLE "app"."property_media"
  ADD CONSTRAINT "chk_property_media_staging_paired"
  CHECK (
    ("staging_bucket" IS NULL AND "staging_object_key" IS NULL)
    OR ("staging_bucket" IS NOT NULL AND "staging_object_key" IS NOT NULL)
  );

ALTER TABLE "app"."property_media"
  ADD CONSTRAINT "chk_property_media_sanitized_paired"
  CHECK (
    ("sanitized_bucket" IS NULL AND "sanitized_object_key" IS NULL)
    OR ("sanitized_bucket" IS NOT NULL AND "sanitized_object_key" IS NOT NULL)
  );

ALTER TABLE "app"."property_media"
  ADD CONSTRAINT "chk_property_media_purged_invariant"
  CHECK (
    "purged_at" IS NULL
    OR (
      "deleted_at" IS NOT NULL
      AND "staging_bucket" IS NULL AND "staging_object_key" IS NULL AND "staging_version_id" IS NULL
      AND "sanitized_bucket" IS NULL AND "sanitized_object_key" IS NULL AND "sanitized_version_id" IS NULL
      AND "clean_bucket" IS NULL AND "clean_object_key" IS NULL AND "clean_version_id" IS NULL
    )
  );

ALTER TABLE "app"."property_media"
  ADD CONSTRAINT "chk_property_media_unpurged_source"
  CHECK (
    "purged_at" IS NOT NULL
    OR "staging_object_key" IS NOT NULL
    OR "sanitized_object_key" IS NOT NULL
    OR "clean_object_key" IS NOT NULL
  );

ALTER TABLE "app"."property_documents"
  ADD CONSTRAINT "chk_property_documents_sanitized_paired"
  CHECK (
    ("derived_sanitized_bucket" IS NULL AND "derived_sanitized_object_key" IS NULL)
    OR ("derived_sanitized_bucket" IS NOT NULL AND "derived_sanitized_object_key" IS NOT NULL)
  );

ALTER TABLE "app"."property_documents"
  ADD CONSTRAINT "chk_property_documents_page_count_positive"
  CHECK ("page_count" IS NULL OR "page_count" > 0);

ALTER TABLE "app"."property_documents"
  ADD CONSTRAINT "chk_property_documents_sanitized_size_positive"
  CHECK ("derived_sanitized_size_bytes" IS NULL OR "derived_sanitized_size_bytes" > 0);

ALTER TABLE "app"."property_documents"
  ADD CONSTRAINT "chk_property_documents_purged_invariant"
  CHECK (
    ("purged_at" IS NULL AND "storage_bucket" IS NOT NULL AND "object_key" IS NOT NULL)
    OR (
      "purged_at" IS NOT NULL
      AND "is_archived" = true
      AND "storage_bucket" IS NULL AND "object_key" IS NULL AND "storage_version_id" IS NULL
      AND "derived_sanitized_bucket" IS NULL AND "derived_sanitized_object_key" IS NULL AND "derived_sanitized_version_id" IS NULL
    )
  );

ALTER TABLE "app"."legal_holds"
  ADD CONSTRAINT "chk_legal_holds_scope_paired"
  CHECK (
    ("scope" = 'PROPERTY'::"app"."LegalHoldScope" AND "property_document_id" IS NULL)
    OR ("scope" = 'DOCUMENT'::"app"."LegalHoldScope" AND "property_document_id" IS NOT NULL)
  );

ALTER TABLE "app"."legal_holds"
  ADD CONSTRAINT "chk_legal_holds_release_invariant"
  CHECK (
    ("status" = 'RELEASED'::"app"."LegalHoldStatus" AND "released_at" IS NOT NULL)
    OR ("status" <> 'RELEASED'::"app"."LegalHoldStatus" AND "released_at" IS NULL)
  );

ALTER TABLE "app"."legal_hold_coverages"
  ADD CONSTRAINT "chk_legal_hold_coverages_release_invariant"
  CHECK (
    ("coverage_status" = 'RELEASED'::"app"."LegalHoldCoverageStatus" AND "released_at" IS NOT NULL)
    OR ("coverage_status" <> 'RELEASED'::"app"."LegalHoldCoverageStatus" AND "released_at" IS NULL)
  );

ALTER TABLE "app"."object_deletion_jobs"
  ADD CONSTRAINT "chk_object_deletion_jobs_attempt_non_negative"
  CHECK ("attempt_count" >= 0 AND "max_attempts" >= 1);

CREATE UNIQUE INDEX "uq_object_deletion_jobs_active_key"
  ON "app"."object_deletion_jobs"("bucket", "object_key")
  WHERE "status" IN ('PENDING'::"app"."ObjectDeletionJobStatus", 'PROCESSING'::"app"."ObjectDeletionJobStatus");

-- =============================================================================
-- Stage 3.4 Controlled SECURITY DEFINER Object Registry & Statement Triggers
-- =============================================================================

-- Internal atomic registry batch mutator (called ONLY by triggers; NOT granted to runtime roles)
CREATE OR REPLACE FUNCTION "app"."_apply_object_registry_batch"(p_slots jsonb)
RETURNS VOID
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_key RECORD;
  v_ver RECORD;
  v_locked_key RECORD;
BEGIN
  IF p_slots IS NULL OR jsonb_array_length(p_slots) = 0 THEN
    RETURN;
  END IF;

  -- Aggregate ref deltas per (bucket, object_key) sorted strictly globally (Rank 6A)
  FOR v_key IN
    WITH raw_slots AS (
      SELECT
        (elem->>'bucket')::varchar(100) AS bucket,
        (elem->>'object_key')::varchar(500) AS object_key,
        (elem->>'delta')::integer AS delta,
        COALESCE((elem->>'writer_sealed')::boolean, false) AS writer_sealed,
        NULLIF(elem->>'capability_usable_until', '')::timestamptz AS capability_usable_until
      FROM jsonb_array_elements(p_slots) AS elem
      WHERE NULLIF(elem->>'bucket', '') IS NOT NULL
        AND NULLIF(elem->>'object_key', '') IS NOT NULL
    ),
    grouped AS (
      SELECT
        bucket,
        object_key,
        SUM(delta)::integer AS net_delta,
        BOOL_OR(writer_sealed) AS any_sealed,
        MAX(capability_usable_until) AS max_cap_until
      FROM raw_slots
      GROUP BY bucket, object_key
      HAVING SUM(delta) <> 0
    )
    SELECT * FROM grouped ORDER BY bucket ASC, object_key ASC
  LOOP
    IF v_key.net_delta > 0 THEN
      INSERT INTO "app"."object_keys" (
        "bucket",
        "object_key",
        "status",
        "active_ref_count",
        "writer_sealed",
        "capability_usable_until",
        "updated_at"
      )
      VALUES (
        v_key.bucket,
        v_key.object_key,
        'ACTIVE'::"app"."ObjectKeyStatus",
        0,
        v_key.any_sealed,
        v_key.max_cap_until,
        now()
      )
      ON CONFLICT ("bucket", "object_key") DO NOTHING;
    END IF;

    SELECT "id", "status", "active_ref_count"
      INTO v_locked_key
      FROM "app"."object_keys"
     WHERE "bucket" = v_key.bucket
       AND "object_key" = v_key.object_key
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Missing object_keys registry entry for %/%.', v_key.bucket, v_key.object_key;
    END IF;

    IF v_key.net_delta > 0 AND v_locked_key."status" <> 'ACTIVE'::"app"."ObjectKeyStatus" THEN
      RAISE EXCEPTION
        'Cannot attach reference to object %/% while registry status is %.',
        v_key.bucket, v_key.object_key, v_locked_key."status";
    END IF;

    IF v_locked_key."active_ref_count" + v_key.net_delta < 0 THEN
      RAISE EXCEPTION
        'Negative object_keys active_ref_count rejected for %/% (% + %).',
        v_key.bucket, v_key.object_key, v_locked_key."active_ref_count", v_key.net_delta;
    END IF;

    UPDATE "app"."object_keys"
       SET "active_ref_count" = "active_ref_count" + v_key.net_delta,
           "writer_sealed" = "writer_sealed" OR v_key.any_sealed,
           "capability_usable_until" = CASE
             WHEN v_key.max_cap_until IS NULL THEN "capability_usable_until"
             WHEN "capability_usable_until" IS NULL THEN v_key.max_cap_until
             ELSE GREATEST("capability_usable_until", v_key.max_cap_until)
           END,
           "updated_at" = now()
     WHERE "id" = v_locked_key."id";
  END LOOP;

  -- Register exact physical versions sorted deterministically (Rank 6B)
  FOR v_ver IN
    WITH raw_vers AS (
      SELECT DISTINCT
        (elem->>'bucket')::varchar(100) AS bucket,
        (elem->>'object_key')::varchar(500) AS object_key,
        COALESCE(NULLIF(elem->>'version_id', ''), 'null')::varchar(255) AS version_id
      FROM jsonb_array_elements(p_slots) AS elem
      WHERE (elem->>'delta')::integer > 0
        AND NULLIF(elem->>'bucket', '') IS NOT NULL
        AND NULLIF(elem->>'object_key', '') IS NOT NULL
    )
    SELECT k."id" AS object_key_id, r.bucket, r.object_key, r.version_id
    FROM raw_vers r
    INNER JOIN "app"."object_keys" k
      ON k."bucket" = r.bucket AND k."object_key" = r.object_key
    ORDER BY r.bucket ASC, r.object_key ASC, r.version_id ASC
  LOOP
    INSERT INTO "app"."object_versions" (
      "object_key_id",
      "bucket",
      "object_key",
      "version_id",
      "is_delete_marker",
      "purge_status",
      "last_verified_at",
      "updated_at"
    )
    VALUES (
      v_ver.object_key_id,
      v_ver.bucket,
      v_ver.object_key,
      v_ver.version_id,
      false,
      'RETAINED'::"app"."ObjectVersionPurgeStatus",
      now(),
      now()
    )
    ON CONFLICT ("bucket", "object_key", "version_id") DO UPDATE
      SET "last_verified_at" = now(),
          "updated_at" = now();
  END LOOP;
END;
$$ LANGUAGE plpgsql;

REVOKE ALL ON FUNCTION "app"."_apply_object_registry_batch"(jsonb) FROM PUBLIC;

-- UploadSession statement triggers
CREATE OR REPLACE FUNCTION "app"."trg_fn_upload_sessions_ins"() RETURNS TRIGGER
SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE v_slots jsonb;
BEGIN
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'bucket', n."staging_bucket",
    'object_key', n."staging_object_key",
    'version_id', n."staging_version_id",
    'delta', 1,
    'writer_sealed', false,
    'capability_usable_until', n."capability_usable_until"
  )), '[]'::jsonb)
  INTO v_slots
  FROM new_rows n
  WHERE n."staging_bucket" IS NOT NULL AND n."staging_object_key" IS NOT NULL;
  PERFORM "app"."_apply_object_registry_batch"(v_slots);
  RETURN NULL;
END; $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."trg_fn_upload_sessions_upd"() RETURNS TRIGGER
SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE v_slots jsonb;
BEGIN
  WITH combined AS (
    SELECT "staging_bucket" AS bucket, "staging_object_key" AS object_key, "staging_version_id" AS version_id,
           -1 AS delta, false AS writer_sealed, NULL::timestamptz AS capability_usable_until
      FROM old_rows WHERE "staging_bucket" IS NOT NULL AND "staging_object_key" IS NOT NULL
    UNION ALL
    SELECT "staging_bucket", "staging_object_key", "staging_version_id",
           1, false, "capability_usable_until"
      FROM new_rows WHERE "staging_bucket" IS NOT NULL AND "staging_object_key" IS NOT NULL
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(c)), '[]'::jsonb) INTO v_slots FROM combined c;
  PERFORM "app"."_apply_object_registry_batch"(v_slots);
  RETURN NULL;
END; $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."trg_fn_upload_sessions_del"() RETURNS TRIGGER
SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE v_slots jsonb;
BEGIN
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'bucket', o."staging_bucket",
    'object_key', o."staging_object_key",
    'version_id', o."staging_version_id",
    'delta', -1,
    'writer_sealed', false
  )), '[]'::jsonb)
  INTO v_slots
  FROM old_rows o
  WHERE o."staging_bucket" IS NOT NULL AND o."staging_object_key" IS NOT NULL;
  PERFORM "app"."_apply_object_registry_batch"(v_slots);
  RETURN NULL;
END; $$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_upload_sessions_registry_ins"
  AFTER INSERT ON "app"."upload_sessions"
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT
  EXECUTE FUNCTION "app"."trg_fn_upload_sessions_ins"();
CREATE TRIGGER "trg_upload_sessions_registry_upd"
  AFTER UPDATE ON "app"."upload_sessions"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
  EXECUTE FUNCTION "app"."trg_fn_upload_sessions_upd"();
CREATE TRIGGER "trg_upload_sessions_registry_del"
  AFTER DELETE ON "app"."upload_sessions"
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT
  EXECUTE FUNCTION "app"."trg_fn_upload_sessions_del"();

-- PropertyMedia statement triggers
CREATE OR REPLACE FUNCTION "app"."trg_fn_property_media_ins"() RETURNS TRIGGER
SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE v_slots jsonb;
BEGIN
  WITH slots AS (
    SELECT "staging_bucket" AS bucket, "staging_object_key" AS object_key, "staging_version_id" AS version_id, 1 AS delta, false AS writer_sealed FROM new_rows WHERE "staging_bucket" IS NOT NULL AND "staging_object_key" IS NOT NULL
    UNION ALL
    SELECT "sanitized_bucket", "sanitized_object_key", "sanitized_version_id", 1, true FROM new_rows WHERE "sanitized_bucket" IS NOT NULL AND "sanitized_object_key" IS NOT NULL
    UNION ALL
    SELECT "clean_bucket", "clean_object_key", "clean_version_id", 1, true FROM new_rows WHERE "clean_bucket" IS NOT NULL AND "clean_object_key" IS NOT NULL
    UNION ALL
    SELECT "pending_clean_bucket", "pending_clean_object_key", NULL::varchar(255), 1, true FROM new_rows WHERE "pending_clean_bucket" IS NOT NULL AND "pending_clean_object_key" IS NOT NULL
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(s)), '[]'::jsonb) INTO v_slots FROM slots s;
  PERFORM "app"."_apply_object_registry_batch"(v_slots);
  RETURN NULL;
END; $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."trg_fn_property_media_upd"() RETURNS TRIGGER
SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE v_slots jsonb;
BEGIN
  WITH slots AS (
    SELECT "staging_bucket" AS bucket, "staging_object_key" AS object_key, "staging_version_id" AS version_id, -1 AS delta, false AS writer_sealed FROM old_rows WHERE "staging_bucket" IS NOT NULL AND "staging_object_key" IS NOT NULL
    UNION ALL
    SELECT "sanitized_bucket", "sanitized_object_key", "sanitized_version_id", -1, false FROM old_rows WHERE "sanitized_bucket" IS NOT NULL AND "sanitized_object_key" IS NOT NULL
    UNION ALL
    SELECT "clean_bucket", "clean_object_key", "clean_version_id", -1, false FROM old_rows WHERE "clean_bucket" IS NOT NULL AND "clean_object_key" IS NOT NULL
    UNION ALL
    SELECT "pending_clean_bucket", "pending_clean_object_key", NULL::varchar(255), -1, false FROM old_rows WHERE "pending_clean_bucket" IS NOT NULL AND "pending_clean_object_key" IS NOT NULL
    UNION ALL
    SELECT "staging_bucket", "staging_object_key", "staging_version_id", 1, false FROM new_rows WHERE "staging_bucket" IS NOT NULL AND "staging_object_key" IS NOT NULL
    UNION ALL
    SELECT "sanitized_bucket", "sanitized_object_key", "sanitized_version_id", 1, true FROM new_rows WHERE "sanitized_bucket" IS NOT NULL AND "sanitized_object_key" IS NOT NULL
    UNION ALL
    SELECT "clean_bucket", "clean_object_key", "clean_version_id", 1, true FROM new_rows WHERE "clean_bucket" IS NOT NULL AND "clean_object_key" IS NOT NULL
    UNION ALL
    SELECT "pending_clean_bucket", "pending_clean_object_key", NULL::varchar(255), 1, true FROM new_rows WHERE "pending_clean_bucket" IS NOT NULL AND "pending_clean_object_key" IS NOT NULL
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(s)), '[]'::jsonb) INTO v_slots FROM slots s;
  PERFORM "app"."_apply_object_registry_batch"(v_slots);
  RETURN NULL;
END; $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."trg_fn_property_media_del"() RETURNS TRIGGER
SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE v_slots jsonb;
BEGIN
  WITH slots AS (
    SELECT "staging_bucket" AS bucket, "staging_object_key" AS object_key, "staging_version_id" AS version_id, -1 AS delta, false AS writer_sealed FROM old_rows WHERE "staging_bucket" IS NOT NULL AND "staging_object_key" IS NOT NULL
    UNION ALL
    SELECT "sanitized_bucket", "sanitized_object_key", "sanitized_version_id", -1, false FROM old_rows WHERE "sanitized_bucket" IS NOT NULL AND "sanitized_object_key" IS NOT NULL
    UNION ALL
    SELECT "clean_bucket", "clean_object_key", "clean_version_id", -1, false FROM old_rows WHERE "clean_bucket" IS NOT NULL AND "clean_object_key" IS NOT NULL
    UNION ALL
    SELECT "pending_clean_bucket", "pending_clean_object_key", NULL::varchar(255), -1, false FROM old_rows WHERE "pending_clean_bucket" IS NOT NULL AND "pending_clean_object_key" IS NOT NULL
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(s)), '[]'::jsonb) INTO v_slots FROM slots s;
  PERFORM "app"."_apply_object_registry_batch"(v_slots);
  RETURN NULL;
END; $$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_property_media_registry_ins"
  AFTER INSERT ON "app"."property_media"
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT
  EXECUTE FUNCTION "app"."trg_fn_property_media_ins"();
CREATE TRIGGER "trg_property_media_registry_upd"
  AFTER UPDATE ON "app"."property_media"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
  EXECUTE FUNCTION "app"."trg_fn_property_media_upd"();
CREATE TRIGGER "trg_property_media_registry_del"
  AFTER DELETE ON "app"."property_media"
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT
  EXECUTE FUNCTION "app"."trg_fn_property_media_del"();

-- PropertyDocument statement triggers
CREATE OR REPLACE FUNCTION "app"."trg_fn_property_documents_ins"() RETURNS TRIGGER
SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE v_slots jsonb;
BEGIN
  WITH slots AS (
    SELECT "storage_bucket" AS bucket, "object_key" AS object_key, "storage_version_id" AS version_id, 1 AS delta, true AS writer_sealed FROM new_rows WHERE "storage_bucket" IS NOT NULL AND "object_key" IS NOT NULL
    UNION ALL
    SELECT "derived_sanitized_bucket", "derived_sanitized_object_key", "derived_sanitized_version_id", 1, true FROM new_rows WHERE "derived_sanitized_bucket" IS NOT NULL AND "derived_sanitized_object_key" IS NOT NULL
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(s)), '[]'::jsonb) INTO v_slots FROM slots s;
  PERFORM "app"."_apply_object_registry_batch"(v_slots);
  RETURN NULL;
END; $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."trg_fn_property_documents_upd"() RETURNS TRIGGER
SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE v_slots jsonb;
BEGIN
  WITH slots AS (
    SELECT "storage_bucket" AS bucket, "object_key" AS object_key, "storage_version_id" AS version_id, -1 AS delta, false AS writer_sealed FROM old_rows WHERE "storage_bucket" IS NOT NULL AND "object_key" IS NOT NULL
    UNION ALL
    SELECT "derived_sanitized_bucket", "derived_sanitized_object_key", "derived_sanitized_version_id", -1, false FROM old_rows WHERE "derived_sanitized_bucket" IS NOT NULL AND "derived_sanitized_object_key" IS NOT NULL
    UNION ALL
    SELECT "storage_bucket", "storage_object_key", "storage_version_id", 1, true FROM (
      SELECT "storage_bucket", "object_key" AS "storage_object_key", "storage_version_id" FROM new_rows WHERE "storage_bucket" IS NOT NULL AND "object_key" IS NOT NULL
    ) s1
    UNION ALL
    SELECT "derived_sanitized_bucket", "derived_sanitized_object_key", "derived_sanitized_version_id", 1, true FROM new_rows WHERE "derived_sanitized_bucket" IS NOT NULL AND "derived_sanitized_object_key" IS NOT NULL
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(s)), '[]'::jsonb) INTO v_slots FROM slots s;
  PERFORM "app"."_apply_object_registry_batch"(v_slots);
  RETURN NULL;
END; $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."trg_fn_property_documents_del"() RETURNS TRIGGER
SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE v_slots jsonb;
BEGIN
  WITH slots AS (
    SELECT "storage_bucket" AS bucket, "object_key" AS object_key, "storage_version_id" AS version_id, -1 AS delta, false AS writer_sealed FROM old_rows WHERE "storage_bucket" IS NOT NULL AND "object_key" IS NOT NULL
    UNION ALL
    SELECT "derived_sanitized_bucket", "derived_sanitized_object_key", "derived_sanitized_version_id", -1, false FROM old_rows WHERE "derived_sanitized_bucket" IS NOT NULL AND "derived_sanitized_object_key" IS NOT NULL
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(s)), '[]'::jsonb) INTO v_slots FROM slots s;
  PERFORM "app"."_apply_object_registry_batch"(v_slots);
  RETURN NULL;
END; $$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_property_documents_registry_ins"
  AFTER INSERT ON "app"."property_documents"
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT
  EXECUTE FUNCTION "app"."trg_fn_property_documents_ins"();
CREATE TRIGGER "trg_property_documents_registry_upd"
  AFTER UPDATE ON "app"."property_documents"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
  EXECUTE FUNCTION "app"."trg_fn_property_documents_upd"();
CREATE TRIGGER "trg_property_documents_registry_del"
  AFTER DELETE ON "app"."property_documents"
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT
  EXECUTE FUNCTION "app"."trg_fn_property_documents_del"();

-- Controlled Runtime Entrypoints (SECURITY DEFINER)
CREATE OR REPLACE FUNCTION "app"."stage34_register_object_versions"(p_versions jsonb)
RETURNS INTEGER
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_item RECORD;
  v_key_id UUID;
  v_count INTEGER := 0;
BEGIN
  IF p_versions IS NULL OR jsonb_array_length(p_versions) = 0 THEN
    RETURN 0;
  END IF;

  -- Lock 6A keys sorted first
  FOR v_item IN
    SELECT DISTINCT
      (elem->>'bucket')::varchar(100) AS bucket,
      (elem->>'object_key')::varchar(500) AS object_key
    FROM jsonb_array_elements(p_versions) AS elem
    ORDER BY 1 ASC, 2 ASC
  LOOP
    SELECT "id" INTO v_key_id
      FROM "app"."object_keys"
     WHERE "bucket" = v_item.bucket
       AND "object_key" = v_item.object_key
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Cannot register versions for unknown key %/%.', v_item.bucket, v_item.object_key;
    END IF;

    UPDATE "app"."object_keys"
       SET "last_full_version_enum_at" = now(),
           "updated_at" = now()
     WHERE "id" = v_key_id;
  END LOOP;

  -- Upsert 6B versions sorted deterministically
  FOR v_item IN
    SELECT DISTINCT
      k."id" AS object_key_id,
      (elem->>'bucket')::varchar(100) AS bucket,
      (elem->>'object_key')::varchar(500) AS object_key,
      COALESCE(NULLIF(elem->>'version_id', ''), 'null')::varchar(255) AS version_id,
      COALESCE((elem->>'is_delete_marker')::boolean, false) AS is_delete_marker
    FROM jsonb_array_elements(p_versions) AS elem
    INNER JOIN "app"."object_keys" k
      ON k."bucket" = (elem->>'bucket')::varchar(100)
     AND k."object_key" = (elem->>'object_key')::varchar(500)
    ORDER BY 2 ASC, 3 ASC, 4 ASC
  LOOP
    INSERT INTO "app"."object_versions" (
      "object_key_id",
      "bucket",
      "object_key",
      "version_id",
      "is_delete_marker",
      "purge_status",
      "last_verified_at",
      "updated_at"
    )
    VALUES (
      v_item.object_key_id,
      v_item.bucket,
      v_item.object_key,
      v_item.version_id,
      v_item.is_delete_marker,
      'RETAINED'::"app"."ObjectVersionPurgeStatus",
      now(),
      now()
    )
    ON CONFLICT ("bucket", "object_key", "version_id") DO UPDATE
      SET "is_delete_marker" = EXCLUDED."is_delete_marker",
          "last_verified_at" = now(),
          "updated_at" = now();

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."stage34_seal_object_key"(
  p_bucket text,
  p_object_key text,
  p_writer_sealed boolean,
  p_capability_usable_until timestamptz DEFAULT NULL
)
RETURNS UUID
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE v_id UUID;
BEGIN
  SELECT "id" INTO v_id
    FROM "app"."object_keys"
   WHERE "bucket" = p_bucket AND "object_key" = p_object_key
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Object key %/% not registered.', p_bucket, p_object_key;
  END IF;

  UPDATE "app"."object_keys"
     SET "writer_sealed" = "writer_sealed" OR COALESCE(p_writer_sealed, false),
         "capability_usable_until" = COALESCE(p_capability_usable_until, "capability_usable_until"),
         "updated_at" = now()
   WHERE "id" = v_id;

  RETURN v_id;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."stage34_recompute_version_hold_intent"(p_version_ids uuid[])
RETURNS INTEGER
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_row RECORD;
  v_next_desired "app"."ProviderHoldDesiredMode";
  v_updated INTEGER := 0;
BEGIN
  IF p_version_ids IS NULL OR array_length(p_version_ids, 1) IS NULL THEN
    RETURN 0;
  END IF;

  FOR v_row IN
    SELECT "id", "desired_hold_mode", "hold_generation", "sync_status"
      FROM "app"."object_versions"
     WHERE "id" = ANY(p_version_ids)
     ORDER BY "bucket" ASC, "object_key" ASC, "version_id" ASC
     FOR UPDATE
  LOOP
    IF EXISTS (
      SELECT 1 FROM "app"."legal_hold_coverages" c
       WHERE c."object_version_id" = v_row."id"
         AND c."coverage_status" = 'ACTIVE'::"app"."LegalHoldCoverageStatus"
    ) THEN
      v_next_desired := 'ON'::"app"."ProviderHoldDesiredMode";
    ELSE
      v_next_desired := 'OFF'::"app"."ProviderHoldDesiredMode";
    END IF;

    IF v_next_desired IS DISTINCT FROM v_row."desired_hold_mode" THEN
      UPDATE "app"."object_versions"
         SET "desired_hold_mode" = v_next_desired,
             "hold_generation" = v_row."hold_generation" + 1,
             "has_ambiguous_prior_off" = CASE
               WHEN v_next_desired = 'ON'::"app"."ProviderHoldDesiredMode"
                    AND (v_row."sync_status" IN ('UNKNOWN_OUTCOME'::"app"."ProviderHoldSyncStatus", 'IN_FLIGHT'::"app"."ProviderHoldSyncStatus"))
                 THEN true
               ELSE "has_ambiguous_prior_off"
             END,
             "sync_status" = CASE
               WHEN "sync_status" = 'NOT_APPLICABLE'::"app"."ProviderHoldSyncStatus" THEN "sync_status"
               ELSE 'IDLE'::"app"."ProviderHoldSyncStatus"
             END,
             "updated_at" = now()
       WHERE "id" = v_row."id";
      v_updated := v_updated + 1;
    END IF;
  END LOOP;

  RETURN v_updated;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."stage34_claim_version_sync"(
  p_version_id uuid,
  p_worker_id text,
  p_lease_ms integer
)
RETURNS TABLE (
  "claimed" boolean,
  "sync_lease_token" uuid,
  "claimed_generation" bigint,
  "desired_hold_mode" "app"."ProviderHoldDesiredMode",
  "has_ambiguous_prior_off" boolean
)
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_row RECORD;
  v_token UUID := gen_random_uuid();
  v_next_desired "app"."ProviderHoldDesiredMode";
  v_ambiguous boolean;
BEGIN
  SELECT * INTO v_row
    FROM "app"."object_versions"
   WHERE "id" = p_version_id
   FOR UPDATE SKIP LOCKED;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::uuid, 0::bigint, 'OFF'::"app"."ProviderHoldDesiredMode", false;
    RETURN;
  END IF;

  IF v_row."sync_status" = 'IN_FLIGHT'::"app"."ProviderHoldSyncStatus"
     AND v_row."sync_lease_expires_at" IS NOT NULL
     AND v_row."sync_lease_expires_at" > now() THEN
    RETURN QUERY SELECT false, NULL::uuid, 0::bigint, v_row."desired_hold_mode", v_row."has_ambiguous_prior_off";
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM "app"."legal_hold_coverages" c
     WHERE c."object_version_id" = v_row."id"
       AND c."coverage_status" = 'ACTIVE'::"app"."LegalHoldCoverageStatus"
  ) THEN
    v_next_desired := 'ON'::"app"."ProviderHoldDesiredMode";
  ELSE
    v_next_desired := 'OFF'::"app"."ProviderHoldDesiredMode";
  END IF;

  v_ambiguous := v_row."has_ambiguous_prior_off"
    OR (
      v_row."sync_status" = 'IN_FLIGHT'::"app"."ProviderHoldSyncStatus"
      AND v_row."inflight_op" = 'OFF'::"app"."ProviderHoldDesiredMode"
      AND v_next_desired = 'ON'::"app"."ProviderHoldDesiredMode"
    );

  UPDATE "app"."object_versions"
     SET "desired_hold_mode" = v_next_desired,
         "sync_status" = 'IN_FLIGHT'::"app"."ProviderHoldSyncStatus",
         "hold_generation" = v_row."hold_generation" + 1,
         "sync_lease_owner" = left(p_worker_id, 120),
         "sync_lease_token" = v_token,
         "sync_lease_expires_at" = now() + make_interval(secs => GREATEST(1, p_lease_ms) / 1000.0),
         "inflight_op" = v_next_desired,
         "inflight_started_at" = now(),
         "has_ambiguous_prior_off" = v_ambiguous,
         "updated_at" = now()
   WHERE "id" = v_row."id";

  RETURN QUERY SELECT true, v_token, (v_row."hold_generation" + 1), v_next_desired, v_ambiguous;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."stage34_complete_version_sync"(
  p_version_id uuid,
  p_lease_token uuid,
  p_expected_generation bigint,
  p_outcome text,
  p_actual_mode "app"."ProviderHoldActualMode",
  p_sync_certainty "app"."ProviderHoldSyncCertainty",
  p_error text DEFAULT NULL,
  p_clear_ambiguous boolean DEFAULT false
)
RETURNS boolean
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_row RECORD;
  v_sync_status "app"."ProviderHoldSyncStatus";
BEGIN
  SELECT * INTO v_row
    FROM "app"."object_versions"
   WHERE "id" = p_version_id
     AND "sync_lease_token" = p_lease_token
     AND "hold_generation" = p_expected_generation
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  v_sync_status := CASE p_outcome
    WHEN 'SYNCED' THEN 'SYNCED'::"app"."ProviderHoldSyncStatus"
    WHEN 'UNKNOWN_OUTCOME' THEN 'UNKNOWN_OUTCOME'::"app"."ProviderHoldSyncStatus"
    WHEN 'NOT_APPLICABLE' THEN 'NOT_APPLICABLE'::"app"."ProviderHoldSyncStatus"
    ELSE 'FAILED'::"app"."ProviderHoldSyncStatus"
  END;

  UPDATE "app"."object_versions"
     SET "sync_status" = v_sync_status,
         "actual_provider_mode" = p_actual_mode,
         "sync_certainty" = p_sync_certainty,
         "has_ambiguous_prior_off" = CASE
           WHEN p_outcome = 'UNKNOWN_OUTCOME' AND v_row."inflight_op" = 'OFF'::"app"."ProviderHoldDesiredMode" THEN true
           WHEN p_clear_ambiguous THEN false
           ELSE "has_ambiguous_prior_off"
         END,
         "sync_lease_token" = NULL,
         "sync_lease_expires_at" = NULL,
         "inflight_op" = NULL,
         "sync_attempt_count" = CASE WHEN p_outcome = 'SYNCED' THEN 0 ELSE "sync_attempt_count" + 1 END,
         "next_sync_attempt_at" = CASE WHEN p_outcome = 'SYNCED' THEN NULL ELSE now() + interval '15 seconds' END,
         "last_sync_error" = CASE WHEN p_error IS NULL THEN NULL ELSE left(p_error, 500) END,
         "last_verified_at" = CASE WHEN p_sync_certainty = 'CONFIRMED'::"app"."ProviderHoldSyncCertainty" THEN now() ELSE "last_verified_at" END,
         "updated_at" = now()
   WHERE "id" = v_row."id";

  RETURN true;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."stage34_prepare_key_for_deletion"(
  p_bucket text,
  p_object_key text
)
RETURNS UUID
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_key RECORD;
BEGIN
  SELECT * INTO v_key
    FROM "app"."object_keys"
   WHERE "bucket" = p_bucket AND "object_key" = p_object_key
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ObjectKey %/% not found.', p_bucket, p_object_key;
  END IF;

  IF v_key."status" = 'DELETED'::"app"."ObjectKeyStatus" THEN
    RAISE EXCEPTION 'ObjectKey %/% is already DELETED.', p_bucket, p_object_key;
  END IF;

  IF v_key."active_ref_count" <> 0 THEN
    RAISE EXCEPTION 'ObjectKey %/% still has active_ref_count=%.', p_bucket, p_object_key, v_key."active_ref_count";
  END IF;

  IF NOT v_key."writer_sealed" AND (v_key."capability_usable_until" IS NULL OR v_key."capability_usable_until" > now()) THEN
    RAISE EXCEPTION 'ObjectKey %/% staging capability window is still open until %.', p_bucket, p_object_key, v_key."capability_usable_until";
  END IF;

  IF EXISTS (
    SELECT 1
      FROM "app"."object_versions" ov
      INNER JOIN "app"."legal_hold_coverages" lhc ON lhc."object_version_id" = ov."id"
     WHERE ov."object_key_id" = v_key."id"
       AND lhc."coverage_status" IN (
         'ACTIVE'::"app"."LegalHoldCoverageStatus",
         'RELEASE_PENDING'::"app"."LegalHoldCoverageStatus",
         'RELEASE_FAILED'::"app"."LegalHoldCoverageStatus"
       )
  ) THEN
    RAISE EXCEPTION 'ObjectKey %/% is protected by active/pending LegalHoldCoverage.', p_bucket, p_object_key;
  END IF;

  UPDATE "app"."object_keys"
     SET "status" = 'DELETING'::"app"."ObjectKeyStatus",
         "updated_at" = now()
   WHERE "id" = v_key."id";

  RETURN v_key."id";
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."stage34_restore_key_active"(
  p_bucket text,
  p_object_key text
)
RETURNS VOID
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE v_key RECORD;
BEGIN
  SELECT * INTO v_key
    FROM "app"."object_keys"
   WHERE "bucket" = p_bucket AND "object_key" = p_object_key
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_key."status" = 'DELETED'::"app"."ObjectKeyStatus" THEN
    RAISE EXCEPTION 'Cannot restore already DELETED key %/%.', p_bucket, p_object_key;
  END IF;

  UPDATE "app"."object_keys"
     SET "status" = 'ACTIVE'::"app"."ObjectKeyStatus",
         "updated_at" = now()
   WHERE "id" = v_key."id";
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."stage34_mark_versions_deleted"(
  p_bucket text,
  p_object_key text,
  p_version_ids text[]
)
RETURNS INTEGER
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_key RECORD;
  v_cnt INTEGER := 0;
BEGIN
  IF p_version_ids IS NULL OR array_length(p_version_ids, 1) IS NULL THEN
    RETURN 0;
  END IF;

  SELECT * INTO v_key
    FROM "app"."object_keys"
   WHERE "bucket" = p_bucket AND "object_key" = p_object_key
   FOR UPDATE;

  IF NOT FOUND OR v_key."status" <> 'DELETING'::"app"."ObjectKeyStatus" THEN
    RAISE EXCEPTION 'Key %/% must be DELETING before marking versions deleted.', p_bucket, p_object_key;
  END IF;

  UPDATE "app"."object_versions"
     SET "purge_status" = 'DELETED'::"app"."ObjectVersionPurgeStatus",
         "deleted_at" = now(),
         "last_verified_at" = now(),
         "updated_at" = now()
   WHERE "object_key_id" = v_key."id"
     AND "version_id" = ANY(p_version_ids);

  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  RETURN v_cnt;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."stage34_finalize_key_deleted"(
  p_bucket text,
  p_object_key text,
  p_job_id uuid,
  p_lease_token uuid
)
RETURNS VOID
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_key RECORD;
  v_breaker RECORD;
  v_job RECORD;
BEGIN
  -- 6A
  SELECT * INTO v_key
    FROM "app"."object_keys"
   WHERE "bucket" = p_bucket AND "object_key" = p_object_key
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ObjectKey %/% not found.', p_bucket, p_object_key;
  END IF;

  IF v_key."status" <> 'DELETING'::"app"."ObjectKeyStatus" OR v_key."active_ref_count" <> 0 THEN
    RAISE EXCEPTION 'ObjectKey %/% cannot finalize DELETED (status=%, refs=%).', p_bucket, p_object_key, v_key."status", v_key."active_ref_count";
  END IF;

  IF NOT v_key."writer_sealed" AND (v_key."capability_usable_until" IS NULL OR v_key."capability_usable_until" > now()) THEN
    RAISE EXCEPTION 'ObjectKey %/% cannot finalize DELETED while capability window is open.', p_bucket, p_object_key;
  END IF;

  -- 6B (lock all versions deterministically, confirm zero holds and all DELETED)
  PERFORM 1 FROM "app"."object_versions"
   WHERE "object_key_id" = v_key."id"
   ORDER BY "version_id" ASC
   FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM "app"."object_versions"
     WHERE "object_key_id" = v_key."id"
       AND "purge_status" <> 'DELETED'::"app"."ObjectVersionPurgeStatus"
  ) THEN
    RAISE EXCEPTION 'Not all physical versions for %/% are DELETED.', p_bucket, p_object_key;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM "app"."object_versions" ov
      INNER JOIN "app"."legal_hold_coverages" lhc ON lhc."object_version_id" = ov."id"
     WHERE ov."object_key_id" = v_key."id"
       AND lhc."coverage_status" IN (
         'ACTIVE'::"app"."LegalHoldCoverageStatus",
         'RELEASE_PENDING'::"app"."LegalHoldCoverageStatus",
         'RELEASE_FAILED'::"app"."LegalHoldCoverageStatus"
       )
  ) THEN
    RAISE EXCEPTION 'Active/pending LegalHoldCoverage blocks finalization for %/%.', p_bucket, p_object_key;
  END IF;

  -- 7A
  SELECT * INTO v_breaker
    FROM "app"."deletion_circuit_breaker"
   WHERE "id" = 1
   FOR SHARE;

  IF NOT FOUND OR v_breaker."is_tripped" THEN
    RAISE EXCEPTION 'Deletion circuit breaker is tripped; cannot finalize DELETED.';
  END IF;

  -- 7B
  SELECT * INTO v_job
    FROM "app"."object_deletion_jobs"
   WHERE "id" = p_job_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_job."status" <> 'PROCESSING'::"app"."ObjectDeletionJobStatus"
     OR v_job."lease_token" IS DISTINCT FROM p_lease_token
     OR v_job."lease_expires_at" IS NULL
     OR v_job."lease_expires_at" <= now() THEN
    RAISE EXCEPTION 'Invalid or expired deletion job lease for job %.', p_job_id;
  END IF;

  UPDATE "app"."object_keys"
     SET "status" = 'DELETED'::"app"."ObjectKeyStatus",
         "deleted_at" = now(),
         "last_full_version_enum_at" = now(),
         "updated_at" = now()
   WHERE "id" = v_key."id";

  UPDATE "app"."object_deletion_jobs"
     SET "status" = 'COMPLETED'::"app"."ObjectDeletionJobStatus",
         "completed_at" = now(),
         "lease_token" = NULL,
         "lease_expires_at" = NULL,
         "updated_at" = now()
   WHERE "id" = v_job."id";
END;
$$ LANGUAGE plpgsql;

-- Revoke PUBLIC execution and grant controlled runtime entrypoints only to rrjp_runtime (when present)
REVOKE ALL ON FUNCTION "app"."stage34_register_object_versions"(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."stage34_seal_object_key"(text, text, boolean, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."stage34_recompute_version_hold_intent"(uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."stage34_claim_version_sync"(uuid, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."stage34_complete_version_sync"(uuid, uuid, bigint, text, "app"."ProviderHoldActualMode", "app"."ProviderHoldSyncCertainty", text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."stage34_prepare_key_for_deletion"(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."stage34_restore_key_active"(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."stage34_mark_versions_deleted"(text, text, text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."stage34_finalize_key_deleted"(text, text, uuid, uuid) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rrjp_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "app" TO rrjp_runtime;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "app" TO rrjp_runtime;
    REVOKE INSERT, UPDATE, DELETE ON TABLE "app"."object_keys" FROM rrjp_runtime;
    REVOKE INSERT, UPDATE, DELETE ON TABLE "app"."object_versions" FROM rrjp_runtime;
    REVOKE UPDATE, DELETE ON TABLE "app"."audit_logs" FROM rrjp_runtime;
    REVOKE UPDATE, DELETE ON TABLE "app"."security_events" FROM rrjp_runtime;
    REVOKE UPDATE, DELETE ON TABLE "app"."property_status_history" FROM rrjp_runtime;

    GRANT EXECUTE ON FUNCTION "app"."stage34_register_object_versions"(jsonb) TO rrjp_runtime;
    GRANT EXECUTE ON FUNCTION "app"."stage34_seal_object_key"(text, text, boolean, timestamptz) TO rrjp_runtime;
    GRANT EXECUTE ON FUNCTION "app"."stage34_recompute_version_hold_intent"(uuid[]) TO rrjp_runtime;
    GRANT EXECUTE ON FUNCTION "app"."stage34_claim_version_sync"(uuid, text, integer) TO rrjp_runtime;
    GRANT EXECUTE ON FUNCTION "app"."stage34_complete_version_sync"(uuid, uuid, bigint, text, "app"."ProviderHoldActualMode", "app"."ProviderHoldSyncCertainty", text, boolean) TO rrjp_runtime;
    GRANT EXECUTE ON FUNCTION "app"."stage34_prepare_key_for_deletion"(text, text) TO rrjp_runtime;
    GRANT EXECUTE ON FUNCTION "app"."stage34_restore_key_active"(text, text) TO rrjp_runtime;
    GRANT EXECUTE ON FUNCTION "app"."stage34_mark_versions_deleted"(text, text, text[]) TO rrjp_runtime;
    GRANT EXECUTE ON FUNCTION "app"."stage34_finalize_key_deleted"(text, text, uuid, uuid) TO rrjp_runtime;
  END IF;
END $$;
