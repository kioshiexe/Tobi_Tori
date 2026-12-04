-- =====================================================================
--  Tobi Tori Kitchen Inventory — starter data
--  Import AFTER schema.sql.

--  Login
--    admin      / Admin@1234   (admin)
--  Change this password before using the system for real.
-- =====================================================================

USE tobi_tori_inventory;
DELETE FROM supplier_requests;
DELETE FROM suppliers;
DELETE FROM inventory_records;
DELETE FROM in_use_items;
DELETE FROM stock_lots;
DELETE FROM password_resets;
DELETE FROM user_sessions;
DELETE FROM ingredients;
DELETE FROM categories;
DELETE FROM users;
ALTER TABLE supplier_requests AUTO_INCREMENT = 1;
ALTER TABLE suppliers AUTO_INCREMENT = 1;
ALTER TABLE inventory_records AUTO_INCREMENT = 1;
ALTER TABLE in_use_items AUTO_INCREMENT = 1;
ALTER TABLE stock_lots AUTO_INCREMENT = 1;
ALTER TABLE password_resets AUTO_INCREMENT = 1;
ALTER TABLE user_sessions AUTO_INCREMENT = 1;
ALTER TABLE ingredients AUTO_INCREMENT = 1;
ALTER TABLE categories AUTO_INCREMENT = 1;
ALTER TABLE users AUTO_INCREMENT = 1;

INSERT INTO users (id, full_name, username, email, password_hash, role) VALUES
  (1, 'Restaurant Admin', 'admin', 'admin@tobitori.local', '$2y$10$cCkFKwciW8zP.lV2gU1P.umUnTVQJQZHcMGf.t7Ud2QYUItasKV/i', 'admin');

INSERT INTO categories (id, name, sort_order, color) VALUES
  (1, 'Meat & poultry', 10, '#9c3d54'),
  (2, 'Seafood', 20, '#2f6f8f'),
  (3, 'Vegetables & herbs', 30, '#4f8a3c'),
  (4, 'Rice & noodles', 40, '#c99a1e'),
  (5, 'Sauces & seasonings', 50, '#7a4a2a'),
  (6, 'Dry goods', 60, '#8a8170'),
  (7, 'Eggs & tofu', 70, '#d9822b'),
  (8, 'Beverages', 80, '#6b5b95'),
  (9, 'Kitchen supplies', 90, '#3d5a80');
