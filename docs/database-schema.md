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
