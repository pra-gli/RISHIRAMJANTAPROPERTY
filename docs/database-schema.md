# Database Schema — Phase 2 & Phase 3 Stage 3.1 (`app` Schema)

## 1. Schema Isolation (`app` vs `public`)

- All application tables and enums live in PostgreSQL schema **`app`** (`schemas = ["app"]` in `apps/api/prisma/schema.prisma`).
- PostgreSQL schema **`public`** remains exclusively for PostGIS (`3.7.0`, `spatial_ref_sys`), `pgcrypto` (`1.3`), and `_prisma_migrations`.
- `apps/api/prisma.config.ts` configures `migrations.initShadowDb` with `experimental.externalTables: true` so Prisma shadow databases initialize `postgis`, `pgcrypto`, and `app`.

---

## 2. Models (26) & Enums (27)

### Phase 2 — Identity, Branches, RBAC & Audit (13 Models, 7 Enums)
- **Identity & Branches:** `app.users` (`User`), `app.user_profiles` (`UserProfile`), `app.branches` (`Branch`, seeded with `PUNARBAS-HQ` at Punarbas Municipality, Ward 6, Kanchanpur).
- **RBAC:** `app.roles` (`Role`), `app.permissions` (`Permission`), `app.role_permissions` (`RolePermission`), `app.user_roles` (`UserRole`).
- **Auth & Sessions:** `app.user_sessions` (`UserSession`), `app.refresh_tokens` (`RefreshToken`), `app.verification_tokens` (`VerificationToken`).
- **Audit & Security:** `app.login_history` (`LoginHistory`), `app.audit_logs` (`AuditLog`), `app.security_events` (`SecurityEvent`).
- **Enums:** `UserCategory`, `AccountStatus`, `AccountMode`, `RefreshTokenStatus`, `VerificationPurpose`, `SecurityEventType`, `SecuritySeverity`.

### Phase 3, Stage 3.1 — Property Management & Marketplace (13 Models, 20 Enums)
- **Catalogs & Listing Core:** `app.property_types` (`PropertyType`), `app.properties` (`Property`), `app.property_addresses` (`PropertyAddress` with PostGIS `public.geometry(Point, 4326)`), `app.land_parcels` (`LandParcel`), `app.amenities` (`Amenity`), `app.property_amenities` (`PropertyAmenity`).
- **Media & Private Documents:** `app.property_media` (`PropertyMedia` with clean-vault and promotion-lease tracking), `app.property_documents` (`PropertyDocument`).
- **Reviews, Lifecycle, CRM & Outbox:** `app.property_reviews` (`PropertyReview`), `app.property_status_history` (`PropertyStatusHistory`), `app.property_inquiries` (`PropertyInquiry`), `app.broker_assignments` (`BrokerAssignment`), `app.notification_outbox` (`NotificationOutbox`).
- **Enums:** `PropertyCategory`, `ListingPurpose`, `PublicationStatus`, `TransactionStatus`, `StatusHistoryActorType`, `PriceUnit`, `RentalPeriod`, `PaymentFrequency`, `MeasurementSystem`, `PropertyMediaType`, `MediaProcessingStatus`, `MediaModerationStatus`, `PropertyDocumentType`, `DocumentVerificationStatus`, `ReviewDecision`, `AssignmentScope`, `InquiryStatus`, `PublicLocationPrecision`, `OutboxEventStatus`, `PropertyOutboxEventType`.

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

- **`AuditLog.actorUser` (`audit_logs_actor_user_id_fkey`) and `SecurityEvent.user` (`security_events_user_id_fkey`):** Changed from `ON DELETE SET NULL` to `ON DELETE RESTRICT` (`ON UPDATE CASCADE`), aligning with append-only triggers.

Applied in `apps/api/prisma/migrations/20261219160000_init_property_marketplace/migration.sql` (Stage 3.1):

- **Foreign Keys (`ON DELETE RESTRICT ON UPDATE CASCADE`):** Enforced across all Phase 3 foreign keys, including composite FK `properties_id_approved_review_id_fkey` `(id, approved_review_id)` $\to$ `app.property_reviews(property_id, id)` (`MATCH SIMPLE`).
- **Partial & Spatial Indexes:**
  - `idx_properties_active_pub_tx_branch`, `idx_properties_featured_active`, `idx_properties_expiry_eligible`, `idx_properties_sold_showcase`
  - `idx_property_addresses_exact_location_gist`, `idx_property_addresses_public_location_gist` (`GIST`, partial `IS NOT NULL`)
  - `uq_property_media_single_cover`, `uq_property_inquiries_open_per_buyer`, `uq_broker_assignments_active_inquiry`, `uq_broker_assignments_active_property_scope`
- **SQL `CHECK` Invariants:**
  - `app.properties`: positive pricing, non-negative specs/area, zero-area price-unit guard, `SALE`/`RENT`/`LEASE` pricing rules, exhaustive `(publication_status, transaction_status)` matrix, `APPROVED`/`PUBLISHED`/`PAUSED` approval metadata checks, featured eligibility, `SOLD`/`LEASED` + `public_sold_month` pairing, tri-field soft-delete consistency, and soft-delete state prohibition.
  - `app.property_addresses`: ward `1..35`, non-empty administrative strings, paired Nepal coordinate bounds (`26.0..30.6`, `80.0..88.3`) + geometry NULL pairing, paired consent/approval fields, and bi-directional 4-precision `PublicLocationPrecision` matrix.
  - `app.land_parcels`: 4-system mutually exclusive `MeasurementSystem` matrix (`ROPANI_SYSTEM`, `BIGHA_SYSTEM`, `SQ_FT`, `SQ_METER`), sub-unit range bounds, and positive canonical areas.
  - `app.property_media`, `app.property_documents`, `app.property_reviews`, `app.property_status_history`, `app.property_inquiries`, `app.broker_assignments`, and 5-state `app.notification_outbox` (`processing_token` lease invariants).
- **Triggers & Deferred Constraint Triggers:**
  - `trg_property_types_protect_referenced_config` (`BEFORE UPDATE` on `app.property_types`)
  - `trg_properties_validate_approved_review` (`BEFORE INSERT OR UPDATE` on `app.properties`)
  - `trg_property_addresses_sync_geometry` (`BEFORE INSERT OR UPDATE` on `app.property_addresses`: `property_id` immutability, GPS-change consent guard, SRID 4326 geometry sync)
  - `trg_properties_require_address_on_submitted` & `trg_property_addresses_require_on_non_draft` (`DEFERRABLE INITIALLY DEFERRED` commit-time non-draft address requirement)
  - `trg_properties_consent_integrity` & `trg_property_addresses_consent_integrity` (`DEFERRABLE INITIALLY DEFERRED` unconditional ownership-transfer disclosure reset + cross-table consent/approval integrity)
  - `trg_property_reviews_immutable_decision`, `trg_property_status_history_append_only` (reusing `app.prevent_audit_mutation()`), `trg_broker_assignments_inquiry_property_match`, `trg_broker_assignments_immutable_history`.

---

## 4. Seed & Lock-Ordering Notes

- `apps/api/prisma/seed.ts` idempotently seeds `PUNARBAS-HQ`, 4 system roles, 31 permissions (`7` Phase 2 + `24` Phase 3 with `STAFF` excluded from approval/reject/publish/transaction-close permissions), 11 `PropertyType` entries (updating only mutable labels/flags to respect `trg_property_types_protect_referenced_config`), 14 `Amenity` entries, and optional env-configured `SUPER_ADMIN` bootstrap.
- Stage 3.2+ transactional services must follow canonical parent-first locking (`app.properties FOR UPDATE` $\to$ child tables in deterministic order $\to$ `app.notification_outbox`).

---

## 5. Migration & Seed Commands

```bash
cd apps/api
npx prisma validate
npx prisma generate
npx prisma migrate deploy
npm run prisma:seed
```

---

## 6. Phase 3 Stage 3.4 Additions — Media, Document CDR, Legal Hold, Versioning & Purge Infrastructure

Implemented in `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/20261220190000_stage34_media_docs_legal_hold/migration.sql`, and `apps/api/prisma/migrations/20261220210000_stage34_runtime_lock_helpers/migration.sql` (verified on disposable databases `rishi_property_mig_test` and `rishi_property_stage34_replay_test`; not yet applied to production `rishi_property`).

### 6.1 Additional Tables (7), Extended Columns & Enums

- **`app.upload_sessions` (`UploadSession`):** Tracks staging presigned single-part PUT and multipart uploads (`UploadTargetKind`: `PROPERTY_MEDIA` / `PROPERTY_DOCUMENT`, `UploadSessionStatus`: `PENDING`, `COMPLETED`, `ABORTED`, `EXPIRED`, `PURGED`, multipart upload ID & SHA-256 verification state).
- **`app.object_keys` (`ObjectKeyRegistry`):** Transaction-serialized `(bucket, object_key)` registry enforcing reference counting (`active_ref_count >= 0`), `writer_sealed` & `capability_usable_until` staging protection, and `ACTIVE -> DELETING -> DELETED` lifecycle via `BEFORE`/`AFTER` statement triggers on `upload_sessions`, `property_media`, and `property_documents`.
- **`app.object_versions` (`ObjectVersionRegistry`):** Durable provider object version registry tracking `(bucket, object_key, version_id)`, `is_delete_marker`, `ObjectVersionPurgeStatus` (`RETAINED`, `DELETING`, `DELETED`), `desired_hold_mode`, `actual_provider_mode` (`NONE`, `ON`, `OFF`, `UNVERIFIED_LOCK`), `sync_status` (`IDLE`, `SYNCING`, `SYNCED`, `FAILED`, `UNKNOWN_OUTCOME`), `hold_generation`, `has_ambiguous_prior_off`, and sync lease recovery.
- **`app.legal_holds` (`LegalHoldRecord`) & `app.legal_hold_coverages` (`LegalHoldCoverage`):** Multi-hold (`PROPERTY` and `DOCUMENT`) protection supporting overlapping holds (`ACTIVE`, `RELEASE_PENDING`, `RELEASE_FAILED`, `RELEASED`, `RELEASE_CANCELLED`), fail-closed idempotent release state machine, and coverage-level sync serialization.
- **`app.object_deletion_jobs` (`ObjectDeletionJob`) & `app.deletion_circuit_breaker` (`DeletionCircuitBreaker`):** Queued key/version purge queue (`ORPHAN_STAGING`, `PROMOTION_STAGING_RETIRED`, `MEDIA_PURGE`, `DOCUMENT_PURGE`, `RECONCILIATION_ORPHAN`) with partial unique index `uq_object_deletion_jobs_active_key`, retry leases, and circuit-breaker kill switch (`id = 1`).
- **Model Extensions:** `Property.legalHold`, `PropertyMedia` scan/processing lease/thumbnail/versioning fields (`scanStatus`, `processingToken`, `processingLeaseExpiresAt`, `pendingCleanBucket`, `pendingCleanObjectKey`, `cleanBucket`, `cleanObjectKey`, `cleanObjectVersionId`, `thumbBucket`, `thumbObjectKey`, `thumbObjectVersionId`), and `PropertyDocument` confidential evidence/sanitized delivery fields (`storageVersionId`, `cdrApplied`, `derivedSanitizedBucket`, `derivedSanitizedObjectKey`, `derivedSanitizedVersionId`, `purgedAt`, `purgedByUserId`, `purgeReason`, `archiveReason`).
- **Added Security Events & Permissions:** Added `SecurityEventType` values (`MALWARE_UPLOAD_DETECTED`, `MEDIA_PROCESSING_FAILED`, `DOCUMENT_DOWNLOAD_AUTHORIZED`, `DOCUMENT_RAW_EVIDENCE_ACCESSED`, `LEGAL_HOLD_APPLIED`, `LEGAL_HOLD_RELEASED`, `LEGAL_HOLD_DRIFT_DETECTED`, `OBJECT_DELETION_CIRCUIT_TRIPPED`) and seeded RBAC permissions `property:legal_hold:manage` and `property:document:read_raw_evidence` for `ADMIN` and `SUPER_ADMIN`.

### 6.2 Canonical Lock Order & PostgreSQL Least-Privilege Role Separation

All transactional paths and exclusive reconciliation strictly respect:

`1A properties -> 2 legal_holds/legal_hold_coverages -> 3 upload_sessions -> 4 property_media -> 5 property_documents -> 6A object_keys -> 6B object_versions -> 7A deletion_circuit_breaker -> 7B object_deletion_jobs -> 8 audit/security/outbox`

- **`rrjp_migrator`:** Owns schema `app`, its tables, sequences, enum types, functions, and `public._prisma_migrations` (`MIGRATOR_DATABASE_URL`, enforced in `infrastructure/database/scripts/apply-runtime-privileges.sql`).
- **`rrjp_runtime`:** Application runtime role (`RUNTIME_DATABASE_URL` / `DATABASE_URL`). Direct `INSERT/UPDATE/DELETE` on `app.object_keys` & `app.object_versions` and `UPDATE/DELETE` on `app.audit_logs`, `app.security_events`, & `app.property_status_history` are revoked. Registry writes, row locking (`stage34_lock_object_key*`, `stage34_lock_object_versions*`), table locking (`stage34_lock_registry_tables_exclusive`), hold intent recomputation, sync claim/completion, and deletion finalization run exclusively via `SECURITY DEFINER` PostgreSQL functions with pinned `SET search_path = app, pg_catalog`.

### 6.3 Local Infrastructure (`MinIO` + `ClamAV`) & Key Operational Boundaries

- **Pinned Containers (`docker-compose.yml`, `infrastructure/minio/Dockerfile.*`):**
  - PostgreSQL + PostGIS: `postgis/postgis:17-3.7@sha256:09c7e577b69120e6895815344fde4ab2dbf985e499175354c36806dd36a26d28`
  - MinIO (`rrjp-minio:RELEASE.2026-12-14T00-10-59Z`): `cgr.dev/chainguard/minio@sha256:d55f7d1f66811a6c43e045dcbda56809e1d7517af3e873db801970799a4a30b1` on `alpine:3.21@sha256:bc21487101ae47172509130ee1092cc273a831968d64b617776d1f69c81e42ab`
  - MinIO Client init (`rrjp-minio-init:pin-20261214`): `cgr.dev/chainguard/minio-client@sha256:42e12600bb3c827e81f6d65edd19d1f627f781963c614061b8b00d4453b02a86` on `alpine:3.21@sha256:bc21487101ae47172509130ee1092cc273a831968d64b617776d1f69c81e42ab`
  - ClamAV: `clamav/clamav:1.4@sha256:e52e6f2993b54546561fc1f574e5ceba98c05f1b09fc74471f54297cabb3f89b`
- **Fail-Closed Bucket Initialization & Staging Authority (`infrastructure/minio/init-minio.sh`):** Idempotently provisions private `rrjp-staging`, `rrjp-media-vault`, and `--with-lock` Object-Lock-enabled `rrjp-docs-evidence` + 5 least-privilege IAM accounts, verifying `"Versioning":{"status":"Enabled"`, `"Policy":{"type":"none"`, and `"ObjectLock":{"enabled":"Enabled"` via `mc stat --json` without ignoring errors. Staging lifecycle uses explicit **`APPLICATION_AUTHORITATIVE_UPLOAD_REAPER`** (omitting unsafe bucket ILM auto-expiry rules so `UploadSession` capability TTLs, multipart cleanup, `object_keys` reference counts, legal holds, and durable `ObjectDeletionJob` records remain authoritative).
- **Async Upload Completion, Bounded CDR & Access Controls:** `POST .../uploads/:sessionId/complete` performs fast validation, `HeadObject`, and short-TX `PROCESSING_PROMOTION` queueing returning **`202 Accepted`**, separating HTTP acceptance from bounded in-process workers (`MEDIA_DOC_PROCESSING_CONCURRENCY`, `PDF_CDR_CONCURRENCY`, `MEDIA_PROCESSING_TIMEOUT_MS`, `PDF_CDR_TIMEOUT_MS`, `PDF_CDR_MAX_PAGE_RENDER_MS`, `PDF_CDR_MAX_TOTAL_RENDER_PIXELS`, `UPLOAD_PROMOTION_LEASE_MS`, `UPLOAD_PROMOTION_MAX_ATTEMPTS`). Images run `sharp` EXIF/GPS stripping (`sharp.concurrency(1)`, 40 MP bound); PDFs run `ClamAV` + `pdfjs-dist` / `@napi-rs/canvas` / `pdf-lib` rasterization CDR. `CITIZENSHIP_ID` and raw evidence (`property:document:read_raw_evidence`) enforce strict admin RBAC + `AuditLog` tracking; public media requires `PUBLISHED` + `APPROVED` moderation + presigned URLs.
- **Explicit Production & Worker Isolation Limitations:** Bounded in-process workers enforce semaphores, leases, memory budgets, and timeouts within the NestJS process and **do not provide OS/process isolation** — isolated external container worker pools (plus production S3 Object Lock, production KMS, and formal legal retention-policy sign-off) remain deferred to **Phase 4**; production `rishi_property` remains unmigrated at Phase 2.

---

## 7. Phase 3 Stage 3.5 & Stage 3.7 Additions — Public Marketplace Indexes & Deal Transaction Tables

Applied locally to `rishi_property_mig_test` via `20261221140000_stage35_public_marketplace_indexes` and `20261221160000_stage37_deals_offers_bookings_commissions` (strictly additive in schema `app`; production `rishi_property` remains unmigrated).

### 7.1 Stage 3.5 Public Marketplace Partial Indexes (`20261221140000_stage35_public_marketplace_indexes`)

- `idx_properties_public_active_newest`, `idx_properties_public_active_land_area`, `idx_properties_public_active_price_unit` on `app.properties` aligned to `deleted_at IS NULL AND publication_status = 'PUBLISHED' AND transaction_status IN ('AVAILABLE', 'IN_NEGOTIATION', 'UNDER_OFFER')`.
- `idx_properties_public_sold_showcase_month_sold_at` on `app.properties` aligned to `deleted_at IS NULL AND publication_status = 'PUBLISHED' AND transaction_status = 'SOLD' AND purpose = 'SALE' AND allow_public_sold_showcase = true`.
- `idx_property_media_public_approved_cover` on `app.property_media` for batched cover/gallery reads.

### 7.2 Stage 3.7 Deal, Offer, Booking, Site Visit, Due Diligence, Transfer & Commission Models (`20261221160000_stage37_deals_offers_bookings_commissions`)

- **New Enums (8):** `DealCaseStatus`, `OfferStatus`, `BookingStatus`, `SiteVisitStatus`, `DueDiligenceItemStatus`, `OwnershipTransferStage`, `CommissionRuleType`, `CommissionStatus`.
- **New Tables (8):**
  - `app.deal_cases` (`DealCase`) with partial unique index `uq_deal_cases_active_per_property` (`WHERE status IN ('BOOKED', 'DUE_DILIGENCE', 'CLOSING_PENDING')`).
  - `app.property_offers` (`PropertyOffer`) with `chk_property_offers_amount_positive` and partial unique index `uq_property_offers_accepted_per_deal` (`WHERE status = 'ACCEPTED'`).
  - `app.offer_negotiation_logs` (`OfferNegotiationLog`) protected by append-only trigger `trg_offer_negotiation_logs_append_only` (`BEFORE UPDATE OR DELETE`), and `UPDATE`/`DELETE` revoked from `rrjp_runtime` in `infrastructure/database/scripts/apply-runtime-privileges.sql`.
  - `app.property_bookings` (`PropertyBooking`) with `chk_property_bookings_amounts` and partial unique index `uq_property_bookings_active_per_property` (`WHERE status IN ('PENDING_PAYMENT', 'PAYMENT_CLAIMED', 'PARTIALLY_VERIFIED', 'CONFIRMED')`).
  - `app.site_visits` (`SiteVisit`, default timezone `Asia/Kathmandu`).
  - `app.due_diligence_items` (`DueDiligenceItem`, unique `(deal_case_id, item_code)`).
  - `app.ownership_transfer_coordinations` (`OwnershipTransferCoordination`, unique `deal_case_id`).
  - `app.commission_records` (`CommissionRecord`) with `chk_commission_records_amounts` (`settled_amount_npr <= calculated_amount_npr`).
