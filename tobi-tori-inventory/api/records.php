<?php
/**
 * Edit or delete history records (admins only)
 *
 *   PUT    records.php?id=12   { amount?, note, created_at }
 *          amount is only for stock records (restock, usage, waste, adjustment):
 *          a positive number for restock/usage/waste, a signed number for adjustment.
 *          The difference is applied to the same stack or opened item the record changed.
 *   DELETE records.php?id=12             delete the record and undo its stock change, so the
 *                                        stack or opened item gets its amount back (or loses it)
 *   DELETE records.php?id=12&stock=keep  delete the record only; stock stays as it is
 *
 *   A record whose stack or opened item no longer exists (for example, the ingredient
 *   was removed) is simply deleted: there is nothing left to correct.
 *   "Opened" and "Returned" records move stock between storage and in-use stock.
 *   Deleting them removes the line only; undo the move itself from the In-use stock page.
 */
require __DIR__ . '/bootstrap.php';

$me  = require_admin();
$pdo = db();
require_csrf();
$id = query_int('id') ?? fail('Missing record id.', 400);

$pdo->beginTransaction();
$st = $pdo->prepare('SELECT * FROM inventory_records WHERE id = ? FOR UPDATE');
$st->execute([$id]);
$rec = $st->fetch() ?: fail('That record no longer exists. Refresh the page.', 404);

$isStock    = in_array($rec['record_type'], STOCK_RECORD_TYPES, true);
$isTransfer = in_array($rec['record_type'], ['opened', 'returned'], true);
$oldChange  = $rec['quantity_change'] === null ? null : (float) $rec['quantity_change'];

if (method() === 'DELETE') {
    $keepStock = ($_GET['stock'] ?? '') === 'keep';
    $hasSource = $rec['lot_id'] || $rec['in_use_id'];
    $corrected = false;
    if ($isStock && $oldChange && $hasSource && !$keepStock) {
        apply_to_source($rec, -$oldChange, $me['id'], 'delete');
        $corrected = true;
    }
    $pdo->prepare('DELETE FROM inventory_records WHERE id = ?')->execute([$id]);
    $pdo->commit();
    respond(['message' => $corrected ? 'Record deleted and the stock corrected.' : 'Record deleted. Stock was not changed.']);
}

if (method() !== 'PUT') {
    fail('Method not allowed.', 405);
}

$in   = new Input(body());
$note = $in->text('note', 'note', 255, false);
$when = trim((string) $in->raw('created_at'));
$whenDt = DateTime::createFromFormat('Y-m-d\TH:i', $when) ?: DateTime::createFromFormat('Y-m-d H:i:s', $when) ?: DateTime::createFromFormat('Y-m-d H:i', $when);
if (!$whenDt) {
    $in->error('created_at', 'Pick a valid date and time.');
} elseif ($whenDt > new DateTime('+5 minutes')) {
    $in->error('created_at', 'The date can’t be in the future.');
}

$newChange = $oldChange;
if ($isStock && $in->has('amount') && $in->raw('amount') !== '' && $in->raw('amount') !== null) {
    if ($rec['record_type'] === 'adjustment') {
        $amount = $in->number('amount', 'change', true, -1000000);
        if ($amount !== null && $amount == 0) $in->error('amount', 'Enter a change other than zero, or delete the record.');
        $newChange = $amount;
    } else {
        $amount = $in->number('amount', 'amount', true, 0);
        if ($amount !== null && $amount <= 0) $in->error('amount', 'Enter an amount above zero, or delete the record.');
        $newChange = $amount === null ? null : ($rec['record_type'] === 'restock' ? $amount : -$amount);
    }
}
$in->check();

if ($isStock && $newChange !== null && $oldChange !== null && round($newChange - $oldChange, 2) != 0) {
    apply_to_source($rec, round($newChange - $oldChange, 2), $me['id']);
}

$pdo->prepare('UPDATE inventory_records SET quantity_change = ?, note = ?, created_at = ?, edited_by = ?, edited_at = NOW() WHERE id = ?')
    ->execute([$newChange, $note, $whenDt->format('Y-m-d H:i:s'), $me['id'], $id]);
$pdo->commit();
respond(['message' => 'Record saved.' . ($newChange !== $oldChange && $isStock ? ' Stock updated to match.' : '')]);

// ================================================================= helpers

/**
 * Apply a signed change to the stack or opened item a record affected.
 * Fails (and changes nothing) if that would make the amount negative.
 */
function apply_to_source(array $rec, float $delta, int $userId, string $context = 'edit'): void
{
    $unit = $rec['unit'] ?: '';
    $deleteHint = ' Untick "Also undo its stock change" to delete just the record.';
    if ($rec['in_use_id']) {
        $item = find_in_use((int) $rec['in_use_id'], true);
        $new  = round((float) $item['quantity_left'] + $delta, 2);
        if ($new < 0) {
            fail($context === 'delete'
                ? 'Undoing this record would leave the opened item below zero (only ' . fmt_qty((float) $item['quantity_left']) . " {$unit} is left)." . $deleteHint
                : 'That would leave the opened item below zero.', 422, ['amount' =>
                'Only ' . fmt_qty((float) $item['quantity_left']) . " {$unit} is left in that opened item, so this change doesn't fit."]);
        }
        set_in_use_left($item, $new, $userId);
        return;
    }
    if ($rec['lot_id']) {
        $lot = find_lot((int) $rec['lot_id'], true);
        $new = round((float) $lot['quantity'] + $delta, 2);
        if ($new < 0) {
            fail($context === 'delete'
                ? 'Undoing this record would leave the stack below zero (only ' . fmt_qty((float) $lot['quantity']) . " {$unit} is left, the rest was already used)." . $deleteHint
                : 'That would leave the stack below zero.', 422, ['amount' =>
                'Only ' . fmt_qty((float) $lot['quantity']) . " {$unit} is left in that stack, so this change doesn't fit."]);
        }
        set_lot_quantity((int) $lot['id'], $new);
        return;
    }
    fail('The stock this record changed has been removed, so its amount can’t be changed. You can still edit the note and date, or delete it.', 409,
        ['amount' => 'This stock no longer exists.']);
}
