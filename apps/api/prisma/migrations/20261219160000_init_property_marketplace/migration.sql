-- Phase 3, Stage 3.1: Property Management & Marketplace Database Schema, Constraints & Triggers
-- All Phase 3 tables and enums live in PostgreSQL schema "app"; "public" remains reserved for PostGIS.

-- =============================================================================
-- 1. Enums (20) in schema "app"
-- =============================================================================

CREATE TYPE "app"."PropertyCategory" AS ENUM (
  'LAND',
  'RESIDENTIAL_HOUSE',
  'COMMERCIAL_BUILDING',
  'APARTMENT_FLAT',
  'MIXED_USE',
  'OTHER'
);

CREATE TYPE "app"."ListingPurpose" AS ENUM (
  'SALE',
  'RENT',
  'LEASE'
);

CREATE TYPE "app"."PublicationStatus" AS ENUM (
  'DRAFT',
  'SUBMITTED',
  'UNDER_REVIEW',
  'APPROVED',
  'REJECTED',
  'PUBLISHED',
  'PAUSED',
  'WITHDRAWN',
  'EXPIRED'
);

CREATE TYPE "app"."TransactionStatus" AS ENUM (
  'NONE',
  'AVAILABLE',
  'IN_NEGOTIATION',
  'UNDER_OFFER',
  'SOLD',
  'LEASED',
  'OFF_MARKET'
);

CREATE TYPE "app"."StatusHistoryActorType" AS ENUM (
  'USER',
  'SYSTEM'
);

CREATE TYPE "app"."PriceUnit" AS ENUM (
  'TOTAL',
  'PER_ROPANI',
  'PER_AANA',
  'PER_BIGHA',
  'PER_KATTHA',
  'PER_SQ_FT',
  'PER_SQ_METER',
  'PER_MONTH',
  'PER_YEAR',
  'PER_TERM'
);

CREATE TYPE "app"."RentalPeriod" AS ENUM (
  'DAILY',
  'MONTHLY',
  'QUARTERLY',
  'SEMI_ANNUAL',
  'YEARLY',
  'CUSTOM_TERM'
);

CREATE TYPE "app"."PaymentFrequency" AS ENUM (
  'MONTHLY',
  'QUARTERLY',
  'SEMI_ANNUAL',
  'YEARLY',
  'UPFRONT_FULL'
);

CREATE TYPE "app"."MeasurementSystem" AS ENUM (
  'ROPANI_SYSTEM',
  'BIGHA_SYSTEM',
  'SQ_FT',
  'SQ_METER'
);

CREATE TYPE "app"."PropertyMediaType" AS ENUM (
  'IMAGE',
  'FLOOR_PLAN'
);

CREATE TYPE "app"."MediaProcessingStatus" AS ENUM (
  'PENDING',
  'PROCESSED',
  'FAILED'
);

CREATE TYPE "app"."MediaModerationStatus" AS ENUM (
  'PENDING',
  'APPROVED',
  'REJECTED'
);

CREATE TYPE "app"."PropertyDocumentType" AS ENUM (
  'LALPURJA',
  'OWNERSHIP_DEED',
  'CITIZENSHIP_ID',
  'TAX_RECEIPT',
  'BLUEPRINT_TRACE',
  'AUTHORIZATION_LETTER',
  'COMPANY_REG',
  'OTHER'
);

CREATE TYPE "app"."DocumentVerificationStatus" AS ENUM (
  'PENDING',
  'VERIFIED',
  'REJECTED',
  'EXPIRED'
);

CREATE TYPE "app"."ReviewDecision" AS ENUM (
  'APPROVED',
  'REJECTED',
  'CHANGES_REQUESTED'
);

CREATE TYPE "app"."AssignmentScope" AS ENUM (
  'LISTING_VERIFICATION',
  'LISTING_MANAGEMENT',
  'DEAL_LEAD',
  'INQUIRY_HANDLING'
);

CREATE TYPE "app"."InquiryStatus" AS ENUM (
  'NEW',
  'ACKNOWLEDGED',
  'BROKER_ASSIGNED',
  'SITE_VISIT_REQUESTED',
  'IN_PROGRESS',
  'CLOSED_CONVERTED',
  'CLOSED_NOT_INTERESTED',
  'SPAM_REJECTED'
);

CREATE TYPE "app"."PublicLocationPrecision" AS ENUM (
  'NONE',
  'EXACT_OPTED_IN',
  'WARD_BOUNDED_APPROXIMATE',
  'MUNICIPALITY_APPROXIMATE'
);

CREATE TYPE "app"."OutboxEventStatus" AS ENUM (
  'PENDING',
  'PROCESSING',
  'DELIVERED',
  'CANCELLED',
  'FAILED'
);

CREATE TYPE "app"."PropertyOutboxEventType" AS ENUM (
  'LISTING_EXPIRY_REMINDER_14D',
  'LISTING_EXPIRY_REMINDER_7D',
  'LISTING_EXPIRED'
);

-- =============================================================================
-- 2. Tables (13) in schema "app"
-- =============================================================================

CREATE TABLE "app"."property_types" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "code" VARCHAR(60) NOT NULL,
  "name_en" VARCHAR(100) NOT NULL,
  "name_ne" VARCHAR(100) NOT NULL,
  "category" "app"."PropertyCategory" NOT NULL,
  "requires_land_measurement" BOOLEAN NOT NULL DEFAULT true,
  "requires_built_up_measurement" BOOLEAN NOT NULL DEFAULT false,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT "property_types_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "app"."properties" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "property_code" VARCHAR(32) NOT NULL,
  "slug" VARCHAR(180) NOT NULL,
  "owner_user_id" UUID NOT NULL,
  "created_by_user_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "property_type_id" UUID NOT NULL,
  "title" VARCHAR(200) NOT NULL,
  "title_ne" VARCHAR(200),
  "description" TEXT NOT NULL,
  "description_ne" TEXT,
  "purpose" "app"."ListingPurpose" NOT NULL,
  "asking_price_npr" DECIMAL(16,2) NOT NULL,
  "price_unit" "app"."PriceUnit" NOT NULL,
  "is_negotiable" BOOLEAN NOT NULL DEFAULT true,
  "rental_period" "app"."RentalPeriod",
  "payment_frequency" "app"."PaymentFrequency",
  "security_deposit_npr" DECIMAL(16,2),
  "minimum_lease_months" INTEGER,
  "canonical_area_sq_meters" DECIMAL(18,6) NOT NULL DEFAULT 0,
  "derived_area_sq_feet" DECIMAL(18,4) NOT NULL DEFAULT 0,
  "area_display_summary" VARCHAR(120) NOT NULL DEFAULT '',
  "built_up_area_sq_feet" DECIMAL(18,4),
  "built_up_area_sq_meters" DECIMAL(18,6),
  "carpet_area_sq_feet" DECIMAL(18,4),
  "bedrooms" INTEGER,
  "bathrooms" INTEGER,
  "floors" INTEGER,
  "road_width_feet" DECIMAL(6,2),
  "facing_direction" VARCHAR(40),
  "publication_status" "app"."PublicationStatus" NOT NULL DEFAULT 'DRAFT',
  "transaction_status" "app"."TransactionStatus" NOT NULL DEFAULT 'NONE',
  "submitted_at" TIMESTAMPTZ(6),
  "submitted_by_user_id" UUID,
  "approved_at" TIMESTAMPTZ(6),
  "approved_by_user_id" UUID,
  "approved_review_id" UUID,
  "published_at" TIMESTAMPTZ(6),
  "published_by_user_id" UUID,
  "expires_at" TIMESTAMPTZ(6),
  "expiry_cycle_seq" INTEGER NOT NULL DEFAULT 0,
  "expiry_reminder_14d_queued_at" TIMESTAMPTZ(6),
  "expiry_reminder_7d_queued_at" TIMESTAMPTZ(6),
  "sold_at" TIMESTAMPTZ(6),
  "public_sold_month" VARCHAR(7),
  "leased_at" TIMESTAMPTZ(6),
  "allow_public_sold_showcase" BOOLEAN NOT NULL DEFAULT true,
  "is_featured" BOOLEAN NOT NULL DEFAULT false,
  "featured_rank" INTEGER,
  "featured_until" TIMESTAMPTZ(6),
  "hide_exact_pin_publicly" BOOLEAN NOT NULL DEFAULT true,
  "version" INTEGER NOT NULL DEFAULT 1,
  "deleted_at" TIMESTAMPTZ(6),
  "deleted_by_user_id" UUID,
  "deletion_reason" VARCHAR(500),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT "properties_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "app"."property_addresses" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "property_id" UUID NOT NULL,
  "province" VARCHAR(80) NOT NULL,
  "district" VARCHAR(80) NOT NULL,
  "municipality" VARCHAR(120) NOT NULL,
  "ward_number" INTEGER NOT NULL,
  "tole_locality" VARCHAR(150) NOT NULL,
  "landmark" VARCHAR(200),
  "private_street_note" VARCHAR(250),
  "exact_latitude" DECIMAL(10,7),
  "exact_longitude" DECIMAL(10,7),
  "exact_location" "public"."geometry"(Point, 4326),
  "exact_location_disclosure_consent_at" TIMESTAMPTZ(6),
  "exact_location_disclosure_consent_by_user_id" UUID,
  "exact_location_disclosure_approved_at" TIMESTAMPTZ(6),
  "exact_location_disclosure_approved_by_user_id" UUID,
  "public_latitude" DECIMAL(10,7),
  "public_longitude" DECIMAL(10,7),
  "public_location" "public"."geometry"(Point, 4326),
  "public_radius_meters" INTEGER,
  "public_precision" "app"."PublicLocationPrecision" NOT NULL DEFAULT 'NONE',
  "is_administrative_reference_pin" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT "property_addresses_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "app"."land_parcels" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "property_id" UUID NOT NULL,
  "parcel_label" VARCHAR(80) NOT NULL,
  "measurement_system" "app"."MeasurementSystem" NOT NULL,
  "ropani" INTEGER,
  "aana" INTEGER,
  "paisa" INTEGER,
  "daam" DECIMAL(6,2),
  "bigha" INTEGER,
  "kattha" INTEGER,
  "dhur" DECIMAL(6,2),
  "entered_area_value" DECIMAL(18,4),
  "canonical_area_sq_meters" DECIMAL(18,6) NOT NULL,
  "derived_area_sq_feet" DECIMAL(18,4) NOT NULL,
  "sheet_number" VARCHAR(60),
  "kitta_number" VARCHAR(60),
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT "land_parcels_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "app"."amenities" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "code" VARCHAR(60) NOT NULL,
  "name_en" VARCHAR(100) NOT NULL,
  "name_ne" VARCHAR(100) NOT NULL,
  "category" VARCHAR(60) NOT NULL,
  "icon_name" VARCHAR(60),
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT "amenities_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "app"."property_amenities" (
  "property_id" UUID NOT NULL,
  "amenity_id" UUID NOT NULL,
  "value_text" VARCHAR(120),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "property_amenities_pkey" PRIMARY KEY ("property_id","amenity_id")
);

CREATE TABLE "app"."property_media" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "property_id" UUID NOT NULL,
  "uploaded_by_user_id" UUID NOT NULL,
  "media_type" "app"."PropertyMediaType" NOT NULL DEFAULT 'IMAGE',
  "staging_bucket" VARCHAR(100) NOT NULL,
  "staging_object_key" VARCHAR(500) NOT NULL,
  "clean_bucket" VARCHAR(100),
  "clean_object_key" VARCHAR(500),
  "pending_clean_object_key" VARCHAR(500),
  "promotion_token" UUID,
  "promotion_lease_expires_at" TIMESTAMPTZ(6),
  "mime_type" VARCHAR(100) NOT NULL,
  "file_size_bytes" INTEGER NOT NULL,
  "width_px" INTEGER,
  "height_px" INTEGER,
  "sha256_hex" VARCHAR(64),
  "processing_status" "app"."MediaProcessingStatus" NOT NULL DEFAULT 'PENDING',
  "processing_error" VARCHAR(255),
  "moderation_status" "app"."MediaModerationStatus" NOT NULL DEFAULT 'PENDING',
  "moderated_by_user_id" UUID,
  "moderated_at" TIMESTAMPTZ(6),
  "moderation_note" VARCHAR(500),
  "exif_stripped" BOOLEAN NOT NULL DEFAULT false,
  "is_cover" BOOLEAN NOT NULL DEFAULT false,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "alt_text" VARCHAR(250),
  "deleted_at" TIMESTAMPTZ(6),
  "deleted_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT "property_media_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "app"."property_documents" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "property_id" UUID NOT NULL,
  "uploaded_by_user_id" UUID NOT NULL,
  "document_type" "app"."PropertyDocumentType" NOT NULL,
  "title" VARCHAR(150) NOT NULL,
  "document_number" VARCHAR(100),
  "issued_date" DATE,
  "issuing_office" VARCHAR(150),
  "storage_bucket" VARCHAR(100) NOT NULL,
  "object_key" VARCHAR(500) NOT NULL,
  "mime_type" VARCHAR(100) NOT NULL,
  "file_size_bytes" INTEGER NOT NULL,
  "sha256_hex" VARCHAR(64),
  "verification_status" "app"."DocumentVerificationStatus" NOT NULL DEFAULT 'PENDING',
  "verified_by_user_id" UUID,
  "verified_at" TIMESTAMPTZ(6),
  "verification_note" VARCHAR(500),
  "is_archived" BOOLEAN NOT NULL DEFAULT false,
  "archived_at" TIMESTAMPTZ(6),
  "archived_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT "property_documents_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "app"."property_reviews" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "property_id" UUID NOT NULL,
  "cycle_number" INTEGER NOT NULL,
  "previous_review_id" UUID,
  "assigned_reviewer_user_id" UUID,
  "decided_by_user_id" UUID,
  "decision" "app"."ReviewDecision",
  "internal_notes" TEXT,
  "decision_reason" TEXT,
  "decided_at" TIMESTAMPTZ(6),
  "closed_at" TIMESTAMPTZ(6),
  "closed_reason" VARCHAR(500),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT "property_reviews_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "app"."property_status_history" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "property_id" UUID NOT NULL,
  "actor_type" "app"."StatusHistoryActorType" NOT NULL,
  "changed_by_user_id" UUID,
  "system_actor_code" VARCHAR(80),
  "from_publication_status" "app"."PublicationStatus",
  "to_publication_status" "app"."PublicationStatus" NOT NULL,
  "from_transaction_status" "app"."TransactionStatus",
  "to_transaction_status" "app"."TransactionStatus" NOT NULL,
  "reason_code" VARCHAR(80) NOT NULL,
  "reason_detail" VARCHAR(500),
  "metadata" JSONB,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "property_status_history_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "app"."property_inquiries" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "inquiry_code" VARCHAR(32) NOT NULL,
  "property_id" UUID NOT NULL,
  "buyer_user_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "status" "app"."InquiryStatus" NOT NULL DEFAULT 'NEW',
  "message" TEXT NOT NULL,
  "preferred_visit_date" DATE,
  "preferred_contact_window" VARCHAR(80),
  "internal_note" TEXT,
  "closed_reason" VARCHAR(500),
  "closed_at" TIMESTAMPTZ(6),
  "closed_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT "property_inquiries_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "app"."broker_assignments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "property_id" UUID NOT NULL,
  "inquiry_id" UUID,
  "branch_id" UUID NOT NULL,
  "assigned_to_user_id" UUID NOT NULL,
  "assigned_by_user_id" UUID NOT NULL,
  "scope" "app"."AssignmentScope" NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "assigned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "assignment_note" VARCHAR(500),
  "unassigned_at" TIMESTAMPTZ(6),
  "unassigned_by_user_id" UUID,
  "unassign_reason" VARCHAR(255),

  CONSTRAINT "broker_assignments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "app"."notification_outbox" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "idempotency_key" VARCHAR(180) NOT NULL,
  "property_id" UUID NOT NULL,
  "recipient_user_id" UUID NOT NULL,
  "event_type" "app"."PropertyOutboxEventType" NOT NULL,
  "expiry_cycle_seq" INTEGER NOT NULL,
  "payload_json" JSONB NOT NULL,
  "status" "app"."OutboxEventStatus" NOT NULL DEFAULT 'PENDING',
  "queued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "processing_started_at" TIMESTAMPTZ(6),
  "processing_token" UUID,
  "next_attempt_at" TIMESTAMPTZ(6),
  "delivered_at" TIMESTAMPTZ(6),
  "cancelled_at" TIMESTAMPTZ(6),
  "cancelled_reason" VARCHAR(120),
  "failed_at" TIMESTAMPTZ(6),
  "attempt_count" INTEGER NOT NULL DEFAULT 0,
  "provider_message_id" VARCHAR(180),
  "last_error" VARCHAR(500),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT "notification_outbox_pkey" PRIMARY KEY ("id")
);

-- =============================================================================
-- 3. Indexes & Partial / Spatial Indexes
-- =============================================================================

-- property_types
CREATE UNIQUE INDEX "property_types_code_key" ON "app"."property_types"("code");
CREATE INDEX "property_types_category_is_active_sort_order_idx" ON "app"."property_types"("category", "is_active", "sort_order");

-- properties
CREATE UNIQUE INDEX "properties_property_code_key" ON "app"."properties"("property_code");
CREATE UNIQUE INDEX "properties_slug_key" ON "app"."properties"("slug");
CREATE UNIQUE INDEX "properties_approved_review_id_key" ON "app"."properties"("approved_review_id");
CREATE INDEX "properties_owner_user_id_publication_status_idx" ON "app"."properties"("owner_user_id", "publication_status");
CREATE INDEX "properties_branch_id_publication_status_idx" ON "app"."properties"("branch_id", "publication_status");
CREATE INDEX "properties_property_type_id_purpose_idx" ON "app"."properties"("property_type_id", "purpose");
CREATE INDEX "properties_created_at_idx" ON "app"."properties"("created_at");

CREATE INDEX "idx_properties_active_pub_tx_branch"
  ON "app"."properties"("publication_status", "transaction_status", "branch_id")
  WHERE "deleted_at" IS NULL;

CREATE INDEX "idx_properties_featured_active"
  ON "app"."properties"("is_featured", "featured_rank")
  WHERE "publication_status" = 'PUBLISHED' AND "is_featured" = true AND "deleted_at" IS NULL;

CREATE INDEX "idx_properties_expiry_eligible"
  ON "app"."properties"("expires_at")
  WHERE "publication_status" IN ('PUBLISHED', 'PAUSED') AND "transaction_status" = 'AVAILABLE' AND "deleted_at" IS NULL;

CREATE INDEX "idx_properties_sold_showcase"
  ON "app"."properties"("publication_status", "transaction_status", "allow_public_sold_showcase")
  WHERE "publication_status" = 'PUBLISHED' AND "transaction_status" = 'SOLD' AND "allow_public_sold_showcase" = true AND "deleted_at" IS NULL;

-- property_addresses
CREATE UNIQUE INDEX "property_addresses_property_id_key" ON "app"."property_addresses"("property_id");
CREATE INDEX "property_addresses_province_district_municipality_ward_number_idx" ON "app"."property_addresses"("province", "district", "municipality", "ward_number");
CREATE INDEX "property_addresses_public_precision_idx" ON "app"."property_addresses"("public_precision");

CREATE INDEX "idx_property_addresses_exact_location_gist"
  ON "app"."property_addresses" USING GIST ("exact_location")
  WHERE "exact_location" IS NOT NULL;

CREATE INDEX "idx_property_addresses_public_location_gist"
  ON "app"."property_addresses" USING GIST ("public_location")
  WHERE "public_location" IS NOT NULL;

-- land_parcels
CREATE INDEX "land_parcels_property_id_sort_order_idx" ON "app"."land_parcels"("property_id", "sort_order");

-- amenities
CREATE UNIQUE INDEX "amenities_code_key" ON "app"."amenities"("code");
CREATE INDEX "amenities_category_is_active_sort_order_idx" ON "app"."amenities"("category", "is_active", "sort_order");

-- property_amenities
CREATE INDEX "property_amenities_amenity_id_idx" ON "app"."property_amenities"("amenity_id");

-- property_media
CREATE UNIQUE INDEX "property_media_staging_object_key_key" ON "app"."property_media"("staging_object_key");
CREATE UNIQUE INDEX "property_media_clean_object_key_key" ON "app"."property_media"("clean_object_key");
CREATE UNIQUE INDEX "property_media_pending_clean_object_key_key" ON "app"."property_media"("pending_clean_object_key");
CREATE INDEX "property_media_property_id_deleted_at_sort_order_idx" ON "app"."property_media"("property_id", "deleted_at", "sort_order");
CREATE INDEX "property_media_processing_status_moderation_status_idx" ON "app"."property_media"("processing_status", "moderation_status");
CREATE INDEX "property_media_promotion_lease_expires_at_idx" ON "app"."property_media"("promotion_lease_expires_at");

CREATE UNIQUE INDEX "uq_property_media_single_cover"
  ON "app"."property_media"("property_id")
  WHERE "is_cover" = true AND "deleted_at" IS NULL;

-- property_documents
CREATE UNIQUE INDEX "property_documents_object_key_key" ON "app"."property_documents"("object_key");
CREATE INDEX "property_documents_property_id_document_type_is_archived_idx" ON "app"."property_documents"("property_id", "document_type", "is_archived");
CREATE INDEX "property_documents_verification_status_idx" ON "app"."property_documents"("verification_status");

-- property_reviews
CREATE UNIQUE INDEX "property_reviews_previous_review_id_key" ON "app"."property_reviews"("previous_review_id");
CREATE UNIQUE INDEX "property_reviews_property_id_id_key" ON "app"."property_reviews"("property_id", "id");
CREATE UNIQUE INDEX "property_reviews_property_id_cycle_number_key" ON "app"."property_reviews"("property_id", "cycle_number");
CREATE INDEX "property_reviews_assigned_reviewer_user_id_decision_closed__idx" ON "app"."property_reviews"("assigned_reviewer_user_id", "decision", "closed_at");

-- property_status_history
CREATE INDEX "property_status_history_property_id_created_at_idx" ON "app"."property_status_history"("property_id", "created_at");
CREATE INDEX "property_status_history_changed_by_user_id_created_at_idx" ON "app"."property_status_history"("changed_by_user_id", "created_at");

-- property_inquiries
CREATE UNIQUE INDEX "property_inquiries_inquiry_code_key" ON "app"."property_inquiries"("inquiry_code");
CREATE INDEX "property_inquiries_property_id_status_created_at_idx" ON "app"."property_inquiries"("property_id", "status", "created_at");
CREATE INDEX "property_inquiries_buyer_user_id_created_at_idx" ON "app"."property_inquiries"("buyer_user_id", "created_at");
CREATE INDEX "property_inquiries_branch_id_status_created_at_idx" ON "app"."property_inquiries"("branch_id", "status", "created_at");

CREATE UNIQUE INDEX "uq_property_inquiries_open_per_buyer"
  ON "app"."property_inquiries"("property_id", "buyer_user_id")
  WHERE "status" IN ('NEW', 'ACKNOWLEDGED', 'BROKER_ASSIGNED', 'SITE_VISIT_REQUESTED', 'IN_PROGRESS');

-- broker_assignments
CREATE INDEX "broker_assignments_property_id_is_active_idx" ON "app"."broker_assignments"("property_id", "is_active");
CREATE INDEX "broker_assignments_assigned_to_user_id_is_active_idx" ON "app"."broker_assignments"("assigned_to_user_id", "is_active");
CREATE INDEX "broker_assignments_inquiry_id_is_active_idx" ON "app"."broker_assignments"("inquiry_id", "is_active");

CREATE UNIQUE INDEX "uq_broker_assignments_active_inquiry"
  ON "app"."broker_assignments"("inquiry_id")
  WHERE "is_active" = true AND "scope" = 'INQUIRY_HANDLING';

CREATE UNIQUE INDEX "uq_broker_assignments_active_property_scope"
  ON "app"."broker_assignments"("property_id", "scope")
  WHERE "is_active" = true AND "inquiry_id" IS NULL;

-- notification_outbox
CREATE UNIQUE INDEX "notification_outbox_idempotency_key_key" ON "app"."notification_outbox"("idempotency_key");
CREATE INDEX "notification_outbox_status_next_attempt_at_idx" ON "app"."notification_outbox"("status", "next_attempt_at");
CREATE INDEX "notification_outbox_status_processing_started_at_idx" ON "app"."notification_outbox"("status", "processing_started_at");
CREATE INDEX "notification_outbox_property_id_event_type_expiry_cycle_seq_idx" ON "app"."notification_outbox"("property_id", "event_type", "expiry_cycle_seq");

-- =============================================================================
-- 4. Foreign Keys (All ON DELETE RESTRICT ON UPDATE CASCADE)
-- =============================================================================

-- properties
ALTER TABLE "app"."properties" ADD CONSTRAINT "properties_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."properties" ADD CONSTRAINT "properties_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."properties" ADD CONSTRAINT "properties_submitted_by_user_id_fkey" FOREIGN KEY ("submitted_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."properties" ADD CONSTRAINT "properties_approved_by_user_id_fkey" FOREIGN KEY ("approved_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."properties" ADD CONSTRAINT "properties_published_by_user_id_fkey" FOREIGN KEY ("published_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."properties" ADD CONSTRAINT "properties_deleted_by_user_id_fkey" FOREIGN KEY ("deleted_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."properties" ADD CONSTRAINT "properties_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "app"."branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."properties" ADD CONSTRAINT "properties_property_type_id_fkey" FOREIGN KEY ("property_type_id") REFERENCES "app"."property_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."properties" ADD CONSTRAINT "properties_approved_review_id_fkey" FOREIGN KEY ("approved_review_id") REFERENCES "app"."property_reviews"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."properties" ADD CONSTRAINT "properties_id_approved_review_id_fkey" FOREIGN KEY ("id", "approved_review_id") REFERENCES "app"."property_reviews"("property_id", "id") MATCH SIMPLE ON DELETE RESTRICT ON UPDATE CASCADE;

-- property_addresses
ALTER TABLE "app"."property_addresses" ADD CONSTRAINT "property_addresses_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "app"."properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."property_addresses" ADD CONSTRAINT "property_addresses_exact_location_disclosure_consent_by_us_fkey" FOREIGN KEY ("exact_location_disclosure_consent_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."property_addresses" ADD CONSTRAINT "property_addresses_exact_location_disclosure_approved_by_u_fkey" FOREIGN KEY ("exact_location_disclosure_approved_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- land_parcels
ALTER TABLE "app"."land_parcels" ADD CONSTRAINT "land_parcels_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "app"."properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- property_amenities
ALTER TABLE "app"."property_amenities" ADD CONSTRAINT "property_amenities_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "app"."properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."property_amenities" ADD CONSTRAINT "property_amenities_amenity_id_fkey" FOREIGN KEY ("amenity_id") REFERENCES "app"."amenities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- property_media
ALTER TABLE "app"."property_media" ADD CONSTRAINT "property_media_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "app"."properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."property_media" ADD CONSTRAINT "property_media_uploaded_by_user_id_fkey" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."property_media" ADD CONSTRAINT "property_media_moderated_by_user_id_fkey" FOREIGN KEY ("moderated_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."property_media" ADD CONSTRAINT "property_media_deleted_by_user_id_fkey" FOREIGN KEY ("deleted_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- property_documents
ALTER TABLE "app"."property_documents" ADD CONSTRAINT "property_documents_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "app"."properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."property_documents" ADD CONSTRAINT "property_documents_uploaded_by_user_id_fkey" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."property_documents" ADD CONSTRAINT "property_documents_verified_by_user_id_fkey" FOREIGN KEY ("verified_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."property_documents" ADD CONSTRAINT "property_documents_archived_by_user_id_fkey" FOREIGN KEY ("archived_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- property_reviews
ALTER TABLE "app"."property_reviews" ADD CONSTRAINT "property_reviews_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "app"."properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."property_reviews" ADD CONSTRAINT "property_reviews_previous_review_id_fkey" FOREIGN KEY ("previous_review_id") REFERENCES "app"."property_reviews"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."property_reviews" ADD CONSTRAINT "property_reviews_assigned_reviewer_user_id_fkey" FOREIGN KEY ("assigned_reviewer_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."property_reviews" ADD CONSTRAINT "property_reviews_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- property_status_history
ALTER TABLE "app"."property_status_history" ADD CONSTRAINT "property_status_history_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "app"."properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."property_status_history" ADD CONSTRAINT "property_status_history_changed_by_user_id_fkey" FOREIGN KEY ("changed_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- property_inquiries
ALTER TABLE "app"."property_inquiries" ADD CONSTRAINT "property_inquiries_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "app"."properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."property_inquiries" ADD CONSTRAINT "property_inquiries_buyer_user_id_fkey" FOREIGN KEY ("buyer_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."property_inquiries" ADD CONSTRAINT "property_inquiries_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "app"."branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."property_inquiries" ADD CONSTRAINT "property_inquiries_closed_by_user_id_fkey" FOREIGN KEY ("closed_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- broker_assignments
ALTER TABLE "app"."broker_assignments" ADD CONSTRAINT "broker_assignments_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "app"."properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."broker_assignments" ADD CONSTRAINT "broker_assignments_inquiry_id_fkey" FOREIGN KEY ("inquiry_id") REFERENCES "app"."property_inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."broker_assignments" ADD CONSTRAINT "broker_assignments_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "app"."branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."broker_assignments" ADD CONSTRAINT "broker_assignments_assigned_to_user_id_fkey" FOREIGN KEY ("assigned_to_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."broker_assignments" ADD CONSTRAINT "broker_assignments_assigned_by_user_id_fkey" FOREIGN KEY ("assigned_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."broker_assignments" ADD CONSTRAINT "broker_assignments_unassigned_by_user_id_fkey" FOREIGN KEY ("unassigned_by_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- notification_outbox
ALTER TABLE "app"."notification_outbox" ADD CONSTRAINT "notification_outbox_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "app"."properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "app"."notification_outbox" ADD CONSTRAINT "notification_outbox_recipient_user_id_fkey" FOREIGN KEY ("recipient_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =============================================================================
-- 5. PostgreSQL SQL-Only CHECK Constraints
-- =============================================================================

-- property_types
ALTER TABLE "app"."property_types"
  ADD CONSTRAINT "chk_property_types_labels_non_empty"
  CHECK (length(trim("code")) > 0 AND length(trim("name_en")) > 0 AND length(trim("name_ne")) > 0);

-- amenities
ALTER TABLE "app"."amenities"
  ADD CONSTRAINT "chk_amenities_labels_non_empty"
  CHECK (length(trim("code")) > 0 AND length(trim("name_en")) > 0 AND length(trim("name_ne")) > 0 AND length(trim("category")) > 0);

-- properties
ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_asking_price_positive"
  CHECK ("asking_price_npr" > 0);

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_canonical_area_non_negative"
  CHECK ("canonical_area_sq_meters" >= 0 AND "derived_area_sq_feet" >= 0);

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_built_up_sq_feet_positive"
  CHECK ("built_up_area_sq_feet" IS NULL OR "built_up_area_sq_feet" > 0);

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_built_up_sq_meters_positive"
  CHECK ("built_up_area_sq_meters" IS NULL OR "built_up_area_sq_meters" > 0);

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_carpet_area_sq_feet_positive"
  CHECK ("carpet_area_sq_feet" IS NULL OR "carpet_area_sq_feet" > 0);

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_zero_area_price_unit"
  CHECK ("canonical_area_sq_meters" > 0 OR "price_unit" IN ('TOTAL', 'PER_MONTH', 'PER_YEAR', 'PER_TERM'));

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_expiry_cycle_non_negative"
  CHECK ("expiry_cycle_seq" >= 0);

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_published_requirements"
  CHECK (
    "publication_status" <> 'PUBLISHED'
    OR (
      "expiry_cycle_seq" >= 1
      AND "published_at" IS NOT NULL
      AND "published_by_user_id" IS NOT NULL
      AND ("transaction_status" = 'SOLD' OR "expires_at" IS NOT NULL)
    )
  );

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_purpose_pricing_rules"
  CHECK (
    (
      "purpose" = 'SALE'
      AND "rental_period" IS NULL
      AND "payment_frequency" IS NULL
      AND "security_deposit_npr" IS NULL
      AND "minimum_lease_months" IS NULL
      AND "price_unit" NOT IN ('PER_MONTH', 'PER_YEAR', 'PER_TERM')
    )
    OR (
      "purpose" IN ('RENT', 'LEASE')
      AND "rental_period" IS NOT NULL
      AND "payment_frequency" IS NOT NULL
      AND "price_unit" IN ('PER_MONTH', 'PER_YEAR', 'PER_TERM', 'TOTAL')
    )
  );

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_security_deposit_non_negative"
  CHECK ("security_deposit_npr" IS NULL OR "security_deposit_npr" >= 0);

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_minimum_lease_positive"
  CHECK ("minimum_lease_months" IS NULL OR "minimum_lease_months" > 0);

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_specs_non_negative"
  CHECK (
    ("bedrooms" IS NULL OR "bedrooms" >= 0)
    AND ("bathrooms" IS NULL OR "bathrooms" >= 0)
    AND ("floors" IS NULL OR "floors" >= 0)
    AND ("road_width_feet" IS NULL OR "road_width_feet" >= 0)
  );

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_version_positive"
  CHECK ("version" >= 1);

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_status_matrix"
  CHECK (
    ("publication_status" IN ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'REJECTED') AND "transaction_status" = 'NONE')
    OR ("publication_status" = 'APPROVED' AND "transaction_status" = 'AVAILABLE')
    OR ("publication_status" = 'PUBLISHED' AND "transaction_status" IN ('AVAILABLE', 'IN_NEGOTIATION', 'UNDER_OFFER', 'SOLD'))
    OR ("publication_status" = 'PAUSED' AND "transaction_status" IN ('AVAILABLE', 'IN_NEGOTIATION', 'UNDER_OFFER'))
    OR ("publication_status" = 'WITHDRAWN' AND "transaction_status" IN ('OFF_MARKET', 'SOLD', 'LEASED'))
    OR ("publication_status" = 'EXPIRED' AND "transaction_status" = 'OFF_MARKET')
  );

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_approved_fields_required"
  CHECK (
    NOT (
      "publication_status" IN ('APPROVED', 'PUBLISHED', 'PAUSED')
      AND ("approved_at" IS NULL OR "approved_by_user_id" IS NULL OR "approved_review_id" IS NULL)
    )
  );

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_pre_approval_no_review"
  CHECK (
    NOT (
      "publication_status" IN ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'REJECTED')
      AND "approved_review_id" IS NOT NULL
    )
  );

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_featured_eligibility"
  CHECK (
    NOT (
      "is_featured" = true
      AND ("publication_status" <> 'PUBLISHED' OR "transaction_status" IN ('SOLD', 'LEASED', 'OFF_MARKET'))
    )
  );

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_sale_not_leased"
  CHECK (NOT ("purpose" = 'SALE' AND "transaction_status" = 'LEASED'));

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_rent_lease_not_sold"
  CHECK (NOT ("purpose" IN ('RENT', 'LEASE') AND "transaction_status" = 'SOLD'));

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_sold_leased_timestamps"
  CHECK (
    ("transaction_status" = 'SOLD' AND "sold_at" IS NOT NULL AND "public_sold_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND "leased_at" IS NULL)
    OR ("transaction_status" = 'LEASED' AND "leased_at" IS NOT NULL AND "sold_at" IS NULL AND "public_sold_month" IS NULL)
    OR ("transaction_status" NOT IN ('SOLD', 'LEASED') AND "sold_at" IS NULL AND "leased_at" IS NULL AND "public_sold_month" IS NULL)
  );

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_soft_delete_tri_field"
  CHECK (
    ("deleted_at" IS NULL AND "deleted_by_user_id" IS NULL AND "deletion_reason" IS NULL)
    OR ("deleted_at" IS NOT NULL AND "deleted_by_user_id" IS NOT NULL AND "deletion_reason" IS NOT NULL AND length(trim("deletion_reason")) > 0)
  );

ALTER TABLE "app"."properties"
  ADD CONSTRAINT "chk_properties_soft_delete_state_rules"
  CHECK (
    NOT (
      "deleted_at" IS NOT NULL
      AND (
        "publication_status" IN ('SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'PUBLISHED', 'PAUSED')
        OR "transaction_status" IN ('IN_NEGOTIATION', 'UNDER_OFFER', 'SOLD', 'LEASED')
      )
    )
  );

-- property_addresses
ALTER TABLE "app"."property_addresses"
  ADD CONSTRAINT "chk_property_addresses_ward_range"
  CHECK ("ward_number" BETWEEN 1 AND 35);

ALTER TABLE "app"."property_addresses"
  ADD CONSTRAINT "chk_property_addresses_admin_strings_non_empty"
  CHECK (
    length(trim("province")) > 0
    AND length(trim("district")) > 0
    AND length(trim("municipality")) > 0
    AND length(trim("tole_locality")) > 0
  );

ALTER TABLE "app"."property_addresses"
  ADD CONSTRAINT "chk_property_addresses_exact_coords_paired_bounds"
  CHECK (
    ("exact_latitude" IS NULL AND "exact_longitude" IS NULL AND "exact_location" IS NULL)
    OR (
      "exact_latitude" IS NOT NULL
      AND "exact_longitude" IS NOT NULL
      AND "exact_location" IS NOT NULL
      AND "exact_latitude" BETWEEN 26.0 AND 30.6
      AND "exact_longitude" BETWEEN 80.0 AND 88.3
    )
  );

ALTER TABLE "app"."property_addresses"
  ADD CONSTRAINT "chk_property_addresses_public_coords_paired_bounds"
  CHECK (
    ("public_latitude" IS NULL AND "public_longitude" IS NULL AND "public_location" IS NULL)
    OR (
      "public_latitude" IS NOT NULL
      AND "public_longitude" IS NOT NULL
      AND "public_location" IS NOT NULL
      AND "public_latitude" BETWEEN 26.0 AND 30.6
      AND "public_longitude" BETWEEN 80.0 AND 88.3
    )
  );

ALTER TABLE "app"."property_addresses"
  ADD CONSTRAINT "chk_property_addresses_consent_paired"
  CHECK (
    ("exact_location_disclosure_consent_at" IS NULL AND "exact_location_disclosure_consent_by_user_id" IS NULL)
    OR ("exact_location_disclosure_consent_at" IS NOT NULL AND "exact_location_disclosure_consent_by_user_id" IS NOT NULL)
  );

ALTER TABLE "app"."property_addresses"
  ADD CONSTRAINT "chk_property_addresses_approval_paired"
  CHECK (
    ("exact_location_disclosure_approved_at" IS NULL AND "exact_location_disclosure_approved_by_user_id" IS NULL)
    OR ("exact_location_disclosure_approved_at" IS NOT NULL AND "exact_location_disclosure_approved_by_user_id" IS NOT NULL)
  );

ALTER TABLE "app"."property_addresses"
  ADD CONSTRAINT "chk_property_addresses_precision_matrix"
  CHECK (
    (
      "public_precision" = 'NONE'
      AND "public_latitude" IS NULL
      AND "public_longitude" IS NULL
      AND "public_location" IS NULL
      AND "public_radius_meters" IS NULL
      AND "is_administrative_reference_pin" = false
    )
    OR (
      "public_precision" = 'EXACT_OPTED_IN'
      AND "exact_latitude" IS NOT NULL
      AND "exact_longitude" IS NOT NULL
      AND "exact_location" IS NOT NULL
      AND "exact_location_disclosure_consent_at" IS NOT NULL
      AND "exact_location_disclosure_consent_by_user_id" IS NOT NULL
      AND "exact_location_disclosure_approved_at" IS NOT NULL
      AND "exact_location_disclosure_approved_by_user_id" IS NOT NULL
      AND "public_latitude" = "exact_latitude"
      AND "public_longitude" = "exact_longitude"
      AND "public_location" IS NOT NULL
      AND "public_radius_meters" = 0
      AND "is_administrative_reference_pin" = false
    )
    OR (
      "public_precision" = 'WARD_BOUNDED_APPROXIMATE'
      AND "public_latitude" IS NOT NULL
      AND "public_longitude" IS NOT NULL
      AND "public_location" IS NOT NULL
      AND "public_radius_meters" IS NOT NULL
      AND "public_radius_meters" > 0
      AND "is_administrative_reference_pin" = false
    )
    OR (
      "public_precision" = 'MUNICIPALITY_APPROXIMATE'
      AND "public_latitude" IS NOT NULL
      AND "public_longitude" IS NOT NULL
      AND "public_location" IS NOT NULL
      AND "public_radius_meters" IS NOT NULL
      AND "public_radius_meters" > 0
      AND "is_administrative_reference_pin" = true
    )
  );

-- land_parcels
ALTER TABLE "app"."land_parcels"
  ADD CONSTRAINT "chk_land_parcels_label_non_empty"
  CHECK (length(trim("parcel_label")) > 0);

ALTER TABLE "app"."land_parcels"
  ADD CONSTRAINT "chk_land_parcels_canonical_areas_positive"
  CHECK ("canonical_area_sq_meters" > 0 AND "derived_area_sq_feet" > 0);

ALTER TABLE "app"."land_parcels"
  ADD CONSTRAINT "chk_land_parcels_measurement_matrix"
  CHECK (
    (
      "measurement_system" = 'ROPANI_SYSTEM'
      AND "ropani" IS NOT NULL AND "ropani" >= 0
      AND "aana" IS NOT NULL AND ("aana" BETWEEN 0 AND 15)
      AND "paisa" IS NOT NULL AND ("paisa" BETWEEN 0 AND 3)
      AND "daam" IS NOT NULL AND "daam" >= 0 AND "daam" < 4
      AND ("ropani" * 256 + "aana" * 16 + "paisa" * 4 + "daam") > 0
      AND "bigha" IS NULL AND "kattha" IS NULL AND "dhur" IS NULL AND "entered_area_value" IS NULL
    )
    OR (
      "measurement_system" = 'BIGHA_SYSTEM'
      AND "bigha" IS NOT NULL AND "bigha" >= 0
      AND "kattha" IS NOT NULL AND ("kattha" BETWEEN 0 AND 19)
      AND "dhur" IS NOT NULL AND "dhur" >= 0 AND "dhur" < 20
      AND ("bigha" * 400 + "kattha" * 20 + "dhur") > 0
      AND "ropani" IS NULL AND "aana" IS NULL AND "paisa" IS NULL AND "daam" IS NULL AND "entered_area_value" IS NULL
    )
    OR (
      "measurement_system" IN ('SQ_FT', 'SQ_METER')
      AND "entered_area_value" IS NOT NULL AND "entered_area_value" > 0
      AND "ropani" IS NULL AND "aana" IS NULL AND "paisa" IS NULL AND "daam" IS NULL
      AND "bigha" IS NULL AND "kattha" IS NULL AND "dhur" IS NULL
    )
  );

-- property_media
ALTER TABLE "app"."property_media"
  ADD CONSTRAINT "chk_property_media_file_size_positive"
  CHECK ("file_size_bytes" > 0);

ALTER TABLE "app"."property_media"
  ADD CONSTRAINT "chk_property_media_dimensions_positive"
  CHECK (("width_px" IS NULL OR "width_px" > 0) AND ("height_px" IS NULL OR "height_px" > 0));

ALTER TABLE "app"."property_media"
  ADD CONSTRAINT "chk_property_media_moderation_paired"
  CHECK (
    ("moderation_status" = 'PENDING' AND "moderated_at" IS NULL AND "moderated_by_user_id" IS NULL)
    OR ("moderation_status" IN ('APPROVED', 'REJECTED') AND "moderated_at" IS NOT NULL AND "moderated_by_user_id" IS NOT NULL)
  );

ALTER TABLE "app"."property_media"
  ADD CONSTRAINT "chk_property_media_clean_vault_invariant"
  CHECK (
    (
      "clean_bucket" IS NULL
      AND "clean_object_key" IS NULL
      AND NOT ("moderation_status" = 'APPROVED' AND "deleted_at" IS NULL)
    )
    OR (
      "clean_bucket" IS NOT NULL
      AND "clean_object_key" IS NOT NULL
      AND "processing_status" = 'PROCESSED'
      AND "exif_stripped" = true
      AND "moderation_status" = 'APPROVED'
      AND "deleted_at" IS NULL
      AND "moderated_by_user_id" IS NOT NULL
      AND "moderated_at" IS NOT NULL
    )
  );

ALTER TABLE "app"."property_media"
  ADD CONSTRAINT "chk_property_media_promotion_lease_invariant"
  CHECK (
    (
      "pending_clean_object_key" IS NULL
      AND "promotion_token" IS NULL
      AND "promotion_lease_expires_at" IS NULL
    )
    OR (
      "pending_clean_object_key" IS NOT NULL
      AND "promotion_token" IS NOT NULL
      AND "promotion_lease_expires_at" IS NOT NULL
      AND "processing_status" = 'PROCESSED'
      AND "exif_stripped" = true
      AND "moderation_status" = 'PENDING'
      AND "deleted_at" IS NULL
      AND "clean_object_key" IS NULL
    )
  );

-- property_documents
ALTER TABLE "app"."property_documents"
  ADD CONSTRAINT "chk_property_documents_file_size_positive"
  CHECK ("file_size_bytes" > 0);

ALTER TABLE "app"."property_documents"
  ADD CONSTRAINT "chk_property_documents_verification_paired"
  CHECK (
    ("verification_status" = 'PENDING' AND "verified_at" IS NULL AND "verified_by_user_id" IS NULL)
    OR ("verification_status" IN ('VERIFIED', 'REJECTED', 'EXPIRED') AND "verified_at" IS NOT NULL AND "verified_by_user_id" IS NOT NULL)
  );

ALTER TABLE "app"."property_documents"
  ADD CONSTRAINT "chk_property_documents_archive_paired"
  CHECK (
    ("is_archived" = false AND "archived_at" IS NULL AND "archived_by_user_id" IS NULL)
    OR ("is_archived" = true AND "archived_at" IS NOT NULL AND "archived_by_user_id" IS NOT NULL)
  );

-- property_reviews
ALTER TABLE "app"."property_reviews"
  ADD CONSTRAINT "chk_property_reviews_cycle_positive"
  CHECK ("cycle_number" >= 1);

ALTER TABLE "app"."property_reviews"
  ADD CONSTRAINT "chk_property_reviews_decision_closure_mutex"
  CHECK (
    (
      ("closed_at" IS NULL AND "closed_reason" IS NULL)
      OR ("closed_at" IS NOT NULL AND "closed_reason" IS NOT NULL AND length(trim("closed_reason")) > 0)
    )
    AND (
      ("decision" IS NULL AND "decided_at" IS NULL AND "decided_by_user_id" IS NULL)
      OR ("decision" IS NOT NULL AND "decided_at" IS NOT NULL AND "decided_by_user_id" IS NOT NULL)
    )
    AND NOT ("decision" IS NOT NULL AND "closed_at" IS NOT NULL)
  );

ALTER TABLE "app"."property_reviews"
  ADD CONSTRAINT "chk_property_reviews_reason_required"
  CHECK (
    "decision" IS NULL
    OR "decision" = 'APPROVED'
    OR ("decision_reason" IS NOT NULL AND length(trim("decision_reason")) > 0)
  );

-- property_status_history
ALTER TABLE "app"."property_status_history"
  ADD CONSTRAINT "chk_property_status_history_actor_attribution"
  CHECK (
    ("actor_type" = 'USER' AND "changed_by_user_id" IS NOT NULL AND "system_actor_code" IS NULL)
    OR ("actor_type" = 'SYSTEM' AND "changed_by_user_id" IS NULL AND "system_actor_code" IS NOT NULL AND length(trim("system_actor_code")) > 0)
  );

-- property_inquiries
ALTER TABLE "app"."property_inquiries"
  ADD CONSTRAINT "chk_property_inquiries_message_non_empty"
  CHECK (length(trim("message")) > 0);

ALTER TABLE "app"."property_inquiries"
  ADD CONSTRAINT "chk_property_inquiries_closure_consistency"
  CHECK (
    (
      "status" IN ('NEW', 'ACKNOWLEDGED', 'BROKER_ASSIGNED', 'SITE_VISIT_REQUESTED', 'IN_PROGRESS')
      AND "closed_at" IS NULL
      AND "closed_by_user_id" IS NULL
      AND "closed_reason" IS NULL
    )
    OR (
      "status" IN ('CLOSED_CONVERTED', 'CLOSED_NOT_INTERESTED', 'SPAM_REJECTED')
      AND "closed_at" IS NOT NULL
      AND "closed_by_user_id" IS NOT NULL
      AND "closed_reason" IS NOT NULL
      AND length(trim("closed_reason")) > 0
    )
  );

-- broker_assignments
ALTER TABLE "app"."broker_assignments"
  ADD CONSTRAINT "chk_broker_assignments_active_unassign_paired"
  CHECK (
    ("is_active" = true AND "unassigned_at" IS NULL AND "unassigned_by_user_id" IS NULL AND "unassign_reason" IS NULL)
    OR ("is_active" = false AND "unassigned_at" IS NOT NULL AND "unassigned_by_user_id" IS NOT NULL AND "unassign_reason" IS NOT NULL AND length(trim("unassign_reason")) > 0)
  );

ALTER TABLE "app"."broker_assignments"
  ADD CONSTRAINT "chk_broker_assignments_scope_inquiry"
  CHECK (
    ("scope" = 'INQUIRY_HANDLING' AND "inquiry_id" IS NOT NULL)
    OR ("scope" <> 'INQUIRY_HANDLING' AND "inquiry_id" IS NULL)
  );

-- notification_outbox
ALTER TABLE "app"."notification_outbox"
  ADD CONSTRAINT "chk_notification_outbox_attempt_count_non_negative"
  CHECK ("attempt_count" >= 0);

ALTER TABLE "app"."notification_outbox"
  ADD CONSTRAINT "chk_notification_outbox_cycle_positive"
  CHECK ("expiry_cycle_seq" >= 1);

ALTER TABLE "app"."notification_outbox"
  ADD CONSTRAINT "chk_notification_outbox_5_state_invariant"
  CHECK (
    (
      "status" = 'PENDING'
      AND "processing_started_at" IS NULL
      AND "processing_token" IS NULL
      AND "delivered_at" IS NULL
      AND "cancelled_at" IS NULL
      AND "cancelled_reason" IS NULL
      AND "failed_at" IS NULL
    )
    OR (
      "status" = 'PROCESSING'
      AND "processing_started_at" IS NOT NULL
      AND "processing_token" IS NOT NULL
      AND "attempt_count" >= 1
      AND "delivered_at" IS NULL
      AND "cancelled_at" IS NULL
      AND "cancelled_reason" IS NULL
      AND "failed_at" IS NULL
    )
    OR (
      "status" = 'DELIVERED'
      AND "delivered_at" IS NOT NULL
      AND "processing_started_at" IS NULL
      AND "processing_token" IS NULL
      AND "next_attempt_at" IS NULL
      AND "cancelled_at" IS NULL
      AND "cancelled_reason" IS NULL
      AND "failed_at" IS NULL
    )
    OR (
      "status" = 'CANCELLED'
      AND "cancelled_at" IS NOT NULL
      AND "cancelled_reason" IS NOT NULL
      AND length(trim("cancelled_reason")) > 0
      AND "processing_started_at" IS NULL
      AND "processing_token" IS NULL
      AND "next_attempt_at" IS NULL
      AND "delivered_at" IS NULL
      AND "failed_at" IS NULL
    )
    OR (
      "status" = 'FAILED'
      AND "failed_at" IS NOT NULL
      AND "processing_started_at" IS NULL
      AND "processing_token" IS NULL
      AND "next_attempt_at" IS NULL
      AND "delivered_at" IS NULL
      AND "cancelled_at" IS NULL
      AND "cancelled_reason" IS NULL
    )
  );

-- =============================================================================
-- 6. PostgreSQL Triggers & Deferred Constraint Triggers
-- =============================================================================

-- 6.1 Protect referenced PropertyType configuration
CREATE OR REPLACE FUNCTION "app"."protect_referenced_property_type_config"()
RETURNS TRIGGER AS $$
BEGIN
  IF (
    OLD."requires_land_measurement" IS DISTINCT FROM NEW."requires_land_measurement"
    OR OLD."requires_built_up_measurement" IS DISTINCT FROM NEW."requires_built_up_measurement"
    OR OLD."category" IS DISTINCT FROM NEW."category"
    OR OLD."code" IS DISTINCT FROM NEW."code"
  ) THEN
    IF EXISTS (
      SELECT 1
        FROM "app"."properties" p
       WHERE p."property_type_id" = OLD."id"
    ) THEN
      RAISE EXCEPTION
        'Cannot change measurement requirements, category, or code on PropertyType % while referenced by existing properties.',
        OLD."id";
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_property_types_protect_referenced_config"
  BEFORE UPDATE ON "app"."property_types"
  FOR EACH ROW
  EXECUTE FUNCTION "app"."protect_referenced_property_type_config"();

-- 6.2 Validate Property.approved_review_id references APPROVED latest cycle
CREATE OR REPLACE FUNCTION "app"."validate_property_approved_review"()
RETURNS TRIGGER AS $$
DECLARE
  v_decision "app"."ReviewDecision";
  v_cycle_number INTEGER;
  v_latest_cycle INTEGER;
BEGIN
  IF NEW."approved_review_id" IS NOT NULL THEN
    SELECT r."decision", r."cycle_number"
      INTO v_decision, v_cycle_number
      FROM "app"."property_reviews" r
     WHERE r."id" = NEW."approved_review_id"
       AND r."property_id" = NEW."id";

    IF NOT FOUND THEN
      RAISE EXCEPTION
        'approved_review_id % does not belong to property %.',
        NEW."approved_review_id", NEW."id";
    END IF;

    IF v_decision IS DISTINCT FROM 'APPROVED'::"app"."ReviewDecision" THEN
      RAISE EXCEPTION
        'approved_review_id % must have decision APPROVED (found %).',
        NEW."approved_review_id", v_decision;
    END IF;

    SELECT MAX(r."cycle_number")
      INTO v_latest_cycle
      FROM "app"."property_reviews" r
     WHERE r."property_id" = NEW."id";

    IF v_cycle_number IS DISTINCT FROM v_latest_cycle THEN
      RAISE EXCEPTION
        'approved_review_id % (cycle %) must match latest review cycle % for property %.',
        NEW."approved_review_id", v_cycle_number, v_latest_cycle, NEW."id";
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_properties_validate_approved_review"
  BEFORE INSERT OR UPDATE OF "approved_review_id", "publication_status" ON "app"."properties"
  FOR EACH ROW
  EXECUTE FUNCTION "app"."validate_property_approved_review"();

-- 6.3 Immediate PropertyAddress trigger: property_id immutability, GPS-edit consent guard & geometry sync
CREATE OR REPLACE FUNCTION "app"."sync_property_address_geometry"()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."property_id" IS DISTINCT FROM OLD."property_id" THEN
      RAISE EXCEPTION
        'PropertyAddress.property_id is immutable and cannot be changed from % to %.',
        OLD."property_id", NEW."property_id";
    END IF;

    IF (
      OLD."exact_latitude" IS DISTINCT FROM NEW."exact_latitude"
      OR OLD."exact_longitude" IS DISTINCT FROM NEW."exact_longitude"
    ) THEN
      IF (
        (OLD."exact_location_disclosure_consent_at" IS NOT NULL
          AND NEW."exact_location_disclosure_consent_at" IS NOT DISTINCT FROM OLD."exact_location_disclosure_consent_at")
        OR (OLD."exact_location_disclosure_consent_by_user_id" IS NOT NULL
          AND NEW."exact_location_disclosure_consent_by_user_id" IS NOT DISTINCT FROM OLD."exact_location_disclosure_consent_by_user_id")
        OR (OLD."exact_location_disclosure_approved_at" IS NOT NULL
          AND NEW."exact_location_disclosure_approved_at" IS NOT DISTINCT FROM OLD."exact_location_disclosure_approved_at")
        OR (OLD."exact_location_disclosure_approved_by_user_id" IS NOT NULL
          AND NEW."exact_location_disclosure_approved_by_user_id" IS NOT DISTINCT FROM OLD."exact_location_disclosure_approved_by_user_id")
      ) THEN
        RAISE EXCEPTION
          'Changing exact GPS coordinates on PropertyAddress % requires clearing or renewing prior disclosure consent and approval.',
          OLD."id";
      END IF;
    END IF;
  END IF;

  IF NEW."exact_latitude" IS NOT NULL AND NEW."exact_longitude" IS NOT NULL THEN
    NEW."exact_location" := public.ST_SetSRID(
      public.ST_MakePoint(
        NEW."exact_longitude"::double precision,
        NEW."exact_latitude"::double precision
      ),
      4326
    );
  ELSE
    NEW."exact_location" := NULL;
  END IF;

  IF NEW."public_latitude" IS NOT NULL AND NEW."public_longitude" IS NOT NULL THEN
    NEW."public_location" := public.ST_SetSRID(
      public.ST_MakePoint(
        NEW."public_longitude"::double precision,
        NEW."public_latitude"::double precision
      ),
      4326
    );
  ELSE
    NEW."public_location" := NULL;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_property_addresses_sync_geometry"
  BEFORE INSERT OR UPDATE ON "app"."property_addresses"
  FOR EACH ROW
  EXECUTE FUNCTION "app"."sync_property_address_geometry"();

-- 6.4 Deferred Commit-Time Address Contract (required when publication_status <> 'DRAFT')
CREATE OR REPLACE FUNCTION "app"."assert_property_address_on_commit"(p_property_id UUID)
RETURNS VOID AS $$
DECLARE
  v_pub_status "app"."PublicationStatus";
BEGIN
  IF p_property_id IS NULL THEN
    RETURN;
  END IF;

  SELECT p."publication_status"
    INTO v_pub_status
    FROM "app"."properties" p
   WHERE p."id" = p_property_id;

  IF FOUND AND v_pub_status <> 'DRAFT'::"app"."PublicationStatus" THEN
    IF NOT EXISTS (
      SELECT 1
        FROM "app"."property_addresses" a
       WHERE a."property_id" = p_property_id
    ) THEN
      RAISE EXCEPTION
        'Property % in status % must have exactly one PropertyAddress at commit time.',
        p_property_id, v_pub_status;
    END IF;
  END IF;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."trg_fn_properties_require_address_on_submitted"()
RETURNS TRIGGER AS $$
BEGIN
  PERFORM "app"."assert_property_address_on_commit"(NEW."id");
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."trg_fn_property_addresses_require_on_non_draft"()
RETURNS TRIGGER AS $$
DECLARE
  v_property_id UUID;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_property_id := OLD."property_id";
  ELSE
    v_property_id := NEW."property_id";
  END IF;

  PERFORM "app"."assert_property_address_on_commit"(v_property_id);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "trg_properties_require_address_on_submitted"
  AFTER INSERT OR UPDATE OF "publication_status" ON "app"."properties"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION "app"."trg_fn_properties_require_address_on_submitted"();

CREATE CONSTRAINT TRIGGER "trg_property_addresses_require_on_non_draft"
  AFTER INSERT OR UPDATE OR DELETE ON "app"."property_addresses"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION "app"."trg_fn_property_addresses_require_on_non_draft"();

-- 6.5 Deferred Cross-Table Exact Location Consent & Ownership Transfer Integrity
CREATE OR REPLACE FUNCTION "app"."assert_exact_location_consent_consistency"(
  p_property_id UUID,
  p_require_transfer_reset BOOLEAN
)
RETURNS VOID AS $$
DECLARE
  v_owner_user_id UUID;
  v_hide_exact BOOLEAN;
  v_addr_exists BOOLEAN := false;
  v_consent_at TIMESTAMPTZ(6);
  v_consent_by UUID;
  v_approved_at TIMESTAMPTZ(6);
  v_approved_by UUID;
  v_public_precision "app"."PublicLocationPrecision";
  v_has_exact_location BOOLEAN;
BEGIN
  IF p_property_id IS NULL THEN
    RETURN;
  END IF;

  SELECT p."owner_user_id", p."hide_exact_pin_publicly"
    INTO v_owner_user_id, v_hide_exact
    FROM "app"."properties" p
   WHERE p."id" = p_property_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT
    true,
    a."exact_location_disclosure_consent_at",
    a."exact_location_disclosure_consent_by_user_id",
    a."exact_location_disclosure_approved_at",
    a."exact_location_disclosure_approved_by_user_id",
    a."public_precision",
    (a."exact_location" IS NOT NULL)
    INTO
      v_addr_exists,
      v_consent_at,
      v_consent_by,
      v_approved_at,
      v_approved_by,
      v_public_precision,
      v_has_exact_location
    FROM "app"."property_addresses" a
   WHERE a."property_id" = p_property_id;

  -- Policy C.1: Unconditional reset enforcement on ownership transfer
  IF p_require_transfer_reset THEN
    IF v_hide_exact IS DISTINCT FROM true THEN
      RAISE EXCEPTION
        'Ownership transfer on Property % must leave hide_exact_pin_publicly = true at commit.',
        p_property_id;
    END IF;

    IF COALESCE(v_addr_exists, false) THEN
      IF v_public_precision = 'EXACT_OPTED_IN'::"app"."PublicLocationPrecision"
         OR v_consent_at IS NOT NULL
         OR v_consent_by IS NOT NULL
         OR v_approved_at IS NOT NULL
         OR v_approved_by IS NOT NULL THEN
        RAISE EXCEPTION
          'Ownership transfer on Property % must clear all prior exact-location consent/approval fields and revoke EXACT_OPTED_IN before commit.',
          p_property_id;
      END IF;
    END IF;
  END IF;

  -- Policy C.2: Cross-table equality & approval integrity at commit
  IF COALESCE(v_addr_exists, false) THEN
    IF v_consent_by IS NOT NULL AND v_consent_by IS DISTINCT FROM v_owner_user_id THEN
      RAISE EXCEPTION
        'PropertyAddress exact_location_disclosure_consent_by_user_id (%) must equal Property.owner_user_id (%).',
        v_consent_by, v_owner_user_id;
    END IF;

    IF v_hide_exact = true AND v_public_precision = 'EXACT_OPTED_IN'::"app"."PublicLocationPrecision" THEN
      RAISE EXCEPTION
        'Property % cannot have hide_exact_pin_publicly = true alongside public_precision = EXACT_OPTED_IN.',
        p_property_id;
    END IF;

    IF v_hide_exact = false THEN
      IF v_public_precision IS DISTINCT FROM 'EXACT_OPTED_IN'::"app"."PublicLocationPrecision"
         OR v_has_exact_location IS DISTINCT FROM true
         OR v_consent_at IS NULL
         OR v_consent_by IS DISTINCT FROM v_owner_user_id
         OR v_approved_at IS NULL
         OR v_approved_by IS NULL THEN
        RAISE EXCEPTION
          'Property % cannot set hide_exact_pin_publicly = false without exact_location, current owner consent, admin approval, and public_precision = EXACT_OPTED_IN.',
          p_property_id;
      END IF;
    END IF;
  ELSE
    IF v_hide_exact = false THEN
      RAISE EXCEPTION
        'Property % cannot set hide_exact_pin_publicly = false without a PropertyAddress.',
        p_property_id;
    END IF;
  END IF;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."trg_fn_properties_consent_integrity"()
RETURNS TRIGGER AS $$
DECLARE
  v_require_transfer_reset BOOLEAN := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_require_transfer_reset := (OLD."owner_user_id" IS DISTINCT FROM NEW."owner_user_id");
  END IF;

  PERFORM "app"."assert_exact_location_consent_consistency"(NEW."id", v_require_transfer_reset);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."trg_fn_property_addresses_consent_integrity"()
RETURNS TRIGGER AS $$
BEGIN
  PERFORM "app"."assert_exact_location_consent_consistency"(NEW."property_id", false);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "trg_properties_consent_integrity"
  AFTER INSERT OR UPDATE OF "owner_user_id", "hide_exact_pin_publicly" ON "app"."properties"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION "app"."trg_fn_properties_consent_integrity"();

CREATE CONSTRAINT TRIGGER "trg_property_addresses_consent_integrity"
  AFTER INSERT OR UPDATE ON "app"."property_addresses"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION "app"."trg_fn_property_addresses_consent_integrity"();

-- 6.6 PropertyReview Immutability Trigger
CREATE OR REPLACE FUNCTION "app"."enforce_property_review_immutability"()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Rows in app.property_reviews are historical audit records and cannot be deleted.';
  END IF;

  IF OLD."decision" IS NOT NULL OR OLD."closed_at" IS NOT NULL THEN
    RAISE EXCEPTION
      'PropertyReview % has already been finalized (decision=%, closed_at=%) and is immutable.',
      OLD."id", OLD."decision", OLD."closed_at";
  END IF;

  IF (
    NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."property_id" IS DISTINCT FROM OLD."property_id"
    OR NEW."cycle_number" IS DISTINCT FROM OLD."cycle_number"
    OR NEW."previous_review_id" IS DISTINCT FROM OLD."previous_review_id"
  ) THEN
    RAISE EXCEPTION
      'Core cycle identity columns on open PropertyReview % cannot be altered.',
      OLD."id";
  END IF;

  IF NEW."decision" IS NOT NULL AND NEW."closed_at" IS NOT NULL THEN
    RAISE EXCEPTION
      'PropertyReview % cannot record both a decision and an early closure.',
      OLD."id";
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_property_reviews_immutable_decision"
  BEFORE UPDATE OR DELETE ON "app"."property_reviews"
  FOR EACH ROW
  EXECUTE FUNCTION "app"."enforce_property_review_immutability"();

-- 6.7 PropertyStatusHistory Append-Only Trigger (reuses Phase 2 function app.prevent_audit_mutation)
CREATE TRIGGER "trg_property_status_history_append_only"
  BEFORE UPDATE OR DELETE ON "app"."property_status_history"
  FOR EACH ROW
  EXECUTE FUNCTION "app"."prevent_audit_mutation"();

-- 6.8 BrokerAssignment Inquiry-Property Consistency & Historical Immutability Triggers
CREATE OR REPLACE FUNCTION "app"."validate_broker_assignment_inquiry_match"()
RETURNS TRIGGER AS $$
DECLARE
  v_inquiry_property_id UUID;
BEGIN
  IF NEW."inquiry_id" IS NOT NULL THEN
    SELECT i."property_id"
      INTO v_inquiry_property_id
      FROM "app"."property_inquiries" i
     WHERE i."id" = NEW."inquiry_id";

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Referenced inquiry % does not exist.', NEW."inquiry_id";
    END IF;

    IF v_inquiry_property_id IS DISTINCT FROM NEW."property_id" THEN
      RAISE EXCEPTION
        'BrokerAssignment.property_id (%) must match PropertyInquiry.property_id (%).',
        NEW."property_id", v_inquiry_property_id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_broker_assignments_inquiry_property_match"
  BEFORE INSERT OR UPDATE ON "app"."broker_assignments"
  FOR EACH ROW
  EXECUTE FUNCTION "app"."validate_broker_assignment_inquiry_match"();

CREATE OR REPLACE FUNCTION "app"."enforce_broker_assignment_history"()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Rows in app.broker_assignments are historical records and cannot be deleted.';
  END IF;

  IF OLD."is_active" = false THEN
    RAISE EXCEPTION
      'Deactivated BrokerAssignment % is immutable and cannot be reactivated or modified.',
      OLD."id";
  END IF;

  IF (
    NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."property_id" IS DISTINCT FROM OLD."property_id"
    OR NEW."inquiry_id" IS DISTINCT FROM OLD."inquiry_id"
    OR NEW."branch_id" IS DISTINCT FROM OLD."branch_id"
    OR NEW."assigned_to_user_id" IS DISTINCT FROM OLD."assigned_to_user_id"
    OR NEW."assigned_by_user_id" IS DISTINCT FROM OLD."assigned_by_user_id"
    OR NEW."scope" IS DISTINCT FROM OLD."scope"
    OR NEW."assigned_at" IS DISTINCT FROM OLD."assigned_at"
  ) THEN
    RAISE EXCEPTION
      'Core assignment identity fields on BrokerAssignment % are immutable.',
      OLD."id";
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_broker_assignments_immutable_history"
  BEFORE UPDATE OR DELETE ON "app"."broker_assignments"
  FOR EACH ROW
  EXECUTE FUNCTION "app"."enforce_broker_assignment_history"();
