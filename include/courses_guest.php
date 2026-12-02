<?php
# Оплата курса гостем без регистрации (ideav/courses#214).
#
# POST courses-pay.php (course, email, phone, agree, smart-token) → Cg_start():
#   1) капча Яндекса, согласие, почта, телефон (по желанию) — до любой записи;
#   2) почта уже есть в кабинете my (логином или полем Email) → exists: портал просит войти —
#      иначе любой, указав чужую почту, вошёл бы в чужой кабинет;
#   3) новая почта: пользователь my (логин = почта, роль user, пароль генерируем; личную базу не
#      создаём), вход в my тем же паролем → куки idb_my/idbs_my браузеру, гостевая idb_courses
#      сбрасывается, и портал при следующем открытии входит через кабинет (Sso_login_my находит
#      my<N>); письмо с логином и паролем; пользователь courses my<N> с ролью «Ученик»;
#      ссылка Точки на него — дальше обычный путь Cp_payment_link и вебхук.
#
# Конфиг (courses-pay.json): my_admin_token — мастер-токен базы my (Admin_token("my")),
# captcha_server_key — серверный ключ SmartCaptcha, smtp {host, port, user, password, from},
# student_role (541 «Ученик» в courses), my_user_role (164 «user» в my).

# Реквизиты таблицы «Пользователь» (18) — общие для баз платформы (метаданные my и courses).
const CG_REQ_ROLE = 115, CG_REQ_EMAIL = 41, CG_REQ_PHONE = 30, CG_REQ_PASSWORD = 20, CG_REQ_AFF = 1012;

function Cg_err($code){ return array('json' => array('error' => $code), 'cookies' => array()); }

function Cg_email($v){
    $e = strtolower(trim((string)$v));
    return (strlen($e) <= 120 && filter_var($e, FILTER_VALIDATE_EMAIL)) ? $e : null;
}

# '' — телефона нет; null — мусор; иначе +7XXXXXXXXXX / +<цифры>
function Cg_phone($v){
    $v = trim((string)$v);
    if ($v === '') return '';
    if (!preg_match('/^[0-9+()\s.-]{5,25}$/', $v)) return null;
    $d = preg_replace('/\D/', '', $v);
    if (strlen($d) === 11 && $d[0] === '8') $d = '7' . substr($d, 1);
    if (strlen($d) === 10) $d = '7' . $d;
    return (strlen($d) >= 10 && strlen($d) <= 15) ? '+' . $d : null;
}

function Cg_password(){
    $abc = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    $p = '';
    for ($i = 0; $i < 12; $i++) $p .= $abc[random_int(0, strlen($abc) - 1)];
    return $p;
}

function Cg_captcha_ok($cfg, $token, $ip){
    if (!is_string($token) || $token === '' || empty($cfg['captcha_server_key'])) return false;
    try {
        list($code, $res) = Cp_http($cfg, 'POST', 'https://smartcaptcha.yandexcloud.net/validate',
            array('Content-Type: application/x-www-form-urlencoded'),
            http_build_query(array('secret' => $cfg['captcha_server_key'], 'token' => $token, 'ip' => (string)$ip)));
    } catch (Exception $e) { return false; }
    $d = json_decode($res, true);
    if ($code !== 200 || !is_array($d) || ($d['status'] ?? '') !== 'ok') return false;
    $host = parse_url($cfg['site'], PHP_URL_HOST);
    return empty($d['host']) || $d['host'] === $host;
}

function Cg_db_get($cfg, $db, $token, $path){
    return Cp_json($cfg, 'GET', rtrim($cfg['site'], '/') . '/' . $db . '/' . $path, array('Cookie: idb_' . $db . '=' . $token));
}

# Новая запись «Пользователь» в базе $db от админа: $fields — [id реквизита => значение]
function Cg_db_new_user($cfg, $db, $token, $login, $fields){
    $x = Cg_db_get($cfg, $db, $token, 'xsrf?JSON');
    $p = array('_xsrf' => isset($x['_xsrf']) ? $x['_xsrf'] : '', 't18' => $login);
    foreach ($fields as $k => $v) $p['t' . $k] = (string)$v;
    $d = Cp_json($cfg, 'POST', rtrim($cfg['site'], '/') . '/' . $db . '/_m_new/18?JSON&up=1',
        array('Cookie: idb_' . $db . '=' . $token, 'Content-Type: application/x-www-form-urlencoded'), http_build_query($p));
    $id = isset($d['id']) ? $d['id'] : (isset($d['obj']) ? $d['obj'] : null);
    if (!preg_match('/^\d+$/', (string)$id)) throw new Exception('courses-guest: нет id нового пользователя ' . $db);
    return (string)$id;
}

# Почта уже в my: логином или в любом поле записи (Email у входа через Яндекс)
function Cg_my_known($cfg, $email){
    foreach (array('F_18', 'F_' . CG_REQ_EMAIL) as $f) {
        foreach (Cg_db_get($cfg, 'my', $cfg['my_admin_token'], 'object/18/?JSON_OBJ&LIMIT=0,20&' . $f . '=' . rawurlencode($email)) as $r)
            foreach ((isset($r['r']) && is_array($r['r']) ? $r['r'] : array()) as $v)
                if (is_string($v) && strtolower(trim($v)) === $email) return true;
    }
    return false;
}

function Cg_mail_text($cfg, $email, $pwd, $course){
    $site = rtrim($cfg['site'], '/');
    return "Здравствуйте!\n\n"
        . "Для оплаты курса «" . $course['title'] . "» на ideav.ru создана ваша учётная запись. "
        . "После оплаты курс откроется в ней.\n\n"
        . "Логин: $email\nПароль: $pwd\n\n"
        . "Вход: $site/courses/ — кнопка «Войти по почте». Пароль можно сменить в личном кабинете $site/my\n\n"
        . "Если вы не оформляли оплату на ideav.ru, просто не отвечайте на это письмо.\n";
}

function Cg_mime($s){ return '=?UTF-8?B?' . base64_encode($s) . '?='; }

# Письмо через SMTP кабинета (как smtpmail ядра: EHLO, AUTH LOGIN, base64-тело). В тестах — $cfg['mailer'].
function Cg_send_mail($cfg, $to, $subject, $text){
    if (!empty($cfg['mailer'])) return call_user_func($cfg['mailer'], $cfg, $to, $subject, $text);
    $s = isset($cfg['smtp']) ? $cfg['smtp'] : array();
    if (empty($s['host']) || empty($s['user'])) throw new Exception('courses-guest: нет smtp в конфиге');
    $helo = parse_url($cfg['site'], PHP_URL_HOST);
    $sock = @fsockopen($s['host'], (int)($s['port'] ?? 25), $errno, $errstr, 20);
    if (!$sock) throw new Exception("smtp: $errstr");
    stream_set_timeout($sock, 20);
    $read = function($want) use ($sock){
        $line = ''; $last = '';
        while (($l = fgets($sock, 1024)) !== false) { $last = $l; if (strlen($l) < 4 || $l[3] === ' ') break; }
        if (substr($last, 0, 3) !== $want) throw new Exception('smtp: ждали ' . $want . ', пришло ' . trim($last));
    };
    try {
        $read('220');
        fwrite($sock, "EHLO $helo\r\n"); $read('250');
        fwrite($sock, "AUTH LOGIN\r\n"); $read('334');
        fwrite($sock, base64_encode($s['user']) . "\r\n"); $read('334');
        fwrite($sock, base64_encode((string)($s['password'] ?? '')) . "\r\n"); $read('235');
        fwrite($sock, "MAIL FROM: <{$s['user']}>\r\n"); $read('250');
        fwrite($sock, "RCPT TO: <$to>\r\n"); $read('250');
        fwrite($sock, "DATA\r\n"); $read('354');
        $msg = "Date: " . date('r') . "\r\n"
            . "Message-ID: <" . str_replace('.', '', uniqid('', true)) . "@$helo>\r\n"
            . "Subject: " . Cg_mime($subject) . "\r\n"
            . "From: " . Cg_mime($s['from'] ?? 'ideav.ru') . " <{$s['user']}>\r\n"
            . "To: <$to>\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=\"utf-8\"\r\n"
            . "Content-Transfer-Encoding: base64\r\n\r\n" . chunk_split(base64_encode($text), 76, "\r\n");
        fwrite($sock, $msg . ".\r\n"); $read('250');
        fwrite($sock, "QUIT\r\n");
    } finally { fclose($sock); }
    return true;
}

# Куки сессии my для браузера: срок — из токена s.<срок>.<секрет>, не дольше 30 дней
function Cg_session_cookies($token){
    $exp = preg_match('/^s\.(\d+)\./', $token, $m) ? min((int)$m[1], time() + 30 * 86400) : 0;
    return array(
        array('name' => 'idb_my', 'value' => $token, 'expires' => $exp, 'httponly' => true),
        array('name' => 'idbs_my', 'value' => '1', 'expires' => $exp, 'httponly' => false),
        array('name' => 'idb_courses', 'value' => '', 'expires' => time() - 3600, 'httponly' => true),
        array('name' => 'idbs_courses', 'value' => '', 'expires' => time() - 3600, 'httponly' => false),
    );
}

# $post — поля формы, $cookies — куки запроса (_aff), $ip — адрес гостя.
# Возвращает ['json' => ответ порталу ({redirect} или {error}), 'cookies' => [куки браузеру]].
function Cg_start($cfg, $post, $cookies, $ip){
    $code = isset($post['course']) ? (string)$post['course'] : '';
    $email = Cg_email(isset($post['email']) ? $post['email'] : '');
    $phone = Cg_phone(isset($post['phone']) ? $post['phone'] : '');
    if (!$email) return Cg_err('email');
    if ($phone === null) return Cg_err('phone');
    if (empty($post['agree'])) return Cg_err('agree');
    $course = Cp_course($cfg, $code);
    if (!$course) return Cg_err('course');
    if (!Cg_captcha_ok($cfg, isset($post['smart-token']) ? $post['smart-token'] : '', $ip)) return Cg_err('captcha');
    if (empty($cfg['my_admin_token'])) { Cp_log($cfg, 'guest_failed', array('error' => 'нет my_admin_token')); return Cg_err('pay'); }

    $cookiesOut = array();
    $step = 'check';
    try {
        if (Cg_my_known($cfg, $email)) { Cp_log($cfg, 'guest_exists', array('course' => $code)); return Cg_err('exists'); }
        $pwd = Cg_password();
        $f = array(CG_REQ_EMAIL => $email, CG_REQ_ROLE => (string)($cfg['my_user_role'] ?? 164), CG_REQ_PASSWORD => $pwd);
        if ($phone !== '') $f[CG_REQ_PHONE] = $phone;
        if (isset($cookies['_aff']) && preg_match('/^\d{1,12}$/', (string)$cookies['_aff'])) $f[CG_REQ_AFF] = $cookies['_aff'];
        $step = 'my_user';
        $myId = Cg_db_new_user($cfg, 'my', $cfg['my_admin_token'], $email, $f);
        $step = 'my_auth';
        $a = Cp_json($cfg, 'POST', rtrim($cfg['site'], '/') . '/my/auth?JSON', array('Content-Type: application/x-www-form-urlencoded'),
            http_build_query(array('login' => $email, 'pwd' => $pwd)));
        if (empty($a['token']) || !preg_match('/^[A-Za-z0-9._-]{8,200}$/', $a['token'])) throw new Exception('вход в my без токена');
        $cookiesOut = Cg_session_cookies($a['token']);
        $step = 'mail';
        try { Cg_send_mail($cfg, $email, 'Ваш вход в курсы ideav.ru', Cg_mail_text($cfg, $email, $pwd, $course)); }
        catch (Exception $e) { Cp_log($cfg, 'guest_mail_failed', array('my' => $myId, 'error' => $e->getMessage())); }
        $step = 'courses_user';
        $c = array(CG_REQ_EMAIL => $email, CG_REQ_ROLE => (string)($cfg['student_role'] ?? 541));
        if ($phone !== '') $c[CG_REQ_PHONE] = $phone;
        $uid = Cg_db_new_user($cfg, 'courses', $cfg['admin_token'], 'my' . $myId, $c);
        Cp_log($cfg, 'guest_user', array('my' => $myId, 'user' => $uid, 'course' => $code));
    } catch (Exception $e) {
        Cp_log($cfg, 'guest_failed', array('step' => $step, 'course' => $code, 'error' => $e->getMessage()));
        return array('json' => array('error' => 'pay'), 'cookies' => $cookiesOut);
    }
    $r = Cp_payment_link($cfg, $uid, 'my' . $myId, $course, $code, '', $email);
    return array('json' => isset($r['error']) ? array('error' => $r['error'], 'redirect' => $r['redirect']) : array('redirect' => $r['redirect']),
        'cookies' => $cookiesOut);
}
