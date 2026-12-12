# AminoWeb decision register — v1.2

Decisions below record the lead's development approvals. Development defaults are not commercial policy. Record later changes with date and approver.

| ID | Decision | Status |
|---|---|---|
| D1 | Solo developer assisted by Google Antigravity. Three-working-day MVP timebox remains a target, not a delivery guarantee. | Approved for development |
| D2 | React, Vite, JavaScript, Tailwind CSS, shadcn/ui, Node.js, Express and MySQL. | Lead approved |
| D3 | Local development first; production architecture is a single Express origin serving the API and built frontend. Final hosting providers remain undecided. Local scaffolding is authorized; staging deployment is not part of this phase. | Approved architecture; providers pending |
| M1 | Project name AminoWeb; currency INR. | Development default |
| M2 | Password hashing uses Node.js `crypto.scrypt`; authentication uses database-backed server-side sessions with opaque tokens. JWT is not required. | Development default |
| M3 | Free shipping and tax-inclusive demo prices; GST invoice deferred. These do not establish commercial tax or shipping policy. | Development default; commercial policy unapproved |
| M4 | Commission is configurable demonstration value only; no commercial rate or live payout is approved. | Development default; commercial policy unapproved |
| M5 | Razorpay test mode only. No live payment credentials or transactions. | Development default; test account availability pending |
| M6 | Synthetic sample documents only for KYC. | Development default; production KYC policy unapproved |
| M7 | Local development database name `aminoweb`; application runtime uses a restricted database user, not root. | Authorized for this phase |
| M8 | Initial categories: Solar Panels, Inverters, Batteries and Accessories. Quote-first products deferred. | Development default |
| M9 | AminoWeb placeholder wordmark until official brand assets are supplied. Solar Horizon visual system: Midnight Navy `#101820`, Warm Ivory `#F7F6F2`, Solar Amber `#ECA72C`, Deep Slate `#243746`, White `#FFFFFF`, Cool Grey `#64748B`, Soft Border `#E2E5E9`; Manrope headings and Inter body. Green is reserved for functional status. | Phase 2 design direction approved; official brand/assets pending |
| M10 | Motion for React is the animation foundation. GSAP and Three.js are deferred unless a later need is justified and approved. | Development default |
| M11 | Local `aminoweb-design-taste` and `aminoweb-ui-ux` skills are used. External `design-taste-frontend` remains quarantined and inactive. | Approved constraint |
| T1 | Opaque database sessions, async scrypt, exact same-origin mutation checks, lazy stock expiry, transactional inventory and manual payment exception review. No JWT, scheduled reconciliation or stock cleanup jobs in MVP. | Technical architecture requirement |
| D5 | Phase 2 visual direction supersedes the earlier forest-dominant palette: **Solar Horizon — The Future of Energy, Connected.** Technical, security, and commercial decisions are unchanged. | Approved for Phase 2 design implementation, 7 December 2026 |
| D6 | Seller-category assignment workflow (Super Admin assigning permitted product categories to each seller) is under consideration. Not implemented and no schema changes in Phase 11A.1; cart eligibility remains centralized and extensible for future category-permission rules. | Pending team lead confirmation |

No application code, migrations, deployment, or test results are implied by this register. Commercial GST treatment, commission economics, real KYC policy, live payment, payouts, and final hosting providers remain unapproved or pending.

## D6 — Seller Category Request, Approval & Selling Authorization (Phase 10C)
- **Approved:** Two-table model via `database/migrations/009_seller_category_permissions.sql`:
  - `seller_profiles.kyc_submission_version` (`BIGINT UNSIGNED NOT NULL DEFAULT 0`) increments on every KYC submission so admin approval verifies `expectedSubmissionVersion` (`409 stale_revision` on mismatch).
  - `seller_categories` stores current seller-category selling permissions (`status` has no default `'approved'`; requires explicit admin approval metadata and revocation metadata on revoke).
  - `seller_category_requests` stores immutable initial (KYC) and post-KYC additional category requests (`pending | approved | rejected | superseded`) with generated `active_pending_flag` + unique pending-request constraint.
- **Partial Approval & Resubmission:** Admin may approve a subset of requested categories (minimum 1) and reject others with per-category reasons during KYC approval; KYC resubmission supersedes prior initial requests while preserving history.
- **Enforcement & Revocation:** Seller product creation, category change, submission, publication, admin product approval, and `PUBLIC_ELIGIBILITY_SQL` / `evaluateProductVisibility` / cart validation all enforce active `seller_categories.status = 'approved'`. Revoking a category immediately sets `products.published_at = NULL` for that seller/category in the same transaction.

## D7 — Checkout, Inventory Reservations & Multi-Seller Order Splitting (Phase 11A.2)
- **Strict Cart Eligibility:** All cart items must be eligible before checkout confirmation (`422 checkout_ineligible` otherwise); customers remove/update unavailable items explicitly rather than silent exclusion.
- **Single Active Unpaid Order Policy:** Buyers with an existing `created` order holding active unexpired `inventory_reservations` receive `409 active_unpaid_order_exists` until they inspect/cancel it or it expires, preventing reservation hoarding across distinct idempotency keys.
- **Cart Preservation:** Carts are NOT cleared at checkout confirmation; Phase 11B will clear only purchased quantities after verified payment capture.
- **Lazy Expiry Safeguard:** Expired `inventory_reservations` are reclaimed only when `orders.payment_state IN ('created', 'failed', 'expired')` and no `payments` row is `pending | paid | needs_review | refunded | simulated`.

## D8 — Razorpay Test-Mode Payment Integration & Reconciliation (Phase 11B)
- **Test-Mode Guard:** `payments.config.js` enforces `PAYMENT_MODE=test` and rejects `rzp_live_` keys. Only `keyId` is exposed to the browser.
- **Single Finalizer & Conservative Cart Clearing:** Both `POST /api/v1/payments/verify` and `POST /api/v1/webhooks/razorpay` converge on `finalizeCapturedPayment`, deducting `stock_on_hand` & `reserved_qty` atomically once, transitioning `inventory_reservations` to `consumed`, `orders.payment_state` to `paid`, `seller_orders.status` to `placed`, and clearing only `cart_items` with `updated_at <= order.created_at`.
- **Late Capture & Reservation Protection:** Orders with any `payments` row are protected from blind timer expiry; late captures after stock release transition to `needs_review` without negative inventory. Dedicated `payment_exceptions` table (`010_payment_exceptions.sql`) is proposed for owner approval.

## D9 — Safe Reservation Closure Policy (Approved with Updates)
1. **Never release on local failure or timer expiry alone:** An `inventory_reservations` row whose `expires_at` has elapsed while an associated `payments` row is `created`, `pending`, or `uncertain` (`provider_order_id IS NULL`) must **hold or raise/update an `uncertain_initiation` exception**—never release silently.
2. **Authoritative provider closure required:** For any order that has a `payments` row, active reservations may be released **only** after:
   - Empty `createOrder` receipt lookup is **not** proof of no payment: it requires the long configurable grace window (`PAYMENT_UNCERTAIN_CLOSURE_HOURS`, default `24` hours) **AND** an `open` `uncertain_initiation` exception explicitly reviewed (`resolved`) by an administrator before any release; **or**
   - Authoritative Razorpay lookup for `provider_order_id` confirms all provider payments are terminal (`failed`) with zero `created`, `authorized`, or `captured` payments and the reservation window has elapsed.
3. **No-payment-attempted holds:** An unpaid order with `payment_state = 'created'` and **zero** `payments` rows may be safely expired/released after `expires_at <= NOW(3)`.
4. **Late capture invariant:** If a captured payment ever arrives after reservations were released (`order.payment_state = 'expired'` or zero active holds), never deduct negative stock or auto-fulfil; record `paid_after_cancel` in `payment_exceptions`, set `needs_review`, notify admins, and require refund/reconciliation before exception resolution.

## D10 — Seller Order Fulfilment State Machine, Lock Order & Admin Overrides (Phase B1)
- **Sub-Order Flow:** `awaiting_payment -> placed -> accepted -> packed -> shipped -> delivered -> completed` (or `cancelled` from `placed | accepted | packed`).
- **Initial `awaiting_payment -> placed` Event:** Recorded inside `finalizeCapturedPayment` (`payment-finalization.service.js`) in the same transaction without duplicating on replay.
- **Physical Stock Restoration:** `finalizeCapturedPayment` decrements `products.stock_on_hand` and `reserved_qty` when `inventory_reservations` become `consumed`. On sub-order rejection/cancellation, physical stock is restored per `order_items` row inside the same transaction, guarded by `seller_orders.stock_restored_at IS NULL`, and one `seller_order_refund_obligations` row (`amount_paise = item_subtotal_paise + shipping_total_paise`, `status = 'pending'`) is created idempotently.
- **Immutable Audit Trail:** `seller_order_events` enforces immutability via `BEFORE UPDATE` and `BEFORE DELETE` triggers (`SQLSTATE '45000'`).
- **Allowed Admin Overrides:** `placed | accepted | packed -> cancelled`, `shipped -> delivered`, and `delivered -> completed`. Every override requires `reason`, obeys the state machine, never bypasses `orders.payment_state = 'paid'`, and never restores stock twice.
- **Single Lock Order:** `orders -> payments -> seller_orders -> products` (ordered by `id ASC`).
- **Scheduled Jobs:** Payment recovery (`reconcilePendingPayments`), seller accept SLA flagging (`flagOverdueUnacceptedSuborders`, default `48h`), and auto-complete (`autoCompleteDeliveredSuborders`, default `7d` unless open `payment_exceptions`) share `withSingleRunLease` (MySQL `GET_LOCK`/`RELEASE_LOCK`).
