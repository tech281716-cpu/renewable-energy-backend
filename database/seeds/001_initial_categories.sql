-- 001_initial_categories.sql
-- Repeatable seed for the four initial Phase 3 renewable energy categories

INSERT INTO categories (name, slug, description, sort_order, active)
VALUES
  ('Solar Panels', 'solar-panels', 'Monocrystalline, bifacial, and rooftop solar photovoltaic modules.', 1, TRUE),
  ('Inverters', 'inverters', 'On-grid, hybrid, and off-grid solar inverters for residential and commercial systems.', 2, TRUE),
  ('Batteries', 'batteries', 'Lithium-ion and deep-cycle solar energy storage systems.', 3, TRUE),
  ('Accessories', 'accessories', 'Mounting structures, DC/AC cabling, charge controllers, and protection gear.', 4, TRUE)
ON DUPLICATE KEY UPDATE
  name = VALUES(name),
  description = VALUES(description),
  sort_order = VALUES(sort_order),
  active = VALUES(active);
