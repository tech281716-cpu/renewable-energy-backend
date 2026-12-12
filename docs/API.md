# AminoWeb API Contract

Base path: `/api/v1`  
Development origin: Vite proxies `/api/v1` to Express on `127.0.0.1:4000`.  
Mutations require exact `APP_ORIGIN` in the `Origin` header and `Content-Type: application/json` when sending a body.

## Response envelopes

Success: `{ "success": true, "data": { ... }, "meta": { "requestId": "..." } }`  
Error: `{ "success": false, "error": { "code": "...", "message": "...", "fieldErrors"?: { ... } }, "meta": { "requestId": "..." } }`

Internal errors, secrets, and database details are never returned to clients. Every response includes `X-Request-Id`.

## Health

- `GET /api/v1/health` — Runs `SELECT 1` (`200` healthy / `503` `database_unavailable`).

## Public Marketplace Catalogue (`/api/v1/catalog/*`, read-only)

- `GET /api/v1/catalog/categories` — Active categories with eligible published product counts.
- `GET /api/v1/catalog/brands` — Active brands with eligible published product counts.
- `GET /api/v1/catalog/products` — Paginated (`default 20`, `max 50`), searchable, filterable (`category`, `brand`, `minPricePaise`, `maxPricePaise`, `capacityUnit`, `minCapacity`, `maxCapacity`, `inStock`, `subsidy`, `state`), sortable (`latest`, `price_asc`, `price_desc`, `relevance`) listing of publicly eligible products. Exposes customer-safe fields only.
- `GET /api/v1/catalog/products/:slug` — Public product detail by slug with images, specifications, approved active subsidies, seller store verification badge, and up to 4 related eligible products (`404` for hidden/ineligible products).
- `GET /api/v1/catalog/products/:slug/images/:imageId/content` — Public image delivery (`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`) strictly for publicly eligible products (`404` for hidden/ineligible products or cross-product image IDs).
- `GET /api/v1/catalog/subsidies` — Active administrator-managed subsidy schemes with state applicability and non-guarantee disclaimers.

## Multi-Seller Shopping Cart (`/api/v1/cart*`, requires `buyer` role)

- `GET /api/v1/cart` — Retrieves the authenticated buyer's persistent cart, revalidating all items against authoritative product eligibility and stock, grouped by seller (`sellerGroups`) with indicative integer-paise totals.
- `POST /api/v1/cart/items` — Adds `{ productId, quantity }` (integer `1..100`) to the buyer's cart after validating eligibility and available stock (`FOR UPDATE` row lock; never reserves inventory). Increments existing product line safely up to `availableQty`.
- `PATCH /api/v1/cart/items/:id` — Updates quantity of an owned cart item (`404` for other buyers) after revalidating eligibility and `availableQty`.
- `DELETE /api/v1/cart/items/:id` — Removes an owned cart item (allowed even if the product was subsequently unpublished or suspended).
- `DELETE /api/v1/cart` — Clears all items from the authenticated buyer's cart.

## Authentication

- `POST /api/v1/auth/buyer/register` — Public buyer signup (`role = 'buyer'`).
- `POST /api/v1/auth/seller/register` — Public seller signup + draft `seller_profiles` in transaction (`role = 'seller'`, `kyc_status = 'draft'`).
- `POST /api/v1/auth/login` — Authenticates credentials + `portal` (`buyer | seller | admin`), sets HttpOnly `aminoweb_sid` cookie.
- `POST /api/v1/auth/logout` — Revokes active session in DB and clears `aminoweb_sid` cookie.
- `GET /api/v1/auth/me` — Returns `{ user, sellerProfile? }` for active session (`401` if missing/expired/revoked).

## Customer Dashboard (`/api/v1/buyer/*`, requires `buyer` role)

- `GET /api/v1/buyer/dashboard` — Returns buyer profile, real DB counts (`totalOrders`, `activeOrders`, `savedAddresses`, `unreadNotifications`), and up to 5 recent orders.
- `GET /api/v1/buyer/dashboard/summary?range=7d|30d|90d`, `GET /api/v1/buyer/dashboard/recent-orders` — Buyer dashboard summary (`ordersByPaymentState`, `subordersByStatus`, `activeShipments`) and recent orders with derived `fulfilmentStatus`.
- `GET /api/v1/buyer/profile` — Returns authenticated buyer profile.
- `PATCH /api/v1/buyer/profile` — Updates `fullName` and optional `phone` (`email`, `role`, `status` cannot be mutated).
- `GET /api/v1/buyer/addresses` — Lists buyer's saved addresses (`isDefault DESC, updatedAt DESC`).
- `POST /api/v1/buyer/addresses` — Creates a delivery address (Indian 6-digit `pincode`); clears prior default in a transaction when `isDefault: true`.
- `PATCH /api/v1/buyer/addresses/:id` — Updates an address owned by the buyer (`404` otherwise).
- `DELETE /api/v1/buyer/addresses/:id` — Deletes an address owned by the buyer (`404` otherwise).
- `GET /api/v1/buyer/orders` — Paginated read-only order history (`page`, `pageSize`).
- `GET /api/v1/buyer/orders/:id` — Read-only order detail with delivery snapshot, seller suborders, items, shipment tracking, and inventory reservation expiry (`404` if not owned by buyer).
- `POST /api/v1/buyer/orders/:id/cancel` — Cancels an unpaid `created` order with no active/ambiguous payment attempt, releasing `inventory_reservations` and decrementing `products.reserved_qty` atomically (`409` if already paid/expired/ambiguous).

## Checkout (`/api/v1/checkout*`, requires `buyer` role)

- `POST /api/v1/checkout/preview` — Validates buyer, delivery address ownership, cart items, seller KYC/category permissions, and available stock; returns seller-wise groupings, authoritative integer-paise totals, demo free shipping, and SHA-256 `previewToken` without mutating inventory or creating orders.
- `POST /api/v1/checkout` — Idempotent transactional checkout (`addressId`, `idempotencyKey`, `previewToken`). Locks buyer, cart, and sorted `products` rows (`FOR UPDATE`), lazily reclaims safely expired unpaid holds, revalidates eligibility and `previewToken` (`409 preview_stale` on price/cart drift), creates 1 parent `orders` row (`payment_state = 'created'`), `seller_orders` (`awaiting_payment`, commission snapshot), `order_items` snapshots, and 15-minute `inventory_reservations` while preserving the buyer's cart until Phase 11B payment verification.

## Payments & Webhooks (`/api/v1/payments/*`, `/api/v1/webhooks/razorpay`)

- `GET /api/v1/payments/config` (buyer) — Returns `{ provider, mode: 'test', configured, keyId }` (never exposes `RAZORPAY_KEY_SECRET` or `RAZORPAY_WEBHOOK_SECRET`; rejects live credentials).
- `POST /api/v1/buyer/orders/:id/payment/initiate` (buyer) — Revalidates order ownership, active reservation, and seller/category eligibility; inserts durable local `payments` initiation row before calling Razorpay `/v1/orders` outside DB transactions; reuses eligible existing `provider_order_id`.
- `POST /api/v1/payments/verify` (buyer) — Verifies Razorpay HMAC-SHA256 signature against DB-stored `provider_order_id`, fetches authoritative Razorpay payment capture status outside DB transactions, and invokes `finalizeCapturedPayment`.
- `POST /api/v1/webhooks/razorpay` (raw-body, `Origin`-exempt) — Verifies `X-Razorpay-Signature` on exact raw body bytes, deduplicates on `x-razorpay-event-id` via `payment_events.provider_event_id`, handles out-of-order events safely, and invokes `finalizeCapturedPayment` on `payment.captured` / `order.paid`.
- `POST /api/v1/admin/payments/:id/reconcile` (admin) — Fetches authoritative Razorpay order payments (or looks up by unique receipt when `provider_order_id` is missing) or flags `needs_review` / `failed` with required audit note (no manual mark-as-paid bypass).
- `POST /api/v1/admin/payments/reconcile-pending` (admin) — Triggers the idempotent, concurrency-safe pending payment recovery job (reconciling payments older than 15 minutes against authoritative Razorpay state).
- `GET /api/v1/admin/payment-exceptions`, `GET /api/v1/admin/payment-exceptions/:id`, `POST /api/v1/admin/payment-exceptions/:id/resolve` (admin) — List, inspect, and resolve `payment_exceptions` with required `resolutionNote` (`409 unresolved_captured_funds` if captured funds remain unfinalized/unrefunded).
- `GET /api/v1/buyer/notifications` — Paginated notifications belonging to the buyer.
- `PATCH /api/v1/buyer/notifications/:id/read` — Marks an owned notification as read (`404` otherwise).
- `POST /api/v1/buyer/security/change-password` — Verifies `currentPassword`, hashes `newPassword` with `scrypt`, revokes all user sessions atomically, logs audit event, and clears cookie.

## Seller Dashboard (`/api/v1/seller/*`, requires `seller` role)

- `GET /api/v1/seller/dashboard` — Returns seller profile, real DB counts (`totalProducts`, `approvedProducts`, `pendingReviewProducts`, `lowStockProducts`, `totalOrders`, `activeOrders`, `unreadNotifications`), and up to 5 recent seller suborders.
- `GET /api/v1/seller/dashboard/summary?range=7d|30d|90d`, `sales-series`, `best-products`, `low-stock`, `recent-orders` — Seller-scoped SQL aggregates in integer paise (`pendingEarningsPaise`, `deliveredEarningsPaise`, `gmvPaise`, IST day series with zeros for missing days).
- `GET /api/v1/seller/profile` — Returns authenticated seller business profile.
- `PATCH /api/v1/seller/profile` — Updates permitted display/contact fields (`storeName`, `serviceRegion`, `supportEmail`, `supportPhone`); rejects legal/verification/commission/role fields.
- `GET /api/v1/seller/verification` — Returns `kycStatus`, `isEditable`, `business` fields, completeness, required document checklist, and safe document metadata (`object_key` never exposed).
- `PATCH /api/v1/seller/verification/business` — Updates seller onboarding business fields when `kycStatus` is `draft`, `needs_info`, or `rejected`.
- `POST /api/v1/seller/verification/documents` — Multipart upload (`docType`, `file`, max 2 MB, PDF/PNG/JPEG magic-byte validated) in editable KYC states.
- `PUT /api/v1/seller/verification/documents/:id` — Replaces an owned KYC document in editable states while preserving the prior file until DB update succeeds.
- `GET /api/v1/seller/verification/documents/:id/content` — Authenticated private document delivery (`Cache-Control: private, no-store`).
- `DELETE /api/v1/seller/verification/documents/:id` — Deletes an owned KYC document in editable states.
- `POST /api/v1/seller/verification/submit` — Transactional submission (`draft | needs_info | rejected -> submitted`) requiring complete business info, all 4 required document types, and `categoryIds` (>= 1 active unique category); increments `kyc_submission_version` and supersedes prior initial category requests.
- `GET /api/v1/seller/categories` — Returns approved/revoked category permissions, request history, and eligible requestable categories.
- `GET /api/v1/seller/category-requests`, `POST /api/v1/seller/category-requests` — List or submit an additional category request (`categoryId`, `reason` min 5 chars) for KYC-approved sellers.
- `GET /api/v1/seller/catalog-options` — Active administrator-managed categories, brands, and subsidy schemes for seller product forms.
- `GET /api/v1/seller/products` — Paginated seller-owned products with optional `status` and `q` search filters.
- `POST /api/v1/seller/products` — Create a seller-owned product draft (`pricePaise` integer paise, unique `(seller_id, sku)`).
- `GET /api/v1/seller/products/:id` — Seller-owned product detail with completeness, visibility/purchase eligibility, specifications, images, and subsidy associations (`404` for other sellers).
- `PATCH /api/v1/seller/products/:id` — Update permitted product fields; routine `pricePaise` changes keep approval, while material content changes on `approved` products reset status to `draft` and unpublish immediately.
- `PATCH /api/v1/seller/products/:id/stock` — Transactional stock adjustment (`FOR UPDATE`), blocking reduction below `reservedQty` (`409`) and direct `reservedQty` manipulation (`422`).
- `POST /api/v1/seller/products/:id/specifications`, `DELETE /api/v1/seller/products/:id/specifications/:specId` — Add/update/delete renewable energy specifications (max 20; resets `approved` to `draft`).
- `POST /api/v1/seller/products/:id/images`, `PATCH /api/v1/seller/products/:id/images/:imageId`, `DELETE /api/v1/seller/products/:id/images/:imageId`, `GET /api/v1/seller/products/:id/images/:imageId/content` — Private product image upload (PNG/JPEG/WebP, max 2 MB, max 6 images, dimension & magic-byte validation, orphan cleanup), ordering/altText/primary selection, deletion, and owner-only delivery.
- `POST /api/v1/seller/products/:id/subsidies`, `DELETE /api/v1/seller/products/:id/subsidies/:schemeId` — Propose or remove association with an active administrator-managed subsidy scheme (`review_status = pending`).
- `POST /api/v1/seller/products/:id/submit` — Approved-seller-only submission (`draft | rejected -> pending_review`) after verifying completeness (>=1 spec, >=1 image).
- `POST /api/v1/seller/products/:id/publish`, `POST /api/v1/seller/products/:id/unpublish`, `POST /api/v1/seller/products/:id/archive` — Publish/unpublish approved products or safely archive without deleting historical order/reservation references.
- `GET /api/v1/seller/inventory` — Paginated seller-owned stock (`stockOnHand`, `reservedQty`, `availableQty`, `stockStatus`).
- `POST /api/v1/buyer/suborders/:id/confirm-delivery` — Buyer confirms delivery of an owned `delivered` sub-order (`delivered -> completed`).
- `GET /api/v1/seller/orders` — Paginated read-only seller suborders.
- `GET /api/v1/seller/orders/:id` — Read-only seller suborder detail with items, shipment, and fulfilment destination (`404` if owned by another seller).
- `POST /api/v1/seller/orders/:id/accept`, `reject`, `pack`, `ship`, `deliver` — Seller sub-order fulfilment transitions (`reject` requires `reason` and restores stock once + creates refund obligation; `ship` requires `courier` & `trackingNumber`). Illegal transitions return `409`.
- `GET /api/v1/seller/earnings` — Honest gross paid-order summary with explicit note that `ledger_entries`/`payouts` are deferred.
- `GET /api/v1/seller/notifications` — Paginated seller notifications.
- `PATCH /api/v1/seller/notifications/:id/read` — Marks an owned notification as read (`404` otherwise).
- `POST /api/v1/seller/security/change-password` — Verifies `currentPassword`, hashes `newPassword` with `scrypt`, revokes all user sessions atomically, logs audit event, and clears cookie.

## Super Admin Dashboard (`/api/v1/admin/*`, requires `admin` role)

- `GET /api/v1/admin/dashboard` — Platform metrics, recent sellers, pending queues, and recent audit activity.
- `GET /api/v1/admin/dashboard/summary?range=7d|30d|90d`, `sales-series`, `orders-by-status`, `top-sellers`, `top-categories`, `pending-actions`, `recent-activity` — Platform-wide SQL aggregates in integer paise (paid-only GMV reconciling with seller totals, IST day series, SLA overdue count, and sanitized activity without details JSON).
- `GET /api/v1/admin/users`, `GET /api/v1/admin/users/:id` — Paginated user list (search, role/status filters) and safe user detail (no `password_hash`).
- `PATCH /api/v1/admin/users/:id/status` — Suspend/reactivate `buyer` or `seller` with required `reason`; revokes active sessions on suspension; blocks self-suspension and admin account modification.
- `GET /api/v1/admin/sellers`, `GET /api/v1/admin/sellers/:id` — Paginated seller list and detail with completeness and safe document metadata (`object_key` excluded).
- `GET /api/v1/admin/sellers/:id/documents/:documentId/content` — Authenticated private document delivery for administrator review (`Cache-Control: private, no-store`).
- `POST /api/v1/admin/sellers/:id/approve` — Transactional approval (`submitted | under_review -> approved`) with `FOR UPDATE` row lock, `expectedSubmissionVersion` stale-revision check (`409`), per-category `categoryDecisions` (partial approval, >= 1 approved, required rejection reasons), completeness/active-account checks, notification, and audit log.
- `GET /api/v1/admin/category-requests`, `GET /api/v1/admin/category-requests/:id` — Filterable admin category request queue and detail with seller permissions.
- `POST /api/v1/admin/category-requests/:id/approve`, `POST /api/v1/admin/category-requests/:id/reject` — Approve or reject a pending category request (rejection requires `reason` min 5 chars).
- `GET /api/v1/admin/sellers/:id/categories`, `POST /api/v1/admin/sellers/:id/categories/:categoryId/revoke` — Inspect seller category permissions or revoke an approved category (`reason` min 5 chars), immediately unpublishing affected seller products.
- `POST /api/v1/admin/sellers/:id/request-info` — Transactional request for information (`submitted | under_review -> needs_info`) requiring `reason`.
- `POST /api/v1/admin/sellers/:id/reject` — Transactional rejection (`submitted | under_review -> rejected`) requiring `reason`.
- `GET /api/v1/admin/products` — Platform-wide product overview with search & status filters.
- `GET /api/v1/admin/products/:id`, `GET /api/v1/admin/products/:id/images/:imageId/content` — Administrator product moderation detail and private image inspection.
- `POST /api/v1/admin/products/:id/approve` — Transactional approval (`pending_review -> approved`) with `FOR UPDATE`, stale-revision check (`expectedUpdatedAt`), seller eligibility check, completeness check, notification, and audit log.
- `POST /api/v1/admin/products/:id/reject` — Transactional rejection (`pending_review -> rejected`) requiring `reason` (min 5 chars), notification, and audit log.
- `POST /api/v1/admin/products/:id/unpublish`, `POST /api/v1/admin/products/:id/archive` — Administrator unpublish or archive with required `reason`.
- `POST /api/v1/admin/products/:id/subsidies/:schemeId/review` — Administrator review (`approved | rejected`) of a seller-proposed subsidy association.
- `GET /api/v1/admin/categories`, `POST /api/v1/admin/categories`, `PATCH /api/v1/admin/categories/:id` — Category CRUD + active/inactive toggle (unique slug enforcement).
- `GET /api/v1/admin/brands`, `POST /api/v1/admin/brands`, `PATCH /api/v1/admin/brands/:id` — Brand CRUD + active/inactive toggle.
- `GET /api/v1/admin/orders`, `GET /api/v1/admin/orders/:id` — Marketplace-wide orders and seller suborders with derived `fulfilmentStatus`.
- `POST /api/v1/admin/suborders/:id/override` — Administrator sub-order state override (`cancelled | delivered | completed`) with required `reason`; enforces verified `paid` state and state machine.
- `POST /api/v1/admin/fulfilment/run-jobs` — Runs `flagOverdueUnacceptedSuborders` and `autoCompleteDeliveredSuborders` under single-run MySQL leases.
- `GET /api/v1/admin/subsidies`, `POST /api/v1/admin/subsidies`, `PATCH /api/v1/admin/subsidies/:id` — Government subsidy scheme CRUD (`https://` official URL, `lastVerifiedAt`, state codes).
- `GET /api/v1/admin/payments` — Read-only payment monitoring (test-mode labelled; no raw provider secrets/payloads).
- `GET /api/v1/admin/audit` — Paginated, filterable, read-only audit log viewer.
- `GET /api/v1/admin/settings`, `PATCH /api/v1/admin/settings` — Allowlisted demo commission setting (`defaultCommissionBps` integer `0–10000`).
- `POST /api/v1/admin/security/change-password` — Verifies `currentPassword`, hashes `newPassword` with `scrypt`, revokes all sessions atomically, logs audit event, and clears cookie.

Unknown `/api` routes return a JSON `404`.
