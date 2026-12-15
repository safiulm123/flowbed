<?php
// Tiny router. Run: php -S 0.0.0.0:4101 -t public public/index.php
ini_set('display_errors', '0');
require __DIR__ . '/../lib/core.php';
require __DIR__ . '/../lib/logic.php';
require __DIR__ . '/../lib/pages.php';
require __DIR__ . '/../lib/render.php';

const COOKIE = 'fb_php';
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) ?: '/';
$method = $_SERVER['REQUEST_METHOD'];
$token = getenv('FLOWBED_TRUTH_TOKEN') ?: 'flowbed-truth';
$isUi = isset($_SERVER['HTTP_HX_REQUEST']) || isset($_SERVER['HTTP_X_FLOWBED_UI']) || ($_SERVER['HTTP_SEC_FETCH_MODE'] ?? '') === 'navigate';

function send(string $body, int $status = 200, string $type = 'text/html; charset=utf-8'): void {
    http_response_code($status);
    header("Content-Type: $type");
    echo $body;
}

function go(string $to): void {
    header("Location: $to", true, 303);
}

function not_found_model(): array {
    return ['title' => 'Not found', 'blocks' => [['t' => 'text', 'text' => msg('not_found')]]];
}

function login_page(?string $message = null, int $status = 200): void {
    $model = ['title' => 'Log in', 'blocks' => [form_block('Your account', '/login', 'Log in', [
        field('email', 'Email', 'email'), field('password', 'Password', 'password')])]];
    send(render_page(null, $model, $message, true), $status);
}

ensure_db();

if (str_starts_with($path, '/__truth/') && $method === 'GET') {
    if (($_GET['token'] ?? '') !== $token) {
        send('Forbidden', 403);
    } elseif ($path === '/__truth/bugs') {
        send(json_encode(['bugs' => active_bugs()]), 200, 'application/json');
    } elseif ($path === '/__truth/state') {
        send(truth(new Db()), 200, 'application/json');
    } else {
        send('Not found', 404);
    }
    return;
}
if ($path === '/__reset' && $method === 'POST') {
    reset_db();
    send('{"ok":true}', 200, 'application/json');
    return;
}

$db = new Db();
$sid = (string) ($_COOKIE[COOKIE] ?? '');
function current_user(Db $db, string $sid): ?array {
    $u = $db->one('SELECT u.*, s.flash, s.flash_error FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?', $sid);
    return $u && ($u['active'] || bug_on('B03')) ? $u : null;
}

if ($path === '/login' && $method === 'POST') {
    $u = $db->one('SELECT * FROM users WHERE lower(email)=lower(?) AND password=? ORDER BY id',
        trim(val($_POST, 'email')), val($_POST, 'password'));
    if (!$u || !($u['active'] || bug_on('B03'))) {
        login_page(msg('login_failed'), $isUi ? 200 : 403);
        return;
    }
    $new = bin2hex(random_bytes(24));
    $db->insert('sessions', ['token' => $new, 'user_id' => $u['id']]);
    setcookie(COOKIE, $new, ['path' => '/', 'httponly' => true, 'samesite' => 'Lax']);
    go('/');
    return;
}
if ($path === '/logout' && $method === 'POST') {
    $db->run('DELETE FROM sessions WHERE token=?', $sid);
    setcookie(COOKIE, '', ['path' => '/', 'expires' => 1]);
    go('/login');
    return;
}

$u = current_user($db, $sid);

if ($method === 'GET') {
    if ($path === '/login') {
        login_page();
        return;
    }
    if (!$u) {
        go('/login');
        return;
    }
    $model = page($db, $u, $path);
    if ($u['flash'] !== null) {
        $db->run('UPDATE sessions SET flash=NULL, flash_error=NULL WHERE token=?', $sid);
    }
    send(render_page($u, $model ?? not_found_model(), $u['flash'], (bool) $u['flash_error']), $model ? 200 : 404);
    return;
}

[$status, $message, $target] = perform($db, $u, $path, $_POST);
if ($status === 404) {
    send($message, 404);
    return;
}
$u = current_user($db, $sid);
if (!$u) {
    if ($isUi) {
        go('/login');
    } else {
        login_page($message, $status);
    }
    return;
}
$here = parse_url($_SERVER['HTTP_REFERER'] ?? '', PHP_URL_PATH) ?: '/';
if ($status === 303) {
    // Row and detail actions stay where they were; create forms move to the list.
    $where = str_ends_with($here, '/new') || $here === '/login' ? $target : $here;
    if ($isUi) {
        $db->run('UPDATE sessions SET flash=?, flash_error=0 WHERE token=?', $message, $sid);
        go(page($db, $u, $where) ? $where : '/');
    } else {
        go($target);
    }
    return;
}
if ($isUi) {
    $db->run('UPDATE sessions SET flash=?, flash_error=1 WHERE token=?', $message, $sid);
    go($here);
    return;
}
send(render_page($u, page($db, $u, $here) ?? dashboard($db, $u), $message, true), $status);
