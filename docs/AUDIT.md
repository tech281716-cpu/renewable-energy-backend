# AminoWeb — Phase 0.1 Commercial Upgrade Audit

**Audit Date:** 9 December 2026  
**Scope:** Audit-only inspection of `D:\AminoWeb` (no source code or database schema modifications performed).

---

## 1. Current Architecture & Baseline Findings

- **Stack:** React 19 + Vite 8 + JavaScript + Tailwind CSS + shadcn/ui + Motion + React Router + TanStack Query; Node.js + Express 5.3 + `mysql2` + Zod; MySQL `8.0.46` (`aminoweb`).
- **Database Verification (`npm run db:verify`):**
  - **28 tables**, **9 applied migrations** (`001`–`009`), **40 foreign keys**, **25 unique constraints**, **68 non-primary indexes**, **4 active seeded categories** (`Solar Panels`, `Inverters`, `Batteries`, `Accessories`).
  - `aminoweb_app@127.0.0.1` retains DML-only privileges (`SELECT, INSERT, UPDATE, DELETE` on `aminoweb.*`); FK constraint check passes.
- **Automated Verification Baseline:**
  - **Backend:** `npm run lint` (`0` errors); `npm test` (**15/15 files, 60/60 tests passed** — unit + mocked/stateful Supertest integration).
  - **Frontend:** `npm run lint` (`0` errors, `4` pre-existing `react-refresh` warnings in `AuthContext.jsx`); `npm test` (**12/12 files, 35/35 tests passed** — mocked `fetch` / Vitest); `npm run build` (`vite build` passed).
- **Important Caveat:** Phases 0–11A.2 have been verified against live MySQL + Playwright, whereas **Phase 11B (Razorpay Test Mode)** is verified only via dependency-injected test doubles because `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` are not configured in `backend/.env` and `010_payment_exceptions.sql` is not yet approved/applied.

---

## 2. Role Functionality Matrix

| Role | Working Functionality | Incomplete / Pending / Mocked Only |
|---|---|---|
| **Super Admin** | Login (`/admin/login`), dashboard metrics, user list & suspend/reactivate, seller KYC review & partial category approval (`AdminSellersPage`), category requests queue & revocation (`/admin/category-requests`), product moderation (`/admin/products`), category/brand CRUD, subsidy CRUD, read-only orders (`/admin/orders`), commission settings, audit logs, password change. | Payment reconciliation UI (`AdminPaymentsPage`) works only with mocked provider responses until `RAZORPAY_*` test keys are set; no `payment_exceptions` table (`010`) yet; no refund/payout/fulfilment override controls; `AdminOrdersPage` does not render `addressSnapshot` or `reservations`. |
| **Seller** | Register/login, business profile (`PATCH /seller/profile`), 4-slot KYC upload/replace/delete/view & category selection (`/seller/verification`), category permissions & additional requests (`/seller/categories`), product CRUD/specs/images/stock/subsidy proposals/submit/publish/unpublish/archive (restricted to approved categories), read-only suborders (`/seller/orders`), gross paid summary (`/seller/earnings`), notifications, security. | `SellerOrdersPage` is read-only (`placed` orders cannot yet be accepted, packed, shipped, or have tracking numbers entered — Phase 11C); `SellerEarningsPage` explicitly defers `ledger_entries` and `payouts`. |
| **Customer (Buyer)** | Register/login (with safe `next` redirect), storefront homepage, public catalogue (`/products`, `/category/:slug`), search/filters/sort/pagination, product detail (`/products/:slug`) with approved subsidy guidance, persistent multi-seller cart (`/cart`), saved addresses (`/account/addresses`), checkout preview & idempotent split-order confirmation (`/checkout`), order summary & unpaid cancellation (`/account/orders`), notifications, security. | `Pay Now (Razorpay Test)` on `BuyerOrdersPage` is disabled when `RAZORPAY_*` credentials are absent; live Razorpay Hosted Checkout & webhook delivery untested; no delivered-order confirmation or product reviews yet. |

---

## 3. API Endpoint & Authorization Matrix

- **Public (`/api/v1/health`, `/api/v1/catalog/*`):** Read-only; `PUBLIC_ELIGIBILITY_SQL` enforces approved + published + non-archived product, active seller user, approved KYC, active category, active brand (when set), and `seller_categories.status = 'approved'`. Hidden product details & images return `404`.
- **Webhook (`/api/v1/webhooks/razorpay`):** Mounted before `express.json()` and exempt from `requireSameOrigin`; verifies `X-Razorpay-Signature` over raw bytes via `crypto.timingSafeEqual`.
- **Auth (`/api/v1/auth/*`):** DB-backed SHA-256 hashed opaque session tokens (`HttpOnly`, `SameSite=Lax`, `Secure` in production), `scrypt` async password hashing, portal-isolated login.
- **Buyer (`/api/v1/buyer/*`, `/api/v1/cart/*`, `/api/v1/checkout*`, `/api/v1/payments/config`, `/api/v1/payments/verify`):** Protected by `requireAuth` + `requireRole('buyer')` + `requireSameOrigin`; buyer identity derived exclusively from `req.auth.user.id`; cross-buyer address/cart/order access returns `404`.
- **Seller (`/api/v1/seller/*`):** Protected by `requireAuth` + `requireRole('seller')` + `requireSameOrigin`; product creation, category edits, submit, and publish enforce `requireSellerCategoryPermission`; cross-seller products/documents/orders return `404`.
- **Admin (`/api/v1/admin/*`):** Protected by `requireAuth` + `requireRole('admin')` + `requireSameOrigin`; no public admin registration route; `approveSeller` and `approveProduct` enforce stale-revision checks (`409`).

---

## 4. Database & Concurrency Findings

- **Applied Schema:** 28 tables across `001`–`009`. `009_seller_category_permissions.sql` enforces `kyc_submission_version`, `seller_categories` (`ON DELETE RESTRICT` + metadata `CHECK` constraints), and `seller_category_requests` (`active_pending_flag` generated column).
- **Historical Data Preservation:** `order_items` (`ON DELETE RESTRICT` on `product_id`), `orders.address_snapshot` JSON, and `products.status = 'archived'` protect historical orders from catalog edits, address deletions (`DELETE FROM addresses`), and category revocations.
- **Lock Ordering:** Checkout locks `users` -> `orders` -> `carts/cart_items` -> `products ORDER BY id ASC FOR UPDATE` -> `inventory_reservations` -> `payments`; payment finalization locks `orders` -> `payments` -> `inventory_reservations ORDER BY product_id ASC` -> `products ORDER BY id ASC` -> `carts/cart_items`.

---

## 5. Payment & Inventory Safety Findings

- **Single Authoritative Finalizer:** `finalizeCapturedPayment` (`backend/src/modules/payments/payment-finalization.service.js`) converges browser `/payments/verify` and webhook `/webhooks/razorpay`, verifying captured status, integer-paise amount, and `INR` currency before deducting `stock_on_hand` and `reserved_qty` once.
- **Expiry Protection:** `reclaimExpiredReservationsForProducts` (`backend/src/modules/checkout/inventory-reservations.service.js:49`) skips any order that has a `payments` row, preventing premature release during pending/uncertain/failed-local payment states.
- **Conservative Cart Clearing:** Only `cart_items` with `updated_at <= order.created_at` are cleared/decremented on payment capture.
- **Untested Live Scenarios:** Real Razorpay `/v1/orders` creation, Hosted Checkout completion/dismissal/failure, real signed webhook delivery, and network-timeout receipt reconciliation remain untested against Razorpay's live test environment.

---

## 6. Detailed Audit Findings (Severity-Classified)

### Critical / High Findings

- **AUD-001 (HIGH) — Missing `payment_exceptions` Table (`010_payment_exceptions.sql` Pending)**
  - **Module:** `payments` / `database`
  - **Location:** `docs/DATABASE.md:79`, `backend/src/modules/payments/payment-finalization.service.js:42-65`
  - **Evidence:** Late captures and amount/currency mismatches transition orders/payments to `'needs_review'` and insert `audit_logs` + admin notifications, but no `payment_exceptions` table exists in `001`–`009`.
  - **Business Impact:** Administrators lack a structured, filterable exception queue with `open | resolved | dismissed` lifecycle and deduplicated provider facts.
  - **Recommended Correction:** Obtain owner approval and apply `010_payment_exceptions.sql` creating `payment_exceptions`, then persist exception rows inside `moveOrderToNeedsReview`.
  - **Required Regression Test:** Live MySQL + integration test verifying late capture creates one deduplicated `payment_exceptions` row and admin resolution updates it with audit trail.

- **AUD-002 (HIGH) — Razorpay Test Mode Credentials Unconfigured & Live Provider Untested**
  - **Module:** `payments`
  - **Location:** `backend/src/modules/payments/payments.config.js:5-7`, `backend/.env.example:9-13`
  - **Evidence:** `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` are unset in `backend/.env`; `payments.test.js` uses `adapterFactory` test doubles.
  - **Business Impact:** Actual Razorpay `/v1/orders` payload compatibility, Hosted Checkout UI, and signature formats have not been verified against Razorpay's live sandbox.
  - **Recommended Correction:** Configure `rzp_test_*` credentials privately in `backend/.env` and execute Phase 11B live Razorpay Test Mode verification.
  - **Required Regression Test:** Live Razorpay Test Mode checkout E2E + signed webhook verification.

- **AUD-003 (HIGH) — Unresolved Provider Order Creation Blocks Admin Receipt Reconciliation**
  - **Module:** `payments`
  - **Location:** `backend/src/modules/payments/payments.service.js:131-137`, `196-205`, `465-467`
  - **Evidence:** If `adapter.createOrder` times out or returns 5xx (`payments.service.js:196-205`), `payments` stays `status = 'pending'` with `provider_order_id = NULL`. Buyer retries hit `409 payment_initiation_uncertain`, and `reconcileAdminPayment` (`payments.service.js:465`) throws `409 cannot_reconcile` because `!row.providerOrderId`.
  - **Business Impact:** An abandoned or timed-out Razorpay order creation leaves the order stuck with no self-service or admin-UI recovery path via receipt lookup (`GET /v1/orders?receipt=...`).
  - **Recommended Correction:** Add `fetchOrdersByReceipt(orderNo)` to `razorpay.adapter.js` so `reconcileAdminPayment` (and safe buyer retry recovery) can resolve `provider_order_id` by `receipt` when `provider_order_id IS NULL`.
  - **Required Regression Test:** Integration test simulating `createOrder` timeout followed by admin receipt-based reconciliation recovering `provider_order_id` and finalizing or marking `failed`.

- **AUD-004 (HIGH) — Order Fulfilment, Shipments, Ledger & Refunds Not Yet Implemented**
  - **Module:** `seller` / `admin` / `orders`
  - **Location:** `frontend/src/pages/seller/SellerOrdersPage.jsx:29-31`, `frontend/src/pages/admin/AdminOrdersPage.jsx:21-22`
  - **Evidence:** Paid `seller_orders` stop at `status = 'placed'`; no backend endpoints or UI exist for seller `accepted -> packed -> shipped`, `shipments` creation, buyer/admin delivery confirmation, `ledger_entries`, or refunds.
  - **Business Impact:** Marketplace cannot complete post-payment order fulfilment or seller earnings accrual.
  - **Recommended Correction:** Implement Phase 11C (Seller Fulfilment & Shipment Tracking) and Phase 12 (Ledger & Demo Settlement) after Phase 11B live verification.
  - **Required Regression Test:** Full order lifecycle tests (`placed -> accepted -> packed -> shipped -> delivered -> completed`) with cross-seller isolation.

### Medium Findings

- **AUD-005 (MEDIUM) — Webhook Missing `x-razorpay-event-id` Fallback & Failed-Event Status**
  - **Module:** `payments`
  - **Location:** `backend/src/modules/payments/payments.service.js:341`, `362-377`
  - **Evidence:** If `x-razorpay-event-id` is omitted, fallback uses `Date.now()` when `payEntity?.id` is absent (weakening deduplication), and exceptions thrown inside `finalizeCapturedPayment` do not update `payment_events.processing_status` to `'failed'`.
  - **Recommended Correction:** Reject webhooks missing `x-razorpay-event-id` or hash the raw body as deterministic fallback, and wrap `finalizeCapturedPayment` in `try/catch` to mark `processing_status = 'failed'` before rethrowing.
  - **Required Regression Test:** Webhook test verifying deterministic deduplication without header and `'failed'` status recording on transient DB error.

- **AUD-006 (MEDIUM) — Express `trust proxy` & Webhook Rate-Limit Isolation**
  - **Module:** `app` / `middleware`
  - **Location:** `backend/src/app.js:29-58`, `backend/src/server.js:12`
  - **Evidence:** `app.set('trust proxy', ...)` is not configured, and `/api/v1/webhooks/razorpay` shares the global `120 req/min` IP rate limiter (`app.js:48`).
  - **Recommended Correction:** Configure narrow `trust proxy` from env for staging/production and give `/api/v1/webhooks/razorpay` its own dedicated rate limiter / exemption from browser-session throttling.
  - **Required Regression Test:** Proxy header + webhook burst test.

- **AUD-007 (MEDIUM) — `AdminOrdersPage` Omits Address Snapshot & Reservation Expiry Display**
  - **Module:** `admin` frontend
  - **Location:** `frontend/src/pages/admin/AdminOrdersPage.jsx:56-70`, `backend/src/modules/admin/admin.repository.js:428`
  - **Evidence:** `findAdminOrderDetailById` returns `addressSnapshot` and `reservations`, but `AdminOrdersPage.jsx` only renders customer email, total, and seller suborders.
  - **Recommended Correction:** Render `addressSnapshot` and `reservations` status/expiry in `AdminOrdersPage.jsx`.
  - **Required Regression Test:** Frontend test asserting admin order detail renders delivery snapshot and reservation status.

- **AUD-008 (MEDIUM) — Stale Empty-State Copy on `SellerOrdersPage`**
  - **Module:** `seller` frontend
  - **Location:** `frontend/src/pages/seller/SellerOrdersPage.jsx:41`
  - **Evidence:** Empty state reads `"once checkout is enabled"`, even though checkout is active in Phase 11A.2.
  - **Recommended Correction:** Update copy to reflect active checkout and upcoming Phase 11C fulfilment transitions.

### Low Findings

- **AUD-009 (LOW) — Vite Main Entry Chunk Exceeds 500 kB**
  - **Module:** `frontend` build
  - **Location:** `frontend/vite.config.js`
  - **Evidence:** `vite build` reports `dist/assets/index-*.js` at `~536.6 kB` (>500 kB warning threshold).
  - **Recommended Correction:** Configure `manualChunks` / `codeSplitting` for `react-router`, `@tanstack/react-query`, and `lucide-react` during a later polish pass.

---

## 7. Recommended Implementation Sequence

1. **Immediate (Finish Phase 11B Live):** Approve & apply `010_payment_exceptions.sql`, configure `rzp_test_*` keys in `backend/.env`, add receipt-lookup recovery (`AUD-003`) + webhook hardening (`AUD-005`), and execute live Razorpay Test Mode E2E.
2. **Next (Phase 11C):** Implement seller order fulfilment (`accepted -> packed -> shipped`), shipment tracking, and buyer/admin delivery confirmation (`AUD-004`).
3. **Following (Phase 12+):** Implement `ledger_entries`, demo `payouts`, refund exception handling, and `trust proxy` / production deployment hardening (`AUD-006`).
