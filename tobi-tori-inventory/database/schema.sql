-- =====================================================================
--  Tobi Tori Kitchen Inventory — database schema 
--  Target: MySQL 8.0+ or MariaDB 10.4+ (XAMPP)
--  Import order: 1) schema.sql  2) seed.sql (optional sample data)
-- =====================================================================

CREATE DATABASE IF NOT EXISTS tobi_tori_inventory
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE tobi_tori_inventory;

SET FOREIGN_KEY_CHECKS = 0;
DROP VIEW  IF EXISTS v_expiry_calendar;
DROP VIEW  IF EXISTS v_ingredient_stock;
DROP VIEW  IF EXISTS v_in_use_totals;
DROP VIEW  IF EXISTS v_lot_totals;
DROP VIEW  IF EXISTS v_ingredient_status;
DROP TABLE IF EXISTS supplier_requests;
DROP TABLE IF EXISTS suppliers;
DROP TABLE IF EXISTS inventory_records;
DROP TABLE IF EXISTS in_use_items;
DROP TABLE IF EXISTS stock_lots;
DROP TABLE IF EXISTS activity_logs;
DROP TABLE IF EXISTS stock_movements;
DROP TABLE IF EXISTS expiry_records;
DROP TABLE IF EXISTS ingredients;
DROP TABLE IF EXISTS categories;
DROP TABLE IF EXISTS password_resets;
DROP TABLE IF EXISTS user_sessions;
DROP TABLE IF EXISTS users;
SET FOREIGN_KEY_CHECKS = 1;

-- ---------------------------------------------------------------------
--  users — everyone who can log in
--  admin = everything, incl. accounts, removing ingredients, editing history
--  staff = day-to-day stock work
-- ---------------------------------------------------------------------
CREATE TABLE users (
  id             INT UNSIGNED  NOT NULL AUTO_INCREMENT,
  full_name      VARCHAR(100)  NOT NULL,
  username       VARCHAR(30)   NOT NULL,
  email          VARCHAR(120)  NOT NULL,
  password_hash  VARCHAR(255)  NOT NULL,
  role           ENUM('admin','staff') NOT NULL DEFAULT 'staff',
  is_active      TINYINT(1)    NOT NULL DEFAULT 1,
  last_login_at  DATETIME      NULL,
  last_seen_at   DATETIME      NULL,
  created_at     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_username (username),
  UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB;

CREATE TABLE user_sessions (
  id            INT UNSIGNED  NOT NULL AUTO_INCREMENT,
  user_id       INT UNSIGNED  NOT NULL,
  token_hash    CHAR(64)      NOT NULL,
  device        VARCHAR(120)  NOT NULL DEFAULT '',
  ip_address    VARCHAR(45)   NOT NULL DEFAULT '',
  created_at    DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_sessions_token (token_hash),
  KEY idx_sessions_user (user_id, last_seen_at),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE password_resets (
  id          INT UNSIGNED     NOT NULL AUTO_INCREMENT,
  user_id     INT UNSIGNED     NOT NULL,
  status      ENUM('pending','approved','declined','used','replaced') NOT NULL DEFAULT 'pending',
  code_hash   VARCHAR(255)     NULL,
  attempts    TINYINT UNSIGNED NOT NULL DEFAULT 0,
  expires_at  DATETIME         NULL,
  device      VARCHAR(120)     NOT NULL DEFAULT '',
  ip_address  VARCHAR(45)      NOT NULL DEFAULT '',
  handled_by  INT UNSIGNED     NULL,
  handled_at  DATETIME         NULL,
  used_at     DATETIME         NULL,
  created_at  DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_resets_user (user_id, status),
  KEY idx_resets_status (status, created_at),
  CONSTRAINT fk_resets_user  FOREIGN KEY (user_id)    REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_resets_admin FOREIGN KEY (handled_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE suppliers (
  id              INT UNSIGNED  NOT NULL AUTO_INCREMENT,
  name            VARCHAR(100)  NOT NULL,
  contact_person  VARCHAR(100)  NULL,
  email           VARCHAR(120)  NOT NULL,
  phone           VARCHAR(40)   NULL,
  notes           VARCHAR(255)  NULL,
  created_by      INT UNSIGNED  NULL,
  created_at      DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_suppliers_name (name),
  CONSTRAINT fk_suppliers_user FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE supplier_requests (
  id              INT UNSIGNED  NOT NULL AUTO_INCREMENT,
  supplier_id     INT UNSIGNED  NULL,
  supplier_name   VARCHAR(100)  NOT NULL,
  supplier_email  VARCHAR(120)  NOT NULL,
  subject         VARCHAR(200)  NOT NULL,
  body            TEXT          NOT NULL,
  items           TEXT          NOT NULL,   
  method          ENUM('sent','gmail','email_app') NOT NULL,
  sent_by         INT UNSIGNED  NULL,
  created_at      DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_requests_created (created_at),
  CONSTRAINT fk_requests_supplier FOREIGN KEY (supplier_id) REFERENCES suppliers (id) ON DELETE SET NULL,
  CONSTRAINT fk_requests_user FOREIGN KEY (sent_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE categories (
  id          INT UNSIGNED      NOT NULL AUTO_INCREMENT,
  name        VARCHAR(60)       NOT NULL,
  sort_order  SMALLINT UNSIGNED NOT NULL DEFAULT 100,
  color       CHAR(7)           NULL COMMENT 'Color mark, e.g. #2f6f8f',
  created_at  DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_categories_name (name)
) ENGINE=InnoDB;

CREATE TABLE ingredients (
  id               INT UNSIGNED  NOT NULL AUTO_INCREMENT,
  category_id      INT UNSIGNED  NOT NULL,
  name             VARCHAR(100)  NOT NULL,
  unit             VARCHAR(20)   NOT NULL COMMENT 'kg, L, pack, bottle…',
  reorder_point    DECIMAL(10,2) NOT NULL DEFAULT 0 COMMENT 'Low stock at or below this level',
  target_stock     DECIMAL(10,2) NOT NULL DEFAULT 0 COMMENT 'Overstock above this level',
  default_storage  ENUM('Freezer','Chiller','Pantry','Dry Storage') NOT NULL DEFAULT 'Pantry',
  notes            VARCHAR(255)  NULL,
  created_by       INT UNSIGNED  NULL,
  created_at       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ingredients_name (name),
  KEY idx_ingredients_category (category_id),
  CONSTRAINT fk_ingredients_category FOREIGN KEY (category_id) REFERENCES categories (id) ON DELETE RESTRICT,
  CONSTRAINT fk_ingredients_creator  FOREIGN KEY (created_by)  REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT chk_ingredients_levels CHECK (reorder_point >= 0 AND target_stock >= 0)
) ENGINE=InnoDB;

CREATE TABLE stock_lots (
  id                INT UNSIGNED  NOT NULL AUTO_INCREMENT,
  ingredient_id     INT UNSIGNED  NOT NULL,
  quantity          DECIMAL(10,2) NOT NULL DEFAULT 0,
  storage_location  ENUM('Freezer','Chiller','Pantry','Dry Storage') NOT NULL,
  expiry_date       DATE          NULL COMMENT 'NULL = does not expire (chopsticks, boxes…)',
  received_at       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  notes             VARCHAR(255)  NULL,
  status            ENUM('active','empty','discarded') NOT NULL DEFAULT 'active',
  created_by        INT UNSIGNED  NULL,
  created_at        DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_lots_ingredient (ingredient_id, status),
  KEY idx_lots_expiry (status, expiry_date),
  KEY idx_lots_storage (storage_location, status),
  CONSTRAINT fk_lots_ingredient FOREIGN KEY (ingredient_id) REFERENCES ingredients (id) ON DELETE CASCADE,
  CONSTRAINT fk_lots_creator    FOREIGN KEY (created_by)    REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT chk_lots_qty CHECK (quantity >= 0)
) ENGINE=InnoDB;

CREATE TABLE in_use_items (
  id                INT UNSIGNED  NOT NULL AUTO_INCREMENT,
  ingredient_id     INT UNSIGNED  NOT NULL,
  lot_id            INT UNSIGNED  NULL COMMENT 'The stack it was opened from',
  quantity_opened   DECIMAL(10,2) NOT NULL,
  quantity_left     DECIMAL(10,2) NOT NULL,
  storage_location  ENUM('Freezer','Chiller','Pantry','Dry Storage') NOT NULL,
  good_until        DATE          NULL COMMENT 'Use-by date after opening',
  notes             VARCHAR(255)  NULL,
  status            ENUM('in_use','used_up','discarded','returned') NOT NULL DEFAULT 'in_use',
  opened_by         INT UNSIGNED  NULL,
  opened_at         DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closed_by         INT UNSIGNED  NULL,
  closed_at         DATETIME      NULL,
  updated_at        DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_in_use_status (status, good_until),
  KEY idx_in_use_ingredient (ingredient_id, status),
  CONSTRAINT fk_in_use_ingredient FOREIGN KEY (ingredient_id) REFERENCES ingredients (id) ON DELETE CASCADE,
  CONSTRAINT fk_in_use_lot        FOREIGN KEY (lot_id)        REFERENCES stock_lots (id)  ON DELETE SET NULL,
  CONSTRAINT fk_in_use_opener     FOREIGN KEY (opened_by)     REFERENCES users (id)       ON DELETE SET NULL,
  CONSTRAINT fk_in_use_closer     FOREIGN KEY (closed_by)     REFERENCES users (id)       ON DELETE SET NULL,
  CONSTRAINT chk_in_use_qty CHECK (quantity_left >= 0 AND quantity_opened >= 0)
) ENGINE=InnoDB;

CREATE TABLE inventory_records (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  record_type      VARCHAR(30)     NOT NULL,
  user_id          INT UNSIGNED    NULL,
  ingredient_id    INT UNSIGNED    NULL,
  ingredient_name  VARCHAR(100)    NULL,
  lot_id           INT UNSIGNED    NULL,
  in_use_id        INT UNSIGNED    NULL,
  quantity_change  DECIMAL(10,2)   NULL,
  unit             VARCHAR(20)     NULL,
  note             VARCHAR(255)    NULL,
  created_at       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  edited_by        INT UNSIGNED    NULL,
  edited_at        DATETIME        NULL,
  PRIMARY KEY (id),
  KEY idx_records_created (created_at),
  KEY idx_records_type (record_type, created_at),
  KEY idx_records_ingredient (ingredient_id),
  CONSTRAINT fk_records_user       FOREIGN KEY (user_id)       REFERENCES users (id)        ON DELETE SET NULL,
  CONSTRAINT fk_records_ingredient FOREIGN KEY (ingredient_id) REFERENCES ingredients (id)  ON DELETE SET NULL,
  CONSTRAINT fk_records_lot        FOREIGN KEY (lot_id)        REFERENCES stock_lots (id)   ON DELETE SET NULL,
  CONSTRAINT fk_records_in_use     FOREIGN KEY (in_use_id)     REFERENCES in_use_items (id) ON DELETE SET NULL,
  CONSTRAINT fk_records_editor     FOREIGN KEY (edited_by)     REFERENCES users (id)        ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE VIEW v_lot_totals AS
SELECT ingredient_id,
       SUM(quantity)    AS sealed_quantity,
       MIN(expiry_date) AS next_expiry,
       COUNT(*)         AS lot_count
  FROM stock_lots
 WHERE status = 'active'
 GROUP BY ingredient_id;

CREATE VIEW v_in_use_totals AS
SELECT ingredient_id,
       SUM(quantity_left) AS in_use_quantity,
       MIN(good_until)    AS next_good_until,
       COUNT(*)           AS in_use_count
  FROM in_use_items
 WHERE status = 'in_use'
 GROUP BY ingredient_id;

CREATE VIEW v_ingredient_stock AS
SELECT
  i.id, i.name, i.unit, i.reorder_point, i.target_stock, i.default_storage, i.notes,
  i.category_id, c.name AS category_name, c.sort_order AS category_order,
  COALESCE(l.sealed_quantity, 0)                                    AS sealed_quantity,
  COALESCE(u.in_use_quantity, 0)                                    AS in_use_quantity,
  COALESCE(l.sealed_quantity, 0) + COALESCE(u.in_use_quantity, 0)   AS quantity_on_hand,
  COALESCE(l.lot_count, 0)                                          AS lot_count,
  COALESCE(u.in_use_count, 0)                                       AS in_use_count,
  CASE
    WHEN l.next_expiry IS NULL THEN u.next_good_until
    WHEN u.next_good_until IS NULL THEN l.next_expiry
    ELSE LEAST(l.next_expiry, u.next_good_until)
  END AS next_expiry,
  CASE
    WHEN COALESCE(l.sealed_quantity, 0) + COALESCE(u.in_use_quantity, 0) <= 0 THEN 'out'
    WHEN COALESCE(l.sealed_quantity, 0) + COALESCE(u.in_use_quantity, 0) <= i.reorder_point THEN 'low'
    WHEN i.target_stock > 0
     AND COALESCE(l.sealed_quantity, 0) + COALESCE(u.in_use_quantity, 0) > i.target_stock THEN 'over'
    ELSE 'ok'
  END COLLATE utf8mb4_unicode_ci AS stock_status,
  i.updated_at
FROM ingredients i
JOIN categories c        ON c.id = i.category_id
LEFT JOIN v_lot_totals l ON l.ingredient_id = i.id
LEFT JOIN v_in_use_totals u ON u.ingredient_id = i.id;

CREATE VIEW v_expiry_calendar AS
SELECT 'lot' COLLATE utf8mb4_unicode_ci AS kind,
       l.id, l.ingredient_id, i.name AS ingredient_name, i.unit, c.name AS category_name,
       l.quantity, l.expiry_date AS due_date, DATEDIFF(l.expiry_date, CURDATE()) AS days_left,
       l.storage_location, l.notes
  FROM stock_lots l
  JOIN ingredients i ON i.id = l.ingredient_id
  JOIN categories  c ON c.id = i.category_id
 WHERE l.status = 'active' AND l.expiry_date IS NOT NULL
UNION ALL
SELECT 'in_use' COLLATE utf8mb4_unicode_ci,
       u.id, u.ingredient_id, i.name, i.unit, c.name,
       u.quantity_left, u.good_until, DATEDIFF(u.good_until, CURDATE()),
       u.storage_location, u.notes
  FROM in_use_items u
  JOIN ingredients i ON i.id = u.ingredient_id
  JOIN categories  c ON c.id = i.category_id
 WHERE u.status = 'in_use' AND u.good_until IS NOT NULL;
