-- Phase 3, Stage 3.3.1: Additive PropertyReview safeguards
-- 1. Enforce at most one open (undecided & unclosed) PropertyReview per property via SQL-managed partial unique index.
-- 2. Add nullable owner_message column for sanitized owner-facing review messages.
--
-- Trigger compatibility:
-- Existing trg_property_reviews_immutable_decision fires BEFORE UPDATE OR DELETE on all columns of
-- app.property_reviews whenever OLD.decision IS NOT NULL OR OLD.closed_at IS NOT NULL, guaranteeing
-- owner_message is mutable only while open and becomes strictly immutable once finalized or closed.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM "app"."property_reviews"
     WHERE "decision" IS NULL
       AND "closed_at" IS NULL
     GROUP BY "property_id"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Cannot create uq_property_reviews_single_open: duplicate open reviews exist in app.property_reviews. Manual reconciliation required.';
  END IF;
END $$;

ALTER TABLE "app"."property_reviews"
  ADD COLUMN "owner_message" TEXT;

CREATE UNIQUE INDEX "uq_property_reviews_single_open"
  ON "app"."property_reviews"("property_id")
  WHERE "decision" IS NULL AND "closed_at" IS NULL;
