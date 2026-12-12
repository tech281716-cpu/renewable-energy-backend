-- 010_payment_exceptions.sql
-- Group F (cont.): Durable payment exception queue for reconciliation and late/ambiguous captures

CREATE TABLE IF NOT EXISTS payment_exceptions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  payment_id BIGINT UNSIGNED NULL,
  order_id BIGINT UNSIGNED NULL,
  provider_order_id VARCHAR(128) NULL,
  provider_payment_id VARCHAR(128) NULL,
  type ENUM(
    'paid_after_cancel',
    'amount_mismatch',
    'currency_mismatch',
    'duplicate_payment',
    'uncertain_initiation',
    'unknown_webhook_payment',
    'webhook_processing_failed',
    'finalization_failed'
  ) NOT NULL,
  details JSON NULL,
  status ENUM('open', 'resolved') NOT NULL DEFAULT 'open',
  open_key VARCHAR(360) GENERATED ALWAYS AS (
    CASE
      WHEN status = 'open' THEN CONCAT(
        type,
        ':',
        COALESCE(order_id, 0),
        ':',
        COALESCE(payment_id, 0),
        ':',
        COALESCE(provider_order_id, ''),
        ':',
        COALESCE(provider_payment_id, '')
      )
      ELSE NULL
    END
  ) STORED,
  resolved_by BIGINT UNSIGNED NULL,
  resolved_at DATETIME(3) NULL,
  resolution_note VARCHAR(500) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_pe_open_key (open_key),
  KEY idx_pe_status_type_created (status, type, created_at),
  KEY idx_pe_order_id (order_id),
  KEY idx_pe_payment_id (payment_id),
  KEY idx_pe_provider_payment_id (provider_payment_id),
  CONSTRAINT chk_pe_resolved_meta
    CHECK (
      status <> 'resolved'
      OR (
        resolved_by IS NOT NULL
        AND resolved_at IS NOT NULL
        AND resolution_note IS NOT NULL
        AND CHAR_LENGTH(TRIM(resolution_note)) >= 5
      )
    ),
  CONSTRAINT fk_pe_payment
    FOREIGN KEY (payment_id) REFERENCES payments (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT,
  CONSTRAINT fk_pe_order
    FOREIGN KEY (order_id) REFERENCES orders (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT,
  CONSTRAINT fk_pe_resolved_by
    FOREIGN KEY (resolved_by) REFERENCES users (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
