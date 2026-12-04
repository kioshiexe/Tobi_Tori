<?php
/**
 * Overview dashboard
 *
 *   GET overview.php   headline counts, items to restock, what expires soon,
 *                      opened items, stock health per category, the latest activity and
 *                      the usage forecast (what will run low within the plan days).
 *                      Admins also get the password reset requests waiting for them.
 */
require __DIR__ . '/bootstrap.php';

$me  = require_user();
$pdo  = db();
$soon = (int) cfg('expiring_soon_days', 7);

$statusCounts = ['ok' => 0, 'low' => 0, 'out' => 0, 'over' => 0];
foreach ($pdo->query('SELECT stock_status, COUNT(*) AS n FROM v_ingredient_stock GROUP BY stock_status') as $r) {
    $statusCounts[$r['stock_status']] = (int) $r['n'];
}
$tracked    = array_sum($statusCounts);
$categories = (int) $pdo->query('SELECT COUNT(DISTINCT category_id) FROM ingredients')->fetchColumn();

$st = $pdo->prepare('SELECT SUM(days_left < 0) AS expired, SUM(days_left = 0) AS today, SUM(days_left = 1) AS tomorrow,
                              SUM(days_left BETWEEN 0 AND 3) AS urgent, SUM(days_left BETWEEN 0 AND ?) AS soon
                       FROM v_expiry_calendar');
$st->execute([$soon]);
$exp = $st->fetch();

$inUseCount = (int) $pdo->query("SELECT COUNT(*) FROM in_use_items WHERE status = 'in_use'")->fetchColumn();
$recordsThisMonth = (int) $pdo->query(
    "SELECT COUNT(*) FROM inventory_records WHERE created_at >= DATE_FORMAT(CURDATE(), '%Y-%m-01')"
)->fetchColumn();

// ---- usage forecast for every ingredient
$stockRows = $pdo->query('SELECT * FROM v_ingredient_stock')->fetchAll();
$fc = forecasts($stockRows);
$soonList = [];
$fcCount = ['ok' => 0, 'learning' => 0, 'idle' => 0];
foreach ($stockRows as $r) {
    $f = $fc[(int) $r['id']];
    $fcCount[$f['state']]++;
    if ($f['low_soon']) {
        $soonList[] = [
            'id' => (int) $r['id'], 'name' => $r['name'], 'unit' => $r['unit'], 'category' => $r['category_name'],
            'on_hand' => (float) $r['quantity_on_hand'], 'reorder_point' => (float) $r['reorder_point'],
            'status' => $r['stock_status'], 'forecast' => $f,
        ];
    }
}
usort($soonList, fn ($a, $b) => $a['forecast']['low_in'] <=> $b['forecast']['low_in'] ?: strcmp($a['name'], $b['name']));

$restock = array_map(fn ($r) => [
    'id' => (int) $r['id'], 'name' => $r['name'], 'unit' => $r['unit'], 'category' => $r['category_name'],
    'on_hand' => (float) $r['quantity_on_hand'], 'reorder_point' => (float) $r['reorder_point'],
    'target_stock' => (float) $r['target_stock'], 'status' => $r['stock_status'],
    'forecast' => $fc[(int) $r['id']],
], $pdo->query(
    "SELECT * FROM v_ingredient_stock WHERE stock_status IN ('low','out')
      ORDER BY quantity_on_hand / NULLIF(reorder_point, 0), name LIMIT 8"
)->fetchAll());

$st = $pdo->prepare('SELECT * FROM v_expiry_calendar WHERE days_left <= ? ORDER BY due_date, ingredient_name LIMIT 8');
$st->execute([$soon]);
$expiring = array_map(fn ($r) => [
    'kind' => $r['kind'], 'id' => (int) $r['id'], 'ingredient_id' => (int) $r['ingredient_id'], 'ingredient' => $r['ingredient_name'],
    'category' => $r['category_name'], 'quantity' => (float) $r['quantity'], 'unit' => $r['unit'], 'expiry_date' => $r['due_date'],
    'days_left' => (int) $r['days_left'], 'storage_location' => $r['storage_location'],
], $st->fetchAll());

$byCategory = array_map(fn ($r) => [
    'category' => $r['category_name'], 'ok' => (int) $r['ok'], 'low' => (int) $r['low'], 'over' => (int) $r['over'], 'total' => (int) $r['total'],
], $pdo->query(
    "SELECT category_name, category_order,
            SUM(stock_status = 'ok')           AS ok,
            SUM(stock_status IN ('low','out')) AS low,
            SUM(stock_status = 'over')         AS `over`,
            COUNT(*)                           AS total
       FROM v_ingredient_stock
      GROUP BY category_id, category_name, category_order
      ORDER BY category_order, category_name"
)->fetchAll());

$byStorage = [];
foreach (STORAGE_LOCATIONS as $loc) {
    $byStorage[$loc] = ['location' => $loc, 'ingredients' => 0, 'stacks' => 0, 'opened' => 0];
}
foreach ($pdo->query("SELECT storage_location, COUNT(DISTINCT ingredient_id) AS ing, COUNT(*) AS n FROM stock_lots WHERE status = 'active' GROUP BY storage_location") as $r) {
    $byStorage[$r['storage_location']]['stacks'] = (int) $r['n'];
    $byStorage[$r['storage_location']]['ingredients'] = (int) $r['ing'];
}
foreach ($pdo->query("SELECT storage_location, COUNT(*) AS n FROM in_use_items WHERE status = 'in_use' GROUP BY storage_location") as $r) {
    $byStorage[$r['storage_location']]['opened'] = (int) $r['n'];
}

$activity = $pdo->query(
    'SELECT r.record_type AS action, r.ingredient_name, r.quantity_change, r.unit, r.note AS details, r.created_at, u.full_name AS recorded_by
       FROM inventory_records r LEFT JOIN users u ON u.id = r.user_id
      ORDER BY r.created_at DESC, r.id DESC LIMIT 8'
)->fetchAll();
foreach ($activity as &$a) {
    $a['quantity_change'] = $a['quantity_change'] === null ? null : (float) $a['quantity_change'];
}

respond([
    'today'     => date('Y-m-d'),
    'soon_days' => $soon,
    'stats'     => [
        'tracked'            => $tracked,
        'categories'         => $categories,
        'low'                => $statusCounts['low'] + $statusCounts['out'],
        'out'                => $statusCounts['out'],
        'over'               => $statusCounts['over'],
        'in_range'           => $statusCounts['ok'],
        'expired'            => (int) ($exp['expired'] ?? 0),
        'expiring_today'     => (int) ($exp['today'] ?? 0),
        'expiring_tomorrow'  => (int) ($exp['tomorrow'] ?? 0),
        'urgent'             => (int) ($exp['urgent'] ?? 0),
        'expiring_soon'      => (int) ($exp['soon'] ?? 0),
        'in_use'             => $inUseCount,
        'records_this_month' => $recordsThisMonth,
        'low_soon'           => count($soonList),
    ],
    'restock'     => $restock,
    'expiring'    => $expiring,
    'by_category' => $byCategory,
    'by_storage'  => array_values($byStorage),
    'activity'    => $activity,
    'forecast'    => [
        'history_days' => forecast_history_days(),
        'plan_days'    => forecast_plan_days(),
        'forecast'     => $fcCount['ok'],          // ingredients with enough history to predict
        'learning'     => $fcCount['learning'],
        'idle'         => $fcCount['idle'],
        'soon_count'   => count($soonList),
        'soon'         => array_slice($soonList, 0, 6),
    ],
    'reset_requests' => $me['role'] === 'admin' ? waiting_resets($me['id']) : [],
]);

/** Password reset requests waiting for an admin (shown as a badge on Team and a notice). */
function waiting_resets(int $myId): array
{
    try {
        $rows = db()->query(
            "SELECT r.id, u.full_name AS name FROM password_resets r JOIN users u ON u.id = r.user_id
              WHERE r.status = 'pending' AND u.is_active = 1 AND r.user_id <> {$myId} AND r.created_at > NOW() - INTERVAL " . RESET_REQUEST_HOURS . " HOUR
              ORDER BY r.id"
        )->fetchAll();
    } catch (PDOException $e) {
        return [];                      // before the 2.12 tables exist
    }
    return array_map(fn ($r) => ['id' => (int) $r['id'], 'name' => $r['name']], $rows);
}
