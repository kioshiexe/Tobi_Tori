<?php
/**
 * Accounts and sessions
 *
 *   GET  auth.php?action=session          current user + security token
 *   GET  auth.php?action=ping             keeps this device "Active" in Team (401 when signed out)
 *   POST auth.php?action=login            { login, password }            signs in this device only
 *   POST auth.php?action=logout                                          signs out this device only
 *   POST auth.php?action=register         { full_name, email, password, confirm_password }
 *   POST auth.php?action=forgot           { email }      asks an admin to approve a password reset
 *   POST auth.php?action=reset            { email, code, password, confirm_password }
 *   POST auth.php?action=change-password  { current_password, password, confirm_password }
 */
require __DIR__ . '/bootstrap.php';

$action = $_GET['action'] ?? 'session';

if ($action === 'session') {
    ensure_security_tables();
    $user = current_user();
    respond([
        'user'         => $user,
        'csrf'         => csrf_token(),
        'allow_signup' => (bool) cfg('allow_signup'),
        'today'        => date('Y-m-d'),
        'now'          => date('c'),
        'soon_days'    => (int) cfg('expiring_soon_days', 7),
    ]);
}

if ($action === 'ping') {
    require_user();                 // checking the user also records that this device is still here
    respond([]);
}

if (method() !== 'POST') {
    fail('Use POST for this action.', 405);
}
require_csrf();

switch ($action) {

    // ------------------------------------------------------------ login
    case 'login':
        $in    = new Input(body());
        $login = $in->text('login', 'username or email', 120);
        $pass  = (string) $in->raw('password');
        if ($pass === '') {
            $in->error('password', 'Enter your password.');
        }
        $in->check();

        // Simple brute-force brake: 5 wrong tries → wait 5 minutes.
        $fails = $_SESSION['login_fails'] ?? ['count' => 0, 'until' => 0];
        if ($fails['until'] > time()) {
            $wait = (int) ceil(($fails['until'] - time()) / 60);
            fail("Too many wrong attempts. Try again in {$wait} minute" . ($wait > 1 ? 's' : '') . '.', 429);
        }

        $st = db()->prepare('SELECT * FROM users WHERE username = ? OR email = ? LIMIT 1');
        $st->execute([$login, $login]);
        $user = $st->fetch();

        if (!$user || !password_verify($pass, $user['password_hash'])) {
            $fails['count']++;
            if ($fails['count'] >= 5) {
                $fails = ['count' => 0, 'until' => time() + 300];
            }
            $_SESSION['login_fails'] = $fails;
            fail('That email, username or password is wrong.', 401, ['password' => 'Check your email or username and your password.']);
        }
        if (!(int) $user['is_active']) {
            fail('This account is turned off. Ask an admin to turn it back on.', 403);
        }

        if (password_needs_rehash($user['password_hash'], PASSWORD_DEFAULT)) {
            db()->prepare('UPDATE users SET password_hash = ? WHERE id = ?')
                ->execute([password_hash($pass, PASSWORD_DEFAULT), $user['id']]);
        }
        // A new session for this device only: other people and other devices stay signed in.
        start_user_session((int) $user['id']);

        respond(['user' => [
            'id' => (int) $user['id'], 'full_name' => $user['full_name'], 'username' => $user['username'],
            'email' => $user['email'], 'role' => $user['role'],
        ], 'csrf' => $_SESSION['csrf']]);

    // ------------------------------------------------------------ logout (this device only)
    case 'logout':
        end_user_session();
        respond(['message' => 'Logged out.']);

    // ------------------------------------------------------------ register
    case 'register':
        $userCount = (int) db()->query('SELECT COUNT(*) FROM users')->fetchColumn();
        if (!cfg('allow_signup') && $userCount > 0) {
            fail('Sign-up is turned off. Ask an admin to create your account.', 403);
        }
        $data = validate_new_account(new Input(body()), false);   // no username box on sign-up
        $role = $userCount === 0 ? 'admin' : 'staff';

        db()->prepare('INSERT INTO users (full_name, username, email, password_hash, role) VALUES (?, ?, ?, ?, ?)')
            ->execute([$data['full_name'], $data['username'], $data['email'], password_hash($data['password'], PASSWORD_DEFAULT), $role]);
        $newId = (int) db()->lastInsertId();
        add_record('user_created', $newId, ['note' => "{$data['full_name']} signed up as {$role}"]);

        respond(['message' => 'Account created.', 'username' => $data['username'], 'email' => $data['email'], 'role' => $role], 201);

    // ------------------------------------------------------------ forgot password: ask an admin
    case 'forgot':
        ensure_security_tables();
        $in    = new Input(body());
        $email = $in->text('email', 'email', 120);
        if ($email !== null && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            $in->error('email', 'Enter a valid email address.');
        }
        $in->check();

        // A brake on requests from one browser: 5 an hour.
        $asks = array_values(array_filter($_SESSION['reset_asks'] ?? [], fn ($t) => $t > time() - 3600));
        if (count($asks) >= 5) {
            fail('Too many reset requests. Try again in an hour, or ask an admin in person.', 429);
        }
        $_SESSION['reset_asks'] = [...$asks, time()];

        $pdo = db();
        $st  = $pdo->prepare('SELECT id, full_name, email, role, is_active FROM users WHERE email = ? LIMIT 1');
        $st->execute([strtolower($email)]);
        $user = $st->fetch();

        $minutes = reset_minutes();
        // The same answer whether or not the email has an account, so the page can't be used to find accounts.
        $sent = [
            'message' => 'Request sent. An admin has to approve it in Team. They will then give you a 6-digit code '
                       . "(it is emailed to you too when email is set up). Enter it here with your new password. The code works for {$minutes} minutes.",
            'minutes' => $minutes,
        ];
        if (!$user || !(int) $user['is_active']) {
            respond($sent);
        }

        // One open request per person: a new request replaces the older one.
        $pdo->prepare("UPDATE password_resets SET status = 'replaced' WHERE user_id = ? AND status IN ('pending', 'approved')")
            ->execute([$user['id']]);
        $pdo->prepare('INSERT INTO password_resets (user_id, device, ip_address) VALUES (?, ?, ?)')
            ->execute([$user['id'], device_label(), client_ip()]);
        $requestId = (int) $pdo->lastInsertId();

        // Nobody else can approve it (the only admin forgot their password): send the code straight away.
        $st = $pdo->prepare("SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1 AND id <> ?");
        $st->execute([$user['id']]);
        if ((int) $st->fetchColumn() === 0) {
            $code    = approve_reset($requestId, null);
            $emailed = email_reset_code($user, $code);
            $res = ['minutes' => $minutes, 'approved' => true];
            if ($emailed) {
                $res['message'] = "There is no other admin to approve this, so a 6-digit code was emailed to you. It works for {$minutes} minutes.";
            } elseif (cfg('show_reset_code')) {
                $res['message']  = "There is no other admin to approve this. Test mode shows the code here. It works for {$minutes} minutes.";
                $res['dev_code'] = $code;
            } else {
                $res['message'] = 'There is no other admin to approve this and email is not set up. Set up Gmail sending (see the README) and try again.';
            }
            respond($res);
        }
        respond($sent);

    // ------------------------------------------------------------ reset password with the approved code
    case 'reset':
        ensure_security_tables();
        $in      = new Input(body());
        $email   = strtolower((string) $in->text('email', 'email', 120));
        $code    = preg_replace('/\D/', '', (string) $in->raw('code'));
        $pass    = (string) $in->raw('password');
        $confirm = (string) $in->raw('confirm_password');
        if (strlen($code) !== 6) {
            $in->error('code', 'Enter the 6-digit code.');
        }
        if ($msg = valid_password($pass)) {
            $in->error('password', $msg);
        } elseif ($pass !== $confirm) {
            $in->error('confirm_password', 'Passwords do not match.');
        }
        $in->check();

        $st = db()->prepare(
            'SELECT r.id, r.status, r.code_hash, r.attempts, (r.expires_at > NOW()) AS live,
                    u.id AS user_id, u.full_name, a.full_name AS approved_by
               FROM password_resets r
               JOIN users u ON u.id = r.user_id
               LEFT JOIN users a ON a.id = r.handled_by
              WHERE u.email = ? AND u.is_active = 1 AND r.status IN (\'pending\', \'approved\')
                AND r.created_at > NOW() - INTERVAL ' . RESET_REQUEST_HOURS . ' HOUR
              ORDER BY r.id DESC LIMIT 1'
        );
        $st->execute([$email]);
        $reset = $st->fetch();

        if (!$reset) {
            fail('There is no open reset request for this email. Send a new request.', 400, ['code' => 'Send a new request first.']);
        }
        if ($reset['status'] === 'pending') {
            fail("An admin hasn't approved your request yet. Ask an admin to open Team and approve it.", 409, ['code' => 'Waiting for an admin to approve your request.']);
        }
        if (!(int) $reset['live']) {
            fail('This code expired. Send a new request.', 400, ['code' => 'This code expired.']);
        }
        if ((int) $reset['attempts'] >= 5) {
            fail('Too many wrong codes. Send a new request.', 400, ['code' => 'Too many wrong codes.']);
        }
        if (!password_verify($code, (string) $reset['code_hash'])) {
            db()->prepare('UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?')->execute([$reset['id']]);
            fail('That code is not right.', 400, ['code' => 'Check the code and try again.']);
        }

        $pdo = db();
        $pdo->beginTransaction();
        $pdo->prepare('UPDATE users SET password_hash = ? WHERE id = ?')->execute([password_hash($pass, PASSWORD_DEFAULT), $reset['user_id']]);
        $pdo->prepare("UPDATE password_resets SET status = 'used', used_at = NOW() WHERE id = ?")->execute([$reset['id']]);
        end_sessions_for((int) $reset['user_id']);        // signed out everywhere: log in again with the new password
        $by = $reset['approved_by'] ? " (approved by {$reset['approved_by']})" : ' (code emailed)';
        add_record('password_reset', (int) $reset['user_id'], ['note' => "{$reset['full_name']} set a new password{$by}"]);
        $pdo->commit();

        respond(['message' => 'Password updated. Log in with your new password.']);

    // ------------------------------------------------------------ change password (signed in)
    case 'change-password':
        $me      = require_user();
        $in      = new Input(body());
        $current = (string) $in->raw('current_password');
        $pass    = (string) $in->raw('password');
        $confirm = (string) $in->raw('confirm_password');

        $st = db()->prepare('SELECT password_hash FROM users WHERE id = ?');
        $st->execute([$me['id']]);
        if (!password_verify($current, (string) $st->fetchColumn())) {
            $in->error('current_password', 'Your current password is wrong.');
        }
        if ($msg = valid_password($pass)) {
            $in->error('password', $msg);
        } elseif ($pass !== $confirm) {
            $in->error('confirm_password', 'Passwords do not match.');
        }
        $in->check();

        db()->prepare('UPDATE users SET password_hash = ? WHERE id = ?')->execute([password_hash($pass, PASSWORD_DEFAULT), $me['id']]);
        $others = end_sessions_for($me['id'], true);      // this device stays signed in
        respond(['message' => $others
            ? 'Password changed. Your other signed-in devices were logged out.'
            : 'Password changed.']);

    default:
        fail('Unknown action.', 404);
}
