# Identity Architecture — Rishi Ram Janta Property

## 1. Two-Layer Identity Model

Rishi Ram Janta Property separates **customer marketplace accounts** from **company-internal authority**:

1. **Unified Customer Account (`User` + `UserProfile`):**
   - Every registered customer has one `User` record (`userCategory = CUSTOMER`) and one `UserProfile` record.
   - `UserProfile.activeMode` (`BUYER` | `SELLER`, default `BUYER`) persists the customer's workspace preference across devices without creating separate buyer/seller accounts.
   - Switching `activeMode` via `PATCH /api/v1/users/me/account-mode` updates only `UserProfile.activeMode` and **never** grants internal privileges or touches `UserRole`.
2. **Internal Brokerage Staff (`UserCategory = INTERNAL` + `UserRole`):**
   - Company roles (`BROKER`, `STAFF`, `ADMIN`, `SUPER_ADMIN`) live in `app.roles` and are assigned via `app.user_roles`, optionally scoped to a company `Branch` (`app.branches`).
   - `UserCategory` is synchronized transactionally: assigning an internal role sets `userCategory = INTERNAL`; revoking or expiring the last active role reverts `userCategory = CUSTOMER` and revokes all active sessions.

---

## 2. Nepal Localization & Deferred KYC

- **Phone Numbers:** Normalized to canonical E.164 using `libphonenumber-js` with default region `NP` (`+977`), while supporting international E.164 numbers.
- **Unicode Support:** `fullName` and `fullNameNepali` use UTF-8 (`VarChar(150)`), supporting English and Devanagari Nepali text.
- **Optional Address Fields:** `province`, `district`, `municipality`, `wardNumber` (1–35), and `localityStreet` are optional during basic registration.
- **KYC Exclusion:** Citizenship numbers and identity documents are intentionally omitted from registration and deferred to a separate restricted verification workflow.

---

## 3. Headquarters & Branch Model

- Initial headquarters seeded in `app.branches`: **`PUNARBAS-HQ`** (`Punarbas Municipality, Ward 6, Kanchanpur, Sudurpashchim Province`, `isHeadquarters = true`).
- Additional regional branches can be added dynamically in `app.branches` and referenced by `UserRole.branchId`.
