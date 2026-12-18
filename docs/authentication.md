# Authentication Architecture — Rishi Ram Janta Property

## 1. Hybrid Token & Session Model

1. **Access Token (JWT):**
   - Signed by `@nestjs/jwt` (`HS256`, `iss = rrjp-api`, `aud = rrjp-clients`, default TTL `15m`).
   - Sent in `Authorization: Bearer <token>` and held in client memory.
   - Claims: `sub` (userId), `sid` (sessionId), `cat` (`CUSTOMER` | `INTERNAL`).
2. **Refresh Token (`RefreshToken` + `UserSession`):**
   - Opaque 256-bit random token stored only as an HMAC-SHA-256 hash (`REFRESH_TOKEN_PEPPER`) in `app.refresh_tokens`.
   - Delivered in an `HttpOnly`, `SameSite=Lax`, `Path=/api/v1/auth` cookie (`rrjp_refresh_token`, `Secure` when `COOKIE_SECURE=true` or `NODE_ENV=production`).
3. **CSRF Protection (`CsrfGuard`):**
   - Enforced on cookie-authenticated routes (`POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`).
   - Validates `Origin` / `Referer` against `CORS_ORIGINS` and verifies `X-CSRF-Token` header matches `rrjp_csrf` cookie.

---

## 2. Strict Single-Use Rotation & Concurrency

- `POST /api/v1/auth/refresh` runs inside `prisma.$transaction` with `SELECT ... FROM app.refresh_tokens WHERE token_hash = $1 FOR UPDATE`.
- Concurrent requests presenting the same token serialize at the row lock: the first rotates `T1 -> T2`, and the second observes `T1.status = ROTATED`, revoking the entire `tokenFamilyId` (`T2` + `UserSession`), recording `SecurityEvent(REFRESH_TOKEN_REUSE_DETECTED, HIGH)`, committing the revocation, and returning `401`.
- Separate devices create independent `UserSession`s and `tokenFamilyId`s. Browser tabs share one session and should coordinate refreshes client-side (`navigator.locks` / `BroadcastChannel`).

---

## 3. Immediate Session Revocation

Global `JwtAuthGuard` (`APP_GUARD`) checks live `UserSession` (`revokedAt IS NULL`, `expiresAt > now`) and `User` (`status = ACTIVE`, `deletedAt IS NULL`, `passwordChangedAt`) on every protected request. Logout, password reset/change, single-session delete, admin suspension, and final role revocation/expiry take effect **immediately** without waiting for JWT expiry.

---

## 4. Registration Activation & Verification

- **Email-only:** Issues `EMAIL_VERIFY` token -> verifying sets `emailVerifiedAt` and activates `PENDING_VERIFICATION -> ACTIVE`.
- **Phone-only:** Issues 6-digit `PHONE_VERIFY` OTP (max 5 attempts) -> verifying sets `phoneVerifiedAt` and activates `PENDING_VERIFICATION -> ACTIVE`.
- **Dual-contact:** Issues both; verifying **either** activates the account while keeping `emailVerifiedAt` and `phoneVerifiedAt` strictly independent.
- `PENDING_VERIFICATION` accounts are blocked from logging in (`403 ACCOUNT_NOT_VERIFIED`).

---

## 5. Password Policy & Lockout

- **Argon2id** (`argon2`, `memoryCost: 19456`, `timeCost: 2`, `parallelism: 1`); requires 10–128 characters with uppercase, lowercase, and digit.
- 5 consecutive failed logins trigger a 15-minute `lockedUntil` lockout (`423 Locked`) and `SecurityEvent(LOGIN_LOCKOUT)`.
