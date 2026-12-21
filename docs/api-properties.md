# Public Marketplace & MapLibre GIS APIs — Rishi Ram Janta Property

- **Base URL:** `/api/v1`
- **Authentication:** Public discovery endpoints are annotated with `@Public()` for anonymous browsing. Global `ThrottlerGuard` rate limiting (`120 req / 60s`), `helmet`, `CORS`, and global `ValidationPipe` (`whitelist: true`, `forbidNonWhitelisted: true`) remain enforced.
- **Caching:** Public read endpoints return `Cache-Control: public, max-age=60, s-maxage=60, must-revalidate`. Authenticated owner UUID reads (`GET /api/v1/properties/:id`) return `Cache-Control: private, no-store`.

---

## 1. Authoritative Public Visibility Policy

Enforced centrally by `PublicVisibilityPolicy` (`apps/api/src/modules/properties/policies/public-visibility.policy.ts`):

- **Active Marketplace Eligibility:** `deleted_at IS NULL AND publication_status = 'PUBLISHED' AND transaction_status IN ('AVAILABLE', 'IN_NEGOTIATION', 'UNDER_OFFER')`.
- **Sold Showcase Eligibility:** `deleted_at IS NULL AND publication_status = 'PUBLISHED' AND transaction_status = 'SOLD' AND purpose = 'SALE' AND allow_public_sold_showcase = TRUE`.
- **Featured Eligibility:** Active Marketplace Eligibility AND `is_featured = TRUE AND (featured_until IS NULL OR featured_until > now())`.
- **Public Media Eligibility:** `media.deleted_at IS NULL AND processing_status = 'PROCESSED' AND exif_stripped = TRUE AND moderation_status = 'APPROVED' AND clean_bucket IS NOT NULL AND clean_object_key IS NOT NULL`, AND parent property satisfies Active Marketplace or Sold Showcase eligibility.

All non-published (`DRAFT`, `SUBMITTED`, `UNDER_REVIEW`, `REJECTED`, `APPROVED`, `PAUSED`, `WITHDRAWN`, `EXPIRED`), `LEASED`, opted-out `SOLD`, and soft-deleted properties are excluded from collections and return `404 Not Found` on detail and public media endpoints.

---

## 2. Public Endpoints

### `GET /api/v1/property-types` & `GET /api/v1/amenities`
- Returns active (`isActive = true`) catalog entries sorted by `sortOrder ASC, code ASC`.
- Optional `?category=...` filter.
- Historical active listings referencing deactivated `PropertyType` rows remain discoverable in search and detail.

### `GET /api/v1/properties` (Land-First Public Search)
- **Filters:** `q` (bilingual English/Nepali text across title, description, subtype, public admin address; max 120 chars), `category`, `propertyTypeId`, `propertyTypeCode`, `purpose`, `provinceCode`/`province`, `districtCode`/`district`, `municipalityCode`/`municipality` (validated against `NepalAdminCatalogService`), `wardNumber` (`1..wardCount`), `locality`, `minLandArea`/`maxLandArea` + required `landAreaUnit` (`ROPANI`, `AANA`, `PAISA`, `DAAM`, `BIGHA`, `KATTHA`, `DHUR`, `SQ_FT`, `SQ_METER`, normalized via `PropertyDecimal` precision 28 `ROUND_HALF_UP`), `minBuiltUpAreaSqFeet`/`maxBuiltUpAreaSqFeet`, `minPriceNpr`/`maxPriceNpr` + required `priceUnit` (incompatible `purpose`/`priceUnit` combinations rejected `400`), `isNegotiable`, `minBedrooms`, `minBathrooms`, `facingDirection`, `minRoadWidthFeet`, `amenityIds` (max 20 UUIDs) + `amenityMatch` (`ANY` | `ALL`).
- **Sorting (`sort`):** `newest` (default), `price_asc` / `price_desc` (requires `priceUnit`), `land_area_asc` / `land_area_desc`, `built_up_area_asc` / `built_up_area_desc` (rejected when `category = LAND`).
- **Pagination:** Keyset cursor (`limit` default `20`, max `50`), opaque base64url `cursor` bound to the normalized filter/sort SHA-256 fingerprint (`400` on mismatch/tampering).

### `GET /api/v1/properties/featured`
- Filters: optional `category`, `purpose`, `limit` (`1..24`, default `12`).
- Ordered by `featuredRank ASC NULLS LAST, publishedAt DESC, id DESC`.

### `GET /api/v1/properties/sold-showcase`
- Filters: optional `month` (`YYYY-MM`, `01..12`, derived in `Asia/Kathmandu`), `category`, `limit` (`1..50`, default `20`), `cursor`.
- Returns `PublicSoldShowcaseDto` (`detailType: 'SOLD_SHOWCASE'`, `publicSoldMonth`, **no** `askingPriceNpr`, `priceUnit`, `soldAt`, buyer/seller identity, commission, or exact GPS).
- Owner/admin opt-out (`allowPublicSoldShowcase = false`) atomically transitions `PUBLISHED + SOLD -> WITHDRAWN + SOLD` and triggers post-commit `PublicCacheInvalidationService` (local origin denial is instantaneous; external CDN purge webhook is optional via `CDN_PURGE_ENABLED` / `CDN_PURGE_WEBHOOK_URL`).

### `GET /api/v1/properties/:slugOrCode`
- Resolves strictly by `slug` or `propertyCode` (never by UUID anonymously).
- Returns `PublicPropertyDetailDto` (`detailType: 'ACTIVE'`), `PublicSoldShowcaseDto` (`detailType: 'SOLD_SHOWCASE'`), or `404 Not Found`.
- Confidential fields (`kittaNumber`, `sheetNumber`, `privateStreetNote`, `exactLatitude`, `exactLongitude`, `ownerUserId`, private documents, internal review notes, MinIO bucket/keys) are never serialized.

### `GET /api/v1/properties/map` (MapLibre GIS FeatureCollection)
- Required bounding box: `west`, `south`, `east`, `north` (finite, `west < east`, `south < north`, within Nepal bounds `80.0..88.3` lng, `26.0..30.6` lat).
- Reuses all non-spatial filters from `GET /api/v1/properties`.
- Uses PostGIS `idx_property_addresses_public_location_gist` (`&&` + `ST_Intersects` against `ST_MakeEnvelope(..., 4326)`).
- Only properties with `publicLocation IS NOT NULL AND publicPrecision <> 'NONE'` are mapped. No coordinates or centroids are fabricated.
- Returns GeoJSON `FeatureCollection` (`limit` default `100`, max `200`, `clusteringHint: 'CLIENT_SIDE_MAPLIBRE'`, `totalMappedCount`, `unmappedMatchingCount`, `hasMore`, `nextCursor`).
- `unmappedMatchingCount`: eligible active listings matching the supplied non-spatial filters with `publicLocation IS NULL` (or `publicPrecision = 'NONE'`).

### `GET /api/v1/public/properties/:id/media/:mediaId/access`
- Preserves Stage 3.4 origin-authorized presigned URL delivery (`PublicPropertiesMediaController`), gated by `PublicVisibilityPolicy`.

---

## 3. Stage 3.6 — Authenticated Customer Inquiries & Broker Assignments

### Authoritative Open Inquiry Statuses (`OPEN_INQUIRY_STATUSES`)
- **Open:** `NEW`, `ACKNOWLEDGED`, `BROKER_ASSIGNED`, `SITE_VISIT_REQUESTED`, `IN_PROGRESS`.
- **Closed:** `CLOSED_CONVERTED`, `CLOSED_NOT_INTERESTED`, `SPAM_REJECTED`.
- Duplicate open inquiries per `(property_id, buyer_user_id)` are prevented by both `InquiriesService` and PostgreSQL partial unique index `uq_property_inquiries_open_per_buyer`. Closed inquiries allow a subsequent new inquiry.

### Customer Inquiry Endpoints (`@CurrentUser()` derived `buyerUserId`, `CUSTOMER` only)
- `POST /api/v1/inquiries` — Creates an inquiry after locking `app.properties FOR UPDATE`, verifying `PublicVisibilityPolicy.isActiveMarketplaceEligible(property)` and `property.ownerUserId !== buyerUserId` (without incrementing `Property.version`).
- `GET /api/v1/inquiries/my` — Lists authenticated customer's own inquiries (`CustomerInquiryResponseDto`, excluding `internalNote`, `branchId`, `closedByUserId`, and `brokerAssignments`).
- `GET /api/v1/inquiries/:id` — Returns single inquiry owned by authenticated customer (`404 Not Found` on cross-owner IDOR).

### Internal Inquiry & Broker Assignment Endpoints (Branch-Scoped RBAC)
- `GET /api/v1/admin/inquiries` (`inquiry:read:internal`) — Lists inquiries within authorized branch scope (`InternalInquiryResponseDto`).
- `GET /api/v1/admin/inquiries/:id` (`inquiry:read:internal`) — Returns internal inquiry detail.
- `PATCH /api/v1/admin/inquiries/:id/status` (`inquiry:manage`) — Updates inquiry status (`closedReason` required when closing, forbidden when open).
- `POST /api/v1/admin/broker-assignments` (`property:assign_broker`) — Assigns an active `INTERNAL` user holding an active role in `property.branchId` (`uq_broker_assignments_active_inquiry` / `uq_broker_assignments_active_property_scope`).
- `POST /api/v1/admin/broker-assignments/:id/reassign` (`property:assign_broker`) — Deactivates current assignment (`isActive = false`, `unassignedAt`, `unassignedByUserId`, `unassignReason`) and creates a new active assignment, preserving immutable history (`trg_broker_assignments_immutable_history`).
- `GET /api/v1/admin/broker-assignments` (`property:read:internal`) — Lists assignment history within authorized branch scope.

---

## 4. Stage 3.7 — Land Deal, Offer, Booking, Site Visit, Due Diligence, Transfer & Commission Management

- **Deal Case Lifecycle (`DealCase`):** `INITIATED -> OFFER_PENDING -> NEGOTIATION -> BOOKING_PENDING -> BOOKED -> DUE_DILIGENCE -> CLOSING_PENDING -> CLOSED` (with `CANCELLED` / `DISPUTED` branches). `uq_deal_cases_active_per_property` enforces at most one active booked/closing deal per property. Closing requires all required `DueDiligenceItem` rows to be `VERIFIED` or `WAIVED`.
- **Offers & Negotiation (`PropertyOffer`, `OfferNegotiationLog`):** `PropertyDecimal` NPR amounts, `uq_property_offers_accepted_per_deal`, immutable append-only `offer_negotiation_logs` (`trg_offer_negotiation_logs_append_only`), counter-offer chaining, and expiry checks.
- **Bookings (`PropertyBooking`):** Linked to accepted offer; `uq_property_bookings_active_per_property` prevents concurrent active bookings. Separates `claimedPaidAmountNpr` from `verifiedPaidAmountNpr`; claiming payment never marks a booking confirmed.
- **Site Visits (`SiteVisit`):** `Asia/Kathmandu` timezone, customer request/read (`POST /api/v1/site-visits`, `GET /api/v1/site-visits/:id`) and internal management (`PATCH /api/v1/admin/site-visits/:id`).
- **Due Diligence & Ownership Transfer (`DueDiligenceItem`, `OwnershipTransferCoordination`):** Internal verification checklist (`evidenceDocumentId` required for `VERIFIED`) and milestone tracking (`EXTERNALLY_CONFIRMED` requires `externalConfirmationSource` + `evidenceDocumentId`; never mutates legal owner automatically).
- **Commissions (`CommissionRecord`):** `FIXED_NPR` and `PERCENTAGE` rules via `PropertyDecimal` (`ROUND_HALF_UP`), finalization lock (`property:transaction:close`), verified settlement (`PARTIALLY_SETTLED` / `FULLY_SETTLED`), and auditable adjustments. Customers are denied commission endpoints (`403`).
