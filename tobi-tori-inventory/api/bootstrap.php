<?php
/**
 * Shared setup for every API endpoint:
 * settings, session, database connection, JSON helpers, auth guards,
 * input validation and the activity log.
 */
declare(strict_types=1);

// ---------------------------------------------------------------- settings
$GLOBALS['config'] = require __DIR__ . '/config.php';
if (is_file(__DIR__ . '/config.local.php')) {
    // Optional machine-specific overrides (not required).
    $GLOBALS['config'] = array_replace_recursive($GLOBALS['config'], require __DIR__ . '/config.local.php');
}

function cfg(string $key, $default = null)
{
    return $GLOBALS['config'][$key] ?? $default;
}

date_default_timezone_set(cfg('timezone', 'UTC'));

header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store');

// ---------------------------------------------------------------- session
session_name('tobitori_sid');
session_set_cookie_params([
    'lifetime' => 0,
    'path'     => '/',
    'httponly' => true,
    'samesite' => 'Lax',
    'secure'   => !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off',
]);
session_start();

// ---------------------------------------------------------------- errors
set_exception_handler(function (Throwable $e) {
    error_log('[tobi-tori] ' . $e);
    $message = cfg('debug')
        ? $e->getMessage()
        : 'The server hit an error. Check the PHP error log for details.';
    respond(['error' => $message], 500);
});

// ---------------------------------------------------------------- responses
function respond(array $data = [], int $status = 200): void
{
    http_response_code($status);
    echo json_encode(['ok' => $status < 400] + $data, JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION);
    exit;
}

function fail(string $message, int $status = 400, array $fields = []): void
{
    respond(['error' => $message, 'fields' => (object) $fields], $status);
}

function method(): string
{
    return strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
}

function body(): array
{
    static $data = null;
    if ($data === null) {
        $raw  = file_get_contents('php://input');
        $json = $raw !== '' && $raw !== false ? json_decode($raw, true) : null;
        $data = is_array($json) ? $json : $_POST;
    }
    return $data;
}

function query_int(string $key): ?int
{
    $v = $_GET[$key] ?? null;
    return ($v !== null && ctype_digit((string) $v)) ? (int) $v : null;
}

// ---------------------------------------------------------------- database
function db(): PDO
{
    static $pdo = null;
    if ($pdo instanceof PDO) {
        return $pdo;
    }
    $c   = cfg('db');
    $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $c['host'], $c['port'], $c['name']);
    try {
        $pdo = new PDO($dsn, $c['user'], $c['pass'], [
            PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES   => false,
        ]);
    } catch (PDOException $e) {
        error_log('[tobi-tori] ' . $e->getMessage());
        fail('Cannot reach the database. Start MySQL and check the settings in api/config.php.', 503);
    }
    // Use the same text collation as the database (phpMyAdmin creates views with it),
    // otherwise MySQL refuses to compare text from views with text from queries.
    $pdo->exec('SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci');
    // Keep MySQL's NOW() / CURDATE() in the same time zone as PHP.
    $pdo->exec("SET time_zone = '" . (new DateTime())->format('P') . "'");
    return $pdo;
}

// ---------------------------------------------------------------- auth
function csrf_token(): string
{
    if (empty($_SESSION['csrf'])) {
        $_SESSION['csrf'] = bin2hex(random_bytes(32));
    }
    return $_SESSION['csrf'];
}

/** Every request that changes data must send the token from auth.php?action=session. */
function require_csrf(): void
{
    $sent = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? '';
    if (empty($_SESSION['csrf']) || !is_string($sent) || !hash_equals($_SESSION['csrf'], $sent)) {
        fail('Your security token expired. Refresh the page and try again.', 419);
    }
}

function current_user(): ?array
{
    static $loaded = false, $user = null;
    if ($loaded) {
        return $user;
    }
    $loaded = true;
    $hash = session_token_hash();
    if (empty($_SESSION['user_id']) || $hash === null) {
        return null;
    }
    try {
        $st = db()->prepare(
            'SELECT u.id, u.full_name, u.username, u.email, u.role, u.is_active, s.id AS session_row, s.last_seen_at
               FROM user_sessions s JOIN users u ON u.id = s.user_id
              WHERE s.token_hash = ? AND s.user_id = ?'
        );
        $st->execute([$hash, $_SESSION['user_id']]);
        $row = $st->fetch();
    } catch (PDOException $e) {
        $row = false;                       // e.g. the database was just re-imported
    }
    if (!$row || !(int) $row['is_active']) {
        // Signed out on this device (logged out, password reset, or the account was turned off).
        unset($_SESSION['user_id'], $_SESSION['sid']);
        return null;
    }
    // Check in at most every 30 seconds: this is what makes someone "Active" in Team.
    if (strtotime((string) $row['last_seen_at']) < time() - 30) {
        db()->prepare('UPDATE user_sessions SET last_seen_at = NOW() WHERE id = ?')->execute([$row['session_row']]);
        db()->prepare('UPDATE users SET last_seen_at = NOW() WHERE id = ?')->execute([$row['id']]);
    }
    unset($row['is_active'], $row['session_row'], $row['last_seen_at']);
    $row['id'] = (int) $row['id'];
    $user = $row;
    return $user;
}

function require_user(): array
{
    $user = current_user();
    if (!$user) {
        fail('Your session has ended. Log in again.', 401);
    }
    return $user;
}

function require_admin(): array
{
    $user = require_user();
    if ($user['role'] !== 'admin') {
        fail('Only admins can do this.', 403);
    }
    return $user;
}

// ---------------------------------------------------------------- signed-in devices
// Every log in gets its own row in user_sessions, so many people (and one person on
// a phone and a PC) can be signed in at the same time without logging each other out.
// Someone is "Active" in Team when one of their devices checked in within ACTIVE_MINUTES.
const ACTIVE_MINUTES = 3;

function session_token_hash(): ?string
{
    $token = $_SESSION['sid'] ?? null;
    return is_string($token) && $token !== '' ? hash('sha256', $token) : null;
}

function start_user_session(int $userId): void
{
    ensure_security_tables();
    if ($old = session_token_hash()) {      // someone else was signed in on this browser: sign them out here
        db()->prepare('DELETE FROM user_sessions WHERE token_hash = ?')->execute([$old]);
    }
    session_regenerate_id(true);
    $token = bin2hex(random_bytes(32));
    $_SESSION = ['user_id' => $userId, 'sid' => $token, 'csrf' => bin2hex(random_bytes(32)), 'schema_ok' => true];
    $pdo = db();
    $pdo->prepare('INSERT INTO user_sessions (user_id, token_hash, device, ip_address) VALUES (?, ?, ?, ?)')
        ->execute([$userId, hash('sha256', $token), device_label(), client_ip()]);
    $pdo->prepare('UPDATE users SET last_login_at = NOW(), last_seen_at = NOW() WHERE id = ?')->execute([$userId]);
    // Forget devices that haven't been used for 30 days.
    $pdo->exec('DELETE FROM user_sessions WHERE last_seen_at < NOW() - INTERVAL 30 DAY');
}

/** Log out this device only. Other devices stay signed in. */
function end_user_session(): void
{
    if ($hash = session_token_hash()) {
        try {
            db()->prepare('DELETE FROM user_sessions WHERE token_hash = ?')->execute([$hash]);
        } catch (PDOException $e) {
            // nothing to remove
        }
    }
    $_SESSION = [];
    if (ini_get('session.use_cookies')) {
        $p = session_get_cookie_params();
        setcookie(session_name(), '', time() - 42000, $p['path'], $p['domain'], $p['secure'], $p['httponly']);
    }
    session_destroy();
}

/** Log someone out on every device (after a password change), optionally keeping this one. Returns how many. */
function end_sessions_for(int $userId, bool $keepThisDevice = false): int
{
    $hash = $keepThisDevice ? session_token_hash() : null;
    $st = db()->prepare('DELETE FROM user_sessions WHERE user_id = ? AND token_hash <> ?');
    $st->execute([$userId, $hash ?? '']);
    return $st->rowCount();
}

/** "Chrome on Windows", "Safari on iPhone" — shown in Team and with reset requests. */
function device_label(): string
{
    $ua = (string) ($_SERVER['HTTP_USER_AGENT'] ?? '');
    $has = fn (string ...$needles) => (bool) array_filter($needles, fn ($n) => str_contains($ua, $n));
    $browser = match (true) {
        $has('Edg/', 'EdgA/', 'EdgiOS/')  => 'Edge',
        $has('OPR/', 'Opera')             => 'Opera',
        $has('SamsungBrowser')            => 'Samsung Internet',
        $has('Firefox/', 'FxiOS/')        => 'Firefox',
        $has('Chrome/', 'CriOS/')         => 'Chrome',
        $has('Safari/')                   => 'Safari',
        default                           => 'Browser',
    };
    $system = match (true) {
        $has('iPhone')                    => 'iPhone',
        $has('iPad')                      => 'iPad',
        $has('Android')                   => 'Android',
        $has('Windows')                   => 'Windows',
        $has('Macintosh', 'Mac OS X')     => 'Mac',
        $has('CrOS')                      => 'Chromebook',
        $has('Linux')                     => 'Linux',
        default                           => 'unknown device',
    };
    return "{$browser} on {$system}";
}

function client_ip(): string
{
    return mb_substr((string) ($_SERVER['REMOTE_ADDR'] ?? ''), 0, 45);
}

/**
 * Signed-in devices and admin-approved password resets. An older database gets
 * these tables here the first time the app runs.
 */
function ensure_security_tables(): void
{
    if (!empty($_SESSION['schema_ok'])) {
        return;
    }
    $pdo  = db();
    $have = $pdo->query(
        "SELECT CONCAT(TABLE_NAME, '.', COLUMN_NAME) FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE()
            AND ((TABLE_NAME = 'user_sessions' AND COLUMN_NAME = 'token_hash')
              OR (TABLE_NAME = 'users' AND COLUMN_NAME = 'last_seen_at')
              OR (TABLE_NAME = 'password_resets' AND COLUMN_NAME = 'status'))"
    )->fetchAll(PDO::FETCH_COLUMN);
    try {
        if (!in_array('users.last_seen_at', $have, true)) {
            $pdo->exec('ALTER TABLE users ADD COLUMN last_seen_at DATETIME NULL AFTER last_login_at');
        }
        if (!in_array('user_sessions.token_hash', $have, true)) {
            $pdo->exec("CREATE TABLE IF NOT EXISTS user_sessions (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT, user_id INT UNSIGNED NOT NULL, token_hash CHAR(64) NOT NULL,
                device VARCHAR(120) NOT NULL DEFAULT '', ip_address VARCHAR(45) NOT NULL DEFAULT '',
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, last_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (id), UNIQUE KEY uq_sessions_token (token_hash), KEY idx_sessions_user (user_id, last_seen_at),
                CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
              ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
        }
        if (!in_array('password_resets.status', $have, true)) {
            $pdo->exec('DROP TABLE IF EXISTS password_resets');
            $pdo->exec("CREATE TABLE password_resets (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT, user_id INT UNSIGNED NOT NULL,
                status ENUM('pending','approved','declined','used','replaced') NOT NULL DEFAULT 'pending',
                code_hash VARCHAR(255) NULL, attempts TINYINT UNSIGNED NOT NULL DEFAULT 0, expires_at DATETIME NULL,
                device VARCHAR(120) NOT NULL DEFAULT '', ip_address VARCHAR(45) NOT NULL DEFAULT '',
                handled_by INT UNSIGNED NULL, handled_at DATETIME NULL, used_at DATETIME NULL,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (id), KEY idx_resets_user (user_id, status), KEY idx_resets_status (status, created_at),
                CONSTRAINT fk_resets_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
                CONSTRAINT fk_resets_admin FOREIGN KEY (handled_by) REFERENCES users (id) ON DELETE SET NULL
              ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
        }
    } catch (PDOException $e) {
        error_log('[tobi-tori] upgrade: ' . $e->getMessage());
        fail('Some database tables are missing and could not be added. Import database/schema.sql and seed.sql again in phpMyAdmin (this starts fresh).', 503);
    }
    $_SESSION['schema_ok'] = true;
}

// ---------------------------------------------------------------- category colors
/** The color choices for categories (the same list is in js/ui.js). */
const CATEGORY_COLORS = ['#9c3d54', '#2f6f8f', '#4f8a3c', '#c99a1e', '#7a4a2a', '#8a8170',
                         '#d9822b', '#6b5b95', '#3d5a80', '#2a9d8f', '#c25e8a', '#5c6b2e'];

/**
 * Category colors need categories.color. An older database gets the column here the first
 * time categories are read, and each category gets a color from the list, in order.
 */
function ensure_category_colors(): void
{
    if (!empty($_SESSION['cat_colors_ok'])) {
        return;
    }
    $pdo = db();
    $has = $pdo->query(
        "SELECT COUNT(*) FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'categories' AND COLUMN_NAME = 'color'"
    )->fetchColumn();
    if (!$has) {
        try {
            $pdo->exec("ALTER TABLE categories ADD COLUMN color CHAR(7) NULL AFTER sort_order");
        } catch (PDOException $e) {
            error_log('[tobi-tori] upgrade: ' . $e->getMessage());
            fail('The categories table needs a color column and it could not be added. Import database/schema.sql and seed.sql again in phpMyAdmin (this starts fresh).', 503);
        }
    }
    // any category without a color gets the next one from the list
    $st = $pdo->prepare('UPDATE categories SET color = ? WHERE id = ?');
    foreach ($pdo->query('SELECT id FROM categories WHERE color IS NULL ORDER BY sort_order, id')->fetchAll(PDO::FETCH_COLUMN) as $id) {
        $st->execute([next_category_color(), (int) $id]);
    }
    $_SESSION['cat_colors_ok'] = true;
}

/** The first color from the list that no category uses yet (or the least used one). */
function next_category_color(): string
{
    $used = array_count_values(db()->query('SELECT LOWER(color) FROM categories WHERE color IS NOT NULL')->fetchAll(PDO::FETCH_COLUMN));
    $best = CATEGORY_COLORS[0];
    $least = PHP_INT_MAX;
    foreach (CATEGORY_COLORS as $c) {
        $n = $used[$c] ?? 0;
        if ($n < $least) {
            [$best, $least] = [$c, $n];
        }
    }
    return $best;
}

/** A color from the form: "#a1b2c3" (lowercase), or null when left empty. */
function category_color(Input $in): ?string
{
    $v = strtolower(trim((string) ($in->raw('color') ?? '')));
    if ($v === '') {
        return null;
    }
    if (!preg_match('/^#[0-9a-f]{6}$/', $v)) {
        $in->error('color', 'Pick a color from the list.');
        return null;
    }
    return $v;
}

// ---------------------------------------------------------------- password resets
const RESET_CODE_MINUTES_DEFAULT = 15;
const RESET_REQUEST_HOURS = 24;          // an unanswered request disappears after a day

/** Make a one-time code for a request; returns the code (only its hash is stored). */
function approve_reset(int $requestId, ?int $adminId): string
{
    $code = str_pad((string) random_int(0, 999999), 6, '0', STR_PAD_LEFT);
    db()->prepare(
        "UPDATE password_resets SET status = 'approved', code_hash = ?, attempts = 0,
                expires_at = NOW() + INTERVAL ? MINUTE, handled_by = ?, handled_at = NOW()
          WHERE id = ?"
    )->execute([password_hash($code, PASSWORD_DEFAULT), reset_minutes(), $adminId, $requestId]);
    return $code;
}

function reset_minutes(): int
{
    return max(5, (int) cfg('reset_code_minutes', RESET_CODE_MINUTES_DEFAULT));
}

/** Email the code to the person when Gmail sending is set up. Returns true when it was sent. */
function email_reset_code(array $user, string $code): bool
{
    require_once __DIR__ . '/mailer.php';
    if (!mail_ready()) {
        return false;
    }
    $minutes = reset_minutes();
    $message = "Hi {$user['full_name']},\n\nAn admin approved your password reset.\n\n"
             . "Your one-time code is {$code}. Enter it on the Reset password page with your new password. "
             . "It works for {$minutes} minutes and only once.\n\n"
             . "If you didn't ask for this, tell an admin right away.";
    try {
        send_mail($user['email'], $user['full_name'], 'Your Stockwise password reset code', $message);
        return true;
    } catch (MailError $e) {
        error_log('Reset code email failed: ' . $e->getMessage());
        return false;
    }
}

// ---------------------------------------------------------------- validation
final class Input
{
    public array $errors = [];
    private array $data;

    public function __construct(array $data)
    {
        $this->data = $data;
    }

    public function has(string $key): bool
    {
        return array_key_exists($key, $this->data);
    }

    public function text(string $key, string $label, int $max = 255, bool $required = true): ?string
    {
        $v = trim((string) ($this->data[$key] ?? ''));
        if ($v === '') {
            if ($required) {
                $this->errors[$key] = "Enter the {$label}.";
            }
            return null;
        }
        if (mb_strlen($v) > $max) {
            $this->errors[$key] = ucfirst($label) . " must be {$max} characters or fewer.";
        }
        return $v;
    }

    public function number(string $key, string $label, bool $required = true, float $min = 0, ?float $max = null): ?float
    {
        $raw = $this->data[$key] ?? '';
        if ($raw === '' || $raw === null) {
            if ($required) {
                $this->errors[$key] = "Enter the {$label}.";
            }
            return null;
        }
        if (!is_numeric($raw)) {
            $this->errors[$key] = ucfirst($label) . ' must be a number.';
            return null;
        }
        $v = round((float) $raw, 2);
        if ($v < $min) {
            $this->errors[$key] = ucfirst($label) . ($min == 0 ? ' cannot be negative.' : " must be at least {$min}.");
        } elseif ($max !== null && $v > $max) {
            $this->errors[$key] = ucfirst($label) . " must be {$max} or less.";
        }
        return $v;
    }

    public function id(string $key, string $label): ?int
    {
        $raw = $this->data[$key] ?? '';
        if (!is_numeric($raw) || (int) $raw <= 0) {
            $this->errors[$key] = "Choose the {$label}.";
            return null;
        }
        return (int) $raw;
    }

    public function date(string $key, string $label, bool $required = true): ?string
    {
        $raw = trim((string) ($this->data[$key] ?? ''));
        if ($raw === '') {
            if ($required) {
                $this->errors[$key] = "Pick the {$label}.";
            }
            return null;
        }
        $d = DateTime::createFromFormat('!Y-m-d', $raw);
        if (!$d || $d->format('Y-m-d') !== $raw) {
            $this->errors[$key] = ucfirst($label) . ' must be a valid date.';
            return null;
        }
        return $raw;
    }

    public function oneOf(string $key, string $label, array $allowed): ?string
    {
        $v = (string) ($this->data[$key] ?? '');
        if (!in_array($v, $allowed, true)) {
            $this->errors[$key] = "Choose a {$label}.";
            return null;
        }
        return $v;
    }

    public function bool(string $key): bool
    {
        return filter_var($this->data[$key] ?? false, FILTER_VALIDATE_BOOLEAN);
    }

    public function raw(string $key)
    {
        return $this->data[$key] ?? null;
    }

    public function error(string $key, string $message): void
    {
        $this->errors[$key] = $message;
    }

    /** Stop with a 422 listing every field problem, if there are any. */
    public function check(): void
    {
        if ($this->errors) {
            fail('Some fields need attention.', 422, $this->errors);
        }
    }
}

function valid_password(string $password): ?string
{
    if (strlen($password) < 8) {
        return 'Use at least 8 characters.';
    }
    if (!preg_match('/[A-Za-z]/', $password) || !preg_match('/\d/', $password)) {
        return 'Use a mix of letters and numbers.';
    }
    return null;
}

// ---------------------------------------------------------------- inventory helpers
const STORAGE_LOCATIONS = ['Freezer', 'Chiller', 'Pantry', 'Dry Storage'];

/** Record types that change a stack or in-use item; their amount can be edited. */
const STOCK_RECORD_TYPES = ['restock', 'usage', 'waste', 'adjustment'];

function stock_status(float $onHand, float $reorder, float $target): string
{
    if ($onHand <= 0) return 'out';
    if ($onHand <= $reorder) return 'low';
    if ($target > 0 && $onHand > $target) return 'over';
    return 'ok';
}

function fmt_qty(float $q): string
{
    return rtrim(rtrim(number_format($q, 2, '.', ''), '0'), '.');
}

function fmt_day(?string $ymd): string
{
    return $ymd ? date('M j, Y', strtotime($ymd)) : 'no expiry date';
}

function find_ingredient(int $id, bool $lock = false): array
{
    $st = db()->prepare('SELECT * FROM ingredients WHERE id = ?' . ($lock ? ' FOR UPDATE' : ''));
    $st->execute([$id]);
    $row = $st->fetch();
    if (!$row) {
        fail('That ingredient no longer exists. Refresh the page.', 404);
    }
    return $row;
}

function find_lot(int $id, bool $lock = false): array
{
    $st = db()->prepare(
        'SELECT l.*, i.name, i.unit FROM stock_lots l JOIN ingredients i ON i.id = l.ingredient_id WHERE l.id = ?'
        . ($lock ? ' FOR UPDATE' : '')
    );
    $st->execute([$id]);
    $row = $st->fetch();
    if (!$row) {
        fail('That stack no longer exists. Refresh the page.', 404);
    }
    return $row;
}

function find_in_use(int $id, bool $lock = false): array
{
    $st = db()->prepare(
        'SELECT u.*, i.name, i.unit FROM in_use_items u JOIN ingredients i ON i.id = u.ingredient_id WHERE u.id = ?'
        . ($lock ? ' FOR UPDATE' : '')
    );
    $st->execute([$id]);
    $row = $st->fetch();
    if (!$row) {
        fail('That in-use item no longer exists. Refresh the page.', 404);
    }
    return $row;
}

/**
 * Add a line to the history.
 * $f: ingredient_id, ingredient_name, lot_id, in_use_id, quantity_change, unit, note
 */
function add_record(string $type, ?int $userId, array $f = []): int
{
    db()->prepare(
        'INSERT INTO inventory_records (record_type, user_id, ingredient_id, ingredient_name, lot_id, in_use_id, quantity_change, unit, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )->execute([
        $type, $userId, $f['ingredient_id'] ?? null, $f['ingredient_name'] ?? null, $f['lot_id'] ?? null,
        $f['in_use_id'] ?? null, $f['quantity_change'] ?? null, $f['unit'] ?? null,
        isset($f['note']) && $f['note'] !== '' ? mb_substr($f['note'], 0, 255) : null,
    ]);
    return (int) db()->lastInsertId();
}

/** Set a stack's quantity; it becomes "empty" at zero and "active" again above zero. */
function set_lot_quantity(int $lotId, float $qty): void
{
    $qty = round($qty, 2);
    db()->prepare(
        "UPDATE stock_lots
            SET status = CASE WHEN ? > 0 THEN 'active' WHEN status = 'discarded' THEN 'discarded' ELSE 'empty' END,
                quantity = ?
          WHERE id = ?"
    )->execute([$qty, $qty, $lotId]);
}

/** Set what's left of an in-use item; it closes as "used up" at zero and reopens above zero. */
function set_in_use_left(array $item, float $left, ?int $userId, ?string $closeAs = null): void
{
    $left = round($left, 2);
    if ($left > 0) {
        $status = 'in_use'; $closedAt = null; $closedBy = null;
    } else {
        $status   = $closeAs ?? ($item['status'] === 'in_use' ? 'used_up' : $item['status']);
        $closedAt = $item['closed_at'] ?: date('Y-m-d H:i:s');
        $closedBy = $item['closed_by'] ?: $userId;
    }
    db()->prepare('UPDATE in_use_items SET quantity_left = ?, status = ?, closed_at = ?, closed_by = ? WHERE id = ?')
        ->execute([$left, $status, $closedAt, $closedBy, $item['id']]);
}

/**
 * Put new stock on a stack. Same ingredient + storage place + expiry date
 * goes onto the existing stack; anything else starts a new stack.
 * Returns [lot id, merged?].
 */
function stack_lot(int $ingredientId, float $qty, string $storage, ?string $expiry, ?string $note, int $userId): array
{
    $st = db()->prepare(
        "SELECT id, quantity FROM stock_lots
          WHERE ingredient_id = ? AND status = 'active' AND storage_location = ? AND expiry_date <=> ?
          ORDER BY id LIMIT 1 FOR UPDATE"
    );
    $st->execute([$ingredientId, $storage, $expiry]);
    if ($lot = $st->fetch()) {
        set_lot_quantity((int) $lot['id'], (float) $lot['quantity'] + $qty);
        return [(int) $lot['id'], true];
    }
    db()->prepare(
        'INSERT INTO stock_lots (ingredient_id, quantity, storage_location, expiry_date, notes, created_by) VALUES (?, ?, ?, ?, ?, ?)'
    )->execute([$ingredientId, $qty, $storage, $expiry, $note, $userId]);
    return [(int) db()->lastInsertId(), false];
}

/**
 * Where usage or waste can come from, in the order it is taken:
 * opened items first (soonest "good until"), then stacks (soonest expiry).
 * $source: 'auto', 'lot:ID' or 'use:ID'.
 */
function stock_sources(int $ingredientId, string $source): array
{
    $pdo = db();
    $list = [];
    if ($source === 'auto' || str_starts_with($source, 'use:')) {
        $sql = "SELECT * FROM in_use_items WHERE ingredient_id = ? AND status = 'in_use' AND quantity_left > 0";
        $args = [$ingredientId];
        if ($source !== 'auto') { $sql .= ' AND id = ?'; $args[] = (int) substr($source, 4); }
        $st = $pdo->prepare($sql . ' ORDER BY good_until IS NULL, good_until, opened_at, id FOR UPDATE');
        $st->execute($args);
        foreach ($st->fetchAll() as $r) {
            $list[] = ['kind' => 'in_use', 'row' => $r, 'qty' => (float) $r['quantity_left']];
        }
    }
    if ($source === 'auto' || str_starts_with($source, 'lot:')) {
        $sql = "SELECT * FROM stock_lots WHERE ingredient_id = ? AND status = 'active' AND quantity > 0";
        $args = [$ingredientId];
        if ($source !== 'auto') { $sql .= ' AND id = ?'; $args[] = (int) substr($source, 4); }
        $st = $pdo->prepare($sql . ' ORDER BY expiry_date IS NULL, expiry_date, received_at, id FOR UPDATE');
        $st->execute($args);
        foreach ($st->fetchAll() as $r) {
            $list[] = ['kind' => 'lot', 'row' => $r, 'qty' => (float) $r['quantity']];
        }
    }
    return $list;
}

/**
 * Take an amount out for usage or waste, splitting across sources when needed.
 * Each piece becomes its own history record, so each one can be edited later.
 */
function take_stock(array $ing, float $qty, string $type, string $source, ?string $note, int $userId): int
{
    $sources   = stock_sources((int) $ing['id'], $source);
    $available = round(array_sum(array_column($sources, 'qty')), 2);
    if ($qty > $available) {
        $where = $source === 'auto' ? 'on hand' : ($source[0] === 'l' ? 'in this stack' : 'left in this opened item');
        fail('Not enough stock.', 422, ['quantity' => 'Only ' . fmt_qty($available) . " {$ing['unit']} {$where}."]);
    }
    $left = $qty;
    $pieces = 0;
    foreach ($sources as $s) {
        if ($left <= 0) break;
        $take = round(min($s['qty'], $left), 2);
        if ($take <= 0) continue;
        if ($s['kind'] === 'lot') {
            set_lot_quantity((int) $s['row']['id'], $s['qty'] - $take);
        } else {
            set_in_use_left($s['row'], $s['qty'] - $take, $userId, $type === 'waste' && $s['qty'] - $take <= 0 ? 'discarded' : null);
        }
        add_record($type, $userId, [
            'ingredient_id' => (int) $ing['id'], 'ingredient_name' => $ing['name'],
            'lot_id' => $s['kind'] === 'lot' ? (int) $s['row']['id'] : null,
            'in_use_id' => $s['kind'] === 'in_use' ? (int) $s['row']['id'] : null,
            'quantity_change' => -$take, 'unit' => $ing['unit'],
            'note' => $note ?? ($s['kind'] === 'in_use' ? 'From the opened item' : null),
        ]);
        $left = round($left - $take, 2);
        $pieces++;
    }
    return $pieces;
}

/** Move part of a stack into in-use stock. Total stock stays the same. */
function open_stock(array $ing, string $source, float $qty, string $storage, ?string $goodUntil, ?string $note, int $userId): int
{
    $lots = stock_sources((int) $ing['id'], $source === 'auto' ? 'auto' : $source);
    $lots = array_values(array_filter($lots, fn ($s) => $s['kind'] === 'lot'));
    if (!$lots) {
        fail('There is no sealed stock to open.', 422, ['quantity' => "No sealed {$ing['name']} in storage. Restock first."]);
    }
    $lot = $lots[0];
    if ($qty > $lot['qty']) {
        fail('Not enough in that stack.', 422, ['quantity' => 'Only ' . fmt_qty($lot['qty']) . " {$ing['unit']} in this stack."]);
    }
    set_lot_quantity((int) $lot['row']['id'], $lot['qty'] - $qty);
    $goodUntil = $goodUntil ?: $lot['row']['expiry_date'];
    db()->prepare(
        'INSERT INTO in_use_items (ingredient_id, lot_id, quantity_opened, quantity_left, storage_location, good_until, notes, opened_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )->execute([$ing['id'], $lot['row']['id'], $qty, $qty, $storage, $goodUntil, $note, $userId]);
    $itemId = (int) db()->lastInsertId();
    add_record('opened', $userId, [
        'ingredient_id' => (int) $ing['id'], 'ingredient_name' => $ing['name'], 'lot_id' => (int) $lot['row']['id'],
        'in_use_id' => $itemId, 'quantity_change' => -$qty, 'unit' => $ing['unit'],
        'note' => trim("Kept in {$storage}" . ($goodUntil ? ', good until ' . fmt_day($goodUntil) : '') . ($note ? ". {$note}" : '')),
    ]);
    return $itemId;
}

// ---------------------------------------------------------------- usage forecast
/*
 * Learns how fast each ingredient is used from its history, then predicts when it
 * reaches its reorder point, when it runs out, and how much to order.
 *
 *   - Only "usage" records count. Waste is one-off and restocks add stock.
 *   - Only whole days before today count (today is still going), up to
 *     forecast_history_days (default 28, four weeks).
 *   - Days in the latest week count twice, so the forecast follows changes quickly.
 *   - It needs at least 3 days of history and 2 days with usage. Before that the
 *     ingredient is "learning". With history but no recent use it is "idle".
 *   - Suggested order = forecast_plan_days (default 7) of use, plus whatever is missing
 *     below the reorder point, but never so much that stock goes past the target.
 */
const FORECAST_MIN_DAYS = 3;
const FORECAST_MIN_ACTIVE_DAYS = 2;
const FORECAST_RECENT_DAYS = 7;

function forecast_history_days(): int
{
    return max(FORECAST_RECENT_DAYS, min(90, (int) cfg('forecast_history_days', 28)));
}

function forecast_plan_days(): int
{
    return max(1, min(60, (int) cfg('forecast_plan_days', 7)));
}

/** Usage per ingredient per day ago (1 = yesterday), and how many whole days of history each has. */
function usage_history(): array
{
    $window = forecast_history_days();
    $hist = [];
    foreach (db()->query(
        'SELECT i.id, DATEDIFF(CURDATE(), DATE(LEAST(i.created_at, COALESCE(MIN(r.created_at), i.created_at)))) AS since
           FROM ingredients i LEFT JOIN inventory_records r ON r.ingredient_id = i.id
          GROUP BY i.id, i.created_at'
    ) as $r) {
        $hist[(int) $r['id']] = ['since' => max(0, (int) $r['since']), 'days' => []];
    }
    $st = db()->prepare(
        "SELECT ingredient_id, DATEDIFF(CURDATE(), DATE(created_at)) AS ago, -SUM(quantity_change) AS used
           FROM inventory_records
          WHERE record_type = 'usage' AND ingredient_id IS NOT NULL
            AND created_at >= CURDATE() - INTERVAL ? DAY AND created_at < CURDATE()
          GROUP BY ingredient_id, ago"
    );
    $st->execute([$window]);
    foreach ($st as $r) {
        $id = (int) $r['ingredient_id'];
        if (isset($hist[$id])) {
            $hist[$id]['days'][(int) $r['ago']] = (float) $r['used'];
        }
    }
    return $hist;
}

/**
 * The forecast for one ingredient row from v_ingredient_stock.
 * $hist is this ingredient's entry from usage_history().
 */
function forecast(array $row, array $hist): array
{
    $window = forecast_history_days();
    $plan   = forecast_plan_days();
    $days   = min($window, $hist['since'] ?? 0);           // whole days we can learn from
    $recentDays = min(FORECAST_RECENT_DAYS, $days);

    $used = $recent = 0.0;
    $active = 0;
    foreach ($hist['days'] ?? [] as $ago => $u) {
        if ($ago < 1 || $ago > $days || $u <= 0) continue;
        $used += $u;
        $active++;
        if ($ago <= $recentDays) $recent += $u;
    }
    $base = [
        'state' => 'learning', 'daily' => null, 'days_left' => null, 'runs_out' => null,
        'low_in' => null, 'low_on' => null, 'low_soon' => false, 'order' => null,
        'history_days' => $days, 'active_days' => $active,
    ];
    if ($days >= FORECAST_MIN_DAYS && $active === 0) {
        return ['state' => 'idle', 'daily' => 0.0] + $base;
    }
    if ($days < FORECAST_MIN_DAYS || $active < FORECAST_MIN_ACTIVE_DAYS) {
        return $base;
    }

    // Weighted average: each day of the latest week counts twice.
    //   (2 × recent + (used − recent)) / (2 × recentDays + (days − recentDays))
    $daily   = ($used + $recent) / ($days + $recentDays);
    $onHand  = max(0.0, (float) $row['quantity_on_hand']);
    $reorder = (float) $row['reorder_point'];
    $target  = (float) $row['target_stock'];

    $daysLeft = $onHand / $daily;
    $lowIn    = $onHand > $reorder ? ($onHand - $reorder) / $daily : 0.0;
    $today    = new DateTimeImmutable('today');
    $dateIn   = fn (float $d) => $today->modify('+' . (int) floor($d) . ' day')->format('Y-m-d');

    // a week (the plan days) of use, plus whatever is missing below the reorder point
    $need = $daily * $plan + max(0.0, $reorder - $onHand);
    if ($target > 0) {
        $need = min($need, $target - $onHand);              // never order past the target
    }

    return [
        'state'     => 'ok',
        'daily'     => round($daily, 3),
        'days_left' => round($daysLeft, 1),
        'runs_out'  => $dateIn($daysLeft),
        'low_in'    => round($lowIn, 1),
        'low_on'    => $dateIn($lowIn),
        // in range today, but the forecast says it reaches the reorder point within the plan window
        'low_soon'  => $onHand > $reorder && $lowIn < $plan,
        'order'     => round(max(0.0, $need), 2),
    ] + $base;
}

/** Forecasts for many v_ingredient_stock rows, keyed by ingredient id. */
function forecasts(array $rows): array
{
    $hist = usage_history();
    $out = [];
    foreach ($rows as $r) {
        $out[(int) $r['id']] = forecast($r, $hist[(int) $r['id']] ?? ['since' => 0, 'days' => []]);
    }
    return $out;
}

// ---------------------------------------------------------------- accounts
/** Shared by sign-up (auth.php) and "Create user" (users.php). */
/**
 * Check a new account. The sign-up page asks only for name, email and password
 * ($askUsername = false): a username is then made from the email (e.g. "ken.mori" from
 * ken.mori@gmail.com). Admins adding someone on the Team page still choose one.
 */
function validate_new_account(Input $in, bool $askUsername = true): array
{
    $name     = $in->text('full_name', 'full name', 100);
    $username = $askUsername ? $in->text('username', 'username', 30) : null;
    $email    = $in->text('email', 'email', 120);
    $pass     = (string) $in->raw('password');
    $confirm  = (string) $in->raw('confirm_password');

    if ($username !== null && !preg_match('/^[A-Za-z0-9._]{3,30}$/', $username)) {
        $in->error('username', 'Use 3–30 letters, numbers, dots or underscores.');
    }
    if ($email !== null && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
        $in->error('email', 'Enter a valid email address.');
    }
    if ($msg = valid_password($pass)) {
        $in->error('password', $msg);
    } elseif ($in->has('confirm_password') && $pass !== $confirm) {
        $in->error('confirm_password', 'Passwords do not match.');
    }

    if ($username !== null && !isset($in->errors['username'])) {
        $st = db()->prepare('SELECT 1 FROM users WHERE username = ?');
        $st->execute([$username]);
        if ($st->fetchColumn()) {
            $in->error('username', 'That username is taken.');
        }
    }
    if ($email !== null && !isset($in->errors['email'])) {
        $st = db()->prepare('SELECT 1 FROM users WHERE email = ?');
        $st->execute([$email]);
        if ($st->fetchColumn()) {
            $in->error('email', 'An account already uses this email.');
        }
    }
    $in->check();

    if (!$askUsername) {
        $username = username_from_email($email);
    }
    return ['full_name' => $name, 'username' => $username, 'email' => strtolower($email), 'password' => $pass];
}

/** "Ken.Mori+work@gmail.com" -> "ken.mori", or "ken.mori2" if that is taken. */
function username_from_email(string $email): string
{
    $base = strtolower(preg_replace('/[^A-Za-z0-9._]/', '', strstr($email, '@', true) ?: $email));
    $base = trim(substr($base, 0, 26), '.');
    if (strlen($base) < 3) {
        $base = str_pad($base, 3, '0');
    }
    $st = db()->prepare('SELECT 1 FROM users WHERE username = ?');
    for ($n = 1, $name = $base; ; $name = $base . ++$n) {
        $st->execute([$name]);
        if (!$st->fetchColumn()) {
            return $name;
        }
    }
}
