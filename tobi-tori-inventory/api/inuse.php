<?php
/**
 * In-use stock: opened or partly used ingredients that are still good to use
 *
 *   GET  inuse.php                        open items + the 15 most recently finished
 *   PUT  inuse.php?id=4                   { quantity_left, storage_location, good_until, notes }
 *                                         Less left than before = the difference is logged as used.
 *   POST inuse.php?id=4&action=used-up    finished: what's left is logged as used
 *   POST inuse.php?id=4&action=discard    thrown out: what's left is logged as waste
 *   POST inuse.php?id=4&action=return     put what's left back into storage (onto its stack)
 *
 *   Items are opened from the Log stock dialog (type "opened").
 */
require __DIR__ . '/bootstrap.php';

$me  = require_user();
$pdo = db();

if (method() === 'GET') {
    $today  = new DateTimeImmutable('today');
    $daysTo = fn (?string $d) => $d ? (int) $today->diff(new DateTimeImmutable($d))->format('%r%a') : null;
    $shape  = fn (array $r) => [
        'id' => (int) $r['id'], 'ingredient_id' => (int) $r['ingredient_id'], 'ingredient' => $r['name'],
        'category' => $r['category'], 'unit' => $r['unit'], 'lot_id' => $r['lot_id'] ? (int) $r['lot_id'] : null,
        'quantity_opened' => (float) $r['quantity_opened'], 'quantity_left' => (float) $r['quantity_left'],
        'storage_location' => $r['storage_location'], 'good_until' => $r['good_until'], 'days_left' => $daysTo($r['good_until']),
        'notes' => $r['notes'], 'status' => $r['status'], 'opened_at' => $r['opened_at'], 'opened_by' => $r['opened_by_name'],
        'closed_at' => $r['closed_at'], 'closed_by' => $r['closed_by_name'],
    ];
    $base = 'SELECT u.*, i.name, i.unit, c.name AS category, o.full_name AS opened_by_name, cl.full_name AS closed_by_name
               FROM in_use_items u
               JOIN ingredients i ON i.id = u.ingredient_id
               JOIN categories c ON c.id = i.category_id
               LEFT JOIN users o ON o.id = u.opened_by
               LEFT JOIN users cl ON cl.id = u.closed_by';
    $open   = $pdo->query("{$base} WHERE u.status = 'in_use' ORDER BY u.good_until IS NULL, u.good_until, u.opened_at")->fetchAll();
    $closed = $pdo->query("{$base} WHERE u.status <> 'in_use' ORDER BY u.closed_at DESC, u.id DESC LIMIT 15")->fetchAll();
    respond(['items' => array_map($shape, $open), 'recent' => array_map($shape, $closed), 'storage_locations' => STORAGE_LOCATIONS]);
}

require_csrf();
$id     = query_int('id') ?? fail('Missing item id.', 400);
$action = $_GET['action'] ?? '';

$pdo->beginTransaction();
$item = find_in_use($id, true);
$base = ['ingredient_id' => (int) $item['ingredient_id'], 'ingredient_name' => $item['name'], 'in_use_id' => $id, 'unit' => $item['unit']];
$left = (float) $item['quantity_left'];

if (method() === 'POST') {
    if ($item['status'] !== 'in_use') {
        fail('This item is already finished.', 409);
    }
    switch ($action) {
        case 'used-up':
            set_in_use_left($item, 0, $me['id'], 'used_up');
            if ($left > 0) {
                add_record('usage', $me['id'], $base + ['quantity_change' => -$left, 'note' => 'Opened item used up']);
            }
            $msg = "{$item['name']} marked as used up.";
            break;

        case 'discard':
            set_in_use_left($item, 0, $me['id'], 'discarded');
            if ($left > 0) {
                add_record('waste', $me['id'], $base + ['quantity_change' => -$left, 'note' => 'Opened item discarded']);
            }
            $msg = 'Discarded ' . fmt_qty($left) . " {$item['unit']} of {$item['name']}.";
            break;

        case 'return':
            if ($left <= 0) {
                fail('Nothing is left to put back.', 409);
            }
            $lotId = null;
            if ($item['lot_id']) {
                $lot = find_lot((int) $item['lot_id'], true);
                if ($lot['status'] !== 'discarded') {
                    set_lot_quantity((int) $lot['id'], (float) $lot['quantity'] + $left);
                    $lotId = (int) $lot['id'];
                }
            }
            if (!$lotId) {
                [$lotId] = stack_lot((int) $item['ingredient_id'], $left, $item['storage_location'], $item['good_until'], 'Returned from in-use stock', $me['id']);
            }
            set_in_use_left($item, 0, $me['id'], 'returned');
            add_record('returned', $me['id'], $base + ['lot_id' => $lotId, 'quantity_change' => $left, 'note' => 'Put back into storage']);
            $msg = 'Put ' . fmt_qty($left) . " {$item['unit']} of {$item['name']} back into storage.";
            break;

        default:
            fail('Unknown action.', 404);
    }
    $pdo->commit();
    respond(['message' => $msg]);
}

if (method() !== 'PUT') {
    fail('Method not allowed.', 405);
}

$in      = new Input(body());
$newLeft = $in->number('quantity_left', 'amount left', true, 0);
$storage = $in->oneOf('storage_location', 'storage place', STORAGE_LOCATIONS);
$good    = $in->date('good_until', 'good-until date', false);
$notes   = $in->text('notes', 'notes', 255, false);
if ($newLeft !== null && $newLeft > $left) {
    $in->error('quantity_left', 'Only ' . fmt_qty($left) . " {$item['unit']} was left. To add more, open more stock.");
}
$in->check();

$pdo->prepare('UPDATE in_use_items SET storage_location = ?, good_until = ?, notes = ? WHERE id = ?')
    ->execute([$storage, $good, $notes, $id]);
$used = round($left - $newLeft, 2);
if ($used > 0) {
    set_in_use_left($item, $newLeft, $me['id'], 'used_up');
    add_record('usage', $me['id'], $base + ['quantity_change' => -$used, 'note' => $newLeft > 0 ? 'Updated what is left of the opened item' : 'Opened item used up']);
}
$changes = [];
if ($item['storage_location'] !== $storage) $changes[] = "moved to {$storage}";
if ((string) $item['good_until'] !== (string) $good) $changes[] = 'good until ' . ($good ? fmt_day($good) : 'not set');
if ((string) $item['notes'] !== (string) $notes) $changes[] = 'notes updated';
if ($changes) {
    add_record('in_use_updated', $me['id'], $base + ['note' => ucfirst(implode(', ', $changes))]);
}
$pdo->commit();
respond(['message' => $used > 0
    ? 'Logged ' . fmt_qty($used) . " {$item['unit']} used. " . ($newLeft > 0 ? fmt_qty($newLeft) . " {$item['unit']} left." : 'Item used up.')
    : "{$item['name']} saved."]);
