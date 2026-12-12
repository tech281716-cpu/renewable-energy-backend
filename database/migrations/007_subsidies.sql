-- 007_subsidies.sql
-- Group G: Government subsidy schemes, state scope, and product subsidy review tags

CREATE TABLE IF NOT EXISTS subsidy_schemes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(200) NOT NULL,
  slug VARCHAR(160) NOT NULL,
  authority VARCHAR(200) NOT NULL,
  summary TEXT NOT NULL,
  eligibility TEXT NOT NULL,
  amount_text VARCHAR(255) NOT NULL,
  official_url VARCHAR(500) NOT NULL,
  last_verified_at DATETIME(3) NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_subsidy_schemes_slug (slug),
  KEY idx_subsidy_schemes_active (active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS subsidy_states (
  scheme_id BIGINT UNSIGNED NOT NULL,
  state_code VARCHAR(10) NOT NULL,
  PRIMARY KEY (scheme_id, state_code),
  CONSTRAINT fk_subsidy_states_scheme
    FOREIGN KEY (scheme_id) REFERENCES subsidy_schemes (id)
    ON DELETE CASCADE
    ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS product_subsidies (
  product_id BIGINT UNSIGNED NOT NULL,
  scheme_id BIGINT UNSIGNED NOT NULL,
  review_status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
  review_note VARCHAR(500) NULL,
  reviewed_by BIGINT UNSIGNED NULL,
  reviewed_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (product_id, scheme_id),
  KEY idx_product_subsidies_review_status (review_status),
  CONSTRAINT fk_product_subsidies_product
    FOREIGN KEY (product_id) REFERENCES products (id)
    ON DELETE CASCADE
    ON UPDATE RESTRICT,
  CONSTRAINT fk_product_subsidies_scheme
    FOREIGN KEY (scheme_id) REFERENCES subsidy_schemes (id)
    ON DELETE CASCADE
    ON UPDATE RESTRICT,
  CONSTRAINT fk_product_subsidies_reviewer
    FOREIGN KEY (reviewed_by) REFERENCES users (id)
    ON DELETE SET NULL
    ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
