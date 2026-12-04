<?php
/**
 * Ingredient categories
 *
 *   GET    categories.php           list with ingredient counts and colors (any signed-in user)
 *   POST   categories.php           add    { name, color? }            (admins; color "#rrggbb", or the next free one)
 *   PUT    categories.php?id=2      edit   { name, color? }            (admins)
 *   DELETE categories.php?id=2      remove an empty category           (admins)
 */
require __DIR__ . '/bootstrap.php';

$me  = require_user();
$pdo = db();
ensure_category_colors();

if (method() === 'GET') {
    $rows = $pdo->query(
        'SELECT c.id, c.name, c.sort_order, c.color, COUNT(i.id) AS ingredients
           FROM categories c LEFT JOIN ingredients i ON i.category_id = c.id
          GROUP BY c.id, c.name, c.sort_order, c.color
          ORDER BY c.sort_order, c.name'
    )->fetchAll();
    foreach ($rows as &$r) {
        $r['id']          = (int) $r['id'];
        $r['ingredients'] = (int) $r['ingredients'];
    }
    respond(['categories' => $rows]);
}

require_csrf();
if ($me['role'] !== 'admin') {
    fail('Only admins can change categories.', 403);
}

$id = query_int('id');

if (method() === 'DELETE') {
    $id ?? fail('Missing category id.', 400);
    $st = $pdo->prepare('SELECT c.name, COUNT(i.id) AS n FROM categories c LEFT JOIN ingredients i ON i.category_id = c.id WHERE c.id = ? GROUP BY c.id, c.name');
    $st->execute([$id]);
    $cat = $st->fetch() ?: fail('That category no longer exists.', 404);
    if ((int) $cat['n'] > 0) {
        fail("Move or remove the {$cat['n']} ingredient(s) in {$cat['name']} first.", 409);
    }
    $pdo->prepare('DELETE FROM categories WHERE id = ?')->execute([$id]);
    respond(['message' => "{$cat['name']} removed."]);
}

$in     = new Input(body());
$name   = $in->text('name', 'category name', 60);
$color  = category_color($in);
if ($name !== null) {
    $st = $pdo->prepare('SELECT 1 FROM categories WHERE name = ? AND id <> ?');
    $st->execute([$name, $id ?? 0]);
    if ($st->fetchColumn()) {
        $in->error('name', 'This category already exists.');
    }
}
$in->check();

if (method() === 'POST') {
    $order = (int) $pdo->query('SELECT COALESCE(MAX(sort_order), 0) + 10 FROM categories')->fetchColumn();
    $pdo->prepare('INSERT INTO categories (name, sort_order, color) VALUES (?, ?, ?)')->execute([$name, $order, $color ?? next_category_color()]);
    respond(['message' => "{$name} added.", 'id' => (int) $pdo->lastInsertId()], 201);
}
if (method() === 'PUT') {
    $id ?? fail('Missing category id.', 400);
    $pdo->prepare('UPDATE categories SET name = ?, color = COALESCE(?, color) WHERE id = ?')->execute([$name, $color, $id]);
    respond(['message' => "{$name} saved."]);
}
fail('Method not allowed.', 405);
