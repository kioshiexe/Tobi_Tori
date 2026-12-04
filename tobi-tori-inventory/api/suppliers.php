<?php
/**
 * Suppliers and restock emails (Notify supplier page)
 *
 *   GET    suppliers.php                 suppliers, recent requests, whether email sending is set up
 *   POST   suppliers.php                 add a supplier   { name, contact_person, email, phone, notes }
 *   PUT    suppliers.php?id=3            edit a supplier
 *   DELETE suppliers.php?id=3            remove a supplier                                   (admins)
 *   DELETE suppliers.php?request=7       remove a restock request from the history           (admins)
 *   POST   suppliers.php?action=send     send a restock email from the system
 *                                        { to_email, supplier_id?, subject, body, items: [{ingredient_id, quantity}], copy_me }
 *                                        to_email can be any address; supplier_id is optional (a saved supplier)
 *   POST   suppliers.php?action=log      note an email that was opened in Gmail or the email app
 *                                        { ..., method: "gmail" | "email_app" }
 *
 * Any signed-in user can add suppliers and send requests.
 */
require __DIR__ . '/bootstrap.php';
require __DIR__ . '/mailer.php';

$me  = require_user();
$pdo = db();
ensure_supplier_tables($pdo);

$action = $_GET['action'] ?? '';
$id     = query_int('id');

/* ------------------------------------------------------------------ read */
if (method() === 'GET') {
    $suppliers = $pdo->query(
        'SELECT s.id, s.name, s.contact_person, s.email, s.phone, s.notes,
                COUNT(r.id) AS requests, MAX(r.created_at) AS last_request_at
           FROM suppliers s LEFT JOIN supplier_requests r ON r.supplier_id = s.id
          GROUP BY s.id, s.name, s.contact_person, s.email, s.phone, s.notes
          ORDER BY s.name'
    )->fetchAll();
    foreach ($suppliers as &$s) {
        $s['id'] = (int) $s['id'];
        $s['requests'] = (int) $s['requests'];
    }
    unset($s);

    $requests = $pdo->query(
        'SELECT r.id, r.supplier_id, r.supplier_name, r.supplier_email, r.subject, r.body, r.items, r.method, r.created_at,
                u.full_name AS sent_by_name
           FROM supplier_requests r LEFT JOIN users u ON u.id = r.sent_by
          ORDER BY r.created_at DESC, r.id DESC LIMIT 30'
    )->fetchAll();
    foreach ($requests as &$r) {
        $r['id'] = (int) $r['id'];
        $r['supplier_id'] = $r['supplier_id'] === null ? null : (int) $r['supplier_id'];
        $r['items'] = json_decode($r['items'], true) ?: [];
    }
    unset($r);

    $m = mail_settings();
    respond([
        'suppliers'  => $suppliers,
        'requests'   => $requests,
        'mail'       => ['ready' => mail_ready(), 'from' => mail_ready() ? $m['from_email'] : null],
        'restaurant' => array_replace(['name' => 'Tobi Tori Japanese Cuisine', 'branch' => '', 'address' => '', 'phone' => '', 'gmail' => ''],
                                      (array) cfg('restaurant', [])),
        'me'         => ['full_name' => $me['full_name'], 'email' => $me['email']],
    ]);
}

require_csrf();

/* ------------------------------------------------------------------ send / log a restock email */
if (method() === 'POST' && ($action === 'send' || $action === 'log')) {
    $in       = new Input(body());
    $supplier = null;
    $to       = $in->text('to_email', 'email address to send to', 120);
    if ($to !== null && !filter_var($to, FILTER_VALIDATE_EMAIL)) {
        $in->error('to_email', "“{$to}” doesn't look like an email address.");
    }
    $sid = (int) ($in->raw('supplier_id') ?? 0);                 // optional: a saved supplier
    if ($sid > 0) {
        $st = $pdo->prepare('SELECT * FROM suppliers WHERE id = ?');
        $st->execute([$sid]);
        $supplier = $st->fetch() ?: null;
    }
    $subject = $in->text('subject', 'subject', 200);
    $body    = $in->text('body', 'message', 8000);
    $method  = $action === 'send' ? 'sent' : $in->oneOf('method', 'way of sending', ['gmail', 'email_app']);

    // The items being ordered: each must be a real ingredient with an amount above zero.
    $items = [];
    $raw   = $in->raw('items');
    if (!is_array($raw) || !$raw) {
        $in->error('items', 'Tick at least one item to order.');
    } else {
        $find = $pdo->prepare('SELECT id, name, unit FROM ingredients WHERE id = ?');
        foreach (array_slice($raw, 0, 200) as $it) {
            $iid = (int) ($it['ingredient_id'] ?? 0);
            $qty = is_numeric($it['quantity'] ?? null) ? round((float) $it['quantity'], 2) : 0;
            $find->execute([$iid]);
            $ing = $find->fetch();
            if (!$ing) { $in->error('items', 'One of the items was removed. Refresh the page.'); break; }
            if ($qty <= 0) { $in->error('items', "Enter an amount for {$ing['name']}."); break; }
            $items[] = ['ingredient_id' => (int) $ing['id'], 'name' => $ing['name'], 'quantity' => $qty, 'unit' => $ing['unit']];
        }
    }
    $in->check();
    $subject = trim(preg_replace('/[\r\n]+/', ' ', $subject));   // one line only
    $to      = strtolower($to);
    $toName  = $supplier ? (string) ($supplier['contact_person'] ?: $supplier['name']) : '';
    $label   = $supplier ? $supplier['name'] : $to;

    if ($action === 'send') {
        if (!mail_ready()) {
            fail('Email sending is not set up yet. Use "Open in Gmail" instead, or add the mail settings in api/config.php.', 409);
        }
        $cc = $in->bool('copy_me') && filter_var($me['email'], FILTER_VALIDATE_EMAIL) ? [$me['email']] : [];
        try {
            send_mail($to, $toName, $subject, $body, $cc);
        } catch (MailError $e) {
            fail($e->getMessage(), 502);
        }
    }

    $pdo->prepare(
        'INSERT INTO supplier_requests (supplier_id, supplier_name, supplier_email, subject, body, items, method, sent_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )->execute([$supplier['id'] ?? null, $label, $to, $subject, $body,
                json_encode($items, JSON_UNESCAPED_UNICODE), $method, $me['id']]);

    $n = count($items) . ' item' . (count($items) === 1 ? '' : 's');
    respond(['message' => $action === 'send'
        ? ($supplier ? "Email sent to {$label} ({$to}) for {$n}." : "Email sent to {$to} for {$n}.")
        : "Saved to the request history. Send it from " . ($method === 'gmail' ? 'Gmail' : 'your email app') . '.'], 201);
}

/* ------------------------------------------------------------------ history: delete a request (admins) */
if (method() === 'DELETE' && ($rid = query_int('request'))) {
    if ($me['role'] !== 'admin') fail('Only admins can delete restock requests.', 403);
    $st = $pdo->prepare('SELECT supplier_name FROM supplier_requests WHERE id = ?');
    $st->execute([$rid]);
    $who = $st->fetchColumn();
    if ($who === false) fail('That request was already deleted.', 404);
    $pdo->prepare('DELETE FROM supplier_requests WHERE id = ?')->execute([$rid]);
    respond(['message' => "Request to {$who} deleted from the history."]);
}

/* ------------------------------------------------------------------ suppliers */
if (method() === 'DELETE') {
    if ($me['role'] !== 'admin') fail('Only admins can remove suppliers.', 403);
    $id ?? fail('Missing supplier id.', 400);
    $st = $pdo->prepare('SELECT name FROM suppliers WHERE id = ?');
    $st->execute([$id]);
    $name = $st->fetchColumn() ?: fail('That supplier no longer exists.', 404);
    $pdo->prepare('DELETE FROM suppliers WHERE id = ?')->execute([$id]);   // past requests keep the name and email
    respond(['message' => "{$name} removed. Past requests stay in the history."]);
}

$in      = new Input(body());
$name    = $in->text('name', 'supplier name', 100);
$contact = $in->text('contact_person', 'contact person', 100, false);
$email   = $in->text('email', 'email', 120);
$phone   = $in->text('phone', 'phone number', 40, false);
$notes   = $in->text('notes', 'notes', 255, false);
if ($email !== null && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
    $in->error('email', 'Enter a valid email address.');
}
if ($name !== null) {
    $st = $pdo->prepare('SELECT 1 FROM suppliers WHERE name = ? AND id <> ?');
    $st->execute([$name, $id ?? 0]);
    if ($st->fetchColumn()) $in->error('name', 'A supplier with this name already exists.');
}
$in->check();
$email = strtolower($email);

if (method() === 'POST') {
    $pdo->prepare('INSERT INTO suppliers (name, contact_person, email, phone, notes, created_by) VALUES (?, ?, ?, ?, ?, ?)')
        ->execute([$name, $contact, $email, $phone, $notes, $me['id']]);
    respond(['message' => "{$name} added.", 'id' => (int) $pdo->lastInsertId()], 201);
}
if (method() === 'PUT') {
    $id ?? fail('Missing supplier id.', 400);
    $st = $pdo->prepare('UPDATE suppliers SET name = ?, contact_person = ?, email = ?, phone = ?, notes = ? WHERE id = ?');
    $st->execute([$name, $contact, $email, $phone, $notes, $id]);
    respond(['message' => "{$name} saved.", 'id' => $id]);
}
fail('Method not allowed.', 405);

/**
 * Create the supplier tables on first use, so an older database keeps
 * working without importing anything.
 */
function ensure_supplier_tables(PDO $pdo): void
{
    if ($pdo->query("SHOW TABLES LIKE 'supplier_requests'")->fetchColumn()) {
        return;
    }
    $pdo->exec("CREATE TABLE IF NOT EXISTS suppliers (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT,
      name VARCHAR(100) NOT NULL,
      contact_person VARCHAR(100) NULL,
      email VARCHAR(120) NOT NULL,
      phone VARCHAR(40) NULL,
      notes VARCHAR(255) NULL,
      created_by INT UNSIGNED NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uq_suppliers_name (name),
      CONSTRAINT fk_suppliers_user FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
    $pdo->exec("CREATE TABLE IF NOT EXISTS supplier_requests (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT,
      supplier_id INT UNSIGNED NULL,
      supplier_name VARCHAR(100) NOT NULL,
      supplier_email VARCHAR(120) NOT NULL,
      subject VARCHAR(200) NOT NULL,
      body TEXT NOT NULL,
      items TEXT NOT NULL,
      method ENUM('sent','gmail','email_app') NOT NULL,
      sent_by INT UNSIGNED NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      KEY idx_requests_created (created_at),
      CONSTRAINT fk_requests_supplier FOREIGN KEY (supplier_id) REFERENCES suppliers (id) ON DELETE SET NULL,
      CONSTRAINT fk_requests_user FOREIGN KEY (sent_by) REFERENCES users (id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
}
