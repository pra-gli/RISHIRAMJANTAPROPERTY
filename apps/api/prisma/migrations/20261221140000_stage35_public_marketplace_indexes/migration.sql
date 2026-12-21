-- Stage 3.5: Additive Public Marketplace & Map Query Performance Indexes
--
-- Justification (verified via EXPLAIN ANALYZE on 2,000-row benchmark):
-- Without a partial index aligned to the active public marketplace predicate and
-- default sort key (COALESCE(published_at, created_at) DESC, id DESC), PostgreSQL
-- fell back to a sequential scan + top-N sort on app.properties.
--
-- All indexes below are strictly additive partial indexes inside schema "app".
-- No existing tables, columns, triggers, constraints, PostGIS objects, or
-- Phase 2 / Stage 3.1-3.4 indexes are modified or dropped.

-- 1. Active public marketplace default sort (newest) & keyset pagination
CREATE INDEX "idx_properties_public_active_newest"
  ON "app"."properties" ((COALESCE("published_at", "created_at")) DESC, "id" DESC)
  WHERE "deleted_at" IS NULL
    AND "publication_status" = 'PUBLISHED'
    AND "transaction_status" IN ('AVAILABLE', 'IN_NEGOTIATION', 'UNDER_OFFER');

-- 2. Active public marketplace land-area filter & sorting
CREATE INDEX "idx_properties_public_active_land_area"
  ON "app"."properties" ("canonical_area_sq_meters" ASC, (COALESCE("published_at", "created_at")) DESC, "id" DESC)
  WHERE "deleted_at" IS NULL
    AND "publication_status" = 'PUBLISHED'
    AND "transaction_status" IN ('AVAILABLE', 'IN_NEGOTIATION', 'UNDER_OFFER');

-- 3. Active public marketplace price-unit filter & sorting
CREATE INDEX "idx_properties_public_active_price_unit"
  ON "app"."properties" ("price_unit", "asking_price_npr" ASC, (COALESCE("published_at", "created_at")) DESC, "id" DESC)
  WHERE "deleted_at" IS NULL
    AND "publication_status" = 'PUBLISHED'
    AND "transaction_status" IN ('AVAILABLE', 'IN_NEGOTIATION', 'UNDER_OFFER');

-- 4. Sold showcase month filter & sold_at DESC keyset pagination
CREATE INDEX "idx_properties_public_sold_showcase_month_sold_at"
  ON "app"."properties" ("public_sold_month", "sold_at" DESC, "id" DESC)
  WHERE "deleted_at" IS NULL
    AND "publication_status" = 'PUBLISHED'
    AND "transaction_status" = 'SOLD'
    AND "purpose" = 'SALE'
    AND "allow_public_sold_showcase" = true;

-- 5. Batched public approved cover & gallery media lookup
CREATE INDEX "idx_property_media_public_approved_cover"
  ON "app"."property_media" ("property_id", "is_cover" DESC, "sort_order" ASC, "id" ASC)
  WHERE "deleted_at" IS NULL
    AND "processing_status" = 'PROCESSED'
    AND "moderation_status" = 'APPROVED'
    AND "exif_stripped" = true
    AND "clean_bucket" IS NOT NULL
    AND "clean_object_key" IS NOT NULL;
