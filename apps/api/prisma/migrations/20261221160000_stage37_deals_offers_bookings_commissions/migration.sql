-- Stage 3.7: Comprehensive Land Deal, Offer, Negotiation, Booking, Site Visit,
-- Due Diligence, Ownership Transfer Coordination & Commission Management.
-- Strictly additive in schema "app".

CREATE TYPE "app"."DealCaseStatus" AS ENUM (
  'INITIATED',
  'OFFER_PENDING',
  'NEGOTIATION',
  'BOOKING_PENDING',
  'BOOKED',
  'DUE_DILIGENCE',
  'CLOSING_PENDING',
  'CLOSED',
  'CANCELLED',
  'DISPUTED'
);

CREATE TYPE "app"."OfferStatus" AS ENUM (
  'SUBMITTED',
  'COUNTERED',
  'ACCEPTED',
  'REJECTED',
  'WITHDRAWN',
  'EXPIRED'
);

CREATE TYPE "app"."BookingStatus" AS ENUM (
  'PENDING_PAYMENT',
  'PAYMENT_CLAIMED',
  'PARTIALLY_VERIFIED',
  'CONFIRMED',
  'CANCELLED',
  'REFUND_PENDING',
  'REFUNDED'
);

CREATE TYPE "app"."SiteVisitStatus" AS ENUM (
  'REQUESTED',
  'PROPOSED',
  'CONFIRMED',
  'RESCHEDULED',
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW'
);

CREATE TYPE "app"."DueDiligenceItemStatus" AS ENUM (
  'PENDING',
  'IN_PROGRESS',
  'VERIFIED',
  'REJECTED',
  'WAIVED'
);

CREATE TYPE "app"."OwnershipTransferStage" AS ENUM (
  'NOT_STARTED',
  'DOCS_PREPARED',
  'OFFICE_COORDINATION',
  'SUBMITTED_TO_OFFICE',
  'GOVT_PROCESSING_PENDING',
  'EXTERNALLY_CONFIRMED',
  'CANCELLED'
);

CREATE TYPE "app"."CommissionRuleType" AS ENUM (
  'FIXED_NPR',
  'PERCENTAGE'
);

CREATE TYPE "app"."CommissionStatus" AS ENUM (
  'ESTIMATED',
  'APPROVED',
  'PAYABLE',
  'PARTIALLY_SETTLED',
  'FULLY_SETTLED',
  'ADJUSTED',
  'CANCELLED'
);

CREATE TABLE "app"."deal_cases" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "deal_code" VARCHAR(32) NOT NULL,
  "property_id" UUID NOT NULL,
  "buyer_user_id" UUID NOT NULL,
  "seller_user_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "inquiry_id" UUID,
  "assigned_broker_user_id" UUID,
  "status" "app"."DealCaseStatus" NOT NULL DEFAULT 'INITIATED',
  "agreed_price_npr" DECIMAL(16,2),
  "currency" VARCHAR(3) NOT NULL DEFAULT 'NPR',
  "idempotency_key" VARCHAR(120),
  "version" INTEGER NOT NULL DEFAULT 1,
  "closed_at" TIMESTAMPTZ(6),
  "closed_by_user_id" UUID,
  "cancelled_at" TIMESTAMPTZ(6),
  "cancelled_by_user_id" UUID,
  "cancel_reason" VARCHAR(500),
  "dispute_reason" VARCHAR(500),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "deal_cases_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "deal_cases_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "app"."properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "deal_cases_buyer_user_id_fkey" FOREIGN KEY ("buyer_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "deal_cases_seller_user_id_fkey" FOREIGN KEY ("seller_user_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "deal_cases_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "app"."branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "deal_cases_inquiry_id_fkey" FOREIGN KEY ("inquiry_id") REFERENCES "app"."property_inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "deal_cases_deal_code_key" ON "app"."deal_cases"("deal_code");
CREATE UNIQUE INDEX "deal_cases_idempotency_key_key" ON "app"."deal_cases"("idempotency_key");
CREATE INDEX "deal_cases_property_id_status_idx" ON "app"."deal_cases"("property_id", "status");
CREATE INDEX "deal_cases_buyer_user_id_status_idx" ON "app"."deal_cases"("buyer_user_id", "status");
CREATE INDEX "deal_cases_branch_id_status_idx" ON "app"."deal_cases"("branch_id", "status");
CREATE UNIQUE INDEX "uq_deal_cases_active_per_property"
  ON "app"."deal_cases"("property_id")
  WHERE "status" IN ('BOOKED', 'DUE_DILIGENCE', 'CLOSING_PENDING');

CREATE TABLE "app"."property_offers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "offer_code" VARCHAR(32) NOT NULL,
  "deal_case_id" UUID NOT NULL,
  "property_id" UUID NOT NULL,
  "buyer_user_id" UUID NOT NULL,
  "seller_user_id" UUID NOT NULL,
  "parent_offer_id" UUID,
  "submitted_by_user_id" UUID NOT NULL,
  "amount_npr" DECIMAL(16,2) NOT NULL,
  "currency" VARCHAR(3) NOT NULL DEFAULT 'NPR',
  "proposed_terms" TEXT NOT NULL,
  "valid_until" TIMESTAMPTZ(6) NOT NULL,
  "status" "app"."OfferStatus" NOT NULL DEFAULT 'SUBMITTED',
  "decision_reason" VARCHAR(500),
  "decided_by_user_id" UUID,
  "decided_at" TIMESTAMPTZ(6),
  "idempotency_key" VARCHAR(120),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "property_offers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "property_offers_deal_case_id_fkey" FOREIGN KEY ("deal_case_id") REFERENCES "app"."deal_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "property_offers_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "app"."properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "chk_property_offers_amount_positive" CHECK ("amount_npr" > 0)
);

CREATE UNIQUE INDEX "property_offers_offer_code_key" ON "app"."property_offers"("offer_code");
CREATE UNIQUE INDEX "property_offers_idempotency_key_key" ON "app"."property_offers"("idempotency_key");
CREATE INDEX "property_offers_deal_case_id_status_created_at_idx" ON "app"."property_offers"("deal_case_id", "status", "created_at");
CREATE INDEX "property_offers_property_id_status_idx" ON "app"."property_offers"("property_id", "status");
CREATE UNIQUE INDEX "uq_property_offers_accepted_per_deal"
  ON "app"."property_offers"("deal_case_id")
  WHERE "status" = 'ACCEPTED';

CREATE TABLE "app"."offer_negotiation_logs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "deal_case_id" UUID NOT NULL,
  "offer_id" UUID NOT NULL,
  "actor_user_id" UUID NOT NULL,
  "action" VARCHAR(60) NOT NULL,
  "amount_npr" DECIMAL(16,2) NOT NULL,
  "terms_snapshot" TEXT NOT NULL,
  "note" TEXT,
  "is_internal_only" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "offer_negotiation_logs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "offer_negotiation_logs_deal_case_id_fkey" FOREIGN KEY ("deal_case_id") REFERENCES "app"."deal_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "offer_negotiation_logs_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "app"."property_offers"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "offer_negotiation_logs_deal_case_id_created_at_idx" ON "app"."offer_negotiation_logs"("deal_case_id", "created_at");

CREATE TABLE "app"."property_bookings" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "booking_code" VARCHAR(32) NOT NULL,
  "deal_case_id" UUID NOT NULL,
  "property_id" UUID NOT NULL,
  "accepted_offer_id" UUID NOT NULL,
  "buyer_user_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "status" "app"."BookingStatus" NOT NULL DEFAULT 'PENDING_PAYMENT',
  "expected_amount_npr" DECIMAL(16,2) NOT NULL,
  "claimed_paid_amount_npr" DECIMAL(16,2) NOT NULL DEFAULT 0,
  "verified_paid_amount_npr" DECIMAL(16,2) NOT NULL DEFAULT 0,
  "refunded_amount_npr" DECIMAL(16,2) NOT NULL DEFAULT 0,
  "due_date" TIMESTAMPTZ(6) NOT NULL,
  "evidence_document_id" UUID,
  "payment_claim_note" VARCHAR(500),
  "verified_by_user_id" UUID,
  "verified_at" TIMESTAMPTZ(6),
  "cancelled_by_user_id" UUID,
  "cancelled_at" TIMESTAMPTZ(6),
  "cancel_reason" VARCHAR(500),
  "idempotency_key" VARCHAR(120),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "property_bookings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "property_bookings_deal_case_id_fkey" FOREIGN KEY ("deal_case_id") REFERENCES "app"."deal_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "property_bookings_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "app"."properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "property_bookings_accepted_offer_id_fkey" FOREIGN KEY ("accepted_offer_id") REFERENCES "app"."property_offers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "property_bookings_evidence_document_id_fkey" FOREIGN KEY ("evidence_document_id") REFERENCES "app"."property_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "chk_property_bookings_amounts" CHECK (
    "expected_amount_npr" > 0
    AND "claimed_paid_amount_npr" >= 0
    AND "verified_paid_amount_npr" >= 0
    AND "refunded_amount_npr" >= 0
  )
);

CREATE UNIQUE INDEX "property_bookings_booking_code_key" ON "app"."property_bookings"("booking_code");
CREATE UNIQUE INDEX "property_bookings_idempotency_key_key" ON "app"."property_bookings"("idempotency_key");
CREATE INDEX "property_bookings_deal_case_id_status_idx" ON "app"."property_bookings"("deal_case_id", "status");
CREATE INDEX "property_bookings_property_id_status_idx" ON "app"."property_bookings"("property_id", "status");
CREATE UNIQUE INDEX "uq_property_bookings_active_per_property"
  ON "app"."property_bookings"("property_id")
  WHERE "status" IN ('PENDING_PAYMENT', 'PAYMENT_CLAIMED', 'PARTIALLY_VERIFIED', 'CONFIRMED');

CREATE TABLE "app"."site_visits" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "visit_code" VARCHAR(32) NOT NULL,
  "property_id" UUID NOT NULL,
  "deal_case_id" UUID,
  "inquiry_id" UUID,
  "buyer_user_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "assigned_broker_user_id" UUID,
  "status" "app"."SiteVisitStatus" NOT NULL DEFAULT 'REQUESTED',
  "scheduled_at" TIMESTAMPTZ(6) NOT NULL,
  "timezone" VARCHAR(40) NOT NULL DEFAULT 'Asia/Kathmandu',
  "participants_note" VARCHAR(500),
  "outcome_note" TEXT,
  "follow_up_note" VARCHAR(500),
  "cancel_reason" VARCHAR(500),
  "created_by_user_id" UUID NOT NULL,
  "updated_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "site_visits_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "site_visits_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "app"."properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "site_visits_deal_case_id_fkey" FOREIGN KEY ("deal_case_id") REFERENCES "app"."deal_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "site_visits_visit_code_key" ON "app"."site_visits"("visit_code");
CREATE INDEX "site_visits_property_id_scheduled_at_idx" ON "app"."site_visits"("property_id", "scheduled_at");
CREATE INDEX "site_visits_buyer_user_id_scheduled_at_idx" ON "app"."site_visits"("buyer_user_id", "scheduled_at");
CREATE INDEX "site_visits_branch_id_status_idx" ON "app"."site_visits"("branch_id", "status");

CREATE TABLE "app"."due_diligence_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "deal_case_id" UUID NOT NULL,
  "property_id" UUID NOT NULL,
  "item_code" VARCHAR(60) NOT NULL,
  "title" VARCHAR(150) NOT NULL,
  "is_required" BOOLEAN NOT NULL DEFAULT true,
  "status" "app"."DueDiligenceItemStatus" NOT NULL DEFAULT 'PENDING',
  "evidence_document_id" UUID,
  "verified_by_user_id" UUID,
  "verified_at" TIMESTAMPTZ(6),
  "verification_note" VARCHAR(500),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "due_diligence_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "due_diligence_items_deal_case_id_fkey" FOREIGN KEY ("deal_case_id") REFERENCES "app"."deal_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "due_diligence_items_evidence_document_id_fkey" FOREIGN KEY ("evidence_document_id") REFERENCES "app"."property_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "due_diligence_items_deal_case_id_item_code_key" ON "app"."due_diligence_items"("deal_case_id", "item_code");
CREATE INDEX "due_diligence_items_deal_case_id_status_idx" ON "app"."due_diligence_items"("deal_case_id", "status");

CREATE TABLE "app"."ownership_transfer_coordinations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "deal_case_id" UUID NOT NULL,
  "property_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "stage" "app"."OwnershipTransferStage" NOT NULL DEFAULT 'NOT_STARTED',
  "office_name" VARCHAR(150),
  "submission_reference" VARCHAR(120),
  "external_confirmation_source" VARCHAR(200),
  "evidence_document_id" UUID,
  "outstanding_requirements" VARCHAR(500),
  "updated_by_user_id" UUID,
  "externally_confirmed_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "ownership_transfer_coordinations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ownership_transfer_coordinations_deal_case_id_fkey" FOREIGN KEY ("deal_case_id") REFERENCES "app"."deal_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ownership_transfer_coordinations_evidence_document_id_fkey" FOREIGN KEY ("evidence_document_id") REFERENCES "app"."property_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ownership_transfer_coordinations_deal_case_id_key" ON "app"."ownership_transfer_coordinations"("deal_case_id");
CREATE INDEX "ownership_transfer_coordinations_property_id_stage_idx" ON "app"."ownership_transfer_coordinations"("property_id", "stage");

CREATE TABLE "app"."commission_records" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "commission_code" VARCHAR(32) NOT NULL,
  "deal_case_id" UUID NOT NULL,
  "property_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "rule_type" "app"."CommissionRuleType" NOT NULL,
  "agreed_transaction_amount_npr" DECIMAL(16,2) NOT NULL,
  "rate_percent" DECIMAL(5,2),
  "fixed_amount_npr" DECIMAL(16,2),
  "calculated_amount_npr" DECIMAL(16,2) NOT NULL,
  "settled_amount_npr" DECIMAL(16,2) NOT NULL DEFAULT 0,
  "currency" VARCHAR(3) NOT NULL DEFAULT 'NPR',
  "responsible_party" VARCHAR(80) NOT NULL,
  "payable_party" VARCHAR(80) NOT NULL,
  "agreement_reference" VARCHAR(200) NOT NULL,
  "status" "app"."CommissionStatus" NOT NULL DEFAULT 'ESTIMATED',
  "is_finalized" BOOLEAN NOT NULL DEFAULT false,
  "finalized_at" TIMESTAMPTZ(6),
  "finalized_by_user_id" UUID,
  "calculated_by_user_id" UUID NOT NULL,
  "settlement_evidence_note" VARCHAR(500),
  "adjustment_reason" VARCHAR(500),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "commission_records_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "commission_records_deal_case_id_fkey" FOREIGN KEY ("deal_case_id") REFERENCES "app"."deal_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "chk_commission_records_amounts" CHECK (
    "agreed_transaction_amount_npr" > 0
    AND "calculated_amount_npr" >= 0
    AND "settled_amount_npr" >= 0
    AND "settled_amount_npr" <= "calculated_amount_npr"
  )
);

CREATE UNIQUE INDEX "commission_records_commission_code_key" ON "app"."commission_records"("commission_code");
CREATE INDEX "commission_records_deal_case_id_status_idx" ON "app"."commission_records"("deal_case_id", "status");
CREATE INDEX "commission_records_branch_id_status_idx" ON "app"."commission_records"("branch_id", "status");

-- Append-only protection on offer_negotiation_logs
CREATE OR REPLACE FUNCTION "app"."enforce_offer_negotiation_logs_append_only"()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Rows in app.offer_negotiation_logs are append-only and cannot be modified or deleted.';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_offer_negotiation_logs_append_only"
  BEFORE UPDATE OR DELETE ON "app"."offer_negotiation_logs"
  FOR EACH ROW
  EXECUTE FUNCTION "app"."enforce_offer_negotiation_logs_append_only"();
