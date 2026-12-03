<?php
# crm#5797: регистрация токена пушей мобильного приложения — POST /{db}/_push_token.
# Проверяет Push_token_request (include/push_tokens.php) на реестре-заглушке в памяти:
# коды ответов, строка на пару (токен, база) и перенос в базе на последнего вошедшего, отзыв
# только своей регистрации, перевод ключа таблицы прежнего вида на (token, db),
# предел устройств на пользователя и то, что токен не уходит в Exec_sql (журнал базы).
#
# Запуск: php experiments/push-token-5797.test.php
namespace pushtest;

$failures = 0;
function expect($cond, $name){
    global $failures;
    if($cond){ echo "PASS: $name\n"; } else { echo "FAIL: $name\n"; $failures++; }
}
function eq($got, $want, $name){
    $ok = $got === $want;
    expect($ok, $name.($ok ? "" : " — got ".json_encode($got, JSON_UNESCAPED_UNICODE)." want ".json_encode($want, JSON_UNESCAPED_UNICODE)));
}
function t9n($s){ return $s; }
function Exec_sql($sql){ $GLOBALS["EXEC_SQL"][] = $sql; return TRUE; }

# Реестр в памяти: "токен@база" => строка. Заглушка понимает ровно те запросы, что шлёт модуль.
$GLOBALS["ROWS"] = array();
$GLOBALS["CLOCK"] = 0;
function unq($s){ return stripslashes(substr($s, 1, -1)); }
function k($tok, $db){ return $tok."@".$db; }   # ключ реестра — пара (токен, база)
function mysqli_real_escape_string($c, $s){ return addslashes($s); }
function mysqli_error($c){ return "fake"; }
function mysqli_fetch_assoc($res){ return array_shift($res->rows); }
function mysqli_query($c, $sql){
    $GLOBALS["SQL"][] = $sql;
    if(!empty($GLOBALS["SQL_FAIL"]))
        return FALSE;
    $R = &$GLOBALS["ROWS"];
    $s = "'((?:[^'\\\\]|\\\\.)*)'";
    if(preg_match('/^CREATE /', $sql))
        return TRUE;
    if(preg_match("/^SHOW INDEX FROM `_push_tokens` WHERE Key_name='token'$/", $sql)){
        $o = new \stdClass();   # таблица прежнего вида — есть индекс token (UNIQUE по одному токену)
        $o->rows = empty($GLOBALS["LEGACY_INDEX"]) ? array() : array(array("Key_name" => "token"));
        return $o;
    }
    if(preg_match("/^ALTER TABLE `_push_tokens` DROP INDEX token, ADD UNIQUE KEY token_db \(token, db\)$/", $sql)){
        $GLOBALS["LEGACY_INDEX"] = FALSE;
        return TRUE;
    }
    if(preg_match("/^INSERT INTO `_push_tokens` \(token, db, user_id, login, platform\) VALUES \($s, $s, (\d+), $s, $s\) ON DUPLICATE KEY UPDATE/", $sql, $m)){
        $tok = stripslashes($m[1]);
        $R[k($tok, stripslashes($m[2]))] = array("token" => $tok, "db" => stripslashes($m[2]), "user_id" => (int)$m[3]
            , "login" => stripslashes($m[4]), "platform" => stripslashes($m[5]), "created" => ++$GLOBALS["CLOCK"]);
        return TRUE;
    }
    if(preg_match("/^DELETE FROM `_push_tokens` WHERE token=$s AND db=$s AND user_id=(\d+)$/", $sql, $m)){
        $key = k(stripslashes($m[1]), stripslashes($m[2]));
        if(isset($R[$key]) && $R[$key]["user_id"] === (int)$m[3])
            unset($R[$key]);
        return TRUE;
    }
    if(preg_match("/^SELECT token FROM `_push_tokens` WHERE db=$s AND user_id=(\d+) ORDER BY token=$s DESC, created DESC, token LIMIT (\d+), 1000$/", $sql, $m)){
        $mine = array_values(array_filter($R, function($r) use ($m){ return $r["db"] === stripslashes($m[1]) && $r["user_id"] === (int)$m[2]; }));
        $first = stripslashes($m[3]);
        usort($mine, function($a, $b) use ($first){
            if(($a["token"] === $first) !== ($b["token"] === $first)) return $a["token"] === $first ? -1 : 1;
            return $b["created"] - $a["created"];
        });
        $o = new \stdClass();
        $o->rows = array_map(function($r){ return array("token" => $r["token"]); }, array_slice($mine, (int)$m[4]));
        return $o;
    }
    if(preg_match("/^DELETE FROM `_push_tokens` WHERE db=$s AND user_id=(\d+) AND token IN \((.*)\)$/", $sql, $m)){
        preg_match_all("/$s/", $m[3], $toks);
        foreach($toks[1] as $tok){
            $key = k(stripslashes($tok), stripslashes($m[1]));
            if(isset($R[$key]) && $R[$key]["user_id"] === (int)$m[2])
                unset($R[$key]);
        }
        return TRUE;
    }
    throw new \Exception("unexpected SQL: ".$sql);
}

$src = file_get_contents(__DIR__."/../include/push_tokens.php");
if($src === FALSE){
    echo "FAIL: include/push_tokens.php отсутствует\n";
    exit(1);
}
eval("namespace pushtest; ?>".$src);

$ann = array("id" => 7, "login" => "ann");
$bob = array("id" => 9, "login" => "bob");
$tok = "fcm-AAAA:bbbb_cccc.dddd-0001";
function req($user, $p, $method = "POST", $db = "shop"){
    return Push_token_request(new \stdClass(), $db, $user, $method, $p);
}

# ── Отказы ──
eq(req($ann, array("token" => $tok, "platform" => "android"), "GET")["code"], 405, "GET — 405");
eq(req(array("id" => 0, "login" => "guest"), array("token" => $tok, "platform" => "android"))["code"], 403, "гость — 403");
eq(req(array("id" => 0, "login" => "ann"), array("token" => $tok, "platform" => "android"))["code"], 403, "без id пользователя — 403");
eq(req($ann, array("platform" => "android"))["code"], 400, "без token — 400");
eq(req($ann, array("token" => "short", "platform" => "android"))["code"], 400, "короткий token — 400");
eq(req($ann, array("token" => "abc' OR 1=1 -- xxxxxxxxxxx", "platform" => "android"))["code"], 400, "token с кавычкой и пробелом — 400");
eq(req($ann, array("token" => array($tok), "platform" => "android"))["code"], 400, "token-массив — 400");
eq(req($ann, array("token" => $tok, "platform" => "web"))["code"], 400, "platform не android/ios — 400");
eq(req($ann, array("token" => $tok))["code"], 400, "регистрация без platform — 400");
eq(count($GLOBALS["ROWS"]), 0, "отказы реестр не меняют");

# ── Регистрация ──
$r = req($ann, array("token" => $tok, "platform" => "android"));
eq($r, array("code" => 200, "body" => array("ok" => TRUE)), "регистрация — 200 {ok:true}");
eq(array_intersect_key($GLOBALS["ROWS"][k($tok, "shop")], array_flip(array("db", "user_id", "login", "platform")))
    , array("db" => "shop", "user_id" => 7, "login" => "ann", "platform" => "android"), "строка: база, пользователь, логин, платформа");
eq(req($ann, array("token" => $tok, "platform" => "android"))["code"], 200, "повторная регистрация — 200");
eq(count($GLOBALS["ROWS"]), 1, "повтор не плодит строк");

# ── Тот же токен в другой базе — своя строка: устройство получает пуши обеих баз ──
req($bob, array("token" => $tok, "platform" => "ios"), "POST", "crm2");
eq(array_intersect_key($GLOBALS["ROWS"][k($tok, "crm2")], array_flip(array("db", "user_id", "login", "platform")))
    , array("db" => "crm2", "user_id" => 9, "login" => "bob", "platform" => "ios"), "в другой базе — своя строка с её пользователем");
eq(array_intersect_key($GLOBALS["ROWS"][k($tok, "shop")], array_flip(array("db", "user_id", "login")))
    , array("db" => "shop", "user_id" => 7, "login" => "ann"), "регистрация первой базы не тронута");
eq(count($GLOBALS["ROWS"]), 2, "у токена строка на базу");
# ── В той же базе другой пользователь — токен переносится на последнего вошедшего ──
req($bob, array("token" => $tok, "platform" => "ios"), "POST", "shop");
eq($GLOBALS["ROWS"][k($tok, "shop")]["user_id"], 9, "в одной базе токен — у последнего вошедшего");
eq(count($GLOBALS["ROWS"]), 2, "перенос в базе не плодит строк");
req($ann, array("token" => $tok, "platform" => "android"), "POST", "shop");    # вернуть ann для блока отзыва

# ── Отзыв: только своя регистрация в этой базе ──
eq(req($ann, array("token" => $tok, "revoke" => "1"), "POST", "crm2")["code"], 200, "отзыв чужого токена — 200 (ничего не выдаём)");
expect(isset($GLOBALS["ROWS"][k($tok, "crm2")]), "чужая регистрация не удалена");
eq(req($bob, array("token" => $tok, "revoke" => "1"), "POST", "shop")["code"], 200, "отзыв в другой базе — 200");
expect(isset($GLOBALS["ROWS"][k($tok, "shop")]), "регистрация другой базы не удалена");
eq(req($bob, array("token" => $tok, "revoke" => "1"), "POST", "crm2"), array("code" => 200, "body" => array("ok" => TRUE)), "свой отзыв — 200 {ok:true}");
expect(!isset($GLOBALS["ROWS"][k($tok, "crm2")]), "свой токен удалён");
expect(isset($GLOBALS["ROWS"][k($tok, "shop")]), "отзыв в одной базе не трогает регистрацию в другой");

# ── Предел устройств: остаются PUSH_TOKENS_PER_USER последних ──
$GLOBALS["ROWS"] = array();
for($i = 1; $i <= PUSH_TOKENS_PER_USER + 3; $i++)
    req($ann, array("token" => sprintf("device-token-%04d-xxxxxx", $i), "platform" => "android"));
req($bob, array("token" => "bob-device-token-xxxxxxxx", "platform" => "ios"));
$annRows = array_filter($GLOBALS["ROWS"], function($r){ return $r["user_id"] === 7; });
eq(count($annRows), PUSH_TOKENS_PER_USER, "у пользователя не больше PUSH_TOKENS_PER_USER устройств");
expect(!isset($GLOBALS["ROWS"][k("device-token-0001-xxxxxx", "shop")]) && isset($GLOBALS["ROWS"][k(sprintf("device-token-%04d-xxxxxx", PUSH_TOKENS_PER_USER + 3), "shop")])
    , "вытесняются самые старые, свежий остаётся");
expect(isset($GLOBALS["ROWS"][k("bob-device-token-xxxxxxxx", "shop")]), "предел одного пользователя не трогает другого");

# ── Свежая регистрация не вытесняется, даже если created у всех равен ──
$GLOBALS["ROWS"] = array();
for($i = 1; $i <= PUSH_TOKENS_PER_USER + 1; $i++){
    $GLOBALS["CLOCK"] = 100;	# одна секунда
    req($ann, array("token" => sprintf("same-second-token-%04d", 10 + $i), "platform" => "android"));
}
$GLOBALS["CLOCK"] = 0;
expect(isset($GLOBALS["ROWS"][k(sprintf("same-second-token-%04d", 10 + PUSH_TOKENS_PER_USER + 1), "shop")]), "в одну секунду только что записанный токен остаётся");

# ── Таблица прежнего вида (UNIQUE по токену) — ключ переводится на (token, db) ──
$GLOBALS["LEGACY_INDEX"] = TRUE;
$GLOBALS["SQL"] = array();
eq(req($ann, array("token" => $tok, "platform" => "android"))["code"], 200, "регистрация на таблице прежнего вида — 200");
expect(empty($GLOBALS["LEGACY_INDEX"]), "старый UNIQUE (token) заменён на (token, db)");
$alters = count(array_filter($GLOBALS["SQL"], function($q){ return strpos($q, "ALTER TABLE") === 0; }));
req($ann, array("token" => $tok, "platform" => "android"));
eq(count(array_filter($GLOBALS["SQL"], function($q){ return strpos($q, "ALTER TABLE") === 0; })), $alters, "на новой таблице ALTER не повторяется");

# ── Ошибка MySQL — JSON 500, а не необработанное исключение ──
$GLOBALS["SQL_FAIL"] = TRUE;
eq(req($ann, array("token" => $tok, "platform" => "android")), array("code" => 500, "body" => array("error" => "[RU]Реестр токенов недоступен[EN]Token registry is unavailable")), "ошибка MySQL — 500 с JSON");
$GLOBALS["SQL_FAIL"] = FALSE;

# ── Журнал базы ──
expect(empty($GLOBALS["EXEC_SQL"]), "запросы не идут через Exec_sql — токен не попадает в журнал базы");

echo $failures ? "\n$failures FAILED\n" : "\nALL PASSED\n";
exit($failures ? 1 : 0);
