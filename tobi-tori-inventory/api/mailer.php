<?php
/**
 * Sends plain-text email through an SMTP server (for example Gmail),
 * using the "mail" settings in config.php. No extra libraries needed.
 *
 *   mail_ready()                     true when the mail settings are filled in
 *   send_mail($to, $toName, $subject, $text, $cc)
 *                                    sends one email, or throws MailError with a
 *                                    message a person can act on
 *
 * Used by the Notify supplier page and by "Forgot password" reset codes.
 */
declare(strict_types=1);

final class MailError extends RuntimeException {}

function mail_settings(): array
{
    return array_replace([
        'host' => '', 'port' => 587, 'secure' => 'tls', 'username' => '', 'password' => '',
        'from_email' => '', 'from_name' => 'Tobi Tori Japanese Cuisine', 'verify_peer' => true, 'timeout' => 20,
    ], (array) cfg('mail', []));
}

function mail_ready(): bool
{
    $m = mail_settings();
    return trim((string) $m['host']) !== '' && filter_var($m['from_email'], FILTER_VALIDATE_EMAIL) !== false;
}

/** "=?UTF-8?B?...?=" for names and subjects that may hold accents or dashes. */
function mail_header_text(string $s): string
{
    $s = trim(preg_replace('/[\r\n]+/', ' ', $s));
    return preg_match('/[^\x20-\x7E]/', $s) ? '=?UTF-8?B?' . base64_encode($s) . '?=' : $s;
}

function mail_address(string $email, string $name = ''): string
{
    $name = trim(str_replace(['"', '\\'], '', $name));
    return $name === '' ? "<{$email}>" : mail_header_text($name) . " <{$email}>";
}

/**
 * @param string[] $cc extra people who get a copy
 */
function send_mail(string $to, string $toName, string $subject, string $text, array $cc = []): void
{
    $m = mail_settings();
    if (!mail_ready()) {
        throw new MailError('Email sending is not set up yet. Fill in the "mail" settings in api/config.php.');
    }
    foreach (array_merge([$to], $cc) as $addr) {
        if (!filter_var($addr, FILTER_VALIDATE_EMAIL)) {
            throw new MailError("“{$addr}” is not a valid email address.");
        }
    }

    $host    = (string) $m['host'];
    $port    = (int) $m['port'];
    $secure  = strtolower((string) $m['secure']);            // tls | ssl | none
    $context = stream_context_create(['ssl' => [
        'verify_peer' => (bool) $m['verify_peer'], 'verify_peer_name' => (bool) $m['verify_peer'],
        'allow_self_signed' => !$m['verify_peer'], 'peer_name' => $host,
    ]]);
    $target = ($secure === 'ssl' ? 'ssl://' : 'tcp://') . "{$host}:{$port}";

    $errno = 0; $errstr = '';
    $smtp = @stream_socket_client($target, $errno, $errstr, (float) $m['timeout'], STREAM_CLIENT_CONNECT, $context);
    if (!$smtp) {
        throw new MailError("Could not reach the mail server {$host}:{$port}. Check the internet connection and the mail settings in api/config.php.");
    }
    stream_set_timeout($smtp, (int) $m['timeout']);

    // Read one SMTP reply (it may run over several lines: "250-..." then "250 ...").
    $read = function () use ($smtp): array {
        $lines = '';
        while (($line = fgets($smtp, 1024)) !== false) {
            $lines .= $line;
            if (strlen($line) < 4 || $line[3] === ' ') break;
        }
        if ($lines === '') {
            throw new MailError('The mail server stopped answering.');
        }
        return [(int) substr($lines, 0, 3), trim($lines)];
    };
    $send = function (string $cmd, array $ok, string $problem) use ($smtp, $read): string {
        fwrite($smtp, $cmd . "\r\n");
        [$code, $reply] = $read();
        if (!in_array($code, $ok, true)) {
            throw new MailError($problem . ' (mail server said: ' . $reply . ')');
        }
        return $reply;
    };

    try {
        [$code, $hello] = $read();
        if ($code !== 220) throw new MailError("The mail server did not greet us properly ({$hello}).");
        $me = preg_replace('/[^A-Za-z0-9.-]/', '', gethostname() ?: 'localhost') ?: 'localhost';
        $send("EHLO {$me}", [250], 'The mail server refused the greeting.');

        if ($secure === 'tls') {
            $send('STARTTLS', [220], 'The mail server does not allow a secure (TLS) connection on this port.');
            $crypto = STREAM_CRYPTO_METHOD_TLS_CLIENT;
            if (defined('STREAM_CRYPTO_METHOD_TLSv1_2_CLIENT')) $crypto |= STREAM_CRYPTO_METHOD_TLSv1_2_CLIENT;
            if (defined('STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT')) $crypto |= STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT;
            if (!@stream_socket_enable_crypto($smtp, true, $crypto)) {
                throw new MailError('Could not start a secure connection with the mail server. Check the host and port, and that PHP\'s openssl extension is turned on in XAMPP.');
            }
            $send("EHLO {$me}", [250], 'The mail server refused the greeting after TLS.');
        }

        if ((string) $m['username'] !== '') {
            $send('AUTH LOGIN', [334], 'The mail server does not accept a login.');
            $send(base64_encode((string) $m['username']), [334], 'The mail server refused the username.');
            $pass = (string) $m['password'];
            if (stripos($host, 'gmail') !== false) $pass = str_replace(' ', '', $pass);   // App Passwords are shown with spaces
            $send(base64_encode($pass), [235],
                'The mail server refused the login. For Gmail, use a 16-letter App Password, not your normal password');
        }

        $from = (string) $m['from_email'];
        $send("MAIL FROM:<{$from}>", [250], 'The mail server refused the sender address.');
        foreach (array_merge([$to], $cc) as $addr) {
            $send("RCPT TO:<{$addr}>", [250, 251], "The mail server refused the address {$addr}.");
        }
        $send('DATA', [354], 'The mail server refused the message.');

        $domain  = substr(strrchr($from, '@') ?: '@localhost', 1);
        $headers = [
            'Date: ' . date('r'),
            'From: ' . mail_address($from, (string) $m['from_name']),
            'To: ' . mail_address($to, $toName),
        ];
        if ($cc) $headers[] = 'Cc: ' . implode(', ', array_map(fn ($a) => "<{$a}>", $cc));
        $headers = array_merge($headers, [
            'Subject: ' . mail_header_text($subject),
            'Message-ID: <' . bin2hex(random_bytes(12)) . '@' . $domain . '>',
            'MIME-Version: 1.0',
            'Content-Type: text/plain; charset=UTF-8',
            'Content-Transfer-Encoding: base64',
        ]);
        $text = str_replace(["\r\n", "\r"], "\n", $text);
        $body = chunk_split(base64_encode(str_replace("\n", "\r\n", $text)), 76, "\r\n");
        // base64 never starts a line with ".", so no dot-stuffing is needed
        $send(implode("\r\n", $headers) . "\r\n\r\n" . $body . '.', [250], 'The mail server did not accept the message.');
        fwrite($smtp, "QUIT\r\n");
    } finally {
        fclose($smtp);
    }
}
