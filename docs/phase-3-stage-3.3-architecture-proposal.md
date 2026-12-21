# Phase 3 — Stage 3.3 Architecture & Implementation Specification
## Property Submission, Administrative Review & Listing Lifecycle

- **Project:** Rishi Ram Janta Property (RRJP)
- **Repository:** `RISHIRAMJANTAPROPERTY`
- **Branch / Baseline Commit:** `main` @ `a5e8c99a61233b69097519cc74da6146b13dfda9` (Stage 3.1) + uncommitted, verified Stage 3.2.1–3.2.4 implementation & E2E harness fix
- **Mode:** Planning & Architecture Documentation Only
- **Implementation Authorization:** **NOT GRANTED** (Stage 3.3.1+ pending explicit user approval; Stage 3.4, 3.5, 3.6 and Phase 4 remain deferred; production database `rishi_property` migration remains **NOT AUTHORIZED**)

---

## 1. Repository Baseline and Verified Current Implementation

### 1.1 Git Working Tree State at Audit
- **Branch:** `main`
- **`HEAD`:** `a5e8c99a61233b69097519cc74da6146b13dfda9`
- **Tracked Modifications:**
  - `apps/api/package.json`, `apps/api/package-lock.json` (`decimal.js`)
  - `apps/api/prisma/schema.prisma` (Stage 3.2.1.1 `LandParcel` decimal adjustments)
  - `apps/api/src/app.module.ts` (`PropertiesModule` registered)
  - `apps/api/src/modules/authorization/authorization.service.ts` (`getBranchScopedAssignments`, `hasBranchScopedPermission`)
  - `apps/api/test/app.e2e-spec.ts` (strict `rishi_property_mig_test` E2E database guard)
  - `docs/phase-3-property-architecture.md`
- **Untracked Additions:**
  - `apps/api/prisma/migrations/20261220123500_fractional_land_parcel_units/`
  - `apps/api/src/modules/authorization/authorization.service.spec.ts`
  - `apps/api/src/modules/properties/`
  - `apps/api/test/properties-crud.e2e-spec.ts`
  - `docs/nepal-admin-catalog.md`

### 1.2 Verified Implemented Capabilities (Stage 3.1 & Stage 3.2.1–3.2.4)
- **Measurement & Catalog Engine (3.2.1 / 3.2.1.1 / 3.2.2):** `LandMeasurementService` (`decimal.js` precision 28, `ROUND_HALF_UP`), fractional `aana`/`paisa`/`kattha`/`daam`/`dhur`, area aggregation, price-unit compatibility validation, and verified `NepalAdminCatalogService`.
- **GIS & Privacy Foundation (3.2.3):** `PropertyLocationService` (`PROPERTY_ADDRESS_LOCATION_SELECT`) validates administrative locations and Nepal WGS84 bounds (`26.0..30.6` lat, `80.0..88.3` lng), syncs SRID 4326 PostGIS `exact_location`, keeps `publicPrecision = NONE`, `publicLatitude/Longitude/Location/RadiusMeters = NULL`, and `hideExactPinPublicly = true`. Exact GPS remains hidden even internally until both valid owner consent and independent `ADMIN`/`SUPER_ADMIN` (`property:location:disclose_exact`) approval exist.
- **Draft CRUD, Concurrency & Soft Delete (3.2.4):**
  - `PropertiesController` (`/api/v1/properties/*`) & `AdminPropertiesController` (`/api/v1/admin/properties/*`) wired in `PropertiesModule`.
  - `PropertiesService` & `PropertyAccessPolicy` implement `CUSTOMER`-only self-service drafts (resolving unique active HQ branch), internal branch-scoped assisted drafts (`property:create:on_behalf`), cross-owner/deleted `404` masking, parent-first `Property FOR UPDATE` locking + deterministic child locks, `expectedVersion` (`409 Conflict`), `+1` version per mutation, transactional `PropertyStatusHistory` & `AuditLog`, role-differentiated soft delete (`STAFF`: `DRAFT` only; `ADMIN`/`SUPER_ADMIN`: `DRAFT`, `REJECTED`, `WITHDRAWN:OFF_MARKET`, `EXPIRED:OFF_MARKET`), and admin restoration (`property:restore`).
- **Gaps Identified in Existing Code:**
  1. `PropertyAccessPolicy.assertEditablePreSubmissionState()` currently limits edits to `DRAFT` and `REJECTED` and does not yet implement material-edit reapproval reversion from `APPROVED`, `PUBLISHED`, or `PAUSED` (`AVAILABLE`).
  2. `PropertyLocationService.upsertLocationInTransaction()` currently checks `BLOCKED_LOCATION_EDIT_TRANSACTION_STATUSES` (`IN_NEGOTIATION`, `UNDER_OFFER`, `SOLD`, `LEASED`) only; it does **not** reject `SUBMITTED`, `UNDER_REVIEW`, `WITHDRAWN`, or `EXPIRED`, nor does it execute material-edit reversion (`-> DRAFT / NONE`) when editing locations on `APPROVED`/`PUBLISHED`/`PAUSED (AVAILABLE)` listings. Both gaps must be closed in Stage 3.3.
  3. `PropertyReview` currently stores `internalNotes`, `decisionReason`, and `closedReason`, with no dedicated owner-facing message field in `schema.prisma` (addressed in Sections 7 & 9).
  4. Scheduler environment keys (`LISTING_EXPIRY_SWEEP_INTERVAL_MS`, `LISTING_EXPIRY_SCHEDULER_ENABLED`) are not yet registered in `apps/api/src/config/configuration.ts` or `env.validation.ts`.

---

## 2. Existing Schema and Constraint Inventory (Confirmed Existing Behavior)

All tables live in PostgreSQL schema `"app"` (`public` holds `postgis`, `pgcrypto`, `spatial_ref_sys`, and `_prisma_migrations`). All Phase 3 foreign keys enforce `ON DELETE RESTRICT ON UPDATE CASCADE`.

### 2.1 Relevant Enums Already in `schema.prisma`
- **`PublicationStatus` (9):** `DRAFT`, `SUBMITTED`, `UNDER_REVIEW`, `APPROVED`, `REJECTED`, `PUBLISHED`, `PAUSED`, `WITHDRAWN`, `EXPIRED` _(Note: `CORRECTION_REQUESTED` does NOT exist as a `PublicationStatus`; it is represented by `ReviewDecision.CHANGES_REQUESTED` returning `Property` to `DRAFT`)_.
- **`TransactionStatus` (7):** `NONE`, `AVAILABLE`, `IN_NEGOTIATION`, `UNDER_OFFER`, `SOLD`, `LEASED`, `OFF_MARKET`.
- **`ReviewDecision` (3):** `APPROVED`, `REJECTED`, `CHANGES_REQUESTED`.
- **`StatusHistoryActorType` (2):** `USER`, `SYSTEM`.
- **`PropertyDocumentType` (8):** `LALPURJA`, `OWNERSHIP_DEED`, `CITIZENSHIP_ID`, `TAX_RECEIPT`, `BLUEPRINT_TRACE`, `AUTHORIZATION_LETTER`, `COMPANY_REG`, `OTHER`.
- **`DocumentVerificationStatus` (4):** `PENDING`, `VERIFIED`, `REJECTED`, `EXPIRED`.
- **`PropertyMediaType` (2):** `IMAGE`, `FLOOR_PLAN`; **`MediaProcessingStatus` (3):** `PENDING`, `PROCESSED`, `FAILED`; **`MediaModerationStatus` (3):** `PENDING`, `APPROVED`, `REJECTED`.
- **`OutboxEventStatus` (5):** `PENDING`, `PROCESSING`, `DELIVERED`, `CANCELLED`, `FAILED`; **`PropertyOutboxEventType` (3):** `LISTING_EXPIRY_REMINDER_14D`, `LISTING_EXPIRY_REMINDER_7D`, `LISTING_EXPIRED`.

### 2.2 Active PostgreSQL `CHECK` Constraints & Triggers
- **`app.properties`:**
  - `chk_properties_status_matrix`:
    - `DRAFT | SUBMITTED | UNDER_REVIEW | REJECTED` $\iff$ `transaction_status = 'NONE'`
    - `APPROVED` $\iff$ `transaction_status = 'AVAILABLE'`
    - `PUBLISHED` $\iff$ `transaction_status IN ('AVAILABLE', 'IN_NEGOTIATION', 'UNDER_OFFER', 'SOLD')` _(Note: `PUBLISHED + LEASED` is DB-forbidden)_
    - `PAUSED` $\iff$ `transaction_status IN ('AVAILABLE', 'IN_NEGOTIATION', 'UNDER_OFFER')`
    - `WITHDRAWN` $\iff$ `transaction_status IN ('OFF_MARKET', 'SOLD', 'LEASED')`
    - `EXPIRED` $\iff$ `transaction_status = 'OFF_MARKET'`
  - `chk_properties_published_requirements`: `PUBLISHED` requires `expiry_cycle_seq >= 1`, non-null `published_at` & `published_by_user_id`, and (`transaction_status = 'SOLD'` OR `expires_at IS NOT NULL`).
  - `chk_properties_approved_fields_required` / `chk_properties_pre_approval_no_review`: `APPROVED`/`PUBLISHED`/`PAUSED` require `approved_at`, `approved_by_user_id`, `approved_review_id`; `DRAFT`/`SUBMITTED`/`UNDER_REVIEW`/`REJECTED` require `approved_review_id IS NULL`.
  - `chk_properties_sold_leased_timestamps`, `chk_properties_sale_not_leased`, `chk_properties_rent_lease_not_sold`: Enforce purpose compatibility, `sold_at` + `public_sold_month` (`YYYY-MM`), and `leased_at`.
  - `chk_properties_featured_eligibility`, `chk_properties_soft_delete_tri_field`, `chk_properties_soft_delete_state_rules`, `chk_properties_version_positive`, `chk_properties_expiry_cycle_non_negative`.
  - **Triggers:** `trg_properties_validate_approved_review` (`BEFORE INSERT OR UPDATE OF approved_review_id, publication_status` requires matching `property_id`, `decision = 'APPROVED'`, and `cycle_number = MAX(cycle_number)`), deferred address contract (`trg_properties_require_address_on_submitted`), deferred exact-location consent contract (`trg_properties_consent_integrity`).
- **`app.property_reviews`:**
  - Indexes: `UNIQUE(property_id, id)`, `UNIQUE(property_id, cycle_number)`, `UNIQUE(previous_review_id)`, `INDEX(assigned_reviewer_user_id, decision, closed_at)`.
  - `chk_property_reviews_cycle_positive`, `chk_property_reviews_decision_closure_mutex` (`decision`/`decided_at`/`decided_by_user_id` all null or all non-null; `closed_at`/`closed_reason` paired; mutex `NOT (decision IS NOT NULL AND closed_at IS NOT NULL)`), `chk_property_reviews_reason_required` (non-`APPROVED` decisions require trimmed non-empty `decision_reason`).
  - **Trigger:** `trg_property_reviews_immutable_decision` (`BEFORE UPDATE OR DELETE`) rejects `DELETE`, rejects any `UPDATE` once `decision IS NOT NULL OR closed_at IS NOT NULL`, locks `id`, `property_id`, `cycle_number`, `previous_review_id` while open, and rejects simultaneous `decision` + `closed_at`.
- **`app.property_status_history`:**
  - `chk_property_status_history_actor_attribution` (`USER` $\implies$ non-null `changed_by_user_id` & null `system_actor_code`; `SYSTEM` $\implies$ null `changed_by_user_id` & non-empty `system_actor_code`).
  - **Trigger:** `trg_property_status_history_append_only` (`BEFORE UPDATE OR DELETE` calling `app.prevent_audit_mutation()`).
- **`app.notification_outbox`:**
  - `UNIQUE(idempotency_key)`, `chk_notification_outbox_5_state_invariant`, `chk_notification_outbox_cycle_positive`, `chk_notification_outbox_attempt_count_non_negative`.

### 2.3 Seeded `PropertyType` Measurement Catalog (`apps/api/prisma/seed.ts`)
- **Land-only (`requiresLandMeasurement: true, requiresBuiltUpMeasurement: false`):** `RESIDENTIAL_LAND`, `AGRICULTURAL_LAND`, `COMMERCIAL_PLOT`.
- **Hybrid (`requiresLandMeasurement: true, requiresBuiltUpMeasurement: true`):** `BUNGALOW_HOUSE`, `SEMI_DETACHED_HOUSE`, `COMMERCIAL_BUILDING`, `MIXED_USE_BUILDING`.
- **Unit-only (`requiresLandMeasurement: false, requiresBuiltUpMeasurement: true`):** `STUDIO_APARTMENT`, `RESIDENTIAL_FLAT`, `COMMERCIAL_OFFICE_SPACE`.
- **Flexible (`requiresLandMeasurement: false, requiresBuiltUpMeasurement: false`):** `OTHER_PROPERTY` (allows optional parcel or built-up measurement without requiring either; still requires positive asking price & valid price unit).

### 2.4 Seeded Roles & Permissions (`apps/api/prisma/seed.ts`)
All 24 Phase 3 permission codes are already seeded and assigned:
- **`BROKER`:** `branches:read`, `property:create:on_behalf`, `property:submit:on_behalf`, `property:read:internal`, `property:document:read`, `property:document:download`, `inquiry:read:internal`.
- **`STAFF`:** `users:read`, `branches:read`, all 15 `PHASE3_STAFF_PERMISSIONS` (`property:create:on_behalf`, `property:submit:on_behalf`, `property:read:internal`, `property:delete`, `property:review:start`, `property:review:assign`, `property:review:notes`, `property:review:request_changes`, `property:media:moderate`, `property:document:read`, `property:document:download`, `property:document:verify`, `property:assign_broker`, `inquiry:read:internal`, `inquiry:manage`).
- **`ADMIN`:** Phase 2 admin perms + all 15 `PHASE3_STAFF_PERMISSIONS` + all 9 `PHASE3_ADMIN_PERMISSIONS` (`property:approve`, `property:reject`, `property:publish`, `property:feature`, `property:withdraw:any`, `property:restore`, `property:transaction:manage`, `property:transaction:close`, `property:location:disclose_exact`).
- **`SUPER_ADMIN`:** All seeded permissions; explicit `branchId = null` grants global scope (while still checking target `branch.isActive === true`).

---

## 3. Approved Architectural Decisions

1. **D3.3-1 — Self-Service vs Assisted Submission:**
   - **Customer Self-Submission:** Must be the active, non-deleted owner (`CUSTOMER`, `status === ACTIVE`, `deletedAt === null`), must have **`phoneVerifiedAt !== null`**, and must accept the required accuracy declaration (`confirmAccuracyDeclaration: true`).
   - **Assisted Submission (`BROKER` / `STAFF` / `ADMIN` / `SUPER_ADMIN`):** Requires `property:submit:on_behalf` on the same active branch assignment, active target branch verification, active non-deleted customer owner (`phoneVerifiedAt` **not mandatory** for assisted submission), a **`VERIFIED` `AUTHORIZATION_LETTER`** (verified by a separate authorized user, not rejected/archived/expired), and recorded internal actor + authorization declaration in `AuditLog` & `PropertyStatusHistory`.
2. **D3.3-2 — `WITHDRAWN` Property Reopening:**
   - Permit `WITHDRAWN + OFF_MARKET -> DRAFT + NONE` (as well as `EXPIRED + OFF_MARKET -> DRAFT + NONE` and `REJECTED + NONE -> DRAFT + NONE`) for active owners or authorized internal actors (`property:create:on_behalf` on active branch).
   - Strictly barred for soft-deleted properties, `SOLD`, `LEASED`, or active deals (`IN_NEGOTIATION`, `UNDER_OFFER`). Requires `expectedVersion`, clears approval/publication/expiry/reminder/featured metadata, preserves `expiryCycleSeq`, writes `PropertyStatusHistory` + `AuditLog`, and increments `version` by `+1`.
3. **D3.3-3 — Deal Closure Policy:**
   - Direct transitions `AVAILABLE -> SOLD` and `AVAILABLE -> LEASED` are **strictly prohibited**.
   - Deal closure (`SOLD` / `LEASED`) must originate strictly from `IN_NEGOTIATION` or `UNDER_OFFER` (`PUBLISHED` or `PAUSED`), enforce purpose compatibility (`SALE` $\implies$ `SOLD`; `RENT`/`LEASE` $\implies$ `LEASED`), record `soldAt`+`publicSoldMonth` (`Asia/Kathmandu`) or `leasedAt`, require `property:transaction:close` + branch scope + `expectedVersion`, clear featured flags, and write immutable history/audit records. No new deal model is invented in Stage 3.3 (broker/inquiry deal coordination remains Stage 3.6).
4. **D3.3-5 — Single Open Review Partial Unique Index:**
   - Approve additive partial unique index `uq_property_reviews_single_open` on `app.property_reviews(property_id) WHERE decision IS NULL AND closed_at IS NULL`.
   - Live check against `rishi_property_mig_test` verified `0` existing reviews (`total=0, open=0, duplicates=0`). Production `rishi_property` holds only Phase 2 migrations and no `app.property_reviews` table. Any future migration check must inspect duplicates read-only first and never silently delete/rewrite historical reviews; rehearse exclusively on `rishi_property_mig_test`.
5. **Prior Confirmed Phase 3 Decisions Preserved:** Review approval (`APPROVED`) and public publication (`PUBLISHED`) are separate actions; `PropertyReview` rows with a decision or `closedAt` are immutable; publication expiry defaults to **90d (`SALE`), 60d (`RENT`), 90d (`LEASE`)** with **14d & 7d** reminders; exact GPS stays strictly internal-only (`publicPrecision = NONE`, `hideExactPinPublicly = true`).

---

## 4. Detailed Lifecycle State-Transition Matrix

All mutations run inside `prisma.$transaction`, lock **`Property FOR UPDATE` first**, validate `expectedVersion`, increment `version` by `+1` (except the system expiry job's `+1` without client `expectedVersion`), and atomically insert `PropertyStatusHistory` + `AuditLog`.

| # | From (`Pub / Tx`) | To (`Pub / Tx`) | Actor | Authz / Eligibility | Branch Scope | Key Validation & Effects | Reason / Message | Audit & History (`actorType` / `reasonCode`) | Reversible? |
|---|---|---|---|---|---|---|---|---|---|
| 1 | `DRAFT / NONE` | `SUBMITTED / NONE` | Owner (`CUSTOMER`) | `phoneVerifiedAt != null`, `ACTIVE`, declaration=`true` | Active HQ branch (no internal perm) | Submission gate (Sec. 5); sets `submittedAt`, `submittedByUserId` | Optional `submissionNote` | `USER` / `PROPERTY_SUBMITTED` | Withdraw / Changes Req. |
| 2 | `DRAFT / NONE` | `SUBMITTED / NONE` | `BROKER`/`STAFF`/`ADMIN`/`SUPER_ADMIN` | `property:submit:on_behalf`, owner `ACTIVE`, auth declaration=`true` | Same assignment + active branch | Submission gate + `VERIFIED` `AUTHORIZATION_LETTER`; sets `submittedAt`, `submittedByUserId` | Required assisted context | `USER` / `PROPERTY_SUBMITTED_ON_BEHALF` | Withdraw / Changes Req. |
| 3 | `SUBMITTED / NONE` | `UNDER_REVIEW / NONE` | `STAFF`/`ADMIN`/`SUPER_ADMIN` | `property:review:start`, `actor != ownerUserId` | Same assignment + active branch | Locks `Property` first; `nextCycle = max + 1`; links `previousReviewId`; inserts open `PropertyReview` | Optional start note | `USER` / `REVIEW_STARTED` | Advances review |
| 4 | `UNDER_REVIEW / NONE` | `DRAFT / NONE` | `STAFF`/`ADMIN`/`SUPER_ADMIN` | `property:review:request_changes`, `actor != owner` | Same assignment + active branch | Closes open review (`decision = CHANGES_REQUESTED`, `decidedAt`, `decidedByUserId`); resets `NONE` | **Mandatory** `ownerMessage` & `decisionReason` | `USER` / `REVIEW_CHANGES_REQUESTED` | Owner edits & resubmits |
| 5 | `UNDER_REVIEW / NONE` | `REJECTED / NONE` | `ADMIN`/`SUPER_ADMIN` | `property:reject`, `actor != owner` | Same assignment + active branch | Closes open review (`decision = REJECTED`, `decidedAt`, `decidedByUserId`) | **Mandatory** `ownerMessage` & `decisionReason` | `USER` / `REVIEW_REJECTED` | Reopen `-> DRAFT` |
| 6 | `UNDER_REVIEW / NONE` | `APPROVED / AVAILABLE` | `ADMIN`/`SUPER_ADMIN` | `property:approve` + strict COI checks (Sec. 6) | Same assignment + active branch | Approval gate (`APPROVED` `IMAGE` media + `VERIFIED` primary ownership doc + valid address/area); closes `APPROVED`; sets `approvedReviewId`, `approvedAt`, `approvedByUserId` | Optional `ownerMessage` / `internalNotes` | `USER` / `REVIEW_APPROVED` | Material edit / Withdraw |
| 7 | `APPROVED / AVAILABLE` | `PUBLISHED / AVAILABLE` | `ADMIN`/`SUPER_ADMIN` | `property:publish` | Same assignment + active branch | Valid `approvedReviewId`; `>=1 APPROVED IMAGE` media; sets `publishedAt`, `publishedByUserId`, `expiresAt` (`90d`/`60d`), **`expiryCycleSeq + 1`**, clears reminder timestamps | Optional note | `USER` / `PROPERTY_PUBLISHED` | Pause / Withdraw / Material Edit |
| 8 | `PUBLISHED / AVAILABLE` | `PAUSED / AVAILABLE` | Owner OR `ADMIN`/`SUPER_ADMIN` | Owner OR `property:withdraw:any` | Active branch (if internal) | Active, non-deleted, `AVAILABLE`; clears `isFeatured` | Reason required (internal) / optional (owner) | `USER` / `LISTING_PAUSED` | `ADMIN` Unpause / Withdraw |
| 9 | `PUBLISHED / (IN_NEGOTIATION \| UNDER_OFFER)` | `PAUSED / (same)` | `ADMIN`/`SUPER_ADMIN` | `property:withdraw:any` | Same assignment + active branch | Protects active deal while hiding public view; clears `isFeatured`; `PENDING` outbox already cancelled on deal entry | **Mandatory** `reason` | `USER` / `LISTING_PAUSED` | `ADMIN` Unpause / Close Deal |
| 10 | `PAUSED / (AVAILABLE \| IN_NEGOTIATION \| UNDER_OFFER)` | `PUBLISHED / (same)` | `ADMIN`/`SUPER_ADMIN` | `property:publish` | Same assignment + active branch | Valid `approvedReviewId`; if `AVAILABLE`, requires `expiresAt > now()` (`409` if expired); **no** `expiryCycleSeq` bump | Optional note | `USER` / `LISTING_UNPAUSED` | Pause / Withdraw |
| 11 | `SUBMITTED \| UNDER_REVIEW \| APPROVED \| PUBLISHED \| PAUSED` (`NONE \| AVAILABLE`) | `WITHDRAWN / OFF_MARKET` | Owner OR `ADMIN`/`SUPER_ADMIN` | Owner OR `property:withdraw:any` (blocked if deal active/`SOLD`/`LEASED`) | Active branch (if internal) | If `UNDER_REVIEW`, closes open review (`closedAt`, `closedReason`, `decision=NULL`); clears `isFeatured`; cancels `PENDING` outbox rows | **Mandatory** `reason` | `USER` / `OWNER_WITHDRAWN` or `ADMIN_WITHDRAWN` | Via Reopen (`D3.3-2`) |
| 12 | `EXPIRED \| WITHDRAWN` (`OFF_MARKET`) OR `REJECTED` (`NONE`) | `DRAFT / NONE` | Owner OR `BROKER`/`STAFF`/`ADMIN`/`SUPER_ADMIN` | Owner OR `property:create:on_behalf`; `deletedAt = null`; not `SOLD`/`LEASED` | Same assignment + active branch (internal) | Clears `submitted*`, `approved*`, `published*`, `expiresAt`, reminder timestamps, `isFeatured*`; preserves `expiryCycleSeq` | Optional note | `USER` / `PROPERTY_REOPENED` | Resubmit + new cycle |
| 13 | `APPROVED \| PUBLISHED \| PAUSED` (`AVAILABLE`) | `DRAFT / NONE` | Owner OR Assisted Internal | Owner OR `property:create:on_behalf` (triggered by material edit) | Active branch (internal) | Clears `approved*`, `published*`, `expiresAt`, reminder timestamps, `isFeatured*`; cancels `PENDING` outbox; **preserves `expiryCycleSeq`** | System reason (`MATERIAL_EDIT_REAPPROVAL_REQUIRED`) | `USER` / `MATERIAL_EDIT_REAPPROVAL_REQUIRED` | Resubmit |
| 14 | `PUBLISHED \| PAUSED` (`AVAILABLE` & `expiresAt <= now`) | `EXPIRED / OFF_MARKET` | Scheduler (`LISTING_EXPIRY_JOB`) | System job only | N/A | Clears `isFeatured*`; cancels `PENDING` `14D`/`7D` outbox; inserts `PENDING` `LISTING_EXPIRED` outbox row | `systemActorCode = 'LISTING_EXPIRY_JOB'` | `SYSTEM` / `LISTING_EXPIRED` | Reopen `-> DRAFT` |
| 15 | `(PUBLISHED \| PAUSED) / AVAILABLE` | `(same Pub) / (IN_NEGOTIATION \| UNDER_OFFER)` | `ADMIN`/`SUPER_ADMIN` | `property:transaction:manage` | Same assignment + active branch | Cancels `PENDING` `14D`/`7D` outbox rows on `(propertyId, expiryCycleSeq)` | Optional/Recommended `reason` | `USER` / `TRANSACTION_STATUS_CHANGED` | `-> AVAILABLE` or Close |
| 16 | `(PUBLISHED \| PAUSED) / (IN_NEGOTIATION \| UNDER_OFFER)` | `(same Pub) / (other active deal state \| AVAILABLE)` | `ADMIN`/`SUPER_ADMIN` | `property:transaction:manage` | Same assignment + active branch | If cancelling to `AVAILABLE` and `expiresAt < now + 14d`, extends `expiresAt = now + 14d`, **`expiryCycleSeq + 1`**, clears reminder flags | **Mandatory** `reason` on cancellation | `USER` / `DEAL_CANCELLED_TO_AVAILABLE` or `TRANSACTION_STATUS_CHANGED` | Yes |
| 17 | `(PUBLISHED \| PAUSED) / (IN_NEGOTIATION \| UNDER_OFFER)` | `PUBLISHED / SOLD` (opt-in) or `WITHDRAWN / SOLD` (opt-out) | `ADMIN`/`SUPER_ADMIN` | `property:transaction:close`, `purpose === 'SALE'` | Same assignment + active branch | Requires active deal (never `AVAILABLE`); sets `soldAt`, `publicSoldMonth` (`Asia/Kathmandu`); clears `isFeatured*`; cancels remaining `PENDING` expiry outbox | **Mandatory** closure `reason` | `USER` / `DEAL_CLOSED_SOLD` | Terminal deal (opt-out toggle only) |
| 18 | `(PUBLISHED \| PAUSED) / (IN_NEGOTIATION \| UNDER_OFFER)` | `WITHDRAWN / LEASED` | `ADMIN`/`SUPER_ADMIN` | `property:transaction:close`, `purpose IN ('RENT', 'LEASE')` | Same assignment + active branch | Requires active deal (never `AVAILABLE`); sets `leasedAt`; clears `isFeatured*`; cancels `PENDING` outbox | **Mandatory** closure `reason` | `USER` / `DEAL_CLOSED_LEASED` | Terminal deal |
| 19 | `PUBLISHED / SOLD` | `WITHDRAWN / SOLD` | Owner OR `ADMIN`/`SUPER_ADMIN` | Owner OR `property:withdraw:any`, `SOLD` only | Active branch (internal) | Sets `allowPublicSoldShowcase = false`, clears `isFeatured*` | Optional `reason` | `USER` / `SOLD_SHOWCASE_OPT_OUT` | `ADMIN` `publish` (`WITHDRAWN/SOLD -> PUBLISHED/SOLD`) if opt-in |

---

## 5. Submission & Approval Completeness Policy

### 5.1 Pre-Submission Gate (`DRAFT -> SUBMITTED`)
Enforced in service code inside the parent-locked transaction (plus deferred DB trigger asserting 1 `PropertyAddress` at commit when `publication_status <> 'DRAFT'`):
1. **Valid Property Ownership & Account Status:** Owner user `userCategory === 'CUSTOMER'`, `status === 'ACTIVE'`, `deletedAt === null`; self-service actor requires `phoneVerifiedAt !== null` + `confirmAccuracyDeclaration === true`; assisted actor requires `property:submit:on_behalf` + `confirmAuthorizationDeclaration === true`.
2. **Valid `PropertyAddress`:** Exactly one row matching catalog hierarchy & Nepal bounds (exact GPS optional). *(DB deferred trigger enforces existence for all non-`DRAFT` rows).*
3. **`PropertyType`-Driven Measurements & Pricing:** Driven dynamically from active `PropertyType` flags (Section 2.3):
   - `requiresLandMeasurement === true` $\implies \ge 1$ `LandParcel` and `canonicalAreaSqMeters > 0`.
   - `requiresBuiltUpMeasurement === true` $\implies$ `builtUpAreaSqFeet > 0`.
   - `!requiresLandMeasurement && requiresBuiltUpMeasurement` $\implies 0$ `LandParcel`s.
   - `OTHER_PROPERTY` (`false`/`false`) $\implies$ positive `askingPriceNpr` + valid `priceUnit`; measurements optional unless price unit requires area (`chk_properties_zero_area_price_unit`).
4. **Media & Document Requirements (Reconciling Submission vs Approval):**
   - **Submission (`DRAFT -> SUBMITTED`):** Requires $\ge 1$ non-deleted `PropertyMedia` (`mediaType = 'IMAGE'`, `processingStatus = 'PROCESSED'`, `exifStripped = true`), and $\ge 1$ primary ownership `PropertyDocument` (`isArchived = false`, `verificationStatus !== 'REJECTED'`, `documentType IN ('LALPURJA', 'OWNERSHIP_DEED')` — `TAX_RECEIPT` never suffices alone). Assisted submission additionally requires $\ge 1$ `AUTHORIZATION_LETTER` with `verificationStatus = 'VERIFIED'`, `isArchived = false`, and `verifiedByUserId !== uploadedByUserId && verifiedByUserId !== createdByUserId`.
   - **Approval & Publication (`UNDER_REVIEW -> APPROVED` and `APPROVED -> PUBLISHED`):** Additionally require $\ge 1$ non-deleted `PropertyMedia` (`IMAGE`, `PROCESSED`, `exifStripped = true`, **`moderationStatus = 'APPROVED'`**, `cleanBucket IS NOT NULL`, `cleanObjectKey IS NOT NULL`) **and** $\ge 1$ primary ownership `PropertyDocument` (`LALPURJA` or `OWNERSHIP_DEED`) with **`verificationStatus = 'VERIFIED'`** and `isArchived = false` (`PENDING`, `REJECTED`, or `EXPIRED` documents fail closed).
   - *(Note on Design Alignment: Staff hold `property:media:moderate` and `property:document:verify` precisely to verify documents and approve media during `UNDER_REVIEW` prior to `ADMIN` approval; see Section 15 for confirming whether `DRAFT -> SUBMITTED` ever requires pre-verified docs.)*

### 5.2 Service vs Database Constraint Boundary
- **DB-enforced:** `PropertyAddress` existence on non-`DRAFT`, pricing/purpose `CHECK`, `LandParcel` domain `CHECK`s, `clean_vault_invariant`, `verification_paired`, `PropertyReview` mutex/immutability, `approved_review_id` validity, status matrix.
- **Service-enforced:** Cross-row `PropertyType` parcel/built-up counts, `phoneVerifiedAt` check, `LALPURJA`/`OWNERSHIP_DEED` presence & `VERIFIED` checks, `AUTHORIZATION_LETTER` separation-of-duties check, `APPROVED` media presence check, COI checks, and `AVAILABLE -> SOLD/LEASED` prohibition.

---

## 6. Property Review Lifecycle & Conflict-of-Interest Policy

- **Queue & Ownership:** `GET /admin/properties/reviews/queue` queries `SUBMITTED` & `UNDER_REVIEW` (`deletedAt IS NULL`) scoped to active caller branches (`property:read:internal`).
- **Cycle Sequencing & Immutability:** `SUBMITTED -> UNDER_REVIEW` locks `Property FOR UPDATE`, allocates `cycleNumber = COALESCE(MAX(cycle_number), 0) + 1`, chains `previousReviewId`, and inserts one open row (`decision IS NULL AND closedAt IS NULL`).
- **Trigger-Compatible Closure Semantics (`trg_property_reviews_immutable_decision` + `chk_property_reviews_decision_closure_mutex`):**
  - Formal outcomes (`APPROVED`, `REJECTED`, `CHANGES_REQUESTED`) populate `decision`, `decidedAt`, `decidedByUserId` (`closedAt` & `closedReason` MUST stay `NULL`). Once set, the row is forever immutable.
  - Early cancellation (`UNDER_REVIEW -> WITHDRAWN`) sets `closedAt` and non-empty `closedReason` (`decision`, `decidedAt`, `decidedByUserId` MUST stay `NULL`). Never bypasses triggers via raw SQL.
- **Assignment & Internal Notes:** Open reviews support `assign` (`reviewerUserId` must be active `INTERNAL` user with `property:read:internal` on `property.branchId` and `!= ownerUserId`) and `internalNotes` updates **only while open** (`decision IS NULL AND closedAt IS NULL`).
- **Conflict-of-Interest & Self-Approval Prevention:**
  - Owner (`ownerUserId`) cannot start review, assign, add notes, request changes, reject, approve, or publish their own property even if they hold internal roles.
  - `UNDER_REVIEW -> APPROVED` (`property:approve`) additionally rejects: `actor === ownerUserId`, `actor === createdByUserId` (on assisted drafts), `actor === submittedByUserId` (on assisted submits), or `actor` holding an active `BrokerAssignment` on that property.

---

## 7. Owner and Internal Response Separation

Owner responses MUST strip all internal review/audit/location secrets. Controllers always map through explicit response DTOs, never returning raw Prisma entities:

| Field | `OwnerPropertyReviewSummaryDto` | `InternalPropertyReviewDto` |
|---|---|---|
| `id`, `cycleNumber`, `decision`, `decidedAt`, `closedAt`, `createdAt` | Included | Included |
| `ownerMessage` (safe owner-facing explanation) | Included | Included |
| `decisionReason` (internal review rationale / rejection detail) | **Excluded** | Included |
| `internalNotes`, `closedReason`, `previousReviewId` | **Excluded** | Included |
| `assignedReviewerUserId`, `decidedByUserId` | **Excluded** | Included |

- **Additional Owner Isolation Rules:** `OwnerPropertyDetailResponseDto` continues omitting `createdByUserId`, `branchId`, `deleted*`, `internalAssistanceNote`, confidential audit metadata, private documents, `privateStreetNote`, and exact GPS unless separately consented & approved (and never via public responses).
- **Schema Accommodation:** Adding `owner_message TEXT` (nullable) to `app.property_reviews` ensures `decisionReason` can stay strictly internal without breaking `chk_property_reviews_reason_required` (see Section 9 & Section 15).

---

## 8. Material Edit and Reapproval Rules

- **Allowed Pre-Submission (`DRAFT`, `REJECTED`):** Edits update in-place (`REJECTED -> DRAFT / NONE` already implemented in `PropertiesService`); `PropertyLocationService.upsertLocationInTransaction` must adopt the identical rule.
- **Blocked Lifecycle States (`409 Conflict`):** `SUBMITTED`, `UNDER_REVIEW`, `WITHDRAWN`, `EXPIRED`, plus any listing with `transactionStatus IN ('IN_NEGOTIATION', 'UNDER_OFFER', 'SOLD', 'LEASED')` regardless of `publicationStatus` (`PUBLISHED` or `PAUSED`).
- **Material Reapproval Trigger (`APPROVED`, `PUBLISHED`, `PAUSED` with `transactionStatus === 'AVAILABLE'`):**
  - **Material edits** (title, descriptions, type, purpose, asking/rental pricing & terms, owner/branch change, amenities, parcels, built-up/carpet/structural specs, `PropertyAddress` fields or exact GPS/consent changes; plus future Stage 3.4 media upload/cover/delete/demotion & document add/archive):
    1. Acquire `Property FOR UPDATE` -> deterministic child locks -> check `expectedVersion`.
    2. Apply validated field changes, atomically transition `publicationStatus -> DRAFT`, `transactionStatus -> NONE`, clear `submitted*`, `approved*`, `published*`, `expiresAt`, reminder flags, `isFeatured*`, preserve `expiryCycleSeq`, cancel any `PENDING` expiry outbox rows, increment `version + 1`, insert `PropertyStatusHistory` (`MATERIAL_EDIT_REAPPROVAL_REQUIRED`), and write `AuditLog`.
  - **Non-material edits** (`PAUSED <-> PUBLISHED`, `allowPublicSoldShowcase`, `isFeatured`, and future Stage 3.4 non-cover media ordering/altText): Do **not** trigger reapproval (`version + 1`).
- **Stage 3.4 Follow-Up:** When Stage 3.4 adds media/document endpoints, those mutations must call the shared Stage 3.3 material-edit reapproval helper (`PropertyLifecycleService.applyMaterialEditReapprovalInTx`).

---

## 9. Media/Document Dependency & Production-Readiness Boundary

Stage 3.3 enforces complete validation against existing Stage 3.1 tables (`app.property_media`, `app.property_documents`), **without** implementing MinIO/S3 object storage, upload presigning, EXIF stripping, media moderation endpoints, or document verification endpoints (Stage 3.4 scope):

| Dimension | Stage 3.3 Readiness Status | Exact Scope & Boundary |
|---|---|---|
| **1. Lifecycle Implementation Readiness** | **In-Scope (Ready to Implement)** | Submission gating, review state machine, approval/publication separation, material-edit reversion, deal transitions, expiry job, and outbox queueing. |
| **2. Integration-Test Readiness** | **Achievable in Stage 3.3 (`rishi_property_mig_test` only)** | E2E tests seed compliant `PropertyMedia` (`PROCESSED`, `exifStripped=true`, `APPROVED`, clean key fixtures) and `PropertyDocument` (`VERIFIED` `LALPURJA`/`AUTHORIZATION_LETTER`) directly via Prisma to verify every gate end-to-end without bypassing production rules. |
| **3. Production Workflow Readiness** | **BLOCKED until Stage 3.4** | Production listings cannot safely upload real EXIF-stripped images, verify uploaded `LALPURJA`/`AUTHORIZATION_LETTER` objects against S3/MinIO, moderate media, or serve clean vault media until Stage 3.4 lands. **No temporary production bypass flag will ever be added.** |

---

## 10. Database Migration Specification

- **Baseline Compatibility:** Stage 3.1 schema/constraints already cover `Property`, `PropertyReview`, `PropertyStatusHistory`, and `NotificationOutbox`.
- **Proposed Additive Migration (`apps/api/prisma/migrations/<timestamp>_stage33_review_safeguards`):**
  1. **Mandatory (`D3.3-5`):**
     ```sql
     CREATE UNIQUE INDEX "uq_property_reviews_single_open"
       ON "app"."property_reviews"("property_id")
       WHERE "decision" IS NULL AND "closed_at" IS NULL;
     ```
  2. **Recommended (Section 7 Owner-Safe Message):**
     ```sql
     ALTER TABLE "app"."property_reviews"
       ADD COLUMN "owner_message" TEXT;
     ```
     *(Update `schema.prisma` `PropertyReview` with `ownerMessage String? @map("owner_message") @db.Text`; while `owner_message` is nullable `TEXT`, existing `trg_property_reviews_immutable_decision` & `chk_property_reviews_decision_closure_mutex` remain 100% intact with zero backfill needed).*
- **Pre-Migration Duplicate Check & Remediation Policy:** Verified `0` open/duplicate reviews on `rishi_property_mig_test`; before any deployment on populated environments, inspect `GROUP BY property_id HAVING COUNT(*) > 1 WHERE decision IS NULL AND closed_at IS NULL` read-only. Never delete or overwrite review rows; if anomalies ever existed, remediate manually via explicit early closure (`closed_at`, `closed_reason`) preserving auditability before indexing.
- **Safety:** Rehearse exclusively on `rishi_property_mig_test`. Zero changes to production `rishi_property`, `20261219160000_*`, or `20261220123500_*`.

---

## 11. Concurrency, Lock Ordering & Transaction Semantics

1. **Canonical Lock Order (Zero Exceptions):**
   `SELECT id FROM app.properties WHERE id = $1::uuid FOR UPDATE` $\to$ `app.property_addresses` $\to$ `app.land_parcels` (`ORDER BY id ASC`) $\to$ `app.property_media` / `app.property_documents` (`ORDER BY id ASC`) $\to$ `app.property_reviews` (`ORDER BY cycle_number ASC`) $\to$ `app.notification_outbox` **last**.
2. **Optimistic Concurrency & Version Increment:** Every user/admin lifecycle/review/transaction endpoint requires `expectedVersion`, checks equality **after** `Property FOR UPDATE`, returns `409 Conflict` on mismatch, and increments `Property.version` by **exactly `+1`** per committed transaction.
3. **Atomicity:** Every transition commits `Property` update + optional `PropertyReview` change + `PropertyStatusHistory` + `AuditLog` (`AuditService.logAction(..., tx)`) + optional `NotificationOutbox` insert/cancel in one ACID transaction.
4. **Concurrency & Scheduler Isolation:** Concurrent submit/review/publish requests serialize on `Property FOR UPDATE`, letting the first succeed (`version + 1`) and rejecting the loser cleanly with `409 Conflict`. Scheduler sweeps claim candidate IDs then process each property in its own `FOR UPDATE SKIP LOCKED` transaction, re-validating eligibility inside the lock.

---

## 12. Expiry and Outbox Architecture & Scheduler Configuration

- **Expiry Windows:** `publishedAt + 90 days` (`SALE` / `LEASE`), `+ 60 days` (`RENT`).
- **`expiryCycleSeq` Deterministic Rules (Zero Ambiguity):**
  - Initialized at `0` on `DRAFT` creation.
  - Increments **`+1` ONLY on:**
    1. `APPROVED -> PUBLISHED` (sets `publishedAt`, `expiresAt`, clears reminder flags).
    2. Deal cancellation `IN_NEGOTIATION | UNDER_OFFER -> AVAILABLE` **only when** `expiresAt < now() + 14 days` (extends `expiresAt` by 14d, increments `+1`, clears reminder flags).
  - Never increments on `PAUSED -> PUBLISHED`, `EXPIRED -> DRAFT`, `WITHDRAWN -> DRAFT`, `REJECTED -> DRAFT`, `MATERIAL_EDIT -> DRAFT`, or ordinary edits.
- **Disjoint Scheduler Steps (`LISTING_EXPIRY_JOB`):**
  1. **Expire Overdue (`PUBLISHED | PAUSED` + `AVAILABLE` + `expiresAt <= now`):** Set `EXPIRED / OFF_MARKET`, clear `isFeatured*`, `version + 1`, insert `PropertyStatusHistory` (`SYSTEM`, `'LISTING_EXPIRY_JOB'`), cancel unclaimed `PENDING` `14D`/`7D` outbox rows (`cancelledReason = 'LISTING_EXPIRED'`), insert `PENDING` `LISTING_EXPIRED` outbox row (`idempotencyKey = property:{id}:cycle:{seq}:expired`), write `AuditLog`.
  2. **Queue 7-Day Reminder (`PUBLISHED + AVAILABLE`, `now < expiresAt <= now + 7d`, `expiryReminder7dQueuedAt IS NULL`):** Set `expiryReminder7dQueuedAt = now()`, insert `PENDING` `LISTING_EXPIRY_REMINDER_7D` (`property:{id}:cycle:{seq}:reminder:7d`), write `AuditLog` (`version` unchanged or `+1`? **Recommendation:** keep `Property.version` unchanged on background reminder queueing stamps to avoid spurious `409` conflicts against owners editing active listings — documented in Section 15).
  3. **Queue 14-Day Reminder (`PUBLISHED + AVAILABLE`, `now + 7d < expiresAt <= now + 14d`, `expiryReminder14dQueuedAt IS NULL`):** Set `expiryReminder14dQueuedAt = now()`, insert `PENDING` `LISTING_EXPIRY_REMINDER_14D` (`property:{id}:cycle:{seq}:reminder:14d`).
- **Cancellation & Phase 4 Deferral:** Deal entry, withdrawal, soft-delete, or material edit sets `status = 'CANCELLED'` on unclaimed `PENDING` rows for `(propertyId, expiryCycleSeq)`. Delivery workers, SMS/email providers, retries, and `DELIVERED`/`FAILED` transitions remain **Phase 4**.
- **Scheduler Configuration (`configuration.ts` & `env.validation.ts`):**
  - `LISTING_EXPIRY_SWEEP_INTERVAL_MS`: integer, `@Min(1000)`, `@Max(86_400_000)`, default `60_000` ms.
  - `LISTING_EXPIRY_SCHEDULER_ENABLED`: boolean (`toBoolean(value, true)`), default `true` (`false` cleanly skips `SchedulerRegistry.addInterval` registration, preventing background mutations in tests while manual service invocation still works). Uses non-reentrant `isSweeping` flag + try/catch error logging matching `RoleExpirySchedulerService`.

---

## 13. Authorization, Branch Scope, GIS & Security Guarantees

- **Preserved Auth Stack:** Global `ThrottlerGuard` $\to$ `JwtAuthGuard` $\to$ `PermissionsGuard` (`getEffectiveAccessForUser()`), plus `@RequirePermissions`, `@CurrentUser`, `@Public`. Service layer independently enforces `AuthorizationService.getBranchScopedAssignments()` + `PropertyAccessPolicy.hasSameAssignmentPermission()` + `branch.isActive === true` (including `SUPER_ADMIN`).
- **`activeMode` Non-Authoritative:** `BUYER`/`SELLER` remains UI preference only; never grants or blocks submission/ownership authorization.
- **No Unaudited Privilege Additions:** All 24 permissions in `seed.ts` cover Stage 3.3 cleanly; no permission additions needed.
- **GIS & Confidentiality Preservation:** Public precision stays `NONE`, exact GPS stays internal-only, audit/status-history metadata excludes GPS/PII/secrets, and no HMAC approximate-pin logic or `.env`/`docker-compose.yml` changes occur in Stage 3.3.

---

## 14. API Endpoint Matrix (Stage 3.3 Only)

### 14.1 Customer Endpoints (`/api/v1/properties/*`, active `CUSTOMER` owner; non-owner/deleted $\to$ `404`)
| Method & Path | Permission | Request DTO | Response DTO | Status | Side Effects |
|---|---|---|---|---|---|
| `POST /:id/submit` | Owner + `phoneVerifiedAt` | `SubmitPropertyDto` (`expectedVersion`, `confirmAccuracyDeclaration`, `submissionNote?`) | `OwnerPropertyDetailResponseDto` | `200` | `DRAFT -> SUBMITTED`, `+1`, history, audit |
| `POST /:id/reopen` | Owner | `VersionedPropertyActionDto` (`expectedVersion`, `reason?`) | `OwnerPropertyDetailResponseDto` | `200` | `EXPIRED\|WITHDRAWN(OFF_MARKET)\|REJECTED -> DRAFT`, `+1` |
| `POST /:id/pause` | Owner | `VersionedPropertyActionDto` (`expectedVersion`, `reason?`) | `OwnerPropertyDetailResponseDto` | `200` | `PUBLISHED(AVAILABLE) -> PAUSED`, `+1` |
| `POST /:id/withdraw` | Owner | `ReasonPropertyActionDto` (`expectedVersion`, `reason`) | `OwnerPropertyDetailResponseDto` | `200` | `-> WITHDRAWN(OFF_MARKET)`, closes open review, cancels outbox, `+1` |
| `PATCH /:id/sold-showcase-preference` | Owner | `UpdateSoldShowcasePreferenceDto` (`expectedVersion`, `allowPublicSoldShowcase`) | `OwnerPropertyDetailResponseDto` | `200` | Opt-out transitions `PUBLISHED/SOLD -> WITHDRAWN/SOLD`, `+1` |
| `GET /:id/reviews` | Owner | — | `{ items: OwnerPropertyReviewSummaryDto[] }` | `200` | Sanitized review cycles (no internal notes/reviewer IDs) |
| `GET /:id/history` | Owner | — | `{ items: OwnerPropertyStatusHistoryDto[] }` | `200` | Sanitized status history |

### 14.2 Internal Broker/Staff/Admin Endpoints (`/api/v1/admin/properties/*`, branch-scoped + active branch)
| Method & Path | Permission (`@RequirePermissions` + Same Assignment) | Request DTO | Response DTO | Status |
|---|---|---|---|---|---|
| `POST /:id/submit` | `property:submit:on_behalf` (`BROKER`/`STAFF`/`ADMIN`/`SUPER_ADMIN`) | `AssistedSubmitPropertyDto` | `InternalPropertyDetailResponseDto` | `200` |
| `POST /:id/reopen` | `property:create:on_behalf` (`BROKER`/`STAFF`/`ADMIN`/`SUPER_ADMIN`) | `VersionedPropertyActionDto` | `InternalPropertyDetailResponseDto` | `200` |
| `GET /reviews/queue` | `property:read:internal` | `ListReviewQueueQueryDto` | `{ items: InternalReviewQueueItemDto[] }` | `200` |
| `GET /:id/reviews` | `property:read:internal` | — | `{ items: InternalPropertyReviewDto[] }` | `200` |
| `POST /:id/reviews/start` | `property:review:start` (`!= owner`) | `StartPropertyReviewDto` | `InternalPropertyDetailResponseDto` | `200` |
| `PATCH /:id/reviews/assign` | `property:review:assign` | `AssignPropertyReviewDto` | `InternalPropertyReviewDto` | `200` |
| `PATCH /:id/reviews/notes` | `property:review:notes` | `UpdateReviewNotesDto` | `InternalPropertyReviewDto` | `200` |
| `POST /:id/reviews/request-changes` | `property:review:request_changes` (`!= owner`) | `ReviewDecisionWithOwnerMessageDto` | `InternalPropertyDetailResponseDto` | `200` |
| `POST /:id/reviews/approve` | `property:approve` (COI enforced) | `ApprovePropertyReviewDto` | `InternalPropertyDetailResponseDto` | `200` |
| `POST /:id/reviews/reject` | `property:reject` (`!= owner`) | `ReviewDecisionWithOwnerMessageDto` | `InternalPropertyDetailResponseDto` | `200` |
| `POST /:id/publish` | `property:publish` | `PublishPropertyDto` | `InternalPropertyDetailResponseDto` | `200` |
| `POST /:id/pause` | `property:withdraw:any` | `ReasonPropertyActionDto` | `InternalPropertyDetailResponseDto` | `200` |
| `POST /:id/unpause` | `property:publish` | `VersionedPropertyActionDto` | `InternalPropertyDetailResponseDto` | `200` |
| `POST /:id/withdraw` | `property:withdraw:any` | `ReasonPropertyActionDto` | `InternalPropertyDetailResponseDto` | `200` |
| `PATCH /:id/featured` | `property:feature` | `UpdateFeaturedStatusDto` | `InternalPropertyDetailResponseDto` | `200` |
| `PATCH /:id/transaction-status` | `property:transaction:manage` | `UpdateTransactionStatusDto` | `InternalPropertyDetailResponseDto` | `200` |
| `POST /:id/close-deal` | `property:transaction:close` | `ClosePropertyDealDto` | `InternalPropertyDetailResponseDto` | `200` |
| `PATCH /:id/sold-showcase-preference` | `property:withdraw:any` | `UpdateSoldShowcasePreferenceDto` | `InternalPropertyDetailResponseDto` | `200` |
| `GET /:id/history` | `property:read:internal` | — | `{ items: InternalPropertyStatusHistoryDto[] }` | `200` |

*(No media-upload/moderation or document-verify endpoints are added in Stage 3.3; those belong strictly to Stage 3.4. `expireStaleListings()` executes strictly via `ListingExpirySchedulerService`; no manual admin expiry trigger endpoint is exposed.)*

---

## 15. Testing Strategy (Disposable DB `rishi_property_mig_test` Strictly Enforced)

- **Unit Tests:** `PropertyLifecyclePolicy` (full transition table, completeness matrix per all 11 `PropertyType` categories, COI guards, `Asia/Kathmandu` `publicSoldMonth` boundary tests), DTOs, and `ListingExpirySchedulerService`.
- **Migration Rehearsal (Stage 3.3.1):** Apply additive migration (`uq_property_reviews_single_open` + `owner_message`) exclusively to `rishi_property_mig_test` and test raw SQL `INSERT` rejecting two concurrent open reviews while allowing sequential cycles.
- **HTTP & DB E2E Tests (`vitest.config.e2e.ts`):**
  - Every E2E suite must execute `SELECT current_database() AS db` in `beforeAll` and fail closed unless `db === 'rishi_property_mig_test'` (never `rishi_property`).
  - Cover all scenarios: self vs assisted submission, `phoneVerifiedAt` gating, `AUTHORIZATION_LETTER` verification + separation of duties, completeness failures (`TAX_RECEIPT` only, unverified ownership doc before approval, unprocessed/unapproved image), queue & reviewer assignment, self-approval/COI `403` + `SecurityEvent`, `CHANGES_REQUESTED -> DRAFT -> cycle 2`, `APPROVED != PUBLISHED` separation, `OwnerPropertyReviewSummaryDto` leak assertions (zero `internalNotes`, reviewer IDs, `decisionReason`), material edits reverting `APPROVED`/`PUBLISHED`/`PAUSED (AVAILABLE)` to `DRAFT` across **both** `PropertiesService` & `PropertyLocationService`, `WITHDRAWN (OFF_MARKET)` reopen vs `SOLD`/`LEASED` block, direct `AVAILABLE -> SOLD/LEASED` prohibition, `expiryCycleSeq` + outbox 14d/7d/expired idempotency + deal cancellation extension + cancellation of `PENDING` outbox rows, concurrent `Promise.all` lock serialization (`409`), raw `PropertyReview` trigger immutability, GPS privacy regression, and full regression of `app`, `auth-rbac`, `security-remediation`, and `properties-crud` E2E specs.

---

## 16. Stage-by-Stage Implementation Plan

- **Stage 3.3.1:** Additive migration (`uq_property_reviews_single_open`, `owner_message`), scheduler env config validation (`configuration.ts`, `env.validation.ts`), `PropertyLifecyclePolicy` skeleton + unit tests, migration rehearsal on `rishi_property_mig_test`.
- **Stage 3.3.2:** Lifecycle/review DTOs, `OwnerPropertyReviewSummaryDto` / `InternalPropertyReviewDto` mappers, authorization contracts & policy unit tests.
- **Stage 3.3.3:** `PropertyReviewService`, `PropertyLifecycleService` (submission, review, approval, publication, pause/unpause, withdraw, reopen, transaction/deal close, showcase opt-out), and material-edit reversion updates to `PropertiesService` & `PropertyLocationService`.
- **Stage 3.3.4:** `expireStaleListings()` transactional outbox queueing/cancellation + `ListingExpirySchedulerService` + unit tests.
- **Stage 3.3.5:** Controllers (`PropertyLifecycleController`, `AdminPropertyLifecycleController`), `PropertiesModule` wiring, comprehensive `rishi_property_mig_test` E2E suite, and full regression verification (`typecheck`, `lint`, `prisma validate`, `npm test`, `npm run test:e2e`, `git diff --check`).

**Deferred Beyond Stage 3.3:** Stage 3.4 (S3/MinIO object storage, presigned uploads, EXIF stripping, lease-safe clean-vault promotion, media moderation, doc verification), Stage 3.5 (public search/map/featured/showcase/detail APIs & HMAC approximate pins), Stage 3.6 (inquiries & broker assignments), Phase 4 (outbox dispatch workers & notification providers).

---

## 17. Risks, Unresolved Questions & Explicit Non-Goals

### Verified Assumptions
- Stage 3.4 upload/verification endpoints are not yet present; Stage 3.3 E2E tests seed compliant `PropertyMedia`/`PropertyDocument` fixture rows directly via Prisma on `rishi_property_mig_test`.
- `expiryReminder14dQueuedAt` / `expiryReminder7dQueuedAt` background scheduler stamps do not increment `Property.version` so background jobs never cause spurious `409` optimistic-lock conflicts against active owner edits.

### Approved & Implemented Decisions (Reconciled)
1. **`PropertyReview.owner_message` Column (Approved & Implemented in Stage 3.3.1):** Added nullable `owner_message TEXT` to `app.property_reviews` alongside `uq_property_reviews_single_open` (`20261220153000_stage33_review_safeguards`), keeping `decisionReason` strictly internal-only while preserving post-decision and post-closure immutability via `trg_property_reviews_immutable_decision`.
2. **Media & Document Verification Gating (Approved):**
   - `DRAFT -> SUBMITTED` requires EXIF-stripped `PROCESSED` image media and a present, non-rejected primary ownership document (`LALPURJA` or `OWNERSHIP_DEED`), plus a `VERIFIED` `AUTHORIZATION_LETTER` for assisted submissions.
   - `UNDER_REVIEW -> APPROVED` requires `APPROVED` image media and `VERIFIED` primary ownership documentation.
   - Production submission/publication remains blocked until Stage 3.4 delivers the secure media/document storage and verification pipeline.
3. **Owner Sanitized Review & Status History Access (Approved):**
   - Owners may access sanitized `GET /api/v1/properties/:id/reviews` and `GET /api/v1/properties/:id/history` for their own properties.
   - Internal notes (`internalNotes`), reviewer user IDs (`assignedReviewerUserId`, `decidedByUserId`), internal decision/closure reasons (`decisionReason`, `closedReason`), and confidential metadata must remain strictly hidden.
4. **Expiry Execution Model (Approved):**
   - `expireStaleListings()` is strictly scheduler-only (`ListingExpirySchedulerService`).
   - Do not introduce a manual admin expiry trigger endpoint in the current architecture.

### Unresolved Questions
- None blocking Stage 3.3.2 authorization.

### Explicit Non-Goals in Stage 3.3
- No S3/MinIO setup, file presigning, EXIF stripping, media moderation, or document verification endpoints (Stage 3.4).
- No manual admin expiry sweep endpoint (scheduler-only).
- No public marketplace search, map, showcase, or HMAC approximate-location endpoints (Stage 3.5).
- No customer inquiry or broker assignment endpoints (Stage 3.6).
- No email/SMS/push delivery workers or provider integrations (Phase 4).
- No `.env*`, `docker-compose.yml`, production database (`rishi_property`), or Phase 2 auth semantics changes.
