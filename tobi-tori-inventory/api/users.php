<?php
/**
 * Team accounts (admins only)
 *
 *   GET    users.php                          accounts (with who is signed in now) and password reset requests
 *   POST   users.php                          create { full_name, username, email, password, role }
 *   PUT    users.php?id=3                     edit   { full_name, email, role, is_active, password? }
 *   DELETE users.php?id=3                     remove (history keeps the entries, shown as "Removed user")
 *   POST   users.php?action=approve-reset&id=7  approve a reset request: makes a one-time 6-digit code
 *   POST   users.php?action=decline-reset&id=7  decline a reset request
 *   POST   users.php?action=remove-reset&id=7   clear a finished request (password already changed) from the list
 */
require __DIR__ . '/bootstrap.php';

$me  = require_admin();
$pdo = db();
ensure_security_tables();

$action = $_GET['action'] ?? '';
if ($action === 'remove-reset') {
    if (method() !== 'POST') {
        fail('Use POST for this action.', 405);
    }
    require_csrf();
    $rid = query_int('id') ?? fail('Missing request id.', 400);
    $st  = $pdo->prepare('SELECT r.status, u.full_name FROM password_resets r JOIN users u ON u.id = r.user_id WHERE r.id = ?');
    $st->execute([$rid]);
    $req = $st->fetch() ?: fail('This request was already removed.', 404);
    if (in_array($req['status'], ['pending', 'approved'], true)) {
        fail('This request is still open. Approve, decline or cancel it instead.', 409);
    }
    $pdo->prepare('DELETE FROM password_resets WHERE id = ?')->execute([$rid]);
    respond(['message' => "Removed {$req['full_name']}'s finished request from the list."]);
}
if ($action === 'approve-reset' || $action === 'decline-reset') {
    if (method() !== 'POST') {
        fail('Use POST for this action.', 405);
    }
    require_csrf();
    $rid = query_int('id') ?? fail('Missing request id.', 400);
    $st  = $pdo->prepare(
        'SELECT r.id, r.status, r.user_id, u.full_name, u.email, u.is_active
           FROM password_resets r JOIN users u ON u.id = r.user_id WHERE r.id = ?'
    );
    $st->execute([$rid]);
    $req = $st->fetch();
    if (!$req || !in_array($req['status'], ['pending', 'approved'], true)) {
        fail('This request is no longer open. It may have been used, declined or replaced by a newer one.', 409);
    }
    if ((int) $req['user_id'] === $me['id']) {
        fail('Another admin has to approve your own reset request. You are signed in, so you can use Change password instead.', 403);
    }
    $name = $req['full_name'];

    if ($action === 'decline-reset') {
        $pdo->prepare("UPDATE password_resets SET status = 'declined', handled_by = ?, handled_at = NOW() WHERE id = ?")
            ->execute([$me['id'], $rid]);
        add_record('password_reset', $me['id'], ['note' => "Declined a password reset for {$name}"]);
        respond(['message' => "Request from {$name} declined."]);
    }

    if (!(int) $req['is_active']) {
        fail("{$name}'s account is turned off. Turn it on first.", 409);
    }
    $code    = approve_reset($rid, $me['id']);
    $emailed = email_reset_code($req, $code);
    $until   = (string) $pdo->query("SELECT expires_at FROM password_resets WHERE id = {$rid}")->fetchColumn();
    add_record('password_reset', $me['id'], ['note' => "Approved a password reset for {$name}"]);
    $res = ['message' => "Reset approved for {$name}.", 'name' => $name, 'email' => $req['email'],
            'expires_at' => $until, 'minutes' => reset_minutes(), 'emailed' => $emailed];
    if (!$emailed) {
        $res['code'] = $code;          // shown once to the admin, who gives it to the person
    }
    respond($res);
}

switch (method()) {

    case 'GET':
        $active = ACTIVE_MINUTES;
        $rows = $pdo->query(
            "SELECT u.id, u.full_name, u.username, u.email, u.role, u.is_active, u.last_login_at, u.last_seen_at, u.created_at,
                    (SELECT COUNT(*) FROM inventory_records r WHERE r.user_id = u.id) AS entries,
                    (SELECT GROUP_CONCAT(s.device ORDER BY s.last_seen_at DESC SEPARATOR '|') FROM user_sessions s
                      WHERE s.user_id = u.id AND s.last_seen_at >= NOW() - INTERVAL {$active} MINUTE) AS devices
               FROM users u ORDER BY u.role, u.full_name"
        )->fetchAll();
        foreach ($rows as &$r) {
            $r['id']        = (int) $r['id'];
            $r['is_active'] = (bool) $r['is_active'];
            $r['entries']   = (int) $r['entries'];
            $r['is_me']     = $r['id'] === $me['id'];
            $r['devices']   = $r['devices'] ? explode('|', $r['devices']) : [];
            // "Active" = signed in and one of their devices checked in within the last few minutes.
            $r['online']    = $r['is_active'] && ($r['devices'] || $r['is_me']);
        }
        unset($r);

        $hours = RESET_REQUEST_HOURS;
        $requests = $pdo->query(
            "SELECT r.id, r.user_id, r.status, r.device, r.created_at, r.expires_at, r.used_at,
                    u.full_name, u.username, u.email, u.role, a.full_name AS handled_by
               FROM password_resets r
               JOIN users u ON u.id = r.user_id
               LEFT JOIN users a ON a.id = r.handled_by
              WHERE u.is_active = 1
                AND (r.status = 'used'      -- finished: stays on the list until an admin removes it
                     OR (r.created_at > NOW() - INTERVAL {$hours} HOUR
                         AND (r.status = 'pending' OR (r.status = 'approved' AND r.expires_at > NOW()))))
              ORDER BY (r.status = 'used'), COALESCE(r.used_at, r.created_at) DESC"
        )->fetchAll();
        foreach ($requests as &$q) {
            $q['id']      = (int) $q['id'];
            $q['user_id'] = (int) $q['user_id'];
            $q['is_me']   = $q['user_id'] === $me['id'];
        }
        unset($q);
        respond(['users' => $rows, 'requests' => $requests, 'active_minutes' => ACTIVE_MINUTES]);

    case 'POST':
        require_csrf();
        $in   = new Input(body());
        $role = $in->oneOf('role', 'role', ['admin', 'staff']);
        $data = validate_new_account($in);

        $pdo->prepare('INSERT INTO users (full_name, username, email, password_hash, role) VALUES (?, ?, ?, ?, ?)')
            ->execute([$data['full_name'], $data['username'], $data['email'], password_hash($data['password'], PASSWORD_DEFAULT), $role]);
        add_record('user_created', $me['id'], ['note' => "Created {$role} account for {$data['full_name']}"]);
        respond(['message' => "Account created for {$data['full_name']}."], 201);

    case 'PUT':
        require_csrf();
        $id   = query_int('id') ?? fail('Missing user id.', 400);
        $user = find_user($id);
        $in   = new Input(body());

        $name   = $in->text('full_name', 'full name', 100);
        $email  = $in->text('email', 'email', 120);
        $role   = $in->oneOf('role', 'role', ['admin', 'staff']);
        $active = $in->bool('is_active');
        $pass   = (string) ($in->raw('password') ?? '');

        if ($email !== null && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            $in->error('email', 'Enter a valid email address.');
        } elseif ($email !== null) {
            $st = $pdo->prepare('SELECT 1 FROM users WHERE email = ? AND id <> ?');
            $st->execute([$email, $id]);
            if ($st->fetchColumn()) {
                $in->error('email', 'An account already uses this email.');
            }
        }
        if ($pass !== '' && ($msg = valid_password($pass))) {
            $in->error('password', $msg);
        }
        if ($id === $me['id'] && (!$active || $role !== 'admin')) {
            $in->error('role', "You can't remove your own admin access or turn off your own account.");
        }
        if ($user['role'] === 'admin' && ($role !== 'admin' || !$active) && active_admins() <= 1) {
            $in->error('role', 'Keep at least one active admin.');
        }
        $in->check();

        $pdo->prepare('UPDATE users SET full_name = ?, email = ?, role = ?, is_active = ? WHERE id = ?')
            ->execute([$name, strtolower($email), $role, $active ? 1 : 0, $id]);
        $what = [];
        if ($user['role'] !== $role) $what[] = "role set to {$role}";
        if ((bool) $user['is_active'] !== $active) $what[] = $active ? 'turned on' : 'turned off';
        if ($pass !== '') {
            $pdo->prepare('UPDATE users SET password_hash = ? WHERE id = ?')->execute([password_hash($pass, PASSWORD_DEFAULT), $id]);
            end_sessions_for($id, $id === $me['id']);     // they log in again with the new password
            $what[] = 'password reset';
        }
        if (!$active) {
            end_sessions_for($id);                        // turned off: signed out on every device
        }
        add_record('user_updated', $me['id'], ['note' => "{$name}: " . ($what ? implode(', ', $what) : 'details updated')]);
        respond(['message' => "{$name} saved."]);

    case 'DELETE':
        require_csrf();
        $id   = query_int('id') ?? fail('Missing user id.', 400);
        $user = find_user($id);
        if ($id === $me['id']) {
            fail("You can't remove your own account.", 409);
        }
        if ($user['role'] === 'admin' && active_admins() <= 1) {
            fail('Keep at least one active admin.', 409);
        }
        $pdo->prepare('DELETE FROM users WHERE id = ?')->execute([$id]);
        add_record('user_removed', $me['id'], ['note' => "Removed {$user['full_name']} ({$user['username']})"]);
        respond(['message' => "{$user['full_name']} removed."]);

    default:
        fail('Method not allowed.', 405);
}

function find_user(int $id): array
{
    $st = db()->prepare('SELECT * FROM users WHERE id = ?');
    $st->execute([$id]);
    $row = $st->fetch();
    if (!$row) {
        fail('That account no longer exists.', 404);
    }
    return $row;
}

function active_admins(): int
{
    return (int) db()->query("SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1")->fetchColumn();
}
