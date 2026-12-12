-- 011_seller_fulfilment.sql
-- Group E (cont.): Immutable suborder transition history, seller rejection refund obligations, and SLA flagging

ALTER TABLE seller_orders
  ADD COLUMN rejection_reason VARCHAR(500) NULL AFTER seller_earning_paise,
  ADD COLUMN stock_restored_at DATETIME(3) NULL AFTER rejection_reason,
  ADD COLUMN sla_flagged_at DATETIME(3) NULL AFTER stock_restored_at;

CREATE TABLE IF NOT EXISTS seller_order_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  seller_order_id BIGINT UNSIGNED NOT NULL,
  actor_id BIGINT UNSIGNED NULL,
  actor_role ENUM('buyer', 'seller', 'admin', 'system') NOT NULL,
  from_status VARCHAR(32) NULL,
  to_status VARCHAR(32) NOT NULL,
  note VARCHAR(500) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_soe_seller_order_created (seller_order_id, created_at),
  CONSTRAINT fk_soe_seller_order
    FOREIGN KEY (seller_order_id) REFERENCES seller_orders (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT,
  CONSTRAINT fk_soe_actor
    FOREIGN KEY (actor_id) REFERENCES users (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER trg_soe_immutable_update
BEFORE UPDATE ON seller_order_events
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'seller_order_events is immutable and cannot be updated';

CREATE TRIGGER trg_soe_immutable_delete
BEFORE DELETE ON seller_order_events
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'seller_order_events is immutable and cannot be deleted';

CREATE TABLE IF NOT EXISTS seller_order_refund_obligations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  seller_order_id BIGINT UNSIGNED NOT NULL,
  order_id BIGINT UNSIGNED NOT NULL,
  amount_paise BIGINT UNSIGNED NOT NULL,
  reason VARCHAR(500) NOT NULL,
  status ENUM('pending', 'initiated', 'refunded', 'failed') NOT NULL DEFAULT 'pending',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_soro_seller_order (seller_order_id),
  KEY idx_soro_order_status (order_id, status),
  CONSTRAINT chk_soro_amount_positive CHECK (amount_paise > 0),
  CONSTRAINT fk_soro_seller_order
    FOREIGN KEY (seller_order_id) REFERENCES seller_orders (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT,
  CONSTRAINT fk_soro_order
    FOREIGN KEY (order_id) REFERENCES orders (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
