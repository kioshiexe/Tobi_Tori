<?php
/**
 * Reports & records
 *
 *   GET reports.php?view=summary&days=30          KPIs, inventory by category, daily activity, top consumption
 *   GET reports.php?view=history&type=&q=&from=&to=&page=1&per_page=25   history (paged, 25 per page by default)
 *   GET reports.php?view=export-history&...       same filters, downloads a CSV file
 *   GET reports.php?view=export-inventory         every stack and opened item as CSV
 */
require __DIR__ . '/bootstrap.php';

require_user();
$pdo  = db();
$view = $_GET['view'] ?? 'summary';

// Activity filter groups used by the history table.
const HISTORY_TYPES = [
    'stock'       => ['usage', 'waste', 'restock', 'adjustment'],
    'usage'       => ['usage', 'waste'],
    'restock'     => ['restock', 'adjustment'],
    'in_use'      => ['opened', 'returned', 'in_use_updated'],
    'ingredients' => ['ingredient_added', 'ingredient_updated', 'ingredient_removed', 'lot_updated'],
    'accounts'    => ['user_created', 'user_updated', 'user_removed', 'password_reset'],
];

const ACTION_LABELS = [
    'usage' => 'Used', 'waste' => 'Wasted', 'restock' => 'Restocked', 'adjustment' => 'Count corrected',
    'opened' => 'Opened', 'returned' => 'Returned to storage', 'in_use_updated' => 'Opened item edited',
    'ingredient_added' => 'Ingredient added', 'ingredient_updated' => 'Ingredient edited', 'ingredient_removed' => 'Ingredient removed',
    'lot_updated' => 'Stack edited', 'user_created' => 'Account created', 'user_updated' => 'Account edited',
    'user_removed' => 'Account removed', 'password_reset' => 'Password reset',
];

switch ($view) {

    // Everyone who can appear in "Recorded by", for the history filter.
    case 'people':
        $rows = $pdo->query('SELECT id, full_name FROM users ORDER BY full_name')->fetchAll();
        respond(['people' => array_map(fn ($u) => ['id' => (int) $u['id'], 'full_name' => $u['full_name']], $rows)]);

    case 'summary':
        $days = max(7, min(90, query_int('days') ?? 30));

        $kpi = $pdo->query(
            "SELECT COUNT(*) AS tracked,
                    COUNT(DISTINCT category_id)            AS categories,
                    SUM(stock_status IN ('low','out'))     AS below_reorder,
                    SUM(stock_status = 'out')              AS out_of_stock,
                    SUM(stock_status = 'over')             AS above_target,
                    SUM(stock_status = 'ok')               AS in_range
               FROM v_ingredient_stock"
        )->fetch();
        $kpi = array_map('intval', $kpi);

        $byCategory = array_map(fn ($r) => array_map(fn ($v) => is_numeric($v) ? (int) $v : $v, $r), $pdo->query(
            "SELECT category_name AS category,
                    COUNT(*)                            AS tracked,
                    SUM(stock_status = 'ok')            AS available,
                    SUM(stock_status IN ('low','out'))  AS low,
                    SUM(stock_status = 'out')           AS out_of_stock,
                    SUM(stock_status = 'over')          AS overstock,
                    SUM(next_expiry IS NOT NULL AND next_expiry <= CURDATE() + INTERVAL 7 DAY) AS expiring
               FROM v_ingredient_stock
              GROUP BY category_id, category_name, category_order
              ORDER BY category_order, category_name"
        )->fetchAll());

        // One row per day, counting entries by type.
        $st = $pdo->prepare(
            "SELECT DATE(created_at) AS day,
                    SUM(record_type = 'usage')   AS used,
                    SUM(record_type = 'restock') AS restocked,
                    SUM(record_type = 'waste')   AS wasted
               FROM inventory_records
              WHERE created_at >= CURDATE() - INTERVAL ? DAY
              GROUP BY DATE(created_at)"
        );
        $st->execute([$days - 1]);
        $found = [];
        foreach ($st->fetchAll() as $r) {
            $found[$r['day']] = $r;
        }
        $daily = [];
        for ($i = $days - 1; $i >= 0; $i--) {
            $d       = date('Y-m-d', strtotime("-{$i} day"));
            $daily[] = [
                'day'       => $d,
                'used'      => (int) ($found[$d]['used'] ?? 0),
                'restocked' => (int) ($found[$d]['restocked'] ?? 0),
                'wasted'    => (int) ($found[$d]['wasted'] ?? 0),
            ];
        }

        $st = $pdo->prepare(
            "SELECT v.id, v.name, v.unit, v.quantity_on_hand,
                    -SUM(CASE WHEN m.record_type = 'usage' THEN m.quantity_change ELSE 0 END)   AS used,
                    -SUM(CASE WHEN m.record_type = 'waste' THEN m.quantity_change ELSE 0 END)   AS wasted,
                     SUM(CASE WHEN m.record_type = 'restock' THEN m.quantity_change ELSE 0 END) AS restocked,
                     COUNT(*) AS entries
               FROM inventory_records m JOIN v_ingredient_stock v ON v.id = m.ingredient_id
              WHERE m.created_at >= CURDATE() - INTERVAL ? DAY
                AND m.record_type IN ('usage','waste','restock')
              GROUP BY v.id, v.name, v.unit, v.quantity_on_hand
             HAVING used > 0 OR wasted > 0
              ORDER BY entries DESC, used DESC
              LIMIT 10"
        );
        $st->execute([$days - 1]);
        $top = array_map(fn ($r) => [
            'id' => (int) $r['id'], 'name' => $r['name'], 'unit' => $r['unit'],
            'used' => (float) $r['used'], 'wasted' => (float) $r['wasted'], 'restocked' => (float) $r['restocked'],
            'entries' => (int) $r['entries'], 'on_hand' => (float) $r['quantity_on_hand'],
        ], $st->fetchAll());

        $monthRecords = (int) $pdo->query(
            "SELECT COUNT(*) FROM inventory_records WHERE created_at >= DATE_FORMAT(CURDATE(), '%Y-%m-01')"
        )->fetchColumn();

        respond([
            'days' => $days, 'kpi' => $kpi, 'by_category' => $byCategory, 'daily' => $daily,
            'top_consumption' => $top, 'records_this_month' => $monthRecords, 'generated_at' => date('c'),
        ]);

    case 'history':
        [$where, $params] = history_filters();
        $page    = max(1, query_int('page') ?? 1);
        $perPage = max(5, min(200, query_int('per_page') ?? 25));

        $st = $pdo->prepare("SELECT COUNT(*) FROM inventory_records l LEFT JOIN users u ON u.id = l.user_id {$where}");
        $st->execute($params);
        $total = (int) $st->fetchColumn();

        $offset = ($page - 1) * $perPage;
        $st = $pdo->prepare(
            "SELECT l.id, l.record_type AS action, l.ingredient_id, l.ingredient_name, l.quantity_change, l.unit,
                    l.note AS details, l.created_at, l.lot_id, l.in_use_id, l.edited_at,
                    u.full_name AS recorded_by, u.username, e.full_name AS edited_by
               FROM inventory_records l
               LEFT JOIN users u ON u.id = l.user_id
               LEFT JOIN users e ON e.id = l.edited_by
               {$where}
              ORDER BY l.created_at DESC, l.id DESC
              LIMIT {$perPage} OFFSET {$offset}"
        );
        $st->execute($params);
        $rows = $st->fetchAll();
        foreach ($rows as &$r) {
            $r['id']              = (int) $r['id'];
            $r['quantity_change'] = $r['quantity_change'] === null ? null : (float) $r['quantity_change'];
            $r['label']           = ACTION_LABELS[$r['action']] ?? ucfirst(str_replace('_', ' ', $r['action']));
            $r['is_stock']        = in_array($r['action'], STOCK_RECORD_TYPES, true);
            $r['is_transfer']     = in_array($r['action'], ['opened', 'returned'], true);
            $r['amount_editable'] = $r['is_stock'] && ($r['lot_id'] || $r['in_use_id']);
            unset($r['lot_id'], $r['in_use_id']);
        }
        respond([
            'records' => $rows, 'total' => $total, 'page' => $page, 'per_page' => $perPage,
            'pages' => max(1, (int) ceil($total / $perPage)),
        ]);

    case 'export-history':
        [$where, $params] = history_filters();
        $st = $pdo->prepare(
            "SELECT l.created_at, l.record_type AS action, l.ingredient_name, l.quantity_change, l.unit, l.note AS details, u.full_name AS recorded_by
               FROM inventory_records l LEFT JOIN users u ON u.id = l.user_id
               {$where} ORDER BY l.created_at DESC, l.id DESC"
        );
        $st->execute($params);
        send_csv('usage-history-' . date('Y-m-d') . '.csv',
            ['Date & time', 'Activity', 'Ingredient', 'Quantity change', 'Unit', 'Details', 'Recorded by'],
            array_map(fn ($r) => [
                $r['created_at'], ACTION_LABELS[$r['action']] ?? $r['action'], $r['ingredient_name'],
                $r['quantity_change'] === null ? '' : fmt_qty((float) $r['quantity_change']),
                $r['unit'], $r['details'], $r['recorded_by'] ?? 'Removed user',
            ], $st->fetchAll()));

    case 'export-inventory':
        $rows = $pdo->query(
            "SELECT v.category_name, v.name, v.unit, v.stock_status, v.reorder_point, v.target_stock, v.quantity_on_hand,
                    'Stack' AS kind, l.quantity, l.storage_location, l.expiry_date AS due
               FROM v_ingredient_stock v JOIN stock_lots l ON l.ingredient_id = v.id AND l.status = 'active'
             UNION ALL
             SELECT v.category_name, v.name, v.unit, v.stock_status, v.reorder_point, v.target_stock, v.quantity_on_hand,
                    'Opened', u.quantity_left, u.storage_location, u.good_until
               FROM v_ingredient_stock v JOIN in_use_items u ON u.ingredient_id = v.id AND u.status = 'in_use'
             ORDER BY category_name, name, kind DESC, due"
        )->fetchAll();
        $labels = ['ok' => 'In range', 'low' => 'Low stock', 'out' => 'Out of stock', 'over' => 'Overstock'];
        send_csv('inventory-' . date('Y-m-d') . '.csv',
            ['Category', 'Ingredient', 'Stack or opened', 'Quantity', 'Unit', 'Storage', 'Expires / good until',
             'Ingredient total', 'Reorder point', 'Target stock', 'Status'],
            array_map(fn ($r) => [
                $r['category_name'], $r['name'], $r['kind'], fmt_qty((float) $r['quantity']), $r['unit'], $r['storage_location'],
                $r['due'], fmt_qty((float) $r['quantity_on_hand']), fmt_qty((float) $r['reorder_point']),
                fmt_qty((float) $r['target_stock']), $labels[$r['stock_status']] ?? $r['stock_status'],
            ], $rows));

    default:
        fail('Unknown report.', 404);
}

// ================================================================= helpers

function history_filters(): array
{
    $where  = [];
    $params = [];

    $type = $_GET['type'] ?? '';
    if (isset(HISTORY_TYPES[$type])) {
        $list    = HISTORY_TYPES[$type];
        $where[] = 'l.record_type IN (' . implode(',', array_fill(0, count($list), '?')) . ')';
        array_push($params, ...$list);
    }
    $q = trim((string) ($_GET['q'] ?? ''));
    if ($q !== '') {
        $where[]  = '(l.ingredient_name LIKE ? OR l.note LIKE ? OR u.full_name LIKE ?)';
        $like     = '%' . addcslashes($q, '%_\\') . '%';
        array_push($params, $like, $like, $like);
    }
    $in = new Input($_GET);
    if ($from = $in->date('from', 'start date', false)) {
        $where[]  = 'l.created_at >= ?';
        $params[] = $from . ' 00:00:00';
    }
    if ($to = $in->date('to', 'end date', false)) {
        $where[]  = 'l.created_at <= ?';
        $params[] = $to . ' 23:59:59';
    }
    if ($day = $in->date('date', 'date', false)) {          // one day, matches the Date & time column
        $where[]  = 'l.created_at BETWEEN ? AND ?';
        array_push($params, $day . ' 00:00:00', $day . ' 23:59:59');
    }
    if (!empty($_GET['user_id']) && ctype_digit((string) $_GET['user_id'])) {   // Recorded by
        $where[]  = 'l.user_id = ?';
        $params[] = (int) $_GET['user_id'];
    }
    if (!empty($_GET['ingredient_id']) && ctype_digit((string) $_GET['ingredient_id'])) {
        $where[]  = 'l.ingredient_id = ?';
        $params[] = (int) $_GET['ingredient_id'];
    }
    $in->check();
    return [$where ? 'WHERE ' . implode(' AND ', $where) : '', $params];
}

function send_csv(string $filename, array $header, array $rows): void
{
    header('Content-Type: text/csv; charset=utf-8');
    header('Content-Disposition: attachment; filename="' . $filename . '"');
    $out = fopen('php://output', 'w');
    fwrite($out, "\xEF\xBB\xBF"); // BOM so Excel reads UTF-8 correctly
    fputcsv($out, $header, ',', '"', '\\');
    foreach ($rows as $row) {
        // Neutralise spreadsheet formulas in user-entered text.
        fputcsv($out, array_map(fn ($v) => is_string($v) && preg_match('/^[=+\-@]/', $v) && !is_numeric($v) ? "'" . $v : $v, $row), ',', '"', '\\');
    }
    fclose($out);
    exit;
}
