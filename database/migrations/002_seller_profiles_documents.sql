-- 002_seller_profiles_documents.sql
-- Group B: Seller onboarding, KYC status, and private document references

CREATE TABLE IF NOT EXISTS seller_profiles (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  store_name VARCHAR(160) NOT NULL,
  store_slug VARCHAR(160) NOT NULL,
  business_name VARCHAR(200) NOT NULL,
  business_type ENUM('proprietorship', 'partnership', 'llp', 'private_limited', 'public_limited', 'other') NOT NULL DEFAULT 'proprietorship',
  gstin VARCHAR(15) NULL,
  state_code VARCHAR(10) NOT NULL,
  service_region VARCHAR(160) NULL,
  support_email VARCHAR(255) NULL,
  support_phone VARCHAR(20) NULL,
  kyc_status ENUM('draft', 'submitted', 'under_review', 'approved', 'needs_info', 'rejected', 'suspended') NOT NULL DEFAULT 'draft',
  review_note TEXT NULL,
  reviewed_by BIGINT UNSIGNED NULL,
  reviewed_at DATETIME(3) NULL,
  commission_bps_override INT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_seller_profiles_user_id (user_id),
  UNIQUE KEY uq_seller_profiles_store_slug (store_slug),
  KEY idx_seller_profiles_kyc_status (kyc_status),
  CONSTRAINT chk_seller_commission_bps CHECK (commission_bps_override IS NULL OR commission_bps_override <= 10000),
  CONSTRAINT fk_seller_profiles_user
    FOREIGN KEY (user_id) REFERENCES users (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT,
  CONSTRAINT fk_seller_profiles_reviewer
    FOREIGN KEY (reviewed_by) REFERENCES users (id)
    ON DELETE SET NULL
    ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS seller_documents (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  seller_id BIGINT UNSIGNED NOT NULL,
  doc_type ENUM('gst_certificate', 'pan_card', 'cancelled_cheque', 'address_proof', 'installer_certificate', 'other') NOT NULL,
  object_key VARCHAR(512) NOT NULL,
  original_filename VARCHAR(255) NOT NULL,
  mime_type VARCHAR(120) NOT NULL,
  size_bytes INT UNSIGNED NOT NULL,
  status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
  review_note TEXT NULL,
  reviewed_by BIGINT UNSIGNED NULL,
  reviewed_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_seller_documents_object_key (object_key),
  KEY idx_seller_documents_seller_status (seller_id, status),
  CONSTRAINT chk_seller_documents_size CHECK (size_bytes > 0),
  CONSTRAINT fk_seller_documents_seller
    FOREIGN KEY (seller_id) REFERENCES seller_profiles (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT,
  CONSTRAINT fk_seller_documents_reviewer
    FOREIGN KEY (reviewed_by) REFERENCES users (id)
    ON DELETE SET NULL
    ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
