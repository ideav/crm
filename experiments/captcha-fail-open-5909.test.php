<?php
# Мерка #5909: сбой сервиса проверки капчи не закрывает вход (fail-open), ответ Яндекса — решает.
#   V) verifyCaptcha против локального «Яндекса» (php -S): ok / failed / 4xx / 5xx / не JSON / нет соединения;
#   C) недоступность и доступность запоминаются: во время сбоя Яндекс не опрашивается на каждом входе;
#   A) вход: обязательная капча (#1139) при сбое — сверка пароля и счётчик неудач; admin — по-прежнему отказ;
#   R) причина сбоя различается: dns / timeout / connect / http 5xx / not json.
# Запуск: php experiments/captcha-fail-open-5909.test.php (в гейте — через .test.js).
# INDEX_PHP=<путь> — другая версия ядра. Каждый сценарий — отдельным процессом со своим TMPDIR.

$indexPhp = getenv("INDEX_PHP") ?: __DIR__."/../index.php";
if(!isset($argv[1])){
    $cases = array(
        "V1" => "верный токен, Яндекс ответил ok — пропуск, не fail-open",
        "V2" => "неверный токен, Яндекс ответил failed — отказ",
        "V3" => "Яндекс ответил 4xx не-JSON — отказ (не сбой)",
        "V4" => "Яндекс ответил 503 — пропуск (fail-open), причина http 503",
        "V5" => "Яндекс ответил 200 не-JSON — пропуск (fail-open), причина not json",
        "V6" => "нет соединения — пропуск (fail-open), причина connect",
        "V7" => "пустой токен при доступном сервисе — отказ",
        "V8" => "пустой токен при недоступном сервисе — пропуск",
        "V9" => "токен длиннее предела — отказ без запроса",
        "C1" => "во время сбоя повторные проверки не ходят в Яндекс, алерт один, журнал — каждый раз",
        "C2" => "доступность запомнена: пустой токен не стоит запроса",
        "C3" => "через CAPTCHA_STATE_TTL недоступность перепроверяется",
        "A1" => "2 неудачи, без капчи, сервис недоступен, верный пароль — вход",
        "A2" => "2 неудачи, без капчи, сервис недоступен, неверный пароль — неудача засчитана, ответ «нужна капча» как без сбоя",
        "A7" => "1 неудача, сервис недоступен, неверный пароль — обычный отказ (капча ещё не обязательна)",
        "A3" => "2 неудачи, без капчи, сервис доступен — 403 капча (как было)",
        "A4" => "окно блокировки #1043 при недоступном сервисе — отказ «повторите через N мин»",
        "A5" => "admin при недоступном сервисе — 403 капча",
        "A6" => "присланный неверный токен при доступном сервисе — 403 капча (как было)",
        "C4" => "запись «недоступен» из будущего (часы ушли назад) не держит fail-open",
        "R1" => "причины недоступности различаются");
    $port = 18000 + getmypid() % 1000;
    $dir = sys_get_temp_dir()."/cfo5909_".getmypid();
    @mkdir($dir);
    file_put_contents("$dir/router.php", '<?php
        $hits = (int)@file_get_contents(__DIR__."/hits") + 1; file_put_contents(__DIR__."/hits", $hits);
        $tok = isset($_POST["token"]) ? $_POST["token"] : "";
        header("Content-Type: application/json");
        if($tok === "ok")   { echo json_encode(array("status" => "ok", "message" => "", "host" => "")); return; }
        if($tok === "e503") { http_response_code(503); header("Content-Type: text/html"); echo "<html>Service Unavailable</html>"; return; }
        if($tok === "e413") { http_response_code(413); header("Content-Type: text/html"); echo "<html>Too Large</html>"; return; }
        if($tok === "html") { header("Content-Type: text/html"); echo "<html>captive portal</html>"; return; }
        echo json_encode(array("status" => "failed", "message" => "Token invalid or expired.", "host" => ""));');
    $srv = proc_open(array(PHP_BINARY, "-S", "127.0.0.1:$port", "$dir/router.php"), array(1 => array("file", "$dir/srv.log", "a"), 2 => array("file", "$dir/srv.log", "a")), $pipes);
    for($i = 0; $i < 50 && !@fsockopen("127.0.0.1", $port); $i++) usleep(100000);
    $fail = 0;
    foreach($cases as $id => $name){
        @unlink("$dir/hits");
        $tmp = "$dir/tmp_$id"; @mkdir($tmp);
        $out = array(); $code = 0;
        exec("TMPDIR=".escapeshellarg($tmp)." YA_PORT=$port YA_DIR=".escapeshellarg($dir)." ".escapeshellarg(PHP_BINARY)." ".escapeshellarg(__FILE__)." ".$id." 2>&1", $out, $code);
        $ok = ($code === 0) && (end($out) === "OK");
        echo ($ok ? "PASS" : "FAIL").": $id $name".($ok ? "" : "  → ".implode(" | ", array_slice($out, -3)))."\n";
        if(!$ok) $fail++;
    }
    proc_terminate($srv);
    exec("rm -rf ".escapeshellarg($dir));
    echo $fail ? "$fail FAILED\n" : "All passed\n";
    exit($fail ? 1 : 0);
}

# ── один сценарий ──────────────────────────────────────────────────────────────────────────
$case = $argv[1];
$port = (int)getenv("YA_PORT");
$yaDir = getenv("YA_DIR");
$_SERVER["SERVER_NAME"] = "ideav.ru";
$_SERVER["REMOTE_ADDR"] = "1.2.3.4";
$z = "abc";
foreach(array("USER"=>18, "PASSWORD"=>20, "XSRF"=>40, "TOKEN"=>125, "ACTIVITY"=>124, "RETRIES"=>301,
              "RETRIES_LIMIT"=>5, "LOGIN_LOCK_S"=>900, "CAPTCHA_AFTER_RETRIES"=>2, "EMAIL"=>41, "DATABASE"=>271,
              "CAPTCHA_STATE_TTL"=>60, "CAPTCHA_TOKEN_MAX"=>4096) as $k => $v)
    define($k, $v);
define("SALT", "salt-5909");
define("ADMINHASH", sha1($_SERVER["SERVER_NAME"].$z."master-5909"));
define("SMARTCAPTCHA_SERVER_KEY", "ysc2_real");
$down = in_array($case, array("V6", "V8", "C1", "C3", "A1", "A2", "A4", "A5", "A7"), TRUE);
define("SMARTCAPTCHA_VALIDATE_URL", $down ? "http://127.0.0.1:1/validate" : "http://127.0.0.1:$port/validate");

class Died extends Exception { public $payload; function __construct($p){ parent::__construct(is_string($p) ? $p : ""); $this->payload = $p; } }
function check($cond, $msg){ if(!$cond){ fwrite(STDERR, "assert: $msg\n"); echo "assert: $msg\n"; exit(1); } }
function t9n($v){ return preg_match('/^\[RU\](.*?)\[EN\]/s', $v, $m) ? $m[1] : $v; }
function my_die($msg){ throw new Died($msg); }
function api_dump($json){ throw new Died(json_decode($json, true)); }
function isApi(){ return TRUE; }
function wlog($m, $f){ $GLOBALS["LOG"][] = $m; }
function Admin_alert($text){ $GLOBALS["ALERTS"][] = $text; }
function login(){ throw new Died("LOGIN_PAGE"); }
function Auth_cookie_opts($e){ return array(); }
function Pwd_verify($p, $h){ return $p === $h; }
function Pwd_needs_rehash($h){ return FALSE; }
function Update_Val($id, $v){ $GLOBALS["UPDATED"][$id] = $v; }
function Insert($up, $ord, $t, $v, $m){ $GLOBALS["INSERTED"][] = array($up, $t, $v); return 77; }
function Rotate_token_hashes($row, $u, $p, $ch){ return NULL; }
function updateTokens($row, $x){ $GLOBALS["GLOBAL_VARS"]["token"] = "usertok"; $GLOBALS["GLOBAL_VARS"]["xsrf"] = "userxsrf"; }
function hasValidTokenCookie(){ return FALSE; }
function Exec_sql($sql, $label){ $r = new stdClass; $r->i = 0; $r->rows = isset($GLOBALS["ROWS"][$label]) ? $GLOBALS["ROWS"][$label] : array(); return $r; }
function fk_fetch($r){ return $r->i < count($r->rows) ? $r->rows[$r->i++] : NULL; }
function fk_seek($r, $n){ $r->i = $n; }
function Token_key_sql($a){ return "1"; }

function extract_src($source, $start, $end = NULL){
    $s = strpos($source, $start);
    if($s === false) return NULL;
    if($end !== NULL) return substr($source, $s, strpos($source, $end, $s) - $s);
    $depth = 0;
    for($i = strpos($source, "{", $s); $i < strlen($source); $i++){
        if($source[$i] === "{") $depth++;
        elseif($source[$i] === "}" && --$depth === 0) return substr($source, $s, $i - $s + 1);
    }
}
$source = file_get_contents($indexPhp);
foreach(array("Is_local_server", "verifyCaptcha", "Captcha_check", "Captcha_unavailable_reason", "Captcha_fail_open",
              "Captcha_state_key", "Captcha_state_file", "Captcha_state_load", "Captcha_state_save",
              "Login_lock_left", "Login_locked_die", "incrementRetries", "Login_captcha_passed", "Login_captcha_die",
              "Login_captcha_required", "Admin_token", "Admin_xsrf", "Auth_conf", "Refresh_mode", "Login_json_fields") as $fn){
    $src = extract_src($source, "function $fn(");
    if($src !== NULL) eval($src);
}
eval(extract_src(file_get_contents(dirname($indexPhp)."/include/custom_domain.php"), "function Cd_captcha_response_ok("));
check(function_exists("verifyCaptcha"), "в index.php нет verifyCaptcha");

$auth = extract_src($source, 'case "auth":', 'case "confirm":');
check($auth !== NULL, "в index.php нет case auth");
$auth = str_replace(array("mysqli_fetch_array(", "mysqli_data_seek("), array("fk_fetch(", "fk_seek("), $auth);
eval('function run_auth(){ global $z; switch("auth"){ '.$auth.' } }');

function hits(){ return (int)@file_get_contents(getenv("YA_DIR")."/hits"); }
function fail_open(){ return isset($GLOBALS["CAPTCHA_FAIL_OPEN"]) ? $GLOBALS["CAPTCHA_FAIL_OPEN"] : NULL; }
function opened_logs(){ return count(array_filter(isset($GLOBALS["LOG"]) ? $GLOBALS["LOG"] : array(), function($m){ return strpos($m, "fail-open") !== false; })); }
function auth_try($login, $pwd, $token, $retries){
    $GLOBALS["_POST"] = array("login" => $login, "pwd" => $pwd);
    if($token !== NULL) $GLOBALS["_POST"]["smart-token"] = $token;
    $GLOBALS["UPDATED"] = array(); $GLOBALS["GLOBAL_VARS"] = array();
    $GLOBALS["ROWS"] = array("Authenticate user" => $retries === NULL ? array() : array(array("uid" => 5, "val" => $login,
        "pwd_id" => 6, "pwd" => "right", "tok" => 7, "token" => "t", "act" => 8, "xsrf" => 9, "retries_id" => 10, "retries" => $retries)));
    try { run_auth(); } catch(Died $d){ return $d->payload; }
    return NULL;
}
function is_captcha_403($r){ return is_array($r) && isset($r["captcha"]) && $r["captcha"] === "required"; }
function is_login($r){ return is_array($r) && isset($r["token"]); }
$t = time();
switch($case){
    case "V1": check(verifyCaptcha("ok") === TRUE, "ok не пропущен"); check(fail_open() === NULL, "ok засчитан как сбой"); break;
    case "V2": check(verifyCaptcha("bad") === FALSE, "неверный токен пропущен"); break;
    case "V3": check(verifyCaptcha("e413") === FALSE, "4xx засчитан как сбой — вход открыт ответом Яндекса"); break;
    case "V4": check(verifyCaptcha("e503") === TRUE, "503 закрыл вход"); check(fail_open() === "http 503", "причина: ".var_export(fail_open(), TRUE)); break;
    case "V5": check(verifyCaptcha("html") === TRUE, "не-JSON закрыл вход"); check(fail_open() === "not json", "причина: ".var_export(fail_open(), TRUE)); break;
    case "V6": check(verifyCaptcha("x") === TRUE, "нет соединения — вход закрыт"); check(fail_open() === "connect", "причина: ".var_export(fail_open(), TRUE)); break;
    case "V7": check(verifyCaptcha("") === FALSE, "пустой токен при доступном сервисе пропущен"); break;
    case "V8": check(verifyCaptcha("") === TRUE, "пустой токен при сбое — вход закрыт"); break;
    case "V9": check(verifyCaptcha(str_repeat("a", 5000)) === FALSE, "длинный токен пропущен"); check(hits() === 0, "длинный токен ушёл в Яндекс"); break;
    case "C1":
        for($i = 0; $i < 3; $i++) check(verifyCaptcha("x$i") === TRUE, "сбой закрыл вход на попытке $i");
        # первая проверка ходит в сеть, следующие берут запомненный сбой (запись «cached»)
        check(strpos($GLOBALS["LOG"][0], "cached") === false && strpos($GLOBALS["LOG"][1], "cached") !== false
            && strpos($GLOBALS["LOG"][2], "cached") !== false, "повторные проверки снова ходят в сеть: ".implode(" | ", $GLOBALS["LOG"]));
        $st = Captcha_state_load();
        check($st["s"] === "down" && $st["why"] === "connect", "сбой не запомнен: ".json_encode($st));
        Captcha_state_save(array("s" => "down", "ts" => time(), "why" => "dns", "alert" => $st["alert"]));
        check(verifyCaptcha("y") === TRUE && fail_open() === "dns", "запомненный сбой перепроверен (причина ".fail_open().")");
        check(count($GLOBALS["ALERTS"]) === 1, "алертов ".count($GLOBALS["ALERTS"]).", ждали 1");
        check(opened_logs() === 4, "записей fail-open в журнале ".opened_logs().", ждали 4"); break;
    case "C2":
        check(verifyCaptcha("bad") === FALSE, "неверный токен пропущен");
        check(verifyCaptcha("") === FALSE && verifyCaptcha("") === FALSE, "пустой токен пропущен");
        check(hits() === 1, "запросов к Яндексу ".hits().", ждали 1"); break;
    case "C3":
        Captcha_state_save(array("s" => "down", "ts" => time() - CAPTCHA_STATE_TTL - 1, "why" => "dns", "alert" => time() - CAPTCHA_STATE_TTL - 1));
        check(verifyCaptcha("x") === TRUE && fail_open() === "connect", "старый сбой не перепроверен (причина ".fail_open().")");
        check(count($GLOBALS["ALERTS"]) === 1, "после TTL алерт не повторён"); break;
    case "C4":
        Captcha_state_save(array("s" => "down", "ts" => time() + 3600, "why" => "dns", "alert" => 0));
        check(verifyCaptcha("bad") === FALSE, "запись из будущего открыла вход неверному токену");
        check(hits() === 1, "Яндекс не перепроверен"); break;
    case "A1": check(is_login(auth_try("bob", "right", NULL, "2:$t")), "сбой капчи закрыл вход с верным паролем"); break;
    case "A2": $r = auth_try("bob", "wrong", NULL, "2:$t");
        check(!is_login($r), "неверный пароль впустил");
        check(isset($GLOBALS["UPDATED"][10]) || !empty($GLOBALS["INSERTED"]), "неудача не засчитана — подбор без счётчика");
        check(is_captcha_403($r), "ответ отличается от «нужна капча» — сбой капчи виден снаружи: ".json_encode($r, JSON_UNESCAPED_UNICODE)); break;
    case "A7": $r = auth_try("bob", "wrong", NULL, "1:$t");
        check(!is_login($r) && !is_captcha_403($r), "до обязательной капчи ответ сменился на «нужна капча»"); break;
    case "A3": check(is_captcha_403(auth_try("bob", "right", NULL, "2:$t")), "при доступном сервисе вошёл без капчи"); break;
    case "A4": $r = auth_try("bob", "right", NULL, "5:$t");
        check(!is_login($r) && !is_captcha_403($r), "окно блокировки не сработало"); break;
    case "A5": check(is_captcha_403(auth_try("admin", "master-5909", "x", NULL)), "admin вошёл без капчи при сбое"); break;
    case "A6": check(is_captcha_403(auth_try("bob", "right", "bad", "0:$t")), "неверный токен впустил"); break;
    case "R1":
        $h = array("HTTP/1.1 200 OK");
        check(Captcha_unavailable_reason(false, NULL, array("message" => "file_get_contents(): php_network_getaddresses: getaddrinfo for smartcaptcha.yandexcloud.net failed: Temporary failure in name resolution")) === "dns", "dns");
        check(Captcha_unavailable_reason(false, NULL, array("message" => "file_get_contents(https://x): Failed to open stream: Connection timed out")) === "timeout", "timeout");
        check(Captcha_unavailable_reason(false, NULL, array("message" => "Failed to open stream: Connection refused")) === "connect", "connect");
        check(Captcha_unavailable_reason("x", array("HTTP/1.1 502 Bad Gateway"), NULL) === "http 502", "http 502");
        check(Captcha_unavailable_reason("x", $h, NULL) === "not json", "not json");
        check(Captcha_unavailable_reason('{"status":"failed"}', array("HTTP/1.1 400 Bad Request"), NULL) === "", "4xx — ответ");
        check(Captcha_unavailable_reason('{"status":"ok"}', $h, NULL) === "", "ok — ответ"); break;
}
echo "OK\n";
