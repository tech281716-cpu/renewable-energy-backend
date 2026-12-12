-- 009_seller_category_permissions.sql
-- Group I: KYC submission revision, seller category permissions, and category request history

SET @has_kyc_ver := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'seller_profiles'
    AND COLUMN_NAME = 'kyc_submission_version'
);

SET @add_kyc_ver_sql := IF(
  @has_kyc_ver = 0,
  'ALTER TABLE seller_profiles ADD COLUMN kyc_submission_version BIGINT UNSIGNED NOT NULL DEFAULT 0 AFTER kyc_status',
  'SELECT 1'
);

PREPARE stmt_add_kyc_ver FROM @add_kyc_ver_sql;
EXECUTE stmt_add_kyc_ver;
DEALLOCATE PREPARE stmt_add_kyc_ver;

CREATE TABLE IF NOT EXISTS seller_categories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  seller_id BIGINT UNSIGNED NOT NULL,
  category_id BIGINT UNSIGNED NOT NULL,
  status ENUM('approved', 'revoked') NOT NULL,
  approved_by BIGINT UNSIGNED NULL,
  approved_at DATETIME(3) NULL,
  revoked_by BIGINT UNSIGNED NULL,
  revoked_at DATETIME(3) NULL,
  revocation_reason VARCHAR(500) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_seller_categories_seller_category (seller_id, category_id),
  KEY idx_seller_categories_seller_status (seller_id, status),
  KEY idx_seller_categories_category_status (category_id, status),
  CONSTRAINT chk_sc_approved_meta
    CHECK (status <> 'approved' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)),
  CONSTRAINT chk_sc_revoked_meta
    CHECK (status <> 'revoked' OR (revoked_by IS NOT NULL AND revoked_at IS NOT NULL AND revocation_reason IS NOT NULL)),
  CONSTRAINT fk_seller_categories_seller
    FOREIGN KEY (seller_id) REFERENCES seller_profiles (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT,
  CONSTRAINT fk_seller_categories_category
    FOREIGN KEY (category_id) REFERENCES categories (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT,
  CONSTRAINT fk_seller_categories_approved_by
    FOREIGN KEY (approved_by) REFERENCES users (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT,
  CONSTRAINT fk_seller_categories_revoked_by
    FOREIGN KEY (revoked_by) REFERENCES users (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS seller_category_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  seller_id BIGINT UNSIGNED NOT NULL,
  category_id BIGINT UNSIGNED NOT NULL,
  request_type ENUM('initial', 'additional') NOT NULL,
  status ENUM('pending', 'approved', 'rejected', 'superseded') NOT NULL DEFAULT 'pending',
  request_reason VARCHAR(500) NULL,
  review_note VARCHAR(500) NULL,
  reviewed_by BIGINT UNSIGNED NULL,
  submitted_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  reviewed_at DATETIME(3) NULL,
  kyc_submission_version BIGINT UNSIGNED NULL,
  active_pending_flag TINYINT GENERATED ALWAYS AS (CASE WHEN status = 'pending' THEN 1 ELSE NULL END) STORED,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_seller_category_requests_pending (seller_id, category_id, active_pending_flag),
  KEY idx_scr_seller_status (seller_id, status),
  KEY idx_scr_status_submitted (status, submitted_at),
  KEY idx_scr_seller_kyc_version (seller_id, kyc_submission_version),
  CONSTRAINT chk_scr_rejected_reason
    CHECK (status <> 'rejected' OR (review_note IS NOT NULL AND CHAR_LENGTH(TRIM(review_note)) >= 5)),
  CONSTRAINT chk_scr_reviewed_meta
    CHECK (status IN ('pending', 'superseded') OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)),
  CONSTRAINT fk_scr_seller
    FOREIGN KEY (seller_id) REFERENCES seller_profiles (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT,
  CONSTRAINT fk_scr_category
    FOREIGN KEY (category_id) REFERENCES categories (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT,
  CONSTRAINT fk_scr_reviewer
    FOREIGN KEY (reviewed_by) REFERENCES users (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
