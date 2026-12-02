<?php
# Ссылка на оплату курса портала ideav.ru/courses (ideav/courses#92): ?course=<код>.
# Ученик определяется по своей cookie, цена — из каталога; уходит на страницу оплаты Точки,
# после оплаты возвращается в /courses/?paid=<код>. Логика — include/courses_pay.php.
# POST (course, email, phone, agree, smart-token) — оплата гостем: учётная запись создаётся по почте,
# ответ JSON {redirect} или {error} (include/courses_guest.php, ideav/courses#214).
require_once __DIR__ . '/include/courses_pay.php';

header('Cache-Control: no-store');
$guest = isset($_SERVER['REQUEST_METHOD']) && $_SERVER['REQUEST_METHOD'] === 'POST';
try {
    $cfg = Cp_load_config();
} catch (Exception $e) {
    error_log($e->getMessage());
    if ($guest) { header('Content-Type: application/json'); echo json_encode(array('error' => 'pay')); exit; }
    header('Location: /courses/?payfail=config#/map', true, 302);
    exit;
}
if ($guest) {
    require_once __DIR__ . '/include/courses_guest.php';
    header('Content-Type: application/json; charset=utf-8');
    # форма шлёт fetch с того же сайта: чужой Origin — отказ (вход и запись — только со своей страницы)
    $origin = isset($_SERVER['HTTP_ORIGIN']) ? $_SERVER['HTTP_ORIGIN'] : '';
    if ($origin !== '' && $origin !== rtrim($cfg['site'], '/')) { http_response_code(403); echo json_encode(array('error' => 'origin')); exit; }
    $r = Cg_start($cfg, $_POST, $_COOKIE, isset($_SERVER['REMOTE_ADDR']) ? $_SERVER['REMOTE_ADDR'] : '');
    foreach ($r['cookies'] as $c)
        setcookie($c['name'], $c['value'], array('expires' => $c['expires'], 'path' => '/', 'secure' => true,
            'httponly' => $c['httponly'], 'samesite' => 'Lax'));
    echo json_encode($r['json'], JSON_UNESCAPED_UNICODE);
    exit;
}
$r = Cp_start_payment($cfg, isset($_SERVER['HTTP_COOKIE']) ? $_SERVER['HTTP_COOKIE'] : '', isset($_GET['course']) ? $_GET['course'] : '',
    isset($_GET['promo']) ? $_GET['promo'] : ''); # &promo= — цена со скидкой промокода (ideav/crm#5781)
header('Location: ' . $r['redirect'], true, 302);
