<?php
/**
 * Log stock — the "Log stock" dialog
 *
 *   POST stock.php  { ingredient_id, type, quantity, note?, ... }
 *     type = usage    amount used in service. source = auto | lot:ID | use:ID
 *                     (auto takes opened items first, then the stack that expires first)
 *            waste    amount thrown out, same sources as usage
 *            restock  delivery received. storage_location, expiry_date (optional).
 *                     Stacks with an existing stack that has the same expiry date and storage place.
 *            opened   move part of a stack into in-use stock. source = auto | lot:ID,
 *                     storage_location (where it's kept now), good_until (optional)
 *
 *   GET  stock.php?ingredient_id=5   last 10 history records for one ingredient
 */
require __DIR__ . '/bootstrap.php';

$me  = require_user();
$pdo = db();

if (method() === 'GET') {
    $id = query_int('ingredient_id') ?? fail('Missing ingredient id.', 400);
    $st = $pdo->prepare(
        'SELECT r.record_type AS type, r.quantity_change AS quantity, r.note, r.created_at, u.full_name AS recorded_by
           FROM inventory_records r LEFT JOIN users u ON u.id = r.user_id
          WHERE r.ingredient_id = ? AND r.quantity_change IS NOT NULL
          ORDER BY r.created_at DESC, r.id DESC LIMIT 10'
    );
    $st->execute([$id]);
    $rows = array_map(function ($r) {
        $r['quantity'] = (float) $r['quantity'];
        return $r;
    }, $st->fetchAll());
    respond(['records' => $rows]);
}

if (method() !== 'POST') {
    fail('Method not allowed.', 405);
}
require_csrf();

$in       = new Input(body());
$id       = $in->id('ingredient_id', 'ingredient');
$type     = $in->oneOf('type', 'type of entry', ['usage', 'waste', 'restock', 'opened']);
$quantity = $in->number('quantity', 'amount', true, 0);
$note     = $in->text('note', 'note', 200, false);
$source   = (string) ($in->raw('source') ?: 'auto');
if (!preg_match('/^(auto|lot:\d+|use:\d+)$/', $source)) {
    $in->error('source', 'Choose where the stock comes from.');
}
if ($type === 'opened' && str_starts_with($source, 'use:')) {
    $in->error('source', 'Choose a sealed stack to open.');
}
$storage = null;
if ($type === 'restock' || $type === 'opened') {
    $storage = $in->oneOf('storage_location', 'storage place', STORAGE_LOCATIONS);
}
$expiry    = $type === 'restock' ? $in->date('expiry_date', 'expiry date', false) : null;
$goodUntil = $type === 'opened' ? $in->date('good_until', 'good-until date', false) : null;
if ($quantity !== null && $quantity <= 0) {
    $in->error('quantity', 'Enter an amount above zero.');
}
if ($expiry && $expiry < date('Y-m-d')) {
    $in->error('expiry_date', 'This date has already passed.');
}
if ($goodUntil && $goodUntil < date('Y-m-d')) {
    $in->error('good_until', 'This date has already passed.');
}
$in->check();

$pdo->beginTransaction();
$ing = find_ingredient($id, true);

switch ($type) {
    case 'usage':
    case 'waste':
        take_stock($ing, $quantity, $type, $source, $note, $me['id']);
        $message = ($type === 'usage' ? 'Usage' : 'Waste') . ' logged for ' . $ing['name'] . '.';
        break;

    case 'restock':
        [$lotId, $merged] = stack_lot($id, $quantity, $storage, $expiry, $note, $me['id']);
        add_record('restock', $me['id'], [
            'ingredient_id' => $id, 'ingredient_name' => $ing['name'], 'lot_id' => $lotId, 'quantity_change' => $quantity,
            'unit' => $ing['unit'],
            'note' => trim(($note ? "{$note}. " : '') . "Into {$storage}, " . ($expiry ? 'expires ' . fmt_day($expiry) : 'no expiry date')),
        ]);
        $message = 'Restocked ' . fmt_qty($quantity) . " {$ing['unit']} of {$ing['name']}" . ($merged ? ', joined the stack with the same expiry.' : ' as a new stack.');
        break;

    default: // opened
        open_stock($ing, $source, $quantity, $storage, $goodUntil, $note, $me['id']);
        $message = 'Opened ' . fmt_qty($quantity) . " {$ing['unit']} of {$ing['name']}. It's now in In-use stock.";
}
$pdo->commit();

respond(['message' => $message]);
