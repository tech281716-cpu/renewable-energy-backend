-- 005_orders_inventory_shipments.sql
-- Group E: Multi-seller orders, item snapshots, inventory reservations, and shipments

CREATE TABLE IF NOT EXISTS orders (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_no VARCHAR(40) NOT NULL,
  buyer_id BIGINT UNSIGNED NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  address_snapshot JSON NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  item_subtotal_paise BIGINT UNSIGNED NOT NULL,
  shipping_total_paise BIGINT UNSIGNED NOT NULL DEFAULT 0,
  tax_inclusive BOOLEAN NOT NULL DEFAULT TRUE,
  tax_component_paise BIGINT UNSIGNED NULL,
  grand_total_paise BIGINT UNSIGNED NOT NULL,
  payment_state ENUM('created', 'pending', 'paid', 'failed', 'expired', 'needs_review', 'refunded', 'simulated') NOT NULL DEFAULT 'created',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_orders_order_no (order_no),
  UNIQUE KEY uq_orders_buyer_idempotency (buyer_id, idempotency_key),
  KEY idx_orders_buyer_created (buyer_id, created_at),
  KEY idx_orders_payment_state (payment_state),
  CONSTRAINT chk_orders_grand_total_positive CHECK (grand_total_paise > 0),
  CONSTRAINT fk_orders_buyer
    FOREIGN KEY (buyer_id) REFERENCES users (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS seller_orders (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id BIGINT UNSIGNED NOT NULL,
  seller_id BIGINT UNSIGNED NOT NULL,
  suborder_no VARCHAR(48) NOT NULL,
  status ENUM('awaiting_payment', 'placed', 'accepted', 'packed', 'shipped', 'delivered', 'completed', 'cancelled') NOT NULL DEFAULT 'awaiting_payment',
  item_subtotal_paise BIGINT UNSIGNED NOT NULL,
  shipping_total_paise BIGINT UNSIGNED NOT NULL DEFAULT 0,
  commission_bps INT UNSIGNED NOT NULL,
  commission_paise BIGINT UNSIGNED NOT NULL,
  seller_earning_paise BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_seller_orders_suborder_no (suborder_no),
  UNIQUE KEY uq_seller_orders_order_seller (order_id, seller_id),
  KEY idx_seller_orders_seller_status (seller_id, status),
  CONSTRAINT chk_seller_orders_commission_bps CHECK (commission_bps <= 10000),
  CONSTRAINT fk_seller_orders_order
    FOREIGN KEY (order_id) REFERENCES orders (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT,
  CONSTRAINT fk_seller_orders_seller
    FOREIGN KEY (seller_id) REFERENCES seller_profiles (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS order_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  seller_order_id BIGINT UNSIGNED NOT NULL,
  product_id BIGINT UNSIGNED NOT NULL,
  title_snapshot VARCHAR(220) NOT NULL,
  sku_snapshot VARCHAR(80) NOT NULL,
  unit_price_paise BIGINT UNSIGNED NOT NULL,
  tax_inclusive BOOLEAN NOT NULL DEFAULT TRUE,
  quantity INT UNSIGNED NOT NULL,
  line_total_paise BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_order_items_seller_order (seller_order_id),
  CONSTRAINT chk_order_items_unit_price_positive CHECK (unit_price_paise > 0),
  CONSTRAINT chk_order_items_quantity_positive CHECK (quantity > 0),
  CONSTRAINT chk_order_items_line_total_positive CHECK (line_total_paise > 0),
  CONSTRAINT fk_order_items_seller_order
    FOREIGN KEY (seller_order_id) REFERENCES seller_orders (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT,
  CONSTRAINT fk_order_items_product
    FOREIGN KEY (product_id) REFERENCES products (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS inventory_reservations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id BIGINT UNSIGNED NOT NULL,
  product_id BIGINT UNSIGNED NOT NULL,
  quantity INT UNSIGNED NOT NULL,
  status ENUM('active', 'consumed', 'released') NOT NULL DEFAULT 'active',
  expires_at DATETIME(3) NOT NULL,
  released_at DATETIME(3) NULL,
  consumed_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_inventory_reservations_order_product (order_id, product_id),
  KEY idx_inventory_reservations_product_status_exp (product_id, status, expires_at),
  CONSTRAINT chk_inventory_reservations_qty_positive CHECK (quantity > 0),
  CONSTRAINT fk_inventory_reservations_order
    FOREIGN KEY (order_id) REFERENCES orders (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT,
  CONSTRAINT fk_inventory_reservations_product
    FOREIGN KEY (product_id) REFERENCES products (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS shipments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  seller_order_id BIGINT UNSIGNED NOT NULL,
  courier VARCHAR(120) NOT NULL,
  tracking_number VARCHAR(120) NOT NULL,
  shipped_at DATETIME(3) NULL,
  delivered_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_shipments_seller_order (seller_order_id),
  CONSTRAINT fk_shipments_seller_order
    FOREIGN KEY (seller_order_id) REFERENCES seller_orders (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
