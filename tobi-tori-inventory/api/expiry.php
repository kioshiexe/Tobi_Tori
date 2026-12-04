<?php
/**
 * Expiration calendar
 *
 *   GET expiry.php   every sealed stack with an expiry date (kind "lot") and every
 *                    opened item with a good-until date (kind "in_use"), soonest first
 *
 * Stacks are edited and discarded through lots.php; opened items through inuse.php.
 */
require __DIR__ . '/bootstrap.php';

require_user();

$rows = db()->query('SELECT * FROM v_expiry_calendar ORDER BY due_date, ingredient_name')->fetchAll();
$records = array_map(fn ($r) => [
    'kind'             => $r['kind'],
    'id'               => (int) $r['id'],
    'ingredient_id'    => (int) $r['ingredient_id'],
    'ingredient'       => $r['ingredient_name'],
    'category'         => $r['category_name'],
    'unit'             => $r['unit'],
    'quantity'         => (float) $r['quantity'],
    'expiry_date'      => $r['due_date'],
    'days_left'        => (int) $r['days_left'],
    'storage_location' => $r['storage_location'],
    'notes'            => $r['notes'],
], $rows);

respond(['records' => $records, 'today' => date('Y-m-d'), 'soon_days' => (int) cfg('expiring_soon_days', 7)]);
