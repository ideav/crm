<?php
// rules: none (defect #5797)
# crm#5797: пуши мобильного приложения (gram-mobile) по событиям уведомлений — отправная часть.
# Регистрация токена — POST /{db}/_push_token (include/push_tokens.php, реестр `_push_tokens`,
# её проверяет experiments/push-token-5797.test.php); здесь — include/push.php:
#   1) пустой конфиг — модуль молчит: ни буферизации, ни отправки;
#   2) Ws_notify отдаёт уведомление и в пуши, даже когда web-socket выключен;
#   3) после ответа Push_flush строит FCM HTTP v1 сообщение на каждый токен адресата:
#      notification {title = «база: отправитель», body = текст}, android priority HIGH, link — в data;
#   4) логин без зарегистрированного токена пропускается, повторный flush не шлёт дважды;
#   5) ответ FCM UNREGISTERED — токен удаляется из реестра;
#   6) OAuth2: RS256-JWT со scope firebase.messaging (Push_jwt).
#
# Запуск: php experiments/mobile-push-5797.test.php
namespace mobilepush;

$failures = 0;
function expect($cond, $name){
    global $failures;
    if($cond){ echo "PASS: $name\n"; } else { echo "FAIL: $name\n"; $failures++; }
}
function eq($got, $want, $name){
    $ok = $got === $want;
    expect($ok, $name.($ok ? "" : " — got ".json_encode($got, JSON_UNESCAPED_UNICODE)." want ".json_encode($want, JSON_UNESCAPED_UNICODE)));
}
function unq($s){ return stripslashes($s); }    # группа $s захватывает содержимое без кавычек

# ── Заглушки mysqli: реестр `_push_tokens` в памяти; понимают ровно запросы модуля ──
$GLOBALS["ROWS"] = array();     # token => array("token", "db", "login")
$GLOBALS["SQL"] = array();
function mysqli_real_escape_string($c, $s){ return addslashes((string)$s); }
function mysqli_fetch_assoc($res){ return is_object($res) ? array_shift($res->rows) : FALSE; }
function mysqli_query($c, $sql){
    $GLOBALS["SQL"][] = $sql;
    $R = &$GLOBALS["ROWS"];
    $s = "'((?:[^'\\\\]|\\\\.)*)'";
    if(preg_match("/^SELECT token, login FROM `_push_tokens` WHERE db=$s AND login IN \((.*)\)$/s", $sql, $m)){
        preg_match_all("/$s/", $m[2], $ls);
        $logins = array();
        foreach($ls[1] as $l)
            $logins[] = unq($l);
        $o = new \stdClass();
        $o->rows = array();
        foreach($R as $r)
            if($r["db"] === unq($m[1]) && in_array(mb_strtolower($r["login"], "UTF-8"), $logins, TRUE))
                $o->rows[] = array("token" => $r["token"], "login" => $r["login"]);
        return $o;
    }
    if(preg_match("/^DELETE FROM `_push_tokens` WHERE db=$s AND token=$s$/", $sql, $m)){
        $tok = unq($m[2]);
        if(isset($R[$tok]) && $R[$tok]["db"] === unq($m[1]))
            unset($R[$tok]);
        return TRUE;
    }
    throw new \Exception("unexpected SQL: ".$sql);
}
function seed($token, $db, $login){
    $GLOBALS["ROWS"][$token] = array("token" => $token, "db" => $db, "login" => $login);
}
$GLOBALS["connection"] = new \stdClass();   # модуль требует соединения базы; здесь — заглушка
# Чтение токенов мимо реестра — та же выборка, что делает Push_fetch_tokens
$fetch = function($db, $logins){
    $out = array();
    foreach($GLOBALS["ROWS"] as $r){
        $l = mb_strtolower($r["login"], "UTF-8");
        if($r["db"] === $db && in_array($l, $logins, TRUE))
            $out[$l][] = $r["token"];
    }
    return $out;
};
$sent = array();
$send = function($url, $body, $bearer) use (&$sent){
    $sent[] = array("url" => $url, "body" => json_decode($body, TRUE), "raw" => $body, "bearer" => $bearer);
    return array("code" => 200, "body" => "{}");
};
$GLOBALS["TOK_CALLS"] = array();
$tokfn = function($credentials){
    $GLOBALS["TOK_CALLS"][] = $credentials;
    return "ya29.test-access-token";
};
function reset_bufs(){
    unset($GLOBALS["PUSH_BUF"], $GLOBALS["WS_BUF"]);
}

$src = file_get_contents(__DIR__."/../include/push.php");
if($src === FALSE){
    echo "FAIL: include/push.php отсутствует\n";
    exit(1);
}
eval("namespace mobilepush; ?>".$src);
$wsSrc = file_get_contents(__DIR__."/../include/ws_push.php");
if($wsSrc === FALSE){
    echo "FAIL: include/ws_push.php отсутствует\n";
    exit(1);
}
eval("namespace mobilepush; ?>".$wsSrc);

# ── 1. Конфиг пуст: модуль молчит ──
expect(!Push_enabled(), "без INTEGRAM_FCM_* Push_enabled() = false");
expect(Push_notify(array("ann"), array("msg" => "привет"), "shop") === FALSE, "без конфига уведомление не буферизуется");
expect(!isset($GLOBALS["PUSH_BUF"]) || empty($GLOBALS["PUSH_BUF"]["notify"]), "буфер пуст");
$sent = array();
expect(Push_flush($send, $tokfn, $fetch) === FALSE, "flush без конфига — false");
eq(count($sent), 0, "без конфига ни одного вызова отправки");

define("INTEGRAM_FCM_PROJECT_ID", "proj5797");
define("INTEGRAM_FCM_CREDENTIALS_JSON", json_encode(array("type" => "service_account"
    , "client_email" => "push@proj5797.iam.gserviceaccount.com", "private_key" => "PEM-BODY")));
expect(Push_enabled(), "конфиг задан — Push_enabled() = true");

# ── 2. Буферизация: логины нормализуются, база берётся из $z по умолчанию ──
$GLOBALS["GLOBAL_VARS"] = array("user" => "Carl");
$GLOBALS["z"] = "shop";
reset_bufs();
expect(Push_notify("Ann, ann , bob,", array("msg" => "Готово", "link" => "/shop/1")) === TRUE, "уведомление буферизуется");
eq($GLOBALS["PUSH_BUF"]["notify"][0]["to"], array("ann", "bob"), "логины в нижний регистр и без повторов");
eq($GLOBALS["PUSH_BUF"]["notify"][0]["from"], "Carl", "отправитель — текущий пользователь");
eq($GLOBALS["PUSH_BUF"]["notify"][0]["db"], "shop", "база по умолчанию — текущая ($z)");
expect(Push_notify(array(), array("msg" => "x")) === FALSE, "без адресатов — нечего буферизовать");

# ── 3. Отправка: FCM HTTP v1 на каждый токен ──
seed("tok-ann-0000000001", "shop", "ann");
seed("tok-bob-0000000002", "shop", "bob");
seed("tok-karl-00000003", "other", "karl");     # другая база — не адресат
seed("tok-dot-000000004", "shop", "dot");       # dot не в to — не адресат
$sent = array();
$GLOBALS["TOK_CALLS"] = array();
expect(Push_flush($send, $tokfn, $fetch) === TRUE, "есть доставка — flush true");
eq(count($sent), 2, "два адресата с токенами — два POST (без токена — пропуск)");
$urls = array($sent[0]["url"], $sent[1]["url"]);
expect($urls[0] === "https://fcm.googleapis.com/v1/projects/proj5797/messages:send"
    && $urls[1] === $urls[0], "адрес — FCM HTTP v1 проекта");
$tokens = array($sent[0]["body"]["message"]["token"], $sent[1]["body"]["message"]["token"]);
sort($tokens);
eq($tokens, array("tok-ann-0000000001", "tok-bob-0000000002"), "сообщение на каждый токен адресата");
$m = $sent[0]["body"]["message"];
eq($m["notification"], array("title" => "shop: Carl", "body" => "Готово"), "notification: «база: отправитель» и текст");
eq($m["android"]["priority"], "HIGH", "android priority HIGH");
eq($m["data"], array("link" => "/shop/1"), "link — в data-поле");
eq($sent[0]["bearer"], "ya29.test-access-token", "Bearer — токен OAuth2");
eq(count($GLOBALS["TOK_CALLS"]), 1, "OAuth-токен запрошен один раз на весь flush");
$called = $GLOBALS["TOK_CALLS"][0];
expect(isset($called["client_email"]) && $called["client_email"] === "push@proj5797.iam.gserviceaccount.com"
    , "в OAuth уходят учётные записи из INTEGRAM_FCM_CREDENTIALS_JSON");

# Повторный flush — буфер пуст, ничего не уходит
$sent = array();
Push_flush($send, $tokfn, $fetch);
eq(count($sent), 0, "повторный flush не шлёт второй раз");

# ── 4. Логин без токена не блокирует остальных; выборка — один запрос на уведомление ──
reset_bufs();
$GLOBALS["SQL"] = array();
$t = Push_fetch_tokens("shop", array("ann", "nobody"));
eq($t, array("ann" => array("tok-ann-0000000001")), "Push_fetch_tokens: токены по логинам");
expect(count($GLOBALS["SQL"]) === 1, "выборка токенов — один запрос");
expect(strpos($GLOBALS["SQL"][0], "WHERE db='shop' AND login IN ('ann','nobody')") !== false
    , "оба логина одним IN, база в условии");
Push_notify("ann, nobody", array("msg" => "Ещё"), "shop");
$sent = array();
Push_flush($send, $tokfn, $fetch);
eq(count($sent), 1, "адресат без токена пропущен");

# ── 5. UNREGISTERED — токен удаляется из реестра ──
reset_bufs();
Push_notify("ann, bob", array("msg" => "Третий"), "shop");
$sent = array();
$sendDead = function($url, $body, $bearer) use (&$sent){
    $b = json_decode($body, TRUE);
    $dead = $b["message"]["token"] === "tok-ann-0000000001";
    $sent[] = $b["message"]["token"];
    return $dead
        ? array("code" => 404, "body" => '{"error":{"code":404,"message":"Requested entity was not found.","status":"UNREGISTERED"}}')
        : array("code" => 200, "body" => "{}");
};
$GLOBALS["SQL"] = array();
expect(Push_flush($sendDead, $tokfn, $fetch) === TRUE, "среди доставок есть успешная — true");
expect(!isset($GLOBALS["ROWS"]["tok-ann-0000000001"]), "UNREGISTERED: токен удалён из реестра");
expect(isset($GLOBALS["ROWS"]["tok-bob-0000000002"]), "успешная доставка токен не трогает");
$del = implode("\n", $GLOBALS["SQL"]);
expect(strpos($del, "DELETE FROM `_push_tokens` WHERE db='shop' AND token='tok-ann-0000000001'") !== false
    , "удаление — по базе и токену");

# ── 6. OAuth не дали токен — отправки нет; нет токенов — OAuth не зовётся ──
reset_bufs();
Push_notify("ann", array("msg" => "Пятый"), "shop");
$sent = array();
$tokNone = function($c){ return ""; };
expect(Push_flush($send, $tokNone, $fetch) === FALSE, "без access-токена — false");
eq(count($sent), 0, "без access-токена ни одного POST");

reset_bufs();
$GLOBALS["TOK_CALLS"] = array();
Push_notify("nobody", array("msg" => "Шестой"), "shop");
$tokBoom = function($c){ throw new \Exception("не должен зваться"); };
expect(Push_flush($send, $tokBoom, function($d, $l){ return array(); }) === FALSE, "нет токенов у адресатов — false");
eq(count($GLOBALS["TOK_CALLS"]), 0, "нет токенов — OAuth не запрашивается");

# ── 7. Хук: Ws_notify отдаёт уведомление и в пуши при выключенном web-socket ──
reset_bufs();
$GLOBALS["z"] = "shop";
seed("tok-ann-0000000001", "shop", "ann");      # в блоке 5 токен ann удалён — регистрируем заново
expect(!Ws_enabled(), "web-socket не настроен");
expect(Ws_notify(array("Ann"), array("msg" => "через ws-хук")) === FALSE, "Ws_notify без ws — false");
expect(isset($GLOBALS["PUSH_BUF"]["notify"]) && count($GLOBALS["PUSH_BUF"]["notify"]) === 1
    , "уведомление попало в пуш-буфер через Ws_notify");
$sent = array();
Push_flush($send, $tokfn, $fetch);
eq(count($sent), 1, "пуш ушёл — отправка после ответа, в shutdown");

# ── 8. Push_jwt: RS256-JWT со scope firebase.messaging ──
eq(Push_jwt(""), "", "учётные данные не массив — пусто");
eq(Push_jwt(array("client_email" => "x@y")), "", "нет private_key — пусто");
# openssl_pkey_new без openssl.cnf (например, Windows без OPENSSL_CONF) ключ не даст — тогда SKIP
if(function_exists("openssl_pkey_new") && ($key = @openssl_pkey_new(array("private_key_bits" => 2048, "private_key_type" => OPENSSL_KEYTYPE_RSA)))){
    openssl_pkey_export($key, $pem);
    $jwt = Push_jwt(array("type" => "service_account", "client_email" => "push@proj5797.iam.gserviceaccount.com"
        , "private_key" => $pem, "token_uri" => "https://oauth2.test/token"));
    $parts = explode(".", $jwt);
    if(count($parts) === 3){
        $claim = json_decode(base64_decode(strtr($parts[1], "-_", "+/")), TRUE);
        $header = json_decode(base64_decode(strtr($parts[0], "-_", "+/")), TRUE);
        eq($header, array("alg" => "RS256", "typ" => "JWT"), "заголовок RS256");
        eq($claim["iss"], "push@proj5797.iam.gserviceaccount.com", "iss — service account");
        eq($claim["scope"], "https://www.googleapis.com/auth/firebase.messaging", "scope — firebase.messaging");
        eq($claim["aud"], "https://oauth2.test/token", "aud — token_uri");
        eq(array($claim["iat"], $claim["exp"]), array(time(), time() + 3600), "срок жизни час");
    }
    else
        expect(FALSE, "JWT из трёх частей");
}
else
    echo "SKIP: openssl_pkey_new недоступен (нет openssl.cnf?), структура JWT проверит CI\n";

echo $failures ? "\n$failures FAILED\n" : "\nALL PASSED\n";
exit($failures ? 1 : 0);
