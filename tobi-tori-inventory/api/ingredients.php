<?php
/**
 * Ingredients
 *
 *   GET    ingredients.php            every ingredient with its stacks and in-use items
 *   POST   ingredients.php            add an ingredient, or stack more stock onto an existing one
 *          { name, category_id, unit, reorder_point, target_stock, default_storage, notes,
 *            quantity, storage_location, expiry_date }
 *          If the name already exists, only quantity, storage_location, expiry_date and notes are used:
 *          the stock goes onto a new stack (or onto the stack with the same expiry date and storage place).
 *   PUT    ingredients.php?id=5       edit the catalog details (stock is changed through stacks and history)
 *   DELETE ingredients.php?id=5       remove (admins only)
 */
require __DIR__ . '/bootstrap.php';

$me  = require_user();
$pdo = db();

switch (method()) {

    case 'GET':
        $soon  = (int) cfg('expiring_soon_days', 7);
        $today = new DateTimeImmutable('today');
        $daysTo = fn (?string $d) => $d ? (int) $today->diff(new DateTimeImmutable($d))->format('%r%a') : null;

        $lots = [];
        foreach ($pdo->query(
            "SELECT id, ingredient_id, quantity, storage_location, expiry_date, received_at, notes
               FROM stock_lots WHERE status = 'active' ORDER BY expiry_date IS NULL, expiry_date, received_at"
        ) as $l) {
            $lots[(int) $l['ingredient_id']][] = [
                'id' => (int) $l['id'], 'quantity' => (float) $l['quantity'], 'storage_location' => $l['storage_location'],
                'expiry_date' => $l['expiry_date'], 'days_left' => $daysTo($l['expiry_date']),
                'received_at' => $l['received_at'], 'notes' => $l['notes'],
            ];
        }
        $inUse = [];
        foreach ($pdo->query(
            "SELECT u.*, us.full_name AS opened_by_name FROM in_use_items u LEFT JOIN users us ON us.id = u.opened_by
              WHERE u.status = 'in_use' ORDER BY u.good_until IS NULL, u.good_until, u.opened_at"
        ) as $u) {
            $inUse[(int) $u['ingredient_id']][] = shape_in_use($u, $daysTo);
        }

        $stock = $pdo->query('SELECT * FROM v_ingredient_stock ORDER BY category_order, category_name, name')->fetchAll();
        $fc = forecasts($stock);
        $rows = [];
        foreach ($stock as $r) {
            $id = (int) $r['id'];
            $days = $daysTo($r['next_expiry']);
            $rows[] = [
                'id' => $id, 'name' => $r['name'], 'unit' => $r['unit'],
                'category_id' => (int) $r['category_id'], 'category' => $r['category_name'],
                'on_hand' => (float) $r['quantity_on_hand'], 'sealed' => (float) $r['sealed_quantity'],
                'in_use_quantity' => (float) $r['in_use_quantity'],
                'reorder_point' => (float) $r['reorder_point'], 'target_stock' => (float) $r['target_stock'],
                'default_storage' => $r['default_storage'], 'notes' => $r['notes'], 'status' => $r['stock_status'],
                'next_expiry' => $r['next_expiry'], 'days_to_expiry' => $days,
                'expiring_soon' => $days !== null && $days <= $soon,
                'lot_count' => (int) $r['lot_count'], 'in_use_count' => (int) $r['in_use_count'],
                'lots' => $lots[$id] ?? [], 'in_use' => $inUse[$id] ?? [],
                'forecast' => $fc[$id],
            ];
        }
        respond([
            'ingredients' => $rows, 'soon_days' => $soon, 'storage_locations' => STORAGE_LOCATIONS,
            'forecast_days' => forecast_history_days(), 'plan_days' => forecast_plan_days(),
        ]);

    case 'POST':
        require_csrf();
        $in   = new Input(body());
        $name = $in->text('name', 'ingredient name', 100);
        $in->check();

        $st = $pdo->prepare('SELECT * FROM ingredients WHERE name = ?');   // case-insensitive match
        $st->execute([$name]);
        $existing = $st->fetch();

        $pdo->beginTransaction();

        // ---- the name already exists: stack the new stock under it
        if ($existing) {
            $qty     = $in->number('quantity', 'quantity', true, 0);
            $storage = $in->raw('storage_location') ? $in->oneOf('storage_location', 'storage place', STORAGE_LOCATIONS) : $existing['default_storage'];
            $expiry  = $in->date('expiry_date', 'expiry date', false);
            $notes   = $in->text('notes', 'notes', 255, false);
            if ($qty !== null && $qty <= 0) {
                $in->error('quantity', "{$existing['name']} already exists. Enter the amount to add as a new stack.");
            }
            if ($expiry && $expiry < date('Y-m-d')) {
                $in->error('expiry_date', 'This date has already passed.');
            }
            $in->check();

            [$lotId, $merged] = stack_lot((int) $existing['id'], $qty, $storage, $expiry, $notes, $me['id']);
            add_record('restock', $me['id'], [
                'ingredient_id' => (int) $existing['id'], 'ingredient_name' => $existing['name'], 'lot_id' => $lotId,
                'quantity_change' => $qty, 'unit' => $existing['unit'],
                'note' => ($merged ? 'Added to the stack' : 'Added as a new stack') . " in {$storage}, " . ($expiry ? 'expires ' . fmt_day($expiry) : 'no expiry date'),
            ]);
            $pdo->commit();
            respond([
                'message' => 'Added ' . fmt_qty($qty) . " {$existing['unit']} to {$existing['name']}" . ($merged ? ' (same expiry, joined the existing stack).' : ' as a new stack.'),
                'id' => (int) $existing['id'], 'stacked' => true,
            ], 201);
        }

        // ---- a new ingredient
        $d = validate_details($in, null);
        $qty    = $in->number('quantity', 'starting amount', false, 0) ?? 0.0;
        $expiry = $in->date('expiry_date', 'expiry date', false);
        $storage = $in->raw('storage_location') ? $in->oneOf('storage_location', 'storage place', STORAGE_LOCATIONS) : $d['default_storage'];
        if ($expiry && $expiry < date('Y-m-d')) {
            $in->error('expiry_date', 'This date has already passed.');
        }
        $in->check();

        $pdo->prepare(
            'INSERT INTO ingredients (category_id, name, unit, reorder_point, target_stock, default_storage, notes, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        )->execute([$d['category_id'], $name, $d['unit'], $d['reorder_point'], $d['target_stock'], $d['default_storage'], $d['notes'], $me['id']]);
        $id = (int) $pdo->lastInsertId();
        add_record('ingredient_added', $me['id'], [
            'ingredient_id' => $id, 'ingredient_name' => $name, 'unit' => $d['unit'], 'note' => "Added to {$d['category_name']}",
        ]);
        if ($qty > 0) {
            [$lotId] = stack_lot($id, $qty, $storage ?? $d['default_storage'], $expiry, null, $me['id']);
            add_record('restock', $me['id'], [
                'ingredient_id' => $id, 'ingredient_name' => $name, 'lot_id' => $lotId, 'quantity_change' => $qty,
                'unit' => $d['unit'], 'note' => "Opening stock in {$storage}, " . ($expiry ? 'expires ' . fmt_day($expiry) : 'no expiry date'),
            ]);
        }
        $pdo->commit();
        respond(['message' => "{$name} added.", 'id' => $id, 'stacked' => false], 201);

    case 'PUT':
        require_csrf();
        $id = query_int('id') ?? fail('Missing ingredient id.', 400);
        $before = find_ingredient($id);
        $in = new Input(body());
        $name = $in->text('name', 'ingredient name', 100);
        $d = validate_details($in, $id, $name);
        $in->check();

        $pdo->beginTransaction();
        $pdo->prepare(
            'UPDATE ingredients SET category_id = ?, name = ?, unit = ?, reorder_point = ?, target_stock = ?, default_storage = ?, notes = ? WHERE id = ?'
        )->execute([$d['category_id'], $name, $d['unit'], $d['reorder_point'], $d['target_stock'], $d['default_storage'], $d['notes'], $id]);

        $labels = ['name' => 'name', 'unit' => 'unit', 'reorder_point' => 'reorder point', 'target_stock' => 'target stock',
                   'default_storage' => 'storage place', 'category_id' => 'category', 'notes' => 'notes'];
        $after = ['name' => $name] + $d;
        $changed = [];
        foreach ($labels as $k => $label) {
            $a = $before[$k] ?? null; $b = $after[$k] ?? null;
            if (is_numeric($a) && is_numeric($b) ? (float) $a != (float) $b : (string) $a !== (string) $b) $changed[] = $label;
        }
        if ($changed) {
            add_record('ingredient_updated', $me['id'], [
                'ingredient_id' => $id, 'ingredient_name' => $name, 'unit' => $d['unit'], 'note' => 'Changed ' . implode(', ', $changed),
            ]);
        }
        $pdo->commit();
        respond(['message' => "{$name} saved."]);

    case 'DELETE':
        require_csrf();
        if ($me['role'] !== 'admin') {
            fail('Only admins can remove ingredients.', 403);
        }
        $id  = query_int('id') ?? fail('Missing ingredient id.', 400);
        $ing = find_ingredient($id);
        $st  = $pdo->prepare('SELECT quantity_on_hand FROM v_ingredient_stock WHERE id = ?');
        $st->execute([$id]);
        $total = (float) $st->fetchColumn();

        $pdo->beginTransaction();
        add_record('ingredient_removed', $me['id'], [
            'ingredient_id' => $id, 'ingredient_name' => $ing['name'], 'unit' => $ing['unit'],
            'note' => 'Removed with ' . fmt_qty($total) . " {$ing['unit']} on hand",
        ]);
        $pdo->prepare('DELETE FROM ingredients WHERE id = ?')->execute([$id]);
        $pdo->commit();
        respond(['message' => "{$ing['name']} removed."]);

    default:
        fail('Method not allowed.', 405);
}

// ================================================================= helpers

function validate_details(Input $in, ?int $id, ?string $name = null): array
{
    $d = [
        'category_id'     => $in->id('category_id', 'category'),
        'unit'            => $in->text('unit', 'unit', 20),
        // Optional: an empty box means 0 (no low-stock warning / no overstock limit).
        'reorder_point'   => $in->number('reorder_point', 'reorder point', false) ?? 0.0,
        'target_stock'    => $in->number('target_stock', 'target stock', false) ?? 0.0,
        'default_storage' => $in->oneOf('default_storage', 'storage place', STORAGE_LOCATIONS),
        'notes'           => $in->text('notes', 'notes', 255, false),
    ];
    if ($d['unit'] === null) {
        $in->error('unit', 'Choose a unit.');
    }
    if ($d['reorder_point'] !== null && $d['target_stock'] !== null && $d['target_stock'] > 0 && $d['target_stock'] < $d['reorder_point']) {
        $in->error('target_stock', 'Target stock should be higher than the reorder point.');
    }
    if ($d['category_id']) {
        $st = db()->prepare('SELECT name FROM categories WHERE id = ?');
        $st->execute([$d['category_id']]);
        $d['category_name'] = $st->fetchColumn();
        if (!$d['category_name']) {
            $in->error('category_id', 'That category no longer exists.');
        }
    }
    if ($id !== null && $name !== null) {
        $st = db()->prepare('SELECT id FROM ingredients WHERE name = ? AND id <> ?');
        $st->execute([$name, $id]);
        if ($st->fetchColumn()) {
            $in->error('name', 'Another ingredient already has this name.');
        }
    }
    return $d;
}

function shape_in_use(array $u, callable $daysTo): array
{
    return [
        'id' => (int) $u['id'], 'lot_id' => $u['lot_id'] ? (int) $u['lot_id'] : null,
        'quantity_opened' => (float) $u['quantity_opened'], 'quantity_left' => (float) $u['quantity_left'],
        'storage_location' => $u['storage_location'], 'good_until' => $u['good_until'], 'days_left' => $daysTo($u['good_until']),
        'opened_at' => $u['opened_at'], 'opened_by' => $u['opened_by_name'] ?? null, 'notes' => $u['notes'],
    ];
}
