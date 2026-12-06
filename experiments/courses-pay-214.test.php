<?php
# Ссылка на оплату курса не уходит молча (ideav/courses#214).
# Мерка: Cp_start_payment с подменённым HTTP. Отказ из-за входа возвращает на портал с причиной,
# чтобы портал показал, что делать:
#   1) системный admin (id 0) — ?payfail=<код>&why=admin: оплачивать надо своим пользователем;
#   2) гость — ?payfail=<код>&why=login.

require __DIR__ . '/../include/courses_pay.php';

$failures = 0;
function expect($cond, $name){
    global $failures;
    if($cond){ echo "PASS: $name\n"; } else { echo "FAIL: $name\n"; $failures++; }
}

$root = sys_get_temp_dir() . '/cp214-' . getmypid();
@mkdir("$root/content/adept-0123456789abcdef0123456789abcdef", 0777, true);
file_put_contents("$root/content/courses.json", json_encode(array('courses' => array(
    array('code' => 'adept', 'title' => 'Адепт', 'free' => false, 'price' => 9900)))));

$who = null; $tochka = 0;
function fake_http($method, $url, $headers, $body){
    global $who, $tochka;
    if(strpos($url, 'enter.tochka.com') !== false) { $tochka++; return array(500, 'нельзя'); }
    if(parse_url($url, PHP_URL_PATH) === '/courses/xsrf') return array(200, json_encode(array('_xsrf' => 'X') + $who));
    return array(404, 'not found: ' . $url);
}
$cfg = array('site' => 'https://ideav.ru', 'content_dir' => "$root/content", 'schema_file' => "$root/schema.json",
    'store_dir' => "$root/orders", 'http' => 'fake_http');

$who = array('user' => 'admin', 'role' => 'admin', 'id' => 0);
$r = Cp_start_payment($cfg, 'idb_courses=A', 'adept');
expect(($r['error'] ?? '') === 'admin', 'системный admin: ошибка admin, а не login');
expect(($r['redirect'] ?? '') === 'https://ideav.ru/courses/?payfail=adept&why=admin#/map', 'системный admin: портал получает причину — ' . ($r['redirect'] ?? ''));

$who = array('user' => 'guest', 'role' => 'guest', 'id' => '1114');
$r = Cp_start_payment($cfg, 'idb_courses=G', 'adept');
expect(($r['error'] ?? '') === 'login', 'гость: ошибка login');
expect(($r['redirect'] ?? '') === 'https://ideav.ru/courses/?payfail=adept&why=login#/map', 'гость: портал получает причину — ' . ($r['redirect'] ?? ''));
expect($tochka === 0, 'Точку ни разу не звали');

@unlink("$root/content/courses.json"); @rmdir("$root/content/adept-0123456789abcdef0123456789abcdef"); @rmdir("$root/content"); @rmdir($root);
if($failures){ echo "$failures FAIL\n"; exit(1); }
echo "OK\n";
