# AminoWeb — Architecture and Experience Blueprint
**Version:** 1.2 (Phase 1 authorization) | **Date:** 7 December 2026 | **Status:** D1 and D2 approved; D3 local-first architecture approved, hosting providers pending. Phase 1 local foundation implementation authorized. Commercial decisions remain unapproved.

## 1. Objective and source reconciliation
AminoWeb is an India-focused, multi-seller renewable-energy commerce marketplace. Customers browse equipment from verified sellers, compare specifications, buy in one checkout and track seller-specific fulfilment. Super Admin governs seller verification, catalogue moderation, subsidy guidance, platform economics and operational oversight.

Source documents: `renewable-energy-marketplace-flow-and-tech-stack(1).pdf` (lead's business scope and recommended stack); `GreenWatt_Marketplace_Architecture_and_Design.md` (prior architecture, database and design proposal); `Pasted text(20261206-165701).txt` (custom JavaScript/MySQL approach); current marketplace starter summary (TypeScript/PostgreSQL/Prisma, unverified). This proposal retains their business flows but chooses a different implementation stack. Do not mix Supabase RLS, Next.js Server Actions or Prisma migrations into this MySQL design. The referenced 3D landing-page ZIP and marketplace starter ZIP are not attached; no code or assets from them have been inspected. Reuse is not assumed.

**Decision to approve:** JavaScript, React/Vite, Express and MySQL (rather than the PDF's Next/Nest/PostgreSQL or Markdown's Next/Supabase). Reason: familiarity and three-day timebox. If the lead mandates PostgreSQL or Next.js, revise the architecture before coding, not halfway through. One repository, one modular monolith, one database, three distinct UI shells. One account has one role (`buyer`, `seller`, `admin`); a seller uses a separate buyer account for shopping in MVP. Admin seeded using a protected CLI, never publicly registered. Seller onboarding portal accessible before approval, commerce operations restricted.

### Review decisions — version 1.1
- D1: solo developer assisted by Google Antigravity. Three working days is a target, not a delivery guarantee. Do not count AI as a second developer.
- D2: lead approved React/Vite/JavaScript, Tailwind CSS, shadcn/ui, Node.js, Express and MySQL.
- D3: local development first; one Express deployment serves the built React app and API on one origin. Final hosting providers remain pending. Local scaffolding does not authorize staging deployment.
- Development defaults: INR, tax-inclusive demo prices, free shipping and no GST invoice; these do not approve commercial tax or shipping policy. Demo commission remains configurable and no rate is approved.
- Use database-backed opaque sessions, built-in Node scrypt, strict same-origin mutation checks, lazy stock expiry, and manual payment exception review. No scheduled reconciliation or stock cleanup jobs in MVP.
- Complete missing API contracts, add a payment exception queue, include Day 0 setup, and require five automated test groups plus manual safety and UI checks.
- Smooth premium landing-page animation is core design polish; heavy 3D is optional. The kit includes eight original workspace skills, including AminoWeb design taste; upstream Taste Skill is a separately reviewed optional install.

## 2. Scope and acceptance scoring
Target 80–90% of **this weighted demo scope** only with sufficient time (more plausible with two developers), not 80–90% of the final commercial system. Solo target is a narrower verified vertical slice, not a promise of 80–90% on this full scorecard; see Section 11. Mark each capability complete only when integrated, visually checked and tested. Partial UI alone scores zero. Core security/checkout gates must pass regardless of score.

| Capability | Weight | Day 3 delivery |
|---|---:|---|
| Foundation, authentication, role isolation | 15 | Must |
| Seller onboarding, sample KYC, admin approval | 15 | Must |
| Product CRUD, inventory, images, moderation | 15 | Must |
| Storefront, search, filters, details, subsidy | 15 | Must |
| Cart, address, transactional order split | 15 | Must |
| Test payment, idempotency and exception handling | 10 | Must for online-payment claim |
| Seller fulfilment, buyer tracking | 8 | Must |
| Admin ledger, commission and demo payouts | 4 | Target |
| Compare, reviews, additional polish | 3 | Stretch |

Use synthetic KYC, sample products, no real bank details or money. If payment test integration cannot pass, use a clearly labelled simulation restricted to demo environment, report payment as incomplete, and disable live payments. A score of 90 does not override mandatory security gates. A production pilot is a separate milestone.

## 3. Stack and dependencies
| Layer | Decision |
|---|---|
| Runtime | Supported Node.js LTS; verify library compatibility and pin versions in lockfile |
| Web | React, Vite, React Router, Tailwind CSS, shadcn/ui JavaScript components |
| State | TanStack Query for server data; React Context for session; local state for forms/UI |
| UI | Lucide React, React Hook Form, Zod, Motion, Recharts |
| API | Express, mysql2/promise, Zod, Node built-in `crypto.scrypt` (asynchronous), cookie-parser, helmet, express-rate-limit, Multer (bounded uploads); DB-backed opaque sessions |
| Data | MySQL InnoDB, versioned SQL migrations, parameterized queries, transactions |
| Files | S3-compatible storage; private documents and controlled product-image access; local private fixture folder for development only |
| Payments | Razorpay Standard Checkout test mode, official Node SDK; Razorpay Route later |
| QA | ESLint, Prettier, Vitest, Supertest, Playwright; axe accessibility check optional |
| Deploy | One managed Node service (Express serves `frontend/dist` and `/api/v1` on one HTTPS origin), managed MySQL, durable object storage |

Use current official documentation and verify versions, licenses and commercial-use constraints before adding dependencies. In development, Vite proxies `/api` to Express; use relative URLs, no cross-origin cookies or permissive CORS. In staging, serve static assets with caching and SPA fallback only for non-API GET navigation; unknown API routes return JSON 404. Keep webhook raw-body route ahead of JSON parsing. Configure proxy trust narrowly for secure cookies and rate limits. Do not install GSAP, Three.js or other animation engines unless a specific visual requires them; Motion is sufficient for MVP. Avoid introducing a second UI library, multiple auth providers, Redis or microservices.

## 4. System architecture
```mermaid
flowchart TB
  B[Buyer] --> UI[React storefront and dashboards]
  S[Seller] --> UI
  A[Super Admin] --> UI
  UI -->|Same origin /api/v1| API[Express serves React and API]
  API --> AUTH[Auth and RBAC]
  API --> CAT[Seller KYC and catalogue]
  API --> COM[Cart, checkout, orders, payments]
  API --> OPS[Admin, subsidy, ledger, audit]
  AUTH --> DB[(MySQL)]
  CAT --> DB
  COM --> DB
  OPS --> DB
  CAT --> FILES[Object storage]
  COM --> RZ[Razorpay test]
  RZ -->|Signed webhook| COM
  OPS --> EMAIL[Email or in-app notifications]
  UI --> GOV[Official subsidy portal link]
```
Frontend routes are convenience guards only. Backend derives identity and ownership from the authenticated user, never from a submitted role/seller ID. Use services for business decisions, repositories for SQL and controllers for HTTP. Transactions live in services and use one checked-out DB connection. Public catalogue uses a read projection that excludes confidential seller fields. Modules communicate through explicit service interfaces, not circular imports. No scheduled reconciliation or inventory cleanup worker in MVP. Verify route and webhook call the same finalizer; a persisted exception queue gives the admin manual review and provider status lookup. The same-origin UI uses relative API paths.

## 5. Domain workflows
### Seller and product lifecycle
```mermaid
flowchart LR
  R[Seller signup] --> K[Business and sample KYC]
  K --> SUB[Submit]
  SUB --> Q{Admin review}
  Q -->|Needs info| K
  Q -->|Reject| X[Rejected with reason]
  Q -->|Approve| D[Seller dashboard]
  D --> P[Product draft]
  P --> V{Admin review}
  V -->|Reject with note| P
  V -->|Approve| L[Public catalogue]
```
KYC: draft → submitted → under_review → approved / needs_info / rejected. Needs-info returns to submitted (incrementing `kyc_submission_version` and superseding prior initial category requests). Sellers select initial product categories during KYC and may request additional categories after KYC approval; Super Admin approves/rejects per-category decisions and can revoke permissions (immediately unpublishing affected products). Product: draft → pending_review → approved / rejected; rejected → draft; approved → archived or pending_review on material edits. Seller can change price and stock through a restricted endpoint without editing approval status. Material title, specs, images, subsidy edits require re-review. Public access requires approved seller, approved category permission (`seller_categories`), and approved/published product. Suspended sellers cannot receive new orders but existing obligations remain visible to authorized parties/admin.

### Checkout and fulfilment
```mermaid
flowchart TD
  C[Cart grouped by seller] --> A[Address and review]
  A --> T[Reprice and reserve stock in DB transaction]
  T --> O[Pending parent order and seller suborders]
  O --> P[Razorpay test checkout]
  P --> V{Captured payment verified?}
  V -->|Yes| F[Idempotent finalize: paid and ledger]
  V -->|Failure or expiry| E[Lazy expiry or manual review]
  E -->|Late captured or ambiguous| X[Admin payment exception]
  F --> S1[Seller A fulfilment]
  F --> S2[Seller B fulfilment]
  S1 --> U[Buyer tracking]
  S2 --> U
```
- Create checkout with a per-buyer idempotency key; snapshot item names, seller, quantity, unit price, tax-inclusive price flag, free shipping and commission policy. Lock product rows by sorted ID; check approved seller/product, reclaim expired holds as below, and reserve stock in one transaction. Create pending parent/suborders and expiring reservation rows. Never hold DB locks during payment provider calls.
- Create a Razorpay test order from immutable server total (INR, integer paise). Provider order IDs and payment IDs are unique where present. An ambiguous provider-create timeout creates an exception; do not issue another provider order blindly. Verify browser signature, expected provider order, amount, currency and captured status using trusted provider data. Webhook validates signature on raw request bytes before parsing. Deduplicate provider event/payment IDs; both entry points converge on a single transactional finalizer. Record event processing atomically with finalization, allowing safe retries after transient failures. Handle deadlocks with bounded retry. No background reconciliation job.
- Lazy reservation expiry: when checkout, inventory mutation or authorized stock check touches a product, lock the affected product and expired reservation rows consistently; transition active expired reservations to released exactly once and decrement reserved_qty. Availability is on_hand minus active holds; public listing may use a read-only availability projection, with checkout authoritative. Never resurrect an expired hold or ship an order with released inventory. The finalizer locks the same rows, rechecks expiry/status and commits stock consumption, paid state, fulfilment and ledger atomically only while all holds are valid. If a capture arrives late, after any hold was released, or amount/currency is inconsistent, record the capture facts and `needs_review`, block fulfilment and ledger credit, and create one deduplicated payment exception. Do not imply money was not captured. No automatic reallocation, refund or real payout in MVP. Admin reviews provider facts and records a decision/audit note; any refund in test mode is performed outside the app and verified before recording it. Ambiguous or inconsistent payments stay blocked. A buyer gets a clear pending-review message and can contact support; never instruct immediate repayment on an ambiguous payment. Clear purchased cart quantities only after successful finalization.
- Seller order: awaiting_payment → placed → accepted → packed → shipped → delivered → completed. Cancellation/refund tracked separately. Seller sees only their suborder, own items and necessary shipping contact, never other sellers' amounts. Parent progress derives from children. Demo delivery can be admin-confirmed. No fulfilment before verified paid state (or explicitly labelled simulated demo state).
- MVP tax and shipping: listed prices are tax-inclusive, shipping is free, no separate GST breakdown or invoice. Order confirmation is not a tax invoice. Store `tax_inclusive=true`, `shipping_total_paise=0` and no inferred tax component; leave tax component nullable for a future approved tax policy. Grand total equals item subtotal. Commission example: on displayed tax-inclusive product subtotal, Seller A ₹40,000 and Seller B ₹10,000, 8% example rate = ₹3,200 and ₹800 fee, seller earnings ₹36,800 and ₹9,200 before any later real tax/fee treatment. Basis points and deterministic integer rounding; snapshot rate per seller order. This is a demo accounting convention, not approved commercial economics. Demo ledger remains pending until delivered/return-window policy; demo payout records never represent actual transfer instructions. Actual GST, shipping charges, refunds, Razorpay Route, reconciliation automation and real settlements are Phase 2.

### Subsidy, installation and support
Admin creates scheme with authority, summary, state scope, official HTTPS URL, eligibility, amount guidance and verified/last-updated date. Seller proposes tag; admin verifies. Product page says **May qualify for subsidy**, never a guaranteed product discount. Link to official portal; do not scrape/apply automatically or claim a public integration. Registered installer badge requires evidence. Subsidy isn't deducted at checkout. Later: customer RFQ → matched sellers → site visit → quote comparison → accepted quote → appointment → installation → warranty/support. Distinguish direct equipment sale from installed-system quotation. Lead's installation and after-sale requirements remain in roadmap, not removed.

## 6. Database model
All tables use stable IDs, timestamps, foreign keys, constrained statuses, unique keys where appropriate. Money: BIGINT paise with safe integer handling at API boundary; percentage: integer basis points; capacity with explicit unit (W, kW, kWh) and normalized filter columns. Use UTC in DB and India locale for display. Avoid destructive deletes of financial data; archive products and snapshots survive changes.

| Table | Essential fields / invariants |
|---|---|
| users | id, unique email, password_hash, role, status, email_verified_at |
| sessions | id, user_id, unique hashed opaque session token, created_at, last_seen_at, expiry, revoked_at |
| seller_profiles | id, unique user_id, store_slug, business name/type, GSTIN, state, KYC state, review_note, commission override |
| seller_documents | id, seller_id, doc_type, private object_key, status, review_note |
| categories | id, parent_id, name, slug, active |
| brands | id, name, slug |
| products | id, seller_id, category_id, brand_id, SKU unique per seller, slug unique, title, description, price_paise, stock_on_hand, reserved_qty, warranty_months, status, capacity_value/unit |
| product_images | id, product_id, object_key, alt, sort_order |
| product_specifications | product_id, spec_key, spec_value, unit; unique key per product |
| subsidy_schemes | id, name, authority, eligibility, amount_text, official_url, last_verified_at, active |
| subsidy_states | scheme_id, state_code; composite PK |
| product_subsidies | product_id, scheme_id, review_status; composite PK |
| addresses | id, buyer_id, recipient, phone, lines, city, state, pincode |
| carts | id, buyer_id unique |
| cart_items | cart_id, product_id, quantity; composite unique |
| orders | id, order_no unique, buyer_id, address_snapshot, item_subtotal_paise, shipping_total_paise=0, tax_inclusive, nullable tax_component_paise, grand_total_paise, payment_state, idempotency_key unique per buyer |
| seller_orders | id, order_id, seller_id, status, monetary totals, commission_bps, commission_paise, seller_earning_paise; unique(order_id,seller_id) |
| order_items | id, seller_order_id, product_id, title/SKU/unit_price_paise/tax_inclusive snapshots, quantity, total |
| inventory_reservations | id, order_id, product_id, quantity, status, expires_at; unique(order_id,product_id) |
| payments | id, order_id, provider_order_id unique when set, provider_payment_id unique when set, amount_paise, currency, status, captured_at; status = created / pending / paid / failed / expired / needs_review / refunded / simulated |
| payment_exceptions | id, order_id, payment_id nullable, unique dedupe_key, reason_code, provider status and redacted evidence, state (open / resolved), resolution_note, reviewed_by, reviewed_at; no automatic financial action |
| payment_events | provider_event_id unique, event_type, processing_status, received_at; minimal redacted metadata |
| shipments | id, seller_order_id, courier, tracking_number, shipped_at, delivered_at |
| ledger_entries | id, seller_id, seller_order_id, entry_type, amount_paise, state, unique business event key |
| payouts, payout_entries | id, seller_id, amount_paise, status, reference; link ledger entries uniquely to successful payout |
| reviews | product_id, buyer_id, order_item_id, rating, text, visible; unique buyer/product |
| notifications | id, user_id, type, read_at, entity_id |
| audit_logs | id, actor_id, action, entity, entity_id, redacted metadata, created_at |
| settings | key, validated JSON value; admin write only |

Phase 2 adds refunds, disputes, return requests, warranty claims, RFQs, quotes, installation appointments, support tickets, webhooks/outbox. Index product public status/category/price, seller_id, normalized capacity, order buyer/date, seller order seller/status, KYC status and reservation expiry. MVP search via bounded parameterized LIKE/FULLTEXT plus indexed filters and page size cap. No raw dynamic SQL sort from user; allowlist fields. SQL migrations must be reviewed and tested on disposable development database before deploy.

```mermaid
erDiagram
  USERS ||--o| SELLER_PROFILES : owns
  SELLER_PROFILES ||--o{ SELLER_DOCUMENTS : submits
  SELLER_PROFILES ||--o{ PRODUCTS : lists
  CATEGORIES ||--o{ PRODUCTS : groups
  PRODUCTS ||--o{ PRODUCT_IMAGES : has
  PRODUCTS ||--o{ PRODUCT_SUBSIDIES : tagged
  SUBSIDY_SCHEMES ||--o{ PRODUCT_SUBSIDIES : applies
  USERS ||--o| CARTS : owns
  CARTS ||--o{ CART_ITEMS : contains
  USERS ||--o{ ORDERS : places
  ORDERS ||--o{ SELLER_ORDERS : splits
  SELLER_PROFILES ||--o{ SELLER_ORDERS : fulfils
  SELLER_ORDERS ||--o{ ORDER_ITEMS : contains
  ORDERS ||--o{ PAYMENTS : paid_by
  ORDERS ||--o{ PAYMENT_EXCEPTIONS : flags
  ORDERS ||--o{ INVENTORY_RESERVATIONS : reserves
  SELLER_ORDERS ||--o{ LEDGER_ENTRIES : accrues
```

## 7. API and permissions contract
Base `/api/v1`; JSON `{data, meta}` or `{error:{code,message,fieldErrors},requestId}`; standard 400/401/403/404/409/422/429/500; never expose SQL errors. Validate path/query/body. List pagination, allowlisted sort and search. Each mutation checks session, role, ownership and state transition; only approved sellers publish or accept new paid orders. Admin actions audit reason. Use separate endpoints rather than unrestricted generic PATCH.

| Group | Method and path (relative to base) | Access |
|---|---|---|
| Health | GET /health | public minimal |
| Auth | POST /auth/buyer/register, /auth/seller/register, /auth/login, /auth/logout; GET /auth/me | as appropriate |
| Public | GET /categories, /brands, /products, /products/:slug, /sellers/:slug, /subsidies | public safe fields |
| Seller KYC | GET/PATCH /seller/profile; POST /seller/documents, /seller/kyc/submit; GET /seller/documents/:id/download | seller own |
| Seller products | GET/POST /seller/products; GET/PATCH /seller/products/:id; POST /seller/products/:id/images, /submit, /archive; PATCH /seller/products/:id/inventory | seller own; approval rules |
| Seller subsidy proposals | POST /seller/products/:id/subsidies; DELETE /seller/products/:id/subsidies/:schemeId | seller own; material changes trigger product re-review; never self-approve |
| Seller orders | GET /seller/orders, /seller/orders/:id; POST /seller/orders/:id/accept, /pack, /ship | seller own paid |
| Seller finance | GET /seller/earnings, /seller/payouts | seller own |
| Buyer account | GET/PATCH /account; GET/POST /addresses; PATCH/DELETE /addresses/:id | buyer own |
| Cart | GET /cart; POST /cart/items; PATCH/DELETE /cart/items/:productId | buyer own |
| Checkout | POST /checkout; GET /orders/:id/payment-status; POST /payments/verify | buyer own |
| Webhook | POST /payments/razorpay/webhook | raw body + valid signature |
| Buyer orders | GET /orders, /orders/:id; POST /orders/:id/reviews | buyer own; delivered for review |
| Admin sellers | GET /admin/sellers, /admin/sellers/:id; POST /admin/sellers/:id/review, /suspend, /restore; GET /admin/documents/:id/download | admin |
| Admin products | GET /admin/products; POST /admin/products/:id/review, /archive | admin |
| Admin orders | GET /admin/orders, /admin/orders/:id; POST /admin/seller-orders/:id/deliver | admin |
| Admin configuration | GET/POST /admin/categories, /admin/brands, /admin/subsidies; PATCH respective /:id; GET/PATCH /admin/settings | admin |
| Admin subsidy tagging | GET /admin/product-subsidies?status=pending; POST /admin/products/:id/subsidies/:schemeId/review | admin; approve/reject with reason |
| Admin payment exceptions | GET /admin/payment-exceptions, /admin/payment-exceptions/:id; POST /admin/payment-exceptions/:id/check-provider, /resolve | admin; audited manual review, no unverified paid state or stock override |
| Notifications | GET /notifications; PATCH /notifications/:id/read | authenticated owner only; in-app minimal, email later |
| Admin finance | GET /admin/ledger, /admin/payouts; POST /admin/payouts/demo | admin; test mode only |
| Admin operations | GET /admin/summary, /admin/audit, /admin/users; POST /admin/users/:id/suspend | admin |

Auth login accepts credentials plus expected portal (buyer/seller/admin); the server validates the persisted role, regenerates session on login, and returns safe account info only. No client-selected role escalation. All three login pages share one endpoint and cookie; signing into another portal replaces the current browser session. Notifications and brands may use minimal UI in solo track; API contracts remain documented.

Role matrix: guests only browse public approved data; buyers own cart, addresses, orders and delivered reviews; pending sellers own onboarding and drafts (cannot publish/submit until approved); approved sellers own catalogue, orders, earnings; admins review and manage globally but never obtain plaintext passwords or unrestricted document URLs. No public admin signup. Frontend forms must not allow seller_id, user role, approval state, calculated amounts or ledger updates as client-controlled fields.

## 8. UI/UX — design concept: Clean Energy, Clearly Connected
Aim for a premium climate-tech storefront, not a generic template. One brand identity across three experiences. Homepage is cinematic; buying and dashboards are calm, fast and information-dense. All colors below are proposed, not existing brand guidelines.

| Token | Value |
|---|---|
| Deep forest | #123C32 — brand/nav/hero |
| Primary | #08765A — buttons and active controls |
| Canvas | #F5F8F5 — background |
| White | #FFFFFF — cards |
| Ink | #142B25 — primary text |
| Muted | #52655D — secondary text |
| Solar accent | #F7C65E — decorative highlights, dark text |
| Border | #DDE7E0 |
| Info / success / warning / danger | #1D4ED8 / #08765A / #92400E / #B91C1C |

Typography: Manrope for headings, Inter for body (local/authorized font assets or system fallback). H1 56–72 desktop / 34–42 mobile; H2 32–40 / 26–30; body 14–16; line-height 1.5. Layout max width 1440px, desktop 12-column grid, 24px gutters, 16px mobile margin, 8px spacing scale. Product cards radius 16, controls 10–12, restrained shadows and 1px borders. Dashboard nav width 248 desktop, collapsible drawer mobile. Consistent primary CTA, focus rings, empty/loading/error states and confirmation dialogs. Use SVG/illustration or licensed optimized product images; no fake reviews or false verification badges. Example data explicitly demo.

### Homepage `/`
1. Utility strip: delivery/region selector, help, Sell on AminoWeb. No unsupported shipping promises.
2. Sticky navigation: wordmark, large search, categories, account, cart. Mobile search becomes separate full-width row.
3. Hero: left editorial headline **Power a brighter tomorrow.** Subline: discover renewable energy products from verified sellers. Primary CTA Shop renewable energy; secondary Explore subsidies. Right: high-quality solar rooftop / clean energy landscape with restrained depth layers, light sweep and slow parallax on capable devices; static fallback. Hero 60/40 split desktop, stacked mobile. Avoid generic glowing gradient blobs and stock-template layouts.
4. Category rail: Solar Panels, Inverters, Batteries, Wind Energy, EV Charging, Accessories (seed only available categories). Illustrated cards with category label.
5. Featured catalogue: 4 desktop / 2 mobile cards, price, capacity, brand, seller, availability, subsidy hint only when verified. Product selection uses real API data.
6. Subsidy guidance: split card with official portal link, eligibility caveat and last updated date; no guaranteed amounts.
7. How it works: Browse → Choose verified seller → Order → Track. Verified seller strip reflects actual approved sellers only.
8. CTA for sellers; footer with categories, contact, policies, support, official links. Future: learning centre, quote and installation modules.

```text
┌────────────────────────────────────────────────────────────┐
│ AminoWeb   [ Search products, brands, capacity ] Account Cart│
│ Solar | Inverters | Batteries | Wind | Subsidies | Sell     │
├──────────────────────────────┬─────────────────────────────┤
│ POWER A BRIGHTER TOMORROW.    │ Editorial solar landscape    │
│ Renewable energy, simplified│ Sunlight / subtle depth      │
│ [ Shop products ] [ Subsidy ]│ Static mobile fallback      │
├──────────────────────────────┴─────────────────────────────┤
│ Explore categories    [Solar] [Battery] [Wind] [EV]         │
│ Featured products     [Card]  [Card]    [Card] [Card]       │
│ Subsidy guidance      [Eligibility] [Official portal]     │
│ How it works          01 Browse  02 Buy  03 Track          │
│ Sell with AminoWeb    [Register seller]                    │
│ Footer                                                     │
└────────────────────────────────────────────────────────────┘
```

### Public and buyer page inventory
| Route | Screen composition / behaviour | Priority |
|---|---|---|
| / | Hero, categories, featured, subsidy, seller CTA | Core |
| /products, /category/:slug | Breadcrumb, query, count, sort, sticky filter column, product grid, pagination; category, price, capacity, brand, location, subsidy filter; mobile sheet | Core; extra filters stretch |
| /products/:slug | Gallery thumbnails, title, actual seller, price and tax note, stock, warranty, quantity, add/buy, subsidy panel, specs table, shipping/returns, delivered reviews if ready | Core |
| /sellers/:slug | Store header, verification state, service region, product list | Stretch |
| /subsidies | Scheme cards, state filter, official links, update date | Core simple |
| /login, /register | Split illustration + compact form, accessible errors, buyer-specific copy | Core |
| /cart | Seller groups, line items, stepper, remove, price changes notice, summary | Core |
| /checkout | Address → Review → Test pay; item totals and delivery; no hidden charges; pending/error/retry | Core |
| /checkout/success/:id | Verified payment result, order number, per-seller summary and tracking CTA | Core |
| /account, /account/addresses | Profile and address CRUD | Core minimal |
| /account/orders, /account/orders/:id | List and suborder timelines; tracking; order breakdown | Core |
| /compare | Select up to three compatible products, row-by-row specs | Stretch |
| /learn, /quotes, /installations, /support | Blog, RFQ, installation, tickets | Later |

Product gallery uses aspect ratio 4:3 or square, consistent object-fit and zoom button, no 3D model required. Compare category-normalized units, not misleading cross-category rankings. Mobile sticky buy bar must not cover content. Cart shows groups by seller and combined payment; checkout displays test-mode banner. If empty, show useful next action, not mock data.

### Seller portal
Login `/seller/login`, registration `/seller/register`, onboarding `/seller/kyc`. Desktop left nav Dashboard, Verification, Products, Orders, Earnings, Store Profile; topbar store name, verification state, notifications and avatar. Pending seller has status banner, onboarding progress, admin notes and restricted navigation.

| Route | UI composition | Priority |
|---|---|---|
| /seller/dashboard | KPI cards (own products, awaiting shipment, test revenue, pending review), order table, stock alerts, onboarding status; charts only with real data | Core |
| /seller/kyc | Stepper business details → sample documents → review/submit; status/rejection note; no live bank/KYC data in demo | Core |
| /seller/products | Search/filter status, thumbnail, price, stock, review state, edit/archive, add CTA | Core |
| /seller/products/new, /seller/products/:id | Basics → specifications → price/stock → media → subsidy proposal → review; draft and submit | Core |
| /seller/orders, /seller/orders/:id | Own suborders, order items, shipping contact, accept/pack/ship controls, timeline and tracking | Core |
| /seller/earnings | Pending/payable/paid test ledger and commission breakdown | Target |
| /seller/profile | Business display data and store logo, sensitive changes require review | Core minimal |
| /seller/analytics | Revenue trends, top products, conversion | Later |

```text
┌────────────┬──────────────────────────────────────────────┐
│ AminoWeb   │ Seller workspace   [Approved]    Profile     │
│ Dashboard  ├──────────────────────────────────────────────┤
│ KYC        │ Welcome, seller              [+ Add product]│
│ Products   │ [Products] [New orders] [To ship] [Earnings] │
│ Orders     │ [Sales chart if data]   [Stock alerts]       │
│ Earnings   │ Recent orders | Status | Amount | Action    │
│ Profile    │ Product review status / actionable notes     │
└────────────┴──────────────────────────────────────────────┘
```

### Super Admin portal
Login `/admin/login` only, no register. Shared design tokens but dark forest sidebar and brighter data workspace. Navigation Dashboard, Sellers/KYC, Products, Categories, Orders, Subsidies, Users, Ledger/Payouts, Audit, Settings. Header global search later; date filters and activity. No fake KPI data.

| Route | UI composition | Priority |
|---|---|---|
| /admin/dashboard | Counts: active/pending sellers, products pending, paid orders, test GMV and commission; approval queues and recent activity | Core |
| /admin/sellers, /admin/sellers/:id | Queue with status filters; business panel, authenticated short-lived doc preview, approve/request-info/reject/suspend with reason | Core |
| /admin/products, /admin/products/:id | Product review including seller eligibility, specs, warranty and subsidy; approve/reject/archival | Core |
| /admin/categories | Category and brand simple CRUD | Core |
| /admin/orders, /admin/orders/:id | Parent order and seller children; payment status; exception view | Core |
| /admin/subsidies | Scheme CRUD, official link, region, updated date, tagging approval | Core |
| /admin/users | Search, role/status, suspend with audit | Target |
| /admin/ledger, /admin/payouts | Demo commission/pending/payable/history; no actual bank operations | Target |
| /admin/audit, /admin/settings | Filter audit, configurable commission, safe demo settings | Target |
| /admin/disputes | Refund/return case management | Later |

```text
┌─────────────┬─────────────────────────────────────────────┐
│ Super Admin │ Marketplace overview           [Date range]│
│ Overview    │ [Sellers] [Products] [Orders] [Commission] │
│ Sellers     │ [Revenue if data]    [Approval queue]      │
│ Products    │                       Seller | Review     │
│ Orders      │ Recent orders and payment exceptions       │
│ Subsidies   │ Order | Buyer | Sellers | Status | Amount  │
│ Finance     │ Audit activity / system messages           │
│ Settings    │                                             │
└─────────────┴─────────────────────────────────────────────┘
```

### Premium art direction and design-taste gate
Design the homepage as a premium clean-energy editorial experience, not a dashboard of identical cards. Use a coherent visual story: sunrise/solar landscape hero → product discovery → practical subsidy guidance → seller trust. Use the deep-forest/ivory palette, solar-gold accent sparingly, asymmetric hero, generous whitespace, deliberate typographic hierarchy and consistent alignment. Use real licensed product imagery; reserve dramatic visuals for the marketing surface. No generic AI gradients, overused glassmorphism, decorative pill labels, repetitive bento grids, fake social proof, tiny gray text, excessive rounded corners or visual noise. Product cards keep comparison-friendly consistency; checkout and dashboards use utilitarian clarity.

Before coding a screen, draft a visual direction with layout, hierarchy, copy, assets and motion beats. During implementation capture actual browser screenshots at desktop and mobile widths and compare to the approved direction. Review alignment, spacing, text readability, responsive overflow, image crops, visible CTAs and all states (loading, empty, error, success). Fix visual issues before calling a screen done. Design taste is a quality gate, not a dependency or guarantee of beautiful output. Use the included `aminoweb-design-taste` skill together with `aminoweb-ui-ux`. If the upstream `design-taste-frontend` skill is installed later, apply its aesthetic guidance only where consistent with this architecture and accessibility requirements.

### Motion, responsiveness and accessibility specification
| Interaction | Motion |
|---|---|
| Hero | Motion-led timeline: headline lines reveal 0–700ms, CTA enters by ~450ms, imagery settles by ~900ms; use transform/opacity and keep CTAs immediately clickable; restrained light sweep or depth, no scroll hijack |
| Landing scroll | Native smooth movement; gentle scroll-linked hero parallax (small translation, desktop only), section reveals once with short stagger; no mandatory smooth-scroll library |
| Navigation | Sticky header with subtle shadow change; animated mobile menu and search drawer, no content shift |
| Section entry | 250–450ms, once, with modest stagger; content visible without JS animation |
| Cards | 150–200ms hover/focus elevation, image scale max 1.03 |
| Buttons | 120–180ms transition, loading spinner/disabled state during mutation |
| Drawer/dialog | 180–250ms transition, focus trap and Escape |
| Dashboard | 150–220ms panel transition; avoid continuous animations/charts on every render |
| Checkout | Step change 150–200ms; no animation delays on payment or error feedback |

Use transform/opacity, not expensive layout animations. Respect prefers-reduced-motion; stop decorative animations, no autoplay video/sound. 3D optional on homepage only, dynamically loaded with static fallback; never block search or navigation. Existing Next.js landing assets are not available for inspection: if supplied, port `next/dynamic` to React.lazy/Suspense where appropriate, `next/image` to responsive img/picture, routing/fonts and CSS to Vite equivalents; verify assets and dependencies instead of assuming a drop-in port. Motion is the default; GSAP/Three.js only after core flow is stable and a specific enhancement is approved. Test widths 360, 390, 768, 1024, 1440; no horizontal page overflow. Mobile bottom filter sheet and touch controls ≥44px. Accessible names, keyboard tab order, visible focus, WCAG AA contrast checks, semantic headings, live status text, clear error summary. Performance target (not measured): LCP ≤2.5s, CLS ≤0.1, INP ≤200ms in field data when available; test mobile Lighthouse and report lab results separately. Responsive WebP/AVIF, lazy load below fold, paginate 12–24 products, route split dashboards. No design approval based solely on desktop screenshot.

## 9. Repository structure and collaboration
```text
aminoweb/
  AGENTS.md
  .agents/skills/<skill>/SKILL.md
  docs/ARCHITECTURE.md
  docs/API.md                         # generated and reviewed during setup
  docs/DECISIONS.md                   # decisions and deviations
  frontend/
    src/assets/
    src/components/{ui,shared,shop,seller,admin}/
    src/layouts/{Storefront,Seller,Admin,Auth}/
    src/pages/{public,buyer,seller,admin,auth}/
    src/features/{auth,catalogue,cart,checkout,orders}/
    src/{api,hooks,context,routes,utils}/
    src/styles/{tokens.css,globals.css}
    src/{App.jsx,main.jsx}
  backend/
    src/config/
    src/modules/{auth,users,sellers,kyc,catalogue,subsidies,cart,checkout,orders,payments,ledger,admin,notifications,audit}/
      # per module: routes, controller, service, repository, validators
    src/middleware/{auth,roles,origin-check,error,rate-limit,uploads}/
    src/services/{storage,email}/
    src/{app.js,server.js}
    tests/{unit,integration}/
  database/{migrations,seeds}/
  tests/e2e/
  .env.example (nonsecret template only)
  .gitignore
  README.md
```
Separate frontend/backend env templates if needed. Developer A owns backend/database; developer B owns UI and frontend integration. Agree contracts upfront; separate short branches, merge frequently, migrations owned by one developer; agent may not overwrite another developer's work. If solo, follow the narrower Section 11 track; preserve a small high-quality animated hero and reusable design system, defer advanced polish rather than cutting basic usability. Do not generate placeholder routes that imply implemented features; hide unfinished nav or label demo limitations.

## 10. Security and release gates
- Use only server-side sessions: random high-entropy opaque token (e.g. 32 random bytes) in HttpOnly cookie; store SHA-256 hash of token in MySQL, not plaintext. Use Secure in HTTPS, SameSite=Lax, Path=/, no Domain attribute, bounded expiry and server revocation on logout/suspension. Rotate on login and privilege changes, validate role/status and ownership from DB. No JWT, refresh token or localStorage credentials. Use one origin in deployment and Vite proxy in development. For every browser state-changing request including login/register/logout require exact configured Origin (reject missing/null/foreign origins), explicit expected Content-Type and no state-changing GET. Webhook is the sole external mutation exemption and requires raw-body provider signature. No separate CSRF token in MVP; do not enable credentialed cross-origin access. Apply rate limits and generic auth errors. Use async Node `crypto.scrypt` with per-user random salt, stored parameters, constant-time comparison, bounded password size and OWASP-aligned parameters (e.g. N=2^17, r=8, p=1 with sufficient maxmem; benchmark hosting memory and cap concurrent hashing). Admin MFA and further CSRF/security review before commercial launch.
- Validate types, lengths, file MIME and magic bytes; reject executables, SVG/HTML uploads and oversized files; randomized object keys; private KYC downloads authorize owner/admin with short-lived URLs, no logging docs or bank details. Synthetic KYC only in demo; production storage scanning, encryption, access logs and retention/deletion policy.
- Parameterized SQL, allowlisted sort/filter, no mass assignment; role/ownership in every mutation and read. Suspend sellers without deleting historic orders; sensitive action audit. Secret keys server-only, `.env` ignored, no live payment keys in MVP.
- Test payment signature, raw webhook HMAC, captured status, dedupe, reservation/exception handling and amount match. Fail closed. Live mode disabled by config. Price/tax/commission calculation server only; no arbitrary client totals.
- Before commercial launch: security review, email verification/password reset, MFA, privacy/terms/return policies, backup and restore exercise, alerting, tax/invoice and marketplace obligations reviewed by accountant/legal professional, proper seller KYC and payment provider approvals, accessibility and load testing. No unverified GST rate or guaranteed subsidy claims.

## 11. Day 0 and three-day execution schedule
**Planning assumption:** solo developer + Antigravity, 8 focused hours/day (24 person-hours). If a second developer is confirmed, use the parallel 48-hour track below. The AI agent accelerates coding, not independent human verification. Dates are relative working days. Target and effort are estimates, not guarantees.

### Day 0 — setup gate (~1 hour target; separate from Day 1)
After lead approval and your explicit permission to start setup: (1) select a managed Node host (e.g. Render/Railway, verify current plan supports a single long-running Express service), MySQL host and private/public S3-compatible storage; (2) create disposable/staging MySQL database and least-privilege app credentials; (3) create private KYC and public/controlled product asset buckets; (4) get Razorpay test keys and configure webhook secret; (5) check Node LTS, Git, Antigravity workspace, DB connection, storage upload/download with synthetic fixture, and test gateway credentials; (6) record host URLs, env variable names and decisions without secrets. Candidate hosts are not selected or provisioned by this document. Use local dev if provisioning is blocked; staging and real gateway integration remain unverified until actual checks pass.

### Track A — solo (default)
| Timebox | Work | Exit gate |
|---|---|---|
| Day 1 AM | Scaffold, migrations, opaque sessions, 3 login views, shared tokens/layout | App runs; role tests pass |
| Day 1 PM | Seller business + sample KYC, admin review, seller isolation | Two sellers registered; admin approves only intended seller |
| Day 2 AM | Product CRUD, basic category/brand and subsidy, product approval | Only approved seller/product visible |
| Day 2 PM | Premium animated landing, catalogue, details, cart and minimal address form | Mobile/desktop visual checks; two sellers in cart |
| Day 3 AM | Transactional split order, lazy expiry, fulfilment, buyer tracking; demo payment simulation if needed | Stock and price correctness; end-to-end two-seller demo |
| Day 3 PM | Razorpay test verify/webhook only if time and prerequisites allow; otherwise retain labelled simulation; tests, fixes, staging | Five automated groups or explicit incomplete gate; smoke test and evidence |

Solo baseline deliberately omits advanced filters, comparison, reviews, full notification centre, payout UI, advanced charts, full KYC workflows and live payments. Basic approval, fixture privacy and role/stock/payment safety are non-negotiable. If time is insufficient, reduce UI breadth and demo a smaller vertical slice; report full score separately. A failed or unimplemented gateway test cannot count as test-payment completion.

### Track B — two developers (only if confirmed)
| Timebox | Developer A — backend | Developer B — UI | Acceptance |
|---|---|---|---|
| Day 1 AM | Schema, migrations, sessions, seed admin, RBAC | Tokens, reusable components, app shells, homepage | 3 logins and role tests |
| Day 1 PM | Seller profile/KYC, secure fixture upload, approval APIs | Registration, seller verification, admin queue/details | Cross-seller access denied |
| Day 2 AM | Products, inventory, moderation, brands, subsidies | Animated homepage, catalogue, details, product form | Approved listings visible |
| Day 2 PM | Cart/address, order split and lazy stock expiry | Cart, checkout, seller/admin product lists | Correct two-seller pending order |
| Day 3 AM | Razorpay test verify/webhook, exceptions, fulfilment, ledger | Tracking, orders, admin exceptions, overview | One verified test payment; no duplicate event |
| Day 3 PM | Five automated groups, manual checks, staging | Mobile/accessibility checks, fixes, final polish | Demonstrable staging MVP with known issues |

Cut order: heavy 3D, comparison, reviews, email, advanced charts, seller store, advanced filters, payout UI. Retain smooth lightweight hero, clean responsive layout, approvals, security, stock correctness and isolation. Use the explicitly labelled simulated payment fallback if the test gateway fails; report integration incomplete. Do not trade payment integrity for visual quality.

## 12. Testing and definition of done
Five mandatory automated test groups for the timebox (disposable MySQL DB and mocked gateway where appropriate; actual concurrent DB transactions for stock):
| Group | Minimum automated cases |
|---|---|
| Roles | No public admin signup; wrong-role portal rejected; unauthorized direct API access denied; revoked session denied |
| Seller isolation | Seller B cannot read or mutate seller A product, order or KYC; pending/unapproved listing hidden |
| Price tampering | Client price/total ignored or rejected; persisted order uses server-calculated tax-inclusive price |
| Duplicate webhook | Signed duplicate event and callback/webhook retry cause at most one stock decrement/ledger entry; invalid signature cannot finalize |
| Last-stock concurrency | Two buyers competing for last stock yield one successful reservation; lazy expiry releases exactly once; late capture after expiry creates exception, not fulfilment |

Manual release smoke checks: registration/login/logout across all roles, seller approval, product creation/moderation, two-seller cart, stock availability, payment success/failure/amount mismatch and late capture, buyer tracking and seller shipment, private uploads, same-origin rejection, subsidy link/date, responsive layout, keyboard and reduced-motion experience, all visible empty/error/loading states. Check build/lint, migrations, no secrets in Git/logs, HTTPS and storage access in staging. Real Razorpay test-mode smoke required to claim gateway integration; if simulated, webhook tests are still required to claim gateway implementation, otherwise explicitly report them not run/not implemented. Simulation cannot be enabled in live mode. Broader automated cases, automated reconciliation, backup/restore and load/security testing are future commercial gates. Record actual pass/fail/skipped, screenshots, blockers and weighted completion. No claims of test execution without evidence.

Demo: register two sellers → approve → publish approved products → buyer adds both → test/simulated checkout (label mode) → seller A ships → seller B order unaffected → buyer tracks → admin sees status/exception queue and ledger if implemented.

## 13. Antigravity skills, rules and tools
This pack contains eight project-specific instruction-only skills, not externally installed plugins or code. Each SKILL.md is kept comfortably below the official 24,000-byte preloaded body limit. The upstream Taste Skill is not bundled or executed; see the optional reviewed installation below. Copy `.agents/skills` and `AGENTS.md` into workspace root after review. Use official Antigravity workspace skills (`.agents/skills/<name>/SKILL.md`) and always-on root `AGENTS.md`. For third-party MCP tools, review trust and permissions, install selectively using official instructions. Prefer browser automation against local/staging only.
| Tool | Use | Priority |
|---|---|---|
| shadcn/ui MCP | Discover documented UI components/blocks | Recommended optional |
| Playwright MCP or built-in browser tools | Inspect responsive pages and flows | Recommended; persistent Playwright tests still needed |
| Chrome DevTools MCP | Network/performance/debugging if available | Optional alternative browser tool |
| Git/GitHub integration | Branches, diffs, PRs; no automatic push without approval | Optional, Git CLI sufficient |
| Mermaid Markdown preview | View architecture diagrams | Recommended editor extension |
| ESLint, Prettier, Tailwind CSS IntelliSense | Fast feedback while editing | Recommended editor extensions if compatible |
| Database MCP | Not necessary; never grant broad access to live database | Avoid for MVP |

Official docs: https://antigravity.google/docs/skills ; https://antigravity.google/docs/rules/ ; https://antigravity.google/docs/mcp/ ; https://ui.shadcn.com/docs/mcp ; https://ui.shadcn.com/docs/installation/vite ; https://github.com/microsoft/playwright-mcp ; https://razorpay.com/security/checklist/ ; https://razorpay.com/docs/payments/route/ ; https://pmsuryaghar.gov.in/ . Check current availability in your Antigravity version. Do not install unknown skill bundles with shell scripts or secrets access. Pin dependencies and inspect generated changes. No access to your Antigravity instance is assumed.

### Design taste and optional upstream installation
Included local skills: `aminoweb-architecture`, `aminoweb-backend-security`, `aminoweb-commerce`, `aminoweb-database`, `aminoweb-qa`, `aminoweb-release`, `aminoweb-ui-ux`, `aminoweb-design-taste`. The last is an original project-specific art-direction and browser-review guide, not a renamed copy of the upstream project.

Upstream Taste Skill: https://github.com/Leonxlnx/taste-skill (skill name `design-taste-frontend`). Its documented installer is `npx skills add https://github.com/Leonxlnx/taste-skill --skill design-taste-frontend`. During Day 0, only after explicit dependency approval, inspect the repository, license, skill files, scripts, dependencies and permissions at a pinned revision; use the installer only if acceptable, target the Antigravity workspace, and verify discovery in `.agents/skills/`. Do not execute unreviewed scripts. If unavailable or incompatible, the included local skill is sufficient. The architecture, AGENTS.md, accessibility and timebox override any conflicting external guidance. Official skill discovery and body limits: https://antigravity.google/docs/skills/ ; https://antigravity.google/docs/customization-discovery/ .

### Implementation sequence, after approval
0. Approve stack, scope and design; complete Day 0 setup; set docs as source of truth. 1. Scaffold and agree API contract; 2. schema/auth/RBAC; 3. seller verification; 4. catalogue and moderation; 5. storefront; 6. cart/checkout/reservation; 7. test payments; 8. orders/ledger; 9. QA and deploy. Ask agent for a plan and expected changed files before each stage. Run build, lint, relevant tests; inspect diff; commit only after approval. Never allow `DROP DATABASE`, destructive migrations, deletion outside project, force push or live payments automatically.

## 14. Future roadmap and open decisions
Phase 2: commercial pilot, live payment/Route onboarding, legal/tax policies and GST invoices, production KYC, real payout and reconciliation, returns/refunds, warranty and support, shipping. Phase 3: RFQ/quote matching, installation bookings, solar calculator with documented assumptions, WhatsApp and AI chatbot/assistant grounded in approved knowledge, verified reviews, blog/SEO, product comparison. Phase 4: analytics, mobile/PWA, multilingual, managed search/cache/queues when demand justifies. All new modules use existing IDs and service interfaces.

Pending choices include final brand/logo and asset licenses, Razorpay test account availability, hosting providers, staging services, commercial commission and GST policy, and production KYC minimum fields. Categories are currently the approved development defaults Solar Panels, Inverters, Batteries and Accessories; quote-first products are deferred. Do not treat demonstration fees/rates as business commitments. Local foundation work is authorized; staging deployment remains outside this phase.

## Phase 2 visual direction update — 7 December 2026

The approved design direction is **Solar Horizon — The Future of Energy, Connected**. It supersedes the earlier forest-dominant visual palette only. Keep all application, security, data, business, and deployment decisions above unchanged.

Use semantic tokens: Midnight Navy `#101820`, Warm Ivory `#F7F6F2`, Solar Amber `#ECA72C`, Deep Slate `#243746`, White `#FFFFFF`, Cool Grey `#64748B`, and Soft Border `#E2E5E9`. Reserve green for functional success, availability, and verified states. Use Manrope for headings and Inter for body and controls, with system fallbacks.

The visual system alternates cinematic navy storytelling sections with spacious warm ivory/white marketplace sections. Aim for roughly 60% light neutral, 25% navy/slate, 10% amber accents, and 5% supporting colors. Use dark navy text on amber buttons and preserve accessible contrast. This design change does not approve new dependencies or alter the existing React/Vite/Express/MySQL architecture.
