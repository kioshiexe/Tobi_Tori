<?php
/**
 * Stacks (sealed stock with its own expiry date and storage place)
 *
 *   PUT  lots.php?id=9                   edit { quantity, storage_location, expiry_date, notes }
 *                                        A changed quantity is logged as a count adjustment.
 *   POST lots.php?id=9&action=discard    throw the whole stack out (logged as waste)
 */
require __DIR__ . '/bootstrap.php';

$me  = require_user();
$pdo = db();
require_csrf();
$id = query_int('id') ?? fail('Missing stack id.', 400);

if (method() === 'POST' && ($_GET['action'] ?? '') === 'discard') {
    $pdo->beginTransaction();
    $lot = find_lot($id, true);
    if ($lot['status'] !== 'active' || (float) $lot['quantity'] <= 0) {
        fail('This stack is already empty.', 409);
    }
    $qty = (float) $lot['quantity'];
    $pdo->prepare("UPDATE stock_lots SET quantity = 0, status = 'discarded' WHERE id = ?")->execute([$id]);
    add_record('waste', $me['id'], [
        'ingredient_id' => (int) $lot['ingredient_id'], 'ingredient_name' => $lot['name'], 'lot_id' => $id,
        'quantity_change' => -$qty, 'unit' => $lot['unit'],
        'note' => "Discarded the {$lot['storage_location']} stack, " . ($lot['expiry_date'] ? 'expiry ' . fmt_day($lot['expiry_date']) : 'no expiry date'),
    ]);
    $pdo->commit();
    respond(['message' => 'Discarded ' . fmt_qty($qty) . " {$lot['unit']} of {$lot['name']}."]);
}

if (method() !== 'PUT') {
    fail('Method not allowed.', 405);
}

$in      = new Input(body());
$qty     = $in->number('quantity', 'quantity', true, 0);
$storage = $in->oneOf('storage_location', 'storage place', STORAGE_LOCATIONS);
$expiry  = $in->date('expiry_date', 'expiry date', false);
$notes   = $in->text('notes', 'notes', 255, false);
$in->check();

$pdo->beginTransaction();
$lot = find_lot($id, true);
$pdo->prepare('UPDATE stock_lots SET storage_location = ?, expiry_date = ?, notes = ? WHERE id = ?')
    ->execute([$storage, $expiry, $notes, $id]);

$diff = round($qty - (float) $lot['quantity'], 2);
if ($diff != 0) {
    set_lot_quantity($id, $qty);
    add_record('adjustment', $me['id'], [
        'ingredient_id' => (int) $lot['ingredient_id'], 'ingredient_name' => $lot['name'], 'lot_id' => $id,
        'quantity_change' => $diff, 'unit' => $lot['unit'],
        'note' => 'Stack count corrected from ' . fmt_qty((float) $lot['quantity']) . ' to ' . fmt_qty($qty),
    ]);
}
$changes = [];
if ($lot['storage_location'] !== $storage) $changes[] = "moved from {$lot['storage_location']} to {$storage}";
if ((string) $lot['expiry_date'] !== (string) $expiry) $changes[] = 'expiry changed to ' . fmt_day($expiry);
if ((string) $lot['notes'] !== (string) $notes) $changes[] = 'notes updated';
if ($changes) {
    add_record('lot_updated', $me['id'], [
        'ingredient_id' => (int) $lot['ingredient_id'], 'ingredient_name' => $lot['name'], 'lot_id' => $id,
        'unit' => $lot['unit'], 'note' => ucfirst(implode(', ', $changes)),
    ]);
}
$pdo->commit();
respond(['message' => "{$lot['name']} stack saved."]);
