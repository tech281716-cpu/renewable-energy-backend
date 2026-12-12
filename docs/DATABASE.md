# AminoWeb Database Schema & Migrations

**Engine:** MySQL 8.0 (`InnoDB`, `utf8mb4`, `utf8mb4_0900_ai_ci`, UTC timestamps)  
**Money & Rates:** Integer `BIGINT UNSIGNED` paise (`INR`), integer basis points (`bps <= 10000`)  
**Runtime User:** `aminoweb_app@127.0.0.1` (`SELECT, INSERT, UPDATE, DELETE` on `aminoweb.*` only)

---

## 1. Migration Execution Order

Run migrations using an authorized MySQL administrator or migration account (never `aminoweb_app`), in numbered order:

1. `001_auth_users_sessions.sql` — `users`, `sessions`
2. `002_seller_profiles_documents.sql` — `seller_profiles`, `seller_documents`
3. `003_product_catalogue.sql` — `categories`, `brands`, `products`, `product_images`, `product_specifications`
4. `004_customer_addresses_carts.sql` — `addresses`, `carts`, `cart_items`
5. `005_orders_inventory_shipments.sql` — `orders`, `seller_orders`, `order_items`, `inventory_reservations`, `shipments`
6. `006_payments.sql` — `payments`, `payment_events`
7. `007_subsidies.sql` — `subsidy_schemes`, `subsidy_states`, `product_subsidies`
8. `008_platform_management.sql` — `notifications`, `audit_logs`, `settings`
9. `009_seller_category_permissions.sql` — `seller_profiles.kyc_submission_version`, `seller_categories`, `seller_category_requests`
10. `010_payment_exceptions.sql` — `payment_exceptions` (Phase A1 durable exception queue with `open_key` deduplication)

Migration history is recorded in `schema_migrations (version, checksum_sha256, applied_at)`.

> [!WARNING]
> MySQL DDL statements (`CREATE TABLE`, `ALTER TABLE`) perform implicit commits and are not transactionally rolled back on failure. If a migration fails mid-file, inspect existing tables in `aminoweb`, resolve the partial state, and re-run `npm run migrate` from `backend/`.

---

## 2. Table Inventory

| Group | Table | Purpose | Primary Key | Key FKs & Constraints |
|---|---|---|---|---|
| Meta | `schema_migrations` | Tracks applied SQL migrations and SHA-256 checksums | `version` | — |
| A | `users` | Buyer, seller, and admin accounts (`scrypt` hash only) | `id` | `UNIQUE(email)`, `idx_users_role_status(role, status)` |
| A | `sessions` | DB-backed opaque session token SHA-256 hashes | `id` | `FK user_id -> users`, `UNIQUE(token_hash)`, `idx_sessions_expires_at` |
| B | `seller_profiles` | Seller business details, KYC state, submission version, and commission override | `id` | `UNIQUE(user_id)`, `UNIQUE(store_slug)`, `FK user_id/reviewed_by -> users` |
| B | `seller_documents` | Private KYC object-storage keys and review state | `id` | `UNIQUE(object_key)`, `FK seller_id -> seller_profiles`, `CHECK(size_bytes > 0)` |
| B | `seller_categories` | Explicit admin-approved/revoked seller-category selling permissions | `id` | `UNIQUE(seller_id, category_id)`, `chk_sc_approved_meta`, `chk_sc_revoked_meta` |
| B | `seller_category_requests` | Immutable initial (KYC) and additional category request audit history | `id` | `UNIQUE(seller_id, category_id, active_pending_flag)`, `FK kyc_submission_version` |
| C | `categories` | Hierarchical product categories | `id` | `UNIQUE(slug)`, `FK parent_id -> categories`, `idx_categories_active_sort` |
| C | `brands` | Equipment manufacturers/brands | `id` | `UNIQUE(name)`, `UNIQUE(slug)` |
| C | `products` | Seller-owned renewable energy listings | `id` | `UNIQUE(seller_id, sku)`, `UNIQUE(slug)`, `CHECK(price_paise > 0)`, `CHECK(reserved_qty <= stock_on_hand)` |
| C | `product_images` | Ordered product image references | `id` | `FK product_id -> products` (`ON DELETE CASCADE`) |
| C | `product_specifications` | Normalized key/value/unit specs per product | `id` | `UNIQUE(product_id, spec_key)`, `FK product_id -> products` |
| D | `addresses` | Buyer delivery addresses | `id` | `FK buyer_id -> users`, `idx_addresses_buyer(buyer_id, is_default)` |
| D | `carts` | One persistent cart per buyer | `id` | `UNIQUE(buyer_id)`, `FK buyer_id -> users` |
| D | `cart_items` | Cart line items | `id` | `UNIQUE(cart_id, product_id)`, `CHECK(quantity > 0)` |
| E | `orders` | Parent buyer checkout order and idempotency key | `id` | `UNIQUE(order_no)`, `UNIQUE(buyer_id, idempotency_key)`, `CHECK(grand_total_paise > 0)` |
| E | `seller_orders` | Per-seller fulfilment suborder and commission snapshot | `id` | `UNIQUE(suborder_no)`, `UNIQUE(order_id, seller_id)`, `CHECK(commission_bps <= 10000)` |
| E | `order_items` | Immutable line-item title/SKU/price snapshots | `id` | `FK seller_order_id -> seller_orders`, `FK product_id -> products` (`RESTRICT`) |
| E | `inventory_reservations` | Expiring stock holds for pending checkouts | `id` | `UNIQUE(order_id, product_id)`, `idx_inventory_reservations_product_status_exp` |
| E | `shipments` | Courier and tracking details per seller suborder | `id` | `UNIQUE(seller_order_id)`, `FK seller_order_id -> seller_orders` |
| F | `payments` | Payment attempt and provider order/payment IDs | `id` | `UNIQUE(provider_order_id)`, `UNIQUE(provider_payment_id)`, `FK order_id -> orders` |
| F | `payment_events` | Deduplicated provider webhook/event log | `id` | `UNIQUE(provider_event_id)`, `FK payment_id -> payments` |
| G | `subsidy_schemes` | Government subsidy scheme metadata and official URL | `id` | `UNIQUE(slug)`, `idx_subsidy_schemes_active` |
| G | `subsidy_states` | Applicable state codes per scheme | `(scheme_id, state_code)` | `FK scheme_id -> subsidy_schemes` |
| G | `product_subsidies` | Seller-proposed, admin-reviewed product subsidy tags | `(product_id, scheme_id)` | `FK product_id -> products`, `FK scheme_id -> subsidy_schemes` |
| H | `notifications` | In-app owner-scoped notifications | `id` | `FK user_id -> users`, `idx_notifications_user_read` |
| H | `audit_logs` | Redacted administrative and security audit trail | `id` | `FK actor_id -> users`, `idx_audit_logs_entity` |
| H | `settings` | Admin-managed platform JSON configuration | `setting_key` | `FK updated_by -> users` |
| I | `payment_exceptions` | Admin manual review queue for late/ambiguous captures (`010`) | `id` | `FK payment_id -> payments`, `FK order_id -> orders`, `uq_pe_open_key` |
| J | `seller_order_events` | Immutable sub-order status transition history (`011`, `BEFORE UPDATE/DELETE` triggers) | `id` | `FK seller_order_id -> seller_orders`, `FK actor_user_id -> users` |
| J | `seller_order_refund_obligations` | Sub-order refund obligation recorded on seller rejection/cancel (`011`) | `id` | `UNIQUE seller_order_id -> seller_orders`, `FK order_id -> orders` |

---

## 3. Status Values & Service-Layer Transitions

- `users.role`: `buyer | seller | admin` (never self-escalated; `admin` seeded via protected CLI only)
- `users.status`: `active | suspended`
- `seller_profiles.kyc_status`: `draft -> submitted -> under_review -> approved | needs_info | rejected` (`needs_info -> submitted`; `approved <-> suspended`)
- `products.status`: `draft -> pending_review -> approved | rejected` (`rejected -> draft`; `approved -> archived | pending_review` on material edits)
- `inventory_reservations.status`: `active -> consumed | released` (lazy expiry transitions `active -> released` once)
- `orders.payment_state` / `payments.status`: `created | pending | paid | failed | expired | needs_review | refunded | simulated`
- `seller_orders.status`: `awaiting_payment -> placed -> accepted -> packed -> shipped -> delivered -> completed` (or `cancelled`)
- `product_subsidies.review_status`: `pending -> approved | rejected`

---

## 4. Deferred Tables (Next Commerce/Finance Milestones)

The following tables from [ARCHITECTURE.md](file:///d:/AminoWeb/docs/ARCHITECTURE.md) are intentionally deferred until the payment-exception, ledger, payout, and review milestones:

- `payment_exceptions` (admin manual review queue for late/ambiguous captures)
- `ledger_entries` (seller earnings and commission accrual)
- `payouts`, `payout_entries` (demo settlement records)
- `reviews` (delivered-order buyer product reviews)

---

## 5. Seed Execution

Seeds are idempotent (`ON DUPLICATE KEY UPDATE`) and seed only the four initial categories (`Solar Panels`, `Inverters`, `Batteries`, `Accessories`):

```powershell
cd D:\AminoWeb\backend
npm run seed
```

---

## 6. Entity-Relationship Diagram

```mermaid
erDiagram
  users ||--o{ sessions : has
  users ||--o| seller_profiles : owns
  seller_profiles ||--o{ seller_documents : submits
  categories ||--o{ products : groups
  brands ||--o{ products : brands
  seller_profiles ||--o{ products : lists
  products ||--o{ product_images : has
  products ||--o{ product_specifications : defines
  users ||--o{ addresses : saves
  users ||--o| carts : owns
  carts ||--o{ cart_items : contains
  products ||--o{ cart_items : referenced_in
  users ||--o{ orders : places
  orders ||--o{ seller_orders : splits_into
  seller_profiles ||--o{ seller_orders : fulfils
  seller_orders ||--o{ order_items : contains
  seller_orders ||--o| shipments : ships_via
  orders ||--o{ inventory_reservations : reserves
  orders ||--o{ payments : paid_by
  payments ||--o{ payment_events : logs
  subsidy_schemes ||--o{ subsidy_states : covers
  products ||--o{ product_subsidies : tagged_with
  subsidy_schemes ||--o{ product_subsidies : applies_to
  users ||--o{ notifications : receives
  users ||--o{ audit_logs : performs
```
