# AminoWeb — Deployment Handover Guide (Vercel + Railway)

This document summarizes the intended split deployment architecture for **Vercel** (frontend) and **Railway** (backend + MySQL) for the team member handling cloud infrastructure. No cloud services have been provisioned yet.

## 1. Architecture Overview

- **Frontend (`frontend/` on Vercel):**
  - Root Directory: `frontend`
  - Build Command: `npm run build`
  - Output Directory: `dist`
  - Uses relative `/api/v1/*` requests with `credentials: 'include'`.
  - **Recommended Vercel Rewrite (`frontend/vercel.json` when deploying):** Proxy `/api/:path*` to `https://<your-railway-backend-domain>/api/:path*` so `SameSite=Lax` `HttpOnly` session cookies remain same-origin without cross-origin credential issues.
- **Backend (`backend/` on Railway):**
  - Root Directory: `backend`
  - Start Command: `npm start` (`node src/server.js`)
  - Runs independently without `frontend/` source or `frontend/dist` (`app.js` only serves `frontend/dist` if `index.html` exists locally).
- **Database (Railway MySQL 8.0+):**
  - Run `npm run migrate` with an authorized migration account, followed by `npm run seed` (initial 4 categories) and `npm run admin:create` (initial Super Admin).

## 2. Required Environment Variables

### Backend (`backend/.env` / Railway Variables)
- `NODE_ENV=production`
- `PORT` (provided by Railway)
- `APP_ORIGIN=https://<your-vercel-domain>` (exact origin for `Origin` header mutation checks)
- `TRUSTED_PROXIES=1` (or Railway's proxy hop/IP so `express-rate-limit` & `req.ip` behave accurately behind Railway's reverse proxy)
- `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` (restricted `SELECT, INSERT, UPDATE, DELETE` app user at runtime)
- `MIGRATION_DB_USER`, `MIGRATION_DB_PASSWORD` (only during migration runs, never in runtime app env)
- `PRIVATE_STORAGE_DIR` (mount a persistent Railway Volume so uploaded KYC documents and product images survive redeploys!)
- `PAYMENT_PROVIDER=razorpay`
- `PAYMENT_MODE=test` (keep test mode until business verification; `rzp_live_*` keys are rejected in non-live configs)
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (leave empty while payments are disabled for demo)
- `SELLER_ACCEPT_SLA_HOURS=48`, `SELLER_AUTO_COMPLETE_DAYS=7`

### Frontend (`frontend/.env` / Vercel Variables)
- `VITE_API_BASE_URL` (leave empty if using a Vercel `/api/*` rewrite)

## 3. Persistent Product Image & KYC Storage

- Product images and private KYC documents are stored on disk via `createPrivateStorage` (`PRIVATE_STORAGE_DIR`, defaulting to `backend/private-uploads`).
- **Railway requirement:** Attach a **persistent Volume** to the Railway backend service and point `PRIVATE_STORAGE_DIR` to that mount path (e.g., `/data/private-uploads`). Without a persistent volume, container restarts will erase uploaded product images and KYC files.
- Demo product images are generated locally by `backend/src/db/seed-demo-catalog.js` and stored under `PRIVATE_STORAGE_DIR/products/<productId>/`.

## 4. Pending Deployment Verification Checklist

1. **Apply Migrations `010`–`012`:** Run `npm run migrate` and `npm run db:verify` on the target MySQL database (`001`–`009` work with compatibility mode, while `010`–`012` unlock payment exceptions, seller fulfilment events/refund obligations, and dashboard indexes).
2. **Optional Demo Seeding (Non-Production Only):** `seed-demo-catalog.js` intentionally blocks `NODE_ENV=production` and requires `ALLOW_DEMO_SEED=true`.
3. **Live Razorpay Test-Mode Verification:** Configure `rzp_test_*` keys, register a test webhook pointing to `/api/v1/webhooks/razorpay`, and verify end-to-end checkout capture, webhook replay idempotency, and refund/exception flows before enabling live payments.
4. **Live Browser Check:** Verify desktop (`1440px`), laptop (`1280px`), tablet (`768px`), and mobile (`360px`) views on the deployed HTTPS domain.
