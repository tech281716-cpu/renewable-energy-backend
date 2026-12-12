# AminoWeb — Pending Issues & Deferred Audit Items

Last updated: 9 December 2026 (Phase A1)

## Deferred before launch
1. **Live Razorpay Test Mode verification:** Real test payment, real webhook delivery (needs an approved HTTPS tunnel), webhook replay producing no change, and failed payment retry. Requires `rzp_test` keys in `backend/.env`. **Blocking for launch.**
2. **Mocked vs. real Razorpay API parity check:** Verify the mocked Razorpay responses match the real API (order, payment, and refund payload shapes, plus error and timeout behaviour).
3. **Production key switch:** Switch to live Razorpay keys only after business verification is complete.

## Resolved Items
1. **Seller Category Request & Approval Workflow** (`docs/DECISIONS.md` `D6`) — Implemented in Phase 10C (`009_seller_category_permissions.sql`, `seller_categories`, `seller_category_requests`, `kyc_submission_version`, 4-slot KYC upload UI, `/seller/categories`, `/admin/category-requests`, `AdminSellersPage` partial approval, and `PUBLIC_ELIGIBILITY_SQL` / cart / product enforcement).
2. **Checkout, Inventory Reservations & Multi-Seller Order Splitting** (`docs/DECISIONS.md` `D7`) — Implemented in Phase 11A.2 (`POST /api/v1/checkout/preview`, `POST /api/v1/checkout`, `POST /api/v1/buyer/orders/:id/cancel`, lazy expiry, `/checkout`, and `/account/orders`).
3. **Razorpay Test-Mode Payment Integration (Code & Mocked Tests)** (`docs/DECISIONS.md` `D8`) — Implemented provider adapter, payment initiation, signature & capture verification, raw-body webhook `/api/v1/webhooks/razorpay`, single atomic finalizer, conservative cart clearing, and admin reconciliation UI.

## Pending Project Owner Approvals & Configuration (Blocking Live Razorpay E2E)
- **Migration `010_payment_exceptions.sql`:** Dedicated `payment_exceptions` table for durable late/ambiguous capture exception tracking awaits project owner approval.
- **Razorpay Test Credentials (`backend/.env`):** `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` are not configured yet; live Razorpay Test Mode checkout & public HTTPS webhook delivery remain pending credentials/tunnel approval.
- **Fulfilment & Settlement (Phase 11C+):** Seller suborder acceptance/packing/shipping transitions, ledger accrual, and demo payouts remain deferred to Phase 11C+.

## Known Dashboard & Functional Audit Items
2. **Seller KYC Document Upload Manual Verification**:
   - Seller KYC upload controls in `SellerVerificationPage.jsx` require manual end-to-end UX verification with real user workflows.
3. **Demo-Only KYC Workflow Production Readiness**:
   - Current KYC uses synthetic sample documents and local `private-uploads/` storage; production object storage, antivirus/malware scanning, and real verification policies remain pending.
4. **Full 3-Dashboard Functional Audit**:
   - Customer, Seller, and Super Admin dashboards require a complete manual functional audit to identify any missing, placeholder, or non-functional controls.
5. **Additional Administrator Management & Permission Controls**:
   - Granular admin permissions, deeper seller/product bulk moderation controls, and enhanced audit filtering remain for future review.
6. **Production Security Requirements**:
   - Production HTTPS cookie `Secure` flag, production CORS/origin config, secret management, and rate-limit tuning remain pending deployment.
7. **UI/UX Refinements Deferred**:
   - Secondary visual polish, advanced product gallery transitions, and layout refinements across dashboards remain deferred until core marketplace commerce (Phase 11A.2+) is complete.
