-- 012_dashboard_indexes.sql
-- Read-only dashboard aggregate, GMV, and range-filter indexes (Phase D1).
-- Prerequisites: migrations 010_payment_exceptions.sql and 011_seller_fulfilment.sql must be applied first.

CREATE INDEX idx_orders_payment_created
  ON orders (payment_state, created_at);

CREATE INDEX idx_payments_order_status_captured
  ON payments (order_id, status, captured_at);

CREATE INDEX idx_seller_orders_status_created
  ON seller_orders (status, created_at);

CREATE INDEX idx_seller_orders_seller_created
  ON seller_orders (seller_id, created_at);

CREATE INDEX idx_order_items_so_product
  ON order_items (seller_order_id, product_id, quantity, line_total_paise);

CREATE INDEX idx_order_items_product_so
  ON order_items (product_id, seller_order_id, quantity, line_total_paise);

CREATE INDEX idx_soro_status
  ON seller_order_refund_obligations (status);

CREATE INDEX idx_audit_logs_created
  ON audit_logs (created_at);
