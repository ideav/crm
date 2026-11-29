<?php
# crm#5797: пуши мобильного приложения (gram-mobile) по событиям уведомлений — отправная часть.
# Регистрация токена — POST /{db}/_push_token (include/push_tokens.php, реестр `_push_tokens`,
# строка на токен: база, пользователь, логин, платформа; повторная регистрация переносит токен
# на последнего вошедшего). Эта часть: уведомления (Ws_notify) после ответа уходят пушами
# адресатам, у кого есть зарегистрированный токен, через FCM HTTP v1.
#
#   1. Ws_notify (include/ws_push.php) отдаёт каждое уведомление в Push_notify — в буфер запроса
#      попадают адресаты, отправитель, текст и база, без чтения реестра;
#   2. после ответа (shutdown) Push_flush читает токены адресатов из реестра и шлёт сообщение
#      FCM HTTP v1 на каждый токен: POST https://fcm.googleapis.com/v1/projects/<PROJECT>/messages:send,
#      тело {"message": {"token", "notification": {"title", "body"}, "android": {"priority": "HIGH"}}},
#      auth Bearer; ответ с error.status=UNREGISTERED — токен удаляется из реестра.
#
# Без INTEGRAM_FCM_CREDENTIALS_JSON (JSON сервисного аккаунта Google с правом
# firebase.messaging) и INTEGRAM_FCM_PROJECT_ID (define в include/connection.php или getenv)
# модуль ничего не делает. Запросы к реестру — через mysqli_query, не Exec_sql: токены не должны
# попасть в журнал базы.

if(!defined("PUSH_FCM_TIMEOUT_MS"))
    define("PUSH_FCM_TIMEOUT_MS", 3000);    # FCM — внешний сервис; лежит — shutdown не ждёт долго
if(!defined("PUSH_REGISTRY"))
    define("PUSH_REGISTRY", "`_push_tokens`");	# как в include/push_tokens.php

# Конфиг: define или getenv (образец aiConfigValue). Пустые — модуль молчит.
function Push_conf($names){
    foreach($names as $name){
        if(defined($name) && trim((string)constant($name)) !== "")
            return trim((string)constant($name));
        $value = getenv($name);
        if($value !== false && trim((string)$value) !== "")
            return trim((string)$value);
    }
    return "";
}
function Push_enabled(){
    return Push_conf(array("INTEGRAM_FCM_CREDENTIALS_JSON")) !== ""
        && Push_conf(array("INTEGRAM_FCM_PROJECT_ID")) !== "";
}
function &Push_buf(){
    if(!isset($GLOBALS["PUSH_BUF"]))
        $GLOBALS["PUSH_BUF"] = array("notify" => array(), "scheduled" => FALSE);
    return $GLOBALS["PUSH_BUF"];
}
# Отправка — после ответа (образец Ws_schedule); замыкание разрешает имя Push_flush в своей
# области видимости — вызов по строке из неймспейса теста увёл бы его в глобальную функцию.
function Push_schedule(){
    $buf = &Push_buf();
    if($buf["scheduled"])
        return;
    $buf["scheduled"] = TRUE;
    register_shutdown_function(function(){ Push_flush(); });
}
function Push_logins($to){
    if(!is_array($to))
        $to = explode(",", (string)$to);
    $list = array();
    foreach($to as $login){
        $login = mb_strtolower(trim((string)$login), "UTF-8");
        if(strlen($login))
            $list[$login] = TRUE;
    }
    return array_keys($list);
}
# Уведомление пользователям базы (логины) — в буфер запроса. $db — база реестра; NULL — текущая.
function Push_notify($to, $data, $db = NULL){
    if(!Push_enabled())
        return FALSE;
    $list = Push_logins($to);
    if(!count($list))
        return FALSE;
    if($db === NULL)
        $db = isset($GLOBALS["z"]) ? $GLOBALS["z"] : "";
    $buf = &Push_buf();
    $buf["notify"][] = array("to" => $list
        , "from" => isset($GLOBALS["GLOBAL_VARS"]["user"]) ? (string)$GLOBALS["GLOBAL_VARS"]["user"] : ""
        , "data" => $data, "db" => (string)$db);
    Push_schedule();
    return TRUE;
}
# Запрос к реестру через соединение базы; NULL/FALSE — нет соединения или ошибки.
# mysqli_* зовётся напрямую (как в include/push_tokens.php): неполное имя в вызове резолвится
# неймспейсом теста, а function_exists() с неполным именем неймспейс не разворачивает.
function Push_db($sql){
    $conn = isset($GLOBALS["connection"]) ? $GLOBALS["connection"] : NULL;
    if(!$conn)
        return FALSE;
    return mysqli_query($conn, $sql);
}
function Push_quote($conn, $s){
    return "'".mysqli_real_escape_string($conn, (string)$s)."'";
}
# Токены адресатов из реестра: логин (нижний регистр) → токены. Мимо журнала базы.
function Push_fetch_tokens($db, $logins){
    $out = array();
    if(!count($logins))
        return $out;
    $conn = isset($GLOBALS["connection"]) ? $GLOBALS["connection"] : NULL;
    if(!$conn)
        return $out;
    $esc = array();
    foreach($logins as $l)
        $esc[] = Push_quote($conn, $l);
    $res = Push_db("SELECT token, login FROM ".PUSH_REGISTRY." WHERE db=".Push_quote($conn, $db)
        ." AND login IN (".implode(",", $esc).")");
    if($res)
        while($row = mysqli_fetch_assoc($res))
            $out[mb_strtolower((string)$row["login"], "UTF-8")][] = (string)$row["token"];
    return $out;
}
function Push_tokens_for_logins($db, $to, $fetch = NULL){
    $logins = Push_logins($to);
    return call_user_func($fetch ? $fetch : "Push_fetch_tokens", $db, $logins);
}
# Тело FCM HTTP v1 сообщения: token, notification {title = отправитель, body = текст},
# android priority HIGH, link — в data (значения data у FCM — строки).
function Push_message($entry, $token){
    $title = strlen((string)$entry["from"]) ? (string)$entry["from"] : (string)$entry["db"];
    $msg = isset($entry["data"]["msg"]) && is_string($entry["data"]["msg"]) ? $entry["data"]["msg"] : "";
    $msg = mb_substr($msg, 0, 2000);
    $message = array("token" => (string)$token
        , "notification" => array("title" => mb_substr($title, 0, 200), "body" => $msg)
        , "android" => array("priority" => "HIGH"));
    if(isset($entry["data"]["link"]) && is_string($entry["data"]["link"]))
        $message["data"] = array("link" => $entry["data"]["link"]);
    return array("message" => $message);
}
# RS256-JWT для OAuth2 (образец getGoogleServiceAccountAccessToken, scope — firebase.messaging)
function Push_b64url($s){
    return rtrim(strtr(base64_encode($s), "+/", "-_"), "=");
}
function Push_jwt($credentials){
    if(!is_array($credentials) || empty($credentials["client_email"]) || empty($credentials["private_key"])
        || !function_exists("openssl_sign"))
        return "";
    $tokenUri = !empty($credentials["token_uri"]) ? (string)$credentials["token_uri"] : "https://oauth2.googleapis.com/token";
    $now = time();
    $unsigned = Push_b64url(json_encode(array("alg" => "RS256", "typ" => "JWT"), JSON_UNESCAPED_SLASHES))."."
        .Push_b64url(json_encode(array("iss" => (string)$credentials["client_email"]
            , "scope" => "https://www.googleapis.com/auth/firebase.messaging"
            , "aud" => $tokenUri, "iat" => $now, "exp" => $now + 3600), JSON_UNESCAPED_SLASHES));
    $signature = "";
    if(!openssl_sign($unsigned, $signature, $credentials["private_key"], OPENSSL_ALGO_SHA256))
        return "";
    return $unsigned.".".Push_b64url($signature);
}
# POST формы на OAuth-эндпоинт (образец getGoogleTokenFromForm)
function Push_token_from_form($url, $params){
    if(!function_exists("curl_init"))
        return "";
    $ch = curl_init($url);
    curl_setopt_array($ch, array(CURLOPT_POST => TRUE, CURLOPT_POSTFIELDS => http_build_query($params)
        , CURLOPT_RETURNTRANSFER => TRUE, CURLOPT_TIMEOUT => 20
        , CURLOPT_HTTPHEADER => array("Content-Type: application/x-www-form-urlencoded")));
    $raw = curl_exec($ch);
    curl_close($ch);
    $decoded = json_decode(is_string($raw) ? $raw : "", TRUE);
    return is_array($decoded) && isset($decoded["access_token"]) ? (string)$decoded["access_token"] : "";
}
function Push_fcm_token($credentials){
    $jwt = Push_jwt($credentials);
    if($jwt === "")
        return "";
    $tokenUri = !empty($credentials["token_uri"]) ? (string)$credentials["token_uri"] : "https://oauth2.googleapis.com/token";
    return Push_token_from_form($tokenUri, array("grant_type" => "urn:ietf:params:oauth:grant-type:jwt-bearer", "assertion" => $jwt));
}
# POST сообщения. Ответ целиком: HTTP-код и тело — UNREGISTERED различается по телу.
function Push_post($url, $body, $bearer){
    if(!function_exists("curl_init"))
        return array("code" => 0, "body" => "");
    $ch = curl_init($url);
    curl_setopt_array($ch, array(CURLOPT_POST => TRUE, CURLOPT_POSTFIELDS => $body
        , CURLOPT_RETURNTRANSFER => TRUE, CURLOPT_NOSIGNAL => TRUE
        , CURLOPT_CONNECTTIMEOUT_MS => PUSH_FCM_TIMEOUT_MS, CURLOPT_TIMEOUT_MS => PUSH_FCM_TIMEOUT_MS
        , CURLOPT_HTTPHEADER => array("Content-Type: application/json", "Authorization: Bearer ".$bearer)));
    $raw = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return array("code" => $code, "body" => is_string($raw) ? $raw : "");
}
# Ответ FCM означает «токена больше нет» (UNREGISTERED, HTTP 404/410) — registration удаляется.
function Push_dead($answer){
    $code = is_array($answer) && isset($answer["code"]) ? (int)$answer["code"] : 0;
    if($code !== 404 && $code !== 410)
        return FALSE;
    $err = json_decode(is_array($answer) && isset($answer["body"]) ? (string)$answer["body"] : "", TRUE);
    return is_array($err) && isset($err["error"]["status"]) && $err["error"]["status"] === "UNREGISTERED";
}
# Отправка буфера запроса (shutdown). $send(url, body, bearer) → array("code", "body") — инъекция
# для тестов; $token_fn(credentials) → access-токен; $fetch(db, logins) → array(login => tokens).
function Push_flush($send = NULL, $token_fn = NULL, $fetch = NULL){
    if(!isset($GLOBALS["PUSH_BUF"]))
        return FALSE;
    $buf = &Push_buf();
    $notify = $buf["notify"];
    $buf["notify"] = array();
    $buf["scheduled"] = FALSE;
    if(!Push_enabled() || !count($notify))
        return FALSE;
    try{
        $credentials = json_decode(Push_conf(array("INTEGRAM_FCM_CREDENTIALS_JSON")), TRUE);
        $project = Push_conf(array("INTEGRAM_FCM_PROJECT_ID"));
        if(!is_array($credentials) || !strlen((string)$project))
            return FALSE;
        $url = "https://fcm.googleapis.com/v1/projects/".(string)$project."/messages:send";
        $bearer = "";
        $sent = FALSE;
        foreach($notify as $n){
            $tokens = Push_tokens_for_logins($n["db"], $n["to"], $fetch);
            foreach($tokens as $toks){
                foreach($toks as $token){
                    if($bearer === ""){
                        $bearer = call_user_func($token_fn ? $token_fn : "Push_fcm_token", $credentials);
                        if($bearer === "")
                            return FALSE;
                    }
                    $answer = call_user_func($send ? $send : "Push_post", $url
                        , json_encode(Push_message($n, $token), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), $bearer);
                    if(Push_dead($answer))
                        Push_unregister($n["db"], $token);
                    elseif(is_array($answer) && isset($answer["code"]) && $answer["code"] >= 200 && $answer["code"] < 300)
                        $sent = TRUE;
                }
            }
        }
        return $sent;
    }
    catch(Throwable $e){
        if(function_exists("wlog"))
            wlog("[push] ".$e->getMessage(), "log");
        return FALSE;
    }
}
# Удаление из реестра мёртвого токена
function Push_unregister($db, $token){
    $conn = isset($GLOBALS["connection"]) ? $GLOBALS["connection"] : NULL;
    if(!$conn)
        return;
    Push_db("DELETE FROM ".PUSH_REGISTRY." WHERE db=".Push_quote($conn, $db)." AND token=".Push_quote($conn, $token));
}
