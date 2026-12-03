<?php
// rules: none (defect #5797)
# crm#5797: пользователь отключает себе пуши, и частота пушей ограничена при массовых событиях.
#   1) POST /{db}/_push_token, mute=1|0 — отключить/включить пуши себе в этой базе, mute=get — узнать;
#      ответ {"ok":true,"mute":bool}; токен для этого не нужен; логин — без учёта регистра;
#   2) отключивший пуши не получает их, остальные адресаты получают;
#   3) за один запрос одному адресату уходит не больше PUSH_BURST сообщений: сверх — сводка
#      «Ещё уведомлений: K» последним сообщением;
#   4) за минуту одному адресату в базе — не больше PUSH_RATE_PER_MIN сообщений, со следующей минуты
#      счёт заново;
#   5) за один запрос — не больше PUSH_MAX_PER_FLUSH POST в FCM на все устройства;
#   6) data.url — абсолютный https-адрес на хосте запроса (приложение открывает только его).
#
# Запуск: php experiments/push-limits-5797.test.php
namespace pushlimits;

$failures = 0;
function expect($cond, $name){
    global $failures;
    if($cond){ echo "PASS: $name\n"; } else { echo "FAIL: $name\n"; $failures++; }
}
function eq($got, $want, $name){
    $ok = $got === $want;
    expect($ok, $name.($ok ? "" : " — got ".json_encode($got, JSON_UNESCAPED_UNICODE)." want ".json_encode($want, JSON_UNESCAPED_UNICODE)));
}
function t9n($s){ return preg_replace('/^\[RU\](.*?)\[EN\].*$/s', '$1', $s); }
function unq($s){ return stripslashes($s); }

# ── Заглушки mysqli: таблицы `_push_tokens` и `_push_prefs` в памяти; понимают ровно запросы модулей ──
$GLOBALS["TOK"] = array();      # token => array("db", "login")
$GLOBALS["PREFS"] = array();    # "db|login" => array("muted", "win", "cnt")
$GLOBALS["NOTABLE"] = TRUE;     # `_push_prefs` ещё не создана — запросы к ней падают, пока нет CREATE
$GLOBALS["CHARGES"] = 0;        # запросов записи счётчика
$GLOBALS["DDL_IN_FLUSH"] = 0;   # CREATE во время отправки (shutdown) — нельзя: коммит открытой транзакции
$GLOBALS["IN_FLUSH"] = FALSE;
function mysqli_real_escape_string($c, $s){ return addslashes((string)$s); }
function mysqli_error($c){ return "fake"; }
function mysqli_fetch_assoc($res){ return is_object($res) ? array_shift($res->rows) : NULL; }
function rows($list){ $o = new \stdClass(); $o->rows = $list; return $o; }
function mysqli_query($c, $sql){
    $s = "'((?:[^'\\\\]|\\\\.)*)'";
    $P = &$GLOBALS["PREFS"];
    if(strpos($sql, "CREATE ") === 0 && $GLOBALS["IN_FLUSH"])
        $GLOBALS["DDL_IN_FLUSH"]++;
    if(preg_match("/^CREATE TABLE IF NOT EXISTS `_push_prefs` /", $sql)){
        $GLOBALS["NOTABLE"] = FALSE;
        return TRUE;
    }
    if(preg_match("/^CREATE TABLE IF NOT EXISTS `_push_tokens` /", $sql))
        return TRUE;
    if(preg_match("/^SHOW INDEX FROM `_push_tokens` /", $sql))
        return rows(array());   # таблица нового вида
    if(preg_match("/^SELECT token, login FROM `_push_tokens` WHERE db=$s AND login IN \((.*)\)$/s", $sql, $m)){
        preg_match_all("/$s/", $m[2], $ls);
        $logins = array_map(__NAMESPACE__."\\unq", $ls[1]);
        $out = array();
        foreach($GLOBALS["TOK"] as $t => $r)
            if($r["db"] === unq($m[1]) && in_array(mb_strtolower($r["login"], "UTF-8"), $logins, TRUE))
                $out[] = array("token" => $t, "login" => $r["login"]);
        return rows($out);
    }
    if(strpos($sql, "`_push_prefs`") !== FALSE && $GLOBALS["NOTABLE"])
        return FALSE;   # таблицы нет
    if(preg_match("/^SELECT login, muted, win, cnt FROM `_push_prefs` WHERE db=$s AND login IN \((.*)\)$/s", $sql, $m)){
        preg_match_all("/$s/", $m[2], $ls);
        $out = array();
        foreach($ls[1] as $l){
            $k = unq($m[1])."|".unq($l);
            if(isset($P[$k]))
                $out[] = array("login" => unq($l), "muted" => (string)$P[$k]["muted"], "win" => (string)$P[$k]["win"], "cnt" => (string)$P[$k]["cnt"]);
        }
        return rows($out);
    }
    if(preg_match("/^SELECT muted FROM `_push_prefs` WHERE db=$s AND login=$s$/", $sql, $m)){
        $k = unq($m[1])."|".unq($m[2]);
        return rows(isset($P[$k]) ? array(array("muted" => (string)$P[$k]["muted"])) : array());
    }
    if(preg_match("/^INSERT INTO `_push_prefs` \(db, login, muted\) VALUES \($s, $s, ([01])\) ON DUPLICATE KEY UPDATE muted=VALUES\(muted\)$/", $sql, $m)){
        $k = unq($m[1])."|".unq($m[2]);
        if(!isset($P[$k]))
            $P[$k] = array("muted" => 0, "win" => 0, "cnt" => 0);
        $P[$k]["muted"] = (int)$m[3];
        return TRUE;
    }
    if(preg_match("/^INSERT INTO `_push_prefs` \(db, login, win, cnt\) VALUES (.*) ON DUPLICATE KEY UPDATE cnt=IF\(win=VALUES\(win\), cnt\+VALUES\(cnt\), VALUES\(cnt\)\), win=VALUES\(win\)$/s", $sql, $mm)){
        $GLOBALS["CHARGES"]++;
        preg_match_all("/\($s, $s, (\d+), (\d+)\)/", $mm[1], $tuples, PREG_SET_ORDER);
        foreach($tuples as $m){
            $k = unq($m[1])."|".unq($m[2]);
            $win = (int)$m[3];
            $n = (int)$m[4];
            if(!isset($P[$k]))
                $P[$k] = array("muted" => 0, "win" => $win, "cnt" => $n);
            else{
                $P[$k]["cnt"] = $P[$k]["win"] === $win ? $P[$k]["cnt"] + $n : $n;
                $P[$k]["win"] = $win;
            }
        }
        return TRUE;
    }
    throw new \Exception("unexpected SQL: ".$sql);
}
$GLOBALS["connection"] = new \stdClass();

foreach(array("push_tokens.php", "push.php") as $f){
    $src = @file_get_contents(__DIR__."/../include/".$f);
    if($src === FALSE){
        echo "FAIL: include/$f отсутствует\n";
        exit(1);
    }
    eval("namespace pushlimits; ?>".$src);
}
define("INTEGRAM_FCM_PROJECT_ID", "proj5797");
define("INTEGRAM_FCM_CREDENTIALS_JSON", json_encode(array("type" => "service_account"
    , "client_email" => "push@proj5797.iam.gserviceaccount.com", "private_key" => "PEM-BODY")));
$GLOBALS["GLOBAL_VARS"] = array("user" => "Carl");

$sent = array();
$send = function($url, $body, $bearer) use (&$sent){
    $sent[] = json_decode($body, TRUE)["message"];
    return array("code" => 200, "body" => "{}");
};
$tokfn = function($c){ return "ya29.test"; };
function flush_with($send, $tokfn){
    $GLOBALS["IN_FLUSH"] = TRUE;
    $r = Push_flush($send, $tokfn);
    $GLOBALS["IN_FLUSH"] = FALSE;
    return $r;
}
function seed($token, $db, $login){ $GLOBALS["TOK"][$token] = array("db" => $db, "login" => $login); }
function req($login, $post){
    return Push_token_request($GLOBALS["connection"], "shop", array("login" => $login, "id" => 7), "POST", $post);
}
function bodies($sent, $token){
    $out = array();
    foreach($sent as $m)
        if($m["token"] === $token)
            $out[] = $m["notification"]["body"];
    return $out;
}
# Пределы — из констант модуля; если их нет, проверки поведения идут с ожидаемыми значениями
$lim = array("PUSH_BURST" => 3, "PUSH_RATE_PER_MIN" => 10, "PUSH_MAX_PER_FLUSH" => 200);
foreach($lim as $c => $v){
    expect(defined($c), "константа $c задана");
    if(defined($c))
        $lim[$c] = constant($c);
}
$BURST = $lim["PUSH_BURST"];
$RATE = $lim["PUSH_RATE_PER_MIN"];
$MAX = $lim["PUSH_MAX_PER_FLUSH"];
expect($BURST >= 2 && $RATE >= $BURST && $MAX >= $RATE, "PUSH_BURST <= PUSH_RATE_PER_MIN <= PUSH_MAX_PER_FLUSH, сводке есть место");

# ── 0. Таблицы настроек ещё нет (ни регистраций, ни mute) — отправка идёт, DDL в shutdown нет ──
seed("tok-ann-0000000001", "shop", "ann");
Push_notify("ann", array("msg" => "До таблицы"), "shop");
$sent = array();
flush_with($send, $tokfn);
eq(count($sent), 1, "нет `_push_prefs` — пуш всё равно уходит");
eq($GLOBALS["DDL_IN_FLUSH"], 0, "в отправке (shutdown) нет CREATE TABLE");
expect($GLOBALS["NOTABLE"], "таблицу создаёт не отправка");
Push_token_request($GLOBALS["connection"], "shop", array("login" => "ann", "id" => 7), "POST"
    , array("token" => "tok-ann-registration-0001", "platform" => "android"));
expect(!$GLOBALS["NOTABLE"], "регистрация токена создаёт `_push_prefs`");
$GLOBALS["NOTABLE"] = TRUE;     # блок 1 проверяет, что mute создаёт таблицу сам

# ── 1. Настройка «не слать пуши» ──
eq(req("Ann", array("mute" => "get")), array("code" => 200, "body" => array("ok" => TRUE, "mute" => FALSE)), "mute=get до настройки — пуши включены");
eq(req("Ann", array("mute" => "1")), array("code" => 200, "body" => array("ok" => TRUE, "mute" => TRUE)), "mute=1 — пуши отключены");
eq(req("ann", array("mute" => "get")), array("code" => 200, "body" => array("ok" => TRUE, "mute" => TRUE)), "логин без учёта регистра");
eq(req("Ann", array("mute" => "yes"))["code"], 400, "mute — только 1, 0 или get");
eq(Push_token_request($GLOBALS["connection"], "shop", array("login" => "guest", "id" => 0), "POST", array("mute" => "1"))["code"], 403, "гость — 403");
eq(Push_token_request($GLOBALS["connection"], "other", array("login" => "ann", "id" => 7), "POST", array("mute" => "get"))["body"]["mute"], FALSE
    , "настройка — на базу: в другой базе пуши включены");

# ── 2. Отключивший пуши их не получает ──
seed("tok-ann-0000000001", "shop", "ann");
seed("tok-bob-0000000002", "shop", "bob");
Push_notify("ann, bob", array("msg" => "Готово"), "shop");
$sent = array();
flush_with($send, $tokfn);
eq(count(bodies($sent, "tok-ann-0000000001")), 0, "ann отключила пуши — ей ничего");
eq(bodies($sent, "tok-bob-0000000002"), array("Готово"), "bob получил");
eq(req("Ann", array("mute" => "0"))["body"]["mute"], FALSE, "mute=0 — пуши снова включены");
Push_notify("ann", array("msg" => "Снова"), "shop");
$sent = array();
flush_with($send, $tokfn);
eq(bodies($sent, "tok-ann-0000000001"), array("Снова"), "после mute=0 ann снова получает");

# ── 3. Массовое событие в одном запросе — PUSH_BURST сообщений, последнее — сводка ──
$GLOBALS["PREFS"] = array();
for($i = 1; $i <= $BURST + 7; $i++)
    Push_notify("bob", array("msg" => "Запись $i"), "shop");
$sent = array();
flush_with($send, $tokfn);
$b = bodies($sent, "tok-bob-0000000002");
eq(count($b), $BURST, "за запрос одному адресату — не больше PUSH_BURST");
eq(array_slice($b, 0, $BURST - 1), array_map(function($i){ return "Запись $i"; }, range(1, $BURST - 1)), "первые уведомления — как есть");
eq($b[$BURST - 1], "Ещё уведомлений: ".(($BURST + 7) - ($BURST - 1)), "последнее — сводка с числом оставшихся");

# ── 4. За минуту — не больше PUSH_RATE_PER_MIN, со следующей минуты заново ──
$GLOBALS["PREFS"] = array();
$total = 0;
for($r = 0; $r < $RATE + 2; $r++){
    Push_notify("bob", array("msg" => "Волна $r"), "shop");
    $sent = array();
    flush_with($send, $tokfn);
    $total += count(bodies($sent, "tok-bob-0000000002"));
}
eq($total, $RATE, "за минуту — не больше PUSH_RATE_PER_MIN на адресата");
foreach($GLOBALS["PREFS"] as $k => $v)
    $GLOBALS["PREFS"][$k]["win"] -= 1;    # минута прошла
Push_notify("bob", array("msg" => "Новая минута"), "shop");
$sent = array();
flush_with($send, $tokfn);
eq(bodies($sent, "tok-bob-0000000002"), array("Новая минута"), "в следующую минуту счёт заново");

# ── 5. На весь запрос — не больше PUSH_MAX_PER_FLUSH POST ──
$GLOBALS["PREFS"] = array();
$to = array();
for($i = 0; $i < $MAX + 50; $i++){
    seed(sprintf("tok-mass-%010d", $i), "shop", "u$i");
    $to[] = "u$i";
}
Push_notify($to, array("msg" => "Всем"), "shop");
$sent = array();
flush_with($send, $tokfn);
eq(count($sent), $MAX, "массовое уведомление — не больше PUSH_MAX_PER_FLUSH POST за запрос");

eq($GLOBALS["DDL_IN_FLUSH"], 0, "ни в одной отправке нет CREATE TABLE");

# ── 5б. Счётчик — только за доставленное: срезанное бюджетом и упавшее не списывается ──
$charged = 0;
foreach($GLOBALS["PREFS"] as $k => $v)
    $charged += $v["cnt"];
eq($charged, $MAX, "списано ровно столько, сколько доставлено (хвост сверх бюджета — нет)");
$GLOBALS["PREFS"] = array();
$GLOBALS["CHARGES"] = 0;
Push_notify(array_slice($to, 0, 20), array("msg" => "Одним запросом"), "shop");
$sent = array();
flush_with($send, $tokfn);
eq($GLOBALS["CHARGES"], 1, "расход 20 адресатов — одним запросом");

# ── 5в. FCM лежит — после PUSH_FAILS_STOP сбоев подряд отправка прекращается, расход не пишется ──
$GLOBALS["PREFS"] = array();
$calls = 0;
$sendDown = function($url, $body, $bearer) use (&$calls){
    $calls++;
    return array("code" => 0, "body" => "");
};
Push_notify(array_slice($to, 0, 50), array("msg" => "FCM лежит"), "shop");
flush_with($sendDown, $tokfn);
$stopAt = defined("PUSH_FAILS_STOP") ? PUSH_FAILS_STOP : 3;
eq($calls, $stopAt, "после $stopAt сбоев подряд — больше ни одного POST");
eq(count($GLOBALS["PREFS"]), 0, "недоставленное в счётчик не идёт");

# ── 6. data.url — абсолютный https-адрес на хосте запроса: по нему приложение открывает запись ──
$_SERVER["HTTP_HOST"] = "ideav.ru";
$url = function($link, $db = "shop"){
    $m = Push_message(array("from" => "Carl", "db" => $db
        , "data" => $link === NULL ? array("msg" => "x") : array("msg" => "x", "link" => $link)), "tok");
    return isset($m["message"]["data"]["url"]) ? $m["message"]["data"]["url"] : NULL;
};
eq($url("/shop/42"), "https://ideav.ru/shop/42", "ссылка /… — на хосте запроса");
eq($url("https://ideav.ru/shop/7"), "https://ideav.ru/shop/7", "https-ссылка — как есть");
eq($url(NULL), "https://ideav.ru/shop", "без ссылки — страница базы");
eq($url("//evil.example/x"), "https://ideav.ru/shop", "//хост — не путь, страница базы");
eq($url("javascript:alert(1)"), "https://ideav.ru/shop", "не путь — страница базы");
eq(Push_summary("shop", 5)["data"]["link"], "/shop", "сводка ведёт на базу");
eq(Push_message(Push_summary("shop", 5), "tok")["message"]["notification"]["title"], "shop", "заголовок сводки — база");
eq(Push_message(array("from" => "Carl", "db" => "shop", "data" => array("msg" => "x")), "tok")["message"]["notification"]["title"]
    , "shop: Carl", "заголовок — «база: отправитель»");
$_SERVER["HTTP_HOST"] = "evil host/";
eq($url("/shop/42"), NULL, "непонятный хост — url не ставится");
unset($_SERVER["HTTP_HOST"]);
eq($url("/shop/42"), NULL, "без хоста (CLI) — url не ставится");

echo $failures ? "\n$failures FAILED\n" : "\nALL PASSED\n";
exit($failures ? 1 : 0);
