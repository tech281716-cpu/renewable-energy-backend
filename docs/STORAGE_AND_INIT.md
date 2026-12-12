# AminoWeb — Permanent Database Initialization & Centralized Storage Guide

## 1. Storage Folder Structure

Configured via `STORAGE_ROOT_DIR` (preferred) or `PRIVATE_STORAGE_DIR` (backward-compatible fallback):
- **Local:** `D:\AminoWeb-Storage`
- **Production server:** `/var/lib/aminoweb/storage` (persistent mounted volume, outside web root and Git)

```text
<STORAGE_ROOT_DIR>/
├── public/
│   ├── banners/<entityId>/<uuid>.<ext>
│   ├── guides/<entityId>/<uuid>.pdf
│   └── downloads/<entityId>/<uuid>.pdf
├── controlled-public/
│   ├── products/<productId>/<uuid>.<ext>
│   ├── product-videos/<productId>/<uuid>.mp4
│   ├── product-brochures/<productId>/<uuid>.pdf
│   ├── product-datasheets/<productId>/<uuid>.pdf
│   ├── seller-logos/<sellerId>/<uuid>.<ext>
│   ├── seller-banners/<sellerId>/<uuid>.<ext>
│   ├── review-images/<reviewId>/<uuid>.<ext>
│   └── promotions/<promoId>/<uuid>.<ext>
├── private/
│   ├── kyc/<sellerId>/<uuid>.<ext>            # AES-256-GCM encrypted
│   ├── business-docs/<sellerId>/<uuid>.<ext>
│   ├── bank-docs/<sellerId>/<uuid>.<ext>
│   ├── agreements/<sellerId>/<uuid>.pdf
│   ├── invoices/<orderId>/<uuid>.pdf
│   ├── payment-receipts/<paymentId>/<uuid>.pdf
│   ├── settlements/<sellerId>/<uuid>.pdf
│   ├── refunds/<orderId>/<uuid>.<ext>
│   ├── delivery-proofs/<sellerOrderId>/<uuid>.<ext>
│   ├── support/<ticketId>/<uuid>.<ext>
│   └── disputes/<disputeId>/<uuid>.<ext>
└── quarantine/<reason>-<timestamp>-<uuid>.bin
```

Developer-managed static assets (logos, icons, fonts) remain in `frontend/public`.

## 2. Storage Policy Registry (`src/services/storage/storage-policies.js`)

| Classification | Purposes | Encryption | Access Control |
| :--- | :--- | :--- | :--- |
| `public` | `public_banner`, `public_guide`, `public_download` | None | Unrestricted published assets |
| `controlled_public` | `product_image`, `product_video`, `product_brochure`, `product_datasheet`, `seller_logo`, `seller_banner`, `review_image`, `published_promotion` | None | Gated by backend API (`PUBLIC_ELIGIBILITY_SQL` / moderation / seller status) |
| `private` | `seller_kyc`, `business_document`, `bank_document`, `seller_agreement`, `invoice`, `payment_receipt`, `settlement`, `refund_attachment`, `delivery_proof`, `support_attachment`, `dispute_evidence` | **AES-256-GCM** (`AWENC1` envelope + AAD) | `requireAuth`, role, ownership, `private, no-store`, `audit_logs` |
| `quarantine` | Unverified / suspicious payloads | Mode `0600` | Blocked from delivery |

Unknown policies fail closed.

## 3. Required Environment Variables (Placeholders Only)

- `STORAGE_ROOT_DIR`: Persistent storage path (required in `NODE_ENV=production`; startup fails if missing or unwritable).
- `KYC_ENCRYPTION_KEY`: 32-byte key (64 hex chars or base64) used for AES-256-GCM encryption of `private` documents.
- `ALLOW_LEGACY_PLAINTEXT_KYC`: `true` before migrating legacy plaintext KYC files; set to `false` after `npm run storage:migrate -- --execute`.
- `DB_SSL_CA_PATH` / `DB_SERVER_PUBLIC_KEY_PATH`: Explicit TLS CA or trusted MySQL RSA public key path.

## 4. Repeatable Deployment Initialization Commands

1. **System initialization (migrations + idempotent system seeds, preserves existing settings/data):**
   ```powershell
   npm run db:init
   npm run db:verify
   ```
   *(Requires `MIGRATION_DB_USER` / `MIGRATION_DB_PASSWORD` distinct from runtime `DB_USER`. Uses MySQL `GET_LOCK('aminoweb_db_init_lock', 0)` to prevent concurrent runs. Never runs inside `server.js`.)*
2. **Normal application startup (validates storage availability & starts Express):**
   ```powershell
   npm start
   ```

## 5. One-Time Demo Catalogue Provisioning

- **Local demo DB:**
  ```powershell
  $env:ALLOW_DEMO_SEED = "true"
  npm run db:seed-demo
  ```
- **Authorized remote demo/staging DB (`NODE_ENV` must NOT be `production`):**
  ```powershell
  $env:ALLOW_DEMO_SEED = "true"
  $env:ALLOW_REMOTE_DEMO_SEED = "true"
  $env:DEMO_TARGET_DB = "<exact_DB_NAME>"
  npm run db:seed-demo
  ```

## 6. Existing File Migration Procedure

1. **Dry-run audit (detects missing files & disk orphans, zero writes):**
   ```powershell
   $env:SOURCE_STORAGE_DIR = "D:\AminoWeb\backend\private-uploads"
   $env:TARGET_STORAGE_DIR = "D:\AminoWeb-Storage"
   npm run storage:migrate
   ```
2. **Execute migration (copies product images with SHA-256 verification & encrypts KYC files with AES-256-GCM, preserving originals):**
   ```powershell
   $env:KYC_ENCRYPTION_KEY = "<64-hex-char-key>"
   npm run storage:migrate -- --execute
   ```
3. After verifying `missingInSourceCount === 0`, point `STORAGE_ROOT_DIR` to the new root and set `ALLOW_LEGACY_PLAINTEXT_KYC=false`.
4. **Retiring original plaintext KYC files (only after explicit approval and verified encrypted reads):** Back up the old `kyc/` folder to an encrypted offline archive if required for audit, then securely delete the unencrypted source `kyc/` files so no plaintext KYC copies remain on disk.

## 7. Persistence, Backups, Key Rotation & Scaling

- **Server volume:** Mount persistent disk at `/var/lib/aminoweb/storage` (`chmod 750`, owned by the backend service user). Never use ephemeral container storage in production.
- **Coordinated backup:** Run `mysqldump --single-transaction` alongside an `rsync` / volume snapshot of `STORAGE_ROOT_DIR` to an off-host backup location outside public directories.
- **Encryption key backup & rotation:** Store `KYC_ENCRYPTION_KEY` in your secrets manager and an offline encrypted vault. To rotate, decrypt with old key and re-encrypt `kyc/*` and `private/*` objects with the new key before switching `KYC_ENCRYPTION_KEY`.
- **Future multi-replica scaling:** Replace local filesystem calls in `createPrivateStorage` with an S3-compatible private bucket (e.g., self-hosted MinIO over private networking), keeping the same `saveByPurpose` / `readByPurpose` interface.

## 8. Adding Future Upload Features

1. Add a new policy entry in `backend/src/services/storage/storage-policies.js`.
2. Use `storage.saveByPurpose({ purpose, entityId, buffer })` and `storage.readByPurpose({ purpose, objectKey })` — never write to arbitrary filesystem paths or accept client classifications.
3. Enforce route-level `requireAuth`, `requireRole`, ownership checks, and `audit_logs` for any `private` policy.

## 9. GitHub Credential Rotation & History Remediation

Commit `2e5a60a` on `backend` (`origin/main`) previously included `.env` and `private-uploads/`. After deployment coordination:
1. Rotate all database passwords, Razorpay secrets, and any keys that existed in `backend/.env` at `2e5a60a`.
2. Rewrite `backend` Git history using `git filter-repo --invert-paths --path .env --path private-uploads` and force-push with team coordination.
