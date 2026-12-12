# AminoWeb — Railway Deployment & Demo Provisioning Guide

## 1. Repository & Service Layout

- **Backend repo (`backend/`):** Configured with `backend/railway.json` (`preDeployCommand: "npm run db:init"`, `startCommand: "npm start"`, `healthcheckPath: "/api/v1/health"`).
- **Port & Host Binding:** `server.js` reads `PORT` (injected by Railway) and binds to `0.0.0.0` in `NODE_ENV=production` (or `HOST` if set).
- **Reverse Proxy & Cookies:** Verify `TRUSTED_PROXIES` against your actual proxy topology (e.g. `1` for direct Railway edge -> Express, `2` for Vercel rewrite -> Railway edge -> Express, or explicit CIDR/named lists like `loopback,uniquelocal`). Session cookies use `HttpOnly`, `SameSite=Lax`, and `Secure` in production.
- **Single-Origin Frontend Routing:**
  - *Option A (Single-Origin Railway):* Build `frontend` (`npm run build`) into `frontend/dist` and serve it via Express (`NODE_ENV=production`, `APP_ORIGIN=https://<your-domain>`).
  - *Option B (Split Vercel Frontend + Railway Backend):* `frontend/vercel.json` rewrites `/api/v1/:path*` to `https://REPLACE_WITH_RAILWAY_BACKEND_DOMAIN/api/v1/:path*` (update the placeholder domain before deploying) and falls back `/(.*)` to `/index.html` for React Router refreshes, keeping browser API calls, auth cookies, and product images single-origin with `APP_ORIGIN=https://<your-vercel-domain>`.

## 2. Persistent Volume (Mandatory)

1. Attach a **Railway Volume** to the backend service mounted at:
   `/data/aminoweb`
2. Set `STORAGE_ROOT_DIR=/data/aminoweb`.
3. `server.js` calls `storage.assertReady({ requireConfiguredInProduction: true })` at startup—on Railway it verifies `RAILWAY_VOLUME_MOUNT_PATH` is present and `STORAGE_ROOT_DIR` is inside it, failing startup if the volume is missing or unwritable.

## 3. Environment Variables (Placeholders Only)

Set these on the Railway backend service:

- `NODE_ENV=production` *(use `NODE_ENV=development` temporarily only during one-time demo seeding on an isolated demo service)*
- `PORT` *(provided automatically by Railway)*
- `APP_ORIGIN=https://<exact-public-origin>`
- `TRUSTED_PROXIES=1`
- `DB_HOST=<railway-mysql-host>`
- `DB_PORT=<railway-mysql-port>`
- `DB_NAME=<railway-mysql-db>`
- `DB_USER=aminoweb_app` *(least-privileged runtime account: `SELECT, INSERT, UPDATE, DELETE` only)*
- `DB_PASSWORD=<secret>`
- `DB_SSL_CA_PATH=<path-to-ca-pem-if-tls-required>`
- `STORAGE_ROOT_DIR=/data/aminoweb`
- `KYC_ENCRYPTION_KEY=<64-hex-char-32-byte-key>`
- `ALLOW_LEGACY_PLAINTEXT_KYC=false`
- `PAYMENT_PROVIDER=razorpay`
- `PAYMENT_MODE=test`

## 4. Migration Account Provisioning (Including Migration `011` Triggers)

Never use `root` for normal application runtime (`DB_USER`). Create a dedicated migration account scoped to `<DB_NAME>.*`:

```sql
CREATE USER IF NOT EXISTS 'aminoweb_migrator'@'%' IDENTIFIED BY '<strong-random-password>';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, REFERENCES, INDEX, ALTER, TRIGGER
  ON `<DB_NAME>`.* TO 'aminoweb_migrator'@'%';
FLUSH PRIVILEGES;
```

> **Note on MySQL Error `1419` (`ER_BINLOG_CREATE_ROUTINE_NEED_SUPER`):** If Railway MySQL has `log_bin=ON` and `log_bin_trust_function_creators=OFF`, run the two `CREATE TRIGGER` statements in `011_seller_fulfilment.sql` once as the Railway MySQL admin user with `DEFINER = 'aminoweb_migrator'@'%'` (preserving `011`'s exact trigger body and recording `011`'s SHA-256 checksum in `schema_migrations`), then resume `npm run db:init`.

## 5. Controlled Database Initialization (Every Release)

Run inside the Railway backend environment (using temporary `MIGRATION_DB_USER` / `MIGRATION_DB_PASSWORD` distinct from `DB_USER`):

```bash
npm run db:init
npm run db:verify
```

- Applies only pending numbered migrations (`001`–`012`), acquires `GET_LOCK('aminoweb_db_init_lock', 0)`, verifies checksums, and runs idempotent system seeds (`001_initial_categories.sql`).
- Future deployments preserve all existing database records and uploaded files on `/data/aminoweb`.

## 6. One-Time Demo Catalogue Provisioning (Inside Running Container Only)

**Important:** Never run `db:seed-demo` during the Railway build phase or `preDeployCommand`—Railway Volumes (`/data/aminoweb`) are **only mounted inside the running deployed service**.

1. Ensure an active admin user exists (`npm run admin:create` if needed).
2. Open a shell inside the **running** Railway demo service (`railway ssh`) where `/data/aminoweb` is mounted, and run **once**:

```bash
NODE_ENV=development \
ALLOW_DEMO_SEED=true \
ALLOW_REMOTE_DEMO_SEED=true \
DEMO_ENV_CONFIRMED=isolated_demo \
DEMO_TARGET_DB="$DB_NAME" \
npm run db:seed-demo
```
*(Blocked automatically if `RAILWAY_ENVIRONMENT_NAME=production` even when `NODE_ENV=development`.)*

3. Switch `NODE_ENV` back to `production` if changed, and never re-run `db:seed-demo` in production.

## 7. Post-Deployment Verification Checklist

- `GET /api/v1/health` returns `200`.
- Public marketplace displays: **4** categories, **3** demo sellers, **8** brands, **30** demo products, **30** product images (served from `/data/aminoweb/controlled-public/products/...` via `/api/v1/catalog/products/:slug/images/:id/content`), prices, descriptions, specifications, stock availability, and working product detail pages.
- Creating, approving, and publishing a new seller product via the Seller/Admin dashboards makes it appear immediately in the public catalogue without manual seeding.

## 8. Repository Exclusions & Previously Tracked Sensitive Files

- Current `.gitignore` excludes `.env`, `.env.*`, `private-uploads/`, `node_modules/`, `dist/`, `*.pem`, `*.dump`, `*.bak`, `*.sql.gz`, and `backups/`.
- **Action required separately:** Commit `2e5a60a` on `backend` (`origin/main`) previously committed `.env` and `private-uploads/`. Rotate all credentials from that commit and perform coordinated `git filter-repo` history cleanup.
