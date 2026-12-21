# Phase 3 Final Architecture & Implementation Proposal — Property Management & Marketplace Backend

- **Project:** Rishi Ram Janta Property
- **Stage 3.1 Status:** **IMPLEMENTED AND VERIFIED** — Migration Rehearsal (`rishi_property_mig_test`): **PASSED**; Clean-Replay Verification (`rishi_property_stage31_replay_test`): **PASSED**.
- **Stage 3.2 & 3.3 Status:** **IMPLEMENTED AND VERIFIED LOCALLY (Uncommitted, against `rishi_property_mig_test`)** — see [nepal-admin-catalog.md](nepal-admin-catalog.md) and [phase-3-stage-3.3-architecture-proposal.md](phase-3-stage-3.3-architecture-proposal.md).
- **Stage 3.4.2 Status (Media, Document CDR, Legal Hold, Versioning, Object Purge & Role Separation):** **IMPLEMENTED AND VERIFIED LOCALLY (Uncommitted, against `rishi_property_mig_test` + `rishi_property_stage34_replay_test`, local MinIO & ClamAV)**.
- **Stage 3.5, 3.6 & 3.7 Status (Public Marketplace/MapLibre GIS, Customer Inquiries/Broker Assignments, and Deals/Offers/Bookings/Site Visits/Due Diligence/Transfer/Commissions):** **IMPLEMENTED AND VERIFIED LOCALLY (Uncommitted, against `rishi_property_mig_test`)** — see [api-properties.md](api-properties.md) and [database-schema.md](database-schema.md).
- **Production Migration (`rishi_property`):** **NOT AUTHORIZED** (production DB remains at Phase 2 baseline: `20261218150000_init_identity_rbac_audit`, `20261218160000_restrict_audit_user_delete`).
- **Scope:** Architecture, Prisma Data Model, Database Constraints & Triggers, Lock Ordering, Origin-Authorized Media & Lease Reconciliation, GIS Precision & Consent Enforcement, Notification Outbox Semantics, Consolidated Public Visibility Contract, Stage 3.4 Object-Lock Legal Hold & Purge Pipeline, and Stage-by-Stage Implementation Plan.

---

## 1. Confirmed Business & Architecture Review Decisions

1. **Decision 1 — Inquiry Authentication (`CUSTOMER` Required)**
   - All Phase 3 property inquiries require an authenticated session (`JwtAuthGuard`, non-public endpoint). Anonymous guest inquiries are not supported in Phase 3.
   - `buyerUserId` is derived exclusively from the verified JWT/session (`@CurrentUser()`), never from request payloads.
   - Self-inquiries (`buyerUserId === property.ownerUserId`) are rejected (`400 Bad Request` / `403 Forbidden`).
   - New inquiries are permitted **strictly** when `Property.deletedAt IS NULL AND Property.publicationStatus = 'PUBLISHED' AND Property.transactionStatus IN ('AVAILABLE', 'IN_NEGOTIATION', 'UNDER_OFFER')`; all non-published (`DRAFT`, `SUBMITTED`, `UNDER_REVIEW`, `REJECTED`, `APPROVED`, `PAUSED`, `WITHDRAWN`, `EXPIRED`) and closed (`SOLD`, `LEASED`, `OFF_MARKET`) states reject new inquiries (`404`/`409`).
   - Authenticated customers have persistent inquiry history (`GET /api/v1/inquiries/my`), strict per-user/per-IP throttling, and duplicate open-inquiry prevention keyed identically across application validation and a PostgreSQL partial unique index (Section 4, Model 11).

2. **Decision 2 — Listing Submission Requirements (`DRAFT` vs `SUBMITTED`) & Assisted Submission**
   - Incomplete listings can always be saved as `DRAFT`, including `0` or `1` `PropertyAddress`.
   - Transitioning `DRAFT -> SUBMITTED` requires all four prerequisites inside a single parent-locked transaction:
     1. **Primary Ownership Evidence & Assisted Submission Authorization:**
        - At least one non-archived **primary ownership document** (`LALPURJA` or `OWNERSHIP_DEED`) is mandatory for every submission.
        - `TAX_RECEIPT` is **supporting evidence only** and cannot independently satisfy the ownership-document submission prerequisite.
        - **Broker/Staff-Assisted Submission (`actor.id !== property.ownerUserId`):** Requires (a) primary ownership evidence (`LALPURJA` or `OWNERSHIP_DEED`) AND (b) an active `AUTHORIZATION_LETTER` `PropertyDocument` whose authorization has reached **`verificationStatus = VERIFIED`**.
        - **Verification & Separation of Duties:** Verification (`VERIFIED`) of primary ownership documents (`LALPURJA`/`OWNERSHIP_DEED`) is **not** required before submission (staff verify them during `UNDER_REVIEW`), whereas `AUTHORIZATION_LETTER` verification **is** required prior to assisted submission and must be verified by an authorized branch-scoped `STAFF`, `ADMIN`, or `SUPER_ADMIN` (`property:document:verify`) other than the assisting broker/uploader (`verifiedByUserId !== uploadedByUserId AND verifiedByUserId !== property.createdByUserId`), recorded in `AuditLog` (`PROPERTY_DOCUMENT_VERIFIED`).
        - **Revoked / Rejected Authorization:** If an `AUTHORIZATION_LETTER` is rejected or archived (`verificationStatus = REJECTED` or `isArchived = true`), assisted submission is blocked in `DRAFT`; if already `SUBMITTED`/`UNDER_REVIEW`/`APPROVED`/`PUBLISHED`/`PAUSED` (with `AVAILABLE`), the listing is immediately halted (`-> DRAFT` clearing approval, or admin `-> WITHDRAWN`) with `AuditLog` + `SecurityEvent` entries. Ownership/authorization documents remain strictly private and never exposed publicly.
     2. **Submission Image Eligibility (Distinct from Publication Media Eligibility):**
        - Submission (`DRAFT -> SUBMITTED`) requires at least one non-deleted `PropertyMedia` row with `mediaType = IMAGE`, **`processingStatus = PROCESSED`**, and **`exifStripped = true`**. (`PENDING` or `FAILED` processing rows never satisfy submission.) `moderationStatus` may remain `PENDING` at submission.
        - **Approval & Publication (`UNDER_REVIEW -> APPROVED` and `APPROVED -> PUBLISHED`)** additionally require at least one non-deleted `PropertyMedia` (`IMAGE`) with **`moderationStatus = APPROVED`** (`PROCESSED`, `exifStripped = true`, `cleanObjectKey IS NOT NULL`).
     3. **Validated Nepal Administrative Address (`PropertyAddress`):**
        - `DRAFT` listings may have `0` or `1` valid `PropertyAddress`.
        - `SUBMITTED` and every applicable later lifecycle state must have **exactly one** valid `PropertyAddress` (`province`, `district`, `municipality`, `wardNumber`, `toleLocality`). **Exact internal GPS coordinates remain optional.**
     4. **`PropertyType`-Driven Measurements:**
        - Valid `LandParcel`(s) and/or built-up/carpet area satisfying the property type's `requiresLandMeasurement` and `requiresBuiltUpMeasurement` flags (Section 5.A).

3. **Decision 3 — Media & Document Storage (`ObjectStoragePort`)**
   - Define an S3-compatible `ObjectStoragePort` interface (`uploadObject`, `createPresignedPutUrl`, `createPresignedGetUrl`, `headObject`, `deleteObject`, `copyObject`, `getObjectStream`) so application services are storage-vendor agnostic.
   - Local development targets **MinIO**; production targets private S3-compatible object storage.
   - **All buckets/prefixes are strictly private** (zero world-readable S3 bucket ACLs): private quarantine/staging media, private processed-clean media vault, and private ownership documents are isolated into separate buckets/prefixes with least-privilege IAM policies.
   - Public media delivery is governed strictly by the consolidated public visibility policy (**Section 8.C**).
   - `docker-compose.yml` is **not** modified now; MinIO containerization and `.env` additions require separate approval at **Stage 3.4**.

4. **Decision 4 — Material Edit Boundaries & Active Deal Protection**
   - **Active Transaction Protection:** Material edits — **including all material media changes** — and owner withdrawals are **strictly blocked (`409 Conflict`)** whenever `transactionStatus IN ('IN_NEGOTIATION', 'UNDER_OFFER', 'SOLD', 'LEASED')`, **regardless of whether `publicationStatus` is `PUBLISHED` or `PAUSED`**.
   - Material edits must never silently reset `transactionStatus` or `publicationStatus` to bypass deal protection. Authorized staff/admin (`property:transaction:manage`) must first explicitly cancel/close the active negotiation or offer back to `AVAILABLE` (preserving history and recording reason); `SOLD` and `LEASED` listings are permanently locked against material edits.
   - Only listings in `APPROVED`, `PUBLISHED`, or `PAUSED` with `transactionStatus = AVAILABLE` may undergo material edits triggering reapproval:
     - `title`, `titleNe`, `description`, `descriptionNe`, `propertyTypeId`, `purpose`
     - `askingPriceNpr`, `priceUnit`, `rentalPeriod`, `paymentFrequency`, `securityDepositNpr`, `minimumLeaseMonths`, `isNegotiable`
     - `ownerUserId`, `branchId`, `hideExactPinPublicly` (including consent revocation or exact-coordinate changes)
     - Any `PropertyAddress` field or coordinate (address deletion is prohibited outside `DRAFT`)
     - Any `LandParcel` add/update/delete or `builtUpAreaSqFeet` / `carpetAreaSqFeet` change
     - Any `PropertyDocument` add/replace/archive
     - Structural specifications (`bedrooms`, `bathrooms`, `floors`, `roadWidthFeet`, `facingDirection`) and `PropertyAmenity` modifications
     - Material media changes: adding/uploading new listing media (`POST .../media`), changing/replacing `isCover`, soft-deleting approved media, or moderating/demoting an already-approved media item to `REJECTED`
   - **Non-material edits** (do **not** trigger reapproval, while still incrementing `Property.version` once):
     - Non-cover image ordering (`sortOrder`), non-sensitive image `altText` changes, `allowPublicSoldShowcase`, `PAUSED <-> PUBLISHED` (when unexpired), and admin `isFeatured` changes.

5. **Decision 5 — Listing Expiry Policy & `NotificationOutbox` At-Least-Once Semantics**
   - Default active publication windows from `publishedAt`:
     - `SALE`: **90 days**
     - `RENT`: **60 days**
     - `LEASE`: **90 days**
   - **Strict Expiry Eligibility:** Automatic expiry (`LISTING_EXPIRY_JOB`) applies **exclusively** to `publicationStatus IN ('PUBLISHED', 'PAUSED') AND transactionStatus = 'AVAILABLE' AND expiresAt IS NOT NULL AND expiresAt <= now() AND deletedAt IS NULL`. Active deal states (`IN_NEGOTIATION`, `UNDER_OFFER`) and terminal deals (`SOLD`, `LEASED`) **never** auto-expire.
   - **Phase 3 vs. Phase 4 Outbox Boundary:**
     - **Phase 3.3** creates durable `PENDING` `NotificationOutbox` records (`queuedAt = now()`, `deliveredAt = NULL`) using deterministic `idempotencyKey` values; Phase 3 runs zero external SMS/email/push calls and never populates `SentAt` or `deliveredAt`.
     - **Phase 4** owns worker claiming (`FOR UPDATE SKIP LOCKED` with `processingToken` lease + lease recovery), external dispatch, and conditional finalization (`DELIVERED` / retry `PENDING` / `FAILED`) under an **at-least-once delivery model** with provider idempotency keys (**Section 7.C**).

6. **Decision 6 — Completed Deal (`SOLD` / `LEASED`) & Public Visibility Policy**
   - **`SOLD` Completion (`SALE` only):** Requires `soldAt` (`DateTime`) and **`publicSoldMonth`** (`CHAR(7)` `YYYY-MM` with valid month `01..12`, derived from `soldAt` in **`Asia/Kathmandu`** timezone). Clears `isFeatured`, `featuredRank`, `featuredUntil`. Final deal price, buyer/seller identities, negotiation notes, and commission info remain confidential.
   - **`LEASED` Completion (`RENT`/`LEASE` only):** Requires `leasedAt` (`DateTime`). Clears `isFeatured`, `featuredRank`, `featuredUntil`. Transitions to `publicationStatus = WITHDRAWN`, `transactionStatus = LEASED`.
   - **`SOLD` Showcase Opt-Out (`WITHDRAWN + SOLD`):** Property owners may opt out of public sold showcases (`allowPublicSoldShowcase = false`), which atomically transitions `PUBLISHED + SOLD -> WITHDRAWN + SOLD` (Section 8.C). All public discoverability, detail access, and media gates are governed solely by **Section 8.C (Authoritative Public Visibility & Showcase Policy)**.

7. **Decision 7 — Stage 3.1 & Stage 3.2 Authorization Gate**
   - **Stage 3.1:** **IMPLEMENTED AND VERIFIED** (Migration rehearsal: **PASSED**; Clean-replay verification: **PASSED**).
   - **Stage 3.2:** **NOT STARTED — Pending Explicit Authorization.**
   - **Production Migration (`rishi_property`):** **NOT AUTHORIZED.**

---

## 2. Corrected Model Inventory & Schema Overview

The Phase 2 baseline in [`apps/api/prisma/schema.prisma`](file:///c:/Users/Lenovo/Desktop/RISHI%20RAM%20JANTA%20PROPERTY/apps/api/prisma/schema.prisma) contains **13 models** and **7 enums** in the `app` PostgreSQL schema (`public` holds `postgis`, `pgcrypto`, and `spatial_ref_sys`).

Phase 3 adds **13 new Prisma models** and **20 new enums**, bringing the `app` schema total to **26 models** and **27 enums**.

### `PropertyCategory` vs. `PropertyType` Responsibilities

- **`PropertyCategory` (enum):** Fixed coarse real-estate taxonomy (`LAND`, `RESIDENTIAL_HOUSE`, `COMMERCIAL_BUILDING`, `APARTMENT_FLAT`, `MIXED_USE`, `OTHER`) used for high-level filtering, UI tabs, and policy defaults.
- **`PropertyType` (table):** Extensible business subtype catalog (`RESIDENTIAL_LAND`, `AGRICULTURAL_LAND`, `COMMERCIAL_PLOT`, `BUNGALOW_HOUSE`, `STUDIO_APARTMENT`, etc.) mapping each subtype to a `PropertyCategory`, bilingual labels, sort order, `isActive`, and locked measurement requirement flags (`requiresLandMeasurement`, `requiresBuiltUpMeasurement`).

|   # | Model                   | Table (`app.*`)               | Purpose                                                                                                                                                                                                                                                       |
| --: | ----------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|   1 | `PropertyType`          | `app.property_types`          | Subtype catalog with structural/measurement flags locked once referenced by any `Property`                                                                                                                                                                    |
|   2 | `Property`              | `app.properties`              | Core listing aggregate (dual status, pricing/rent terms, canonical area, expiry + `expiryCycleSeq`, `soldAt`/`leasedAt`, showcase opt-out, verified `approvedReviewId`, `version`, soft delete)                                                               |
|   3 | `PropertyAddress`       | `app.property_addresses`      | **Optional (`0..1`)** in `DRAFT`, **required (`1`)** on `SUBMITTED+` via deferred triggers; immutable `propertyId`; Nepal admin hierarchy + optional exact coords, consent/approval opt-in fields, and consistent public location fields                      |
|   4 | `LandParcel`            | `app.land_parcels`            | `0..N` traditional Hill/Terai/Standard parcel measurements with strict unit/range/NULL `CHECK`s and `decimal.js`-computed canonical `area_sq_meters`                                                                                                          |
|   5 | `Amenity`               | `app.amenities`               | Master lookup of features/utilities                                                                                                                                                                                                                           |
|   6 | `PropertyAmenity`       | `app.property_amenities`      | M:N join between `Property` and `Amenity` with optional structured value                                                                                                                                                                                      |
|   7 | `PropertyMedia`         | `app.property_media`          | Images/floorplans in private staging & private clean vault; `cleanBucket`/`cleanObjectKey` `NULL` until processed + EXIF-stripped + approved; includes active promotion-lease tracking (`pendingCleanObjectKey`, `promotionToken`, `promotionLeaseExpiresAt`) |
|   8 | `PropertyDocument`      | `app.property_documents`      | Confidential ownership/authorization documents in private S3 bucket with evidence classification & verification status                                                                                                                                        |
|   9 | `PropertyReview`        | `app.property_reviews`        | Immutable review decision/closure cycles (`APPROVED`/`REJECTED`/`CHANGES_REQUESTED` or `closedAt`/`closedReason`) with composite `(propertyId, id)` integrity key                                                                                             |
|  10 | `PropertyStatusHistory` | `app.property_status_history` | Append-only domain lifecycle timeline supporting explicit `USER` and `SYSTEM` actors, protected by `BEFORE UPDATE OR DELETE` trigger                                                                                                                          |
|  11 | `BrokerAssignment`      | `app.broker_assignments`      | Assigns internal `BROKER`/`STAFF` to listing scopes or `PropertyInquiry`; enforced one-way deactivation & immutable history                                                                                                                                   |
|  12 | `PropertyInquiry`       | `app.property_inquiries`      | Authenticated buyer inquiries (`CUSTOMER` -> property) with shared open-status duplicate prevention                                                                                                                                                           |
|  13 | `NotificationOutbox`    | `app.notification_outbox`     | Durable transactional outbox with `processingToken` lease ownership, `PROCESSING` lease recovery, bounded backoff, max-attempt `FAILED` state, `CANCELLED` tracking, and Phase 4 delivery fields                                                              |

### Corrected Entity-Relationship Diagram (ERD)

```mermaid
erDiagram
    User ||--o{ Property : "owns / creates / submits / approves / deletes"
    Branch ||--o{ Property : "manages (branchId)"
    PropertyType ||--o{ Property : "categorizes (flags locked once referenced)"

    Property ||--o| PropertyAddress : "0..1 in DRAFT; 1 required on SUBMITTED+ (immutable propertyId)"
    Property ||--o{ LandParcel : "has 0..N parcels"
    Property ||--o{ PropertyAmenity : "has features"
    Amenity ||--o{ PropertyAmenity : "referenced by"
    Property ||--o{ PropertyMedia : "staged/clean private vault media"
    Property ||--o{ PropertyDocument : "private ownership & auth docs"
    Property ||--o{ PropertyReview : "immutable review cycles"
    Property ||--o| PropertyReview : "verified approvedReviewId (same property)"
    PropertyReview ||--o| PropertyReview : "optional previousReviewId"
    Property ||--o{ PropertyStatusHistory : "append-only (USER or SYSTEM)"
    Property ||--o{ PropertyInquiry : "receives inquiries"
    Property ||--o{ BrokerAssignment : "one-way historical assignments"
    PropertyInquiry ||--o{ BrokerAssignment : "optional INQUIRY_HANDLING assignment"
    Property ||--o{ NotificationOutbox : "idempotent reminder/expiry outbox"
    User ||--o{ NotificationOutbox : "recipient (resolved at creation)"
    User ||--o{ PropertyInquiry : "submits as buyer (buyerUserId)"
    User ||--o{ BrokerAssignment : "assigned / unassigned internal user"
```

---

## 3. Historical Data Preservation, Review/RBAC Rules, Soft-Deletion & Lock Ordering

1. **Soft-Deletion Field Consistency, State Rules & Restoration Policy:**
   - **Never hard-delete `Property` records.**
   - **Tri-Field Consistency (`CHECK`):** `deletedAt`, `deletedByUserId`, and `deletionReason` must be **all `NULL`** (active) or **all three non-`NULL`** with non-empty trimmed `deletionReason` (soft-deleted).

   | Current State                    | Soft Deletion Allowed?             | Who / Required Conditions                                                                               |
   | -------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------- |
   | `DRAFT`                          | **ALLOW**                          | Property Owner OR authorized `STAFF`/`ADMIN`/`SUPER_ADMIN` (`property:delete` + branch scope)           |
   | `REJECTED`                       | **ALLOW**                          | Property Owner OR branch-authorized `ADMIN`/`SUPER_ADMIN` (`property:delete`); review history preserved |
   | `WITHDRAWN` (`OFF_MARKET`)       | **ALLOW**                          | Property Owner OR branch-authorized `ADMIN`/`SUPER_ADMIN` (`property:delete`)                           |
   | `EXPIRED` (`OFF_MARKET`)         | **ALLOW**                          | Property Owner OR branch-authorized `ADMIN`/`SUPER_ADMIN` (`property:delete`)                           |
   | `SUBMITTED`                      | **PROHIBITED (`409`)**             | Must transition `-> WITHDRAWN` first                                                                    |
   | `UNDER_REVIEW`                   | **PROHIBITED (`409`)**             | Must transition `-> WITHDRAWN` first (closing open review cycle cleanly)                                |
   | `APPROVED` / `PAUSED`            | **PROHIBITED (`409`)**             | Must transition `-> WITHDRAWN` first (blocked if active deal exists)                                    |
   | `PUBLISHED`                      | **STRICTLY PROHIBITED (`409`)**    | Never soft-deleted while published                                                                      |
   | `IN_NEGOTIATION` / `UNDER_OFFER` | **STRICTLY PROHIBITED (`409`)**    | Authorized staff must explicitly cancel/close active deal (`-> AVAILABLE`) and withdraw first           |
   | `SOLD` or `LEASED`               | **PERMANENTLY PROHIBITED (`409`)** | Permanent legal/financial records; soft deletion blocked by service + DB `CHECK`                        |
   - **Soft-Delete Restoration (`POST /api/v1/admin/properties/:id/restore`):**
     - Allowed **only** for `ADMIN` or `SUPER_ADMIN` (`property:restore`, branch-scoped; owners cannot self-restore), **only** when `deletedAt IS NOT NULL` and `publicationStatus IN ('DRAFT', 'REJECTED', 'WITHDRAWN', 'EXPIRED')` and `transactionStatus IN ('NONE', 'OFF_MARKET')` (never `SOLD`/`LEASED`).
     - Restores strictly to **`publicationStatus = DRAFT, transactionStatus = NONE`** (`approvedReviewId = NULL`, `approvedAt = NULL`, `approvedByUserId = NULL`, `isFeatured = false`, `publishedAt = NULL`, `expiresAt = NULL`), clears `deletedAt`, `deletedByUserId`, `deletionReason`, increments `Property.version` (`+1`), writes `PropertyStatusHistory` (`USER`, `changedByUserId = admin.id`, `<prev> -> DRAFT`, `reasonCode = 'SOFT_DELETE_RESTORED'`), and writes `AuditLog` (`PROPERTY_RESTORED`).

2. **`onDelete: Restrict` Across All Phase 3 Relations:**
   - Every FK referencing `Property`, `User`, `Branch`, `PropertyType`, `Amenity`, `PropertyReview`, and `PropertyInquiry` across all 13 Phase 3 models uses `onDelete: Restrict`.

3. **`PropertyReview` Decisions, Lifecycle Coupling & RBAC Governance:**
   - **Concurrency-Safe Cycle Allocation:** Inside `SUBMITTED -> UNDER_REVIEW` (holding `Property FOR UPDATE`), compute `nextCycle = COALESCE((SELECT MAX(cycle_number) FROM app.property_reviews WHERE property_id = $1), 0) + 1`, link `previousReviewId` to the prior cycle's `id` when `nextCycle > 1`, and insert a new open `PropertyReview` (`UNIQUE (property_id, cycle_number)`).
   - **Exact Outcomes of an Open `PropertyReview` (`decision IS NULL AND closedAt IS NULL`):**
     1. **`APPROVED` (`UNDER_REVIEW -> APPROVED`):** Closes the `PropertyReview` immutably (`decision = APPROVED`, `decidedAt`, `decidedByUserId`); transitions `Property` to `publicationStatus = APPROVED, transactionStatus = AVAILABLE`, sets `approvedReviewId`, `approvedAt`, `approvedByUserId`, increments `Property.version + 1`.
     2. **`CHANGES_REQUESTED` (`UNDER_REVIEW -> DRAFT`):** Closes the `PropertyReview` immutably (`decision = CHANGES_REQUESTED`, `decidedAt`, `decidedByUserId`, mandatory non-empty `decisionReason`); transitions `Property` directly back to **`publicationStatus = DRAFT, transactionStatus = NONE`** (`approvedReviewId = NULL`), increments `Property.version + 1`, and writes `PropertyStatusHistory` (`USER`, `reasonCode = 'REVIEW_CHANGES_REQUESTED'`). Owner or assisted broker edits the `DRAFT` and resubmits (`DRAFT -> SUBMITTED`), and `SUBMITTED -> UNDER_REVIEW` creates the next review cycle (`cycleNumber + 1`, `previousReviewId`).
     3. **`REJECTED` (`UNDER_REVIEW -> REJECTED`):** Closes the `PropertyReview` immutably (`decision = REJECTED`, `decidedAt`, `decidedByUserId`, mandatory non-empty `decisionReason`); transitions `Property` to `publicationStatus = REJECTED, transactionStatus = NONE`, increments `Property.version + 1`, and writes `PropertyStatusHistory` (`USER`, `reasonCode = 'REVIEW_REJECTED'`).
     4. **Early Withdrawal Closure (`UNDER_REVIEW -> WITHDRAWN`):** Closes the open `PropertyReview` immutably (`closedAt`, mandatory non-empty `closedReason`, `decision = NULL`) **in the same transaction** as `Property` $\to$ `WITHDRAWN / OFF_MARKET`, `Property.version + 1`, `PropertyStatusHistory`, and `AuditLog`.
   - **Strict Role Authority Matrix (Enforced in Service + Seeded RBAC Permissions):**

     | Action / Transition                                                                                    | `STAFF`                                                                              | `ADMIN` (Branch-Scoped)                                         | `SUPER_ADMIN` (Global)                                                                      |
     | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
     | Claim/Start Review (`SUBMITTED -> UNDER_REVIEW`, `property:review:start`)                              | **ALLOW** (branch)                                                                   | **ALLOW** (branch)                                              | **ALLOW** (global)                                                                          |
     | Assign Open Reviewer (`property:review:assign`), Internal Notes (`property:review:notes`)              | **ALLOW** (branch)                                                                   | **ALLOW** (branch)                                              | **ALLOW** (global)                                                                          |
     | Verify Documents (`property:document:verify`), Moderate Media (`property:media:moderate`)              | **ALLOW** (branch; separation of duties applies)                                     | **ALLOW** (branch)                                              | **ALLOW** (global)                                                                          |
     | Request Changes (`CHANGES_REQUESTED`, `property:review:request_changes`)                               | **ALLOW** (branch)                                                                   | **ALLOW** (branch)                                              | **ALLOW** (global)                                                                          |
     | Formal Listing Approval (`APPROVED`, `property:approve`)                                               | **DENY** _(review/recommend via `internalNotes` only)_                               | **ALLOW** (branch; `!== ownerUserId` & `!== assistedSubmitter`) | **ALLOW** (global; `!== ownerUserId` & `!== assistedSubmitter`)                             |
     | Formal Listing Rejection (`REJECTED`, `property:reject`)                                               | **DENY** _(can issue `CHANGES_REQUESTED` or recommend rejection in `internalNotes`)_ | **ALLOW** (branch)                                              | **ALLOW** (global)                                                                          |
     | Publish Listing (`APPROVED -> PUBLISHED`, `property:publish`)                                          | **DENY**                                                                             | **ALLOW** (branch)                                              | **ALLOW** (global)                                                                          |
     | Cross-Branch Admin Actions / Global Overrides (`property:restore`, `property:location:disclose_exact`) | **DENY**                                                                             | Branch-scoped only (`UserRole.branchId`)                        | **ALLOW** (all branches; still bound by RBAC, separation of duties & lifecycle state rules) |

     _(Separation of Duties: Neither `STAFF`, `ADMIN`, nor `SUPER_ADMIN` may approve a listing they own (`decidedByUserId === ownerUserId`), approve an assisted listing they created/submitted (`decidedByUserId === createdByUserId` when assisted), or verify an `AUTHORIZATION_LETTER` they uploaded (`verifiedByUserId === uploadedByUserId`).)_

   - **Strict Actor Attribution (`PropertyStatusHistory`):** Owner actions record `actorType = USER, changedByUserId = ownerUserId`; internal actions record `actorType = USER, changedByUserId = staffOrAdmin.id`; scheduled expiry records `actorType = SYSTEM, changedByUserId = NULL, systemActorCode = 'LISTING_EXPIRY_JOB'`. Owner actions are never attributed to an admin or `SYSTEM`.
   - **PostgreSQL Trigger (`trg_property_reviews_immutable_decision`):**
     - `BEFORE DELETE`: Always raises exception.
     - `BEFORE UPDATE`: Blocks any update when `OLD.decision IS NOT NULL OR OLD.closed_at IS NOT NULL`; while open (`OLD.decision IS NULL AND OLD.closed_at IS NULL`), forbids mutating `id`, `property_id`, `cycle_number`, or `previous_review_id`, forbids setting both `decision` and `closed_at`, and forbids reopening any closed or decided review.
   - **`PropertyStatusHistory`:** Protected by `trg_property_status_history_append_only` (`BEFORE UPDATE OR DELETE`).

4. **Canonical Transaction & Global Lock Ordering Protocol (Issue 1 & Deadlock Prevention):**
   Every multi-table transaction acquires locks in strict parent-to-child order with **zero exceptions**:
   1. **`app.properties` (`SELECT ... FROM app.properties WHERE id = $1 FOR UPDATE`)** — **ALWAYS locked FIRST** across:
      - Property edits, address create/edit/delete, parcel recalculations, built-up edits, amenity updates, exact-location consent/disclosure mutations
      - **ALL `PropertyMedia` mutations — including Step 1 promotion lease reservation (`TX1`), lease renewal, moderation approval (`TX2`), moderation rejection/demotion, user media upload registration/reorder/altText/delete, and clean-vault reconciliation lease clearing**
      - All `PropertyDocument` mutations (upload/archive/verify)
      - All lifecycle transitions (`SUBMITTED`, `UNDER_REVIEW`, `APPROVED`, `CHANGES_REQUESTED`, `REJECTED`, `PUBLISHED`, `PAUSED`, `WITHDRAWN`, `EXPIRED`, `SOLD`, `LEASED`)
      - Soft-delete & admin restoration
      - **Buyer inquiry creation (`POST /properties/:id/inquiries`)** — locks `Property FOR UPDATE` first so inquiries cannot race withdrawal, expiry, pause, deal close, or deletion.
   2. **Child Domain Tables** (locked **only after** parent `Property`, ordered deterministically by `id ASC` when locking sets):
      `app.property_addresses` $\to$ `app.land_parcels` $\to$ `app.property_media` $\to$ `app.property_documents` $\to$ `app.property_reviews` $\to$ `app.property_inquiries` $\to$ `app.broker_assignments`.
   3. **`app.notification_outbox`** — ALWAYS locked/updated **LAST** (after `app.properties`) during deal entry, cancellation, withdrawal, or expiry jobs.
   4. **Phase 4 Outbox Worker Isolation:** Phase 4 workers claim batches in a short isolated transaction locking **only** `app.notification_outbox` (`FOR UPDATE SKIP LOCKED`), **commit immediately** with a fresh `processingToken`, and perform un-locked read checks against `Property`/`User` before dispatch, using conditional `WHERE id = $1 AND status = 'PROCESSING' AND processing_token = $2` for finalization. Because workers never hold an outbox lock while waiting on a `Property` `FOR UPDATE` lock, `Property <-> NotificationOutbox` deadlocks cannot occur.

---

## 4. Final Proposed Prisma Model Design

All 13 models and 20 enums live inside `apps/api/prisma/schema.prisma` (`@@schema("app")`). Existing Phase 2 models (`User`, `Branch`) only receive inverse relation fields.

### New Enums (20 Total, `@@schema("app")`)

1. `PropertyCategory`: `LAND`, `RESIDENTIAL_HOUSE`, `COMMERCIAL_BUILDING`, `APARTMENT_FLAT`, `MIXED_USE`, `OTHER`
2. `ListingPurpose`: `SALE`, `RENT`, `LEASE`
3. `PublicationStatus`: `DRAFT`, `SUBMITTED`, `UNDER_REVIEW`, `APPROVED`, `REJECTED`, `PUBLISHED`, `PAUSED`, `WITHDRAWN`, `EXPIRED`
4. `TransactionStatus`: `NONE`, `AVAILABLE`, `IN_NEGOTIATION`, `UNDER_OFFER`, `SOLD`, `LEASED`, `OFF_MARKET`
5. `StatusHistoryActorType`: `USER`, `SYSTEM`
6. `PriceUnit`: `TOTAL`, `PER_ROPANI`, `PER_AANA`, `PER_BIGHA`, `PER_KATTHA`, `PER_SQ_FT`, `PER_SQ_METER`, `PER_MONTH`, `PER_YEAR`, `PER_TERM`
7. `RentalPeriod`: `DAILY`, `MONTHLY`, `QUARTERLY`, `SEMI_ANNUAL`, `YEARLY`, `CUSTOM_TERM`
8. `PaymentFrequency`: `MONTHLY`, `QUARTERLY`, `SEMI_ANNUAL`, `YEARLY`, `UPFRONT_FULL`
9. `MeasurementSystem`: `ROPANI_SYSTEM`, `BIGHA_SYSTEM`, `SQ_FT`, `SQ_METER`
10. `PropertyMediaType`: `IMAGE`, `FLOOR_PLAN`
11. `MediaProcessingStatus`: `PENDING`, `PROCESSED`, `FAILED`
12. `MediaModerationStatus`: `PENDING`, `APPROVED`, `REJECTED`
13. `PropertyDocumentType`: `LALPURJA`, `OWNERSHIP_DEED`, `CITIZENSHIP_ID`, `TAX_RECEIPT`, `BLUEPRINT_TRACE`, `AUTHORIZATION_LETTER`, `COMPANY_REG`, `OTHER`
14. `DocumentVerificationStatus`: `PENDING`, `VERIFIED`, `REJECTED`, `EXPIRED`
15. `ReviewDecision`: `APPROVED`, `REJECTED`, `CHANGES_REQUESTED`
16. `AssignmentScope`: `LISTING_VERIFICATION`, `LISTING_MANAGEMENT`, `DEAL_LEAD`, `INQUIRY_HANDLING`
17. `InquiryStatus`: `NEW`, `ACKNOWLEDGED`, `BROKER_ASSIGNED`, `SITE_VISIT_REQUESTED`, `IN_PROGRESS`, `CLOSED_CONVERTED`, `CLOSED_NOT_INTERESTED`, `SPAM_REJECTED`
18. `PublicLocationPrecision`: `NONE`, `EXACT_OPTED_IN`, `WARD_BOUNDED_APPROXIMATE`, `MUNICIPALITY_APPROXIMATE`
19. `OutboxEventStatus`: `PENDING`, `PROCESSING`, `DELIVERED`, `CANCELLED`, `FAILED`
20. `PropertyOutboxEventType`: `LISTING_EXPIRY_REMINDER_14D`, `LISTING_EXPIRY_REMINDER_7D`, `LISTING_EXPIRED`

### Key Model Specifications, Relations & SQL Constraints

1. **`PropertyType`** (`app.property_types`)
   - `id` (`UUID` PK), `code` (`VARCHAR(60)` unique), `nameEn`, `nameNe`, `category` (`PropertyCategory`), `requiresLandMeasurement` (`Boolean @default(true)`), `requiresBuiltUpMeasurement` (`Boolean @default(false)`), `isActive` (`Boolean @default(true)`), `sortOrder` (`Int`), timestamps.
   - Trigger `trg_property_types_protect_referenced_config()` (`BEFORE UPDATE`) blocks changing `requires_land_measurement`, `requires_built_up_measurement`, `category`, or `code` when referenced by any `Property`.

2. **`Property`** (`app.properties`)
   - Identity & Ownership: `id` (`UUID` PK), `propertyCode` (`VARCHAR(32)` unique), `slug` (`VARCHAR(180)` unique), `ownerUserId` (`@relation("PropertyOwner", Restrict)`), `createdByUserId` (`@relation("PropertyCreatedBy", Restrict)`), `branchId` (`Restrict`), `propertyTypeId` (`Restrict`), optional `address` (`PropertyAddress?`).
   - Pricing & Terms: `title`, `titleNe?`, `description`, `descriptionNe?`, `purpose`, `askingPriceNpr` (`Decimal(16, 2)`), `priceUnit`, `isNegotiable`, `rentalPeriod?`, `paymentFrequency?`, `securityDepositNpr?`, `minimumLeaseMonths?`.
   - Measurements & Specs: `canonicalAreaSqMeters` (`Decimal(18, 6)`), `derivedAreaSqFeet` (`Decimal(18, 4)`), `areaDisplaySummary` (`VARCHAR(120)`), `builtUpAreaSqFeet` (`Decimal(18, 4)?`), `builtUpAreaSqMeters` (`Decimal(18, 6)?`), `carpetAreaSqFeet` (`Decimal(18, 4)?`), `bedrooms?`, `bathrooms?`, `floors?`, `roadWidthFeet?`, `facingDirection?`.
   - Lifecycle, Expiry Outbox Tracking, Showcase & Concurrency:
     - `publicationStatus`, `transactionStatus`, `submittedAt`, `submittedByUserId?` (`@relation("PropertySubmittedBy", Restrict)`), `approvedAt`, `approvedByUserId?` (`@relation("PropertyApprovedBy", Restrict)`), `approvedReviewId?` (`@relation("PropertyApprovedReview", Restrict)` — paired with composite FK `(id, approved_review_id)` $\to$ `app.property_reviews(property_id, id)` `ON DELETE RESTRICT`), `publishedAt`, `publishedByUserId?` (`@relation("PropertyPublishedBy", Restrict)`).
     - `expiresAt` (`DateTime?`), `expiryCycleSeq` (`Int @default(0)`), `expiryReminder14dQueuedAt` (`DateTime?`), `expiryReminder7dQueuedAt` (`DateTime?`).
     - `soldAt` (`DateTime?`), `publicSoldMonth` (`VARCHAR(7)?` — `YYYY-MM`, `01..12` in `Asia/Kathmandu`), `leasedAt` (`DateTime?`), `allowPublicSoldShowcase` (`Boolean @default(true)`).
     - `isFeatured` (`Boolean @default(false)`), `featuredRank?`, `featuredUntil?`, `hideExactPinPublicly` (`Boolean @default(true)`), `version` (`Int @default(1)`), `deletedAt?`, `deletedByUserId?` (`@relation("PropertyDeletedBy", Restrict)`), `deletionReason?`, timestamps.
   - **SQL Constraints & Triggers on `app.properties`:**
     - `CHECK (asking_price_npr > 0)` & `CHECK (canonical_area_sq_meters >= 0)`
     - `CHECK (built_up_area_sq_feet IS NULL OR built_up_area_sq_feet > 0)` & `CHECK (built_up_area_sq_meters IS NULL OR built_up_area_sq_meters > 0)` & `CHECK (carpet_area_sq_feet IS NULL OR carpet_area_sq_feet > 0)`
     - `CHECK (canonical_area_sq_meters > 0 OR price_unit IN ('TOTAL','PER_MONTH','PER_YEAR','PER_TERM'))`
     - `CHECK (expiry_cycle_seq >= 0)` & `CHECK (publication_status <> 'PUBLISHED' OR (expiry_cycle_seq >= 1 AND published_at IS NOT NULL AND published_by_user_id IS NOT NULL AND (transaction_status = 'SOLD' OR expires_at IS NOT NULL)))`
     - `CHECK ((purpose = 'SALE' AND rental_period IS NULL AND payment_frequency IS NULL AND security_deposit_npr IS NULL AND minimum_lease_months IS NULL AND price_unit NOT IN ('PER_MONTH','PER_YEAR','PER_TERM')) OR (purpose IN ('RENT','LEASE') AND rental_period IS NOT NULL AND payment_frequency IS NOT NULL AND price_unit IN ('PER_MONTH','PER_YEAR','PER_TERM','TOTAL')))`
     - Exhaustive Reachable `(publication_status, transaction_status)` `CHECK`:
       ```sql
       CHECK (
         (publication_status IN ('DRAFT','SUBMITTED','UNDER_REVIEW','REJECTED') AND transaction_status = 'NONE')
         OR (publication_status = 'APPROVED' AND transaction_status = 'AVAILABLE')
         OR (publication_status = 'PUBLISHED' AND transaction_status IN ('AVAILABLE','IN_NEGOTIATION','UNDER_OFFER','SOLD'))
         OR (publication_status = 'PAUSED' AND transaction_status IN ('AVAILABLE','IN_NEGOTIATION','UNDER_OFFER'))
         OR (publication_status = 'WITHDRAWN' AND transaction_status IN ('OFF_MARKET','SOLD','LEASED'))
         OR (publication_status = 'EXPIRED' AND transaction_status = 'OFF_MARKET')
       )
       ```
     - `CHECK (NOT (publication_status IN ('APPROVED','PUBLISHED','PAUSED') AND (approved_at IS NULL OR approved_by_user_id IS NULL OR approved_review_id IS NULL)))`
     - `CHECK (NOT (publication_status IN ('DRAFT','SUBMITTED','UNDER_REVIEW','REJECTED') AND approved_review_id IS NOT NULL))`
     - Composite FK `(id, approved_review_id)` $\to$ `app.property_reviews(property_id, id)` (`MATCH SIMPLE`, `ON DELETE RESTRICT`) + trigger `trg_properties_validate_approved_review()` verifying `decision = 'APPROVED'` on the property's latest review cycle.
     - `CHECK (NOT (is_featured = true AND (publication_status <> 'PUBLISHED' OR transaction_status IN ('SOLD','LEASED','OFF_MARKET'))))`
     - `CHECK (NOT (purpose = 'SALE' AND transaction_status = 'LEASED'))` & `CHECK (NOT (purpose IN ('RENT','LEASE') AND transaction_status = 'SOLD'))`
     - `CHECK ((transaction_status = 'SOLD' AND sold_at IS NOT NULL AND public_sold_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND leased_at IS NULL) OR (transaction_status = 'LEASED' AND leased_at IS NOT NULL AND sold_at IS NULL AND public_sold_month IS NULL) OR (transaction_status NOT IN ('SOLD','LEASED') AND sold_at IS NULL AND leased_at IS NULL AND public_sold_month IS NULL))`
     - `CHECK ((deleted_at IS NULL AND deleted_by_user_id IS NULL AND deletion_reason IS NULL) OR (deleted_at IS NOT NULL AND deleted_by_user_id IS NOT NULL AND deletion_reason IS NOT NULL AND length(trim(deletion_reason)) > 0))`
     - `CHECK (NOT (deleted_at IS NOT NULL AND (publication_status IN ('SUBMITTED','UNDER_REVIEW','APPROVED','PUBLISHED','PAUSED') OR transaction_status IN ('IN_NEGOTIATION','UNDER_OFFER','SOLD','LEASED'))))`
     - **Deferrable Address Trigger:** `CONSTRAINT TRIGGER trg_properties_require_address_on_submitted AFTER INSERT OR UPDATE OF publication_status ON app.properties DEFERRABLE INITIALLY DEFERRED` (**Section 9.1**).
     - **Deferred Cross-Table Consent & Transfer Trigger:** `CONSTRAINT TRIGGER trg_properties_consent_integrity AFTER UPDATE OF owner_user_id, hide_exact_pin_publicly ON app.properties DEFERRABLE INITIALLY DEFERRED` (**Section 9.2**) unconditionally enforces that any `owner_user_id` change clears prior consent/approval fields, resets `hide_exact_pin_publicly = true`, and revokes `EXACT_OPTED_IN`.
     - Partial indexes: `(publication_status, transaction_status, branch_id) WHERE deleted_at IS NULL`, `(is_featured, featured_rank) WHERE publication_status = 'PUBLISHED' AND is_featured = true AND deleted_at IS NULL`, `(expires_at) WHERE publication_status IN ('PUBLISHED','PAUSED') AND transaction_status = 'AVAILABLE' AND deleted_at IS NULL`, `(publication_status, transaction_status, allow_public_sold_showcase) WHERE publication_status = 'PUBLISHED' AND transaction_status = 'SOLD' AND allow_public_sold_showcase = true AND deleted_at IS NULL`.

3. **`PropertyAddress`** (`app.property_addresses`) — **(Issues 2 & 3)**
   - Optional (`0..1`) relative to `Property` (`propertyId` `@unique`, `onDelete: Restrict`). **`propertyId` is strictly immutable after creation** (enforced by `BEFORE UPDATE` inside `trg_property_addresses_sync_geometry()`).
   - Administrative fields (validated by SQL `CHECK`s): non-empty trimmed `province`, `district`, `municipality`, `toleLocality`, `wardNumber BETWEEN 1 AND 35`, optional `landmark?`, `privateStreetNote?`.
   - Exact Internal Coordinates (Optional): `exactLatitude` (`Decimal(10, 7)?`), `exactLongitude` (`Decimal(10, 7)?`), `exactLocation` (`Unsupported("geometry(Point, 4326)")?` + partial `GIST` index).
   - Exact Disclosure Consent & Admin Authorization:
     - `exactLocationDisclosureConsentAt` (`DateTime?`), `exactLocationDisclosureConsentByUserId` (`UUID?`, `@relation("AddressConsentBy", Restrict)`)
     - `exactLocationDisclosureApprovedAt` (`DateTime?`), `exactLocationDisclosureApprovedByUserId` (`UUID?`, `@relation("AddressDisclosureApprovedBy", Restrict)`)
   - Public Coordinates & Metadata: `publicLatitude?`, `publicLongitude?`, `publicLocation?` (`GIST`), `publicRadiusMeters?`, `publicPrecision` (`PublicLocationPrecision @default(NONE)`), `isAdministrativeReferencePin` (`Boolean @default(false)`).
   - **Triggers & `CHECK`s (Complete Contract in Section 9):**
     - **Immediate Trigger (`trg_property_addresses_sync_geometry()`, `BEFORE INSERT OR UPDATE ON app.property_addresses`):** Enforces `property_id` immutability on `UPDATE`, validates administrative strings/ward bounds and coordinates, synchronizes `SRID 4326` PostGIS `exact_location` and `public_location` from numeric coordinates on every `INSERT` and `UPDATE`, and rejects keeping prior consent/approval timestamps if `exact_latitude`/`exact_longitude` changed on `UPDATE`.
     - **Deferred Cross-Table & Lifecycle Constraint Triggers (`DEFERRABLE INITIALLY DEFERRED`):** `trg_property_addresses_require_on_non_draft` (`AFTER INSERT OR UPDATE OR DELETE ON app.property_addresses`) and `trg_property_addresses_consent_integrity` (`AFTER INSERT OR UPDATE ON app.property_addresses`, paired with `trg_properties_consent_integrity` on `app.properties`) verify final committed state across both tables (`consent_by_user_id = Property.owner_user_id`, `EXACT_OPTED_IN <=> hide_exact_pin_publicly = false`, non-draft address existence).
     - Single-row SQL `CHECK` constraints: `ward_number BETWEEN 1 AND 35`, non-empty trimmed administrative strings, paired NULL/Nepal bounds (`26.0..30.6`, `80.0..88.3`), and bi-directional 4-precision matrix (`NONE`, `EXACT_OPTED_IN`, `WARD_BOUNDED_APPROXIMATE`, `MUNICIPALITY_APPROXIMATE`) with all consent/approval pairing checks.

4. **`LandParcel`** (`app.land_parcels`)
   - `id`, `propertyId` (`Restrict`), `parcelLabel`, `measurementSystem`, preserved fields (`ropani/aana/paisa/daam`, `bigha/kattha/dhur`, `enteredAreaValue`), `canonicalAreaSqMeters` (`Decimal(18, 6)`), `derivedAreaSqFeet` (`Decimal(18, 4)`), optional `sheetNumber?`, `kittaNumber?` — validated via Section 5.A matrix + SQL `CHECK`.

5. **`Amenity`** & **`PropertyAmenity`** (`app.amenities`, `app.property_amenities`) — `Restrict`.

6. **`PropertyMedia`** (`app.property_media`)
   - Private Staging: `stagingBucket`, `stagingObjectKey` (unique).
   - Private Clean Vault (zero anonymous S3 ACL): `cleanBucket` (`VARCHAR(100)?`), `cleanObjectKey` (`VARCHAR(500)?` unique).
   - **Active Promotion Lease Fields:** `pendingCleanObjectKey` (`VARCHAR(500)?` unique), `promotionToken` (`UUID?`), `promotionLeaseExpiresAt` (`DateTime?`).
   - Processing & Moderation: `processingStatus` (`@default(PENDING)`), `moderationStatus` (`@default(PENDING)`), `moderatedByUserId?`, `moderatedAt?`, `moderationNote?`, `exifStripped` (`@default(false)`), `isCover` (`@default(false)`), `sortOrder` (`@default(0)`), `altText?`, `deletedAt?`.
   - Bi-directional Clean-Vault `CHECK` + Promotion-Lease `CHECK` + partial unique index `UNIQUE (property_id) WHERE is_cover = true AND deleted_at IS NULL`.

7. **`PropertyDocument`** (`app.property_documents`) — private bucket (`Restrict`).

8. **`PropertyReview`** (`app.property_reviews`)
   - `id`, `propertyId` (`Restrict`), `cycleNumber`, `previousReviewId?`, `assignedReviewerUserId?`, `decidedByUserId?`, `decision` (`ReviewDecision?`), `internalNotes?`, `decisionReason?`, `decidedAt?`, `closedAt?`, `closedReason?`.
   - `UNIQUE (propertyId, id)` & `UNIQUE (propertyId, cycleNumber)`, mutual-exclusion `CHECK`s, `decisionReason` check for `REJECTED` and `CHANGES_REQUESTED`, and `trg_property_reviews_immutable_decision()`.

9. **`PropertyStatusHistory`** (`app.property_status_history`) — `actorType` (`USER | SYSTEM`), nullable `changedByUserId`, `systemActorCode`, mutual-exclusivity `CHECK`, append-only trigger.

10. **`BrokerAssignment`** (`app.broker_assignments`)
    - Partial unique indexes `UNIQUE (inquiry_id) WHERE is_active = true AND scope = 'INQUIRY_HANDLING'` and `UNIQUE (property_id, scope) WHERE is_active = true AND inquiry_id IS NULL`.
    - `is_active`/`unassigned_*` and `scope`/`inquiry_id` `CHECK`s, inquiry/property consistency trigger, and `trg_broker_assignments_immutable_history()`.

11. **`PropertyInquiry`** (`app.property_inquiries`)
    - `OPEN_INQUIRY_STATUSES = ('NEW', 'ACKNOWLEDGED', 'BROKER_ASSIGNED', 'SITE_VISIT_REQUESTED', 'IN_PROGRESS')`; partial unique index `UNIQUE (property_id, buyer_user_id) WHERE status IN ('NEW','ACKNOWLEDGED','BROKER_ASSIGNED','SITE_VISIT_REQUESTED','IN_PROGRESS')`.

12. **`NotificationOutbox`** (`app.notification_outbox`)
    - `id`, `idempotencyKey` (unique), `propertyId` (`Restrict`), `recipientUserId` (`Restrict`), `eventType`, `expiryCycleSeq`, `payloadJson`, `status`, `queuedAt`, `processingStartedAt?`, `processingToken?` (`UUID`), `nextAttemptAt?`, `deliveredAt?`, `cancelledAt?`, `cancelledReason?`, `failedAt?`, `attemptCount`, `providerMessageId?`, `lastError?`.
    - Complete 5-state `CHECK` invariant coupling `PENDING`, `PROCESSING`, `DELIVERED`, `CANCELLED`, and `FAILED` timestamps and `processingToken`.

---

## 5. Measurement Matrix, Canonical Area & `Property.version` Semantics

### A. Complete `LandParcel` Measurement Validation Matrix

- **Decimal Engine:** `decimal.js` (`precision = 28`, `rounding = Decimal.ROUND_HALF_UP`). No IEEE-754 floating-point math.
- **Exact Constants:** `1 sq ft = 0.09290304 m²`; `1 Ropani = 5476 sq ft`; `1 Bigha = 72900 sq ft`. Overflow inputs rejected (`400 Bad Request`); unit-only types (`requiresLandMeasurement = false AND requiresBuiltUpMeasurement = true`) forbid `LandParcel`s.

| `measurementSystem` | Required (`NOT NULL`)                | Optional                     | Must Be `NULL`                                        | Lower/Upper Sub-Unit Bounds & Scales                                                                                     | Authoritative Calculation (`decimal.js` `28, ROUND_HALF_UP`)                                                                        |
| ------------------- | ------------------------------------ | ---------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| **`ROPANI_SYSTEM`** | `ropani`, `aana`, `paisa`, `daam`    | `sheetNumber`, `kittaNumber` | `bigha`, `kattha`, `dhur`, `enteredAreaValue`         | `ropani >= 0` (`Int`); `aana IN [0, 15]`; `paisa IN [0, 3]`; `daam IN [0.00, 3.99]` (`Decimal(6,2)`, `< 4`); total `> 0` | `sqFt = ((ropani*256 + aana*16 + paisa*4 + daam) * 5476 / 256)` (`Decimal(18,4)`); `sqMeters = sqFt * 0.09290304` (`Decimal(18,6)`) |
| **`BIGHA_SYSTEM`**  | `bigha`, `kattha`, `dhur`            | `sheetNumber`, `kittaNumber` | `ropani`, `aana`, `paisa`, `daam`, `enteredAreaValue` | `bigha >= 0` (`Int`); `kattha IN [0, 19]`; `dhur IN [0.00, 19.99]` (`Decimal(6,2)`, `< 20`); total `> 0`                 | `sqFt = ((bigha*400 + kattha*20 + dhur) * 72900 / 400)` (`Decimal(18,4)`); `sqMeters = sqFt * 0.09290304` (`Decimal(18,6)`)         |
| **`SQ_FT`**         | `enteredAreaValue` (`Decimal(18,4)`) | `sheetNumber`, `kittaNumber` | `ropani`..`daam`, `bigha`..`dhur`                     | `enteredAreaValue > 0`                                                                                                   | `derivedAreaSqFeet = enteredAreaValue`; `canonicalAreaSqMeters = enteredAreaValue * 0.09290304` (`Decimal(18,6)`)                   |
| **`SQ_METER`**      | `enteredAreaValue` (`Decimal(18,4)`) | `sheetNumber`, `kittaNumber` | `ropani`..`daam`, `bigha`..`dhur`                     | `enteredAreaValue > 0`                                                                                                   | `canonicalAreaSqMeters = enteredAreaValue` (`Decimal(18,6)`); `derivedAreaSqFeet = enteredAreaValue / 0.09290304` (`Decimal(18,4)`) |

### B. `Property` Aggregate Area & Single Source of Truth

| `(requiresLandMeasurement, requiresBuiltUpMeasurement)` | Required Submission Inputs                                     | Authoritative `Property.canonicalAreaSqMeters`                                                           | Area-Based `PriceUnit` Semantics                                                                |
| ------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `(true, false)`                                         | `>= 1` `LandParcel` required                                   | `SUM(LandParcel.canonicalAreaSqMeters)`                                                                  | Land area (`PER_ROPANI`..`PER_SQ_METER`) prices against `canonicalAreaSqMeters`.                |
| `(false, true)`                                         | `builtUpAreaSqFeet` (or `carpetAreaSqFeet`) `> 0`; `0` parcels | `builtUpAreaSqMeters` (or `carpetAreaSqMeters` if built-up absent)                                       | Unit area (`PER_SQ_FT`/`PER_SQ_METER`); Hill/Terai land price units disallowed.                 |
| `(true, true)`                                          | **Both** `>= 1` `LandParcel` **and** `builtUpAreaSqFeet > 0`   | `SUM(LandParcel.canonicalAreaSqMeters)` (**land only**; `builtUpAreaSqMeters` independent, never summed) | `TOTAL` allowed; land units price against `canonicalAreaSqMeters`, avoiding double-counting.    |
| `(false, false)`                                        | Both optional (`0` allowed $\to$ `canonicalAreaSqMeters = 0`)  | Optional `LandParcel` sum (else optional `builtUpAreaSqMeters`; else `0`; never both summed)             | When `0`, `CHECK` requires non-area `PriceUnit` (`TOTAL`, `PER_MONTH`, `PER_YEAR`, `PER_TERM`). |

### C. `Property.version` Single-Increment & Media Workflow Matrix

Incrementing `Property.version` is strictly an optimistic-concurrency counter for logical mutations and **does not imply reapproval** by itself. Every logical request increments `Property.version` **exactly once (`+1`)** via the outer parent-locked `Property` transaction (`SELECT ... FOR UPDATE`).

| Operation                                                                                                                                | Actor / Type                         | Increments `Property.version` (`+1`)? | Triggers Reapproval (`APPROVED`/`PUBLISHED`/`PAUSED` $\to$ `DRAFT`)?                                                                                     | Lock Order & Concurrency Rule                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **Media Upload Presign**                                                                                                                 | Pre-upload URL prep                  | **No**                                | No                                                                                                                                                       | Validates ownership/branch & blocks active deals/`SOLD`/`LEASED`                             |
| **Media Upload Registration** (`POST .../media`)                                                                                         | User/Business Mutation               | **Yes (`+1`)**                        | **Yes** (if `APPROVED`/`PUBLISHED`/`PAUSED` & `AVAILABLE`; `409` if active deal/`SOLD`/`LEASED`)                                                         | `Property FOR UPDATE` $\to$ `PropertyMedia` (`expectedVersion`)                              |
| **Background Processing** (`PENDING -> PROCESSED \| FAILED`, EXIF strip, thumbnail/dimensions, storage verify, processing retry/cleanup) | Background System Job                | **No** _(excluded)_                   | **No**                                                                                                                                                   | Locks `PropertyMedia FOR UPDATE` only; avoids draft `409` collisions                         |
| **Media Promotion Step 1 (Lease Reserve / Renewal)**                                                                                     | Internal Pre-Copy TX1                | **No** _(lease setup)_                | **No**                                                                                                                                                   | **`Property FOR UPDATE` $\to$ `PropertyMedia FOR UPDATE`**                                   |
| **Media Promotion Step 4 (Moderation `APPROVED`)**                                                                                       | Moderation Business Mutation (`TX2`) | **Yes (`+1`)**                        | **No** (never restores or auto-approves `Property`)                                                                                                      | **`Property FOR UPDATE` $\to$ `PropertyMedia FOR UPDATE`** + `promotionToken` & lease check  |
| **Media Reorder (batch non-cover `sortOrder`) & Alt-Text Edit**                                                                          | Non-Material Business Mutation       | **Yes (`+1` once per request)**       | **No** _(blocked if `SOLD`/`LEASED`)_                                                                                                                    | `Property FOR UPDATE` $\to$ `PropertyMedia` (`expectedVersion`)                              |
| **Media Cover Change / Replacement / User Deletion**                                                                                     | Material Business Mutation           | **Yes (`+1` once per request)**       | **Yes** (if `APPROVED`/`PUBLISHED`/`PAUSED` & `AVAILABLE`; `409` if active deal/`SOLD`/`LEASED`)                                                         | `Property FOR UPDATE` $\to$ `PropertyMedia FOR UPDATE` (`expectedVersion`)                   |
| **Moderation Rejection of `PENDING` Item**                                                                                               | Moderation Business Mutation         | **Yes (`+1`)**                        | **No**                                                                                                                                                   | `Property FOR UPDATE` $\to$ `PropertyMedia FOR UPDATE`                                       |
| **Moderation Demotion/Rejection of `APPROVED` Item**                                                                                     | Material Moderation Mutation         | **Yes (`+1`)**                        | **Yes** (if `APPROVED`/`PUBLISHED`/`PAUSED` & `AVAILABLE` $\to$ `DRAFT`, clears approval/featured, clean-vault delete + CDN purge; `409` if active deal) | `Property FOR UPDATE` $\to$ `PropertyMedia FOR UPDATE`                                       |
| **Clean-Vault Orphan Reconciliation**                                                                                                    | Background Storage Hygiene           | **No** _(excluded)_                   | **No**                                                                                                                                                   | Acquires `Property FOR UPDATE` $\to$ `PropertyMedia FOR UPDATE` when clearing expired leases |
| **Buyer `PropertyInquiry` & `INQUIRY_HANDLING` Assignment**                                                                              | Buyer / Inquiry CRM                  | **No** _(excluded)_                   | **No**                                                                                                                                                   | Locks `Property FOR UPDATE` first without incrementing `Property.version`                    |

---

## 6. Sale / Rent / Lease Pricing Model

| `ListingPurpose` | Allowed `PriceUnit` Values                                                                | Required Pricing/Term Fields                                                                                             | Forbidden Fields (`NULL`)                                                      |
| ---------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `SALE`           | `TOTAL`, `PER_ROPANI`, `PER_AANA`, `PER_BIGHA`, `PER_KATTHA`, `PER_SQ_FT`, `PER_SQ_METER` | `askingPriceNpr`, `priceUnit`, `isNegotiable`                                                                            | `rentalPeriod`, `paymentFrequency`, `securityDepositNpr`, `minimumLeaseMonths` |
| `RENT`           | `PER_MONTH`, `PER_YEAR`, `PER_TERM`, `TOTAL`                                              | `askingPriceNpr`, `priceUnit`, `rentalPeriod`, `paymentFrequency` (optional: `securityDepositNpr`, `minimumLeaseMonths`) | —                                                                              |
| `LEASE`          | `PER_MONTH`, `PER_YEAR`, `PER_TERM`, `TOTAL`                                              | `askingPriceNpr`, `priceUnit`, `rentalPeriod`, `paymentFrequency` (optional: `securityDepositNpr`, `minimumLeaseMonths`) | —                                                                              |

---

## 7. Complete Lifecycle, `expiryCycleSeq`, Outbox Worker Recovery & Deal Completion

### A. Dual State Machine Diagram

```mermaid
stateDiagram-v2
    [*] --> DRAFT: Owner / Broker / Staff creates (NONE, expiryCycleSeq=0)
    DRAFT --> SUBMITTED: Owner or Verified-Auth Assisted Broker/Staff (4 prerequisites)
    SUBMITTED --> UNDER_REVIEW: Staff / Admin claims review (allocates PropertyReview cycle)
    UNDER_REVIEW --> APPROVED: Admin / SuperAdmin approves (AVAILABLE; >=1 APPROVED media)
    UNDER_REVIEW --> DRAFT: CHANGES_REQUESTED by Staff / Admin (closes review, returns to DRAFT)
    UNDER_REVIEW --> REJECTED: Admin / SuperAdmin rejects (NONE; closes review)
    UNDER_REVIEW --> WITHDRAWN: Owner / Admin withdraws (closes review atomically, OFF_MARKET)
    REJECTED --> DRAFT: Owner / Staff edits to fix
    APPROVED --> PUBLISHED: Admin / SuperAdmin publishes (AVAILABLE, expiryCycleSeq+1, expiresAt; >=1 APPROVED media)
    PUBLISHED --> PAUSED: Owner or Admin (retains AVAILABLE / IN_NEGOTIATION / UNDER_OFFER)
    PAUSED --> PUBLISHED: Admin / SuperAdmin ONLY if expiresAt > now and approvedReviewId valid (no cycle bump)
    PAUSED --> EXPIRED: SYSTEM job or expired resume check (strictly AVAILABLE & expiresAt <= now -> OFF_MARKET + LISTING_EXPIRED)
    PAUSED --> PUBLISHED: Admin closes SALE active deal (IN_NEGOTIATION/UNDER_OFFER -> SOLD, if showcase opt-in)
    PAUSED --> WITHDRAWN: Admin closes SALE deal (SOLD, opt-out) OR closes RENT/LEASE deal (LEASED)
    PUBLISHED --> DRAFT: Material Edit / Media Demotion (strictly AVAILABLE; clears approval)
    APPROVED --> DRAFT: Material Edit / Media Demotion (strictly AVAILABLE; clears approval)
    PAUSED --> DRAFT: Material Edit / Media Demotion (strictly AVAILABLE; clears approval)
    SUBMITTED --> WITHDRAWN: Owner / Admin withdraws (OFF_MARKET)
    APPROVED --> WITHDRAWN: Owner / Admin withdraws (OFF_MARKET)
    PUBLISHED --> WITHDRAWN: Owner / Admin withdraws (AVAILABLE->OFF_MARKET; or unpublishes SOLD / closes LEASED)
    PAUSED --> WITHDRAWN: Owner / Admin withdraws (AVAILABLE->OFF_MARKET)
    PUBLISHED --> EXPIRED: SYSTEM job (strictly AVAILABLE & expiresAt <= now -> OFF_MARKET + LISTING_EXPIRED)
    EXPIRED --> DRAFT: Owner / Staff reopens for renewal (mandatory before submit; no cycle bump)
```

### B. Deterministic `expiryCycleSeq` Rules (Zero Double Increments)

- Initializes at **`0`** on `DRAFT` creation.
- **Increments (`+1`) ONLY in two exact transitions:**
  1. **`APPROVED -> PUBLISHED`:** Increments `expiryCycleSeq += 1`, initializes fresh `publishedAt`, `expiresAt`, and clears `expiryReminder14dQueuedAt = NULL`, `expiryReminder7dQueuedAt = NULL`.
  2. **Post-Deal Cancellation Expiry Extension (`IN_NEGOTIATION | UNDER_OFFER -> AVAILABLE`) ONLY when `expiresAt < now() + interval '14 days'`:** Sets `expiresAt = GREATEST(expiresAt, now() + interval '14 days')`, increments `expiryCycleSeq += 1`, and clears `expiryReminder14dQueuedAt = NULL`, `expiryReminder7dQueuedAt = NULL`.
- Never increments on `EXPIRED`, `EXPIRED -> DRAFT`, `SUBMITTED`, `UNDER_REVIEW`, `CHANGES_REQUESTED`, `APPROVED`, `PAUSED`, `PAUSED -> PUBLISHED`, `SOLD`, `LEASED`, or internal helper calls.

### C. `NotificationOutbox` Concurrency, Audit Policy & Provider-Acceptance Recovery (Issue 5)

1. **Disjoint Phase 3.3 Scheduler Order (`LISTING_EXPIRY_JOB`):**
   - **Step 1 — Expire Overdue Listings:** Lock eligible `publicationStatus IN ('PUBLISHED', 'PAUSED') AND transactionStatus = 'AVAILABLE' AND expiresAt <= now() AND deletedAt IS NULL` rows `FOR UPDATE` $\to$ `EXPIRED / OFF_MARKET`, `version + 1`, `PropertyStatusHistory` (`SYSTEM`, `LISTING_EXPIRY_JOB`), cancel `PENDING` `14D`/`7D` outbox rows, insert `LISTING_EXPIRED` outbox row (`property:{id}:cycle:{seq}:expired`, `recipientUserId = ownerUserId`, `status = PENDING`), write `AuditLog`.
   - **Step 2 — Queue `7D` Reminders:** Strictly `PUBLISHED + AVAILABLE` where `expiresAt > now() AND expiresAt <= now() + 7d AND expiry_reminder_7d_queued_at IS NULL` (`property:{id}:cycle:{seq}:reminder:7d`).
   - **Step 3 — Queue `14D` Reminders:** Strictly `PUBLISHED + AVAILABLE` where `expiresAt > now() + 7d AND expiresAt <= now() + 14d AND expiry_reminder_14d_queued_at IS NULL` (`property:{id}:cycle:{seq}:reminder:14d`).

2. **Worker Claim, Concurrent Cancellation & Lease Ownership (`processingToken`):**
   - **Step A — Claim TX:** Generate `claimToken = randomUUID()`. Lock strictly `app.notification_outbox` via `FOR UPDATE SKIP LOCKED` for eligible `PENDING` or expired-lease `PROCESSING` (`processing_started_at <= now() - leaseSeconds`). Exhausted rows (`attemptCount >= MAX_OUTBOX_ATTEMPTS`) move directly to terminal `FAILED` (`failedAt = now()`). Valid claims transition `-> PROCESSING`, `processingStartedAt = now()`, `processingToken = claimToken`, `attemptCount + 1`, commit.
   - **Step B — Concurrent Cancellation:** Deal entry (`-> IN_NEGOTIATION | UNDER_OFFER`), withdrawal, or expiry locks `Property FOR UPDATE` first and cancels unclaimed `PENDING` rows (`status = 'CANCELLED'`). Because every worker update includes `WHERE id = $1 AND status = 'PROCESSING' AND processing_token = $claimToken`, **a stale worker can never overwrite an already `CANCELLED` or newer worker's row**.
   - **Step C — Pre-Dispatch Eligibility Validation (Confirmed Not Dispatched):**
     1. **Never hold PostgreSQL row locks across external provider HTTP calls.**
     2. Before calling the provider, the worker verifies its active `claimToken` (`status = 'PROCESSING' AND processing_token = $claimToken`) and re-reads current `Property` and Phase 2 `User` (`status = 'ACTIVE' AND deletedAt IS NULL AND (lockedUntil IS NULL OR lockedUntil <= now())`; `recipientUserId` fixed at creation, **never silently redirected**).
     3. A row already `CANCELLED` before dispatch is never dispatched. If `Property` or `User` became ineligible **before** external I/O starts, the worker executes conditional update `WHERE id = $1 AND status = 'PROCESSING' AND processing_token = $claimToken` $\to$ **`CANCELLED`** (`PRE_DISPATCH_ELIGIBILITY_FAILED` / `RECIPIENT_ACCOUNT_INELIGIBLE`) + `AuditLog`, making zero provider calls.
     4. Immediately before initiating the provider HTTP call, the worker records external dispatch initiation metadata (`lastDispatchedAttemptAt`, `lastDispatchedClaimToken` — _Phase 4 diagnostic proposal below_) so recovery workers can distinguish rows that never initiated external I/O from rows with uncertain provider acceptance. _(A local initiation timestamp never proves external acceptance or delivery.)_
   - **Step D — Four Dispatch Outcomes, Provider-Acceptance Uncertainty & Crash Recovery:**
     - Delivery operates strictly under an **at-least-once external model** (Phase 4 passes `Idempotency-Key = NotificationOutbox.idempotencyKey`; never claiming external exactly-once or guaranteed recall after acceptance). All database updates preserve the five existing `NotificationOutbox` statuses (`PENDING`, `PROCESSING`, `DELIVERED`, `CANCELLED`, `FAILED`) and require `WHERE id = $1 AND status = 'PROCESSING' AND processing_token = $claimToken`:
     - **Outcome 1 — Confirmed Not Dispatched:** Never reached provider I/O (pre-claim `CANCELLED` or pre-dispatch check failed before recording dispatch initiation) $\implies$ safely finalize **`CANCELLED`** (`AuditLog`).
     - **Outcome 2 — Provider Acceptance Confirmed (Including Cancellation Racing With Acceptance):** If the provider returns acceptance (`providerMessageId` / HTTP 2xx) — even if a concurrent transaction moved `Property` (`IN_NEGOTIATION`/`WITHDRAWN`/`EXPIRED`) mid-flight — acceptance is **irreversible** and must never be falsely recorded as `CANCELLED`. While owning `$claimToken`, the worker commits **`DELIVERED`** (`deliveredAt = now()`, `providerMessageId`) + operational notice / `AuditLog` (`OUTBOX_DELIVERED_DURING_CONCURRENT_STATE_CHANGE` if state concurrently changed).
     - **Outcome 3 — Confirmed Provider Rejection / Transient Failure:** Transient 429/5xx/network errors before acceptance retry as `PENDING` with bounded exponential backoff (`nextAttemptAt`) if `attemptCount < MAX_OUTBOX_ATTEMPTS` and listing remains eligible; permanent 4xx rejections or exhausted attempts transition to terminal **`FAILED`** (`failedAt = now()`, `AuditLog`).
     - **Outcome 4 — Worker Crash After Dispatch Initiation (Provider Acceptance Unknown):**
       When a worker crashes after initiating external I/O (local `lastDispatchedAttemptAt` recorded) and a replacement worker reclaims the expired `PROCESSING` lease (`claimToken2`, `attemptCount + 1`), the replacement worker **must NOT treat the expired lease as proof of non-delivery and must NOT silently mark the row `CANCELLED`!** Instead it branches strictly by **provider adapter capability**:
       1. **Adapter Supports Status Lookup (`supportsIdempotencyLookup = true`):** Query provider by the exact original `idempotencyKey`:
          - Provider confirms accepted $\implies$ commit **`DELIVERED`** (`deliveredAt = now()`, `providerMessageId`) unconditionally (even if property later changed state, logging `OUTBOX_RECONCILED_DELIVERED_AFTER_CRASH` in `AuditLog`).
          - Provider confirms rejected/not-received $\implies$ now confirmed unaccepted; if property became ineligible finalize **`CANCELLED`**, else retry if eligible.
       2. **Adapter Supports Idempotent Retry Only (`supportsIdempotentRetry = true`, No Lookup API):**
          - If `Property` & `User` remain eligible (`attemptCount < MAX_OUTBOX_ATTEMPTS`) $\implies$ re-dispatch using the **identical `idempotencyKey`** (relying on documented gateway deduplication TTL under at-least-once semantics) and commit **`DELIVERED`**.
          - If `Property` became ineligible (`IN_NEGOTIATION`/`WITHDRAWN`) $\implies$ do not re-send and **do not falsely record `CANCELLED`**; finalize conditionally (`WHERE id = $1 AND status = 'PROCESSING' AND processing_token = $claimToken2`) to **`FAILED`** (`failedAt = now()`, `lastError = 'UNCERTAIN_PRE_CRASH_DISPATCH_CANNOT_CANCEL_SAFELY'`) with structured alert + `AuditLog` (`OUTBOX_UNCERTAIN_DISPATCH_ESCALATED`).
       3. **Adapter Supports Neither Lookup Nor Idempotent Retry:**
          - Because acceptance is unknown and un-reconcilable, do not silently cancel or blindly duplicate; escalate conditionally (`WHERE id = $1 AND status = 'PROCESSING' AND processing_token = $claimToken2`) to **`FAILED`** (`failedAt = now()`, `lastError = 'PROVIDER_ACCEPTANCE_UNKNOWN_NO_RECONCILE_SUPPORT'`) + `AuditLog` (`OUTBOX_UNCERTAIN_DISPATCH_ESCALATED`) for operator inspection.
     - **Stale Worker Finalization (`rowCount === 0` Audit Policy):** Whenever conditional update (`WHERE id = $1 AND status = 'PROCESSING' AND processing_token = $claimToken`) updates zero rows (because the row was reclaimed under a newer token or already finalized/cancelled), the stale worker **aborts immediately**, never retries or overwrites, and logs **`OUTBOX_STALE_FINALIZATION_ABORTED`** solely as a **structured application operational log + metric counter** (NOT `SecurityEvent` and NOT `AuditLog`, preserving append-only compliance semantics without routine contention noise), correlated with `outboxId`, `propertyId`, `expiryCycleSeq`, `attemptCount`, `claimToken`, and `eventType`.
     - **Phase 4 Operational Metadata Proposal (Not Implemented in Phase 3):** Without altering the Phase 3 5-state `NotificationOutbox` model, Phase 4 worker migration may add `lastDispatchedAttemptAt` (`DateTime?`), `lastDispatchedClaimToken` (`UUID?`), and `providerDedupeTtlSeconds` / adapter capability metadata (`supportsIdempotencyLookup`, `supportsIdempotentRetry`) to separate dispatch intent, local HTTP initiation, confirmed acceptance, unknown acceptance, and confirmed rejection cleanly.

### D. `PAUSED` Deal Completion, Expired Renewal & Paused Resumption

- **`PAUSED` Deal Completion:** `PAUSED + (IN_NEGOTIATION | UNDER_OFFER)` closes directly without resuming to `AVAILABLE`: `PUBLISHED + SOLD` (when `allowPublicSoldShowcase = true` per Section 8.C) or `WITHDRAWN + SOLD` (opt-out) for `SALE`; `WITHDRAWN + LEASED` for `RENT`/`LEASE`.
- **`EXPIRED` Renewal:** Mandatory `POST /api/v1/properties/:id/reopen` (`EXPIRED -> DRAFT`, `OFF_MARKET -> NONE`), then full review/publish (`expiryCycleSeq + 1`).
- **`PAUSED` Resumption (`PAUSED -> PUBLISHED`):** Rejects `409 Conflict` if `expiresAt <= now()`, requiring `PAUSED -> EXPIRED` (when `AVAILABLE`) and renewal.

---

## 8. Private Documents, Lease-Safe Media Promotion & Authoritative Public Visibility Contract

### A. Private Document Authorization Matrix (60s Signed URLs)

Document metadata (`GET /api/v1/properties/:id/documents`) and 60-second signed GET URLs (`POST /api/v1/properties/:id/documents/:docId/access-url`, up to 60s unrevocable window once issued) are separated and audited (`AuditLog`: `PROPERTY_DOCUMENT_ACCESS_URL_ISSUED`; unauthorized attempts write `SecurityEvent`).

| Role / Actor                 | View Metadata                 | Upload / Replace                                                                                         | Verify                                                                                                | Signed File URL                                    |
| ---------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| **Public / Other Customers** | **DENY**                      | **DENY**                                                                                                 | **DENY**                                                                                              | **DENY**                                           |
| **Property Owner**           | **ALLOW** (own)               | **ALLOW** (`DRAFT`/`REJECTED`; reapproval if `AVAILABLE` active; blocked if active deal/`SOLD`/`LEASED`) | **DENY**                                                                                              | **ALLOW** (own; `AuditLog`)                        |
| **Assigned Broker**          | **ALLOW** (assigned + branch) | **ALLOW** (assisting `DRAFT`/`REJECTED` + branch)                                                        | **DENY**                                                                                              | **ALLOW** (active assignment + branch; `AuditLog`) |
| **Authorized `STAFF`**       | **ALLOW** (branch)            | **ALLOW** (assisting `DRAFT`/`REJECTED` + branch)                                                        | **ALLOW** (branch; `verifiedByUserId !== uploadedByUserId/createdByUserId` on `AUTHORIZATION_LETTER`) | **ALLOW** (branch; `AuditLog`)                     |
| **`ADMIN` / `SUPER_ADMIN`**  | **ALLOW** (branch / global)   | **ALLOW** (branch / global)                                                                              | **ALLOW** (branch / global)                                                                           | **ALLOW** (branch / global; `AuditLog`)            |

### B. Lease-Safe 6-Step Media Promotion & Orphan Reconciliation Protocol (Issues 1 & 4)

All media buckets (`stagingBucket` and `cleanBucket`) remain **strictly private**. Storage copy/head/delete I/O never runs inside DB row locks.

1. **Step 1 — Start Promotion (`TX1`, Strict Parent-First Lock Order):**
   Acquire **`SELECT ... FROM app.properties WHERE id = $1 FOR UPDATE`** FIRST $\to$ **`SELECT ... FROM app.property_media WHERE id = $2 FOR UPDATE`** SECOND. Validate parent lifecycle & transaction status (`Property.deletedAt IS NULL`, `Property.publicationStatus NOT IN ('WITHDRAWN', 'EXPIRED')`, `Property.transactionStatus NOT IN ('IN_NEGOTIATION', 'UNDER_OFFER', 'SOLD', 'LEASED')`) and media readiness (`media.processingStatus = 'PROCESSED'`, `media.exifStripped = true`, `media.deletedAt IS NULL`, `media.moderationStatus = 'PENDING'`). If an unexpired lease is already active (`promotionLeaseExpiresAt > now()`), abort with `409 Conflict` (`MEDIA_PROMOTION_IN_PROGRESS`). Generate `promoToken = randomUUID()`, unique `targetKey = "clean/{propertyId}/{mediaId}/{promoToken}.{ext}"`, set `pendingCleanObjectKey = targetKey`, `promotionToken = promoToken`, `promotionLeaseExpiresAt = now() + leaseSeconds` (`PROPERTY_MEDIA_PROMOTION_LEASE_SECONDS`, e.g. `300s`), and commit **TX1 without incrementing `Property.version`**.
2. **Step 2 — Copy Object (No DB Lock Held):** Copy `stagingBucket -> cleanBucket/targetKey` via `ObjectStoragePort.copyObject` (tagging `promotion-token: promoToken`). _(Long copies may renew lease via the same parent-first transaction `Property FOR UPDATE -> PropertyMedia FOR UPDATE WHERE id = $mediaId AND promotion_token = $promoToken AND promotion_lease_expires_at > now()`, without incrementing `Property.version`.)_
3. **Step 3 — Verify Object:** Validate copied object size and integrity via `ObjectStoragePort.headObject`.
4. **Step 4 — Commit DB Reference (`TX2`) & Step 5 — Finalize Tracking:**
   Acquire **`Property FOR UPDATE`** FIRST $\to$ **`PropertyMedia FOR UPDATE`** SECOND. Verify parent eligibility (`Property.deletedAt IS NULL`, `publicationStatus NOT IN ('WITHDRAWN','EXPIRED')`, `transactionStatus NOT IN ('IN_NEGOTIATION','UNDER_OFFER','SOLD','LEASED')`), `media.deletedAt IS NULL`, **`media.promotionToken === promoToken`**, and **`media.promotionLeaseExpiresAt > now()`** (abort cleanly if expired, cleared, deleted, or superseded). Commit `moderationStatus = 'APPROVED'`, `cleanBucket`, `cleanObjectKey = targetKey`, `moderatedByUserId`, `moderatedAt = now()`, clear `pendingCleanObjectKey = NULL`, `promotionToken = NULL`, `promotionLeaseExpiresAt = NULL`, and increment **`Property.version + 1`** once.
5. **Step 6 — Failed Promotion Cleanup & Lock-Guarded Two-Pass Reconciliation:**
   - **On Copy/Verify/TX2 Failure:** Run compensating `deleteObject(cleanBucket, targetKey)` and conditional pending cleanup (`Property FOR UPDATE -> PropertyMedia FOR UPDATE WHERE id = $mediaId AND promotion_token = $promoToken`).
   - **Concurrency-Safe Reconciliation Algorithm (Pass A + Pass B):**
     - **Pass A — Expired-Lease DB Candidates:** Query candidate `PropertyMedia` rows with `pending_clean_object_key IS NOT NULL AND promotion_lease_expires_at <= now()`. For each candidate `(candidateId, candidatePropertyId, candidateKey, candidateToken)`:
       1. Acquire **`Property FOR UPDATE`** FIRST, then **`PropertyMedia FOR UPDATE`** SECOND.
       2. Re-read `cleanObjectKey`, `pendingCleanObjectKey`, `promotionToken`, and `promotionLeaseExpiresAt` under lock. Confirm `cleanObjectKey IS DISTINCT FROM candidateKey`, **`pendingCleanObjectKey === candidateKey`**, **`promotionToken === candidateToken`**, and **`promotionLeaseExpiresAt <= now()`**. (If the lease was renewed, replaced by a newer `promoToken2`, or finalized into `cleanObjectKey`, abort cleanup and **skip deletion**.)
       3. Execute conditional clear inside the locked transaction (`WHERE id = $candidateId AND property_id = $candidatePropertyId AND pending_clean_object_key = $candidateKey AND promotion_token = $candidateToken AND promotion_lease_expires_at <= now() AND (clean_object_key IS NULL OR clean_object_key <> $candidateKey)` setting `pendingCleanObjectKey = NULL`, `promotionToken = NULL`, `promotionLeaseExpiresAt = NULL`).
       4. **If `rowCount === 0`, skip storage deletion.** Otherwise **commit DB transaction BEFORE deleting the storage object**.
       5. Delete `candidateKey` from `cleanBucket` via idempotent `ObjectStoragePort.deleteObject`; on transient storage failure, log alert (`CLEAN_VAULT_ORPHAN_DELETE_FAILED`) so Pass B retries safely.
     - **Pass B — Unreferenced Storage Keys (Never Referenced or Already Cleared in DB):** List `cleanBucket` keys older than an initial hygiene window (grace buffer avoids querying brand-new uploads; **never relied upon alone for race safety**). Confirm no `app.property_media` row has `clean_object_key = key` OR `pending_clean_object_key = key` (acquiring `Property FOR UPDATE -> PropertyMedia FOR UPDATE` if `mediaId` is parsed from the key prefix), then run idempotent `deleteObject(cleanBucket, key)`. _(Because an active, renewed, or replaced promotion always holds a matching `pendingCleanObjectKey` + unexpired lease or committed `cleanObjectKey`, reconciliation **never** deletes a valid in-progress or approved asset.)_
6. **Demotion / Rejection of Approved Media:** Blocked (`409 Conflict`) during active deals/`SOLD`/`LEASED` (including `PAUSED`). On `AVAILABLE` active/paused listings, atomically sets `REJECTED`, clears `cleanBucket/Key = NULL`, reverts `Property` to `DRAFT / NONE` (`approvedReviewId = NULL`, `isFeatured = false`, `version + 1`), deletes S3 object post-commit, and dispatches CDN purge.

### C. Authoritative Public Visibility & Showcase Policy (Issue 6)

This single policy governs **every** public search, map, featured, showcase, detail, and public media endpoint across Phase 3:

1. **Exact Public Eligibility Predicates:**
   - **`ELIGIBLE_ACTIVE_MARKETPLACE` (`GET /properties`, `GET /properties/map`, `GET /properties/featured`):**
     `Property.deletedAt IS NULL AND Property.publicationStatus = 'PUBLISHED' AND Property.transactionStatus IN ('AVAILABLE', 'IN_NEGOTIATION', 'UNDER_OFFER')`
     _(Additionally: `/featured` requires `isFeatured = true` and `(featuredUntil IS NULL OR featuredUntil > now())`; `/properties/map` pins require `PropertyAddress.publicLocation IS NOT NULL`.)_
   - **`ELIGIBLE_SOLD_SHOWCASE` (`GET /properties/sold-showcase`):**
     `Property.deletedAt IS NULL AND Property.publicationStatus = 'PUBLISHED' AND Property.transactionStatus = 'SOLD' AND Property.purpose = 'SALE' AND Property.allowPublicSoldShowcase = true`
   - **`ELIGIBLE_PUBLIC_DETAIL` (`GET /properties/:slugOrCode`):**
     `ELIGIBLE_ACTIVE_MARKETPLACE OR ELIGIBLE_SOLD_SHOWCASE` (strictly using `PublicSoldShowcaseDto` when `SOLD`!).
   - **`ELIGIBLE_PUBLIC_MEDIA` (`GET /api/v1/public/media/:mediaId`):**
     `Media.deletedAt IS NULL AND Media.processingStatus = 'PROCESSED' AND Media.exifStripped = true AND Media.moderationStatus = 'APPROVED' AND Media.cleanBucket IS NOT NULL AND Media.cleanObjectKey IS NOT NULL` **AND** (`ELIGIBLE_ACTIVE_MARKETPLACE OR ELIGIBLE_SOLD_SHOWCASE`).
2. **Inaccessible / Private States (Return Excluded or `404 Not Found`):**
   - `DRAFT`, `SUBMITTED`, `UNDER_REVIEW`, `REJECTED`, `APPROVED`, `PAUSED`, `EXPIRED`, `WITHDRAWN` (including `WITHDRAWN + SOLD` admin takedowns), `LEASED` (`WITHDRAWN + LEASED`), soft-deleted properties, and `SOLD` properties with **`allowPublicSoldShowcase = false`** **never** appear in search, map pins, featured, `/sold-showcase`, `/properties/:slugOrCode`, or `/public/media/:mediaId`.
3. **Sold-Showcase Opt-Out Atomic Transaction (`PATCH /api/v1/properties/:id/sold-showcase-preference`, Owner or Admin):**
   - **Authorization:** Requires authenticated owner (`Property.ownerUserId === actor.id`) OR branch-authorized `ADMIN`/`SUPER_ADMIN` (`property:withdraw:any` + branch scope). Target must satisfy `Property.deletedAt IS NULL AND Property.transactionStatus = 'SOLD' AND Property.purpose = 'SALE'`. (`LEASED` and non-`SOLD` listings return `409 Conflict`.)
   - **Opt-Out Sequence (`allowPublicSoldShowcase = false`):**
     1. Acquire `SELECT ... FROM app.properties WHERE id = $1 FOR UPDATE`, verifying `expectedVersion` (if sent).
     2. Atomically set `allowPublicSoldShowcase = false`, transition `publicationStatus` from `PUBLISHED` $\to$ **`WITHDRAWN`** (retaining `transactionStatus = 'SOLD'`, `soldAt`, `publicSoldMonth`, and all review/transaction history), ensure `isFeatured = false`, `featuredRank = NULL`, `featuredUntil = NULL`, and increment **`Property.version + 1`** once.
     3. Insert `PropertyStatusHistory` (`actorType = USER`, `changedByUserId = actor.id`, `PUBLISHED -> WITHDRAWN`, `SOLD -> SOLD`, `reasonCode = 'SOLD_SHOWCASE_OPT_OUT'`).
     4. Insert `AuditLog` (`PROPERTY_SOLD_SHOWCASE_OPTED_OUT`) and commit DB transaction.
        _(Opt-in re-enabling via owner `allowPublicSoldShowcase = true` updates the preference and requires authorized `ADMIN`/`SUPER_ADMIN` `property:publish` [`WITHDRAWN + SOLD -> PUBLISHED + SOLD`] if `approvedReviewId` is valid, ensuring owners never self-publish directly.)_
   - **Immediate Origin Revocation & CDN Invalidation:** Immediately upon DB commit, `ELIGIBLE_SOLD_SHOWCASE`, `ELIGIBLE_PUBLIC_DETAIL`, and `ELIGIBLE_PUBLIC_MEDIA` all evaluate to `false`: search/featured/map/showcase omit the listing, `/properties/:slugOrCode` returns `404 Not Found`, and uncached `/public/media/:mediaId` fetches return `404 Not Found`. Post-commit, the service dispatches **CDN purge** for the listing's media/detail surrogate keys (up to 3 async retries + purge-failure alert/reconciliation). Origin enforces `Cache-Control: public, max-age=60, s-maxage=60, must-revalidate`, guaranteeing that even if CDN purge fails, edge/browser cache staleness cannot exceed **`<= 60 seconds`** while origin authorization is revoked instantaneously.
4. **Confidentiality Across All Public Endpoints:**
   - Zero buyer/seller identities, confidential deal prices, negotiation notes, brokerage commissions, exact internal coordinates, or private documents ever appear in any public DTO. Other state transitions ending visibility (`pause`, `withdraw`, `expire`, media demotion/deletion, `LEASED`, or soft-delete) commit under `Property FOR UPDATE` (`version + 1`) and execute the identical origin denial + post-commit CDN purge sequence.

---

## 9. `PropertyAddress` Trigger Contract & Exact Location Consent Integrity

### 9.1 Complete `PropertyAddress` Trigger & Concurrency Contract (Issue 3)

1. **Valid Address Definition:** Non-empty trimmed `province`, `district`, `municipality`, `toleLocality`; `wardNumber BETWEEN 1 AND 35`; `propertyId` `@unique` (`onDelete: Restrict`); synchronized `SRID 4326` PostGIS points within Nepal bounds (`lat 26.0..30.6`, `lng 80.0..88.3`) when GPS provided; valid `publicPrecision` metadata.
2. **Consistent Database Enforcement (Across Both `INSERT` and `UPDATE`):**
   - **`PropertyAddress.propertyId` Immutability:** `trg_property_addresses_sync_geometry()` (`BEFORE INSERT OR UPDATE ON app.property_addresses`) **forbids `NEW.property_id IS DISTINCT FROM OLD.property_id` on `UPDATE`** (reassignment between properties is prohibited at database level).
   - **Immediate Sync & Validation (`trg_property_addresses_sync_geometry()`, `BEFORE INSERT OR UPDATE`):** Validates administrative strings/ward/GPS bounds, synchronizes `exactLocation` and `publicLocation` PostGIS geometries from numeric coordinates (or forces `NULL`), and invalidates/rejects stale prior consent/approval timestamps if exact coordinates change on `UPDATE`. _(Cross-table checks comparing `consentByUserId === Property.ownerUserId` and `EXACT_OPTED_IN <=> hideExactPinPublicly = false` execute at `COMMIT` in the deferred constraint triggers below so multi-table updates work cleanly in either statement order.)_
   - **Deferred Commit-Time Address Contract (`DEFERRABLE INITIALLY DEFERRED`):**
     - `trg_properties_require_address_on_submitted` (`AFTER INSERT OR UPDATE OF publication_status ON app.properties`) and `trg_property_addresses_require_on_non_draft` (`AFTER INSERT OR UPDATE OR DELETE ON app.property_addresses`) inspect `COALESCE(NEW.property_id, OLD.property_id)` **only at transaction `COMMIT`:** whenever final `Property.publication_status <> 'DRAFT'`, commit fails unless **1 valid `PropertyAddress`** exists at commit time.
     - Handles `DRAFT -> SUBMITTED+`, address creation, in-place address update, address deletion (allowed only in `DRAFT`), replace-in-same-tx (`DELETE` + `INSERT` within a single transaction resolves cleanly at commit), and parent-first `Property FOR UPDATE` serialization against concurrent submissions.

### 9.2 Exact Location Consent Ownership Transfer, Fresh Consent & Fallback Matrix

- **`EXACT_OPTED_IN` Strict Requirements:**
  1. `exactLocation IS NOT NULL`
  2. Current owner consent: `exactLocationDisclosureConsentByUserId === Property.ownerUserId` AND `exactLocationDisclosureConsentAt IS NOT NULL`
  3. Admin authorization: `exactLocationDisclosureApprovedByUserId IS NOT NULL` (`property:location:disclose_exact`) AND `exactLocationDisclosureApprovedAt IS NOT NULL`
  4. `Property.hideExactPinPublicly = false`
  5. `publicLocation = exactLocation`, `publicLatitude = exactLatitude`, `publicLongitude = exactLongitude`, `publicRadiusMeters = 0`, `isAdministrativeReferencePin = false`.
- **Policy A — Unambiguous Ownership Transfer Default (`Property.ownerUserId` Changes):**
  1. Acquire locks in strict canonical order: **`Property FOR UPDATE -> PropertyAddress FOR UPDATE`**.
  2. Unconditionally clear ALL four previous disclosure fields (`exactLocationDisclosureConsentAt = NULL`, `exactLocationDisclosureConsentByUserId = NULL`, `exactLocationDisclosureApprovedAt = NULL`, `exactLocationDisclosureApprovedByUserId = NULL`).
  3. Unconditionally set **`Property.hideExactPinPublicly = true`** and immediately revoke `EXACT_OPTED_IN`.
  4. Recalculate conservative public coordinates using the fallback matrix (`WARD_BOUNDED_APPROXIMATE`, `MUNICIPALITY_APPROXIMATE`, or `NONE`).
  5. Apply material-edit/reapproval rules if applicable (`-> DRAFT` on `AVAILABLE` active listing; blocked `409` if `IN_NEGOTIATION`/`UNDER_OFFER`/`SOLD`/`LEASED`), increment **`Property.version + 1`** once, and record `PropertyStatusHistory` + `AuditLog` (`PROPERTY_OWNERSHIP_TRANSFERRED` / `EXACT_LOCATION_CONSENT_RESET_ON_TRANSFER`).
     _(A single ownership-transfer transaction **never** grants `EXACT_OPTED_IN` or carries over consent/approval for the new owner.)_
- **Policy B — Separate Post-Transfer Flow for New Owner Disclosure Consent:**
  - Only **after** ownership transfer completes may the new owner submit fresh consent via a separate authorized operation (`Property FOR UPDATE -> PropertyAddress FOR UPDATE`, verifying `exactLocationDisclosureConsentByUserId === Property.ownerUserId` and recording `exactLocationDisclosureConsentAt`).
  - Fresh authorized `ADMIN`/`SUPER_ADMIN` approval (`property:location:disclose_exact`, recording `exactLocationDisclosureApprovedAt`/`ByUserId`) must be performed separately (never inferred from previous-owner approval).
  - `Property.hideExactPinPublicly = false` and `publicPrecision = EXACT_OPTED_IN` may commit **only** once every `EXACT_OPTED_IN` condition above is satisfied.
- **Policy C — Database Enforcement & Non-Transfer Mutations:**
  1. **Ownership Transfer Trigger (`trg_properties_consent_integrity`, `AFTER UPDATE OF owner_user_id, hide_exact_pin_publicly ON app.properties DEFERRABLE INITIALLY DEFERRED`):** Whenever `OLD.owner_user_id IS DISTINCT FROM NEW.owner_user_id`, unconditionally requires at `COMMIT`: `NEW.hide_exact_pin_publicly = true`, `address.public_precision <> 'EXACT_OPTED_IN'`, and all 4 consent/approval columns on `app.property_addresses` equal to `NULL`.
  2. **Cross-Table Equality & Approval Trigger (`trg_property_addresses_consent_integrity` + `trg_properties_consent_integrity`, `DEFERRABLE INITIALLY DEFERRED`):** Enforces across all transactions and direct SQL updates that: (a) whenever `exact_location_disclosure_consent_by_user_id IS NOT NULL`, it strictly equals current `Property.owner_user_id`; (b) a newly consented owner without admin approval cannot set `hide_exact_pin_publicly = false` or `EXACT_OPTED_IN`; (c) `hide_exact_pin_publicly = true` can **never** coexist with `public_precision = 'EXACT_OPTED_IN'`; and (d) `EXACT_OPTED_IN` always satisfies all 5 invariants above.
  3. **Consent/Approval Revocation & Exact GPS Coordinate Edits:** Any direct GPS edit in `UPDATE` preserving unchanged prior consent/approval timestamps is rejected by `trg_property_addresses_sync_geometry()` (`BEFORE INSERT OR UPDATE`). Service revocations/coordinate edits lock `Property FOR UPDATE -> PropertyAddress FOR UPDATE`, clear all 4 consent/approval fields, set `hideExactPinPublicly = true`, recompute fallback `publicLocation`, increment `Property.version + 1`, trigger material-edit reapproval if `AVAILABLE` active, write `AuditLog`, and purge CDN cache if needed.
- **Conservative Fallback Matrix:** `WARD_BOUNDED_APPROXIMATE` (authoritative ward polygon + `ST_Contains`, HMAC write-once offset), `MUNICIPALITY_APPROXIMATE` (`isAdministrativeReferencePin = true`, verified municipality ref), or `NONE` (`publicLocation/Latitude/Longitude/Radius = NULL`, `isAdministrativeReferencePin = false`).

---

## 10. API Summary & Phase 3 RBAC Permissions

- **Public Endpoints (`@Public()`, Governed by Section 8.C):** `GET /property-types`, `GET /amenities`, `GET /properties`, `GET /properties/map`, `GET /properties/featured`, `GET /properties/sold-showcase`, `GET /properties/:slugOrCode`, `GET /public/media/:mediaId`.
- **Authenticated Endpoints:** Draft CRUD, `POST /properties/:id/submit`, `POST /properties/:id/reopen` (`EXPIRED -> DRAFT`), `POST /properties/:id/withdraw`, `POST /properties/:id/pause`, `POST /properties/:id/unpause`, `PATCH /properties/:id/sold-showcase-preference`, admin review endpoints (`start-review`, `assign`, `notes`, `request-changes` [`STAFF`/`ADMIN`/`SUPER_ADMIN`], `approve`/`reject`/`publish` [`ADMIN`/`SUPER_ADMIN` only], `restore`, `transaction-status`, `feature`, `location-disclosure`), media upload/preview/moderate/reorder/delete, private document presign/verify/`access-url`, broker assignments, and authenticated customer inquiries (`POST /properties/:id/inquiries`, `GET /inquiries/my`, admin inquiry management).
- **Phase 3 RBAC Permissions (24 Total):**
  - `STAFF` (branch): `property:create:on_behalf`, `property:submit:on_behalf`, `property:read:internal`, `property:delete`, `property:review:start`, `property:review:assign`, `property:review:notes`, `property:review:request_changes`, `property:media:moderate`, `property:document:read`, `property:document:download`, `property:document:verify`, `property:assign_broker`, `inquiry:read:internal`, `inquiry:manage`.
  - `ADMIN` (branch) & `SUPER_ADMIN` (global): All `STAFF` permissions **plus** `property:approve`, `property:reject`, `property:publish`, `property:feature`, `property:withdraw:any`, `property:restore`, `property:transaction:manage`, `property:transaction:close`, `property:location:disclose_exact`.

---

## 11. Stage-by-Stage Implementation Plan

_(**Stage 3.1:** **IMPLEMENTED AND VERIFIED** — migration rehearsal **PASSED**, clean-replay verification **PASSED**. **Stage 3.2.1 / 3.2.1.1 / 3.2.2 / 3.2.3:** **IMPLEMENTED LOCALLY (Uncommitted)** — see [nepal-admin-catalog.md](nepal-admin-catalog.md) for Stage 3.2.2 provenance and provisional NSO 2021 fallback audit. **Stage 3.2.4+:** **NOT STARTED — Pending Explicit Authorization.** **Production Migration (`rishi_property`):** **NOT AUTHORIZED.**)_

| Stage         | Scope                                                                      | Key Deliverables & Verification                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Stage 3.1** | **Database Schema, 13 Models, Triggers & Seeds**                           | Add **13 Phase 3 models** and **20 enums** to `schema.prisma`; SQL migration adding optional PostGIS columns + partial `GIST` + sold-showcase indexes, triggers (`PropertyType`, `Property.approvedReviewId`, deferred ownership-transfer consent reset `trg_properties_consent_integrity` + `trg_property_addresses_consent_integrity`, deferred address triggers, `PropertyAddress` `BEFORE INSERT OR UPDATE` geometry+`property_id` immutability sync, `PropertyReview`, `PropertyStatusHistory`, `BrokerAssignment`), `LandParcel` matrix `CHECK`s, `PropertyMedia` clean-vault + promotion-lease `CHECK`s, lifecycle + `publicSoldMonth` + soft-delete `CHECK`s, `PropertyInquiry` partial unique index, and full `NotificationOutbox` `processingToken` state-timestamp `CHECK`s; rehearse on `rishi_property_mig_test`; seed `PropertyType`, `Amenity`, and 24 RBAC permissions. |
| **Stage 3.2** | **Measurement Engine, Address/Consent Integrity, Concurrency & Core CRUD** | `decimal.js` `LandMeasurementService` + 4-system `LandParcel` matrix & overflow rejection tests; parent-locked `FOR UPDATE` + single-increment `Property.version` tests; `PropertyLocationService` (unconditional consent/approval reset + `hideExactPinPublicly = true` on ownership transfer, separate post-transfer new-owner consent + admin approval flow, revocation/GPS-change invalidation & address deferred trigger tests); `PropertiesService` (`DRAFT` CRUD, 4-prerequisite `SUBMITTED` validation, soft-delete & restoration).                                                                                                                                                                                                                                                                                                                                             |
| **Stage 3.3** | **Lifecycle State Machine, Deal Protection, Outbox & Reviews**             | `PropertyLifecycleService` (`UNDER_REVIEW -> DRAFT`, `PAUSED + deal -> SOLD / LEASED`, `PAUSED + AVAILABLE -> EXPIRED`, `EXPIRED -> DRAFT`, `UNDER_REVIEW -> WITHDRAWN`, 14d grace + `expiryCycleSeq`), disjoint scheduler + `NotificationOutbox` Phase 3.3 queueing rules (and documented Phase 4 dispatch-uncertainty / `processingToken` lease recovery / provider-capability contract + `User.status`/`deletedAt`/`lockedUntil` recipient check), and `STAFF` vs `ADMIN`/`SUPER_ADMIN` review RBAC E2E tests.                                                                                                                                                                                                                                                                                                                                                                       |
| **Stage 3.4** | **Object Storage (`ObjectStoragePort`), MinIO Setup & Media/Doc Security** | Separate approval for `docker-compose.yml` MinIO service; private buckets (`S3ObjectStorageAdapter`), EXIF/GPS stripping, parent-first 6-step lease promotion (`TX1`/`TX2`) + lock-guarded orphan reconciliation across all race cases, demotion + CDN purge (`<= 60s` cap), media `Property.version` matrix tests, and audited 60s signed document `access-url`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Stage 3.5** | **Public Marketplace, Visibility Policy & MapLibre GIS APIs**              | Unified Section 8.C visibility enforcement across search, `/properties/map`, `/featured`, `/sold-showcase` (`allowPublicSoldShowcase`, `Asia/Kathmandu` calendar `YYYY-MM`, zero confidential exposure, `LEASED` excluded), `/properties/:slugOrCode`, `/public/media/:mediaId`, and showcase opt-out immediate revocation + CDN purge tests.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **Stage 3.6** | **Authenticated Customer Inquiries, Broker Assignments & Final QA**        | `InquiriesService` (`Property FOR UPDATE` lock order, `PUBLISHED` + active check without bumping `Property.version`, `OPEN_INQUIRY_STATUSES`), `BrokerAssignmentsService` (1-per-scope/1-per-inquiry uniqueness, one-way reassignment, active-user check), full security/concurrency suite, and docs updates.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

---

## 12. Final Architecture Consistency Checklist & Open Decisions

### Final Architecture Consistency Checklist

| #     | Targeted Correction / Core Requirement                                                                                                                                                                                                                                                                                          | Authoritative Section(s)                     | Status         |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | -------------- |
| **1** | **Media Promotion Lock Ordering** (`Property FOR UPDATE` $\to$ `PropertyMedia FOR UPDATE` in TX1, TX2, lease renewal, reconciliation; TX1 omits `Property.version` bump; zero storage I/O in DB locks)                                                                                                                          | Sections 3.4, 5.C, 8.B, Stage 3.4            | `[x] Resolved` |
| **2** | **Exact Location Consent & Ownership Transfer Policy** (unconditional reset to `hideExactPinPublicly = true` + cleared consent/approval on `ownerUserId` change; separate post-transfer new-owner consent + admin approval flow; deferred DB cross-table enforcement)                                                           | Sections 4 (Models 2–3), 9.2, Stage 3.1/3.2  | `[x] Resolved` |
| **3** | **`PropertyAddress` `UPDATE` & Deferred Trigger Contract** (`property_id` immutable, consistent `BEFORE INSERT OR UPDATE` sync, paired `AFTER INSERT OR UPDATE OR DELETE DEFERRABLE INITIALLY DEFERRED` contract)                                                                                                               | Sections 2, 4 (Models 2–3), 9.1, Stage 3.1   | `[x] Resolved` |
| **4** | **Clean-Vault Promotion Lease & Reconciliation Race** (Pass A DB expired-lease + Pass B storage sweep; parent-first lock, token+key+expiry recheck, conditional clear `rowCount === 0` skip, DB commit before S3 delete, retryable idempotency)                                                                                 | Sections 4 (Model 6), 8.B.5, Stage 3.4       | `[x] Resolved` |
| **5** | **`NotificationOutbox` Dispatch Uncertainty, Stale Worker & Provider Acceptance** (4 explicit dispatch states preserving 5 DB statuses, lookup/idempotent-retry/uncertainty-escalation hierarchy, irreversible acceptance -> `DELIVERED`, `OUTBOX_STALE_FINALIZATION_ABORTED` structured log/metric, Phase 4 metadata proposal) | Sections 1.5, 4 (Model 12), 7.C.2, Stage 3.3 | `[x] Resolved` |
| **6** | **Atomic Sold-Showcase Opt-Out & Public Visibility Contract** (`PUBLISHED + SOLD -> WITHDRAWN + SOLD`, owner/admin auth, `PropertyStatusHistory` + `AuditLog` + `version + 1`, immediate origin denial & CDN purge across `/sold-showcase`, detail & `/public/media`)                                                           | Sections 1.6, 8.C, 10, Stage 3.5             | `[x] Resolved` |
| **7** | **Prior Architecture & Integrity Rules Preserved** (`PropertyReview` `CHANGES_REQUESTED`/RBAC separation, `PAUSED` deal closure, `Property.version` matrix, Phase 2 baseline, `app` schema, `LandParcel` matrix)                                                                                                                | Sections 1–11                                | `[x] Resolved` |

### Remaining Open / Deferred Decisions (Non-Blocking for Stage 3.1 Schema)

1. **Business Upper Bound for Land Parcel / Structure Area (`MAX_PARCEL_AREA_SQ_METERS`):** Database types guard numeric precision cleanly without arbitrary business caps; confirm any optional maximum parcel/property area before Stage 3.2 DTO validation.
2. **Phase 4 Outbox Operational Tuning & Diagnostic Metadata Proposal (Deferred to Phase 4):** Confirm defaults for `OUTBOX_PROCESSING_LEASE_SECONDS` (e.g. `120s`), `MAX_OUTBOX_ATTEMPTS` (e.g. `5`), backoff base/ceiling (`30s`–`3600s`), provider adapter capability flags (`supportsIdempotencyLookup`, `supportsIdempotentRetry`), and Phase 4 dispatch-initiation diagnostic metadata (`lastDispatchedAttemptAt`, `lastDispatchedClaimToken`) without modifying the 5-state Phase 3 `NotificationOutbox` schema.
3. **MinIO Container & Secrets (Deferred to Stage 3.4):** Adding MinIO to `docker-compose.yml` and `LOCATION_OFFSET_HMAC_SECRET` / S3 credentials to `.env` requires separate approval at Stage 3.4.
4. **Optional GIS Boundary / Municipality Reference Datasets:** Phase 3 does not fabricate external boundary datasets; without imported ward polygons or verified municipality references, affected properties omit public map pins (`NONE`).
