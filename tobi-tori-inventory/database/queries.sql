-- =====================================================================
--  Tobi Tori Kitchen Inventory — handy report queries (version 2)
--  Run these in phpMyAdmin (SQL tab) or the MySQL console.
-- =====================================================================

USE tobi_tori_inventory;

-- 1) Everything at or below its reorder point, with a suggested order amount
SELECT name, category_name, quantity_on_hand, reorder_point, target_stock, unit,
       ROUND(target_stock - quantity_on_hand, 2) AS suggested_order
  FROM v_ingredient_stock
 WHERE stock_status IN ('low', 'out')
 ORDER BY quantity_on_hand / NULLIF(reorder_point, 0), name;

-- 2) Every stack of one ingredient (same name, different expiry dates)
SELECT i.name, l.quantity, i.unit, l.storage_location, l.expiry_date, l.received_at, l.notes
  FROM stock_lots l JOIN ingredients i ON i.id = l.ingredient_id
 WHERE i.name = 'Chicken thigh' AND l.status = 'active'
 ORDER BY l.expiry_date IS NULL, l.expiry_date;

-- 3) What is in each storage place (sealed stacks)
SELECT l.storage_location, i.name, SUM(l.quantity) AS quantity, i.unit,
       COUNT(*) AS stacks, MIN(l.expiry_date) AS next_expiry
  FROM stock_lots l JOIN ingredients i ON i.id = l.ingredient_id
 WHERE l.status = 'active'
 GROUP BY l.storage_location, i.id, i.name, i.unit
 ORDER BY FIELD(l.storage_location, 'Freezer', 'Chiller', 'Pantry', 'Dry Storage'), i.name;

-- 4) Opened items still in use, soonest "good until" first
SELECT i.name, u.quantity_left, u.quantity_opened, i.unit, u.storage_location, u.good_until,
       DATEDIFF(u.good_until, CURDATE()) AS days_left, us.full_name AS opened_by, u.opened_at
  FROM in_use_items u
  JOIN ingredients i ON i.id = u.ingredient_id
  LEFT JOIN users us ON us.id = u.opened_by
 WHERE u.status = 'in_use'
 ORDER BY u.good_until IS NULL, u.good_until;

-- 5) Everything due in the next 7 days (negative days_left = already expired)
SELECT due_date, days_left, kind, ingredient_name, quantity, unit, storage_location
  FROM v_expiry_calendar
 WHERE days_left <= 7
 ORDER BY due_date, ingredient_name;

-- 6) Usage, waste and restocks per ingredient over the last 30 days
SELECT ingredient_name, unit,
       -SUM(CASE WHEN record_type = 'usage'   THEN quantity_change ELSE 0 END) AS used,
       -SUM(CASE WHEN record_type = 'waste'   THEN quantity_change ELSE 0 END) AS wasted,
        SUM(CASE WHEN record_type = 'restock' THEN quantity_change ELSE 0 END) AS restocked
  FROM inventory_records
 WHERE created_at >= CURDATE() - INTERVAL 30 DAY
   AND record_type IN ('usage', 'waste', 'restock')
 GROUP BY ingredient_name, unit
 ORDER BY used DESC;

-- 7) Waste log for the current month
SELECT r.created_at, r.ingredient_name, -r.quantity_change AS wasted, r.unit, r.note, u.full_name AS recorded_by
  FROM inventory_records r LEFT JOIN users u ON u.id = r.user_id
 WHERE r.record_type = 'waste' AND r.created_at >= DATE_FORMAT(CURDATE(), '%Y-%m-01')
 ORDER BY r.created_at DESC;

-- 8) Entries per person this month
SELECT COALESCE(u.full_name, 'Removed user') AS person, COUNT(*) AS entries
  FROM inventory_records r LEFT JOIN users u ON u.id = r.user_id
 WHERE r.created_at >= DATE_FORMAT(CURDATE(), '%Y-%m-01')
 GROUP BY person
 ORDER BY entries DESC;

-- 9) Records that an admin has edited
SELECT r.id, r.record_type, r.ingredient_name, r.quantity_change, r.unit, r.note, r.created_at,
       e.full_name AS edited_by, r.edited_at
  FROM inventory_records r LEFT JOIN users e ON e.id = r.edited_by
 WHERE r.edited_at IS NOT NULL
 ORDER BY r.edited_at DESC;
