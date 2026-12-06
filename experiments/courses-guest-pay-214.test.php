<?php
# Оплата курса гостем без регистрации (ideav/courses#214, решения владельца в чате 02.12.2026:
# телефон по желанию; новая почта — вход сразу и письмо с паролем вдогонку; уже известная почта —
# войти; учётка my без личной базы).
# Мерка: Cg_start (include/courses_guest.php) с подменённой сетью (капча Яндекса, API баз my и
# courses, Точка) и почтой.
#   1) без капчи, согласия или с битой почтой — ничего не создаём и не пишем;
#   2) почта уже есть в my (логином или полем Email) — ответ exists, пользователя и сессии нет;
#   3) новая почта — пользователь my (логин = почта, Email, Phone, Role user, Password, Aff из куки),
#      пользователь courses my<N> с ролью «Ученик», вход в my → куки idb_my/idbs_my браузеру,
#      гостевая idb_courses сброшена, письмо с логином и тем же паролем, ссылка Точки на my<N>;
#   4) телефон необязателен, мусор в телефоне не пишется;
#   5) пароль не попадает в журнал.

require __DIR__ . '/../include/courses_pay.php';
require __DIR__ . '/../include/courses_guest.php';

$failures = 0;
function expect($cond, $name){
    global $failures;
    if($cond){ echo "PASS: $name\n"; } else { echo "FAIL: $name\n"; $failures++; }
}
function rrmdir($d){
    if(!is_dir($d)) return;
    foreach(scandir($d) as $f) if($f !== '.' && $f !== '..') { $p = "$d/$f"; is_dir($p) ? rrmdir($p) : unlink($p); }
    rmdir($d);
}

$root = sys_get_temp_dir() . '/cg214-' . getmypid();
rrmdir($root);
mkdir("$root/content/adept-0123456789abcdef0123456789abcdef", 0777, true);
file_put_contents("$root/content/courses.json", json_encode(array('courses' => array(
    array('code' => 'adept', 'title' => 'Адепт', 'free' => false, 'price' => 9900)))));
file_put_contents("$root/schema.json", json_encode(array('tables' => array(
    'Доступ' => array('id' => 535, 'req' => array('Пользователь' => 536, 'Курс' => 537, 'Ключ' => 538, 'Основание' => 539, 'Дата и время' => 540)),
    'Оплата' => array('id' => 474, 'req' => array('Пользователь' => 526, 'Курс' => 527, 'Сумма' => 529, 'Дата' => 530, 'Возврат' => 532, 'Номер' => 534)),
)), JSON_UNESCAPED_UNICODE));

$net = null;
function reset_net(){
    global $net;
    $net = array('captcha' => 'ok', 'my_users' => array(array('i' => 7, 'r' => array('old@example.com', '164:user', 'old@example.com'))),
        'writes' => array(), 'auth' => array(), 'tochka' => array(), 'mail' => array(), 'calls' => array());
}
function fake_http($method, $url, $headers, $body){
    global $net;
    $path = parse_url($url, PHP_URL_PATH); parse_str((string)parse_url($url, PHP_URL_QUERY), $q);
    $net['calls'][] = "$method $path";
    if(strpos($url, 'smartcaptcha.yandexcloud.net') !== false){
        parse_str($body, $f);
        return array(200, json_encode(array('status' => ($f['token'] ?? '') === 'GOOD' && $f['secret'] === 'CAPTCHA-SECRET' ? $net['captcha'] : 'failed', 'host' => 'ideav.ru')));
    }
    if(strpos($url, 'enter.tochka.com') !== false){
        $net['tochka'][] = json_decode($body, true);
        return array(200, json_encode(array('Data' => array('operationId' => 'op-g1', 'paymentLink' => 'https://merch.securepaytb.ru/order/?uuid=op-g1'))));
    }
    $admin = false;
    foreach($headers as $h) if(preg_match('/^Cookie: idb_(my|courses)=(MYADMIN|ADMIN)$/', $h)) $admin = true;
    if($path === '/my/object/18/'){
        if(!$admin) return array(401, '[{"error":"no"}]');
        $out = array();
        foreach($net['my_users'] as $u){
            if(isset($q['F_18']) && strtolower($u['r'][0]) !== strtolower($q['F_18'])) continue;
            if(isset($q['F_41']) && strtolower($u['r'][2]) !== strtolower($q['F_41'])) continue;
            $out[] = $u;
        }
        return array(200, json_encode($out));
    }
    if(preg_match('~^/(my|courses)/xsrf$~', $path, $m)) return array(200, json_encode(array('_xsrf' => 'X-' . $m[1], 'user' => 'admin', 'role' => 'admin', 'id' => 0)));
    if(preg_match('~^/(my|courses)/_m_new/18$~', $path, $m)){
        if(!$admin) return array(200, '[{"error":"нет доступа"}]');
        parse_str($body, $f);
        $id = $m[1] === 'my' ? 300100 : 4200;
        $net['writes'][] = array('db' => $m[1], 'fields' => $f);
        if($m[1] === 'my') $net['my_users'][] = array('i' => $id, 'r' => array($f['t18'], '164:user', $f['t41']));
        return array(200, json_encode(array('id' => $id)));
    }
    if($path === '/my/auth'){
        parse_str($body, $f);
        $net['auth'][] = $f;
        $w = null; foreach($net['writes'] as $x) if($x['db'] === 'my') $w = $x['fields'];
        if($w && $f['login'] === $w['t18'] && $f['pwd'] === $w['t20'])
            return array(200, json_encode(array('_xsrf' => 'UX', 'token' => 's.' . (time() + 86400) . '.SECRET', 'id' => '300100', 'msg' => '')));
        return array(401, '{"error":"wrong"}');
    }
    if($path === '/courses/object/535/') return array(200, '[]');
    if($path === '/courses/object/18/') return array(200, '[]');
    return array(404, 'not found: ' . $url);
}
function fake_mail($cfg, $to, $subject, $text){ global $net; $net['mail'][] = compact('to', 'subject', 'text'); return true; }

$cfg = array(
    'site' => 'https://ideav.ru', 'tochka_token' => 'TT', 'customer_code' => 'C', 'merchant_id' => 'M',
    'admin_token' => 'ADMIN', 'my_admin_token' => 'MYADMIN', 'captcha_server_key' => 'CAPTCHA-SECRET',
    'store_dir' => "$root/orders", 'content_dir' => "$root/content", 'schema_file' => "$root/schema.json",
    'supplier' => array('phone' => '+70000000000', 'name' => 'АО ИНТЕГРАМ', 'taxCode' => '9716002710'), 'tax_system' => 'usn_income',
    'http' => 'fake_http', 'mailer' => 'fake_mail', 'log' => "$root/pay.log",
);
$ok = array('course' => 'adept', 'email' => ' New.Student@Example.com ', 'phone' => '+7 (912) 345-67-89', 'agree' => '1', 'smart-token' => 'GOOD');
$writes = function($db){ global $net; return array_values(array_filter($net['writes'], function($w) use ($db){ return $w['db'] === $db; })); };

# 1) отказы до записи
foreach(array(
    'капча не пройдена' => array('smart-token' => 'BAD', '_err' => 'captcha'),
    'без согласия' => array('agree' => '', '_err' => 'agree'),
    'битая почта' => array('email' => 'not-an-email', '_err' => 'email'),
    'бесплатный/неизвестный курс' => array('course' => 'zzz', '_err' => 'course'),
) as $name => $over){
    reset_net();
    $err = $over['_err']; unset($over['_err']);
    $r = Cg_start($cfg, $over + $ok, array('_aff' => '55'), '1.2.3.4');
    expect(($r['json']['error'] ?? '') === $err && !$net['writes'] && !$net['tochka'] && !$net['mail'] && empty($r['cookies']), "$name: ошибка $err, ничего не создано");
}

# 2) почта уже известна
reset_net();
$r = Cg_start($cfg, array('email' => 'OLD@example.com') + $ok, array(), '1.2.3.4');
expect(($r['json']['error'] ?? '') === 'exists', 'известная почта (логин): exists');
expect(!$net['writes'] && !$net['auth'] && empty($r['cookies']) && !$net['tochka'], 'известная почта: ни пользователя, ни входа, ни оплаты');
reset_net();
$net['my_users'] = array(array('i' => 8, 'r' => array('yandex123', '164:user', 'ya@example.com')));
$r = Cg_start($cfg, array('email' => 'ya@example.com') + $ok, array(), '1.2.3.4');
expect(($r['json']['error'] ?? '') === 'exists' && !$net['writes'], 'почта в поле Email у пользователя с другим логином: exists');

# 3) новая почта
reset_net();
$r = Cg_start($cfg, $ok, array('_aff' => '55', 'idb_courses' => 'GUEST'), '1.2.3.4');
$my = $writes('my'); $co = $writes('courses');
$f = $my[0]['fields'] ?? array();
expect(count($my) === 1 && ($f['t18'] ?? '') === 'new.student@example.com' && ($f['t41'] ?? '') === 'new.student@example.com', 'my: логин и Email = почта в нижнем регистре');
expect(($f['t30'] ?? '') === '+79123456789' && ($f['t115'] ?? '') === '164' && ($f['t1012'] ?? '') === '55', 'my: телефон нормализован, роль user (164), Aff из куки');
expect(strlen($f['t20'] ?? '') >= 10 && ($f['_xsrf'] ?? '') === 'X-my', 'my: пароль сгенерирован (≥10 знаков), запись с xsrf админа my');
$g = $co[0]['fields'] ?? array();
expect(count($co) === 1 && ($g['t18'] ?? '') === 'my300100' && ($g['t115'] ?? '') === '541' && ($g['t41'] ?? '') === 'new.student@example.com' && ($g['t30'] ?? '') === '+79123456789',
    'courses: пользователь my<N> с ролью «Ученик» (541), почтой и телефоном');
expect(count($net['auth']) === 1 && $net['auth'][0]['pwd'] === ($f['t20'] ?? '-'), 'вход в my тем же паролем');
$ck = array(); foreach($r['cookies'] ?? array() as $c) $ck[$c['name']] = $c;
expect(($ck['idb_my']['value'] ?? '') === ('s.' . (time() + 86400) . '.SECRET') && !empty($ck['idb_my']['httponly']) && ($ck['idb_my']['expires'] ?? 0) > time(), 'кука idb_my = сессия my, HttpOnly, со сроком');
expect(($ck['idbs_my']['value'] ?? '') === '1' && isset($ck['idb_courses']) && $ck['idb_courses']['value'] === '' && $ck['idb_courses']['expires'] < time(), 'idbs_my=1; гостевая idb_courses сброшена — портал войдёт через my');
$m = $net['mail'][0] ?? array();
expect(count($net['mail']) === 1 && $m['to'] === 'new.student@example.com' && strpos($m['text'], $f['t20'] ?? '-') !== false && strpos($m['text'], 'new.student@example.com') !== false, 'письмо: логин и пароль на почту');
expect(($r['json']['redirect'] ?? '') === 'https://merch.securepaytb.ru/order/?uuid=op-g1', 'ответ: ссылка Точки');
$o = json_decode(@file_get_contents("$root/orders/op-g1.json"), true);
expect(($o['user'] ?? '') === '4200' && ($o['login'] ?? '') === 'my300100' && ($o['course'] ?? '') === 'adept', 'заказ — на пользователя courses my<N> (вебхук откроет курс ему)');
expect(($net['tochka'][0]['Data']['Client']['email'] ?? '') === 'new.student@example.com', 'чек — на почту гостя');
expect(strpos((string)@file_get_contents("$root/pay.log"), $f['t20'] ?? '-') === false, 'пароля нет в журнале');

# 4) без телефона и с мусором в телефоне
reset_net();
$r = Cg_start($cfg, array('phone' => '') + $ok, array(), '1.2.3.4');
$f = $writes('my')[0]['fields'] ?? array();
expect(!isset($f['t30']) && isset($r['json']['redirect']), 'без телефона: оплата создаётся, Phone не пишем');
reset_net();
$r = Cg_start($cfg, array('phone' => '<script>') + $ok, array(), '1.2.3.4');
expect(($r['json']['error'] ?? '') === 'phone' && !$net['writes'], 'мусор в телефоне: ошибка phone, ничего не создано');

rrmdir($root);
if($failures){ echo "$failures FAIL\n"; exit(1); }
echo "OK\n";
