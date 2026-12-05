<?php
error_reporting(E_ALL);
ini_set('log_errors', 1);
ini_set('error_log', 'logs/php-error.log');

# <time-limit-4322>
# Предел времени обработки запроса (issue #4322).
#
# Запрос ограничен по времени: по умолчанию 30 секунд, GET-параметр TIME задаёт другое
# значение в секундах, потолок — 600 секунд (10 минут). Предел ставится сразу в четырёх
# местах, потому что каждое из них закрывает свой сценарий «работает вечно»:
#   • PHP           — set_time_limit(): циклы и разбор данных внутри скрипта;
#   • клиент MySQL  — MYSQLI_OPT_READ_TIMEOUT (include/connection.php): PHP не ждёт ответа
#                     БД дольше потолка. Собственный таймер PHP в ожидании ответа MySQL не
#                     тикает, поэтому без этого set_time_limit на mysqli_query не действует;
#   • сервер MySQL  — SET SESSION max_statement_time (MariaDB) / max_execution_time (MySQL):
#                     БД сама прерывает затянувшийся SELECT, даже если PHP уже убит и
#                     клиента у запроса нет;
#   • KILL QUERY    — при завершении PHP (таймаут, фатальная ошибка, обрыв клиента) запрос,
#                     оставшийся в работе, добивается отдельным соединением.
#
# Серверный предел MySQL/MariaDB останавливает только SELECT, поэтому KILL QUERY нужен и
# как страховка для остальных запросов.

define("TIME_LIMIT_DEFAULT", 30);   # секунд по умолчанию, когда TIME не передан
define("TIME_LIMIT_MAX", 600);      # потолок: 10 минут
define("TIME_LIMIT_SQL_SLACK", 5);  # запас клиентского read-таймаута над серверным пределом

# Ошибки MySQL/MariaDB, означающие «запрос прерван по времени или соединение потеряно»:
# 1969 ER_STATEMENT_TIMEOUT (MariaDB), 3024 ER_QUERY_TIMEOUT (MySQL),
# 2006 gone away, 2013 lost connection (сработал MYSQLI_OPT_READ_TIMEOUT).
function Sql_timeout_errno($errno){
    return in_array((int)$errno, array(1969, 3024, 2006, 2013), TRUE);
}

# Запрошенный предел: GET-параметр TIME в секундах, обрезанный потолком TIME_LIMIT_MAX.
function Time_limit_requested(){
    if(isset($_GET["TIME"]) && is_numeric($_GET["TIME"]))
        return max(1, min(TIME_LIMIT_MAX, (int)$_GET["TIME"]));
    return TIME_LIMIT_DEFAULT;
}

# Поднять предел до $seconds секунд (не выше TIME_LIMIT_MAX) и вернуть действующий предел.
# Предел только повышается: повторный вызов с тем же или меньшим значением ничего не делает
# и НЕ перезапускает таймер PHP — иначе вызов внутри цикла продлевал бы работу бесконечно.
function Limit_time($seconds){
    $seconds = min(TIME_LIMIT_MAX, max(1, (int)$seconds));
    $current = isset($GLOBALS["TIME_LIMIT"]) ? (int)$GLOBALS["TIME_LIMIT"] : 0;
    if($seconds <= $current)
        return $current;
    $GLOBALS["TIME_LIMIT"] = $seconds;
    @set_time_limit($seconds);
    Limit_sql_time($seconds);
    return $seconds;
}

# Серверный предел на выполнение запроса в текущей сессии БД.
# MariaDB: max_statement_time (секунды), MySQL 5.7.8+: max_execution_time (миллисекунды).
function Limit_sql_time($seconds, $connection = NULL){
    if($connection === NULL)
        $connection = isset($GLOBALS["connection"]) ? $GLOBALS["connection"] : NULL;
    if(!($connection instanceof mysqli))
        return FALSE;
    $seconds = min(TIME_LIMIT_MAX, max(1, (int)$seconds));
    $sql = Is_mariadb($connection)
        ? "SET SESSION max_statement_time=$seconds"
        : "SET SESSION max_execution_time=".($seconds * 1000);
    return (bool)@mysqli_query($connection, $sql);
}

# Сервер БД — MariaDB (а не MySQL). Без соединения — FALSE (поведение MySQL).
function Is_mariadb($connection = NULL){
    if($connection === NULL)
        $connection = isset($GLOBALS["connection"]) ? $GLOBALS["connection"] : NULL;
    if(!($connection instanceof mysqli))
        return FALSE;
    return stripos((string)@mysqli_get_server_info($connection), "mariadb") !== FALSE;
}

# Отметить запрос как выполняющийся: по этой метке запрос добивается на сервере,
# если PHP завершится прямо во время него.
function Sql_running($sql){
    $GLOBALS["SQL_RUNNING"] = $sql;
}

function Sql_running_done(){
    $GLOBALS["SQL_RUNNING"] = "";
}

# Убить запрос, оставшийся выполняться на сервере БД. Основное соединение занято этим же
# запросом (или уже разорвано по read-таймауту), поэтому KILL QUERY идёт отдельным
# соединением по реквизитам из $GLOBALS["DB_CONN"] (заполняет include/connection.php).
function Kill_sql_query(){
    if(empty($GLOBALS["SQL_RUNNING"]) || empty($GLOBALS["SQL_THREAD_ID"]) || empty($GLOBALS["DB_CONN"]))
        return FALSE;
    $thread = (int)$GLOBALS["SQL_THREAD_ID"];
    $sql = (string)$GLOBALS["SQL_RUNNING"];
    Sql_running_done();  # метку снимаем сразу: добиваем запрос один раз
    $db = $GLOBALS["DB_CONN"];
    $killer = @mysqli_init();
    if(!$killer)
        return FALSE;
    @mysqli_options($killer, MYSQLI_OPT_CONNECT_TIMEOUT, 5);
    if(defined("MYSQLI_OPT_READ_TIMEOUT"))
        @mysqli_options($killer, MYSQLI_OPT_READ_TIMEOUT, 5);
    $ok = FALSE;
    if(@mysqli_real_connect($killer, $db["host"], $db["user"], $db["password"], $db["name"], $db["port"])){
        $ok = (bool)@mysqli_query($killer, "KILL QUERY $thread");
        @mysqli_close($killer);
    }
    Time_limit_log("KILL QUERY $thread ".($ok ? "ok" : "fail").": ".substr($sql, 0, 500));
    return $ok;
}

# Запись в лог базы; на ранних стадиях запроса wlog() и имя базы могут быть ещё недоступны.
function Time_limit_log($text){
    if(function_exists("wlog") && isset($GLOBALS["z"]) && defined("LOGS_DIR"))
        wlog("[time limit ".(isset($GLOBALS["TIME_LIMIT"]) ? $GLOBALS["TIME_LIMIT"] : "?")."c] $text", "log");
    else
        error_log("[time limit] $text");
}
# </time-limit-4322>

ignore_user_abort(FALSE);
Limit_time(Time_limit_requested());

register_shutdown_function(function() {
    $error = error_get_last();
    $timeout = $error && ($error['type'] === E_ERROR)
                && (strpos($error['message'], 'Maximum execution time') !== FALSE);
    # PHP завершается — запрос, оставшийся в работе, добиваем на сервере БД: иначе
    # он продолжает молотить CPU уже без клиента (issue #4322).
    Kill_sql_query();
    if ($error && in_array($error['type'], [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR])) {
        if ($timeout && !headers_sent())
            header('HTTP/1.1 504 Gateway Timeout');
        header('Content-Type: application/json');
        echo json_encode([
            'error' => $timeout ? 'Time limit exceeded' : 'PHP Fatal error',
            'message' => $error['message'],
            'file' => $error['file'],
            'line' => $error['line'],
            'time_limit' => isset($GLOBALS["TIME_LIMIT"]) ? $GLOBALS["TIME_LIMIT"] : NULL
        ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if(function_exists("logRequest"))  # exit отменяет остальные обработчики — строку запроса пишем здесь
            logRequest();
        exit;
    }
});

header("Cache-Control: no-store, no-cache, must-revalidate");
header("Pragma: no-cache");
header('Access-Control-Allow-Headers: X-Authorization, x-authorization,Content-Type,content-type,Origin,Authorization,authorization');
header('Access-Control-Allow-Methods: *');
header('Access-Control-Allow-Origin: *');
mb_internal_encoding("UTF-8");
if(function_exists('mysqli_report'))
    mysqli_report(MYSQLI_REPORT_OFF);

define("DB_MASK", "/^[a-z][a-z0-9_]{0,14}$/i");  # Имя базы: первая — буква (#5186)
define("USER_DB_MASK", "/^[a-z]\w{2,14}$/i");  # Mask for the DB name validation
define("DIR_MASK", "/^[a-z0-9_-]+$/i");  # Mask for the dir name validation
define("FILE_MASK", "/^[a-z0-9_.-]+$/i");
define("LOGS_DIR", __DIR__."/logs/");  # Logs files folder: абсолютный путь — при CGI функции завершения (register_shutdown_function) работают не из корня сайта (python2node#866)
# Журнал JSON Lines (#5104). Предел ротации — LOG_ROTATE_MB (по умолчанию 50), можно задать в
# include/connection.php.
define("LOG_VAL_MAX", 2048);  # значение длиннее — обрезается, полная длина в old_len/new_len
define("LOG_IMPORT_ROWS", 16);  # импорт с большим числом изменений пишется одной сводкой
define("LOG_ROWS_MAX", 1000);  # изменение, задевшее больше строк, пишется op:"sql" без old/new
define("LOG_READ_LIMIT", 10000);  # чтение журнала (#5103): строк на страницу
define("LOG_READ_BLOCK", 65536);  # файл читается с конца блоками этого размера
define("LOG_READ_SCAN_MB", 256);  # больше за один запрос не просматривается — продолжение по курсору
define("LOG_READ_SKEW_S", 300);  # запас since на строки, записанные не по порядку ts
# ИИ-агент: задачи (AI_AGENT_JOBS_*) и история диалогов (AI_AGENT_CHAT*). Объявлены здесь, а не
# рядом с функциями: маршрут callback агента стоит выше их объявлений и завершает запрос сразу —
# функции в PHP видны во всём файле, а define() ниже маршрута ещё не выполнен (crm#5435).
if(!defined("AI_AGENT_JOBS_MAX")) define("AI_AGENT_JOBS_MAX", 20);
if(!defined("AI_AGENT_JOBS_TTL")) define("AI_AGENT_JOBS_TTL", 24 * 3600);
if(!defined("AI_AGENT_CHATS_MAX")) define("AI_AGENT_CHATS_MAX", 50);
if(!defined("AI_AGENT_CHAT_TURNS_MAX")) define("AI_AGENT_CHAT_TURNS_MAX", 100);
if(!defined("AI_AGENT_CHAT_TITLE_LEN")) define("AI_AGENT_CHAT_TITLE_LEN", 60);
# The kind of a row queued by Insert_batch() - see its comment. Defined up here because the top-level
# code calling it runs before the line the function is declared on: functions hoist, define() does not.
define("BATCH_ASIS", -1);
define("BATCH_SCALAR", 0);
define("BATCH_REF", 1);
define("BATCH_MULTI", 2);
define("BATCH_LIMIT", 31000);  # Max length of the INSERT the batch is glued into
define("USER", 18);
define("DATABASE", 271);
define("PHONE", 30);
define("XSRF", 40);
define("EMAIL", 41);
define("ROLE", 42);
define("ADMINROLE", 145);
define("ACTIVITY", 124);
define("PASSWORD", 20);
define("RETRIES", 301); # #3581: счётчик попыток входа должен совпадать с реквизитом
                        # «Retries» у типа USER (в боевых базах его id=301). Раньше код
                        # читал/писал t=300 — отдельный, невидимый в админке узел, который
                        # залипал на лимите и давал «превышено» при «пустом» Retries.
define("RETRIES_LIMIT", 5);
define("CHECKCODE_RETRIES_LIMIT", 2);
define("CAPTCHA_AFTER_RETRIES", 2);   # #1139: со стольких неудач подряд у логина вход только с капчей
define("CAPTCHA_STATE_TTL", 60);       # #5909: сколько секунд помнить недоступность/доступность сервиса капчи
define("CAPTCHA_TOKEN_MAX", 4096);    # #5909: длиннее токен не шлём в Яндекс (413 не должен открыть вход)
define("TOKEN", 125);
# python2node#1043: сессии на устройство, MCP-токены, блокировка подбора (функции — в блоке auth-1043)
defined("SESSION_IDLE") || define("SESSION_IDLE", 30*86400);
defined("SESSION_LIFETIME") || define("SESSION_LIFETIME", 365*86400);
define("SESSION_TOUCH", 86400);
define("SESSION_ROTATE", 7*86400);
define("SESSION_MAX", 30);           # сессий на пользователя: старые сверх этого удаляются
define("MCP_EXCHANGE_TTL", 600);
define("MCP_TOKEN_TTL_DAYS", 90);    # наибольший срок MCP-токена
define("MCP_SCOPES", "read:r,write:w,delete:d,rights:g,schema:s");
define("LOGIN_LOCK_S", 900);         # после RETRIES_LIMIT неудач подряд вход закрыт на столько секунд
defined("AUTH_COOKIE_SAMESITE") || define("AUTH_COOKIE_SAMESITE", "Lax");
# #5205: режим refresh/access для API-клиентов — AUTH_TOKENS ("session" | "refresh"), ACCESS_TTL (сек, 900),
# REFRESH_TTL (простой refresh, сек, 30 дн.). Задаются define в include/connection.php или INTEGRAM_<имя>;
# читаются функцией Auth_conf при запросе (connection.php подключается ниже этих строк).
define("SECRET", 130);
define("QR_LOGIN_TTL", 120);  # Вход по QR: время жизни кода, сек (#4667)
define("QR_LOGIN_MAX", 200);  # Вход по QR: одновременных сессий на базу
define("QR_LOGIN_MAX_IP", 5); # Вход по QR: одновременных сессий с одного адреса (#4677)
define("QR_CODE_MASK", "/^[a-f0-9]{32,64}$/");  # Вход по QR: формат кода и секрета
define("VERSION", 120);  # cache-bust версия ассетов (?0{_global_.version}); НЕ бить при правках js/css — версию поднимать посуффиксно в шаблоне (?{_global_.version}.N), см. docs/WORKSPACE_DEVELOPMENT_GUIDE.md §2
define("VAL_LIM", 127);  # Maximum length of the value (val) field on UI

# Свой домен базы (#5573): проверка Caddy перед выпуском сертификата и перевод чистого адреса
# своего домена в /<база>/… — до разбора REQUEST_URI.
require_once __DIR__."/include/custom_domain.php";
Cd_route();
# Страж данных ИИ-чата из ЛК (#5654): оплата с баланса и настройка на сервисе агента.
require_once __DIR__."/include/ai_guard_lk.php";

$com = explode("?", strtolower($_SERVER["REQUEST_URI"]));
$com = explode("/", $com[0]);
if(isset($com[1]))
	$z = $com[1]; # Get the DB name
else
    $z = "my";
    
if($z==="auth.asp" && !empty($_GET['code'])){
    # Guard against duplicate OAuth callback requests (CDN replay, browser retry, link-preview
    # crawlers) for all providers.  Two scenarios:
    #   (a) Concurrent: two requests arrive with the same code at the same time — a lock file
    #       serialises them; the second waits and then redirects.
    #   (b) Sequential: a bot fetches the URL after the browser already exchanged the code —
    #       a "used" marker file (TTL 10 min) detects this and redirects immediately.
    $oauthCodeHash = md5($_GET['code']);
    $oauthLockFile = sys_get_temp_dir()."/oauth_".$oauthCodeHash.".lock";
    $oauthUsedFile = sys_get_temp_dir()."/oauth_".$oauthCodeHash.".used";
    $oauthState = isset($_GET['state']) ? $_GET['state'] : '';
    $oauthDupDb = (strpos($oauthState, 'yandex:') === 0) ? urldecode(substr($oauthState, 7)) : "";
    if(file_exists($oauthUsedFile) && (time() - filemtime($oauthUsedFile)) < 600){
        wlog("[OAuth] duplicate callback detected (code already exchanged), code_prefix=".substr($_GET['code'], 0, 8), "log");
        header("Location: /".($oauthDupDb !== "" && preg_match(USER_DB_MASK, $oauthDupDb) ? $oauthDupDb : "my"));
        die();
    }
    $oauthLockFp = fopen($oauthLockFile, 'c');
    if($oauthLockFp && !flock($oauthLockFp, LOCK_EX | LOCK_NB)){
        # Another request is already exchanging this code — wait for it, then redirect.
        wlog("[OAuth] duplicate callback detected (code already in use), code_prefix=".substr($_GET['code'], 0, 8), "log");
        flock($oauthLockFp, LOCK_EX); # blocking wait
        flock($oauthLockFp, LOCK_UN);
        fclose($oauthLockFp);
        header("Location: /".($oauthDupDb !== "" && preg_match(USER_DB_MASK, $oauthDupDb) ? $oauthDupDb : "my"));
        die();
    }
    $z = "my";
}
elseif($z==="auth.asp" && !empty($_GET['error'])){
    # OAuth error callback (e.g. access_denied from Yandex or Google)
    include "include/connection.php";
    login("", "", "oauthError", htmlspecialchars($_GET['error']));
}
elseif(!preg_match(DB_MASK, $z)){
    # 404, а не 200: сюда попадает любой мусорный URL с вебрута (опечатки,
    # удалённые *.html — у них точка в имени, DB_MASK её не пропускает).
    # Ответ 200 плодил в Яндексе «малоценные» дубли на каждый битый адрес.
    http_response_code(404);
    Die_bad_path($z);
}

# Callback асинхронного ИИ-агента (server-to-server, без сессии). Принимаем результат
# здесь — до подключения к БД и до Validate_Token(); аутентификация — секрет per-job
# в заголовке X-Agent-Secret (см. handleAiAgentCallback / docs/ai-agent-endpoint.md).
# Хранилище задач файловое, поэтому соединение с БД не требуется.
if((isset($com[2]) ? $com[2] : "") === "ai"
    && (isset($com[3]) ? $com[3] : "") === "agent"
    && (isset($com[4]) ? $com[4] : "") === "callback"){
    handleAiAgentCallback($z);
}

$locale = isset($_COOKIE[$z."_locale"]) ? $_COOKIE[$z."_locale"] : (isset($_COOKIE["my_locale"]) ? $_COOKIE["my_locale"] : "RU");
include "include/connection.php";
# #5269/#5615: до диспетчера запросов — logChange() зовёт Ws_collect() уже в /my/register (newUser).
# После connection.php: там могут стоять define WS_* раньше умолчаний модуля.
require_once __DIR__ . "/include/ws_push.php";
require_once __DIR__ . "/include/push.php";	# #5797: пуши мобильного приложения по уведомлениям (FCM)
Secrets_guard($z);  # #1139: дефолтные секреты на сервере — отказ, а не воспроизводимый мастер-токен
# Check the DB existence
# #4539: проверочный запрос НЕ ставится под добивание (Sql_running/KILL QUERY). Он короткий по
# построению — `LIMIT 1` по только что открытому соединению, — и добивать в нём нечего: серверный
# предел сессии (max_statement_time, выставлен в include/connection.php строкой выше) остановит
# его сам, а метка «запрос в работе» нужна долгим запросам, которые переживают смерть PHP.
$billingSql = "SELECT bal.val FROM $z db LEFT JOIN my ON my.t=".DATABASE." AND my.val='$z'
				LEFT JOIN my bal ON bal.up=db.up AND bal.t=285
				LIMIT 1";
$billing = mysqli_query($connection, $billingSql);
if(!$billing && ($z !== "auth.asp")){
	# Проверочный запрос упал. mysqli_errno()===1146 (нет таблицы $z) означает, что
	# запрошенной базы не существует: API-клиенту — структурированная ошибка [{error}] + 404,
	# браузеру — дружелюбная страница входа start.html (login → r=dBNotExists, тост «База …
	# не найдена» в js/app.js). Имя берём из $z (запрошенная база из URL), а не из $dbName
	# (имя MySQL-подключения). Иная ошибка SQL при проверке базы — это сбой сервера (500),
	# а не отсутствие базы. #4247 (регресс #2479: раньше $errno не присваивался → ветка
	# login() была мёртвой, а die() печатал пустой $dbName вместо запрошенной базы).
	$errno = mysqli_errno($connection);
	# Проверочный запрос упёрся в предел времени (#4322) — база на месте, просто БД не ответила
	# в отведённое время (например, таблица заблокирована). Отвечаем 504, а не «базы нет».
	# #4539: отвечаем, но НЕ добиваем — запрос короткий, убивать нечего (см. выше).
	if(Sql_timeout_errno($errno))
		Die_sql_timeout($billingSql, "DB check", FALSE);
	if($errno === 1146){
		if(isApi())
			my_die(t9n("[RU]База «{$z}» не найдена[EN]The «{$z}» database was not found"), "404 Not Found");
		login($z, "", "dBNotExists", t9n("[RU]База «{$z}» не найдена[EN]The «{$z}» database was not found"));
	}
	my_die(t9n("[RU]Не удалось открыть базу «{$z}»[EN]Failed to open the «{$z}» database"), "500 Internal Server Error");
}
# Служебный вызов биллинга (#5206): POST /{db}/billing/add, без сессии, по X-Billing-Token.
if((isset($com[2]) ? $com[2] : "") === "billing" && (isset($com[3]) ? $com[3] : "") === "add")
    handleBillingAdd($z);
# #5654: сверхлимитный пакет стража данных ИИ-чата — POST /my/billing/guard_pack, тоже по X-Billing-Token.
if($z === "my" && (isset($com[2]) ? $com[2] : "") === "billing" && (isset($com[3]) ? $com[3] : "") === "guard_pack")
    handleGuardPack();
																									
# TRACE_IT включается после Validate_Token() и только администратору — Trace_start()
$row = mysqli_fetch_assoc($billing);
if(isset($row["val"]) && ((int)$row["val"] < 0.01))
	trace("Billing: read only");
# Fetch all the parameters from the body
$rawInput = file_get_contents('php://input');
if(strlen($rawInput)){
    $json = json_decode($rawInput, true);
    if(json_last_error() === JSON_ERROR_NONE)
        foreach($json AS $key => $value)
            $_POST[$key] = $_REQUEST[$key] = $value;
}
# Строка запроса пишется при завершении PHP — с пользователем, кодом ответа и временем (#5104).
# Секреты в параметрах маскирует logParams(): `c`/`s` — код и секрет входа по QR (#4677).
register_shutdown_function("logRequest");
if(($z === "my") && ((isset($com[2]) ? $com[2] : "") === "coresso")) # ideav/python2node#1288: вход в базу на новом ядре
    Core_sso_enter();
if(($z === "my") && ((isset($com[2]) ? $com[2] : "") === "register")){ # Register the user
    # Check if this is a confirmation request
    if(isset($_GET["c"]) && isset($_GET["u"])){
    	$u = (int)$_GET["u"];
    	if($u > 0){
			$hash = $_GET["c"];
			if(preg_match('/^[a-z0-9]{6,128}$/', $hash) !== 1)
				my_die("Invalid confirmation code");
        	$result = Exec_sql("SELECT user.val user, user.id uid, token.id tok, token.val token, xsrf.id xsrf, act.id act, pwd.val pwd, pwd.id pid, email.val email
                                FROM $z user LEFT JOIN $z token ON token.up=user.id AND token.t=".TOKEN." AND ".Token_key_sql("token")
                                        ." LEFT JOIN $z xsrf ON xsrf.up=user.id AND xsrf.t=".XSRF
                                        ." LEFT JOIN $z pwd ON pwd.up=user.id AND pwd.t=".PASSWORD
                                        ." LEFT JOIN $z act ON act.up=user.id AND act.t=".ACTIVITY
                                        ." LEFT JOIN $z email ON email.up=user.id AND email.t=".EMAIL
                                ." WHERE user.id=$u AND pwd.val='$hash' AND user.t=".USER
							, "Check user & conf code");
        	if($row = mysqli_fetch_array($result))
        		if($row["uid"]){ # User found
        			# Update the user in the CRM
        			Exec_sql("UPDATE $z SET val='".$row["token"]."' WHERE id=".$row["pid"], "Update user's password");
        			updateTokens($row, array((string)$row["token"]));  # до подтверждения в токене лежал хеш пароля
                	createDb($row["uid"], "", $row["email"], $row["pwd"]);
                	$back = Sso_back_redirect();  # ideav/courses#84: назад в базу, откуда отправили на регистрацию
            		header("Location: ".($back !== "" ? $back : "/$z"));
            		die();
                }
    	}
		login($z, "", "EXPIRED");
    }
    elseif(isset($_POST["email"])){
        $email = addslashes($_POST["email"]);
        $msg = "";
    	if(!preg_match("/.+@.+\..+/i", $email))
    		$msg .= t9n("[RU]Вы ввели неверный email[EN]Please provide a correct email")."<br/><br/>\n";
    	if(!strlen($_POST["regpwd"]) || !strlen($_POST["regpwd1"]))
    		$msg .= t9n("[RU]Введен пустой пароль[EN]Please input the password")."<br/><br/>\n";
    	elseif(strlen($_POST["regpwd"]) < 6)
    		$msg .= t9n("[RU]Введенный вами пароль слишком короток (менее 6 символов)[EN]The password must be at least 6 characters long")."<br/><br/>\n";
    	elseif($_POST["regpwd"] != $_POST["regpwd1"])
    		$msg .= t9n("[RU]Введенные вами пароли не совпадают[EN]Repeat the same password twice")."<br/><br/>\n";
    	if(!strlen($_POST["agree"]))
    		$msg .= t9n("[RU]Пожалуйста, поставьте отметку, что ознакомились с&nbsp;Лицензионным соглашением"
    		    ."[EN]Please confirm that you have read the&nbsp;<a href=\"offer.html\">papers to protect you")."<br/><br/>\n";
        if(!hasValidTokenCookie() && !verifyCaptcha(isset($_POST["smart-token"]) ? $_POST["smart-token"] : ""))
            $msg .= t9n("[RU]Пожалуйста, пройдите проверку капчи.[EN]Please complete the captcha verification.")."<br/><br/>\n";
        # Stage one: Inform of the errors, if any, and let him try again
        if(strlen($msg))
        	my_die($msg);
        
        # Адрес уже в базе. Развилка по тому, ПОДТВЕРЖДЁН ли владелец: подтверждение
        # создаёт пользователю базу (запись t=DATABASE, см. createDb). Есть база —
        # аккаунт настоящий, отвечаем "уже зарегистрирован". Базы нет — регистрация
        # прошла, но подтверждение не завершено: письмо со ссылкой отправлено и, судя
        # по #4639, могло осесть в спаме. Прежний errMailExists загонял такого
        # пользователя в тупик (письма нет, повторно запросить нельзя); вместо него —
        # понятное сообщение, куда смотреть (#4794).
        if($row = mysqli_fetch_array(Exec_sql("SELECT db.id dbid FROM $z email"
        		." LEFT JOIN $z db ON db.up=email.up AND db.t=".DATABASE
        		." WHERE email.val='$email' AND email.t=".EMAIL." LIMIT 1", "Check user name uniquity"))){
        	if($row["dbid"])	# Подтверждённый аккаунт с базой — адрес действительно занят
        		my_die(t9n("[RU]Этот email уже зарегистрирован.[EN]This email is already registered")." [errMailExists]");
        	else			# Регистрация есть, но не подтверждена — письмо не дошло
        		my_die(t9n("[RU]Этот адрес уже зарегистрирован, но регистрация не подтверждена. Письмо со ссылкой мы отправили на него — проверьте почту и папку «Спам». Если письма нет, напишите нам.[EN]This address is already registered but not yet confirmed. We emailed a confirmation link to it — check your inbox and Spam folder. If there is no email, contact us.")." [errMailPending]");
        }

        # Insert new user and its data into CRM
        $id = newUser($email, $email, "115", "", "");
		# Save password into token so that the user cannot log in until the confirmation
        Insert($id, 1, TOKEN, Pwd_hash($_POST["regpwd"]), "Insert password");
        $confirm = Reg_confirm_code();
        Insert($id, 1, PASSWORD, $confirm, "Insert confirmation code"); # Save confirmation code into password
        if(isset($_COOKIE["_aff"]))
            Insert($id, 1, 1012, (int)$_COOKIE["_aff"], "Insert the affiliate ref");
        if(isset($_COOKIE["yd_param"])){
			$campId = htmlspecialchars($_COOKIE["yd_param"]);
            Insert($id, 1, 304, $campId, "Insert the campaign tag");
		}
		else
			$campId = "";
        $db = mail2DB($email, $id);
        # Inform the admin
        mysendmail(ADMINEMAIL, "Registration from $campId ".$_SERVER["SERVER_NAME"].": $email"
        	, "Email: ".$email."\nhttps://".$_SERVER["SERVER_NAME"]."/$db/object/".USER);
        # Пришёл с лендинга курсов (cookie ig_src ставит кнопка «Стать агентом» на ideav.ru/kurs/) — в чат заявок
        if(isset($_COOKIE["ig_src"]) && preg_match('/^[a-z0-9-]{1,32}$/', $_COOKIE["ig_src"]))
            regNotifyTelegram($_COOKIE["ig_src"], $email, $id, isset($_COOKIE["_aff"]) ? (int)$_COOKIE["_aff"] : 0, $campId
                , isset($_COOKIE["ig_utm"]) && is_string($_COOKIE["ig_utm"]) ? $_COOKIE["ig_utm"] : "");
        # Send the confirmation letter to the new user
        mysendmail($email, t9n("[RU]Регистрация на сервисе [EN]Registration from ").$_SERVER["SERVER_NAME"]
        	, t9n("[RU]\r\nЗдравствуйте![EN]Hello my friend,")."\r\n\r\n"
        	    .t9n("[RU]Для подтверждения регистрации пройдите по ссылке:[EN]To complete the registration click the following link:")
        	        ."\r\nhttps://".$_SERVER["SERVER_NAME"]."/my/register?u=$id&c=$confirm\r\n"
        		.t9n("[RU]или скопируйте её и откройте в Вашем web-браузере.\r\nЭта ссылка действительна в течение трех дней."
        		    ."[EN]or copy its text and open it in your Internet browser.\r\nThe link will expire in 3 days.")
        		."\r\n".t9n("[RU]Имя вашей базы[EN]The name of your database").": $db, ".t9n("[RU]пользователь[EN]user").": $db"
        		."\r\n\r\n".t9n("[RU]После подтверждения ваша база будет здесь[EN]After the confirmation you will find your database here")
                	.":\r\nhttps://".$_SERVER["SERVER_NAME"]."/$db?login=$db"
        		."\r\n\r\n".t9n("[RU]С уважением,\r\nКоманда Интеграм[EN]Best regards,\r\nIdeaV team")
        		."\r\n\r\n".t9n("[RU]Если вы не хотите получать от нас писем, связанных с регистрацией, вы можете отписаться от оповещений:"
                                ."\r\nhttps://".$_SERVER["SERVER_NAME"]."/my/register?optout=$id"
        	                ."[EN]In case you do not want to receive messages regarding your registration, unsubscribe here:"
                                ."\r\nhttps://".$_SERVER["SERVER_NAME"]."/my/register?optout=$id"));
    	login($db, "", "toConfirm");
    }
    elseif(isset($_GET["optout"]))
        die(t9n("[RU]Вы отписались от рассылки для [EN]You have cancelled the email subscription for ").htmlspecialchars($_GET["optout"]));
    else
        my_die("Запрос не распознан");
}
elseif(($z == "my") && !empty($_GET['code'])){
    $isYandex = isset($_GET['state']) && strpos($_GET['state'], 'yandex') === 0;
    if($isYandex){
        # Yandex OAuth: exchange code for token
        $oauthCodePrefix = substr($_GET['code'], 0, 8);
        $oauthState = isset($_GET['state']) ? $_GET['state'] : '';
        # HTTP_HOST reflects the Host header the client sent (e.g. "ideav.ru") even behind a
        # reverse proxy, whereas SERVER_NAME may return the internal/configured hostname.
        # This must exactly match the redirect_uri sent by the browser in the /authorize step.
        $oauthHost = isset($_SERVER["HTTP_HOST"]) ? $_SERVER["HTTP_HOST"] : $_SERVER["SERVER_NAME"];
        wlog("[Yandex OAuth] callback received: ip=".$_SERVER["REMOTE_ADDR"]
            .", code_prefix=$oauthCodePrefix, state=$oauthState"
            .", host=$oauthHost, server_name=".$_SERVER["SERVER_NAME"]
            .", time=".date("Y-m-d H:i:s"), "log");
        $params = array(
            'grant_type'    => 'authorization_code',
            'code'          => $_GET['code'],
            'client_id'     => Y_CLIENT_ID,
            'client_secret' => Y_CLIENT_PK,
            'redirect_uri'  => 'https://'.$oauthHost.'/auth.asp'
        );
        $ch = curl_init('https://oauth.yandex.ru/token');
        curl_setopt($ch, CURLOPT_POST, 1);
        curl_setopt($ch, CURLOPT_POSTFIELDS, http_build_query($params));
        curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
        curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, true); # #1036: без проверки сертификата MITM подменяет ответ OAuth
        curl_setopt($ch, CURLOPT_HEADER, false);
        $oauthTokenRequestTime = microtime(true);
        $data = curl_exec($ch);
        $oauthCurlErrno = curl_errno($ch);
        $oauthCurlError = curl_error($ch);
        $oauthHttpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $oauthElapsed = round((microtime(true) - $oauthTokenRequestTime) * 1000);
        curl_close($ch);
        $dataRaw = $data;
        $data = json_decode($data, true);
        # Mark the code as consumed so sequential duplicate requests (bots, link crawlers)
        # that arrive after this request completes are redirected without hitting Yandex again.
        @touch($oauthUsedFile);
        # Release lock now that the code has been consumed (or failed)
        if($oauthLockFp){
            flock($oauthLockFp, LOCK_UN);
            fclose($oauthLockFp);
            @unlink($oauthLockFile);
        }
        if($oauthCurlErrno || $oauthHttpCode != 200 || empty($data['access_token'])){
            # Log the full response for diagnosis (mask the token if present)
            $logData = $data;
            if(isset($logData['access_token']))
                $logData['access_token'] = substr($logData['access_token'], 0, 4).'***';
            wlog("[Yandex OAuth] token exchange FAILED: http=$oauthHttpCode"
                .", curl_errno=$oauthCurlErrno, curl_error=$oauthCurlError"
                .", elapsed_ms=$oauthElapsed"
                .", response=".json_encode($logData, JSON_UNESCAPED_UNICODE)
                .", code_prefix=$oauthCodePrefix", "log");
        } else {
            wlog("[Yandex OAuth] token exchange OK: http=$oauthHttpCode"
                .", elapsed_ms=$oauthElapsed"
                .", code_prefix=$oauthCodePrefix", "log");
        }
        if(!empty($data['access_token'])){
            # Got the token, retrieve the user info from Yandex
            $ch = curl_init('https://login.yandex.ru/info?format=json');
            curl_setopt($ch, CURLOPT_HTTPHEADER, array('Authorization: OAuth '.$data['access_token']));
            curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
            curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, true); # #1036
            $info = curl_exec($ch);
            $infoHttpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
            $infoCurlErrno = curl_errno($ch);
            $infoCurlError = curl_error($ch);
            curl_close($ch);
            $info = json_decode($info, true);
            if(!isset($info["id"])){
                wlog("[Yandex OAuth] userinfo FAILED: http=$infoHttpCode"
                    .", curl_errno=$infoCurlErrno, curl_error=$infoCurlError"
                    .", response=".json_encode($info, JSON_UNESCAPED_UNICODE), "log");
                my_die("Authentication error");
            }
            wlog("[Yandex OAuth] userinfo OK: http=$infoHttpCode"
                .", yandex_id=".(isset($info["id"]) ? $info["id"] : "?"), "log");
            # Extract DB from state parameter: "yandex:<db>" or just "yandex"
            $yandexDb = "";
            if(strpos($_GET['state'], 'yandex:') === 0)
                $yandexDb = urldecode(substr($_GET['state'], 7));
            $db = ($yandexDb !== "" && checkDbName(USER_DB_MASK, $yandexDb)) ? $yandexDb : "";
            $socialId = $info["id"];
            $email = isset($info["default_email"]) ? $info["default_email"] : "";
            $name = isset($info["display_name"]) ? $info["display_name"] : (isset($info["real_name"]) ? $info["real_name"] : "");
            $picture = "https://avatars.yandex.net/get-yapic/".(isset($info["default_avatar_id"]) ? $info["default_avatar_id"] : "0")."/islands-200";
            $socialName = "Yandex";
        }
    }
    else{
        # Google OAuth: exchange code for token
        $params = array(
            'client_id'     => G_CLIENT_ID,
            'client_secret' => G_CLIENT_PK,
            'redirect_uri'  => 'https://'.$_SERVER["SERVER_NAME"].'/auth.asp',
            'grant_type'    => 'authorization_code',
            'code'          => $_GET['code']
        );
        $ch = curl_init('https://accounts.google.com/o/oauth2/token');
        curl_setopt($ch, CURLOPT_POST, 1);
        curl_setopt($ch, CURLOPT_POSTFIELDS, $params);
        curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
        curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, true); # #1036
        curl_setopt($ch, CURLOPT_HEADER, false);
        $data = curl_exec($ch);
        curl_close($ch);
        $data = json_decode($data, true);
        # Mark the code as consumed and release the lock (set at the auth.asp routing level).
        if(isset($oauthUsedFile)) @touch($oauthUsedFile);
        if(isset($oauthLockFp) && $oauthLockFp){
            flock($oauthLockFp, LOCK_UN);
            fclose($oauthLockFp);
            if(isset($oauthLockFile)) @unlink($oauthLockFile);
        }
        if(!empty($data['access_token'])){
            # Got the token, retrieve the user data
            $params = array('access_token' => $data['access_token'],
                        'id_token'     => $data['id_token'],
                        'token_type'   => 'Bearer',
                        'expires_in'   => 3599);
            $info = file_get_contents('https://www.googleapis.com/oauth2/v1/userinfo?' . urldecode(http_build_query($params)));
            $info = json_decode($info, true);
            if(!isset($info["id"]))
                my_die("Authentication error");
            $db = isset($_GET['state'])?(checkDbName(USER_DB_MASK, $_GET['state'])?$_GET['state']:""):"";
            $socialId = $info["id"];
            $email = $info["email"];
            $name = $info["name"];
            $picture = $info["picture"];
            $socialName = "Google";
        }
    }
    if(!empty($data['access_token'])){
        if($row = mysqli_fetch_array(Exec_sql("SELECT user.id uid, token.id tok, token.val token, xsrf.id xsrf, act.id act, db.val db
                                        FROM $z user LEFT JOIN $z token ON token.up=user.id AND token.t=".TOKEN." AND ".Token_key_sql("token")
                                                ." LEFT JOIN $z xsrf ON xsrf.up=user.id AND xsrf.t=".XSRF
                                                ." LEFT JOIN $z act ON act.up=user.id AND act.t=".ACTIVITY
                                                ." LEFT JOIN $z db ON db.up=user.id AND db.t=".DATABASE
                                                .(strlen($db)?" AND db.val='$db'":"")
                                        ." WHERE user.val='".$socialId."' AND user.t=".USER
                                            , "Get $socialName user and their DBs"))){
			updateTokens($row);
    	    if($row["db"]){
    	        $z = $row["db"];
                if($row = mysqli_fetch_array(Exec_sql("SELECT user.id, token.val tok, xsrf.val xsrf FROM $z user LEFT JOIN $z token ON token.up=user.id AND token.t=".TOKEN." AND ".Token_key_sql("token")
                                                        ." LEFT JOIN $z xsrf ON xsrf.up=user.id AND xsrf.t=".XSRF
                                                    ." WHERE user.val='$z' AND user.t=".USER
                                                    , "Get token for $socialName user"))){
        	        if($row["tok"])
            	        $token = $row["tok"];
            	    else{
            			$token = secureToken();
                        Insert($row["id"], 1, TOKEN, $token, "Reset token for $socialName admin");
            	    }
        	        if(!$row["xsrf"])
                        Insert($row["id"], 1, XSRF, xsrf($token, $z), "Reset xsrf for $socialName admin");
                    Auth_cookie($z, Session_new($row["id"]), NULL);  # #1043: сессия, не ключ API
                }
    	        else
            		login($z, "", "adminNotFound");
    	    }
    	}
        else{
			$key = secureToken();
            $id = newUser($socialId, $email, "115", $name, $picture);
            Insert($id, 1, 274, $socialName, "Set social for new $socialName user");
            Insert($id, 1, TOKEN, $key, "Set token for new $socialName user");
            Insert($id, 1, XSRF, xsrf($key, $z), "Set xsrf for new $socialName user");
            if(isset($_COOKIE["_aff"]))
                Insert($id, 1, 1012, (int)$_COOKIE["_aff"], "Insert the $socialName affiliate ref");
			$GLOBALS["GLOBAL_VARS"]["token"] = Session_new($id);
			$GLOBALS["GLOBAL_VARS"]["xsrf"] = xsrf($GLOBALS["GLOBAL_VARS"]["token"], $z);
        	Auth_cookie($z, $GLOBALS["GLOBAL_VARS"]["token"], NULL);
        	createDb($id, $name, $email);
        }
		# Redirect to a validated local workspace only — never to raw $_GET['state'],
		# which an attacker can set to an arbitrary URL (open redirect, issue #2123).
		# $db was already validated against USER_DB_MASK at line 317 (Yandex) and 360 (Google).
		# #4667: телефон пришёл сюда со страницы подтверждения входа по QR — вернуть его
		# туда же, а не в рабочее место (адрес собирается из куки, значения проверены).
		$qrBack = qrLoginPendingRedirect();
		if($qrBack === "")
			$qrBack = Sso_back_redirect();  # ideav/courses#84: назад в базу, откуда отправили на вход в my
		header("Location: ".($qrBack !== "" ? $qrBack : "/".(!$isYandex && strlen($db) ? $db : $z)));
    }
    else
        login("", "", "oauthError", isset($data['error_description']) ? $data['error_description'] : (isset($data['error']) ? $data['error'] : "tokenExchangeFailed"));
	die();
}
elseif($_SERVER["REQUEST_METHOD"] == "OPTIONS"){
	header("Allow: GET,POST,OPTIONS");
	header("Content-Length: 0");
	die();
}
if(!is_dir(LOGS_DIR))
	mkdir(LOGS_DIR);
# Store the arguments
foreach($com as $k => $v)
    if($k > 2){
        $GLOBALS["GLOBAL_VARS"][$k]=$v;
        $args[strtolower($v)] = 1;
    }
$GLOBALS["GLOBAL_VARS"]["z"] = $z;
$GLOBALS["sqls"] = $GLOBALS["sql_time"] = 0;
# Fill in the global array of the basic data types
$GLOBALS["basics"] = array(
	3 => "SHORT",
	8 => "CHARS",
	9 => "DATE",
	13 => "NUMBER",
	14 => "SIGNED",
	11 => "BOOLEAN",
	12 => "MEMO",
	4 => "DATETIME",
	10 => "FILE",
	2 => "HTML",
	7 => "BUTTON",
	6 => "PWD",
	5 => "GRANT",
	15 => "CALCULATABLE",
	16 => "REPORT_COLUMN",
	17 => "PATH");
$GLOBALS["REV_BT"] = $GLOBALS["basics"];
$GLOBALS["BT"] = array_flip($GLOBALS["basics"]);

# Define ALIASES
define("MAIL_MASK", "/.+@.+\..+/i");  # Mask for the email validation
define("LOGIN_PAGE", " <A HREF=\"/$z\">Продолжить</A>.");  # Path to the login page
define("BACK_LINK" , " <A href=\"#\" onclick=\"history.back();\">Go back</A>");
define("PASSWORDSTARS" , "******");
define("UNIQUE_LOCK_WAIT", 10);	# Секунд ждать блокировку уникального значения (UniqueKeyLock, issue #5465)

define("REPORT", 22);
define("LEVEL", 47);
define("MASK", 49);
define("EXPORT", 55);
define("DELETE", 56);
define("ROLE_OBJECT", 116);
define("CONNECT", 226);
define("SETTINGS", 269);
define("SETTINGS_TYPE", 271);
define("SETTINGS_VAL", 273);

require_once __DIR__ . "/include/field_attrs.php";
require_once __DIR__ . "/include/button_triggers.php";
require_once __DIR__ . "/include/delimiters.php";
require_once __DIR__ . "/include/json_archive.php";
require_once __DIR__ . "/include/import_reconcile.php";
require_once __DIR__ . "/include/schema_json.php";	# #5242: схема одним JSON, поля по именам
require_once __DIR__ . "/include/mail.php";	# #5494: отправка писем через SMTP ящика клиента
require_once __DIR__ . "/include/ext_views.php";	# #5373: read-only вьюхи для внешнего SQL-клиента
require_once __DIR__ . "/include/push_tokens.php";	# #5797: токены пушей мобильного приложения
# Default LIMIT parameter for queries with no filter
define("DEFAULT_LIMIT", isset($_COOKIE["default_limit"])&&(int)$_COOKIE["default_limit"]>4&&(int)$_COOKIE["default_limit"]<1001?(int)$_COOKIE["default_limit"]:20);
define("UPLOAD_DIR", "download/$z/");  # Uploaded files folder
define("DDLIST_ITEMS", 80);  # Default length of dropdown lists
define("COOKIES_EXPIRE", 2592000);  # Cookie expiration time (2592000 = 30 days)

define("REP_COLS", 28);
define("REP_JOIN", 44);
define("REP_HREFS", 95);
define("REP_URL", 97);
define("REP_LIMIT", 134);
define("REP_IFNULL", 113);
define("REP_WHERE", 262);
define("REP_ALIAS", 265);
define("REP_JOIN_ON", 266);

define("REP_COL_FORMAT", 29);
define("REP_COL_ALIAS", 58);
define("REP_COL_FUNC", 63);
define("REP_COL_TOTAL", 65);
define("REP_COL_NAME", 100);
define("REP_COL_FORMULA", 101);
define("REP_COL_FROM", 102);
define("REP_COL_TO", 103);
define("REP_COL_HAV_FR", 105);
define("REP_COL_HAV_TO", 106);
define("REP_COL_HIDE", 107);
define("REP_COL_SORT", 109);
define("REP_COL_SET", 132);

define("CUSTOM_REP_COL", t9n("[RU]Вычисляемое[EN]Calculatable"));
define("TYPE_EDITOR", "*** Type editor ***");
define("ALL_OBJECTS", "*** All objects ***");
define("FILES", "*** Files ***");

$GLOBALS["GLOBAL_VARS"]["version"] = VERSION;
# #5633: цена единицы ИИ, ₽ — одна на систему: отчёт 5431 (месячное списание) и ЛК берут {_global_.ai_unit_price}.
$GLOBALS["GLOBAL_VARS"]["ai_unit_price"] = billingAiUnitPrice();
$GLOBALS["GLOBAL_VARS"]["newapi"] = [];

# ################# FUNCTIONS #################
# Локальная установка (kit на localhost): ей разрешены заглушки, которые на сервере — ошибка конфигурации.
function Is_local_server(){
    $sn = strtolower(isset($_SERVER["SERVER_NAME"]) ? (string)$_SERVER["SERVER_NAME"] : "");
    return in_array($sn, array("localhost", "127.0.0.1", "::1", "[::1]"), TRUE) || (substr($sn, -10) === ".localhost");
}
# #1139: ключ-заглушка (или незаданный ключ) пропускает капчу только на localhost; на сервере — отказ
function verifyCaptcha($token) {
    if ((SMARTCAPTCHA_SERVER_KEY === 'ysc2_XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX') || (SMARTCAPTCHA_SERVER_KEY === '')) {
        if (Is_local_server()) return true;
        wlog("Captcha: SMARTCAPTCHA_SERVER_KEY is not configured", "log");
        return false;
    }
    if (!is_string($token) || (strlen($token) > CAPTCHA_TOKEN_MAX)) return false;
    $verdict = Captcha_check($token);
    if (is_array($verdict)) {  # #5909: сервис недоступен — капча пропущена, решает пароль
        $GLOBALS["CAPTCHA_FAIL_OPEN"] = $verdict[1];
        return true;
    }
    return $verdict;
}
# #5909: сбой сервиса проверки (DNS, соединение, таймаут, HTTP 5xx, ответ не JSON) не закрывает вход:
# капча считается пропущенной (fail-open), подбор пароля держат счётчик неудач и окно блокировки #1043.
# Ответ Яндекса (в том числе 4xx и status != ok) — обычный отказ. Недоступность запоминается на
# CAPTCHA_STATE_TTL, чтобы вход во время сбоя не ждал таймаут; доступность — на тот же срок, чтобы
# пустой токен не стоил запроса к Яндексу. Итог: TRUE / FALSE / array("open", причина).
function Captcha_check($token){
    $st = Captcha_state_load();
    $age = time() - (int)$st["ts"];  # запись из будущего (часы ушли назад) — несвежая, иначе не протухнет
    $fresh = ($age >= 0) && ($age < CAPTCHA_STATE_TTL);
    if ($fresh && $st["s"] === "down")
        return Captcha_fail_open($st["why"], FALSE);
    if (($token === "") && $fresh && ($st["s"] === "up"))
        return false;
    $url = defined("SMARTCAPTCHA_VALIDATE_URL") ? SMARTCAPTCHA_VALIDATE_URL : 'https://smartcaptcha.yandexcloud.net/validate';
    $context = stream_context_create([
        'http' => [
            'method'  => 'POST',
            'header'  => "Content-Type: application/x-www-form-urlencoded\r\n",
            'content' => http_build_query([
                'secret' => SMARTCAPTCHA_SERVER_KEY,
                'token'  => $token,
                'ip'     => $_SERVER['REMOTE_ADDR'] ?? '',
            ]),
            'timeout' => 5,
            'ignore_errors' => true,  # тело и код 4xx/5xx — чтобы отличить ответ Яндекса от сбоя
        ],
    ]);
    error_clear_last();
    $http_response_header = NULL;
    $raw = @file_get_contents($url, false, $context);
    $headers = function_exists("http_get_last_response_headers") ? http_get_last_response_headers() : $http_response_header;
    $why = Captcha_unavailable_reason($raw, $headers, error_get_last());
    if ($why !== "") {
        Captcha_state_save(array("s" => "down", "ts" => time(), "why" => $why, "alert" => isset($st["alert"]) ? $st["alert"] : 0));
        return Captcha_fail_open($why, TRUE);
    }
    if (!$fresh || ($st["s"] !== "up"))
        Captcha_state_save(array("s" => "up", "ts" => time(), "why" => "", "alert" => isset($st["alert"]) ? $st["alert"] : 0));
    return Cd_captcha_response_ok($raw);  # #5607: сверка host — капча работает и на своих доменах баз
}
# Пустая строка — Яндекс ответил (решает его ответ); иначе причина недоступности: dns / timeout / connect / http 5xx / not json.
function Captcha_unavailable_reason($raw, $headers, $err){
    $code = 0;
    foreach (is_array($headers) ? $headers : array() as $h)  # после редиректов — последний статус
        if (preg_match('~^HTTP/\S+\s+(\d{3})~', $h, $m)) $code = (int)$m[1];
    if (($raw === false) || ($code === 0)) {
        $msg = is_array($err) && isset($err["message"]) ? strtolower($err["message"]) : "";
        if ((strpos($msg, "getaddrinfo") !== false) || (strpos($msg, "name or service") !== false)
                || (strpos($msg, "name resolution") !== false) || (strpos($msg, "no such host") !== false))
            return "dns";
        if (strpos($msg, "timed out") !== false)
            return "timeout";
        return "connect";
    }
    if ($code >= 500)
        return "http $code";
    if ($code >= 400)
        return "";  # 4xx — ответ Яндекса (неверный ключ/запрос): отказ, не сбой
    $data = json_decode((string)$raw, true);
    return (is_array($data) && isset($data["status"])) ? "" : "not json";
}
# Пропуск капчи: каждый — в журнал; администратору — не чаще раза в CAPTCHA_STATE_TTL.
function Captcha_fail_open($why, $probed){
    wlog("Captcha: fail-open ($why)".($probed ? "" : ", cached"), "log");
    $st = Captcha_state_load();
    if (time() - (isset($st["alert"]) ? (int)$st["alert"] : 0) >= CAPTCHA_STATE_TTL) {
        $st["alert"] = time();
        Captcha_state_save($st);
        $sn = isset($_SERVER["SERVER_NAME"]) ? $_SERVER["SERVER_NAME"] : "";
        Admin_alert("Капча SmartCaptcha недоступна с сервера $sn ($why): вход пропускается без капчи (fail-open, #5909).");
    }
    return array("open", $why);
}
# Состояние сервиса — общее для запросов этого сервера: APCu, без него — файл во временном каталоге.
# Ключ — свой у каждой установки на хосте: проверка тестовой копии не открывает вход боевой.
function Captcha_state_key(){
    return "integram_captcha_state_".substr(md5(__FILE__), 0, 8);
}
function Captcha_state_file(){
    return rtrim(sys_get_temp_dir(), "/\\")."/".Captcha_state_key().".json";
}
function Captcha_state_load(){
    $st = (function_exists("apcu_enabled") && apcu_enabled()) ? apcu_fetch(Captcha_state_key()) : @file_get_contents(Captcha_state_file());
    $st = is_string($st) ? json_decode($st, true) : NULL;
    return (is_array($st) && isset($st["s"], $st["ts"], $st["why"])) ? $st : array("s" => "", "ts" => 0, "why" => "", "alert" => 0);
}
function Captcha_state_save($st){
    $json = json_encode($st);
    if (function_exists("apcu_enabled") && apcu_enabled())
        apcu_store(Captcha_state_key(), $json, 3600);
    else
        @file_put_contents(Captcha_state_file(), $json, LOCK_EX);
}
# Сообщение администратору — в Telegram-канал сервера (очередь intake, как regNotifyTelegram), копия в error_log.
function Admin_alert($text){
    error_log("Integram alert: $text");
    $dir = __DIR__;
    if(!is_file("$dir/telegram-config.php") || !is_file("$dir/intake-shared.php")) return;
    try{
        require_once "$dir/telegram-config.php";
        require_once "$dir/intake-shared.php";
        $saved = intake_spool_save(intake_spool_dir(), array("text" => $text, "parse_mode" => "", "caption" => ""), array());
        if($saved !== null && intake_spool_deliver($saved))
            intake_spool_cleanup($saved);
    }
    catch(Throwable $e){
        error_log("Admin_alert: ".$e->getMessage());
    }
}
# Капча входа проверяется не больше раза за запрос: токен SmartCaptcha одноразовый.
function Login_captcha_passed(){
    static $ok = NULL;
    if($ok === NULL)
        $ok = verifyCaptcha(isset($_POST["smart-token"]) ? $_POST["smart-token"] : "");
    return $ok;
}
function Login_captcha_die(){
    $captchaMsg = t9n("[RU]Проверка капчи не пройдена. Пожалуйста, попробуйте снова.[EN]Captcha verification failed. Please try again.");
    if(isApi()){
        header("HTTP/1.0 403 Forbidden");
        api_dump(json_encode(["error" => $captchaMsg, "msg" => $captchaMsg, "captcha" => "required"], JSON_UNESCAPED_UNICODE));
    }
    my_die($captchaMsg);
}
# #1139: капча обязательна (без поблажки за чужую валидную куку) с CAPTCHA_AFTER_RETRIES неудач подряд
# у логина и всегда — для входа admin паролем сервера: у него нет счётчика неудач.
function Login_captcha_required($retries){
    $parts = explode(":", (string)$retries, 2);
    return (int)$parts[0] >= CAPTCHA_AFTER_RETRIES;
}
# #1139 (B1): мастер-токен и xsrf супер-админа сервера (user_id 0). HMAC с ключом из ADMINHASH и SALT:
# одного мастер-пароля мало, чтобы собрать токен; сменили SALT — все мастер-токены отозваны.
function Admin_token($db){
    return hash_hmac("sha512", "token:".$db, ADMINHASH.SALT);
}
function Admin_xsrf($db){
    return hash_hmac("sha512", "xsrf:".$db, ADMINHASH.SALT);
}
# #1139 (B1): с дефолтными (или пустыми) секретами ядро на сервере не работает — иначе мастер-токен
# воспроизводим и даёт admin в любой базе. На localhost (kit) — разрешено.
function Secrets_are_default($z){
    $sn = isset($_SERVER["SERVER_NAME"]) ? $_SERVER["SERVER_NAME"] : "";
    return (SALT === "") || (SALT === "yyy") || (ADMINHASH === "")
        || (ADMINHASH === sha1($sn.$z."xxx")) || (ADMINHASH === sha1($sn.$z));
}
function Secrets_guard($z){
    if(!Secrets_are_default($z) || Is_local_server())
        return;
    wlog("Config: default or empty MASTER_PASSWORD/SALT — refusing to run", "log");
    header("HTTP/1.0 500 Internal Server Error");
    die("Server configuration error");
}

# Issue #2906: a returning visitor who already holds a valid auth token (an idb_*
# cookie) is not a bot, so the captcha may be skipped for them. This mirrors the
# start.html logic: every idb_* cookie is checked against its DB one by one and the
# first valid, non-guest token bypasses the captcha. Guest tokens never count.
function hasValidTokenCookie(){
    global $connection;
    if(empty($_COOKIE) || !is_array($_COOKIE)) return false;
    foreach($_COOKIE as $name => $value){
        if(strpos($name, "idb_") !== 0) continue;
        $db = substr($name, 4);
        if(!checkDbName(USER_DB_MASK, $db)) continue;
        if(!is_string($value) || $value === "" || $value === "gtuoeksetn") continue; # Empty or guest token
        # Query the DB directly (not Exec_sql) so a missing table is ignored here
        # rather than triggering a dBNotExists redirect.
        $res = @mysqli_query($connection, "SELECT 1 FROM $db tok, $db u"
            ." WHERE u.t=".USER." AND u.val!='guest' AND tok.up=u.id AND ".Token_match_sql("tok", $value)." AND tok.t=".TOKEN." LIMIT 1");
        if($res && mysqli_fetch_array($res)) return true;
    }
    return false;
}

# ideav/courses#26: регистрация с лендинга курсов (ideav.ru/kurs/agents.html) — сообщение в Telegram-чат заявок.
# Канал и очередь — те же, что у форм сайта: telegram-config.php и intake-shared.php рядом с ядром
# (их выкладывает backlogram). Нет файлов (другой хост) — молча ничего не делаем; сбой доставки
# регистрацию не ломает: сообщение остаётся в очереди, его доберёт cron tg-deliver.php.
function regNotifyTelegram($src, $email, $uid, $aff, $campId, $utm = ""){
    $dir = __DIR__;
    if(!is_file("$dir/telegram-config.php") || !is_file("$dir/intake-shared.php")) return;
    try{
        require_once "$dir/telegram-config.php";
        require_once "$dir/intake-shared.php";
        # Метки рекламы с лендинга (cookie ig_utm): одна строка без управляющих символов, до 300 знаков
        $utm = mb_substr(trim(preg_replace('/[\x00-\x1F\x7F]+/', ' ', (string)$utm)), 0, 300);
        $labels = array("kurs-agents" => "Курсы (ideav.ru/kurs): регистрация агента");
        $text = "Новая регистрация с сайта\n"
            ."Источник: ".(isset($labels[$src]) ? $labels[$src] : $src)."\n"
            ."Почта: ".stripslashes($email)."\n"
            ."Номер в my (для ?aff=): $uid\n"
            ."Пригласил агент (aff): ".($aff > 0 ? $aff : "нет")."\n"
            ."Кампания Директа: ".($campId !== "" ? html_entity_decode($campId) : "нет")."\n"
            ."Метки рекламы: ".($utm !== "" ? $utm : "нет")."\n"
            ."Регистрация ещё не подтверждена по ссылке из письма.";
        $saved = intake_spool_save(intake_spool_dir(), array("text" => $text, "parse_mode" => "", "caption" => ""), array());
        if($saved !== null && intake_spool_deliver($saved))
            intake_spool_cleanup($saved);
    }
    catch(Throwable $e){
        error_log("regNotifyTelegram: ".$e->getMessage());
    }
}

function mail2DB($email, $uid){
	# Try converting the user's email into the DB name
    $tmp = explode('@', $email);
    $db = strtolower(substr(preg_replace("/[^A-Za-z0-9 ]/", '', array_shift($tmp)), 0, 15));
    # In case the name does not fit, try using 'g' + user ID
    if(!checkDbName(USER_DB_MASK, $db) || !isDbVacant($db))
        $db = "g$uid";
    return $db;
}
function createDb($id, $name, $email, $pwd=""){
	global $z, $locale;
	$db = mail2DB($email, $id);
    if(isDbVacant($db)){
        $template = $locale === "EN" ? "en" : "ru";
        newDb($db, $template, $name, $email, $pwd);
        $id = Insert($id, 1, DATABASE, $db, "Register new DB");
        Insert($id, 1, 275, date("Ymd"), "Insert new DB date");
        Insert($id, 1, 283, $template, "Insert new DB template");
        Insert($id, 1, 276, t9n("[RU]Тестовая база, создана при регистрации[EN]Test one, created upon registration"), "Insert new DB notes");
        if(function_exists("Gd_db_created"))  # #5654: страж прежней записи с тем же именем не наследуется
            Gd_db_created($db, $id);
        $z = $db;
    }
}
# Вход пользователя $row: ключ API (прежний постоянный токен) приводится в порядок, а браузеру или
# клиенту выдаётся СВОЯ сессия этого входа со сроком (#1043) — не общий на все устройства ключ.
# $pwdHashes — хеши пароля пользователя: ключ, совпадающий с одним из них, заменяется случайным.
# $row["tok"]/$row["token"] — строка ключа API (выбирать с Token_key_sql, не сессию).
function updateTokens($row, $pwdHashes = array()){
	global $z;
	# Token must be assigned before deriving xsrf (issue #2122).
	if($row["tok"] && in_array((string)$row["token"], $pwdHashes, TRUE)){
    	$key = secureToken();
		Update_Val($row["tok"], $key);
	}
	elseif($row["tok"])
    	$key = $row["token"];
	else{
    	$key = secureToken();
		Insert($row["uid"], 1, TOKEN, $key, "Save token");
	}
	if($row["xsrf"])
		Update_Val($row["xsrf"], xsrf($key, $z));
	else
		Insert($row["uid"], 1, XSRF, xsrf($key, $z), "Save xsrf");
	$token = $GLOBALS["GLOBAL_VARS"]["token"] = Session_new($row["uid"]);
	$GLOBALS["GLOBAL_VARS"]["xsrf"] = xsrf($token, $z);
	Auth_cookie($z, $token, NULL);
	if($row["act"])
		Update_Val($row["act"], microtime(TRUE));
	else
		Insert($row["uid"], 1, ACTIVITY, microtime(TRUE), "Save activity time");
}
# Значения токена, которые updateTokens при входе заменяет новым: хеши пароля этой базы и
# кабинета my, а после смены пароля — и сам текущий токен (#1036).
function Rotate_token_hashes($row, $u, $p, $pwdChanged){
	$hashes = array(Pwd_legacy($p), hash("sha512", SALT."my".$p));
	if(isset($row["pwd"]) && ((string)$row["pwd"] !== ""))
		$hashes[] = (string)$row["pwd"];  # регистрация кладёт в токен хеш пароля до подтверждения
	if($pwdChanged && isset($row["token"]) && (string)$row["token"] !== "")
		$hashes[] = (string)$row["token"];
	return $hashes;
}
function incrementRetries($uid, $retries_id, $retries, $message="Increment retries count"){
	$newRetries = 1 + (int)$retries;
	if($retries_id)
		Update_Val($retries_id, "$newRetries:".time());  # время неудачи — для окна блокировки (#1043)
	else
		Insert($uid, 1, RETRIES, "$newRetries:".time(), $message);
	return $newRetries;
}
# Create a new DB for a user
function newDb($db, $template, $name, $email, $pwd){
    global $z, $locale;
    $oldz = $z;
    $z = $db;
	$template = strtolower((string)$template);
	# Одобренная версия шаблона из реестра (#5364) — база из её снимка; иначе системный шаблон-таблица
	$tpl_ver = Tpl_id_ok($template) ? Tpl_current($template) : 0;
	if(!$tpl_ver && (strpos(TEMPLATES, ":$template:") === false)) # List of available templates
		$template = "ru";
	if($tpl_ver){
		if(($err = Tpl_deploy($template, $tpl_ver)) !== ""){
			$z = $oldz;
			my_die($err);
		}
	}
	# Шаблон — это таблица MySQL, её заводят на сервере отдельно (docs/xcom-matching/template-db.md).
	# Без проверки отсутствующая таблица даёт на CREATE ... LIKE ошибку 1146, а Exec_sql толкует её
	# как «База $z не существует» и уводит на страницу входа: сообщение про НОВУЮ базу вместо шаблона.
	elseif(!mysqli_fetch_array(Exec_sql("SHOW TABLES LIKE '$template'", "Check the template table exists"))){
		$z = $oldz;
		my_die(t9n("[RU]Шаблон «$template» не установлен на этом сервере"
		        ."[EN]Template '$template' is not installed on this server"));
	}
	else{
		Exec_sql("CREATE TABLE $z LIKE $template", "Create the initial table");
		Exec_sql("INSERT INTO $z SELECT * FROM $template", "Fill in the table by template");
	}

	# Insert new user and its data into his DB
	$id = Insert(1, 0, USER, $z, "Insert new DB user");
    Insert($id, 1, 156, date("Ymd"), "Insert date");
	if(strlen($email))
		Insert($id, 1, EMAIL, $email, "Insert DB email");
	if(strlen($name))
		Insert($id, 1, 33, $name, "Insert user name");
	# Снимок шаблона мог прийти без роли admin или с другим её id — тогда она находится или создаётся
	Insert($id, 1, $tpl_ver ? Restore_admin_role() : ADMINROLE, "115", "Insert Admin role link");

    # Ключ API владельца новой базы — свой; вход в неё — сессией этого браузера (#1043)
    $key = secureToken();
	Insert($id, 1, TOKEN, $key, "Save token DB");
	Insert($id, 1, XSRF, xsrf($key, $z), "Save xsrf DB");
	Insert($id, 1, ACTIVITY, microtime(TRUE), "Save activity time DB");
    if(strlen($pwd))
        Insert($id, 1, PASSWORD, Pwd_hash($pwd), "Insert user password");
	Auth_cookie($z, Session_new($id), NULL);
	
	# Create folders for files and templates (файлы шаблона из реестра уже разложил Tpl_deploy)
	if(!$tpl_ver){
		exec("cp -r templates/custom/$template templates/custom/$z");
		exec("cp -r download/$template download/$z");
	}
	
    mysendmail(ADMINEMAIL, "New DB from ".$_SERVER["SERVER_NAME"].": $z"
            , "Email: ".$email."\nhttps://".$_SERVER["SERVER_NAME"]."/$z/object/".USER);
	setcookie($z."_locale", $locale, time() + 2592000000, "/"); # Forever
    $z = $oldz;
}
# Insert new user and their data into CRM
function newUser($user, $email, $role, $name, $picture){
    $id = Insert(1, 0, USER, $user, "Insert new user");
    Insert($id, 1, EMAIL, $email, "Insert email");
    Insert($id, 1, 164, $role, "Insert User role link");
    # My CRM's specific data
    Insert($id, 1, 156, date("Ymd"), "Insert date");
	if(strlen($name))
        Insert($id, 1, 33, $name, "Insert name");
	if(strlen($picture))
        Insert($id, 1, 280, $picture, "Insert picture");
    return $id;
}
function checkDbNameReserved($db)
{
    # Reserved MySQL clauses
    return strpos("|ACCESSIBLE|ACCOUNT|ACTION|ACTIVE|ADD|ADMIN|AFTER|AGAINST|AGGREGATE|ALGORITHM|ALL|ALTER|ALWAYS|ANALYSE|ANALYZE|AND|ANY|ARRAY|ASC|ASCII|ASENSITIVE|ATTRIBUTE|AUTHENTICATION|AUTOEXTEND_SIZE|AUTO_INCREMENT"
    ."|AVG|AVG_ROW_LENGTH|BACKUP|BEFORE|BEGIN|BETWEEN|BIGINT|BINARY|BINLOG|BIT|BLOB|BLOCK|BOOL|BOOLEAN|BOTH|BTREE|BUCKETS|BULK|BYTE|CACHE|CALL|CASCADE|CASCADED|CASE|CATALOG_NAME|CHAIN|CHANGE|CHANGED|CHANNEL|CHAR|"
    ."CHARACTER|CHARSET|CHECK|CHECKSUM|CIPHER|CLASS_ORIGIN|CLIENT|CLONE|CLOSE|COALESCE|CODE|COLLATE|COLLATION|COLUMN|COLUMNS|COLUMN_FORMAT|COLUMN_NAME|COMMENT|COMMIT|COMMITTED|COMPACT|COMPLETION|COMPONENT|COMPRESSED|"
    ."COMPRESSION|CONCURRENT|CONDITION|CONNECTION|CONSISTENT|CONSTRAINT|CONSTRAINT_NAME|CONTAINS|CONTEXT|CONTINUE|CONVERT|CPU|CREATE|CROSS|CUBE|CUME_DIST|CURRENT|CURRENT_DATE|CURRENT_TIME|CURRENT_USER|CURSOR|CURSOR_NAME"
    ."|DATA|DATABASE|DATABASES|DATAFILE|DATE|DATETIME|DAY|DAY_HOUR|DAY_MICROSECOND|DAY_MINUTE|DAY_SECOND|DEALLOCATE|DEC|DECIMAL|DECLARE|DEFAULT|DEFAULT_AUTH|DEFINER|DEFINITION|DELAYED|DELAY_KEY_WRITE|DELETE|DENSE_RANK|"
    ."DESC|DESCRIBE|DESCRIPTION|DES_KEY_FILE|DETERMINISTIC|DIAGNOSTICS|DIRECTORY|DISABLE|DISCARD|DISK|DISTINCT|DISTINCTROW|DIV|DOUBLE|DROP|DUAL|DUMPFILE|DUPLICATE|DYNAMIC|EACH|ELSE|ELSEIF|EMPTY|ENABLE|ENCLOSED|ENCRYPTION"
    ."|END|ENDS|ENFORCED|ENGINE|ENGINES|ENUM|ERROR|ERRORS|ESCAPE|ESCAPED|EVENT|EVENTS|EVERY|EXCEPT|EXCHANGE|EXCLUDE|EXECUTE|EXISTS|EXIT|EXPANSION|EXPIRE|EXPLAIN|EXPORT|EXTENDED|EXTENT_SIZE|FACTOR|FALSE|FAST|FAULTS|FETCH"
    ."|FIELDS|FILE|FILE_BLOCK_SIZE|FILTER|FINISH|FIRST|FIRST_VALUE|FIXED|FLOAT|FLOAT4|FLOAT8|FLUSH|FOLLOWING|FOLLOWS|FOR|FORCE|FOREIGN|FORMAT|FOUND|FROM|FULL|FULLTEXT|FUNCTION|GENERAL|GENERATE|GENERATED|GEOMCOLLECTION|"
    ."GEOMETRY|GET|GET_FORMAT|GLOBAL|GRANT|GRANTS|GROUP|GROUPING|GROUPS|GTID_ONLY|HANDLER|HASH|HAVING|HELP|HIGH_PRIORITY|HISTOGRAM|HISTORY|HOST|HOSTS|HOUR|HOUR_MINUTE|HOUR_SECOND|IDENTIFIED|IGNORE|IMPORT|INACTIVE|INDEX|"
    ."INDEXES|INFILE|INITIAL|INITIAL_SIZE|INITIATE|INNER|INOUT|INSENSITIVE|INSERT|INSERT_METHOD|INSTALL|INSTANCE|INT|INT1|INT2|INT3|INT4|INT8|INTEGER|INTERSECT|INTERVAL|INTO|INVISIBLE|INVOKER|IO_AFTER_GTIDS|IO_BEFORE_GTIDS"
    ."|IO_THREAD|IPC|ISOLATION|ISSUER|ITERATE|JOIN|JSON|JSON_TABLE|JSON_VALUE|KEY|KEYRING|KEYS|KEY_BLOCK_SIZE|KILL|LAG|LANGUAGE|LAST|LAST_VALUE|LATERAL|LEAD|LEADING|LEAVE|LEAVES|LEFT|LESS|LEVEL|LIKE|LIMIT|LINEAR|LINES|"
    ."LINESTRING|LIST|LOAD|LOCAL|LOCALTIME|LOCALTIMESTAMP|LOCK|LOCKED|LOCKS|LOGFILE|LOGS|LONG|LONGBLOB|LONGTEXT|LOOP|LOW_PRIORITY|MASTER|MASTER_BIND|MASTER_DELAY|MASTER_HOST|MASTER_LOG_FILE|MASTER_LOG_POS|MASTER_PASSWORD|"
    ."MASTER_PORT|MASTER_SSL|MASTER_SSL_CA|MASTER_SSL_CERT|MASTER_SSL_CRL|MASTER_SSL_KEY|MASTER_USER|MATCH|MAXVALUE|MAX_ROWS|MAX_SIZE|MEDIUM|MEDIUMBLOB|MEDIUMINT|MEDIUMTEXT|MEMBER|MEMORY|MERGE|MESSAGE_TEXT|MICROSECOND|"
    ."MIDDLEINT|MIGRATE|MINUTE|MINUTE_SECOND|MIN_ROWS|MOD|MODE|MODIFIES|MODIFY|MONTH|MULTILINESTRING|MULTIPOINT|MULTIPOLYGON|MUTEX|MYSQL_ERRNO|NAME|NAMES|NATIONAL|NATURAL|NCHAR|NDB|NDBCLUSTER|NESTED|NEVER|NEW|NEXT|"
    ."NODEGROUP|NONE|NOT|NOWAIT|NO_WAIT|NTH_VALUE|NTILE|NULL|NULLS|NUMBER|NUMERIC|NVARCHAR|OFF|OFFSET|OLD|ONE|ONLY|OPEN|OPTIMIZE|OPTIMIZER_COSTS|OPTION|OPTIONAL|OPTIONALLY|OPTIONS|ORDER|ORDINALITY|ORGANIZATION|OTHERS|"
    ."OUT|OUTER|OUTFILE|OVER|OWNER|PACK_KEYS|PAGE|PARSER|PARTIAL|PARTITION|PARTITIONING|PARTITIONS|PASSWORD|PATH|PERCENT_RANK|PERSIST|PERSIST_ONLY|PHASE|PLUGIN|PLUGINS|PLUGIN_DIR|POINT|POLYGON|PORT|PRECEDES|PRECEDING|"
    ."PRECISION|PREPARE|PRESERVE|PREV|PRIMARY|PRIVILEGES|PROCEDURE|PROCESS|PROCESSLIST|PROFILE|PROFILES|PROXY|PURGE|QUARTER|QUERY|QUICK|RANDOM|RANGE|RANK|READ|READS|READ_ONLY|READ_WRITE|REAL|REBUILD|RECOVER|RECURSIVE|"
    ."REDOFILE|REDUNDANT|REFERENCE|REFERENCES|REGEXP|REGISTRATION|RELAY|RELAYLOG|RELAY_LOG_FILE|RELAY_LOG_POS|RELAY_THREAD|RELEASE|RELOAD|REMOTE|REMOVE|RENAME|REORGANIZE|REPAIR|REPEAT|REPEATABLE|REPLACE|REPLICA|REPLICAS"
    ."|REPLICATE_DO_DB|REPLICATION|REQUIRE|RESET|RESIGNAL|RESOURCE|RESPECT|RESTART|RESTORE|RESTRICT|RESUME|RETAIN|RETURN|RETURNING|RETURNS|REUSE|REVERSE|REVOKE|RIGHT|RLIKE|ROLE|ROLLBACK|ROLLUP|ROTATE|ROUTINE|ROW|ROWS|"
    ."ROW_COUNT|ROW_FORMAT|ROW_NUMBER|RTREE|SAVEPOINT|SCHEDULE|SCHEMA|SCHEMAS|SCHEMA_NAME|SECOND|SECONDARY|SECONDARY_LOAD|SECURITY|SELECT|SENSITIVE|SEPARATOR|SERIAL|SERIALIZABLE|SERVER|SESSION|SET|SHARE|SHOW|SHUTDOWN|"
    ."SIGNAL|SIGNED|SIMPLE|SKIP|SLAVE|SLOW|SMALLINT|SNAPSHOT|SOCKET|SOME|SONAME|SOUNDS|SOURCE|SOURCE_BIND|SOURCE_DELAY|SOURCE_HOST|SOURCE_LOG_FILE|SOURCE_LOG_POS|SOURCE_PASSWORD|SOURCE_PORT|SOURCE_SSL|SOURCE_SSL_CA|"
    ."SOURCE_SSL_CERT|SOURCE_SSL_CRL|SOURCE_SSL_KEY|SOURCE_USER|SPATIAL|SPECIFIC|SQL|SQLEXCEPTION|SQLSTATE|SQLWARNING|SQL_AFTER_GTIDS|SQL_BIG_RESULT|SQL_CACHE|SQL_NO_CACHE|SQL_THREAD|SQL_TSI_DAY|SQL_TSI_HOUR|SQL_TSI_MINUTE"
    ."|SQL_TSI_MONTH|SQL_TSI_QUARTER|SQL_TSI_SECOND|SQL_TSI_WEEK|SQL_TSI_YEAR|SRID|SSL|STACKED|START|STARTING|STARTS|STATUS|STOP|STORAGE|STORED|STRAIGHT_JOIN|STREAM|STRING|SUBCLASS_ORIGIN|SUBJECT|SUBPARTITION|SUBPARTITIONS"
    ."|SUPER|SUSPEND|SWAPS|SWITCHES|SYSTEM|TABLE|TABLES|TABLESPACE|TABLE_CHECKSUM|TABLE_NAME|TEMPORARY|TEMPTABLE|TERMINATED|TEXT|THAN|THEN|THREAD_PRIORITY|TIES|TIME|TIMESTAMP|TIMESTAMPADD|TIMESTAMPDIFF|TINYBLOB|TINYINT|"
    ."TINYTEXT|TLS|TRAILING|TRANSACTION|TRIGGER|TRIGGERS|TRUE|TRUNCATE|TYPE|TYPES|UNBOUNDED|UNCOMMITTED|UNDEFINED|UNDO|UNDOFILE|UNICODE|UNINSTALL|UNION|UNIQUE|UNKNOWN|UNLOCK|UNREGISTER|UNSIGNED|UNTIL|UPDATE|UPGRADE|URL|"
    ."USAGE|USE|USER|USER_RESOURCES|USE_FRM|USING|UTC_DATE|UTC_TIME|UTC_TIMESTAMP|VALIDATION|VALUE|VALUES|VARBINARY|VARCHAR|VARCHARACTER|VARIABLES|VARYING|VCPU|VIEW|VIRTUAL|VISIBLE|WAIT|WARNINGS|WEEK|WEIGHT_STRING|WHEN|"
    ."WHERE|WHILE|WINDOW|WITH|WITHOUT|WORK|WRAPPER|WRITE|X509|XID|XML|XOR|YEAR|YEAR_MONTH|ZEROFILL|ZONE|", "|".strtoupper($db)."|") !== FALSE;
}
function checkDbName($mask, $db){
    return preg_match($mask, $db);
}
# #1036: переход после выхода. next_act экранирован только addslashes — «</script><script>…»
# закрывал тег и исполнялся на origin всех баз; адрес уходит в JS строкой JSON с \u-экранами.
function Exit_redirect_script($z, $next_act){
    return "<script>document.location.href=".json_encode("/$z/$next_act", JSON_HEX_TAG | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_HEX_AMP | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)."</script>";
}
# #1036: имя базы из ?login= входа в кабинет — подставляется в SQL как имя таблицы
function Cabinet_login_ok($db){
    return is_string($db) && checkDbName(USER_DB_MASK, $db);
}
function isApi(){
    global $dumpAPI;
    return (isset($dumpAPI) || !empty(array_filter(array_merge($_POST, $_GET), function($value, $key) { return strpos($key, 'JSON') === 0;}, ARRAY_FILTER_USE_BOTH)));
}
# #5335: действия, которые отвечают JSON без ?JSON в адресе. Признак API ставится до
# Validate_Token: заголовок X-Authorization/Authorization читается только у API-запроса,
# и запрос без токена получает 401 JSON, а не страницу входа.
function Api_always_json_mark($a){
    if($a === "_m_batch")
        $GLOBALS["dumpAPI"] = 1;
    if($a === "_mail")	# #5494: ответ всегда JSON, 401 без токена тоже JSON
        $GLOBALS["dumpAPI"] = 1;
    if($a === "snapshot")	# #5798: offline-снапшот — ответ всегда JSON, 401 без токена тоже JSON
        $GLOBALS["dumpAPI"] = 1;
}
# <bad-path-5186>
# #5186: адрес с вебрута не похож на имя базы (DB_MASK). Браузеру — HTML-страница вместо
# голого текста: адрес с точкой (удалённый или опечатанный *.html, *.php, картинка) —
# «Страница не найдена» со ссылкой на главную, прочее — «Invalid database» со ссылкой на вход.
# Не-браузерным клиентам (fetch, curl, JSON API) — прежний текст «Invalid database»:
# js/app.js читает не-JSON ответ как «базы нет». Сам адрес на страницу не выводим.
function Die_bad_path($z){
	$accept = isset($_SERVER["HTTP_ACCEPT"]) ? $_SERVER["HTTP_ACCEPT"] : "";
	if(isApi() || stripos($accept, "text/html") === FALSE)
		die("Invalid database");
	$en = isset($_COOKIE["my_locale"]) && $_COOKIE["my_locale"] === "EN";
	if(strpos($z, ".") !== FALSE){
		$title = $en ? "Page not found" : "Страница не найдена";
		$text = $en ? "There is no such page: it may have been removed, or the address has a typo."
			: "Такой страницы нет: возможно, её удалили или в адресе опечатка.";
		$links = '<a href="/">'.($en ? "Home" : "На главную").'</a> · <a href="/my">'.($en ? "Sign in" : "Вход").'</a>';
	}
	else{
		$title = "Invalid database";
		$text = $en ? "There is no database with this name. Check the address or sign in to your database."
			: "Базы с таким именем нет. Проверьте адрес или войдите в свою базу.";
		$links = '<a href="/my">'.($en ? "Sign in" : "Вход").'</a> · <a href="/">'.($en ? "Home" : "На главную").'</a>';
	}
	header("Content-Type: text/html; charset=UTF-8");
	die("<!DOCTYPE html>\n<html lang=\"".($en ? "en" : "ru")."\"><head><meta charset=\"UTF-8\">"
		."<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
		."<meta name=\"robots\" content=\"noindex\"><title>404 — $title</title>"
		."<style>body{font-family:sans-serif;max-width:560px;margin:15vh auto;padding:0 16px;color:#222}"
		."h1{font-size:28px}a{color:#1a5fb4}</style></head>"
		."<body><h1>$title</h1><p>$text</p><p>$links</p></body></html>");
}
# </bad-path-5186>
# <not-found-5067>
# #5067: несуществующая таблица или отчёт — 404, а не 200 с текстом (и не 403 «нет прав»)
function Find_table_or_404($id){
	global $z;
	$data_set = Exec_sql("SELECT obj.val, obj.t, par.id, obj.ord FROM $z obj
						LEFT JOIN ($z par CROSS JOIN $z req USE INDEX (up_t)) ON par.up=0 AND req.up=par.id AND req.t=obj.id
						WHERE obj.id=$id AND (obj.up=0 OR par.up=0)"
						, "Get Object type name");
	if($row = mysqli_fetch_array($data_set))
		return $row;
	my_die(t9n("[RU]Тип $id не найден[EN]Type $id not found"), "404 Not Found");
}
function Report_exists_or_404($id){
	global $z;
	if(!mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE id=".(int)$id." AND t=".REPORT, "Check report exists")))
		my_die(t9n("[RU]Запрос #$id не найден[EN]Report #$id not found"), "404 Not Found");
}
# </not-found-5067>
# xsrf сессии: производный от её токена ($a), без токена не вычисляется
function xsrf($a, $b){
	global $z;
	return substr(hash("sha512", SALT."$z:$a:$b"), 0, 22);
}
# xsrf прежней формулы sha512(SALT.<база>.$b): токен в неё не входил, значение было общим на базу
function Xsrf_is_legacy($xsrf, $user){
	global $z;
	foreach(array($z, $user) as $b)
		if($xsrf === substr(hash("sha512", SALT.$z.$b), 0, 22))
			return TRUE;
	return FALSE;
}
# Вход по Authorization: Basic (base64 «логин:пароль» или открытым текстом) — токен пользователя или FALSE
function Basic_auth_token($value){
	global $z;
	if(strpos($value, ":") === FALSE)
		$value = base64_decode($value);
	$tmp = explode(":", $value, 2);
	$u = addslashes($tmp[0]);
	$p = isset($tmp[1]) ? $tmp[1] : "";
	$pwd = Pwd_legacy($p);
	$data_set = Exec_sql("SELECT tok.val tok, tok.id tok_id, u.id, pwd.id pwd_id, pwd.val pwd, retries.id retries_id, retries.val retries"
							." FROM $z pwd, $z u"
							." LEFT JOIN $z tok ON tok.up=u.id AND tok.t=".TOKEN." AND ".Token_key_sql("tok")
							." LEFT JOIN $z retries ON retries.up=u.id AND retries.t=".RETRIES
						." WHERE u.t=".USER." AND u.val='$u' AND pwd.up=u.id AND pwd.t=".PASSWORD
				, "Basic authentication");
	if(!($row = mysqli_fetch_array($data_set)))
		return FALSE;
	$row += array("retries" => "", "retries_id" => NULL, "pwd" => "", "pwd_id" => NULL);
	if(Login_lock_left($row["retries"], time()) > 0)  # #1043: подбор через Basic закрыт тем же окном
		return FALSE;
	if(!Pwd_verify($p, $row["pwd"])){
		incrementRetries($row["id"], $row["retries_id"], $row["retries"]);
		return FALSE;
	}
	if(!empty($row["retries_id"]) && (int)$row["retries"] > 0)
		Update_Val($row["retries_id"], 0);
	if(Pwd_needs_rehash($row["pwd"]))
		Update_Val($row["pwd_id"], Pwd_hash($p));
	if(isset($row["tok"]) && ($row["tok"] !== $pwd) && ($row["tok"] !== $row["pwd"]))
		return $row["tok"];
	$tok = secureToken();  # токен не равен хешу пароля: прежде Basic-вход клал хеш в токен
	if(isset($row["tok"]))
		Update_Val($row["tok_id"], $tok);
	else
		Insert($row["id"], 1, TOKEN, $tok, "Save basic token");
	return $tok;
}
// Cryptographically secure session/auth token. random_bytes() throws if no
// CSPRNG is available; we fall back to openssl_random_pseudo_bytes (which
// is also CSPRNG on supported platforms). Issue #2122.
function secureToken(){
	try {
		return bin2hex(random_bytes(32));
	} catch (Exception $e) {
		$bytes = openssl_random_pseudo_bytes(32, $strong);
		if ($bytes !== false && $strong) return bin2hex($bytes);
		throw $e;
	}
}
# <auth-1043>
# #1043: пароли, сессии на устройство, куки входа, блокировка подбора, MCP-токены.
#
# Пароль — password_hash (bcrypt) от HMAC-SHA256 пароля ключом SALT.<база>: перец в базе не лежит,
# а HMAC снимает предел bcrypt в 72 байта. Прежний sha512(SALT.<база>.<пароль>) принимается и при
# входе перехешируется.
function Pwd_legacy($p){
	return hash("sha512", Salt("", (string)$p));
}
function Pwd_prehash($p){
	global $z;
	return base64_encode(hash_hmac("sha256", (string)$p, SALT.$z, TRUE));
}
function Pwd_hash($p){
	return password_hash(Pwd_prehash($p), PASSWORD_DEFAULT);
}
function Pwd_is_modern($stored){
	return is_string($stored) && ($stored !== "") && !empty(password_get_info($stored)["algo"]);
}
function Pwd_verify($p, $stored){
	$stored = (string)$stored;
	if($stored === "")
		return FALSE;
	if(Pwd_is_modern($stored))
		return password_verify(Pwd_prehash($p), $stored);
	return hash_equals($stored, Pwd_legacy($p));
}
function Pwd_needs_rehash($stored){
	return !Pwd_is_modern($stored) || password_needs_rehash($stored, PASSWORD_DEFAULT);
}
# Подпись ссылки подтверждения сброса пароля: без неё confirm ставил любой p, зная хеш o (#1036)
function Pwd_reset_sig($u, $newHash, $oldHash){
	global $z;
	return hash_hmac("sha256", mb_strtolower((string)$u)."|".$newHash."|".$oldHash, SALT.$z."|confirm");
}

# Сессия на устройство: каждый вход — своя строка «Токен» (t=125). Наружу уходит
#   s.<срок>.<64 hex>, в базе лежит s.<срок>.<sha256 секрета> — по базе (админка, дамп) токен не восстановить.
#   Сессия живёт, пока ею пользуются: гаснет после SESSION_IDLE без запросов (время последнего запроса —
#   в ord строки, в минутах, обновляется не чаще SESSION_TOUCH) и не позже <срок> = вход + SESSION_LIFETIME;
#   за SESSION_ROTATE до него страница браузера сама получает новую сессию — активный пользователь не входит заново.
#   m.<срок>.<права>.<64 hex>   — короткий токен ядра, выданный обменом MCP-токена (_mcp_exchange);
#   mcp.<срок>.<права>.<64 hex> — MCP-токен: его аудитория — ideav-mcp, ядро его токеном не принимает.
# Прежний токен без срока (64 hex) остаётся ключом API пользователя и источником кода входа по почте.
# Константы сессий, MCP и блокировки входа — в начале файла (их читает код регистрации и входа выше этого блока).

# Разбор токена нового вида: array(вид, срок, права, секрет) или NULL для прежнего токена
function Token_parse($tok){
	if(!is_string($tok) || !preg_match('/^(s|m|mcp)\.([0-9]{1,12})\.(?:([a-z]{1,5})\.)?([0-9a-f]{64})$/', $tok, $m))
		return NULL;
	if(($m[1] === "s") !== ($m[3] === ""))  # у сессии прав нет, у m и mcp — есть
		return NULL;
	return array("kind" => $m[1], "exp" => (int)$m[2], "scope" => $m[3], "secret" => $m[4]);
}
function Token_stored_val($kind, $exp, $scope, $secret){
	return "$kind.$exp.".($scope === "" ? "" : "$scope.").hash("sha256", $secret);
}
# Значение строки «Токен» для поиска по предъявленному токену; FALSE — такой токен не принимается
# (истёк или это MCP-токен). Прежний токен ищется как есть.
function Token_db_val($tok, $now = NULL){
	$p = Token_parse($tok);
	if($p === NULL)
		return preg_match('/^(r|a)[.]/', (string)$tok) ? FALSE : (string)$tok;  # #5205: refresh/access — не ключ API
	if(($p["kind"] === "mcp") || ($p["exp"] <= ($now === NULL ? time() : $now)))
		return FALSE;
	return Token_stored_val($p["kind"], $p["exp"], $p["scope"], $p["secret"]);
}
# Условие SQL на строку токена: прежний ключ пользователя, а не сессия/MCP-токен
function Token_key_sql($alias){
	return "$alias.val NOT REGEXP '^(s|m|mcp|r)[.][0-9]+[.]'";
}
# Условие SQL на простой сессии: последний запрос не раньше SESSION_IDLE назад (ord — минуты)
function Token_idle_sql($alias, $parsed, $now = NULL){
	if(!$parsed || ($parsed["kind"] !== "s"))
		return "";
	return " AND $alias.ord>=".(int)floor((($now === NULL ? time() : $now) - SESSION_IDLE) / 60);
}
# Условие SQL «предъявлен этот токен» для строки $alias; «0» — токен не принимается
function Token_match_sql($alias, $tok){
	$v = Token_db_val($tok);
	return $v === FALSE ? "0" : "$alias.val='".addslashes($v)."'".Token_idle_sql($alias, Token_parse($tok));
}
# Срок куки сессии: следующий простой или конец жизни сессии — что раньше
function Session_cookie_exp($tok, $now = NULL){
	$p = Token_parse($tok);
	$now = $now === NULL ? time() : $now;
	return $p === NULL ? $now + SESSION_IDLE : min($p["exp"], $now + SESSION_IDLE);
}
# Что сделать с сессией на этом запросе: "touch" — отметить активность (и продлить куку),
# "rotate" — выдать странице новую сессию (конец жизни близко), "" — ничего
function Session_refresh_action($parsed, $ord, $now, $pageGet){
	if(!$parsed || ($parsed["kind"] !== "s"))
		return "";
	if($pageGet && ($parsed["exp"] - $now < SESSION_ROTATE))
		return "rotate";
	return ((int)floor($now / 60) - (int)$ord) * 60 >= SESSION_TOUCH ? "touch" : "";
}
# Права m-/mcp-токена буквами по алфавиту из списка через запятую (read всегда есть); FALSE — неизвестное право
function Token_scope_code($list){
	$map = array();
	foreach(explode(",", MCP_SCOPES) as $pair){
		list($name, $code) = explode(":", $pair);
		$map[$name] = $code;
	}
	$codes = array("r" => TRUE);
	foreach(is_array($list) ? $list : explode(",", (string)$list) as $name){
		$name = strtolower(trim((string)$name));
		if($name === "")
			continue;
		if(!isset($map[$name]))
			return FALSE;
		$codes[$map[$name]] = TRUE;
	}
	$codes = array_keys($codes);
	sort($codes);
	return implode("", $codes);
}
function Token_scope_names($code){
	$names = array();
	foreach(explode(",", MCP_SCOPES) as $pair){
		list($name, $c) = explode(":", $pair);
		if(strpos((string)$code, $c) !== FALSE)
			$names[] = $name;
	}
	return $names;
}
# Новая строка «Токен» вида $kind у пользователя $uid; возвращает предъявляемый токен
function Session_new($uid, $kind = "s", $scope = "", $ttl = SESSION_LIFETIME){
	$secret = secureToken();
	$exp = time() + (int)$ttl;
	Insert((int)$uid, $kind === "s" ? (int)floor(time() / 60) : 1, TOKEN, Token_stored_val($kind, $exp, $scope, $secret), "Save $kind-session");
	Session_prune($uid);
	return "$kind.$exp.".($scope === "" ? "" : "$scope.").$secret;
}
# Что удалить из строк «Токен» пользователя: истёкшие и простаивающие сессии, истёкшие MCP-токены
# и сессии сверх SESSION_MAX (сначала старые). $rows — array(id => array("val", "ord")) в порядке выдачи.
# Ключ API не трогается.
function Session_prune_ids($rows, $now, $max = SESSION_MAX){
	$drop = array();
	$live = array();
	foreach($rows as $id => $row)
		if(preg_match('/^(s|m|mcp|r)\.([0-9]{1,12})\./', (string)$row["val"], $m)){
			if(((int)$m[2] <= $now) || (($m[1] === "s") && ((int)$row["ord"] * 60 < $now - SESSION_IDLE))
					|| (($m[1] === "r") && Refresh_idle($row["ord"], $now)))
				$drop[] = $id;
			elseif(($m[1] === "s") || ($m[1] === "r"))
				$live[] = $id;
		}
	if(count($live) > $max)
		$drop = array_merge($drop, array_slice($live, 0, count($live) - $max));
	return $drop;
}
function Session_prune($uid){
	global $z;
	$rows = array();
	$data_set = Exec_sql("SELECT id, val, ord FROM $z WHERE up=".(int)$uid." AND t=".TOKEN." AND val REGEXP '^(s|m|mcp|r)[.]' ORDER BY id"
				, "Sessions of the user");
	while($row = mysqli_fetch_array($data_set))
		$rows[$row["id"]] = array("val" => $row["val"], "ord" => $row["ord"]);
	$drop = Session_prune_ids($rows, time());
	if(count($drop))
		Exec_sql("DELETE FROM $z WHERE up=".(int)$uid." AND t=".TOKEN." AND id IN (".implode(",", array_map("intval", $drop)).")"
			, "Drop stale sessions");
}
# Выход этой сессии: строка сессии удаляется; для прежнего токена — FALSE (вызывающий решает сам)
function Session_drop($tok, $db = NULL){
	global $z;
	$db = $db === NULL ? $z : $db;
	if(($a = Access_parse($tok)) !== NULL){  # #5205: выход по access закрывает его refresh-сессию
		Exec_sql("DELETE FROM $db WHERE id=".$a["rid"]." AND t=".TOKEN." AND val LIKE 'r.%'", "Drop the refresh session");
		return TRUE;
	}
	$p = Token_parse($tok);
	if(($p === NULL) || ($p["kind"] === "mcp"))
		return FALSE;
	Exec_sql("DELETE FROM $db WHERE t=".TOKEN." AND val='".Token_stored_val($p["kind"], $p["exp"], $p["scope"], $p["secret"])."'"
		, "Drop the session");
	return TRUE;
}
# #5205: режим refresh/access для API-клиентов (браузер остаётся на сессиях s в куке).
#   r.<срок>.<64 hex> — refresh: строка «Токен» r.<срок>.<sha256 секрета>[.<16 hex sha256 прежнего>], срок = вход
#     + SESSION_LIFETIME, простой — REFRESH_TTL (ord, минуты). Каждое обновление ротирует секрет в той же строке;
#     предъявление прежнего refresh (повтор = украден) удаляет строку — сессия устройства закрыта.
#   a.<срок>.<id строки refresh>.<HMAC> — access на ACCESS_TTL, в базе не хранится: подпись на значении строки
#     refresh, так что ротация, выход и смена пароля гасят его сразу. xsrf — на строку refresh, а не на access.
function Auth_conf($name, $default){
	$v = defined($name) ? constant($name) : getenv("INTEGRAM_$name");
	if(($v === FALSE) || ($v === ""))
		return $default;
	return is_int($default) ? (int)$v : (string)$v;
}
function Refresh_mode(){
	return Auth_conf("AUTH_TOKENS", "session") === "refresh";
}
function Refresh_parse($tok){
	if(!is_string($tok) || !preg_match('/^r\.([0-9]{1,12})\.([0-9a-f]{64})$/', $tok, $m))
		return NULL;
	return array("exp" => (int)$m[1], "secret" => $m[2]);
}
function Refresh_row_val($exp, $secret, $prevSecret = NULL){
	return "r.".(int)$exp.".".hash("sha256", $secret).($prevSecret === NULL ? "" : ".".substr(hash("sha256", $prevSecret), 0, 16));
}
# Чей refresh $p для значения строки: "current" — действующий, "previous" — прежний (повтор), "" — чужой
function Refresh_row_matches($rowVal, $p){
	if(!$p || !preg_match('/^r\.([0-9]{1,12})\.([0-9a-f]{64})(?:\.([0-9a-f]{16}))?$/', (string)$rowVal, $m) || ((int)$m[1] !== $p["exp"]))
		return "";
	$h = hash("sha256", $p["secret"]);
	if(hash_equals($m[2], $h))
		return "current";
	return (isset($m[3]) && hash_equals($m[3], substr($h, 0, 16))) ? "previous" : "";
}
function Refresh_idle($ord, $now){
	return (int)$ord * 60 < $now - Auth_conf("REFRESH_TTL", 30*86400);
}
function Refresh_xsrf($db, $rid){
	return xsrf("r.".(int)$rid, $db);
}
function Access_parse($tok){
	if(!is_string($tok) || !preg_match('/^a\.([0-9]{1,12})\.([0-9]{1,12})\.([0-9a-f]{64})$/', $tok, $m))
		return NULL;
	return array("exp" => (int)$m[1], "rid" => (int)$m[2], "mac" => $m[3]);
}
function Access_mac($db, $exp, $rid, $rowVal){
	return hash_hmac("sha256", "$db:a.$exp.$rid:$rowVal", SALT);
}
function Access_issue($db, $rid, $rowVal, $now = NULL){
	$now = $now === NULL ? time() : $now;
	$exp = $now + Auth_conf("ACCESS_TTL", 900);
	if(preg_match('/^r\.([0-9]{1,12})\./', (string)$rowVal, $m))
		$exp = min($exp, (int)$m[1]);
	return "a.$exp.".(int)$rid.".".Access_mac($db, $exp, (int)$rid, $rowVal);
}
function Access_check($db, $p, $rowVal, $now = NULL){
	$now = $now === NULL ? time() : $now;
	if(!$p || ($p["exp"] <= $now) || !preg_match('/^r\.([0-9]{1,12})\./', (string)$rowVal, $m) || ((int)$m[1] <= $now))
		return FALSE;
	return hash_equals(Access_mac($db, $p["exp"], $p["rid"], $rowVal), $p["mac"]);
}
# Новая refresh-сессия пользователя $uid: поля ответа входа (token = access)
function Refresh_login($uid){
	global $z;
	$secret = secureToken();
	$exp = time() + SESSION_LIFETIME;
	$val = Refresh_row_val($exp, $secret);
	$rid = Insert((int)$uid, (int)floor(time() / 60), TOKEN, $val, "Save refresh session");
	Session_prune($uid);
	return Refresh_pair($z, $rid, $val, "r.$exp.$secret");
}
function Refresh_pair($db, $rid, $val, $refresh, $now = NULL){
	$now = $now === NULL ? time() : $now;
	$access = Access_issue($db, $rid, $val, $now);
	$p = Access_parse($access);
	return array("token" => $access, "access_token" => $access, "refresh_token" => $refresh, "token_type" => "Bearer"
		, "expires_in" => max(0, $p["exp"] - $now), "_xsrf" => Refresh_xsrf($db, $rid));
}
# Строка refresh-сессии по предъявленному refresh: array(строка, "current" | "previous") или NULL.
# Кандидаты — строки с тем же сроком (секунда входа), какой из них — решает Refresh_row_matches.
function Refresh_find($p){
	global $z;
	$data_set = Exec_sql("SELECT tok.id, tok.up, tok.val, tok.ord FROM $z tok, $z u WHERE tok.t=".TOKEN." AND u.id=tok.up AND u.t=".USER
			." AND tok.val LIKE 'r.".(int)$p["exp"].".%'", "Refresh session");
	while($row = mysqli_fetch_array($data_set))
		if(($hit = Refresh_row_matches($row["val"], $p)) !== "")
			return array($row, $hit);
	return NULL;
}
# Обновление пары по refresh $tok: новая пара (refresh ротирован) или NULL — отказ. Повтор прежнего
# refresh и простой закрывают сессию устройства.
function Refresh_rotate($tok, $now = NULL){
	global $z, $connection;
	$now = $now === NULL ? time() : $now;
	$p = Refresh_parse($tok);
	if(!$p || ($p["exp"] <= $now) || !($found = Refresh_find($p)))
		return NULL;
	list($row, $hit) = $found;
	if(($hit === "previous") || Refresh_idle($row["ord"], $now)){
		Exec_sql("DELETE FROM $z WHERE id=".(int)$row["id"]." AND t=".TOKEN, $hit === "previous" ? "Refresh reuse: drop the session" : "Drop idle refresh");
		return NULL;
	}
	$secret = secureToken();
	$val = Refresh_row_val($p["exp"], $secret, $p["secret"]);
	Exec_sql("UPDATE $z SET val='$val', ord=".(int)floor($now / 60)." WHERE id=".(int)$row["id"]." AND val='".addslashes($row["val"])."'", "Rotate refresh");
	if(mysqli_affected_rows($connection) !== 1)  # параллельное обновление тем же refresh успело раньше
		return NULL;
	return Refresh_pair($z, $row["id"], $val, "r.".$p["exp"].".$secret", $now);
}
# Поля входа для JSON-ответа: в режиме refresh — пара токенов вместо сессии (у admin и без пользователя — как есть)
function Login_json_fields($fields, $uid){
	if(!Refresh_mode() || !(int)$uid)
		return $fields;
	return array_merge($fields, Refresh_login($uid));
}
# Кука входа idb_<база>: HttpOnly (скрипт страницы её не читает), SameSite, Secure на https.
# Рядом idbs_<база>=1 — без HttpOnly и без секрета: по ней start.html и кабинет видят, куда есть вход.
function Auth_cookie_opts($expires, $httponly = TRUE){
	return array("expires" => (int)$expires, "path" => "/", "secure" => qrLoginIsHttps(), "httponly" => $httponly
		, "samesite" => AUTH_COOKIE_SAMESITE);
}
# $expires NULL — срок сессии $tok (Session_cookie_exp)
function Auth_cookie($db, $tok, $expires){
	if(($expires === NULL) && ($tok !== ""))
		$expires = Session_cookie_exp($tok);
	$clear = ($tok === "") || ($expires && ($expires < time()));
	setcookie("idb_$db", $clear ? "" : $tok, Auth_cookie_opts($clear ? time() - 3600 : $expires));
	setcookie("idbs_$db", $clear ? "" : "1", Auth_cookie_opts($clear ? time() - 3600 : $expires, FALSE));
}
# Блокировка подбора пароля. Счётчик «Retries» хранит «<неудач>:<время последней>»; после
# RETRIES_LIMIT неудач подряд вход закрыт на LOGIN_LOCK_S — и с верным паролем тоже, но только
# на окно: дальше одна попытка, и снова окно при неудаче. Прежнее число без времени окна не держит.
function Login_lock_left($retries, $now){
	$parts = explode(":", (string)$retries, 2);
	if((int)$parts[0] < RETRIES_LIMIT)
		return 0;
	return max(0, (isset($parts[1]) ? (int)$parts[1] : 0) + LOGIN_LOCK_S - $now);
}
function Login_locked_die($u, $left){
	$min = max(1, (int)ceil($left / 60));
	$msg = t9n("[RU]Слишком много неудачных попыток входа. Повторите через $min мин. или сбросьте пароль."
	         ."[EN]Too many failed login attempts. Try again in $min min or reset your password.");
	wlog("Authenticate user: $u locked for {$left}s", "log");
	if(isApi()){
		header("HTTP/1.0 429 Too Many Requests");
		header("Retry-After: ".(int)$left);
		api_dump(json_encode(array("error" => $msg), JSON_UNESCAPED_UNICODE));
	}
	login($GLOBALS["z"], $u, "LOCKED", $msg);
}
# Права короткого токена ядра (m.*) действуют на маршрут: только чтение API и разрешённая запись
function Token_scope_allows($scope, $a, $method){
	if(in_array($a, array("metadata", "object", "edit_obj", "report", "xsrf"), TRUE))
		return ($method === "GET") || ($method === "HEAD") || ($method === "POST" && $a === "report");
	if(substr($a, 0, 6) === "_m_del")
		return (strpos($scope, "w") !== FALSE) && (strpos($scope, "d") !== FALSE);
	if(substr($a, 0, 3) === "_m_")
		return strpos($scope, "w") !== FALSE;
	if(substr($a, 0, 3) === "_d_")
		return (strpos($scope, "s") !== FALSE) && (substr($a, 0, 6) !== "_d_del");
	return FALSE;
}
# MCP-токен по предъявленному виду: строка в базе или NULL (не тот вид, истёк, отозван)
function Mcp_token_row($tok){
	global $z;
	$p = Token_parse($tok);
	if(($p === NULL) || ($p["kind"] !== "mcp") || ($p["exp"] <= time()))
		return NULL;
	$row = mysqli_fetch_array(Exec_sql("SELECT u.id uid, u.val user, tok.id tok FROM $z tok, $z u WHERE u.t=".USER." AND tok.up=u.id"
				." AND tok.t=".TOKEN." AND tok.val='".Token_stored_val("mcp", $p["exp"], $p["scope"], $p["secret"])."' LIMIT 1"
				, "MCP token"));
	if(!$row)
		return NULL;
	return array("uid" => (int)$row["uid"], "user" => $row["user"], "id" => (int)$row["tok"], "exp" => $p["exp"], "scope" => $p["scope"]);
}
function Mcp_json($data, $status = "200 OK"){
	header("HTTP/1.0 $status");
	header("Cache-Control: no-store");
	if(substr($status, 0, 3) === "401")
		header('WWW-Authenticate: Bearer realm="ideav", error="'.(isset($data["error"]) ? $data["error"] : "invalid_token").'"');
	api_dump(json_encode($data, JSON_UNESCAPED_UNICODE), "mcp.json");
}
# Секрет клиента ideav-mcp из заголовка Authorization: Bearer
function Mcp_client_ok(){
	# Секрет клиента ideav-mcp: define("MCP_EXCHANGE_SECRET", …) в include/connection.php или переменная окружения
	$secret = defined("MCP_EXCHANGE_SECRET") ? (string)constant("MCP_EXCHANGE_SECRET") : (string)getenv("INTEGRAM_MCP_EXCHANGE_SECRET");
	if($secret === "")
		return NULL;
	$presented = Mcp_client_secret_presented(getallheaders(), $_SERVER);
	return ($presented !== "") && hash_equals($secret, $presented);
}
# Предъявленный секрет клиента: Authorization: Bearer или X-MCP-Client-Secret. PHP через FastCGI/fcgid
# (так на ideav.ru) заголовка Authorization не видит — свой заголовок доходит всегда; Authorization
# берётся и из $_SERVER, если сервер его туда передал (CGIPassAuth / SetEnvIf).
function Mcp_client_secret_presented($headers, $server){
	foreach((array)$headers as $key => $value)
		if(strtolower($key) === "x-mcp-client-secret" && trim((string)$value) !== "")
			return trim((string)$value);
	$auth = "";
	foreach((array)$headers as $key => $value)
		if(strtolower($key) === "authorization")
			$auth = (string)$value;
	foreach(array("HTTP_AUTHORIZATION", "REDIRECT_HTTP_AUTHORIZATION") as $k)
		if(($auth === "") && isset($server[$k]))
			$auth = (string)$server[$k];
	return preg_match('/^Bearer\s+(\S+)$/i', trim($auth), $m) ? $m[1] : "";
}
# MCP-токены пользователя: array(array(id, exp, scope)) — секрета в базе нет, только хеш
function Mcp_token_list($uid){
	global $z;
	$list = array();
	$data_set = Exec_sql("SELECT id, val FROM $z WHERE up=".(int)$uid." AND t=".TOKEN." AND val LIKE 'mcp.%' ORDER BY id", "MCP tokens of the user");
	while($row = mysqli_fetch_array($data_set))
		if(preg_match('/^mcp\.([0-9]{1,12})\.([a-z]{1,5})\./', $row["val"], $m) && ((int)$m[1] > time()))
			$list[] = array("id" => (int)$row["id"], "exp" => (int)$m[1], "scope" => Token_scope_names($m[2]));
	return $list;
}
function Mcp_token_page($db, $list, $xsrf){
	$h = function($s){ return htmlspecialchars((string)$s, ENT_QUOTES, "UTF-8"); };
	$rows = "";
	foreach($list as $t)
		$rows .= "<tr><td>".$h(date("d.m.Y H:i", $t["exp"]))."</td><td>".$h(implode(", ", $t["scope"]))."</td>"
			."<td><button data-revoke=\"".(int)$t["id"]."\">".t9n("[RU]Отозвать[EN]Revoke")."</button></td></tr>";
	$checks = "";
	foreach(array("write" => TRUE, "delete" => FALSE, "rights" => FALSE, "schema" => FALSE) as $s => $on)
		$checks .= "<label><input type=\"checkbox\" name=\"scope\" value=\"$s\"".($on ? " checked" : "")."> $s</label> ";
	$cfg = json_encode(array("db" => $db, "xsrf" => $xsrf), JSON_HEX_TAG | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_HEX_AMP);
	return "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
		."<title>MCP</title><style>body{font:15px system-ui,sans-serif;max-width:720px;margin:24px auto;padding:0 16px}"
		."code{word-break:break-all;background:#f2f2f2;padding:2px 4px}td{padding:4px 8px}</style></head><body>"
		."<h1>".t9n("[RU]MCP-токены[EN]MCP tokens")." · ".$h($db)."</h1>"
		."<p>".t9n("[RU]Токен для подключения ИИ-клиента через ideav-mcp: права — не шире ваших, срок — до ".MCP_TOKEN_TTL_DAYS." дней. Показывается один раз."
		        ."[EN]A token for connecting an AI client via ideav-mcp: no wider than your rights, valid up to ".MCP_TOKEN_TTL_DAYS." days. Shown once.")."</p>"
		."<form id=\"f\"><p>read ".$checks."</p><p><label>".t9n("[RU]Срок, дней[EN]Valid, days")
		." <input name=\"ttl\" type=\"number\" min=\"1\" max=\"".MCP_TOKEN_TTL_DAYS."\" value=\"30\"></label> "
		."<button>".t9n("[RU]Выпустить[EN]Issue")."</button></p></form><p id=\"out\"></p>"
		."<table><tr><th>".t9n("[RU]Действует до[EN]Expires")."</th><th>".t9n("[RU]Права[EN]Scope")."</th><th></th></tr>$rows</table>"
		."<script>(function(){var c=$cfg;function post(a,d){d._xsrf=c.xsrf;return fetch('/'+c.db+'/'+a+'?JSON',{method:'POST',credentials:'same-origin',"
		."headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(d)}).then(function(r){return r.json();});}"
		."document.getElementById('f').addEventListener('submit',function(e){e.preventDefault();var s=[].map.call(document.querySelectorAll('[name=scope]:checked'),"
		."function(i){return i.value;});post('_mcp_token',{scope:['read'].concat(s).join(','),ttl:this.ttl.value}).then(function(j){var o=document.getElementById('out');"
		."o.textContent='';if(j.token){var k=document.createElement('code');k.textContent=j.token;o.appendChild(k);}else o.textContent=j.error||'error';});});"
		."[].forEach.call(document.querySelectorAll('[data-revoke]'),function(b){b.addEventListener('click',function(){post('_mcp_revoke',{id:b.getAttribute('data-revoke')})"
		.".then(function(){location.reload();});});});})();</script></body></html>";
}
# </auth-1043>
# ============================================================
# Вход по QR-коду (issue #4667)
# ------------------------------------------------------------
# Экран входа (start.html) просит у сервера ВРЕМЕННЫЙ код (qrnew), рисует QR со
# ссылкой <схема>://<хост>/<база>/qrlogin?c=<код> и опрашивает qrpoll. Телефон
# открывает ссылку, входит штатно (пароль / код на почту / Яндекс) и подтверждает
# вход — сервер кладёт в сессию ПОСТОЯННЫЙ токен пользователя, следующий qrpoll
# отдаёт токен браузеру-инициатору и УДАЛЯЕТ сессию (одноразово).
#
# Хранилище — файл во временном каталоге (как ai_agent_jobs): состояние живёт две
# минуты, переживать перезапуск и попадать в БД ему незачем.
#
# Код `c` видит каждый, кто видит экран с QR, поэтому токен отдаётся только тому,
# кто знает ВТОРОЙ секрет `s`: он возвращается создателю сессии и в QR не попадает.
# ============================================================
function qrLoginFile($db){
    $safeDb = preg_replace('/[^a-z0-9_]/i', '', (string)$db);
    if($safeDb === "")
        return "";
    return sys_get_temp_dir()."/qr_login_".$safeDb.".json";
}
# --- Чистые операции над списком сессий (тестируются без файловой системы) ---
function qrLoginNew($now, $client="", $ip=""){
    return array(
        "code" => secureToken(),
        "secret" => secureToken(),
        "createdAt" => (int)$now,
        "status" => "pending",
        "client" => (string)$client,
        "ip" => (string)$ip,
        "user" => "",
        "token" => "",
        "xsrf" => ""
    );
}
# Короткий проверочный код — ОДИН И ТОТ ЖЕ на экране с QR и на странице
# подтверждения. Человек сверяет два числа и не подтверждает чужой вход: подсунутый
# QR даст на телефоне не то число, что нарисовано на его собственном экране (#4677).
# Выводится из кода сессии, поэтому хранить его отдельно не нужно.
function qrLoginPairCode($code){
    $hex = substr(hash("sha256", (string)$code), 0, 6);
    return str_pad((string)(hexdec($hex) % 1000000), 6, "0", STR_PAD_LEFT);
}
function qrLoginIpCount($sessions, $ip){
    $ip = (string)$ip;
    if($ip === "")
        return 0;
    $n = 0;
    foreach($sessions as $session)
        if(is_array($session) && isset($session["ip"]) && (string)$session["ip"] === $ip)
            $n++;
    return $n;
}
function qrLoginPrune($sessions, $now, $ttl){
    if(!is_array($sessions))
        return array();
    $kept = array();
    foreach($sessions as $session){
        if(!is_array($session) || !isset($session["createdAt"]) || !isset($session["code"]))
            continue;
        if(((int)$now - (int)$session["createdAt"]) > (int)$ttl)
            continue;
        $kept[] = $session;
    }
    return array_values($kept);
}
# Переполнение — ОТКАЗ, а не вытеснение старых. Вытесняя, неаутентифицированный
# флуд `qrnew` выносил бы из файла чужие сессии — в том числе ПОДТВЕРЖДЁННЫЕ
# телефоном и ещё не забранные: человек жмёт «Подтвердить», а компьютер получает
# «код устарел» (#4677). `null` = мест нет.
function qrLoginAppend($sessions, $session, $max){
    $sessions = is_array($sessions) ? array_values($sessions) : array();
    $max = (int)$max > 0 ? (int)$max : 1;
    if(count($sessions) >= $max)
        return null;
    $sessions[] = $session;
    return array_values($sessions);
}
function qrLoginFind($sessions, $code){
    if(!is_array($sessions) || (string)$code === "")
        return null;
    foreach($sessions as $session)
        if(is_array($session) && isset($session["code"]) && hash_equals((string)$session["code"], (string)$code))
            return $session;
    return null;
}
function qrLoginReplace($sessions, $code, $newSession){
    $out = array();
    foreach($sessions as $session){
        if(is_array($session) && isset($session["code"]) && $session["code"] === $code)
            $out[] = $newSession;
        else
            $out[] = $session;
    }
    return array_values($out);
}
function qrLoginRemove($sessions, $code){
    $out = array();
    foreach($sessions as $session)
        if(!(is_array($session) && isset($session["code"]) && $session["code"] === $code))
            $out[] = $session;
    return array_values($out);
}
function qrLoginExpired($session, $now, $ttl){
    if(!is_array($session) || !isset($session["createdAt"]))
        return true;
    return ((int)$now - (int)$session["createdAt"]) > (int)$ttl;
}
# Что вернуть на опрос qrpoll: "denied" — чужой секрет, "expired" — кода нет или он
# просрочен, "pending" — ждём телефон, "confirmed" — токен готов к выдаче.
function qrLoginClaimStatus($session, $secret, $now, $ttl){
    if(qrLoginExpired($session, $now, $ttl) || !isset($session["secret"]))
        return "expired";
    if((string)$secret === "" || !hash_equals((string)$session["secret"], (string)$secret))
        return "denied";
    return (isset($session["status"]) && $session["status"] === "confirmed") ? "confirmed" : "pending";
}
# --- Файловые обёртки (эксклюзивная блокировка на чтение-модификацию-запись) ---
function qrLoginEncode($sessions){
    return json_encode(array("sessions" => array_values($sessions)), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
}
function qrLoginDecode($raw){
    $data = (is_string($raw) && trim($raw) !== "") ? json_decode($raw, true) : null;
    if(is_array($data) && isset($data["sessions"]) && is_array($data["sessions"]))
        return array_values($data["sessions"]);
    return array();
}
function qrLoginLoadRaw($db){
    $path = qrLoginFile($db);
    if($path === "" || !is_readable($path))
        return array();
    $raw = @file_get_contents($path);
    return qrLoginDecode($raw === false ? "" : $raw);
}
# $mutator(array $sessions): array — должен вернуть array($newSessions, $return).
function qrLoginMutate($db, $mutator){
    $path = qrLoginFile($db);
    if($path === "")
        return null;
    $fp = @fopen($path, "c+");
    if(!$fp)
        return null;
    # Права — СРАЗУ после создания, до первой записи: в файле лежат постоянные
    # токены подтверждённых сессий, а между fopen по umask (обычно 0644) и chmod
    # в конце любой локальный процесс успевал открыть его на чтение — открытый
    # дескриптор переживает последующий chmod (#4677).
    @chmod($path, 0600);
    @flock($fp, LOCK_EX);
    $raw = stream_get_contents($fp);
    $sessions = qrLoginDecode($raw === false ? "" : $raw);
    list($sessions, $ret) = $mutator($sessions);
    @ftruncate($fp, 0);
    @rewind($fp);
    @fwrite($fp, qrLoginEncode($sessions));
    @fflush($fp);
    @flock($fp, LOCK_UN);
    @fclose($fp);
    return $ret;
}
# Возвращает сессию либо null, если мест нет — на базе целиком (QR_LOGIN_MAX) или
# на одном адресе (QR_LOGIN_MAX_IP). Потолок на адрес не даёт одному клиенту
# занять весь файл и тем самым закрыть вход по QR остальным (#4677).
function qrLoginCreate($db, $client, $ip=""){
    $now = time();
    $session = qrLoginNew($now, $client, $ip);
    return qrLoginMutate($db, function($sessions) use ($session, $now, $ip){
        $sessions = qrLoginPrune($sessions, $now, QR_LOGIN_TTL);
        if(qrLoginIpCount($sessions, $ip) >= QR_LOGIN_MAX_IP)
            return array($sessions, null);
        $appended = qrLoginAppend($sessions, $session, QR_LOGIN_MAX);
        if($appended === null)
            return array($sessions, null);
        return array($appended, $session);
    });
}
# Телефон подтвердил вход: кладём в сессию постоянный токен пользователя.
function qrLoginConfirm($db, $code, $user, $token, $xsrf){
    $now = time();
    return qrLoginMutate($db, function($sessions) use ($code, $user, $token, $xsrf, $now){
        $sessions = qrLoginPrune($sessions, $now, QR_LOGIN_TTL);
        $session = qrLoginFind($sessions, $code);
        if(!$session)
            return array($sessions, "expired");
        if($session["status"] === "confirmed")
            return array($sessions, "confirmed");
        $session["status"] = "confirmed";
        $session["user"] = (string)$user;
        $session["token"] = (string)$token;
        $session["xsrf"] = (string)$xsrf;
        $session["confirmedAt"] = $now;
        return array(qrLoginReplace($sessions, $code, $session), "confirmed");
    });
}
# Опрос от браузера-инициатора идёт раз в две секунды, поэтому «ещё ждём» — это
# просто чтение файла. Подтверждённая сессия забирается под блокировкой и сразу
# удаляется: токен выдаётся ОДИН раз.
function qrLoginClaim($db, $code, $secret){
    $now = time();
    $session = qrLoginFind(qrLoginLoadRaw($db), $code);
    $status = qrLoginClaimStatus($session, $secret, $now, QR_LOGIN_TTL);
    if($status !== "confirmed")
        return array("status" => $status, "session" => null);
    return qrLoginMutate($db, function($sessions) use ($code, $secret, $now){
        $session = qrLoginFind($sessions, $code);
        $status = qrLoginClaimStatus($session, $secret, $now, QR_LOGIN_TTL);
        if($status !== "confirmed")
            return array($sessions, array("status" => $status, "session" => null));
        $sessions = qrLoginPrune(qrLoginRemove($sessions, $code), $now, QR_LOGIN_TTL);
        return array($sessions, array("status" => $status, "session" => $session));
    });
}
function qrLoginGet($db, $code){
    $found = qrLoginFind(qrLoginLoadRaw($db), $code);
    if(!$found || qrLoginExpired($found, time(), QR_LOGIN_TTL))
        return null;
    return $found;
}
# Короткая подпись устройства, которое показывает QR — телефон показывает её,
# чтобы человек видел, чей именно вход он подтверждает.
function qrLoginClientHint(){
    $ua = isset($_SERVER["HTTP_USER_AGENT"]) ? $_SERVER["HTTP_USER_AGENT"] : "";
    $browser = "";
    foreach(array("YaBrowser" => "Яндекс.Браузер", "Edg" => "Edge", "OPR" => "Opera"
                , "Firefox" => "Firefox", "Chrome" => "Chrome", "Safari" => "Safari") as $needle => $name)
        if(stripos($ua, $needle) !== false){ $browser = $name; break; }
    $os = "";
    foreach(array("Windows" => "Windows", "Macintosh" => "macOS", "Android" => "Android"
                , "iPhone" => "iPhone", "iPad" => "iPad", "Linux" => "Linux") as $needle => $name)
        if(stripos($ua, $needle) !== false){ $os = $name; break; }
    $parts = array_filter(array($browser, $os, isset($_SERVER["REMOTE_ADDR"]) ? $_SERVER["REMOTE_ADDR"] : ""));
    return mb_substr(implode(" · ", $parts), 0, 120);
}
# Страница подтверждения на телефоне: отдельная от рабочего места, поэтому
# собирается здесь, а оформление берёт общий css сайта.
function qrLoginPageHtml($title, $inner){
    return '<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8">'
        .'<meta name="viewport" content="width=device-width, initial-scale=1.0">'
        .'<title>'.htmlspecialchars($title).'</title>'
        .'<link rel="stylesheet" href="/css/styles.css">'
        .'<script>try{document.documentElement.setAttribute("data-theme", localStorage.getItem("theme")||"light");}catch(e){}</script>'
        .'</head><body><div class="auth-container"><div class="auth-card">'.$inner.'</div></div></body></html>';
}
function qrLoginDie($title, $inner){
    header("Content-Type: text/html; charset=UTF-8");
    die(qrLoginPageHtml($title, $inner));
}
# Адрес для QR собирается по СВОЕМУ запросу: локальная установка в докере живёт и
# по http, а зашитый https дал бы код, по которому телефон никуда не попадёт.
function qrLoginIsHttps(){
    return (!empty($_SERVER["HTTPS"]) && strtolower($_SERVER["HTTPS"]) !== "off")
        || (isset($_SERVER["HTTP_X_FORWARDED_PROTO"]) && strtolower($_SERVER["HTTP_X_FORWARDED_PROTO"]) === "https");
}
# Хост берётся из заголовка запроса (Host), поэтому чистим его до допустимых в
# имени хоста символов и откатываемся на SERVER_NAME: в QR должен попасть адрес,
# а не то, что клиент вписал в заголовок (#4677).
function qrLoginHost(){
    $host = isset($_SERVER["HTTP_HOST"]) ? (string)$_SERVER["HTTP_HOST"] : "";
    if(!preg_match('/^[a-z0-9.\-]+(:[0-9]{1,5})?$/i', $host))
        $host = isset($_SERVER["SERVER_NAME"]) ? (string)$_SERVER["SERVER_NAME"] : "";
    return preg_replace('/[^a-z0-9.\-:]/i', '', $host);
}
function qrLoginBaseUrl(){
    return (qrLoginIsHttps() ? "https" : "http")."://".qrLoginHost();
}
function qrLoginJson($data, $httpCode=""){
    if($httpCode !== "")
        header("HTTP/1.0 $httpCode");
    header("Content-Type: application/json; charset=UTF-8");
    die(json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
}
# Вход через OAuth возвращает не по параметру uri, а на /<база>. Куку ставит
# qrlogin (см. пред-авторизационный switch), здесь она превращается в адрес
# страницы подтверждения и гасится.
function qrLoginPendingRedirect(){
    if(empty($_COOKIE["qr_pending"]))
        return "";
    $parts = explode(":", (string)$_COOKIE["qr_pending"], 2);
    setcookie("qr_pending", "", time() - 3600, "/");
    if(count($parts) !== 2 || !preg_match(DB_MASK, $parts[0]) || !preg_match(QR_CODE_MASK, $parts[1]))
        return "";
    return "/".$parts[0]."/qrlogin?c=".$parts[1];
}
# ideav/courses#84: базы со входом через кабинет my. Список задаётся на сервере в include/connection.php:
# define("SSO_DBS", array("<база>" => "<роль новых пользователей>")); нет константы — вход как обычно.
function Sso_role($db){
    return defined("SSO_DBS") && is_array(SSO_DBS) && ($db !== "my") && isset(SSO_DBS[$db]) ? (string)SSO_DBS[$db] : "";
}
# После входа в кабинет — обратно в базу из SSO_DBS, откуда отправили на вход (кука sso_back, см. Sso_enter)
function Sso_back_redirect(){
    $db = isset($_COOKIE["sso_back"]) && is_string($_COOKIE["sso_back"]) ? $_COOKIE["sso_back"] : "";
    if($db === "")
        return "";
    setcookie("sso_back", "", Auth_cookie_opts(time() - 3600, FALSE));
    return preg_match(DB_MASK, $db) && (Sso_role($db) !== "") ? "/$db/" : "";
}
function login($z="", $u="", $message="", $details=""){
	wlog(" @".$_SERVER["REMOTE_ADDR"], "log");
	if(isApi())
		api_dump(json_encode(array("message"=>$message, "db"=>$z, "login"=>$u, "details"=>$details)), "login.json");
	$p = "?";
	if(strlen($z))
	    $p .= "db=$z&";
	if(strlen($u))
	    $p .= "login=$u&";
	elseif(isset($_GET["u"]))
	    $p .= "login=".htmlentities($_GET["u"])."&";
	elseif(isset($_GET["login"]))
	    $p .= "login=".htmlentities($_GET["login"])."&";
	if(strlen($message))
		$p .= "r=$message&";
    // Do not pass auth.asp as a post-login redirect target — it is an OAuth callback
    // URL and must not be replayed after a successful login.
    $uri = $_SERVER["REQUEST_URI"];
	if($message === "reenter"){
		header("Location: $uri");
		die();
	}
    if(strpos(strtolower($uri), "auth.asp") === FALSE)
        $p .= "uri=".htmlentities($uri)."&";
	if(strlen($details))
		$p .= "d=".urlencode($details)."&";
	header("Location: /start.html".substr($p, 0, -1));
	die();
}
# Кто сделал запрос — для логов базы. ИИ своего пользователя не имеет: он ходит токеном
# пользователя и помечает запросы параметром client=ai, в логе это логин с суффиксом ~ai
# (ivanov~ai — ИИ под пользователем ivanov; python2node#778, #779, #839).
function aiLogUser(){
    $user = isset($GLOBALS["GLOBAL_VARS"]["user"]) ? (string)$GLOBALS["GLOBAL_VARS"]["user"] : "";
    $client = isset($_REQUEST["client"]) && is_string($_REQUEST["client"]) ? strtolower($_REQUEST["client"]) : "";
    return $client === "ai" ? $user."~ai" : $user;
}
# Журнал базы в JSON Lines (issue #5104): logs/<db>_log.jsonl — строка на HTTP-запрос
# (logRequest) и служебные заметки (wlog), logs/<db>_sql.jsonl — строка на изменение данных
# (Exec_sql). Строки одного запроса связывает rid. Формат — docs/kb/logs.md.
function wlog($text, $mode="log"){
    $rec = logHead();
    $rec["msg"] = logCut((string)$text);
    logWrite($mode === "sql" ? "sql" : "log", $rec);
}
# id запроса: один на все строки журнала, которые запрос пишет
function logRid(){
    if(!isset($GLOBALS["LOG_RID"]))
        $GLOBALS["LOG_RID"] = substr(base_convert(bin2hex(random_bytes(5)), 16, 36), 0, 7);
    return str_pad($GLOBALS["LOG_RID"], 6, "0", STR_PAD_LEFT);
}
function logTs(){
    $now = microtime(TRUE);
    $sec = (int)$now;
    return date("Y-m-d\\TH:i:s", $sec).sprintf(".%03d", (int)(($now - $sec) * 1000)).date("P", $sec);
}
# id задачи ИИ-чата, который прокси agent-chat передаёт вместе с client=ai (python2node#845)
function logAiJob(){
    if(!isset($_REQUEST["ai_job"]) || !is_string($_REQUEST["ai_job"]))
        return "";
    return substr(preg_replace('/[^A-Za-z0-9_.:-]/', "", $_REQUEST["ai_job"]), 0, 64);
}
function logHead(){
    $gv = isset($GLOBALS["GLOBAL_VARS"]) ? $GLOBALS["GLOBAL_VARS"] : array();
    return array("v" => 1, "ts" => logTs(), "rid" => logRid(), "user" => aiLogUser()
                , "uid" => isset($gv["user_id"]) && is_numeric($gv["user_id"]) ? (int)$gv["user_id"] : NULL);
}
# Строка длиннее LOG_VAL_MAX байт обрезается по границе символа UTF-8
function logCut($val){
    return strlen($val) > LOG_VAL_MAX ? mb_strcut($val, 0, LOG_VAL_MAX, "UTF-8") : $val;
}
# Значение строки ядра в запись журнала: секреты — "***", длинное — обрезано, полная длина в <key>_len
function logPutVal(&$rec, $key, $val, $t){
    if($val === NULL)
        return;
    if(in_array((int)$t, array(PASSWORD, XSRF, TOKEN, SECRET), TRUE)){
        $rec[$key] = "***";
        return;
    }
    $val = (string)$val;
    $rec[$key] = logCut($val);
    if(strlen($val) > LOG_VAL_MAX)
        $rec[$key."_len"] = strlen($val);
}
# Текст SQL для op:"sql"/"ddl": строковые литералы скрыты — в них могут быть токены и пароли
function logMaskSql($sql){
    return logCut(preg_replace("/'(?:[^'\\\\]|\\\\.)*'/s", "'***'", $sql));
}
function logRotateBytes(){
    return (int)((defined("LOG_ROTATE_MB") ? LOG_ROTATE_MB : 50) * 1048576);
}
# Ротация: <db>_sql.jsonl → <db>_sql.N.jsonl, N — следующий свободный номер. Номера архивов
# не сдвигаются, поэтому курсор чтения (файл, смещение) остаётся верным после ротации.
function logRotate($file){
    $base = substr($file, 0, -strlen(".jsonl"));
    $n = 0;
    foreach(glob($base.".*.jsonl") as $old)
        if(preg_match('/\.(\d+)\.jsonl$/', $old, $m))
            $n = max($n, (int)$m[1]);
    rename($file, $base.".".($n + 1).".jsonl");
}
# Одна строка — одна fwrite под flock: строки параллельных запросов не перемешиваются
function logWrite($mode, $rec){
    if(!isset($GLOBALS["z"]) || !strlen($GLOBALS["z"]) || !defined("LOGS_DIR"))
        return;
    $job = logAiJob();
    if(strlen($job))
        $rec["ai_job"] = $job;
    $line = json_encode($rec, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE | JSON_PARTIAL_OUTPUT_ON_ERROR)."\n";
    $file = LOGS_DIR.$GLOBALS["z"]."_$mode.jsonl";
    $limit = logRotateBytes();
    for($try = 0; $try < 3; $try++){
        $fh = @fopen($file, "a");
        if(!$fh)
            return;
        if(!flock($fh, LOCK_EX)){
            fclose($fh);
            return;
        }
        clearstatcache(TRUE, $file);
        $mine = fstat($fh);
        $now = @stat($file);
        if(!$now || ($now["ino"] !== $mine["ino"])){ # файл ротировали, пока ждали блокировку
            flock($fh, LOCK_UN);
            fclose($fh);
            continue;
        }
        if(($limit > 0) && ($mine["size"] > 0) && ($mine["size"] + strlen($line) > $limit)){
            logRotate($file);
            flock($fh, LOCK_UN);
            fclose($fh);
            continue;
        }
        fwrite($fh, $line);
        fflush($fh);
        flock($fh, LOCK_UN);
        fclose($fh);
        return;
    }
}
# Строка запроса — пишется при завершении PHP, когда известны пользователь, ответ и время
function logRequest(){
    if(isset($GLOBALS["LOG_IMPORT"]))
        logImportEnd("interrupted");
    $rec = logHead();
    $gv = isset($GLOBALS["GLOBAL_VARS"]) ? $GLOBALS["GLOBAL_VARS"] : array();
    if(isset($gv["role"]))
        $rec["role"] = (string)$gv["role"];
    $rec["ip"] = isset($_SERVER["REMOTE_ADDR"]) ? $_SERVER["REMOTE_ADDR"] : "";
    $rec["m"] = isset($_SERVER["REQUEST_METHOD"]) ? $_SERVER["REQUEST_METHOD"] : "";
    $rec["path"] = isset($_SERVER["REQUEST_URI"]) ? (string)parse_url($_SERVER["REQUEST_URI"], PHP_URL_PATH) : "";
    $params = logParams();
    if(count($params))
        $rec["params"] = $params;
    $st = http_response_code();
    $rec["st"] = $st ? $st : 200;
    $start = isset($_SERVER["REQUEST_TIME_FLOAT"]) ? $_SERVER["REQUEST_TIME_FLOAT"] : microtime(TRUE);
    $rec["ms"] = (int)round((microtime(TRUE) - $start) * 1000);
    $rec["sqls"] = isset($GLOBALS["sqls"]) ? $GLOBALS["sqls"] : 0;
    $rec["sql_ms"] = isset($GLOBALS["sql_time"]) ? round($GLOBALS["sql_time"] * 1000, 1) : 0;
    logWrite("log", $rec);
}
# Параметры запроса (GET и тело) для строки запроса. Секретные — "***": ключи из списка и по
# маске maskSensitiveLogValue, xsrf, а также tN реквизитов-секретов (t20 — пароль в _m_set).
function logParams(){
    # `c`/`s` — код и секрет входа по QR: секрет отпирает выдачу ПОСТОЯННОГО токена (#4677)
    # npw1/npw2 — новый пароль при смене, p/o — новый и старый хеш в ссылке confirm, jwt (#1036)
    $sensitivePostKeys = ['pwd', 'password', 'token', 'secret', 'reset', 'regpwd', 'regpwd1', 'c', 's', 'code', '_xsrf', 'xsrf'
                        , 'npw1', 'npw2', 'p', 'o', 'jwt'
                        , 't'.PASSWORD, 't'.XSRF, 't'.TOKEN, 't'.SECRET];
    $out = array();
    foreach(array_merge(is_array($_GET) ? $_GET : array(), is_array($_POST) ? $_POST : array()) as $key => $value){
        if(!is_array($value) && !strlen((string)$value))
            continue;
        $value = maskSensitiveLogValue($key, $value, $sensitivePostKeys);
        if(is_array($value)){
            $json = json_encode($value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE | JSON_PARTIAL_OUTPUT_ON_ERROR);
            if(strlen($json) > LOG_VAL_MAX)
                $value = logCut($json);
        }
        else
            $value = logCut((string)$value);
        $out[$key] = $value;
    }
    return $out;
}
# Массовый импорт: больше LOG_IMPORT_ROWS изменений — одна строка op:"import" со счётчиками,
# до LOG_IMPORT_ROWS включительно — построчно, как обычные изменения.
function logImportBegin($kind, $table, $file){
    $GLOBALS["LOG_IMPORT"] = array("kind" => $kind, "table" => (int)$table, "file" => (string)$file
                                    , "inserted" => 0, "updated" => 0, "deleted" => 0, "errors" => 0
                                    , "start" => microtime(TRUE), "rows" => array(), "over" => FALSE);
}
function logImportKind($kind){
    if(isset($GLOBALS["LOG_IMPORT"]))
        $GLOBALS["LOG_IMPORT"]["kind"] = $kind;
}
function logImportEnd($err = ""){
    if(!isset($GLOBALS["LOG_IMPORT"]))
        return;
    $imp = $GLOBALS["LOG_IMPORT"];
    unset($GLOBALS["LOG_IMPORT"]);
    if(!$imp["over"]){
        foreach($imp["rows"] as $rec)
            logWrite("sql", $rec);
        return;
    }
    $rec = logHead();
    $rec["op"] = "import";
    foreach(array("kind", "table", "file", "inserted", "updated", "deleted", "errors") as $k)
        $rec[$k] = $imp[$k];
    $rec["ms"] = (int)round((microtime(TRUE) - $imp["start"]) * 1000);
    if(strlen($err))
        $rec["err"] = $err;
    logWrite("sql", $rec);
}
# Изменение данных: в журнал, а во время импорта — в счётчики сводки
function logChange($rec){
    Ws_collect($rec);  # #5269: изменение — событием подписчикам web-socket (include/ws_push.php)
    if(isset($GLOBALS["LOG_IMPORT"])){
        $imp = &$GLOBALS["LOG_IMPORT"];
        if(isset($rec["err"]))
            $imp["errors"]++;
        elseif($rec["op"] === "insert")
            $imp["inserted"]++;
        elseif($rec["op"] === "update")
            $imp["updated"]++;
        elseif($rec["op"] === "delete")
            $imp["deleted"]++;
        if(!$imp["over"]){
            $imp["rows"][] = $rec;
            if(count($imp["rows"]) > LOG_IMPORT_ROWS){
                $imp["over"] = TRUE;
                $imp["rows"] = array();
            }
        }
        return;
    }
    logWrite("sql", $rec);
}
# Позиция первого WHERE вне кавычек и скобок (FALSE, если его нет)
function logWherePos($sql){
    $len = strlen($sql);
    $depth = 0;
    $quote = "";
    for($i = 0; $i < $len; $i++){
        $c = $sql[$i];
        if($quote !== ""){
            if($c === "\\")
                $i++;
            elseif($c === $quote)
                $quote = "";
        }
        elseif(($c === "'") || ($c === '"'))
            $quote = $c;
        elseif($c === "(")
            $depth++;
        elseif($c === ")")
            $depth--;
        elseif(($depth === 0) && (($c === "W") || ($c === "w")) && preg_match('/\GWHERE\b/i', $sql, $m, 0, $i)
                && (($i === 0) || ctype_space($sql[$i - 1])))
            return $i;
    }
    return FALSE;
}
function logRows($where){
    global $connection, $z;
    $res = mysqli_query($connection, "SELECT id, up, ord, t, val FROM $z WHERE $where LIMIT ".(LOG_ROWS_MAX + 1));
    if(!$res)
        return FALSE;
    $rows = array();
    while($row = mysqli_fetch_assoc($res))
        $rows[(int)$row["id"]] = $row;
    return count($rows) > LOG_ROWS_MAX ? FALSE : $rows;
}
# До выполнения изменяющего SQL: что это за изменение и строки, которые оно заденет (для old).
# NULL — не изменение данных (SELECT, SET и т. п.).
function logChangeBefore($sql){
    global $z;
    $s = ltrim($sql);
    if(!preg_match('/^(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|TRUNCATE|RENAME)\b/i', $s, $m))
        return NULL;
    $verb = strtoupper($m[1]);
    $ch = array("verb" => $verb, "kind" => "sql", "sql" => $s);
    if(in_array($verb, array("CREATE", "ALTER", "DROP", "TRUNCATE", "RENAME"))){
        $ch["kind"] = "ddl";
        return $ch;
    }
    $tbl = '`?'.preg_quote($z, '/').'`?';
    $light = isset($GLOBALS["LOG_IMPORT"]) && $GLOBALS["LOG_IMPORT"]["over"];  # сводка: нужны только счётчики
    if(($verb === "INSERT") && preg_match("/^INSERT\\s+INTO\\s+$tbl\\s*\\(\\s*up\\s*,\\s*ord\\s*,\\s*t\\s*,\\s*val\\s*\\)\\s*VALUES\\s*\\(/i", $s))
        $ch["kind"] = $light ? "count" : "insert";
    elseif(($verb === "INSERT") && preg_match("/^INSERT\\s+INTO\\s+$tbl\\s*\\(\\s*id\\s*,\\s*up\\s*,\\s*ord\\s*,\\s*t\\s*,\\s*val\\s*\\)\\s*VALUES\\s*\\(\\s*(\\d+)\\s*,/i", $s, $m)){
        $ch["kind"] = $light ? "count" : "insert_id";
        $ch["id"] = (int)$m[1];
    }
    elseif(($verb === "UPDATE") || ($verb === "DELETE")){
        $head = $verb === "UPDATE" ? "/^UPDATE\\s+$tbl\\s+SET\\s/i" : "/^DELETE\\s+FROM\\s+$tbl\\s+WHERE\\s/i";
        $pos = logWherePos($s);
        if(preg_match($head, $s) && ($pos !== FALSE)){
            $set = substr($s, 0, $pos);
            if(($verb === "UPDATE") && preg_match("/[\\s,]id\\s*=/i", preg_replace("/'(?:[^'\\\\]|\\\\.)*'/s", "''", $set)))
                return $ch;  # меняется сам id — строку после изменения по id не найти
            if($light){
                $ch["kind"] = "count";
                return $ch;
            }
            $rows = logRows(substr($s, $pos + 5));
            if($rows !== FALSE){
                $ch["kind"] = strtolower($verb);
                $ch["rows"] = $rows;
            }
        }
    }
    if($light && ($ch["kind"] === "sql"))
        $ch["kind"] = "count";
    return $ch;
}
function logRowRec($op, $row){
    $rec = logHead();
    $rec["op"] = $op;
    $rec["id"] = (int)$row["id"];
    $rec["up"] = (int)$row["up"];
    $rec["t"] = (int)$row["t"];
    return $rec;
}
# После выполнения: строки журнала по изменению ($err — текст ошибки, если оно не прошло)
function logChangeAfter($ch, $time, $err = ""){
    global $connection, $z;
    $ms = round($time * 1000, 1);
    if(($ch["kind"] === "count") && !strlen($err)){  # импорт в режиме сводки
        $n = max(0, (int)mysqli_affected_rows($connection));
        $imp = &$GLOBALS["LOG_IMPORT"];
        $key = array("INSERT" => "inserted", "REPLACE" => "inserted", "UPDATE" => "updated", "DELETE" => "deleted");
        if(isset($key[$ch["verb"]]))
            $imp[$key[$ch["verb"]]] += $n;
        return;
    }
    if(strlen($err) || in_array($ch["kind"], array("sql", "ddl", "count"))){
        $rec = logHead();
        $rec["op"] = $ch["kind"] === "ddl" ? "ddl" : "sql";
        $rec["sql"] = logMaskSql($ch["sql"]);
        if(strlen($err))
            $rec["err"] = logCut($err);
        else
            $rec["n"] = (int)mysqli_affected_rows($connection);
        $rec["ms"] = $ms;
        logChange($rec);
        return;
    }
    if($ch["kind"] === "delete"){
        foreach($ch["rows"] as $row){
            $rec = logRowRec("delete", $row);
            logPutVal($rec, "old", $row["val"], $row["t"]);
            $rec["ms"] = $ms;
            logChange($rec);
        }
        return;
    }
    if($ch["kind"] === "update"){
        if(!count($ch["rows"]))
            return;
        $now = logRows("id IN (".implode(",", array_keys($ch["rows"])).")");
        foreach($ch["rows"] as $id => $old){
            if(!$now || !isset($now[$id]))
                continue;
            $new = $now[$id];
            if(($old["val"] === $new["val"]) && ($old["up"] == $new["up"]) && ($old["t"] == $new["t"]) && ($old["ord"] == $new["ord"]))
                continue;
            $rec = logRowRec("update", $new);
            logPutVal($rec, "old", $old["val"], $old["t"]);
            logPutVal($rec, "new", $new["val"], $new["t"]);
            if($old["up"] != $new["up"])
                $rec["old_up"] = (int)$old["up"];
            if($old["t"] != $new["t"])
                $rec["old_t"] = (int)$old["t"];
            if($old["ord"] != $new["ord"]){
                $rec["old_ord"] = (int)$old["ord"];
                $rec["ord"] = (int)$new["ord"];
            }
            $rec["ms"] = $ms;
            logChange($rec);
        }
        return;
    }
    # insert: строки читаются по id — одна или подряд идущие id многострочной вставки
    if($ch["kind"] === "insert_id")
        $first = $ch["id"];
    else
        $first = (int)mysqli_insert_id($connection);
    $n = (int)mysqli_affected_rows($connection);
    $rows = ($first > 0) && ($n > 0) && ($n <= LOG_ROWS_MAX) ? logRows("id BETWEEN $first AND ".($first + $n - 1)) : FALSE;
    if(!$rows){
        $rec = logHead();
        $rec["op"] = "sql";
        $rec["sql"] = logMaskSql($ch["sql"]);
        $rec["n"] = $n;
        $rec["ms"] = $ms;
        logChange($rec);
        return;
    }
    foreach($rows as $row){
        $rec = logRowRec("insert", $row);
        logPutVal($rec, "new", $row["val"], $row["t"]);
        $rec["ms"] = $ms;
        logChange($rec);
    }
}
# Чтение журнала (issue #5103): GET /<db>/journal?JSON&mode=log|sql — строки от новых к старым,
# страницами по LOG_READ_LIMIT. Только admin базы: в журнале действия всех пользователей и их IP.
function logJournalAllowed(){
    $gv = isset($GLOBALS["GLOBAL_VARS"]) ? $GLOBALS["GLOBAL_VARS"] : array();
    $user = isset($gv["user"]) ? (string)$gv["user"] : "";
    return ($user === "admin") || ($user === (string)$GLOBALS["z"])
        || (isset($gv["role_id"]) && ((int)$gv["role_id"] === ADMINROLE));
}
# Файлы журнала от новых к старым: имя в курсоре => файл. Текущий <db>_<mode>.jsonl в курсоре
# называется именем, которое получит при ротации (<db>_<mode>.N+1.jsonl), поэтому курсор,
# выданный до ротации, после неё указывает в тот же файл. Дальше — архивы по убыванию номера.
# Старые <db>_<mode>.txt не читаются: в них токены открытым текстом.
function logJournalFiles($mode){
    $base = $GLOBALS["z"]."_$mode";
    $archives = array();
    foreach(glob(LOGS_DIR.$base.".*.jsonl") as $file)
        if(preg_match('/^'.preg_quote($base, '/').'\.(\d+)\.jsonl$/', basename($file), $m))
            $archives[(int)$m[1]] = basename($file);
    krsort($archives);
    $files = array();
    if(is_file(LOGS_DIR.$base.".jsonl"))
        $files[$base.".".(count($archives) ? max(array_keys($archives)) + 1 : 1).".jsonl"] = $base.".jsonl";
    foreach($archives as $file)
        $files[$file] = $file;
    return $files;
}
# Фильтры из параметров запроса: user (~ai — все запросы ИИ), ai_job, rid, op, id, since/until (по ts)
function logJournalFilter(){
    $f = array();
    foreach(array("user", "ai_job", "rid", "op") as $k)
        if(isset($_REQUEST[$k]) && is_string($_REQUEST[$k]) && strlen($_REQUEST[$k]))
            $f[$k] = $_REQUEST[$k];
    if(isset($_REQUEST["id"]) && strlen((string)$_REQUEST["id"])){
        if(!ctype_digit((string)$_REQUEST["id"]))
            return array("error" => t9n("[RU]id: ожидается число[EN]id: a number expected"));
        $f["id"] = (int)$_REQUEST["id"];
    }
    if(isset($_REQUEST["where"]) && is_string($_REQUEST["where"]) && strlen($_REQUEST["where"])){
        $w = json_decode($_REQUEST["where"], TRUE);
        if(!is_array($w) || (count($w) > 10))
            return array("error" => t9n("[RU]where: ожидается JSON-массив до 10 условий[EN]where: a JSON array of up to 10 conditions expected"));
        foreach($w as $c)
            if(!is_array($c) || !isset($c["f"], $c["op"], $c["v"]) || !is_string($c["f"]) || !is_scalar($c["v"])
                    || !preg_match('/^(\*|[A-Za-z0-9_]+)$/', $c["f"])
                    || !in_array($c["op"], array("eq", "ne", "starts", "ends", "contains", "notcontains"), TRUE))
                return array("error" => t9n("[RU]where: условие {f: поле или *, op: eq|ne|starts|ends|contains|notcontains, v: значение}[EN]where: a condition is {f: field or *, op: eq|ne|starts|ends|contains|notcontains, v: value}"));
        if(count($w))
            $f["where"] = $w;
    }
    foreach(array("since", "until") as $k)
        if(isset($_REQUEST[$k]) && is_string($_REQUEST[$k]) && strlen($_REQUEST[$k])){
            $ts = strtotime($_REQUEST[$k]);
            if($ts === FALSE)
                return array("error" => t9n("[RU]$k: не распознана дата[EN]$k: invalid date"));
            $f[$k] = (float)$ts;
        }
    return $f;
}
# Подходит ли строка под фильтры. $stop — строка старше since: дальше вниз подходящих нет
# (запас LOG_READ_SKEW_S на строки параллельных запросов, записанные не по порядку ts).
function logJournalMatch($rec, $f, &$stop){
    if(isset($f["since"]) || isset($f["until"])){
        $ts = isset($rec["ts"]) && is_string($rec["ts"]) ? strtotime($rec["ts"]) : FALSE;
        if($ts === FALSE)
            return FALSE;
        if(isset($f["since"]) && ($ts < $f["since"])){
            if($ts < $f["since"] - LOG_READ_SKEW_S)
                $stop = TRUE;
            return FALSE;
        }
        if(isset($f["until"]) && ($ts > $f["until"]))
            return FALSE;
    }
    if(isset($f["user"])){
        $user = isset($rec["user"]) ? (string)$rec["user"] : "";
        if($f["user"] === "~ai" ? (substr($user, -3) !== "~ai") : ($user !== $f["user"]))
            return FALSE;
    }
    foreach(array("ai_job", "rid", "op") as $k)
        if(isset($f[$k]) && (!isset($rec[$k]) || ((string)$rec[$k] !== $f[$k])))
            return FALSE;
    if(isset($f["id"]) && (!isset($rec["id"]) || ((int)$rec["id"] !== $f["id"])))
        return FALSE;
    if(isset($f["where"]))
        foreach($f["where"] as $c)
            if(!logJournalCond($rec, $c))
                return FALSE;
    return TRUE;
}
# Условие where (issue #5000): поле f (или «*» — любое поле строки) сравнивается со значением v
# без учёта регистра. Не-строковые значения — как текст: числа и логические по записи JSON,
# вложенное — JSON без кодов \uXXXX. Отсутствующее поле — пустая строка. «Не равно» и «не содержит»
# для «*» значат «ни одно поле не подошло».
function logJournalCond($rec, $c){
    $op = $c["op"];
    $neg = ($op === "ne") || ($op === "notcontains");
    $pos = $neg ? ($op === "ne" ? "eq" : "contains") : $op;
    # Значение условия приводится к тексту так же, как поле строки: true — «true», а не «1»
    $v = is_string($c["v"]) ? $c["v"] : json_encode($c["v"], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    $v = mb_strtolower($v, "UTF-8");
    $n = strlen($v);
    $vals = ($c["f"] === "*") ? array_values($rec) : array(isset($rec[$c["f"]]) ? $rec[$c["f"]] : "");
    $found = FALSE;
    foreach($vals as $x){
        $x = is_string($x) ? $x : json_encode($x, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $x = mb_strtolower((string)$x, "UTF-8");
        $ok = ($pos === "eq") ? ($x === $v)
            : (($pos === "starts") ? (substr($x, 0, $n) === $v)
            : (($pos === "ends") ? (($n === 0) || (substr($x, -$n) === $v))
            : (strpos($x, $v) !== FALSE)));
        if($ok){
            $found = TRUE;
            break;
        }
    }
    return $neg ? !$found : $found;
}
# Читает журнал с конца блоками по LOG_READ_BLOCK, начиная с курсора «файл:смещение» (пустой —
# с конца текущего файла). Собирает до $limit+1 подходящих строк: limit+1-я значит, что есть
# продолжение. Возвращает rows (исходные строки JSON, от новых к старым), more и next — курсор
# для следующей страницы (начало последней выданной строки). За один вызов просматривается не
# больше LOG_READ_SCAN_MB: исчерпав его, чтение останавливается с more и next на месте остановки.
function logJournalRead($mode, $f, $cursor, $limit){
    $names = logJournalFiles($mode);
    $files = array_values($names);
    $keys = array_keys($names);
    $fi = 0;
    $pos = NULL;
    if(strlen($cursor)){
        if(!preg_match('/^([A-Za-z0-9_]+\.\d+\.jsonl):(\d+)$/', $cursor, $m)
                || (($fi = array_search($m[1], $keys, TRUE)) === FALSE)
                || ((int)$m[2] > filesize(LOGS_DIR.$files[$fi])))
            return array("error" => t9n("[RU]Неверный курсор журнала[EN]Invalid journal cursor"));
        $pos = (int)$m[2];
    }
    $rows = array();
    $next = NULL;
    $more = $stop = FALSE;
    $budget = LOG_READ_SCAN_MB * 1048576;
    for(; ($fi < count($files)) && !$stop; $fi++, $pos = NULL){
        $name = $keys[$fi];
        $fh = @fopen(LOGS_DIR.$files[$fi], "r");
        if(!$fh)
            continue;
        $at = ($pos === NULL) ? fstat($fh)["size"] : $pos;
        $buf = "";  # байты файла [$at, $at + $hi) ещё не разобраны
        $hi = 0;
        while(!$stop){
            $nl = $hi > 0 ? strrpos($buf, "\n", $hi - strlen($buf) - 1) : FALSE;
            if(($nl === FALSE) && ($at > 0)){
                if($budget <= 0){
                    $more = $stop = TRUE;
                    $next = "$name:".($at + $hi);
                    break;
                }
                $n = min(LOG_READ_BLOCK, $at);
                $at -= $n;
                fseek($fh, $at);
                $buf = fread($fh, $n).substr($buf, 0, $hi);
                $hi = strlen($buf);
                $budget -= $n;
                continue;
            }
            $start = ($nl === FALSE) ? 0 : $nl + 1;
            $line = substr($buf, $start, $hi - $start);
            $hi = ($nl === FALSE) ? 0 : $nl;
            if(strlen($line)){
                $rec = json_decode($line, TRUE);
                if(is_array($rec) && logJournalMatch($rec, $f, $stop)){
                    if(count($rows) === $limit){
                        $more = $stop = TRUE;
                        break;
                    }
                    $rows[] = $line;
                    $next = "$name:".($at + $start);
                }
            }
            if($nl === FALSE)
                break;
        }
        fclose($fh);
    }
    return array("rows" => $rows, "more" => $more, "next" => $more ? $next : NULL);
}
function trace($text){
    global $logFile;
	if(isset($GLOBALS["TRACE"])){
		$GLOBALS["TRACE"] .= "$text <br>\n";
        $file = fopen($logFile, "a");
        fwrite($file, "$text <br>\n");
        fclose($file);
	}
}
# Запрос прерван по времени (issue #4322): добиваем его на сервере БД и отвечаем 504.
# $kill=FALSE — только ответить: так зовёт короткий запрос, которому добивание не нужно
# (проверка существования базы, #4539). Сообщение и код ответа от этого не меняются.
function Die_sql_timeout($sql, $err_msg, $kill = TRUE){
	if($kill){
		Sql_running($sql);
		Kill_sql_query();
	}
	$limit = isset($GLOBALS["TIME_LIMIT"]) ? $GLOBALS["TIME_LIMIT"] : TIME_LIMIT_DEFAULT;
	Time_limit_log("SQL прерван [$err_msg]: ".substr($sql, 0, 500));
	my_die(t9n("[RU]Запрос прерван: превышен предел времени $limit c."
			." Больший предел передаётся GET-параметром TIME (секунды, максимум ".TIME_LIMIT_MAX.")."
			."[EN]The request was aborted: the $limit s time limit is exceeded."
			." Pass a bigger limit in the TIME GET parameter (seconds, ".TIME_LIMIT_MAX." max)."), "504 Gateway Timeout");
}
# Execute SQL and measure the time it needs to be processed
function Exec_sql($sql, $err_msg, $log=TRUE, $fatal=TRUE){
	global $connection, $z;
	$time_start = microtime(TRUE);
	trace("Try Exec_sql $sql [$err_msg]");
	$change = $log ? logChangeBefore($sql) : NULL;  # #5104: изменение данных — в <db>_sql.jsonl
	$time_start = microtime(TRUE);
	Sql_running($sql);  # #4322: пока запрос в работе, его можно добить при завершении PHP
	$result = mysqli_query($connection, $sql);
	Sql_running_done();
	if(!$result){
	    if(Sql_timeout_errno(mysqli_errno($connection)))
	        Die_sql_timeout($sql, $err_msg);
    	if(mysqli_errno($connection)===1146)
    	    login("", "", "dBNotExists", t9n("[RU]База $z не существует[EN]The $z DB does not exist")." [$err_msg]");
    	$msg = "Couldn't execute query [$err_msg] ".mysqli_error($connection)." ($sql; )";
    	if($change)
    	    logChangeAfter($change, microtime(TRUE) - $time_start, "[$err_msg] ".mysqli_error($connection));
    	if(!$fatal)
    	    return $msg;
		die_info($msg);
	}
	$time = microtime(TRUE) - $time_start;
	# id вставки снимается до журнала: его SELECT сбрасывает mysqli_insert_id() в 0
	$GLOBALS["insert_id"] = mysqli_insert_id($connection);
	if($change)
	    logChangeAfter($change, $time);
	trace("[".round($time, 4)."] $sql; [$err_msg]");
	if(isset($GLOBALS["sqls"])){
    	$GLOBALS["sqls"]++;
    	$GLOBALS["sql_time"] = $GLOBALS["sql_time"] + $time;
	}
	return $result;
}
# Apply hint for JOIN of the Ref requisites
function HintNeeded($k, $id)
{	# We might get filter set either in the report definition or online
    if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_NAME][$k]))
    {
		$t = $GLOBALS["STORED_REPS"][$id]["columns"][$k];
        $str = str_replace(" ", "_", $GLOBALS["STORED_REPS"][$id][REP_COL_NAME][$k]);
    	if(isset($_REQUEST["FR_$str"]))
    		$c = $_REQUEST["FR_$str"];
    	elseif(isset($_REQUEST["FR_$t"]))
    		$c = $_REQUEST["FR_$t"];
    	elseif(isset($_REQUEST["TO_$str"]))
    		$c = $_REQUEST["TO_$str"];
    	elseif(isset($_REQUEST["TO_$t"]))
    		$c = $_REQUEST["TO_$t"];
    }
	if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_FROM][$k]))
		$c = $GLOBALS["STORED_REPS"][$id][REP_COL_FROM][$k];
	elseif(isset($GLOBALS["STORED_REPS"][$id][REP_COL_TO][$k]))
		$c = $GLOBALS["STORED_REPS"][$id][REP_COL_TO][$k];
	if(isset($c))
    	if(strlen($c))
    		if((substr($c,0,1)!=="!") && (substr($c,0,1)!=="%")){
    	        trace("Hint NOT needed for $k: $c");
    			return false;
    		}
    trace("HintNeeded for $k ".(isset($GLOBALS["STORED_REPS"][$id][REP_COL_NAME][$k])?$GLOBALS["STORED_REPS"][$id][REP_COL_NAME][$k]:""));
	return true;
}
# Translation $msg format: "[RU]Текст[EN]Text[DE]Texte"
function t9n($msg)
{
	global $locale;
    $l = mb_stripos($msg, "[".$locale."]");
    if($l === false)
        return $msg;
    $msg = mb_substr($msg, $l + 4);
    // Grab the text till the next language starts
    preg_match("/(.*?)\[[A-Z]{2}\]/ms", $msg, $tmp);
    if(isset($tmp[1]))
        return $tmp[1];
    return $msg;
}
# Check file extension
function BlackList($ext)
{
	if(stripos(". php php2 php3 php4 php5 php6 php7 php8 phps phtml pht phar shtml cgi pl fcgi fpl asp jsp htaccess htpasswd sh ", " $ext "))
		my_die(t9n("[RU]Недопустимый тип файла![EN]Wrong file extension!"));
}
# Get a hashed string
function GetSha($i)
{
	global $z;
	return hash("sha512", Salt($z, $i));
}
# Get the Subdirectory name to securely store files on the server
function GetSubdir($id)
{
	return UPLOAD_DIR.floor((int)$id / 1000).substr(GetSha(floor((int)$id / 1000)), 0, 8);  # PHP 8: «имя:файл» — id не число, TypeError
}
# Get the Filename to securely store files on the server
function GetFilename($id)
{
	return substr("00$id", -3).substr(GetSha($id), 0, 8);
}
# Remove a directory on the server
function RemoveDir($path)
{
	if(is_dir($path))
	{
		$dirHandle = opendir($path);
		while(false !== ($file = readdir($dirHandle)))
			if($file!='.' && $file!='..')
			{
				$tmpPath = $path.'/'.$file; 
				if(is_dir($tmpPath))
					RemoveDir($tmpPath);
				elseif(!unlink($tmpPath))
					my_die(t9n("[RU]Не удалось удалить файл[EN]Cannot delete the file")." '$tmpPath'.");
			}
		closedir($dirHandle);
		if(!rmdir($path))
			die(t9n("[RU]Не удалось удалить директорию '[EN]Couldn't drop folder '").$path."'.");
	}
	elseif(!unlink($path))
		my_die(t9n("[RU]Не удалось удалить файл '[EN]Couldn't drop file '").$path."'.");
}
# Экранировать значение фильтра, уходящее в SQL внутри кавычек.
# Плейсхолдеры отчётов вида [VAL] подставляются позже — их не трогаем.
function Escape_Filter_Val($value)
{
	return preg_match("/\[([^\[\]]+)\]/", $value) ? $value : addslashes($value);
}
function checkInjection($value){
	if(preg_match("/(\b(from|select|table)\b)/i", $value, $match))
		die_info(t9n("[RU]Недопустимое значение для поиска: нельзя использовать служебные слова SQL. Найдено: ".
		        "[EN]No SQL clause allowed in search fields. Found: ").$match[0]);
    return $value;
}
# Validate and sanitize the comma-separated value list extracted from "IN(...)"
# filters. The previous implementation just ran checkInjection() (which only
# rejects the FROM/SELECT/TABLE keywords) and pasted the user-supplied text
# straight into the SQL. That left room for injection via SQL comments,
# statement terminators, unbalanced quotes or other DML keywords (UNION,
# UPDATE, DELETE, DROP, SLEEP, …). Re-parse the list, accept numeric tokens,
# properly single-quoted strings, or bare identifiers (auto-wrapped in
# quotes — issue #2762), drop empty items from leading/trailing/double commas
# (issue #2762), and re-escape strings with addslashes() before letting them
# back into the query. Returns FALSE when the list cannot be sanitized safely
# so the caller can fall through and treat the original IN(...) literal as a
# plain-text search instead of building an IN() clause.
function validateInList($value){
	$value = trim($value);
	if($value === "")
		return FALSE;
	$items = array();
	$current = "";
	$inQuote = FALSE;
	$len = strlen($value);
	for($i = 0; $i < $len; $i++){
		$ch = $value[$i];
		if($ch === "'"){
			if($inQuote && $i + 1 < $len && $value[$i + 1] === "'"){ # SQL '' escape
				$current .= "''";
				$i++;
				continue;
			}
			$inQuote = !$inQuote;
			$current .= $ch;
		}
		elseif($ch === "," && !$inQuote){
			$items[] = trim($current);
			$current = "";
		}
		else
			$current .= $ch;
	}
	if($inQuote)
		return FALSE;
	if(trim($current) !== "")
		$items[] = trim($current);
	$sanitized = array();
	foreach($items as $item){
		# Drop empty items left by leading, trailing or double commas (issue #2762).
		if($item === "")
			continue;
		if(is_numeric($item)){
			$sanitized[] = $item;
			continue;
		}
		$qLen = strlen($item);
		if($qLen >= 2 && $item[0] === "'" && $item[$qLen - 1] === "'"){
			$inner = substr($item, 1, -1);
			if(strpos($inner, ";") !== FALSE
				|| strpos($inner, "--") !== FALSE
				|| strpos($inner, "/*") !== FALSE
				|| strpos($inner, "*/") !== FALSE
				|| strpos($inner, "#") !== FALSE
				|| strpos($inner, "\0") !== FALSE)
				return FALSE;
			$inner_unescaped = str_replace("''", "'", $inner);
			$sanitized[] = "'".addslashes($inner_unescaped)."'";
			continue;
		}
		# Bare identifier (issue #2762): auto-wrap in quotes when it is free of
		# obvious injection markers, otherwise bail out so the caller falls back
		# to a plain-text search instead of building an IN() clause.
		if(strpos($item, ";") !== FALSE
			|| strpos($item, "--") !== FALSE
			|| strpos($item, "/*") !== FALSE
			|| strpos($item, "*/") !== FALSE
			|| strpos($item, "#") !== FALSE
			|| strpos($item, "\0") !== FALSE
			|| strpos($item, "'") !== FALSE)
			return FALSE;
		$sanitized[] = "'".addslashes($item)."'";
	}
	if(empty($sanitized))
		return FALSE;
	return implode(",", $sanitized);
}
# Make WHERE and JOIN statements for reports
function Construct_WHERE($key, $filter, $cur_typ, $join_req=0)
{
    if(!isset($GLOBALS["where"]))
        $GLOBALS["where"] = "";
    trace("Construct_WHERE for $key, filter: ".print_r($filter, true).", cur_typ: $cur_typ");
	global $z;
	$join = $join_req!=0;
	foreach($filter AS $f => $value){
		$is_date = FALSE; # Later we'll enclose date values in quotes $value => '$value'
		$LTGT = FALSE;
		$NOT_flag = FALSE;
		$NOT = "";
		$EQ = "=";
		trace(" value=$value");
		if(substr($value, 0, 1) == "!"){ # a NOT prefix in the equation
			$NOT = "NOT";
			$NOT_EQ = "!";
			$value = substr($value, 1);
			$NOT_flag = TRUE;
		}
		elseif(in_array(substr(ltrim($value), 0, 2), array(">=", "<="))){
			$NOT_EQ = substr(ltrim($value), 0, 2);
			$value = substr(ltrim($value), 2);
    		$EQ = "";
    	}
		elseif(in_array(substr(trim($value), 0, 1), array(">", "<"))){
			$NOT_EQ = substr(ltrim($value), 0, 1);
			$LTGT = TRUE;
			$value = substr(ltrim($value), 1);
    		$EQ = "";
    	}
    	else
        	$NOT_EQ = "";
		if(strpos($value, ".")){	# Get data from any existing block, identified by it's name
			$block = ".".strtolower(substr($value, 0, strpos($value, "."))); # Get the block name
			$len = strlen($block); # Block name length including the leading dot (".")
			foreach($GLOBALS["blocks"] as $block_id => $val) # Seek blocks
				if(substr($block_id, -$len) == $block)		# with names ending like the given one
					if(isset($val["CUR_VARS"][strtolower(substr($value, strpos($value, ".")+1))])){
						$value = $val["CUR_VARS"][strtolower(substr($value, strpos($value, ".")+1))];
						$GLOBALS["NO_CACHE"] = "";
						break;
					}
		}
		$value = BuiltIn($value); # Check for a built-in phrases
		# issue #5442: у BOOLEAN «не пусто» (%) = да ("1"); "-1" (нет) в «да» не попадает.
		# true/X/0/false сводятся к хранимым "1" / "-1".
		if(!isset($GLOBALS["REF_typs"][$key]) && isset($GLOBALS["REV_BT"][$key]) && ($GLOBALS["REV_BT"][$key] == "BOOLEAN"))
			$value = Boolean_Filter_Val($value);
		$sql_value = Escape_Filter_Val($value); # Экранированная копия для подстановки в SQL
		if($value == "%")
			$search_val = "IS ".($NOT_flag ? "" : "NOT")." NULL";
		elseif((substr(trim(strtoupper($value)), 0, 3) == "IN(") && substr(trim($value), -1) == ")"
		    && ($validatedInList = validateInList(substr(trim($value), 3, -1))) !== FALSE){ # Multiple options - IN()
            $in = true;
            $value = $validatedInList;
			$search_val = "$NOT IN($value)";
        }
        elseif((substr(trim(strtoupper($value)), 0, 4) == "@IN(") && substr(trim($value), -1) == ")"){ # Multiple IDs - IN()
            $v = substr(trim($value), 4, -1);
            if(strpos($v, "'") !== FALSE)
        		my_die(t9n("[RU]Неверный формат или нечисловые ID[EN]Invalid format or non-numeric IDs"));
        	$tmp = explode(",", $v);
        	foreach($tmp as $vin)
        	    if(!is_numeric($vin))
            		my_die(t9n("[RU]Недопустимы нечисловые ID[EN]Non-numeric IDs are nt alowed"));
			$search_val = "$NOT IN($v)";
			$inID = true;
    		$EQ = "";
        }
        elseif(strtoupper(substr(trim($value), 0, 7)) === "REGEXP:"){ # Regular expression filter (issue #2790)
            $pattern = addslashes(substr(trim($value), 7));
            $search_val = ($NOT_flag ? "NOT " : "") . "REGEXP '$pattern'";
            $EQ = "";
            $NOT = "";
        }
        else{ # If we have a [substitute], don't add '' and slash the existing ''
			if(preg_match("/\[([^\[\]]+)\]/", $value))
			    $v = strpos($value, "'") !== FALSE ? checkInjection($value) : $value;
		    else
		        $v = "'".addslashes($value)."' ";
			if(strpos($value, "%") === FALSE)
				$search_val = "$NOT_EQ$EQ$v";
			else
				$search_val = "$NOT LIKE $v";
		}
# Search by ID: @999999 or !@999999
		if(isset($GLOBALS["MULTI"][$key]))
			$GLOBALS["distinct"] = "DISTINCT"; # Array might return multiple rows, so we have to remove the dupes
		if(substr($value, 0, 1) == "@"){
		    if(isset($inID))
		        $value = $search_val;
            else
                $value = (int)str_replace(" ", "", substr($value, 1));
			if($key == $cur_typ)
				$GLOBALS["where"] .= " AND vals.id$NOT_EQ$EQ$value ";
			else{
				if($GLOBALS["REV_BT"][$key] == "ARRAY")
					$GLOBALS["distinct"] = "DISTINCT"; # Array might return multiple rows, so we have to remove the dupes
				if($NOT_flag){
					if(isset($GLOBALS["REF_typs"][$key])){
						$joinTable = "LEFT JOIN ($z r$key CROSS JOIN $z a$key) ON r$key.up=vals.id "
											.($GLOBALS["REF_typs"][$key] === "1" ? "" : "AND a$key.t=".$GLOBALS["REF_typs"][$key]);
						$joinCond = "AND r$key.t=a$key.id AND r$key.val='$join_req'";
					}
					else{
						$joinTable = "LEFT JOIN $z a$key ON a$key.up=vals.id AND a$key.t=$key";
						$joinCond = "";
					}
        		    if(isset($inID))
						$GLOBALS["where"] .= " AND (a$key.id $search_val OR a$key.id IS NULL)";
					else
						$GLOBALS["where"] .= " AND (a$key.id!=$value OR a$key.id IS NULL)";
				}
				else{
				    trace(" Check if GLOBALS[REV_BT][$key] ".$GLOBALS["REV_BT"][$key]." == REFERENCE");
					if(isset($GLOBALS["REF_typs"][$key])){
						$joinTable = " JOIN ($z r$key CROSS JOIN $z a$key) ON r$key.up=vals.id AND r$key.t=a$key.id AND r$key.val='$join_req'";
						if(isset($inID))
    						$joinCond = " AND r$key.t $search_val";
    					else
    						$joinCond = " AND r$key.t=$value";
					}
					else{
						$joinTable = " JOIN $z a$key ON a$key.up=vals.id";
						$joinCond = " AND a$key.id $search_val";
					}
        		    if(isset($inID))
						$GLOBALS["where"] .= " AND a$key.id $search_val";
					else
						$GLOBALS["where"] .= " AND a$key.id=$value";
				}
				if($join && (strpos($GLOBALS["join"], $joinTable) === FALSE))
					$GLOBALS["join"] .= "$joinTable $joinCond";
			}
			break;
		}
# Construct WHERE according to the data type
        trace("_ REV_BT: ".(isset($GLOBALS["REV_BT"][$key])?$GLOBALS["REV_BT"][$key]:"No [REV_BT][$key]"));
        if(isset($GLOBALS["REF_typs"][$key])) # Filter was applied to the Object's Ref Value or ID
        {
    		if($join)
    			$GLOBALS["join"] .= " LEFT JOIN ($z r$key CROSS JOIN $z a$key) ON r$key.up=vals.id AND r$key.t=a$key.id AND r$key.val='$join_req' "
										.($GLOBALS["REF_typs"][$key] === "1" ? "" : "AND a$key.t=".$GLOBALS["REF_typs"][$key]);
    		if($NOT_flag) # No match or empty
    			$GLOBALS["where"] .= " AND (a$key.val $search_val OR a$key.val IS NULL)";
    		else
    			$GLOBALS["where"] .= " AND a$key.val $search_val ";
	    }
        else
		switch(isset($GLOBALS["REV_BT"][$key]) ? $GLOBALS["REV_BT"][$key] : "SHORT"){
			case "DATE":
				$is_date = TRUE;
			case "DATETIME":
				if($value != "%")
					$value = Format_Val($GLOBALS["BT"][$GLOBALS["REV_BT"][$key]], $value);
			case "NUMBER":
			case "SIGNED":
			    # We might get a range as "100-500" for between 100 and 500
				if((strpos($value, '..') > 0) && (isset($filter["FR"]) || !isset($filter["TO"]))){
				    $tmp = explode("..", $value);
				    if(is_numeric(str_replace(" ", "", $tmp[0])) && is_numeric(str_replace(" ", "", $tmp[1]))){
				        $valFrom = (double)str_replace(" ", "", $tmp[0]);
				        $valTo = (double)str_replace(" ", "", $tmp[1]);
				        
				        $value = "BETWEEN $valFrom AND $valTo";
    					if($key == $cur_typ)
    						$GLOBALS["where"] .= " AND vals.val $value ";
    					else
    					{
    						if($join)
    							$GLOBALS["join"] .= " JOIN $z a$key ON a$key.up=vals.id AND a$key.t=$key ";
    						$GLOBALS["where"] .= " AND a$key.val $value ";
    					}
    					break;
				    }
				}
			    # We might get a statement here, thus check if we got no letters and stuff
			    if((double)str_replace(" ", "", $value) != 0)
    			    $value = str_replace(" ", "", $value);
				# Issue #5471: «равно»/«не равно» по NUMBER/SIGNED — значение приводится так же, как при сохранении,
				# и подставляется строкой в кавычках: число против longtext val не даёт использовать индекс (t, val).
				# Ноль не трогаем: при сохранении 0 не приводится ("0.0"/"00" лежат как пришли) — прежнее числовое сравнение.
				$num_eq = FALSE;
				if(($EQ === "=") && !isset($in) && !isset($inID) && !isset($GLOBALS["REF_typs"][$key])
						&& isset($GLOBALS["REV_BT"][$key]) && in_array($GLOBALS["REV_BT"][$key], array("NUMBER", "SIGNED"))
						&& (strpos($value, "%") === FALSE) && !preg_match("/\[([^\[\]]+)\]/", $value)
						&& (($canon = Normalize_Number($value)) !== FALSE)){
					$canon = (string)Number_Storage_Val($GLOBALS["REV_BT"][$key], $canon);
					if((double)$canon != 0){
						$value = $canon;
						$num_eq = TRUE;
					}
				}
				$sql_value = Escape_Filter_Val($value); # значение изменилось — пересчитываем
				# Check if we got only one range border, and then transform it into an exact match
				if((!isset($filter["TO"])) || (!isset($filter["FR"])) || ($value === "%")){
					if($key == $cur_typ)
					{
					    if(isset($in))
							$GLOBALS["where"] .= " AND vals.val $search_val ";
					    elseif(isset($inID))
							$GLOBALS["where"] .= " AND vals.id $search_val ";
						elseif(strpos($value, "%") === FALSE)
							$GLOBALS["where"] .= " AND vals.val$NOT_EQ$EQ'$sql_value' ";
						else
							$GLOBALS["where"] .= " AND vals.val $NOT LIKE '$sql_value' ";
					}
					else
					{
					    $joinTable = "LEFT JOIN $z a$key ON a$key.up=vals.id AND a$key.t=$key";
						if($join && (strpos($GLOBALS["join"], $joinTable) === FALSE))
							$GLOBALS["join"] .= " $joinTable ";
						if($value == "%")
							$GLOBALS["where"] .= " AND a$key.val $search_val ";
						elseif(strpos($value, "%") === FALSE)
						{
							if($NOT_flag) # No match or empty
							{
							    if(isset($in))
            						$GLOBALS["where"] .= " AND (a$key.val $search_val OR a$key.val IS NULL)";
        					    elseif(isset($inID))
            						$GLOBALS["where"] .= " AND (a$key.id $search_val OR a$key.id IS NULL)";
							    else
    								$GLOBALS["where"] .= " AND (a$key.val!='$sql_value' OR a$key.val IS NULL) ";
							}
							else
							    if(isset($in))
            						$GLOBALS["where"] .= " AND a$key.val $search_val ";
        					    elseif(isset($inID))
            						$GLOBALS["where"] .= " AND a$key.id $search_val ";
							    elseif($is_date) # issue #5469: дата ггггммдд — строковым литералом, иначе приведение типа мимо индекса (t,val)
    								$GLOBALS["where"] .= " AND a$key.val$NOT_EQ$EQ'$sql_value' ";
							    elseif(is_numeric($value) && !$num_eq)
    								$GLOBALS["where"] .= " AND a$key.val$NOT_EQ$EQ$value ";
							    else
    								$GLOBALS["where"] .= " AND a$key.val='$sql_value' ";
						}
						elseif($NOT_flag) # No match or empty
							$GLOBALS["where"] .= " AND (a$key.val NOT LIKE '$sql_value' OR a$key.val IS NULL) ";
						else
							$GLOBALS["where"] .= " AND a$key.val LIKE '$sql_value' ";
					}
				}
				else # Apply range filter
				{
					if($is_date)
						$value = "'".Escape_Filter_Val($value)."'"; # Add quotes to the date to use the index
					elseif((strpos($value, "[") === FALSE) && (strpos($value, "_") === FALSE))	# It's not a Variable
						$value = (float)str_replace(" ", "", $value); # Remove spaces from numbers

					if($f == "FR")  # Range FROM
					{
						if($key == $cur_typ)
							$GLOBALS["where"] .= " AND vals.val>=$value ";
						else{
						    $joinTable = "JOIN $z a$key ON a$key.up=vals.id AND a$key.t=$key";
							if($join && (strpos($GLOBALS["join"], $joinTable) === FALSE))
								$GLOBALS["join"] .= " $joinTable ";
						    if(($GLOBALS["REV_BT"][$key] === "NUMBER") || ($GLOBALS["REV_BT"][$key] === "SIGNED"))
    							$GLOBALS["where"] .= " AND CAST(a$key.val as FLOAT)>=CAST($value as FLOAT) ";
    						else
    							$GLOBALS["where"] .= " AND a$key.val>=$value ";
						}
					}
					elseif($f == "TO")     # Range TO
					{
						if($key == $cur_typ)
							$GLOBALS["where"] .= " AND vals.val<=$value ";
						else
							$GLOBALS["where"] .= " AND a$key.val<=$value ";
					}
				}
				break;
			default:	# Cast as SHORT in case no type detected
				if($key == $cur_typ)		# Filter was applied to the Object's Value
					$GLOBALS["where"] .= " AND vals.val $search_val ";
				else{
    				if($GLOBALS["REV_BT"][$key] == "ARRAY")
    					$GLOBALS["distinct"] = "DISTINCT"; # Array might return multiple rows, so we have to remove the dupes
				    $joinTable = "LEFT JOIN $z a$key ON a$key.up=vals.id AND a$key.t=$key";
					if($join && (strpos($GLOBALS["join"], $joinTable) === FALSE))
						$GLOBALS["join"] .= " $joinTable ";
					if($NOT_flag)
						$GLOBALS["where"] .= " AND (a$key.val $search_val OR a$key.val IS NULL)";
					else
						$GLOBALS["where"] .= " AND a$key.val $search_val ";
				}
				break;
		}
	}
}
# Construct WHERE to apply mask
function Fetch_WHERE_for_mask($t, $val, $mask){
	if(isset($GLOBALS["where"]))
		$GLOBALS["where"] = "";
	Construct_WHERE($t, array("F" => $mask), 1, FALSE); # Fake parent table =1 to make field look like "a$t.val"
	# Remove beginning " AND " from the condition built and replace the field name
	return preg_replace("/a$t\.(val|id)/", is_null($val) ? "NULL" : "'".addslashes($val)."'", substr($GLOBALS["where"], 5));
}
# Check Req val granted by mask
function Val_barred_by_mask($t, $val){
	if(isset($GLOBALS["GRANTS"]["mask"][$t])){	# Mask grants with level definition has a higher priority
	    trace("Mask set for $t");
		foreach($GLOBALS["GRANTS"]["mask"][$t] as $grant => $mask){
    	    trace(" Mask: $grant => $mask");
		    if($mask === ""){
		        $reqMask = TRUE;
    			$mask = Fetch_WHERE_for_mask($t, $val, $grant);
    			if($row = mysqli_fetch_array(Exec_sql("SELECT $mask", "Apply mask")))
    				if($row[0])
    				    return FALSE;
    		}
    		else{
    			$mask = Fetch_WHERE_for_mask($t, $val, $mask);
    			if($row = mysqli_fetch_array(Exec_sql("SELECT $mask", "Apply mask")))
    				if($row[0])
    					return ($grant != "WRITE");	# Invert what's granted
    		}
		}
		if(isset($reqMask))
	        my_die(t9n("[RU]Нет доступа к по маске реквизита![EN]This req is not granted by mask")." ($t)");
	}
	return FALSE;
}
# Check Req val granted
function Check_Val_granted($t, $val, $id=0){
	if(isset($GLOBALS["GRANTS"]["mask"][$t])){
		foreach($GLOBALS["GRANTS"]["mask"][$t] as $mask => $level)
		    if($level !== ""){
    			if(!strlen($val))
    				if($mask == "!%"){	# Empty val granted
    				    if($level === "BARRED"){
    				        $ok = "BARRED";
        					break;
    				    }
        				else
        					$ok = $level;
    				}
    				else
    					continue;
    			if(substr($mask, 0, 1) === "@"){
    			    trace("ID granted ($id) ($mask)");
    				if(((int)$id === (int)substr($mask, 1)) || ((int)$id === 0)){	# ID granted
    				    if($level !== "BARRED"){
    				        $ok = "BARRED";
        					break;
    				    }
    					break;
    				}
    				else
    					continue;
    			}
    			$mask = Fetch_WHERE_for_mask($t, $val, $mask);
    			if($mask === "")
        			return;
    			if($row = mysqli_fetch_array(Exec_sql("SELECT $mask", "Apply granted mask")))
    				if($row[0] === "1"){
    				    if($level === "BARRED"){
    				        $ok = "BARRED";
        					break;
    				    }
    				    else
        					$ok = $level;
					}
					else
						my_die(t9n("[RU]У вас нет доступа к этому объекту ($val) по маске![EN]You do not have this object granted ($val) by mask")." ($t)");
		    }
			else{
    			$mask = Fetch_WHERE_for_mask($t, $val, $mask);
    			if($mask === "")
        			continue;
    			if($row = mysqli_fetch_array(Exec_sql("SELECT $mask", "Apply granted mask")))
    				if($row[0] === "1")
       					$ok = "READ";
					else
						my_die(t9n("[RU]У вас нет доступа к этому объекту ($val) по маске![EN]You do not have this object granted ($val) by mask")." ($t)");
			}
		if(!isset($ok))
		    return isset($GLOBALS["GRANTS"][$t]) ? isset($GLOBALS["GRANTS"][$t]) : "BARRED";
		if($ok === "BARRED")
    		my_die(t9n("[RU]У вас нет доступа к этому объекту ($val))![EN]You do not have this object granted ($val))")." ($t)");
    	return $ok;
	}
}
# Маски строк роли (GRANTS["mask"]) действуют на запись так же, как на чтение (python2node#1008):
# каждое непустое значение колонки с маской — сохранённое в записи, в её родителях и присланное
# на запись — обязано проходить маску. Сравнение то же, что у списка object/ (Construct_WHERE):
# ссылка сравнивается по id записи-цели; маски одной колонки складываются по ИЛИ, разных — по И.
# Пустое значение не проверяется, как в карточке: запись, созданная без значения колонки с маской,
# иначе стала бы недоступна своему же автору. Возвращает текст отказа или "" (проверка пройдена).
function Rec_masks_denial($id, $fields = NULL, $typ = 0, $write = TRUE)
{
	global $z;
	if(($GLOBALS["GLOBAL_VARS"]["user"] == "admin") || empty($GLOBALS["GRANTS"]["mask"]))
		return "";
	$id = (int)$id;
	$typ = (int)$typ;
	$val = NULL;
	$up = 0;
	if($id){
		if(!($row = mysqli_fetch_array(Exec_sql("SELECT t, up, val FROM $z WHERE id=$id", "Get record for masks"))))
			return "";
		if((int)$row["up"] === 0)	# Метаданные масками не закрываются
			return "";
		$typ = (int)$row["t"];
		$up = (int)$row["up"];
		$val = $row["val"];
	}
	$masked = array();	# Колонка с маской => "ref" | "val"
	$reqs = array();	# Все колонки типа: по ним отличаем значение от ссылки
	$data_set = Exec_sql("SELECT req.id, def.t FROM $z req JOIN $z def ON def.id=req.t WHERE req.up=$typ AND $typ!=0", "Get masked reqs");
	while($row = mysqli_fetch_array($data_set)){
		$reqs[(int)$row["id"]] = TRUE;
		if(isset($GLOBALS["GRANTS"]["mask"][$row["id"]]))
			$masked[(int)$row["id"]] = isset($GLOBALS["basics"][$row["t"]]) ? "val" : "ref";
	}
	if(isset($GLOBALS["GRANTS"]["mask"][$typ]))
		$masked[$typ] = "val";	# Маска на таблицу — по главному значению записи
	$vals = $ids = array();	# $ids — id записи, которой принадлежит значение: по нему сравнивают маски @N
	if(count($masked) && $id){
		if(isset($masked[$typ])){
			$vals[$typ][] = $val;
			$ids[$typ][] = $id;
		}
		$data_set = Exec_sql("SELECT id, t, val FROM $z WHERE up=$id", "Get record values for masks");
		while($row = mysqli_fetch_array($data_set))
			if(isset($masked[(int)$row["t"]]) && ($masked[(int)$row["t"]] === "val")){
				$vals[(int)$row["t"]][] = $row["val"];
				$ids[(int)$row["t"]][] = (int)$row["id"];
			}
			elseif(!isset($reqs[(int)$row["t"]]) && is_numeric($row["val"])
					&& isset($masked[(int)$row["val"]]) && ($masked[(int)$row["val"]] === "ref"))
				$vals[(int)$row["val"]][] = $row["t"];	# Ссылка: up=запись, t=цель, val=колонка
	}
	$new = $newIds = array();
	if(is_array($fields))
		foreach($fields as $key => $v){
			$req = (int)substr($key, 1);
			if(("t$req" !== $key) || !isset($masked[$req]))
				continue;
			if($masked[$req] === "ref")
				$new[$req] = is_array($v) ? $v : explode(",", (string)$v);
			else{
				$new[$req] = array(is_array($v) ? "" : BuiltIn((string)$v));
				$newIds[$req] = array($req === $typ ? $id : 0);	# Новое значение главного поля — у этой записи
			}
		}
	foreach(array(array($vals, $ids), array($new, $newIds)) as list($set, $setIds))
		foreach($set as $req => $list)
			if(($msg = Mask_denial($req, $list, $masked[$req], isset($setIds[$req]) ? $setIds[$req] : array())) !== "")
				return $msg;
	# python2node#1449: на запись колонка с маской уровня WRITE обязана быть заполнена: запись с пустым
	# полем маски не принадлежит роли (в списке object/ её не видно), и правка такой записи закрыта.
	if($write && $id)
		foreach($masked as $req => $kind)
			if(!count(array_filter(isset($vals[$req]) ? $vals[$req] : array(), function($v){ return trim((string)$v) !== ""; }))
					&& (($msg = Mask_empty_denial($req)) !== ""))
				return $msg;
	if($up > 1)	# Подчинённая запись наследует маски родителя
		return Rec_masks_denial($up, NULL, 0, $write);
	return "";
}
# Пустое значение колонки проходит маску на запись, только если его пропускает сама маска (например, «!%»).
# Маски по id записи (@N, @IN(…)) значением не решаются, маски уровня READ/BARRED на запись не дают.
function Mask_empty_denial($req)
{
	$writes = FALSE;
	foreach($GLOBALS["GRANTS"]["mask"][$req] as $mask => $level){
		if(preg_match('/^\s*!?@/', (string)$mask))
			return "";
		if($level === "WRITE")
			$writes = TRUE;
	}
	if(!$writes)
		return "";
	foreach($GLOBALS["GRANTS"]["mask"][$req] as $mask => $level){
		$cond = Fetch_WHERE_for_mask($req, "", $mask);
		if($cond === "")
			return "";
		$row = mysqli_fetch_array(Exec_sql("SELECT $cond", "Check value by mask"));
		if($row && ($row[0] === "1"))
			return "";
	}
	return t9n("[RU]У вас нет доступа к этому объекту по маске: поле маски не заполнено[EN]You do not have this object granted by mask: the masked field is empty")." ($req)";
}
# Маска @N / !@N / @IN(…) задаёт id записи, а не значение: значение колонки на неё не подставляется
# (MySQL приводит '~код' к 0, и маска @0 пропускала любую запись). Сравнивается id из $ids;
# у записи, которой ещё нет (создание), id не известен — такая маска её не задерживает.
function Mask_denial($req, $list, $kind, $ids = array())
{
	foreach($list as $i => $v){
		$v = trim((string)$v);
		if($v === "")
			continue;
		if(($kind === "ref") && !is_numeric($v))
			continue;	# Нечисловую ссылку отобьёт RequireRefId/checkNewRef
		$ok = FALSE;
		foreach($GLOBALS["GRANTS"]["mask"][$req] as $mask => $level){
			$on = $v;
			if(($kind === "val") && preg_match('/^\s*!?@/', (string)$mask)){
				$on = isset($ids[$i]) ? (int)$ids[$i] : 0;
				if(!$on){
					$ok = TRUE;
					break;
				}
			}
			$cond = Fetch_WHERE_for_mask($req, $on, $mask);
			if($cond === ""){
				$ok = TRUE;
				break;
			}
			$row = mysqli_fetch_array(Exec_sql("SELECT $cond", "Check value by mask"));
			if($row && ($row[0] === "1")){
				$ok = TRUE;
				break;
			}
		}
		if(!$ok)
			return t9n("[RU]У вас нет доступа к этому объекту ($v) по маске![EN]You do not have this object granted ($v) by mask")." ($req)";
	}
	return "";
}
function Check_Rec_masks($id, $fields = NULL, $typ = 0, $write = TRUE)	# $write: FALSE — проверка на чтение
{
	if(($msg = Rec_masks_denial($id, $fields, $typ, $write)) !== "")
		my_die($msg, "403 Forbidden");
}
function Check_Types_Grant($fatal=TRUE)	# $fatal stops the script on no access
{
	if($GLOBALS["GLOBAL_VARS"]["user"] == "admin")
		return "WRITE";
	elseif(isset($GLOBALS["GRANTS"][0]))
	    if(($GLOBALS["GRANTS"][0] == "READ") || ($GLOBALS["GRANTS"][0] == "WRITE"))
		    return $GLOBALS["GRANTS"][0];
	if($fatal)
		die($GLOBALS["GLOBAL_VARS"]["role"].": ".t9n("[RU]У вас нет прав на редактирование и просмотр типов ([EN]You do not have the grant to view and edit the metadata (")
		    .(isset($GLOBALS["GRANTS"][0])?isset($GLOBALS["GRANTS"][0]):"").").");
}
function IsOccupied($id)
{
	global $z;
	if($row = mysqli_fetch_array(Exec_sql("SELECT 1 FROM $z WHERE id=$id", "Check if ID is occupied")))
	    return true;
	return false;
}
# python2node#1138: текст сообщения для HTML-ответа. Экранирует всё, кроме переносов и
# жирного (<br>, <b>), которыми ядро размечает свои предупреждения; готовые сущности
# (&laquo;) не удваивает. Значение из запроса уходит в страницу только через эту функцию.
function Safe_msg_html($msg){
	$s = htmlspecialchars((string)$msg, ENT_QUOTES | ENT_SUBSTITUTE, "UTF-8", false);
	return preg_replace(array('#&lt;br\s*/?&gt;#i', '#&lt;(/?)b&gt;#i'), array('<br/>', '<$1b>'), $s);
}
# JSON-ответ без Content-Type браузер покажет как HTML (python2node#1138). Тип не меняем —
# клиенты с jQuery начали бы получать объект вместо строки, — а убираем из ответа разметку:
# вне строк JSON символов < > нет, а в строках < > разбираются в то же значение.
function Json_die($json){
	die(str_replace(array("<", ">"), array("\\u003c", "\\u003e"), $json));
}
# TRACE_IT (python2node#1138): трассировка видна только администратору базы и включается
# после проверки токена — в ней SQL и гранты.
function Trace_allowed($z){
	$u = isset($GLOBALS["GLOBAL_VARS"]["user"]) ? $GLOBALS["GLOBAL_VARS"]["user"] : "";
	return ($u === "admin") || ($u !== "" && $u === $z);
}
function Trace_start($z){
	global $logFile;
	$GLOBALS["TRACE"] = "****".htmlspecialchars(preg_replace('/([?&](secret|token|c|s|code|reset)=)[^&]*/i', '$1***', $_SERVER["REQUEST_URI"]), ENT_QUOTES)."<br/>\n";
	if(isset($_GET["TRACE_IT"]))
		setcookie("TRACE_IT", 1, time() + 3600*3, "/$z"); // 3 hours
	$logPath = "templates/custom/$z/logs";
	if(!is_dir($logPath))
		@mkdir($logPath, 0777, true);
	$logFile = "$logPath/trace".date("YmdHis").".log";
	$file = @fopen($logFile, "a");
	if(!$file)
		return;
	fwrite($file, $GLOBALS["TRACE"]."\n");
	fclose($file);
	$hdr = "";
	$sensitiveHeaders = ['authorization', 'x-authorization', 'cookie', 'set-cookie'];
	foreach(getallheaders() as $key=>$val)
		$hdr .= $key . ': ' . (in_array(strtolower($key), $sensitiveHeaders) ? '***' : $val) . '<br>';
	wlog(" headers: $hdr", "log");
}
function my_die($msg, $code="", $raw=FALSE){	# $raw — $msg уже готовый HTML без данных запроса
	if(isset($GLOBALS["REPORT_TX"]))  # #5261: изменения запроса с InTransaction не остаются наполовину
		Report_tx_rollback();
	if(InBatchOp())	# Пакетная запись: ошибка относится к одной операции, а не ко всему запросу
		throw new IntegramOpError($msg);
	if(isset($GLOBALS["TRACE"])){
		print_r($GLOBALS["GRANTS"]);
		if(isset($GLOBALS["CUR_VARS"]))
			print_r($GLOBALS["CUR_VARS"]);
		print($GLOBALS["TRACE"]);
	}
	if($code !== "")
		header("HTTP/1.0 $code");
	else
		header("HTTP/1.0 400 Bad Request");
	if(isApi())
	    api_dump(json_encode([["error" => $msg]], JSON_UNESCAPED_UNICODE | JSON_HEX_TAG | JSON_HEX_AMP));
	else
    	die($raw ? $msg : Safe_msg_html($msg));
	#die($msg.BACK_LINK);
}
# Check grants to the object
function Check_Grant($id, $t=0, $grant="WRITE", $fatal=TRUE)	# $fatal stops the script on no access
{
	if(!is_numeric($id))
		die("Invalid ID");
	global $z;
	if($GLOBALS["GLOBAL_VARS"]["user"] == "admin")
		return TRUE;
	elseif(isset($GLOBALS["GRANTS"][$t])&&($t!=0))
	{
	    trace("  Explicit grant to the Object $t: ".$GLOBALS["GRANTS"][$t]);
		if(($GLOBALS["GRANTS"][$t] == $grant) # Explicit grant to the Object
					|| ($GLOBALS["GRANTS"][$t] == "WRITE"))  # Requested or WRITE (higher)
			return TRUE;
		if(!$fatal)
			return FALSE;
		my_die(t9n("[RU]У вас нет доступа к реквизиту объекта $id, $t (".$GLOBALS["GRANTS"][$t]
			            .") или его родителю ".$id." (".$GLOBALS["GRANTS"][$id]."). Ваш глобальный доступ: '"
			        ."[EN]The object is not granted  $id, $t (".$GLOBALS["GRANTS"][$t]
			            .") neither its parent ".$id." (".$GLOBALS["GRANTS"][$id]."). The access level is: '")
			.$GLOBALS["GRANTS"][1]."'", "403 Forbidden");
	}
	elseif(isset($GLOBALS["GRANTS"][$id]))
	{
		if(($GLOBALS["GRANTS"][$id] == $grant) # Explicit grant to the Parent
					|| ($GLOBALS["GRANTS"][$id] == "WRITE"))  # Requested or WRITE (higher)
			return TRUE;
		if(!$fatal)
			return FALSE;
		my_die(t9n("[RU]У вас нет доступа к реквизиту объекта $id, $t (".$GLOBALS["GRANTS"][$t]
			            .") или его родителю ".$id." (".$GLOBALS["GRANTS"][$id]."). Ваш глобальный доступ: '"
			        ."[EN]The object is not granted  $id, $t (".$GLOBALS["GRANTS"][$t]
			            .") neither its parent ".$id." (".$GLOBALS["GRANTS"][$id]."). The access level is: '")
			.$GLOBALS["GRANTS"][1]."'", "403 Forbidden");
	}
	elseif($t == 0)
		$data_set = Exec_sql("SELECT obj.t, COALESCE(par.t, 1) par_typ, COALESCE(par.id, 1) par_id, COALESCE(arr.id, -1) arr, obj.val ref
								FROM $z obj LEFT JOIN $z par ON obj.up>1 AND par.id=obj.up
									LEFT JOIN $z arr ON arr.up=par.t AND arr.t=obj.t AND arr.t!=arr.up
								WHERE obj.id=$id LIMIT 1", "Get Object info by ID");
	elseif($id != 1)
		$data_set = Exec_sql("SELECT obj.t, COALESCE(par.t, 1) par_typ, COALESCE(par.id, 1) par_id, COALESCE(arr.id, -1) arr, -1 ref
								FROM $z obj JOIN $z par ON obj.up>1 AND (par.t=obj.up OR par.id=obj.up)
									LEFT JOIN $z arr ON arr.up=par.t AND arr.t=obj.t AND arr.t!=arr.up
								WHERE par.id=$id AND (obj.t=$t OR obj.id=$t) LIMIT 1", "Get Object info by Parent&Type");
	else
		$data_set = Exec_sql("SELECT $t t, 1 par_typ, 1 par_id, -1 arr, -1 ref", "Get 1st level Object");
#print_r($GLOBALS); die();

	if($row = mysqli_fetch_array($data_set))
	{
		if(isset($GLOBALS["GRANTS"][$row["t"]]))  # Explicit something for the Object
		{
			if(($GLOBALS["GRANTS"][$row["t"]] == $grant) # Explicit grant to the Object
					OR ($GLOBALS["GRANTS"][$row["t"]] == "WRITE"))  # Requested or WRITE (higher)
				return TRUE;
		}
		elseif(isset($GLOBALS["GRANTS"][$row["arr"]]))  # This is an array member
		{
			if(($GLOBALS["GRANTS"][$row["arr"]] == $grant) # Explicit grant to the Array
					OR ($GLOBALS["GRANTS"][$row["arr"]] == "WRITE"))  # Requested or WRITE (higher)
				return TRUE;
		}
		elseif(isset($GLOBALS["GRANTS"][$row["ref"]]) && ($row["t"] != REP_COLS) && ($row["t"] != ROLE_OBJECT))  # This is a granted Ref attribute
		{
			if(($GLOBALS["GRANTS"][$row["ref"]] == $grant) # Explicit grant to the Ref
					OR ($GLOBALS["GRANTS"][$row["ref"]] == "WRITE"))  # Requested or WRITE (higher)
				return TRUE;
		}
		elseif(isset($GLOBALS["GRANTS"][$row["par_typ"]]))  # Explicit something for the Parent
		{
			if(($GLOBALS["GRANTS"][$row["par_typ"]] == $grant) # Explicit grant to the Parent
					OR ($GLOBALS["GRANTS"][$row["par_typ"]] == "WRITE"))  # Requested or WRITE (higher)
				return TRUE;
		}
		elseif(isset($GLOBALS["GRANTS"][$row["par_id"]]))  # Explicit something for the Parent's type
		{
			if(($GLOBALS["GRANTS"][$row["par_id"]] == $grant) # Explicit grant to the Parent's type
					OR ($GLOBALS["GRANTS"][$row["par_id"]] == "WRITE"))  # Requested or WRITE (higher)
				return TRUE;
		}
		elseif($row["par_id"] > 1)  # Until we get to the ROOT
			if(Check_Grant($row["par_id"], 0, $grant, FALSE)) # Dig further recursively
				return TRUE;
	}
	if($fatal)
		my_die(t9n("[RU]У вас нет доступа к реквизиту объекта: $id, $t (".$GLOBALS["GRANTS"][$row["t"]]
					    .") или его родителю ".$row["par_id"]." (".$GLOBALS["GRANTS"][$row["par_typ"]]
					    .")! Ваш глобальный доступ: '".$GLOBALS["GRANTS"][1]
					."'.[EN]The object is not granted: $id, $t (".$GLOBALS["GRANTS"][$row["t"]].")neither its parent "
					    .$row["par_id"]." (".$GLOBALS["GRANTS"][$row["par_typ"]].")! The access level is: '".$GLOBALS["GRANTS"][1]."'")
			   , "403 Forbidden");
	return FALSE;
}
# Check Grants for ROOT's children
function Grant_1level($id)  # Check READ grant on the object
{
    global $z;
	if($GLOBALS["GLOBAL_VARS"]["user"] == "admin")
		return "WRITE";
	# 5898: результат ниже зависит только от id таблицы и грантов роли — константа в рамках
	# запроса, но Check_Grant зовёт функцию на каждую запись сырого дампа (до тысяч одинаковых
	# SQL на одну выгрузку). static живёт один HTTP-запрос; в ключе — отпечаток грантов, чтобы
	# смена роли/грантов в одном процессе (мерка 1449) не отдала чужой результат.
	static $cache = array();
	$ck = $id . "|" . md5(serialize(isset($GLOBALS["GRANTS"]) ? $GLOBALS["GRANTS"] : null));
	if(isset($cache[$ck]))
		return $cache[$ck];
	elseif(isset($GLOBALS["GRANTS"][$id]))  # Explicit rights
	{
		if(($GLOBALS["GRANTS"][$id] == "READ") || ($GLOBALS["GRANTS"][$id] == "WRITE"))
			return $cache[$ck] = $GLOBALS["GRANTS"][$id];  # Granted
		if($GLOBALS["GRANTS"][$id] === "BARRED")	# python2node#1449: явный BARRED сильнее READ, выведенного по ссылке
			return $cache[$ck] = FALSE;
	}
	elseif(isset($GLOBALS["GRANTS"][1]))  # ROOT rights defined
		if(($GLOBALS["GRANTS"][1] == "READ") || ($GLOBALS["GRANTS"][1] == "WRITE"))
			return $cache[$ck] = $GLOBALS["GRANTS"][1];  # ROOT rights granted
		
	$data_set = Exec_sql("SELECT req.up FROM $z ref LEFT JOIN $z req ON req.t=ref.id WHERE ref.t=$id AND ref.up=0"
	                        , "Check grants to parent of this as ref");
	while($row = mysqli_fetch_array($data_set))
	    if(isset($GLOBALS["GRANTS"][$row["up"]]))
    	    if(($GLOBALS["GRANTS"][$row["up"]] == "READ") || ($GLOBALS["GRANTS"][$row["up"]] == "WRITE"))
    	        return $cache[$ck] = "READ";

	return $cache[$ck] = FALSE;
}
# python2node#1449: карточка edit_obj/{id} открывается не-администратору по гранту на запись (Check_Grant READ)
# или, без гранта, только для справочника — таблицы, на которую ссылается таблица с грантом роли (Grant_1level,
# та же проверка, что у списка object/). Явный BARRED на таблицу записи или её родителя закрывает всегда.
# Пользователи (18) и роли (42) с подчинёнными (гранты 116, меню 151) по ссылке не открываются — только
# своя учётная запись и своя роль.
function Edit_obj_denied($id)
{
	global $z;
	$user = isset($GLOBALS["GLOBAL_VARS"]["user"]) ? $GLOBALS["GLOBAL_VARS"]["user"] : "";
	if(($user === "admin") || ($user === $z) || Check_Grant($id, 0, "READ", FALSE))
		return FALSE;
	$cur = (int)$id;
	for($depth = 0; $depth < 16; $depth++){
		if(!($row = mysqli_fetch_array(Exec_sql("SELECT t, up FROM $z WHERE id=$cur", "Edit_obj: record and parent"))))
			return FALSE;
		$t = (int)$row["t"];
		if(isset($GLOBALS["GRANTS"][$t]) && ($GLOBALS["GRANTS"][$t] === "BARRED"))
			return TRUE;
		if((int)$row["up"] <= 1)
			break;
		$cur = (int)$row["up"];
	}
	if($t === USER)
		return $cur !== (int)$GLOBALS["GLOBAL_VARS"]["user_id"];
	if($t === ROLE)
		return $cur !== (int)$GLOBALS["GLOBAL_VARS"]["role_id"];
	return !Grant_1level($t);	# Справочник — цель ссылки из таблицы с грантом роли, как у списка object/
}
# python2node#1449: справочник, открытый роли только по ссылке из таблицы с её грантом (своего гранта на
# справочник и READ на все таблицы нет), отдаёт главное значение и реквизиты ссылки — колонки справочника,
# выбранные в ссылочном узле колонки разрешённой таблицы (их же добавляет к значению выпадающий список
# _ref_reqs). Прочие колонки скрываются как BARRED, фильтры и сортировка по ним снимаются. Колонки с явным
# грантом роли не трогаются.
function Ref_only_hide($T)
{
	global $z;
	$T = (int)$T;
	$user = isset($GLOBALS["GLOBAL_VARS"]["user"]) ? $GLOBALS["GLOBAL_VARS"]["user"] : "";
	if(($user === "admin") || ($user === $z) || isset($GLOBALS["GRANTS"][$T])
			|| (isset($GLOBALS["GRANTS"][1]) && in_array($GLOBALS["GRANTS"][1], array("READ", "WRITE"), TRUE)))
		return;
	$shown = array();
	$via = FALSE;
	$data_set = Exec_sql("SELECT a.up tbl, c.id col FROM $z r JOIN $z a ON a.t=r.id"
			." LEFT JOIN ($z x CROSS JOIN $z c) ON x.up=r.id AND c.up=$T AND c.t=x.t AND c.id!=c.t"
			." WHERE r.t=$T AND r.up=0", "Ref-only dictionary: reference attrs");
	while($row = mysqli_fetch_array($data_set))
		if(isset($GLOBALS["GRANTS"][$row["tbl"]]) && in_array($GLOBALS["GRANTS"][$row["tbl"]], array("READ", "WRITE"), TRUE)){
			$via = TRUE;
			if($row["col"])
				$shown[(int)$row["col"]] = TRUE;
		}
	if(!$via)
		return;
	$hidden = array();
	$data_set = Exec_sql("SELECT id FROM $z WHERE up=$T AND NOT (t=up AND ord=0)", "Ref-only dictionary: columns");
	while($row = mysqli_fetch_array($data_set)){
		$c = (int)$row["id"];
		if(!isset($shown[$c]) && !isset($GLOBALS["GRANTS"][$c])){
			$GLOBALS["GRANTS"][$c] = "BARRED";
			$hidden[$c] = TRUE;
		}
	}
	foreach(array_keys($_REQUEST) as $k)
		if((preg_match('/^(F|FR|TO)_(\d+)$/', $k, $m) && isset($hidden[(int)$m[2]]))
				|| ((($k === "order_val") || ($k === "ORDER")) && isset($hidden[abs((int)$_REQUEST[$k])])))
			unset($_REQUEST[$k], $_GET[$k], $_POST[$k]);
}
# python2node#1449: Token, Secret и xsrf пользователя видны только администратору базы и самому пользователю
function Secret_req_hidden($req, $rec)
{
	global $z;
	if(!in_array((int)$req, array(TOKEN, SECRET, XSRF), TRUE))
		return FALSE;
	$user = isset($GLOBALS["GLOBAL_VARS"]["user"]) ? $GLOBALS["GLOBAL_VARS"]["user"] : "";
	if(($user === "admin") || ($user === $z))
		return FALSE;
	return (int)$rec !== (int)$GLOBALS["GLOBAL_VARS"]["user_id"];
}
function Validate_Token(){ # Validates the cookie token and gathers the user permissions
	global $z, $blocks;
	$GLOBALS["GRANTS"] = array();
	if(isset($_POST["secret"])){
		$tok = addslashes($_POST["secret"]);
		$typ = SECRET;
		setcookie("idb_$z", $tok, Auth_cookie_opts(0));  # The cookie to be deleted upon the session close
	}
	elseif(isset($_GET["secret"])){
		$tok = addslashes($_GET["secret"]);
		$typ = SECRET;
		setcookie("idb_$z", $tok, Auth_cookie_opts(0));  # The cookie to be deleted upon the session close
	}
	elseif(isset($dumpAPI))
	{
	    if(isset($_POST["token"]))
	        $tok = htmlentities($_POST["token"]);
	    else
		foreach(getallheaders() as $key => $value)
    		if(strtolower($key) === "x-authorization" || strtolower($key) === "authorization"){
        		$tok = htmlentities($value);
        		break;
    		}
		$typ = TOKEN;
		if(!isset($tok))
		    die("[{\"error\":\"No authorization token provided\"}]");
	}
	elseif(isset($_POST["token"]))
	{
		$tok = addslashes($_POST["token"]);
		$typ = TOKEN;
	}
	elseif(isset($_COOKIE["idb_$z"]))
	{
		$tok = addslashes($_COOKIE["idb_$z"]);
		$typ = TOKEN;
	}
	elseif(isset($_COOKIE["idb_$z"])){
		$tok = addslashes($_COOKIE["idb_$z"]);
		$typ = TOKEN;
	}
	elseif(isApi()){
		foreach(getallheaders() as $key => $value){
	        $value = htmlentities($value);
    		if(strtolower($key) === "x-authorization"){
        		$tok = htmlentities($value);
        		break;
    		}
    		elseif(strtolower($key) === "authorization"){
    		    if(strtolower(substr($value, 0, 5)) === "basic"){  // Basic HTML authorization
        		    $tok = Basic_auth_token(trim(substr($value, 5)));
            		if($tok === FALSE){
            	        header("HTTP/1.0 401 Unauthorized");
            		    die("[{\"error\":\"Basic auth: Invalid login/password\"}]");
                	}
    		    }
    		    elseif(strtolower(substr($value, 0, 6)) === "bearer")  // Bearer-token
        		    $tok = addslashes(trim(substr($value, 6)));
    		    else // Auth token
            		$tok = htmlentities($value);
        		break;
    		}
		}
		$typ = TOKEN;
		# #5221: без токена запрос обслуживает гость, если он заведён (см. ниже)
		$noTok = !isset($tok);
	}

    if(isset($tok)){
		# #1043: сессия и короткий токен ищутся по хешу и со сроком; MCP-токен ядро не принимает
		$tokDb = $typ === TOKEN ? Token_db_val($tok) : $tok;
		$tokSession = $typ === TOKEN ? Token_parse($tok) : NULL;
		# #5205: access ищет свою строку refresh по номеру, подпись проверяется по её значению ниже
		$tokAccess = ($typ === TOKEN) && Refresh_mode() ? Access_parse($tok) : NULL;
		if($tokAccess !== NULL)
			$tokDb = $tokAccess["exp"] > time() ? "" : FALSE;
		$data_set = Exec_sql("SELECT u.id, u.val, role_def.id r, role_def.val role, xsrf.val xsrf, tok.id tok, tok.ord tok_ord, tok.val tok_val, xsrf.id xsrf_id, act.id act_id
		                FROM $z tok, $z u LEFT JOIN ($z r CROSS JOIN $z role_def) ON r.up=u.id AND role_def.id=r.t AND role_def.t=".ROLE
						." LEFT JOIN $z xsrf ON xsrf.up=u.id AND xsrf.t=".XSRF
						." LEFT JOIN $z act ON act.up=u.id AND act.t=".ACTIVITY
						." WHERE u.t=".USER." AND tok.up=u.id AND ".($tokDb === FALSE ? "0"
							: ($tokAccess !== NULL ? "tok.id=".$tokAccess["rid"]." AND tok.val LIKE 'r.%'" : "tok.val='$tokDb'".Token_idle_sql("tok", $tokSession)))
						." AND tok.t=$typ", "Validate token");
		$row = mysqli_fetch_array($data_set);
		if($row && ($tokAccess !== NULL) && (!Access_check($z, $tokAccess, $row["tok_val"]) || Refresh_idle($row["tok_ord"], time())))
			$row = NULL;
		# Пользователь guest входит только с ролью guest (#5231), иначе — как посетитель без токена
		if($row && (strtolower($row["val"]) !== "guest" || ($row["r"] && strtolower((string)$row["role"]) === "guest"))){
			$GLOBALS["GLOBAL_VARS"]["user"] = strtolower($row["val"]);
			$GLOBALS["GLOBAL_VARS"]["role"] = strtolower($row["role"]);
			$GLOBALS["GLOBAL_VARS"]["role_id"] = $row["r"];
			$GLOBALS["GLOBAL_VARS"]["user_id"] = $row["id"];
			$xsrf = $row["xsrf"];
			if(!$row["r"])
				my_die(t9n("[RU]Пользователю ".$GLOBALS["GLOBAL_VARS"]["user"]." не задана роль"
				        ."[EN]No role assigned to user ".$GLOBALS["GLOBAL_VARS"]["user"]));
			# xsrf без записи или прежней формулы (общий на базу) заменяется на производный от токена.
			# У сессии (#1043) xsrf свой на устройство — только производный, запись ключа API не трогается.
			if($tokAccess !== NULL)
				$xsrf = Refresh_xsrf($z, $row["tok"]);
			elseif($tokSession !== NULL){
				# Скользящий срок: запрос отмечает активность сессии (раз в SESSION_TOUCH) и продлевает куку;
				# у конца жизни сессии страница браузера получает новую — xsrf страницы берётся уже от неё.
				$fromCookie = isset($_COOKIE["idb_$z"]) && is_string($_COOKIE["idb_$z"]) && (addslashes($_COOKIE["idb_$z"]) === $tok);
				$refresh = Session_refresh_action($tokSession, $row["tok_ord"], time()
					, $fromCookie && ($_SERVER["REQUEST_METHOD"] === "GET") && !isApi());
				if($refresh === "rotate"){
					$tok = Session_new($row["id"]);
					$tokSession = Token_parse($tok);
					Auth_cookie($z, $tok, NULL);
				}
				elseif($refresh === "touch"){
					Exec_sql("UPDATE $z SET ord=".(int)floor(time() / 60)." WHERE id=".(int)$row["tok"], "Session activity", FALSE);
					if($fromCookie)
						Auth_cookie($z, $tok, NULL);
				}
				$xsrf = xsrf($tok, $z);
				if($tokSession["kind"] === "m")
					$GLOBALS["TOKEN_SCOPE"] = $tokSession["scope"];
			}
			elseif(!$row["xsrf_id"])
				Insert($row["id"], 1, XSRF, $xsrf = xsrf($tok, $z), "Save xsrf");
			elseif(Xsrf_is_legacy((string)$xsrf, $GLOBALS["GLOBAL_VARS"]["user"]))
				Update_Val($row["xsrf_id"], $xsrf = xsrf($tok, $z));
			if($row["act_id"])
                Exec_sql("UPDATE $z SET val=".microtime(TRUE)." WHERE id=".$row["act_id"], "Update activity time", FALSE);
            else
                Exec_sql("INSERT INTO $z (up, ord, t, val) VALUES (".$row["id"].",0,".ACTIVITY.",".microtime(TRUE).")", "Set activity time", FALSE);
            if($typ === SECRET){
        		setcookie("idb_$z", "", Auth_cookie_opts(time() - 3600));  # Remove the password cookie
        		$data_tok = Exec_sql("SELECT tok.id FROM $z tok WHERE tok.t=".TOKEN." AND tok.up=".$row["id"], "Check if token exists");
        		if(!mysqli_fetch_array($data_tok))
            		Insert($row["id"], 1, TOKEN, $tok, "Save token for secret");
            }
            getGrants($row["r"]);
#print_r($GLOBALS); die($v." ".$attrs." ".count($blocks[$attrs][strtolower($attrs)]));
		}
		elseif((isset($_COOKIE["idb_$z"]) && is_string($_COOKIE["idb_$z"]) && hash_equals(Admin_token($z), $_COOKIE["idb_$z"]))
				|| (is_string($tok) && hash_equals(Admin_token($z), $tok))){
			$GLOBALS["GLOBAL_VARS"]["user"] = $GLOBALS["GLOBAL_VARS"]["role"] = "admin";
			$GLOBALS["GLOBAL_VARS"]["user_id"] = 0;
			$GLOBALS["GLOBAL_VARS"]["role_id"] = ADMINROLE;
			$xsrf = Admin_xsrf($z);
		}
		elseif(($typ === TOKEN) && isset($_COOKIE["idb_$z"]) && is_string($_COOKIE["idb_$z"])
				&& ($_COOKIE["idb_$z"] !== "gtuoeksetn") && (addslashes($_COOKIE["idb_$z"]) === $tok))
			Auth_cookie($z, "", 0);  # кука с истёкшей или неизвестной сессией: скрипт её не снимет (HttpOnly)
		$GLOBALS["tzone"] = isset($_COOKIE["tzone"]) ? (int)$_COOKIE["tzone"] : 0;  # PHP 8: "" + 1 — TypeError
	}
	# ideav/courses#84: в базе из SSO_DBS вошедший в my входит своим пользователем — и вместо гостя тоже
	if((!isset($GLOBALS["GLOBAL_VARS"]["user"]) || ($GLOBALS["GLOBAL_VARS"]["user"] === "guest")) && !isApi()
			&& defined("SSO_DBS") && (Sso_role($z) !== "") && isset($_COOKIE["idb_my"]) && is_string($_COOKIE["idb_my"]))
		Sso_login_my();
	if(!isset($GLOBALS["GLOBAL_VARS"]["user"])){ # Check, if we got a Guest user defined
										  
		$data_set = Exec_sql("SELECT u.id u, tok.val tok, tok.id token, xsrf.id xsrf, xsrf.val xsrf_val, role_def.id r, role_def.val role"
		                        ." FROM $z u LEFT JOIN $z tok ON tok.up=u.id AND tok.t=".TOKEN
								." LEFT JOIN $z xsrf ON xsrf.up=u.id AND xsrf.t=".XSRF
        						." LEFT JOIN ($z r CROSS JOIN $z role_def) ON r.up=u.id AND role_def.id=r.t AND role_def.t=".ROLE
    		                    ." WHERE u.t=".USER." AND u.val='guest'"
		                    , "Get Guest credentials");
		if(($row = mysqli_fetch_array($data_set)) && strtolower((string)$row["role"]) === "guest"){
		    $tok = "gtuoeksetn";
		    $xsrf = Guest_session($row, $tok);
		}
        elseif(isApi()){
	        header("HTTP/1.0 401 Unauthorized");  # #1043: my_die без кода ставил 400 — по 401 ideav-mcp повторяет обмен токена
	        if(!empty($noTok))
			    die("[{\"error\":\"No authorization token provided\"}]");
            my_die(t9n("[RU]Ошибка авторизации $z"."[EN]Authentication failed in $z"), "401 Unauthorized");
        }
		elseif($z === "my" && isset($_GET["login"]) && (substr(mb_strtolower($_GET["login"]), 0, 2) !== "db")){
		    # #1036: login — имя таблицы в SQL ниже; addslashes идентификатор не защищает (UNION → токен владельца чужой базы)
		    if(!Cabinet_login_ok($_GET["login"]))
		        login($z, "", "InvalidToken");
		    if(isset($_COOKIE["idb_".$_GET["login"]]) && is_string($_COOKIE["idb_".$_GET["login"]])){
        		$data_set = Exec_sql("SELECT u.val FROM ".addslashes($_GET["login"])." tok, ".addslashes($_GET["login"])." u"
            						." WHERE u.t=".USER." AND u.val='".addslashes($_GET["login"])."' AND tok.up=u.id AND ".Token_match_sql("tok", $_COOKIE["idb_".$_GET["login"]])." AND tok.t=".TOKEN
            					, "Validate token for cabinet");
            	#die("SELECT u.val FROM $z tok, $z u"." WHERE u.t=".USER." AND tok.up=u.id AND tok.val='".addslashes($_COOKIE[$_GET["login"]])."' AND tok.t=".TOKEN);
        		if($row = mysqli_fetch_array($data_set)){
            		#login($z, "", "login");
            		$data_set = Exec_sql("SELECT u.id FROM $z db, $z u"
                						." WHERE u.t=".USER." AND db.up=u.id AND db.val='".addslashes($row["val"])."' AND db.t=".DATABASE
                					, "Seek cabinet");
            		if($row = mysqli_fetch_array($data_set)){
                		Auth_cookie($z, Session_new($row["id"]), NULL);  # #1043: своя сессия, не общий ключ
                		login($z, "", "reenter");
            		}
        		}
	    	}
		}
		elseif(isset($_COOKIE["idb_my"]) && is_string($_COOKIE["idb_my"])){ // Log in the DB using the cabinet's token
    		$data_set = Exec_sql("SELECT u.val FROM my tok, my u, my db"
        						." WHERE u.t=".USER." AND tok.up=u.id AND ".Token_match_sql("tok", $_COOKIE["idb_my"])." AND tok.t=".TOKEN
        						    ." AND db.val='$z' AND db.up=u.id AND db.t=".DATABASE
        					, "Validate token for cabinet");
    		if($row = mysqli_fetch_array($data_set)){
        		$data_set = Exec_sql("SELECT u.id FROM $z u WHERE u.t=".USER." AND u.val='$z'", "Get the owner in current db");
        		if($row = mysqli_fetch_array($data_set)){
            		Auth_cookie($z, Session_new($row["id"]), NULL);  # #1043: своя сессия, не общий ключ
            		login($z, "", "reenter");
        		}
    		}
		}
		if(!isset($GLOBALS["GLOBAL_VARS"]["user"]) && defined("SSO_DBS") && (Sso_role($z) !== ""))
			Sso_enter();  # ideav/courses#84: вход через кабинет my
		if(!isset($GLOBALS["GLOBAL_VARS"]["user"])){
			login($z, "", "InvalidToken");
			die();
		}
	}
	$GLOBALS["GLOBAL_VARS"]["xsrf"] = isset($xsrf) ? $xsrf : xsrf($_SERVER["REMOTE_ADDR"], "guest");
    $GLOBALS["GLOBAL_VARS"]["token"] = $tok;
	return isset($GLOBALS["GLOBAL_VARS"]["user"]);  # Return TRUE in case the token is OK
}
# ideav/courses#84: вход в базу $z из SSO_DBS по куке кабинета my (зовётся из Validate_Token для страницы без
# входа или гостя). Владелец базы в my входит владельцем (пользователь $z). Прочий вошедший в my получает
# пользователя my<id my> этой базы — при первом входе он заводится с почтой из my и ролью из SSO_DBS, без
# пароля; роль admin не выдаётся. Дальше — сессия и повтор запроса (die). Возврат: FALSE — сессии my нет,
# TRUE — сессия есть, но войти нельзя (нет роли или пользователя владельца).
function Sso_login_my(){
	global $z;
	if(!isset($_COOKIE["idb_my"]) || !is_string($_COOKIE["idb_my"])
			|| !($my = mysqli_fetch_array(Exec_sql("SELECT u.id, email.val email, db.id own FROM my tok, my u LEFT JOIN my email ON email.up=u.id AND email.t=".EMAIL
				." LEFT JOIN my db ON db.up=u.id AND db.t=".DATABASE." AND db.val='$z'"
				." WHERE u.t=".USER." AND tok.up=u.id AND ".Token_match_sql("tok", $_COOKIE["idb_my"])." AND tok.t=".TOKEN." LIMIT 1"
				, "SSO: cabinet user"))))
		return FALSE;
	$login = $my["own"] ? $z : "my".(int)$my["id"];
	$uid = Restore_id("SELECT id FROM $z WHERE t=".USER." AND val='$login' ORDER BY id LIMIT 1", "SSO: find the user");
	if(!$uid){
		if($my["own"])
			return TRUE;
		$role = Restore_id("SELECT id FROM $z WHERE t=".ROLE." AND up!=0 AND val='".addslashes(Sso_role($z))."' ORDER BY id LIMIT 1", "SSO: find the role");
		$col = Restore_id("SELECT req.id FROM $z req JOIN $z ref ON ref.id=req.t AND ref.up=0 AND ref.t=".ROLE." WHERE req.up=".USER." LIMIT 1"
			, "SSO: find the role column");
		if(!$role || !$col || ((int)$role === ADMINROLE) || (mb_strtolower(Sso_role($z)) === "admin"))
			return TRUE;
		$uid = Insert(1, 1, USER, $login, "SSO: new user");
		if((string)$my["email"] !== "")
			Insert($uid, 1, EMAIL, $my["email"], "SSO: email");
		Insert($uid, 1, $role, $col, "SSO: role");
	}
	if(isset($_COOKIE["sso_back"]))
		setcookie("sso_back", "", Auth_cookie_opts(time() - 3600, FALSE));
	Auth_cookie($z, Session_new($uid), NULL);
	login($z, "", "reenter");
}
# ideav/courses#84: страница базы из SSO_DBS без входа и без гостя. Вошедший в my входит (Sso_login_my);
# без входа в my — на вход в кабинет с возвратом сюда (кука sso_back, Sso_back_redirect); ?aff=<id агента>
# запоминается в куке _aff, регистрация в my пишет её новому пользователю. Возврат — обычный вход в базу.
function Sso_enter(){
	global $z;
	if(Sso_login_my())
		return;
	if(isset($_GET["aff"]) && is_string($_GET["aff"]) && preg_match('/^[1-9][0-9]{0,9}$/', $_GET["aff"]) && !isset($_COOKIE["_aff"]))
		setcookie("_aff", $_GET["aff"], Auth_cookie_opts(time() + 180 * 86400, FALSE));
	setcookie("sso_back", $z, Auth_cookie_opts(time() + 86400, FALSE));
	header("Location: /start.html?".http_build_query(array("db" => "my", "r" => "InvalidToken", "uri" => $_SERVER["REQUEST_URI"])));
	die();
}
# ideav/python2node#1288: вход вошедшего в my в базу на новом ядре (python2node) без второго пароля.
# Константа в include/connection.php: define("CORE_SSO_DBS", array("<база>" => "https://<хост ядра>")); нет константы —
# маршрут /my/coresso отвечает отказом. Ключ подписи тот же, что у core_token ИИ-агента (#5131): CORE_JWT_PRIVATE_KEY.
# Токен — RS256-JWT {iss, aud = база, sub = id в my, email, jti, iat, exp}; живёт CORE_JWT_TTL, но не дольше 300 с.
# Ядро принимает его ОДИН раз (jti) POST-формой на /api/v1/<база>/login/crm и ставит свою cookie сессии.
# Токен уходит только в теле POST: в адресе он попал бы в журналы и Referer.
function Core_sso_back($raw){
	if(!is_string($raw) || $raw === "" || strlen($raw) > 1024 || $raw[0] !== "/" || (strpos($raw, "//") === 0)
			|| (strpos($raw, "\\") !== FALSE) || preg_match('/[\x00-\x1f\x7f]/', $raw))
		return "/";
	return $raw;
}
function Core_sso_url($base){
	return (is_string($base) && preg_match('#^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$#i', $base)) ? $base : "";
}
function Core_sso_token($db, $email, $sub, $now = NULL){
	$key = aiConfigValue(array("CORE_JWT_PRIVATE_KEY"));
	if($key === "" || $email === "" || !($key = openssl_pkey_get_private(str_replace("\\n", "\n", $key))))
		return "";
	$ttl = (int)aiConfigValue(array("CORE_JWT_TTL"));
	if($ttl <= 0 || $ttl > 300)
		$ttl = 300;
	$iss = aiConfigValue(array("CORE_JWT_ISS"));
	$now = $now === NULL ? time() : (int)$now;
	$b64 = function($s){ return rtrim(strtr(base64_encode($s), "+/", "-_"), "="); };
	$jwt = $b64(json_encode(array("alg" => "RS256", "typ" => "JWT")))
		.".".$b64(json_encode(array("iss" => $iss !== "" ? $iss : "crm", "aud" => $db, "sub" => (string)$sub, "email" => $email,
			"jti" => bin2hex(random_bytes(16)), "iat" => $now, "exp" => $now + $ttl), JSON_UNESCAPED_UNICODE));
	return openssl_sign($jwt, $signature, $key, OPENSSL_ALGO_SHA256) ? $jwt.".".$b64($signature) : "";
}
# Страница с автоотправляемой формой: браузер сам делает POST на ядро. Форма — не ссылка: токена нет в URL.
function Core_sso_page($base, $db, $token, $back){
	$h = function($s){ return htmlspecialchars((string)$s, ENT_QUOTES, "UTF-8"); };
	return "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><meta name=\"referrer\" content=\"no-referrer\"><title>...</title></head><body>"
		."<form method=\"post\" action=\"".$h($base."/api/v1/".$db."/login/crm")."\">"
		."<input type=\"hidden\" name=\"token\" value=\"".$h($token)."\"><input type=\"hidden\" name=\"redirect\" value=\"".$h($back)."\">"
		."<noscript><button type=\"submit\">Continue</button></noscript></form>"
		."<script>document.forms[0].submit();</script></body></html>";
}
# GET /my/coresso?db=<база>&back=<путь на ядре>. Нет сессии my — на вход в кабинет с возвратом сюда.
function Core_sso_enter(){
	$map = defined("CORE_SSO_DBS") && is_array(CORE_SSO_DBS) ? CORE_SSO_DBS : array();
	$db = isset($_GET["db"]) && is_string($_GET["db"]) ? $_GET["db"] : "";
	$base = (preg_match(DB_MASK, $db) && ($db !== "my") && isset($map[$db])) ? Core_sso_url($map[$db]) : "";
	if($base === "")
		my_die("Sign-in to this database is not configured");
	if(!isset($_COOKIE["idb_my"]) || !is_string($_COOKIE["idb_my"])
			|| !($my = mysqli_fetch_array(Exec_sql("SELECT u.id, email.val email FROM my tok, my u LEFT JOIN my email ON email.up=u.id AND email.t=".EMAIL
				." WHERE u.t=".USER." AND tok.up=u.id AND ".Token_match_sql("tok", $_COOKIE["idb_my"])." AND tok.t=".TOKEN." LIMIT 1"
				, "Core SSO: cabinet user")))){
		header("Location: /start.html?".http_build_query(array("db" => "my", "r" => "InvalidToken", "uri" => $_SERVER["REQUEST_URI"])));
		die();
	}
	$token = Core_sso_token($db, trim((string)$my["email"]), (int)$my["id"]);
	if($token === "")
		my_die("The cabinet account has no email or core sign-in is not configured");
	header("Content-Type: text/html; charset=utf-8");
	header("Cache-Control: no-store");
	header("Referrer-Policy: no-referrer");
	print(Core_sso_page($base, $db, $token, Core_sso_back(isset($_GET["back"]) ? $_GET["back"] : "/")));
	die();
}
# Вход гостем (#5221, #5231): посетитель без токена работает пользователем guest, если тот
# заведён и его роль — guest. Токен гостя общий для всех посетителей, поэтому вход — в этом же запросе:
# и страница, и JSON API отвечают гостю сразу, без перенаправления на себя. Запись токена
# приводится к общему значению, xsrf — к производному от него. Возвращает xsrf сессии.
function Guest_session($row, $tok){
	global $z;
	if(!$row["token"])
		Insert($row["u"], 1, TOKEN, $tok, "Save guest token");
	elseif($row["tok"] !== $tok)
		Update_Val($row["token"], $tok);
	$xsrf = xsrf($tok, "guest");
	if(!$row["xsrf"])
		Insert($row["u"], 1, XSRF, $xsrf, "Save guest xsrf");
	elseif($row["xsrf_val"] !== $xsrf)
		Update_Val($row["xsrf"], $xsrf);
	setcookie("idb_$z", $tok, Auth_cookie_opts(time() + COOKIES_EXPIRE)); # 30 days
	$GLOBALS["GLOBAL_VARS"]["user"] = "guest";
	$GLOBALS["GLOBAL_VARS"]["role"] = strtolower($row["role"]);
	$GLOBALS["GLOBAL_VARS"]["role_id"] = $row["r"];
	$GLOBALS["GLOBAL_VARS"]["user_id"] = $row["u"];
	getGrants($row["r"]);
	return $xsrf;
}
function getGrants($r){
    global $z, $blocks;
	$data_set = Exec_sql("SELECT gr.val obj, COALESCE(def.val, '') lev, mask.val mask, exp.val exp, del.val del FROM $z gr"
                        ."	LEFT JOIN ($z lev CROSS JOIN $z def) ON lev.up=gr.id AND def.id=lev.t AND def.t=".LEVEL
                        ."	LEFT JOIN $z mask ON mask.up=gr.id AND mask.t=".MASK
                        ."	LEFT JOIN $z exp ON exp.up=gr.id AND exp.t=".EXPORT
                        ."	LEFT JOIN $z del ON del.up=gr.id AND del.t=".DELETE
						." WHERE gr.up=$r AND gr.t=".ROLE_OBJECT, "Get grants");
	while($row = mysqli_fetch_array($data_set)){
		if(preg_match("/(\[.+\])/", $row["mask"] ?? "", $builtins)){	# An expression given
			$v = BuiltIn($builtins[1]);
			if($v == $builtins[1]){	# No Built in for this
				$attrs = substr($v, 1, strlen($v) - 2);
				# python2node#1449: запрос маски — служебный: его ответ не уходит клиентом вместо запрошенного
				# отчёта (report/), а скомпилированный запрос не подменяет собой отчёт, который откроют дальше
				$savedReps = isset($GLOBALS["STORED_REPS"]) ? $GLOBALS["STORED_REPS"] : NULL;
				$GLOBALS["MASK_REPORT"] = TRUE;
				Get_block_data($attrs);
				unset($GLOBALS["MASK_REPORT"]);
				if($savedReps === NULL)
					unset($GLOBALS["STORED_REPS"]);
				else
					$GLOBALS["STORED_REPS"] = $savedReps;
				if(isset($blocks[$attrs][mb_strtolower($attrs)])){
					if(count($blocks[$attrs][mb_strtolower($attrs)]))
						$v = array_shift($blocks[$attrs][mb_strtolower($attrs)]);
				}
				elseif(isset($blocks[$attrs])){
				    $v = array_shift($blocks[$attrs]);
				    $v = array_shift($v);
				}
			}
			$v = preg_replace("/(\[.+\])/", $v, $row["mask"]);
		}
		else
			$v = "".$row["mask"] ?? "";
		if(strlen($row["lev"] ?? ""))
    		$GLOBALS["GRANTS"][$row["obj"]] = $row["lev"];
		if(strlen($v))
			$GLOBALS["GRANTS"]["mask"][$row["obj"]][$v] = $row["lev"];
		if(strlen($row["exp"] ?? ""))
			$GLOBALS["GRANTS"]["EXPORT"][$row["obj"]] = "1";
		if(strlen($row["del"] ?? ""))
			$GLOBALS["GRANTS"]["DELETE"][$row["obj"]] = "1";
	}
	if(isset($GLOBALS["TRACE"]) && isset($GLOBALS["GRANTS"]))
		trace(print_r($GLOBALS["GRANTS"], TRUE));
}
function Get_Align($typ){
	switch($GLOBALS["REV_BT"][$typ]){
		case "PWD":
		case "DATE":
		case "BOOLEAN":
			return "CENTER";
		case "NUMBER":
		case "SIGNED":
			return "RIGHT";
	}
	return "LEFT";
}
# issue #5442: BOOLEAN различает три состояния — "1" (да), "-1" (нет, хранится явно),
# строки нет (не задано). Запись: да — "1", "true", "X", любое иное непустое; нет — "-1", "0",
# "false"; пусто (и пробел) — "" => строка реквизита удаляется.
function Boolean_Store_Val($val){
	if(is_bool($val))
		return $val ? "1" : "-1";
	$b = strtolower(trim((string)$val));
	if($b === "")
		return "";
	if(($b === "-1") || ($b === "0") || ($b === "false"))
		return "-1";
	return "1";
}
# Хранимое значение BOOLEAN для показа: API — "1" / "-1"; интерфейс — "X" / "" (нет = пусто).
function Boolean_View_Val($val, $api){
	$b = Boolean_Store_Val($val);
	if($api)
		return $b;
	return $b === "1" ? "X" : "";
}
# Значение фильтра по BOOLEAN: «не пусто» (%) = да; да / нет любой записью — хранимые "1" / "-1".
# Прочее (IN(...), [подстановки], диапазоны) — как есть.
function Boolean_Filter_Val($value){
	$b = strtolower(trim((string)$value));
	if($b === "%")
		return "1";
	if(in_array($b, array("1", "true", "x", "-1", "0", "false"), TRUE))
		return Boolean_Store_Val($b);
	return $value;
}
# Значение BOOLEAN для JSON: "1" / "-1"; пусто (строки нет) — null.
function Boolean_Api_Val($val){
	$b = Boolean_Store_Val($val);
	return $b === "" ? NULL : $b;
}
function Format_Val($typ, $val){
	global $z;
	if($val != "NULL"){
		if(!isset($GLOBALS["REV_BT"][$typ]))
			if($typ != 0)
				if($row = mysqli_fetch_array(Exec_sql("SELECT t FROM $z WHERE id=$typ", "Get Typ for Format")))
				    if(isset($GLOBALS["REV_BT"][$row["t"]]))
    					$GLOBALS["REV_BT"][$typ] = $GLOBALS["REV_BT"][$row["t"]];
        if(isset($GLOBALS["REV_BT"][$typ]))
            switch($GLOBALS["REV_BT"][$typ]){
    			case "DATE":
    				if(($val != "") && (substr($val, 0, 1) != "[") && (substr($val, 0, 10) != "_request_."))
    				{
    				    $val = trim($val);
    				    if(preg_match("/^([0-9]{4})[-\/\.]?([0-9]{2})[-\/\.]?([0-9]{2})/", $val, $date))
        					$val = $date[1].$date[2].$date[3]; // ISO YYYY[/-.]MM[/-.]DD
    				    else
    				    {
        					$v = explode("/", str_replace(".", "/", str_replace(",", "/", str_replace(" ", "/", $val))));
        					$dy = (isset($v[2])) ? (int)((strlen($v[2])==4) ? $v[2] : 2000+(int)$v[2]) : date("Y");
        					$dm = isset($v[1]) ? (int)$v[1] : date("m");
        					$dd = (int)$v[0];
        					if(!checkdate($dm, $dd, $dy))
        						$GLOBALS["warning"] = (isset($GLOBALS["warning"]) ? $GLOBALS["warning"] : "") . t9n("[RU]Неверная дата[EN]Wrong date")." $val!<br>";
        					$val = $dy.substr("0". $dm, -2).substr("0".$dd, -2);
    				    }
    				}
    				break;
    			case "NUMBER":
    				$v = (int)str_replace(",", ".", str_replace(" ", "", $val));
    				if($v != 0)
    					$val = $v;
    				break;
    			case "BOOLEAN":	# issue #5442: "1" = да, "-1" = нет (хранится), пусто = не задано (строка удаляется)
    				$val = Boolean_Store_Val($val);
    				break;
    			case "SIGNED":
    				$v = (double)str_replace(",", ".", str_replace(array(" ", chr(0xC2).chr(0xA0)), "", $val));
    				if($v != 0)
    					$val = $v;
    				break;
    			case "DATETIME":
    				if(($val != "") && (substr($val, 0, 1) != "[")){
    				    $val = trim($val);
    				    if(preg_match("/^\d{4}[\.\/\-\,]\d{2}[\.\/\-\,]\d{2}/", $val))
        				    $val = preg_replace("/^(\d{4})(.)(\d{2})(.)(\d{2})/", "$5.$3.$1", $val);
    					if(is_numeric($val) && ($val > 10000)) 	# Timestamp is OK
    						$val = $val - $GLOBALS["tzone"];
    					elseif(strtotime($val) < 10000)	# An inadequate Timestamp & non-valid string time
    						$val = strtotime(Format_Val($GLOBALS["BT"]["DATE"], $val)) - $GLOBALS["tzone"];	# Try to apply DATE validation
    					else
    						$val = strtotime($val) - $GLOBALS["tzone"];
    				}
    				break;
    		}
	}
	return $val;
}
function Format_Val_View($typ, $val, $id=0)
{
    if($val === "")
        return $val;
    #trace("format val $val ($typ) of ".$GLOBALS["REV_BT"][$typ]);
	global $z;
	if($val != "NULL" && isset($GLOBALS["REV_BT"][$typ]))
		switch($GLOBALS["REV_BT"][$typ])
		{
			case "DATE":
				if($val != "")
				{
					if(strlen($val) > 8)	# This might be DATETIME
						$val = date("d.m.Y", (int)$val + $GLOBALS["tzone"]);	# Microtime; PHP 8: текст в поле-дате — TypeError
					else
						$val = substr($val, 6, 2).".".substr($val, 4, 2).".".substr($val, 0, 4);
				}
				break;
			case "DATETIME":
				if(!isApi())
					$val = date("d.m.Y H:i:s", (int)$val + $GLOBALS["tzone"]);	# Microtime
				break;
			case "BOOLEAN":	# issue #5442: API отдаёт 1 / -1, интерфейс — X / пусто
				$val = Boolean_View_Val($val, isApi());
				break;
			case "NUMBER":
				if((float)$val != 0)  # PHP 8: "З-1" != 0 — true, и значение показывалось как «0»
					$val = number_format(floatval($val), 0, "", "");
				break;
			case "FILE":
			    if(strpos($val,":")){
    			    $id = substr($val, 0, strpos($val,":"));
                    $val = "<a target=\"_blank\" href=\"/".GetSubdir($id)."/".GetFilename($id).".".substr(strrchr($val,'.'),1)."\">".substr($val,strpos($val,":")+1)."</a>";
			    }
			    else
                    $val = "<a target=\"_blank\" href=\"/".GetSubdir($id)."/".GetFilename($id).".".substr(strrchr($val,'.'),1)."\">$val</a>";
				break;
			case "SIGNED":
				if($val == "")
					break;
				$v = explode(".",trim($val));
				$val = trim(number_format(floatval($v[0]), 0, ".", "") . "." . substr((isset($v[1])?$v[1]:"")."00", 0, max(2,strlen((isset($v[1])?$v[1]:0)))));
				break;
			case "PATH":
			    $id = substr($val,0,strpos($val,":"));
				$val = "/".GetSubdir($id)."/".GetFilename($id).".".substr(strrchr($val,'.'),1);
				break;
			case "GRANT":
				if($val == 0) 
					return (isset($_REQUEST["JSON_OBJ"]) ? "$val:" : "").TYPE_EDITOR;
				if($val == 1)
					return (isset($_REQUEST["JSON_OBJ"]) ? "$val:" : "").ALL_OBJECTS;
				if($val == 10)
					return (isset($_REQUEST["JSON_OBJ"]) ? "$val:" : "").FILES;
	# Attention: no break here!		
			case "REPORT_COLUMN":
				if($val == "0") # A synthetic field
					$GLOBALS["REP_COLS"][$val] = CUSTOM_REP_COL;
				elseif($val == 0) # Symbolic non-standard (grants for ROOT, EDIT_TYPES, etc)
					$GLOBALS["REP_COLS"][$val] = $val;
				elseif(!isset($GLOBALS["REP_COLS"][$val]))
				{
					$sql = "SELECT a.id, a.val, reqs.id req_id, refs.val req_val, reqs.val attr, ref_vals.val ref_val
							FROM $z a LEFT JOIN ($z reqs CROSS JOIN $z refs) ON refs.id=reqs.t AND reqs.up=a.id AND reqs.t!=reqs.up
								LEFT JOIN $z ref_vals ON ref_vals.id=refs.t AND ref_vals.id!=ref_vals.t
							WHERE a.id=COALESCE((SELECT up FROM $z WHERE id=$val AND up!=0), $val)";
					$data_set = Exec_sql($sql, "Get Report Columns for View");
					while($row = mysqli_fetch_array($data_set))
					{
						if(!isset($GLOBALS["REP_COLS"][$row["id"]]))
							$GLOBALS["REP_COLS"][$row["id"]] = $row["val"];
						if(!isset($GLOBALS["REP_COLS"][$row["req_id"]]))
							if(strlen($row["ref_val"]))
							{
								$alias = FetchAlias($row["attr"], $row["ref_val"]);
								if($alias == $row["ref_val"])
									$GLOBALS["REP_COLS"][$row["req_id"]] = $row["val"]." -> ".$row["ref_val"];
								else
									$GLOBALS["REP_COLS"][$row["req_id"]] = $row["val"]." -> $alias (".$row["ref_val"].")";
							}
							else
								$GLOBALS["REP_COLS"][$row["req_id"]] = $row["val"]." -> ".$row["req_val"];
					}
				}
				$val = (isset($_REQUEST["JSON_OBJ"]) ? "$val:" : "") . $GLOBALS["REP_COLS"][$val];
				break;
			case "PWD":
				$val = strlen($val) ? PASSWORDSTARS : "";
				break;
		}
	return $val;
}

function Get_file($file, $fatal=TRUE) # $fatal - Die if not found
{
	global $z;
	if(!isset($file))
		die ("Set file name!");
	if((strpos($file, "..") !== FALSE) || (strpos($file, "\0") !== FALSE))  # No way out of the templates folders
		return $fatal ? die("File [".htmlspecialchars($file)."] does not exist!") : "";

	if(is_file($_SERVER['DOCUMENT_ROOT']."/templates/custom/$z/$file"))  # Search DB folder
		$file = $_SERVER['DOCUMENT_ROOT']."/templates/custom/$z/$file";
	elseif(is_file($_SERVER['DOCUMENT_ROOT']."/templates/$file"))  # Search common folder
		$file = $_SERVER['DOCUMENT_ROOT']."/templates/$file";
	elseif($fatal)
		die ("File [$file] does not exist!");
	else
		return "";

	if(!($fh = fopen($file, "r")))
		die(t9n("[RU]Не удается открыть файл:[$file][EN]Cannot open file: [$file]"));

	$file_text = fread($fh, filesize($file));
	fclose($fh);
	return substr($file, -5) === ".html" ? Asset_versions($file_text) : $file_text;
}
# Подключения общих /js/*.js и /css/*.css без версии получают ?v=<время изменения файла>. Статику
# сервер отдаёт с Cache-Control immutable на год: без смены адреса браузер не видит правку ядра
# (python2node#1043 — старый main-app.js не мог выйти из HttpOnly-сессии). Версия, заданная в шаблоне, главнее.
function Asset_versions($html){
	return preg_replace_callback('#((?:src|href)=["\'])/(js|css)/([A-Za-z0-9_./-]+\.(?:js|css))(["\'])#', function($m){
		$f = $_SERVER["DOCUMENT_ROOT"]."/".$m[2]."/".$m[3];
		if((strpos($m[3], "..") !== FALSE) || !is_file($f))
			return $m[0];
		return $m[1]."/".$m[2]."/".$m[3]."?v=".filemtime($f).$m[4];
	}, $html);
}
function Delete($id, $root=TRUE)  # Delete Obj and its children recursively
{
	global $z;
	if($root && isset($GLOBALS["IMPORT_WRITES"]))	# issue #5673: импорт DATA считает записи строки
		$GLOBALS["IMPORT_WRITES"]++;
	if($root && !empty($GLOBALS["IMPORT_DRY"]))	# issue #5673: пробный прогон импорта — не писать
		return;
	$children = exec_sql("SELECT id FROM $z WHERE up=$id", "Get children");
	if($child=mysqli_fetch_array($children))
	{
		do
		{
			Delete($child["id"], FALSE);  # FALSE mean don't drop the object itself, just kill Reqs
		} while($child=mysqli_fetch_array($children));
		Exec_sql("DELETE FROM $z WHERE up=$id", "Delete reqs");
	}
	if($root) # Delete the object in case it's the initially requested one
		Exec_sql("DELETE FROM $z WHERE id=$id", "Delete obj");
}
# BatchDelete removes the whole child tree, so reference checks must cover it too.
function DeleteTreeFetchRows($sql, $err_msg)
{
	$rows = array();
	$data_set = Exec_sql($sql, $err_msg);
	while($row = mysqli_fetch_array($data_set))
		$rows[] = $row;
	return $rows;
}
# #3329: children that are records of a subordinate table (array members) of $id.
# References only ever point at such records, never at plain requisites, so the
# delete-tree ref check walks them alone instead of every child row.
function DeleteTreeChildrenSql($id)
{
	global $z;
	$id = (int)$id;
	return "SELECT child.id FROM $z child"
		." JOIN $z par ON par.id=child.up"
		." JOIN $z arr ON arr.up=par.t AND arr.t=child.t AND arr.t!=arr.up"
		." WHERE child.up=$id";
}
function DeleteTreeHasRefs($id, $fetchRows=FALSE)
{
	global $z;
	$id = (int)$id;
	if($id <= 0)
		return FALSE;
	if($fetchRows === FALSE)
		$fetchRows = "DeleteTreeFetchRows";
	$refs = call_user_func($fetchRows, "SELECT id FROM $z WHERE t=$id LIMIT 1", "Check refs in delete tree");
	if(count($refs))
		return TRUE;
	# #3329: only descend into subordinate-table records (array members). Plain requisites
	# never carry incoming references, so checking them is wasted work. A child is a
	# subordinate record when its type is an array defined on the parent's type
	# (arr.up=par.t AND arr.t=child.t AND arr.t!=arr.up) — the same test Check_Grant uses.
	$children = call_user_func($fetchRows, DeleteTreeChildrenSql($id), "Get subordinate-table records for delete tree ref check");
	foreach($children as $child)
		if(DeleteTreeHasRefs($child["id"], $fetchRows))
			return TRUE;
	return FALSE;
}
function DeleteTreeRefsCount($id, $fetchRows=FALSE)
{
	global $z;
	$id = (int)$id;
	if($id <= 0)
		return 0;
	if($fetchRows === FALSE)
		$fetchRows = "DeleteTreeFetchRows";
	$refs = call_user_func($fetchRows, "SELECT COUNT(id) cnt FROM $z WHERE t=$id", "Count refs in delete tree");
	$count = count($refs) ? (int)$refs[0]["cnt"] : 0;
	# #3329: only subordinate-table records (array members) can be referenced — see DeleteTreeHasRefs.
	$children = call_user_func($fetchRows, DeleteTreeChildrenSql($id), "Get subordinate-table records for delete tree refs count");
	foreach($children as $child)
		$count += DeleteTreeRefsCount($child["id"], $fetchRows);
	return $count;
}
function BatchDelete($id, $root=TRUE)  # Delete Obj and its children recursively
{
	global $z;
	if($id === "")
	{
    	if(isset($GLOBALS["BatchUps"]))
    	{
    		Exec_sql("DELETE FROM $z WHERE up IN(".$GLOBALS["BatchUps"].")", "Flush ups");
            unset($GLOBALS["BatchUps"]);
    	}
    	if(isset($GLOBALS["BatchIDs"]))
    	{
    		Exec_sql("DELETE FROM $z WHERE id IN(".$GLOBALS["BatchIDs"].")", "Flush objs");
            unset($GLOBALS["BatchIDs"]);
    	}
        return;
	}
    trace(" get children for $id");
	$children = exec_sql("SELECT del.id, MIN(child.up) child FROM $z del LEFT JOIN $z child ON child.up=del.id WHERE del.up=$id GROUP BY del.id", "Get children for batch");
	if($child=mysqli_fetch_array($children))
	{
        trace(" $id has ".mysqli_num_rows($children)." children");
		do
		{
		    if($child["child"] > 0)
		    {
        		BatchDelete($child["id"], false);
            	$GLOBALS["BatchUps"] = isset($GLOBALS["BatchUps"]) ? $GLOBALS["BatchUps"].",".$child["id"] : $child["id"];
                // Flush the SQL in case the batch is big enough
            	if(strlen($GLOBALS["BatchUps"]) > 10000)
                    BatchDelete("");
		    }
		} while($child=mysqli_fetch_array($children));
    	$GLOBALS["BatchUps"] = isset($GLOBALS["BatchUps"]) ? $GLOBALS["BatchUps"].",$id" : $id;
    	if(strlen($GLOBALS["BatchUps"]) > 10000)
            BatchDelete("");
	}
    // Add the id to the batch for all its children are already on the list
	if($root) # Delete the object in case it's the initially requested one
	{
    	$GLOBALS["BatchIDs"] = isset($GLOBALS["BatchIDs"]) ? $GLOBALS["BatchIDs"].",$id" : $id;
    	if(strlen($GLOBALS["BatchIDs"]) > 10000)
            BatchDelete("");
    }
}
# Replace the built-in Definitions with exact values
# Built-ins look like [VALUE]
function BuiltIn($par)
{
	switch($par)
	{
		case "[TODAY]":  # The current date
			return date("d.m.Y", time() + $GLOBALS["tzone"]);
		case "[NOW]":  # The current datetime
			return date("d.m.Y H:i:s", time() + $GLOBALS["tzone"]);
		case "[YESTERDAY]":  # Yesterday
			return date("d.m.Y", time() - 86400 + $GLOBALS["tzone"]);
		case "[TOMORROW]":  # Tomorrow
			return date("d.m.Y", time() + 86400 + $GLOBALS["tzone"]);
		case "[MONTH_AGO]":		# Month ago
			return date("d.m.Y", strtotime("-1 months") + $GLOBALS["tzone"]);
		case "[WEEK_AGO]":		# Month ago
			return date("d.m.Y", strtotime("-1 week") + $GLOBALS["tzone"]);
		case "[MONTH_PLUS]":	# Month forward
			return date("d.m.Y", strtotime("1 months") + $GLOBALS["tzone"]);
		case "[USER]":  # Current user
			return $GLOBALS["GLOBAL_VARS"]["user"];
		case "[USER_ID]":  # Current user ID
			return $GLOBALS["GLOBAL_VARS"]["user_id"];
		case "[ROLE]":  # Current user
			return $GLOBALS["GLOBAL_VARS"]["role"];
		case "[ROLE_ID]":  # Current user
			return $GLOBALS["GLOBAL_VARS"]["role_id"];
		case "[TSHIFT]":  # User's time zone shift
			return $GLOBALS["tzone"];
		case "[REMOTE_ADDR]":  # User's IP-address
			return $_SERVER["REMOTE_ADDR"];
		case "[REMOTE_HOST]":
			return $_SERVER["REMOTE_HOST"];
		case "[HTTP_USER_AGENT]":  # User's IP-address
			return $_SERVER["HTTP_USER_AGENT"];
		case "[HTTP_REFERER]":  # User's IP-address
			return isset($_SERVER["HTTP_REFERER"]) ? $_SERVER["HTTP_REFERER"] : "";
		case "[HTTP_HOST]":  # This host's name
			return $_SERVER["HTTP_HOST"];
		case "[REQUEST_URI]":  # This host's name
			return $_SERVER["REQUEST_URI"];
	}
	return $par;  # No matches found - return as is
}
function constructHeader($id, $parent=0){
	global $z;
	if(!isset($GLOBALS["local_struct"][$id])){
		$GLOBALS["parents"][$id] = $parent;
		$data_set = Exec_sql("SELECT CASE WHEN length(obj.val)=0 THEN obj.id ELSE obj.t END t, CASE WHEN length(obj.val)=0 THEN obj.t ELSE obj.val END val
		                            , req.id, req.t req_t, refr.val req, refr.t ref_t, req.val attr, base.t base_t, arr.id arr, linx.i, obj.ord uniq
								FROM $z obj LEFT JOIN ($z req CROSS JOIN $z refr CROSS JOIN $z base) ON req.up=obj.id AND refr.id=req.t AND base.id=refr.t
									LEFT JOIN $z arr ON arr.up=req.t AND arr.t!=0 AND arr.ord=1
									CROSS JOIN (SELECT count(1) i FROM $z WHERE up=0 AND t=$id) linx
								WHERE obj.id=$id ORDER BY req.ord", "Get Obj structure");
		while($row = mysqli_fetch_array($data_set)){
			if(!isset($GLOBALS["local_struct"][$id])){
				$GLOBALS["local_struct"][$id][0] = "$id:".MaskDelimiters($row["val"]).(isset($GLOBALS["REV_BT"][$row["t"]])?":".$GLOBALS["REV_BT"][$row["t"]]:"")
				                            .($row["uniq"]=="1"?":unique":"");
	            $GLOBALS["base"][$id] = $row["t"];
	            $GLOBALS["uniq"][$id] = $row["uniq"];
				if($row["i"])	# We might have refs to this object, so we need to export its ID
					$GLOBALS["linx"][$id] = "";
			}
			if($row["req_t"]){	# Do we have Reqs?
				if($row["req_t"] == $id) // Check if this is a property of the current object, and not a reference to it from the parent
					continue;
				if($row["ref_t"] != $row["base_t"]){ // This is a reference Req
				    trace("add link: ".$row["id"]." -> ".$row["req_t"]);
					$GLOBALS["local_struct"][$id][$row["id"]] = "ref:".$row["id"].":".$row["req_t"].($row["attr"]?":".MaskDelimiters($row["attr"]):"");
					if(!isset($GLOBALS["local_struct"][$row["req_t"]])) # Export ref object
						constructHeader($row["req_t"], $id);
					if(!isset($GLOBALS["local_struct"][$row["ref_t"]]))
						constructHeader($row["ref_t"], $id);
		            $GLOBALS["refs"][$row["id"]] = $row["ref_t"];
					if(FieldAttrsHasMulti($row["attr"]))
						$GLOBALS["MULTI"][$row["id"]] = $row["ref_t"];
				}
				elseif($row["arr"]){
					$GLOBALS["local_struct"][$id][$row["id"]] = "arr:".$row["req_t"].($row["attr"]?":".MaskDelimiters($row["attr"]):"");
					if(!isset($GLOBALS["local_struct"][$row["req_t"]])){
						constructHeader($row["req_t"], $id);
						$GLOBALS["arrays"][$row["req_t"]] = "";
					}
				}
				else{
					$GLOBALS["local_struct"][$id][$row["id"]] = MaskDelimiters($row["req"]).":".$GLOBALS["REV_BT"][$row["ref_t"]].($row["attr"]?":".MaskDelimiters($row["attr"]):"");
					if($GLOBALS["REV_BT"][$row["ref_t"]] == "PWD")	# Do not export PWD hashes
						$GLOBALS["pwds"][$row["id"]] = "";
		            $GLOBALS["base"][$row["id"]] = $row["base_t"];
				}
			}
		}
	}
}
function exportHeader(){
    $head_str = "";
	if(is_array($GLOBALS["local_struct"]))
		foreach($GLOBALS["local_struct"] as $value)
			$head_str .= implode(";", $value).";\r\n";
	return $head_str;
}
function exportTerms($id){
	global $z;
    trace("REP_COLS here with $id");
	$data_set = Exec_sql("SELECT obj.t type, obj.up, type.t base FROM $z obj, $z type WHERE obj.id=$id AND type.id=obj.t", "Get term");
	$GLOBALS["termDefs"][$id] = 1;
	if($row = mysqli_fetch_array($data_set))
        if($row["up"] === "0")
            trace($id." obj: ".constructHeader($id));
        else{
            trace($row["up"]." base: ".constructHeader($row["up"]));
            foreach($GLOBALS["local_struct"][$row["up"]] as $key => $value)
                if($id == $key){
                    $GLOBALS["local_struct"][$id][0] = "subst:$id:".$row["up"].":$value";
                    trace("  ".$row["up"]."- id:$id key:$key val:$value");
                }
        }
}
$exported = Array();
function Export_reqs($id, $obj, $val, $ref=""){
	global $z, $exported;
	if(isset($exported[$obj]))
	    return "";
	$exported[$obj] = "";
	$str = $children = $refs = "";
	if(!isset($GLOBALS["data"][$obj])){
		$reqs = array();
		$data_set = Exec_sql("SELECT DISTINCT obj.id, obj.t, obj.val, obj.ord, req.t req_t, req.val req_val, req.up rup, par.up ref
								FROM $z obj LEFT JOIN $z req ON req.id=obj.t LEFT JOIN $z par ON par.id=req.up
								WHERE obj.up=$obj ORDER BY obj.ord"
							, "Get Obj data $id");
		while($row = mysqli_fetch_array($data_set)){
			if(($row["t"] == REP_COLS) && ($row["val"] !== "0") && !isset($GLOBALS["local_struct"][$row["val"]]) && !isset($GLOBALS["termDefs"][$row["val"]]))
			    exportTerms($row["val"]);
			if(($row["rup"] != $id) && ($row["rup"] != 0)){
				$reqs[$row["val"]] = (isset($reqs[$row["val"]])?$reqs[$row["val"]].",":"").$row["t"];
				# Submit the Ref value in case it's a referenced object
				$refs .= Export_reqs($row["req_t"], $row["t"], MaskDelimiters($row["req_val"]), $row["ref"]==1?$row["val"].":":0);
			}
			elseif(isset($GLOBALS["arrays"][$row["t"]]))
				$children .= Export_reqs($row["t"], $row["id"], $row["val"]);
			elseif(!isset($GLOBALS["pwds"][$row["t"]]))
				$reqs[$row["t"]] = MaskDelimiters($row["val"]);
		}
		foreach($GLOBALS["local_struct"][$id] as $key => $value)
			if($key == 0)
				$str = MaskDelimiters($val).";";
			else
				$str .= isset($reqs[$key]) ? $reqs[$key].";" : ";";
		if(isset($GLOBALS["arrays"][$id]) || !isset($GLOBALS["linx"][$id])	# Array or Link values
				|| (($GLOBALS["id"] == $id) && ($_REQUEST["F_U"] > 1)))
			$str = "$id::$str\r\n";
		else	# Save the ID for we could have links to it later
		{
			$str ="$ref$id:$obj:$str\r\n";
			$GLOBALS["data"][$obj] = ""; # $str;
		}
	}
#my_die($id);
	return $refs.$str.$children; // Refs declarations go first, before the object using them
}
/**
 * issue #4968: запись таблицы для JSON-архива — то же, что даёт Export_reqs, но объектом.
 *
 * Отличия от BKI по существу формата:
 *  - значения НЕ экранируются: границы задаёт JSON, `;`, `:`, `,` и перевод строки едут как есть;
 *  - ссылки выгружаются ИМЕНАМИ целевых записей (мульти — массивом), а не их id, поэтому
 *    архив переносится в другую базу без объявления id и без «курицы-яйца»;
 *  - подчинённые таблицы (`arr`) в строку не вкладываются: они архивируются отдельно, как и в
 *    сокращённом формате BKI (загрузка — своим файлом с F_U родителя).
 */
function Export_json_record($id, $obj, $val){
	global $z;
	$reqs = array();
	$data_set = Exec_sql("SELECT DISTINCT obj.id, obj.t, obj.val, obj.ord, req.t req_t, req.val req_val, req.up rup
							FROM $z obj LEFT JOIN $z req ON req.id=obj.t
							WHERE obj.up=$obj ORDER BY obj.ord"
						, "Get Obj data $id (json)");
	while($row = mysqli_fetch_array($data_set)){
		if(($row["rup"] != $id) && ($row["rup"] != 0)){	# Ссылка: obj.val — id реквизита, req.val — имя цели
			if(!isset($reqs[$row["val"]]) || !is_array($reqs[$row["val"]]))
				$reqs[$row["val"]] = array();
			$reqs[$row["val"]][] = $row["req_val"];
		}
		elseif(isset($GLOBALS["arrays"][$row["t"]]))	# Подчинённая таблица — отдельный архив
			continue;
		elseif(!isset($GLOBALS["pwds"][$row["t"]]))	# Хэши паролей не выгружаются
			$reqs[$row["t"]] = $row["val"];
	}
	$columns = JsonArchiveColumnsFromStruct($GLOBALS["local_struct"], $id);
	$fields = array();
	foreach($columns as $col){
		if(($col["kind"] === "arr") || ($col["kind"] === "subst"))
			continue;
		if(!isset($reqs[$col["id"]]))
			continue;
		$value = $reqs[$col["id"]];
		if($col["kind"] === "ref")
			$value = $col["multi"] ? array_values($value) : $value[0];
		$fields[JsonArchiveShortKey($col, $columns)] = $value;	# issue #4983: ключ строки — короткое имя
	}
	return JsonArchiveV2Row($val, $fields);	# issue #4983: строка v2 — без "fields", числа, без пустых
}
/**
 * issue #4968: свести колонки JSON-архива с колонками таблицы $id, недостающие — создать.
 *
 * Возвращает локальные колонки в порядке $GLOBALS["local_struct"][$id] (том же, в каком их
 * перебирает разбор данных), привязанные к ключам полей архива — дальше строка архива
 * раскладывается по ним JsonArchiveRowValues и едет в общий разбор сокращённого формата.
 *
 * Подчинённые таблицы (`arr`) не создаются и данными не заполняются: они архивируются
 * отдельно и грузятся своим файлом с F_U записи-родителя.
 */
function JsonArchiveReconcile($doc, $id)
{
	$columns = JsonArchiveColumnsFromStruct($GLOBALS["local_struct"], $id);
	$resolved = array();
	foreach(JsonArchiveWantedColumns($doc) as $n => $want){
		if(($want["kind"] === "arr") || ($want["kind"] === "subst"))
			continue;
		$local = JsonArchiveMatchColumn($want, $columns);
		if(!$local){
			trace(" json import: no column for ".$want["name"]." (".$want["kind"]."), creating");
			$local = ($want["kind"] === "ref") ? JsonArchiveCreateRefReq($id, $want) : JsonArchiveCreateFieldReq($id, $want);
			if(!$local)
				continue;
			$columns = JsonArchiveColumnsFromStruct($GLOBALS["local_struct"], $id);
		}
		$resolved[$n] = $local;
	}
	return JsonArchiveBindColumns($doc, $columns, $resolved);
}
# Создать обычный реквизит по описанию из архива и зарегистрировать его в структуре
function JsonArchiveCreateFieldReq($id, $col)
{
	global $z;
	$name = $col["name"];
	if($name === "")
		return 0;
	$baseName = isset($GLOBALS["BT"][$col["base"]]) ? $col["base"] : "SHORT";
	$base = $GLOBALS["BT"][$baseName];
	$data_set = Exec_sql("SELECT id FROM $z WHERE val='".addslashes($name)."' AND up=0 AND id!=t AND t=$base", "Seek Req Typ (json)");
	if($row = mysqli_fetch_array($data_set))
		$typeId = $row["id"];
	else
		$typeId = Insert(0, 0, $base, $name, "Import json: new Type for Req");
	$attrs = JsonArchiveAttrs($col);
	$reqId = Insert($id, Get_Ord($id), $typeId, $attrs, "Import json: new Req");
	$GLOBALS["local_struct"][$id][$reqId] = MaskDelimiters($name).":".$baseName.($attrs !== "" ? ":".MaskDelimiters($attrs) : "");
	# Без этого Format_Val разбирает значение как SHORT: дата новой колонки легла бы текстом.
	# Строкой — как кладёт constructHeader: разбор сверяет базу с "11" (BOOLEAN) через ===.
	$GLOBALS["base"][$reqId] = (string)$base;
	return $reqId;
}
# Создать ссылочный реквизит по описанию из архива; отсутствующую целевую таблицу — завести
function JsonArchiveCreateRefReq($id, $col)
{
	global $z;
	$target = ($col["target"] !== "") ? $col["target"] : $col["name"];
	if($target === "")
		return 0;
	$row = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE up=0 AND id!=t AND val='".addslashes($target)."' ORDER BY id LIMIT 1"
									, "Seek ref target type (json)"));
	if($row)
		$targetId = $row["id"];
	else	# Целевой таблицы нет — заводим её пустой: записи в ней создаст разбор ссылок по именам
		$targetId = Insert(0, 0, $GLOBALS["BT"]["SHORT"], $target, "Import json: new ref target type");
	constructHeader($targetId);
	$refRow = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE up=0 AND t=$targetId AND val='' LIMIT 1", "Seek ref row (json)"));
	$refRow = $refRow ? $refRow["id"] : Insert(0, 0, $targetId, "", "Import json: new ref row");
	$attrs = JsonArchiveAttrs($col);
	$reqId = Insert($id, Get_Ord($id), $refRow, $attrs, "Import json: new ref Req");
	$GLOBALS["local_struct"][$id][$reqId] = "ref:$reqId:$refRow".($attrs !== "" ? ":".MaskDelimiters($attrs) : "");
	$GLOBALS["local_struct"][$refRow][0] = "$refRow:$targetId";
	$GLOBALS["refs"][$reqId] = $targetId;
	if(FieldAttrsHasMulti($attrs))
		$GLOBALS["MULTI"][$reqId] = $targetId;
	return $reqId;
}
function isRef($id, $par, $typ)
{
	if(isset($GLOBALS["STORED_REPS"][$id]["ref_typ"][$typ])) # Does our parent have refs?
		return $GLOBALS["STORED_REPS"][$id]["ref_typ"][$typ];	# seek reference
	return false;
}
# <ref-anchors-5058>
# Через какую таблицу присоединять $par по ссылке, когда на $par ссылаются несколько таблиц
# отчёта (issue #5058): берём ту, чья ссылочная колонка на $par уже стоит в отчёте.
# Возвращает [таблица-владелец => id реквизита-ссылки] или FALSE (неоднозначности нет либо
# такой колонки нет — тогда прежний порядок: первая присоединённая таблица со ссылкой).
function refAnchors($id, $par)
{
	$owners = 0;
	if(isset($GLOBALS["STORED_REPS"][$id]["references"]))
		foreach($GLOBALS["STORED_REPS"][$id]["references"] as $targets)
			if(isset($targets[$par]))
				$owners++;
	if($owners < 2)
		return FALSE;
	$via = array();
	foreach($GLOBALS["STORED_REPS"][$id]["types"] as $typ)
		if(strlen($typ) && isset($GLOBALS["STORED_REPS"][$id]["ref_typ"][$typ])
				&& ($GLOBALS["STORED_REPS"][$id]["ref_typ"][$typ] == $par)
				&& isset($GLOBALS["STORED_REPS"]["parents"][$typ])
				&& !isset($via[$GLOBALS["STORED_REPS"]["parents"][$typ]]))
			$via[$GLOBALS["STORED_REPS"]["parents"][$typ]] = $typ;
	return count($via) ? $via : FALSE;
}
# </ref-anchors-5058>
# Экранирование значения для SQL-строки в кавычках: с соединением — с учётом его кодировки.
function Sql_escape($v)
{
	global $connection;
	return ($connection instanceof mysqli) ? mysqli_real_escape_string($connection, (string)$v) : addslashes((string)$v);
}
# Выражение из адреса вызова запроса (WHERE=, формула колонки в SELECT=) — только из
# белого списка токенов: литералы в кавычках, числа, колонки псевдоним.val|id|up|t|ord,
# псевдонимы с цифрой (a12, v3_4), операторы сравнения и арифметики, слова условий
# (AND, OR, NOT, IS, NULL, LIKE, IN, BETWEEN, CASE…), функции из списка ниже, [ВСТРОЕННОЕ]
# и :id: колонки. Всё прочее (подзапрос, @переменная, `имя`, 0x…, комментарий, «;»,
# функция вне списка) и несбалансированные скобки или кавычки — отказ.
# Строка возвращается как есть: содержимое литералов в кавычках инертно.
function Report_sql_expr($expr, $what)
{
	static $funcs = array("ABS"=>1, "ROUND"=>1, "FLOOR"=>1, "CEIL"=>1, "CEILING"=>1, "TRUNCATE"=>1, "MOD"=>1, "SIGN"=>1
		, "POW"=>1, "POWER"=>1, "SQRT"=>1, "GREATEST"=>1, "LEAST"=>1, "COALESCE"=>1, "IFNULL"=>1, "NULLIF"=>1, "IF"=>1
		, "ISNULL"=>1, "CONCAT"=>1, "CONCAT_WS"=>1, "LENGTH"=>1, "CHAR_LENGTH"=>1, "LOWER"=>1, "UPPER"=>1, "LCASE"=>1
		, "UCASE"=>1, "TRIM"=>1, "LTRIM"=>1, "RTRIM"=>1, "SUBSTRING"=>1, "SUBSTR"=>1, "SUBSTRING_INDEX"=>1, "LEFT"=>1
		, "RIGHT"=>1, "REPLACE"=>1, "LOCATE"=>1, "INSTR"=>1, "LPAD"=>1, "RPAD"=>1, "REVERSE"=>1, "FORMAT"=>1, "CAST"=>1
		, "DATE"=>1, "TIME"=>1, "DATE_FORMAT"=>1, "STR_TO_DATE"=>1, "YEAR"=>1, "MONTH"=>1, "DAY"=>1, "DAYOFMONTH"=>1
		, "DAYOFWEEK"=>1, "WEEKDAY"=>1, "WEEK"=>1, "HOUR"=>1, "MINUTE"=>1, "SECOND"=>1, "NOW"=>1, "CURDATE"=>1
		, "CURTIME"=>1, "CURRENT_DATE"=>1, "DATEDIFF"=>1, "DATE_ADD"=>1, "DATE_SUB"=>1, "ADDDATE"=>1, "SUBDATE"=>1
		, "TIMESTAMPDIFF"=>1, "TIMESTAMPADD"=>1, "FROM_UNIXTIME"=>1, "UNIX_TIMESTAMP"=>1, "LAST_DAY"=>1, "FIND_IN_SET"=>1
		, "FIELD"=>1, "SUM"=>1, "AVG"=>1, "COUNT"=>1, "MIN"=>1, "MAX"=>1, "GROUP_CONCAT"=>1, "JSON_ARRAYAGG"=>1);
	static $words = array("AND"=>1, "OR"=>1, "NOT"=>1, "XOR"=>1, "IS"=>1, "NULL"=>1, "TRUE"=>1, "FALSE"=>1, "LIKE"=>1
		, "IN"=>1, "BETWEEN"=>1, "CASE"=>1, "WHEN"=>1, "THEN"=>1, "ELSE"=>1, "END"=>1, "AS"=>1, "DIV"=>1, "MOD"=>1
		, "REGEXP"=>1, "RLIKE"=>1, "DISTINCT"=>1, "SEPARATOR"=>1, "INTERVAL"=>1, "ESCAPE"=>1, "BINARY"=>1, "SECOND"=>1
		, "MINUTE"=>1, "HOUR"=>1, "DAY"=>1, "WEEK"=>1, "MONTH"=>1, "QUARTER"=>1, "YEAR"=>1, "DOUBLE"=>1, "CHAR"=>1
		, "SIGNED"=>1, "UNSIGNED"=>1, "DECIMAL"=>1, "DATE"=>1, "DATETIME"=>1, "TIME"=>1, "INTEGER"=>1);
	static $cols = array("VAL"=>1, "ID"=>1, "UP"=>1, "T"=>1, "ORD"=>1);
	$len = strlen($expr);
	$depth = 0;
	$bad = NULL;
	for($i = 0; ($i < $len) && !isset($bad); )
	{
		$c = $expr[$i];
		if(ctype_space($c))
			$i++;
		elseif(($c === "'") || ($c === '"'))
		{
			for($j = $i + 1; $j < $len; $j++)
				if($expr[$j] === "\\")
					$j++;
				elseif($expr[$j] === $c)
				{
					if(($j + 1 < $len) && ($expr[$j + 1] === $c))
						$j++;
					else
						break;
				}
			if($j >= $len)
				$bad = substr($expr, $i, 20);
			$i = $j + 1;
		}
		elseif(preg_match("/\G(--|\/\*|\*\/)/", $expr, $m, 0, $i))
			$bad = $m[0];
		elseif(preg_match("/\G(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?(?![A-Za-z0-9_])/", $expr, $m, 0, $i)
				|| preg_match("/\G(?:\[[A-Za-z0-9_]+\]|:\d+:|<=>|<=|>=|<>|!=|[=<>+\-*\/%,])/", $expr, $m, 0, $i))
			$i += strlen($m[0]);
		elseif($c === "(")
		{
			$depth++;
			$i++;
		}
		elseif($c === ")")
		{
			if(--$depth < 0)
				$bad = ")";
			$i++;
		}
		elseif(preg_match("/\G([A-Za-z_][A-Za-z0-9_]*)(?:\.([A-Za-z_][A-Za-z0-9_]*))?(\s*\()?/", $expr, $m, 0, $i))
		{
			$name = strtoupper($m[1]);
			if(isset($m[3]) && strlen($m[3]))	# Вызов функции или слово перед скобкой: IN (, NOT (
				$ok = !isset($m[2]) || !strlen($m[2]) ? isset($funcs[$name]) || isset($words[$name]) : FALSE;
			elseif(isset($m[2]) && strlen($m[2]))	# Колонка псевдоним.поле
				$ok = isset($cols[strtoupper($m[2])]) && preg_match("/^[A-Za-z]+[0-9]*(_[0-9]+)*$/", $m[1]);
			else	# Слово условия или псевдоним колонки с цифрой
				$ok = isset($words[$name]) || preg_match("/^[A-Za-z]+[0-9]+(_[0-9]+)*$/", $m[1]);
			if($ok)
				$i += strlen($m[0]) - (isset($m[3]) ? strlen($m[3]) : 0);
			else
				$bad = $m[0];
		}
		else
			$bad = $c;
	}
	if(!isset($bad) && ($depth !== 0))
		$bad = "(";
	if(isset($bad))
		die_info(t9n("[RU]Недопустимое выражение $what в адресе запроса: допустимы сравнения колонок с литералами и функции из списка, без подзапросов и комментариев. Найдено: "
		        ."[EN]Invalid $what expression in the request: only column comparisons with literals and whitelisted functions are allowed, no subqueries or comments. Found: ").$bad);
	return $expr;
}
# Условие WHERE из адреса вызова запроса. Оно встаёт в скобки «AND (...)», поэтому
# может только сузить выборку, а не снять ограничители запроса через OR; само условие —
# белый список Report_sql_expr. Ведущий AND снимается.
function Report_request_where($where)
{
	$where = trim($where);
	if(strtoupper(substr($where, 0, 4)) == "AND " || strtoupper(substr($where, 0, 4)) == "AND(")
		$where = trim(substr($where, 3));
	return Report_sql_expr($where, "WHERE");
}
# Функция колонки из SELECT=<колонка>:<функция> — имя из белого списка Report_sql_expr,
# RECURSIVE или ABN_*; приводится к верхнему регистру.
function Report_request_func($f)
{
	$f = strtoupper(trim((string)$f));
	if(($f === "") || ($f === "RECURSIVE") || preg_match("/^ABN_[A-Z]+$/", $f))
		return $f;
	if(!preg_match("/^[A-Z_][A-Z0-9_]*$/", $f))
		die_info(t9n("[RU]Недопустимая функция колонки в SELECT: [EN]Invalid column function in SELECT: ").substr($f, 0, 40));
	Report_sql_expr("$f(0)", "SELECT");
	return $f;
}
# Подстановка _request_.X в SQL-фрагменты запроса — только данными: внутри кавычек
# шаблона значение экранируется, вне кавычек число или список чисел через запятую
# (для IN(_request_.ids)) идёт как есть, остальное — строкой
# в кавычках. Не строка (массив) — пустая строка. Незаданный параметр остаётся текстом.
# Принимает строку или массив фрагментов (ключи сохраняются).
function Report_request_subst($sql)
{
	if(is_array($sql))
	{
		foreach($sql as $k => $v)
			$sql[$k] = Report_request_subst($v);
		return $sql;
	}
	if(strpos($sql, "_request_.") === FALSE)
		return $sql;
	$len = strlen($sql);
	$out = "";
	$quote = "";
	for($i = 0; $i < $len; )
	{
		$c = $sql[$i];
		if(($c === "_") && preg_match("/\G_request_\.([0-9a-zA-Z\_]+)/", $sql, $m, 0, $i))
		{
			if(isset($_REQUEST[$m[1]]))
			{
				$v = is_scalar($_REQUEST[$m[1]]) ? (string)$_REQUEST[$m[1]] : "";
				if($quote !== "")
					$out .= Sql_escape($v);
				else
					$out .= preg_match("/^-?[0-9]+(\.[0-9]+)?(\s*,\s*-?[0-9]+(\.[0-9]+)?)*$/", $v) ? $v : "'".Sql_escape($v)."'";
			}
			else
				$out .= $m[0];
			$i += strlen($m[0]);
			continue;
		}
		if($quote !== "")
		{
			if(($c === "\\") && ($i + 1 < $len))
			{
				$out .= $c.$sql[$i + 1];
				$i += 2;
				continue;
			}
			if($c === $quote)
				$quote = "";
		}
		elseif(($c === "'") || ($c === '"'))
			$quote = $c;
		$out .= $c;
		$i++;
	}
	return $out;
}

# _global_.X в формулах/фильтрах/JOIN/ORDER/GROUP запроса. action и id приходят из пути адреса
# как есть, user — имя пользователя, поэтому значение — данные: внутри кавычек шаблона
# экранируется, вне кавычек число или слово [0-9A-Za-z_] идёт как есть, прочее — строкой в кавычках.
function Report_global_subst($sql)
{
	if(is_array($sql))
	{
		foreach($sql as $k => $v)
			$sql[$k] = Report_global_subst($v);
		return $sql;
	}
	if(stripos($sql, "_global_.") === FALSE)
		return $sql;
	$len = strlen($sql);
	$out = "";
	$quote = "";
	for($i = 0; $i < $len; )
	{
		$c = $sql[$i];
		if(($c === "_") && preg_match("/\G_global_\.([0-9a-zA-Z\_]+)/i", $sql, $m, 0, $i))
		{
			if(isset($GLOBALS["GLOBAL_VARS"][$m[1]]) && is_scalar($GLOBALS["GLOBAL_VARS"][$m[1]]))
			{
				$v = (string)$GLOBALS["GLOBAL_VARS"][$m[1]];
				if($quote !== "")
					$out .= Sql_escape($v);
				else
					$out .= preg_match("/^(-?[0-9]+(\.[0-9]+)?(\s*,\s*-?[0-9]+(\.[0-9]+)?)*|[0-9A-Za-z_]*)$/", $v) ? $v : "'".Sql_escape($v)."'";
			}
			else
				$out .= $m[0];
			$i += strlen($m[0]);
			continue;
		}
		if($quote !== "")
		{
			if(($c === "\\") && ($i + 1 < $len))
			{
				$out .= $c.$sql[$i + 1];
				$i += 2;
				continue;
			}
			if($c === $quote)
				$quote = "";
		}
		elseif(($c === "'") || ($c === '"'))
			$quote = $c;
		$out .= $c;
		$i++;
	}
	return $out;
}

# Текст запроса без содержимого строковых литералов: проверка служебных слов SQL не должна
# срабатывать на значения в кавычках. Если в тексте есть комментарий (#, --, /*) или литерал
# не закрыт, границы литералов для MySQL могут быть другими — тогда текст возвращается целиком.
function Report_sql_outside_literals($sql)
{
	$len = strlen($sql);
	$out = "";
	$quote = "";
	for($i = 0; $i < $len; $i++)
	{
		$c = $sql[$i];
		if($quote !== "")
		{
			if($c === "\\")
				$i++;
			elseif($c === $quote)
			{
				if(($i + 1 < $len) && ($sql[$i + 1] === $quote))
					$i++;
				else
				{
					$quote = "";
					$out .= $c;
				}
			}
			continue;
		}
		if(($c === "'") || ($c === '"'))
			$quote = $c;
		elseif(($c === "#") || ((($c === "-") || ($c === "/")) && ($i + 1 < $len) && ($sql[$i + 1] === ($c === "-" ? "-" : "*"))))
			return $sql;
		$out .= $c;
	}
	return $quote === "" ? $out : $sql;
}

function Compile_Report($id, $cur_block, $exe=TRUE, $check=FALSE, $noFilters=FALSE) # $exe means we must retrieve data at last, not just prep the sql
{
	global $blocks, $obj, $z, $args;
#{print_r($GLOBALS);die($id);}
	if(!isset($GLOBALS["STORED_REPS"][$id]["sql"])){
# Construct the report head
		$GLOBALS["STORED_REPS"][$id]["params"] = $GLOBALS["STORED_REPS"][$id] = Array();
		$GLOBALS["STORED_REPS"][$id]["rep_params"] = Array();
		$GLOBALS["STORED_REPS"][$id]["columns"] = Array();
		if($row = mysqli_fetch_array(Exec_sql("SELECT val FROM $z WHERE id=$id", "Get Report Header")))
			$GLOBALS["STORED_REPS"][$id]["header"] = $row["val"];
		else
			die_info("Report #$id was not found");
		if($check)
			if(Check_Val_granted(REPORT, $row["val"], $id) === "BARRED")
	    		my_die(t9n("[RU]У вас нет доступа к этому объекту ($val))![EN]You do not have this object granted ($val))")." ($t)");
		$tables = $conds = $field_names = $joinedOn = $GLOBALS["CONDS"] = $GLOBALS["STORED_REPS"][$id][REP_JOIN] = array();
		$s = "_";   # Delimiter for numeric table names: arr$par$s$rec -> arr777_555
		$aggr_funcs = array("AVG", "COUNT", "MAX", "MIN", "SUM", "GROUP_CONCAT", "JSON_ARRAYAGG"); # Aggregative MySQL functions list
		$distinct = "";
	    $fieldsAll = $displayVal = $fieldsName = $displayName = Array();
	    $joined = Array();
# Prefix for the field name depends on $exe
		if($exe) # p is a Prefix for the field name
		{	$p = "a"; $pi = "i"; $pr = "r"; $pv = "v"; $pu = "u";	}
		else	# This is a subquery, mention it in the table prefix like a$id_$master instead of a$master
		{	$p = "a$id"."_"; $pi = "i$id"."_"; $pr = "r$id"."_"; $pv = "v$id"."_";  $pu = "u$id"."_";	}
# Get the Report Parameters & Columns
		$data_set = Exec_sql("SELECT rep.id up, rep.ord, col_def.up par, col_def.id typ, def_typ.id refr, COALESCE(def_typ.t, def.t, col_def.t) base
						, CASE WHEN cols.t=0 THEN rep.t ELSE COALESCE(col_typ.t, cols.t, rep.t) END col
						, CASE WHEN rep.t=".REP_COLS." THEN cols.id ELSE '' END id
						, CASE WHEN cols.t=0 THEN (CASE WHEN cols.ord=0 THEN CONCAT(rep.val, cols.val) ELSE cols.val END)
							ELSE COALESCE(col_typ.val, cols.val, rep.val) END val
						, CASE WHEN cols.t IS NULL AND col_def.id IS NULL THEN NULL WHEN col_def.val IS NULL THEN rep.ord WHEN req_def.val IS NULL THEN col_def.val
							WHEN def_typ.id=def_typ.t THEN CONCAT(req_def.val, ' -> ', def.val) ELSE req_def.val END name
						, CASE WHEN def_typ.id!=def_typ.t THEN col_def.val END mask, def_typ.val ref_name
						, rep.t jn, COALESCE(cols.val,'') jnon, rep_def_orig.val param
					FROM $z rep LEFT JOIN $z cols ON cols.up=rep.id 
						LEFT JOIN $z col_typ ON col_typ.id=cols.t AND rep.t=".REP_COLS." AND col_typ.up!=".REP_COLS
					."	LEFT JOIN $z col_def ON col_def.id=rep.val AND (rep.t=".REP_COLS." OR rep.t=".REP_JOIN.")"
					."	LEFT JOIN $z req_def ON col_def.up!=0 AND req_def.id=col_def.up
						LEFT JOIN $z rep_def ON rep_def.id=rep.t AND rep.t!=28
						LEFT JOIN $z rep_def_orig ON rep_def_orig.id=rep_def.t
						LEFT JOIN $z def ON col_def.up!=0 AND def.id=col_def.t
						LEFT JOIN $z def_typ ON def.id!=def.t AND def_typ.id=def.t
					WHERE rep.up=$id ORDER BY rep.ord"
				, "Get the Report Params & Columns");
		while($row = mysqli_fetch_array($data_set)) # Store all report params in an array
			if($row["jn"] == REP_JOIN){	# It's a JOIN
                trace("REP_JOIN [".($row["par"] > 0 ? $row["par"] : ($row["typ"] > 0 ? $row["typ"] : $row["up"]))."[".$row["col"]."]=".$row["jnon"]);
#				$GLOBALS["STORED_REPS"][$id][REP_JOIN][$row["par"] > 0 ? $row["par"] : ($row["typ"] > 0 ? $row["typ"] : $row["up"])][$row["col"]] = $row["jnon"];
				$GLOBALS["STORED_REPS"][$id][REP_JOIN][$row["up"]][$row["col"]] = $row["jnon"];
				$GLOBALS["STORED_REPS"][$id][REP_JOIN][$row["up"]]["type"] = $row["par"] > 0 ? $row["par"] : ($row["typ"] > 0 ? $row["typ"] : $row["up"]);
			}
			elseif($row["base"] || $row["id"])	# It's a Column
			{
				if(isset($row["mask"])){
				    $alias = FetchAlias($row["mask"], $row["ref_name"]);
				    if($alias == $row["ref_name"])
    					$GLOBALS["STORED_REPS"][$id]["head"][$row["ord"]] = $row["name"]." -> $alias";
    				else
    					$GLOBALS["STORED_REPS"][$id]["head"][$row["ord"]] = $row["name"]." -> $alias (".$row["ref_name"].")";
				}
				else
					$GLOBALS["STORED_REPS"][$id]["head"][$row["ord"]] = $row["name"];
				$GLOBALS["STORED_REPS"][$id]["types"][$row["ord"]] = isset($row["typ"])?$row["typ"]:"";
				$GLOBALS["STORED_REPS"][$id]["columns"][$row["ord"]] = $row["up"];
				if($row["par"])
					$GLOBALS["STORED_REPS"]["parents"][$row["typ"]] = $row["par"];
				if($row["refr"])
					$GLOBALS["STORED_REPS"][$id]["refs"][$row["ord"]] = $row["refr"];
			    #trace("_ check length of '".$row["val"]."' = ".strlen($row["val"]));
				$GLOBALS["STORED_REPS"][$id][$row["col"]][$row["ord"]] = trim($row["val"]);
				if(trim($row["val"]) === "-1")	# issue #5442: возможно, BOOLEAN «нет» (Скрыть и т.п.) - проверим ниже
					$rep_false[] = array("col" => $row["col"], "ord" => $row["ord"]);
				if($row["base"] === "1"){  // Free links are treated as SHORT
					$row["base"] = "3";
					$GLOBALS["FREE_LINKS"][$row["typ"]] = 1;
				}
				if(!isset($GLOBALS["REV_BT"][$row["typ"]]) && $row["typ"])
					$GLOBALS["REV_BT"][$row["typ"]] = $GLOBALS["basics"][$row["base"]];
			}
			elseif(isset($GLOBALS["STORED_REPS"][$id]["params"][$row["col"]])){	# It's a Param's tail
				$GLOBALS["STORED_REPS"][$id]["params"][$row["col"]] .= $row["val"];
				$GLOBALS["STORED_REPS"][$id]["rep_params"][$row["param"]] .= $row["val"];
			}
			else{	# It's a Param
				$GLOBALS["STORED_REPS"][$id]["params"][$row["col"]] = $row["val"];
				$GLOBALS["STORED_REPS"][$id]["rep_params"][$row["param"]] = $row["val"];
				if(trim($row["val"]) === "-1")	# issue #5442: возможно, BOOLEAN «нет» - проверим ниже
					$rep_false[] = array("col" => $row["col"], "param" => $row["param"]);
			}
		# issue #5442: флаг-BOOLEAN запроса со значением "-1" (нет) - то же, что флага нет
		if(isset($rep_false)){
			$cols = array();
			foreach($rep_false as $f)
				$cols[(int)$f["col"]] = 1;
			$bool_cols = array();
			$data_set = Exec_sql("SELECT r.id FROM $z r JOIN $z term ON term.id=r.t WHERE r.id IN(".implode(",", array_keys($cols)).") AND term.t=".$GLOBALS["BT"]["BOOLEAN"], "Get BOOLEAN report flags");
			while($row = mysqli_fetch_array($data_set))
				$bool_cols[$row["id"]] = 1;
			foreach($rep_false as $f)
				if(isset($bool_cols[$f["col"]])){
					if(isset($f["param"])){
						unset($GLOBALS["STORED_REPS"][$id]["params"][$f["col"]]);
						unset($GLOBALS["STORED_REPS"][$id]["rep_params"][$f["param"]]);
					}
					else{
						unset($GLOBALS["STORED_REPS"][$id][$f["col"]][$f["ord"]]);
						if(empty($GLOBALS["STORED_REPS"][$id][$f["col"]]))
							unset($GLOBALS["STORED_REPS"][$id][$f["col"]]);
					}
				}
			unset($rep_false);
		}
        $GLOBALS["STORED_REPS"][$id]["columns_flip"] = array_flip($GLOBALS["STORED_REPS"][$id]["columns"]);
        # Add dynamically created columns
		if(isset($_REQUEST["SELECT"]) && $exe){
	        $i = count($GLOBALS["STORED_REPS"][$id]["columns"]);
	        $select = explode(",", str_replace("\,", "%2c", $_REQUEST["SELECT"]));
			trace("Dynamic select: ".print_r($select, TRUE));
            foreach($select as $k => $v){
                $f = explode(":", str_replace("\:","%3a",$v));
                if(!isset($GLOBALS["STORED_REPS"][$id]["columns_flip"][$f[0]])){
    				$i++;
    				if(strlen($f[0]))  # Формула колонки из адреса — только белый список (p2n#1140)
                        $f[0] = Report_sql_expr(str_replace("%2c",",",str_replace("%3a",":",$f[0])), "SELECT");
                    else
                        $f[0] = "''";
    				$GLOBALS["STORED_REPS"][$id]["types"][$i] = "";
    				$GLOBALS["STORED_REPS"][$id]["columns"][$i] = $f[0];
					$GLOBALS["STORED_REPS"][$id]["head"][$i] = $f[0];
    				$GLOBALS["STORED_REPS"][$id][REP_COL_FORMULA][$i] = $f[0];
    				$GLOBALS["STORED_REPS"][$id]["columns_flip"][$f[0]] = $i;
				    trace("_ check filter for FR_$i");
    				if(isset($_REQUEST["FR_$k"]))
        				$GLOBALS["STORED_REPS"][$id][REP_COL_FROM][$i] = $_REQUEST["FR_$k"];
                }
            }
			trace("Dynamic columns: ".print_r($GLOBALS["STORED_REPS"][$id], TRUE));
        }
        # Check if we have TOTALS specified
		if(isset($_REQUEST["TOTALS"])){
	        $select = explode(",", $_REQUEST["TOTALS"]);
	        $tmp = Array();
			trace("custom totals: ".print_r($select, TRUE));
            foreach($select as $k => $v){
    			trace("_ field: $k => $v");
                $f = explode(":", $v);
                if(isset($GLOBALS["STORED_REPS"][$id]["columns_flip"][$f[0]]) && in_array($f[1], $aggr_funcs))
                {
        			trace("__ add total: ".$f[0]."=>".$f[1]);
                    $tmp[$GLOBALS["STORED_REPS"][$id]["columns_flip"][$f[0]]] = $f[1];
                }
            }
            if(count($tmp) > 0)
                $GLOBALS["STORED_REPS"][$id][REP_COL_TOTAL] = $tmp;
		}
		if(!is_array($GLOBALS["STORED_REPS"][$id]["types"]))
			my_die(t9n("[RU]Пустой отчет[EN]Empty report")." ".$GLOBALS["STORED_REPS"][$id]["header"]);
        # Clear the trace
        if($exe)
            mywrite("", "w");

        trace(print_r($GLOBALS["STORED_REPS"][$id], TRUE));
		foreach($GLOBALS["STORED_REPS"][$id]["types"] as $key => $typ)
		{
			if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_NAME][$key]))
				$GLOBALS["STORED_REPS"][$id]["head"][$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_NAME][$key];
			if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_FORMAT][$key]))
			    if($GLOBALS["STORED_REPS"][$id][REP_COL_FORMAT][$key]!="")
        			$GLOBALS["STORED_REPS"][$id]["base_out"][$key] = $GLOBALS["STORED_REPS"][$id]["base_in"][$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_FORMAT][$key];
			if(!isset($GLOBALS["STORED_REPS"][$id]["base_out"][$key]))
    			$GLOBALS["STORED_REPS"][$id]["base_out"][$key] = $GLOBALS["STORED_REPS"][$id]["base_in"][$key] = isset($GLOBALS["REV_BT"][$typ])?$GLOBALS["REV_BT"][$typ]:"SHORT";
		}
#print_r($GLOBALS["STORED_REPS"][$id]);die();
# If we have an UPDATE, reserve a column for its results report
		if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_SET])){
			if(isset($_REQUEST["confirmed"]) || isset($GLOBALS["STORED_REPS"][$id]["rep_params"]["EXECUTE"]))
				$GLOBALS["STORED_REPS"][$id]["head"][] = t9n("[RU]Выполнено[EN]Done");
			else
				$GLOBALS["STORED_REPS"][$id]["head"][] = "<a href=\"#\" onclick=\"byId('report').action+='?confirmed';byId('report').submit();event.stopPropagation();\">".t9n("[RU]Выполнить[EN]Commit changes")."</a>";
		}
# Get the Entities - those having others as requisites
		if(!isset($GLOBALS["STORED_REPS"][$id]["sql"])){
			#  AND reqs.t!=1 crucially important!
			$sql = "SELECT distinct CASE WHEN col_def.up=0 THEN col_def.id ELSE col_def.up END typ, reqs.id req, req_refs.t refr, arr_vals.up arr, reqs.val attr
					FROM $z rep LEFT JOIN $z col_def ON col_def.id=rep.val 
						LEFT JOIN $z reqs ON reqs.up=CASE WHEN col_def.up=0 THEN col_def.id ELSE col_def.up END AND reqs.t!=reqs.up AND reqs.t!=1
						LEFT JOIN $z req_refs ON req_refs.id=reqs.t AND length(req_refs.val)=0
						LEFT JOIN $z arr_vals ON arr_vals.up=reqs.t AND arr_vals.ord=1 AND reqs.t!=1
					WHERE rep.up=$id AND rep.t=".REP_COLS." AND (req_refs.id IS NOT NULL OR arr_vals.id IS NOT NULL)
					ORDER BY rep.ord, reqs.ord";
			$data_set = Exec_sql($sql, "Get all Objects involved in Report along with their Refs");
# Report data retrieval - Fill in the arrays of Refs and Arrays
			while($row = mysqli_fetch_array($data_set))
# Save all the links from and to this Req and its Peers and Parent
				if($row["refr"]){
					if(FieldAttrsHasMulti($row["attr"])){
						$GLOBALS["MULTI"][$row["req"]] = $row["refr"];
						$distinct = "DISTINCT";	# Multies might return more than one row
					}
					$GLOBALS["STORED_REPS"][$id]["references"][$row["typ"]][$row["refr"]] = $row["req"];
					$GLOBALS["STORED_REPS"][$id]["ref_typ"][$row["req"]] = $row["refr"];
				}
# Save all the Array dependencies of this Req and its Parent
				else
					$GLOBALS["STORED_REPS"][$id]["arrays"][$row["typ"]][$row["arr"]] = $row["req"];
# Replace the report params with the gotten ones from $_REQUEST
            if(!$noFilters)
    			foreach($GLOBALS["STORED_REPS"][$id]["types"] as $key => $typ){ # Col => Type
        			trace(" Replace the report params with the gotten ones from REQUEST: $key => $typ");
    			    # Fill in the array of conditions for Construct_WHERE()
    			    $frFromRequest = false; $toFromRequest = false;
    			    if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_NAME][$key])){
        			    $str = str_replace(" ", "_", $GLOBALS["STORED_REPS"][$id][REP_COL_NAME][$key]);
						$t = $GLOBALS["STORED_REPS"][$id]["columns"][$key];
    			        $frFromRequest = (isset($_REQUEST["FR_$str"]) && strlen($_REQUEST["FR_$str"])) || (isset($_REQUEST["FR_$t"]) && strlen($_REQUEST["FR_$t"]));
    			        $toFromRequest = (isset($_REQUEST["TO_$str"]) && strlen($_REQUEST["TO_$str"])) || (isset($_REQUEST["TO_$t"]) && strlen($_REQUEST["TO_$t"]));
    			        if(isset($_REQUEST["FR_$str"]) && strlen($_REQUEST["FR_$str"]))
                				$GLOBALS["CONDS"][$key]["FR"] = $_REQUEST["FR_$str"];
    			        elseif(isset($_REQUEST["FR_$t"]) && strlen($_REQUEST["FR_$t"]))
                				$GLOBALS["CONDS"][$key]["FR"] = $_REQUEST["FR_$t"];
    			        if(isset($_REQUEST["TO_$str"]) && strlen($_REQUEST["TO_$str"]))
                				$GLOBALS["CONDS"][$key]["TO"] = $_REQUEST["TO_$str"];
    			        elseif(isset($_REQUEST["TO_$t"]) && strlen($_REQUEST["TO_$t"]))
                				$GLOBALS["CONDS"][$key]["TO"] = $_REQUEST["TO_$t"];
    			    }
    				# Apply stored defaults only if the request did not explicitly set the opposite side for this column
    				if(!isset($GLOBALS["CONDS"][$key]["FR"]) && !$toFromRequest && isset($GLOBALS["STORED_REPS"][$id][REP_COL_FROM][$key]))
                            $GLOBALS["CONDS"][$key]["FR"] = $GLOBALS["STORED_REPS"][$id][REP_COL_FROM][$key];
    				if(!isset($GLOBALS["CONDS"][$key]["TO"]) && !$frFromRequest && isset($GLOBALS["STORED_REPS"][$id][REP_COL_TO][$key]))
                            $GLOBALS["CONDS"][$key]["TO"] = $GLOBALS["STORED_REPS"][$id][REP_COL_TO][$key];
    				# #3252: одинаковые «от» и «до» (дубликат значения) не превращаем в вырожденный
    				# диапазон — иначе для текстового/LIKE-фильтра он ничего не находит. Оставляем
    				# одно условие (равенство/LIKE по «от»).
    				if(isset($GLOBALS["CONDS"][$key]["FR"]) && isset($GLOBALS["CONDS"][$key]["TO"])
    				    && $GLOBALS["CONDS"][$key]["FR"] === $GLOBALS["CONDS"][$key]["TO"])
                            unset($GLOBALS["CONDS"][$key]["TO"]);
    			}
            $i = 0;
			foreach($GLOBALS["STORED_REPS"][$id]["types"] as $key => $typ){
				if(!isset($GLOBALS["STORED_REPS"][$id][REP_COL_HIDE][$key])){ # Not hidden field
				    $i++; // Find first 2 visible fields to apply the _ref_reqs filter
        		    if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_NAME][$key]))
                        # Replace the report params for the 1 and 2 cols in case we got a filter for DD list (see _ref_reqs)
            	        if(isset($GLOBALS["REQREF"]["$i"]))
            	            if(strlen($GLOBALS["REQREF"]["$i"]))
                				$GLOBALS["CONDS"][$key]["FR"] = $GLOBALS["REQREF"]["$i"];
				}
    	        if($i === 2)
    	            break;
			}
# In case some function received in the request - implement those
			if(isset($_REQUEST["SELECT"])){
			    $new_funcs = Array();
		        $select = explode(",", str_replace("\,", "%2c", $_REQUEST["SELECT"]));
    			trace("Functions: ".print_r($select, TRUE));
                foreach($select as $k => $v){
                    $f = explode(":", str_replace("\:","%3a",$v));
                    if(isset($GLOBALS["STORED_REPS"][$id]["columns_flip"][$f[0]]))
                        $new_funcs[$GLOBALS["STORED_REPS"][$id]["columns_flip"][$f[0]]] = Report_request_func(isset($f[1]) ? $f[1] : "");
                }
                if(count($new_funcs) > 0)
					$GLOBALS["STORED_REPS"][$id][REP_COL_FUNC] = $new_funcs;
    			trace("New Functions: ".print_r($new_funcs, TRUE));
            }

			$not_all_joined = TRUE;
			$circle = 0;
			$par_orig = "";
			while($not_all_joined){
				$not_all_joined = FALSE;
				$no_progress = TRUE;
			    if($circle++ > 1000)
				    die_info($GLOBALS["STORED_REPS"][$id]["header"].": ".t9n("[RU]Не могу связать колонки отчета.[EN]Failed to link the columns of the report."));
				foreach($GLOBALS["STORED_REPS"][$id]["types"] as $key => $typ){ # Column # => Type
					if(strlen($typ)){ # A real field, not a synthetic (calculatable) one
						$par = $par_alias = isset($GLOBALS["STORED_REPS"]["parents"][$typ]) ? $GLOBALS["STORED_REPS"]["parents"][$typ] : $typ;
						$alias = $typ;
						if(!isset($master)){  # Master is the Parent of the first column of the report
							$master = $par_alias;
							$tables[$master] = "$z $p$master";
							if(isset($_REQUEST["i$master"])) # We got an explicit filter for $master table
								$conds[$master] = "$p$master.id=%$master"."_OBJ_ID%";
							else
								$conds[$master] = "$p$master.up!=0 AND $p$master.t!=$p$master.up AND length($p$master.val)!=0 AND $p$master.t=$par";
						}
						unset($repJoin);
                	    if(isset($GLOBALS["STORED_REPS"][$id][REP_JOIN]))
                	        foreach($GLOBALS["STORED_REPS"][$id][REP_JOIN] as $k => $rf)
                	            if($rf["type"] === $par_alias)
                	                if(!isset($rf[REP_ALIAS])
                	                       || ($GLOBALS["STORED_REPS"][$id][REP_COL_ALIAS][$key]) === $rf[REP_ALIAS])
                    	                $repJoin = $k;
						if(isset($repJoin)){
                            trace("REP_JOIN found ".$GLOBALS["STORED_REPS"][$id][REP_JOIN][$repJoin]);
                            if(isset($GLOBALS["STORED_REPS"][$id][REP_JOIN][$repJoin][REP_JOIN_ON])){
                                trace("REP_JOIN_ON found ".$GLOBALS["STORED_REPS"][$id][REP_JOIN][$repJoin][REP_JOIN_ON]);
                                $par_orig = $par_alias;
                                if(isset($GLOBALS["STORED_REPS"][$id][REP_JOIN][$repJoin][REP_ALIAS])){
                                    $par_alias = $GLOBALS["STORED_REPS"][$id][REP_JOIN][$repJoin][REP_ALIAS];
                                    trace("$alias found");
                                }
                                $alias = $par_alias . ($typ !== $par ? $typ : "");
                            }
					    }
						# Note: Aliased Master would be skipped, its JOIN condition doesn't make sense, it will get to WHERE
						if(!isset($tables[$alias])){ # The table is not joined yet
    			    		trace("$alias not joined yet");
							if(!isset($tables[$par_alias])){ # The parent is not joined yet
        			    		trace("_ parent $par_alias ($par_orig) of $alias not joined yet");
								$on = " AND $p$par_alias.t=$par";
								$refVia = refAnchors($id, $par); # #5058
								# First check the FROM set of the report
                        	    if(isset($repJoin)){
                        	        trace("__ REP_JOIN for $par_alias");
                        	        $rf = $GLOBALS["STORED_REPS"][$id][REP_JOIN][$repJoin];
                        		    $join = "";
                        			if(isset($rf[REP_JOIN_ON])){
                        			    preg_match_all("/:(\d+):/", $rf[REP_JOIN_ON], $matches); # :([\dA-Za-zа-яА-Я _]+):
                        			    foreach($matches[1] as $j)
                        			        if(($j != $par_alias) && !isset($tables[$j])){
                                    	        trace("___ $j required, not joined");
                        			            continue(2);
                        			        }
#                            		    $join = "AND " . preg_replace("/:(\d+):/", "$1", $rf[REP_JOIN_ON]);
                            		    $join = $rf[REP_JOIN_ON];
                        			}
                        			$tmp = explode("=", $join); 
                        			$right = explode(".", $tmp[1]);
                        			if(!isset($tables[substr($right[0], 1)])){
        							    trace("___ REP_JOIN right table for $join not present yet");
        								$not_all_joined = TRUE;
        								continue;
        							}
                        			$tables[$par_alias] = " LEFT JOIN $z $p$par_alias ON $p$par_alias.t=$par_orig AND $join";
                        			
                    			    preg_match_all("/($p$par_alias\.\w+)/", $join, $matches); # Get all the required fields
                    			    if(count($matches[1]))
                        			    foreach($matches[1] as $j){
        									$joined["$p$par_alias"][$j] = $j;
        									trace("joined[$p$par_alias][$j] = $j");
                        			    }
        						    else
    									$joined["$p$par_alias"][$par_alias] = "$p$par_alias.*";
									$joinedFrom["$p$par_alias"] = "FROM $z $p$par_alias";
									$joinedClause["$p$par_alias"] = " WHERE $p$par_alias.t=$par_orig";
									$joinedOn["$p$par_alias"] = ") $p$par_alias ON $join";
                        	        trace("__ ".$tables[$par_alias]);
                        	    }
                        	    elseif(!isset($GLOBALS["STORED_REPS"][$id][REP_COL_ALIAS][$key]))
								foreach($refVia ? array_intersect_key($tables, $refVia) : $tables as $t => $j){ # Look through joined tables
            			    		trace("__ Look through joined tables");
									if(substr($t, strpos($t, "_")) === (isset($suffix) ? $suffix : ""))
										$orig = substr($t, 0, strpos($t, "_"));
									else
										$orig = $t;
									if((int)$t === (int)$master){
    									$ptid = "$p$t.id";
    									$ptup = "$p$t.up";
									}
									else{
    									$ptid = "$p$t"."_id";
    									$ptup = "$p$t"."_up";
									}
									# Get first suitable link if any
									if(isset($GLOBALS["STORED_REPS"][$id]["references"][$orig][$par]) # Reference to us
									        &&  ($t."_alias" !== $par_alias)) # and it's not the same Typ reference
									{
                			    		trace("___ first suitable link [$orig]->[$par]"); // multiple refs to fix
										if(!isset($joined["$p$t"]) || (strpos(implode(" ", $joined["$p$t"]), $ptid) === false))
										    $joined["$p$t"][$ptid] = "$p$t.id $ptid";
										# #5058: при выборе по колонке отчёта ссылка — именно этот реквизит
										# (карта references хранит одну ссылку на пару таблиц)
										$refReq = isset($refVia[$orig]) ? $refVia[$orig] : $GLOBALS["STORED_REPS"][$id]["references"][$orig][$par];
										$refVal = isset($refVia[$orig]) ? " AND $pr$par_alias.val='$refReq'" : "";
										if(HintNeeded($key, $id)){
											$tables[$par_alias] = " LEFT JOIN ($z $pr$par_alias CROSS JOIN $z $p$par_alias USE INDEX (PRIMARY)) ON $pr$par_alias.up=$p$t.id AND $p$par_alias.id=$pr$par_alias.t$refVal $on";
    										$joined["$p$par_alias"][$par_alias] = "$pr$par_alias.up";
    										$joinedFrom["$p$par_alias"] = "FROM $z $pr$par_alias,$z $p$par_alias USE INDEX (PRIMARY)";
    										$joinedClause["$p$par_alias"] = " WHERE $p$par_alias.id=$pr$par_alias.t$refVal $on ";
    										$joinedOn["$p$par_alias"] = ") $p$par_alias ON $p$par_alias.up=$ptid";
										}
										else{
											$tables[$par_alias] = " LEFT JOIN ($z $pr$par_alias CROSS JOIN $z $p$par_alias) ON $pr$par_alias.val='$refReq'"
																	." AND $pr$par_alias.up=$p$t.id AND $p$par_alias.id=$pr$par_alias.t $on";
    										$joined["$p$par_alias"][$par_alias] = "$pr$par_alias.up,$pr$par_alias.val";
    										$joinedFrom["$p$par_alias"] = "FROM $z $pr$par_alias,$z $p$par_alias";
    										$joinedClause["$p$par_alias"] = " WHERE $p$par_alias.id=$pr$par_alias.t $on ";
    										$joinedOn["$p$par_alias"] = ") $p$par_alias ON $p$par_alias.val='$refReq'"
																	." AND $p$par_alias.up=$ptid";
										}
									}
									elseif(isset($GLOBALS["STORED_REPS"][$id]["arrays"][$orig][$par])) # We are an Array
									{
                			    		trace("___ We are an Array [$par]->[$orig]");
										$tables[$par_alias] = " LEFT JOIN $z $p$par_alias ON $p$par_alias.up=$p$t.id $on";
										$joined["$p$par_alias"][$par_alias] = "$p$par_alias.up";
										$joinedFrom["$p$par_alias"] = "FROM $z $p$par_alias";
										$joinedClause["$p$par_alias"] = " WHERE $p$par_alias.t=$par";
										if(!isset($joined["$p$t"]) || strpos(implode(",", $joined["$p$t"]), $ptid) === false)
										    $joined["$p$t"][$ptid] = "$p$t.id $ptid";
										$joinedOn["$p$par_alias"] = " ) $p$par_alias ON $p$par_alias.up=$ptid";
										$GLOBALS["STORED_REPS"][$id]["PARENT"][$par] = $orig;
									}
									elseif(isset($GLOBALS["STORED_REPS"][$id]["references"][$par][$orig])) # We have a Reference
									{
										//#[AS] 21.06.2023
										if(!isset($joined["$p$t"]) || strpos(implode(",", $joined["$p$t"]), $ptid) === false)
										    $joined["$p$t"][$ptid] = "$p$t.id $ptid";
                			    		trace("___ We have a Reference [$par]->[$orig]");  // multiple refs to fix
										if(HintNeeded($key, $id))
										{
											$tables[$par_alias] = " LEFT JOIN ($z $pr$par_alias CROSS JOIN $z $p$par_alias USE INDEX (PRIMARY)) ON $pr$par_alias.up=$p$par_alias.id AND $p$t.id=$pr$par_alias.t AND $pr$par_alias.val='"
											                        .$GLOBALS["STORED_REPS"][$id]["references"][$par][$orig]."' $on";
    										$joined["$p$par_alias"][$par_alias] = "$pr$par_alias.t";
    										$joinedFrom["$p$par_alias"] = "FROM $z $pr$par_alias,$z $p$par_alias /*USE INDEX (PRIMARY)*/";
    										$joinedClause["$p$par_alias"] = " WHERE $pr$par_alias.up=$p$par_alias.id AND $pr$par_alias.val='".$GLOBALS["STORED_REPS"][$id]["references"][$par][$orig]."' $on";
    										$joinedOn["$p$par_alias"] = ") $p$par_alias ON $ptid=$p$par_alias.t ";
										}
										else
										{
    										$joined["$p$par_alias"][$par_alias] = "$pr$par_alias.t,$pr$par_alias.val";
											$tables[$par_alias] = " LEFT JOIN ($z $pr$par_alias CROSS JOIN $z $p$par_alias) ON $pr$par_alias.val='".$GLOBALS["STORED_REPS"][$id]["references"][$par][$orig]."'"
																	." AND $pr$par_alias.up=$p$par_alias.id AND $p$t.id=$pr$par_alias.t $on";
    										$joinedFrom["$p$par_alias"] = "FROM $z $pr$par_alias,$z $p$par_alias";
    										$joinedClause["$p$par_alias"] = " WHERE $pr$par_alias.up=$p$par_alias.id $on ";
    										$joinedOn["$p$par_alias"] = " ) $p$par_alias ON $p$par_alias.val='".$GLOBALS["STORED_REPS"][$id]["references"][$par][$orig]."'"
																	." AND $ptid=$p$par_alias.t";
										}
									}
									elseif(isset($GLOBALS["STORED_REPS"][$id]["arrays"][$par][$orig])) # We got an Array
									{
                			    		trace("___ We got an Array [$par]->[$orig]");
										$tables[$par_alias] = " LEFT JOIN $z $p$par_alias ON $p$t.up=$p$par_alias.id $on";
										$joinedFrom["$p$par_alias"] = "FROM $z $p$par_alias";
										$joinedClause["$p$par_alias"] = " WHERE $p$par_alias.t=$par";
										if(!isset($joined["$p$t"]) || strpos(implode(",", $joined["$p$t"]), $ptup) === false)
										    $joined["$p$t"][$ptup] = "$p$t.up $ptup";
									    $joined["$p$par_alias"][$par_alias] = "$p$par_alias.id";
										$joinedOn["$p$par_alias"] = " ) $p$par_alias ON $ptup=$p$par_alias.id";
										$GLOBALS["STORED_REPS"][$id]["PARENT"][$orig] = $par;
									}
									else
										continue;
									trace("____ ".$tables[$par_alias]);
									break;
								}
							}
							if(!isset($tables[$par_alias])) # Failed to join the parent, better luck next round
							{
							    trace("__ Failed to join the parent $par_alias, better luck next round");
								$not_all_joined = TRUE;
								continue;
							}
							if($typ != $par){	# We are a requisite
								trace("We are a requisite $typ of $par");
								if(!isset($tables[$alias]))
								    $tables[$alias] = "";
								if($l = isRef($id, $par, $typ)){
									if(HintNeeded($key, $id)) // multiple refs to fix
									{
										$tables[$alias] .= "LEFT JOIN ($z $pr$alias CROSS JOIN $z $p$alias USE INDEX (PRIMARY)) ON $pr$alias.up=$p$par_alias.id AND $p$alias.id=$pr$alias.t AND $p$alias.t=$l AND $pr$alias.val='$typ' ";
										$joinedJoin["$p$par_alias"][] = "LEFT JOIN ($z $pr$alias CROSS JOIN $z $p$alias USE INDEX (PRIMARY)) ON $pr$alias.up=$p$par_alias.id AND $p$alias.id=$pr$alias.t AND $p$alias.t=$l AND $pr$alias.val='$typ' ";
									}
									else{
										$tables[$alias] .= "LEFT JOIN ($z $pr$alias CROSS JOIN $z $p$alias) ON $pr$alias.up=$p$par_alias.id AND $pr$alias.val='$typ' AND $p$alias.id=$pr$alias.t AND $p$alias.t=$l";
										$joinedJoin["$p$par_alias"][] = "LEFT JOIN ($z $pr$alias CROSS JOIN $z $p$alias) ON $pr$alias.up=$p$par_alias.id AND $pr$alias.val='$typ' AND $p$alias.id=$pr$alias.t AND $p$alias.t=$l";
									}
								}
								elseif(isset($GLOBALS["FREE_LINKS"][$typ])){
									$tables[$alias] .= "LEFT JOIN $z $pr$alias ON $pr$alias.up=$p$par_alias.id AND $pr$alias.val='$typ' LEFT JOIN $z $p$alias ON $p$alias.id=$pr$alias.t";
									$joinedJoin["$p$par_alias"][] = "LEFT JOIN $z $pr$alias ON $pr$alias.up=$p$par_alias.id AND $pr$alias.val='$typ' LEFT JOIN $z $p$alias ON $p$alias.id=$pr$alias.t";
								}
								else{
									$tables[$alias] .= "LEFT JOIN $z $p$alias ON $p$alias.up=$p$par_alias.id AND $p$alias.t=$typ";
									$joinedJoin["$p$par_alias"][] = "LEFT JOIN $z $p$alias ON $p$alias.up=$p$par_alias.id AND $p$alias.t=$typ";
								}
							}
						}
						unset($field);
						if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]))
    						if(substr($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key], 0, 4) == "abn_")
    						{
        			    		trace("ABN_ key $alias $key ".$GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]);
    							switch($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key])
    							{
    								case "abn_ID":
    									$field = "$p$alias.id";  # Requisite ID
    									break;
    								case "abn_UP":
    									$field = "$p$alias.up";  # Parent ID
    									break;
    								case "abn_TYP":
    									$field = "$p$alias.t";   # Requisite Type
    									break;
    								case "abn_ORD":
    									$field = "$p$alias.ord";  # Requisite Order
    									break;
    								case "abn_REQ":
    									$field = "$alias";	# Requisite definition ID
    									break;
    								case "abn_BT":	# Base typ
    									$field = $GLOBALS["BT"][$GLOBALS["STORED_REPS"][$id]["types"][$key]];
    									break;
    							}
    							if(isset($field))
    							{
    								$GLOBALS["STORED_REPS"][$id]["base_in"][$key] = "NUMBER";
    								unset($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]); # No more actions for this
    								$GLOBALS["STORED_REPS"][$id]["abn_"][$key] = "";
    							}
    						}
						if(!isset($field))
							$field = "$p$alias.val";
			    		trace("abn_ $field $key set to $field ");
						if(isset($fields[$key]))
							continue;
						$no_progress = FALSE;
						if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_NAME][$key]))
    						$name = "'".str_replace("'", "\\'", $GLOBALS["STORED_REPS"][$id][REP_COL_NAME][$key])."'";
    					else
    						$name = "$pv$key$s$par";
						# Replace [THIS] with the field value in case we got a Formula and [THIS] mentioned in the formula
    					if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_FORMULA][$key]))
    					    if(mb_strpos($GLOBALS["STORED_REPS"][$id][REP_COL_FORMULA][$key],"[THIS]")!==FALSE)
    	    				    $field = str_replace("[THIS]", $field, $GLOBALS["STORED_REPS"][$id][REP_COL_FORMULA][$key]);
						$fieldsOrig[$key] = $master == $par_alias ? $field : str_replace(".", "_", $field);
						$fields[$key] = $field;
						$names[$key] = $name;
						if(!isset($GLOBALS["STORED_REPS"][$id][REP_COL_HIDE][$key])) # Not hidden field
						{
    						$displayName[$key] = $name;
							if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]))
							{
							    trace(" REP_COL_FUNC $key to $field $name");
    							if(in_array($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key], $aggr_funcs)) # Needs grouping
    							{
    							    trace("# Needs grouping ".$GLOBALS["REV_BT"][$typ]);
    							    if($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key] === "GROUP_CONCAT")
    							    {
        								$field_names[$key] = "GROUP_CONCAT(DISTINCT $field) $name ";
        								$displayVal[$key] = "GROUP_CONCAT(DISTINCT $fieldsOrig[$key])";
        								$GLOBALS["STORED_REPS"][$id]["aggrs2sort"][$key] = "GROUP_CONCAT(DISTINCT $field)";
    							    }
    							    elseif($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key] === "JSON_ARRAYAGG")
    							    {
        								$field_names[$key] = "JSON_ARRAYAGG(DISTINCT $field) $name ";
        								$displayVal[$key] = "JSON_ARRAYAGG(DISTINCT $fieldsOrig[$key])";
        								$GLOBALS["STORED_REPS"][$id]["aggrs2sort"][$key] = "JSON_ARRAYAGG(DISTINCT $field)";
    							    }
    							    elseif(($GLOBALS["REV_BT"][$typ] == "NUMBER") || ($GLOBALS["REV_BT"][$typ] == "DATETIME"))
    							    {
        								$field_names[$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]."(CAST($field AS DOUBLE)) $name ";
        								$displayVal[$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key] . "(CAST(" . $fieldsOrig[$key] . " AS DOUBLE))";
        								$GLOBALS["STORED_REPS"][$id]["aggrs2sort"][$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]."(CAST($field AS DOUBLE))";
    							    }
    							    elseif($GLOBALS["REV_BT"][$typ] == "SIGNED")
    							    {
        								$field_names[$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]."(CAST($field AS DOUBLE)) $name";
        								$displayVal[$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key] . "(CAST(" . $fieldsOrig[$key] . " AS DOUBLE))";
        								$GLOBALS["STORED_REPS"][$id]["aggrs2sort"][$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]."(CAST($field AS DOUBLE))";
    							    }
    							    else
    							    {
        								$field_names[$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]."($field) $name";
        								$displayVal[$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key] . "(" . $fieldsOrig[$key] . ")";
        								$GLOBALS["STORED_REPS"][$id]["aggrs2sort"][$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]."($field)";
    							    }
    								
    								if(isset($joined["$p$par_alias"]))
        								if(array_search("$field " . $fieldsOrig[$key], $joined["$p$par_alias"]) === false)
            								$joined["$p$par_alias"][$key] = "$field " . $fieldsOrig[$key];
    								$GLOBALS["STORED_REPS"][$id]["aggrs"][$key] = "";
    							}
    							elseif(substr($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key], 0, 4) == "abn_")
    							{
    								$field_names[$key] = "$field $name"; # Post-processing abn_ function like NUM2STR
    								$displayVal[$key] = $field;
    								$GLOBALS["STORED_REPS"][$id]["abn_"][$key] = "";
    							}
    							elseif(strlen($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key])) # No grouping needed
    							{
    								$field_names[$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]."($field) $name";
    								$displayVal[$key] = $master == $par_alias ? $GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]."($field)" : $fieldsOrig[$key];
    								$joined["$p$par_alias"][$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]."($field)" . " " . $fieldsOrig[$key];
									if($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key] !== "RECURSIVE")
        								unset($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]);
    							}
#   							elseif($GLOBALS["REV_BT"][$bt[$key]] == "PATH")
#	    							$field_names[$key] = "CONCAT($p$alias.id, SUBSTRING($field, -4)) $name";
							}
							if(!isset($field_names[$key])){
							    trace(" set field_names[$key] to $field $name");
								$field_names[$key] = "$field $name";
								
								if($master == $par_alias)
								{
    								$joined["$p$par_alias"][$key] = "";
    								$displayVal[$key] = $field;
								}
    							else
    							{
    								$displayVal[$key] = $fieldsOrig[$key];
    								if(!isset($joined["$p$par_alias"]) || (strpos(implode(" ",$joined["$p$par_alias"]),$fieldsOrig[$key]) === false))
        								$joined["$p$par_alias"][$key] = $field . " " . $fieldsOrig[$key];
    							}
							}
							if((($par == $typ) && isset($GLOBALS["STORED_REPS"][$id]["params"][REP_HREFS]) # It's a parent & report is Interactive
										&& !isset($GLOBALS["STORED_REPS"][$id]["abn_"][$key]) # it's not a function value
										&& !isset($GLOBALS["STORED_REPS"][$id]["aggrs"][$key])) # & no aggregates applied to this field
								/*|| ($GLOBALS["STORED_REPS"][$id]["base_in"][$key] == "FILE")	# Or we have a file here
								|| ($GLOBALS["STORED_REPS"][$id]["base_in"][$key] == "PATH")*/)
							{
								$field_names["$pi$key"] = "$p$alias.id $pi$key";   # Fetch the ID to build a HREF
								$joined["$p$par_alias"]["$pi$key"] = "$p$alias.id $pi$key";
								$displayVal["$pi$key"] = $master == $par_alias ? "$p$alias.id " : "";
								$displayName["$pi$key"] = "$pi$key";
								$fields["$pi$key"] = "$p$alias.id";
								$names["$pi$key"] = "$pi$key";
							}
							elseif(($GLOBALS["STORED_REPS"][$id]["base_in"][$key] == "FILE")	# Or we have a file here
    								|| ($GLOBALS["STORED_REPS"][$id]["base_in"][$key] == "PATH"))
    						{
    						    if($master == $par_alias)
    						    {
    								$field_names[$key] = "CONCAT($p$alias.id,':',$field) $name";
    								$displayVal["$key"] = "CONCAT($p$alias.id,':',$field)";
    						    }
    						    else
    						    {
    								$field_names[$key] = "CONCAT($p$alias"."_id,':',$p$alias"."_val) $name";
    								$displayVal["$key"] = "CONCAT($p$alias"."_id,':',$p$alias"."_val)";
    								if((strpos(implode(" ", $joined["$p$par_alias"]), "$p$alias.id $p$alias"."_id") === false))
    								    $joined["$p$par_alias"]["$pi$key"] = "$p$alias.id $p$alias"."_id";
    						    }
    						}
							if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_SET][$key])){ # We have a value to set
								# Fetch the value for UPDATE stmt
							    trace("REP_COL_SET for $key - ".$GLOBALS["STORED_REPS"][$id][REP_COL_SET][$key]);
								# Fetch the ID to update the value
								$displayName["$pi$key"] = "$pi$key";
								if(isRef($id, $par, $typ))
								{
									$field_names["$pi$key"] = "$pr$alias.id $pi$key";   # Fetch the ID to update the value
    								if($master == $par_alias)
    								{
        								$joined["$p$par_alias"]["$pi$key"] = "";
        								$displayVal["$pi$key"] = "$pr$alias.id";
    								}
        							else
        							{
        								$joined["$p$par_alias"]["$pi$key"] = "$pr$alias.id $pi$key";
        								$displayVal["$pi$key"] = "";
        							}
								}
								else
								{
									$field_names["$pi$key"] = "$p$alias.id $pi$key";
    								if($master == $par_alias)
    								{
        								$joined["$p$par_alias"]["$pi$key"] = "";
        								$displayVal["$pi$key"] = "$p$alias.id";
    								}
        							else
        							{
        								$joined["$p$par_alias"]["$pi$key"] = "$p$alias.id $pi$key";
        								$displayVal["$pi$key"] = "";
        							}
								}
								$fields["$pi$key"] = "$p$alias.id";
								$names["$pi$key"] = "$pi$key";

								$update_val = BuiltIn($GLOBALS["STORED_REPS"][$id][REP_COL_SET][$key]);
								if($GLOBALS["STORED_REPS"][$id][REP_COL_SET][$key] != $update_val)
									$update_val = "'$update_val'";	# BuiltIn gave something, freeze the result
        					    elseif(mb_strpos($update_val,"[THIS]") !== FALSE)
        	    				    $update_val = str_replace("[THIS]", $field, $update_val);
								$field_names["$pu$key"] = "$update_val $pu$key";
								
								$displayVal["$pu$key"] = $update_val;
								$displayName["$pu$key"] = "$pu$key";

								$fields["$pu$key"] = "$pu$alias.id";
								$names["$pu$key"] = "$pu$key";
								if(!isset($field_names["$pi$par"]) && ($par != $typ))
								{
									$field_names["$pi$par"] = "$p$par.id $pi$par";
    								$displayName["$pi$par"] = "$pi$par";
    								$displayVal["$pi$par"] = "$p$par".($par == $master ? "." : "_")."id";
    								
    								if($master == $par_alias)
        								$joined["$p$par_alias"]["$pi$par"] = "";
        							elseif(strpos(implode(" ", $joined["$p$par_alias"]), "$p$par".($par == $master ? "." : "_")."id") === false)
        								$joined["$p$par_alias"]["$pi$par"] = "$p$par.id $p$par".($par == $master ? "." : "_")."id";
        							
									$fields["$pi$par"] = "$p$par.id";
									$names["$pi$par"] = "$pi$par";
								}
							}
						}
						else
						{
						    $fieldsAll[$key] = $fieldsOrig[$key];
						    $fieldsName[$key] = $name;
						    if(($master !== $par_alias) && (isset($GLOBALS["STORED_REPS"][$id][REP_COL_FORMULA][$key])
                        						            || isset($GLOBALS["STORED_REPS"][$id][REP_COL_FROM][$key]) || isset($GLOBALS["STORED_REPS"][$id][REP_COL_TO][$key])
                        						            || isset($GLOBALS["STORED_REPS"][$id][REP_COL_HAV_FR][$key]) || isset($GLOBALS["STORED_REPS"][$id][REP_COL_HAV_TO][$key])))
                        		if(strpos(implode(" ", $joined["$p$par_alias"]), $fieldsOrig[$key]) === false)
						            $joined["$p$par_alias"][$key] = "$field " . $fieldsOrig[$key];
						}
					}
					else
					{
						$no_progress = FALSE;
						# Save real field names to replace those in the synthetic operations
						if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_FORMULA][$key]))
						{
							$field = $GLOBALS["STORED_REPS"][$id][REP_COL_FORMULA][$key];
							if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]))
								if($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key] == 'abn_URL')
									$field = "'abn_URL($key)'";
						}
						elseif(isset($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]))
							$field = "'".$GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]." $key - $typ'";
						else
							$field = t9n("[RU]'Пустая или неверная формула в вычисляемой колонке (№$key)'"
							        ."[EN]'Empty or incorrect formula in column #$key'");
						if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_NAME][$key]))
    						$name = "'".str_replace("'", "\\'", $GLOBALS["STORED_REPS"][$id][REP_COL_NAME][$key])."'";
    					else
    						$name = "$pv$key";
						$fields[$key] = $field;
						$names[$key] = $name;

						if(!isset($GLOBALS["STORED_REPS"][$id][REP_COL_HIDE][$key]))
						{
							$field_names[$key] = "$field $name";
    						$displayVal[$key] = $field;
    						$displayName[$key] = $name;
						    if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]))
						    {
    							if(in_array($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key], $aggr_funcs)) # Needs grouping
    							{
    								$field_names[$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]."($field) $name";
									$fields[$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]."($field)"; //[AS]12.04.2019
            						$displayVal[$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]."($field)";
    								$GLOBALS["STORED_REPS"][$id]["aggrs"][$key] = "";
    							}
    							elseif(strlen($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key])) # No grouping needed
    							{
    									if(substr($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key], 0, 4) == "abn_")
    										$field_names[$key] = "$field $name";
    									else
    									{
    										$field_names[$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]."($field) $name";
    										$displayVal[$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]."($field)";
        									$fields[$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]."($field)"; //[AS]12.04.2019
    										unset($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]);
    									}
    							}
						    }
						}
						else
						{
						    $fieldsAll[$key] = $field;
						    $fieldsName[$key] = $name;
						}
					}
					if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_SORT][$key]))
					{
					    if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_HIDE][$key]) && ($master !== $par_alias))
	    				    // In case we have an order for a hidden field - fetch the field during the JOIN
	    				    if(strpos(implode(" ", $joined["$p$par_alias"]), $fieldsOrig[$key]) === false)
        						$joined["$p$par_alias"][$key] = $field . " " . $fieldsOrig[$key];
    					if($GLOBALS["STORED_REPS"][$id]["base_out"][$key] == "NUMBER" || $GLOBALS["STORED_REPS"][$id]["base_out"][$key] == "SIGNED")
    					    $tmp = "CAST(".(isset($GLOBALS["STORED_REPS"][$id]["aggrs2sort"][$key])?$GLOBALS["STORED_REPS"][$id]["aggrs2sort"][$key]
    					                                                                :$fields[$key])." AS DOUBLE)";
                        else
    						#$tmp = $displayVal[$key];
    						$tmp = isset($displayVal[$key]) ? $displayVal[$key] : $fields[$key];
						if($GLOBALS["STORED_REPS"][$id][REP_COL_SORT][$key] < 0)
    					    $sortByArr[-$GLOBALS["STORED_REPS"][$id][REP_COL_SORT][$key]] = ($master == $par_alias ? $tmp : str_replace(".", "_", $tmp)) . " DESC";
						else
    					    $sortByArr[$GLOBALS["STORED_REPS"][$id][REP_COL_SORT][$key]] = $master == $par_alias ? $tmp : str_replace(".", "_", $tmp);
					}
# Create WHERE condition according to the data types
					if(isset($filters[$key]))# || isset($field_names[$key])) # The filter is already set
						continue;
					if(isset($GLOBALS["CONDS"][$key]))	# If we got some filter conditions
					{
						$GLOBALS["REV_BT"][$alias] = $GLOBALS["STORED_REPS"][$id]["base_in"][$key]; # Get Base Type for our column
						$GLOBALS["where"] = "";
						Construct_WHERE($alias, $GLOBALS["CONDS"][$key], 1, FALSE);
						$filters[$key] = str_replace("a$alias.val", $field, $GLOBALS["where"]);
						if(($master == $par_alias) || !isset($fieldsOrig[$key]))
    						$masterFilters[$key] =  $filters[$key];
    					else
    					{
	    				    if(strpos(implode(" ", $joined["$p$par_alias"]), $fieldsOrig[$key]) === false)
        						$joined["$p$par_alias"]["f$key"] = $field . " ".$fieldsOrig[$key];
    						$masterFilters[$key] = str_replace($field, $fieldsOrig[$key], $filters[$key]);
    					}
                        if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_SET][$key]) && ($par != $master)){
                            # We have a value to set, so return an empty line even in case the condition fails
							$tables[$typ] .= $filters[$key];	# Move the condition from WHERE to JOIN
							$joinedOn["$p$par_alias"] .= $masterFilters[$key];
							unset($filters[$key]);
							unset($masterFilters[$key]);
							if(isset($GLOBALS["STORED_REPS"][$id]["PARENT"][$typ])){
								$par_id = $GLOBALS["STORED_REPS"][$id]["PARENT"][$typ];
								if(!strpos($field_names[$key], "a$par_id.id i$par_id")) # Fetch parent ID to create a req
								{
									$field_names[$key] .= ", a$par_id.id i$par_id";
																   
    								$displayVal["i$par_id"] = $par_id == $master ? "a$par_id.id, a$par_id.id i$par_id" : "i$par_id";
                        		    $joined["a$par_id"]["a$par_id.id"] = "a$par_id.id i$par_id ";
								}
							}
						}
					}
					elseif(isset($GLOBALS["STORED_REPS"][$id][REP_COL_SET][$key]) && ($par != $master))
						# We have a value to set, so fetch the parent's ID just in case there's no Value
						if(isset($GLOBALS["STORED_REPS"][$id]["PARENT"][$typ]))
						{
																	  
							$par_id = $GLOBALS["STORED_REPS"][$id]["PARENT"][$typ];
							if(!strpos($field_names[$key], "a$par_id.id i$par_id")) # Fetch parent ID to create a req
							{
								$field_names[$key] .= ", a$par_id.id i$par_id";
								$displayName["i$par_id"] = "i$par_id";
								$displayVal["i$par_id"] = "a$par_id.id";
//#[AS] 20220925         		    $joined["a$par_id"]["a$par_id.id"] = "a$par_id.id i$par_id";
                    		    $joined["a$par_id"]["a$par_id.id"] = "a$par_id.id";
							}
						}
				}
				if($not_all_joined && $no_progress)
				{
#{print_r($tables);print_r($conds);print_r($field_names);print_r($filters);print_r($GLOBALS["STORED_REPS"]);print_r($GLOBALS);die("Не могу связать колонки отчета");}
#break;
				    die_info($GLOBALS["STORED_REPS"][$id]["header"].": ".t9n("[RU]Невозможно связать колонки отчета.[EN]It is impossible to link the columns of the report."));
				}
				# We might get the Object explicitly set for Calculatables
				if(isset($_REQUEST["i$typ"]) && ($typ != $master))
					$conds[$typ] = " AND $p$typ.id=%$typ"."_OBJ_ID%";
			}
		    $fieldsAll = $fieldsAll + $displayVal;
		    $fieldsName = $fieldsName + $displayName;

# Check if we have a field set specified in request
			trace("Globals: ".print_r($GLOBALS["STORED_REPS"][$id], TRUE));
			trace("field_names: ".print_r($field_names, TRUE));
			trace("names: ".print_r($names, TRUE));
			trace("fields: ".print_r($fields, TRUE));
			if(isset($_REQUEST["SELECT"]))
			{
			    $new_field_names = $new_head = $new_fields = Array();
		        $select = explode(",",str_replace("\,", "%2c", $_REQUEST["SELECT"]));
    			trace("select: ".print_r($select, TRUE));
		    	trace("fields: ".print_r($fields, TRUE));
                foreach($select as $k => $v)
                {
                    $v = array_shift(explode(":", str_replace("\:","%3a",$v)));
                    $v = str_replace("%2c",",",str_replace("%3a",":",$v));
                    if(isset($GLOBALS["STORED_REPS"][$id]["columns_flip"][$v]))
                    {
        		    	trace("_ found in columns_flip: $k => $v");
                        $new_field_names[$GLOBALS["STORED_REPS"][$id]["columns_flip"][$v]] = $field_names[$GLOBALS["STORED_REPS"][$id]["columns_flip"][$v]];
                        $new_head[$GLOBALS["STORED_REPS"][$id]["columns_flip"][$v]] = $GLOBALS["STORED_REPS"][$id]["head"][$GLOBALS["STORED_REPS"][$id]["columns_flip"][$v]];
                    }
                }
                if(count($new_field_names)>0)
                {
    			    $field_names = $new_field_names;
    			    $GLOBALS["STORED_REPS"][$id]["head"] = $new_head;
                }
    			trace("columns: ".print_r($GLOBALS["STORED_REPS"][$id]["columns_flip"], TRUE));
		    	trace("new field_names: ".print_r($field_names, TRUE));
			}
# Format the output
			foreach($GLOBALS["STORED_REPS"][$id]["head"] as $key => $value)
				if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_FORMAT][$key]))	# Set the column result Type
					$GLOBALS["STORED_REPS"][$id]["base_out"][$key] = $GLOBALS["STORED_REPS"][$id][REP_COL_FORMAT][$key];
				else
					$GLOBALS["STORED_REPS"][$id]["base_out"][$key] = isset($GLOBALS["STORED_REPS"][$id]["base_in"][$key]) ? $GLOBALS["STORED_REPS"][$id]["base_in"][$key] : "SHORT";

# Construct the GROUP BY clause, if applicable
			if(isset($GLOBALS["STORED_REPS"][$id]["aggrs"])) # We have at least one aggregation function
				foreach($fields as $key => $value)
				    if(isset($field_names[$key])) # Only those values selected
    					if((!isset($GLOBALS["STORED_REPS"][$id]["aggrs"][$key])) # The field isn't aggregated
							&& (!isset($GLOBALS["STORED_REPS"][$id][REP_COL_HIDE][$key]))  # and not hidden
							&& !(($GLOBALS["STORED_REPS"][$id]["types"][$key]=="") # and not a calculatable with aggregation
							    && (preg_match("/\b(sum|avg|count|min|max|group_concat|json_arrayagg)\b\(/i", $GLOBALS["STORED_REPS"][$id][REP_COL_FORMULA][$key])))
							&& !((substr($key,0,1) == "u") # and not an Update statement with aggregates enclosed
							    && preg_match("/\b(sum|avg|count|min|max|group_concat|json_arrayagg)\b\(/i", $GLOBALS["STORED_REPS"][$id][REP_COL_SET][substr($key,1)])))
    					{
    					    #trace("($key) group by ".$fields[$key]." or ".$names[$key]." which is ".$GLOBALS["STORED_REPS"][$id][REP_COL_SET][substr($key,1)]);
    						if(isset($group))
    						{
    							$group .= ", ";
    							$groupBy[$master] .= ", ";
    						}
    						else{
    							$group = $groupBy[$master] = "GROUP BY ";
								$distinct = ""; #Drop top-level SELECT DISTINCT when the report already has a top-level GROUP BY, avoiding a redundant wide-row MySQL sort for aggregate reports
							}
    						$group .= substr($names[$key],0,1) == "'" ? $fields[$key] : $names[$key]; # Fix a mysql bug https://bugs.mysql.com/bug.php?id=14019
    						
    						//mywrite("fields $key => $value names:".$names[$key]." fields: ".$fields[$key]." display: ".$fieldsAll[$key]." ".$fieldsName[$key]);
    						$groupBy[$master] .= substr($displayName[$key],0,1) == "'" ? $fieldsAll[$key] : $fieldsName[$key]; # Fix a mysql bug https://bugs.mysql.com/bug.php?id=14019
    					}
# Construct the HAVING clause, if applicable
			$GLOBALS["CONDS"] = array();
			foreach($GLOBALS["STORED_REPS"][$id]["head"] as $key => $value)
			{
				# Fill in the array of conditions for Construct_WHERE()
				if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_HAV_FR][$key]))
					$GLOBALS["CONDS"][$key]["FR"] = $GLOBALS["STORED_REPS"][$id][REP_COL_HAV_FR][$key];
				if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_HAV_TO][$key]))
					$GLOBALS["CONDS"][$key]["TO"] = $GLOBALS["STORED_REPS"][$id][REP_COL_HAV_TO][$key]; 
				if(isset($GLOBALS["CONDS"][$key]))  # If we got some having conditions
				{
					$typ = $GLOBALS["STORED_REPS"][$id]["types"][$key];
					$GLOBALS["REV_BT"][$GLOBALS["STORED_REPS"][$id]["types"][$key]] = $GLOBALS["STORED_REPS"][$id]["base_out"][$key];
					$GLOBALS["where"] = "";
					Construct_WHERE($typ, $GLOBALS["CONDS"][$key], 1, FALSE);
					if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_HIDE][$key]))
						$names[$key] = $fields[$key];
					if(isset($having))
					{
#						$having .= str_replace("a$typ.val", $names[$key], $GLOBALS["where"]);
						$having .= str_replace("a$typ.val", substr($displayName[$key],0,1) == "'" ? $fieldsAll[$key] : $fieldsName[$key], $GLOBALS["where"]);
					}
					else	# Cut first AND added by Construct_WHERE()
					{
#						$having = " HAVING ".substr(str_replace("a$typ.val", $names[$key], $GLOBALS["where"]), 4);
						$having = " HAVING ".substr(str_replace("a$typ.val", substr($displayName[$key],0,1) == "'" ? $fieldsAll[$key] : $fieldsName[$key], $GLOBALS["where"]), 4);
					}
				}
			}
#print_r($GLOBALS);print($having."\n");die($having1);
# Construct the ORDER BY clause, if applicable
			if(isset($_REQUEST["ORDER"]))
			{
		        $select = explode(",", $_REQUEST["ORDER"]);
    			trace("Order get: ".print_r($select, TRUE));
                foreach($select as $k => $v)
                {
                    if(substr($v,0,1)=="-")
                    {
                        $v = substr($v,1);
                        $desc = " DESC";
                    }
                    else
                        $desc = "";
                    if(isset($GLOBALS["STORED_REPS"][$id]["columns_flip"][$v]))
                    {
                        $col = $GLOBALS["STORED_REPS"][$id]["columns_flip"][$v];
                        $key = $fields[$col];
                        trace("_ field $v ($col) found: $key type: ".$GLOBALS["STORED_REPS"][$id]["base_out"][$col]);
                        $tmp = isset($displayVal[$col]) ? $displayVal[$col] : $fields[$col];
						if($GLOBALS["STORED_REPS"][$id]["base_out"][$col] == "NUMBER" || $GLOBALS["STORED_REPS"][$id]["base_out"][$col] == "SIGNED"){
						    $key = "CAST(". $key." AS DOUBLE)";
						    $tmp = "CAST(". $tmp." AS DOUBLE)";
						}
            			trace("Order $col: $tmp $desc");
						$sortByArr = Array($key => "$tmp $desc");
    					if(isset($order))
    						$order .= ", $key $desc";
    					else
    						$order = "ORDER BY $key $desc";
                    }
                }
    			trace("order set: $order");
            }
            elseif(isset($GLOBALS["STORED_REPS"][$id][REP_COL_SORT]))
			{
				foreach($GLOBALS["STORED_REPS"][$id][REP_COL_SORT] as $key => $value)
				{
					unset($GLOBALS["STORED_REPS"][$id][REP_COL_SORT][$key]);
					if(strlen($value))
					{	# In case the field is hidden, use its real expression, not alias
/*						if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_HIDE][$key]) || !isset($field_names[$key]))
							$key = $fields[$key];
						else
*/
    					if($GLOBALS["STORED_REPS"][$id]["base_out"][$key] == "NUMBER" || $GLOBALS["STORED_REPS"][$id]["base_out"][$key] == "SIGNED")
    					    $key = "CAST(".(isset($GLOBALS["STORED_REPS"][$id]["aggrs2sort"][$key])?$GLOBALS["STORED_REPS"][$id]["aggrs2sort"][$key]
    					                                                                :$fields[$key])." AS DOUBLE)";
                        else
    						$key = $fields[$key];
            			trace("order: $key");
						if($value < 0)
							$GLOBALS["STORED_REPS"][$id][REP_COL_SORT][$key." DESC"] = -$value;
						else
							$GLOBALS["STORED_REPS"][$id][REP_COL_SORT][$key] = $value;
					}
				}
				array_multisort($GLOBALS["STORED_REPS"][$id][REP_COL_SORT]);
				foreach($GLOBALS["STORED_REPS"][$id][REP_COL_SORT] as $key => $value)
				{
					if(isset($order))
						$order .= ", $key";
					else
						$order = " ORDER BY $key";
				}
				ksort($sortByArr);
			}
# Save field names
			ksort($names);
			$GLOBALS["STORED_REPS"][$id]["names"] = $names;
# Gather all SQL parts into one string
			$filter = isset($filters) ? implode(" ", $filters) : "";
			$masterFilter = isset($masterFilters) ? implode(" ", $masterFilters) : "";
			
			$field = implode(",",$field_names);
			$cond = implode(" ", $conds);
			$sql = implode(" ", $tables);
# Check if we got some WHERE parameters
			if($exe && (isset($_REQUEST["WHERE"]) || isset($GLOBALS["STORED_REPS"][$id]["params"][REP_WHERE])))
			    if(strlen(trim($where = isset($_REQUEST["WHERE"]) ? $_REQUEST["WHERE"] : $GLOBALS["STORED_REPS"][$id]["params"][REP_WHERE])))
			    {
			        if(isset($_REQUEST["WHERE"]))  # WHERE из адреса только сужает выборку: в скобках, без выхода из них
			            $filter .= " AND (".Report_request_where($where).")";
			        else
    			        $filter .= strtoupper(substr($where, 0, 3)) == "AND" ? " $where" : " AND $where";
			    }
# Fill in the field set with built-in and request values, if any
			preg_match_all("/(\[[0-9a-zA-Z\_]+\])/ims", $field, $builtins);
			foreach($builtins[0] as $builtin)
				if(BuiltIn($builtin) !== $builtin)
					$field = str_replace($builtin, BuiltIn($builtin), $field);
			$field = Report_request_subst($field);
			$field = Report_global_subst($field);
            
			preg_match_all("/(\[[0-9a-zA-Z\_]+\])/ims", $filter, $builtins);
			foreach($builtins[0] as $builtin)
				if(BuiltIn($builtin) != $builtin)
					$filter = str_replace($builtin, BuiltIn($builtin), $filter);
			$filter = Report_request_subst($filter);
			$filter = Report_global_subst($filter);
			preg_match_all("/_parent_\.([0-9a-zA-Z\_]+)/ims", $filter, $builtins);
			foreach($builtins[1] as $k => $_req){
				$parent = $blocks[$cur_block]["PARENT"];
				trace($builtins[0][$k]." $filter");
    			unset($item);
				while(!isset($item))	# Seek the parent's var up to the main block
					if(isset($blocks[$parent]["CUR_VARS"][strtolower($_req)])){
						$item = $blocks[$parent]["CUR_VARS"][strtolower($_req)];	# Got it
						break;
					}
					elseif(isset($blocks[$parent]["PARENT"]))
						$parent = $blocks[$parent]["PARENT"];	# Go upper
					else
						break;
				trace($builtins[0][$k]." found $item".isset($item));
				if(isset($item)){
				    $GLOBALS["NO_CACHE"] = ""; // DO not cache this for we might have the parent changed
    				$filter = str_replace($builtins[0][$k], $item, $filter);
    				$masterFilter = str_replace($builtins[0][$k], $item, $masterFilter);
				}
				trace("filter $filter ");
			}
			preg_match_all("/(\[[0-9a-zA-Z\_]+\])/ims", implode(" ", $fieldsAll), $builtins);
			foreach($builtins[0] as $builtin)
				if(BuiltIn($builtin) !== $builtin)
					$fieldsAll = str_replace($builtin, BuiltIn($builtin), $fieldsAll);
			$fieldsAll = Report_request_subst($fieldsAll);
			$fieldsAll = Report_global_subst($fieldsAll);
            
			preg_match_all("/(\[[0-9a-zA-Z\_]+\])/ims", implode(" ", $joinedOn), $builtins);
			foreach($builtins[0] as $builtin)
				if(BuiltIn($builtin) != $builtin)
					$joinedOn = str_replace($builtin, BuiltIn($builtin), $joinedOn);
			$joinedOn = Report_request_subst($joinedOn);
			$joinedOn = Report_global_subst($joinedOn);
            
            $tmp = "";
            foreach($joined as $k => $v)
                $tmp .= implode(" ", $v);
			preg_match_all("/(\[[0-9a-zA-Z\_]+\])/ims", $tmp, $builtins);
			foreach($builtins[0] as $builtin)
				if(BuiltIn($builtin) != $builtin)
				    foreach($joined as $k => $v)
    					$joined[$k] = str_replace($builtin, BuiltIn($builtin), $joined[$k]);
			$joined = Report_request_subst($joined);
			$joined = Report_global_subst($joined);

			preg_match_all("/(\[[0-9a-zA-Z\_]+\])/ims", $masterFilter, $builtins);
			foreach($builtins[0] as $builtin)
				if(BuiltIn($builtin) != $builtin)
					$masterFilter = str_replace($builtin, BuiltIn($builtin), $masterFilter);
			$masterFilter = Report_request_subst($masterFilter);
			$masterFilter = Report_global_subst($masterFilter);
			
			if(isset($order))
			{
    			$order = Report_request_subst($order);
    			$order = Report_global_subst($order);
    			preg_match_all("/(\[[0-9a-zA-Z\_]+\])/ims", $order, $builtins);
    			foreach($builtins[0] as $builtin)
    				if(BuiltIn($builtin) != $builtin)
    					$order = str_replace($builtin, BuiltIn($builtin), $order);
    			preg_match_all("/(\[[0-9a-zA-Z\_]+\])/ims", implode(",", $sortByArr), $builtins);
    			foreach($builtins[0] as $builtin)
    				if(BuiltIn($builtin) != $builtin)
    					$sortByArr = str_replace($builtin, BuiltIn($builtin), $sortByArr);
			}
			if(isset($group))
			{
    			$group = Report_request_subst($group);
    			$group = Report_global_subst($group);
    			preg_match_all("/(\[[0-9a-zA-Z\_]+\])/ims", $group, $builtins);
    			foreach($builtins[0] as $builtin)
    				if(BuiltIn($builtin) != $builtin)
    					$group = str_replace($builtin, BuiltIn($builtin), $group);
    			$groupBy = Report_request_subst($groupBy);
    			$groupBy = Report_global_subst($groupBy);
    			preg_match_all("/(\[[0-9a-zA-Z\_]+\])/ims", implode(",", $groupBy), $builtins);
    			foreach($builtins[0] as $builtin)
    				if(BuiltIn($builtin) != $builtin)
    					$groupBy = str_replace($builtin, BuiltIn($builtin), $groupBy);
			}
			if(isset($having))
			{
    			$group = Report_request_subst($group);
    			$group = Report_global_subst($group);
    			preg_match_all("/(\[[0-9a-zA-Z\_]+\])/ims", $group, $builtins);
    			foreach($builtins[0] as $builtin)
    				if(BuiltIn($builtin) != $builtin)
    					$group = str_replace($builtin, BuiltIn($builtin), $group);
    			$groupBy = Report_request_subst($groupBy);
    			$groupBy = Report_global_subst($groupBy);
    			preg_match_all("/(\[[0-9a-zA-Z\_]+\])/ims", implode(",", $groupBy), $builtins);
    			foreach($builtins[0] as $builtin)
    				if(BuiltIn($builtin) != $builtin)
    					$groupBy = str_replace($builtin, BuiltIn($builtin), $groupBy);
			}
#			print_r($builtins);die($field);
# Check if we got an SQL-injection in the Formula or Set field of a report
			if(preg_match("/(\b(from|select|table)\b|\/\*!)/i", Report_sql_outside_literals($field.$filter), $match))  # /*!…*/ — версионный комментарий MySQL прячет слова от \b
				die_info(t9n("[RU]Недопустимое значение вычисляемого поля: нельзя использовать служебные слова SQL. Найдено: ".
				        "[EN]No SQL clause allowed in calculatable fields. Found: ").$match[0]);
# Check if we got a fields set specified in the SELECT parameter
            trace("Fields: ".print_r($fields,true));
			if(isset($_REQUEST["SELECT"]))
			{
                trace("Check if we got field IDs to replace with field values");
            	foreach($fields as $k => $v)
            	{
                	preg_match_all("/:(\d+):/", $v, $cols);
                	if(count($cols[1]))
                	{
            	        trace("IDs to replace: ".print_r($cols, TRUE));
                    	foreach($cols[1] as $f)
                    	    if(isset($GLOBALS["STORED_REPS"][$id]["columns_flip"][$f]))
                        	{
                    	        trace("replace $f with ".$fields[$GLOBALS["STORED_REPS"][$id]["columns_flip"][$f]]);
                    	        $field = str_replace(":$f:",$fields[$GLOBALS["STORED_REPS"][$id]["columns_flip"][$f]],$field);
                    	        $filter = str_replace(":$f:",$fields[$GLOBALS["STORED_REPS"][$id]["columns_flip"][$f]],$filter);
        						if(isset($group))
                        	        $group = str_replace(":$f:",$fields[$GLOBALS["STORED_REPS"][$id]["columns_flip"][$f]],$group);
        						if(isset($order))
                        	        $order = str_replace(":$f:",$fields[$GLOBALS["STORED_REPS"][$id]["columns_flip"][$f]],$order);
        						if(isset($having))
                        	        $having = str_replace(":$f:",$fields[$GLOBALS["STORED_REPS"][$id]["columns_flip"][$f]],$having);
                        	}
#                	    if(isset($GLOBALS["STORED_REPS"][$id]["columns_flip"][$v]))
#            	        $sql = str_replace(":$v:",$fields[$GLOBALS["STORED_REPS"][$id]["columns_flip"][$v]],$sql);
                	}
            	}
			}
            trace("New fields: ".print_r($fields,true));
            trace("New field_names: ".print_r($field_names,true));
# Check if we got some subqueries - Reports - try to find them
            trace("Check if we got some subqueries: ".print_r($GLOBALS["STORED_REPS"][$id],true));
			$reps = array_unique(explode("[", $sql.$field.$filter.(isset($having) ? $having : " ").(isset($order) ? $order : " ")));
			array_shift($reps);
			if(count($reps))
				foreach ($reps as $value)
				{
                    trace("_ subquery: $value");
                    $tmp = explode("]", $value);
					$sub_query = array_shift($tmp);
					$bak_id = $id;
#					$block_bak = $block;
					Get_block_data($sub_query, FALSE); # Just get the SQL, no execution
					$id = $bak_id;
#					$block = $block_bak;
					if(isset($GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"]))
					{
#print_r($GLOBALS);print($having."\n");die($having1);
						$field = str_replace('\'['.$sub_query.']\''
									, "(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")"
									, $field);
						$field = str_replace('['.$sub_query.']'
									, "(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")"
									, $field);
						$filter = str_replace('\'['.$sub_query.']\''	# The report might be used in WHERE too
									, "(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")"
									, $filter);
						$filter = str_replace('['.$sub_query.']'	# The report might be used in WHERE too
									, "(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")"
									, $filter);
						$masterFilter = str_replace('\'['.$sub_query.']\''	# The report might be used in WHERE too
									, "(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")"
									, $masterFilter);
						$masterFilter = str_replace('['.$sub_query.']'	# The report might be used in WHERE too
									, "(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")"
									, $masterFilter);
						$sql = str_replace('['.$sub_query.']'	# The report might be used in JOIN too
									, "(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")"
									, $sql);
						if(isset($order)){
    						$order = str_replace('['.$sub_query.']'	# and in ORDER
    									, "(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")"
    									, $order);
    						$sortByArr = str_replace('['.$sub_query.']'
    									, "(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")"
    									, $sortByArr);
						}
						if(isset($group))
						{
    						$group = str_replace('['.$sub_query.']'	# and in GROUP
    									, "(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")"
    									, $group);
    						$groupBy = str_replace('['.$sub_query.']'
    									, "(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")"
    									, $groupBy);
						}
						if(isset($having))
						{
    						$having = str_replace('\'['.$sub_query.']\''	# and in HAVING
    									, "(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")"
    									, $having);
    						$having = str_replace('['.$sub_query.']'	# and in HAVING
    									, "(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")"
    									, $having);
						}
						$fieldsAll = str_replace('\'['.$sub_query.']\''	# The report might be used in WHERE too
									, "(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")"
									, $fieldsAll);
						$fieldsAll = str_replace('['.$sub_query.']'
									, "(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")"
									, $fieldsAll);
            			foreach($joined as $k => $v)
            			{
    						$joined[$k] = str_replace('\'['.$sub_query.']\''	# The report might be used in WHERE too
    									, "(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")"
    									, $joined[$k]);
    						$joined[$k] = str_replace('['.$sub_query.']'
    									, "(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")"
    									, $joined[$k]);
    						$joinedOn[$k] = str_replace('\'['.$sub_query.']\''	# The report might be used in WHERE too
    									, "(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")"
    									, $joinedOn[$k]);
    						$joinedOn[$k] = str_replace('['.$sub_query.']'
    									, "(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")"
    									, $joinedOn[$k]);
            			}
					}
#print_r($GLOBALS);die(":".$rep);
				}
				
# Replace aliases with the real field names for REP_COL_NAME
			if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_FORMULA]))
				foreach($GLOBALS["STORED_REPS"][$id][REP_COL_NAME] as $key => $value)
					if(strlen($value) && isset($GLOBALS["STORED_REPS"][$id][REP_COL_FORMULA][$key]))
					{
					    $key = $GLOBALS["STORED_REPS"][$id][REP_COL_FORMULA][$key];
					    trace("field formula $value to be replaced with $key in $field ");
						$field = str_replace('\'['.$value.']\'', $key, $field); # First replace [FIELD]'s
						$field = str_replace('['.$value.']', $key, $field); # replace numeric [FIELD]'s
						$filter = str_replace('\'['.$value.']\'', $key, $filter); # First replace [FIELD]'s
						$filter = str_replace('['.$value.']', $key, $filter); # replace numeric [FIELD]'s
						$filter = preg_replace("/\b$value\b/u", $key, $filter);
						$masterFilter = str_replace('\'['.$value.']\'', $key, $masterFilter); # First replace [FIELD]'s
						$masterFilter = str_replace('['.$value.']', $key, $masterFilter); # replace numeric [FIELD]'s
						$masterFilter = preg_replace("/\b$value\b/u", $key, $masterFilter);
						if(isset($group))
    						$group = str_replace('['.$value.']', $key, $group);
						if(isset($groupBy))
    						$groupBy = str_replace('['.$value.']', $key, $groupBy);
						if(isset($order))
    						$order = str_replace('['.$value.']', $key, $order); # replace numeric [FIELD]'s
						if(isset($having))
    						$having = str_replace('['.$value.']', $key, $having);
						$sql = str_replace('\'['.$value.']\'', $key, $sql); # replace numeric [FIELD]'s
						$sql = str_replace('['.$value.']', $key, $sql); # replace numeric [FIELD]'s
					}

# Replace aliases with the real field names
			if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_FORMULA]))
				foreach($GLOBALS["STORED_REPS"][$id][REP_COL_FORMULA] as $key => $value)
					if(strlen($value) && ($GLOBALS["STORED_REPS"][$id]["types"][$key] != ""))
					{
					    trace("formula $key => $value - to be replaced with ".$fields[$key]." in $field ");
						$field = str_replace('\'['.$value.']\'', $fields[$key], $field); # First replace [FIELD]'s
						$field = str_replace('['.$value.']', $fields[$key], $field); # replace numeric [FIELD]'s
						$field = preg_replace("/\b$value\b/u", $fields[$key], $field);
						$filter = str_replace('\'['.$value.']\'', $fields[$key], $filter); # First replace [FIELD]'s
						$filter = str_replace('['.$value.']', $fields[$key], $filter); # replace numeric [FIELD]'s
						$filter = preg_replace("/\b$value\b/u", $fields[$key], $filter);
						$masterFilter = str_replace('\'['.$value.']\'', $fieldsOrig[$key], $masterFilter); # First replace [FIELD]'s
						$masterFilter = str_replace('['.$value.']', $fieldsOrig[$key], $masterFilter); # replace numeric [FIELD]'s
						$masterFilter = preg_replace("/\b$value\b/u", $fieldsOrig[$key], $masterFilter);
						if(isset($group))
						{
    						$group = str_replace('\'['.$value.']\'', $fields[$key], $group); # First replace [FIELD]'s
    						$group = str_replace('['.$value.']', $fields[$key], $group); # replace numeric [FIELD]'s
    						$group = preg_replace("/\b$value\b/u", $fields[$key], $group);
    						$groupBy = str_replace('\'['.$value.']\'', $fieldsOrig[$key], $groupBy); # First replace [FIELD]'s
    						$groupBy = str_replace('['.$value.']', $fieldsOrig[$key], $groupBy); # replace numeric [FIELD]'s
    						$groupBy = preg_replace("/\b$value\b/u", $fieldsOrig[$key], $groupBy);
						}
						if(isset($order))
						{
    						$order = str_replace('\'['.$value.']\'', $fields[$key], $order); # First replace [FIELD]'s
    						$order = str_replace('['.$value.']', $fields[$key], $order); # replace numeric [FIELD]'s
    						$order = preg_replace("/\b$value\b/u", $fields[$key], $order);
    						$sortByArr = str_replace('\'['.$value.']\'', $fieldsOrig[$key], $sortByArr); # First replace [FIELD]'s
    						$sortByArr = str_replace('['.$value.']', $fieldsOrig[$key], $sortByArr); # replace numeric [FIELD]'s
    						$sortByArr = preg_replace("/\b$value\b/u", $fieldsOrig[$key], $sortByArr);
						}
						if(isset($having)){
    						$having = str_replace('\'['.$value.']\'', $fieldsOrig[$key], $having);
    						$having = str_replace('['.$value.']', $fieldsOrig[$key], $having);
    						$having = preg_replace("/\b$value\b/u", $fieldsOrig[$key], $having);
						}
						$sql = str_replace('\'['.$value.']\'', $fields[$key], $sql); # replace numeric [FIELD]'s
						$sql = str_replace('['.$value.']', $fields[$key], $sql); # replace numeric [FIELD]'s
						
						$fieldsAll = str_replace('\'['.$value.']\'', $fieldsOrig[$key], $fieldsAll); # First replace [FIELD]'s
						$fieldsAll = str_replace('['.$value.']', $fieldsOrig[$key], $fieldsAll); # replace numeric [FIELD]'s
						$fieldsAll = preg_replace("/\b$value\b/u", $fieldsOrig[$key], $fieldsAll);
						if(isset($joinedClause)){
    						$joinedClause = str_replace('\'['.$value.']\'', $fieldsOrig[$key], $joinedClause); # First replace [FIELD]'s
    						$joinedClause = str_replace('['.$value.']', $fieldsOrig[$key], $joinedClause); # replace numeric [FIELD]'s
    						$joinedClause = preg_replace("/\b$value\b/u", $fieldsOrig[$key], $joinedClause);
						}
						$joinedOn = str_replace('\'['.$value.']\'', $fieldsOrig[$key], $joinedOn); # First replace [FIELD]'s
						$joinedOn = str_replace('['.$value.']', $fieldsOrig[$key], $joinedOn); # replace numeric [FIELD]'s
						$joinedOn = preg_replace("/\b$value\b/u", $fieldsOrig[$key], $joinedOn);
					}

# Apply LIMIT value, if set online in the report
            if(isset($_REQUEST["RECORD_COUNT"]))
				$limit = "";
			elseif(isset($GLOBALS["STORED_REPS"][$id]["params"][REP_LIMIT]))	#  or in the report definition
			{
				$limit = "LIMIT ";
				$limits = explode(",", $GLOBALS["STORED_REPS"][$id]["params"][REP_LIMIT]);
				if(isset($_REQUEST["LIMIT"]) && $exe){	# Do not exceed the predefined limit
					$req_limits = explode(",", $_REQUEST["LIMIT"]);
					if(isset($limits[1])){ # Given: offset, limit1
						if(isset($req_limits[1])) # Requested: offset, limit
							$limit .= (int)$req_limits[0] # Requested offset
									.",". min((int)$req_limits[1],(int)$limits[1]); # Min of Given and Requested limit
						else	# Requested: limit
							$limit .= min((int)$req_limits[0],(int)$limits[1]); # Requested offset, given limit
					}
					else{	# Given: limit
						if(isset($req_limits[1])) # Requested: offset, limit
							$limit .= (int)$req_limits[0] # Requested offset
									.",". min((int)$req_limits[1],(int)$limits[0]); # Min of Given and Requested limit
						else	# Requested: limit
							$limit .= min((int)$req_limits[0],(int)$limits[0]); # Requested offset, given limit
					}
				}
				else
					$limit = "LIMIT ".(int)$limits[0].(isset($limits[1]) ? ",".(int)$limits[1] : "");
			}
			elseif(isset($_REQUEST["LIMIT"]) && $exe)
			{
				$limits = explode(",", $_REQUEST["LIMIT"]);
				if((int)$limits[0] >= 0)
    				$limit = "LIMIT ".(int)$limits[0].(isset($limits[1]) ? ",".(int)$limits[1] : "");
    			else
    				$limit = "";
			}
			else
				$limit = "";
# Compile the SELECT
			if(strlen($sql))
				$sql = "SELECT $distinct $field FROM $sql WHERE $cond $filter "
				        . (isset($group) ? $group : " ") . (isset($having) ? $having : " ")
				        . (isset($order) ? $order : " ") . " $limit";
			else	# There are only calculatible fields in the report
				$sql = "SELECT $field " . (strlen($filter) ? " FROM dual WHERE ".substr($filter,4) : "") . $having;
            
            #mywrite("\r\n".$GLOBALS["STORED_REPS"][$id]["header"]);
		    if(strlen($sql)){
		        if($exe)
                   	mywrite("\r\n$sql");
#              	mywrite("$field");
    		    $sql = "";
    		    foreach($displayVal as $k => $v) # Any field alias should be taken at most once
    		        if(!$exe){ #This is a subquery - take only the first column
						if($sql === "")
							$sql = " " . $fieldsAll[$k];
						continue;
					}
    		        elseif(mb_substr($fieldsAll[$k],-strlen($displayName[$k])-1) !== " ". $displayName[$k])
            		    $sql .= "," . $fieldsAll[$k] .($fieldsAll[$k] !== "" && isset($displayName[$k]) ? " as " : " "). $displayName[$k];
        		    else
            		    $sql .= "," . $fieldsAll[$k];
				  
        		$sql = "SELECT $distinct " . substr($sql, 1);
        		if(!empty($tables[$master])){
        		    $sql .= "\r\nFROM ".$tables[$master];
        		    if(isset($joinedJoin["$p$master"]))
            			foreach($joinedJoin["$p$master"] as $j)
        	    		    $sql .= "\r\n   $j";
        			foreach($joined as $k => $v)
        			{
        			    //trace(var_dump($joined[$k]));
        			    if($k != "$p$master")
                		    $sql .= "\r\n  LEFT JOIN (SELECT ".implode(",", $joined[$k]);
            		    if(isset($joinedFrom[$k]))
                		    $sql .= "\r\n  ".$joinedFrom[$k];
            		    if(($k != "$p$master") && isset($joinedJoin[$k]))
                			foreach($joinedJoin[$k] as $j)
            	    		    $sql .= "\r\n   $j";
        	    		    
            		    if(isset($joinedClause[$k]))
            		    {
                		    $sql .= "\r\n   ".$joinedClause[$k];
                		    if(preg_match("/\b(sum|avg|count|min|max|group_concat|json_arrayagg)\b\(/i", implode(",",$joined[$k])))
                                foreach($joined[$k] as $gr)
                                    if(!preg_match("/\b(sum|avg|count|min|max|group_concat|json_arrayagg)\b\(/i", $gr))
                                    {
                						$tmp = explode(" ", $gr);
                						$gr = array_pop($tmp);
                                        if(isset($groupBy[$k]))
                                            $groupBy[$k] .= ",$gr";
                                        else
                                            $groupBy[$k] .= "GROUP BY $gr";
                                    }
                            if(isset($groupBy[$k]))
                    		    $sql .= "\r\n   ".$groupBy[$k];
            		    }
            		    if(isset($joinedOn[$k]))
                		    $sql .= "\r\n   ".$joinedOn[$k];
        			}
        		}
        		if(strlen(trim($cond.$masterFilter)) > 0)
        		    $sql .= "\r\nWHERE $cond $masterFilter ";
    		    $sql .= (isset($groupBy[$master]) ? "\r\n".$groupBy[$master] : " ") . (isset($having) ? $having : " ")
    				        . (isset($sortByArr) ? "\r\nORDER BY ".implode(",", $sortByArr) : " ") . " $limit";
                
		    }
			else	# There are only calculatible fields in the report
				$sql = "SELECT $field " . (strlen($filter) ? " FROM dual WHERE ".substr($filter,4) : "") . $having;

	        if($exe)
                mywrite("\r\n$sql");

			if(isset($_REQUEST["SELECT"]))
			{
            	preg_match_all("/:(\d+):/", $sql, $cols); # Check if we got field IDs to replace with field values
            	foreach($cols[1] as $k => $v)
            	    if(isset($GLOBALS["STORED_REPS"][$id]["columns_flip"][$v]))
            	        $sql = str_replace(":$v:",$fields[$GLOBALS["STORED_REPS"][$id]["columns_flip"][$v]],$sql);
            	trace("IDs to replace: ".print_r($cols, TRUE));
			}
# Save the Report, it might be required again this session
			$GLOBALS["STORED_REPS"][$id]["sql"] = $sql;
		}
	}
	# RECURSIVE Replace the whole query in case we have RECURSIVE here (just one first column)
    if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][1]) && ($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][1] === "RECURSIVE")){
        unset($cond);
        trace("RECURSIVE");
        trace("masterFilter $masterFilter");
        $fr = str_replace(" ", "_", $GLOBALS["STORED_REPS"][$id][REP_COL_NAME][1]);
        if(!isset($_REQUEST["FR_$fr"])){
            if(!isset($GLOBALS["STORED_REPS"][$id][REP_COL_FROM][1]))
                $cond = "AND id IS NOT NULL";
            elseif(preg_match("/^\[(.+)\]$/", $GLOBALS["STORED_REPS"][$id][REP_COL_FROM][1], $m)){
                $sub_query = $m[1];
    			$bak_id = $id;
    			Get_block_data($sub_query, FALSE); # Just get the SQL, no execution
    			$id = $bak_id;
    			if(isset($GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"]))
                    $cond = "AND id IN(".$GLOBALS["STORED_REPS"][$GLOBALS["STORED_REPS"][$sub_query]["_rep_id"]]["sql"].")";
            }
        }
        $typ = $GLOBALS["STORED_REPS"][$id]["types"][1];
        if(!isset($cond))
            $cond = preg_replace("/a.+?\.(val|id)/", "id", $masterFilter, 1);
		if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_NAME][1]))
			$name = "'".str_replace("'", "\\'", $GLOBALS["STORED_REPS"][$id][REP_COL_NAME][1])."'";
		else
			$name = "id";
		$rec_limit = "LIMIT ".DDLIST_ITEMS;
		if(isset($_REQUEST["LIMIT"])){
			$limits = explode(",", $_REQUEST["LIMIT"]);
			if((int)$limits[0] >= 0)
				$rec_limit = "LIMIT ".(int)(isset($limits[1]) ? $limits[1] : $limits[0]);
		}
		# RECBOTH=1 — walk the edge in both directions (outgoing+incoming links,
		# or down the tree AND up to parents). Without it the generated SQL is
		# byte-identical to the one-way legacy query.
		$recboth = isset($_REQUEST["RECBOTH"]);
		$ref_sel = $recboth ? "CASE WHEN ref.t=c.id THEN ref.up ELSE ref.t END id" : "ref.up id";
		$ref_join = "c.id=ref.t" . ($recboth ? " OR c.id=ref.up" : "");
		# Сосед обязан быть объектом того же термина, иначе за связь принимается
		# строка-значение, у которой val случайно совпал с номером реквизита
		# (односторонний подъём этому классу коллизии не подвержен — там сосед
		# всегда ref.up строки, у которой ref.t=c.id).
		$ref_guard = $recboth ? " AND EXISTS(SELECT 1 FROM $z g WHERE g.id = (CASE WHEN ref.t=c.id THEN ref.up ELSE ref.t END) AND g.t=$typ)" : "";
		$dep_sel = $recboth ? "CASE WHEN c.id=ref.up THEN ref.id ELSE ref.up END id" : "ref.id id";
		$dep_join = "c.id=ref.up" . ($recboth ? " OR c.id=ref.id" : "");
		# В дереве guard отсекает корневой сентинел (up=1, t=1≠$typ): без него подъём
		# до верхнего уровня расползается по всему термину.
		$dep_guard = $recboth ? " AND EXISTS(SELECT 1 FROM $z g WHERE g.id = (CASE WHEN c.id=ref.up THEN ref.id ELSE ref.up END) AND g.t=$typ)" : "";
		if(isset($GLOBALS["STORED_REPS"][$id]["references"][$typ][$typ])) // This is a reference attribute
    		$GLOBALS["STORED_REPS"][$id]["sql"] = " WITH RECURSIVE c AS (SELECT id, 0 t FROM $z WHERE t=$typ AND up!=0 AND t!=up $cond"
                    ."  UNION SELECT ".$ref_sel.", ref.t FROM $z ref INNER JOIN c ON ".$ref_join." WHERE ref.val='"
                                .$GLOBALS["STORED_REPS"][$id]["references"][$typ][$typ]."'".$ref_guard." $rec_limit)"
                    ." SELECT DISTINCT id $name FROM c";
        else    // This is a dependent table items
    		$GLOBALS["STORED_REPS"][$id]["sql"] = " WITH RECURSIVE c AS (SELECT id, 0 t FROM $z WHERE t=$typ AND up!=0 AND t!=up AND val!='' $cond"
                    ."  UNION SELECT ".$dep_sel.", ref.t FROM $z ref INNER JOIN c ON ".$dep_join." WHERE ref.t=$typ".$dep_guard." $rec_limit)"
                    ." SELECT DISTINCT id $name FROM c";
		# MariaDB не допускает LIMIT в рекурсивной части CTE (ERROR 1235 "global ORDER_BY/LIMIT
		# in recursive CTE spec"). Ограничение переносится на итоговую выборку — у MySQL LIMIT
		# в рекурсивной части по смыслу равен LIMIT внешнего SELECT. Внешний LIMIT — внутри
		# производной таблицы: этот SQL подставляется и подзапросом в IN(...), где LIMIT
		# напрямую запрещён. Обход без LIMIT конечен: UNION отбрасывает повторы, циклы гаснут.
		$rec_tail = " $rec_limit) SELECT DISTINCT id $name FROM c";
		if(Is_mariadb() && substr($GLOBALS["STORED_REPS"][$id]["sql"], -strlen($rec_tail)) === $rec_tail)
			$GLOBALS["STORED_REPS"][$id]["sql"] = " SELECT * FROM ("
				.substr($GLOBALS["STORED_REPS"][$id]["sql"], 0, -strlen($rec_tail)).") SELECT DISTINCT id $name FROM c $rec_limit) rec";
        trace("RECURSIVE ".$GLOBALS["STORED_REPS"][$id]["sql"]);
        mywrite("\r\n".$GLOBALS["STORED_REPS"][$id]["sql"]);
	}
# Только SQL отчёта со всеми колонками, без выполнения — для вьюхи Запроса (#5373)
	if(isset($GLOBALS["EXT_SQL_ONLY"]))
		return;
# Return in case we construct a sub-query
	if(!$exe){
		if(isset($GLOBALS["STORED_REPS"][$id]["params"][REP_IFNULL]))	# Apply IF_NULL value, if set
			$GLOBALS["STORED_REPS"][$id]["sql"] = "COALESCE((".$GLOBALS["STORED_REPS"][$id]["sql"]."),"
															.$GLOBALS["STORED_REPS"][$id]["params"][REP_IFNULL].")";
        trace("NO EXEC OF $id");
		return;
	}
    trace("EXEC OF $id");
# The query is already prepared - just replace the IDs in it, if any
	foreach($_REQUEST as $key => $value)
		if((substr($key, 0, 1) == "i") && ((int)$value != 0))
			$GLOBALS["STORED_REPS"][$id]["sql"] = str_replace("%".substr($key, 1)."_OBJ_ID%", (int)$value, $GLOBALS["STORED_REPS"][$id]["sql"]);

   	$sql = $GLOBALS["STORED_REPS"][$id]["sql"];
	if(isset($GLOBALS["NO_CACHE"]))	# There were insertion points from the current parent block, do not cache the SQL
		unset($GLOBALS["STORED_REPS"][$id]["sql"]);
	elseif($sql == $GLOBALS["STORED_REPS"][$id]["sql"]) # Check if we got changes in the SQL since the last build (Obj ID or something)
	{
		if(isset($GLOBALS["STORED_REPS"][$id]["last_res"])){
            trace(" last_res OF $id");
			$blocks["_data_col"][$id] = $GLOBALS["STORED_REPS"][$id]["last_res"];
			if(isset($GLOBALS["STORED_REPS"][$id]["last_totals"])){
    			$blocks["col_totals"][$id] = $GLOBALS["STORED_REPS"][$id]["last_totals"];
                trace(" last_totals OF $id ".$GLOBALS["STORED_REPS"][$id]["last_totals"]);
			}
			return;
		}
		elseif(isset($GLOBALS["STORED_REPS"][$id]["last_res_empty"])){
            trace(" last_res_empty OF $id");
			return;
		}
	}
	if(isset($GLOBALS["TRACE"]))
	    mywrite($sql);
	if(isset($_REQUEST["RECORD_COUNT"]))
	{
	    trace("RECORD_COUNT set");
    	$data_set = Exec_sql("SELECT COUNT(1) FROM ($sql) temp", "Request report data count");
    	if($row = mysqli_fetch_array($data_set))
    	    if(isset($_REQUEST["JSON"]) || isApi() || isset($args["json"]))
            	die('{"count":"'.$row[0].'"}');
    	    else
    	        die($row[0]);
	}
	Report_tx_begin($id);
	$data_set = Exec_sql($sql, "Request report data", TRUE, FALSE);
	$rownum = 1;
															 
	$GLOBALS["STORED_REPS"][$id]["last_res_empty"] = 1;
	# Exec_sql() with $fatal=FALSE returns the MySQL error text (a string) on failure;
	# guard mysqli_num_rows() so we don't crash here and lose the error - it is shown below
	$GLOBALS["STORED_REPS"][$id]["rownum"] = gettype($data_set)==="string" ? 1 : mysqli_num_rows($data_set);
	foreach($GLOBALS["STORED_REPS"][$id]["names"] as $key => $value)
	    if(substr($value,0,1) == "'")
	    {
	        //trace("mbstrlen ".$value." ".strlen($value)." ".mb_strlen($value)." (".str_replace("\\'", "'", substr($value, 1, strlen($value)-2)).") (".str_replace("\\'", "'", substr($value, 1, mb_strlen($value)-2)).")");
	        $names[$key] = $GLOBALS["STORED_REPS"][$id]["names"][$key] = str_replace("\\'", "'", substr($value, 1, strlen($value)-2));
	    }
	if(gettype($data_set)==="string"){
		foreach($GLOBALS["STORED_REPS"][$id]["head"] as $key => $value) # Create error report col
			if(!isset($GLOBALS["STORED_REPS"][$id][REP_COL_HIDE][$key])) # Not hidden column
			    if(isset($reportedError))
				    $blocks["_data_col"][$id][$GLOBALS["STORED_REPS"][$id]["names"][$key]] = Array("");
				else
				    $blocks["_data_col"][$id][$GLOBALS["STORED_REPS"][$id]["names"][$key]] = Array($reportedError = $data_set);
	}
	elseif((mysqli_num_rows($data_set) == 0) && isset($GLOBALS["STORED_REPS"][$id]["params"][REP_IFNULL])) # IF_NULL set
	{
		$GLOBALS["STORED_REPS"][$id]["rownum"] = 1;	# Fill in one line of the report with the given IF_NULL values
		foreach($GLOBALS["STORED_REPS"][$id]["head"] as $key => $value)	# Set IF_NULL value in case of an empty report
			if(!isset($GLOBALS["STORED_REPS"][$id][REP_COL_HIDE][$key])) # Not hidden column
				$blocks["_data_col"][$id][$GLOBALS["STORED_REPS"][$id]["names"][$key]][] = $GLOBALS["STORED_REPS"][$id]["params"][REP_IFNULL];
	}
	elseif(mysqli_num_rows($data_set) == 0) # The rep is empty
	{
		foreach($GLOBALS["STORED_REPS"][$id]["head"] as $key => $value) # Create empty report cols
			if(!isset($GLOBALS["STORED_REPS"][$id][REP_COL_HIDE][$key])) # Not hidden column
				$blocks["_data_col"][$id][$GLOBALS["STORED_REPS"][$id]["names"][$key]] = Array();
	}
	else
	while($row = mysqli_fetch_array($data_set)){
	    unset($curLineOld);
		foreach($GLOBALS["STORED_REPS"][$id]["head"] as $key => $value){
			if(!isset($names[$key]))
				$names[$key] = $GLOBALS["STORED_REPS"][$id]["names"][$key] = "update";
			$value = $names[$key];
			if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_HIDE][$key])) # A hidden column
			{
				unset($GLOBALS["STORED_REPS"][$id]["head"][$key]); # Discard this record and fetch the next
				if(!isset($GLOBALS["STORED_REPS"][$id][REP_COL_SET][$key]))
					continue; # Nothing more to do here
			}
			$typ = isset($GLOBALS["STORED_REPS"][$id]["types"][$key]) ? $GLOBALS["STORED_REPS"][$id]["types"][$key] : NULL;
			$base_str = isset($GLOBALS["STORED_REPS"][$id]["base_out"][$key]) ? $GLOBALS["STORED_REPS"][$id]["base_out"][$key] : NULL;
			$base = isset($GLOBALS["BT"][$base_str]) ? $GLOBALS["BT"][$base_str] : NULL;
			$val = isset($row[$value]) ? $row[$value] : "";
            if(isset($GLOBALS["STORED_REPS"][$id]["params"][REP_URL]))
    			if(strlen($GLOBALS["STORED_REPS"][$id]["params"][REP_URL]))
    				$cur_line[$key] = $val;

			if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]))
				switch($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]) # Internal functions are named abn_XXXX
				{
					case "abn_DATE2STR":
						include_once "include/funcs.php";
						$val = abn_DATE2STR($val);
						$base = $GLOBALS["BT"]["SHORT"]; # Replace the base type with STRING
						break;
					case "abn_NUM2STR":
						include_once "include/funcs.php";
						$val = abn_NUM2STR($val);
						$base = $GLOBALS["BT"]["SHORT"];
						break;
					case "abn_RUB2STR":
						include_once "include/funcs.php";
						$val = abn_RUB2STR($val);
						$base = $GLOBALS["BT"]["SHORT"];
						break;
					case "abn_Translit":
						include_once "include/funcs.php";
						$val = abn_Translit($val);
						$base = $GLOBALS["BT"]["SHORT"];
						break;
					case "abn_ROWNUM":
						$val = $rownum++;
						break;
					case "abn_URL":
					    $curLineOld[$key] = $val;
						$val = $GLOBALS["STORED_REPS"][$id]["params"][REP_URL];
						$post = isset($GLOBALS["STORED_REPS"][$id]["rep_params"]["URL_POST"]) ? $GLOBALS["STORED_REPS"][$id]["rep_params"]["URL_POST"] : "";
                        trace("curl_exec POST=($post)");
						if(isset($GLOBALS["STORED_REPS"][$id]["rep_params"]["URL_HEADER"]))
						    $headers = $GLOBALS["STORED_REPS"][$id]["rep_params"]["URL_HEADER"];
						else
						    $headers = "User-Agent: Integram, Content-Type: application/json; charset=utf-8, Accept: */*";
						if(strlen($val) && !isset($file_failed)){
                            $host=strtolower(parse_url($val, 1));
                            if($host === "localhost") # (strtolower($_SERVER["HTTP_HOST"]) === $host) || 
                                   # || ((false !== filter_var($host, FILTER_VALIDATE_IP)) && (false === filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE))))
                                $val = $file_failed = "You cannot access your own server!";
							elseif(substr(parse_url($val, 0), 0, 4) == 'http'){
								if(is_array($GLOBALS["STORED_REPS"][$id][REP_COL_NAME]))
									foreach($GLOBALS["STORED_REPS"][$id][REP_COL_NAME] as $i => $a){
										if(strpos($post, "[$a]"))
											$post = str_replace("[$a]", $cur_line[$i], $post);
										if(strpos($val, "[$a]"))
											$val = str_replace("[$a]", rawurlencode($cur_line[$i]), $val);
										if(strpos($headers, "[$a]"))
											$headers = str_replace("[$a]", $cur_line[$i], $headers);
									}
                                # #1036: хост проверяется ПОСЛЕ подстановки колонок — [поле] могло быть в имени хоста
                                if(!Report_url_allowed($val)){
                                    $val = $file_failed = "URL must point to a public host";
                                    break;
                                }
#print_r($GLOBALS);die($_SERVER["HTTP_HOST"].":".parse_url($val, 1));
                                $hash = hash("sha512", $val.$post.$headers);
                                trace("curl_exec headers $headers");
    						    $headers = explode(",", $headers);
    						    $a = array_map('trim', array_keys($headers));
                                $b = array_map('trim', $headers);
                                $headers = array_combine($a, $b);
                                if(isset($GLOBALS["STORED_REPS"][$id]["CURL_EXECS"])
                                        &&isset($GLOBALS["STORED_REPS"][$id]["CURL_EXECS"][$hash])){
                                    trace("curl_exec reuse $hash");
                                    $val = $GLOBALS["STORED_REPS"][$id]["CURL_EXECS"][$hash];
                                }
                                else{
                                    trace("curl_exec $val ($post)");
    								$ch = curl_init();
    								curl_setopt($ch, CURLOPT_HEADER, 0);
    								curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    								if(isset($GLOBALS["STORED_REPS"][$id]["rep_params"]["URL_METHOD"])){
    								    $method = strtoupper($GLOBALS["STORED_REPS"][$id]["rep_params"]["URL_METHOD"]);
    								    if(in_array($method, array("GET","PUT","POST","DELETE","PATCH","HEAD","OPTIONS","TRACE"))){
            								curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
                                            trace(" method $method");
    								    }
    								}
    								if($post !== ""){
                                        trace(" curl_exec post");
                                        curl_setopt($ch, CURLOPT_POST, 1);
                                        curl_setopt($ch, CURLOPT_POSTFIELDS, strpos($post, "=@/") || strpos($post, "=@http") ? build_post_fields($post) : $post);
    								}
            						if(isset($GLOBALS["STORED_REPS"][$id]["rep_params"]["CURLOPT_SSL_VERIFYPEER"])){
            						    trace("CURLOPT_SSL_VERIFYPEER ".(int)$GLOBALS["STORED_REPS"][$id]["rep_params"]["CURLOPT_SSL_VERIFYPEER"]);
            						    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, (int)$GLOBALS["STORED_REPS"][$id]["rep_params"]["CURLOPT_SSL_VERIFYPEER"]);
            						}
    								curl_setopt($ch, CURLOPT_RETURNTRANSFER, 1);
    								curl_setopt($ch, CURLOPT_VERBOSE, true);
                                    curl_setopt($ch, CURLOPT_SSL_VERIFYHOST, 0);
                                    #curl_setopt($ch, CURLOPT_CAPATH, "/var/www/isboxon1/data/www/etc/ssl/certs/cacert.pem");
                                    #curl_setopt($ch, CURLOPT_FAILONERROR, true);
    								$GLOBALS["STORED_REPS"][$id]["CURL_EXECS"][$hash] = Report_curl_exec($ch, $val);
								    $GLOBALS["STORED_REPS"][$id]["CURLINFO_HTTP_CODE"][$hash] = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    								if(trim($GLOBALS["STORED_REPS"][$id]["CURL_EXECS"][$hash]) === "")
    								    $GLOBALS["STORED_REPS"][$id]["CURL_EXECS"][$hash] = $GLOBALS["STORED_REPS"][$id]["CURLINFO_HTTP_CODE"][$hash];
    								$curl = $val = $GLOBALS["STORED_REPS"][$id]["CURL_EXECS"][$hash];
                                    trace("curl_exec result: $val");
    								if(curl_errno($ch)){
    									$val = curl_errno($ch).":".curl_error($ch).": $val";
                                        trace(print_r(curl_getinfo($ch), true));
    									$file_failed = true;
    								}
    								curl_close($ch);
                                }
							}
							else
								$val = $file_failed = "URL must use https or http";
						}
						break;
				}
#			trace("Format $val base:$base - base_str:$base_str id:".$row["i$key"]);
			if(isset($GLOBALS["STORED_REPS"][$id]["params"][REP_HREFS]) && isset($names["i$key"])
					&& !isset($GLOBALS["STORED_REPS"]["parents"][$typ]))	# Make HREFS in case of interactive report
			{
				if(($base_str == "PATH") || ($row["i$key"] < 2))
					$val = "<span>".Format_Val_View($base, $val, $row["i$key"])."</span>";
				else
					$val = "<a target=\"$key\" href=\"/$z/edit_obj/".$row["i$key"]."\">".Format_Val_View($base, $val, $row["i$key"])."</a>";
			}
			elseif($base_str == "PATH")
				$val = strlen($val) && isset($row["i$key"]) ? Format_Val_View($base, $val, $row["i$key"]) : "";
			elseif($base_str == "HTML")
				$val = strlen($val) ? str_ireplace("{_global_.z}", $z, $val) : "";
			elseif($base_str == "FILE")
				$val = strlen($val) ? Format_Val_View($base, $val, $row["i$key"]) : "";
			elseif(isApi())
				$val = strlen($val) ? Format_Val_View($base, $val) : "";
			else
				$val = strlen($val) ? htmlspecialchars(Format_Val_View($base, $val)) : "";
            # Check if we try to fetch a JSON key
    		if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_FORMULA])){
    		    unset($curlVal);
    		    if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_FORMULA][$key])){
    		        $setVal = $GLOBALS["STORED_REPS"][$id][REP_COL_FORMULA][$key];
                    if(isset($curl) && (substr($setVal, 0, 5) === "CURL."))
        				$curlVal = getJsonVal(substr($setVal, 5), $curl);
                    elseif(isset($curl) && (substr($setVal, 0, 6) === "'CURL."))
        				$curlVal = getJsonVal(substr($setVal, 6, -1), $curl);
        			elseif((strtoupper(substr($setVal, 0, 5)) === "JSON.") && (mb_strpos(strtoupper($val), strtoupper(substr($setVal, 5))) !== FALSE))
        				$curlVal = checkJson(substr($setVal, 5), $val);
    		    }
    		    if(isset($curlVal) && ($curlVal !== $val)){
    		        $curLineOld[$key] = $val;
    		        $val = $curlVal;
    		    }
    		}
			$blocks["_data_col"][$id][$value][] = $cur_line[$key] = $val;

#print_r($GLOBALS["STORED_REPS"][$id]["head"]);print_r($blocks["_data_col"][$id]);print_r($GLOBALS);die();
# Count totals for the Column
            if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_TOTAL])){
                if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_TOTAL][$key])){
    				switch(strtoupper($GLOBALS["STORED_REPS"][$id][REP_COL_TOTAL][$key])){
    					case "COUNT":
    						if(isset($blocks["col_totals"][$id][$value]))
    							$blocks["col_totals"][$id][$value] = $blocks["col_totals"][$id][$value] + 1;
    						else
    							$blocks["col_totals"][$id][$value] = 1;
    						break;
    					case "AVG":
    					case "SUM":
							$blocks["col_totals"][$id][$value] = (isset($blocks["col_totals"][$id][$value]) ? $blocks["col_totals"][$id][$value] : 0)
							                                    + floatval($row[$value]);
    						break;
    					case "MIN":
    						if(isset($blocks["col_totals"][$id][$value]))
    							if($blocks["col_totals"][$id][$value] > $row[$value])
    								$blocks["col_totals"][$id][$value] = $row[$value];
    						break;
    					case "MAX":
    						if(isset($blocks["col_totals"][$id][$value]))
    							if($blocks["col_totals"][$id][$value] < $row[$value])
    								$blocks["col_totals"][$id][$value] = $row[$value];
    						break;
    					default:	# Wrong TOTAL function name
    						$blocks["col_totals"][$id][$value] = "".$GLOBALS["STORED_REPS"][$id][REP_COL_TOTAL][$key];
    						break;
    				}
        			if(!isset($blocks["col_totals"][$id][$value])) // The first value for AVG, MIN, etc
        				$blocks["col_totals"][$id][$value] = $row[$value];
    			}
    			if(!isset($blocks["col_totals"][$id][$value]))
    				$blocks["col_totals"][$id][$value] = "";
            }
		}
# Prepare the UPDATE list
# План SET ($set_update) и отметки «запись уже подготовлена» ($set_progress) — локальные переменные
# этого вызова Compile_Report: два запроса в одном HTTP-вызове их не делят (issue #5889).
		if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_SET])){
			while(!isset($ready)){
				$ready = 0;	# Assume, we got all the ID links for new records
				$progress = FALSE;	# Some more records created this round
				$rec = count($blocks["_data_col"][$id]["update"])-1;	# Save the line number of the report to show the result there
				foreach($GLOBALS["STORED_REPS"][$id][REP_COL_SET] as $key => $setVal){
				    trace("REP_COL_SET $key => $setVal / ");
				    if($setVal === "[THIS]")
        				$row["u$key"] = end($blocks["_data_col"][$id][$GLOBALS["STORED_REPS"][$id]["head"][$key]]);
				    elseif(isset($curl) && (substr($setVal, 1, 5) === "CURL."))
        				$row["u$key"] = getJsonVal(substr($setVal, 6, -1), $curl);
    				elseif(preg_match("/^substring\(\[THIS\],(-*\d+)\)$/mi", $setVal, $substr)){
        				$row["u$key"] = mb_substr(end($blocks["_data_col"][$id][$GLOBALS["STORED_REPS"][$id]["head"][$key]]),$substr[1]);
    				    trace("row[ukey] ".$row["u$key"]);
    				}
    				elseif(preg_match("/^substring\(\[THIS\],(-*\d+),(-*\d+)\)$/mi", $setVal, $substr)){
        				$row["u$key"] = mb_substr(end($blocks["_data_col"][$id][$GLOBALS["STORED_REPS"][$id]["head"][$key]]),$substr[1],$substr[2]);
    				    trace("row[ukey] ".$row["u$key"]);
    				}
					$typ = $GLOBALS["STORED_REPS"][$id]["types"][$key];
					$parent = isset($GLOBALS["STORED_REPS"]["parents"][$typ]) ? $GLOBALS["STORED_REPS"]["parents"][$typ] : 0;
					if($new = ($row["i$key"] == 0))	# Is it a new rec?
					{
						$o = 1;
						if($parent == 0)	# We are parent
						{
        				    trace("_ We are parent");
							if(isset($GLOBALS["STORED_REPS"][$id]["PARENT"][$typ]))	# and somebody's array Req
							{	# Get our parent's ID
								$u = $row["i".$GLOBALS["STORED_REPS"][$id]["PARENT"][$typ]];
								$o = 0; # We'll need the Order value
							}
							else	# we are no one's Req
								$u = 1;
						}
						else	# We are a Req
																	 
							$u = $row["i$parent"];
	   
						
						if($u == 0)	# Our parent doesn't exist yet
						{
        				    trace("_ Our parent doesn't exist yet");
        				    if(isset($set_update))
                                foreach($set_update as $upd => $col) // Find the column where our parent is being created
                                    if(isset($col["t"]))
                                        if(isset($col["t"][$rec]))
                                            if(($col["t"][$rec] == $parent) && isset($col["new_id"][$rec]))
                                            {
                            				    trace("__ Our parent will be");
                								$u = $upd."_".$col["new_id"][$rec];
                            				    trace("__ Our parent will be $u");
                								$new_id_needed[$u] = "";	# Mark the parent ID required to save for it's Up for our Req
                								break;
                                            }
							if($u == 0) // If no parent to be created, though we need a parent ID for this Req
							{
            				    trace("__ no parent to be created, though we need a parent ID for this Req");
								unset($ready);
								continue;	# skip it and process the next
							}
						}
						$i = $u;
						if(!isset($set_update[$key]["id"][$i]))
							$set_update[$key]["new_id"][$rec] = $i;	# Form the Link to new ID, in case we'll need it
					}
					else
						$i = $row["i$key"];

					if(isset($set_progress[$key]["id"][$i]))	# The UPDATE params were already prepared for this record
						continue;
                    trace("_ $rec The value to set is row[u".$key."]=".$row["u$key"]);
					$progress = TRUE;
					$set_progress[$key]["id"][$i] = true;
					$set_update[$key]["id"][$i] = $rec;
					if($row["u$key"] == "")
					{
						if($new) # Do we have a Value to delete?
							unset($set_update[$key]["id"][$i]);
						else{
							$set_update[$key]["delete"][$rec] = "";
							$blocks["_data_col"][$id]["update"][$rec] .= "<s>".$GLOBALS["STORED_REPS"][$id]["head"][$key]."</s> (удалить)<br>";
						}
						continue;
					}
					if($new){	# No need to save Up and Ord for UPDATE statement
						$set_update[$key]["up"][$rec] = $u;
						$set_update[$key]["ord"][$rec] = $o;
					}
					if(isRef($id, $par, $typ)){
						$refOrig = $GLOBALS["STORED_REPS"][$id]["ref_typ"][$typ];
    				    trace("Our type is ".$row["u$key"]." orig is $refOrig");
    				    if(!isset($dsRefs[$row["u$key"]]))
    				        if(is_numeric($row["u$key"]))
                            	if($dsRef = mysqli_fetch_array(Exec_sql("SELECT val FROM $z WHERE t=$refOrig AND up>0 AND id=".$row["u$key"], "Seek Ref by ID")))
                            	    $dsRefs[$row["u$key"]] = $dsRef["val"];
    				    # $row["u$key"] may arrive as a free-text list of words for a
    				    # multi-ref field. Resolve each word to a ref id, creating missing ones,
    				    # and stash the full set in tList for execution to fan out across rows.
    				    if(!isset($dsRefs[$row["u$key"]]) && !is_numeric($row["u$key"]) && strlen((string)$row["u$key"]))
    				        if(preg_match_all('/[а-яА-Яa-zA-Z0-9\s]+/u', (string)$row["u$key"], $refItems)){
    				            $refIds = $refSeen = $refPending = array();
    				            foreach($refItems[0] as $refItem){
    				                $refItem = trim($refItem);
    				                if($refItem === "")
    				                    continue;
    				                # Case-fold the PHP cache key so "LaserJet", "laserJet", "Laserjet"
    				                # and "laserjet" share a single placeholder within one prepare pass
    				                # (issue #2780). The original casing is still stored on first sight
    				                # via $refPending[...]["val"] / $dsRefs[$refResolvedId].
    				                $refItemKey = function_exists('mb_strtolower') ? mb_strtolower($refItem, 'UTF-8') : strtolower($refItem);
    				                # Cache "Seek Ref by val" hits column-wide so the same word
    				                # mentioned across many records (or repeated inside one record)
    				                # triggers at most one SELECT per prepare pass (issue #2776).
    				                if(isset($set_update[$key]["_resolvedByVal"][$refOrig][$refItemKey])){
    				                    $refResolvedId = $set_update[$key]["_resolvedByVal"][$refOrig][$refItemKey];
    				                }
    				                elseif(isset($set_update[$key]["_pendingByVal"][$refOrig][$refItemKey])){
    				                    $refResolvedId = $set_update[$key]["_pendingByVal"][$refOrig][$refItemKey];
    				                }
    				                else{
    				                    $refItemEsc = addslashes($refItem);
    				                    if($refRow = mysqli_fetch_array(Exec_sql("SELECT id, val FROM $z WHERE t=$refOrig AND up>0 AND val='$refItemEsc' LIMIT 1", "Seek Ref by val"))){
    				                        $refResolvedId = (int)$refRow["id"];
    				                        $set_update[$key]["_resolvedByVal"][$refOrig][$refItemKey] = $refResolvedId;
    				                    }
    				                    else{
    				                        if(!isset($GLOBALS["_pendingRefSeq"]))
    				                            $GLOBALS["_pendingRefSeq"] = 0;
    				                        $GLOBALS["_pendingRefSeq"]++;
    				                        $refResolvedId = -$GLOBALS["_pendingRefSeq"];
    				                        $set_update[$key]["_pendingByVal"][$refOrig][$refItemKey] = $refResolvedId;
    				                        $refPending[$refResolvedId] = array("val" => $refItem, "refOrig" => $refOrig);
    				                    }
    				                }
    				                if(!isset($refSeen[$refResolvedId])){
    				                    $refIds[] = $refResolvedId;
    				                    $refSeen[$refResolvedId] = true;
    				                    $dsRefs[$refResolvedId] = $refItem;
    				                }
    				            }
    				            if(count($refIds)){
    				                $row["u$key"] = $refIds[0];
    				                if(count($refIds) > 1)
    				                    $set_update[$key]["tList"][$rec] = $refIds;
    				                if(count($refPending))
    				                    $set_update[$key]["tListPending"][$rec] = $refPending;
    				            }
    				        }
    				    if(!isset($dsRefs[$row["u$key"]]))
    						$blocks["_data_col"][$id]["update"][$rec] .= $GLOBALS["STORED_REPS"][$id]["head"][$key].": <s>#".$row["u$key"]."</s> (invalid)<br>";
    					else{
    						$set_update[$key]["t"][$rec] = $row["u$key"];
    						if($new)
    							$set_update[$key]["val"][$rec] = $typ;
    						# We'll show the pre-Update advice: what's added/changed during this UPDATE
    						$preview = ($row["u$key"] > 0 ? "#".$row["u$key"]." " : "(новое) ").$dsRefs[$row["u$key"]];
    						if(isset($set_update[$key]["tList"][$rec])){
    						    $previewParts = array();
    						    foreach($set_update[$key]["tList"][$rec] as $rid)
    						        $previewParts[] = ($rid > 0 ? "#$rid " : "(новое) ").(isset($dsRefs[$rid]) ? $dsRefs[$rid] : "");
    						    $preview = implode(", ", $previewParts);
    						}
    						$blocks["_data_col"][$id]["update"][$rec] .= $GLOBALS["STORED_REPS"][$id]["head"][$key].($new ? ": "
    						        : ": ".$blocks["_data_col"][$id][$names[$key]][$rec]." => ").$preview."<br>";
    					}
					}
					else{
						$set_update[$key]["val"][$rec] = Format_Val($GLOBALS["BT"][$GLOBALS["STORED_REPS"][$id]["base_in"][$key]], $row["u$key"]);
						trace("__ formatted value is ".$set_update[$key]["val"][$rec]);
						trace("__ base type: ".$GLOBALS["BT"][$GLOBALS["STORED_REPS"][$id]["base_in"][$key]]);
						/*
						if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_FORMULA])) # We might have formulas to replace the value
							if($i = array_search($setVal, $GLOBALS["STORED_REPS"][$id][REP_COL_FORMULA])) # Replace the value, if we found the formula
								$set_update[$key]["val"][$rec] = Format_Val($GLOBALS["BT"][$GLOBALS["STORED_REPS"][$id]["base_in"][$key]], $cur_line[$i]);
						*/
						trace("__ formula applied, value is ".$set_update[$key]["val"][$rec]);
						$blocks["_data_col"][$id]["update"][$rec] .= $GLOBALS["STORED_REPS"][$id]["head"][$key].(substr($fields[$key],-4)===".ord"?" (ORD): ":": ");
						if($new)
							$set_update[$key]["t"][$rec] = $GLOBALS["STORED_REPS"][$id]["types"][$key];
						else # Indicate the old Value in the pre-Update advice
							$blocks["_data_col"][$id]["update"][$rec] .= $blocks["_data_col"][$id][$names[$key]][$rec]." => ";

						$blocks["_data_col"][$id]["update"][$rec] .= Format_Val_View($GLOBALS["BT"][$GLOBALS["STORED_REPS"][$id]["base_out"][$key]]
																					, $set_update[$key]["val"][$rec])."<br>";
					}
				}
				if(!isset($ready) && !$progress)	# We still need new IDs links, but no links created this round - no hope
					$ready = 0;	//	die_info("Не могу найти родительский ID");
			}
			unset($ready);
		}
	}
# Execute UPDATEs
    trace("UPDATEs ".(isset($set_update) ? count($set_update) : 0));
    trace("parents ".print_r($GLOBALS["STORED_REPS"]["parents"], TRUE));
	if(isset($set_update) && (isset($_REQUEST["confirmed"])	# We have a confirmation to UPDATE
                    || isset($GLOBALS["STORED_REPS"][$id]["rep_params"]["EXECUTE"]))){
		if(!isset($GLOBALS["STORED_REPS"][$id]["rep_params"]["EXECUTE"]))
		    check();
		foreach($set_update as $key => $value){
    	    trace(" Execute ".count($value["id"]));
			# materialize every pending Ref for this column ONCE before the per-record
			# loop, then remap all placeholder ids in t/tList. This guarantees a single Insert per
			# distinct unknown value across rows (closes the "(новое) черный inserted twice"
			# question) AND ensures the elseif(!isset($value["val"][$n])) UPDATE branch never
			# writes a negative placeholder id to $z.t for existing records.
			if(isset($value["tListPending"])){
				$pendingIdMap = array();
				$insertedByValKey = array();
				foreach($value["tListPending"] as $pendingRec => $pendingEntries){
					foreach($pendingEntries as $placeholder => $pending){
						$placeholder = (int)$placeholder;
						if(isset($pendingIdMap[$placeholder]))
							continue;
						# Case-fold so any stray case variants (defensive — prepare already
						# dedups via _pendingByVal) still collapse to one Insert (issue #2780).
						$pendingValKey = function_exists('mb_strtolower') ? mb_strtolower($pending["val"], 'UTF-8') : strtolower($pending["val"]);
						$valKey = $pending["refOrig"]."\0".$pendingValKey;
						if(isset($insertedByValKey[$valKey])){
							$pendingIdMap[$placeholder] = $insertedByValKey[$valKey];
						}
						else{
							$newId = Insert(1, 1, $pending["refOrig"], $pending["val"], "Insert new Ref by val");
							$insertedByValKey[$valKey] = $newId;
							$pendingIdMap[$placeholder] = $newId;
						}
						$mappedId = $pendingIdMap[$placeholder];
						if(isset($dsRefs[$placeholder]) && !isset($dsRefs[$mappedId]))
							$dsRefs[$mappedId] = $dsRefs[$placeholder];
					}
				}
				if(!empty($pendingIdMap)){
					if(isset($value["t"]))
						foreach($value["t"] as $rec => $tv)
							if(isset($pendingIdMap[(int)$tv]))
								$value["t"][$rec] = $pendingIdMap[(int)$tv];
					if(isset($value["tList"]))
						foreach($value["tList"] as $rec => $tlist)
							foreach($tlist as $tk => $tv)
								if(isset($pendingIdMap[(int)$tv]))
									$value["tList"][$rec][$tk] = $pendingIdMap[(int)$tv];
				}
				unset($value["tListPending"]);
			}
			unset($value["_pendingByVal"]);
			unset($value["_resolvedByVal"]);
			foreach($value["id"] as $i => $n){
        	    trace(" i=$i n=$n key=$key ord[n]=".(isset($value["ord"][$n]) ? $value["ord"][$n] : ""));
                trace("_  The old value for ".$names[$key]." is ".$blocks["_data_col"][$id][$names[$key]][$n]);
                if($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC]&&$GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key]
                        &&$GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$key] == 'abn_URL')
                    $blocks["_data_col"][$id][$names[$key]][$n] = ""; # The old val lost with CURL
                # Replace the old value in the report with the new one
				if(isset($value["ord"][$n]))	# A new record
				{
                    $blocks["_data_col"][$id][$names[$key]][$n] = $value["val"][$n];
				    trace("A new record under ".$value["up"][$n]);
					if(isset($new_id_needed[$value["up"][$n]])) # Fetch the new ID of our parent
						$value["up"][$n] = $new_id_needed[$value["up"][$n]];
					# One row with the prepared value as is: text is never split (issue #5463),
					# a Ref carries its target in t, extra multi-ref targets come from tList
					$items = [$value["val"][$n]];
					$ord = $value["ord"][$n] == 0 ? Calc_Order($value["up"][$n], $value["t"][$n]) : $value["ord"][$n];
					foreach($items as $k => $v){
						if(($k === 0) && isset($new_id_needed[$key."_".$value["new_id"][$n]]))	# Save the new ID in case some Reqs need to know it
							$new_id_needed[$key."_".$value["new_id"][$n]] = Insert($value["up"][$n], $ord++, $value["t"][$n], $v, "INSERT new rec, get ID");
						else
							Insert_batch($value["up"][$n], $ord++, $value["t"][$n], $v, "INSERT new rec ($n)");
						trace("  ref ".$GLOBALS["STORED_REPS"][$id]["ref_typ"][$v]);
						if(($k === 0) && isset($GLOBALS["STORED_REPS"][$id]["ref_typ"][$v])){
							trace("  new ref v=".$value["val"][$n]." t=".$value["t"][$n]." rv=".$dsRefs[$value["val"][$n]]." rt=".$dsRefs[$value["t"][$n]]);
							$blocks["_data_col"][$id][$names[$key]][$n] = $dsRefs[$value["t"][$n]];
						}
    					# issue #2767: fan out the rest of the resolved multi-ref ids as sibling rows
    					if(isset($value["tList"][$n]) && count($value["tList"][$n]) > 1){
							trace("tList in place");
							$displayParts = array($dsRefs[$value["t"][$n]]);
							$extraOrd = Calc_Order($value["up"][$n], $value["val"][$n]);
							foreach(array_slice($value["tList"][$n], 1) as $extraT){
								Insert_batch($value["up"][$n], $extraOrd++, $extraT, $value["val"][$n], "INSERT extra Ref for multi");
								if(isset($dsRefs[$extraT]))
									$displayParts[] = $dsRefs[$extraT];
							}
						}
					}
					Insert_batch("", "", "", "", "Flush Insert new Ref by val");
				}
				elseif(substr($fields[$key],-4)===".ord")
					Exec_sql("UPDATE $z SET ord=".(int)$value["val"][$n]." WHERE id=$i", "UPDATE Ord");
				elseif(isset($value["delete"][$n])){
                    $blocks["_data_col"][$id][$names[$key]][$n] = "";
					Delete($i);
				}
				elseif(!isset($value["val"][$n])){
				    if(($blocks["_data_col"][$id][$names[$key]][$n] !== $dsRefs[$value["t"][$n]]) || isset($curLineOld[$key]) || isset($value["tList"][$n])){
                        $blocks["_data_col"][$id][$names[$key]][$n] = $dsRefs[$value["t"][$n]];
    					Exec_sql("UPDATE $z SET t=".$value["t"][$n]." WHERE id=$i", "UPDATE Ref");
				    }
				}
				elseif(($blocks["_data_col"][$id][$names[$key]][$n] !== $value["val"][$n]) || isset($curLineOld[$key])){
				    if(isset($GLOBALS["STORED_REPS"][$id]["params"][REP_HREFS]) && !isset($GLOBALS["STORED_REPS"]["parents"][$value["val"][$n]]))
                        $blocks["_data_col"][$id][$names[$key]][$n] = "<a target=\"$key\" href=\"/$z/edit_obj/$i\">".$value["val"][$n]."</a>";
                    else
                        $blocks["_data_col"][$id][$names[$key]][$n] = $value["val"][$n];
                    Update_Val($i, Format_Val($GLOBALS["BT"][$GLOBALS["STORED_REPS"][$id]["base_out"][$key]], $value["val"][$n]));
				}
			    else
			        trace(" value not changed: ".$dsRefs[$value["val"][$n]]);
    		}
		}
		unset($set_update);
	}
	Report_tx_commit($id);
# Format the Totals values according to their type
	if(isset($blocks["col_totals"][$id]))
		foreach($blocks["col_totals"][$id] as $key => $value)
			{
				$k = array_search($key, $GLOBALS["STORED_REPS"][$id]["names"]);
				if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_TOTAL][$k]))
    				if(strtoupper($GLOBALS["STORED_REPS"][$id][REP_COL_TOTAL][$k]) == "AVG")
    					$value = $value / $GLOBALS["STORED_REPS"][$id]["rownum"];
    			if(isset($GLOBALS["STORED_REPS"][$id]["base_out"][$k]))
    				$blocks["col_totals"][$id][$key] = Format_Val_View($GLOBALS["BT"][$GLOBALS["STORED_REPS"][$id]["base_out"][$k]], $value);
    			else
    			    $blocks["col_totals"][$id][$key] = $value;
    			if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$k]))
    				if($GLOBALS["STORED_REPS"][$id][REP_COL_FUNC][$k] == "COUNT")
    					$blocks["col_totals"][$id][$key] = Format_Val_View($GLOBALS["BT"]["NUMBER"], $value);
			}
	if((isApi() || isset($args["json"])) && ($GLOBALS["GLOBAL_VARS"]["action"] == "report") && empty($GLOBALS["MASK_REPORT"]))
	{
	    if(isset($_REQUEST["JSON_DATA"])){
    		foreach($GLOBALS["STORED_REPS"][$id]["head"] as $key => $value)
        	    if(isset($field_names[$key])) # Only those values selected
        		    $json[$value] = count($blocks["_data_col"][$id]) ? array_shift($blocks["_data_col"][$id]) : "";
	    }
	    elseif(isset($_REQUEST["JSON_HR"])){
	        reset($blocks["_data_col"][$id]);
            $i = key($blocks["_data_col"][$id]);
	        var_dump($GLOBALS["STORED_REPS"]);
	        var_dump($GLOBALS["STORED_REPS"][$id]);
    		foreach($blocks["_data_col"][$id][$i] as $key => $value){
		        echo("\n$key ");
        		foreach($GLOBALS["STORED_REPS"][$id]["types"] as $k => $v){
        		    echo $blocks["_data_col"][$id][$GLOBALS["STORED_REPS"][$id]["head"][$k]][$key]."($v)";
        		    if(isset($GLOBALS["STORED_REPS"]["parents"][$v]))
        		        echo(" req of ".$GLOBALS["STORED_REPS"]["parents"][(int)$v].", ");
        		    elseif(isset($GLOBALS["STORED_REPS"][$id]["PARENT"][$v])){
        		        echo(" arr of ".$GLOBALS["STORED_REPS"][$id]["PARENT"][$v].", ");
        		    }
        		    else{
        		        $json[$key][$GLOBALS["STORED_REPS"][$id]["head"][$k]]=$blocks["_data_col"][$id][$GLOBALS["STORED_REPS"][$id]["head"][$k]][$key];
        		        echo(" is parent, ");
        		    }
        		}
    		}
	        var_dump($json);
	    }
	    elseif(isset($_REQUEST["JSON_CR"])){
    	    $i = 0;
    	    switch ($GLOBALS["STORED_REPS"][$id]["base_out"][$key]){
    	        case "NUMBER":
    	        case "SIGNED":
    	            $type = "number";
    	            break;
    	        default:
    	            $type = "string";
    	    }
    		foreach($GLOBALS["STORED_REPS"][$id]["head"] as $key => $value)
        	    if(isset($field_names[$key])) # Only those values selected
        		{
        		    $json["columns"][$i]["id"] = $GLOBALS["STORED_REPS"][$id]["columns"][$key];
        		    $json["columns"][$i]["name"] = $value;
        		    $json["columns"][$i]["type"] = $type;
        		    $i++;
        		}
    	    $i = 0;
    	    if(count($blocks["_data_col"][$id]))
    	        reset($blocks["_data_col"][$id]);
                $i = key($blocks["_data_col"][$id]);
        		foreach($blocks["_data_col"][$id][$i] as $key => $value){
            		foreach($GLOBALS["STORED_REPS"][$id]["head"] as $k => $v)
                	    if(isset($field_names[$k])) # Only those values selected
                		    $json["rows"][$key][$GLOBALS["STORED_REPS"][$id]["columns"][$k]] = $blocks["_data_col"][$id][$v][$key];
        		}
		    $json["totalCount"] = count($blocks["_data_col"][$id][$i]);
		    die(json_encode($json));
	    }
	    elseif(isset($_REQUEST["JSON_KV"])){
	        # Expose query identity so callers can match panel queries to row formulas (issue 2718).
	        # Name is rawurlencoded — header values are nominally ASCII; client must decodeURIComponent.
	        header("X-Query-Id: ".$id);
	        header("X-Query-Name: ".rawurlencode($GLOBALS["STORED_REPS"][$id]["header"]));
	        header("Access-Control-Expose-Headers: X-Query-Id, X-Query-Name");
    	    $json = "[ ";
    	    if(count($blocks["_data_col"][$id]))
    	        reset($blocks["_data_col"][$id]);
                $i = key($blocks["_data_col"][$id]);
        		foreach($blocks["_data_col"][$id][$i] as $key => $value){
            		foreach($GLOBALS["STORED_REPS"][$id]["head"] as $k => $v)
                	    if(isset($field_names[$k])) # Only those values selected
                		    $temp[$v] = $blocks["_data_col"][$id][$v][$key];
                	$json .= json_encode($temp, JSON_UNESCAPED_UNICODE).",";
        		}
    		api_dump(substr($json,0,-1)."]", $GLOBALS["STORED_REPS"][$id]["header"].".json");
	    }
	    else{
    	    $i = 0;
    		foreach($GLOBALS["STORED_REPS"][$id]["head"] as $key => $value)
        	    if(isset($field_names[$key])) # Only those values selected
        		{
        		    $origType = $GLOBALS["STORED_REPS"][$id]["types"][$key];
        			$GLOBALS["STORED_REPS"][$id]["last_res"][$value] = count($blocks["_data_col"][$id]) ? array_shift($blocks["_data_col"][$id]) : "";
        		    $json["columns"][$i]["id"] = $GLOBALS["STORED_REPS"][$id]["columns"][$key];
        		    $json["columns"][$i]["type"] = $origType;
        		    $json["columns"][$i]["format"] = $GLOBALS["STORED_REPS"][$id]["base_out"][$key];
        		    $json["columns"][$i]["name"] = $value;
        		    if($origType > 0){
            		    if(isset($GLOBALS["STORED_REPS"]["parents"][$origType])){
                		    if($isArr = isArray($id, $GLOBALS["STORED_REPS"]["parents"][$origType])){
                		        if(Check_Grant($isArr, $origType, "WRITE", FALSE))
                    		        $json["columns"][$i]["granted"] = 1;
                		    }
                		    elseif(Check_Grant($GLOBALS["STORED_REPS"]["parents"][$origType], $origType, "WRITE", FALSE))
                    		    $json["columns"][$i]["granted"] = 1;
            		    }
            		    elseif($isArr = isArray($id, $origType)){
        		            trace("Check_Grant($isArr, ".$GLOBALS["STORED_REPS"][$id]["arrays"][$isArr][$origType].")="
        		                .Check_Grant($isArr, $GLOBALS["STORED_REPS"][$id]["arrays"][$isArr][$origType], "WRITE", FALSE));
            		        if(Check_Grant($isArr, $GLOBALS["STORED_REPS"][$id]["arrays"][$isArr][$origType], "WRITE", FALSE))
                		        $json["columns"][$i]["granted"] = 1;
            		    }
            		    elseif(Check_Grant($origType, 0, "WRITE", FALSE))
                		    $json["columns"][$i]["granted"] = 1;
        		    }
        		    if(isset($GLOBALS["STORED_REPS"][$id]["ref_typ"][$origType])){
            		    $json["columns"][$i]["ref"] = 1;
            		    $json["columns"][$i]["orig"] = $GLOBALS["STORED_REPS"][$id]["ref_typ"][$origType];
					}
					$i++;
				}
    	    $i = 0;
        	foreach($GLOBALS["STORED_REPS"][$id]["last_res"] as $rs)
    		    $json["data"][$i++] = $rs;
    	    $i = 0;
        	if(isset($blocks["col_totals"][$id]))
        	    foreach($blocks["col_totals"][$id] as $v){
					if(isset($json["columns"][$i]))
						$json["columns"][$i]["totals"] = $v;
					$i++;
				}
			$json["header"] = $GLOBALS["STORED_REPS"][$id]["header"];
	    }
		api_dump(json_encode($json, JSON_UNESCAPED_UNICODE), $GLOBALS["STORED_REPS"][$id]["header"].".json");
	}
# Remember the last result
	$GLOBALS["STORED_REPS"][$id]["last_res"] = $blocks["_data_col"][$id];
	if(isset($blocks["col_totals"][$id]))
    	$GLOBALS["STORED_REPS"][$id]["last_totals"] = $blocks["col_totals"][$id];
}
# Issue #5261: галка InTransaction (BOOLEAN) у Запроса — выборка и все её изменения (SET, создание,
# удаление) идут одной транзакцией. Реквизит ищется по имени термина в rep_params, не по id: если в базе
# такого термина или реквизита у Запроса нет, запрос работает как раньше. Вложенный запрос внутри уже
# открытой транзакции свою не открывает и не фиксирует — фиксирует тот, кто открыл.
function Report_tx_begin($id){
	if(isset($GLOBALS["REPORT_TX"]) || !isset($GLOBALS["STORED_REPS"][$id]["rep_params"]["InTransaction"]))
		return FALSE;
	# #5265: галка действует только на запрос на изменение — есть «Присвоить» и вызов применяет изменения
	# (то же условие, что у блока Execute UPDATEs); чистая выборка и превью без confirmed идут без транзакции
	if(!isset($GLOBALS["STORED_REPS"][$id][REP_COL_SET])
			|| !(isset($_REQUEST["confirmed"]) || isset($GLOBALS["STORED_REPS"][$id]["rep_params"]["EXECUTE"])))
		return FALSE;
	$flag = trim((string)$GLOBALS["STORED_REPS"][$id]["rep_params"]["InTransaction"]);
	if(Boolean_Store_Val($flag) !== "1")	# issue #5442: "-1" (нет), "0" и пусто — без транзакции
		return FALSE;
	if(!mysqli_begin_transaction($GLOBALS["connection"]))
		die_info("Couldn't start the transaction for report #$id ".mysqli_error($GLOBALS["connection"]));
	$GLOBALS["REPORT_TX"] = $id;
	trace("BEGIN transaction for report $id");
	return TRUE;
}
function Report_tx_commit($id){
	if(!isset($GLOBALS["REPORT_TX"]) || ($GLOBALS["REPORT_TX"] !== $id))
		return FALSE;
	unset($GLOBALS["REPORT_TX"]);
	if(!mysqli_commit($GLOBALS["connection"]))
		die_info("Couldn't commit the transaction for report #$id ".mysqli_error($GLOBALS["connection"]));
	Ws_tx_end(TRUE);	# #5269: зафиксированные изменения — подписчикам
	trace("COMMIT transaction for report $id");
	return TRUE;
}
# crm#5892: транзакция записи — проверка перед записью ($tag "check"), пакет _m_batch?tx=1 ("batch") и
# импорт файла DATA с tx=1 ("import").
# Признак тот же, что у запроса с InTransaction (REPORT_TX): отказ (my_die) откатывает, вложенный запрос
# свою транзакцию не открывает, изменения уходят подписчикам после фиксации. Фиксирует
# Report_tx_commit($tag). Транзакция уже открыта (операция пакета с tx=1) — FALSE, работаем в ней.
# Выход без my_die (exit в обработчике) — откат при завершении запроса.
function Write_tx_begin($tag){
	if(isset($GLOBALS["REPORT_TX"]))
		return FALSE;
	if(!mysqli_begin_transaction($GLOBALS["connection"]))
		die_info("Couldn't start the write transaction ".mysqli_error($GLOBALS["connection"]));
	$GLOBALS["REPORT_TX"] = $tag;
	if(empty($GLOBALS["WRITE_TX_GUARD"])){
		$GLOBALS["WRITE_TX_GUARD"] = TRUE;
		register_shutdown_function(function(){
			if(isset($GLOBALS["REPORT_TX"]) && in_array($GLOBALS["REPORT_TX"], array("check", "batch", "import"), TRUE))
				Report_tx_rollback();
		});
	}
	trace("BEGIN write transaction $tag");
	return TRUE;
}
# Отказ посреди запроса: откатить всё, что запрос успел записать. Обычный выход (die) откатывает и сам —
# незафиксированная транзакция пропадает с закрытием соединения; явный откат нужен, когда PHP
# продолжает работу (ошибка операции пакета ловится и пакет идёт дальше).
function Report_tx_rollback(){
	if(!isset($GLOBALS["REPORT_TX"]))
		return FALSE;
	trace("ROLLBACK transaction for report ".$GLOBALS["REPORT_TX"]);
	Ws_tx_end(FALSE);	# #5269: откаченное подписчикам не уходит
	unset($GLOBALS["REPORT_TX"]);
	@mysqli_rollback($GLOBALS["connection"]);
	return TRUE;
}
function isArray($id, $i){
    foreach($GLOBALS["STORED_REPS"][$id]["arrays"] as $k => $arrs)
        foreach($arrs as $orig => $arr)
            if($orig == $i)
                return $k;
    return FALSE;
}
function build_post_fields($data){
    $dataArray = Array();
    $i = 0;
    $tmp = explode("&", $data);
    foreach($tmp as $value){
        $v = mb_substr($value, strpos($value, "=")+1);
        if(substr($v, 0, 1) === "@"){
            $v = substr($v, 1);
            $ftmp = explode("/", $v);
            $ftmp = array_pop($ftmp);
            if(strpos($v, "/".UPLOAD_DIR) === 0){
                $v = substr($v, 1);
                if(!file_exists($v))
                    die("File not found $v");
                $v = curl_file_create($v, '', $ftmp);
            }
            else{
                if(strtolower(substr($v, 0, 4)) !== "http")
                    die("Forbidden path $v, use http(s) or /".UPLOAD_DIR);
                $localTemp = "tmp_".($i++)."_".$GLOBALS["GLOBAL_VARS"]["user_id"];
                file_put_contents(UPLOAD_DIR.$localTemp, file_get_contents($v));
                $v = curl_file_create(UPLOAD_DIR.$localTemp, '', $ftmp);
            }
        }
        $dataArray[mb_substr($value, 0, strpos($value, "="))] = $v;
    }
    trace("dataArray ".print_r($dataArray, true));
    return $dataArray;
}
# Issue #3308: проверка, что хост ссылки указывает на публичный адрес (защита от SSRF).
# Резолвим имя в IP и отбраковываем приватные/служебные/loopback/link-local адреса,
# чтобы через прокси нельзя было ходить во внутреннюю сеть сервера.
function fetchUrlHostIsPublic($host){
    if(!is_string($host) || $host === "")
        return false;
    if(filter_var($host, FILTER_VALIDATE_IP))
        $ips = array($host);
    else{
        $ips = @gethostbynamel($host);
        if($ips === false || count($ips) === 0)
            return false;
    }
    foreach($ips as $ip)
        if(!filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE))
            return false; # приватный/служебный адрес — запрещаем
    return true;
}
# Issue #3308: безопасное серверное скачивание файла по ссылке для рабочего места
# templates/upload.html (обход CORS). Только http(s); каждый редирект проверяется
# повторно на SSRF; ограничение размера и таймаут. Возвращает строку-содержимое
# или false при ошибке.
function fetchUrlSafe($url, $maxBytes = 10485760, $timeout = 15){
    $redirects = 0;
    while(true){
        if(!is_string($url) || !preg_match('#^https?://#i', $url))
            return false;
        $host = parse_url($url, PHP_URL_HOST);
        if(!fetchUrlHostIsPublic($host))
            return false;
        if(!function_exists("curl_init")){
            # Запасной путь без curl: редиректы выключены (их некому перепроверить).
            $ctx = stream_context_create(array("http" => array(
                "timeout" => $timeout, "follow_location" => 0, "user_agent" => "Integram",
            )));
            $data = @file_get_contents($url, false, $ctx, 0, $maxBytes + 1);
            if($data === false)
                return false;
            return strlen($data) > $maxBytes ? false : $data;
        }
        $ch = curl_init($url);
        curl_setopt_array($ch, array(
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => false,   # редиректы ведём вручную с повторной проверкой хоста
            CURLOPT_CONNECTTIMEOUT => $timeout,
            CURLOPT_TIMEOUT        => $timeout,
            CURLOPT_PROTOCOLS      => CURLPROTO_HTTP | CURLPROTO_HTTPS,
            CURLOPT_USERAGENT      => "Integram",
            CURLOPT_HEADER         => false,
            CURLOPT_NOPROGRESS     => false,
            CURLOPT_BUFFERSIZE     => 16384,
            CURLOPT_PROGRESSFUNCTION => function($ch, $dlTotal, $dlNow, $ulTotal, $ulNow) use ($maxBytes){
                return ($dlTotal > $maxBytes || $dlNow > $maxBytes) ? 1 : 0; # прерываем при превышении размера
            },
        ));
        $data = curl_exec($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $redir = curl_getinfo($ch, CURLINFO_REDIRECT_URL);
        curl_close($ch);
        if($data === false)
            return false;
        if($code >= 300 && $code < 400 && $redir){
            if(++$redirects > 5)
                return false;
            $url = $redir;
            continue; # повторно проверяем новый адрес на SSRF
        }
        return strlen($data) > $maxBytes ? false : $data;
    }
}
# #1036: адрес колонки abn_URL отчёта и коннектора _connect — только http(s) на публичный хост.
# Иначе сервер по просьбе владельца базы читает метаданные облака (169.254.169.254, ключи
# сервисного аккаунта), 127.0.0.1 и внутреннюю сеть, а ответ отдаёт в ячейке отчёта.
function Report_url_allowed($url){
    if(!is_string($url) || !preg_match('#^https?://#i', $url))
        return false;
    return fetchUrlHostIsPublic(parse_url($url, PHP_URL_HOST));
}
# #1036: curl_exec с редиректами вручную — каждый новый адрес проходит Report_url_allowed
# (автоматический FOLLOWLOCATION увёл бы запрос с публичного хоста во внутреннюю сеть).
# 301/302/303 продолжаются GET-ом, как это делает браузер и сам curl.
function Report_curl_exec($ch, $url, $maxRedirects = 5){
    curl_setopt($ch, CURLOPT_FOLLOWLOCATION, false);
    curl_setopt($ch, CURLOPT_PROTOCOLS, CURLPROTO_HTTP | CURLPROTO_HTTPS);
    for($i = 0; ; $i++){
        curl_setopt($ch, CURLOPT_URL, $url);
        $res = curl_exec($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $redir = curl_getinfo($ch, CURLINFO_REDIRECT_URL);
        if($res === false || $code < 300 || $code >= 400 || !$redir)
            return $res;
        if($i >= $maxRedirects || !Report_url_allowed($redir))
            return "Redirect is not allowed";
        if($code == 301 || $code == 302 || $code == 303){
            curl_setopt($ch, CURLOPT_CUSTOMREQUEST, null);
            curl_setopt($ch, CURLOPT_HTTPGET, true);
        }
        $url = $redir;
    }
}
# #1036: адрес вызова коннектора — его URL плюс параметры запроса, кроме учётных данных
# Интеграма: токен и xsrf пользователя не уходят на внешний хост (token passthrough).
function Connect_url($base, $params){
    $url = "";
    foreach($params as $k => $v)
        if(!in_array(strtolower($k), array("token", "secret", "_xsrf", "xsrf", "jwt", "pwd", "password"), true))
            $url .= "&$k=$v";
    return $base . (strpos($base, "?") ? "&" : "?") . substr($url, 1);
}
function getJsonVal($jsonKey, $val){
    $seek=TRUE;
    if((strlen($jsonKey) > 0) && (mb_strpos(strtoupper($val), strtoupper($jsonKey)) !== FALSE)){
        $tmp = json_decode($val);
        if(isset($tmp->$jsonKey))
            if(is_array($tmp->$jsonKey))
                return json_encode($tmp->$jsonKey, JSON_UNESCAPED_UNICODE);
        $tmp = json_decode($val, TRUE);
        trace(" getJsonVal ($jsonKey) ".print_r($tmp, TRUE));
        array_walk_recursive($tmp, function ($v, $k) use (&$val, &$jsonKey, &$seek){
            trace(" getJsonVal $k");
            if($seek && ($k === $jsonKey)){
                trace(" getJsonVal found $jsonKey");
                $seek = FALSE;
                return $val = $v;
            }
        });
    }
    return $val;
}
function checkJson($jsonKey, $val){
    $tmp = json_decode($val, TRUE);
    array_walk_recursive($tmp, function ($v, $k) use (&$val, &$jsonKey){
        if($k === $jsonKey)
            return $val = $v;
    });
    return $val;
}
function Slash_semi($str)
{
	return str_replace("\;", "\$L3sH", $str);
}
function UnSlash_semi($str)
{
	return str_replace("\$L3sH", ";", $str);
}
function Download_send_headers($filename)
{ 
# force download
	header("Content-Type: application/force-download");
	header("Content-Type: application/octet-stream");
	header("Content-Type: application/download");
# disposition / encoding on response body
	header("Content-Disposition: attachment;filename={$filename}");
	header("Content-Transfer-Encoding: binary");
    header("Content-Type: text/html; charset=UTF-8");
}
function FetchAlias($attr, $orig){
	return FieldAttrsAlias($attr, $orig);
}
function sendJsonHeaders($filename){
# force download
	header("Content-Type: application/json; charset=UTF-8");
# disposition / encoding on response body
	header("Content-Disposition: attachment;filename=".rawurlencode($filename));
	header("Content-Transfer-Encoding: binary");
}
function ResolveType($typ)
{
	global $z;
	# Имя приехало из файла экранированным, а разбор строки заменил экранированные разделители
	# маркерами. В базе имя лежит как есть, поэтому и ищется, и вставляется оно снятым.
	$name = ImportDbName($typ[1]);
	$data_set = Exec_sql("SELECT id FROM $z WHERE val='".addslashes($name)."' AND up=0 AND t=".$GLOBALS["BT"][$typ[2]], "Seek Typ");
	if($row = mysqli_fetch_array($data_set))
	{
	    $id = $row["id"];
	    constructHeader($id);
	}
	else # No analogue, register the new one
	{
	    $id = Insert(0, (isset($typ[3])?"1":"0"), $GLOBALS["BT"][$typ[2]], $name, "Insert type substitute");
	    # Заголовок собирается так же, как его собирает constructHeader: имя экранировано,
	    # базовый тип — ИМЕНЕМ, иначе заголовки местного и загружаемого типа не сравнить.
    	$GLOBALS["local_struct"][$id][0] = "$id:".MaskDelimiters($name).":".$typ[2].(isset($typ[3])?":unique":"");
	}
	if($id != $typ[0])
	{
    	$GLOBALS["local_struct"]["subst"][$typ[0]] = $id;
    	trace("Substitute for ".$typ[0]." - ".$typ[1]." is $id");
	}
	return $id;
}
function CheckSubst($i)
{
    if(isset($GLOBALS["local_struct"]["subst"]))
        if(isset($GLOBALS["local_struct"]["subst"][$i]))
            return $GLOBALS["local_struct"]["subst"][$i];
    return $i;
}
function CheckObjSubst($i)
{
    if(isset($GLOBALS["obj_subst"]))
        if(isset($GLOBALS["obj_subst"][$i]))
            return $GLOBALS["obj_subst"][$i];
    return $i;
}
# Базовый тип записи $t - из кэша constructHeader, при первом входе из базы (issue #5095)
function ImportTypeBase($t)
{
	global $z;
	if(isset($GLOBALS["base"][$t]))
		return $GLOBALS["base"][$t];
	$row = mysqli_fetch_array(Exec_sql("SELECT t FROM $z WHERE id=$t", "Get type base"));
	return $GLOBALS["base"][$t] = $row ? (string)$row["t"] : "0";
}
function maskCsvDelimiters($v){
    if(strpos($v,"\"") !== false)
        return "\"".str_replace("\"","\"\"",$v)."\"";
    elseif(strpos($v,";") !== false)
        return "\"".$v."\"";
    return $v;
}
# Меню роли (блок MyRoleMenu) отбирается по записи текущего пользователя, а у суперпользователя
# (вход по ADMINHASH) записи нет, user_id=0 — показываем ему меню роли admin (issue #5173).
# Явно выбранную роль (FR_RoleID из настройки меню) не перекрываем.
# Имя блока сравниваем без учёта регистра: из шаблона оно приходит как «myrolemenu».
function Superuser_role_menu_request($block_name)
{
    $gv = isset($GLOBALS["GLOBAL_VARS"]) ? $GLOBALS["GLOBAL_VARS"] : array();
    if((strtolower($block_name) !== "myrolemenu") || isset($_REQUEST["FR_RoleID"]))
        return;
    if(!isset($gv["user"]) || ($gv["user"] !== "admin") || !isset($gv["user_id"]) || ((string)$gv["user_id"] !== "0"))
        return;
    $_REQUEST["FR_RoleID"] = !empty($gv["role_id"]) ? $gv["role_id"] : ADMINROLE;
}
# Раскладка меню базы для main.html (issue #5221): одно слово top|left|auto в файле
# templates/custom/{db}/_menu_layout.html. Нет файла или иное содержимое — пусто, main.html
# показывает левое меню. Значение уходит в шаблон как {_global_.menu_layout}.
function Menu_layout_setting()
{
    global $z;
    if(!preg_match("/^[A-Za-z0-9_]+$/", (string)$z))
        return "";
    $file = $_SERVER["DOCUMENT_ROOT"]."/templates/custom/$z/_menu_layout.html";
    if(!is_file($file))
        return "";
    $v = strtolower(trim(str_replace(pack("CCC", 0xef, 0xbb, 0xbf), "", (string)file_get_contents($file, FALSE, NULL, 0, 64))));
    return in_array($v, array("top", "left", "auto"), TRUE) ? $v : "";
}
# #5798: offline-снапшот роли — GET /{db}/snapshot, ответ всегда JSON (case "snapshot"
# рядом с metadata, признак API ставит Api_always_json_mark). Сбор повторяет выдачу metadata
# (тот же SQL и классификация строк case "metadata"): meta — только таблицы с флагом offline в
# self-descriptor (команда _d_offline, PR #5815); rows — все записи роли offline-таблиц и целей
# их ссылок (справочники целиком, тоже без пагинации) — i/u/o и r: r[0] главное значение, r[k] —
# значение колонки meta.reqs[k-1] (Snapshot_row_values); count — полное число видимых роли строк.
# Маски строк роли (GRANTS["mask"]) — та же проверка, что Rec_masks_denial на чтение (python2node#1008,
# #5462), одним проходом по таблице (Snapshot_masks_denied, Snapshot_parents_denied); таблица
# без READ или BARRED — исключается из rows молча, ответ не роняется (прецедент roles.md:236,
# #5786); menu — пункты меню роли из таблицы 151 (name/url 153/icon 391/params 158, подчинены
# роли через up); чужую роль (FR_RoleID) и меню роли admin суперпользователю (#5173) выбирает
# только администратор базы. Маркер offline в параметрах пункта (t158) парсится в поле offline
# пункта menu[] (#5798).
function Menu_offline_marked($val)
{
	return preg_match('/(^|[;\s])offline=1($|[;\s])/', (string)$val) === 1;
}
function Snapshot_build($db, $grants, $light = FALSE)
{
	global $z;
	if(!defined("SNAPSHOT_ROW_LIMIT")) define("SNAPSHOT_ROW_LIMIT", 5000);	# v1: потолок строк на таблицу, count при этом полный
	if(!defined("MENU")) define("MENU", 151);	# меню роли и его реквизиты: docs/kb/roles.md:24
	if(!defined("MENU_URL")) define("MENU_URL", 153);
	if(!defined("MENU_ICON")) define("MENU_ICON", 391);
	if(!defined("MENU_PARAMS")) define("MENU_PARAMS", 158);
	if(!isset($GLOBALS["blocks"])) $GLOBALS["blocks"] = array();	# маски: Construct_WHERE заглядывает в blocks для значений с точкой
	$GLOBALS["GRANTS"] = $grants;
	$GLOBALS["SNAPSHOT_MASKS"] = array();	# таблица => [id записи вне масок роли => TRUE]

	# 1) Тот же сбор, что у case "metadata": таблицы и реквизиты одним запросом
	$data_set = Exec_sql("SELECT obj.id, obj.up, obj.t, obj.ord uniq, obj.val, req.id req_t, req.t ref_id, refs.id ref, req.val attrs, req.ord
					, CASE WHEN refs.id IS NULL THEN typs.t ELSE refs.t END base_typ
					, CASE WHEN req.t=1 THEN req.val WHEN refs.id IS NULL THEN typs.val ELSE refs.val END req_val
					, CASE WHEN arrs.id IS NULL THEN NULL ELSE typs.id END arr_id
				FROM $z obj
                    LEFT JOIN $z req ON req.up=obj.id
                    LEFT JOIN $z typs ON typs.id=req.t AND req.t!=1
                    LEFT JOIN $z refs ON refs.id=typs.t AND refs.t!=refs.id
                    LEFT JOIN $z arrs ON refs.id IS NULL AND arrs.up=typs.id AND arrs.ord=1
			WHERE obj.up=0 AND obj.id!=obj.t AND obj.t!=0
		ORDER BY obj.id, req.ord", "Snapshot: tables and reqs");
	$data = $data_set->fetch_all(MYSQLI_ASSOC);
	$tableAttrs = $reqsUsed = $refsBy = array();
	foreach($data as $row)	# классификация строк — как в case "metadata"
	    if(!is_null($row["ref_id"]) && $row["ref_id"] === $row["id"] && !$row["ord"])	# self-descriptor таблицы (ord=0)
	        $tableAttrs[$row["id"]] = $row["attrs"];
	    elseif(!is_null($row["ref_id"]))
	        $reqsUsed[$row["ref_id"]] = $row["id"];
	    elseif((int)$row["t"] > 17)
	        $refsBy[$row["t"]] = $row["id"];
	$meta = $rows = $menu = $verOf = array();	# $verOf (#5835): иначе при пустом снапшоте ver — null
	$refOwners = array();	# цель ссылки => offline-таблицы, которые на неё ссылаются
	$offlineIds = array();
	$offlineN = array();	# offline_n таблицы: «последние N записей» в снапшоте, 0 = все (#5798)
	$skipped = array();	# не-offline таблицы: строки этих obj дальше не рассматриваем
	foreach($data as $row){	# построчно, как в case "metadata": obj.id едет на всех joined-строках
	    if(($row["id"] === $row["t"]) || ($row["up"] !== "0"))
		    die("Invalid Term id ".$row["id"]);	# тот же страж, что у metadata
	    $selfDesc = !is_null($row["ref_id"]) && $row["ref_id"] === $row["id"] && !$row["ord"];
	    if(isset($skipped[$row["id"]]))	# реквизиты не-offline таблицы снапшоту не нужны
		    continue;
	    if(!$selfDesc && !$row["ord"] && isset($reqsUsed[$row["id"]]))	# тип, занятый реквизитом, — не таблица
		    continue;
	    if((int)$row["t"] > 17)	# тип ссылки — не таблица
		    continue;
	    if(!isset($meta[$row["id"]])){	# первая строка таблицы: офлайн-гейт
		    $tblAttrs = isset($tableAttrs[$row["id"]]) ? (string)$tableAttrs[$row["id"]] : "";
		    $parsed = FieldAttrsParse($tblAttrs);
		    if(!FieldAttrsBool(isset($parsed["offline"]) ? $parsed["offline"] : FALSE)){
			    $skipped[$row["id"]] = TRUE;
			    continue;
		    }
		    $offlineIds[(int)$row["id"]] = TRUE;
		    $offlineN[(int)$row["id"]] = min(SNAPSHOT_ROW_LIMIT, max(0, (int)(isset($parsed["offline_n"]) ? $parsed["offline_n"] : 0)));
		    $granted = isset($grants[$row["id"]]) ? (string)$grants[$row["id"]]
			    : (isset($grants[1]) ? (string)$grants[1] : "");
		    $tbl = array("id" => (int)$row["id"], "up" => (int)$row["up"], "type" => (int)$row["t"]
			    , "val" => (string)$row["val"], "unique" => (int)$row["uniq"]);
		    if($granted !== "") $tbl["granted"] = $granted;
		    if(isset($refsBy[(int)$row["id"]])) $tbl["referenced"] = (int)$refsBy[(int)$row["id"]];
		    if(strlen($tblAttrs)) $tbl["attrs"] = $tblAttrs;
		    $tbl["field_attrs"] = FieldAttrsPublic($tblAttrs);
		    $tblAlias = FieldAttrsAlias($tblAttrs, "");
		    if($tblAlias !== "") $tbl["alias"] = $tblAlias;
		    if(isset($grants["EXPORT"][(int)$row["id"]]) || isset($grants["EXPORT"][1])) $tbl["export"] = "1";
		    if(isset($grants["DELETE"][(int)$row["id"]]) || isset($grants["DELETE"][1])) $tbl["delete"] = "1";
		    $tbl["reqs"] = array();
		    $meta[(int)$row["id"]] = $tbl;
	    }
	    if($selfDesc)	# self-descriptor не колонка
		    continue;
	    if(isset($grants[$row["req_t"]]) && ($grants[$row["req_t"]] === "BARRED"))
		    continue;	# BARRED-колонка скрыта, как в metadata (docs/kb/roles.md:76)
	    $entry = array("num" => (int)$row["ord"], "id" => (int)$row["req_t"], "val" => (string)$row["req_val"]
		    , "orig" => (int)($row["ref"] ? $row["ref"] : $row["ref_id"])
		    , "type" => (string)($row["base_typ"] ?? "1"));
	    if($row["arr_id"]) $entry["arr_id"] = (int)$row["arr_id"];
	    if($row["ref"]){ $entry["ref"] = (int)$row["ref"]; $entry["ref_id"] = (int)$row["ref_id"]; }
	    $entry["attrs"] = (string)$row["attrs"];
	    $entry["field_attrs"] = FieldAttrsPublic($row["attrs"]);
	    if(isset($grants[$row["req_t"]])) $entry["granted"] = (string)$grants[$row["req_t"]];
	    $meta[(int)$row["id"]]["reqs"][] = $entry;
	    if($row["ref"]) $refOwners[(int)$row["ref"]][(int)$row["id"]] = TRUE;
	}

	# 2) rows: offline-таблицы + цели их ссылок — все записи роли, без пагинации, с масками.
	# offline_n (#5798): offline-таблица отдаёт только последние N записей (по id — порядок
	# создания; зажато потолком SNAPSHOT_ROW_LIMIT); count при этом полный. Офлайн-справочник
	# тоже режется своим N — недостающие записи донесённые связью (2в), не-offline справочники
	# целиком.
	$read = $offlineIds;
	foreach($refOwners as $tid => $owners)
	    $read[$tid] = TRUE;
	# ссылочные колонки таблицы: позиция в r[] (главное значение — 0) => таблица-цель (для донесения связей)
	$colRef = array();
	$maskedOf = $deniedOf = $parentsDeniedOf = $countOf = $listOf = array();	# по таблице: маски, записи вне масок, count, список [up, ord, val]
	foreach($meta as $tid => $tbl)
	    foreach($tbl["reqs"] as $k => $req)
		    if(isset($req["ref"]) && !isset($req["arr_id"]))
			    $colRef[$tid][$k + 1] = (int)$req["ref"];
	foreach(array_keys($read) as $tid){
		$lvl = Grant_1level($tid);
		if(($lvl === FALSE) || ($lvl === "BARRED"))
			continue;	# нет READ у роли — таблицы в данных нет, клиент получит пустоту молча (roles.md:236)
		$maskedOf[$tid] = (isset($GLOBALS["GLOBAL_VARS"]["user"]) && ($GLOBALS["GLOBAL_VARS"]["user"] != "admin") && !empty($GLOBALS["GRANTS"]["mask"]));
		$deniedOf[$tid] = $parentsDeniedOf[$tid] = array();
		if($maskedOf[$tid]){	# запись вне масок роли не читается и по id (#1008, #5462) — одним проходом по таблице
			if(!isset($GLOBALS["SNAPSHOT_MASKS"][$tid]))
				$GLOBALS["SNAPSHOT_MASKS"][$tid] = Snapshot_masks_denied($tid);
			$deniedOf[$tid] = $GLOBALS["SNAPSHOT_MASKS"][$tid];
			$parents = array();
			$data_set = Exec_sql("SELECT DISTINCT up FROM $z WHERE t=$tid AND up>1", "Snapshot: parents of $tid");
			while($row = mysqli_fetch_array($data_set))
				$parents[] = (int)$row["up"];
			if(count($parents))
				$parentsDeniedOf[$tid] = Snapshot_parents_denied($parents);	# подчинённая запись наследует маски родителя
		}
			$count = 0; $list = array(); $ord = array();
		$verOf[$tid] = array(0, 0, 0);	# ключ ver есть у каждой таблицы с READ, пустая — нули (#5798)
		$nCut = isset($offlineN[$tid]) ? (int)$offlineN[$tid] : 0;
		if($nCut > 0){
			# «последние N по дате»: count — полным прогулом без хранения, список — DESC LIMIT N
			$data_set = Exec_sql("SELECT vals.id, vals.t, vals.val, vals.up, vals.ord val_ord FROM $z vals WHERE vals.t=$tid AND vals.t!=vals.up AND vals.up!=0 ORDER BY vals.id"
				, "Snapshot: rows of $tid");
			while($row = mysqli_fetch_array($data_set)){
				if(isset($deniedOf[$tid][(int)$row["id"]]) || isset($parentsDeniedOf[$tid][(int)$row["up"]]))
					continue;	# запись вне масок роли не читается и по id (#1008, #5462)
				$count++;
				$verOf[$tid] = array((int)$row["id"], $count, (isset($verOf[$tid][2]) ? $verOf[$tid][2] : 0) + crc32((string)$row["val"]));
			}
			if(!$light){	# ?ver=1: список не нужен — только count-прогон (ревью #5830 п.2)
			$data_set = Exec_sql("SELECT vals.id, vals.t, vals.val, vals.up, vals.ord val_ord FROM $z vals WHERE vals.t=$tid AND vals.t!=vals.up AND vals.up!=0 ORDER BY vals.id DESC LIMIT $nCut"
				, "Snapshot: rows of $tid");
			while($row = mysqli_fetch_array($data_set)){
				if(isset($deniedOf[$tid][(int)$row["id"]]) || isset($parentsDeniedOf[$tid][(int)$row["up"]]))
					continue;
				$list[(int)$row["id"]] = array((int)$row["up"], (int)$row["val_ord"], (string)$row["val"]);
			}
			$list = array_reverse($list, TRUE);	# выдача в порядке id ASC
			}	# !$light
		}else{
			$data_set = Exec_sql("SELECT vals.id, vals.t, vals.val, vals.up, vals.ord val_ord FROM $z vals WHERE vals.t=$tid AND vals.t!=vals.up AND vals.up!=0 ORDER BY vals.id"
				, "Snapshot: rows of $tid");
			while($row = mysqli_fetch_array($data_set)){
				if(isset($deniedOf[$tid][(int)$row["id"]]) || isset($parentsDeniedOf[$tid][(int)$row["up"]]))
					continue;	# запись вне масок роли не читается и по id (#1008, #5462)
				$count++;
				$verOf[$tid] = array((int)$row["id"], $count, (isset($verOf[$tid][2]) ? $verOf[$tid][2] : 0) + crc32((string)$row["val"]));
				$list[(int)$row["id"]] = array((int)$row["up"], (int)$row["val_ord"], (string)$row["val"]);
				$ord[] = (int)$row["id"];
				if($count > SNAPSHOT_ROW_LIMIT)
					unset($list[$ord[$count - SNAPSHOT_ROW_LIMIT - 1]]);	# count полный, выдача — первые 5000 (v1)
			}
		}
		$countOf[$tid] = $count;
		$listOf[$tid] = $list;
	}
	# ver колонок: агрегат по ВСЕМ дочерним строкам записей таблицы (значения колонок и ссылки;
	# в реальном EAV строка ссылочного значения — up=запись, t=id записи-цели, поэтому агрегат
	# по терминам был бы неверен). CRC32 MySQL == crc32 PHP; ловит правки значений, включая той
	# же длины. По всем записям, без масок — перекачка чаще, чем нужно, но не реже (#5798).
	foreach($verOf as $tid => $v){
		$data_set = Exec_sql("SELECT COUNT(1) cn, COALESCE(SUM(LENGTH(vals.val)),0) sl, COALESCE(SUM(CRC32(vals.val)),0) sc FROM $z vals WHERE vals.up IN(SELECT id FROM $z WHERE t=$tid AND t!=up AND up!=0)"
			, "Snapshot: colver of $tid");
		if($row = mysqli_fetch_array($data_set))
			$verOf[$tid] = array($v[0], $v[1], $v[2], (int)$row["cn"], (int)$row["sl"] + (int)$row["sc"]);
	}
	$refsOut = array();
	if(!$light){	# ?ver=1: без значений, донесения и сборки — только прогулки, агрегаты и меню (ревью #5830 п.2)
	foreach($refOwners as $tid => $owners)
	    $refsOut[$tid] = array_keys($owners);

	# 2б) значения колонок выданных записей (Snapshot_row_values): r[0] — главное значение, r[k] —
	# колонка meta.reqs[k-1], слоты массивовых колонок — "", ключи r[] сплошные 0..N; ссылка —
	# id записи-цели, цель запоминаем на донесение (обновление при появлении связи)
	$rowsOf = $refWanted = array();
	foreach($listOf as $tid => $list){
		$rowsOf[$tid] = array();
		foreach($list as $id => $rec)
			$rowsOf[$tid][] = array("i" => $id, "u" => $rec[0], "o" => $rec[1], "r" => array($rec[2]));
		if(isset($meta[$tid]) && count($rowsOf[$tid]))
			$rowsOf[$tid] = Snapshot_row_values($meta[$tid]["reqs"], $rowsOf[$tid]);
		if(isset($colRef[$tid]))
			foreach($rowsOf[$tid] as $one)
				foreach($colRef[$tid] as $pos => $tt)
					foreach(explode(",", $one["r"][$pos]) as $target)
						if((int)$target > 0) $refWanted[$tt][(int)$target] = TRUE;
	}
	# 2в) связи: цели, выпавшие за край offline_n, донесённые записями — 1 hop, под масками;
	# колонки донесённых записей — тем же механизмом значений
	foreach($refWanted as $tt => $wanted){
		if(!isset($listOf[$tt]))
			continue;	# цель без READ/BARRED — донести нельзя, ссылки уедут сырыми id (roles.md:236)
		$miss = array();
		foreach(array_keys($wanted) as $one)
			if(!isset($listOf[$tt][$one])) $miss[] = $one;
		if(!count($miss))
			continue;
		$data_set = Exec_sql("SELECT vals.id, vals.t, vals.val, vals.up, vals.ord val_ord FROM $z vals WHERE vals.t=$tt AND vals.id IN(".implode(",", $miss).") AND vals.t!=vals.up AND vals.up!=0 ORDER BY vals.id"
			, "Snapshot: missing of $tt");
		$added = array();
		while($row = mysqli_fetch_array($data_set)){
			if(isset($deniedOf[$tt][(int)$row["id"]]) || isset($parentsDeniedOf[$tt][(int)$row["up"]]))
				continue;
			$listOf[$tt][(int)$row["id"]] = TRUE;
			$added[] = array("i" => (int)$row["id"], "u" => (int)$row["up"], "o" => (int)$row["val_ord"], "r" => array((string)$row["val"]));
		}
		if(!count($added))
			continue;
		if(isset($meta[$tt]))
			$added = Snapshot_row_values($meta[$tt]["reqs"], $added);
		$rowsOf[$tt] = array_merge($rowsOf[$tt], $added);
		usort($rowsOf[$tt], function($a, $b){ return $a["i"] - $b["i"]; });
	}
	foreach($rowsOf as $tid => $list)
		$rows[$tid] = array("count" => $countOf[$tid], "rows" => $list);
	}	# !$light

	# 3) menu: пункты меню роли — таблица 151, подчинены роли через up; суперпользователю —
	# меню роли admin, явно выбранная роль (FR_RoleID) не перекрывается. Пункты отдаются все:
	# фильтр offline делает клиент (как main.html).
	# Чужую роль (FR_RoleID) выбирает только администратор базы: прочим — меню своей роли.
	$user = isset($GLOBALS["GLOBAL_VARS"]["user"]) ? (string)$GLOBALS["GLOBAL_VARS"]["user"] : "";
	$ownRole = isset($GLOBALS["GLOBAL_VARS"]["role_id"]) ? (int)$GLOBALS["GLOBAL_VARS"]["role_id"] : 0;
	if(($user === "admin") || ($user === $z)){
		Superuser_role_menu_request("MyRoleMenu");
		$roleId = isset($_REQUEST["FR_RoleID"]) ? (int)$_REQUEST["FR_RoleID"] : $ownRole;
	}
	else
		$roleId = $ownRole;
	if($roleId > 0){
		$items = array();
		$data_set = Exec_sql("SELECT id, val, ord FROM $z WHERE t=".MENU." AND up=$roleId AND id!=t ORDER BY ord, id"
			, "Snapshot: menu of role $roleId");
		while($row = mysqli_fetch_array($data_set))
			$items[(int)$row["id"]] = array("id" => (int)$row["id"], "name" => (string)$row["val"], "url" => "", "icon" => "", "params" => "");
		if(count($items)){
			$data_set = Exec_sql("SELECT up, t, val FROM $z WHERE up IN(".implode(",", array_keys($items)).") AND t IN(".MENU_URL.",".MENU_ICON.",".MENU_PARAMS.") ORDER BY up, id"
				, "Snapshot: menu values");
			while($row = mysqli_fetch_array($data_set)){
				$up = (int)$row["up"];
				if(!isset($items[$up])) continue;
				if((int)$row["t"] === MENU_URL) $items[$up]["url"] = (string)$row["val"];
				elseif((int)$row["t"] === MENU_ICON) $items[$up]["icon"] = (string)$row["val"];
				elseif((int)$row["t"] === MENU_PARAMS){
					$items[$up]["params"] = (string)$row["val"];
					if(Menu_offline_marked($row["val"])) $items[$up]["offline"] = TRUE;
				}
			}
			$menu = array_values($items);
		}
	}

	if($light)	# ?ver=1 — инвалидационная метка без данных: db/generated/ver/menu
		return array("db" => (string)$db, "generated" => date("c"), "ver" => $verOf ?: new \stdClass(), "menu" => $menu);

	return array("db" => (string)$db, "generated" => date("c")
		, "meta" => $meta ?: new \stdClass(), "rows" => $rows ?: new \stdClass(), "refs" => $refsOut ?: new \stdClass(), "ver" => $verOf ?: new \stdClass(), "menu" => $menu);
}
# Значения колонок записей снапшота (#5798): r[0] — главное значение, r[k] — значение колонки
# meta.reqs[k-1] сырым текстом. Обычное значение — строка up=запись, t=колонка; ссылка — строка
# up=запись, t=запись-цель, val=колонка (docs/kb/schema.md), в r — id цели, у мульти-ссылки через
# запятую. Пароль (базовый тип 6) и Token/Secret/xsrf чужого пользователя — звёздами, как в object/;
# колонка-массив (подчинённая таблица) — пусто: её записи едут своей offline-таблицей.
function Snapshot_row_values($reqs, $list)
{
	global $z;
	$plain = $ref = $pos = array();
	foreach($reqs as $k => $req){
		$pos[(int)$req["id"]] = $k + 1;
		if(isset($req["arr_id"]))
			continue;
		if(isset($req["ref"]))
			$ref[(int)$req["id"]] = TRUE;
		else
			$plain[(int)$req["id"]] = ((string)$req["type"] === "6");
	}
	$at = array();
	foreach($list as $n => $row){
		$at[$row["i"]] = $n;
		$list[$n]["r"] = array_merge($list[$n]["r"], array_fill(0, count($reqs), ""));
	}
	if(!count($plain) && !count($ref))
		return $list;
	foreach(array_chunk(array_keys($at), 1000) as $ids){
		$data_set = Exec_sql("SELECT up, t, val FROM $z WHERE up IN(".implode(",", $ids).") ORDER BY up, ord, id", "Snapshot: values");
		while($row = mysqli_fetch_array($data_set)){
			$n = $at[(int)$row["up"]];
			$t = (int)$row["t"];
			if(isset($plain[$t])){
				$v = (string)$row["val"];
				if(($v !== "") && ($plain[$t] || Secret_req_hidden($t, (int)$row["up"])))
					$v = PASSWORDSTARS;
				$list[$n]["r"][$pos[$t]] = $v;
			}
			elseif(is_numeric($row["val"]) && isset($ref[(int)$row["val"]])){
				$p = $pos[(int)$row["val"]];
				$list[$n]["r"][$p] .= ($list[$n]["r"][$p] === "" ? "" : ",").$t;
			}
		}
	}
	return $list;
}
# Записи таблицы $tid вне масок строк роли (#5798) — та же проверка, что Rec_masks_denial на чтение,
# но одним проходом по таблице: колонки с масками берутся один раз, их значения — одним запросом,
# решение Mask_denial по одному значению кешируется. Возвращает [id записи => TRUE].
function Snapshot_masks_denied($tid)
{
	global $z;
	$masked = $reqs = array();
	$data_set = Exec_sql("SELECT req.id, def.t FROM $z req JOIN $z def ON def.id=req.t WHERE req.up=$tid", "Snapshot: masked reqs");
	while($row = mysqli_fetch_array($data_set)){
		$reqs[(int)$row["id"]] = TRUE;
		if(isset($GLOBALS["GRANTS"]["mask"][$row["id"]]))
			$masked[(int)$row["id"]] = isset($GLOBALS["basics"][$row["t"]]) ? "val" : "ref";
	}
	if(isset($GLOBALS["GRANTS"]["mask"][$tid]))
		$masked[$tid] = "val";	# маска на таблицу — по главному значению записи
	if(!count($masked))
		return array();
	$vals = array();	# id записи => [колонка => [[значение, id строки значения]]]
	if(isset($masked[$tid])){
		$data_set = Exec_sql("SELECT id, val FROM $z WHERE t=$tid AND up!=0", "Snapshot: masked main values");
		while($row = mysqli_fetch_array($data_set))
			$vals[(int)$row["id"]][$tid][] = array($row["val"], (int)$row["id"]);
	}
	$valCols = $refCols = array();
	foreach($masked as $req => $kind)
		if($req !== $tid){
			if($kind === "val") $valCols[] = $req;
			else $refCols[] = "'$req'";
		}
	if(count($valCols) || count($refCols)){
		$cond = array();
		if(count($valCols)) $cond[] = "v.t IN(".implode(",", $valCols).")";
		if(count($refCols)) $cond[] = "v.val IN(".implode(",", $refCols).")";
		$data_set = Exec_sql("SELECT v.id, v.up, v.t, v.val FROM $z v JOIN $z r ON r.id=v.up WHERE r.t=$tid AND r.up!=0 AND (".implode(" OR ", $cond).")"
			, "Snapshot: masked values");
		while($row = mysqli_fetch_array($data_set)){
			$t = (int)$row["t"];
			if(isset($masked[$t]) && ($masked[$t] === "val") && ($t !== $tid))
				$vals[(int)$row["up"]][$t][] = array($row["val"], (int)$row["id"]);
			elseif(!isset($reqs[$t]) && is_numeric($row["val"]) && isset($masked[(int)$row["val"]]) && ($masked[(int)$row["val"]] === "ref"))
				$vals[(int)$row["up"]][(int)$row["val"]][] = array((string)$t, 0);
		}
	}
	$memo = $denied = array();
	foreach($vals as $rec => $cols)
		foreach($cols as $req => $list)
			foreach($list as $pair){
				$byId = FALSE;
				foreach($GLOBALS["GRANTS"]["mask"][$req] as $mask => $level)
					if(preg_match('/^\s*!?@/', (string)$mask)) $byId = TRUE;
				$key = $req."|".$pair[0].($byId ? "|".$pair[1] : "");
				if(!isset($memo[$key]))
					$memo[$key] = Mask_denial($req, array($pair[0]), $masked[$req], array($pair[1]));
				if($memo[$key] !== ""){
					$denied[$rec] = TRUE;
					continue 3;
				}
			}
	return $denied;
}
# Родители подчинённых записей снапшота вне масок роли (#5798): подчинённая запись наследует маски
# родителя и всех его предков, как в Rec_masks_denial. Родители группируются по таблице, каждая
# таблица проверяется Snapshot_masks_denied один раз. Возвращает [id родителя => TRUE].
function Snapshot_parents_denied($ids)
{
	global $z;
	$denied = $byT = $ups = array();
	foreach(array_chunk(array_values(array_unique(array_map("intval", $ids))), 1000) as $chunk){
		$data_set = Exec_sql("SELECT id, t, up FROM $z WHERE id IN(".implode(",", $chunk).") AND up!=0", "Snapshot: parents");
		while($row = mysqli_fetch_array($data_set)){
			$byT[(int)$row["t"]][] = (int)$row["id"];
			$ups[(int)$row["id"]] = (int)$row["up"];
		}
	}
	foreach($byT as $t => $list){
		if(!isset($GLOBALS["SNAPSHOT_MASKS"][$t]))
			$GLOBALS["SNAPSHOT_MASKS"][$t] = Snapshot_masks_denied($t);
		foreach($list as $id)
			if(isset($GLOBALS["SNAPSHOT_MASKS"][$t][$id]))
				$denied[$id] = TRUE;
	}
	$grand = array();
	foreach($ups as $id => $up)
		if(!isset($denied[$id]) && ($up > 1))
			$grand[] = $up;
	if(count($grand)){
		$gd = Snapshot_parents_denied($grand);
		foreach($ups as $id => $up)
			if(isset($gd[$up]))
				$denied[$id] = TRUE;
	}
	return $denied;
}
# Колонка фильтра листинга таблицы по ключу F_/FR_/TO_ (issue #5238): id реквизита по имени или
# id, id таблицы по её имени или id, U (родитель) и I (id записи). В запросе рабочего места есть и
# параметры для его отчётов и скриптов — колонку, которой в таблице нет, не фильтруем (FALSE),
# иначе имя уходит в SQL как есть: «aRoleID.t=RoleID» → Unknown column 'RoleID'.
function Listing_filter_column($col, $id)
{
    if(($col === "U") || ($col === "I") || ((string)$col === (string)$id))
        return $col;
    $reqs = isset($GLOBALS["REQNAMES"]) && is_array($GLOBALS["REQNAMES"]);
    if($reqs && strlen($col) && (($tmp = array_search($col, $GLOBALS["REQNAMES"])) !== FALSE)) // Reqs names
        return (string)$tmp;
    if(isset($GLOBALS["GLOBAL_VARS"]["api"]["type"]["val"]) && ($col === $GLOBALS["GLOBAL_VARS"]["api"]["type"]["val"])) // Object name
        return $id;
    if($reqs && ctype_digit((string)$col) && isset($GLOBALS["REQNAMES"][$col])) // Reqs IDs
        return $col;
    return FALSE;
}
# Подготовка фильтра по родителю для листинга объекта (issue #5170).
# Выделено из case "&uni_obj_all" без изменения поведения: явный F_U применяется
# только когда у типа определён parent_obj (реквизит, связывающий тип с родителем).
function Prepare_parent_filter(&$filter_cond, &$parent_cond, $parent_obj){
	# F_U>1 задан явно — фильтруем по родителю даже без parent_obj (реквизит-массив
	# типа потерян, issue #5170): иначе листинг детей молча подменяется «детьми корня»
	# и конструктор запросов пустеет при живых данных отчёта.
	if(isset($_REQUEST["F_U"]) && (((int)$_REQUEST["F_U"] > 1) || $parent_obj)) {
	    if((int)$_REQUEST["F_U"] > 0)
	    	$filter_cond .= " AND vals.up=".(int)$_REQUEST["F_U"]." ";
	    else
	    	$filter_cond .= " AND vals.up!=0 ";
	}
	elseif(isset($_REQUEST["F_I"]) && ((int)$_REQUEST["F_I"] > 0))
		$parent_cond = " ";  # skip the parent cond in case the exact filter is set
	else
		$parent_cond = " AND vals.up=1 ";  # By default for Root's children
}

function Get_block_data($block, $exe=TRUE, $noFilters=FALSE)
{
    $tmp = explode(".", $block);
	$block_name = array_pop($tmp);
	if(!strlen($block_name) || (substr($block_name, 0, 1) == "_")) # The "_" prefix means a local block, no report implied
		return;
	global $blocks, $id, $f_u, $a, $obj, $z, $com, $args;
	switch ($block_name)
	{
		case "&functions":
		    $data_set = Exec_sql("SELECT id, val FROM $z WHERE t=".REP_COL_FUNC." AND up=1 ORDER BY val", "Get functions");
			while($row = mysqli_fetch_array($data_set)){
                $blocks[$block]["id"][] = $row["id"];
                $blocks[$block]["val"][] = $row["val"];
			}
			break;
		case "&formats":
		    $data_set = Exec_sql("SELECT id, val FROM $z WHERE t=".REP_COL_FORMAT." AND up=1 ORDER BY val", "Get formats");
			while($row = mysqli_fetch_array($data_set)){
                $blocks[$block]["id"][] = $row["id"];
                $blocks[$block]["val"][] = $row["val"];
			}
			break;
		case "&top_menu":
			$blocks[$block]["top_menu"][] = t9n("[RU]Таблицы[EN]Tables");
			$blocks[$block]["top_menu_href"][] = "dict";
			if(in_array(Check_Types_Grant(FALSE), array("READ", "WRITE")))
			{
				$blocks[$block]["top_menu"][] = t9n("[RU]Структура[EN]Structure");
				$blocks[$block]["top_menu_href"][] = "edit_types";
			}
            if(RepoGrant() != "BARRED")
			{
				$blocks[$block]["top_menu"][] = t9n("[RU]Файлы[EN]Files");
				$blocks[$block]["top_menu_href"][] = "dir_admin";
				$blocks[$block]["top_menu"][] = "GS Sync";
				$blocks[$block]["top_menu_href"][] = "gssync";
				$blocks[$block]["top_menu"][] = "1С Коннектор";
				$blocks[$block]["top_menu_href"][] = "connector-1c";
			}
			#$blocks[$block]["top_menu"][] = t9n("[RU]Выход[EN]Exit");
			#$blocks[$block]["top_menu_href"][] = "exit";
			break;

		case "&main":
			$blocks[$block]["z"][] = $z;
			switch($GLOBALS["GLOBAL_VARS"]["action"]) # Show the current mode & object in the page header
			{
				case "object":
					if($id == 0)
						die(t9n("[RU]Ошибка: id=0 или не задан[EN]Object id is empty or 0"));
					$row = Find_table_or_404($id);
					$blocks[$block]["title"][] = $row[0];
					$blocks[$block]["typ"][] = $row[1];
					$blocks[$block]["parent_obj"][] = $row[2];
					$blocks[$block]["unique"][] = $row["ord"];
					break;
				case "edit_obj":
					if($id == 0)
						die(t9n("[RU]Ошибка: id=0 или не задан[EN]Object id is empty or 0"));
					$data_set = Exec_sql("SELECT typs.val, typs.t, a.val, typs.id
											FROM $z a, $z typs WHERE a.id=$id AND a.up!=0 AND typs.id=a.t AND typs.up=0"
										, "Get Object & type name");
					if($row = mysqli_fetch_array($data_set))
					{
						Check_Rec_masks($id, NULL, 0, FALSE);	# #5462: запись вне масок роли не читается и по id
						if(Edit_obj_denied($id))
							my_die(t9n("[RU]У вас нет доступа к этой записи[EN]You have no access to this record")." ($id)", "403 Forbidden");
						if(((int)$id !== (int)$GLOBALS["GLOBAL_VARS"]["user_id"]) && ((int)$id !== (int)$GLOBALS["GLOBAL_VARS"]["role_id"])
								&& !Check_Grant($id, 0, "READ", FALSE))
							Ref_only_hide($row["id"]);	# python2node#1449: карточка справочника по ссылке — как его список
						$blocks[$block]["title"][] = $row[0]." ".Format_Val_View($row[1], $row[2], $id);
						$GLOBALS["REV_BT"][$row["id"]] = $GLOBALS["REV_BT"][$row["t"]];
					}
        			else
        				die(t9n("[RU]Объект $id не найден, вероятно, он был удален[EN]Object $id not found (it might be deleted)"));
					break;
				case "csv_all":
				    Limit_time(300);  # #4322: длинная операция — поднять предел (потолок 600 c)
					if(!isset($GLOBALS["GRANTS"]["EXPORT"][1]) && ($GLOBALS["GLOBAL_VARS"]["user"] != "admin") && ($GLOBALS["GLOBAL_VARS"]["user"] != $z))
						die("У вас нет прав на выгрузку базы");
        			$sql = "SELECT a.id, a.val, IF(base.t=base.id,0,1) ref, IF(base.t=base.id,defs.val,base.val) req, count(def_reqs.id) req_req, reqs.id req_id, defs.id req_t, defs.t req_base, a.t base
        			            FROM $z a LEFT JOIN $z reqs ON reqs.up=a.id AND reqs.t!=reqs.up LEFT JOIN $z defs ON defs.id=reqs.t LEFT JOIN $z def_reqs ON def_reqs.up=defs.id LEFT JOIN $z base ON base.id=defs.t
                                WHERE a.up=0 AND a.id!=a.t AND a.val!='' AND a.t!=0
                                GROUP BY reqs.id ORDER BY a.id, reqs.ord";
        			$data_set = Exec_sql($sql, "Get Typs for backup");
            		if(!is_dir($path="templates/custom/$z/backups"))
            			@mkdir($path, 0777, true);
            		$name = $z."_".date("Ymd_His").".csv";
                    $file = @fopen("$path/$name", "a+");
                    if(!$file)  # PHP 8: fwrite(false) — TypeError
                        die(t9n("[RU]Не удалось создать файл выгрузки[EN]Cannot create the export file"));
					fwrite($file, pack('CCC', 0xef, 0xbb, 0xbf));
        			while($row = mysqli_fetch_array($data_set))  # All but buttons and calculatables
        				if(($GLOBALS["REV_BT"][$row["t"]] != "CALCULATABLE") && ($GLOBALS["REV_BT"][$row["t"]] != "BUTTON"))
        				{
        				    $i = $row["id"];
        					if(!isset($req[$i]) && !isset($typ[$i])){ # Not used as Req yet
        						$typ[$i] = maskCsvDelimiters($row["val"]);
        					    $select[$i] = $join[$i] = "";
        					    $reqs[$i] = Array();
        					    $base[$i] = $row["base"];
        					}
        					if($row["req"]){
        					    $reqs[$i][] = $rid = $row["req_id"];
        					    $base[$rid] = $r = $row["req_base"];
        						unset($typ[$row["req"]]); # Check if our Reqs are on the list of independents and remove them
        						$req[$row["req"]] = "";	# Remember the Req ID
        						$typ[$i] .= ";".maskCsvDelimiters($row["req"]);
        						if($row["req_req"] > 0)
        						    $arr[$row["req_t"]] = "";
                                else{
            						if($row["ref"] === "1")
                						$join[$i] .= " LEFT JOIN ($z l$rid CROSS JOIN $z r$rid USE INDEX (PRIMARY)) ON l$rid.up=obj.id AND r$rid.id=l$rid.t AND r$rid.t=$r";
                    				elseif(in_array($GLOBALS["REV_BT"][$r], array("CHARS", "MEMO", "FILE", "HTML"))){
                						$join[$i] .= " LEFT JOIN $z r$rid ON r$rid.up=obj.id AND r$rid.t=$rid LEFT JOIN $z t$rid ON t$rid.up=r$rid.id AND t$rid.t=0 AND t$rid.ord=0";
                						$select[$i] .= ", IF(t$rid.id IS NULL, 0, r$rid.id) t$rid";
                    				}
            						else
                						$join[$i] .= " LEFT JOIN $z r$rid ON r$rid.up=obj.id AND r$rid.t=$rid";
            						$select[$i] .= ", r$rid.val v$rid";
                                }
        					}
        				}
				    foreach($typ as $i => $v)
				    {
    					fwrite($file, $v);
                		$limit = round(500000/(count($reqs[$i])+1));
                		$last = 0;
                		do{
                    		$h = "";
                    		if(isset($arr[$i]))
                        		$data_set = Exec_sql("SELECT obj.id FROM $z obj, $z up WHERE obj.t=$i AND obj.up!=0 AND up.id=obj.up AND up.up!=0 AND obj.id>$last ORDER BY obj.id LIMIT $limit"
                        		                    , "Get arr objects for CSV");
                        	else
                        		$data_set = Exec_sql("SELECT id FROM $z obj WHERE t=$i AND up!=0 AND t!=up AND id>$last ORDER BY id LIMIT $limit", "Get objects for CSV");
                    		if($row = mysqli_fetch_array($data_set)){
        					    $first = $row["id"];
                    	        do{
                    	            $last = $row["id"];
                        		} while($row = mysqli_fetch_array($data_set));
                        		$data_set = Exec_sql("SELECT obj.id, obj.val".$select[$i]." FROM $z obj".$join[$i]." WHERE obj.t=$i AND obj.up!=0 AND obj.t!=obj.up AND obj.id>=$first AND obj.id<=$last"
                        		                    , "Get reqs for CSV");
                            	$rows_number = mysqli_num_rows($data_set);
                    	        $prev = 0;
                        		while($row = mysqli_fetch_array($data_set)){
                					if($prev !== $row["id"]){
                					    $v = $row["val"];
                					    $h .= "\n".maskCsvDelimiters(Format_Val_View($base[$i], $v));
                        		        $prev = $row["id"];
                					}
                					foreach($reqs[$i] as $rid){
            					        $v = $row["v$rid"];
                					    $h .= ";".maskCsvDelimiters(Format_Val_View($base[$rid], $v));
                					}
                        		}
            					fwrite($file, "$h");
                    		}
                		} while ($rows_number == $limit);
    					fwrite($file, "\n\n");
				    }
					fclose($file);
                    $zip = new ZipArchive();
                    $zip->open("$path/$name.zip", ZipArchive::CREATE);
                    $zip->addFile("$path/$name", $name);
                    $zip->close();
                    unlink("$path/$name");
                    header("Location: /$z/dir_admin/?templates=1&add_path=/backups&gf=$name.zip");
					die();
					break;
				case "restore":
				    Limit_time(300);  # #4322: длинная операция — поднять предел (потолок 600 c)
					if(!isset($GLOBALS["GRANTS"]["EXPORT"][1]) && ($GLOBALS["GLOBAL_VARS"]["user"] != "admin") && ($GLOBALS["GLOBAL_VARS"]["user"] != $z))
						die(t9n("[RU]У вас нет прав на импорт базы[EN]You do not have grants to import the database"));
            		if(!is_dir($path="templates/custom/$z/backups"))
            			die("No path $path");
    				if(!isset($_GET["backup_file"]) || (basename($_GET["backup_file"]) !== $_GET["backup_file"]) || !is_file("$path/".$_GET["backup_file"]))
    					die(t9n("[RU]Загрузите файл для восстановления[EN]Please provide the backup file"));
            		$name = substr($_GET["backup_file"], 0, -4);
                    $zip = new ZipArchive;
                    if($zip->open("$path/".$_GET["backup_file"]) === TRUE){
                        $zip->extractTo("$path");
                        $zip->close();
                    }
                    else
                        echo 'failed';
                    $rows = Restore_dump_rows("$path/$name");
                    # #5166: POST с подтверждением — не показать, а залить дамп в эту базу
                    if($_SERVER["REQUEST_METHOD"] === "POST"){
                        check();
                        api_dump(json_encode(Restore_apply($rows, $_GET["backup_file"]), JSON_UNESCAPED_UNICODE), "restore.json");
                    }
                    $output = implode(",", $rows);
                    # #4544: отдаём ДАННЫЕ, а не страницу. Без явного типа PHP ставит text/html,
                    # и браузер разбирает дамп как разметку: значение-тег исчезает из показанного
                    # текста (иконка меню `<i class="pi pi-upload"></i>` → пусто), а числовая
                    # сущность молча превращается в символ (`&#128196;` → 📄). Обычные значения
                    # (имена, ссылки) при этом целы — поэтому после восстановления база выглядит
                    # рабочей, но все иконки левого меню пустые (issue #4544).
                    # charset обязателен: значения в UTF-8, без него кириллица читается как cp1251.
                    header("Content-Type: text/plain; charset=utf-8");
                    die("INSERT INTO `$z` (`id`, `t`, `up`, `ord`, `val`) VALUES $output;");
					break;
				case "backup":
				    Limit_time(300);  # #4322: длинная операция — поднять предел (потолок 600 c)
					if(!isset($GLOBALS["GRANTS"]["EXPORT"][1]) && ($GLOBALS["GLOBAL_VARS"]["user"] != "admin") && ($GLOBALS["GLOBAL_VARS"]["user"] != $z))
						die(t9n("[RU]У вас нет прав на выгрузку базы[EN]You do not have grants to export the database"));
            		if(!($name = Backup_dump()))
            		    die(t9n("[RU]Не удалось записать бэкап в templates/custom/$z/backups[EN]Could not write the backup to templates/custom/$z/backups"));
                    header("Location: /$z/dir_admin/?templates=1&add_path=/backups&gf=$name");
					die();
					break;
				# #5168: архив файлов базы и восстановление из него (ссылки в dir_admin, js/code-restore.js)
				case "code_backup":
				    Limit_time(300);
					if(!Restore_allowed())
						die(t9n("[RU]Архивировать файлы может только владелец базы ($z)[EN]Only the DB owner ($z) can archive the files"));
            		if(!($name = Code_backup()))
            		    die(t9n("[RU]Не удалось записать архив в templates/custom/$z/backups[EN]Could not write the archive to templates/custom/$z/backups"));
                    header("Location: /$z/dir_admin/?templates=1&add_path=/backups&gf=$name");
					die();
					break;
				case "code_restore":
				    Limit_time(300);
				    $source = isset($_GET["backup_file"]) ? (string)$_GET["backup_file"] : "";
                    if($_SERVER["REQUEST_METHOD"] === "POST"){  # с подтверждением — записать файлы архива
                        check();
                        api_dump(json_encode(Code_restore_apply($source), JSON_UNESCAPED_UNICODE), "code_restore.json");
                    }
					if(!Restore_allowed())
						die(t9n("[RU]Восстановить файлы может только владелец базы ($z)[EN]Only the DB owner ($z) can restore the files"));
                    header("Content-Type: text/plain; charset=utf-8");
                    die(Code_backup_listing($source));
					break;

				default:
					$blocks[$block]["title"][] = "Integram";
			}
#print_r($GLOBALS);die($a);
			break;

		case "&edit_typs":
#			Check_Types_Grant(FALSE);
			# #5798: attrs таблицы (self-descriptor up=id,t=id,ord=0) — из него UI читает
			# флаг offline (#5815). Self-descriptor 1:1 к таблице (как его заводит и ищет _d_offline).
			$data_set = Exec_sql("SELECT typs.id, typs.t, refs.id ref_val, typs.ord uniq
							, CASE WHEN refs.id!=refs.t THEN refs.val ELSE typs.val END val
							, typs_sd.val attrs_tbl
							, reqs.id req_id, reqs.t req_t, reqs.ord, reqs.val attrs, ref_typs.t reft
						FROM $z typs LEFT JOIN $z refs ON refs.id=typs.t AND refs.id!=refs.t
							LEFT JOIN $z typs_sd ON typs_sd.up=typs.id AND typs_sd.t=typs.id AND typs_sd.ord=0
							LEFT JOIN $z reqs ON reqs.up=typs.id AND reqs.t!=reqs.up
							LEFT JOIN $z req_typs ON req_typs.id=reqs.t AND req_typs.id!=req_typs.t
							LEFT JOIN $z ref_typs ON ref_typs.id=req_typs.t AND ref_typs.id!=ref_typs.t
						WHERE typs.up=0 AND typs.id!=typs.t
						ORDER BY ISNULL(reqs.id), CASE WHEN refs.id!=refs.t THEN refs.val ELSE typs.val END, refs.id DESC, reqs.ord"
					   , "Get Typs & Reqs");
//#[AS]07.01.2019				, CASE WHEN ref_typs.id!=ref_typs.t THEN ref_typs.val ELSE req_typs.val END req_val

			$apiEditTypes = array();
			while($row = mysqli_fetch_array($data_set))
				foreach($row as $key => $value){
					$apiEditTypes[$key][] = "$value";
					$blocks[$block][$key][] = FieldAttrsJsString($value);
				}
			if(isApi())
			{
				$GLOBALS["GLOBAL_VARS"]["api"]["edit_types"] = $apiEditTypes;
                $GLOBALS["GLOBAL_VARS"]["api"]["types"] = $GLOBALS["basics"];			    
    			if(Check_Types_Grant() == "WRITE")
                    $GLOBALS["GLOBAL_VARS"]["api"]["editable"] = 1;			    
                Json_die(json_encode($GLOBALS["GLOBAL_VARS"]["api"], JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE));
			}
			break;

		case "&editables":
			if(Check_Types_Grant() == "WRITE")
				$blocks[$block]["ok"][] = ""; # Display the New Type and New Link blocks
			break;
			
		case "&types":
			foreach($GLOBALS["basics"] as $key => $value)
			{
				$blocks[$block]["typ"][] = "$key";
				$blocks[$block]["val"][] = $value;
			}
			break;

		case "&object":
			if($id == 0)
				die(t9n("[RU]Ошибка: id=0 или не задан[EN]Object id is empty or 0"));
			$data_set = Exec_sql("SELECT a.id, a.val, a.up, a.t, typs.val typ_name, typs.t base_typ FROM $z a, $z typs WHERE a.id=$id AND typs.id=a.t AND typs.up=0"
								, "Get Object");
			if($row = mysqli_fetch_array($data_set)){
				$GLOBALS["parent_val"] = $row["val"];

				$blocks[$block]["id"][] = $GLOBALS["cur_id"] = $row["id"];
				$blocks[$block]["up"][] = $GLOBALS["parent_id"] = $row["up"];
				$blocks[$block]["typ"][] = $GLOBALS["parent_typ"] = $row["t"];
				$blocks[$block]["typ_name"][] = $row["typ_name"];
				$blocks[$block]["base_typ"][] = $GLOBALS["parent_base"] = $row["base_typ"];
				
				trace("Check_Grant for ".$row["id"]);
				if(Check_Grant($row["id"], 0, "WRITE", FALSE)) # Disable read-only values
					$parent_disabled = "";
				else if(Check_Val_granted($row["t"], $row["val"], $row["id"]) === "WRITE")
					$parent_disabled = "";
				else
				    $parent_disabled = "DISABLED";
				$blocks[$block]["disabled"][] = $GLOBALS["parent_disabled"] = $parent_disabled;
				trace("_Grant for ".$row["id"]." is ".$GLOBALS["parent_disabled"]);

				$v = $row["val"];
				if($GLOBALS["REV_BT"][$row["base_typ"]] != "SIGNED")
					$v = Format_Val_View($row["base_typ"], $v, $id);
				$blocks[$block]["val"][] = htmlspecialchars($v);
				
    			if(isApi()){
    				$GLOBALS["GLOBAL_VARS"]["api"]["obj"]["id"] = $row["id"];
    				$GLOBALS["GLOBAL_VARS"]["api"]["obj"]["val"] = $v;
    				$GLOBALS["GLOBAL_VARS"]["api"]["obj"]["parent"] = $row["up"];
    				$GLOBALS["GLOBAL_VARS"]["api"]["obj"]["typ"] = $row["t"];
    				$GLOBALS["GLOBAL_VARS"]["api"]["obj"]["typ_name"] = $row["typ_name"];
    				$GLOBALS["GLOBAL_VARS"]["api"]["obj"]["base_typ"] = $row["base_typ"];
					if(($GLOBALS["REV_BT"][$row["base_typ"]] === "REPORT_COLUMN") || ($GLOBALS["REV_BT"][$row["base_typ"]] === "GRANT"))
						$GLOBALS["GLOBAL_VARS"]["api"]["obj"]["term"] = $row["val"];
    			}
    			
				GetObjectReqs($GLOBALS["parent_typ"], $id);
			}
			#  Check if we have some search criteria for Ref lists
			foreach($_REQUEST as $key => $value)
				if(substr($key, 0, 7) == "SEARCH_")
					if(strlen($value))	# Pass the criteria via GET - prepare the address string
						$GLOBALS["search"][substr($key, 7)] = $value;
#print_r($GLOBALS);die();
			break;

		case "&new_req":
		    $base = $GLOBALS["REV_BT"][$blocks["&main"]["CUR_VARS"]["typ"]];
			if(($base != "REPORT_COLUMN") && ($base != "GRANT"))
			{
				$blocks[$block]["new_req"][] = "";
				$blocks[$block]["type"][] = ($base == "DATE" ? "date" : "text");
			}
			break;

		case "&new_req_report_column":
			if($GLOBALS["REV_BT"][$blocks["&main"]["CUR_VARS"]["typ"]] == "REPORT_COLUMN")
				$blocks[$block]["new_req"][] = "";
			break;

		case "&new_req_grant":
			if($GLOBALS["REV_BT"][$blocks["&main"]["CUR_VARS"]["typ"]] == "GRANT")
				$blocks[$block]["new_req"][] = "";
			break;

		case "&grant_list":
			$existing = $req = array();  # Existing grants
			$parent_id = $GLOBALS["parent_id"];
			$parent_val = $GLOBALS["parent_val"];
#print_r($GLOBALS);die();
			$data_set = Exec_sql("SELECT gr.id, gr.val, reqs.id req_id, reqs.t req_t, req_typ.val req_val, ref_reqs.val ref_val
									FROM $z gr LEFT JOIN ($z reqs CROSS JOIN $z req_typ) ON gr.id!=1 AND reqs.up=gr.id AND reqs.t!=reqs.up AND req_typ.id=reqs.t
										LEFT JOIN $z ref_reqs ON ref_reqs.id!=ref_reqs.t AND ref_reqs.id=req_typ.t
									WHERE gr.up=0 AND gr.t!=gr.id AND gr.val!='' AND !COALESCE(gr.t=0 OR req_typ.t=0, false)
									ORDER BY gr.val, reqs.ord"
					, "Get available Grants");
			while($row = mysqli_fetch_array($data_set))
			{
				$i = $row["id"];
				if(!isset($existing[$i]) && !isset($req[$i])) # Add the parent Object to the list
				{
					$existing[$i] = "";
					
					$blocks[$block]["id"][$i] = $i;
					$blocks[$block]["val"][$i] = $row["val"];
					if($GLOBALS["parent_val"] == $i)
						$blocks[$block]["selected"][$i] = "SELECTED";
					else
						$blocks[$block]["selected"][$i] = "";
				}
				if(($row["req_id"] != 0) && !isset($existing[$row["req_id"]]))# Add the requisites
				{
					$req[$row["req_t"]] = "";
					if(isset($existing[$row["req_t"]]))	# Drop the record on this Req
						unset($blocks[$block]["id"][$row["req_t"]], $blocks[$block]["val"][$row["req_t"]], $blocks[$block]["selected"][$row["req_t"]]);
					$blocks[$block]["id"][$row["req_id"]] = $row["req_id"];
					$blocks[$block]["val"][$row["req_id"]] = $row["val"]." -> ".$row["req_val"].$row["ref_val"];
					if($GLOBALS["parent_val"] == $row["req_id"])
						$blocks[$block]["selected"][$row["req_id"]] = "SELECTED";
					else
						$blocks[$block]["selected"][$row["req_id"]] = "";
				}
			}
			foreach(array(0, 1, 10) as $key) # Add "All objects" & "Type Editor" grants on the list
				if(($GLOBALS["GLOBAL_VARS"]["action"] != "object") || !isset($existing[$key]))
				{
					$blocks[$block]["id"][] = $key;
					$blocks[$block]["val"][] = Format_Val_View($GLOBALS["BT"]["GRANT"], "$key");
					if((string)$GLOBALS["parent_val"] == "$key")
						$blocks[$block]["selected"][] = "SELECTED";
					else
						$blocks[$block]["selected"][] = "";
				}
#print_r($GLOBALS);die();
			break;

		case "&editreq_grant":
			if($GLOBALS["REV_BT"][$GLOBALS["parent_base"]] == "GRANT")
				$blocks[$block]["typ"][] = $GLOBALS["parent_typ"];
			break;

		case "&editreq_report_column":
			if($GLOBALS["REV_BT"][$GLOBALS["parent_base"]] == "REPORT_COLUMN")
				$blocks[$block]["typ"][] = $blocks[$block]["val"][] = $GLOBALS["parent_typ"];
			break;

		case "&edit_req":
		    $base = $GLOBALS["REV_BT"][$GLOBALS["parent_base"]];
			if(($base != "REPORT_COLUMN") && ($base != "GRANT"))
			{
				$blocks[$block]["typ"][] = $GLOBALS["parent_typ"];
				$blocks[$block]["type"][] = ($base == "DATE" ? "date" : "text");
			}
			break;

		case "&rep_col_list":
			$existing = $on_list = array();  # Existing columns with parent Objects, columns added to the list
			$parent_id = $GLOBALS["parent_id"];
			$parent_val = $GLOBALS["parent_val"];
			$req = Array();
			$data_set = Exec_sql("SELECT a.val col_id, CASE WHEN pars.id IS NULL THEN a.val ELSE pars.id END par_id
						FROM $z typs, $z a LEFT JOIN ($z reqs CROSS JOIN $z pars) ON pars.id=reqs.up AND reqs.id=a.val
						WHERE $parent_id!=0 AND a.up=$parent_id AND a.val!=0 AND a.t=typs.id AND typs.t=".$GLOBALS["BT"]["REPORT_COLUMN"]
						." ORDER BY a.ord"
					, "Get Existing Report Columns");
			if($row = mysqli_fetch_array($data_set)){
				do{
					$v = $row["par_id"];
					if(!isset($in))		# Prepare the column-separated list of Cols
						$in = ":$v:";
					elseif(strpos($in, ":$v:") === false)
						$in .= ",:$v:";
				} while($row = mysqli_fetch_array($data_set));

				if(strlen($in))
					$in = str_replace(":", "", $in);
				else
					$in = 0;
				$data_set = Exec_sql("SELECT refs.t, links.up FROM $z refs, $z links, $z typs
											WHERE refs.t IN ($in) AND typs.up=0 AND links.t=refs.id AND typs.id=links.up AND typs.val!=''
									UNION SELECT linx.up, refs.t FROM $z refs, $z linx 
											WHERE linx.up IN ($in) AND linx.t=refs.id
									UNION SELECT arr_refs.up, arrs.id FROM $z arrs, $z reqs, $z arr_refs
											WHERE arrs.val!='' AND arrs.up=0 AND reqs.up=arrs.id 
												AND arr_refs.t=arrs.id AND arr_refs.up IN ($in) AND reqs.ord=1
									UNION SELECT arrs.id, arr_refs.up FROM $z arrs, $z reqs, $z arr_refs USE INDEX (up_t), $z objs 
											WHERE arrs.up=0 AND reqs.up=arrs.id AND arr_refs.t=arrs.id AND objs.up=0
												AND objs.id=arr_refs.up AND arrs.id+0 IN ($in) AND reqs.ord=1"
											# "arrs.id+0 IN ($in)" prevents using range search sometimes
						, "Get all referenced Objects");
				$refs = "";
				while($row = mysqli_fetch_array($data_set)){
					if(!isset($GLOBALS["basics"][$row[0]]))
					    if(strpos($refs, ":".$row[0].":") === false)
						    $refs .= ",:".$row[0].":";
					if(!isset($GLOBALS["basics"][$row[1]]))
    					if(strpos($refs, ":".$row[1].":") === false)
    						$refs .= ",:".$row[1].":";
				}
				if(strlen($refs))
					$in = str_replace(":","",substr($refs, 1));  # Cut first comma and remove columns
#print_r($GLOBALS);die();
				$data_set = Exec_sql("SELECT pars.id par_id, reqs.id req_id, pars.val par_name, pars.t par_base
								, CASE WHEN reqs.t=1 THEN 1 ELSE req_typs.id END req_typ
								, CASE WHEN reqs.t=1 THEN reqs.val WHEN req_typs.val='' THEN ref_reqs.val ELSE req_typs.val END req_name
								, CASE WHEN reqs.t=1 THEN 1 ELSE ref_reqs.id END ref_typ
								, reqs.val ref_name, cols.val cols, arr.id arr
								, CASE WHEN req_typs.val='' THEN ref_reqs.t ELSE req_typs.t END base
							FROM $z pars LEFT JOIN $z reqs ON reqs.up=pars.id AND reqs.t!=reqs.up
							    LEFT JOIN $z req_typs ON req_typs.id=reqs.t AND reqs.t!=1
								LEFT JOIN $z ref_reqs ON ref_reqs.id=req_typs.t AND ref_reqs.id!=ref_reqs.t
								LEFT JOIN $z arr ON ref_reqs.id IS NULL AND arr.up=req_typs.id AND arr.ord=1
								LEFT JOIN (SELECT val FROM $z WHERE up=$parent_id AND val!='$parent_val' LIMIT 1) cols ON cols.val=reqs.id
							WHERE pars.id IN ($in) AND pars.id!=pars.t ORDER BY pars.val, reqs.ord"
						, "Get Available Report Columns");
			}
			else{
     			if(isApi()){ # Prepare the list of dependent terms
        			$data_set = Exec_sql("SELECT a.id, a.val, a.t, reqs.t reqs_t FROM $z a LEFT JOIN $z reqs ON reqs.up=a.id AND reqs.t!=reqs.up
        						            WHERE a.up=0 AND a.id!=a.t AND a.val!='' AND a.t!=0 ORDER BY a.val"
        						    , "Get all independent singles");
        			while($row = mysqli_fetch_array($data_set))  # All but buttons and calculatables
        				if(($GLOBALS["REV_BT"][$row["t"]] != "CALCULATABLE") && ($GLOBALS["REV_BT"][$row["t"]] != "BUTTON"))
        					if($row["reqs_t"])	# Check if our Reqs are on list of independents and remove them
        						$req[$row["reqs_t"]] = "";	# Remember the Req ID
     			}
				$data_set = Exec_sql("SELECT pars.id par_id, reqs.id req_id, pars.val par_name, pars.t par_base
				                , CASE WHEN reqs.t=1 THEN 1 ELSE req_typs.id END req_typ
								, CASE WHEN reqs.t=1 THEN reqs.val WHEN req_typs.val='' THEN ref_reqs.val ELSE req_typs.val END req_name
								, CASE WHEN reqs.t=1 THEN 1 ELSE ref_reqs.id END ref_typ
								, reqs.val ref_name, NULL cols, arr.id arr
								, CASE WHEN req_typs.val='' THEN ref_reqs.t ELSE req_typs.t END base
							FROM $z pars LEFT JOIN $z reqs ON reqs.up=pars.id AND reqs.t!=reqs.up
								LEFT JOIN $z req_typs ON req_typs.id=reqs.t AND reqs.t!=1
								LEFT JOIN $z ref_reqs ON ref_reqs.id=req_typs.t AND ref_reqs.id!=ref_reqs.t
								LEFT JOIN $z arr ON ref_reqs.id IS NULL AND arr.up=req_typs.id AND arr.ord=1
							WHERE pars.up=0 AND pars.val!='' AND pars.t!=pars.id ORDER BY pars.val, reqs.ord"
						, "Get All Report Columns");
			}
            $i = 0;
			while($row = mysqli_fetch_array($data_set)){
				$pid = $row["par_id"];
			    if(isset($req[$pid]))
			        continue;
				# Do not allow to create reports including the object forbidden in the role
			    if(isset($blocks["&main..&uni_obj.&new_req_report_column"]) && !Grant_1level($pid))
			        continue;
				# Add a separate record for the Object's Value
				if(!isset($on_list[$pid]) || (!isset($parent_listed) && ($pid == $GLOBALS["parent_val"]))){
					if((!isset($parent_listed) && ($pid == $GLOBALS["parent_val"])))
						$parent_listed = TRUE;
					$on_list[$pid] = ""; # Mark it listed
					$blocks[$block]["id"][] = $pid;
					$blocks[$block]["val"][] = $row["par_name"];
					if($GLOBALS["parent_val"] == $pid)
						$blocks[$block]["selected"][] = "SELECTED";
					else
						$blocks[$block]["selected"][] = "";
						
        			if(isApi()){ //  && $row["base"]
            		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["id"] = $pid;
            		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["name"] = $row["par_name"];
            		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["type"] = $pid;
            		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["table"] = $pid;
            		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["base"] = $GLOBALS["REV_BT"][$row["par_base"]];
            		    $i++;
        			}
				}
#print_r($blocks);die();
				if((isset($row["arr"]) && strlen($row["arr"])) || !isset($row["req_id"])) # Skip Array reqs or objects without reqs
					continue;
				if(!Check_Grant($pid, $row["req_id"], "READ", FALSE) && ($row["req_typ"] !== "1"))
					continue;
				$alias = $row["par_name"]." -> ".$row["req_name"];
				# Correct the column name in case there is an alias
				if(isset($row["ref_typ"]) && strlen($row["ref_name"])){
					$tmp = FetchAlias($row["ref_name"], $row["req_name"]);
					if($tmp != $row["req_name"])
						$alias = $row["par_name"]." -> $tmp (".$row["req_name"].")";
				}
				$blocks[$block]["val"][] = $alias;
				$blocks[$block]["id"][] = $row["req_id"];
				if($GLOBALS["parent_val"] == $row["req_id"])
					$blocks[$block]["selected"][] = "SELECTED";
				else
					$blocks[$block]["selected"][] = "";
				if(isset($existing[$pid]) && isset($existing[$row["ref_typ"]]))
					if(isset($existing[$pid."_".$row["ref_typ"]])){
						if($existing[$pid."_".$row["ref_typ"]] == 0)
							$GLOBALS["warning"] .= t9n("[RU]Тип <b>".$row["req_name"]."</b> используется более 1 раза как реквизит типа "
							            ."[EN]Type <b>".$row["req_name"]."</b> is used more than once as attribute of type ")
							            ."<b>".$row["par_name"]."</b><br/>";
						$existing[$pid."_".$row["ref_typ"]]++;
					}
					else
						$existing[$pid."_".$row["ref_typ"]] = 0;
    			if(isApi()){ //  && ($row["base"] || ($row["req_typ"] === "1"))
        		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["id"] = $row["req_id"];
        		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["name"] = $alias;
        		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["type"] = $row["req_typ"];
        		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["base"] = isset($row["base"]) ? $GLOBALS["REV_BT"][$row["base"]] : "";
        		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["table"] = $pid;
    				if(isset($row["ref_typ"]) && strlen($row["ref_name"]))
            		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["ref"] = $row["ref_typ"];
    			}
    		    $i++;
 			}
			# Add Calculated field, which is to be calculated by an expression, constructed from aliases
			$blocks[$block]["id"][] = "0";
			$blocks[$block]["val"][] = CUSTOM_REP_COL;
			if($GLOBALS["parent_val"] == "0")
				$blocks[$block]["selected"][] = "SELECTED";
			else
				$blocks[$block]["selected"][] = "";
			if(isApi()){
    		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["id"] = "0";
    		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["name"] = CUSTOM_REP_COL;
			}
#print_r($GLOBALS);print_r($existing);die();
			break;

		case "&warnings":
			if(isset($GLOBALS["warning"]))
				$blocks[$block]["warning"][] = $GLOBALS["warning"];
			break;

		case "&tabs":
			if(!isset($GLOBALS["TABS"]))
				break; #	$GLOBALS["TABS"][0] = "Реквизиты";
			$tab = isset($_REQUEST["tab"]) ? $_REQUEST["tab"] : 0;
			foreach($GLOBALS["TABS"] as $key => $value)
			{
				$blocks[$block]["tab"][] = "$key";
				$blocks[$block]["val"][] = "$value";
				if($tab == $key || ($tab == 0 && !count($blocks[$block]["class"])))
				{
					$has_active = true;
					$blocks[$block]["class"][] = "class=\"tab-link active\"";
				}
				else
					$blocks[$block]["class"][] = "class=\"tab-link\"";
			}
			$blocks[$block]["tab"][] = "1";	# Show all Reqs in one tab
			$blocks[$block]["val"][] = t9n("[RU]Все[EN]All");
			$blocks[$block]["class"][] = $has_active ? "class=\"tab-link\"" : "class=\"tab-link active\"";
			break;

		case "&object_reqs":
			$rows = isset($GLOBALS["ObjectReqs"]) ? $GLOBALS["ObjectReqs"] : array();
			foreach($GLOBALS["REQS"] as $key => $value){
				if(isset($rows[$key]))
					$row = $rows[$key];
				elseif(isset($GLOBALS["REF_typs"][$key]))
					$row = $rows[$GLOBALS["REF_typs"][$key]];
				elseif(isset($GLOBALS["ARR_typs"][$key]))
					$row = array("arr_num" => isset($rows[$GLOBALS["ARR_typs"][$key]]["arr_num"]) ? (int)$rows[$GLOBALS["ARR_typs"][$key]]["arr_num"] : NULL);
				else
					$row = array();
				$row["attrs"] = $GLOBALS["REQS"][$key]["attrs"];
				$attrs = strlen($row["attrs"]) ? FieldAttrsDefaultValue($row["attrs"]) : "";
#print_r($GLOBALS);print_r($rows);die();
				$base_typ = $GLOBALS["REQS"][$key]["base_typ"];
				$GLOBALS["REV_BT"][$key] = $GLOBALS["REV_BT"][$base_typ];
				if(isset($GLOBALS["GRANTS"][$key])) # Skip barred Reqs - hide them
					if($GLOBALS["GRANTS"][$key] == "BARRED")
						continue;
				if(Secret_req_hidden($key, $id))	# python2node#1449: чужие Token/Secret/xsrf в карточке не показываются
					continue;
				if($GLOBALS["REV_BT"][$base_typ] == "BUTTON"){ # Remember Buttons to show them later as buttons
					$blocks["BUTTONS"][$GLOBALS["REQS"][$key]["val"]] = $GLOBALS["REQS"][$key]["attrs"];
    				$GLOBALS["GLOBAL_VARS"]["api"]["reqs"][$key]["type"] = $GLOBALS["REQS"][$key]["val"];
    				$GLOBALS["GLOBAL_VARS"]["api"]["reqs"][$key]["order"] = $GLOBALS["REQS"][$key]["ord"];
    				$GLOBALS["GLOBAL_VARS"]["api"]["reqs"][$key]["value"] = $v;
    				$GLOBALS["GLOBAL_VARS"]["api"]["reqs"][$key]["base"] = $GLOBALS["REV_BT"][$base_typ];
					continue;
				}
				$v = isset($row["val"]) ? $row["val"] : "";
				if((isset($row["id"]) ? $row["id"] : 0) > 0){
    				$blocks[$block]["is_empty"][] = "";
					if(($GLOBALS["REV_BT"][$base_typ] != "SIGNED") && !isset($GLOBALS["REF_typs"][$key]))
						$v = Format_Val_View($base_typ, $v, $row["id"]);
				}
				else{  # No requisite yet - add the default value, if any
    				$blocks[$block]["is_empty"][] = "1";
					if(strlen($attrs)){  # We got either NOT_NULL or default value
						$v = BuiltIn($attrs); # Calc predefined value
						if($v == $attrs) # BuiltIn gave nothing - try calculatables
						{  
							$id_bak = $id;
							$block_bak = $block;
							Get_block_data($attrs);
							$id = $id_bak;   # Restore ID and Block info
							$block = $block_bak;
							$i = 0;
    						if(isset($blocks[$attrs])) # report
    							foreach($blocks[$attrs] as $tmp){ # Get 1st column
        							if(count($tmp) === 1){ # Number of recs in 1st column
            							if(isset($blocks[$attrs][mb_strtolower($attrs)])) # Is there a col named as the rep?
        									$v = $blocks[$attrs][mb_strtolower($attrs)][0];
        								else
        								    $v = $tmp[0];
        								trace(" let $v");
        							}
        							else
            						    $v = "";
        							break;
    							}
						}
					}
				}
				if($GLOBALS["REV_BT"][$base_typ] != "FILE") # File contains hyperlink tags
					$blocks[$block]["val"][] = htmlspecialchars($v);
				else
					$blocks[$block]["val"][] = $v;
    			if(isApi()){
    				$GLOBALS["GLOBAL_VARS"]["api"]["reqs"][$key]["type"] = $GLOBALS["REQS"][$key]["val"];
    				$GLOBALS["GLOBAL_VARS"]["api"]["reqs"][$key]["order"] = $GLOBALS["REQS"][$key]["ord"];
    				# issue #5442: BOOLEAN — "1" / "-1"; строки нет (и нет значения по умолчанию) — null
    				if(($GLOBALS["REV_BT"][$base_typ] == "BOOLEAN") && !isset($GLOBALS["REF_typs"][$key]))
    					$v = Boolean_Api_Val((isset($row["id"]) ? $row["id"] : 0) > 0 ? $v : Format_Val($base_typ, $v));
    				$GLOBALS["GLOBAL_VARS"]["api"]["reqs"][$key]["value"] = $v;
    				$GLOBALS["GLOBAL_VARS"]["api"]["reqs"][$key]["base"] = $GLOBALS["REV_BT"][$base_typ];
    				if(isset($GLOBALS["REF_typs"][$key])){
        				$GLOBALS["GLOBAL_VARS"]["api"]["reqs"][$key]["ref_type"] = $GLOBALS["REF_typs"][$key];
        				$GLOBALS["GLOBAL_VARS"]["api"]["reqs"][$key]["ref"] = $row["ref_val"];
    				}
    				elseif(isset($row["arr_num"])){
        				$GLOBALS["GLOBAL_VARS"]["api"]["reqs"][$key]["arr"] = $row["arr_num"];
        				$GLOBALS["GLOBAL_VARS"]["api"]["reqs"][$key]["arr_type"] = $GLOBALS["ARR_typs"][$key];
    				}
    				if(strlen($row["attrs"]))
        				$GLOBALS["GLOBAL_VARS"]["api"]["reqs"][$key]["attrs"] = $row["attrs"];
    				$GLOBALS["GLOBAL_VARS"]["api"]["reqs"][$key]["field_attrs"] = FieldAttrsPublic($row["attrs"]); # #5250
    				if(isset($row["multiselect"]["id"]))
						if((count($row["multiselect"]["id"]) > 1) || isset($GLOBALS["MULTI"][$key]))
							$GLOBALS["GLOBAL_VARS"]["api"]["reqs"][$key]["multiselect"] = $row["multiselect"];
    			}
				$blocks[$block]["reqid"][] = isset($row["id"]) ? $row["id"] : "";
				$blocks[$block]["typ"][] = $key;
				$blocks[$block]["restrict"][] = $GLOBALS["REQS"][$key]["restrict"];
				$blocks[$block]["up"][] = $id;
				$blocks[$block]["typ_name"][] = $GLOBALS["REQS"][$key]["val"];
				$blocks[$block]["not_null"][] = FieldAttrsHasRequired($row["attrs"]) ? 1 : 0;
				$blocks[$block]["multi"][] = FieldAttrsHasMulti($row["attrs"]) ? 1 : 0;
				$blocks[$block]["arr_num"][] = isset($row["arr_num"]) ? $row["arr_num"] : 0;
				$blocks[$block]["arr"][] = isset($GLOBALS["ARR_typs"][$key]) ? $GLOBALS["ARR_typs"][$key] : 0;
				$blocks[$block]["attrs"][] = $row["attrs"];
				if(isset($GLOBALS["ARR_typs"][$key]))
					$GLOBALS["REV_BT"][$key] = "ARRAY";
			    trace("Check GRANTS for $key");
				if(Val_barred_by_mask($key, isset($row["val"]) ? (isset($GLOBALS["REF_typs"][$key]) ? $row["val"] : $v) : NULL))	# Ссылка — по id цели, как в списке (python2node#1008)
						$blocks[$block]["disabled"][] = "DISABLED";
				elseif(isset($GLOBALS["GRANTS"][$key]))
				{
				    trace("GRANTS for $key: ".$GLOBALS["GRANTS"][$key]);
					if($GLOBALS["GRANTS"][$key] == "WRITE")
						$blocks[$block]["disabled"][] = $GLOBALS["enable_save"] = ""; # Activate the Save button
					else
						$blocks[$block]["disabled"][] = "DISABLED";
				}
				else
					$blocks[$block]["disabled"][] = $GLOBALS["parent_disabled"];
				# In case we have some reqs granted for edit, enable the Save button
				if(isset($GLOBALS["enable_save"]))
				{
    				$blocks[$block]["enable_save"][] = "<script>enable_save=1;</script>";
					unset($GLOBALS["enable_save"]);
				}
				else
    				$blocks[$block]["enable_save"][] = "";
#{print_r($GLOBALS);print_r($rows);print_r($row);die("!".$v);}

				if(isset($GLOBALS["REF_typs"][$key])){
					if(strlen($v))
						Check_Val_granted($key, $row["val"], $v); # Check if we got this Req val granted (ссылка — по id цели, python2node#1008)
					$GLOBALS["REV_BT"][$key] = "REFERENCE";
					$blocks[$block]["ref"][] = $GLOBALS["REF_typs"][$key];
					$blocks[$block]["base_typ"][] = $base_typ;
				}
				else
				{
					if(strlen($v))
						Check_Val_granted($key, $v); # Check if we got this Req val granted
					$blocks[$block]["ref"][] = "";
					$blocks[$block]["base_typ"][] = $base_typ;
				}
			}
#{print_r($GLOBALS);print_r($rows);print_r($blocks[$block]);die("".$GLOBALS["REF_typs"][$key]);}
			break;

		case "&editreq_array":
			if($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["arr"] != 0){
				$blocks[$block]["typ"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["arr"];
				$blocks[$block]["val"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"];
			}
			break;

		case "&editreq_pwd":
			if($GLOBALS["REV_BT"][$blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"]] == "PWD"){
				$blocks[$block]["disabled"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["disabled"];
				$blocks[$block]["typ"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"];
				$blocks[$block]["val"][] = strlen($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"]) ? PASSWORDSTARS : "";
				$blocks[$block]["disabled"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["disabled"];
				$blocks[$block]["is_empty"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["is_empty"];
			}
			break;

		case "&editreq_boolean":
			# Logical Reqs are sent with "CHECKED" attribute
			if($GLOBALS["REV_BT"][$blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"]] == strtoupper(substr($block_name, 9)))
				if($GLOBALS["REV_BT"][$blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["base_typ"]] == "BOOLEAN")
					# issue #5442: отмечена только при «да»; "-1" (нет) и пусто — не отмечена
					$blocks[$block]["checked"][] = (Boolean_Store_Val(html_entity_decode($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"])) === "1" ? "CHECKED" : "");
		case "&editreq_file":
			$blocks[$block]["reqid"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["reqid"];
		case "&editreq_reference":
		case "&editreq_short":
		case "&editreq_chars":
		case "&editreq_html":
		case "&editreq_memo":
		case "&editreq_date":
		case "&editreq_datetime":
		case "&editreq_signed":
		case "&editreq_number":
		case "&editreq_calculatable":
#print_r($GLOBALS);die();
			if($GLOBALS["REV_BT"][$blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"]] == strtoupper(substr($block_name, 9)))
			{
				$blocks[$block]["typ"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"];
				$blocks[$block]["ref"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["ref"];
				$blocks[$block]["base_typ"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["base_typ"];
				$blocks[$block]["disabled"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["disabled"];
    			$blocks[$block]["restrict"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["restrict"];
				$blocks[$block]["is_empty"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["is_empty"];
				if(($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"] == "") # The current value is empty
					# and we got the value predefined from $_REQUEST
					&& isset($_REQUEST["t".$blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"]]))
					$blocks[$block]["val"][] = $_REQUEST["t".$blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"]];
				else
					$blocks[$block]["val"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"];
			}
			break;
			
		case "&multiselect":
		    $ref_typ = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"];
		    if(isset($GLOBALS["MULTI"][$ref_typ]) || empty($GLOBALS["ObjectReqs"][$ref_typ]["multiselect"]["id"]))
		        foreach($GLOBALS["ObjectReqs"][$ref_typ]["multiselect"]["id"] as $i => $val){
        		    $blocks[$block]["id"][] = $GLOBALS["ObjectReqs"][$ref_typ]["multiselect"]["id"][$i];
        		    $blocks[$block]["val"][] = $GLOBALS["ObjectReqs"][$ref_typ]["multiselect"]["val"][$i];
        		    $blocks[$block]["ord"][] = $GLOBALS["ObjectReqs"][$ref_typ]["multiselect"]["ord"][$i];
        		    $blocks[$block]["name"][] = $GLOBALS["ObjectReqs"][$ref_typ]["multiselect"]["ref_val"][$i];
		        }
			break;
			
		case "&array_val": # This might contain some value, in case this Req once had no reqs of his own
		    if(isset($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["arr"]))
    			if(($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["arr"] != 0) && strlen($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"]))
    				$blocks[$block]["val"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"];
			break;

		case "&nullable_req":
		case "&nullable_req_close":
			if($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["not_null"] != 0)   # The Req marked as Not-NULL
				if(($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"] == "")    # ... and actually is either NULL
					&& ($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["arr_num"] == 0))   # ... or is an empty array
					$blocks[$block]["not_null"][] = "*";
			break;

		case "&ref_create_granted":
			if(Grant_1level(($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["ref"])) == "WRITE")
				$blocks[$block]["typ"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"];
			$blocks[$block]["orig"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["ref"];
			break;

		case "&add_obj_ref_reqs":
			$cur_ref_req = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["ref"];  # Get the current link's type
			$cur_ref_typ = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"];
			$row["attrs"] = $GLOBALS["REQS"][$cur_ref_typ]["attrs"];
			$attrs = strlen($row["attrs"]) ? FieldAttrsDefaultValue($row["attrs"]) : "";
			if(strlen($attrs)){
			    if(!isset($blocks[$attrs])){
    				$id_bak = $id;
    				$block_bak = $block;
    				Get_block_data($attrs);
    				if($blocks[$attrs] > 0){
        			    $ids = array_shift($blocks[$attrs]);
        			    $vals = array_shift($blocks[$attrs]);
        			    $alts = array_shift($blocks[$attrs]);
        			    if((count($ids) > 0 )&& (count($ids) === count($vals))){
            			    foreach($ids as $k => $v){
                				$blocks[$block]["r"][] = $cur_ref_typ;
                				$blocks[$block]["id"][] = $v;
                				$blocks[$block]["val"][] = strlen($vals[$k])>0 ? $vals[$k] : (isset($alts)&&strlen($alts[$k])>0 ? $alts[$k] : $v);
                				if(isset($GLOBALS["MULTI"][$cur_ref_typ]) || (!empty($GLOBALS["ObjectReqs"][$cur_ref_typ]["multiselect"]["id"])
                																&& count($GLOBALS["ObjectReqs"][$cur_ref_typ]["multiselect"]["id"]) > 1))
                					$blocks[$block]["selected"][] = "";
                				elseif($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"] == $v)
                					$blocks[$block]["selected"][] = " SELECTED";
                				else
                					$blocks[$block]["selected"][] = "";
            			    }
            			    return;
        			    }
    				}
    				$id = $id_bak;   # Restore ID and Block info
    				$block = $block_bak;
			    }
			}
			$search_val = "";
			if(isset($GLOBALS["search"][$cur_ref_typ])) # Check if we got some filter for the list
				$search_arr = explode("/", addslashes($GLOBALS["search"][$cur_ref_typ]));
			$data_set = Exec_sql("SELECT def_reqs.id, ref_reqs.id ref_req, base.t base, is_ref.val ref_name
											, CASE WHEN length(base.val)!=0 THEN 0 ELSE base.t END is_ref
									FROM $z r JOIN $z def_reqs ON def_reqs.up=r.t AND def_reqs.t!=def_reqs.up
									JOIN $z base ON base.id=def_reqs.t JOIN $z is_ref ON base.t=is_ref.id
									LEFT JOIN $z ref_reqs ON ref_reqs.up=r.id AND ref_reqs.t=def_reqs.t
								WHERE r.t=$cur_ref_req and r.up=0 ORDER BY ref_reqs.ord", "Get ref's reqs");
			# Fetch extra fields for the value of the Ref list
			$joins = $reqs = $reqs_granted = $sub_reqs = $join_granted = $search_req = "";
			$req_count = 0;
			if(isset($search_arr[0]))
				if(strlen($search_arr[0]))
				{
					$GLOBALS["where"] = "";
					Construct_WHERE($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["base_typ"], array("F" => $search_arr[$req_count])
									, $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["base_typ"], FALSE);
					$search_req = str_replace("a".$blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["base_typ"].".val", "vals.val", $GLOBALS["where"]);
#print_r($GLOBALS);die($search_req);
				}
			while($row = mysqli_fetch_array($data_set))
			{
				$req = $row["id"];
				if(isset($row["ref_req"]))
				{
					$req_count++;
					if($row["is_ref"])	# Join requisites' tables
						$joins .= " LEFT JOIN ($z r$req CROSS JOIN $z a$req) ON r$req.up=vals.id AND a$req.id=r$req.t AND a$req.t=".$row["is_ref"];
					else
						$joins .= " LEFT JOIN $z a$req ON a$req.up=vals.id AND a$req.t=$req";
					$reqs .= ", $req"."val";	# Fetch Requisites' values
					$sub_reqs .= ", a$req.val $req"."val";
					if(isset($search_arr[$req_count]))	# Apply Req's filters, if any
						if(strlen($search_arr[$req_count]))
						{
							$GLOBALS["REV_BT"][$req] = $GLOBALS["REV_BT"][$row["base"]];
							$GLOBALS["where"] = "";
							Construct_WHERE($req, array("F" => $search_arr[$req_count]), 1, FALSE);
							$search_req .= $GLOBALS["where"];
						}
				}
				# Fetch grants to the reqs of the Referenced Object
				if(isset($GLOBALS["GRANTS"]["mask"][$req]))
				{
					unset($granted);
					foreach($GLOBALS["GRANTS"]["mask"][$req] as $mask => $level) # Apply all masks
					{
						$GLOBALS["where"] = $GLOBALS["join"] = "";
						if($GLOBALS["REV_BT"][$row["base"]])
							$GLOBALS["REV_BT"][$req] = $GLOBALS["REV_BT"][$row["base"]];
						else
						{
							$GLOBALS["REV_BT"][$req] = "REFERENCE";
							$GLOBALS["REF_typs"][$req] = $row["base"];
						}
						$GLOBALS["where"] = "";
#die("$req $cur_ref_typ ".$row["ref_req"]);
						Construct_WHERE($req, array("F" => $mask), $cur_ref_req, $req);
						if(isset($granted))
							$granted .= " OR ".substr($GLOBALS["where"], 4);
						else
							$granted = substr($GLOBALS["where"], 4);
						if(strpos($join_granted.$joins, "$z a$req") === FALSE) # Is the table joined already?
							$join_granted .= $GLOBALS["join"];
					}
					$reqs_granted .= " AND ($granted) ";
				}
			}
			# Fetch grants to the Referenced Object itself
			if(isset($GLOBALS["GRANTS"]["mask"][$cur_ref_req])){
				unset($granted);
				foreach($GLOBALS["GRANTS"]["mask"][$cur_ref_req] as $mask => $level) # Apply all masks
				{
					$GLOBALS["where"] = "";
					Construct_WHERE($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["base_typ"], array("F" => $mask), 1, FALSE);
					if(isset($granted))
						$granted .= " OR ".substr($GLOBALS["where"], 4);
					else
						$granted = substr($GLOBALS["where"], 4);
				}
				$reqs_granted .= str_replace("a".$blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["base_typ"].".val", "vals.val", " AND ($granted) ");
			}
			if($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"] != 0)
				$cur_val = " UNION (SELECT vals.id, vals.t, vals.val $sub_reqs FROM $z vals $joins WHERE vals.id='".$blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"]."') ";
			elseif(isset($_REQUEST["t".$blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"]]))
				$cur_val = " UNION (SELECT vals.id, vals.t, vals.val $sub_reqs FROM $z vals $joins WHERE vals.id='".addslashes($_REQUEST["t".$blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"]])."') ";
			else
				$cur_val = "";

			$sql = "SELECT vals.id, vals.t, vals.val ref_val $reqs 
						FROM (SELECT vals.id, vals.t, vals.val $sub_reqs FROM $z vals  $join_granted $joins, $z pars
						WHERE pars.id=vals.up AND pars.up!=0 AND vals.t!=1 AND vals.t=$cur_ref_req $search_val $reqs_granted $search_req LIMIT ".DDLIST_ITEMS.") vals
					$cur_val ORDER BY ref_val";
			$data_set = Exec_sql($sql, "Get Object ref reqs"); # Add_Obj_Ref_Reqs
			$blocks["ref_count"] = mysqli_num_rows($data_set); # Expand the list in case there are more
			while($row = mysqli_fetch_array($data_set))
			{
			    if((isset($GLOBALS["MULTI"][$cur_ref_typ])
							|| (!empty($GLOBALS["ObjectReqs"][$cur_ref_typ]["multiselect"]["id"])
									&& count($GLOBALS["ObjectReqs"][$cur_ref_typ]["multiselect"]["id"]) > 1))
			            && isset($GLOBALS["ObjectReqs"][$cur_ref_typ]["multiselect"])
						&& (!empty($GLOBALS["ObjectReqs"][$cur_ref_typ]["multiselect"]["val"])
							&& array_search($row["id"], $GLOBALS["ObjectReqs"][$cur_ref_typ]["multiselect"]["val"])))
			        continue;
				$i = 1; 
				$reqs = "";
				while($i <= $req_count){  # Append more identifying info to the dropdown list values
					$i++;
					if(strlen($row[$i]))
						$reqs .= " / ".$row[$i];
					else
						$reqs .= " / --";
				}
				$blocks[$block]["r"][] = $cur_ref_typ;
				$blocks[$block]["id"][] = $row["id"];
				$blocks[$block]["orig"][] = $row["t"];
				$blocks[$block]["val"][] = Format_Val_View($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["base_typ"]
															, htmlspecialchars($row["ref_val"])).$reqs;
				if(($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"] == 0) # The current value is empty
					# and we got the list value predefined from $_REQUEST
				  && isset($_REQUEST["t".$blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"]]))
				{
					if($_REQUEST["t".$blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"]] == $row["id"])
						$blocks[$block]["selected"][] = " SELECTED";
					else
						$blocks[$block]["selected"][] = "";
				}
#				trace(" SELECTED? ".$blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"] ."==". $row["id"]);
				if(isset($GLOBALS["MULTI"][$cur_ref_typ]) || (!empty($GLOBALS["ObjectReqs"][$cur_ref_typ]["multiselect"]["id"])
																&& count($GLOBALS["ObjectReqs"][$cur_ref_typ]["multiselect"]["id"]) > 1))
					$blocks[$block]["selected"][] = "";
				elseif($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"] == $row["id"])
					$blocks[$block]["selected"][] = " SELECTED";
				elseif(($blocks["ref_count"] == 1) 
						&& (isset($_REQUEST["t".$blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"]])
								|| isset($_REQUEST["SEARCH_".$blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"]])))
					$blocks[$block]["selected"][] = " SELECTED";
				else
					$blocks[$block]["selected"][] = "";
			}
			break;
			
		case "&seek_refs":
			if($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["disabled"] == "")
				if(($blocks["ref_count"] >= DDLIST_ITEMS)  # We got more items, than DDLIST_ITEMS
					|| isset($GLOBALS["search"][$blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"]])){ # or got the search criteria
					# Fill in the received search criteria, if any
					$blocks[$block]["search"][] = "".$GLOBALS["search"][$blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"]];
					$blocks[$block]["more"][] = "1";
				}
			break;
		
		case "&uni_obj_list":
		    if(isset($_GET["val"]))
		        $cond = " AND a.val LIKE '".addslashes($_GET["val"])."'";
		    else
		        $cond = "";
			$sql = "SELECT a.id, a.val, a.t, reqs.t reqs_t, reqs.up FROM $z a LEFT JOIN $z reqs ON reqs.up=a.id AND reqs.t!=reqs.up
						WHERE a.up=0 AND a.id!=a.t AND a.val!='' AND a.t!=0 $cond ORDER BY a.val";
			$data_set = Exec_sql($sql, "Get all independent Typs");
			while($row = mysqli_fetch_array($data_set))  # All but buttons and calculatables
				if(($GLOBALS["REV_BT"][$row["t"]] != "CALCULATABLE") && ($GLOBALS["REV_BT"][$row["t"]] != "BUTTON"))
				{
				    $base[$row["id"]] = $row["t"];
					if(!isset($req[$row["id"]]))  # Not used as Req yet
						$typ[$row["id"]] = $row["val"];
					if($row["reqs_t"] # Check if our Reqs are on list of independents and remove them
					            && ($row["reqs_t"] !== $row["up"])){	# and is not a Req of itself
						unset($typ[$row["reqs_t"]]);
						$req[$row["reqs_t"]] = "";	# Remember the Req ID
					}
				}
			if(count($typ))
				foreach($typ as $id => $val)
					if(Grant_1level($id))
					{
						$blocks[$block]["id"][] = $id;
						$blocks[$block]["val"][] = htmlspecialchars($val);
						$blocks[$block]["type"][] = $base[$id];
					}
			if(isApi()){
			    $json = Array();
			    foreach($blocks[$block]["id"] as $key => $value)
			        $json[$value] = $blocks[$block]["val"][$key];
            	api_dump(json_encode($json, JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE));
			}
			break;

		case "&uni_obj":
#print_r($GLOBALS);die();
		    if(isset($_REQUEST["_m_del_select"]) && $_SERVER["REQUEST_METHOD"] !== "POST")
				die(t9n("[RU]Для удаления записей используйте метод POST[EN]Please use a POST request to delete records"));
		    if(isset($_POST["bki"]) || isset($_GET["bki"]))
				$GLOBALS["dataExport"] = Array();
		    elseif(isset($_POST["json_export"]) || isset($_GET["json_export"])){	# issue #4968: тот же экспорт, формат JSON
				$GLOBALS["dataExport"] = Array();
				$GLOBALS["jsonExport"] = TRUE;
		    }
			if($f_u > 1){
				if(isset($_REQUEST["_m_del_select"])){ # The user tries to drop the selection
        		    if($_SERVER["REQUEST_METHOD"] !== "POST")
        				die(t9n("[RU]Для удаления записей используйте метод POST[EN]Please use a POST request to delete records"));
					check();
					Check_Grant($f_u, $id);  # Check the delete grant
				}
				elseif(Check_Grant($f_u, $id, "READ", FALSE) === FALSE)
					if(isApi())	# #4234: API-чтение без READ-гранта
						my_die(t9n("[RU]У вас нет доступа на чтение записей объекта $id (родитель $f_u)[EN]You have no READ grant to object $id (parent $f_u)"), "403 Forbidden");
					else
						break;
			}
			elseif(isset($_REQUEST["_m_del_select"])){ # The user tries to drop the selection
				check();
				if(Grant_1level($id) != "WRITE")
					die(t9n("[RU]У вас нет доступа на изменение этих данных[EN]You have no grant to delete this data"));
			}
			elseif(Grant_1level($id) === FALSE)
				if($blocks["&main"]["CUR_VARS"]["parent_obj"])	# Array req via links
					Check_Grant($blocks["&main"]["CUR_VARS"]["parent_obj"], $id, "READ");
				elseif(isApi())	# #4234: API-чтение таблицы без READ-гранта верхнего уровня → внятная ошибка, а не пустой ответ
					my_die(t9n("[RU]У вас нет доступа на чтение этой таблицы ($id)[EN]You have no READ grant to this table ($id)"), "403 Forbidden");
				else
					break;
			if($f_u <= 1)
				Ref_only_hide($id);	# python2node#1449: справочник по ссылке — главное значение и реквизиты ссылки
			if((Grant_1level($id) == "WRITE") || Check_Grant($f_u, $id, "WRITE", FALSE))
				$blocks[$block]["create_granted"][] = "block";
			else
				$blocks[$block]["create_granted"][] = "none";

			if(isset($_REQUEST["order_val"]))
				$GLOBALS["ORDER_VAL"] = $_REQUEST["order_val"]=="val" ? "val" : (int)$_REQUEST["order_val"];
			elseif(isset($_REQUEST["ORDER"])){
				$tmp = (int)$_REQUEST["ORDER"];
				if($tmp < 1){
					$_REQUEST["ORDER"] = abs((int)$_REQUEST["ORDER"]);
					$_REQUEST["desc"] = 1; // Revert the order
				}
				$GLOBALS["ORDER_VAL"] = $_REQUEST["ORDER"]=="$id" ? "val" : (int)$_REQUEST["ORDER"];
			}
			else
				$GLOBALS["ORDER_VAL"] = 0;
# Gather all filter values to preserve them in HREF
			$f = "";
			foreach($_REQUEST as $key => $value)
				if(($value!="") && (preg_match("/(F\_|FR\_|TO\_)/", $key)))
					$f .= "&".$key."=".str_replace("\"", "&#34;", $value);
			if(isset($_REQUEST["f_show_all"]))
				$f .= "&f_show_all=1";
			if(isset($_REQUEST["full"]))
				$f .= "&full=0";
			if(isset($_REQUEST["lnx"]))
				if($_REQUEST["lnx"] == 1)
					$f .= "&lnx=1";
			$GLOBALS["FILTER"] = $f; # Remember the filter to use it in other blocks
			if(!isset($_REQUEST["desc"]) && ($GLOBALS["ORDER_VAL"]==="val")) # Revert the sort order, if needed
				$blocks[$block]["filter"][] = "$f&desc=0";
			else
				$blocks[$block]["filter"][] = $f;
			if(isset($blocks["&main"]["CUR_VARS"]["title"]))
			{
				$GLOBALS["parent_id"] = $f_u;
				$GLOBALS["parent_val"] = 0;

				$blocks[$block]["id"][] = $GLOBALS["GLOBAL_VARS"]["api"]["type"]["id"] = $id;
				$blocks[$block]["up"][] = $GLOBALS["GLOBAL_VARS"]["api"]["type"]["up"] = ($f_u > 1) ? $f_u : 1;
				$blocks[$block]["typ"][] = $id;
				$blocks[$block]["val"][] = $GLOBALS["GLOBAL_VARS"]["api"]["type"]["val"] = $blocks["&main"]["CUR_VARS"]["title"];
				$blocks[$block]["base_typ"][] = $GLOBALS["GLOBAL_VARS"]["api"]["base"]["id"] = $blocks["&main"]["CUR_VARS"]["typ"];
				$blocks[$block]["unique"][] = $GLOBALS["GLOBAL_VARS"]["api"]["base"]["unique"] = $blocks["&main"]["CUR_VARS"]["unique"] === "1" ? "unique" : "";
				$GLOBALS["REV_BT"][$id] = $GLOBALS["GLOBAL_VARS"]["api"]["type"]["base"] = $GLOBALS["REV_BT"][$blocks["&main"]["CUR_VARS"]["typ"]]; # the base type
				$blocks[$block]["f_i"][] = isset($_REQUEST["F_I"]) ? (int)$_REQUEST["F_I"] : "";
				$blocks[$block]["f_u"][] = isset($_REQUEST["F_U"]) ? (int)$_REQUEST["F_U"] : "";

				if(isset($_REQUEST["switch_links"]))
					$GLOBALS["lnx"] = ($_REQUEST["lnx"] == 1) ? 0 : 1;
				else
					$GLOBALS["lnx"] = isset($_REQUEST["lnx"]) ? (int)$_REQUEST["lnx"] : 0;

				$blocks[$block]["lnx"][] = $GLOBALS["lnx"];
				if($GLOBALS["lnx"] == 1)
				{
					$data_set = Exec_sql("SELECT typs.id, typs.up, objs.val, refs.val refr, typs.val attr
									FROM $z a, $z typs, $z objs, $z refs
									WHERE a.t=$id AND a.up=0 AND typs.t=a.id AND objs.id=typs.up AND refs.id=a.t"
							, "Get Links to this object");
					$GLOBALS["links"] = $GLOBALS["links_val"] = Array();
					while($row = mysqli_fetch_array($data_set))
					{
						$GLOBALS["links"][$row["id"]] = $row["up"];
						$GLOBALS["links_val"][$row["id"]] = $row["val"].".".FetchAlias($row["attr"], $row["refr"]);
					}
				}
#print_r($GLOBALS);die();
			}
			break;

		case "&uni_obj_parent":
			if($f_u > 1)
			{
				$data_set = Exec_sql("SELECT typs.id, typs.val typ, objs.val name, objs.up, base.t base FROM $z objs, $z typs, $z base
									WHERE typs.id=objs.t AND objs.id=$f_u AND base.id=typs.t", "Get Typ name and type");
				if($row = mysqli_fetch_array($data_set))
				{
					$blocks[$block]["tid"][] = $row["id"];
					$blocks[$block]["typ"][] = $row["typ"];
					$blocks[$block]["name"][] = Format_Val_View($row["base"], $row["name"]);
					$blocks[$block]["up"][] = $row["up"];
        			if(isApi())
        			{
            		    $GLOBALS["GLOBAL_VARS"]["api"]["parent"]["id"] = $row["id"];
            		    $GLOBALS["GLOBAL_VARS"]["api"]["parent"]["name"] = $row["name"];
            		    $GLOBALS["GLOBAL_VARS"]["api"]["parent"]["type"] = $row["typ"];
            		    $GLOBALS["GLOBAL_VARS"]["api"]["parent"]["up"] = $row["up"];
        			}
        			Check_Val_granted($row["id"], $blocks[$block]["name"][0], $row["id"]);
				}
			}
			else
                if(isset($GLOBALS["GRANTS"]["mask"][$blocks["&main"]["CUR_VARS"]["parent_obj"]]))
                    die(t9n("[RU]К объекту задан доступ по маске родителя - укажите ID родителя[EN]A mask is defined for the parent - please provide parent ID"));
			break;

		case "&uni_obj_head":
			if(isset($_POST["import"])||isset($_GET["import"])){
				Limit_time(300);  # #4322: импорт файла — длинная операция (потолок 600 c)
				check();
				constructHeader($id);
				$max_size = 8388608;
				if(!is_file($_FILES["bki_file"]["tmp_name"]))
					die(t9n("[RU]Выберите файл (максимальный размер: $max_size Б)[EN]Please select a file (max size is $max_size Bytes)"));
				if($_FILES["bki_file"]["size"] > $max_size)
					die(t9n("[RU]Ошибка. Максимальный размер файла: $max_size Б[EN]The maximum file size is $max_size B)"));
				$up = ($GLOBALS["parent_id"] > 1) ? $GLOBALS["parent_id"] : 1;
				$handle = fopen($_FILES["bki_file"]["tmp_name"], "r");
				logImportBegin("bki", $id, $_FILES["bki_file"]["name"]);  # #5104: импорт — одной сводкой
				$plain_data = $json_import = false;
				$buffer = fgets($handle);
                # Remove BOM, if exists
            	if(substr($buffer, 0, 3) == pack('CCC', 0xef, 0xbb, 0xbf))
                    $buffer = substr($buffer, 3);
                if(substr($buffer, 0, 4) === "DATA")
                {
				    $plain_data = true; // Plain data with no definitions - the exact structure is already in place
				    logImportKind("csv");
				    trace("Plain DATA");
				    $i = $id;
                }
                elseif(substr(ltrim($buffer), 0, 1) === "{")
                {	# issue #4968: JSON-архив — метаданные и данные одним документом
                    try{
                        $archive = JsonArchiveDecode(file_get_contents($_FILES["bki_file"]["tmp_name"]));
                        $archive = JsonArchiveNormalize($archive);	# issue #4983: v2 сводится к виду v1
                    }
                    catch(JsonArchiveError $e){
                        my_die(t9n("[RU]Архив не загружен: [EN]Archive not loaded: ").$e->getMessage());
                    }
                    $json_import = true;
                    logImportKind("json");
                    $plain_data = true;	// Строки архива едут в общий разбор данных
                    trace("JSON archive, ".count($archive["rows"])." rows");
                    $i = $id;
                }
                else
    				$i = (int)substr($buffer, 0, strpos($buffer, ":"));
				if((!isset($GLOBALS["GRANTS"]["EXPORT"][1]) || !isset($GLOBALS["GRANTS"][1]) || $GLOBALS["GRANTS"][1] !== "WRITE")
				            && (!isset($GLOBALS["GRANTS"]["EXPORT"][$i]) || !isset($GLOBALS["GRANTS"][$i]) || $GLOBALS["GRANTS"][$i] !== "WRITE")
				            && ($GLOBALS["GLOBAL_VARS"]["user"] != "admin") && ($GLOBALS["GLOBAL_VARS"]["user"] != $z)){
				    $ok = false;
				    if(isset($_POST["F_U"]))
				        $ok = Check_Grant((int)$_POST["F_U"], $i);
				    else if(isset($_POST["autoParent"]))
				        if($row = mysqli_fetch_array(Exec_sql("SELECT req.id FROM $z par, $z req WHERE par.up=0 AND req.up=par.id AND req.t!=req.up AND req.t=$i AND par.id=".(int)$_POST["autoParent"], "Get req ID")))
    						$ok = isset($GLOBALS["GRANTS"]["EXPORT"][$row["id"]]) && $GLOBALS["GRANTS"][$row["id"]] === "WRITE";
    				if(!$ok)
					    die(t9n("[RU]У вас нет прав на загрузку объектов этого типа ($i)[EN]You are not granted to upload this type of objects ($i)"));
				}
				if($i > 1)
					constructHeader($i);	# Retrieve the existing data structure
				else
					die(t9n("[RU]Недопустимый тип метаданных $i [EN]Invalid metadata type $i"));
				$count = 1;
				# issue #5673: пробный прогон — только для строк DATA: схема файла и JSON-архив
				# создают колонки раньше, чем начинается разбор строк
				if(!empty($_REQUEST["dryRun"]) && (!$plain_data || $json_import))
					my_die(t9n("[RU]Пробный прогон доступен только для файла данных (DATA)[EN]Dry run is available for a DATA file only"));
				if(!$plain_data){
#				print_r($GLOBALS);die($i);
    				# Check Typ's independence
    				if($i != $GLOBALS["GLOBAL_VARS"]["id"])
    				{
    					$sql = "SELECT a.val FROM $z a LEFT JOIN $z refs ON refs.id=a.t AND refs.t!=refs.id 
    								LEFT JOIN ($z obj CROSS JOIN $z req) ON obj.up=0 AND req.up=obj.id AND req.t=a.id
    							WHERE a.id=$i";
    					$data_set = Exec_sql($sql, "Check Typ's independence");
    					if($row = mysqli_fetch_array($data_set))
    					{
    						if(($up == 1) && ($row["up"] != 0))
    							die(t9n("[RU]Реквизит типа \"".$row[0]."\" (id=$i) необходимо загружать в его родительской записи".
    							    "[EN]The object \"".$row[0]."\" (id=$i) should be uploaded under its parent"));
    					}
    					else
    						if($up != 1)
    							die(t9n("[RU]Несуществующий реквизит типа $i (реквизиты можно импортировать только в составе типа)".
    							       "[EN]Non-exiting attribute of $i (attributes are uploaded within its parent definition)"));
    #print_r($GLOBALS);die($i);
    				}
    				# Validate Parent ID
    				if($up != 1)
    				{
    					$data_set = Exec_sql("SELECT reqs.t req, a.t par FROM $z a LEFT JOIN $z reqs ON reqs.up=a.t AND reqs.t!=reqs.up AND reqs.t=$i WHERE a.id=$up"
    										, "Validate Parent ID");
    					if($row = mysqli_fetch_array($data_set))
    					{
    						if($row["req"] != $i)
    							die(t9n("[RU]Реквизит типа $i отсутствует у родителя $up типа[EN]The $i type is missing from the $up type parent".$row["par"]));
    					}
    					else
    						die(t9n("[RU]Родительская запись с id=$i не найдена[EN]Parent record with id=$i not found"));
    				}
    				while(true)
    				{
    					if($buffer=="DATA\r\n" || $buffer=="DATA\n")	# Types end, data begins
    					{
    					    trace(" Types end, data begins");
    						break;
    					}
    					$object = explode(";", HideDelimiters($buffer));	# Get Types array
    					array_pop($object);	# Cut off the empty item after the last semi-colon
    					$order = 0;
    			        trace("typ ".$object[0]);
    					$typ = explode(":",  $object[0]);	# Get Type's attributes
    					$obj = $typ[0];
					if($obj == "subst")	# issue #5095: термин - "subst:ТЕРМИН:ВЛАДЕЛЕЦ:<подпись реквизита>"
					{
						$GLOBALS["imported_terms"][] = $typ;
						if(feof($handle))
							    break;
						$buffer = fgets($handle);
						continue;
					}
    					foreach($object as $value)
    					    $GLOBALS["imported"][$obj][$order++] = UnHideDelimiters($value);
    			        trace("(".$count++.") check $obj");
    			        if(count($typ) > 2) # Not a Reference type
        				    if(IsOccupied($obj)) # Check if the ID is occupied and resolve the conflict, if any
        				    {
            			        trace(" $obj is occupied");
            				    constructHeader($obj);
        				        if($GLOBALS["local_struct"][$obj][0] != $GLOBALS["imported"][$obj][0])
        				            ResolveType($typ);
        				    }
        				    else # The ID is free - create the Object with this ID
        				    {
        				        trace(" create the Object ".$obj);
                                exec_sql("INSERT INTO $z (id, up, ord, t, val) VALUES ($obj, 0, ".(isset($typ[3])?"1":"0").", ".$GLOBALS["BT"][$typ[2]].", '".addslashes(ImportDbName($typ[1]))."')"
                                            , "Import Obj with ID");	# Имя в базе лежит без экранирования
                                $GLOBALS["local_struct"][$obj][0] = $GLOBALS["imported"][$obj][0];
        				    }
        				if(feof($handle))
        				    break;
    					$buffer = fgets($handle);
    				}
    #print_r($GLOBALS);my_die();
                    trace("Start reconciling the objects");
                    $GLOBALS["local_types"] = Array();
    				foreach($GLOBALS["imported"] as $par => $reqs)
    				{
    			        $parent = CheckSubst($par);
    			        foreach($reqs as $order => $req)
    			        {
    				        if($order == 0)
    				            continue;
    				        trace(" Imported req $order ".$reqs[$order]);
    			            $typ = UnHideDelimiters(explode(":",  HideDelimiters($req)));
    			            $subst = isset($GLOBALS["local_struct"]["subst"]) ? $GLOBALS["local_struct"]["subst"] : Array();
    			            $value = ImportReqSignature($typ, $subst);
    			            $local_type = ImportMatchLocalReq($value, $GLOBALS["local_struct"][$parent]);
    				        if($local_type)
    				        {
    				            $local_value = $GLOBALS["local_struct"][$parent][$local_type];
        				        trace("  match found for $value: $req => $local_value");
        				        # Разбор данных ждёт здесь id РЕКВИЗИТА: он идёт в t/val строки данных
        				        # (Insert_batch) и по нему же смотрятся $GLOBALS["refs"] и ["MULTI"].
        				        $GLOBALS["local_types"][$par][$order] = $local_type;
    				        }
    				        elseif($typ[0] == "ref")
    				        {
    						    trace(" Define ref req $order ".$typ[1]." as $req. Ref ID is ".$typ[2]);
    						    $reqID = $typ[1];
    						    $refID = $typ[2];
                                $obj = explode(":",  $GLOBALS["imported"][$typ[2]][0]);
    						    trace("  ref Obj is ".$obj[1]." substituted by ".CheckSubst($obj[1]));
    						    $obj = CheckSubst($obj[1]);
        						# Create a ref to Object, if not exists
    							if(IsOccupied($refID))
    							{
    							    $row = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE up=0 AND t=$obj AND val=''", "Seek Ref"));
    							    if($row["id"])
    							    {
    							        $refID = $row["id"];
    							        trace("  the ref $refID to $obj exists");
    							    }
    							    else
                                        $refID = $GLOBALS["local_struct"]["subst"][$refID] = Insert(0, 0, $obj, "", "Import Ref without ID");
    							}
                                else
                                    exec_sql("INSERT INTO $z (id, up, ord, t, val) VALUES ($refID, 0, 0, $obj, '')", "Import Ref with ID");
    	    		            $GLOBALS["refs"][$refID] = "";
        						# Create a ref Req, if not exists
    							if(IsOccupied($reqID))
    							{
    							    $row = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE t=$refID AND up=$parent", "Seek ref Req"));
    							    if($row["id"])
    							    {
    							        $reqID = $row["id"];
    							        trace("  the ref req $reqID to $obj exists");
    							    }
    							    else
                                        $reqID = $GLOBALS["local_struct"]["subst"][$reqID] = Insert($parent, $order, $refID, isset($typ[3])?UnMaskDelimiters($typ[3]):""
                                                        , "Import ref Req without ID");
    							}
                                else
                                    exec_sql("INSERT INTO $z (id, up, ord, t, val) VALUES ($reqID, $parent, $order, $refID, '')", "Import ref Req with ID");
                                trace("  attrs:".(isset($typ[3])?UnMaskDelimiters($typ[3]):""). " - multi");
								if(FieldAttrsHasMulti(isset($typ[3])?UnMaskDelimiters($typ[3]):"")){
									$GLOBALS["MULTI"][$reqID] = $obj;
									trace("set $reqID = $obj MULTI");
								}
    	    		            # По id реквизита лежит ЦЕЛЕВОЙ ТИП ссылки — так же, как это делает
    	    		            # constructHeader; разбор данных берёт отсюда тип создаваемой записи.
    	    		            $GLOBALS["refs"][$reqID] = $obj;
                                $GLOBALS["local_types"][$par][$order] = CheckSubst($reqID);
    				        }
    				        elseif($typ[0] == "arr")
    				        {
        				        $i = CheckSubst($typ[1]);
    						    trace("   Define array req ".$typ[1]." $reqs[$order] as ".$GLOBALS["imported"][$typ[1]][0]);
            				    $reqID = Insert($parent, $order, $i, isset($typ[2])?UnMaskDelimiters($typ[2]):"", "Import arr Req");
    							$GLOBALS["local_struct"][$parent][$reqID] = $reqs[$order];	# Register the new Req
        				        $GLOBALS["local_types"][$par][$order] = $reqID;
        				        $GLOBALS["parents"][$i] = $parent;
    				        }
        				    else # A plain req - find an analogue or register the new one
        				    {
        				        trace("   $req is a plain req - find an analogue or register the new one");
    							# Имя реквизита сравнивается с базой снятым: в файле оно экранировано,
    							# а разбор строки спрятал экранированные разделители в маркеры.
    							$name = ImportDbName($typ[0]);
    							$data_set = Exec_sql("SELECT id FROM $z WHERE val='".addslashes($name)."' AND up=0 AND id!=t AND t=".$GLOBALS["BT"][$typ[1]], "Seek Req Typ");
    							if($row = mysqli_fetch_array($data_set))	# The Type of the Req exists - add the Req to the Type
    								$i = $row["id"];
    							else	# No analogue, register the new one
    								$i = Insert(0, 0, $GLOBALS["BT"][$typ[1]], $name, "Import new Type for Req");
    							$i = Insert($parent, Get_Ord($parent), $i, isset($typ[2])?UnMaskDelimiters($typ[2]):"", "Import new Req");
    							$GLOBALS["local_struct"][$parent][$i] = $req;	# Register the new Req
    							$GLOBALS["base"][$i] = (string)$GLOBALS["BT"][$typ[1]];	# Значения этой колонки форматируются по её базовому типу
        				        $GLOBALS["local_types"][$par][$order] = $i;
        				    }
        		        }
    				}
				# issue #5095: связать термины файла (subst:...) с местными реквизитами
				# и разметить реквизиты, несущие литералы-значения справочников
				if(isset($GLOBALS["imported_terms"]))
					Import_map_terms($GLOBALS["imported_terms"], $GLOBALS["imported"], $GLOBALS["local_types"], $GLOBALS["local_struct"], $GLOBALS["warning"]);
				$GLOBALS["lit_fields"] = Import_lit_fields($GLOBALS["imported"]);
				}
				trace("Data");
#print_r($GLOBALS);my_die();
				$GLOBALS["cur_parent"][0] = $up;
				if(!empty($_REQUEST["dryRun"]))	# issue #5673: дальше функции записи ничего не пишут
					$GLOBALS["IMPORT_DRY"] = TRUE;
				if($json_import){	# issue #4968: свести колонки архива со структурой таблицы, недостающие создать
					$jsonColumns = JsonArchiveReconcile($archive, $id);
					$jsonRow = 0;
				}
				if($plain_data){
				    $getParent = FALSE;
					if(isset($GLOBALS["cur_parent"][$GLOBALS["parents"][$id]])){
						$parent = $GLOBALS["cur_parent"][$GLOBALS["parents"][$id]];
						if($parent != 1)
    						$cur_order = Get_ord($parent, $id);
					}
					else
						$parent = 1;
				    if(isset($_POST["autoParent"])){ // Override the parent in case it is to be derived from the first column
			            $getParent = TRUE;
			            $parentType = (int)$_POST["autoParent"];
			            if($parentType > 1){
    					    $sql = "SELECT par.t FROM $z par, $z req WHERE par.up=0 AND req.up=par.id AND par.id=$parentType AND req.t=$id";
    						if($row = mysqli_fetch_array(Exec_sql($sql, "Get parent and its type"))){
        			            $parentBase = $row["t"];
        			            $knownParents = Array();
    						}
        		            else
    					        my_die(t9n("[RU]Не найден родитель (autoParent)[EN]Parent not found (autoParent)"));
			            }
    		            else
					        my_die(t9n("[RU]Неверный тип родителя (autoParent)[EN]Wrong parent type (autoParent)"));
				    }
					if(isset($GLOBALS["local_types"][$id])){
						$typesCount = count($GLOBALS["local_types"][$id]);
						trace("local_types: ".print_r($GLOBALS["local_types"][$id], true));
					}
					else{
						$typesCount = count($GLOBALS["local_struct"][$id]);
						trace("local_struct: ".print_r($GLOBALS["local_struct"][$id], true));
					}
					if($getParent)
					    $typesCount++;
					$isUnique = $GLOBALS["uniq"][$id] === "1";
					$keyReqsForDelete = UniqueKeyReqs($id);
					# issue #5673: ключ обновления, выбранный при загрузке, — один реквизит таблицы
					# (importKey = его id) или первая колонка (importKey = id таблицы). Он заменяет
					# ключ из настроек таблицы только в этом импорте. Строка с пустым ключом
					# ни с чем не сопоставляется: она пропускается.
					$importKey = isset($_REQUEST["importKey"]) ? (int)$_REQUEST["importKey"] : 0;
					if($importKey){
						if($importKey == $id){
							$isUnique = TRUE;
							$keyReqsForDelete = array();
						}
						elseif(isset($GLOBALS["local_struct"][$id][$importKey]) && count($keyReqsForDelete = UniqueKeyReqs($id, $importKey)))
							$isUnique = FALSE;
						else
							my_die(t9n("[RU]Ключ обновления $importKey не является колонкой таблицы $id[EN]Update key $importKey is not a column of the table $id"));
					}
					# issue #5673: пробелы и пустое «да/нет» не стирают значения записи
					$keepFilled = !empty($_REQUEST["keepFilled"]);
					$stat = array("created" => 0, "updated" => 0, "unchanged" => 0, "deleted" => 0, "skipped" => 0
					            , "parents" => 0, "refs" => array());
					$GLOBALS["IMPORT_WRITES"] = 0;
					$ic = ImportChecks($id);	# crm#5892: проверки перед записью, флаг tx — файл одной транзакцией
				    trace("$id is ".($isUnique?"":"not ")."unique");
    				while($json_import ? ($jsonRow < count($archive["rows"])) : !feof($handle)){
    					if($json_import){	# issue #4968: строка архива — тот же позиционный массив, что и строка файла
    					    try{
        					    $object = JsonArchiveRowValues($archive["rows"][$jsonRow++], $jsonColumns, $getParent);
    					    }
    					    catch(JsonArchiveError $e){
    					        my_die(t9n("[RU]Строка $jsonRow архива: [EN]Archive row $jsonRow: ").$e->getMessage());
    					    }
    					    $buffer = "JSON #$jsonRow";
    					}
    					else{
        					$buffer = fgets($handle);	# Read the line
        					if(strlen($buffer)==0)
        						continue;
        					$object = UnHideDelimiters(explode(";", HideDelimiters($buffer)));	# Get fields array
    					}
                        if($object[0] == ""){
                            // issue #2522: if the Type has uniqueness defined by composite key reqs, an emptied
                            // first column means the source row was cleared — find the existing record by the
                            // remaining columns and delete it. Without uniqueness keep the legacy skip behavior.
                            if(count($keyReqsForDelete) && !$getParent){
                                if(!$json_import){	# в архиве строка уже целая — дочитывать и подрезать нечего
                                    while(count($object) <= $typesCount){	# There might be line breaks
                                        if(feof($handle))
                                            my_die(t9n("[RU]Неожиданный конец файла [EN]Unexpected end of file"));
                                        $buffer .= fgets($handle);
                                        $object = UnHideDelimiters(explode(";", HideDelimiters($buffer)));
                                        $count++;
                                    }
                                    end($object);
                                    $object[key($object)] = rtrim(current($object), "\t\n\r\0\x0B");
                                }
                                // Build composite key values from the remaining columns
                                $keyValuesForDelete = array();
                                $ord = 0;
                                foreach($GLOBALS["local_struct"][$id] as $reqId => $reqName){
                                    if($reqId == 0) continue;
                                    $ord++;
                                    if(!isset($keyReqsForDelete[$reqId])) continue;
                                    $req = $keyReqsForDelete[$reqId];
                                    $rawVal = ImportField($object, $ord, $json_import);
                                    $keyValuesForDelete[$reqId] = $req["ref_id"]
                                        ? UniqueKeyNormalizeRefs($req, $rawVal)
                                        : array("kind" => "value", "value" => UniqueKeyNormalizeValue($req["t"], $rawVal));
                                }
                                foreach($keyReqsForDelete as $reqId => $req){
                                    if(!isset($keyValuesForDelete[$reqId]))
                                        $keyValuesForDelete[$reqId] = $req["ref_id"]
                                            ? array("kind" => "ref", "ref_id" => (int)$req["ref_id"], "values" => array(), "multi" => $req["multi"], "has_missing_ref" => false)
                                            : array("kind" => "value", "value" => "");
                                }
                                $parentForDelete = isset($parent) ? $parent : 1;
                                // Pass includeVal=false: the first column is empty, so do not filter by obj.val
                                if($existingRow = FindUniqueRecordDuplicate($id, 0, $parentForDelete, "", $keyValuesForDelete, false)){
                                    if(ImportDeleteDenied($ic, $existingRow["id"], $count + 1, $stat)){	# crm#5892
                                        $count++;
                                        continue;
                                    }
                                    trace(" issue-2522: empty first column, deleting existing #".$existingRow["id"]." by composite key");
                                    Delete($existingRow["id"]);
                                    $stat["deleted"]++;
                                    $GLOBALS["warning"] .= t9n("[RU]Удалена запись типа $id с пустым значением (строка $count)[EN]Deleted record of type $id with empty value (string #$count)");
                                    $count++;
                                    continue;
                                }
                            }
                            $GLOBALS["warning"] .= t9n("[RU]Пропущен пустой объект типа $id (строка $count)[EN]Empty object of type $id skipped (string #$count)");
                            $stat["skipped"]++;
                            #my_die(t9n("[RU]Пустой объект типа $id (строка $count)[EN]Empty object of type $id (string $count)"));
                            continue;
                        }
    					if(!$json_import){	# в архиве строка уже целая — дочитывать и подрезать нечего
        					while(count($object) <= $typesCount)	# There might be line breaks
        					{
        					    if(feof($handle))
        					        my_die(t9n("[RU]Неожиданный конец файла [EN]Unexpected end of file"));
        						$buffer .= fgets($handle);	# Continue retrieving lines until we collect all the Reqs
        						$object = UnHideDelimiters(explode(";", HideDelimiters($buffer)));
            					$count++;
        					}
        					end($object);
        					$object[key($object)] = rtrim(current($object), "\t\n\r\0\x0B"); // Remove CR, LF and other ending chars, if any
    					}
    					unset($existing);
        				trace("(".$count++.") Buffer: $buffer");
    					$writes = $GLOBALS["IMPORT_WRITES"];	# issue #5673: записи этой строки — «обновлено» или «без изменений»
    					ImportRowBegin($ic, $stat);	# crm#5892: без tx — транзакция строки
    					if($getParent){
    					    $orid = is_numeric($object[0]) ? "OR par.id=".(int)$object[0] : "";
    					    $parentVal = Format_Val($parentBase, ImportField($object, 0, $json_import));
    					    $sql = "SELECT par.id, max(reqs.ord) ord FROM $z par LEFT JOIN $z reqs ON reqs.up=par.id AND reqs.t=$id "
    					                ."WHERE par.t=$parentType AND (par.val='".addcslashes($parentVal, "\\\'")."' $orid)  HAVING par.id IS NOT NULL";
    					    # issue #5673: родитель, «созданный» пробным прогоном, есть только в этом наборе
							if(!empty($GLOBALS["IMPORT_DRY"]) && isset($GLOBALS["IMPORT_DRY_PARENTS"][$parentVal])){
							    $parent = $GLOBALS["IMPORT_DRY_PARENTS"][$parentVal];
							    $cur_order = 1;
							}
							elseif($row = mysqli_fetch_array(Exec_sql($sql, "Get the parent and order for this rec"))){
							    $parent = $row["id"];
							    $cur_order = 1+$row["ord"];
							}
						    elseif(isset($_POST["createParent"])){
						        $parent = Insert(1, 1, $parentType, addcslashes($parentVal, "\\\'"), "Auto create parent");
						        $cur_order = 1;
						        $stat["parents"]++;
						        if(!empty($GLOBALS["IMPORT_DRY"]))
						            $GLOBALS["IMPORT_DRY_PARENTS"][$parentVal] = $parent;
						    }
						    else{
                                $GLOBALS["warning"] .= t9n("[RU]Пропущен объект с ненайденным родителем (строка $count)[EN]The object skipped for no parent found (string #$count)");
                                $stat["skipped"]++;
                                continue;
						    }
						    array_shift($object);
						    // issue #2524/#2530: under getParent the type value lives in the second column (now $object[0]
						    // after the shift). If it was cleared in the source: if uniqueness is defined, find the
						    // existing record under the resolved parent and delete it; otherwise skip the record.
						    if($object[0] === "" && empty($_REQUEST["allowEmptyValue"])){
						        if(count($keyReqsForDelete)){
						            $keyValuesForDelete = array();
						            $ord = 0;
						            foreach($GLOBALS["local_struct"][$id] as $reqId => $reqName){
						                if($reqId == 0) continue;
						                $ord++;
						                if(!isset($keyReqsForDelete[$reqId])) continue;
						                $req = $keyReqsForDelete[$reqId];
						                $rawVal = ImportField($object, $ord, $json_import);
						                $keyValuesForDelete[$reqId] = $req["ref_id"]
						                    ? UniqueKeyNormalizeRefs($req, $rawVal)
						                    : array("kind" => "value", "value" => UniqueKeyNormalizeValue($req["t"], $rawVal));
						            }
						            foreach($keyReqsForDelete as $reqId => $req){
						                if(!isset($keyValuesForDelete[$reqId]))
						                    $keyValuesForDelete[$reqId] = $req["ref_id"]
						                        ? array("kind" => "ref", "ref_id" => (int)$req["ref_id"], "values" => array(), "multi" => $req["multi"], "has_missing_ref" => false)
						                        : array("kind" => "value", "value" => "");
						            }
						            if(($existingRow = FindUniqueRecordDuplicate($id, 0, $parent, "", $keyValuesForDelete, false))
						                    && !ImportDeleteDenied($ic, $existingRow["id"], $count, $stat)){	# crm#5892
						                trace(" issue-2524: empty value under getParent, deleting existing #".$existingRow["id"]." by composite key (parent=$parent)");
						                Delete($existingRow["id"]);
						                $stat["deleted"]++;
						                $GLOBALS["warning"] .= t9n("[RU]Удалена запись типа $id с пустым значением (строка $count)[EN]Deleted record of type $id with empty value (string #$count)");
						                $count++;
						            }
						            elseif(!$existingRow)
						                $stat["skipped"]++;
						        } elseif($isUnique && !$importKey){	# issue #5673: пустой ключ-колонка ничего не удаляет
						            // issue #2530: simple uniqueness — find the existing child record under the resolved parent and delete it
						            if(($existingRow = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE up=$parent AND t=$id LIMIT 1", "Find child for empty-value delete (issue #2530)")))
						                    && !ImportDeleteDenied($ic, $existingRow["id"], $count, $stat)){	# crm#5892
						                trace(" issue-2530: empty value under getParent with simple uniqueness, deleting existing #".$existingRow["id"]." (parent=$parent)");
						                Delete($existingRow["id"]);
						                $stat["deleted"]++;
						                $GLOBALS["warning"] .= t9n("[RU]Удалена запись типа $id с пустым значением (строка $count)[EN]Deleted record of type $id with empty value (string #$count)");
						                $count++;
						            }
						            elseif(!$existingRow)
						                $stat["skipped"]++;
						        } else {
						            $GLOBALS["warning"] .= t9n("[RU]Пропущен пустой объект типа $id (строка $count)[EN]Empty object of type $id skipped (string #$count)");
						            $stat["skipped"]++;
						        }
						        continue;
						    }
    					}
    					$object[0] = Format_Val($GLOBALS["base"][$id], ImportField($object, 0, $json_import));
					    $reqs = Array();
					    $ids = Array();
					    $dupKey = NULL;
    					# Состав ключа уникальности от строки к строке не меняется — он снят один раз
    					# перед циклом ($keyReqsForDelete). Запрос на КАЖДУЮ строку файла давал лишний
    					# SELECT на запись: на импорте в 10k строк — 10k запросов ни за чем.
    					$keyReqs = $keyReqsForDelete;
    					if($isUnique || count($keyReqs)){
    					    if(count($keyReqs)){
    					        // Build key values from CSV columns to support composite uniqueness key
    					        $keyValues = array();
    					        $ord = 0;
    					        foreach($GLOBALS["local_struct"][$id] as $reqId => $reqName){
    					            if($reqId == 0) continue;
    					            $ord++;
    					            if(!isset($keyReqs[$reqId])) continue;
    					            $req = $keyReqs[$reqId];
    					            $rawVal = ImportField($object, $ord, $json_import);
    					            $keyValues[$reqId] = $req["ref_id"]
    					                ? UniqueKeyNormalizeRefs($req, $rawVal)
    					                : array("kind" => "value", "value" => UniqueKeyNormalizeValue($req["t"], $rawVal));
    					        }
    					        foreach($keyReqs as $reqId => $req){
    					            if(!isset($keyValues[$reqId]))
    					                $keyValues[$reqId] = $req["ref_id"]
    					                    ? array("kind" => "ref", "ref_id" => (int)$req["ref_id"], "values" => array(), "multi" => $req["multi"], "has_missing_ref" => false)
    					                    : array("kind" => "value", "value" => "");
    					        }
    					        if($importKey){	# issue #5673: строку без значения ключа сопоставить не с чем
    					            $kv = reset($keyValues);
    					            if($kv["kind"] === "ref" ? (!count($kv["values"]) && !$kv["has_missing_ref"]) : ((string)$kv["value"] === "")){
    					                $GLOBALS["warning"] .= t9n("[RU]Пропущена строка $count: пустой ключ обновления[EN]Line $count skipped: the update key is empty")."<br>";
    					                $stat["skipped"]++;
    					                continue;
    					            }
    					        }
    					        // issue #4140: a record met earlier in this very file keeps its key requisites in the
    					        // batch, where FindUniqueRecordDuplicate cannot see them - it would miss the record and
    					        // create a second one. We inserted it ourselves, so look the key up in our own index
    					        // first. Flush_batch() drops the index: once the requisites are stored, the query finds
    					        // them on its own. Maybe_flush_batch() keeps a record from being flushed in halves.
    					        # issue #5673: у ссылки на ещё не созданное значение values пуст — без самого
    					        # значения в индексе две строки с разными новыми значениями сливались в одну запись
    					        $missingRefs = array();
    					        $ord = 0;
    					        foreach($GLOBALS["local_struct"][$id] as $reqId => $reqName){
    					            if($reqId == 0) continue;
    					            $ord++;
    					            if(isset($keyValues[$reqId]) && ($keyValues[$reqId]["kind"] === "ref") && $keyValues[$reqId]["has_missing_ref"])
    					                $missingRefs[$reqId] = ImportField($object, $ord, $json_import);
    					        }
    					        $dupKey = $parent."\0".($isUnique ? $object[0] : "")."\0".serialize($keyValues).(count($missingRefs) ? "\0".serialize($missingRefs) : "");
    					        if(isset($GLOBALS["SQLbatchKeys"][$dupKey])){
    					            $existing = $GLOBALS["SQLbatchKeys"][$dupKey];
    					            trace(" found existing $existing ".$object[0]." (composite key, still in the batch)");
    					        }
    					        elseif($existingRow = FindUniqueRecordDuplicate($id, 0, $parent, $object[0], $keyValues, (bool)$isUnique)){
    					            $existing = $existingRow["id"];
    					            # issue #5673: первая колонка обновляется ниже, только если она другая
    					            if(!$isUnique && ($vrow = mysqli_fetch_array(Exec_sql("SELECT val FROM $z WHERE id=$existing", "Get the value of existing Obj for import"))))
    					                $existingVal = $vrow["val"];
    					            trace(" found existing $existing ".$object[0]." (composite key)");
    					            $reqs_data = Exec_sql("SELECT reqs.t, reqs.val, reqs.id reqid FROM $z reqs WHERE reqs.up=$existing AND reqs.t!=0", "Load reqs of existing Obj for import");
    					            while($row = mysqli_fetch_array($reqs_data)){
    					                $reqs[$row["t"]] = $row["val"];
    					                $ids[$row["t"]] = $row["reqid"];
    					            }
    					        } else
    					            trace(" not found ".$object[0]);
    					    } elseif($importKey && ((string)$object[0] === "")){	# issue #5673: ключ — первая колонка, она пуста
    					        $GLOBALS["warning"] .= t9n("[RU]Пропущена строка $count: пустой ключ обновления[EN]Line $count skipped: the update key is empty")."<br>";
    					        $stat["skipped"]++;
    					        continue;
    					    } elseif(!empty($GLOBALS["IMPORT_DRY"]) && isset($GLOBALS["IMPORT_DRY_VALS"][$parent."\0".$object[0]])){
    					        # issue #5673: запись, «созданная» пробным прогоном выше по файлу, в базе не видна
    					        $existing = $GLOBALS["IMPORT_DRY_VALS"][$parent."\0".$object[0]];
    					    } else {
    					        $result = Exec_sql("SELECT obj.id, reqs.t, reqs.val, reqs.id reqid
    					                                FROM $z obj LEFT JOIN $z reqs ON reqs.up=obj.id AND reqs.t!=0
    					                                WHERE obj.up=$parent AND obj.t=$id AND obj.val='".addcslashes($object[0], "\\\'")."'
    					                                ORDER BY obj.id"
    					                            , "Check unique Obj and its reqs");
    					        if($row = mysqli_fetch_array($result)){
    					            $existing = $row["id"];
    					            trace(" found existing $existing ".$object[0]." base=".$GLOBALS["REV_BT"][$GLOBALS["base"][$row["t"]]]);
    					            do{
    					                if($existing !== $row["id"]) // There may be several matches, take only the first one
    					                    break;
    					                if($row["t"]){
    					                    $reqs[$row["t"]] = $row["val"];
    					                    $ids[$row["t"]] = $row["reqid"];
    					                    trace("  existing req ".$row["t"]." = ".$reqs[$row["t"]]);
    					                }
    					            } while($row = mysqli_fetch_array($result));
    					        }
    					        else
    					            trace(" not found ".$object[0]);
    					    }
    					}
    					if(isset($existing)){
        					$new_id = $existing;
        					ImportRowBefore($ic, $existing);	# crm#5892: снимок для проверок UPDATE
        					// Composite-key uniqueness (the first column itself is not unique) — the existing
        					// record was matched via UniqueKeyReqs without obj.val in the WHERE clause
        					// (FindUniqueRecordDuplicate, $includeVal=false), so the first column in the DB may
        					// differ from the incoming BKI row. Refresh it so re-import overwrites the first
        					// column on update, not just the secondary requisites.
        					if(count($keyReqs) && !$isUnique && (!isset($existingVal) || ((string)$existingVal !== (string)$object[0])))
        					    Update_Val($existing, $object[0]);
    					}
    					else{
							$new_id = Insert($parent, (isset($cur_order) ? $cur_order++ : 1), $id, $object[0], "Plain import #$count");
							if($dupKey !== NULL) // issue #4140: its key requisites are about to go into the batch
							    $GLOBALS["SQLbatchKeys"][$dupKey] = $new_id;
							elseif(!empty($GLOBALS["IMPORT_DRY"]) && $isUnique)
							    $GLOBALS["IMPORT_DRY_VALS"][$parent."\0".$object[0]] = $new_id;
    					}
    					unset($existingVal);
    					#array_pop($object); 	# Cut off the empty item after the last semi-colon
    					$order = 0;
    					foreach($GLOBALS["local_struct"][$id] as $key => $value){
                            if($key == 0)
                                continue;
                            $order++;
        				    trace(" Parse $key ".(is_array($object[$order]) ? implode(",", $object[$order]) : $object[$order])." of $value");
    						if(ImportHasValue($object, $order)){
    						    $raw = ImportField($object, $order, $json_import);
    						    # У мульти-ссылки значение — массив имён, форматировать его нечем и незачем
    						    $val = is_array($raw) ? "" : Format_Val(isset($GLOBALS["base"][$key]) ? $GLOBALS["base"][$key] : "3", $raw);
            				    trace(" isset(existing)=".isset($existing)." && isset(reqs[$key])=".isset($reqs[$key]));
    							if(isset($GLOBALS["refs"][$key])){ // Reference object
                				    trace(" Reference object $key");
    							    $refType = $GLOBALS["refs"][$key];
            						if($object[$order] === " "){
            						    if($keepFilled)	# issue #5673: пробел ссылку не снимает
            						        continue;
                    				    trace("  Delete Reference object $key");
        								$data_set = Exec_sql("SELECT req.id FROM $z req, $z ref"
        								                    ."   WHERE req.up=$new_id AND req.val='$key' AND ref.id=req.t AND ref.t=$refType"
        								                    , "Get refs to delete");
                        				while($row = mysqli_fetch_array($data_set))
                						    Delete($row["id"]);
                        				# issue #4140: an earlier line of this file might have queued a value the query above cannot see
                						Drop_batch_column($new_id, BATCH_REF, $key);
                						Drop_batch_column($new_id, BATCH_MULTI, $key);
            						}
            						else{
        						        if(is_array($raw))	# issue #4968: в JSON-архиве мульти-ссылка — массив имён
        						            $multies = $raw;
        						        elseif(isset($GLOBALS["MULTI"][$key]) && !$json_import)
        						            $multies = UnHideDelimiters(explode(",", HideDelimiters($object[$order])));	# Get multiselect items set
        						        else
        						            $multies = array($raw);
        					            $ord = 1;
                    					foreach($multies as $ref){
                    					    # Имя цели приходит экранированным, как и значения обычных колонок: без снятия
                    					    # экранирования цель с ":" или ";" в имени не находится и создаётся дублем —
                    					    # при том, что поиск дубля по ключу (UniqueKeyNormalizeRefs) её как раз находит.
                    					    $ref = trim($json_import ? $ref : UniqueKeyUnmaskRefValue($ref));
                    					    # issue #4140: сначала разрешаем имя в id цели — из кэша имён этого импорта,
                    					    # затем из базы, и только потом создаём. Кэш экономит SELECT, но НЕ должен
                    					    # менять решение «заменить или добавить», которое принимается ниже.
            							    if(isset($GLOBALS["refs"][$refType][$ref]))
                							    $refObjID = $GLOBALS["refs"][$refType][$ref];
            								elseif($row = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE t=$refType AND val='".addslashes($ref)."'", "Check plain ref Obj Value")))
            								    $refObjID = $row["id"];
            								else{
            								    $refObjID = Insert(1, 1, $refType, $ref, "Import plain ref Object");
            								    # issue #5673: новые значения справочника — в ответ, по колонке
            								    if(!isset($stat["refs"][$key]) || (count($stat["refs"][$key]) < 50))
            								        $stat["refs"][$key][] = $ref;
            								}
            								$GLOBALS["refs"][$refType][$ref] = $refObjID;
            								# issue #4140: у ссылки без мультивыбора цель всего одна — перенацеливаем
            								# существующий реквизит, а не дописываем второй. Раньше эта проверка стояла
            								# после ветки кэша, и повторно встреченное имя вставлялось как новое значение.
            								if(!isset($GLOBALS["MULTI"][$key])){
                            				    trace("    Check existing ref $key $refType");
                    						    foreach($reqs as $rid => $req){
                                				    trace("    rid $rid => req $req ($req === $key)");
                    						        if($req == $key){
                                    				    trace("    req $req === key $key, rid $rid === refObjID $refObjID");
                    						            if($refObjID != $rid)
                                							UpdateTyp($ids[$rid], $refObjID);
                    						            continue 2;
                    						        }
                    						    }
            								}
            								if(!isset($reqs[$refObjID]))
                    						// Insert($new_id, $ord++, $refObjID, $key, "Import plain ref");
                							# issue #4140: a single-select column holds one row, so a value queued by an earlier
                							# line of this file is overwritten here, not appended next to it
                							Insert_batch($new_id, $ord++, $refObjID, $key, "Import plain ref"
                							            , isset($GLOBALS["MULTI"][$key]) ? BATCH_MULTI : BATCH_REF);
                    					}
            						}
    						    }
    						    elseif(isset($existing) && isset($reqs[$key])){
    						         # issue #5442: BOOLEAN "-1"/false - хранимое «нет»; пробел (пусто) - удалить
    						        # issue #5673: keepFilled — пробел и пустое «да/нет» значение не стирают
    						        if($GLOBALS["base"][$key] === "11" /* BOOLEAN */ && ($val === "")){
    						            if(!$keepFilled)
    						                Delete($ids[$key]);
    						        }
    						        elseif($reqs[$key] !== $val)
    						            if($val === " "){
    						                if(!$keepFilled)
        						                Delete($ids[$key]);
    						            }
    						            else
        						            Update_Val($ids[$key], $val);
    						    }
    							else{ // Ordinary attribute of some base type
    							    # issue #5442: BOOLEAN "-1"/false пишется как «нет»; пробел (пусто) - не писать
						            if($GLOBALS["base"][$key] === "11" /* BOOLEAN */ && ($val === "")){
						                # issue #4140: an earlier line of this file may have queued a value for this column
						                if(!$keepFilled)
						                    Drop_batch_column($new_id, BATCH_SCALAR, $key);
						            }
						            elseif($val !== " ")
        							    // Insert($new_id, 1, $key, $val, "Import plain req");
    								    Insert_batch($new_id, 1, $key, $val, "Import plain req", BATCH_SCALAR);
    								elseif(!$keepFilled)
    								    Drop_batch_column($new_id, BATCH_SCALAR, $key);
    							}
    						}
    				    }
    					# crm#5892: проверки строки; отказ без tx — строка откачена и не считается
    					if(!ImportRowCheck($ic, $new_id, !isset($existing), $count, $stat))
    					    continue;
    					# issue #4140: the batch is flushed between records only, so the requisites of a record
    					# are either wholly pending or wholly stored - never half of its unique key
    					if(!isset($existing))
    					    $stat["created"]++;
    					elseif($GLOBALS["IMPORT_WRITES"] > $writes)
    					    $stat["updated"]++;
    					else
    					    $stat["unchanged"]++;
    					Maybe_flush_batch("Plain import #$count");
    				}
    				ImportRowCommit($ic);
    				# issue #5673: счётчики строк — в ответ. Пробный прогон на этом заканчивается:
    				# в базу ничего не записано, сводки в журнале нет.
    				if(!empty($GLOBALS["IMPORT_DRY"])){
    				    unset($GLOBALS["LOG_IMPORT"]);
    				    fclose($handle);
    				    Json_die(json_encode(array("dryRun" => 1, "import" => $stat
    				                            , "warning" => isset($GLOBALS["warning"]) ? $GLOBALS["warning"] : "")
    				                        , JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE));
    				}
    				$GLOBALS["GLOBAL_VARS"]["api"]["import"] = $stat;
				}
				else
				while(!feof($handle)){
					$buffer = fgets($handle);	# Read the line
					if(strlen($buffer)==0)
						continue;
					$object = UnHideDelimiters(explode(";", HideDelimiters($buffer)));	# Get Types array
    				trace("");
					$typ = UnHideDelimiters(explode(":", HideDelimiters($object[0])));	# Get Type's attributes
    				trace("Object: ".$object[0].", typ: ".$typ[0]);
                    $orig = Import_data_line_type($typ, $isref);	# Get the imported Type
                    $isref = CheckSubst($isref);
                    # issue #963: строка данных с типом вне схемы файла - мусор в обрезанной
                    # выгрузке (в кейсе #963 в хвосте файла после строк данных ехала целая
                    # HTML-страница логина). Раньше count(null) ниже ронял импорт фатально,
                    # а отложенный батч реквизитов (флаш - только в конце фазы) пропадал:
                    # запросы приезжали с пустыми «Имя в отчете»/«Формула». Флашим
                    # накопленное и останавливаемся с внятным диагнозом.
                    if(!isset($GLOBALS["imported"][$orig]))
                    {
					    Insert_batch("", "", "", "", "Import flush: unrecognized data line");
					    my_die(t9n("[RU]Строка $count: тип $orig отсутствует в схеме файла - файл обрезан или повреждён, разобранная часть импортирована[EN]Line $count: type $orig is not in the file schema - the file is truncated or corrupted, the parsed part has been imported")." (".htmlspecialchars(substr($object[0], 0, 60)).")");
                    }
					while(count($object) <= count($GLOBALS["imported"][$orig]))	# There might be line breaks
					{
					    if(feof($handle))
					        my_die(t9n("[RU]Неожиданный конец файла[EN]Unexpected end of file"));
						$buffer .= fgets($handle);	# Continue retrieving lines until we collect all the Reqs
						$object = UnHideDelimiters(explode(";", HideDelimiters($buffer)));
    					$count++;
					}
    				$t = CheckSubst($orig);	# Detect the target Type
					if(!isset($GLOBALS["local_struct"][$t]))
						my_die(t9n("[RU]Строка $count: Недопустимый тип $t, остутствующий в мета-данных[EN]Line $count: Invalid type $t that is not present in the metadata")." ($buffer)");
					# issue #5095: у записи колонки отчёта (base REPORT_COLUMN) значение - id термина
					# файла; свод структуры уже нашёл ему местный реквизит - подменяем до вставки
					if(isset($typ[2]) && (int)$typ[2] != 0 && ImportTypeBase($t) == (string)$GLOBALS["BT"]["REPORT_COLUMN"])
						if(isset($GLOBALS["local_struct"]["subst"][(int)$typ[2]]))
							$typ[2] = $GLOBALS["local_struct"]["subst"][(int)$typ[2]];
						elseif(!mysqli_fetch_array(Exec_sql("SELECT 1 FROM $z WHERE id=".(int)$typ[2], "Check term of report column")))
							$GLOBALS["warning"] .= t9n("[RU]Строка $count: термин ".$typ[2]." (колонка отчёта) отсутствует в базе[EN]Line $count: term ".$typ[2]." (report column) is missing from the DB")."<br>";
    				trace("(".$count++.") Buffer: $buffer");
#print_r($GLOBALS);my_die();
					array_pop($object);	# Cut off the empty item after the last semi-colon
					$new_id = $order = 0;
					$rec_existing = FALSE;	# issue #5226: запись уже есть в базе - её ссылки сверяются с файлом
					$rec_reqs = NULL;	# issue #5236: скаляры существующей записи (id реквизита => строки) - сверяются с файлом
					foreach($object as $value)
					{
					    trace(" Parse $value, t:$t, orig:$orig");
						if($new_id)
						{
                            $order++;
							$key = $GLOBALS["local_types"][$orig][$order];
                            trace(" order:$order: key:$key of t:$orig ($t)");
#print_r($GLOBALS);my_die();
                            if($key == "")
                                my_die(t9n("[RU]Тип $orig ($t) не имеет реквизита №$order (дано слишком много реквизитов)[EN]The type $orig ($t) does not have attribute #$order (too many attributes)"));
							if(strlen($value))
									if(!isset($GLOBALS["refs"][$key])) // Ordinary attribute of some base type
									{
										$value = UnMaskDelimiters($value);
										if(isset($GLOBALS["lit_fields"][$orig][$order]))	# issue #5095: литералы-значения справочников
											$value = Import_subst_literals($value
												, isset($GLOBALS["obj_subst"]) ? $GLOBALS["obj_subst"] : Array()
												, function($id) use ($z){ return (bool)mysqli_fetch_array(Exec_sql("SELECT 1 FROM $z WHERE id=$id", "Check literal value")); }
												, $count, $GLOBALS["warning"]);
										# issue #5442: BOOLEAN - "1" (да) / "-1" (нет, false, 0) пишутся; пробел - не задано
										$is_bool = isset($GLOBALS["base"][$key]) && ((string)$GLOBALS["base"][$key] === "11" /* BOOLEAN */);
										if($is_bool && ($value !== " "))
											$value = Boolean_Store_Val($value);
										if($rec_reqs === NULL){
											if(!$is_bool || ($value !== " "))
												Insert_batch($new_id, 1, $key, $value, "Import req");
										}
										else{	# issue #5236: совпало - не трогать, отличается - обновить, пробел - удалить
											if(!isset($rec_reqs[$key]))
												$rec_reqs[$key] = array();
											$clear = ($value === " ");
											Import_req_set($new_id, $key, $value, $clear, $rec_reqs[$key], "Import req");
										}
									}
								elseif($value === " ") # issue #5226: пробел - очистить ссылки записи по реквизиту
									Import_ref_set($new_id, $t, $key, NULL, $rec_existing, "Import refs clear");
								elseif(isset($GLOBALS["MULTI"][$key])){ // Reference might be set by multi ID
									$multies = array();
									foreach(explode(",", $value) as $ref)	# Get multiselect items set
										if((int)$ref != 0)
											$multies[] = CheckObjSubst((int)$ref);
									Import_ref_set($new_id, $t, $key, $multies, $rec_existing, "Import multi ref");
        						}
								elseif((strpos($value, ":") !== FALSE) // Referenced object set by Value like "ID:Value" or ":Value"
								        || ((int)$value == 0))  // or just "Value"
								{
								    if((strpos($value, ":") === FALSE))  // just "Value"
								    {
								        $refObjID = 0;
    								    $refObjVal = $value;
								    }
								    else // ":Value"
								    {
    								    $tmp = UnHideDelimiters(explode(":", HideDelimiters($value)));
    								    $refObjID = (int)$tmp[0];
    								    $refObjVal = $tmp[1];
								    }
								    if(!isset($GLOBALS["local_types"][$key])) // Remember the $key to fetch it faster
								    {
								        # $key — id реквизита, и целевой тип ссылки лежит по нему в refs
								        # (constructHeader). Запись в local_struct есть у строки-посредника,
								        # поэтому она остаётся запасным путём.
    								    $refType = (int)$GLOBALS["refs"][$key];
    								    if(!$refType && isset($GLOBALS["local_struct"][$key][0])){
        								    $tmp = explode(":", $GLOBALS["local_struct"][$key][0]);
    									    $refType = (int)$tmp[1];
    								    }
								        $GLOBALS["local_types"][$key] = $refType;
								    }
								    $refType = $GLOBALS["local_types"][$key];
								    if(!($refType > 0))
                						my_die(t9n("[RU]Строка $count: Тип $key остутствует в мета-данных[EN]Line $count: Type $key is not present in the metadata")." ($buffer)");
                                    trace("   ref type: $refType");
								    $refObjVal = addslashes(UnMaskDelimiters($refObjVal));
								    if($refObjID > 0) // "ID:Value"
								    {
        								if($row = mysqli_fetch_array(Exec_sql("SELECT t, val FROM $z WHERE id=$refObjID", "Check ref Obj ID")))
        								{
        								    trace("The object exists t=".$row["t"]." value=".$row["val"]);
        									if($row["t"] != $refType)	# The object exists, but the type is wrong
        									{
            								    trace(" the type is wrong ".$row["t"]." != $refType");
            									$refObjID = $GLOBALS["obj_subst"][$refObjID] = Insert(1, 1, $refType, $refObjVal, "Import new ID");
            									
        									}
        								}
        								elseif(strlen($refObjVal))	# The object does not exist
            								exec_sql("INSERT INTO $z (id, up, ord, t, val) VALUES ($refObjID, 1, 1, $refType, '$refObjVal')", "Import ref Obj with ID");
								    }
								    elseif(strlen($refObjVal)) // ":Value" - just create the new Object
								    {
        								if($row = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE t=$refType AND val='$refObjVal'", "Check ref Obj Value")))
        								    $refObjID = $row["id"];
        								else
        								    $refObjID = Insert(1, 1, $refType, $refObjVal, "Import direct ref Object");
								    }
									Import_ref_set($new_id, $t, $key, array($refObjID), $rec_existing, "Import direct ref");
								}
								elseif((int)$value != 0) // Reference set by ID
									Import_ref_set($new_id, $t, $key, array(CheckObjSubst((int)$value)), $rec_existing, "Import ref");
						}
						else
						{
                            if($typ[2] == "")
                                my_die(t9n("[RU]Строка $count: Пустой объект типа $t (строка $count)[EN]Line $count: Empty object of type $t (string $count)")." ($buffer)");
							if(isset($GLOBALS["cur_parent"][$GLOBALS["parents"][$t]]))
							{
								$parent = $GLOBALS["cur_parent"][$GLOBALS["parents"][$t]];
								if(isset($GLOBALS["cur_order"][$parent]))
								    $ord = ++$GLOBALS["cur_order"][$parent];
								else
								    $ord = $GLOBALS["cur_order"][$parent] = Get_ord($parent, $t);
							}
							else
								$parent = $ord = 1;
							$typ[2] = UnMaskDelimiters($typ[2]);
							if($typ[1] == "")
								$new_id = Insert($parent, $ord, $t, $typ[2], "Import no ID");
							else
							{
								$new_id = $typ[1];
								if($row = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE t=$t AND val='".addslashes($typ[2])."'", "Check Obj presence"))){
									$new_id = $GLOBALS["obj_subst"][$new_id] = $row["id"];
									$rec_existing = TRUE;
									$rec_reqs = Import_req_load($new_id, "Import req");
								}
								elseif($row = mysqli_fetch_array(Exec_sql("SELECT t, val FROM $z WHERE id=$new_id", "Check ID presence")))
								{
									if(($row["t"] == $t) && ($row["val"] == $typ[2]))	# The object exists
										break;
									$new_id = $GLOBALS["obj_subst"][$new_id] = Insert($parent, $ord, $t, $typ[2], "Import new ID");
								}
								elseif($isref) # Insert Reference, ToDo: fix to support ref's parent - up
    								exec_sql("INSERT INTO $z (id, up, ord, t, val) VALUES ($new_id, 1, 1, $t, '".addslashes($typ[2])."')", "Import ref with ID");
    							else
									exec_sql("INSERT INTO $z (id, up, ord, t, val) VALUES ($new_id, $parent, $ord, $t, '".addslashes($typ[2])."')", "Import with ID");
							}
							$GLOBALS["cur_parent"][$t] = $new_id;
						}
					}
#					echo $buffer;
				}
				Insert_batch("", "", "", "", "Import");
				Report_tx_commit("import");	# crm#5892: файл с tx=1 — фиксация после последнего сброса батча
				logImportEnd();
				fclose($handle);
#				print_r($GLOBALS["parents"]);print_r($GLOBALS["local_struct"]);die("$ftell=".$buffer);
#print($header);#print_r($blocks["typ"]);print_r($blocks["typ"]);print_r($GLOBALS);die();
			}
			# We might need Reference type in meta-data - add a synthetic one
			$GLOBALS["BT"]["REFERENCE"] = 0;  # Reference type
			$GLOBALS["REV_BT"][0] = "REFERENCE";
			$GLOBALS["DESC"] = isset($_REQUEST["desc"]) ? "DESC" : "";
			$GLOBALS["PG"] = isset($_REQUEST["pg"]) ? max((int)$_REQUEST["pg"], 1) : 1;  # PHP 8: "abc" - 1 — TypeError
			$sql = "SELECT CASE WHEN arrs.id IS NULL THEN a.id ELSE typs.id END t, CASE WHEN refs.id IS NULL THEN typs.t ELSE refs.t END base_typ
						, CASE WHEN a.t=1 THEN a.val WHEN refs.id IS NULL THEN typs.val ELSE refs.val END val
						, CASE WHEN a.t=1 THEN 1 ELSE refs.id END ref_id, arrs.id arr_id, a.val attrs, a.id
					FROM $z a LEFT JOIN $z typs ON typs.id=a.t AND a.t!=1 LEFT JOIN $z refs ON refs.id=typs.t AND refs.t!=refs.id
							LEFT JOIN $z arrs ON refs.id IS NULL AND arrs.up=typs.id AND arrs.ord=1
					WHERE a.up=$id AND NOT (a.t=a.up AND a.ord=0) ORDER BY a.ord"; // #3596: пропускаем только ord=0 self-descriptor; самоссылающуюся подтаблицу (ord>0) оставляем — иначе колонки вида объекта расходятся с metadata (#3589) и подтаблица «открывается криво»/пустая
			$data_set = Exec_sql($sql, "Get all Names of Reqs of the Typ");
			$GLOBALS["no_reqs"] = mysqli_num_rows($data_set) == 0; # Check if the Type has any Reqs
			$ord = 0;
			while($row = mysqli_fetch_array($data_set)){
				if(isset($GLOBALS["GRANTS"][$row["id"]])) # Skip barred Reqs - hide them
					if($GLOBALS["GRANTS"][$row["id"]] == "BARRED")
						continue;

				$blocks[$block]["grant"][] = isset($GLOBALS["GRANTS"][$row["id"]]) ? $GLOBALS["GRANTS"][$row["id"]] : "";
#print_r($GLOBALS);die();
                $val = isset($row["ref_id"]) ? FetchAlias($row["attrs"], $row["val"]) : $row["val"];
				$blocks[$block]["val"][] = $val;
				$blocks[$block]["typ"][] = $row["id"];
				$blocks[$block]["base_typ"][] = $row["base_typ"] ?? "";
				$blocks[$block]["ref_type"][] = $row["ref_id"] ? "ref-type=\"".$row["ref_id"]."\"" : "";
				$blocks[$block]["arr_type"][] = $row["arr_id"] ? "arr-type=\"".$row["t"]."\"" : "";
				$blocks[$block]["id"][] = $id;
				$blocks[$block]["mandatory"][] = FieldAttrsHasRequired($row["attrs"]) ? "mandatory" : "";
				$blocks[$block]["array"][] = $row["arr_id"] != 0 ? "arr" : "";

				$GLOBALS["attrs"][$row["t"]] = $row["attrs"];  # The template name for BUTTON
				$GLOBALS["REV_BT"][$row["t"]] = $GLOBALS["REV_BT"][$row["base_typ"]]; # Remember the base type for each Req

				if(isApi() && !isset($_REQUEST["JSON_DATA"])){
			        $GLOBALS["GLOBAL_VARS"]["api"]["req_base"][$row["t"]] = $row["base_typ"]==="0" ? "TAB_DELIMITER" : $GLOBALS["REV_BT"][$row["base_typ"]];
			        $GLOBALS["GLOBAL_VARS"]["api"]["req_base_id"][$row["t"]] = $row["base_typ"];
			        $GLOBALS["GLOBAL_VARS"]["api"]["req_attrs"][$row["t"]] = $row["attrs"];
			        $GLOBALS["GLOBAL_VARS"]["api"]["req_field_attrs"][$row["t"]] = FieldAttrsPublic($row["attrs"]); # #5250
			        $GLOBALS["GLOBAL_VARS"]["api"]["req_type"][$row["t"]] = $val;
    				if($row["ref_id"] != 0)
	    		        $GLOBALS["GLOBAL_VARS"]["api"]["ref_type"][$row["t"]] = $row["ref_id"];
    				if($row["arr_id"])
	    		        $GLOBALS["GLOBAL_VARS"]["api"]["arr_type"][$row["t"]] = $row["arr_id"];
			        $GLOBALS["GLOBAL_VARS"]["api"]["req_order"][$ord++] = $row["t"];
    			}
				if($row["arr_id"] != 0){ # Remember this to simplify the request for Reqs later
					$GLOBALS["REV_BT"][$row["t"]] = "ARRAY";
					$GLOBALS["HAVE_ARR"] = "";
					$GLOBALS["ARR_typs"][$row["t"]] = $GLOBALS["REV_BT"][$row["base_typ"]];
				}
				if($row["ref_id"] != 0){
					$GLOBALS["REF_typs"][$row["t"]] = $row["ref_id"];  # Save the Typ of the referenced Object
					if(FieldAttrsHasMulti($row["attrs"])){
						$GLOBALS["MULTI"][$row["t"]] = $row["ref_id"];
						$blocks[$block]["multi"][] = "t-multi";
					}
					else
    				    $blocks[$block]["multi"][] = "";
    				$blocks[$block]["ref"][] = "t-ref";
    				# Check if we got a query for the DDL
				    $attrs = FieldAttrsDefaultValue($row["attrs"]);
					if(strlen($attrs) > 0)
						if(BuiltIn($attrs) == $attrs) # Calc predefined value
						    $GLOBALS["STORED_REPS"][$row["id"]]["ddl"] = $attrs; # BuiltIn gave nothing - try calculatables
				}
				else{
				    $GLOBALS["NonREF_typs"][$row["t"]] = "";
    				$blocks[$block]["ref"][] = "";
				    $blocks[$block]["multi"][] = "";
				}

				$GLOBALS["REQS"][$row["t"]] = $row["base_typ"]; # Store Reqs for filter constructor
				$GLOBALS["REQNAMES"][$row["t"]] = $row["val"]; # Names of reqs
				$f = $GLOBALS["FILTER"];
				if(!isset($_REQUEST["desc"]) && ($GLOBALS["ORDER_VAL"]==$row["t"])) # Revert the sort order, if needed
					$blocks[$block]["filter"][] = "$f&desc=0";
				else
					$blocks[$block]["filter"][] = $f;
			}
			if(isset($_REQUEST["csv"]))
			{
				if(!isset($GLOBALS["GRANTS"]["EXPORT"][1]) && !isset($GLOBALS["GRANTS"]["EXPORT"][$id]) && ($GLOBALS["GLOBAL_VARS"]["user"] != "admin") && ($GLOBALS["GLOBAL_VARS"]["user"] != $z))
					die(t9n("[RU]У вас нет прав на выгрузку объектов этого типа[EN]You do not have access to upload this type of object"));
				# First add the first column
				if(is_array($blocks[$block]["val"]))
					array_unshift($blocks[$block]["val"], $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"]);
				else
					$blocks[$block]["val"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"];
				foreach ($blocks[$block]["val"] as $key => $value)
					$blocks[$block]["val"][$key] = iconv("utf-8", "windows-1251", $value);
				download_send_headers("data_export.csv");
				ob_start();
				$GLOBALS["CSV_handler"] = fopen("php://output", 'w');
				fputcsv($GLOBALS["CSV_handler"], $blocks[$block]["val"], ';');
			}
			elseif(isset($GLOBALS["dataExport"]))
			{
				if(!isset($GLOBALS["GRANTS"]["EXPORT"][1]) && !isset($GLOBALS["GRANTS"]["EXPORT"][$id]) && ($GLOBALS["GLOBAL_VARS"]["user"] != "admin") && ($GLOBALS["GLOBAL_VARS"]["user"] != $z))
					die(t9n("[RU]У вас нет прав на выгрузку объектов этого типа[EN]You do not have access to upload this type of object"));
				# First add the first column
				constructHeader($id);
#print($header);#print_r($blocks["typ"]);print_r($blocks["typ"]);print_r($GLOBALS);die();
			}
			break;

		case "&delete":
		case "&export":
			if(isset($GLOBALS["GRANTS"][strtoupper(substr($block_name,1))][1]) || isset($GLOBALS["GRANTS"][strtoupper(substr($block_name,1))][$id]) || ($GLOBALS["GLOBAL_VARS"]["user"] == "admin") || ($GLOBALS["GLOBAL_VARS"]["user"] == $z))
				$blocks[$block]["ok"][] = "";
			break;

		case "&uni_obj_head_links":
		case "&uni_obj_head_filter_links":
		case "&uni_object_view_reqs_links":
			if($GLOBALS["lnx"] ==  1)
				$blocks[$block]["val"][] = "";
			break;

		case "&uni_obj_head_filter":
			if(isset($GLOBALS["REQS"]))  # There might be no Reqs
				foreach($GLOBALS["REQS"] as $key => $value)
				{
					$blocks[$block]["typ"][] = $key;
					$blocks[$block]["base_typ"][] = $value;
					$blocks[$block]["dd"][] = isset($GLOBALS["REF_typs"])?(isset($GLOBALS["REF_typs"][$key])?"dropdown-toggle":""):"";
					$blocks[$block]["ref"][] = isset($GLOBALS["REF_typs"])?(isset($GLOBALS["REF_typs"][$key])?$GLOBALS["REF_typs"][$key]:$key):$key;
				}
			break;

		case "&filter_val_rcm":
		case "&filter_val_dns":
		case "&filter_req_rcm":
		case "&filter_req_dns":
			$cur_typ = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"];
			if(in_array($GLOBALS["REV_BT"][$blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["base_typ"]]
						, array("DATE","NUMBER","SIGNED","DATETIME")))
			{
				$blocks[$block]["f_typ_fr"][] = "FR_".$cur_typ;
				$blocks[$block]["filter_fr"][] = isset($_REQUEST["FR_".$cur_typ]) ? str_replace(" ","",$_REQUEST["FR_".$cur_typ]) : "";
				$blocks[$block]["f_typ_to"][] = "TO_".$cur_typ;
				$blocks[$block]["filter_to"][] = isset($_REQUEST["TO_".$cur_typ]) ? str_replace(" ","",$_REQUEST["TO_".$cur_typ]) : "";
			}
			else
			{
				$blocks[$block]["f_typ"][] = "F_$cur_typ";
				if(isset($_REQUEST["F_$cur_typ"]))
					$blocks[$block]["filter"][] = str_replace("\"", "&#34;", $_REQUEST["F_$cur_typ"]);
				elseif(isset($_REQUEST["FR_$cur_typ"]))
					$blocks[$block]["filter"][] = str_replace("\"", "&#34;", $_REQUEST["FR_$cur_typ"]);
				else
					$blocks[$block]["filter"][] = "";
			}
			break;

		case "&uni_obj_all":
			if(isset($GLOBALS["HAVE_ARR"]))  # Get base types for array Reqs (to simplify the filtering later)
			{
				$data_set = Exec_sql("SELECT arr_reqs.t req_typ, base_typs.t base_typ
										FROM $z reqs, $z arr_reqs, $z base_typs
										WHERE reqs.up=$id AND reqs.t!=reqs.up AND arr_reqs.up=reqs.t AND base_typs.id=arr_reqs.t"
								, "Get base types for array Reqs");
				$ref_list = "";
				while($row = mysqli_fetch_array($data_set))
				{
					if($row["req_typ"] == "") # Remember the Reference types list
					{
						if($ref_list == "")
							$ref_list = $row["req_typ"];
						else
							$ref_list .= ",".$row["req_typ"];
					}
					# Remember the base type
					$GLOBALS["REV_BT"][$row["req_typ"]] = isset($GLOBALS["REV_BT"][$row["base_typ"]]) ? $GLOBALS["REV_BT"][$row["base_typ"]] : "SHORT";
				}
			}
# Prepare Filter conditions
			$joins = $filter_tables = $filter_cond = $GLOBALS["distinct"] = $filter_by_id = $parent_cond = "";
			$cur_typ = $id;
			$cur_base_typ = $blocks["&main"]["CUR_VARS"]["typ"];
			$filter_by_id_off = FALSE;
			$GLOBALS["where"] = $GLOBALS["join"] = $GLOBALS["join_cond"] = "";
			Prepare_parent_filter($filter_cond, $parent_cond, $blocks["&main"]["CUR_VARS"]["parent_obj"]);

			foreach($_REQUEST as $key => $value)
				if(($value != "") && (preg_match("/(F\_|FR\_|TO\_)/", $key))){
					$pre = substr($key, 0, strpos($key, "_"));
					$col = substr($key, strpos($key, "_")+1);
					$req = Listing_filter_column($col, $id);
					if($req === FALSE) # Not a column of this table - the parameter is for other blocks or scripts
						continue;
					# Replace field name with its ID and remove the named filter
					if((string)$req !== $col){
						$col = $req;
						$_REQUEST[$pre."_$col"] = $value;
						unset($_REQUEST[$key]);
					}
					$GLOBALS["CONDS"][$col][$pre] = $value;
					if(substr($value, 0, 1) === "@")
						$parent_cond = " ";
				}

			if(isset($GLOBALS["CONDS"]))
				foreach($GLOBALS["CONDS"] as $key => $value){
					if($key == "U") # Filter on Up
						continue;
					elseif(($key == "I") && ($value["F"] != 0)) # Filter on ID
						$filter_by_id = " AND vals.id=".(int)$value["F"]." ";
					elseif($key != 0){ # Not U or I
						$filter_by_id_off = TRUE; # Clear $filter_by_id in case we have other conditions
						if(isset($GLOBALS["STORED_REPS"][$key]["ddl"])){
							trace("We got a query for the $key DDL \r\n".$GLOBALS["STORED_REPS"][$key]["ddl"]);
							trace(" Where is: ".$value["F"]);
    						$id_bak = $id;
    						$where_bak = $GLOBALS["where"];
    						$joins_bak = $GLOBALS["join"];
    						$GLOBALS["REQREF"]["2"] = $value["F"];
                			$refIn = "";
    						$id = Get_block_data($GLOBALS["STORED_REPS"][$key]["ddl"], FALSE, TRUE); # Prepare the query
    						if($GLOBALS["STORED_REPS"][$id]["sql"]){
    						    $GLOBALS["STORED_REPS"][$key]["sql"] = $GLOBALS["STORED_REPS"][$id]["sql"];
    							trace("We got a query for $key -> "." DDL (".$GLOBALS["STORED_REPS"][$key]["ddl"].") $id\r\n".$GLOBALS["STORED_REPS"][$id]["sql"]);
                    			$refDDLs = Exec_sql($GLOBALS["STORED_REPS"][$key]["sql"], "Get DDL query 20");
                    			while($refDDL = mysqli_fetch_array($refDDLs)){
                    			    $GLOBALS["STORED_REPS"][$key]["result"][$refDDL[0]] = isset($refDDL[1]) ? $refDDL[1] : (isset($refDDL[2]) ? $refDDL[2] : $refDDL[0]);
                    			    $refIn .= ",".$refDDL[0];
                    			}
    						}
    						$GLOBALS["where"] = $GLOBALS["join"] = "";
    						if($refIn !== ""){
        						Construct_WHERE($key, Array("F" => "IN(".substr($refIn, 1).")"), $cur_typ, $key);
        						$GLOBALS["where"] = "$where_bak " . str_replace("a$key.val  IN(", "a$key.id IN(", $GLOBALS["where"]);
        						$GLOBALS["join"] = "$joins_bak " . $GLOBALS["join"];
        					}
    						else{
        						$GLOBALS["where"] = $where_bak;
        						$GLOBALS["join"] = $joins_bak;
        						Construct_WHERE($key, $value, $cur_typ, $key);
    						}
    						unset($GLOBALS["REQREF"]["2"]);
    						$id = $id_bak;   # Restore ID and Block info
						}
						else
    						Construct_WHERE($key, $value, $cur_typ, $key);
					}
				}
#print_r($GLOBALS);die();
			$filter_tables = $GLOBALS["join"];
			$filter_cond .= $GLOBALS["where"];

			if($blocks["&main"]["CUR_VARS"]["parent_obj"]	# In case we have a dependent type
					&& !$f_u)	#  and no parent filter set - cut off meta records
				$filter_tables = " JOIN $z par ON par.id=vals.up AND par.up!=0 $filter_tables ";

			$GLOBALS["REQS"][$cur_typ] = $cur_base_typ; # Add the Object value to the Reqs list
			foreach($GLOBALS["REQS"] as $req => $base)
				if(isset($GLOBALS["GRANTS"]["mask"][$req])){
					foreach($GLOBALS["GRANTS"]["mask"][$req] as $mask => $level){ # Apply all masks
						$GLOBALS["where"] = $GLOBALS["join"] = $GLOBALS["CONDS"] = "";
						Construct_WHERE($req, array("F" => $mask), $cur_typ, $req);
						if(isset($GLOBALS["REF_typs"][$req]))
						    $GLOBALS["where"] = str_replace(".val", ".id", $GLOBALS["where"]);
						if(isset($reqs_granted))
							$reqs_granted .= " OR ".substr($GLOBALS["where"], 4);
						else
							$reqs_granted = substr($GLOBALS["where"], 4);
						if(strpos($filter_tables, "$z a$req") === FALSE) # Is the table joined already?
							$filter_tables .= $GLOBALS["join"];
					}
					$filter_cond .= " AND ($reqs_granted) ";
					unset($reqs_granted);
				}
#print_r($GLOBALS);die($filter_tables."<br>$filter_cond");

			if(!strlen($filter_cond) && isset($_REQUEST["f_show_all"]))
				$filter_cond = " ";
#				$filter_cond = " and vals.id IS NOT NULL"; 
						
			$tmp_base_typ = $cur_base_typ;
			if($GLOBALS["ORDER_VAL"] === "val")
				$order = "vals.val";
			elseif(($GLOBALS["ORDER_VAL"] != 0) && ($GLOBALS["REV_BT"][$GLOBALS["ORDER_VAL"]] != "ARRAY"))
			{
				$tmp_base_typ = $GLOBALS["ORDER_VAL"];
				$order = "a$tmp_base_typ.val";
        		if(isset($GLOBALS["MULTI"][$tmp_base_typ]))
        			$GLOBALS["distinct"] = "DISTINCT"; # Multies might return multiple rows, so we have to remove the dupes
				if(strpos($filter_tables, "a$tmp_base_typ") === FALSE) # We don't have this table in the FROM clause - get it
				{
					if(isset($GLOBALS["REF_typs"][$tmp_base_typ])) // multiple refs to fix
						$filter_tables = " LEFT JOIN ($z r$tmp_base_typ JOIN $z a$tmp_base_typ) "
										." ON r$tmp_base_typ.up=vals.id AND r$tmp_base_typ.t=a$tmp_base_typ.id AND r$tmp_base_typ.val='$tmp_base_typ' "
										." AND a$tmp_base_typ.t=".$GLOBALS["REF_typs"][$tmp_base_typ].$filter_tables;
					else
						$filter_tables = " LEFT JOIN $z a$tmp_base_typ ON a$tmp_base_typ.up=vals.id AND a$tmp_base_typ.t=$tmp_base_typ".$filter_tables;
				}
			}
			else
				$order = "";	# Clean the ORDER clause for potentially vast result sets

			if(!$filter_by_id_off)  # Implement ID filter in case there are no other conditions
				$filter_cond .= $filter_by_id;

			if(strlen($order))
				if(($GLOBALS["REV_BT"][$tmp_base_typ] == "NUMBER") || ($GLOBALS["REV_BT"][$tmp_base_typ] == "SIGNED"))
					$order = "$order + 0.0";  # Convert all numeric values to number

			$desc = $GLOBALS["DESC"];  # Set the Descending order, if required

			if(($GLOBALS["parent_id"] > 1) && ($GLOBALS["ORDER_VAL"] === 0))
				$order = " ORDER BY vals.ord";  # Arrays are to be sorted by their order by default
			elseif(strlen($order))
				$order = " ORDER BY $order $desc";

			$pg = (DEFAULT_LIMIT * ($GLOBALS["PG"] - 1)).",";
			if(isset($_REQUEST["LIMIT"])){
				$req_limits = explode(",", $_REQUEST["LIMIT"]);
				if(isset($req_limits[1])) # Requested: offset, limit
					$order .= " LIMIT ".(int)$req_limits[0].",".(int)$req_limits[1];
				else
					$order .= " LIMIT $pg ".(int)$req_limits[0];
			}
			elseif(!isset($_REQUEST["csv"]) && !isset($GLOBALS["dataExport"]))	# Retrieve all data in case of XLS export
				$order .= " LIMIT $pg ".DEFAULT_LIMIT;

			$distinct = $GLOBALS["distinct"];
			# Delete the selection and then retrieve the data again
			if(isset($_REQUEST["_m_del_select"]))
			{
				if(!isset($GLOBALS["GRANTS"]["DELETE"][1]) && !isset($GLOBALS["GRANTS"]["DELETE"][$cur_typ]) && ($GLOBALS["GLOBAL_VARS"]["user"] != "admin") && ($GLOBALS["GLOBAL_VARS"]["user"] != $z))
					die(t9n("[RU]У вас нет прав на массовое удаление объектов этого типа[EN]You do not have access to delete this type of object in bulk"));
				# Don't drop those referenced from somewhere
				$data_set = Exec_sql("SELECT $distinct vals.id FROM $z vals	LEFT JOIN $z refr ON refr.t=vals.id /*AND !length(refr.val)*/ $filter_tables
										WHERE vals.t=$cur_typ AND vals.t!=vals.up $parent_cond $filter_cond AND refr.id IS NULL"
										.($cur_typ == 18 ? " AND vals.id!=".$GLOBALS["GLOBAL_VARS"]["user_id"] : "") // The user cannot delete himself
									, "Get filtered Objs set to delete");
				$deleted = 0;
				while($row = mysqli_fetch_array($data_set))
					if(DeleteTreeHasRefs($row["id"]))
						trace(" _m_del_select skip ".$row["id"]." for refs in delete tree");
					else
					{
						BatchDelete($row["id"]);
						$deleted++;
					}
				BatchDelete(""); // Flush batch
				# #3260: API/новый UI зовёт _m_del_select напрямую (без выгрузки строк) —
				# отдаём число удалённых JSON-ом вместо HTML-редиректа.
				if(isApi())
					api_dump(json_encode(array("deleted"=>(int)$deleted), JSON_UNESCAPED_UNICODE), "deleted.json");
				header("Location: /$z/object/$id/?deleted=$deleted&".$GLOBALS["FILTER"]);
				myexit();
			}
			if(isset($_GET["_count"])){
				if($row = mysqli_fetch_array(Exec_sql("SELECT COUNT($distinct vals.id) cnt FROM $z vals $filter_tables
                    									WHERE vals.t=$cur_typ AND vals.t!=vals.up $parent_cond $filter_cond", "Count filtered Objs")))
    			api_dump(json_encode(array("count"=>$row["cnt"]), JSON_UNESCAPED_UNICODE), "count.json");
			}
			$data_set = Exec_sql("SELECT $distinct vals.id, vals.t, vals.val, vals.up, vals.ord val_ord "
			                        ." FROM $z vals $filter_tables WHERE vals.t=$cur_typ AND vals.t!=vals.up $parent_cond $filter_cond $order"
			                    , "Get filtered Objs set");
			$blocks["object_count"] = mysqli_num_rows($data_set);
			$i = 0; # Row count for Array elements
			while($row = mysqli_fetch_array($data_set))
			{
    			if(isset($GLOBALS["dataExport"])){
    				$GLOBALS["dataExport"][] = isset($GLOBALS["jsonExport"])
    				                            ? Export_json_record($id, $row["id"], $row["val"])
    				                            : Export_reqs($id, $row["id"], $row["val"]);
    				#$str = Export_reqs($id, $row["id"], $row["val"]);
    				#fwrite($GLOBALS["CSV_handler"], $str);
#{print($head_str);}#print_r($GLOBALS["data"]);print_r($GLOBALS);die();}
    				continue;
    			}
				if(!isset($_REQUEST["full"]) && (mb_strlen($row["val"]) > VAL_LIM))
					$v = htmlspecialchars(mb_substr($row["val"], 0, VAL_LIM)) . "...";
				else
					$v = htmlspecialchars($row["val"]);

    			if(isApi()){
					$v = str_replace(["\r\n", "\r", "\n"], '\n', str_replace('"', '\"', str_replace('\\', '\\\\', $row["val"])));
    			    if(isset($_REQUEST["JSON_DATA"]))
        				$GLOBALS["GLOBAL_VARS"]["newapi"][$row["id"]] = "{\"i\":".$row["id"].",\"u\":".$row["up"].",\"o\":".$row["val_ord"].",\"r\":[\"".$v."\"";
    			    elseif(isset($_REQUEST["JSON_OBJ"])){
        				$GLOBALS["GLOBAL_VARS"]["newapi"][] = array("i"=>(int)$row["id"],"u"=>(int)$row["up"],"o"=>(int)$row["val_ord"],"r"=>[Format_Val_View($cur_base_typ, $row["val"], $row["id"])]);
						$GLOBALS["GLOBAL_VARS"]["newapicnt"][$row["id"]] = array_key_last($GLOBALS["GLOBAL_VARS"]["newapi"]);
					}
    			    else{
        				if($f_u > 1)  # Fetch the order
                		    $GLOBALS["GLOBAL_VARS"]["api"]["object"][$i]["ord"] = $row["val_ord"];
            		    $GLOBALS["GLOBAL_VARS"]["api"]["object"][$i]["id"] = $row["id"];
            		    $GLOBALS["GLOBAL_VARS"]["api"]["object"][$i]["up"] = $row["up"];
            		    $GLOBALS["GLOBAL_VARS"]["api"]["object"][$i]["val"] = Format_Val_View($cur_base_typ, $v, $row["id"]);
                        if(in_array($GLOBALS["REV_BT"][$cur_base_typ], array("REPORT_COLUMN", "GRANT")))
                		    $GLOBALS["GLOBAL_VARS"]["api"]["object"][$i]["ref"] = $v;
            		    $GLOBALS["GLOBAL_VARS"]["api"]["object"][$i]["base"] = $row["t"];
    			    }
            		$i++;
    			}

				$blocks[$block]["id"][] = $row["id"];
				$blocks[$block]["ord"][] = $i;
				$blocks[$block]["align"][] = Get_Align($cur_base_typ);
				if(trim($v) == "")	# In case no chars except spaces, make it a single space to let the A-tag work
					$v = "&nbsp;";
				if(isset($GLOBALS["dataExport"]))	# Export data AS IS
					$blocks[$block]["val"][] = $row["val"];
				else
					$blocks[$block]["val"][] = Format_Val_View($cur_base_typ, $v, $row["id"]);
				if($f_u > 1)  # Fetch the order
					$blocks[$block]["val_ord"][] = $row["val_ord"];
			}
			if(isset($GLOBALS["dataExport"]) || isApi())
			    break;
			if((($blocks["object_count"] == DEFAULT_LIMIT)  # There could be more results beyond the DEFAULT_LIMIT
					|| ($GLOBALS["PG"] > 1))	# The last page has less than DEFAULT_LIMIT rows
				&& strlen($filter_cond))
			{
				if(strlen($filter_tables))
				{
					if($row = mysqli_fetch_array(Exec_sql("SELECT COUNT($distinct vals.id) cnt FROM $z vals $filter_tables
									WHERE vals.t=$cur_typ AND vals.t!=vals.up $parent_cond $filter_cond", "Get number of filtered Objs")))
						$blocks["object_count_total"] = $row["cnt"];
				}
				else
				{
					#$row = mysqli_fetch_array(Exec_sql("SELECT COUNT(1) cnt FROM $z vals WHERE t=$cur_typ $filter_cond AND up!=0", "Get number of Objs"));
					$row = mysqli_fetch_array(Exec_sql("SELECT COUNT(1)-(SELECT COUNT(1) cnt FROM $z vals WHERE t=$cur_typ AND up=0) cnt FROM $z vals WHERE t=$cur_typ AND t!=up $filter_cond", "Get number of Objs"));
					#$n = $row["cnt"];
					#$row = mysqli_fetch_array(Exec_sql("SELECT COUNT(1) cnt FROM $z vals WHERE t=$cur_typ AND up=0", "Get number of metas"));
					#$blocks["object_count_total"] = $n - $row["cnt"];
					$blocks["object_count_total"] = $row["cnt"];
				}
			}
			elseif(strlen($filter_cond))
				$blocks["object_count_total"] = $blocks["object_count"];
#print_r($blocks);die();
			break;

		case "&head_ord":
		case "&head_ord_n":
#		case "&head_move_n_delete":
			if($f_u > 1)
				$blocks[$block]["filler"][] = "";
			break;

		case "&move_n_delete":
			if($f_u > 1)
				$blocks[$block]["id"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["id"];
			break;

		case "&ord":
			if($f_u > 1)
				$blocks[$block]["ord"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val_ord"];
			break;

		case "&move":  # Hide movers in case of sorting (original order's not adequate)
			if(($f_u > 1) && ($GLOBALS["ORDER_VAL"] == 0))
				$blocks[$block]["id"][] = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["id"];
			break;
			
		case "&no_page": # Inform of the non-complete resultset
			if(!isset($blocks["object_count_total"]) && ($blocks["object_count"] == DEFAULT_LIMIT)){
				$blocks[$block]["limit"][] = DEFAULT_LIMIT;
				$blocks[$block]["id"][] = $id;
				$blocks[$block]["f_u"][] = $f_u;
				$blocks[$block]["lnx"][] = (isset($_REQUEST["lnx"]) ? "&lnx=".(int)$_REQUEST["lnx"] : "")
				                            .($GLOBALS["ORDER_VAL"] === 0 ? "" : "&order_val=".$GLOBALS["ORDER_VAL"]);
			}
			break;

		case "&uni_obj_pages":
			if(isset($_REQUEST["csv"])){
				fclose($GLOBALS["CSV_handler"]);
				echo ob_get_clean();
				die();
			}
			elseif(isset($GLOBALS["jsonExport"])){	# issue #4968: метаданные и данные одним JSON-документом
				$archive = JsonArchiveEncode(array(
					"format" => JSON_ARCHIVE_FORMAT,
					"version" => JSON_ARCHIVE_VERSION,
					"readme" => "rows: одна запись на строку; ключ val — значение главной колонки, остальные ключи — реквизиты по алиасам из types; отсутствующий ключ = пусто",	# issue #4983
					"db" => $z,
					"exported" => date("c"),
					"table" => (int)$id,
					"types" => JsonArchiveTypesFromStruct($GLOBALS["local_struct"]),
					"rows" => $GLOBALS["dataExport"]));
				while(ob_get_level())	# в файл уходит ровно документ, без разметки страницы
					ob_end_clean();
				if(isset($_REQUEST["gzip"])){	# issue #4983: тяжёлые выгрузки — сразу .json.gz
					header("Content-Type: application/gzip");
					header("Content-Disposition: attachment;filename=".rawurlencode("data_export.json.gz"));
					header("Content-Transfer-Encoding: binary");
					echo gzencode($archive);
				}
				else{
					sendJsonHeaders("data_export.json");
					echo $archive;
				}
				die();
			}
			elseif(isset($GLOBALS["dataExport"])){
				download_send_headers("data_export.bki");
				ob_start();
				$GLOBALS["CSV_handler"] = fopen("php://output", 'w');
				fwrite($GLOBALS["CSV_handler"], exportHeader());
				fwrite($GLOBALS["CSV_handler"], "DATA\r\n".implode($GLOBALS["dataExport"]));
				fclose($GLOBALS["CSV_handler"]);
				echo ob_get_clean();
				die(); # #1036: в ответе — только файл; иначе в хвост дописывалась HTML-страница и импорт этого же файла падал
			}
			if(isset($_GET["saved1"]))
				$blocks[$block]["ending"][] = t9n("[RU]Эта запись сохранена.[EN]This record saved.");
			elseif(isset($_GET["copied1"]))
				$blocks[$block]["ending"][] = t9n("[RU]Эта запись скопирована.[EN]This record copied.");
			elseif(isset($_GET["canc1"]))
				$blocks[$block]["ending"][] = t9n("[RU]Эта запись не изменена.[EN]This record not changed.");
			elseif(isset($_GET["deleted"]))
				$blocks[$block]["ending"][] = t9n("[RU]Удалено [EN]Deleted ").(int)$_GET["deleted"];
			elseif(isset($blocks["object_count_total"])){
				$pages = ceil($blocks["object_count_total"] / DEFAULT_LIMIT);
				$blocks[$block]["val"][] = $blocks["object_count_total"];
				$blocks[$block]["pages"][] = $pages;

				$last_dig = $blocks["object_count_total"]%10;
				if(($last_dig >= 5) || ($last_dig == 0))  # Set the proper ending
					$records = t9n("[RU]записей[EN]records");
				elseif($blocks["object_count_total"] == 1)
					$records = t9n("[RU]запись[EN]record");
				elseif(($blocks["object_count_total"]%100 > 14) || ($blocks["object_count_total"]%100 < 5)){
					if($last_dig == 1)	# %1, %21, %31...
						$records = t9n("[RU]запись[EN]records");
					else	# %2, %3, %4
						$records = t9n("[RU]записи[EN]records");
				}
				else	# %11, %12, %13, %14
					$records = t9n("[RU]записей[EN]records");
				
				$blocks[$block]["ending"][] = t9n("[RU]Всего [EN]Total ").$blocks["object_count_total"]." $records.";
			}
			break;
			
		case "&page": # Construct the Pages navigation bar
			if($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["pages"] > 1){
				if($GLOBALS["PG"] != 1)  # Link to the Previous page
				{
					$blocks[$block]["page"][] = $GLOBALS["PG"] - 1;
					$blocks[$block]["val"][] = " < ";
					$blocks[$block]["class"][] = "";
				}
					
				$pages = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["pages"];
				$i = 1;
				while($i <= $pages) # List available pages
				{
					if($i == $GLOBALS["PG"])  # Current page's link is inactive
						$blocks[$block]["class"][] = "active";
					else
						$blocks[$block]["class"][] = "";
					$blocks[$block]["page"][] = $i; # Page number
					$blocks[$block]["val"][] = $i++; # Page link appearance ("..." for the gap between pages)
					
					if(($i > 3) && ($i < $pages - 2))  # Show first 5 and last 5 pages
						if(abs($i - $GLOBALS["PG"]) > 1) # also show three pages nearest to the current one
						{
							$blocks[$block]["val"][] = ".&nbsp;.&nbsp;."; # Link to the middle of the gap
							$blocks[$block]["class"][] = "";
							if($i < $GLOBALS["PG"])
							{
								$i = $GLOBALS["PG"] - 1;
								$blocks[$block]["page"][] = round((3 + $i) / 2);
							}
							else
							{
								$blocks[$block]["page"][] = round(($pages - 2 + $i) / 2);
								$i = $pages - 2;
							}
						}
				}
				if($GLOBALS["PG"] != $pages)  # Link to the Next page 
				{
					$blocks[$block]["page"][] = $GLOBALS["PG"] + 1;
					$blocks[$block]["val"][] = " > ";
					$blocks[$block]["class"][] = "";
				}
				if(isApi())
			        $GLOBALS["GLOBAL_VARS"]["api"]["pages"] = $blocks[$block]["val"];
			}
			break;

		case "&page_href":
			if($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"] != $GLOBALS["PG"]){
				$blocks[$block]["filter"][] = $GLOBALS["FILTER"].(isset($_REQUEST["lnx"]) ? "&lnx=".(int)$_REQUEST["lnx"] : "")
											.($GLOBALS["ORDER_VAL"] === 0 ? "" : "&order_val=".$GLOBALS["ORDER_VAL"]
												.(isset($_REQUEST["desc"]) ? "&desc=1" : ""));
#print_r($GLOBALS);die();
				$blocks[$block]["id"][] = $id;
			}
			break;

		case "&multiselectcell":
		    $typ = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["typ"];
		    if(isset($blocks["multiselectcell"][$typ])){
				$literal_typ = $GLOBALS["REV_BT"][$typ];
				$base_typ = isset($GLOBALS["BT"][$literal_typ]) ? $GLOBALS["BT"][$literal_typ] : $GLOBALS["BT"]["SHORT"];
    	        foreach($blocks["multiselectcell"][$typ]["id"] as $k => $v){
        		    $blocks[$block]["id"][] = $blocks["multiselectcell"][$typ]["id"][$k];
        		    $blocks[$block]["ord"][] = $blocks["multiselectcell"][$typ]["ord"][$k];
        		    $blocks[$block]["val"][] = $blocks["multiselectcell"][$typ]["ref_id"][$k];
        		    $v = Format_Val_View($base_typ, htmlspecialchars($blocks["multiselectcell"][$typ]["val"][$k]));
        		    if(Grant_1level($typ))
            		    $blocks[$block]["name"][] = "<A HREF=\"/$z/object/".$GLOBALS["REF_typs"][$typ]."/?F_I=".$blocks["multiselectcell"][$typ]["ref_id"][$k]."\" class=\"ms-link\">$v</A>";
            		else
            		    $blocks[$block]["name"][] = $v;
    	        }
    	        unset($blocks["multiselectcell"][$typ]);
            }
			break;
			
		case "&uni_object_view_reqs":
			$parent_id = $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["id"];
			if($GLOBALS["no_reqs"])  # Return in case there's no Reqs
			{
				if(isset($_REQUEST["csv"]))	# Export the first column
					fputcsv($GLOBALS["CSV_handler"], array(iconv("utf-8", "windows-1251", $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"])), ';');
			    if(isset($_REQUEST["JSON_DATA"]))
				    $GLOBALS["GLOBAL_VARS"]["newapi"][$parent_id] .= "]}";
				break;
			}
			if($GLOBALS["lnx"] == 1)
				$flags = "&lnx=1";
			else
				$flags = "";
			if(isset($GLOBALS["HAVE_ARR"]))
				$sql = "SELECT CASE WHEN typs.up=0 THEN 0 ELSE reqs.id END id, CASE WHEN typs.up=0 THEN 0 ELSE reqs.val END val
							, typs.t ref, reqs.ord, typs.id t, typs.up, typs.val refr, count(1) arr_num";
			else
				$sql = "SELECT reqs.id, reqs.val, typs.t ref, typs.id t, typs.up, typs.val refr, reqs.ord";
			$sql .= " FROM $z reqs JOIN $z typs ON typs.id=reqs.t WHERE reqs.up=$parent_id";
			if(isset($GLOBALS["HAVE_ARR"]))
				$sql .=	" GROUP BY val, id, t, refr";
			$data_set = Exec_sql($sql, "Get all Object reqs");

			while($row = mysqli_fetch_array($data_set))
				if($row["t"] == 1){ # "Any link" type - store directly as plain value
					$rows[1]["id"] = $row["id"];
					$rows[1]["val"] = $row["val"];
				}
				elseif(isset($GLOBALS["NonREF_typs"][$row["t"]])){
					$rows[$row["t"]]["id"] = $row["id"];
					$rows[$row["t"]]["val"] = $row["val"];
					$rows[$row["t"]]["arr_num"] = isset($row["arr_num"]) ? $row["arr_num"] : "";
				}
				else{ # It is a Reference
				    $ref = $row["val"];
					$rows[$ref]["id"][] = $row["id"];
    				# Check if we got a query for the DDL
					if(isset($GLOBALS["STORED_REPS"][$ref]["ddl"])){
#						trace("We got a query for the ".$row["id"]." -> ".$row["ref_id"]." DDL (".$GLOBALS["STORED_REPS"][$ref]["ddl"].") $id\r\n".$GLOBALS["STORED_REPS"][$id]["sql"]);
						$id_bak = $id;
						if(!isset($GLOBALS["STORED_REPS"][$id]["sql"])){
    						$id = Get_block_data($GLOBALS["STORED_REPS"][$ref]["ddl"], FALSE, TRUE); # Prepare the query
    						if($GLOBALS["STORED_REPS"][$id]["sql"])
    						    $GLOBALS["STORED_REPS"][$ref]["sql"] = $GLOBALS["STORED_REPS"][$id]["sql"];
    						else
    						    $GLOBALS["STORED_REPS"][$id]["sql"] = FALSE; # Failed to get the report
    					}
    					if($GLOBALS["STORED_REPS"][$id]["sql"]){
    					    trace(" ddl rep here for ".$ref." -> ".$row["refr"]." check id #".$row["t"]);
    					    if(!isset($GLOBALS["STORED_REPS"][$ref]["result"])){
                    			$refDDLs = Exec_sql($GLOBALS["STORED_REPS"][$ref]["sql"], "Get DDL query 20");
                    			while($refDDL = mysqli_fetch_array($refDDLs, MYSQLI_NUM)){
                    			    $GLOBALS["STORED_REPS"][$ref]["result"][$refDDL[0]] = isset($refDDL[1]) ? $refDDL[1] : (isset($refDDL[2]) ? $refDDL[2] : $refDDL[0]);
        							trace("  refDDL ".$row["t"]." ".implode(",", $refDDL)); 
                    			}
    					    }
    					    if(isset($GLOBALS["STORED_REPS"][$ref]["result"][$row["t"]]))
            					$row["refr"] = $GLOBALS["STORED_REPS"][$ref]["result"][$row["t"]];
            				else{
            				    $sql = str_replace("$ref_id.t=$ref_id", "$ref_id.id=".$row["t"], $GLOBALS["STORED_REPS"][$ref]["sql"]);
        					    trace(" $sql");
                    			if($refDDL = mysqli_fetch_array(Exec_sql($sql, "Get DDL query"), MYSQLI_NUM)){
                					$row["refr"] = isset($refDDL[1]) ? $refDDL[1] : (isset($refDDL[2]) ? $refDDL[2] : $refDDL[0]);
        							trace("  refDDL one".implode(",", $refDDL));
                    			}
            				}
						}
						$id = $id_bak;   # Restore ID and Block info
					}
					$rows[$ref]["val"][] = $row["refr"];
					$rows[$ref]["ord"][] = $row["ord"];
					$rows[$ref]["ref_id"][] = $row["t"];
					$rows[$ref]["ref_t"][] = $row["ref"];
				}
			trace("GLOBALS[REQS]: ".print_r($GLOBALS["REQS"], true));
			if(isset($GLOBALS["REF_typs"]))
				trace("GLOBALS[REF_typs]: ".print_r($GLOBALS["REF_typs"], true));
			foreach($GLOBALS["REQS"] as $key => $value){
				if(($key == $id) && !isset($GLOBALS["ARR_typs"][$key]))	# The last Req is the object itself
					break;
				if(isset($rows[$key]))
					$row = $rows[$key];
				elseif(isset($GLOBALS["REF_typs"][$key]) && isset($rows[$GLOBALS["REF_typs"][$key]])) # "Any link" or reference fallback
					$row = $rows[$GLOBALS["REF_typs"][$key]];
				else
					$row = array("t" => $key);
				if(isset($GLOBALS["GRANTS"][$key])) # Skip barred Reqs - hide them
					if($GLOBALS["GRANTS"][$key] == "BARRED")
						continue;
				$val = isset($row["val"]) ? $row["val"] : "";
				if(!is_array($val) && ($val !== "") && Secret_req_hidden($key, $parent_id))	# python2node#1449
					$val = PASSWORDSTARS;
				$literal_typ = $GLOBALS["REV_BT"][$key];
				$base_typ = isset($GLOBALS["BT"][$literal_typ]) ? $GLOBALS["BT"][$literal_typ] : $GLOBALS["BT"]["SHORT"];
                $blocks[$block]["typ"][] = $key;
                
				if($literal_typ == "BUTTON"){
				    $tmp = FieldAttrsDefaultValue($GLOBALS["attrs"][$key]);
					$btnLink = str_replace("[ID]", $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["id"]
										, str_replace("[VAL]", $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"], $tmp));
				}
				$req_id = isset($row["id"]) ? $row["id"] : 0;
				if(isApi()){
					if(isset($GLOBALS["ARR_typs"][$key])) # Array of linked values
						$v = isset($row["arr_num"]) ? (int)$row["arr_num"] : "";
					elseif(isset($row["ref_id"])){  # Reference
						$v = str_replace(",", "&comma;", $row["val"]);
						$GLOBALS["GLOBAL_VARS"]["api"]["reqs"][$parent_id]["ref_$key"] = $row["ref_t"][0].":".(is_array($row["ref_id"])?implode(",", $row["ref_id"]) : $row["ref_id"]);
					}
					elseif($req_id > 0){ # We got some value
						if($GLOBALS["REV_BT"][$base_typ] == "FILE")
							$v = Format_Val_View($base_typ, $req_id.":".$val, $req_id);
						else
							$v = Format_Val_View($base_typ, $val);
					}
					elseif($literal_typ == "BUTTON"){
						if(isset($_REQUEST["JSON_OBJ"]))
							$v = $btnLink;
						else
							$v = "***";
					}
					else
					    $v = $val;
    			    if($v != ""){
					    $v = is_array($v) ? implode(",", $v) : $v;
    					$GLOBALS["GLOBAL_VARS"]["api"]["reqs"][$parent_id][$key] = $v;
    			    }
    			    if(isset($_REQUEST["JSON_DATA"])){
    			        $v = str_replace("\"", "\\\"", $v);
    					if(isset($row["ref_id"]))  # Reference
        				    $GLOBALS["GLOBAL_VARS"]["newapi"][$parent_id] .= ",\"".(is_array($row["ref_id"]) ? implode(",", $row["ref_id"]) : $row["ref_id"]).":$v\"";
        				else
        				    $GLOBALS["GLOBAL_VARS"]["newapi"][$parent_id] .= ",\"$v\"";
    			    }
    			    if(isset($_REQUEST["JSON_OBJ"])){
    					if(isset($row["ref_id"]))  # Reference
        				    $GLOBALS["GLOBAL_VARS"]["newapi"][$GLOBALS["GLOBAL_VARS"]["newapicnt"][$parent_id]]["r"][] = (is_array($row["ref_id"]) ? implode(",", $row["ref_id"]) : $row["ref_id"]).":$v";
        				else
        				    $GLOBALS["GLOBAL_VARS"]["newapi"][$GLOBALS["GLOBAL_VARS"]["newapicnt"][$parent_id]]["r"][] = $v;
    			    }
				}
				if(isset($_REQUEST["csv"])){
					if(isset($GLOBALS["ARR_typs"][$key])) # Array of linked values
						$blocks[$block]["val"][] = isset($row["arr_num"]) ? (int)$row["arr_num"] : "";
					elseif(isset($row["ref_id"]))  # Reference
						$blocks[$block]["val"][] = isset($GLOBALS["MULTI"][$key]) || (count($val) > 1) ? implode(",", str_replace(",", "%2C", $row["val"])) : array_shift($val);
					elseif($req_id > 0){ # We got some value
						if($GLOBALS["REV_BT"][$base_typ] == "FILE")
							$blocks[$block]["val"][] = Format_Val_View($base_typ, $val, $req_id);
						else
							$blocks[$block]["val"][] = Format_Val_View($base_typ, $val);
					}
					elseif($literal_typ == "BUTTON")
						$blocks[$block]["val"][] = "***";
					else
						$blocks[$block]["val"][] = "";
				}
				else{
					$blocks[$block]["align"][] = Get_Align($base_typ);
					$blocks[$block]["base"][] = $GLOBALS["REV_BT"][$base_typ];
					if(isset($GLOBALS["ARR_typs"][$key])) # Array of linked values
						$blocks[$block]["val"][] = "<A HREF=\"/$z/object/$key/?F_U=$parent_id$flags\">(".(isset($row["arr_num"])?(int)$row["arr_num"]:0).")</A>";
					elseif(isset($row["ref_id"])){  # Reference
            		    if(isset($GLOBALS["MULTI"][$key]) || (count($val) > 1)){
            		        $blocks[$block]["val"][] = "";
            		        $blocks["multiselectcell"][$key] = $row;
            		    }
						elseif(Grant_1level($key)) # Do we have access to this Type
							$blocks[$block]["val"][] = "<A HREF=\"/$z/object/".$row["ref_t"][0]."/?F_I=".$row["ref_id"][0]."$flags\">".Format_Val_View($base_typ, htmlspecialchars($val[0]))."</A>";
						else
							$blocks[$block]["val"][] = Format_Val_View($base_typ, htmlspecialchars($val[0]));
					}
					elseif($req_id > 0){ # We got some value
						if($GLOBALS["REV_BT"][$base_typ] == "FILE")
							$blocks[$block]["val"][] = Format_Val_View($base_typ, $val, $req_id);
						elseif(!isset($_REQUEST["full"]) && (mb_strlen($val) > VAL_LIM))
        					$blocks[$block]["val"][] = Format_Val_View($base_typ, htmlspecialchars(mb_substr($val, 0, VAL_LIM))) . "...";
						else
							$blocks[$block]["val"][] = Format_Val_View($base_typ, htmlspecialchars($val));
					}
					elseif($literal_typ == "BUTTON")
						$blocks[$block]["val"][] = " <A HREF=\"/$z/$btnLink\">***</A>";
					else
						$blocks[$block]["val"][] = "";
				}
			}
			if(isApi())
			    if(isset($_REQUEST["JSON_DATA"]))
				    $GLOBALS["GLOBAL_VARS"]["newapi"][$parent_id] .= "]}";
				else
    				$GLOBALS["GLOBAL_VARS"]["api"]["&object_reqs"][$parent_id] = $blocks[$block]["val"];
#if($parent_id == 227)
#{print_r($GLOBALS);print_r($rows);print_r($blocks[$block]);die();}
			if(isset($_REQUEST["csv"]))
			{	# First add the first column
				array_unshift($blocks[$block]["val"], $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"]);
				foreach ($blocks[$block]["val"] as $key => $value)
					$blocks[$block]["val"][$key] = iconv("utf-8", "windows-1251", $value);
				fputcsv($GLOBALS["CSV_handler"], $blocks[$block]["val"], ';');
				unset($blocks[$block]["val"]);
			}
			break;

		case "&reqs_links":
			if($GLOBALS["lnx"] == 1)
				foreach($GLOBALS["links"] as $key => $value)
					if(Check_Grant($value, $key, "READ", FALSE))
					{
						$blocks[$block]["value"][] = $value;
						$blocks[$block]["links_typ"][] = $key;
						$blocks[$block]["key"][] = $GLOBALS["links_val"][$key];
					}
			break;
			
		case "&buttons":
			if(isset($blocks["BUTTONS"]))
				foreach($blocks["BUTTONS"] as $key => $value)
				{
				    # Issue #5116: промпт/формула/запрос выполняются в гриде, ссылки на них нет
				    $btnAttrs = FieldAttrsParse($value);
				    if(isset($btnAttrs["action"]["type"]) && $btnAttrs["action"]["type"] !== "link")
				        continue;
				    $value = FieldAttrsDefaultValue($value);
					$blocks[$block]["val"][] = $key;
					$blocks[$block]["attrs"][] = str_replace("[ID]", $GLOBALS["cur_id"]
														, str_replace("[VAL]", $blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["val"], $value));
				}
			break;

		case "&uni_report":
			if(!isset($GLOBALS["STORED_REPS"][$id]["header"])){
				Report_exists_or_404($id);
				if(Check_Grant($id, 0, "READ"))
					Compile_Report($id, $block, TRUE, TRUE);
			}
			$blocks[$block]["val"][] = $GLOBALS["STORED_REPS"][$id]["header"];
			break;

		case "&uni_report_head":
			if(isset($GLOBALS["STORED_REPS"][$id]["head"]))
				foreach($GLOBALS["STORED_REPS"][$id]["head"] as $key => $value)
					if(!isset($GLOBALS["STORED_REPS"][$id][REP_COL_HIDE][$key])) # Not a hidden column
						$blocks[$block]["val"][] = $GLOBALS["STORED_REPS"][$id]["head"][$key];
#if($block="mybar")
#{print_r($blocks[$block]);}
			break;

		case "&uni_report_filter":
			if(isset($GLOBALS["STORED_REPS"][$id]["head"]))
			{
				foreach($GLOBALS["STORED_REPS"][$id]["head"] as $key => $value)
					if(!isset($GLOBALS["STORED_REPS"][$id][REP_COL_HIDE][$key]) # Not a hidden column
					    && isset($GLOBALS["STORED_REPS"][$id]["types"][$key])) # and not the Execute link
					{	
					    $value=str_replace(" ", "_", $value);
					    $blocks[$block]["col"][] = $value;
						$t = $GLOBALS["STORED_REPS"][$id]["columns"][$key];
						if(isset($_REQUEST["FR_$value"]) && strlen($_REQUEST["FR_$value"])) # First check filter by name
							$blocks[$block]["fr_val"][] = $_REQUEST["FR_$value"];
						elseif(isset($_REQUEST["FR_$t"]) && strlen($_REQUEST["FR_$t"])) # then by its ID
							$blocks[$block]["fr_val"][] = $_REQUEST["FR_$t"];
						elseif(isset($GLOBALS["STORED_REPS"][$id][REP_COL_FROM][$key])) # then by the report settings
                            $blocks[$block]["fr_val"][] = $GLOBALS["STORED_REPS"][$id][REP_COL_FROM][$key]; 
						else
							$blocks[$block]["fr_val"][] = "";
						if(isset($_REQUEST["TO_$value"]) && strlen($_REQUEST["TO_$value"])) # First check filter by name
							$blocks[$block]["to_val"][] = $_REQUEST["TO_$value"];
						elseif(isset($_REQUEST["TO_$t"]) && strlen($_REQUEST["TO_$t"])) # then by its ID
							$blocks[$block]["to_val"][] = $_REQUEST["TO_$t"];
						elseif(isset($GLOBALS["STORED_REPS"][$id][REP_COL_TO][$key])) # then by the report settings (#3252: «до», не «от»)
                            $blocks[$block]["to_val"][] = $GLOBALS["STORED_REPS"][$id][REP_COL_TO][$key];
						else
							$blocks[$block]["to_val"][] = "";
					}
			}
#{print_r($GLOBALS);die($id);}
			break;

		case "&uni_report_data":
			if($GLOBALS["STORED_REPS"][$id]["rownum"])
				$blocks[$block]["data"] = array_fill(0, $GLOBALS["STORED_REPS"][$id]["rownum"], "");
#{print_r($GLOBALS);die($id);}
			break;

		case "&uni_report_column":
#print_r($GLOBALS["STORED_REPS"][$id]["names"]);die();
			foreach($GLOBALS["STORED_REPS"][$id]["head"] as $key => $value)
			{
#				$blocks[$block]["rowspan"][] = "1";
				if(isset($GLOBALS["STORED_REPS"][$id]["base_out"][$key]))
    				$blocks[$block]["align"][] = Get_Align($GLOBALS["BT"][$GLOBALS["STORED_REPS"][$id]["base_out"][$key]]);
    			else
    				$blocks[$block]["align"][] = "LEFT";
				$blocks[$block]["val"][] = array_shift($blocks["_data_col"][$id][$GLOBALS["STORED_REPS"][$id]["names"][$key]]);
			}
			break;

		case "&uni_report_totals":
			if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_TOTAL]))
				if(strlen(implode($GLOBALS["STORED_REPS"][$id][REP_COL_TOTAL])))	# Any totals?
					$blocks[$block]["totals"][] = "";
			break;

		case "&uni_report_column_total":
#print_r($blocks);print_r($GLOBALS); die();
			if(isset($blocks["col_totals"][$id]))
				foreach($blocks["col_totals"][$id] as $key => $value)
					$blocks[$block]["val"][] = $value."&nbsp";
			break;

		case "&login":
			#$blocks[$block]["save"][] = isset($_POST["save"]) ? "CHECKED" : "";
			$blocks[$block]["change"][] = isset($_POST["change"]) ? "CHECKED" : "";
#print_r($GLOBALS); die();
			break;

		case "&dir_admin":
            $grant = RepoGrant();
            if($grant == "BARRED")
            	die(t9n("[RU]Недостаточно прав для доступа к этому рабочему месту[EN]Insufficient permissions to access this workplace"));
			$blocks[$block]["folder"][] = isset($_REQUEST["download"]) ? "download" : "templates";
			$blocks[$block]["another"][] = isset($_REQUEST["download"]) ? "templates" : "download";
			if($blocks[$block]["folder"][0] == "download")
				$path = "download/$z";
			else
				$path = "templates/custom/$z";
			if(!file_exists($path))
				mkdir($path);
			$add_path = Dir_admin_add_path(isset($_REQUEST["add_path"]) ? $_REQUEST["add_path"] : "");
			if(isset($_REQUEST["gf"]))
				if((strpos($_REQUEST["gf"], "..") === false) && file_exists($path.$add_path."/".$_REQUEST["gf"]))
				{
					$file = $path.$add_path."/".$_REQUEST["gf"];
					if (ob_get_level())
					  ob_end_clean();
					header('Content-Description: File Transfer');
					header('Content-Type: application/octet-stream');
					header('Content-Disposition: attachment; filename=' . basename($file));
					header('Content-Transfer-Encoding: binary');
					header('Expires: 0');
					header('Cache-Control: must-revalidate');
					header('Pragma: public');
					header('Content-Length: ' . filesize($file));
					readfile($file);
					exit;
				}
				else
				    die(t9n("[RU]Файл не найден[EN]File not found"));
			if(is_dir($path.$add_path))
				$path .= $add_path;
			else
				$add_path = "";
			$blocks[$block]["path"][] = $path;
			$blocks[$block]["add_path"][] = $add_path;
			# API-режим: при ?JSON=1 команды dir_admin отвечают JSON-статусом вместо HTML-редиректа
			# (обратносовместимо: без JSON поведение прежнее). Удобно для скриптов/агентов.
			$apiJson = isset($_REQUEST["JSON"]);
			$apiFolder = $blocks[$block]["folder"][0];
			$apiResp = function($action) use ($apiJson, $apiFolder, $add_path) {
				if(!$apiJson) return;
				header("Content-Type: application/json; charset=utf-8");
				echo json_encode(array("ok"=>true, "action"=>$action, "folder"=>$apiFolder, "add_path"=>$add_path), JSON_UNESCAPED_UNICODE);
				myexit();
			};
			# Снять сессию MySQL (issue #4590). Право то же, что на изменение файлов.
			if(isset($_REQUEST["kill"]))
			{
			    if($grant != "WRITE")
                	die(t9n("[RU]Недостаточно прав для снятия сессий[EN]Insufficient permissions to kill sessions"));
				check();
				$killed = Kill_processlist($_REQUEST["kill"]);
				$apiResp("kill");
				header("Location: /$z/dir_admin/?".$blocks[$block]["folder"][0]."=1&add_path=$add_path&warning=".urlencode($killed));
				myexit();
			}
			$blocks[$block]["sessions"][] = count(Get_processlist());
			$blocks[$block]["crontasks"][] = count(Get_crontab());
			$fname = isset($_REQUEST["dir_name"])?strtolower(trim($_REQUEST["dir_name"])):"";
			if(isset($_REQUEST["mkdir"]))
			{
			    if($grant != "WRITE")
                	die(t9n("[RU]Недостаточно прав для создания каталогов[EN]Insufficient permissions to create directories"));
				check();
				if(preg_match(DIR_MASK, $fname))
				{
					if(is_dir($path."/".$fname))
						die(t9n("[RU]Такой каталог уже существует![EN]This directory already exists!".BACK_LINK));
					mkdir($path."/".$fname);
					$apiResp("mkdir");
					header("Location: /$z/dir_admin/?".$blocks[$block]["folder"][0]."=1&add_path=$add_path");
					myexit();
				}
				else
					die(t9n("[RU]Недопустимое имя каталога.[EN]The directory name is invalid".BACK_LINK));
			}
			if(isset($_REQUEST["touch"]))
			{
			    if($grant != "WRITE")
                	die(t9n("[RU]Недостаточно прав для создания файлов[EN]Insufficient permissions to create files"));
				check();
				if(preg_match(FILE_MASK, $fname))
				{
                    BlackList(substr(strrchr($fname, '.'), 1)); # Check the file extension
                    if(strpos($fname,".") === false)
                        $fname .= ".html";
                    if(is_file($path."/".$fname))
						die(t9n("[RU]Такой файл ($fname) уже существует![EN]File ($fname) already exists!".BACK_LINK));
					touch($path."/".$fname);
					$apiResp("touch");
					header("Location: /$z/dir_admin/?".$blocks[$block]["folder"][0]."=1&add_path=$add_path");
					myexit();
				}
				else
					die(t9n("[RU]Недопустимое имя файла.[EN]Invalid file name".BACK_LINK));
			}
			$warning = "";
			# File upload
			if(isset($_POST["upload"])){
			    if($grant != "WRITE")
                	die(t9n("[RU]Недостаточно прав для загрузки файлов[EN]No grants to upload files"));
                else
				{
					check();
    			    trace("upload - file ".$value["name"]);
					foreach($_FILES as $value){
        			    trace("upload ".$value["name"]);
						if(strlen($value["name"]) > 0)
						{
            			    trace("upload ".$value["name"]);
							# Защита от path traversal: только базовое имя файла (без .. / \)
							$value["name"] = basename(str_replace("\\", "/", $value["name"]));
							if($value["name"] === "" || strpos($value["name"], "..") !== false)
								die(t9n("[RU]Недопустимое имя файла[EN]Invalid file name".BACK_LINK));
							BlackList(substr(strrchr($value["name"], '.'), 1)); # Check the file extension
							if(file_exists($path."/".$value["name"]))
								if(isset($_REQUEST["rewrite"]))
									$warning = t9n("[RU] (перезаписан)[EN] (rewritten)");
								else
									die(t9n("[RU]Такой файл (".$value["name"].") уже существует![EN]File (".$value["name"].") already exists!".BACK_LINK));
							if(!move_uploaded_file($value['tmp_name'], $path."/".$value["name"]))
								die (t9n("[RU]Не удалось загрузить файл[EN]File uploading failed"));
							$warning = t9n("[RU]Файл [EN]File ").$value["name"].t9n("[RU] загружен[EN] uploaded").$warning;
							$apiResp("upload");
							header("Location: /$z/dir_admin/?".$blocks[$block]["folder"][0]."=1&add_path=$add_path&warning=$warning");
							myexit();
						}
					}
				}
			}
			else
				trace("No POST upload ");
			# Delete files and folders
			if(isset($_POST["delete"]))
			{
			    if($grant != "WRITE")
                	die(t9n("[RU]Недостаточно прав для удаления файлов[EN]Insufficient permissions to delete files"));
				check();
				if(is_array($_POST["del"]))
					foreach($_POST["del"] as $value)
						# Защита от path traversal: имя должно быть простым (без / \ ..)
						if(strlen($value) && strpos($value, "..") === false && strpos($value, "/") === false && strpos($value, "\\") === false)
						{
							trace("dir_admin delete: ".$path."/".$value);
							RemoveDir($path."/".$value);
						}
#print_r($GLOBALS); die("is_dir($path./.$value) =".is_dir($path."/".$value));
				$apiResp("delete");
				header("Location: /$z/dir_admin/?".$blocks[$block]["folder"][0]."=1&add_path=$add_path");
				myexit();
			}
			# Make the directories and files list for the current folder
			if($dir = @opendir($path))
			{
				$GLOBALS["dir_list"] = $GLOBALS["file_list"] = $GLOBALS["file_size"] = $GLOBALS["file_time"] = array();
				while(($file = readdir($dir)) !== false)
					if($file != '..' && $file != '.')
					{
						if(is_dir($path."/".$file))
							$GLOBALS["dir_list"][] = $file;
						else
							$GLOBALS["file_list"][] = $file;
					}
				closedir($dir);
				sort($GLOBALS["dir_list"]);
				sort($GLOBALS["file_list"]);
				$blocks[$block]["files"][] = count($GLOBALS["file_list"]);
				$blocks[$block]["folders"][] = count($GLOBALS["dir_list"]);
				foreach($GLOBALS["file_list"] as $value)
				{
					$GLOBALS["file_size"][] = NormalSize(filesize($path."/".$value));
					$GLOBALS["file_time"][] = date ("d.m.Y H:i:s", filemtime($path."/".$value));
				}
			}
			break;
			
		case "&gssync":
		{
            $grant = RepoGrant();
            if($grant == "BARRED")
            	die(t9n("[RU]Недостаточно прав для доступа к этому рабочему месту[EN]Insufficient permissions to access this workplace"));
            $gssDir = "templates/custom/$z/gss";
            if(!file_exists($gssDir))
                mkdir($gssDir, 0775, true);
            if(isApi())
            {
                if(isset($_REQUEST["save"]))
                {
                    check();
                    $configName = trim($_REQUEST["save"]);
                    if(!preg_match(FILE_MASK, $configName))
                        my_die(t9n("[RU]Неверное имя файла конфигурации[EN]Invalid config file name"), "400");
                    $json = isset($_POST["config"]) ? $_POST["config"] : "";
                    $data = json_decode($json, true);
                    if(!is_array($data))
                        my_die(t9n("[RU]Ошибка разбора JSON[EN]Invalid JSON"), "400");
                    # Strip client-supplied site / DB and persist only table_id; URL is built from current $z at sync time
                    if(isset($data['integram']) && is_array($data['integram']))
                    {
                        unset($data['integram']['base_url'], $data['integram']['database'], $data['integram']['upload_endpoint']);
                        if(isset($data['integram']['table_id']))
                        {
                            $tableId = preg_replace('/\D+/', '', (string)$data['integram']['table_id']);
                            $data['integram']['table_id'] = $tableId;
                        }
                    }
                    # Persist credentials as filename only; resolved relative to $gssDir at sync time
                    if(isset($data['credentials_path']))
                    {
                        $credName = basename((string)$data['credentials_path']);
                        if($credName === '' || $credName === '.' || $credName === '..')
                            unset($data['credentials_path']);
                        else
                            $data['credentials_path'] = $credName;
                    }
                    file_put_contents("$gssDir/$configName.json", json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
                    api_dump(json_encode(["ok" => true], JSON_UNESCAPED_UNICODE));
                }
                elseif(isset($_REQUEST["config"]))
                {
                    $configName = trim($_REQUEST["config"]);
                    if(!preg_match(FILE_MASK, $configName))
                        my_die(t9n("[RU]Неверное имя файла конфигурации[EN]Invalid config file name"), "400");
                    $configFile = "$gssDir/$configName.json";
                    if(!file_exists($configFile))
                        my_die(t9n("[RU]Файл конфигурации не найден[EN]Config file not found"), "404");
                    $configData = json_decode(file_get_contents($configFile), true);
                    if(!is_array($configData))
                        my_die(t9n("[RU]Ошибка разбора конфигурации[EN]Config parse error"), "400");
                    $logsDir = "templates/custom/$z/logs";
                    if(!file_exists($logsDir))
                        mkdir($logsDir, 0775, true);
                    # Resolve to an absolute path so gss_normalize_config does not re-anchor it to $gssDir
                    $logsDirAbs = realpath($logsDir);
                    if(!isset($configData['output_file']))
                        $configData['output_file'] = ($logsDirAbs !== false ? $logsDirAbs : $logsDir) . "/google_sheets_sync.bki";
                    # Force current site / current DB at sync time
                    if(isset($configData['integram']) && is_array($configData['integram']))
                    {
                        $configData['integram']['base_url'] = '';
                        $configData['integram']['database'] = '';
                        if(!empty($configData['integram']['table_id']))
                        {
                            $tableId = preg_replace('/\D+/', '', (string)$configData['integram']['table_id']);
                            if($tableId !== '')
                            {
                                $configData['integram']['upload_endpoint'] = "/$z/object/$tableId?JSON&import=1";
                                if(isset($configData['skip_empty_values']) && !$configData['skip_empty_values'])
                                    $configData['integram']['upload_endpoint'] .= "&allowEmptyValue=1";
                            }
                        }
                    }
                    require_once "include/google_sheets_sync.php";
                    $configData = gss_normalize_config($configData, realpath($gssDir));
                    try {
                        Limit_time(300);  # #4322: синхронизация с Google Sheets — длинная операция
                        $summary = gss_sync($configData);
                        api_dump(json_encode($summary, JSON_UNESCAPED_UNICODE));
                    } catch (Throwable $e) {
                        my_die($e->getMessage(), "500");
                    }
                }
                elseif(isset($_REQUEST["load"]))
                {
                    $configName = trim($_REQUEST["load"]);
                    if(!preg_match(FILE_MASK, $configName))
                        my_die(t9n("[RU]Неверное имя файла конфигурации[EN]Invalid config file name"), "400");
                    $configFile = "$gssDir/$configName.json";
                    if(!file_exists($configFile))
                        my_die(t9n("[RU]Файл конфигурации не найден[EN]Config file not found"), "404");
                    api_dump(file_get_contents($configFile));
                }
                elseif(isset($_REQUEST["delete"]))
                {
                    check();
                    $configName = trim($_REQUEST["delete"]);
                    if(!preg_match(FILE_MASK, $configName))
                        my_die(t9n("[RU]Неверное имя файла конфигурации[EN]Invalid config file name"), "400");
                    $configFile = "$gssDir/$configName.json";
                    if(file_exists($configFile))
                        unlink($configFile);
                    api_dump(json_encode(["ok" => true], JSON_UNESCAPED_UNICODE));
                }
                else
                    my_die(t9n("[RU]Не указано действие[EN]No action specified"), "400");
            }
            # Populate config list for HTML rendering
            $GLOBALS["gss_configs"] = [];
            if(is_dir($gssDir))
            {
                foreach(scandir($gssDir) as $f)
                    if(substr($f, -5) === ".json")
                        $GLOBALS["gss_configs"][] = substr($f, 0, -5);
            }
            $blocks[$block]["db"][] = $z;
			break;
		}

		case "&config_item":
			$blocks[$block]["config"] = $GLOBALS["gss_configs"];
			break;

		case "&pattern":
			$add_path = "";
			foreach(explode("/", substr($blocks[$blocks[$block]["PARENT"]]["CUR_VARS"]["add_path"], 1)) as $val)
			{
				$add_path .= "/$val";
				$blocks[$block]["path"][] = $add_path;
				$blocks[$block]["name"][] = $val;
			}
			break;

		case "&file_list":
			$blocks[$block]["size"] = $GLOBALS["file_size"];
			$blocks[$block]["time"] = $GLOBALS["file_time"];
			$blocks[$block]["name"] = $GLOBALS["file_list"];
			break;

		case "&dir_list":
			$blocks[$block]["name"] = $GLOBALS["dir_list"];
#print_r($GLOBALS);
			break;

		# Сессии MySQL, занятые запросом (issue #4590)
		case "&processlist":
			if(RepoGrant() == "BARRED")
				break;
			$own = Processlist_own_id();
			foreach(Get_processlist() as $row)
			{
				$blocks[$block]["pid"][] = $row["id"];
				$blocks[$block]["time"][] = $row["time"];
				$blocks[$block]["state"][] = htmlspecialchars(trim($row["command"]." ".$row["state"]), ENT_QUOTES, "UTF-8");
				$blocks[$block]["sql"][] = htmlspecialchars(Processlist_sql_text($row["info"]), ENT_QUOTES, "UTF-8");
				# Сессию этой самой страницы снимать нечего: кнопка есть, но нажать нельзя.
				$blocks[$block]["disabled"][] = ($row["id"] === $own) ? "disabled" : "";
				$blocks[$block]["own"][] = ($row["id"] === $own)
					? t9n("[RU]эта страница[EN]this page") : "";
			}
			break;

		# Задачи cron этой базы (блок crontab-dir-admin)
		case "&cronlist":
			if(RepoGrant() == "BARRED")
				break;
			foreach(Get_crontab() as $task)
			{
				$blocks[$block]["schedule"][] = Crontab_html($task["schedule"]);
				$blocks[$block]["command"][] = Crontab_html(Crontab_text($task["command"]));
				$blocks[$block]["note"][] = Crontab_html(Crontab_text($task["note"]));
			}
			break;

		case "&settings":
			$sql = "SELECT sets.id, typ.val type, val.val settings FROM $z sets JOIN $z typ ON typ.up=sets.id AND typ.t=".SETTINGS_TYPE
                    ." LEFT JOIN $z val ON val.up=sets.id AND val.t=".SETTINGS_VAL
                    ." WHERE sets.val='".$GLOBALS["GLOBAL_VARS"]["user"]."' AND typ.val LIKE 'UI%'";
			$data_set = Exec_sql($sql, "Get user settings");
			while($row = mysqli_fetch_array($data_set)){
				$blocks[$block]["id"][] = $row["id"];
				$blocks[$block]["type"][] = $row["type"];
				$blocks[$block]["settings"][] = $row["settings"];
			}
			break;

		default:
			$rep_id = 0;	# Get Report ID to fetch the data
			if(isset($GLOBALS["STORED_REPS"][$block]["_rep_id"]))
				$rep_id = $GLOBALS["STORED_REPS"][$block]["_rep_id"];
			elseif((strpos($block_name, "\\") === FALSE) && ($row = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE val='".addslashes($block_name)."' AND t=".REPORT, "Get Report's ID"))))
				$rep_id = $row[0]; # Save Report ID
			elseif(is_numeric($block_name) && ($row = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE id='$block_name' AND t=".REPORT, "Check Report's ID"))))
				$rep_id = $block_name; # Save the direct Report ID

			$GLOBALS["STORED_REPS"][$block]["_rep_id"] = $rep_id;	# No report found

			if($rep_id)	# If we got a Report
			{
				Superuser_role_menu_request($block_name);
				Compile_Report($rep_id, $block, $exe, FALSE, $noFilters);
				if(!$exe)
					return $rep_id;
				$bak_id = $id;
				$id = $rep_id;
				if(isset($_REQUEST["obj"]) && ($_REQUEST["obj"] != 0))
					$obj = $_REQUEST["obj"];

				$id = $rep_id;
				Get_block_data("&uni_report");
				Get_block_data("&uni_report_head");
				Get_block_data("&uni_report_data");
#{print_r($GLOBALS); die($id);}
				if(isset($blocks["_data_col"][$id]) && isset($GLOBALS["STORED_REPS"][$id]["head"]))
					foreach($GLOBALS["STORED_REPS"][$id]["head"] as $key => $value)
						if(!isset($GLOBALS["STORED_REPS"][$id][REP_COL_HIDE][$key])) # Not hidden field
    					    if($GLOBALS["STORED_REPS"][$id]["base_out"][$key] == "HTML")
    						    $blocks[$block][strtolower($value)] = array_shift($blocks["_data_col"][$id]);
    						else
        						$blocks[$block][strtolower($value)] = str_replace("\n", "<BR/>", array_shift($blocks["_data_col"][$id]));

#print_r($GLOBALS);die($block."!");
				$id = $bak_id;
			}
			break;
	}
}
# <processlist-4590>
# Список сессий MySQL в рабочем месте dir_admin (issue #4590): что выполняется прямо сейчас,
# сколько времени и чем занято, с возможностью снять зависшую сессию.
#
# Показываем только сессии, занятые запросом: спящее соединение — не «текущий запрос»,
# а список из сотни Sleep нечитаем.
#
# Все базы Интеграма лежат в одной схеме MySQL и работают под одним пользователем, поэтому
# SHOW FULL PROCESSLIST отдаёт и чужие сессии — вместе с текстом запросов, где видны чужие
# данные. Владельцу базы оставляем только его собственные: ядро адресует таблицу инстанса
# по имени базы, так что имя стоит в тексте запроса отдельным словом. admin видит всё.

define("PROCESSLIST_SQL_CHARS", 127);  # сколько символов запроса показываем

function Processlist_sees_all()
{
    return isset($GLOBALS["GLOBAL_VARS"]["user"]) && ($GLOBALS["GLOBAL_VARS"]["user"] == "admin");
}

# Сессия работает с таблицей текущей базы? Имя базы ищем как отдельное слово, иначе база
# ups совпала бы с любым upsound.
function Processlist_is_own($info, $db)
{
    if(!strlen($db))
        return FALSE;
    return (bool)preg_match("/(?:^|[^A-Za-z0-9_])".preg_quote($db, "/")."(?:[^A-Za-z0-9_]|\$)/", (string)$info);
}

# Текст запроса одной строкой и не длиннее $chars СИМВОЛОВ (не байт: запросы в utf8mb4,
# обрезка по байтам разрубила бы кириллицу пополам).
function Processlist_sql_text($info, $chars = PROCESSLIST_SQL_CHARS)
{
    $info = trim(preg_replace("/\s+/u", " ", (string)$info));
    return function_exists("mb_substr") ? mb_substr($info, 0, $chars, "UTF-8") : substr($info, 0, $chars);
}

# Отобрать и упорядочить строки SHOW FULL PROCESSLIST: спящие сессии выбрасываем, чужие
# оставляем только админу, долгие поднимаем наверх.
function Processlist_rows($rows, $all, $db)
{
    $list = array();
    foreach($rows as $row)
    {
        $info = isset($row["Info"]) ? trim((string)$row["Info"]) : "";
        if(!strlen($info))          # сессия ничем не занята
            continue;
        if(!$all && !Processlist_is_own($info, $db))
            continue;
        $list[] = array("id"      => isset($row["Id"]) ? (int)$row["Id"] : 0,
                        "user"    => isset($row["User"]) ? (string)$row["User"] : "",
                        "db"      => isset($row["db"]) ? (string)$row["db"] : "",
                        "command" => isset($row["Command"]) ? (string)$row["Command"] : "",
                        "time"    => isset($row["Time"]) ? (int)$row["Time"] : 0,
                        "state"   => isset($row["State"]) ? (string)$row["State"] : "",
                        "info"    => $info);
    }
    usort($list, function($a, $b){ return $b["time"] - $a["time"]; });
    return $list;
}

# Сессии, которые вправе видеть текущий пользователь.
# Список за запрос не меняется, а нужен дважды (счётчик и таблица), поэтому запоминаем.
function Get_processlist($reload = FALSE)
{
    global $connection, $z;
    if(!$reload && isset($GLOBALS["PROCESSLIST"]))
        return $GLOBALS["PROCESSLIST"];
    $rows = array();
    $data_set = @mysqli_query($connection, "SHOW FULL PROCESSLIST");
    if($data_set)
        while($row = mysqli_fetch_assoc($data_set))
            $rows[] = $row;
    $GLOBALS["PROCESSLIST"] = Processlist_rows($rows, Processlist_sees_all(), $z);
    return $GLOBALS["PROCESSLIST"];
}

# Номер сессии, которая обслуживает саму эту страницу: её снимать бессмысленно.
function Processlist_own_id()
{
    global $connection;
    if($connection instanceof mysqli)
        return (int)@mysqli_thread_id($connection);
    return isset($GLOBALS["SQL_THREAD_ID"]) ? (int)$GLOBALS["SQL_THREAD_ID"] : 0;
}

# Снять сессию. Возвращает текст для {WARNING}: ядро подставляет его в страницу как есть,
# поэтому в сообщение попадают только наши слова и число.
function Kill_processlist($pid)
{
    global $connection;
    $pid = (int)$pid;
    if($pid <= 0)
        return t9n("[RU]Неверный номер сессии[EN]Invalid session id");
    if($pid === Processlist_own_id())
        return t9n("[RU]Сессия $pid обслуживает эту страницу[EN]Session $pid serves this very page");
    # Снять можно только то, что видно в списке: иначе владелец базы дотянулся бы до чужой сессии.
    $found = FALSE;
    foreach(Get_processlist() as $row)
        if($row["id"] === $pid)
        {
            $found = TRUE;
            break;
        }
    if(!$found)
        return t9n("[RU]Сессия $pid уже завершилась или принадлежит другой базе"
                  ."[EN]Session $pid has already finished or belongs to another database");
    if(@mysqli_query($connection, "KILL $pid"))
        return t9n("[RU]Сессия $pid снята[EN]Session $pid killed");
    return t9n("[RU]Не удалось снять сессию {$pid}[EN]Couldn't kill session $pid");
}
# </processlist-4590>
# <crontab-dir-admin>
# Задачи cron в рабочем месте dir_admin: что и когда сервер запускает для этой базы.
#
# Задачи всех баз живут в одном crontab пользователя сайта, а в строке запуска бывают токены и
# адреса вебхуков. Владельцу базы показываем только задачи его базы — по имени базы там, куда его
# ставит сам Интеграм: параметр db=<база> (b24ig.php?db=…, CLI --db=…), первый сегмент адреса
# https://сервер/<база>/… и папки базы templates/custom/<база>/, download/<база>/.
# «Отдельным словом», как у сессий MySQL, искать нельзя: база ru совпала бы с каждым адресом
# ideav.ru, база data — с каждым путём /var/www/www-root/data/. Все задачи видит только супер-админ
# сервера — вошедший с паролем ADMINHASH (user_id 0); «admin» по логину — обычный пользователь базы,
# ему видна только его база (#5150).
# Секреты маскируются ДО обрезки строки, значения экранируются от HTML.

define("CRONTAB_TEXT_CHARS", 300);   # сколько символов команды показываем

# Супер-админ сервера: вошёл с паролем ADMINHASH (логин «admin», user_id 0). Тёзка «admin» внутри
# базы — обычный пользователь, не он (#5150).
function Crontab_sees_all()
{
    return isset($GLOBALS["GLOBAL_VARS"]["user_id"]) && (string)$GLOBALS["GLOBAL_VARS"]["user_id"] === "0";
}

# Строки crontab → задачи: расписание, команда и пояснение (комментарий строкой выше).
# Пустые строки, комментарии и переменные окружения (MAILTO=…) задачами не считаются.
function Crontab_parse($lines)
{
    $tasks = array();
    $note = "";
    foreach((array)$lines as $line)
    {
        $line = trim(str_replace("\r", "", (string)$line));
        if($line === "")
        {
            $note = "";
            continue;
        }
        if($line[0] === "#")
        {
            $note = trim(substr($line, 1));
            continue;
        }
        if(preg_match('/^(@(?:reboot|yearly|annually|monthly|weekly|daily|midnight|hourly))\s+(.+)$/', $line, $m))
            $tasks[] = array("schedule" => $m[1], "command" => $m[2], "note" => $note);
        elseif(!preg_match('/^[A-Za-z_][A-Za-z0-9_]*\s*=/', $line)
               && preg_match('/^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/', $line, $m))
            $tasks[] = array("schedule" => preg_replace('/\s+/', ' ', $m[1]), "command" => $m[2], "note" => $note);
        $note = "";   # пояснение относится только к строке сразу под ним
    }
    return $tasks;
}

# Задача относится к базе $db? Имя ищем только там, где его ставит сам Интеграм.
function Crontab_is_own($command, $db)
{
    if(!strlen($db))
        return FALSE;
    $q = preg_quote($db, "~");
    return (bool)preg_match("~(?:^|[\\s?&\"'])-{0,2}db=$q(?=\$|[\\s&\"'])"
                           ."|://[^/\\s\"']+/$q(?=\$|[/?#\\s\"'])"
                           ."|(?:templates/custom|download)/$q(?=\$|[/\\s\"'])~", (string)$command);
}

# Секреты в строке запуска: значения token/secret/password/key/webhook/xsrf, переменные окружения
# *TOKEN*/*SECRET*/*PASSWORD*/*KEY*, заголовок Authorization, пароль в адресе и в curl -u,
# код вебхука Битрикса /rest/<id>/<код>/, cookie idb_<база>.
function Crontab_mask($text)
{
    $rules = array(
        '~((?:^|[\s?&"\'])-{0,2}(?:token|secret|password|passwd|pwd|pass|key|api_key|apikey|webhook|xsrf|_xsrf)=)[^&\s"\']+~i' => '$1***',
        '~(\b[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|PWD|PASS|WEBHOOK|KEY)[A-Z0-9_]*=)[^\s"\']+~' => '$1***',
        '~((?:--password|--pass)\s+)[^\s"\']+~i' => '$1***',
        '~(\s-p)(?!\s)[^\s"\']+~' => '$1***',
        '~("(?:token|secret|password|passwd|pwd|api_key|apikey|key|webhook)"\s*:\s*")[^"]*~i' => '$1***',
        '~((?:X-Authorization|Authorization)\s*:\s*)(?:(?:Bearer|Basic)\s+)?[^\s"\']+~i' => '$1***',
        '~(://[^/\s:@"\']+:)[^@/\s"\']+@~' => '$1***@',
        '~((?:^|\s)(?:-u|--user)\s+[^\s:"\']+:)[^\s"\']+~' => '$1***',
        '~(/rest/\d+/)[A-Za-z0-9]+~' => '$1***',
        '~(\bidb_[A-Za-z0-9_]+=)[^;\s"\']+~' => '$1***',
    );
    $s = (string)$text;
    foreach($rules as $re => $to)
        $s = preg_replace($re, $to, $s);
    return $s;
}

# Одна строка не длиннее $chars СИМВОЛОВ (кириллицу не рубим пополам); секреты скрыты заранее.
function Crontab_text($text, $chars = CRONTAB_TEXT_CHARS)
{
    $s = trim(preg_replace("/\s+/u", " ", Crontab_mask($text)));
    return function_exists("mb_substr") ? mb_substr($s, 0, $chars, "UTF-8") : substr($s, 0, $chars);
}

# Значение для точки вставки — HTML-экранирование. Фигурные скобки отдельно не трогаем: движок сам
# прячет их в значениях (Parse_block: { → &#123; при подстановке), {_global_.xsrf} в команде не подставится.
function Crontab_html($text)
{
    return htmlspecialchars((string)$text, ENT_QUOTES, "UTF-8");
}

# Строки crontab пользователя, под которым работает сайт. Когда задач нет, crontab -l отвечает
# ошибкой — это пустой список, а не сбой; без exec (disable_functions) — тоже пустой список.
function Crontab_read()
{
    $disabled = array_map("trim", explode(",", (string)ini_get("disable_functions")));
    if(!function_exists("exec") || in_array("exec", $disabled))
        return array();
    $out = array();
    $rc = 0;
    @exec("crontab -l 2>/dev/null", $out, $rc);
    return $rc === 0 ? $out : array();
}

# Задачи, которые вправе видеть текущий пользователь: только текущая база; все задачи видит
# супер-админ сервера (#5150). Нужны дважды (счётчик и таблица) — запоминаем. $lines — готовые
# строки crontab (для мерки); без них читается crontab сервера.
function Get_crontab($reload = FALSE, $lines = NULL)
{
    global $z;
    if(!$reload && isset($GLOBALS["CRONTAB"]))
        return $GLOBALS["CRONTAB"];
    $all = Crontab_sees_all();
    $tasks = array();
    foreach(Crontab_parse($lines === NULL ? Crontab_read() : $lines) as $task)
        if($all || Crontab_is_own($task["command"], $z))
            $tasks[] = $task;
    $GLOBALS["CRONTAB"] = $tasks;
    return $tasks;
}
# </crontab-dir-admin>

# Check grant to the repository
function RepoGrant()
{
	global $z;
    if(isset($GLOBALS["GRANTS"][$GLOBALS["BT"]["FILE"]])) # The grant is set explicitly
        return $GLOBALS["GRANTS"][$GLOBALS["BT"]["FILE"]];
	elseif(($z == $GLOBALS["GLOBAL_VARS"]["user"]) || ($GLOBALS["GLOBAL_VARS"]["user"] == "admin"))
        return "WRITE"; # We are the admin
    return "BARRED";
}
# Fetch the object's meta data and Reqs
function GetObjectReqs($typ, $id)
{
	global $z;
	$GLOBALS["REQS"] = Array();
	$sql = "SELECT a.id t, CASE WHEN a.t=1 THEN 1 ELSE refs.id END ref_id, a.val attrs, a.ord
				, CASE WHEN refs.id IS NULL THEN typs.t ELSE refs.t END base_typ
				, CASE WHEN a.t=1 THEN a.val WHEN refs.id IS NULL THEN typs.val ELSE refs.val END val
				, CASE WHEN arrs.id IS NULL THEN NULL ELSE typs.id END arr_id
				, CASE WHEN refs.id IS NULL THEN '' ELSE (SELECT reqbase.id FROM $z refreq, $z reqdef, $z reqbase
				        WHERE refreq.up=refs.id AND reqdef.id=refreq.t AND reqbase.id=reqdef.t  AND reqbase.t!=reqbase.id ORDER BY refreq.ord LIMIT 1) END restr
			FROM $z a LEFT JOIN $z typs ON typs.id=a.t AND a.t!=1
				LEFT JOIN $z refs ON refs.id=typs.t AND refs.t!=refs.id
				LEFT JOIN $z arrs ON refs.id IS NULL AND arrs.up=typs.id AND arrs.ord=1
			WHERE a.up=$typ AND NOT (a.t=a.up AND a.ord=0) ORDER BY a.ord"; // #3596: см. выше — самоссылающаяся подтаблица (up==t, ord>0) это реквизит записи, не self-descriptor; нужна для формы/реквизитов записи
	$data_set = Exec_sql($sql, "Get the Reqs meta");
	while($row = mysqli_fetch_array($data_set)){
		if($row["ref_id"]){
			if(FieldAttrsHasMulti($row["attrs"])){
				$GLOBALS["MULTI"][$row["t"]] = $row["ref_id"];
				# Collect comma-separated ref IDs
				$GLOBALS["REF_typs"][$row["t"]] = $row["ref_id"];
				# $GLOBALS["REF_typs"][$row["t"]] = isset($GLOBALS["REF_typs"][$row["t"]]) ? $GLOBALS["REF_typs"][$row["t"]].",".$row["ref_id"] : $row["ref_id"];
			}
			else
				$GLOBALS["REF_typs"][$row["t"]] = $row["ref_id"];
		}
		elseif($row["arr_id"])
			$GLOBALS["ARR_typs"][$row["t"]] = $row["arr_id"];
		if(($row["base_typ"] === "0") && !isset($_REQUEST["copybtn"]) && !isApi()){	# Tab met and we're not copying the Object
			if(count($GLOBALS["REQS"]) && !(isset($GLOBALS["TABS"])))	# And there were Reqs already - tab them as 'Reqs'
			{
				$GLOBALS["TABS"][0] = t9n("[RU]Реквизиты[EN]Attributes");
				if(!isset($_REQUEST["tab"]) || ($_REQUEST["tab"] == 0))	# This was the Tab we need
				{
					$tab_from = 0;
					$tab_to = $row["ord"];
					$GLOBALS["TABS"][$row["t"]] = $row["val"];
					continue;
				}
			}
			$GLOBALS["TABS"][$row["t"]] = $row["val"];
			if(isset($_REQUEST["tab"]))
			{
				if($_REQUEST["tab"] == $row["t"])
				{
					$GLOBALS["REQS"] = Array();
					$tab_from = $row["ord"];
				}
				elseif(isset($tab_from))
					$tab_to = $row["ord"];
			}
			elseif(isset($tab_from))
				$tab_to = $row["ord"];
			else
				$tab_from = $row["ord"];
			continue;
		}
		if(isset($tab_to) # We don't need the rest of the Reqs, except Buttons; just keep collecting Tabs
				&& ($GLOBALS["REV_BT"][$row["base_typ"]] != "BUTTON"))
			continue;
		$GLOBALS["REQS"][$row["t"]]["base_typ"] = $row["base_typ"] ?? "";
		$GLOBALS["REQS"][$row["t"]]["val"] = isset($row["ref_id"]) ? FetchAlias($row["attrs"], $row["val"]) : $row["val"];
		$GLOBALS["REQS"][$row["t"]]["ref_id"] = $row["ref_id"];
		$GLOBALS["REQS"][$row["t"]]["arr_id"] = $row["arr_id"];
		$GLOBALS["REQS"][$row["t"]]["attrs"] = $row["attrs"];
		$GLOBALS["REQS"][$row["t"]]["ord"] = $row["ord"];
		$GLOBALS["REQS"][$row["t"]]["restrict"] = isset($row["restr"]) ? $row["restr"] : "";
	}
	if(isset($GLOBALS["ARR_typs"]))
		$sql = "SELECT CASE WHEN typs.up=0 THEN 0 ELSE reqs.id END id, CASE WHEN typs.up=0 THEN 0 ELSE reqs.val END val
					, reqs.ord, typs.id t, count(1) arr_num";
	else
		$sql = "SELECT reqs.id, reqs.val, typs.id t, origs.t base_typ, reqs.ord";
	$sql .= ", origs.t bt, typs.val ref_val FROM $z reqs JOIN $z typs ON typs.id=reqs.t LEFT JOIN $z origs ON origs.id=typs.t WHERE reqs.up=$id";
	if(isset($GLOBALS["ARR_typs"]))
		$sql .=	" GROUP BY val, id, t";
	$data_set = Exec_sql("$sql ORDER BY reqs.ord", "GetObjectReqs");
	while($row = mysqli_fetch_array($data_set))
		if(isset($GLOBALS["REF_typs"][$row["val"]])){
    		if(!isset($rows[$row["val"]]["id"])){
    			$rows[$row["val"]]["id"] = $row["id"];
    			$rows[$row["val"]]["val"] = $row["t"];
    			$rows[$row["val"]]["ref_val"] = $row["ref_val"];
    		}
			$rows[$row["val"]]["multiselect"]["id"][] = $row["id"];
			$rows[$row["val"]]["multiselect"]["val"][] = $row["t"];
			$rows[$row["val"]]["multiselect"]["ord"][] = $row["ord"];
			$rows[$row["val"]]["multiselect"]["ref_val"][] = $row["ref_val"];
		}
		else{
			$rows[$row["t"]]["id"] = $row["id"];
			$rows[$row["t"]]["val"] = $row["val"];
			$rows[$row["t"]]["arr_num"] = isset($row["arr_num"]) ? $row["arr_num"] : 0;
		}
	if(isset($rows))
    	$GLOBALS["ObjectReqs"] = $rows;
}
## Act functions
# Calc the Order among the peers
function Calc_Order($up, $t)
{
	global $z;
	OrdLock($up);	# #5262: до вставки с этим ord другой запрос под тем же родителем ждёт
	$data_set = Exec_sql("SELECT COALESCE(MAX(ord)+1, 1) FROM $z WHERE t=$t AND up=$up", "Get the Ord for new Array Object");
	if($row = mysqli_fetch_array($data_set))
		return $row[0];
	die(t9n("[RU]Не удается вычислить порядок[EN]Cannot Calc the Order"));
}
# Fetch and populate the Object requisites recursively
function Populate_Reqs($i, $new_id)
{
	global $z;
	$chil = exec_sql("SELECT $z.*, base.t base, (SELECT 1 FROM $z ch WHERE up=$z.id LIMIT 1) ch
						FROM $z LEFT JOIN $z typ ON typ.id=$z.t LEFT JOIN $z base ON base.id=typ.t WHERE $z.up=$i"
					, "Get children");
#print_r($GLOBALS);die($block."!");
	while($ch = mysqli_fetch_array($chil)) # Duplicate the Reqs
		if(!isset($_REQUEST["t".$ch["t"]]))	# We might got changes on the form
		{
			if($GLOBALS["REV_BT"][$ch["base"]] == "FILE")	# Copy the file
			{
				$id = Insert($new_id, $ch["ord"], $ch["t"], $ch["val"], "Copy file");

				$orig_path = GetSubdir($ch["id"])."/".GetFilename($ch["id"]).".".substr(strrchr($ch["val"],'.'),1);
				$new_dir = GetSubdir($id);
				@mkdir($new_dir);

				if(is_file($orig_path))
					if(copy($orig_path, $new_dir."/".GetFilename($id).".".substr(strrchr($ch["val"],'.'),1)))
						continue;
				$GLOBALS["warning"] .= t9n("[RU]Не удалось скопировать файл $orig_path в $new_dir"
				                        ."[EN]Couldn't copy file $orig_path to $new_dir")."<br>";
			}
			elseif($ch["ch"] == 1)
			{
				$id = Insert($new_id, $ch["ord"], $ch["t"], $ch["val"], "Copy child");
				Populate_Reqs($ch["id"], $id); # Populate children of this req
			}
			else
			    Insert_batch($new_id, $ch["ord"], $ch["t"], $ch["val"], "Copy req to batch");
#				Insert($new_id, $ch["ord"], $ch["t"], $ch["val"], "Copy req");
		}
}
# Retrieve all current requisites to tell the updated ones
function Get_Current_Values($id, $typ)
{
	GetObjectReqs($typ, $id);
	$rows = isset($GLOBALS["ObjectReqs"]) ? $GLOBALS["ObjectReqs"] : array();
#print_r($GLOBALS);print_r($rows);die();
	foreach($GLOBALS["REQS"] as $key => $value)
	{
		if(!is_array($value))
			continue;
		if(FieldAttrsHasRequired($GLOBALS["REQS"][$key]["attrs"]))
			$GLOBALS["NOT_NULL"][$key] = "";
		# Remember the base Type
		$GLOBALS["REV_BT"][$key] = $GLOBALS["REV_BT"][$GLOBALS["REQS"][$key]["base_typ"]];
		if(isset($rows[$key]))
		{
			$GLOBALS["REQS"][$key] = $rows[$key]["val"];
			$GLOBALS["REQ_TYPS"][$key] = $rows[$key]["id"];
		}
		elseif(isset($GLOBALS["REF_typs"][$key]))
		{
			$GLOBALS["REQS"][$key] = isset($rows[$GLOBALS["REF_typs"][$key]]["val"]) ? $rows[$GLOBALS["REF_typs"][$key]]["val"] : NULL;
			$GLOBALS["REQ_TYPS"][$key] = isset($rows[$GLOBALS["REF_typs"][$key]]["id"]) ? $rows[$GLOBALS["REF_typs"][$key]]["id"] : NULL;
			$GLOBALS["REV_BT"][$key] = "REFERENCE";
		}
		elseif(isset($GLOBALS["ARR_typs"][$key]))
			$GLOBALS["REQS"][$key] = isset($rows[$GLOBALS["ARR_typs"][$key]]["arr_num"]) ? $rows[$GLOBALS["ARR_typs"][$key]]["arr_num"] : NULL;
		elseif($key != $typ)
			$GLOBALS["REQS"][$key] = $GLOBALS["REQ_TYPS"][$key] = "";
		# Remember Booleans separately
		if($GLOBALS["REV_BT"][$key] == "BOOLEAN")
			if($GLOBALS["REQS"][$key] == 1)
				$GLOBALS["BOOLEANS"][$key] = 1;
	}
}
# Mention the Type in case it's not a requisite's order
function Get_Ord($parent, $typ=0)
{
	global $z;
	OrdLock($parent);	# #5262
	$result = Exec_sql("SELECT max(ord) ord FROM $z WHERE up=$parent". ($typ==0 ? "" : " AND t=$typ"), "Get Ord");
	$row = mysqli_fetch_array($result);
	return $row["ord"] + 1;
}
function GetRefOrd($parent, $typ)
{
	global $z;
	OrdLock($parent);	# #5262
	$result = Exec_sql("SELECT max(ord) ord FROM $z WHERE up=$parent AND val='$typ'", "Get Ref Ord");
	$row = mysqli_fetch_array($result);
	return $row["ord"] + 1;
}
# Add user name and some salt to the password value
function Salt($u, $val){
	global $z;
	# $u = strtoupper($u);
	return SALT."$z$val";
}
# Inserts new values in a batch.
#
# issue #4140: the batch is a four-level array keyed by the record, the kind of the row, the column
# and the slot inside the column:
#
#     $GLOBALS["SQLbatch"][$up][$multi][column][slot] = array($ord, $t, $val)
#
# $multi tells which slot of the tuple holds the column id, and how many rows the column may hold:
#     BATCH_SCALAR (0) — an ordinary attribute: the column is $t, one row per column
#     BATCH_REF    (1) — a single-select reference: the column is $val, one row per column
#     BATCH_MULTI  (2) — a multi-select reference: the column is $val, one row per referenced object
#     BATCH_ASIS  (-1) — the kind is unknown to the caller: keep every distinct tuple (closes #2785)
#
# A pending row of a single-value column is therefore overwritten by the next one instead of being
# appended next to it, so a record met twice in one import file ends up with one value, not two —
# the same "the last value wins" rule the flushed path already applies via UpdateTyp / Update_Val.
function Insert_batch($up, $ord, $t, $val, $message, $multi=BATCH_ASIS){
	if($up === ""){ // Close the batch
		if(isset($GLOBALS["SQLbatch"]))
			Flush_batch($message);
		return;
	}
	if(!isset($GLOBALS["SQLbatchLen"]))
		$GLOBALS["SQLbatchLen"] = 0;
	if(isset($GLOBALS["IMPORT_WRITES"]))	# issue #5673: импорт DATA считает записи строки
		$GLOBALS["IMPORT_WRITES"]++;
	switch($multi){
		case BATCH_SCALAR: $col = $t;   $slot = 0;  break;
		case BATCH_REF:    $col = $val; $slot = 0;  break;
		case BATCH_MULTI:  $col = $val; $slot = $t; break;
		default:           $col = $ord."\0".$t."\0".$val; $slot = 0;
	}
	if(isset($GLOBALS["SQLbatch"][$up][$multi][$col][$slot])){
		if($multi === BATCH_ASIS) // The very same tuple is already queued
			return;
		$GLOBALS["SQLbatchLen"] -= Batch_row_len($up, $GLOBALS["SQLbatch"][$up][$multi][$col][$slot]);
	}
	$GLOBALS["SQLbatch"][$up][$multi][$col][$slot] = array($ord, $t, $val);
	$GLOBALS["SQLbatchLen"] += Batch_row_len($up, array($ord, $t, $val));
	// Callers with no record boundary of their own cannot postpone the flush, so cap them here.
	// The plain import instead flushes between records - see Maybe_flush_batch().
	if(($multi === BATCH_ASIS) && ($GLOBALS["SQLbatchLen"] > BATCH_LIMIT))
		Flush_batch($message);
}
# The length this row takes in the INSERT, the separating comma included
function Batch_row_len($up, $row){
	return strlen(Batch_row_sql($up, $row)) + 1;
}
function Batch_row_sql($up, $row){
	return "($up,".$row[0].",".$row[1].",'".addslashes($row[2])."')";
}
# Drops the rows of a column still pending in the batch, if any
function Drop_batch_column($up, $multi, $col){
	if(!isset($GLOBALS["SQLbatch"][$up][$multi][$col]))
		return;
	foreach($GLOBALS["SQLbatch"][$up][$multi][$col] as $row)
		$GLOBALS["SQLbatchLen"] -= Batch_row_len($up, $row);
	unset($GLOBALS["SQLbatch"][$up][$multi][$col]);
}
# Flushes the batch between records, keeping the requisites of a record either wholly pending
# or wholly stored: a flush in the middle of one would hide a part of its unique key
function Maybe_flush_batch($message){
	if(isset($GLOBALS["SQLbatch"]) && ($GLOBALS["SQLbatchLen"] > BATCH_LIMIT))
		Flush_batch($message);
}
# Glues the batch into a single INSERT and runs it
function Flush_batch($message){
	global $z;
	if(!empty($GLOBALS["IMPORT_DRY"])){	# issue #5673: в пробном прогоне батч не пишется, а индекс ключей файла остаётся
		unset($GLOBALS["SQLbatch"]);
		$GLOBALS["SQLbatchLen"] = 0;
		return;
	}
	$values = "";
	foreach($GLOBALS["SQLbatch"] as $up => $byMulti)
		foreach($byMulti as $byCol)
			foreach($byCol as $bySlot)
				foreach($bySlot as $row)
					$values .= ($values === "" ? "" : ",").Batch_row_sql($up, $row);
	unset($GLOBALS["SQLbatch"]);
	unset($GLOBALS["SQLbatchKeys"]);
	$GLOBALS["SQLbatchLen"] = 0;
	if($values !== "")
    	exec_sql("INSERT INTO $z (up, ord, t, val) VALUES ".$values, "Close batch: $message");
}
# Inserts a new value and returns the ID it got
# issue #5673: пробный прогон импорта. Флаг ставит только ветка импорта DATA (dryRun), и запрос
# заканчивается ответом со счётчиками. Пока флаг стоит, функции записи ничего не пишут: Insert
# отдаёт отрицательный id-заглушку, остальные выходят сразу. IMPORT_WRITES считает записи, которые
# были бы сделаны: по нему строка файла относится к «обновлено» или «без изменений». Проверка флага
# стоит в каждой функции записи — так они не зависят от других функций ядра.
function Insert($up, $ord, $t, $val, $message)
{
	global $connection, $z;
	if(isset($GLOBALS["IMPORT_WRITES"]))	# issue #5673: импорт DATA считает записи строки
		$GLOBALS["IMPORT_WRITES"]++;
	if(!empty($GLOBALS["IMPORT_DRY"])){	# issue #5673: пробный прогон импорта — id-заглушка
		$GLOBALS["IMPORT_DRY_ID"] = isset($GLOBALS["IMPORT_DRY_ID"]) ? $GLOBALS["IMPORT_DRY_ID"] - 1 : -1;
		return $GLOBALS["IMPORT_DRY_ID"];
	}
	exec_sql("INSERT INTO $z (up, ord, t, val) VALUES ($up, $ord, $t, '".addcslashes($val, "\\\'")."')", "Insert: $message");
	return $GLOBALS["insert_id"];  # снят в Exec_sql до SELECT журнала
}
# Update the type
function UpdateTyp($id, $t)
{
	global $z;
	if(isset($GLOBALS["IMPORT_WRITES"]))	# issue #5673: импорт DATA считает записи строки
		$GLOBALS["IMPORT_WRITES"]++;
	if(!empty($GLOBALS["IMPORT_DRY"]))	# issue #5673: пробный прогон импорта — не писать
		return;
	Exec_sql("UPDATE $z SET t=$t WHERE id=$id", "Update Typ");
}
# Update the value
function Update_Val($id, $val){
	global $z;
	if(isset($GLOBALS["IMPORT_WRITES"]))	# issue #5673: импорт DATA считает записи строки
		$GLOBALS["IMPORT_WRITES"]++;
	if(!empty($GLOBALS["IMPORT_DRY"]))	# issue #5673: пробный прогон импорта — не писать
		return;
	Exec_sql("UPDATE $z SET val='".addslashes($val)."' WHERE id=$id", "Update Val");
}

function die_info($msg)
{
	if(isset($GLOBALS["TRACE"]))
		echo $GLOBALS["TRACE"];
	if(($GLOBALS["GLOBAL_VARS"]["z"] == $GLOBALS["GLOBAL_VARS"]["user"]) || ($GLOBALS["GLOBAL_VARS"]["user"] == "admin"))
		die("$msg<br /><font color=\"lightgray\"><a href=\"/".$GLOBALS["GLOBAL_VARS"]["z"]."/dir_admin\">Файлы</a></font>");
	die($msg);
}
# Hierarchic tree of blocks (in the $blocks array)
# $cur_block - the parent of the tree (in case of building a sub-tree)
function Make_tree($text, $cur_block)
{
	global $blocks;
# Remove BOM, if exists
	if(substr($text, 0, 3) == pack('CCC', 0xef, 0xbb, 0xbf))
        $text = substr($text, 3);
# This makes the delimiters look like: <!-- BEGIN: block_name -->
	$begin = "begin:";		# Block begin mark
	$end = "end:";			# Block end mark
	$file = "file:";			# Block end mark
	$begin_delimiter = "<!-- ";	# Block Mark begin delimiter
	$end_delimiter = " -->";		# Block Mark end delimiter

	$exp = explode($begin_delimiter, $text);
	$patt = "/($begin|$end|$file)[[:blank:]]*(&?[A-ZА-Я0-9_ ]+)[[:blank:]]*$end_delimiter(.*)/uims";
	$blocks[$cur_block]["CONTENT"] = "";

	foreach ($exp as $key => $a)
		if(preg_match($patt, $a, $res))
		{
			$res[1] = strtolower($res[1]); # $res[1] = BEGIN or END
			$res[2] = strtolower($res[2]); # $res[2] = Block name
							# $res[3] = Block content
			if(strcasecmp($res[1], $begin) == 0)
			{
				$blocks[$cur_block.".".$res[2]]["PARENT"] = $cur_block;
				$cur_block = $cur_block.".".$res[2];
				$blocks[$cur_block]["CONTENT"] = $res[3];
			}
			elseif(strcasecmp($res[1], $end) == 0)
			{
				if($blocks[$cur_block]["PARENT"].".".$res[2] != $cur_block) 
					die_info("Invalid blocks nesting (".$blocks[$cur_block]["PARENT"].".".$res[2]." - $cur_block)!");
# If there's a Sub-Block - mark it as an insertion point (with "_block_." prefix)
				$insertion_point = "{_block_.$cur_block}";
				$cur_block = $blocks[$cur_block]["PARENT"];
				$blocks[$cur_block]["CONTENT"] .= $insertion_point.$res[3];
			}
			elseif(strcasecmp($res[1], $file) == 0)
			{
# The template may be chosen by the request (?name=file), but only a plain file name is accepted
				$req_file = isset($_GET[$res[2]]) && is_string($_GET[$res[2]]) && preg_match("/^[A-Za-z0-9_\-]+$/", $_GET[$res[2]])
				            ? $_GET[$res[2]] : $res[2];
				$name = ($res[2] == "a") ? $GLOBALS["GLOBAL_VARS"]["action"] : $req_file;
# A template never includes itself: main.html and any file being parsed up the chain fall back
# to info.html, and info.html already in the chain inserts nothing (GET /<db>/main recursed)
				$chain = isset($GLOBALS["TPL_FILE_CHAIN"]) ? $GLOBALS["TPL_FILE_CHAIN"] : array();
				$text = (strcasecmp($name, "main") && !in_array(strtolower($name), $chain, TRUE))
				        ? Get_file($name.".html", FALSE) : "";
				if(strlen($text) == 0)
				{
					$name = "info";
					$text = in_array("info", $chain, TRUE) ? "" : Get_file("info.html");   # Default content is in info.html
				}
				$file_block = "$cur_block." . (isset($_REQUEST[$res[2]]) && is_string($_REQUEST[$res[2]]) && preg_match("/^&?[A-Za-z0-9_\-]+$/", $_REQUEST[$res[2]])
				                               ? $_REQUEST[$res[2]] : $res[2]);
				$insertion_point = "{_block_.$file_block}";
				$blocks[$file_block]["PARENT"] = $cur_block;
				$GLOBALS["TPL_FILE_CHAIN"][] = strtolower($name);
				Make_tree($text, $file_block);
				array_pop($GLOBALS["TPL_FILE_CHAIN"]);
				$blocks[$cur_block]["CONTENT"] .= $insertion_point.$res[3];
#				die($_REQUEST[$res[2]].".html".$text.$cur_block);
			}
		}
		elseif($a)	# Not a block delimiter - leave as is
		{
			if($key != 0)
				$blocks[$cur_block]["CONTENT"] .= $begin_delimiter.$a;	# Restore the starting $begin_delimiter
			else
				$blocks[$cur_block]["CONTENT"] = $a;
		}
}

# Fills the insertion points in Blocks and compiles all that stuff using recursive calls
function Parse_block($block)
{
	global $blocks;
	$i = count($blocks[$block], 1);
	Get_block_data($block);
# If there are insertion points, but we haven't got any data, - return
#	if(preg_match("/\{([A-Za-z0-9\_\*\(\)\'\,\+\-\/]+?)}/", $blocks[$block]["CONTENT"]) && ($i == count($blocks[$block], 1)))
	if(preg_match("/\{([A-ZА-Я0-9_ \-]+?[^ ;\r\n])}/ui", $blocks[$block]["CONTENT"]) && ($i == count($blocks[$block], 1)))
		return "";
# Get insertion points. Attention: Sub-block pattern has a dot (.) in it!
#	preg_match_all("/\{([A-Za-z0-9\.&_\*\(\)\'\,\+\-\/]+?)}/", $blocks[$block]["CONTENT"], $temp);
	preg_match_all("/\{([A-ZА-Я0-9\.&_ \-]+?)}/ui", $blocks[$block]["CONTENT"], $temp);
	$points = $sub = array();
	foreach(array_unique($temp[1]) as $key => $value)	# remove duplicated insertion points, if any
		if(substr($value, 0, 7) != "_block_")	# Toss Sub-Blocks to the end to not str_ireplace them in the parent body
			$points[] = $value;
		else
			$sub[] = $value;
	$points = array_merge($points, $sub);
	$content = "";
	unset($end);
	while(!isset($end))
	{
		$end = 1;
		$cur_content = $blocks[$block]["CONTENT"];
# Get current Items from dataset for this block
		foreach($blocks[$block] as $key => $value)
			if(($key != "CUR_VARS") && is_array($value))
				$blocks[$block]["CUR_VARS"][$key] = array_shift($blocks[$block][$key]);
# Fill insertion points, calling Sub-Blocks parser, if any
		foreach($points as $key => $point)
		{
			unset($item);
			$point = strtolower($point);
			$sub = explode(".", $point);
			if($sub[0] == "_block_")	# If it's a Sub-Block (marked by prefix "_block_.")
			{
				trace("Got sub-block: $point");
				unset($sub[0]);
				$sub_block = implode(".", $sub);
				trace("Parse sub-block: $sub_block");
				$item = Parse_block($sub_block);	# parse Sub-Block
				$cur_content = str_ireplace("{".$point."}", $item, $cur_content);	# Insert Sub-Block
			}
			else
			{
				if(isset($blocks[$block]["CUR_VARS"][$point]))
					$item = $blocks[$block]["CUR_VARS"][$point];
				elseif($sub[0] == "_parent_")	# It's a Parent's Variable (marked by prefix "_parent_.")
				{
					$parent = $blocks[$block]["PARENT"];
					while(!isset($item))	# Seek the parent's var up to the main block
						if(isset($blocks[$parent]["CUR_VARS"][$sub[1]]))
							$item = $blocks[$parent]["CUR_VARS"][$sub[1]];	# Got it
						elseif(isset($blocks[$parent]["PARENT"]))
							$parent = $blocks[$parent]["PARENT"];	# Go upper
						else
							break;
				}
				elseif($sub[0] == "_global_")	# It's a Global Variable (marked by prefix "_global_.")
					$item = isset($GLOBALS["GLOBAL_VARS"][$sub[1]]) ? $GLOBALS["GLOBAL_VARS"][$sub[1]] : (BuiltIn("[".strtoupper($sub[1])."]")==="[".strtoupper($sub[1])."]" ? "" : htmlspecialchars(BuiltIn("[".strtoupper($sub[1])."]"), ENT_QUOTES | ENT_SUBSTITUTE)); # Built-ins carry request headers
				elseif($sub[0] == "_request_")	# It's a _REQUEST var (marked by prefix "_request_.")
				{
					foreach($_GET as $k => $v)
						if(strtolower($k) == $sub[1])
						{
							$item = $v;
							break;
						}
					foreach($_POST as $k => $v)
						if(strtolower($k) == $sub[1])
						{
							$item = $v;
							break;
						}
# Request values land in attributes and in scripts after "//": escape the markup, drop line breaks
					if(isset($item) && !is_string($item))
						unset($item);
					elseif(isset($item) && !isApi())
						$item = htmlspecialchars(str_replace(array("\r", "\n"), " ", $item), ENT_QUOTES | ENT_SUBSTITUTE);
				}
				if(isset($item))	# Insert item, masking "{"
					$cur_content = str_ireplace("{".$point."}", str_replace("{", "&#123;", $item), $cur_content);
				else
					break;	# Break the parsing upon first missing value (to not process the sub-blocks)
				if(isApi() && ($sub[0] != "_global_"))
					$GLOBALS["GLOBAL_VARS"]["api"][$block][$point][] = str_replace("{", "&#123;", $item);
				if(isset($blocks[$block][$point]))
				    if(count($blocks[$block][$point]))	# Check, is there any more data
                        unset($end);
			}
		}
# Accept only fully filled portions of Block content
#		if(!preg_match("/\{([A-Za-z0-9\.&_\*\(\)\'\,\+\-\/]+?)}/", $cur_content) || isset($_REQUEST["debug"]))
		if(!preg_match("/\{([A-ZА-Я0-9\.&_ \-]+?[^ ;\r\n])}/ui", $cur_content) || isset($_REQUEST["debug"]))
			$content .= $cur_content;
	}
	if(($block == "&main") || ($block == ""))  # Replace "{" only returning the complete result (not a sub-block)
		return str_replace("&#123;", "{", $content);
	else
		return $content;
}
function localize($text){
    global $locale;
    return preg_replace("(<t9n>.*\[$locale](.*?)(\[.*)*<\/t9n>)", "$2", $text);
}
# Human-friendly file size
function NormalSize($size)
{
   if($size < 1024)
       return $size." B";
   elseif($size < 1048576)
       return round($size/1024, 2)." KB";
   elseif($size < 1073741824)
       return round($size/1048576, 2)." MB";
   elseif($size < 1099511627776)
       return round($size/1073741824, 2)." GB";
   else
       return round($size/1099511627776, 2)." TB";
}
// Env-обёртка над getenv(): false и пустая строка означают «не задано» — берём default.
// smtp_helo_name()/smtpmail() зовут её с фикса #4639 (#4640), но сама определена не была —
// на проде фатал «Call to undefined function integram_env()» при отправке кода на почту.
// Issue #4862. Определение обязано идти до первого вызова.
function integram_env($name, $default = ''){
	$v = getenv($name);
	return ($v === false || $v === '') ? $default : $v;
}
// RFC 2047 encoded-word для заголовков с не-ASCII. Закрывается "?=", а не "=?=":
// лишний "=" ломал base64-паддинг во всех заголовках писем (Subject, To, From).
// Кавычки вокруг encoded-word тоже недопустимы — RFC 2047 §5. Issue #4639.
function mime_word($text){
	global $mail_config;
	return '=?'.$mail_config['smtp_charset'].'?B?'.base64_encode($text).'?=';
}
// Имя нашего узла для HELO/EHLO и правой части Message-ID. Берём домен адреса
// отправителя (care@integram.io -> integram.io): он совпадает с доменом SPF/DKIM,
// и по нему получатель сверяет отправителя. smtp_host не годится — в нём лежит
// транспорт для fsockopen ("ssl://smtp.yandex.ru"), а схема в HELO недопустима.
// Issue #4639.
function smtp_helo_name(){
	global $mail_config;
	$helo = trim(integram_env('INTEGRAM_SMTP_HELO', ''));
	if ($helo) return $helo;
	if (strpos($mail_config['smtp_username'], '@') !== false){
		$domain = trim(substr(strrchr($mail_config['smtp_username'], '@'), 1));
		if ($domain) return $domain;
	}
	$host = preg_replace('#^[a-z0-9+.-]+://#i', '', $mail_config['smtp_host']);
	return $host ? $host : 'localhost';
}
function smtpmail($to, $mail_to, $subject, $message, $headers='') {
	global $mail_config;
	$helo = smtp_helo_name();
	// Date с числовой зоной и Message-ID обязательны по RFC 5322: без них письмо
	// штрафуют все крупные фильтры (было "... UT" и Message-ID вовсе не было).
	$SEND =	"Date: ".date("r")."\r\n";
	$SEND .= "Message-ID: <".str_replace('.', '', uniqid('', true))."@".$helo.">\r\n";
	$SEND .= "Subject: ".mime_word($subject)."\r\n";
	if ($headers)
	{
			$SEND .= $headers."\r\n\r\n";
			$SEND .=  $message."\r\n"; // тело кодирует вызывающий — он же задал Content-Transfer-Encoding
	}
	else
	{
			// Reply-To должен быть адресом, а не голым именем: "IdeaV" — битый заголовок.
			$SEND .= "Reply-To: ".mime_word($mail_config['smtp_from'])." <".integram_env('INTEGRAM_SMTP_REPLYTO', $mail_config['smtp_username']).">\r\n";
			$SEND .= "To: ".mime_word($to)." <$mail_to>\r\n";
			$SEND .= "MIME-Version: 1.0\r\n";
			$SEND .= "Content-Type: text/plain; charset=\"".$mail_config['smtp_charset']."\"\r\n";
			// base64 вместо 8bit: снимает и строки длиннее 998 октетов (в письмах о готовности
			// приложения абзацы длинные), и точку в начале строки, обрывающую DATA.
			$SEND .= "Content-Transfer-Encoding: base64\r\n";
			$SEND .= "From: ".mime_word($mail_config['smtp_from'])." <".$mail_config['smtp_username'].">\r\n";
			$SEND .= "X-Priority: 3\r\n\r\n";
			$SEND .= chunk_split(base64_encode($message), 76, "\r\n");
	}

    $file = fopen("logs/sendmail.txt", "a+");
    fwrite($file, "\n---SEND---\n".$SEND."\n---------\n");
    fclose($file);

	 if( !$socket = fsockopen($mail_config['smtp_host'], $mail_config['smtp_port'], $errno, $errstr, 30) ) {
		if ($mail_config['smtp_debug']) echo $errno."<br>".$errstr;
		echo "fsockopen failed";
		return false;
	 }
 
	if (!server_parse($socket, "220", __LINE__)) return false;
 
	fputs($socket, "EHLO " . $helo . "\r\n");
	if (!server_parse($socket, "250", __LINE__)) {
		fputs($socket, "HELO " . $helo . "\r\n"); // сервер без ESMTP
		if (!server_parse($socket, "250", __LINE__)) {
			if ($mail_config['smtp_debug']) echo '<p>Не могу отправить HELO!</p>';
			fclose($socket);
			return false;
		}
	}
	fputs($socket, "AUTH LOGIN\r\n");
	if (!server_parse($socket, "334", __LINE__)) {
		if ($mail_config['smtp_debug']) echo '<p>Не могу найти ответ на запрос авторизаци.</p>';
		fclose($socket);
		return false;
	}
	fputs($socket, base64_encode($mail_config['smtp_username']) . "\r\n");
	if (!server_parse($socket, "334", __LINE__)) {
		if ($mail_config['smtp_debug']) echo '<p>Логин авторизации не был принят сервером!</p>';
		fclose($socket);
		return false;
	}
	fputs($socket, base64_encode($mail_config['smtp_password']) . "\r\n");
	if (!server_parse($socket, "235", __LINE__)) {
		if ($mail_config['smtp_debug']) echo '<p>Пароль длиной '.strlen($mail_config['smtp_password']).' не был принят сервером как верный! Ошибка авторизации!</p>';
		fclose($socket);
		return false;
	}
	fputs($socket, "MAIL FROM: <".$mail_config['smtp_username'].">\r\n");
	if (!server_parse($socket, "250", __LINE__)) {
		if ($mail_config['smtp_debug']) echo '<p>Не могу отправить команду MAIL FROM: </p>';
		fclose($socket);
		return false;
	}
	fputs($socket, "RCPT TO: <" . $mail_to . ">\r\n");
 
	if (!server_parse($socket, "250", __LINE__)) {
		if ($mail_config['smtp_debug']) echo '<p>Не могу отправить команду RCPT TO: </p>';
		fclose($socket);
		return false;
	}
	fputs($socket, "DATA\r\n");
 
	if (!server_parse($socket, "354", __LINE__)) {
		if ($mail_config['smtp_debug']) echo '<p>Не могу отправить команду DATA</p>';
		fclose($socket);
		return false;
	}
	fputs($socket, $SEND."\r\n.\r\n");
 
	if (!server_parse($socket, "250", __LINE__)) {
		if ($mail_config['smtp_debug']) echo '<p>Не смог отправить тело письма. Письмо не было отправленно!</p>';
		fclose($socket);
		return false;
	}
	fputs($socket, "QUIT\r\n");
	fclose($socket);
	return TRUE;
}
 
function server_parse($socket, $response, $line = __LINE__) {
	global $mail_config;
	while (@substr($server_response, 3, 1) != ' ') {
		if (!($server_response = fgets($socket, 256))) {
			if ($mail_config['smtp_debug']) echo "<p>Проблемы с отправкой почты!</p>$response<br>$line<br>";
 			return false;
 		}
	}
	if (!(substr($server_response, 0, 3) == $response)) {
		if ($mail_config['smtp_debug']) echo "<p>Проблемы с отправкой почты!</p>$response<br>$line<br>";
		return false;
	}
	return true;
}
function mysendmail($to,$subj,$msg){
    global $mail_config;
    wlog("===== ".date("d.m.y H:m:s ")."\nTo $to\nSubj: $subj\nMsg: $msg", "log");
    $res = "id:".smtpmail($to, $to, $subj, $msg);
    wlog("\nResult: ".($res ? " Ok" : " Failed")."\n=====\n", "log");
    return $res;
}
function getUserForReset($z, $u, $msg="getUserForReset"){
	return Exec_sql("SELECT u.id, email.val, pwd.id pwd, phone.val phone, pwd.val old, u.val u
						FROM $z u LEFT JOIN $z email ON email.up=u.id AND email.t=".EMAIL
						." LEFT JOIN $z pwd ON pwd.up=u.id AND pwd.t=".PASSWORD
						." LEFT JOIN $z phone ON phone.up=u.id AND phone.t=".PHONE
						." WHERE (u.val='$u' OR email.val='$u') AND u.t=".USER
					, $msg);
}
function pwd_reset($u){
	global $z;
	$data_set = getUserForReset($z, $u, "Get user's reqs");
	if(!($row = mysqli_fetch_array($data_set)) && ($z !== "my")){
    	$data_set = getUserForReset("my", $u, "Get user's reqs from my");
    	if($row = mysqli_fetch_array($data_set))
			if(($z === $u) || ($u === $data_set["val"])){ # No admin found in the DB, restore it
				$id = Insert(1, 0, USER, $u, "Insert new user");
				Insert($id, 1, 156, date("Ymd"), "Insert date");
				Insert($id, 1, EMAIL, $data_set["val"], "Insert DB email");
				Insert($id, 1, ADMINROLE, "115", "Insert Admin role link");
				$data_set = getUserForReset($z, $u, "Get user's reqs"); # The admin has been restored - reset the password
			}
			else
				login($z, $u, "WRONG_DB", t9n("[RU]Учетная запись есть в Личном кабинете, но не найдена в этой базе. Рекомендую создать пользователя заново.[EN]The account exists in your Personal Account, but it's not found in this database. I recommend creating a new user."));
	}
	if($row){
	    $u = $row["u"];
		$pwd = substr(hash("sha512", mt_rand()), 0, 6);	# Create the password
		$sha = Pwd_hash($pwd);	# Make the password hash
		if(preg_match(MAIL_MASK, $row["val"])){
			if($row["pwd"])  # There is a password already
			{
				mysendmail($row["val"], t9n("[RU]Сброс пароля [EN]Password reset for ").$z
					, t9n("[RU]Ваш новый пароль [EN]Your new password ")."$pwd\r\n"
					    .t9n("[RU]Для подтверждения его перейдите по ссылке:[EN]Confirm it here before use")
					    .": https://".$_SERVER["SERVER_NAME"]."/$z/confirm?u=".urlencode($u)."&p=".urlencode($sha)."&o=".Pwd_reset_sig($u, $sha, (string)$row["old"])
                		."\r\n\r\n".t9n("[RU]С уважением,\r\nКоманда Интеграм[EN]Best regards,\r\nIdeaV team")
                		."\r\n\r\n".t9n("[RU]Если вы не хотите получать от нас писем, связанных с регистрацией $z, вы можете отписаться от оповещений:"
                                        ."\r\nhttps://".$_SERVER["SERVER_NAME"]."/my/register?optout=$z"
                	                ."[EN]In case you do not want to receive messages regarding your registration and the $z database, unsubscribe here:"
                                        ."\r\nhttps://".$_SERVER["SERVER_NAME"]."/my/register?optout=$z")
				    );
				login($z, $u, "MAIL", t9n("[RU]Пароль отправлен по почте, подтвердите его смену по ссылке из письма[EN]The password is sent by email, please confirm it by the provided link"));
			}
			else	# No password yet, thus no confirmation required
			{
				mysendmail($row["val"], t9n("[RU]Ваш новый пароль[EN]Your new password")
					, t9n("[RU]Ваш новый пароль [EN]Your new password ")."$pwd\r\nhttps://".$_SERVER["SERVER_NAME"]."/$z/?login=".urlencode($u));
				Insert($row["id"], 1, PASSWORD, $sha, "Create the password record");
				login($z, $u, "NEW_PWD", t9n("[RU]Пароль отправлен по почте[EN]The password is sent by email"));
			}
		}
		elseif(strlen($row["phone"])){
			$phone = preg_replace('![^0-9]+!', '', $row["phone"]);
			if(strlen($phone) == 11)
				if((substr($phone, 0, 2) == '89') || (substr($phone, 0, 2) == '79'))
				{
					if($row["pwd"])  # There is a password already
						Update_Val($row["pwd"], $sha);
					else
						Insert($row["id"], 1, PASSWORD, $sha, "Create the password record");
#							$rep = file_get_contents(SMS_OP."&sadr=".SMS_SADR."&dadr=$phone&text=Пароль:%20$pwd");
					$GLOBALS["GLOBAL_VARS"]["code"] = file_get_contents(SMS_OP."&sadr=".SMS_SADR."&dadr=$phone&text="
					       .t9n("[RU]Пароль[EN]Password").":%20$pwd"
					       .t9n("[RU]%20Рекомендуем%20сменить%20пароль%20после%20авторизации[EN]%20We%20recommend%20to%20change%20it%20upon%20first%20login"));
#							$rep = file_get_contents(SMS_OP."&sadr=".SMS_SADR."&dadr=$phone&text=$pwd");
					$GLOBALS["GLOBAL_VARS"]["sms"] = substr($phone, 7);
                	login($z, $u, "SMS", t9n("[RU]Пароль отправлен в SMS[EN]The password is sent via SMS"));
				}
		}
		Auth_cookie($z, "", 0);  # Remove the password and secret cookies
		setcookie("secret", "", time() - 3600, "/");
	}
	login($z, $u,"WRONG_CONT", t9n("[RU]Неверное имя, email или телефон в ЛК[EN]The user name, email or phone invalid set in your Space"));
}
# <restore-5166>
# Бэкап базы (.dmp) и восстановление из него. Формат строки дампа: разница id в base36 (пусто = +1),
# up и t в base36 (пусто = как в прошлой строке), ord (пусто = 1), значение; "/" в начале строки —
# следующий id с тем же up. Переводы строк в значении закодированы &ritrn; / &ritrr;.
#
# Восстановить (залить дамп ВМЕСТО текущих данных) может владелец базы — пользователь с именем базы —
# или супер-админ сервера (вход паролем ADMINHASH, user_id 0). Дамп может быть снят с любой базы этого
# сервера: база остаётся под тем же ЛК, владельцу сохраняется его вход и назначается роль admin.

# Снимает дамп всей таблицы базы в templates/custom/<база>/backups, возвращает имя архива .dmp.zip.
# $skip — id строк, которых в дампе быть не должно (снимок шаблона без пользователей и секретов, #5364).
function Backup_dump($skip = array()){
	global $z;
	$limit = 500000;
	if(!is_dir($path="templates/custom/$z/backups"))
		@mkdir($path, 0777, TRUE);
	$name = $z."_".date("Ymd_His").".dmp";
	if(!($file = @fopen("$path/$name", "a+")))
		return "";  # каталог не создать или не записать — бэкапа нет
	fwrite($file, pack('CCC', 0xef, 0xbb, 0xbf));
	$last = $page = 0;
	$lastup = $lastt = "";
	do{
		$h = "";
		$data_set = Exec_sql("SELECT id,up,t,ord,val FROM $z WHERE id>$page ORDER BY id LIMIT $limit", "Get Objects list for export");
		$rows_number = mysqli_num_rows($data_set);
		while($row = mysqli_fetch_assoc($data_set)){
			$page = $row["id"];
			if(isset($skip[(int)$row["id"]]))
				continue;  # пропуск id дамп переносит разницей id следующей строки
		    if($last + 1 == $row["id"])
		        $t = ";";
		    else
		        $t = base_convert($row["id"] - $last, 10, 36).";";
		    $last = $row["id"];
		    if($lastup !== $row["up"])
		        $t .= base_convert($lastup = $row["up"], 10, 36).";";
		    elseif($t === ";")
		        $t = "/";
		    else
		        $t .= ";";
		    if($lastt === $row["t"])
		        $t .= ";";
		    else
		        $t .= base_convert($lastt = $row["t"], 10, 36).";";
		    if($row["ord"] !== "1")
		        $t .= $row["ord"];
		    $h .= "$t;".str_replace("\n", "&ritrn;",str_replace("\r", "&ritrr;", $row["val"]))."\n";
		}
		fwrite($file, $h);
	} while ($rows_number == $limit);
	fclose($file);
	$zip = new ZipArchive();
	$zip->open("$path/$name.zip", ZipArchive::CREATE);
	$zip->addFile("$path/$name", $name);
	$zip->close();
	unlink("$path/$name");
	return "$name.zip";
}
# Разбирает распакованный дамп в строки VALUES: "(id,t,up,ord,'val')". Распакованный файл удаляется.
function Restore_dump_rows($name){
	$rows = array();
	$file = fopen($name, 'r');
	$last = 0;
	while(!feof($file)){
		$line = fgets($file);
		if(strlen(trim($line)) === 0)
			continue;
		if($last === 0 && substr($line, 0, 3) == pack('CCC', 0xef, 0xbb, 0xbf))
			$line = substr($line, 3);
		if(substr($line, 0, 1) === "/"){
			$last++;
			$line = substr($line, 1);
		}
		else{
			if(substr($line, 0, 1) === ";"){
				$last++;
				$line = substr($line, 1);
			}
			else{
				$delim = strpos($line, ";");
				$last = $last + (int)base_convert(substr($line, 0, $delim), 36, 10);
				$line = substr($line, $delim+1);
			}
			$delim = strpos($line, ";");
			if($delim !== 0)
				$lastup = (int)base_convert(substr($line, 0, $delim), 36, 10);
			$line = substr($line, $delim+1);
		}
		$delim = strpos($line, ";");
		if($delim !== 0)
			$lastt = (int)base_convert(substr($line, 0, $delim), 36, 10);
		$line = substr($line, $delim+1);
		$delim = strpos($line, ";");
		if($delim !== 0)
			$ord = substr($line, 0, $delim);
		else
			$ord = 1;
		$line = substr($line, $delim+1, -1);
		$rows[] = str_replace("&ritrn;", "\n", str_replace("&ritrr;", "\r", "($last,$lastt,$lastup,$ord,'".addslashes($line)."')"));
	}
	fclose($file);
	unlink($name);
	return $rows;
}
# Владелец базы (пользователь с её именем) или супер-админ сервера
function Restore_allowed(){
	global $z;
	return isset($GLOBALS["GLOBAL_VARS"]["user_id"]) && (((string)$GLOBALS["GLOBAL_VARS"]["user_id"] === "0")
		|| ($GLOBALS["GLOBAL_VARS"]["user"] === $z));
}
# restore_admin (до входа в базу): токен владельца базы (пользователь с именем базы) из куки idb_<база>,
# POST token или X-Authorization; токен кабинета my того, за кем база записана; мастер-токен сервера
function Restore_admin_allowed(){
	global $z;
	$tokens = array();
	if(isset($_COOKIE["idb_$z"]))
		$tokens[] = $_COOKIE["idb_$z"];
	if(isset($_POST["token"]))
		$tokens[] = $_POST["token"];
	foreach(getallheaders() as $key => $value)
		if(strtolower($key) === "x-authorization")
			$tokens[] = trim($value);
	foreach($tokens as $tok){
		if(!is_string($tok) || ($tok === ""))
			continue;
		if(hash_equals(Admin_token($z), $tok))
			return TRUE;
		if(mysqli_fetch_array(Exec_sql("SELECT u.id FROM $z u, $z tok WHERE u.t=".USER." AND u.val='$z' AND tok.up=u.id"
				." AND tok.t=".TOKEN." AND ".Token_match_sql("tok", $tok)." LIMIT 1", "Restore admin: owner token")))
			return TRUE;
	}
	if(($z !== "my") && isset($_COOKIE["idb_my"]) && is_string($_COOKIE["idb_my"]) && ($_COOKIE["idb_my"] !== ""))
		if(mysqli_fetch_array(Exec_sql("SELECT u.id FROM my tok, my u, my db WHERE u.t=".USER." AND tok.up=u.id"
				." AND ".Token_match_sql("tok", $_COOKIE["idb_my"])." AND tok.t=".TOKEN
				." AND db.val='$z' AND db.up=u.id AND db.t=".DATABASE." LIMIT 1", "Restore admin: cabinet token")))
			return TRUE;
	return FALSE;
}
# Код подтверждения регистрации — случайный, по адресу почты не вычисляется
function Reg_confirm_code(){
	return secureToken();
}
# Подкаталог dir_admin внутри папки базы: «» или «/a/b». Ведущий «/» обязателен — иначе
# «download/abc» + «d» = папка чужой базы abcd; «..» отбрасывает путь целиком
function Dir_admin_add_path($p){
	$p = trim(str_replace("\\", "/", (string)$p), "/");
	if(($p === "") || (strpos($p, "..") !== false) || (strpos($p, "\0") !== false))
		return "";
	return "/$p";
}
function Restore_id($sql, $msg){
	$row = mysqli_fetch_array(Exec_sql($sql, $msg));
	return $row ? $row[0] : 0;
}
# Роль admin: найти, а если её нет — создать с правом WRITE на все объекты (таблицы), структуру и файлы
function Restore_admin_role(){
	global $z;
	if($id = Restore_id("SELECT id FROM $z WHERE t=".ROLE." AND val='admin' AND up!=0 ORDER BY id LIMIT 1", "Restore: find the admin role"))
		return $id;
	$role = Insert(1, 1, ROLE, "admin", "Restore: create the admin role");
	$write = Restore_id("SELECT id FROM $z WHERE t=".LEVEL." AND val='WRITE' AND up!=0 ORDER BY id LIMIT 1", "Restore: find WRITE");
	if(!$write)
		$write = Insert(1, 1, LEVEL, "WRITE", "Restore: create WRITE");
	$ord = 0;
	foreach(array("1", "0", "10") as $obj){  # все объекты, редактор типов, файлы
		$grant = Insert($role, ++$ord, ROLE_OBJECT, $obj, "Restore: admin grant");
		Insert($grant, 1, $write, "", "Restore: admin grant level");
		if($obj === "1"){
			Insert($grant, 1, EXPORT, "1", "Restore: admin grant export");
			Insert($grant, 1, DELETE, "1", "Restore: admin grant delete");
		}
	}
	return $role;
}
# Заливает строки дампа вместо данных базы. Перед очисткой снимает страховочный бэкап текущей базы.
# Владельцу базы возвращает его пароль, токен и xsrf (вход и сессия не теряются) и роль admin.
function Restore_apply($rows, $source){
	global $z;
	if(!Restore_allowed()){
		header("HTTP/1.0 403 Forbidden");
		return array("error" => t9n("[RU]Восстановить базу может только её владелец ($z) или администратор сервера"
			."[EN]Only the DB owner ($z) or the server administrator can restore the database"));
	}
	if(!count($rows))
		return array("error" => t9n("[RU]Архив пуст[EN]The archive is empty"));
	$keep = array();
	$data_set = Exec_sql("SELECT c.t, c.val FROM $z u JOIN $z c ON c.up=u.id AND c.t IN (".PASSWORD.",".TOKEN.",".XSRF.")"
		." WHERE u.t=".USER." AND u.val='$z' AND u.up!=0", "Restore: keep the owner's login");
	while($row = mysqli_fetch_assoc($data_set))
		$keep[$row["t"]] = $row["val"];
	$safety = Backup_dump();
	if(!is_file("templates/custom/$z/backups/$safety") || !filesize("templates/custom/$z/backups/$safety"))
		return array("error" => t9n("[RU]Не удалось сохранить текущую базу в backups — восстановление не начато, база не тронута"
			."[EN]Could not save the current DB to backups — the restore has not started, the DB is intact"));
	wlog("Restore $source into $z by ".$GLOBALS["GLOBAL_VARS"]["user"].": ".count($rows)." rows, safety backup $safety", "log");
	Exec_sql("TRUNCATE TABLE $z", "Restore: clear the DB");
	$head = "INSERT INTO `$z` (`id`, `t`, `up`, `ord`, `val`) VALUES ";
	$chunk = "";
	foreach($rows as $i => $v){
		$chunk .= ($chunk === "" ? "" : ",").$v;
		if((strlen($chunk) < 1000000) && ($i < count($rows) - 1))  # пачка ~1 МБ — меньше max_allowed_packet
			continue;
		$res = Exec_sql($head.$chunk, "Restore: insert", FALSE, FALSE);
		if(is_string($res))
			return array("error" => t9n("[RU]Восстановление прервано, база неполная. Верните её из страховочного бэкапа $safety"
				."[EN]The restore failed, the DB is incomplete. Restore it from the safety backup $safety").": ".mb_substr($res, 0, 500)
				, "backup" => $safety);
		$chunk = "";
	}
	$uid = Restore_id("SELECT id FROM $z WHERE t=".USER." AND val='$z' AND up!=0 ORDER BY id LIMIT 1", "Restore: find the owner");
	if(!$uid)
		$uid = Insert(1, 1, USER, $z, "Restore: create the owner");
	foreach($keep as $t => $val)
		if($id = Restore_id("SELECT id FROM $z WHERE up=$uid AND t=$t ORDER BY id LIMIT 1", "Restore: find the owner's req"))
			Update_Val($id, $val);
		else
			Insert($uid, 1, $t, $val, "Restore: keep the owner's login");
	$role = Restore_admin_role();
	if($link = Restore_id("SELECT r.id FROM $z r JOIN $z def ON def.id=r.t AND def.t=".ROLE." WHERE r.up=$uid ORDER BY r.id LIMIT 1", "Restore: find the owner's role"))
		UpdateTyp($link, $role);
	else{
		$col = Restore_id("SELECT req.id FROM $z req JOIN $z ref ON ref.id=req.t AND ref.up=0 AND ref.t=".ROLE." WHERE req.up=".USER." LIMIT 1", "Restore: find the role column");
		Insert($uid, 1, $role, $col ? $col : "115", "Restore: set the admin role");
	}
	return array("result" => "ok", "rows" => count($rows), "backup" => $safety, "user" => $z, "role" => (int)$role);
}
# </restore-5166>
# <code-backup-5168>
# Архивация файлов базы и восстановление из архива — аналог бэкапа базы (#5166) для кода базы (#5168).
# В архив .code.zip в templates/custom/<база>/backups берём:
#   — шаблоны в корне templates/custom/<база> (подпапки — включая backups и logs — не входят);
#   — фронт в корне download/<база>: только js, css, conf, json, html — загруженные в корень архивы
#     и документы не берём;
#   — подпапки download/<база> целиком: в них загруженные пользователями файлы, их переносят
#     в новую базу.
# Восстановить (записать файлы архива ВМЕСТО текущих) может владелец базы — пользователь с её
# именем — или супер-админ сервера (как и у восстановления базы, Restore_allowed).

# Архив файлов базы в templates/custom/<база>/backups, возвращает имя архива .code.zip
function Code_backup(){
	global $z;
	if(!is_dir($path="templates/custom/$z/backups"))
		@mkdir($path, 0777, TRUE);
	$name = $z."_".date("Ymd_His").".code";
	$zip = new ZipArchive();
	if($zip->open("$path/$name.zip", ZipArchive::CREATE) !== TRUE)
		return "";  # каталог не создать или не записать — архива нет
	if(is_dir("templates/custom/$z"))
		foreach(scandir("templates/custom/$z") as $f)
			if(!is_dir("templates/custom/$z/$f"))  # корень templates: файлы, подпапки не берём
				$zip->addFile("templates/custom/$z/$f", "templates/$f");
	if(is_dir("download/$z"))
		foreach(scandir("download/$z") as $f){
			if($f === "." || $f === "..")
				continue;
			$p = "download/$z/$f";
			if(is_file($p)){
				if(in_array(strtolower(pathinfo($f, PATHINFO_EXTENSION)), array("js", "css", "conf", "json", "html")))
					$zip->addFile($p, "download/$f");
			}elseif(is_dir($p))
				Code_backup_dir($zip, $p, "download/$f");  # подпапки download — целиком
		}
	$zip->close();
	return "$name.zip";
}
# Файлы подпапки download — рекурсивно, с путями внутри архива от download/
function Code_backup_dir($zip, $dir, $zip_dir){
	foreach(scandir($dir) as $f){
		if($f === "." || $f === "..")
			continue;
		if(is_file("$dir/$f"))
			$zip->addFile("$dir/$f", "$zip_dir/$f");
		elseif(is_dir("$dir/$f"))
			Code_backup_dir($zip, "$dir/$f", "$zip_dir/$f");
	}
}
# Состав архива .code.zip: первая строка — маркер для окна восстановления, дальше пути с размерами
function Code_backup_listing($source){
	global $z;
	$zip = new ZipArchive();
	if(basename($source) !== $source || !is_file("templates/custom/$z/backups/$source")
		|| $zip->open("templates/custom/$z/backups/$source") !== TRUE)
		return t9n("[RU]Архив не читается[EN]The archive cannot be read");
	$out = array("CODE BACKUP $source");
	for($i = 0; $i < $zip->numFiles; $i++){
		$n = $zip->getNameIndex($i);
		if($n === FALSE || $n === "" || substr($n, -1) === "/")  # каталоги без файлов не переносим
			continue;
		$st = $zip->statIndex($i);
		$out[] = "$n ".($st !== FALSE ? $st["size"] : 0);
	}
	$zip->close();
	$out[] = "TOTAL ".(count($out) - 1);
	return implode("\n", $out);
}
# Рекурсивно удаляет каталог — временная распаковка архива
function Code_rm_dir($dir){
	if(!is_dir($dir))
		return;
	foreach(scandir($dir) as $f){
		if($f === "." || $f === "..")
			continue;
		if(is_dir("$dir/$f"))
			Code_rm_dir("$dir/$f");
		else
			unlink("$dir/$f");
	}
	@rmdir($dir);
}
# Записывает файлы архива .code.zip в templates/custom/<база> и download/<база>. Перед записью
# снимает страховочный архив текущих файлов; не записался — отказ, файлы не тронуты.
function Code_restore_apply($source){
	global $z;
	if(!Restore_allowed()){
		header("HTTP/1.0 403 Forbidden");
		return array("error" => t9n("[RU]Восстановить файлы может только владелец базы ($z) или администратор сервера"
			."[EN]Only the DB owner ($z) or the server administrator can restore the files"));
	}
	if(basename($source) !== $source || !is_file($zip_path = "templates/custom/$z/backups/$source"))
		return array("error" => t9n("[RU]Задайте файл архива для восстановления[EN]Please provide the backup file"));
	$zip = new ZipArchive();
	if($zip->open($zip_path) !== TRUE)
		return array("error" => t9n("[RU]Архив не читается[EN]The archive cannot be read"));
	$names = array();
	for($i = 0; $i < $zip->numFiles; $i++){
		$n = $zip->getNameIndex($i);
		if($n === FALSE || $n === "" || substr($n, -1) === "/")  # каталоги без файлов не переносим
			continue;
		if(strpos($n, "\\") !== FALSE || strpos($n, "..") !== FALSE || substr($n, 0, 1) === "/"
			|| (strpos($n, "templates/") !== 0 && strpos($n, "download/") !== 0)){
			$zip->close();
			return array("error" => t9n("[RU]В архиве чужой путь $n — восстановление не начато, файлы не тронуты"
				."[EN]Foreign path $n in the archive — the restore has not started, the files are intact"));
		}
		# имена из архива проходят тот же BlackList, что и загрузка, — каждый сегмент после точки,
		# не только последний: при php через AddHandler Apache исполняет и shell.php.jpg
		foreach(array_slice(explode(".", basename($n)), 1) as $ext)
			BlackList($ext);
		$names[] = $n;
	}
	$zip->close();
	if(!count($names))
		return array("error" => t9n("[RU]Архив пуст[EN]The archive is empty"));
	if(!($safety = Code_backup()) || !is_file("templates/custom/$z/backups/$safety"))
		return array("error" => t9n("[RU]Не удалось сохранить текущие файлы в backups — восстановление не начато, файлы не тронуты"
			."[EN]Could not save the current files to backups — the restore has not started, the files are intact"));
	wlog("Code restore $source into $z by ".$GLOBALS["GLOBAL_VARS"]["user"].": ".count($names)." files, safety backup $safety", "log");
	$zip = new ZipArchive();
	$zip->open($zip_path);
	$tmp = "templates/custom/$z/backups/.restore_".getmypid();
	Code_rm_dir($tmp);
	@mkdir($tmp, 0777, TRUE);
	$zip->extractTo($tmp);
	$zip->close();
	$wrote = 0;
	foreach($names as $n){
		if(strpos($n, "templates/") === 0)
			$to = "templates/custom/$z/".substr($n, 10);
		else
			$to = "download/$z/".substr($n, 9);
		@mkdir(dirname($to), 0777, TRUE);
		if(copy("$tmp/$n", $to))
			$wrote++;
	}
	Code_rm_dir($tmp);
	return array("result" => "ok", "files" => $wrote, "backup" => $safety);
}
# </code-backup-5168>
# <db-templates-5364>
# Шаблоны баз. Владелец базы фиксирует версию шаблона — снимок данных и файлов базы; модератор
# сервиса её одобряет, и при создании базы в ЛК база разворачивается из снимка. Правки исходной базы
# после фиксации в шаблон не попадают — для них фиксируется следующая версия. Созданные раньше базы
# остаются как были.
#
# Хранилище — templates/custom/my/db_templates:
#   registry.json      — реестр: {id: {title, descr, source, author, versions: [{ver, status, created, by, note}]}}
#   <id>/<ver>/data.dmp.zip — дамп базы в формате Backup_dump без пользователей и секретов (Tpl_secret_ids)
#   <id>/<ver>/code.zip     — файлы базы в формате Code_backup
# Статус версии: pending (на модерации) → approved | rejected; pending или approved → withdrawn (снята).
# В ЛК разворачивается последняя approved-версия. Модератор — супер-админ сервера, владелец базы my
# или логин ЛК из TPL_MODERATORS (include/connection.php), действует в базе my.

function Tpl_dir(){
	return "templates/custom/my/db_templates";
}
# Имя шаблона: 3–15 латинских букв и цифр с буквы (#5379). Короче — только системные шаблоны из
# TEMPLATES (ru, cm): двухбуквенное имя вне списка обычный владелец занять не может, даже если
# на сервере в INTEGRAM_TEMPLATES его нет (en на ideav.ru).
function Tpl_id_ok($id){
	if(!is_string($id) || ($id === "my"))
		return FALSE;
	return preg_match('/^[a-z][a-z0-9]{2,14}$/', $id)
		|| (preg_match('/^[a-z][a-z0-9]$/', $id) && (strpos(TEMPLATES, ":$id:") !== FALSE));
}
function Tpl_registry(){
	$p = Tpl_dir()."/registry.json";
	$reg = is_file($p) ? json_decode(file_get_contents($p), TRUE) : array();
	return is_array($reg) ? $reg : array();
}
function Tpl_registry_save($reg){
	$p = Tpl_dir()."/registry.json";
	$tmp = "$p.".getmypid();
	return (file_put_contents($tmp, json_encode($reg, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT)) !== FALSE) && rename($tmp, $p);
}
# Правка реестра под блокировкой: читать–менять–писать одним владельцем
function Tpl_lock(){
	if(!is_dir(Tpl_dir()))
		@mkdir(Tpl_dir(), 0777, TRUE);
	$h = @fopen(Tpl_dir()."/registry.lock", "c");
	if(!$h || !flock($h, LOCK_EX))
		return FALSE;
	return $h;
}
function Tpl_unlock($h){
	flock($h, LOCK_UN);
	fclose($h);
}
function Tpl_moderator(){
	global $z;
	if(($z !== "my") || !isset($GLOBALS["GLOBAL_VARS"]["user_id"]))
		return FALSE;
	$user = (string)$GLOBALS["GLOBAL_VARS"]["user"];
	return ((string)$GLOBALS["GLOBAL_VARS"]["user_id"] === "0") || ($user === "my")
		|| (($user !== "") && defined("TPL_MODERATORS") && (strpos(TPL_MODERATORS, ":$user:") !== FALSE));
}
# Последняя одобренная версия шаблона, 0 — такой нет
function Tpl_current($id, $reg = NULL){
	if($reg === NULL)
		$reg = Tpl_registry();
	$cur = 0;
	if(isset($reg[$id]["versions"]))
		foreach($reg[$id]["versions"] as $v)
			if(($v["status"] === "approved") && ((int)$v["ver"] > $cur))
				$cur = (int)$v["ver"];
	return $cur;
}
# id строк базы, которые не едут в шаблон: реквизиты-секреты записей (пароль, токен, xsrf, Secret,
# активность, попытки входа) и всё, что под ними или ссылается на них. Пользователи с ролями едут:
# шаблон готовится сразу с ними, а войти под ними можно только после того, как владелец новой базы
# задаст пароль (#5617). Реквизиты тех же типов в схеме (строки под типом, up — тип) остаются.
function Tpl_secret_ids(){
	global $z;
	$skip = $front = array();
	$data_set = Exec_sql("SELECT c.id FROM $z c JOIN $z p ON p.id=c.up"
		." WHERE c.t IN (".PASSWORD.",".TOKEN.",".XSRF.",".SECRET.",".ACTIVITY.",".RETRIES.") AND p.up!=0", "Template: secrets");
	while($row = mysqli_fetch_array($data_set))
		$front[(int)$row[0]] = 1;
	while(count($front)){
		$skip += $front;
		$next = array();
		foreach(array_chunk(array_keys($front), 1000) as $chunk){
			$in = implode(",", $chunk);
			$data_set = Exec_sql("SELECT id FROM $z WHERE up IN ($in) OR t IN ($in)", "Template: rows under the skipped");
			while($row = mysqli_fetch_array($data_set))
				if(!isset($skip[(int)$row[0]]))
					$next[(int)$row[0]] = 1;
		}
		$front = $next;
	}
	return $skip;
}
# Логин ЛК, за которым записана база $z
function Tpl_author(){
	global $z;
	$row = mysqli_fetch_array(Exec_sql("SELECT u.val FROM my db JOIN my u ON u.id=db.up WHERE db.t=".DATABASE." AND db.val='$z' LIMIT 1"
		, "Template: author"));
	return $row ? (string)$row[0] : "";
}
# Зафиксировать новую версию шаблона $id из текущей базы $z. Отправляет её на модерацию.
function Tpl_publish($id, $title, $descr){
	global $z;
	$id = strtolower(trim((string)$id));
	if(!Restore_allowed()){
		header("HTTP/1.0 403 Forbidden");
		return array("error" => t9n("[RU]Опубликовать шаблон может только владелец базы ($z)[EN]Only the DB owner ($z) can publish a template"));
	}
	if($z === "my")
		return array("error" => t9n("[RU]Базу Личного кабинета нельзя сделать шаблоном[EN]The private space DB cannot be a template"));
	if(!Tpl_id_ok($id))
		return array("error" => t9n("[RU]Имя шаблона — от 3 до 15 латинских букв и цифр, начиная с буквы[EN]Template name: 3 to 15 latin letters or digits, starting with a letter"));
	if((strpos(TEMPLATES, ":$id:") !== FALSE) && ((string)$GLOBALS["GLOBAL_VARS"]["user_id"] !== "0"))
		return array("error" => t9n("[RU]Шаблон $id системный — его версию фиксирует администратор сервера[EN]$id is a system template: only the server administrator can publish it"));
	$title = mb_substr(trim((string)$title), 0, 100);
	$descr = mb_substr(trim((string)$descr), 0, 1000);
	if(!($lock = Tpl_lock()))
		return array("error" => t9n("[RU]Реестр шаблонов недоступен для записи[EN]The template registry is not writable"));
	$reg = Tpl_registry();
	if(isset($reg[$id]) && ($reg[$id]["source"] !== $z)){
		Tpl_unlock($lock);
		return array("error" => t9n("[RU]Имя шаблона $id занято шаблоном другой базы[EN]The template name $id is taken by another DB"));
	}
	$ver = isset($reg[$id]) ? count($reg[$id]["versions"]) + 1 : 1;
	$dir = Tpl_dir()."/$id/$ver";
	Code_rm_dir($dir);
	@mkdir($dir, 0777, TRUE);
	$data = Backup_dump(Tpl_secret_ids());
	$code = Code_backup();
	$bk = "templates/custom/$z/backups";
	if(($data === "") || ($code === "") || !@rename("$bk/$data", "$dir/data.dmp.zip") || !@rename("$bk/$code", "$dir/code.zip")){
		Code_rm_dir($dir);
		Tpl_unlock($lock);
		return array("error" => t9n("[RU]Не удалось записать снимок базы — версия не создана[EN]Could not write the DB snapshot — the version is not created"));
	}
	$entry = isset($reg[$id]) ? $reg[$id] : array("source" => $z, "author" => Tpl_author(), "versions" => array());
	$entry["title"] = ($title !== "") ? $title : (isset($entry["title"]) ? $entry["title"] : $id);
	if(($descr !== "") || !isset($entry["descr"]))
		$entry["descr"] = $descr;
	$entry["versions"][] = array("ver" => $ver, "status" => "pending", "created" => date("Y-m-d H:i:s")
		, "by" => (string)$GLOBALS["GLOBAL_VARS"]["user"], "note" => "");
	$reg[$id] = $entry;
	$saved = Tpl_registry_save($reg);
	Tpl_unlock($lock);
	if(!$saved){
		Code_rm_dir($dir);
		return array("error" => t9n("[RU]Реестр шаблонов не записан — версия не создана[EN]The template registry is not saved — the version is not created"));
	}
	wlog("Template $id v$ver from $z by ".$GLOBALS["GLOBAL_VARS"]["user"], "log");
	mysendmail(ADMINEMAIL, "Template on moderation: $id v$ver", "DB $z, author ".$entry["author"].", ".$entry["title"]
		."\nhttps://".(isset($_SERVER["SERVER_NAME"]) ? $_SERVER["SERVER_NAME"] : "")."/my/_tpl_list?JSON");
	return array("result" => "ok", "id" => $id, "ver" => $ver, "status" => "pending");
}
# Сменить статус версии. Модератор (в базе my): одобрить или отклонить версию на модерации, снять
# любую действующую. Владелец исходной базы (в ней): снять свою версию.
function Tpl_set_status($id, $ver, $status, $note = ""){
	global $z;
	$id = strtolower(trim((string)$id));
	$ver = (int)$ver;
	if(!in_array($status, array("approved", "rejected", "withdrawn"), TRUE))
		return array("error" => t9n("[RU]Неизвестный статус {$status}[EN]Unknown status $status"));
	if(!($lock = Tpl_lock()))
		return array("error" => t9n("[RU]Реестр шаблонов недоступен для записи[EN]The template registry is not writable"));
	$reg = Tpl_registry();
	$err = "";
	$i = NULL;
	if(isset($reg[$id]["versions"]))
		foreach($reg[$id]["versions"] as $k => $v)
			if((int)$v["ver"] === $ver)
				$i = $k;
	$mod = Tpl_moderator();
	if($i === NULL)
		$err = t9n("[RU]Нет версии $ver шаблона {$id}[EN]No version $ver of the template $id");
	elseif(!$mod && !(($status === "withdrawn") && ($reg[$id]["source"] === $z) && Restore_allowed())){
		header("HTTP/1.0 403 Forbidden");
		$err = t9n("[RU]Одобряет и отклоняет шаблоны модератор сервиса, снять версию может владелец базы-источника"
			."[EN]Only the service moderator approves or rejects templates; the source DB owner can withdraw a version");
	}
	else{
		$from = $reg[$id]["versions"][$i]["status"];
		if(($status === "withdrawn") ? !in_array($from, array("pending", "approved"), TRUE) : ($from !== "pending"))
			$err = t9n("[RU]Версия $ver шаблона $id в статусе $from — перевести в $status нельзя"
				."[EN]Version $ver of the template $id is $from — it cannot become $status");
	}
	if($err === ""){
		$reg[$id]["versions"][$i]["status"] = $status;
		$reg[$id]["versions"][$i]["note"] = mb_substr(trim((string)$note), 0, 500);
		$reg[$id]["versions"][$i]["moderated"] = date("Y-m-d H:i:s")." ".$GLOBALS["GLOBAL_VARS"]["user"];
		if(!Tpl_registry_save($reg))
			$err = t9n("[RU]Реестр шаблонов не записан[EN]The template registry is not saved");
	}
	Tpl_unlock($lock);
	if($err !== "")
		return array("error" => $err);
	wlog("Template $id v$ver: $status by ".$GLOBALS["GLOBAL_VARS"]["user"], "log");
	return array("result" => "ok", "id" => $id, "ver" => $ver, "status" => $status, "current" => Tpl_current($id, $reg));
}
# Шаблоны, видимые текущему пользователю: всем — одобренные (последняя версия), модератору в my —
# все со всеми версиями, владельцу базы-источника (в ней) — его шаблон со всеми версиями.
function Tpl_list(){
	global $z;
	$mod = Tpl_moderator();
	$out = array();
	foreach(Tpl_registry() as $id => $t){
		$cur = Tpl_current($id, array($id => $t));
		$item = array("id" => (string)$id, "title" => $t["title"], "descr" => $t["descr"], "author" => $t["author"], "ver" => $cur);
		if($mod || (($t["source"] === $z) && Restore_allowed())){
			$item["source"] = $t["source"];
			$item["versions"] = $t["versions"];
		}
		elseif(!$cur)
			continue;
		$out[] = $item;
	}
	return $out;
}
# Имена файлов архива .code.zip; чужой путь — строка ошибки
function Tpl_code_names($zip_path){
	$zip = new ZipArchive();
	if($zip->open($zip_path) !== TRUE)
		return t9n("[RU]Архив файлов шаблона не читается[EN]The template files archive cannot be read");
	$names = array();
	for($i = 0; $i < $zip->numFiles; $i++){
		$n = $zip->getNameIndex($i);
		if($n === FALSE || $n === "" || substr($n, -1) === "/")
			continue;
		if(strpos($n, "\\") !== FALSE || strpos($n, "..") !== FALSE || substr($n, 0, 1) === "/"
			|| (strpos($n, "templates/") !== 0 && strpos($n, "download/") !== 0)){
			$zip->close();
			return t9n("[RU]В архиве шаблона чужой путь {$n}[EN]Foreign path $n in the template archive");
		}
		$names[] = $n;
	}
	$zip->close();
	return $names;
}
# Развернуть версию $ver шаблона $id в новую базу $z: таблица из дампа, файлы из архива.
# Возвращает "" или текст ошибки (таблица тогда удалена).
function Tpl_deploy($id, $ver){
	global $z;
	$dir = Tpl_dir()."/$id/$ver";
	if(!is_file("$dir/data.dmp.zip"))
		return t9n("[RU]Снимок шаблона $id v$ver не найден на сервере[EN]The snapshot of the template $id v$ver is missing on the server");
	$names = is_file("$dir/code.zip") ? Tpl_code_names("$dir/code.zip") : array();
	if(is_string($names))
		return $names;
	$tmp = Tpl_dir()."/.deploy_{$z}_".getmypid();
	Code_rm_dir($tmp);
	@mkdir($tmp, 0777, TRUE);
	$zip = new ZipArchive();
	if($zip->open("$dir/data.dmp.zip") !== TRUE){
		Code_rm_dir($tmp);
		return t9n("[RU]Снимок шаблона $id v$ver не читается[EN]The snapshot of the template $id v$ver cannot be read");
	}
	$zip->extractTo($tmp);
	$zip->close();
	$dmp = glob("$tmp/*.dmp");
	$rows = $dmp ? Restore_dump_rows($dmp[0]) : array();
	Code_rm_dir($tmp);
	if(!count($rows))
		return t9n("[RU]Снимок шаблона $id v$ver пуст[EN]The snapshot of the template $id v$ver is empty");
	Exec_sql("CREATE TABLE $z LIKE ru", "Template: create the table");
	$head = "INSERT INTO `$z` (`id`, `t`, `up`, `ord`, `val`) VALUES ";
	$chunk = "";
	foreach($rows as $i => $v){
		$chunk .= ($chunk === "" ? "" : ",").$v;
		if((strlen($chunk) < 1000000) && ($i < count($rows) - 1))  # пачка ~1 МБ — меньше max_allowed_packet
			continue;
		$res = Exec_sql($head.$chunk, "Template: insert", FALSE, FALSE);
		if(is_string($res)){
			Exec_sql("DROP TABLE $z", "Template: drop the incomplete table");
			return t9n("[RU]База из шаблона $id v$ver не залита[EN]Could not fill the DB from the template $id v$ver").": ".mb_substr($res, 0, 300);
		}
		$chunk = "";
	}
	# Логин владельца новой базы — её имя (newDb); одноимённый пользователь шаблона получает суффикс,
	# иначе в базе два пользователя с одним логином (#5617).
	Exec_sql("UPDATE $z SET val=CONCAT(val,'_tpl') WHERE up=1 AND t=".USER." AND val='$z'", "Template: rename the user named as the new DB");
	@mkdir("templates/custom/$z", 0777, TRUE);
	@mkdir("download/$z", 0777, TRUE);
	if(count($names)){
		$zip = new ZipArchive();
		$zip->open("$dir/code.zip");
		$tmp = Tpl_dir()."/.files_{$z}_".getmypid();
		Code_rm_dir($tmp);
		@mkdir($tmp, 0777, TRUE);
		$zip->extractTo($tmp);
		$zip->close();
		foreach($names as $n){
			$to = (strpos($n, "templates/") === 0) ? "templates/custom/$z/".substr($n, 10) : "download/$z/".substr($n, 9);
			@mkdir(dirname($to), 0777, TRUE);
			copy("$tmp/$n", $to);
		}
		Code_rm_dir($tmp);
	}
	return "";
}
# </db-templates-5364>
function check()
{
    $xsrf = isset($GLOBALS["GLOBAL_VARS"]["xsrf"]) ? (string)$GLOBALS["GLOBAL_VARS"]["xsrf"] : "";
    if(isset($_POST["_xsrf"]) && is_string($_POST["_xsrf"]) && ($xsrf !== ""))
    	if(hash_equals($xsrf, $_POST["_xsrf"])) # Check the xsrf token
	    	return true;
    header('HTTP/1.0 403 Forbidden');
	my_die(t9n("[RU]Неверный или устаревший токен CSRF<br/>[EN]Invalid or expired CSRF token <br/>"));
}
# Значение для строкового литерала JSON, собираемого вручную ("…" вокруг ставит вызывающий):
# экранированы ", \ и управляющие символы; кириллица и / остаются как есть.
function Json_str($value)
{
	return substr(json_encode((string)$value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE), 1, -1);
}
function api_dump($json, $name="api.json")
{
	sendJsonHeaders($name);
	ob_start();
	$api = fopen("php://output", 'w');
	fwrite($api, $json);
	fclose($api);
	echo ob_get_clean();
	updateBilling();
	die();
}
function maskSensitiveLogValue($key, $value, $sensitiveKeys=array()){
    $key = strtolower((string)$key);
    if(in_array($key, $sensitiveKeys) || preg_match('/(token|secret|password|pwd|authorization|credential|api[_-]?key|bearer)/i', $key))
        return '***';
    if(is_array($value)){
        $masked = array();
        foreach($value as $childKey => $childValue)
            $masked[$childKey] = maskSensitiveLogValue($childKey, $childValue, $sensitiveKeys);
        return $masked;
    }
    return $value;
}
function handleAiChatRequest($com){
    global $z;
    if(!isset($com[3]) || $com[3] !== "chat")
        aiChatError(t9n("[RU]ИИ endpoint не найден[EN]AI endpoint was not found"), 404);
    if($_SERVER["REQUEST_METHOD"] !== "POST")
        aiChatError(t9n("[RU]ИИ endpoint принимает только POST[EN]AI endpoint accepts POST only"), 405);

    check();
    $payload = isset($_POST["payload"]) ? $_POST["payload"] : null;
    if(!is_array($payload))
        aiChatError(t9n("[RU]Не передан payload ИИ-запроса[EN]AI request payload is missing"), 400);
    if(!isset($payload["messages"]) || !is_array($payload["messages"]) || !count($payload["messages"]))
        aiChatError(t9n("[RU]Сообщение для ИИ не передано[EN]AI message is missing"), 400);

    if(!isset($payload["context"]) || !is_array($payload["context"]))
        $payload["context"] = array();
    $targetDb = isset($payload["context"]["targetDb"]) ? (string)$payload["context"]["targetDb"] : $z;
    if($targetDb === "")
        $targetDb = $z;
    if(!checkDbName(DB_MASK, $targetDb))
        aiChatError(t9n("[RU]Неверное имя базы для ИИ-запроса[EN]Wrong AI target database name"), 400);

    $accessibleDbs = getAiAccessibleDbs();
    if(!in_array($targetDb, $accessibleDbs, true))
        aiChatError(t9n("[RU]Нет доступа к базе ИИ-запроса[EN]No access to the AI target database"), 403);
    $payload["context"]["targetDb"] = $targetDb;
    $payload["context"]["currentDb"] = isset($payload["context"]["currentDb"]) ? $payload["context"]["currentDb"] : $z;
    $payload["context"]["accessibleDbs"] = $accessibleDbs;

    try {
        $response = callAiChatProvider($payload, getAiChatSettings(isset($_POST["settings"]) ? $_POST["settings"] : array()));
        api_dump(json_encode($response, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "ai-chat.json");
    } catch(Exception $e) {
        $code = (int)$e->getCode();
        if($code < 400 || $code > 599)
            $code = 502;
        aiChatError($e->getMessage(), $code);
    }
}
function aiChatError($message, $code=400){
    header("HTTP/1.0 ".$code." ".aiChatHttpStatusText($code));
    api_dump(json_encode(array("error" => $message), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "ai-chat.json");
}
function aiChatHttpStatusText($code){
    $statuses = array(
        400 => "Bad Request",
        402 => "Payment Required",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        429 => "Too Many Requests",
        502 => "Bad Gateway",
        503 => "Service Unavailable"
    );
    return isset($statuses[$code]) ? $statuses[$code] : "Error";
}
function getAiAccessibleDbs(){
    global $z;
    $dbs = array();
    if(isset($z) && checkDbName(DB_MASK, $z))
        $dbs[] = $z;
    foreach($_COOKIE as $key => $value)
        if(strpos($key, "idb_") === 0 && strlen((string)$value)){
            $db = substr($key, 4);
            if(checkDbName(DB_MASK, $db))
                $dbs[] = $db;
        }
    if(!in_array("my", $dbs, true))
        $dbs[] = "my";
    return array_values(array_unique($dbs));
}
# ============================================================
# Issue #3392: упрощённый ИИ-агент (/{db}/ai/agent)
#
# Новый чат обращается только к нашему фиксированному агенту. Доступ разрешён
# любому вошедшему пользователю базы (кроме guest), агент работает его токеном и
# с его правами (issue #839). Единственное условие — действующая оплата базы,
# которая проверяется SQL-запросом напрямую к $connection (issue #3404) и
# кешируется. Все действия агента ограничены текущей базой данных
# (см. docs/integram-app-workflow.md).
# ============================================================
function handleAiAgentRequest($com){
    # Issue #3410: POST — поставить запрос ИИ-агенту (создаётся job), GET — узнать
    # статус/результат ранее поставленной задачи (для индикатора «агент думает» и
    # восстановления результата при повторном открытии панели, в т.ч. с другого
    # браузера). Сам ответ агента сохраняется на сервере и переживает таймаут.
    $method = isset($_SERVER["REQUEST_METHOD"]) ? strtoupper((string)$_SERVER["REQUEST_METHOD"]) : "GET";
    if((isset($com[4]) ? $com[4] : "") === "settings")
        return aiAgentSettingsRequest();
    if((isset($com[4]) ? $com[4] : "") === "guard")
        return aiAgentGuardRequest();
    if($method === "GET")
        return aiAgentStatusRequest($com);
    if($method !== "POST")
        aiAgentError(t9n("[RU]ИИ-агент принимает GET (статус) или POST (запрос)[EN]The AI agent accepts GET (status) or POST (request)"), 405);
    return aiAgentSubmitRequest($com);
}
# Issue #5498: модель ИИ-чата — наш агент или свой LLM-прокси базы. Настройка — строки таблицы
# «Настройка» (269) с «Тип» (271) = AI_LLM_*: значение — главное значение строки. Читает их сам
# сервис агента токеном пользователя (python2node agent-chat, custom_llm.py); сюда приходит окно
# шестерёнки чата. Ключ прокси во фронт не отдаётся: только «задан / не задан» и id строк, чтобы
# окно сохранило правку штатными _m_set/_m_new (право записи в 269 проверяет ядро).
function aiAgentSettingKeys(){
    return array("AI_LLM_PROVIDER" => "provider", "AI_LLM_URL" => "url", "AI_LLM_MODEL" => "model", "AI_LLM_TOKEN" => "token");
}
# Строки «Настройки» AI_LLM_* → {provider, url, model, hasToken, ids{Тип: id}}.
function aiAgentSettingsFromRows($rows){
    $keys = aiAgentSettingKeys();
    $out = array("provider" => "", "url" => "", "model" => "", "hasToken" => false, "ids" => (object)array());
    $ids = array();
    foreach($rows as $row){
        $key = isset($row["k"]) ? (string)$row["k"] : "";
        if(!isset($keys[$key]) || isset($ids[$key]))
            continue;
        $ids[$key] = (string)$row["id"];
        $val = trim((string)$row["val"]);
        if($keys[$key] === "token")
            $out["hasToken"] = $val !== "";
        else
            $out[$keys[$key]] = $val;
    }
    if(count($ids))
        $out["ids"] = $ids;
    $out["mode"] = ($out["url"] !== "" && $out["hasToken"]) ? "custom" : "ours";
    return $out;
}
# GET /{db}/ai/agent/settings — состояние настройки для окна шестерёнки.
function aiAgentSettingsRequest(){
    aiAgentRequireUser();
    $grant = Grant_1level(269);   # доступ роли к таблице «Настройка»: READ | WRITE | FALSE
    $canRead = $grant === "READ" || $grant === "WRITE";
    $out = array("canRead" => $canRead, "canEdit" => $grant === "WRITE");
    if($canRead)
        $out = array_merge($out, aiAgentSettingsFromRows(aiAgentSettingRows()));
    api_dump(json_encode($out, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "ai-agent-settings.json");
}
# crm#5654: страж чувствительных данных ИИ-чата. Настраивается на сервисе агента (python2node
# agent-chat, settings/<база>.json); чат показывает переключатель «Страж данных», только если у базы
# страж есть и он включается пользователем (toggle). GET /{db}/ai/agent/guard спрашивает сервис
# (GET <адрес агента без /chat>/guard?db=, Bearer агента) и отдаёт наружу только
# {available, toggle, topics, action}. Ответ кешируется на 5 минут; сбой — available=false без кеша.
function aiAgentGuardRequest(){
    global $z;
    aiAgentRequireUser();
    api_dump(json_encode(aiAgentGuardStatus($z), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "ai-agent-guard.json");
}
# Сервис стража: адрес агента без /chat и заголовки с Bearer агента; null — агент не настроен.
# Им же пользуется ЛК (include/ai_guard_lk.php, #5654).
function aiAgentGuardService(){
    $endpoint = aiConfigValue(array("INTEGRAM_AGENT_ENDPOINT", "AI_AGENT_ENDPOINT"));
    if($endpoint === "" || !preg_match('#^(https?://.+)/chat/?$#', $endpoint, $m))
        return null;
    $headers = array("Accept: application/json", "User-Agent: Integram AI Agent");
    $token = aiConfigValue(array("INTEGRAM_AGENT_TOKEN", "AI_AGENT_TOKEN"));
    if($token !== "")
        $headers[] = "Authorization: Bearer ".$token;
    return array("base" => $m[1], "headers" => $headers, "endpoint" => $endpoint);
}
# Файл кеша статуса стража для чата ("" — агент не настроен). Ключ — база и адрес агента: другая
# установка CRM на этом хосте с той же базой не прочтёт чужой статус. ЛК удаляет его после оплаты и настройки.
function aiAgentGuardCacheFile($db){
    $safeDb = preg_replace('/[^a-z0-9_]/i', '', (string)$db);
    $svc = aiAgentGuardService();
    if($safeDb === "" || !$svc)
        return "";
    return sys_get_temp_dir()."/ai_agent_guard_".$safeDb."_".substr(md5($svc["endpoint"]), 0, 12).".json";
}
function aiAgentGuardStatus($db){
    $off = array("available" => false);
    $safeDb = preg_replace('/[^a-z0-9_]/i', '', (string)$db);
    $svc = aiAgentGuardService();
    if($safeDb === "" || !$svc)
        return $off;
    $cache = aiAgentGuardCacheFile($safeDb);
    $cached = @json_decode((string)@file_get_contents($cache), true);
    if(is_array($cached) && isset($cached["at"], $cached["status"]) && time() - (int)$cached["at"] < 300)
        return $cached["status"];
    $raw = aiAgentGuardFetch($svc["base"]."/guard?db=".rawurlencode($safeDb), $svc["headers"]);
    $in = is_string($raw) ? json_decode($raw, true) : null;
    if(!is_array($in) || !isset($in["available"]))
        return $off;
    $status = $off;
    if($in["available"] === true){
        $topics = array();
        foreach((isset($in["topics"]) && is_array($in["topics"])) ? $in["topics"] : array() as $t)
            if(is_string($t) && preg_match('/^[a-z]{1,20}$/', $t))
                $topics[] = $t;
        $action = isset($in["action"]) && in_array($in["action"], array("mask", "block", "audit"), true) ? $in["action"] : "mask";
        $status = array("available" => true, "toggle" => !empty($in["toggle"]), "topics" => $topics, "action" => $action);
    }
    @file_put_contents($cache, json_encode(array("at" => time(), "status" => $status)));
    return $status;
}
# GET сервиса агента: тело ответа или FALSE (нет cURL, сбой, не 200). Короткий таймаут — чат открывается сразу.
function aiAgentGuardFetch($url, $headers){
    if(!function_exists("curl_init"))
        return FALSE;
    $ch = curl_init($url);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 3);
    curl_setopt($ch, CURLOPT_TIMEOUT, 5);
    $raw = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return ($raw !== FALSE && $code === 200) ? $raw : FALSE;
}
# POST JSON сервису агента (настройка стража из ЛК, #5654): тело ответа или FALSE.
function aiAgentGuardPost($url, $headers, $body){
    if(!function_exists("curl_init"))
        return FALSE;
    $ch = curl_init($url);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_POST, true);
    curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
    curl_setopt($ch, CURLOPT_HTTPHEADER, array_merge($headers, array("Content-Type: application/json")));
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 5);
    curl_setopt($ch, CURLOPT_TIMEOUT, 10);
    $raw = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return ($raw !== FALSE && $code === 200) ? $raw : FALSE;
}
# Строки «Настройки» с «Тип» = AI_LLM_*: [{id, val, k}].
function aiAgentSettingRows(){
    global $z;
    $in = "'".implode("','", array_keys(aiAgentSettingKeys()))."'";
    $rows = array();
    $data = Exec_sql("SELECT o.id, o.val, k.val k FROM $z o JOIN $z k ON k.up=o.id AND k.t=271"
        ." WHERE o.t=269 AND k.val IN ($in) ORDER BY o.id", "AI agent settings");
    while($row = mysqli_fetch_array($data))
        $rows[] = $row;
    return $rows;
}
# Имя текущего пользователя в нижнем регистре ("" — не вошёл).
function aiAgentCurrentUser(){
    return isset($GLOBALS["GLOBAL_VARS"]["user"]) ? strtolower((string)$GLOBALS["GLOBAL_VARS"]["user"]) : "";
}
# Доступ к ИИ-агенту — любому вошедшему пользователю базы (issue #839): агент получает
# его токен и может ровно то, что может он сам. guest — анонимный посетитель, у него
# своего токена нет, ему отказ. При нарушении завершает запрос ответом 403.
function aiAgentRequireUser(){
    $user = aiAgentCurrentUser();
    if($user === "" || $user === "guest")
        aiAgentError(t9n("[RU]ИИ-агент доступен только вошедшему пользователю базы.[EN]The AI agent is available only to a signed-in database user."), 403);
}
# #5873: действия, недоступные анонимному посетителю (пользователь guest входит без логина,
# XSRF его сессии знает любой): скачивание URL сервером, ИИ-чат на ключах провайдеров,
# серверное действие кнопки от имени action.user, отправка почты, выпуск и отзыв MCP-токенов.
# Отвечает true, если действие $a (с сегментами адреса $com) гостю запрещено.
function Guest_forbidden_action($a, $com){
    if(!in_array($a, array("_m_fetchurl", "_m_action", "_mail", "_mcp_token", "_mcp_revoke"), true)
        && !($a === "ai" && !(isset($com[3]) && $com[3] === "agent")))	# /ai/agent отсекает aiAgentRequireUser
        return FALSE;
    $user = aiAgentCurrentUser();
    return $user === "" || $user === "guest";
}
# POST /{db}/ai/agent — поставить новый запрос ИИ-агенту.
function aiAgentSubmitRequest($com){
    global $z;
    check(); # XSRF
    aiAgentRequireUser();

    # crm#5203: у пользователя несколько диалогов с агентом. Диалог — id, который присылает
    # клиент; у каждого своя лента и своя сессия агента (conversation_id). Без id запрос
    # идёт по-старому: в общую сессию пользователя и без записи в историю.
    $conversation = isset($_POST["conversation"]) ? strtolower(trim((string)$_POST["conversation"])) : "";
    if($conversation !== "" && !aiAgentChatIdValid($conversation))
        aiAgentError(t9n("[RU]Некорректный id диалога[EN]Invalid conversation id"), 400);
    if(isset($_POST["action"]) && (string)$_POST["action"] === "delete_conversation"){
        if($conversation === "")
            aiAgentError(t9n("[RU]Не указан диалог[EN]No conversation specified"), 400);
        $deleted = aiAgentChatDelete($z, aiAgentCurrentUser(), $conversation);
        api_dump(json_encode(array("ok" => true, "deleted" => $deleted), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "ai-agent.json");
        return;
    }

    # python2node#846: кнопки плана агента — «Применить» (apply), «Отменить» план (cancel) и
    # «Отменить» выполненное (undo). Это не вопрос агенту, а действие над его планом: агент
    # исполняет его сам токеном этого же пользователя.
    $action = isset($_POST["action"]) ? strtolower(trim((string)$_POST["action"])) : "";
    $planId = isset($_POST["plan"]) ? (string)$_POST["plan"] : "";
    $actionLabels = array(   # подписи действий в ленте чата
        "apply" => t9n("[RU]Применить план[EN]Apply the plan"),
        "cancel" => t9n("[RU]Отменить план[EN]Cancel the plan"),
        "undo" => t9n("[RU]Отменить действие агента[EN]Undo the agent's action")
    );
    if($action !== "" && (!isset($actionLabels[$action]) || !preg_match('/^[a-z0-9]{1,64}$/i', $planId)))
        aiAgentError(t9n("[RU]Неизвестное действие с планом ИИ-агента[EN]Unknown AI agent plan action"), 400);

    # Проверка оплаты (закеширована). При отсутствии/истечении оплаты — ссылка на оплату.
    # Отказаться от плана и вернуть базу как была можно и без оплаты.
    $payment = checkAiAgentPayment($z);
    if(empty($payment["ok"]) && $action !== "cancel" && $action !== "undo")
        aiAgentError($payment["message"], 402, array("paymentStatus" => $payment["status"], "payUrl" => $payment["payUrl"]));

    $message = $action !== "" ? $actionLabels[$action] : (isset($_POST["message"]) ? trim((string)$_POST["message"]) : "");
    $attachments = $action !== "" ? array() : collectAiAgentAttachments();
    if($message === "" && !count($attachments))
        aiAgentError(t9n("[RU]Сообщение для ИИ-агента не передано[EN]No message provided for the AI agent"), 400);

    # Сначала сохраняем задачу как job (статус queued), и только потом обрабатываем.
    # Если соединение оборвётся по таймауту сервера (30–60 c), клиент подхватит
    # результат опросом GET /{db}/ai/agent?job=ID (см. js/ai-agent-chat.js).
    $attachmentNames = array();
    foreach($attachments as $a)
        $attachmentNames[] = isset($a["name"]) ? (string)$a["name"] : "";
    $job = aiAgentJobCreate($z, $message, $attachmentNames, aiAgentCurrentUser(), $conversation);
    $jobId = $job["id"];

    # Для асинхронного агента готовим callback (см. docs/ai-agent-endpoint.md):
    # секрет per-job и URL вида https://host/{db}/ai/agent/callback. Секрет хранится
    # в задаче (в публичное представление не попадает) и сверяется при приёме
    # результата в handleAiAgentCallback().
    $callbackSecret = aiAgentJobId();
    $callbackUrl = aiAgentCallbackUrl($z);

    try {
        aiAgentJobUpdate($z, $jobId, array("status" => "processing", "callbackSecret" => $callbackSecret));
        # Синхронный агент (вариант A) отвечает сразу content -> задача done.
        # Асинхронный (вариант B1) отвечает 202 {status:queued} -> задача остаётся
        # processing, результат придёт в callback; клиентский опрос это поддерживает.
        $extra = $action !== "" ? array("action" => $action, "plan_id" => $planId) : array();
        if($conversation !== "")
            $extra["conversation_id"] = $conversation;
        # crm#5118: галка «Применить автоматически» — агент исполняет план без подтверждения
        # (python2node#869). Только для вопроса; галку CRM не хранит.
        if($action === "" && isset($_POST["auto_apply"]) && $_POST["auto_apply"] === "1")
            $extra["auto_apply"] = true;
        # crm#5654: переключатель «Страж данных» — агент пропускает вопрос через стража базы.
        if($action === "" && isset($_POST["guard"]) && $_POST["guard"] === "1")
            $extra["guard"] = true;
        $context = aiAgentScreenContext(isset($_POST["context"]) ? (string)$_POST["context"] : "");
        $response = callIntegramAgent($z, $message, $attachments, $payment, $jobId, $callbackUrl, $callbackSecret, $context, $extra);
        if(!empty($response["pending"])){
            $changes = array("status" => "processing");
            if(!empty($response["agentJobId"]))
                $changes["agentJobId"] = (string)$response["agentJobId"];
            $updated = aiAgentJobUpdate($z, $jobId, $changes);
        } else {
            $updated = aiAgentJobUpdate($z, $jobId, array("status" => "done", "result" => $response, "error" => null));
        }
        $job = $updated ? $updated : aiAgentJobGet($z, $jobId);
    } catch(Exception $e) {
        $code = (int)$e->getCode();
        if($code < 400 || $code > 599)
            $code = 502;
        aiAgentJobUpdate($z, $jobId, array("status" => "error", "error" => $e->getMessage()));
        aiAgentError($e->getMessage(), $code, array("jobId" => $jobId));
    }

    if(!$job)
        $job = aiAgentJobGet($z, $jobId);
    api_dump(json_encode(array("job" => aiAgentJobPublic($job)), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "ai-agent.json");
}
# GET /{db}/ai/agent?job=ID  — статус/результат конкретной задачи.
# GET /{db}/ai/agent          — последняя задача (для восстановления при открытии
# панели). Оплата здесь не проверяется: уже готовый результат можно прочитать,
# даже если оплаченный период истёк.
function aiAgentStatusRequest($com){
    global $z;
    aiAgentRequireUser();
    # Ответ агента собран с правами того, кто спрашивал, поэтому каждый видит только
    # свои задачи (issue #839); чужая задача неотличима от несуществующей.
    $user = aiAgentCurrentUser();

    $jobId = isset($_GET["job"]) ? preg_replace('/[^a-f0-9]/i', '', (string)$_GET["job"]) : "";
    if($jobId !== ""){
        $job = aiAgentJobGet($z, $jobId);
        # python2node#866: задача кнопки, запущенной на сервере от имени другого пользователя, —
        # видна тому, кто нажал (viewer)
        if(!$job || !aiAgentJobIsOf($job, $user)){
            $btJob = aiAgentJobGet("trg:".$z, $jobId);
            $job = ($btJob && isset($btJob["viewer"]) && $btJob["viewer"] === $user) ? $btJob : null;
        }
        if(!$job)
            aiAgentError(t9n("[RU]Задача ИИ-агента не найдена[EN]AI agent job not found"), 404);
        api_dump(json_encode(array("job" => aiAgentJobPublic($job)), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "ai-agent.json");
        return;
    }

    # crm#5203: список диалогов пользователя и лента одного диалога (conversation=latest —
    # последний по времени). Диалоги лежат в файле пользователя — чужие недоступны по построению.
    if(isset($_GET["conversations"])){
        $list = aiAgentChatsList(aiAgentChatsLoad($z, $user));
        api_dump(json_encode(array("conversations" => $list), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "ai-agent.json");
        return;
    }
    $conversation = isset($_GET["conversation"]) ? strtolower(trim((string)$_GET["conversation"])) : "";
    if($conversation !== "" && !isset($_GET["latest"])){
        $chats = aiAgentChatsLoad($z, $user);
        if($conversation === "latest"){
            $list = aiAgentChatsList($chats);
            $conversation = count($list) ? $list[0]["id"] : "";
        }
        # Диалога нет — новый чат без вопросов (id выдаёт клиент), удалённый или чужой: это
        # пустая лента, а не ошибка (python2node#1059) — conversation: null.
        $chat = aiAgentChatIdValid($conversation) ? aiAgentChatsFind($chats, $conversation) : null;
        api_dump(json_encode(array("conversation" => $chat), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "ai-agent.json");
        return;
    }

    # Последняя задача; с conversation — последняя задача этого диалога.
    $job = aiAgentJobLatest($z, $user, aiAgentChatIdValid($conversation) ? $conversation : "");
    api_dump(json_encode(array("job" => $job ? aiAgentJobPublic($job) : null), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "ai-agent.json");
}
# POST /{db}/ai/agent/callback — приём результата от асинхронного ИИ-агента
# (вариант B1, см. docs/ai-agent-endpoint.md). Вызов server-to-server, без сессии
# пользователя, поэтому маршрут обрабатывается ДО Validate_Token() (см. диспетчер в
# начале файла). Аутентификация — секрет per-job (заголовок X-Agent-Secret),
# сверяемый с секретом, сохранённым в задаче при постановке. БД не требуется:
# хранилище задач файловое.
function handleAiAgentCallback($db){
    if((isset($_SERVER["REQUEST_METHOD"]) ? strtoupper((string)$_SERVER["REQUEST_METHOD"]) : "") !== "POST")
        aiAgentError(t9n("[RU]Callback ИИ-агента принимает только POST[EN]The AI agent callback accepts POST only"), 405);

    $raw = aiAgentRawInput();
    $data = (is_string($raw) && trim($raw) !== "") ? json_decode($raw, true) : null;
    if(!is_array($data))
        aiAgentError(t9n("[RU]Некорректное тело callback[EN]Invalid callback body"), 400);

    $jobId = isset($data["job_id"]) ? preg_replace('/[^a-f0-9]/i', '', (string)$data["job_id"]) : "";
    if($jobId === "")
        aiAgentError(t9n("[RU]В callback не передан job_id[EN]Callback is missing job_id"), 400);

    $store = $db;
    $job = aiAgentJobGet($db, $jobId);
    if(!$job){ # python2node#866: задача кнопки или триггера
        $job = aiAgentJobGet("trg:".$db, $jobId);
        if($job)
            $store = "trg:".$db;
    }
    # Принимаем callback только для задачи, которую сами поставили на async (есть
    # сохранённый секрет). Иначе — 404, чтобы не раскрывать существование задач.
    if(!$job || empty($job["callbackSecret"]))
        aiAgentError(t9n("[RU]Задача ИИ-агента не найдена[EN]AI agent job not found"), 404);

    # Сверка секрета (constant-time): секрет задачи либо общий секрет из конфига.
    $provided = isset($_SERVER["HTTP_X_AGENT_SECRET"]) ? (string)$_SERVER["HTTP_X_AGENT_SECRET"] : "";
    $globalSecret = aiConfigValue(array("AI_AGENT_CALLBACK_SECRET", "INTEGRAM_AGENT_CALLBACK_SECRET"));
    $okSecret = ($provided !== "" && hash_equals((string)$job["callbackSecret"], $provided))
             || ($globalSecret !== "" && $provided !== "" && hash_equals($globalSecret, $provided));
    if(!$okSecret)
        aiAgentError(t9n("[RU]Неверный секрет callback[EN]Invalid callback secret"), 403);

    # Идемпотентность: повторный callback по уже завершённой задаче — без изменений.
    $current = isset($job["status"]) ? (string)$job["status"] : "";
    if($current === "done" || $current === "error"){
        api_dump(json_encode(array("ok" => true, "status" => $current), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "ai-agent.json");
        return;
    }

    $status = isset($data["status"]) ? strtolower(trim((string)$data["status"])) : "done";
    # python2node#849: ход работы агента — клиент показывает последнюю строку, задача
    # остаётся в работе. Поздний progress по готовой задаче отсечён проверкой выше.
    if($status === "progress"){
        $progress = aiAgentProgressClean(isset($data["progress"]) ? $data["progress"] : "");
        if($progress !== "")
            aiAgentJobUpdate($store, $jobId, array("progress" => $progress));
        api_dump(json_encode(array("ok" => true, "status" => "processing"), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "ai-agent.json");
        return;
    }
    if($status === "error"){
        $error = (isset($data["error"]) && trim((string)$data["error"]) !== "")
            ? (string)$data["error"]
            : t9n("[RU]ИИ-агент завершил работу с ошибкой[EN]The AI agent finished with an error");
        aiAgentJobUpdate($store, $jobId, array("status" => "error", "error" => $error));
        api_dump(json_encode(array("ok" => true, "status" => "error"), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "ai-agent.json");
        return;
    }

    $content = isset($data["content"]) ? (string)$data["content"] : "";
    if(trim($content) === "")
        aiAgentError(t9n("[RU]В callback пустой content[EN]Callback content is empty"), 400);
    $assistant = array("content" => $content);
    $blocks = aiAgentBlocksClean(isset($data["blocks"]) ? $data["blocks"] : null);
    if($blocks)
        $assistant["blocks"] = $blocks;
    $result = array("assistant" => $assistant, "status" => "ok");
    # python2node#846: ответ с планом изменений — кнопки «Применить»/«Отменить» в чате.
    $plan = isset($data["plan"]) ? aiAgentPlanPublic($data["plan"]) : null;
    if($plan)
        $result["plan"] = $plan;
    # #5637: остаток включённого объёма / лимита вопросов — необязательно (старый агент поля не шлёт).
    $quota = aiAgentQuotaClean(isset($data["quota"]) ? $data["quota"] : null);
    if($quota)
        $result["quota"] = $quota;
    aiAgentJobUpdate($store, $jobId, array(
        "status" => "done",
        "result" => $result,
        "error" => null,
        "progress" => null
    ));
    # План принадлежит задаче, в которой агент его предложил (id плана = id той задачи).
    # Ответ на «Применить»/«Отменить» обновляет план и там, чтобы старые кнопки не ожили
    # при восстановлении ленты; чужую задачу не трогаем.
    if($plan && $plan["id"] !== $jobId){
        $origin = aiAgentJobGet($db, $plan["id"]);
        if($origin && isset($origin["result"]["plan"]) && aiAgentJobIsOf($origin, isset($job["user"]) ? $job["user"] : "")){
            $origin["result"]["plan"] = $plan;
            aiAgentJobUpdate($db, $plan["id"], array("result" => $origin["result"]));
        }
    }
    # python2node#866: ответ для записи в поле — пишется дальше по ходу запроса, после
    # подключения к БД (BtCallbackApply), от имени исполнителя задачи
    if($store !== $db && !empty($job["trigger"]["write"])){
        $GLOBALS["BT_CALLBACK"] = array("job" => $jobId);
        return;
    }
    api_dump(json_encode(array("ok" => true, "status" => "done"), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "ai-agent.json");
}
# python2node#849: структурный ответ агента. Сервер оставляет только блоки известных
# типов и ограничивает объём; поля блоков проверяет и экранирует клиент
# (js/ai-agent-chat.js renderBlocks): текст — только textContent, ссылки — только внутрь базы.
function aiAgentBlocksClean($blocks){
    if(!is_array($blocks))
        return array();
    $known = array("text" => 1, "table" => 1, "records" => 1, "actions" => 1);
    $out = array();
    foreach(array_values($blocks) as $b){
        if(is_array($b) && isset($b["type"]) && is_string($b["type"]) && isset($known[$b["type"]]))
            $out[] = $b;
        if(count($out) >= 20)
            break;
    }
    $json = json_encode($out, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    return ($json === false || strlen($json) > 200000) ? array() : $out;
}
# Строка хода работы: одна строка печатного текста, не длиннее 300 символов.
function aiAgentProgressClean($text){
    $text = is_string($text) ? $text : "";
    $text = preg_replace('/[\x00-\x1F\x7F]+/u', " ", $text);
    $text = trim(preg_replace('/ {2,}/u', " ", (string)$text));
    return mb_substr($text, 0, 300, "UTF-8");
}
# python2node#846: план из callback агента в том виде, в каком его получает клиент: id, статус, строки
# описания и доступность отмены. Команды и снимки записей остаются у агента.
function aiAgentPlanPublic($plan){
    if(!is_array($plan) || !isset($plan["id"]) || !preg_match('/^[a-z0-9]{1,64}$/i', (string)$plan["id"]))
        return null;
    $status = isset($plan["status"]) ? strtolower((string)$plan["status"]) : "";
    if(!in_array($status, array("pending", "applied", "failed", "cancelled", "undone", "expired"), true))
        return null;
    $summary = array();
    if(isset($plan["summary"]) && is_array($plan["summary"]))
        foreach(array_slice(array_values($plan["summary"]), 0, 50) as $line)
            if(is_scalar($line))
                $summary[] = mb_substr((string)$line, 0, 500);
    $out = array("id" => (string)$plan["id"], "status" => $status, "summary" => $summary, "undo" => !empty($plan["undo"]));
    foreach(array("expires_at", "undo_until") as $k)
        if(isset($plan[$k]) && is_numeric($plan[$k]))
            $out[$k] = (int)$plan[$k];
    return $out;
}
# Абсолютный HTTPS-URL callback для текущей базы. По умолчанию строится из Host
# запроса; можно переопределить за прокси через AI_AGENT_CALLBACK_BASE_URL.
# Сырое тело запроса (вынесено отдельно, чтобы callback можно было тестировать без
# реального php://input).
function aiAgentRawInput(){
    return file_get_contents("php://input");
}
function aiAgentCallbackUrl($db){
    $base = aiConfigValue(array("AI_AGENT_CALLBACK_BASE_URL", "INTEGRAM_AGENT_CALLBACK_BASE_URL"));
    if($base === ""){
        $host = isset($_SERVER["HTTP_HOST"]) ? preg_replace('/[^a-z0-9.\-:]/i', '', (string)$_SERVER["HTTP_HOST"]) : "";
        if($host === "")
            return "";
        $base = "https://".$host;
    }
    $base = rtrim($base, "/");
    return $base."/".rawurlencode((string)$db)."/ai/agent/callback";
}
function aiAgentError($message, $code=400, $extra=array()){
    header("HTTP/1.0 ".$code." ".aiChatHttpStatusText($code));
    $payload = array_merge(array("error" => $message), is_array($extra) ? $extra : array());
    api_dump(json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "ai-agent.json");
}
function collectAiAgentAttachments(){
    $attachments = array();
    if(empty($_FILES) || !isset($_FILES["files"]))
        return $attachments;
    $files = $_FILES["files"];
    $maxBytes = 10 * 1024 * 1024; # 10 МБ на файл
    $names = is_array($files["name"]) ? $files["name"] : array($files["name"]);
    $tmp = is_array($files["tmp_name"]) ? $files["tmp_name"] : array($files["tmp_name"]);
    $types = is_array($files["type"]) ? $files["type"] : array($files["type"]);
    $sizes = is_array($files["size"]) ? $files["size"] : array($files["size"]);
    $errors = is_array($files["error"]) ? $files["error"] : array($files["error"]);
    foreach($names as $i => $name){
        if(!isset($errors[$i]) || $errors[$i] !== UPLOAD_ERR_OK)
            continue;
        if(!isset($tmp[$i]) || !is_uploaded_file($tmp[$i]))
            continue;
        if((int)$sizes[$i] > $maxBytes)
            continue;
        $content = @file_get_contents($tmp[$i]);
        if($content === false)
            continue;
        $attachments[] = array(
            "name" => (string)$name,
            "type" => (string)$types[$i],
            "size" => (int)$sizes[$i],
            "content" => base64_encode($content)
        );
    }
    return $attachments;
}
function checkAiAgentPayment($db){
    # Issue #5117: ИИ-агент открыт всем без оплаты. Требование оплаты c2ai включается
    # константой или переменной окружения AI_AGENT_PAYMENT_REQUIRED=1.
    if(aiConfigValue(array("AI_AGENT_PAYMENT_REQUIRED")) !== "1")
        return array("ok" => true, "status" => "free", "message" => "", "payUrl" => "",
            "amount" => 0, "paidAt" => 0, "paidUntil" => 0);
    $safeDb = preg_replace('/[^a-z0-9_]/i', '', (string)$db);
    return evaluateAiAgentPayment(aiAgentPaymentRaw($safeDb), $safeDb);
}
# Сырой ответ проверки оплаты c2ai: кеш на AI_AGENT_PAYMENT_CACHE_TTL (1 час), иначе запрос. Один путь
# и для решения о доступе, и для объёма ИИ, включённого в оплату (#5633).
function aiAgentPaymentRaw($safeDb){
    $ttl = (int)aiConfigValue(array("AI_AGENT_PAYMENT_CACHE_TTL"));
    if($ttl <= 0)
        $ttl = 3600; # кеш на 1 час
    $cacheFile = sys_get_temp_dir()."/ai_agent_pay_".$safeDb.".json";
    $raw = false;
    if($safeDb !== "" && is_readable($cacheFile) && (time() - filemtime($cacheFile) < $ttl)){
        $cached = @file_get_contents($cacheFile);
        if($cached !== false && trim((string)$cached) !== "")
            $raw = $cached;
    }
    if($raw === false){
        $fetched = fetchAiAgentPaymentReport($safeDb);
        if($fetched !== false){
            $raw = $fetched;
            if($safeDb !== "")
                @file_put_contents($cacheFile, $raw);
        }
    }
    return $raw;
}
# ИИ, включённый в оплату базы (#5633): 10% суммы оплаты c2ai (5950 / 12500 ₽) в единицах по цене
# billingAiUnitPrice(). Нет действительной оплаты — 0. Не зависит от AI_AGENT_PAYMENT_REQUIRED
# и на решение о доступе не влияет.
function aiAgentIncludedUnits($db){
    $safeDb = preg_replace('/[^a-z0-9_]/i', '', (string)$db);
    $pay = evaluateAiAgentPayment(aiAgentPaymentRaw($safeDb), $safeDb);
    if($pay["status"] !== "active" || $pay["amount"] <= 0)
        return 0;
    return (int)floor(round(0.10 * $pay["amount"] / (float)billingAiUnitPrice(), 6));
}
# Расход ИИ базы в единицах — ord строки-счётчика BILLING_AI_TOKENS_TYPE записи базы в my
# (та же выборка, что в billingCounterAdd, только чтение). Нет строки — 0; ошибка — NULL.
function billingAiUnitsUsed($connection, $db){
    $type = (int)aiConfigValue(array("BILLING_AI_TOKENS_TYPE"));
    if($type <= 0 || empty($connection))
        return NULL;
    $db = mysqli_real_escape_string($connection, (string)$db);
    $res = @mysqli_query($connection, "SELECT c.ord FROM my c JOIN my db ON c.up=db.id"
        ." WHERE db.t=".DATABASE." AND db.val='$db' AND c.t=$type LIMIT 1");
    if(!$res)
        return NULL;
    $row = mysqli_fetch_assoc($res);
    return is_array($row) ? (int)$row["ord"] : 0;
}
# Остаток включённого в оплату объёма базы, ед. (#5637): int >= 0 (0 — исчерпан). Нет включённого
# объёма или расход неизвестен (ошибка чтения) — FALSE: агент применит лимит, ai_included_left не шлём.
function aiAgentIncluded($connection, $db){
    try {
        $included = aiAgentIncludedUnits($db);
        if($included <= 0)
            return FALSE;
        $used = billingAiUnitsUsed($connection, $db);
        return $used === NULL ? FALSE : max(0, $included - $used);
    } catch(Throwable $e) {   # сбой учёта не ломает чат
        return FALSE;
    }
}
# quota из callback агента (#5637): included_left / rate_limit / rate_left — int >= 0 или null,
# rate_reset — строка ISO-8601 до 40 символов или null. Всё прочее — null; нет валидных полей — null.
function aiAgentQuotaClean($q){
    if(!is_array($q))
        return null;
    $out = array();
    foreach(array("included_left", "rate_limit", "rate_left") as $k)
        $out[$k] = (isset($q[$k]) && is_int($q[$k]) && $q[$k] >= 0) ? $q[$k] : null;
    $out["rate_reset"] = (isset($q["rate_reset"]) && is_string($q["rate_reset"]) && strlen($q["rate_reset"]) <= 40
        && preg_match('/^\d{4}-\d{2}-\d{2}T[0-9:.]+(Z|[+-]\d{2}:?\d{2})?$/', $q["rate_reset"]))
        ? $q["rate_reset"] : null;
    foreach($out as $v)
        if($v !== null)
            return $out;
    return null;
}
# Включённый объём ИИ по базам пользователя (#5637, для ЛК): только базы, у которых up = user.
# {база: ед.}; гость / нечисловой id — пусто.
function aiIncludedUnitsMap($connection, $userId){
    $userId = (is_int($userId) || (is_string($userId) && ctype_digit($userId))) ? (int)$userId : 0;
    if($userId <= 0 || empty($connection))
        return array();
    $res = @mysqli_query($connection, "SELECT db.val FROM my db WHERE db.up=$userId AND db.t=".DATABASE);
    $out = array();
    if($res)
        while($row = mysqli_fetch_assoc($res))
            $out[(string)$row["val"]] = aiAgentIncludedUnits($row["val"]);
    return $out;
}
function fetchAiAgentPaymentReport($db){
    # Issue #3404: срок действия оплаты берётся напрямую из базы ($connection)
    # SQL-запросом, а не из HTTP-отчёта 237290. HTTP-путь сохранён как опция
    # обратной совместимости — он используется только если задан
    # AI_AGENT_PAYMENT_REPORT_URL.
    $base = aiConfigValue(array("AI_AGENT_PAYMENT_REPORT_URL"));
    if($base !== "")
        return fetchAiAgentPaymentReportHttp($base, $db);
    return fetchAiAgentPaymentReportSql($db);
}
# Строит SQL-запрос проверки оплаты, подставляя имя базы вместо плейсхолдера
# {имя БД}. Имя экранируется ($connection при наличии, иначе addslashes), что
# делает функцию тестируемой без подключения к БД.
function buildAiAgentPaymentSql($db, $connection=null){
    $name = ($connection !== null && $connection !== false)
        ? mysqli_real_escape_string($connection, (string)$db)
        : addslashes((string)$db);
    return "SELECT  a967.val as 'Paid',a957.val as 'Payment'\n"
        ."FROM my a957\n"
        ."   LEFT JOIN my a967 ON a967.up=a957.id AND a967.t=967\n"
        ."   LEFT JOIN my a1085 ON a1085.up=a957.id AND a1085.t=1085\n"
        ."  LEFT JOIN (SELECT a18.id,a18.id a18_id\n"
        ."  FROM my a18\n"
        ."    WHERE a18.t=18\n"
        ."    ) a18 ON a957.up=a18.id\n"
        ."  LEFT JOIN (SELECT a271.up,a271.val a271_val\n"
        ."  FROM my a271\n"
        ."    WHERE a271.t=271\n"
        ."    ) a271 ON a271.up=a18_id\n"
        ."WHERE a957.up!=0 AND a957.t!=a957.up AND length(a957.val)!=0 AND a957.t=957  AND a271_val ='".$name."'    AND a1085.val ='c2ai'     \n"
        ."ORDER BY a967.val DESC LIMIT 1";
}
# Выполняет SQL-проверку оплаты к $connection. Возвращает JSON-строку в том же
# формате, что и прежний отчёт (массив строк с ключами Paid/Payment), чтобы
# evaluateAiAgentPayment() и кеширование работали без изменений. При ошибке
# подключения/запроса — false (не кешируется), при отсутствии оплаты — "[]".
function fetchAiAgentPaymentReportSql($db){
    global $connection;
    if(empty($connection))
        return false;
    $sql = buildAiAgentPaymentSql($db, $connection);
    $result = @mysqli_query($connection, $sql);
    if(!$result)
        return false;
    $row = mysqli_fetch_assoc($result);
    if(is_object($result) && function_exists("mysqli_free_result"))
        @mysqli_free_result($result);
    return json_encode(is_array($row) ? array($row) : array(), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
}
function fetchAiAgentPaymentReportHttp($base, $db){
    # GET https://ideav.ru/my/report/237290?JSON_KV&FR_DB={db} — срок действия оплаты.
    $url = $base.rawurlencode((string)$db);
    if(!function_exists("curl_init")){
        $ctx = stream_context_create(array("http" => array("method" => "GET", "timeout" => 8)));
        $raw = @file_get_contents($url, false, $ctx);
        return $raw === false ? false : $raw;
    }
    $ch = curl_init($url);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_HEADER, false);
    curl_setopt($ch, CURLOPT_FOLLOWLOCATION, true);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 5);
    curl_setopt($ch, CURLOPT_TIMEOUT, 8);
    $raw = curl_exec($ch);
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    if($raw === false || $httpCode < 200 || $httpCode >= 300)
        return false;
    return $raw;
}
function evaluateAiAgentPayment($raw, $db){
    $payUrl = aiConfigValue(array("AI_AGENT_PAY_URL"));
    if($payUrl === "")
        $payUrl = "https://ideav.ru/my/";
    $result = array(
        "ok" => false,
        "status" => "unknown",
        "message" => "",
        "payUrl" => $payUrl,
        "amount" => 0,
        "paidAt" => 0,
        "paidUntil" => 0
    );
    $notPaidMessage = t9n("[RU]Доступ к ИИ-агенту не оплачен. Оплатите доступ, чтобы продолжить.[EN]Access to the AI agent is not paid. Please pay to continue.")." ".$payUrl;
    $data = is_string($raw) && trim($raw) !== "" ? json_decode($raw, true) : null;
    $row = (is_array($data) && isset($data[0]) && is_array($data[0])) ? $data[0] : null;
    if(!$row || !isset($row["Paid"]) || trim((string)$row["Paid"]) === ""){
        $result["status"] = "not_paid";
        $result["message"] = $notPaidMessage;
        return $result;
    }
    $paidAt = (int)$row["Paid"];
    $amount = isset($row["Payment"]) ? (float)$row["Payment"] : 0;
    $result["paidAt"] = $paidAt;
    $result["amount"] = $amount;
    # Сумма должна быть 5950 или 12500.
    $validAmount = (abs($amount - 5950) < 0.01 || abs($amount - 12500) < 0.01);
    if(!$validAmount){
        $result["status"] = "not_paid";
        $result["message"] = $notPaidMessage;
        return $result;
    }
    # Дата не старше месяца.
    $monthAgo = time() - 31 * 24 * 3600;
    if($paidAt < $monthAgo && FALSE){
        $result["status"] = "expired";
        $result["message"] = t9n("[RU]Оплаченный период использования ИИ-агента истёк. Продлите оплату, чтобы продолжить.[EN]Your paid AI agent period has expired. Please renew the payment to continue.")." ".$payUrl;
        return $result;
    }
    $result["ok"] = true;
    $result["status"] = "active";
    $result["paidUntil"] = $paidAt + 31 * 24 * 3600;
    return $result;
}
# python2node#847: контекст экрана из js/ai-agent-chat.js (JSON в поле context) — где сейчас
# пользователь. Пропускаются только известные поля: числа — положительные, строки — в одну
# строку с обрезкой. Нет контекста, главная страница или мусор — null, запрос агенту прежний.
function aiAgentScreenContext($raw){
    $src = json_decode((string)$raw, true);
    if(!is_array($src))
        return null;
    $page = isset($src["page"]) && is_string($src["page"]) ? $src["page"] : "";
    if(!in_array($page, array("object", "table", "report", "workplace", "dir_admin"), true))
        return null;
    $line = function($v, $max){
        if(!is_string($v) && !is_int($v) && !is_float($v))
            return "";
        return mb_substr(trim(preg_replace('/\s+/u', " ", (string)$v)), 0, $max, "UTF-8");
    };
    $ctx = array("page" => $page);
    foreach(array("table_id", "object_id", "report_id") as $k)
        if(isset($src[$k]) && is_scalar($src[$k]) && preg_match('/^\d{1,12}$/', (string)$src[$k]) && (int)$src[$k] > 0)
            $ctx[$k] = (int)$src[$k];
    if(isset($src["filters"]) && is_array($src["filters"])){
        $filters = array();
        foreach($src["filters"] as $k => $v){
            if(count($filters) >= 20)
                break;
            if(preg_match('/^(F|FR|TO)_\w{1,64}$/u', (string)$k) && (is_string($v) || is_int($v) || is_float($v)))
                $filters[(string)$k] = $line($v, 200);
        }
        if(count($filters))
            $ctx["filters"] = $filters;
    }
    if(isset($src["selection"]) && is_array($src["selection"])){
        $ids = array();
        foreach($src["selection"] as $v)
            if(is_scalar($v) && preg_match('/^\d{1,12}$/', (string)$v) && (int)$v > 0 && !in_array((int)$v, $ids, true) && count($ids) < 50)
                $ids[] = (int)$v;
        if(count($ids))
            $ctx["selection"] = $ids;
    }
    foreach(array("url" => 500, "label" => 120, "workplace" => 64) as $k => $max){
        $v = isset($src[$k]) ? $line($src[$k], $max) : "";
        if($v !== "" && ($k !== "url" || $v[0] === "/"))
            $ctx[$k] = $v;
    }
    # python2node#1252: скрипты страницы — только статика своей базы /download/<база>/…js
    # (без ?версии и ..), до 10 штук: агент читает по ним алгоритм кнопок.
    if(isset($src["scripts"]) && is_array($src["scripts"])){
        $scripts = array();
        foreach($src["scripts"] as $v){
            if(!is_string($v) || count($scripts) >= 10)
                continue;
            $p = preg_replace('/[?#].*$/s', "", trim($v));
            if(preg_match('~^/download/[A-Za-z0-9_]{1,64}/(?:[A-Za-z0-9_.-]{1,100}/){0,4}[A-Za-z0-9_.-]{1,100}\.js$~', $p)
                    && !preg_match('~/\.{1,2}/~', $p) && !in_array($p, $scripts, true))
                $scripts[] = $p;
        }
        if(count($scripts))
            $ctx["scripts"] = $scripts;
    }
    # crm#5113: экран рабочего места — плоский объект: строки (text — до 3000 символов),
    # числа, логические, списки скаляров до 30. Не больше 20 полей и 6000 символов JSON.
    if($page === "workplace" && isset($src["screen"]) && is_array($src["screen"])){
        $scalar = function($v, $max) use ($line){
            if(is_bool($v))
                return $v;
            if(is_int($v) || (is_float($v) && is_finite($v)))
                return $v;
            if(!is_string($v))
                return null;
            $s = $line($v, $max);
            return $s === "" ? null : $s;
        };
        $screen = array();
        foreach($src["screen"] as $k => $v){
            if(count($screen) >= 20)
                break;
            if(!is_string($k) || !preg_match('/^[a-z][a-z0-9_]{0,39}$/', $k))
                continue;
            if(is_array($v)){
                $list = array();
                foreach($v as $item){
                    $c = is_array($item) ? null : $scalar($item, 200);
                    if($c !== null && count($list) < 30)
                        $list[] = $c;
                }
                if(count($list))
                    $screen[$k] = $list;
            }else{
                $c = $scalar($v, $k === "text" ? 3000 : 200);
                if($c !== null)
                    $screen[$k] = $c;
            }
        }
        $size = function() use (&$screen){ return mb_strlen((string)json_encode($screen, JSON_UNESCAPED_UNICODE), "UTF-8"); };
        if(isset($screen["text"]) && is_string($screen["text"]) && $size() > 6000){
            $screen["text"] = mb_substr($screen["text"], 0, max(0, mb_strlen($screen["text"], "UTF-8") - ($size() - 6000)), "UTF-8");
            if($screen["text"] === "")
                unset($screen["text"]);
        }
        while(count($screen) && $size() > 6000){
            $longest = null;
            foreach($screen as $k => $v)
                if(is_array($v) && ($longest === null || count($v) > count($screen[$longest])))
                    $longest = $k;
            if($longest === null){
                $screen = array();
                break;
            }
            array_pop($screen[$longest]);
            if(!count($screen[$longest]))
                unset($screen[$longest]);
        }
        if(count($screen))
            $ctx["screen"] = $screen;
    }
    return $ctx;
}
function callIntegramAgent($db, $message, $attachments, $payment, $jobId="", $callbackUrl="", $callbackSecret="", $context=null, $extra=array()){
    # Отправка данных фиксированному ИИ-агенту (см. docs/ai-agent-endpoint.md).
    # Endpoint берётся из конфигурации; при его отсутствии возвращается подтверждение
    # готовности без вызова. $jobId/$callbackUrl/$callbackSecret включают async-режим
    # (вариант B1): агент может ответить 202 {status:queued} и прислать результат в
    # callback вместо синхронного content.
    $endpoint = aiConfigValue(array("INTEGRAM_AGENT_ENDPOINT", "AI_AGENT_ENDPOINT"));
    $paymentInfo = array("status" => $payment["status"], "paidUntil" => $payment["paidUntil"]);
    if($endpoint === ""){
        $names = array();
        foreach($attachments as $a)
            $names[] = $a["name"];
        $note = count($names)
            ? " ".t9n("[RU]Получены вложения[EN]Attachments received").": ".implode(", ", $names)."."
            : "";
        return array(
            "assistant" => array(
                "content" => t9n("[RU]ИИ-агент готов к работе, оплата подтверждена. Подключение к API ИИ-агента будет добавлено в следующем тикете.[EN]The AI agent is ready and the payment is confirmed. The AI agent API connection will be added in the next ticket.").$note
            ),
            "status" => "pending_api",
            "payment" => $paymentInfo
        );
    }
    validateAiProviderEndpoint($endpoint);
    # "user" — тот, кто пишет в чат (любой вошедший пользователь базы), "token" — его
    # токен в этой базе: агент работает под ним и наследует ровно его права (issue #839).
    $request = array(
        "db" => $db,
        "user" => isset($GLOBALS["GLOBAL_VARS"]["user"]) ? $GLOBALS["GLOBAL_VARS"]["user"] : "",
        "token" => isset($GLOBALS["GLOBAL_VARS"]["token"]) ? (string)$GLOBALS["GLOBAL_VARS"]["token"] : "",
        "message" => $message,
        "attachments" => $attachments
    );
    # Токен ядра для задачника (issue #5131): короткий RS256-JWT доверенного издателя CRM
    # {username, iss, aud = база, iat, exp}; ядро проверяет его публичным ключом
    # (CRM_JWT_PUBLIC_KEY). Ключа нет или он не читается — поля нет, поведение прежнее.
    $coreKey = aiConfigValue(array("CORE_JWT_PRIVATE_KEY"));
    if($coreKey !== "" && $request["user"] !== ""){
        $coreKey = openssl_pkey_get_private(str_replace("\\n", "\n", $coreKey));
        if($coreKey){
            $ttl = (int)aiConfigValue(array("CORE_JWT_TTL"));
            if($ttl <= 0 || $ttl > 900)
                $ttl = 900;
            $iss = aiConfigValue(array("CORE_JWT_ISS"));
            $now = time();
            $b64 = function($s){ return rtrim(strtr(base64_encode($s), "+/", "-_"), "="); };
            $jwt = $b64(json_encode(array("alg" => "RS256", "typ" => "JWT")))
                .".".$b64(json_encode(array("username" => (string)$request["user"], "iss" => $iss !== "" ? $iss : "crm",
                    "aud" => $db, "iat" => $now, "exp" => $now + $ttl), JSON_UNESCAPED_UNICODE));
            if(openssl_sign($jwt, $signature, $coreKey, OPENSSL_ALGO_SHA256))
                $request["core_token"] = $jwt.".".$b64($signature);
        }
    }
    # python2node#1242: в «Настройке» задан адрес своей модели (crm#5498). Агент читает её правами
    # пользователя и без доступа к 269 её не увидит — флаг даёт ему сказать, что модель не
    # применена. Сам ключ не передаётся.
    # Харнессы experiments/ гоняют callIntegramAgent без БД (нет Exec_sql) — там флага нет.
    if(function_exists("Exec_sql") && function_exists("aiAgentSettingRows")){
        $llm = aiAgentSettingsFromRows(aiAgentSettingRows());
        if($llm["url"] !== "")
            $request["llm_configured"] = true;
    }
    # Где сейчас пользователь (python2node#847); без контекста поле не передаётся.
    if(is_array($context) && count($context))
        $request["context"] = $context;
    # python2node#846: действие над планом агента (action = apply|cancel|undo, plan_id).
    if(is_array($extra))
        foreach($extra as $k => $v)
            $request[$k] = $v;
    # #5633: объём ИИ, включённый в оплату базы, не исчерпан — агент не режет запросы лимитом на пользователя.
    global $connection;
    # #5637: ai_included_left — остаток, ед.; только если объём есть и расход известен.
    $left = aiAgentIncluded($connection, $db);
    if($left !== FALSE && $left !== NULL){
        $request["ai_included_left"] = (int)$left;
        if($left > 0)
            $request["ai_included"] = true;
    }
    # Async-режим (вариант B1): сообщаем агенту, куда вернуть результат. Для
    # синхронного агента поля безвредны — он их игнорирует и отвечает content сразу.
    if($jobId !== "" && $callbackUrl !== ""){
        $request["job_id"] = $jobId;
        $request["callback_url"] = $callbackUrl;
        $request["callback_secret"] = $callbackSecret;
    }
    $headers = array("Content-Type: application/json; charset=UTF-8", "Accept: application/json", "User-Agent: Integram AI Agent");
    $token = aiConfigValue(array("INTEGRAM_AGENT_TOKEN", "AI_AGENT_TOKEN"));
    if($token !== "")
        $headers[] = "Authorization: Bearer ".$token;
    # Таймаут агент-вызова настраивается отдельно от обычного ИИ-чата (issue #3399):
    # job агента с тул-коллами бывает дольше 60 c. Дефолт — прежние 60 c, верхняя
    # граница 600 c, чтобы не подвесить php-fpm. Учитывать также max_execution_time /
    # request_terminate_timeout / fastcgi_read_timeout на сервере.
    $agentTimeout = (int)aiConfigValue(array("AI_AGENT_TIMEOUT", "INTEGRAM_AGENT_TIMEOUT"));
    if($agentTimeout <= 0)
        $agentTimeout = 60;
    if($agentTimeout > 600)
        $agentTimeout = 600;
    $raw = aiChatPostJson($endpoint, $request, $headers, $agentTimeout);
    $decoded = json_decode($raw, true);
    # Async-ack (вариант B1): агент принял задачу в очередь и вернёт результат в
    # callback. Тело не трактуем как ответ — задача остаётся processing до callback.
    $ackStatus = (is_array($decoded) && isset($decoded["status"])) ? strtolower(trim((string)$decoded["status"])) : "";
    if(in_array($ackStatus, array("queued", "processing", "accepted", "pending"), true)){
        return array(
            "pending" => true,
            "status" => $ackStatus,
            "agentJobId" => (is_array($decoded) && isset($decoded["job_id"])) ? (string)$decoded["job_id"] : "",
            "payment" => $paymentInfo
        );
    }
    # Синхронный ответ (вариант A) — извлекаем content.
    $content = extractAiProviderContent($decoded, $raw);
    if(trim($content) === "")
        throw new Exception(t9n("[RU]ИИ-агент вернул пустой ответ[EN]The AI agent returned an empty response"), 502);
    return array(
        "assistant" => array("content" => $content),
        "status" => "ok",
        "payment" => $paymentInfo
    );
}
# ============================================================
# Issue #3410: серверное хранилище задач ИИ-агента.
#
# Задача (job) запоминается в JSON-файле во временной директории сервера, ключ —
# имя базы (как и кеш оплаты из #3404). Это даёт:
#   • индикатор «агент думает», пока задача в работе;
#   • сохранность результата, если пользователь закрыл вкладку — он подхватывается
#     при повторном открытии панели, в т.ч. из ДРУГОГО браузера (состояние лежит
#     на сервере, а не в localStorage);
#   • устойчивость к таймауту сервера (30–60 c): запрос сохраняется до обработки.
# Хранилище — файл на базу; задача помнит автора (user), и каждый пользователь
# видит только свои задачи (aiAgentStatusRequest, issue #839).
# Пер-база храним последние AI_AGENT_JOBS_MAX задач не старше AI_AGENT_JOBS_TTL.
# ============================================================
# Константы AI_AGENT_JOBS_MAX, AI_AGENT_JOBS_TTL — в начале файла (до маршрута callback).

function aiAgentJobsFile($db){
    # "trg:<база>" — задачи кнопок и триггеров (python2node#866), отдельный файл: не вытесняют задачи чата
    if(strncmp((string)$db, "trg:", 4) === 0){
        $safeDb = preg_replace('/[^a-z0-9_]/i', '', substr((string)$db, 4));
        return $safeDb === "" ? "" : sys_get_temp_dir()."/ai_agent_trigger_jobs_".$safeDb.".json";
    }
    $safeDb = preg_replace('/[^a-z0-9_]/i', '', (string)$db);
    if($safeDb === "")
        return "";
    return sys_get_temp_dir()."/ai_agent_jobs_".$safeDb.".json";
}
function aiAgentJobId(){
    if(function_exists("random_bytes")){
        try { return bin2hex(random_bytes(16)); } catch(Exception $e) {}
    }
    return md5(uniqid((string)mt_rand(), true));
}
function aiAgentJobNew($message, $attachmentNames, $now, $user="", $conversation=""){
    $names = is_array($attachmentNames) ? array_values(array_map("strval", $attachmentNames)) : array();
    $job = array(
        "id" => aiAgentJobId(),
        "user" => strtolower((string)$user),
        "createdAt" => (int)$now,
        "updatedAt" => (int)$now,
        "status" => "queued",
        "message" => (string)$message,
        "attachments" => $names,
        "result" => null,
        "error" => null
    );
    if((string)$conversation !== "")
        $job["conversation"] = (string)$conversation;   # crm#5203: диалог, в ленту которого идёт задача
    return $job;
}
# --- Чистые операции над списком задач (тестируются без файловой системы) ---
function aiAgentJobsAppend($jobs, $job, $max){
    $jobs = is_array($jobs) ? array_values($jobs) : array();
    $jobs[] = $job;
    $max = (int)$max > 0 ? (int)$max : 1;
    if(count($jobs) > $max)
        $jobs = array_slice($jobs, count($jobs) - $max);
    return array_values($jobs);
}
function aiAgentJobsFind($jobs, $id){
    if(!is_array($jobs) || (string)$id === "")
        return null;
    foreach($jobs as $job)
        if(is_array($job) && isset($job["id"]) && $job["id"] === $id)
            return $job;
    return null;
}
# Задача пользователя $user? Задачи без поля user (созданные до issue #839) — ничьи.
function aiAgentJobIsOf($job, $user){
    return is_array($job) && isset($job["user"]) && (string)$user !== ""
        && (string)$job["user"] === strtolower((string)$user);
}
# $user === null — последняя задача базы, иначе последняя задача этого пользователя.
function aiAgentJobsLatest($jobs, $user=null){
    if(!is_array($jobs))
        return null;
    $latest = null;
    foreach($jobs as $job){
        if(!is_array($job) || !isset($job["createdAt"]))
            continue;
        if($user !== null && !aiAgentJobIsOf($job, $user))
            continue;
        if($latest === null || (int)$job["createdAt"] >= (int)$latest["createdAt"])
            $latest = $job;
    }
    return $latest;
}
function aiAgentJobsPrune($jobs, $now, $ttl){
    if(!is_array($jobs))
        return array();
    $ttl = (int)$ttl;
    $kept = array();
    foreach($jobs as $job){
        if(!is_array($job) || !isset($job["createdAt"]))
            continue;
        if($ttl > 0 && ((int)$now - (int)$job["createdAt"]) > $ttl)
            continue;
        $kept[] = $job;
    }
    return array_values($kept);
}
function aiAgentJobsApplyChanges($job, $changes, $now){
    if(!is_array($job))
        return $job;
    if(is_array($changes))
        foreach($changes as $k => $v)
            $job[$k] = $v;
    $job["updatedAt"] = (int)$now;
    return $job;
}
function aiAgentJobsReplace($jobs, $id, $newJob){
    $out = array();
    foreach($jobs as $job){
        if(is_array($job) && isset($job["id"]) && $job["id"] === $id)
            $out[] = $newJob;
        else
            $out[] = $job;
    }
    return array_values($out);
}
# Публичное представление задачи для клиента — без внутренних полей. Результат
# отдаётся только для завершённой задачи.
function aiAgentJobPublic($job){
    if(!is_array($job))
        return null;
    $status = isset($job["status"]) ? (string)$job["status"] : "unknown";
    $result = ($status === "done" && isset($job["result"])) ? $job["result"] : null;
    return array(
        "id" => isset($job["id"]) ? (string)$job["id"] : "",
        "status" => $status,
        "createdAt" => isset($job["createdAt"]) ? (int)$job["createdAt"] : 0,
        "updatedAt" => isset($job["updatedAt"]) ? (int)$job["updatedAt"] : 0,
        "message" => isset($job["message"]) ? (string)$job["message"] : "",
        "attachments" => (isset($job["attachments"]) && is_array($job["attachments"])) ? array_values($job["attachments"]) : array(),
        "result" => $result,
        "error" => isset($job["error"]) ? $job["error"] : null,
        # python2node#849: последняя строка хода работы — пока задача не завершена.
        "progress" => (($status === "processing" || $status === "queued") && !empty($job["progress"])) ? (string)$job["progress"] : null,
        # #5637: остаток включённого объёма / лимита вопросов (только у готовой задачи, у старого агента — null)
        "quota" => (is_array($result) && isset($result["quota"]) && is_array($result["quota"])) ? $result["quota"] : null
    );
}
function aiAgentJobsEncode($jobs){
    return json_encode(array("jobs" => array_values($jobs)), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
}
function aiAgentJobsDecode($raw){
    $data = (is_string($raw) && trim($raw) !== "") ? json_decode($raw, true) : null;
    if(is_array($data) && isset($data["jobs"]) && is_array($data["jobs"]))
        return array_values($data["jobs"]);
    return array();
}
# --- Файловые обёртки (эксклюзивная блокировка на чтение-модификацию-запись) ---
function aiAgentJobsLoadRaw($db){
    $path = aiAgentJobsFile($db);
    if($path === "" || !is_readable($path))
        return array();
    $raw = @file_get_contents($path);
    return aiAgentJobsDecode($raw === false ? "" : $raw);
}
# $mutator(array $jobs): array — должен вернуть array($newJobs, $return).
function aiAgentJobsMutate($db, $mutator){
    $path = aiAgentJobsFile($db);
    if($path === "")
        return null;
    $fp = @fopen($path, "c+");
    if(!$fp){
        $jobs = aiAgentJobsLoadRaw($db);
        list($jobs, $ret) = $mutator($jobs);
        @file_put_contents($path, aiAgentJobsEncode($jobs));
        return $ret;
    }
    @flock($fp, LOCK_EX);
    $raw = stream_get_contents($fp);
    $jobs = aiAgentJobsDecode($raw === false ? "" : $raw);
    list($jobs, $ret) = $mutator($jobs);
    @ftruncate($fp, 0);
    @rewind($fp);
    @fwrite($fp, aiAgentJobsEncode($jobs));
    @fflush($fp);
    @flock($fp, LOCK_UN);
    @fclose($fp);
    return $ret;
}
function aiAgentJobCreate($db, $message, $attachmentNames, $user="", $conversation=""){
    $now = time();
    $job = aiAgentJobNew($message, $attachmentNames, $now, $user, $conversation);
    aiAgentJobsMutate($db, function($jobs) use ($job, $now){
        $jobs = aiAgentJobsPrune($jobs, $now, AI_AGENT_JOBS_TTL);
        $jobs = aiAgentJobsAppend($jobs, $job, AI_AGENT_JOBS_MAX);
        return array($jobs, null);
    });
    return $job;
}
function aiAgentJobUpdate($db, $id, $changes){
    $now = time();
    $job = aiAgentJobsMutate($db, function($jobs) use ($id, $changes, $now){
        $job = aiAgentJobsFind($jobs, $id);
        if(!$job)
            return array($jobs, null);
        $job = aiAgentJobsApplyChanges($job, $changes, $now);
        $jobs = aiAgentJobsReplace($jobs, $id, $job);
        return array($jobs, $job);
    });
    # crm#5203: состояние задачи диалога копируется в его ленту — история живёт дольше задач
    # (AI_AGENT_JOBS_TTL). Ход работы (progress) в историю не пишется.
    if(is_array($job) && !empty($job["conversation"]) && is_array($changes)
        && (array_key_exists("status", $changes) || array_key_exists("result", $changes) || array_key_exists("error", $changes)))
        aiAgentChatSaveTurn($db, $job);
    return $job;
}
function aiAgentJobGet($db, $id){
    return aiAgentJobsFind(aiAgentJobsLoadRaw($db), $id);
}
function aiAgentJobLatest($db, $user=null, $conversation=""){
    $jobs = aiAgentJobsPrune(aiAgentJobsLoadRaw($db), time(), AI_AGENT_JOBS_TTL);
    if((string)$conversation !== "")
        $jobs = array_values(array_filter($jobs, function($job) use ($conversation){
            return is_array($job) && isset($job["conversation"]) && $job["conversation"] === $conversation;
        }));
    return aiAgentJobsLatest($jobs, $user);
}
# ============================================================
# crm#5203: история диалогов ИИ-чата.
#
# У пользователя базы несколько диалогов с агентом, у каждого — своя лента. Лента — ходы
# (вопрос + ответ), каждый ход — публичный снимок задачи (aiAgentJobPublic), поэтому клиент
# рисует историю тем же кодом, что и ответ на опрос. Хранилище — JSON-файл на пару (база,
# пользователь) в LOGS_DIR/ai_chats/<база>/sha1(user).json: каталог logs закрыт от веба
# (logs/.htaccess), а время жизни истории не зависит от временного каталога и TTL задач.
# Держим AI_AGENT_CHATS_MAX последних диалогов и AI_AGENT_CHAT_TURNS_MAX ходов в каждом.
# ============================================================
# Константы AI_AGENT_CHATS_MAX, AI_AGENT_CHAT_TURNS_MAX, AI_AGENT_CHAT_TITLE_LEN — в начале
# файла (до маршрута callback).

function aiAgentChatIdValid($id){
    return is_string($id) && preg_match('/^[a-f0-9]{8,64}$/', $id) === 1;
}
function aiAgentChatsFile($db, $user){
    $safeDb = preg_replace('/[^a-z0-9_]/i', '', (string)$db);
    $user = strtolower((string)$user);
    if($safeDb === "" || $user === "")
        return "";
    $dir = (defined("LOGS_DIR") ? LOGS_DIR : sys_get_temp_dir()."/")."ai_chats/".$safeDb;
    if(!is_dir($dir))
        @mkdir($dir, 0700, true);
    return $dir."/".sha1($user).".json";
}
# Название диалога — начало первого вопроса.
function aiAgentChatTitle($message){
    $title = trim(preg_replace('/\s+/u', ' ', (string)$message));
    if($title === "")
        return t9n("[RU]Новый чат[EN]New chat");
    if(mb_strlen($title, "UTF-8") > AI_AGENT_CHAT_TITLE_LEN)
        $title = rtrim(mb_substr($title, 0, AI_AGENT_CHAT_TITLE_LEN - 1, "UTF-8"))."…";
    return $title;
}
# --- Чистые операции над списком диалогов ---
function aiAgentChatsFind($chats, $id){
    if(!is_array($chats))
        return null;
    foreach($chats as $chat)
        if(is_array($chat) && isset($chat["id"]) && $chat["id"] === $id)
            return $chat;
    return null;
}
# Ход $turn (снимок задачи) записывается в диалог $id: тот же ход заменяется, новый
# дописывается в конец. Диалога нет — создаётся с названием по первому вопросу.
function aiAgentChatsPutTurn($chats, $id, $turn, $now){
    $chat = aiAgentChatsFind($chats, $id);
    if(!$chat)
        $chat = array("id" => $id, "title" => aiAgentChatTitle(isset($turn["message"]) ? $turn["message"] : ""),
                      "createdAt" => (int)$now, "updatedAt" => (int)$now, "turns" => array());
    $turns = (isset($chat["turns"]) && is_array($chat["turns"])) ? $chat["turns"] : array();
    $found = false;
    foreach($turns as $i => $t)
        if(is_array($t) && isset($t["id"]) && $t["id"] === $turn["id"]){
            $turns[$i] = $turn;
            $found = true;
        }
    if(!$found){
        $turns[] = $turn;
        $chat["updatedAt"] = (int)$now;
    }
    if(count($turns) > AI_AGENT_CHAT_TURNS_MAX)
        $turns = array_slice($turns, count($turns) - AI_AGENT_CHAT_TURNS_MAX);
    $chat["turns"] = array_values($turns);
    $out = aiAgentChatsRemove($chats, $id);
    $out[] = $chat;
    # Лишние — самые давние по последнему вопросу.
    if(count($out) > AI_AGENT_CHATS_MAX){
        usort($out, function($a, $b){ return (int)$b["updatedAt"] - (int)$a["updatedAt"]; });
        $out = array_slice($out, 0, AI_AGENT_CHATS_MAX);
    }
    return array_values($out);
}
function aiAgentChatsRemove($chats, $id){
    $out = array();
    foreach(is_array($chats) ? $chats : array() as $c)
        if(!(is_array($c) && isset($c["id"]) && $c["id"] === $id))
            $out[] = $c;
    return $out;
}
# Список для клиента: без ходов, свежие сверху.
function aiAgentChatsList($chats){
    $list = array();
    foreach(is_array($chats) ? $chats : array() as $c){
        if(!is_array($c) || !isset($c["id"]))
            continue;
        $list[] = array(
            "id" => (string)$c["id"],
            "title" => isset($c["title"]) ? (string)$c["title"] : "",
            "createdAt" => isset($c["createdAt"]) ? (int)$c["createdAt"] : 0,
            "updatedAt" => isset($c["updatedAt"]) ? (int)$c["updatedAt"] : 0,
            "turns" => (isset($c["turns"]) && is_array($c["turns"])) ? count($c["turns"]) : 0
        );
    }
    usort($list, function($a, $b){
        return $b["updatedAt"] === $a["updatedAt"] ? $b["createdAt"] - $a["createdAt"] : $b["updatedAt"] - $a["updatedAt"];
    });
    return $list;
}
function aiAgentChatsDecode($raw){
    $data = (is_string($raw) && trim($raw) !== "") ? json_decode($raw, true) : null;
    return (is_array($data) && isset($data["chats"]) && is_array($data["chats"])) ? array_values($data["chats"]) : array();
}
# --- Файловые обёртки (эксклюзивная блокировка на чтение-модификацию-запись) ---
function aiAgentChatsLoad($db, $user){
    $path = aiAgentChatsFile($db, $user);
    if($path === "" || !is_readable($path))
        return array();
    $raw = @file_get_contents($path);
    return aiAgentChatsDecode($raw === false ? "" : $raw);
}
# $mutator(array $chats): array — должен вернуть array($newChats, $return).
function aiAgentChatsMutate($db, $user, $mutator){
    $path = aiAgentChatsFile($db, $user);
    if($path === "")
        return null;
    $fp = @fopen($path, "c+");
    if(!$fp)
        return null;
    @chmod($path, 0600);   # переписка пользователя — только владельцу процесса
    @flock($fp, LOCK_EX);
    $raw = stream_get_contents($fp);
    list($chats, $ret) = $mutator(aiAgentChatsDecode($raw === false ? "" : $raw));
    @ftruncate($fp, 0);
    @rewind($fp);
    @fwrite($fp, json_encode(array("chats" => array_values($chats)), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    @fflush($fp);
    @flock($fp, LOCK_UN);
    @fclose($fp);
    return $ret;
}
# Снимок задачи — в ленту её диалога. Задачи кнопок и триггеров ("trg:") в чат не идут.
function aiAgentChatSaveTurn($db, $job){
    if(strncmp((string)$db, "trg:", 4) === 0 || empty($job["user"])
        || !aiAgentChatIdValid(isset($job["conversation"]) ? $job["conversation"] : ""))
        return;
    $turn = aiAgentJobPublic($job);
    $turn["progress"] = null;
    $now = time();
    aiAgentChatsMutate($db, $job["user"], function($chats) use ($job, $turn, $now){
        return array(aiAgentChatsPutTurn($chats, $job["conversation"], $turn, $now), null);
    });
}
function aiAgentChatDelete($db, $user, $id){
    return (bool)aiAgentChatsMutate($db, $user, function($chats) use ($id){
        return array(aiAgentChatsRemove($chats, $id), aiAgentChatsFind($chats, $id) !== null);
    });
}
function getAiChatSettings($settings=array()){
    if(is_string($settings)){
        $decoded = json_decode($settings, true);
        return is_array($decoded) ? $decoded : array();
    }
    return is_array($settings) ? $settings : array();
}
function callAiChatProvider($payload, $settings){
    $provider = getAiProviderConfig($payload, $settings);
    $endpoint = prepareAiProviderEndpoint($provider, $settings);
    validateAiProviderEndpoint($endpoint);
    if($provider["id"] === "integram" && $provider["model"] === "auto"){
        $model = aiConfigValue(array("INTEGRAM_AI_MODEL", "AI_CHAT_DEFAULT_MODEL", "OPENAI_MODEL"));
        $provider["model"] = $model !== "" ? $model : "gpt-4.1-mini";
    }
    $token = getAiProviderToken($provider, $settings);
    if($token === ""){
        $code = $provider["tokenMode"] === "own" ? 400 : 503;
        throw new Exception(t9n("[RU]Не найден token для выбранного ИИ-сервиса[EN]No token found for the selected AI service"), $code);
    }
    if(trim($provider["model"]) === "")
        throw new Exception(t9n("[RU]Не указана модель ИИ-сервиса[EN]AI service model is not set"), 400);

    $request = array(
        "model" => $provider["model"],
        "messages" => buildAiProviderMessages($payload),
        "temperature" => 0.2
    );
    $headers = array(
        "Content-Type: application/json; charset=UTF-8",
        "Accept: application/json",
        "Authorization: Bearer ".$token,
        "User-Agent: Integram AI Chat"
    );
    $raw = aiChatPostJson($endpoint, $request, $headers);
    $decoded = json_decode($raw, true);
    $content = extractAiProviderContent($decoded, $raw);
    if(trim($content) === "")
        throw new Exception(t9n("[RU]ИИ-сервис вернул пустой ответ[EN]AI service returned an empty response"), 502);

    return array(
        "assistant" => array(
            "content" => $content,
            "raw" => $content
        ),
        "command" => array(
            "title" => getAiCommandTitleFromPayload($payload),
            "status" => t9n("[RU]Получен ответ[EN]Response received")
        ),
        "provider" => array(
            "id" => $provider["id"],
            "label" => $provider["label"],
            "model" => $provider["model"]
        ),
        "usage" => isset($decoded["usage"]) ? $decoded["usage"] : null
    );
}
function getAiProviderConfig($payload, $settings){
    $payloadProvider = isset($payload["provider"]) && is_array($payload["provider"]) ? $payload["provider"] : array();
    $id = isset($payloadProvider["id"]) ? preg_replace('/[^a-z0-9_-]/i', '', strtolower($payloadProvider["id"])) : "gemini";
    if($id === "")
        $id = "gemini";
    $settingsProfile = array();
    if(isset($settings["profiles"]) && isset($settings["profiles"][$id]) && is_array($settings["profiles"][$id]))
        $settingsProfile = $settings["profiles"][$id];
    $token = isset($settingsProfile["token"]) ? trim((string)$settingsProfile["token"]) : "";
    $provider = array_merge(getDefaultAiProviderConfig($id), $settingsProfile, $payloadProvider);
    $provider["id"] = $id;
    $provider["token"] = $token;
    $provider["label"] = isset($provider["label"]) ? (string)$provider["label"] : $id;
    $provider["endpoint"] = isset($provider["endpoint"]) ? trim((string)$provider["endpoint"]) : "";
    $provider["model"] = isset($provider["model"]) ? trim((string)$provider["model"]) : "";
    $provider["tokenMode"] = isset($provider["tokenMode"]) ? trim((string)$provider["tokenMode"]) : "own";
    $provider["chargeBalance"] = !empty($provider["chargeBalance"]);
    return $provider;
}
function getDefaultAiProviderConfig($id){
    $profiles = array(
        "gemini" => array(
            "label" => "Google Gemini",
            "endpoint" => "https://aiplatform.googleapis.com/v1/projects/{project_id}/locations/global/endpoints/openapi/chat/completions",
            "defaultProjectNumber" => "944712482341",
            "model" => "google/gemini-2.5-flash",
            "tokenMode" => "adc",
            "chargeBalance" => false
        ),
        "integram" => array(
            "label" => "Интеграм AI",
            "endpoint" => "/my/ai/chat",
            "model" => "auto",
            "tokenMode" => "rotating",
            "chargeBalance" => true
        ),
        "openai" => array(
            "label" => "ChatGPT / OpenAI",
            "endpoint" => "https://api.openai.com/v1/chat/completions",
            "model" => "gpt-4.1-mini",
            "tokenMode" => "own",
            "chargeBalance" => false
        ),
        "gigachat" => array(
            "label" => "ГигаЧат",
            "endpoint" => "https://gigachat.devices.sberbank.ru/api/v1/chat/completions",
            "model" => "GigaChat",
            "tokenMode" => "own",
            "chargeBalance" => false
        ),
        "deepseek" => array(
            "label" => "DeepSeek",
            "endpoint" => "https://api.deepseek.com/chat/completions",
            "model" => "deepseek-chat",
            "tokenMode" => "own",
            "chargeBalance" => false
        ),
        "groq" => array(
            "label" => "Groq",
            "endpoint" => "https://api.groq.com/openai/v1/chat/completions",
            "model" => "llama-3.3-70b-versatile",
            "tokenMode" => "own",
            "chargeBalance" => false
        ),
        "mistral" => array(
            "label" => "Mistral AI",
            "endpoint" => "https://api.mistral.ai/v1/chat/completions",
            "model" => "mistral-large-latest",
            "tokenMode" => "own",
            "chargeBalance" => false
        ),
        "custom" => array(
            "label" => "Другой API",
            "endpoint" => "",
            "model" => "",
            "tokenMode" => "own",
            "chargeBalance" => false
        )
    );
    return isset($profiles[$id]) ? $profiles[$id] : $profiles["custom"];
}
function prepareAiProviderEndpoint($provider, $settings){
    $endpoint = trim($provider["endpoint"]);
    if($provider["id"] === "integram" && (strpos($endpoint, "/") === 0 || $endpoint === ""))
        $endpoint = aiConfigValue(array("INTEGRAM_AI_ENDPOINT", "AI_CHAT_DEFAULT_ENDPOINT", "OPENAI_API_ENDPOINT"));
    if(strpos($endpoint, "{project_id}") !== false){
        $projectId = getAiProviderProjectId($provider, $settings);
        if($projectId === "")
            throw new Exception(t9n("[RU]Не указан Google Cloud project_id/project number для Gemini[EN]Google Cloud project_id/project number is not set for Gemini"), 503);
        $endpoint = str_replace("{project_id}", rawurlencode($projectId), $endpoint);
    }
    return $endpoint;
}
function getAiProviderProjectId($provider, $settings){
    $id = isset($provider["id"]) ? $provider["id"] : "";
    $projectKeys = array("projectId", "project_id", "googleProjectId", "projectNumber", "project_number", "googleProjectNumber");
    foreach($projectKeys as $key)
        if(isset($provider[$key]) && trim((string)$provider[$key]) !== "")
            return trim((string)$provider[$key]);
    if(isset($settings["profiles"]) && isset($settings["profiles"][$id]) && is_array($settings["profiles"][$id])){
        foreach($projectKeys as $key)
            if(isset($settings["profiles"][$id][$key]) && trim((string)$settings["profiles"][$id][$key]) !== "")
                return trim((string)$settings["profiles"][$id][$key]);
    }
    $projectId = aiConfigValue(array("GOOGLE_CLOUD_PROJECT", "GOOGLE_PROJECT_ID", "GCLOUD_PROJECT", "GCP_PROJECT", "CLOUDSDK_CORE_PROJECT", "GOOGLE_CLOUD_PROJECT_NUMBER", "GOOGLE_PROJECT_NUMBER", "GCP_PROJECT_NUMBER"));
    if($projectId !== "")
        return $projectId;
    $projectId = getGoogleApplicationDefaultProjectId(false);
    if($projectId !== "")
        return $projectId;
    $defaultProjectKeys = array("defaultProjectId", "default_project_id", "defaultGoogleProjectId", "defaultProjectNumber", "default_project_number", "defaultGoogleProjectNumber");
    foreach($defaultProjectKeys as $key)
        if(isset($provider[$key]) && trim((string)$provider[$key]) !== "")
            return trim((string)$provider[$key]);
    if(isset($settings["profiles"]) && isset($settings["profiles"][$id]) && is_array($settings["profiles"][$id])){
        foreach($defaultProjectKeys as $key)
            if(isset($settings["profiles"][$id][$key]) && trim((string)$settings["profiles"][$id][$key]) !== "")
                return trim((string)$settings["profiles"][$id][$key]);
    }
    return getGoogleMetadataProjectId();
}
function getGoogleApplicationDefaultProjectId($includeMetadata = true){
    $credentialsJson = aiConfigValue(array("GOOGLE_APPLICATION_CREDENTIALS_JSON"));
    if($credentialsJson !== ""){
        $projectId = getGoogleCredentialsProjectId(json_decode($credentialsJson, true));
        if($projectId !== "")
            return $projectId;
    }

    $credentialsPath = aiConfigValue(array("GOOGLE_APPLICATION_CREDENTIALS"));
    if($credentialsPath !== "" && is_readable($credentialsPath)){
        $projectId = getGoogleCredentialsProjectId(json_decode(file_get_contents($credentialsPath), true));
        if($projectId !== "")
            return $projectId;
    }

    if(!$includeMetadata)
        return "";
    return getGoogleMetadataProjectId();
}
function getGoogleCredentialsProjectId($credentials){
    if(!is_array($credentials))
        return "";
    foreach(array("project_id", "quota_project_id", "projectId", "project_number", "quota_project_number", "projectNumber") as $key)
        if(isset($credentials[$key]) && trim((string)$credentials[$key]) !== "")
            return trim((string)$credentials[$key]);
    return "";
}
function getGoogleMetadataProjectId(){
    if(!function_exists("curl_init"))
        return "";
    $ch = curl_init("http://metadata.google.internal/computeMetadata/v1/project/project-id");
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_HEADER, false);
    curl_setopt($ch, CURLOPT_HTTPHEADER, array("Metadata-Flavor: Google"));
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 1);
    curl_setopt($ch, CURLOPT_TIMEOUT, 2);
    $projectId = trim((string)curl_exec($ch));
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    if($httpCode < 200 || $httpCode >= 300)
        return "";
    return $projectId;
}
function validateAiProviderEndpoint($endpoint){
    if($endpoint === "")
        throw new Exception(t9n("[RU]Endpoint ИИ-сервиса не настроен[EN]AI service endpoint is not configured"), 503);
    $parts = parse_url($endpoint);
    if(!$parts || empty($parts["scheme"]) || empty($parts["host"]))
        throw new Exception(t9n("[RU]Endpoint ИИ-сервиса должен быть абсолютным HTTPS URL[EN]AI service endpoint must be an absolute HTTPS URL"), 400);
    if(strtolower($parts["scheme"]) !== "https")
        throw new Exception(t9n("[RU]Endpoint ИИ-сервиса должен использовать HTTPS[EN]AI service endpoint must use HTTPS"), 400);
    $host = strtolower($parts["host"]);
    if($host === "localhost" || $host === "127.0.0.1" || $host === "::1" || preg_match('/(^|\.)local$/', $host))
        throw new Exception(t9n("[RU]Локальный endpoint ИИ-сервиса запрещен[EN]Local AI service endpoint is forbidden"), 400);
    if(filter_var($host, FILTER_VALIDATE_IP) !== false
        && filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false)
        throw new Exception(t9n("[RU]Приватный IP endpoint ИИ-сервиса запрещен[EN]Private AI service endpoint IP is forbidden"), 400);
}
function buildAiProviderMessages($payload){
    $messages = array();
    $prompts = isset($payload["prompts"]) && is_array($payload["prompts"]) ? $payload["prompts"] : array();
    if(isset($prompts["system"]) && trim((string)$prompts["system"]) !== "")
        $messages[] = array("role" => "system", "content" => (string)$prompts["system"]);
    if(isset($prompts["command"]) && trim((string)$prompts["command"]) !== "")
        $messages[] = array("role" => "system", "content" => (string)$prompts["command"]);
    if(isset($payload["context"]) && is_array($payload["context"]))
        $messages[] = array("role" => "system", "content" => "Контекст Integram: ".json_encode($payload["context"], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));

    foreach($payload["messages"] as $message){
        if(!is_array($message) || !isset($message["content"]))
            continue;
        $role = isset($message["role"]) ? (string)$message["role"] : "user";
        if(!in_array($role, array("user", "assistant", "system"), true))
            $role = "user";
        $content = trim((string)$message["content"]);
        if($content !== "")
            $messages[] = array("role" => $role, "content" => mb_substr($content, 0, 12000));
    }
    return $messages;
}
function aiChatPostJson($endpoint, $request, $headers, $timeout=60){
    if(!function_exists("curl_init"))
        throw new Exception(t9n("[RU]PHP cURL недоступен для ИИ-запросов[EN]PHP cURL is not available for AI requests"), 503);
    $ch = curl_init($endpoint);
    curl_setopt($ch, CURLOPT_POST, 1);
    curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($request, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_HEADER, false);
    curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    $timeout = (int)$timeout;
    if($timeout <= 0)
        $timeout = 60;
    # Ответ ИИ ждём до $timeout секунд — под это поднимаем предел времени запроса,
    # иначе PHP оборвётся раньше, чем придёт ответ (issue #4322).
    Limit_time($timeout + 10);
    curl_setopt($ch, CURLOPT_TIMEOUT, $timeout);
    $raw = curl_exec($ch);
    $errno = curl_errno($ch);
    $error = curl_error($ch);
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    if($errno)
        throw new Exception(t9n("[RU]Ошибка подключения к ИИ-сервису[EN]AI service connection error").": ".$error, 502);
    if($httpCode >= 400)
        throw aiChatHttpError($httpCode, $raw, $endpoint);
    return $raw;
}
# Исключение для ответа ИИ-сервиса с кодом >= 400. 429 — лимит агента («Лимит: 3 запроса в час.
# Обновится в ЧЧ:ММ»): текст из поля error тела уходит в чат как есть, код 429; остальное — 502.
function aiChatHttpError($httpCode, $raw, $endpoint = ""){
    if((int)$httpCode === 429){
        $text = extractAiProviderError($raw);
        if($text === "")
            $text = t9n("[RU]Лимит запросов к ИИ-агенту исчерпан. Повторите позже.[EN]AI agent request limit reached. Try again later.");
        return new Exception($text, 429);
    }
    return new Exception(aiProviderErrorMessage($httpCode, $raw, $endpoint), 502);
}
# <ai-provider-error-4627>
# Отказ внешнего ИИ-сервиса пользователь видит в чате как «чат не работает» и по тексту
# принимает за проверку CRM. Поэтому называем хозяина отказа — хост endpoint'а, — а на 403
# добавляем главное: доступ к базе CRM уже проверила и разрешила, значит правило живёт на
# стороне сервиса (issue #4627: в открытой базе ateh сервис отвечал «Доступ только владельцу
# базы», и поиск причины начинался с ядра, которое тут ни при чём).
function aiProviderErrorMessage($httpCode, $raw, $endpoint = ""){
    $httpCode = (int)$httpCode;
    $providerError = extractAiProviderError($raw);
    $host = "";
    if((string)$endpoint !== ""){
        $parts = parse_url((string)$endpoint);
        $host = (is_array($parts) && isset($parts["host"])) ? $parts["host"] : "";
    }
    $msg = t9n("[RU]ИИ-сервис вернул ошибку[EN]AI service returned an error")
         . ($host !== "" ? " (".$host.")" : "")
         . " HTTP ".$httpCode
         . ($providerError !== "" ? ": ".$providerError : "");
    if($httpCode === 403)
        $msg .= " — ".t9n("[RU]отказ вынес сам ИИ-сервис: доступ к базе CRM уже проверила и разрешила, правило доступа правится на его стороне"
                         ."[EN]the refusal comes from the AI service itself: CRM has already checked and allowed the access, so the rule must be fixed on the service side");
    return $msg;
}
# </ai-provider-error-4627>
function extractAiProviderError($raw){
    $decoded = json_decode((string)$raw, true);
    if(is_array($decoded)){
        if(isset($decoded["error"]["message"]))
            return mb_substr((string)$decoded["error"]["message"], 0, 500);
        if(isset($decoded["error"]))
            return mb_substr(is_string($decoded["error"]) ? $decoded["error"] : json_encode($decoded["error"], JSON_UNESCAPED_UNICODE), 0, 500);
        if(isset($decoded["message"]))
            return mb_substr((string)$decoded["message"], 0, 500);
    }
    return mb_substr(trim(strip_tags((string)$raw)), 0, 500);
}
function extractAiProviderContent($decoded, $raw){
    $content = "";
    if(is_array($decoded)){
        if(isset($decoded["choices"][0]["message"]["content"]))
            $content = $decoded["choices"][0]["message"]["content"];
        elseif(isset($decoded["choices"][0]["text"]))
            $content = $decoded["choices"][0]["text"];
        elseif(isset($decoded["candidates"][0]["content"]["parts"][0]["text"]))
            $content = $decoded["candidates"][0]["content"]["parts"][0]["text"];
        elseif(isset($decoded["content"]))
            $content = $decoded["content"];
        if(is_array($content))
            $content = json_encode($content, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    }
    if(trim((string)$content) === "")
        $content = (string)$raw;
    return trim((string)$content);
}
function getAiCommandTitleFromPayload($payload){
    $labels = array(
        "create_table" => t9n("[RU]Создать таблицу[EN]Create table"),
        "create_structure" => t9n("[RU]Создать структуру[EN]Create structure"),
        "create_workspace" => t9n("[RU]Создать рабочее место[EN]Create workspace"),
        "free_task" => t9n("[RU]Задача ИИ[EN]AI task")
    );
    $type = isset($payload["commandType"]) ? (string)$payload["commandType"] : "free_task";
    return isset($labels[$type]) ? $labels[$type] : $labels["free_task"];
}
function getAiProviderToken($provider, $settings){
    $mode = isset($provider["tokenMode"]) ? $provider["tokenMode"] : "own";
    if($mode === "adc")
        return getGoogleApplicationDefaultAccessToken();
    if($mode === "rotating"){
        $pool = aiConfigValue(array("INTEGRAM_AI_TOKENS", "AI_CHAT_SERVICE_TOKENS", "AI_PROVIDER_TOKENS"));
        if($pool !== ""){
            $tokens = preg_split('/[\s,;]+/', $pool, -1, PREG_SPLIT_NO_EMPTY);
            if(count($tokens)){
                $seed = isset($GLOBALS["GLOBAL_VARS"]["user_id"]) ? (string)$GLOBALS["GLOBAL_VARS"]["user_id"] : "0";
                $index = (int)(sprintf("%u", crc32($seed)) % count($tokens));
                return trim($tokens[$index]);
            }
        }
    }
    if(isset($provider["token"]) && trim((string)$provider["token"]) !== "")
        return trim((string)$provider["token"]);
    return getAiProviderEnvToken(isset($provider["id"]) ? $provider["id"] : "");
}
function getAiProviderEnvToken($providerId){
    $map = array(
        "openai" => array("OPENAI_API_KEY", "OPENAI_TOKEN"),
        "groq" => array("GROQ_API_KEY", "GROQ_TOKEN"),
        "mistral" => array("MISTRAL_API_KEY", "MISTRAL_TOKEN"),
        "deepseek" => array("DEEPSEEK_API_KEY", "DEEPSEEK_TOKEN"),
        "gigachat" => array("GIGACHAT_API_KEY", "GIGACHAT_TOKEN"),
        "gemini" => array("GEMINI_API_KEY", "GOOGLE_API_KEY"),
        "custom" => array("AI_CUSTOM_API_KEY", "AI_API_KEY")
    );
    return isset($map[$providerId]) ? aiConfigValue($map[$providerId]) : aiConfigValue(array("AI_API_KEY"));
}
function aiConfigValue($names){
    foreach($names as $name){
        if(defined($name) && trim((string)constant($name)) !== "")
            return trim((string)constant($name));
        $value = getenv($name);
        if($value !== false && trim((string)$value) !== "")
            return trim((string)$value);
    }
    return "";
}
function getGoogleApplicationDefaultAccessToken(){
    $direct = aiConfigValue(array("GOOGLE_ADC_ACCESS_TOKEN", "GOOGLE_OAUTH_ACCESS_TOKEN", "GOOGLE_ACCESS_TOKEN"));
    if($direct !== "")
        return $direct;

    $credentialsJson = aiConfigValue(array("GOOGLE_APPLICATION_CREDENTIALS_JSON"));
    if($credentialsJson !== ""){
        $credentials = json_decode($credentialsJson, true);
        if(is_array($credentials)){
            $token = getGoogleCredentialsAccessToken($credentials);
            if($token !== "")
                return $token;
        }
    }

    $credentialsPath = aiConfigValue(array("GOOGLE_APPLICATION_CREDENTIALS"));
    if($credentialsPath !== "" && is_readable($credentialsPath)){
        $credentials = json_decode(file_get_contents($credentialsPath), true);
        if(is_array($credentials)){
            $token = getGoogleCredentialsAccessToken($credentials);
            if($token !== "")
                return $token;
        }
    }

    return getGoogleMetadataAccessToken();
}
function getGoogleCredentialsAccessToken($credentials){
    $type = isset($credentials["type"]) ? $credentials["type"] : "";
    if($type === "service_account")
        return getGoogleServiceAccountAccessToken($credentials);
    if($type === "authorized_user")
        return getGoogleRefreshAccessToken($credentials);
    return "";
}
function getGoogleServiceAccountAccessToken($credentials){
    if(empty($credentials["client_email"]) || empty($credentials["private_key"]))
        return "";
    if(!function_exists("openssl_sign"))
        return "";
    $tokenUri = !empty($credentials["token_uri"]) ? $credentials["token_uri"] : "https://oauth2.googleapis.com/token";
    $now = time();
    $header = array("alg" => "RS256", "typ" => "JWT");
    $claim = array(
        "iss" => $credentials["client_email"],
        "scope" => "https://www.googleapis.com/auth/cloud-platform",
        "aud" => $tokenUri,
        "iat" => $now,
        "exp" => $now + 3600
    );
    $unsigned = aiBase64UrlEncode(json_encode($header, JSON_UNESCAPED_SLASHES)).".".aiBase64UrlEncode(json_encode($claim, JSON_UNESCAPED_SLASHES));
    $signature = "";
    if(!openssl_sign($unsigned, $signature, $credentials["private_key"], OPENSSL_ALGO_SHA256))
        return "";
    return getGoogleTokenFromForm($tokenUri, array(
        "grant_type" => "urn:ietf:params:oauth:grant-type:jwt-bearer",
        "assertion" => $unsigned.".".aiBase64UrlEncode($signature)
    ));
}
function getGoogleRefreshAccessToken($credentials){
    if(empty($credentials["client_id"]) || empty($credentials["client_secret"]) || empty($credentials["refresh_token"]))
        return "";
    $tokenUri = !empty($credentials["token_uri"]) ? $credentials["token_uri"] : "https://oauth2.googleapis.com/token";
    return getGoogleTokenFromForm($tokenUri, array(
        "grant_type" => "refresh_token",
        "client_id" => $credentials["client_id"],
        "client_secret" => $credentials["client_secret"],
        "refresh_token" => $credentials["refresh_token"]
    ));
}
function getGoogleTokenFromForm($url, $params){
    if(!function_exists("curl_init"))
        return "";
    $ch = curl_init($url);
    curl_setopt($ch, CURLOPT_POST, 1);
    curl_setopt($ch, CURLOPT_POSTFIELDS, http_build_query($params));
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_HEADER, false);
    curl_setopt($ch, CURLOPT_HTTPHEADER, array("Content-Type: application/x-www-form-urlencoded"));
    curl_setopt($ch, CURLOPT_TIMEOUT, 20);
    $raw = curl_exec($ch);
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    if($httpCode < 200 || $httpCode >= 300)
        return "";
    $decoded = json_decode($raw, true);
    return isset($decoded["access_token"]) ? $decoded["access_token"] : "";
}
function getGoogleMetadataAccessToken(){
    if(!function_exists("curl_init"))
        return "";
    $ch = curl_init("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token");
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_HEADER, false);
    curl_setopt($ch, CURLOPT_HTTPHEADER, array("Metadata-Flavor: Google"));
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 1);
    curl_setopt($ch, CURLOPT_TIMEOUT, 2);
    $raw = curl_exec($ch);
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    if($httpCode < 200 || $httpCode >= 300)
        return "";
    $decoded = json_decode($raw, true);
    return isset($decoded["access_token"]) ? $decoded["access_token"] : "";
}
function aiBase64UrlEncode($value){
    return rtrim(strtr(base64_encode($value), '+/', '-_'), '=');
}
function myexit(){
    global $z, $logFile;
	if(isset($GLOBALS["TRACE"])){
        $file = fopen($logFile, "a+");
        fwrite($file, print_r($GLOBALS["GLOBAL_VARS"], TRUE));
        fclose($file);
	}
	exit();
}
function mywrite($t, $mode="a+")
{
    global $z;
	if(!is_dir($path="templates/custom/$z/logs"))
		@mkdir($path, 0777, true);
    $file = @fopen("$path/trace.log", $mode);
    if(!$file)  # PHP 8: fwrite(false) — TypeError, отчёт падал из-за трассировки
        return;
    fwrite($file, "$t\r\n");
    fclose($file);
}
function CheckRepColGranted($id, $level=0){
    global $z;
	$row = mysqli_fetch_array(Exec_sql("SELECT obj.up, req.id req FROM $z obj LEFT JOIN ($z req CROSS JOIN $z par) ON req.t=obj.id AND par.up=0 AND req.up=par.id WHERE obj.id=$id"
	                        , "Check Rep Col Granted"));
	if($level !== 0){
  
	    if($row["up"] == 0){
	  
    	    if(!Grant_1level($id))
                my_die(t9n("[RU]Нет доступа на запись к объекту с типом $id [EN]Object type #$id is not granted for changes"));
	    }
	    else
    	    Check_Grant($row["up"], $id);
	}
    elseif(!Grant_1level($row["up"] == 0 ? $id : $row["up"]) && !Grant_1level($row["req"]))
        my_die(t9n("[RU]Нет доступа к объекту с типом ".($row["up"] == 0 ? $id : $id.":".$row["up"]).".[EN]Object type #".($row["up"] == 0 ? $id : $id.":".$row["up"])." is not granted"));
}
function isDbVacant($db){
    global $z;
    if($row = mysqli_fetch_array(Exec_sql("SELECT 1 FROM $z WHERE val='$db' AND t=".DATABASE, "Check DB name uniquity")))
	    return false;
    return true;
}
function checkNewRef($val, $t, $fatal=true){
    global $z;
    if(!($row = mysqli_fetch_array(Exec_sql("SELECT 1 FROM $z WHERE id=$val AND (t=$t OR $t=1)", "Check new Ref"))))
        if($fatal)
            die(t9n("[RU]Неверная ссылка $val:[EN]Wrong Reference $val:").$t);
        else
            return false;
    return true;
}
function checkDuplicatedReqs($id, $t){
    global $z;
    $data_set = Exec_sql("SELECT id FROM $z WHERE up=$id AND t=$t ORDER BY id DESC", "Check Duplicated Reqs");
    # Skip the first req
    $row = mysqli_fetch_array($data_set);
    # Drop the others, if any
    while($row = mysqli_fetch_array($data_set))
        Delete($row["id"]);
}
# $onlyReq — один реквизит таблицы как ключ, независимо от его отметки «ключ» (issue #5673: ключ
# обновления, выбранный при загрузке файла).
function UniqueKeyReqs($typ, $onlyReq=0){
	global $z;
	$typ = (int)$typ;
	$onlyReq = (int)$onlyReq;
	$reqs = array();
	$sql = "SELECT req.id, req.t, req.val attrs"
			.", CASE WHEN req.t=1 THEN 1 ELSE refs.id END ref_id"
			.", CASE WHEN req.t=1 THEN 1 WHEN refs.id IS NULL THEN typs.t ELSE refs.t END base_typ"
			." FROM $z req"
			." LEFT JOIN $z typs ON typs.id=req.t AND req.t!=1"
			." LEFT JOIN $z refs ON refs.id=typs.t AND refs.t!=refs.id"
			." WHERE req.up=$typ".($onlyReq ? " AND req.id=$onlyReq" : "")." ORDER BY req.ord";
	$data_set = Exec_sql($sql, "Get unique key reqs");
	while($row = mysqli_fetch_array($data_set))
		if($onlyReq || FieldAttrsHasKey($row["attrs"])){
			$row["id"] = (int)$row["id"];
			$row["ref_id"] = is_null($row["ref_id"]) ? 0 : (int)$row["ref_id"];
			$row["multi"] = FieldAttrsHasMulti($row["attrs"]);
			$reqs[$row["id"]] = $row;
		}
	return $reqs;
}
function UniqueKeyNormalizeValue($t, $value){
	if(is_array($value))
		$value = implode(",", $value);
	if(!in_array((string)$t, array("101", "102", "103", "132", "49"), true))
		$value = BuiltIn($value);
	return Format_Val($t, $value);
}
function UniqueKeyUnmaskRefValue($value){
	return str_replace("\,", ",", UnMaskDelimiters((string)$value));
}
function UniqueKeySplitRefValues($req, $value, $allowNonMultiIdList=false){
	if(is_array($value))
		return $value;
	$value = (string)$value;
	if($req["multi"])
		return UnHideDelimiters(explode(",", HideDelimiters($value)));
	$value = UniqueKeyUnmaskRefValue($value);
	if($allowNonMultiIdList && strpos($value, ",") !== false){
		$parts = explode(",", $value);
		$allNumeric = count($parts) > 1;
		foreach($parts as $part)
			if(!is_numeric(trim($part))){
				$allNumeric = false;
				break;
			}
		if($allNumeric)
			return $parts;
	}
	return array($value);
}
function UniqueKeyNormalizeRefs($req, $value, $allowNonMultiIdList=false){
	global $z;
	$refs = UniqueKeySplitRefValues($req, $value, $allowNonMultiIdList);
	$ids = array();
	$seen = array();
	$hasMissingRef = false;
	foreach($refs as $ref){
		$ref = trim(UniqueKeyUnmaskRefValue($ref));
		if($ref === "")
			continue;
		if(is_numeric($ref)){
			$ref = (int)$ref;
			if($ref > 0 && !isset($seen[$ref])){
				$ids[] = $ref;
				$seen[$ref] = true;
			}
			continue;
		}
		if((int)$req["ref_id"] === 1){
			$hasMissingRef = true;
			continue;
		}
		$escaped = addcslashes($ref, "\\\'");
		$result = Exec_sql("SELECT id FROM $z WHERE val='$escaped' AND t=".(int)$req["ref_id"]." LIMIT 1", "Resolve unique key ref");
		if($row = mysqli_fetch_array($result)){
			$ref = (int)$row["id"];
			if(!isset($seen[$ref])){
				$ids[] = $ref;
				$seen[$ref] = true;
			}
		}
		else
			$hasMissingRef = true;
	}
	if(!$req["multi"] && count($ids) > 1)
		$ids = array($ids[0]);
	elseif($req["multi"])
		sort($ids);
	return array(
		"kind" => "ref",
		"ref_id" => (int)$req["ref_id"],
		"values" => $ids,
		"multi" => $req["multi"],
		"has_missing_ref" => $hasMissingRef
	);
}
function UniqueKeyStoredValues($recordId, $keyReqs){
	global $z;
	$values = array();
	foreach($keyReqs as $reqId => $req)
		$values[$reqId] = $req["ref_id"]
			? array("kind" => "ref", "ref_id" => (int)$req["ref_id"], "values" => array(), "multi" => $req["multi"], "has_missing_ref" => false)
			: array("kind" => "value", "value" => "");
	if((int)$recordId <= 0 || !count($keyReqs))
		return $values;

	foreach($keyReqs as $reqId => $req){
		if($req["ref_id"]){
			$refType = (int)$req["ref_id"];
			$result = Exec_sql("SELECT reqs.t FROM $z reqs JOIN $z refs ON refs.id=reqs.t"
							." WHERE reqs.up=".(int)$recordId." AND reqs.val='".addcslashes((string)$reqId, "\\\'")."'"
							." AND (refs.t=$refType OR $refType=1) ORDER BY reqs.ord", "Get stored unique key refs");
			while($row = mysqli_fetch_array($result))
				$values[$reqId]["values"][(int)$row["t"]] = (int)$row["t"];
			$values[$reqId]["values"] = array_values(array_unique($values[$reqId]["values"]));
			sort($values[$reqId]["values"]);
		}
		else{
			$result = Exec_sql("SELECT val FROM $z WHERE up=".(int)$recordId." AND t=".(int)$reqId." ORDER BY id DESC LIMIT 1", "Get stored unique key value");
			if($row = mysqli_fetch_array($result))
				$values[$reqId] = array("kind" => "value", "value" => $row["val"]);
		}
	}
	return $values;
}
function UniqueKeyValuesFromRequest($typ, $recordId, $request, $keyReqs=false){
	$keyReqs = $keyReqs === false ? UniqueKeyReqs($typ) : $keyReqs;
	$values = UniqueKeyStoredValues($recordId, $keyReqs);
	foreach($keyReqs as $reqId => $req){
		$field = "t$reqId";
		$newField = "NEW_$reqId";
		if($req["ref_id"] && isset($request[$newField]) && trim((string)$request[$newField]) !== ""){
			$values[$reqId] = UniqueKeyNormalizeRefs($req, $request[$newField], false);
			continue;
		}
		if(!array_key_exists($field, $request))
			continue;
		$values[$reqId] = $req["ref_id"]
			? UniqueKeyNormalizeRefs($req, $request[$field], true)
			: array("kind" => "value", "value" => UniqueKeyNormalizeValue($req["t"], $request[$field]));
	}
	return $values;
}
function UniqueKeyRequestHasSubmittedKeyReq($request, $keyReqs){
	foreach($keyReqs as $reqId => $req)
		if(array_key_exists("t$reqId", $request) || array_key_exists("NEW_$reqId", $request))
			return true;
	return false;
}
function FindUniqueRecordDuplicate($typ, $skipId, $up, $val, $keyValues, $includeVal=true){
	global $z;
	// When uniqueness is enforced solely by composite-key reqs (the first column is not marked unique),
	// there must be at least one key req with a non-empty value to detect a real duplicate.
	if(!$includeVal){
		if(!count($keyValues))
			return false;
		$hasValue = false;
		foreach($keyValues as $keyValue){
			if($keyValue["kind"] === "ref"){
				if(count($keyValue["values"])){ $hasValue = true; break; }
			}
			elseif((string)$keyValue["value"] !== ""){
				$hasValue = true; break;
			}
		}
		if(!$hasValue)
			return false;
	}
	foreach($keyValues as $keyValue)
		if($keyValue["kind"] === "ref" && $keyValue["has_missing_ref"])
			return false;
	$sql = "SELECT obj.id, obj.ord FROM $z obj WHERE obj.t=".(int)$typ
			." AND obj.up=".(int)$up;
	if($includeVal)
		$sql .= " AND obj.val='".addcslashes($val, "\\\'")."'";
	if((int)$skipId > 0)
		$sql .= " AND obj.id!=".(int)$skipId;
	$i = 0;
	foreach($keyValues as $reqId => $keyValue){
		$i++;
		$reqId = (int)$reqId;
		if($keyValue["kind"] === "ref"){
			$reqVal = addcslashes((string)$reqId, "\\\'");
			$refType = (int)$keyValue["ref_id"];
			if(!count($keyValue["values"])){
				$sql .= " AND NOT EXISTS(SELECT 1 FROM $z uk$i JOIN $z ukref$i ON ukref$i.id=uk$i.t WHERE uk$i.up=obj.id AND uk$i.val='$reqVal' AND (ukref$i.t=$refType OR $refType=1))";
				continue;
			}
			if($keyValue["multi"])
				$sql .= " AND (SELECT COUNT(DISTINCT ukc$i.t) FROM $z ukc$i JOIN $z ukcref$i ON ukcref$i.id=ukc$i.t WHERE ukc$i.up=obj.id AND ukc$i.val='$reqVal' AND (ukcref$i.t=$refType OR $refType=1))=".count($keyValue["values"]);
			foreach($keyValue["values"] as $ref){
				$i++;
				$sql .= " AND EXISTS(SELECT 1 FROM $z uk$i JOIN $z ukref$i ON ukref$i.id=uk$i.t WHERE uk$i.up=obj.id AND uk$i.val='$reqVal' AND uk$i.t=".(int)$ref." AND (ukref$i.t=$refType OR $refType=1))";
				if(!$keyValue["multi"])
					break;
			}
		}
		else{
			$value = (string)$keyValue["value"];
			if($value === "")
				$sql .= " AND NOT EXISTS(SELECT 1 FROM $z uk$i WHERE uk$i.up=obj.id AND uk$i.t=$reqId AND uk$i.val!='')";
			else
				$sql .= " AND EXISTS(SELECT 1 FROM $z uk$i WHERE uk$i.up=obj.id AND uk$i.t=$reqId AND uk$i.val='".addcslashes($value, "\\\'")."')";
		}
	}
	$sql .= " LIMIT 1";
	$result = Exec_sql($sql, "Check composite unique Obj");
	return mysqli_fetch_array($result);
}
# Issue #5465: проверка дубля (SELECT) и вставка (INSERT) — разные запросы, и два параллельных _m_new с одним
# значением оба не находили дубля и оба вставляли (на ideav.ru/timepad 2 слота из 25 при 12 гостях на слот).
# Именованная блокировка MySQL на «таблица + родитель + значение» держится от проверки до конца запроса:
# второй запрос ждёт, пока первый вставит запись, и видит её. Блокировка сессионная — конец скрипта
# (и обрыв: my_die, die) снимает её вместе с соединением; перед отложенными триггерами её снимает
# BtRunDeferred. Составной ключ блокируется по таблице и родителю.
function UniqueKeyLock($typ, $up, $val, $includeVal){
	$name = "iu_".md5($GLOBALS["z"]."|".(int)$typ."|".(int)$up.($includeVal ? "|".$val : ""));
	if(isset($GLOBALS["UNIQUE_LOCKS"][$name]))
		return;
	$row = mysqli_fetch_array(Exec_sql("SELECT GET_LOCK('$name', ".UNIQUE_LOCK_WAIT.")", "Lock unique key"));
	if(!$row || (string)$row[0] !== "1")
		my_die(t9n("[RU]Запись с таким значением сейчас создаётся другим запросом, повторите позже[EN]A record with this value is being created by another request, try again later"), "409 Conflict");
	$GLOBALS["UNIQUE_LOCKS"][$name] = TRUE;
}
function UniqueKeyUnlock(){
	if(empty($GLOBALS["UNIQUE_LOCKS"]))
		return;
	foreach(array_keys($GLOBALS["UNIQUE_LOCKS"]) as $name)
		Exec_sql("SELECT RELEASE_LOCK('$name')", "Unlock unique key");
	$GLOBALS["UNIQUE_LOCKS"] = array();
}
# Issue #5262: порядок среди равных (ord) считается отдельным запросом SELECT MAX(ord)+1, а записывается
# позже — INSERT или UPDATE. Два параллельных запроса под одним родителем читали один и тот же MAX и
# получали одинаковый ord; пересортировка (_m_up, _m_ord) читала ord до чужой вставки и писала по
# устаревшему. Транзакция этого не лечит: обычный SELECT в InnoDB читает снимок и ничего не блокирует.
# Поэтому вычисление ord и пересортировка берут именованную блокировку на «база + родитель» и держат
# её до конца запроса — так же и в том же реестре, что UniqueKeyLock (снимает UniqueKeyUnlock в
# BtRunDeferred или закрытие соединения). Повторный вызов под тем же родителем блокировку не берёт.
function OrdLock($up){
	$up = (int)$up;
	if($up <= 0)
		return;
	$name = "ord_".md5($GLOBALS["z"]."|".$up);
	if(isset($GLOBALS["UNIQUE_LOCKS"][$name]))
		return;
	$row = mysqli_fetch_array(Exec_sql("SELECT GET_LOCK('$name', ".UNIQUE_LOCK_WAIT.")", "Lock peers order"));
	if(!$row || (string)$row[0] !== "1")
		my_die(t9n("[RU]Порядок записей сейчас меняет другой запрос, повторите позже[EN]The order of records is being changed by another request, try again later"), "409 Conflict");
	$GLOBALS["UNIQUE_LOCKS"][$name] = TRUE;
}
# Блокировка порядка среди равных записи $id (по её родителю) — до чтения её ord
function OrdLockOf($id){
	$row = mysqli_fetch_array(Exec_sql("SELECT up FROM ".$GLOBALS["z"]." WHERE id=".(int)$id, "Get parent to lock order"));
	if($row)
		OrdLock($row["up"]);
}
function FindUniqueRecordDuplicateFromRequest($typ, $skipId, $up, $val, $request, $includeVal=true){
	UniqueKeyLock($typ, $up, $val, $includeVal);
	$keyReqs = UniqueKeyReqs($typ);
	$keyValues = UniqueKeyValuesFromRequest($typ, $skipId, $request, $keyReqs);
	return FindUniqueRecordDuplicate($typ, $skipId, $up, $val, $keyValues, $includeVal);
}
function CheckUniqueRecordFromRequest($typ, $recordId, $up, $val, $request, $includeVal=true){
	$row = FindUniqueRecordDuplicateFromRequest($typ, $recordId, $up, $val, $request, $includeVal);
	if($row)
		my_die(t9n("[RU]Запись с таким ключом уже существует[EN]The record with this key already exists")." #".$row["id"]);
}
function base64UrlDecode($input) {
    $remainder = strlen($input) % 4;
    if ($remainder) {
        $addlen = 4 - $remainder;
        $input .= str_repeat('=', $addlen);
    }
    return base64_decode(strtr($input, '-_', '+/'));
}
function verifyJWT($jwt, $publicKey) {
    list($header, $payload, $signature) = explode('.', $jwt, 3);

    if(!$signature)
	    die("{\"warning\":\"Incorrect JWT\"}");
    $headerDecoded = base64UrlDecode($header);
    $payloadDecoded = base64UrlDecode($payload);
    $signatureDecoded = base64UrlDecode($signature);

    $publicKeyObject = openssl_pkey_get_public($publicKey);
    $verified = openssl_verify("$header.$payload", $signatureDecoded, $publicKeyObject, OPENSSL_ALGO_SHA256);

    if($verified === 1){
        $now = time();
        $payload = json_decode($payloadDecoded, true);
        if (!array_key_exists('iat', $payload) || !array_key_exists('exp', $payload))
    	    die("{\"error\":\"JWT iat or exp missing\"}");

        $iat = $payload['iat'];
        $exp = $payload['exp'];
        if ($now > $exp || $now < $iat)
    	    die("{\"error\":\"JWT expired\"}");

        return ['header' => $headerDecoded, 'payload' => $payloadDecoded];
    }
    else
        return false;
}
function removeMasks($attrs){
	return FieldAttrsDefaultValue($attrs);
}
function authJWT($u){
	global $z;
	$data_set = Exec_sql("SELECT u.id uid, u.val, tok.id tok, tok.val token, act.id act, xsrf.id xsrf
							FROM $z u LEFT JOIN $z act ON act.up=u.id AND act.t=".ACTIVITY
								." LEFT JOIN $z tok ON tok.up=u.id AND tok.t=".TOKEN." AND ".Token_key_sql("tok")
								." LEFT JOIN $z xsrf ON xsrf.up=u.id AND xsrf.t=".XSRF
							." WHERE u.t=".USER." AND u.val='$u'"
					, "Authenticate user");
	if($row = mysqli_fetch_array($data_set))
	{
		$GLOBALS["GLOBAL_VARS"]["user"] = $row["val"];
		$GLOBALS["GLOBAL_VARS"]["user_id"] = $row["uid"];
		updateTokens($row);
#		setcookie("idb_$z", $GLOBALS["GLOBAL_VARS"]["token"], time() + COOKIES_EXPIRE, "/"); # 30 days
		setcookie("idb_$z", $GLOBALS["GLOBAL_VARS"]["token"], Auth_cookie_opts(0)); # Uon browser close
    	api_dump(json_encode(Login_json_fields(array("_xsrf"=>$GLOBALS["GLOBAL_VARS"]["xsrf"],"token"=>$GLOBALS["GLOBAL_VARS"]["token"],"id"=>$GLOBALS["GLOBAL_VARS"]["user_id"],"user"=>$GLOBALS["GLOBAL_VARS"]["user"]), $GLOBALS["GLOBAL_VARS"]["user_id"])), "login.json");
	}
	else
	    die("{\"error\":\"No user found\"}");
}
function updateBilling(){
	global $connection, $z, $time_start;
	# Callback ИИ-агента отвечает через api_dump() до подключения к БД — биллинга нет.
	if(!$connection)
		return;
	mysqli_query($connection, "UPDATE my SET ord=ord+".min(50, max(1, floor(substr(microtime(TRUE) - $time_start, 0, 6)*50)))." WHERE t=".DATABASE." AND val='$z'");
}
# Счётчики биллинга базы (#5206): расход ИИ-токенов и запуски агента в единицах ресурса тарифа.
# Счётчик — строка-реквизит записи базы в my (t=DATABASE, val=<база>) с типом BILLING_*_TYPE,
# значение — её ord; прибавка — один UPDATE, строка создаётся один раз. ord записи базы
# (активность, updateBilling) не меняется. Пересчёт в единицы:
#   ai_tokens  = ceil(tokens / BILLING_AI_TOKENS_PER_UNIT)  (по умолчанию 1000 токенов = 1 ед.)
#   agent_runs = runs * BILLING_AGENT_RUN_UNITS             (по умолчанию 1 запуск = 1 ед.)
# Цена одной единицы ИИ-токенов для клиента, ₽ (#5633). BILLING_AI_UNIT_PRICE, по умолчанию 0.36
# (1 ед. = 1000 условных токенов, p2n#850). Строка с точкой (для SQL и JS); запятая допустима;
# не число, ноль и минус — умолчание.
function billingAiUnitPrice(){
    $v = str_replace(",", ".", aiConfigValue(array("BILLING_AI_UNIT_PRICE")));
    if(!preg_match('/^[0-9]+([.][0-9]+)?$/', $v) || (float)$v <= 0)
        return "0.36";
    return $v;
}
function billingUnits($tokens, $runs){
    $perUnit = (int)aiConfigValue(array("BILLING_AI_TOKENS_PER_UNIT"));
    if($perUnit <= 0)
        $perUnit = 1000;
    $runUnits = (int)aiConfigValue(array("BILLING_AGENT_RUN_UNITS"));
    if($runUnits <= 0)
        $runUnits = 1;
    return array("ai_tokens" => $tokens > 0 ? (int)ceil($tokens / $perUnit) : 0,
        "agent_runs" => $runs > 0 ? $runs * $runUnits : 0);
}
# Прибавляет $units к счётчику $type базы $db. TRUE — прибавлено, FALSE — записи базы в my нет.
# Строку счётчика создаёт первый вызов под GET_LOCK, чтобы параллельные вызовы не завели две.
function billingCounterAdd($connection, $db, $type, $code, $units){
    $db = mysqli_real_escape_string($connection, (string)$db);
    $type = (int)$type;
    $units = (int)$units;
    $upd = "UPDATE my c JOIN my db ON c.up=db.id SET c.ord=c.ord+$units"
        ." WHERE db.t=".DATABASE." AND db.val='$db' AND c.t=$type";
    mysqli_query($connection, $upd);
    if(mysqli_affected_rows($connection) > 0)
        return TRUE;
    $lock = "billing_".$db."_".$type;
    mysqli_query($connection, "SELECT GET_LOCK('$lock', 5)");
    mysqli_query($connection, $upd);
    $done = mysqli_affected_rows($connection) > 0;
    if(!$done){
        mysqli_query($connection, "INSERT INTO my (up, ord, t, val) SELECT db.id, $units, $type, '$code'"
            ." FROM my db WHERE db.t=".DATABASE." AND db.val='$db' LIMIT 1");
        $done = mysqli_affected_rows($connection) > 0;
    }
    mysqli_query($connection, "SELECT RELEASE_LOCK('$lock')");
    return $done;
}
# POST /{db}/billing/add — служебный вызов: {"tokens": N, "runs": M}, заголовок X-Billing-Token.
# Выключен, пока не задан BILLING_SERVICE_TOKEN (404); без типов счётчиков — 503.
# Возвращает array("code" => HTTP-код, "body" => ответ); $headers — с ключами в нижнем регистре.
function billingAddRequest($connection, $db, $method, $headers, $body){
    $secret = aiConfigValue(array("BILLING_SERVICE_TOKEN"));
    if($secret === "")
        return array("code" => 404, "body" => array("error" => t9n("[RU]Биллинг не включён[EN]Billing is not enabled")));
    if($method !== "POST")
        return array("code" => 405, "body" => array("error" => t9n("[RU]Только POST[EN]POST only")));
    $given = isset($headers["x-billing-token"]) ? (string)$headers["x-billing-token"] : "";
    if($given === "" || !hash_equals($secret, $given))
        return array("code" => 403, "body" => array("error" => t9n("[RU]Неверный токен биллинга[EN]Invalid billing token")));
    $types = array("ai_tokens" => (int)aiConfigValue(array("BILLING_AI_TOKENS_TYPE")),
        "agent_runs" => (int)aiConfigValue(array("BILLING_AGENT_RUNS_TYPE")));
    if($types["ai_tokens"] <= 0 || $types["agent_runs"] <= 0)
        return array("code" => 503, "body" => array("error" => t9n("[RU]Не заданы типы счётчиков биллинга[EN]Billing counter types are not set")));
    $in = json_decode((string)$body, true);
    $bad = !is_array($in);
    foreach(array("tokens", "runs", "guard") as $k)
        if(!$bad && isset($in[$k]) && (!is_int($in[$k]) || $in[$k] < 0))
            $bad = TRUE;
    $units = $bad ? array() : billingUnits(isset($in["tokens"]) ? $in["tokens"] : 0, isset($in["runs"]) ? $in["runs"] : 0);
    # #5654: страж данных ИИ-чата — своя статья, запросы через стража. BILLING_GUARD_TYPE не задан —
    # страж не считается (и не ошибка: агент шлёт guard, даже если CRM его ещё не тарифицирует).
    $guard = (!$bad && isset($in["guard"])) ? $in["guard"] : 0;
    $guardType = (int)aiConfigValue(array("BILLING_GUARD_TYPE"));
    $guardUnits = (int)aiConfigValue(array("BILLING_GUARD_RUN_UNITS"));
    if($guardUnits <= 0)
        $guardUnits = 1;
    if($bad || $units["ai_tokens"] + $units["agent_runs"] + $guard === 0)
        return array("code" => 400, "body" => array("error" => t9n("[RU]Нужны целые tokens, runs и/или guard больше нуля[EN]Positive integer tokens, runs and/or guard required")));
    if($guard > 0 && $guardType > 0){
        $units["guard_runs"] = $guard * $guardUnits;
        $types["guard_runs"] = $guardType;
    }
    foreach($units as $code => $n)
        if($n > 0 && !billingCounterAdd($connection, $db, $types[$code], $code, $n))
            return array("code" => 404, "body" => array("error" => t9n("[RU]Нет записи базы[EN]No database record")));
    return array("code" => 200, "body" => array("ok" => TRUE, "db" => (string)$db, "added" => $units));
}
function handleBillingAdd($db){
    global $connection;
    $headers = array_change_key_case(function_exists("getallheaders") ? (array)getallheaders() : array(), CASE_LOWER);
    $r = billingAddRequest($connection, $db, isset($_SERVER["REQUEST_METHOD"]) ? $_SERVER["REQUEST_METHOD"] : "", $headers, file_get_contents("php://input"));
    if($r["code"] !== 200)
        header("HTTP/1.0 ".$r["code"]." ".aiChatHttpStatusText($r["code"]));
    api_dump(json_encode($r["body"], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "billing.json");
}
# POST /my/billing/guard_pack — пакет вопросов стража сверх лимита тарифа (include/ai_guard_lk.php).
function handleGuardPack(){
    $headers = array_change_key_case(function_exists("getallheaders") ? (array)getallheaders() : array(), CASE_LOWER);
    $r = Gd_pack_request(isset($_SERVER["REQUEST_METHOD"]) ? $_SERVER["REQUEST_METHOD"] : "", $headers, file_get_contents("php://input"));
    if($r["code"] !== 200)
        header("HTTP/1.0 ".$r["code"]." ".aiChatHttpStatusText($r["code"]));
    api_dump(json_encode($r["body"], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "guard_pack.json");
}
# <m-batch-4981> Пакетная запись: _m_save, _m_set, _m_new и _m_del одним запросом (issue #4981, #4988)
# Ошибка одной операции пакета.
class IntegramOpError extends Exception {}
# python2node#1449: ошибка, после которой пакет не продолжается (остальные операции не выполняются)
class IntegramBatchStop extends IntegramOpError {}

# Предел размера пакета: каждая операция — это полноценное сохранение записи.
define("BATCH_OPS_LIMIT", 1000);

# Признак «мы внутри операции пакета»: ошибка относится к одной операции, а не ко всему запросу.
function InBatchOp(){
	return !empty($GLOBALS["BATCH_OP"]);
}
# Отказ обработчика записи. Одиночный вызов завершает запрос телом ошибки, как и раньше;
# внутри пакета это ошибка одной операции, остальные продолжают выполняться.
function OpFail($msg){
	if(InBatchOp())
		throw new IntegramOpError($msg);
	exit($msg);
}
# Метаданные записи кешируются в глобалах между вызовами: GetObjectReqs обнуляет только REQS,
# остальное накапливается. Перед каждой операцией пакета кеш надо сбросить, иначе вторая
# запись унаследует реквизиты первой.
function Reset_Reqs_Cache(){
	foreach(array("REQS", "ObjectReqs", "REQ_TYPS", "REF_typs", "MULTI", "ARR_typs", "NOT_NULL", "BOOLEANS", "TABS", "warning") as $key)
		unset($GLOBALS[$key]);
}
# Выполнить одну операцию записи так, как если бы она пришла отдельным запросом: помощники
# внутри обработчиков (GetObjectReqs, Populate_Reqs, проверка NOT NULL) читают $_REQUEST
# напрямую, поэтому на время операции суперглобал подменяется на её поля. Возвращает
# предупреждения, накопленные операцией; в $rec — запись, созданная операцией new.
# _m_new открывает на запись реквизиты со значением по умолчанию (GRANTS), поэтому права
# после операции восстанавливаются: открытое для одной записи не достаётся следующей.
function ApplyOp($op, $rec_id, $fields, $up = 0, &$rec = NULL)
{
	$savedRequest = $_REQUEST;
	$savedWarning = isset($GLOBALS["warning"]) ? $GLOBALS["warning"] : NULL;
	$savedA = isset($GLOBALS["a"]) ? $GLOBALS["a"] : NULL;
	$savedArg = isset($GLOBALS["arg"]) ? $GLOBALS["arg"] : NULL;
	$savedObj = isset($GLOBALS["obj"]) ? $GLOBALS["obj"] : NULL;
	$savedT = isset($GLOBALS["t"]) ? $GLOBALS["t"] : NULL;
	$savedGrants = isset($GLOBALS["GRANTS"]) ? $GLOBALS["GRANTS"] : NULL;
	Reset_Reqs_Cache();
	$_REQUEST = $fields;
	try{
		$warnings = "";
		if($op === "set")
			ApplyMSet($rec_id, $fields, array());
		elseif($op === "new"){
			$res = ApplyMNew($rec_id, $up, array());
			# python2node#1449: new с занятым уникальным значением — ошибка и остановка пакета: иначе :id
			# следующих операций указал бы на чужую существующую запись
			if(InBatchOp() && isset($res["warning"]))
				throw new IntegramBatchStop(t9n("[RU]Запись уже существует[EN]The record already exists")." (".(int)$res["rec"]."): "
					.t9n("[RU]пакет остановлен[EN]the batch is stopped"));
			$rec = $res["rec"];
			$GLOBALS["BT_NEW_CREATED"] = ($res["json"] !== "") && !isset($res["warning"]);	# python2node#866
			if(isset($res["warning"]))
				$warnings = $res["warning"];
		}
		elseif($op === "del")
			ApplyMDel($rec_id);
		else
			ApplyMSave($rec_id, $fields, array());
		if(isset($GLOBALS["warning"]) && ($GLOBALS["warning"] !== ""))
			$warnings = $GLOBALS["warning"];
	}
	finally{
		$_REQUEST = $savedRequest;
		foreach(array("a" => $savedA, "arg" => $savedArg, "obj" => $savedObj, "t" => $savedT
					, "warning" => $savedWarning, "GRANTS" => $savedGrants) as $key => $was)
			if($was === NULL)
				unset($GLOBALS[$key]);
			else
				$GLOBALS[$key] = $was;
	}
	return $warnings;
}
# Подставить в операцию пакета записи, созданные её предшественниками: значение ":id" —
# запись последней операции new, ":idN" — запись операции new с номером N. Подставляются
# id, up и значения полей, только целиком (текст, в котором встречается ":id", не трогается).
# Ссылка на упавшую, ещё не выполненную или не new операцию — ошибка этой операции: с
# пустым id подчинённая запись встала бы неизвестно куда.
function BatchRefs($op, $created, $last)
{
	foreach($op as $key => $val){
		if($key === "fields" && is_array($val))
			$op[$key] = BatchRefs($val, $created, $last);
		elseif(is_string($val) && preg_match('/^:id(\d*)$/', trim($val), $m)){
			$n = ($m[1] === "") ? $last : (int)$m[1];
			if($n === NULL)
				throw new IntegramOpError(t9n("[RU]':id' — в пакете ещё не было операции new[EN]':id' — no new operation in the batch yet"));
			if(!array_key_exists($n, $created))
				throw new IntegramOpError(t9n("[RU]'$val' — операция $n не создала записи[EN]'$val' — operation $n created no record"));
			$op[$key] = (string)$created[$n];
		}
	}
	return $op;
}
# Разобрать и выполнить пакет. Каждая операция идёт через обработчик одиночной команды,
# поэтому проверки прав, уникальности и ссылок — те же самые. Без флага tx пакет не атомарен:
# он доводится до конца, а состояние каждой операции возвращается в ответе. С tx=1 пакет —
# одна транзакция: первая упавшая операция откатывает весь пакет (rolledBack), остальные
# не выполняются, у выполненных до неё ok=false с пометкой об откате.
function ApplyMBatch($payload)
{
	$ops = is_array($payload) ? $payload : json_decode((string)$payload, TRUE);	# #5242: тело JSON разбирается ядром в массив
	if(!is_array($ops) || !count($ops))
		my_die(t9n("[RU]Пустой или неразобранный пакет: ожидается ops=<массив JSON>[EN]Empty or unparsable batch: expected ops=<JSON array>"));
	if(count($ops) > BATCH_OPS_LIMIT)
		my_die(t9n("[RU]Слишком большой пакет (максимум ".BATCH_OPS_LIMIT.")[EN]Batch too large (max ".BATCH_OPS_LIMIT.")"));
	$results = array();
	$done = 0;
	$failed = 0;
	$created = array();	# Номер операции new => запись, которую она создала (или FALSE, если упала)
	$last = NULL;		# Номер последней операции new — на неё указывает :id
	$GLOBALS["BATCH_OP"] = TRUE;
	$stopped = NULL;	# Номер операции, остановившей пакет
	# crm#5892: пакет одной транзакцией — флаг tx в адресе или теле запроса (?tx, tx=1; tx=0/false/no/off — нет)
	$tx = FALSE;
	foreach(array($_GET, $_POST) as $src)
		if(is_array($src) && isset($src["tx"]) && is_scalar($src["tx"])
				&& !in_array(strtolower(trim((string)$src["tx"])), array("0", "false", "no", "off"), TRUE))
			$tx = TRUE;
	$tx = $tx && Write_tx_begin("batch");
	$rolledBack = FALSE;
	foreach($ops as $n => $op){
		$res = array("n" => (int)$n);
		if($stopped !== NULL){
			$res["op"] = (is_array($op) && isset($op["op"])) ? strtolower(trim((string)$op["op"])) : "save";
			$res["ok"] = FALSE;
			$res["error"] = t9n("[RU]Не выполнена: пакет остановлен на операции[EN]Not executed: the batch stopped at operation")." $stopped";
			$failed++;
			$results[] = $res;
			continue;
		}
		try{
			if(!is_array($op))
				throw new IntegramOpError(t9n("[RU]Операция должна быть объектом[EN]An operation must be an object"));
			$kind = isset($op["op"]) ? strtolower(trim($op["op"])) : "save";
			$res["op"] = $kind;
			$prev = $last;	# Ссылки new разрешаются до того, как она сама станет последней
			if($kind === "new")
				$last = (int)$n;
			$res["id"] = isset($op["id"]) && is_scalar($op["id"]) ? $op["id"] : 0;
			if(!in_array($kind, array("save", "set", "new", "del"), TRUE))
				throw new IntegramOpError(t9n("[RU]Неизвестная операция '$kind': допустимы save, set, new и del[EN]Unknown op '$kind': expected save, set, new or del"));
			$op = BatchRefs($op, $created, $prev);
			# #5242: таблицу операции new можно назвать именем
			if(($kind === "new") && isset($op["id"]) && is_string($op["id"]) && !ctype_digit(trim($op["id"])) && function_exists("Sj_find_table")){
				$tbl = Sj_find_table(trim($op["id"]));
				if(!$tbl)
					throw new IntegramOpError(t9n("[RU]Таблица «".$op["id"]."» не найдена[EN]Table '".$op["id"]."' not found"));
				$op["id"] = $tbl["id"];
			}
			$rec = isset($op["id"]) ? (int)$op["id"] : 0;
			$up = isset($op["up"]) ? (int)$op["up"] : 0;
			$fields = (isset($op["fields"]) && is_array($op["fields"])) ? $op["fields"] : array();
			$res["id"] = $rec;
			if($rec <= 0)
				throw new IntegramOpError($kind === "new" ? t9n("[RU]Не указан id таблицы[EN]Table id is required")
														: t9n("[RU]Не указан id записи[EN]Record id is required"));
			if(!count($fields) && ($kind !== "new") && ($kind !== "del"))
				throw new IntegramOpError(t9n("[RU]Пустой набор полей[EN]Empty set of fields"));
			if(isset($fields["copybtn"]))
				throw new IntegramOpError(t9n("[RU]Копия записи в пакете не поддерживается[EN]Copying a record is not supported in a batch"));
			# #5242: ключи fields — и t{id}, и имена полей. Имя, которого в таблице нет, остаётся
			# ключом как есть (обработчик его пропускает, как и раньше) и называется в warnings.
			$unknownNames = array();
			if(($kind !== "del") && function_exists("Named_fields_needed") && Named_fields_needed($fields))
				$fields = Named_fields($kind === "new" ? $rec : Sj_record_type($rec), $fields, FALSE, $unknownNames);
			$newRec = NULL;
			# python2node#866: триггеры кнопок — по каждой операции, работа — после ответа на пакет.
			# function_exists: тесты пакета (m-batch-*.test.php) берут ApplyMBatch из ядра без движка.
			$btHook = function_exists("BtHookBefore") ? BtHookBefore($kind, $rec) : null;
			$GLOBALS["BT_NEW_CREATED"] = FALSE;
			$warnings = ApplyOp($kind, $rec, $fields, $up, $newRec);
			if($btHook)
				$warnings .= BtHookAfter($btHook, ($kind === "new" && $GLOBALS["BT_NEW_CREATED"]) ? $newRec : null);
			if($kind === "new"){
				$created[$n] = $newRec;
				$res["type"] = $rec;
				$res["id"] = $newRec;
			}
			$res["ok"] = TRUE;
			if(count($unknownNames))
				$warnings .= ($warnings === "" ? "" : " ").t9n("[RU]Нет полей[EN]No fields").": ".implode(", ", $unknownNames);
			if($warnings !== "")
				$res["warnings"] = $warnings;
			$done++;
		}
		catch(IntegramOpError $e){
			$res["ok"] = FALSE;
			$res["error"] = $e->getMessage();
			$failed++;
			if($e instanceof IntegramBatchStop)
				$stopped = (int)$n;
			# crm#5892: отказ без my_die (OpFail) не откатил транзакцию проверки этой операции
			if(isset($GLOBALS["REPORT_TX"]) && ($GLOBALS["REPORT_TX"] === "check"))
				Report_tx_rollback();
			if($tx){	# пакет одной транзакцией: откат всего, дальше не идём
				unset($GLOBALS["SQLbatch"]);
				$GLOBALS["SQLbatchLen"] = 0;
				Report_tx_rollback();
				$GLOBALS["BT_DEFERRED"] = array();	# триггеры откаченных операций не выполняются
				$rolledBack = TRUE;
				$stopped = (int)$n;
				foreach($results as $k => $r)
					if(!empty($r["ok"])){
						$results[$k]["ok"] = FALSE;
						$results[$k]["error"] = t9n("[RU]Откачена: пакет остановлен на операции[EN]Rolled back: the batch stopped at operation")." $n";
						unset($results[$k]["warnings"]);
						$done--;
						$failed++;
					}
			}
		}
		$results[] = $res;
	}
	unset($GLOBALS["BATCH_OP"]);
	Insert_batch("", "", "", "", "Flush batch");	# Дослать отложенные вставки, если они появились
	if($tx && !$rolledBack)
		Report_tx_commit("batch");
	$out = array("results" => $results, "ok" => $done, "failed" => $failed);
	if($stopped !== NULL)
		$out["stopped"] = $stopped;
	if($rolledBack)
		$out["rolledBack"] = TRUE;
	return $out;
}
# Issue #5068: в ссылочное поле _m_set пишется только id записи. Значение ссылки приводится
# к числу, и имя записи («Январь») стало бы нулём, а ноль у ссылки значит «очистить» —
# существующая ссылка молча удалялась бы. Пустое значение и 0 — законная очистка.
function RequireRefId($t, $val)
{
	if(is_array($val) || !preg_match('/^\s*\d*\s*$/', (string)$val))
		OpFail(t9n("[RU]Ссылка должна быть id записи[EN]Reference must be a record id").": t$t = ".(is_array($val) ? "array" : $val));
}
# Issue #5220: в NUMBER/SIGNED _m_set пишет только число. Приведение (int)"abc" дало бы 0
# поверх прежнего значения при ответе 200. Число принимается в том виде, в каком его отдают
# Excel и текстовые редакторы: любые пробелы Unicode (неразрывный U+00A0, узкий U+202F, тонкий
# и т.п.), табы, BOM и символы нулевой ширины выбрасываются; минус U+2212 и тире U+2013 —
# обычный минус; апостроф между разрядами (1'000) — разделитель. Запятая — десятичный знак;
# если есть и точка, и запятая, десятичный — последний из них, а другой — разделитель групп
# по три цифры (1.234,56 и 1,234.56). Возвращает число строкой без разделителей.
# Issue #5471: нормализация числа, общая для записи (RequireNumber) и фильтра (Construct_WHERE):
# каноническая числовая строка или FALSE, если значение не число. Без my_die.
function Normalize_Number($val)
{
	$num = is_array($val) ? "" : (string)preg_replace('/[\s\p{Z}\x{200B}-\x{200D}\x{2060}\x{FEFF}]+/u', "", (string)$val);
	$num = (string)preg_replace('/[\x{2212}\x{2013}]/u', "-", $num);
	$num = (string)preg_replace("/(?<=\\d)['\x{2019}](?=\\d{3}(?!\\d))/u", "", $num);
	if(preg_match('/^[+-]?\d{1,3}(?:([.,])\d{3})*(?!\1)[.,]\d*$/', $num, $m) && isset($m[1]) && ($m[1] !== ""))
		$num = str_replace($m[1], "", $num);	# 1.234,56 / 1,234.56: разделитель групп — прочь
	$num = str_replace(",", ".", $num);
	return is_numeric($num) ? $num : FALSE;
}
# Как значение NUMBER/SIGNED приводится при сохранении: (int) для NUMBER, (double) для SIGNED.
function Number_Storage_Val($base, $num)
{
	return $base === "NUMBER" ? (int)$num : (double)$num;
}
function RequireNumber($t, $val)
{
	$num = Normalize_Number($val);
	if($num === FALSE)
		my_die(t9n("[RU]Значение должно быть числом[EN]Value must be a number").": t$t = ".(is_array($val) ? "array" : $val));
	return $num;
}
# Issue #5220: то же правило для _m_save — проверка всех полей до первой записи, чтобы отказ
# не оставил запись сохранённой наполовину. $base_typ — базовый тип главного значения записи.
function Number_check($typ, $base_typ, $req)
{
	global $z;
	$bases = array($typ => $base_typ);
	$data = Exec_sql("SELECT req.id, def.t base FROM $z req JOIN $z def ON def.id=req.t WHERE req.up=$typ AND req.t!=req.up", "Get reqs' base types");
	while($row = mysqli_fetch_array($data))
		$bases[$row["id"]] = isset($GLOBALS["basics"][$row["base"]]) ? $GLOBALS["basics"][$row["base"]] : "";
	foreach($bases as $t => $base)
		if((($base === "NUMBER") || ($base === "SIGNED")) && isset($req["t$t"])){
			$val = $req["t$t"];
			if(!is_array($val) && !in_array($t, array(101, 102, 103, 132, 49)))
				$val = BuiltIn($val);
			if(is_array($val) || ($val !== ""))
				RequireNumber($t, $val);
		}
}
# Тело команды _m_set. Вынесено из switch, чтобы пакетная запись выполняла ровно этот код,
# а не его копию: иначе набор проверок у одиночного вызова и у пакета разойдётся.
function ApplyMSet($id, $req, $files)
{
	global $z, $a, $arg, $obj;
		    $t = 0;
		    $obj = $id;
		    $id = "";
			Check_Rec_masks($obj, $req);	# python2node#1008: маски строк — и на запись
			foreach($req as $key => $val) # Check if we have an attribute set
				if((substr($key, 0, 1) == "t") && ((int)substr($key, 1)!=0)){
				    $t = (int)substr($key, 1);
        			Check_Grant($obj, $t);
        			# Get the Object's ID value and Type
        			$result = Exec_sql("SELECT a.ord, a.id, a.t ref_val, a.val, def.t, req.val attrs FROM $z obj JOIN $z req ON req.up=obj.t AND req.id=$t JOIN $z def ON def.id=req.t
        									LEFT JOIN $z a ON a.up=$obj AND (a.t=$t OR a.val='$t') WHERE obj.id=$obj ORDER BY a.ord", "Get Attr Type");
#print_r($GLOBALS);die($obj);
        			if($row = mysqli_fetch_array($result)){
        				$cur_id = $row["id"];
        				if(!isset($GLOBALS["basics"][$row["t"]])){	# Reference - its type is not a base one
							if(FieldAttrsHasMulti($row["attrs"])){
								$deft = $row["t"];
        				        # Get the current set of Refs
        				        do{
									if($row["id"]){ 
										$ref_list[$row["ref_val"]] = $row["id"];
										$ref_list_ord[$row["ref_val"]] = $row["ord"];
									}
                			    } while($row = mysqli_fetch_array($result));
                			    # There might be a set of Refs in an array
        				        if(!is_array($val))
        				            $val = explode(",", $val); # There might be comma separated IDs
        				        foreach($val as $ref)
        				            RequireRefId($t, $ref);
        				        foreach($val as $ref){
                					$ref = (int)$ref;
                					if(isset($ref_list["$ref"])){ # This Ref is already on the list
        				                #$GLOBALS["warning"] = (isset($GLOBALS["warning"]) ? $GLOBALS["warning"] : "") . t9n("[RU] Уже есть в списке[EN] Already on the list").": $ref";
										unset($ref_list["$ref"]);
                					    continue;
            				        }
        				            if(!$ref || !checkNewRef($ref, $deft, false)){ # Skip invalid Ref
        				                $GLOBALS["warning"] = (isset($GLOBALS["warning"]) ? $GLOBALS["warning"] : "") . t9n("[RU] Неверная ссылка[EN] Wrong Reference").": $t - $ref";
        				                continue;
        				            }
            						$id = Insert($obj, GetRefOrd($obj, $t), $ref, "$t", "Insert new Ref Attr"); # A new Value
        				        }
        				        foreach($ref_list as $k => $ref){ # Drop those not on the incoming list - those were deleted 
       				                Exec_sql("DELETE FROM $z WHERE id=$ref", "Drop the removed Reference Attr");
       				                Exec_sql("UPDATE $z SET ord=ord-1 WHERE up=$obj AND val=$t AND ord>".$ref_list_ord[$k], "Move Reference peers");
								}
        				        if($id !== "")
            						checkDuplicatedReqs($obj, $t);
        				    }
        				    else{
                				$cur_val = $row["ref_val"];
            					RequireRefId($t, $val);
            					$val = (int)$val;
            					if($val)
            						checkNewRef($val, $row["t"]);
            					if($cur_id){
            						if($val){
            						    $id = $cur_id;
            							if($val != $cur_val)
            								Exec_sql("UPDATE $z SET t=$val WHERE id=$cur_id", "Update Reference Attr");
            						}
            						else
            							Delete($row["id"]);
            					}
            					elseif($val){
            						$id = Insert($obj, 1, $val, "$t", "Insert new Ref Attr"); # A new Value
            						checkDuplicatedReqs($obj, $t);
            					}
        				    }
        				}
        				else{
            				$cur_val = $row["val"];
            				trace("BuiltIn $val of ".$row["t"]." = ".BuiltIn($val));
            				trace(" base = ".$GLOBALS["REV_BT"][$row["t"]]);
            				if(!in_array($t, array(101, 102, 103, 132, 49)))
            					$val = BuiltIn($val);
        					# Format the value
							if($t == PASSWORD) // Encrypt the password
        						$val = Pwd_hash($val);
        					elseif(Mail_is_settings_pwd($obj, $t))	# #5494: пароль приложения почты - шифротекст сервера; маска ****** значение не трогает
        						$val = ($val === PASSWORDSTARS) ? $cur_val : Mail_secret_encrypt($val);
        					elseif(($GLOBALS["REV_BT"][$row["t"]] == "NUMBER") && ($val != 0))
        						$val = $val === "" ? "" : Number_Storage_Val("NUMBER", RequireNumber($t, $val));
        					elseif(($GLOBALS["REV_BT"][$row["t"]] == "SIGNED") && ($val != 0))
        						$val = $val === "" ? "" : Number_Storage_Val("SIGNED", RequireNumber($t, $val));
        					else
        						$val = Format_Val($row["t"], $val);
        					if($cur_id){ # The Req exists
        					    $id = $cur_id;
        						if($val==""){
        							Delete($cur_id);
        							if($GLOBALS["REV_BT"][$row["t"]] === "FILE") // Remove the file from the server
        							    @RemoveDir(GetSubdir($cur_id)."/".GetFilename($cur_id).".".substr(strrchr($cur_val,'.'),1));
        						}
        						else{
        							$val = Format_Val($row["t"], $val);
        							if($val != $cur_val)
        								Update_Val($cur_id, $val);
        						}
        					}
        					elseif($val!=""){
        						$id = Insert($obj, 1, $t, $val, "Insert new non-empty rec");
        						checkDuplicatedReqs($obj, $t);
        					}
        				}
        			}
        			else{
        			    # Issue #4981: t{tableId} — это главное значение записи, а не реквизит,
        			    # и JOIN выше его не находит. Сохраняем тем же обработчиком, что и
        			    # одиночный _m_save, — со всеми его проверками: права на запись,
        			    # уникальность/составной ключ, запрет пустого имени объекта.
        			    $own = mysqli_fetch_array(Exec_sql("SELECT t FROM $z WHERE id=$obj", "Get the Object's own Type"));
        			    if($own && ((int)$own["t"] === $t)){
        			        ApplyOp("save", $obj, array("t$t" => $val));
        			        $id = $obj;
        			    }
        			}
				}
			foreach($files as $key => $value)
				if(strlen($value["name"]) > 0)
				{
					$t = substr($key, 1); # Cut the Typ from the Var named tTyp
					if((substr($key, 0, 1) != "t") || ($t == 0)) # Out of scope
						continue;

					if(Check_Grant($obj, $t))
					{
						BlackList(substr(strrchr($value["name"], '.'), 1));
						if(!file_exists(UPLOAD_DIR))
							mkdir(UPLOAD_DIR);

            			# Get the File's ID
            			$result = Exec_sql("SELECT req.id FROM $z req, $z def, $z base
            			                        WHERE req.up=$obj AND base.id=def.t AND def.id=req.t AND base.t=".$GLOBALS["BT"]["FILE"]
            			                    , "Get File attr ID");
            			if($row = mysqli_fetch_array($result))  # The filename is not empty
						{
						    $req_id = $row["id"];
							Update_Val($req_id, $value["name"]); # update the filename in the DB
						}
						else
							$req_id = Insert($obj, 1, $t, $value["name"], "Insert new Filename");

						$subdir = GetSubdir($req_id);
						if(!file_exists($subdir))
							@mkdir($subdir);
						if(!move_uploaded_file($value['tmp_name']
											, $subdir."/".GetFilename($req_id).".".substr(strrchr($value["name"],'.'),1)))
							OpFail(t9n("[RU]Не удалось заменить файл[EN]File updating failed"));
						$arg .= $subdir."/".GetFilename($req_id).".".substr(strrchr($value["name"],'.'),1);
					}
				}
            if($t == 0)
                OpFail(t9n("[RU]Нет набора атрибутов ($key) или пустое значение ($val) [EN]No attribute set ($key) or empty value ($val)"));
			$a = "nul";
	return $id;
}
# Тело команды _m_del: удаляет запись с подчинёнными. Возвращает тип удалённой записи.
function ApplyMDel($id)
{
	global $z, $a, $arg, $obj;
			if($id == 0)
				my_die(t9n("[RU]Неверный id: {$id}[EN]Wrong id: $id"));
			Check_Grant($id);
			Check_Rec_masks($id);
			if($id == $GLOBALS["GLOBAL_VARS"]["user_id"])
			    my_die(t9n("[RU]Нельзя удалить себя как пользователя[EN]The user is not able to delete himself, sorry"));
			$refs = exec_sql("SELECT count(r.id), obj.up, obj.ord, obj.t, obj.val, par.up pup, type.up tup FROM $z obj"
			                    ." LEFT JOIN $z type ON type.id=obj.t"
			                    ." LEFT JOIN $z r ON r.t=obj.id JOIN $z par ON par.id=obj.up WHERE obj.id=$id"
					, "Get Refs to the Object");
			if($row = mysqli_fetch_array($refs)){
				if($row["pup"] == 0)
					my_die(t9n("[RU]Нельзя удалить метаданные (реквизит $id типа [EN]You can't delete metadata (the $id type".$row["up"].")!"));
				if($row[0] > 0)
					my_die(t9n("[RU]Нельзя удалить объект, на который существует ссылки (всего: [EN]You can't delete an object that has links to it (total:").$row[0].")!", "409 Conflict");
				$tree_refs = DeleteTreeRefsCount($id);
				if($tree_refs > 0)
					my_die(t9n("[RU]Нельзя удалить объект, на который существует ссылки (всего: [EN]You can't delete an object that has links to it (total:").$tree_refs.")!", "409 Conflict");
				if($row["up"] > 1){ # We'll drop the Array or Reference element, so we need to adjust the order of its peers
					if($row["tup"] === "0"){ # Array element
    					$arg = "F_U=".$row["up"];
    					Exec_sql("UPDATE $z SET ord=ord-1 WHERE up=".$row["up"]." AND t=".$row["t"]." AND ord>".$row["ord"], "Move peers");
					}
    				elseif(is_numeric($row["val"])) # Reference that might be multiselect
    					Exec_sql("UPDATE $z SET ord=ord-1 WHERE up=".$row["up"]." AND val='".$row["val"]."' AND ord>".$row["ord"], "Move peers");
				}
				//Delete($id);
				BatchDelete($id);
				$obj=$id;
				$id = $row["t"];
                $a = "object";
			}
			else
				OpFail(t9n("[RU]Объект не найден[EN]Object not found"));
			BatchDelete(""); // Flush batch
            $a = "object";
	return $id;
}
# Тело команды _m_save. Вынесено из switch по той же причине.
# Тело команды _m_new. Вынесено из switch по той же причине, что ApplyMSet: пакетная запись
# выполняет ровно этот код. Поля записи читаются из $_REQUEST, как и раньше. Возвращает
# rec — запись (новую или уже существующую при нарушении уникальности), id — значение $id
# для дальнейшей отрисовки, json — ответ API одиночного вызова ("" — ответа нет) и warning,
# если запись уже существовала.
# Issue #5219: строгая проверка обязательных реквизитов — по флагу strict в адресе, теле
# запроса или в полях операции пакета (?strict, strict=1; strict=0/false/no/off — выключен).
# Без флага форма и integram-table работают как раньше: запись создаётся, а незаполненные
# поля дозаполняются в редакторе (строка таблицы создаётся по первой колонке, #807).
function Required_strict($req)
{
	foreach(array($req, $_GET, $_POST) as $src)
		if(is_array($src) && isset($src["strict"]) && is_scalar($src["strict"])
				&& !in_array(strtolower(trim((string)$src["strict"])), array("0", "false", "no", "off"), TRUE))
			return TRUE;
	return FALSE;
}
# Обязательные реквизиты таблицы $typ, которые запрос оставляет пустыми. Для новой записи
# ($isNew) реквизит должен прийти непустым (t{id}, NEW_{id} или файлом); при сохранении
# проверяются только присланные поля — не присланное остаётся как было. Подчинённые таблицы
# и кнопки не проверяются: их не заполнить в том же запросе. Реквизит, на который у
# пользователя нет права записи, тоже: заполнить его он не может.
function Required_missing($typ, $req, $files, $isNew)
{
	global $z;
	$filled = function($v){
		if(is_array($v))
			return count(array_filter($v, function($x){ return is_scalar($x) && strlen((string)$x); })) > 0;
		return strlen((string)$v) > 0;
	};
	$missing = array();
	$data_set = Exec_sql("SELECT a.id, a.val attrs, CASE WHEN a.t=1 THEN 1 ELSE refs.id END ref_id"
			.", CASE WHEN refs.id IS NULL THEN typs.t ELSE refs.t END base_typ"
			.", CASE WHEN a.t=1 THEN a.val WHEN refs.id IS NULL THEN typs.val ELSE refs.val END val"
			.", arrs.id arr_id"
		." FROM $z a LEFT JOIN $z typs ON typs.id=a.t AND a.t!=1"
		." LEFT JOIN $z refs ON refs.id=typs.t AND refs.t!=refs.id"
		." LEFT JOIN $z arrs ON refs.id IS NULL AND arrs.up=typs.id AND arrs.ord=1"
		." WHERE a.up=".(int)$typ." AND NOT (a.t=a.up AND a.ord=0) ORDER BY a.ord", "Required reqs (#5219)");
	while($row = mysqli_fetch_array($data_set)){
		$key = $row["id"];
		if(!FieldAttrsHasRequired($row["attrs"]) || $row["arr_id"]
				|| (isset($GLOBALS["REV_BT"][$row["base_typ"]]) && ($GLOBALS["REV_BT"][$row["base_typ"]] === "BUTTON"))
				|| !Check_Grant($typ, $key, "WRITE", FALSE))
			continue;
		$sent = isset($req["t$key"]) || isset($req["NEW_$key"]);
		if(!$isNew && !$sent)
			continue;
		if((isset($req["t$key"]) && $filled($req["t$key"])) || (isset($req["NEW_$key"]) && $filled($req["NEW_$key"]))
				|| (isset($files["t$key"]["name"]) && $filled($files["t$key"]["name"])))
			continue;
		$missing[] = ($row["ref_id"] ? FetchAlias($row["attrs"], $row["val"]) : $row["val"])." (t$key)";
	}
	return $missing;
}
# Отказ строгого режима: 400 с перечнем полей, запись не создаётся и не меняется (в пакете —
# ошибка этой операции).
function Required_check($typ, $req, $files, $isNew)
{
	if(!Required_strict($req))
		return;
	$missing = Required_missing($typ, $req, $files, $isNew);
	if(count($missing))
		my_die(t9n("[RU]Не заполнены обязательные поля[EN]Mandatory fields are empty").": ".implode(", ", $missing), "400 Bad Request");
}
function ApplyMNew($id, $up, $files)
{
	global $z, $a, $arg, $obj, $t, $blocks;
	$req_list = array();
	$newRefCreated = array();
			if($up == 0)
				my_die(t9n("[RU]Недопустимые данные: up=0. Установите значение=1 для независимых объектов.[EN]Data is invalid: up=0. Set up=1 for independent objects."));
			if($id == 0)
				my_die(t9n("[RU]Недопустимый id=0.[EN]Invalid id=0."));
			if($id === "")
				my_die(t9n("[RU]Недопустимый пустой id[EN]Invalid empty id"));
			Check_Rec_masks(0, $_REQUEST, $id);	# python2node#1008: новая запись — в пределах масок роли
			if($up > 1)
				Check_Rec_masks($up);
		    # Check if the Type exists and has reqs
			$data_set = Exec_sql("SELECT obj.t, obj.ord, req.id, req.t reqt, req.val, def.t base"
			                        ." FROM $z obj LEFT JOIN $z req ON req.up=$id AND req.t!=req.up LEFT JOIN $z def ON def.id=req.t"
			                        ." WHERE obj.id=$id AND obj.up=0"
								, "Check Obj type&reqs");
			if($row = mysqli_fetch_array($data_set)){
				$val = isset($_REQUEST["t$id"]) ? $_REQUEST["t$id"] : "";
			    if(($GLOBALS["basics"][$row["t"]] == "REPORT_COLUMN") && ((int)$val != 0))
			        CheckRepColGranted($val);
				$base_typ = $row["t"];
				$has_reqs = strlen($row["id"]);
				$unique = $row["ord"];	# Ord=1 means the Obj must be unique
				# #5220: число в NUMBER/SIGNED — до вставки и до подстановки значений по умолчанию
				Number_check($id, isset($GLOBALS["basics"][$base_typ]) ? $GLOBALS["basics"][$base_typ] : "", $_REQUEST);
			    do{
			        $req_list[$row["id"]] = $row["reqt"];
			        if(!isset($_REQUEST["t".$row["id"]]) && ($GLOBALS["basics"][$row["base"]] !== "BUTTON")){
					if(FieldAttrsHasMulti($row["val"]))
						$GLOBALS["MULTI"][$row["id"]] = $row["reqt"];
					$attrs = FieldAttrsDefaultValue($row["val"]);
    					if($attrs !== ""){
    					    if(isset($_REQUEST["NEW_".$row["id"]]) && isset($GLOBALS["REF_typs"][$t])) 
    					        continue; // "NEW_" was submitted for the Ref, skip the default value
    						$v = BuiltIn($attrs); # Calc predefined value
    						if($v == $attrs){ # BuiltIn gave nothing - try calculatables
    							$id_bak = $GLOBALS["id"];	# Get_block_data работает с глобальным $id
    							$GLOBALS["id"] = $id;
    							Get_block_data($attrs);
    							$GLOBALS["id"] = $id_bak;   # Restore ID and Block info
    							if(isset($blocks[$attrs][strtolower($attrs)])){
    								if(count($blocks[$attrs][strtolower($attrs)]) === 1)
    									$v = array_shift($blocks[$attrs][strtolower($attrs)]);
    								else
    								    continue;
    							}
        						elseif(isset($blocks[$attrs])){
    								$tmp = array_shift($blocks[$attrs]);
        						    if(count($tmp) === 1)
        								$v = array_shift($tmp);
    								else
    								    continue;
        						}
    						}
    						$GLOBALS["DEFVAL"][$row["id"]] = true;
    						$GLOBALS["GRANTS"][$row["id"]] = "WRITE";
        			        $_REQUEST["t".$row["id"]] = $v;
    					}
			        }
			    } while($row = mysqli_fetch_array($data_set));

				# Calc the order
				$ord = 1;
				if($up != 1){
					if($row = mysqli_fetch_array(Exec_sql("SELECT up FROM $z WHERE id=$up", "Check the object "))){
						if($row[0] == 0)
    					    my_die(t9n("[RU]Родительский объект $up - метаданные.[EN] The parent object $up is metadata."));
					}
					else
					    my_die(t9n("[RU]Родительский объект $up не найден.[EN]The parent object $up not found."));
					Check_Grant($up, $id);
					$ord = Calc_Order($up, $id);
				}
				elseif(Grant_1level($id) != "WRITE")
					my_die(t9n("[RU]У вас нет прав на создание объектов этого типа.[EN]You don't have permission to create this type of object"), "403 Forbidden");
				# Calc the default value
				if($val == ""){
					if($GLOBALS["REV_BT"][$base_typ] == "NUMBER"){
					    if($unique){ # For the unique numeric Obj find the maximum Val (if there are no non-empty reqs) and use its ID
    						$data_set = Exec_sql("SELECT MAX(CAST(val AS UNSIGNED)) val FROM $z WHERE t=$id AND up=$up", "Get max Val of numeric Obj");
    						$max_val = 0;
    						if($row = mysqli_fetch_array($data_set))
    							if($row[0] > 0)
    								$max_val = $row[0];
    
    						$data_set = Exec_sql("SELECT id FROM $z obj WHERE t=$id AND val=$max_val AND up=$up
    												AND NOT EXISTS(SELECT * FROM $z reqs WHERE up=obj.id)", "Get 'empty' numeric Obj");
    						if($row = mysqli_fetch_array($data_set)){
    							$a= "edit_obj";	# Get the first empty object and go Editing it
    							return array("rec" => (int)$row[0], "id" => $row[0], "json" => "");
    						}
    						else
    							$val = $max_val + 1;
					    }
					    else
					        $val = 1;
					}
					elseif($GLOBALS["REV_BT"][$base_typ] == "DATE") # Default Date is Today
						$val = Format_Val($base_typ, date("d", time() + $GLOBALS["tzone"]));
					elseif($GLOBALS["REV_BT"][$base_typ] == "DATETIME") # Default Datetime is Now
						$val = time();
					elseif($GLOBALS["REV_BT"][$base_typ] == "SIGNED") # Default number is 1
						$val = 1;
					else	# Set the Order instead of the empty Value
						$val = $ord;
				}
				else
					$val = Format_Val($base_typ, BuiltIn($val));
				# The Type must be unique - let's check this
				$hasKeyReqs = $unique ? false : (!isset($max_val) && count(UniqueKeyReqs($id)) > 0);
				if(!isset($max_val) && ($unique || $hasKeyReqs))
					if($row = FindUniqueRecordDuplicateFromRequest($id, 0, $up, $val, $_REQUEST, (bool)$unique))
						if(strlen($row[0])){
						    $msg = t9n("[RU]Запись уже существует[EN]The record already exists");
                			$arg = "exists1=1";
                			$json ="{\"id\":$row[0],\"obj\":$id,\"ord\":".$row[1].",\"next_act\":\"edit_obj\",\"args\":\"$arg\",\"val\":\"".htmlentities($val)."\",\"warning\":\"$msg\"}";
                			$next = $id;
                			if($has_reqs){ # If the Typ has any Reqs - call the Object editor
    						    $obj = $id;
                				$next = $row[0];
                			    $a = "edit_obj";
    						}
                			else{
                				$a = "object";
                				if($up != 1)
                					$arg .= "&F_U=$up";  # Retain this for Array elements only
                			}
                			return array("rec" => (int)$row[0], "id" => $next, "json" => $json, "warning" => $msg);
						}
			}
			else
				OpFail(t9n("[RU]Проверка типа неуспешна[EN]Type check failed"));
			Required_check($id, $_REQUEST, $files, TRUE);	# #5219: до вставки — отказ не оставляет записи
			$i = Insert($up, $ord, $id, $val, "Add Object");
#print_r($GLOBALS); die();
# Now insert all the reqs, that might be submitted
			foreach($_REQUEST as $key => $value)
			if($key != "t$id"){ // Skip the object itself
			    if(isset($newRefCreated[$key])) // "NEW_" was submitted and processed
			        continue;
				if(substr($key, 0, 4) === "NEW_"){
				    $t = substr($key, 4);
    				if(!isset($GLOBALS["REQ_TYPS"][$t]))
    					Get_Current_Values($i, $id);
					if(strlen($value) && isset($GLOBALS["REF_typs"][$t])) # Check if we got a new Object to create for reference
					{
						if($row = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE val='".addslashes($value)
																."' AND t=".$GLOBALS["REF_typs"][$t], "Check if the Ref exists (_m_new)")))
							$value = $row["id"];
						elseif(Grant_1level($GLOBALS["REF_typs"][$t]) == "WRITE")
							$value = Insert(1, 1, $GLOBALS["REF_typs"][$t], addslashes($value), "Insert the new Ref Obj (_m_new)");
						else
							OpFail(t9n("[RU]У вас нет прав на создание объектов этого типа (".$GLOBALS["REF_typs"][$t].").[EN]You don't have permission to create (".$GLOBALS["REF_typs"][$t].") type of object."));
						$key = "t$t";
						$newRefCreated[$key] = TRUE;
					}
					else
					    continue;
				}
				else
    				$t = substr($key, 1); # Cut the Typ from the Var named tTyp
    			if(!isset($req_list[$t])) # Check if the type exists
    			    continue;
				if((substr($key, 0, 1) != "t") || ($t == 0)) # Out of scope
				{
					if(substr($key, 0, 7) == "SEARCH_")	# Pass the Req list filter in case we got one
						$arg .= "$key=$value&";
					continue;
				}
				if(!isset($GLOBALS["REQ_TYPS"][$t]))
					Get_Current_Values($i, $id);
#				$req_id = $GLOBALS["REQ_TYPS"][$t]; # Current Requisite's ID
#print_r($GLOBALS); die(" $id $i $t ");
				# Format the value
/*
				if(($GLOBALS["REV_BT"][$t] == "NUMBER") && ($value != 0))
					$v = (int)$value;
				elseif(($GLOBALS["REV_BT"][$t] == "SIGNED") && ($value != 0))
					$v = (double)$value;
				else
*/
				if(in_array($t, array(101, 102, 103, 132, 49)))
					$v = Format_Val($t, $value);
				else
					$v = Format_Val($t, BuiltIn($value));

				Check_Grant($i, $t); # Check the grant to change the Req
				if(strlen($value) != 0){  # Non empty Value
					if(isset($GLOBALS["REF_typs"][$t])){
						$refs = explode(",", $v);
						foreach($refs as $v){
    						if(!is_numeric($v)){ // Check if the ref was provided as its value, not id
								if($GLOBALS["REF_typs"][$t] === "1") // A free link type
									continue;
								$v = trim($value);
								if($row = mysqli_fetch_assoc(Exec_sql("SELECT id FROM $z WHERE val='".addcslashes($v, "\\\'")."' AND t=".$GLOBALS["REF_typs"][$t]
																, "Find Ref by value and type")))
									$v = $row["id"];
								elseif(Grant_1level($GLOBALS["REF_typs"][$t]) === "WRITE")
									$v = Insert(1, 1, $GLOBALS["REF_typs"][$t], $v, "Insert new Record for the Ref req"); # Create the new Value
								else
									continue;
							}
    						$v = (int)$v;
    						if($row = mysqli_fetch_array(Exec_sql("SELECT val FROM $z WHERE id=$v AND t=".$GLOBALS["REF_typs"][$t], "Check Ref's req Type"))){
    						    if(!isset($GLOBALS["DEFVAL"][$t]))
        							Check_Val_granted($GLOBALS["REF_typs"][$t], $row["val"], $v);
    							Insert($i, 1, $v, "$t", "Insert new Ref req"); # A new Value
    							if(!isset($GLOBALS["MULTI"][$t]))
    							    break;
    						}
    						else
            					continue;
						}
#							my_die(t9n("[RU]Неверный тип объекта ($t) с ID=$v или объект не найден [EN]Invalid object type with ID=$v or the object was not found"));
					}
					elseif($t == PASSWORD)
						Insert($i, 1, $t, Pwd_hash($v), "Insert a first time password");
					elseif(Mail_is_settings_pwd($i, $t))	# #5494: пароль приложения почты - шифротекст сервера
						Insert($i, 1, $t, Mail_secret_encrypt($v), "Insert encrypted mail password");
					else
						Insert($i, 1, $t, $v, "Insert new non-empty req");
				}
			}
		    #mywrite($GLOBALS["TRACE"]);
			# Upload the files
			foreach($files as $key => $value)
				if(strlen($value["name"]) > 0)
				{
					$t = substr($key, 1); # Cut the Typ from the Var named tTyp
					if((substr($key, 0, 1) != "t") || ($t == 0)) # Out of scope
						continue;
					if(Check_Grant($i, $t))
					{
						BlackList(substr(strrchr($value["name"], '.'), 1));
						$req_id = Insert($i, 1, $t, $value["name"], "Insert new Filename");
						if(!file_exists(UPLOAD_DIR))
							mkdir(UPLOAD_DIR);
						$subdir = GetSubdir($req_id);
						if(!file_exists($subdir))
							@mkdir($subdir);
						if(!move_uploaded_file($value['tmp_name']
											, $subdir."/".GetFilename($req_id).".".substr(strrchr($value["name"],'.'),1)))
							OpFail(t9n("[RU]Не удалось загрузить файл[EN]File uploading failed"));
					}
				}
			$next = $id;
			if($has_reqs) # If the Typ has any Reqs - call the Object editor
			{
			    $a = "edit_obj";
				$next = $i;
    			$arg = "new1=1&$arg";
			}
			else
			{
				$a = "object";
				if($up != 1)
					$arg = "F_U=$up";  # Retain this for Array elements only
			}
			$obj=$i;
			return array("rec" => (int)$i, "id" => $next
				, "json" => "{\"id\":$i,\"obj\":$obj,\"ord\":$ord,\"next_act\":\"$a\",\"args\":\"$arg\",\"val\":\"".htmlentities(Format_Val_View($base_typ, $val))."\"}");
}
function ApplyMSave($id, $req, $files)
{
	global $z, $a, $arg, $obj, $next_act;
			# Get the Object's ID value and Type
			if($id === "")
			    my_die(t9n("[RU]Неверный ID[EN]Invalid ID"));
			$result = Exec_sql("SELECT a.val, a.t typ, a.up, a.ord, typs.t, typs.ord uniq FROM $z typs, $z a WHERE typs.id=a.t AND a.id=$id", "Get current Val and Type");
			if($row = mysqli_fetch_array($result))
				$cur_val = $row["val"];
			else
				OpFail("No such record");
			if($row["up"]==0)
				OpFail("Cannot update meta-data");
			$typ = $row["typ"];
			$base_typ = $GLOBALS["basics"][$row["t"]];
			$unique = (int)$row["uniq"];
			Check_Rec_masks($id, $req);	# python2node#1008: маски строк — и на запись
			if(!isset($req["copybtn"]))
				Required_check($typ, $req, $files, FALSE);	# #5219: до первой записи
			Number_check($typ, $base_typ, $req);	# #5220: число в NUMBER/SIGNED — тоже до первой записи
			$up = $row["up"];
			if($up > 1)
				$arg = "F_U=$up";  # Retain this for Array elements only
			$GLOBALS["REV_BT"][$typ] = $GLOBALS["REV_BT"][$row["t"]];

			$search_str = "";
			foreach($req as $key => $value) # Check if we have some search criteria for Ref lists
				if((substr($key, 0, 7) == "SEARCH_") && (strlen($value)))
					if($value != $req["PREV_$key"]){	# we have this updated
						$search[substr($key, 7)] = $value;
						$search_str .= "&$key=$value"; # Pass the criteria via GET - prepare the address string
					}
#print_r($GLOBALS); die();
			if(isset($req["copybtn"])){ # Check if we have to make a copy of the Obj
				Check_Grant($id);
				$copy = TRUE;
				if($up > 1)
					$ord = Calc_Order($up, $typ);
				else
					$ord = 1;
				# Copy the object and replace its ID
				$old_id = $id;
				if(strlen($req["t$typ"]))	# Get the object Val from the form - this might be updated
					$GLOBALS["REQS"][$typ] = $cur_val = $req["t$typ"];	# and update the current Val
				$id = Insert($up, $ord, $typ, $cur_val, "Copy the object");
				Populate_Reqs($old_id, $id);	# Populate requisites' reqs
            	Insert_batch("", "", "", "", "Flush Copy");
#print_r($GLOBALS);die($block."!");
				if(isset($GLOBALS["BOOLEANS"]))  # Clean the previous set of reqs in case we copy the Obj
					unset($GLOBALS["BOOLEANS"]);
			    $arg = "copied1=1&";
			}
			else{
			    $arg = "saved1=1&";
				$copy = FALSE;
			}

			$GLOBALS["REQ_TYPS"][$typ] = $id;
			Get_Current_Values($id, $typ);
			$GLOBALS["REQS"][$typ] = $cur_val;
			if(!$copy){
				$keyReqs = $unique ? array() : UniqueKeyReqs($typ);
				$hasSubmittedKeyReqs = $unique ? false : UniqueKeyRequestHasSubmittedKeyReq($req, $keyReqs);
				if($unique || $hasSubmittedKeyReqs){
					$uniqueVal = $cur_val;
					if(isset($req["t$typ"]) && !Skip_hidden_pwd($typ, $req["t$typ"]))	# #5494: маска не перезаписывает PWD-реквизиты
						$uniqueVal = UniqueKeyNormalizeValue($typ, $req["t$typ"]);
					CheckUniqueRecordFromRequest($typ, $id, $up, $uniqueVal, $req, (bool)$unique);
				}
			}
			trace("GLOBALS[REQS] " . print_r($GLOBALS["REQS"], TRUE));

			foreach($req as $key => $value){
				trace("_REQUEST $key");
				$t = substr($key, 1); # Cut the Typ from the Var named tTyp
				if((substr($key, 0, 1) != "t") || ($t == 0) || !is_numeric($t)) # Out of scope or empty
					continue;
				$req_id = isset($GLOBALS["REQ_TYPS"][$t]) ? $GLOBALS["REQ_TYPS"][$t] : 0; # Current Requisite's ID
				if(!in_array($t, array("101", "102", "103", "132", "49")))
				    $value = BuiltIn($value);
				# Format the value
				if(!isset($GLOBALS["REF_typs"][$t]))
				    $v = Format_Val($t, $value);
				else
				    $v = $value;
				if(Skip_hidden_pwd($t, $v)) // Skip hidden PWDs (#5494: also PWD-typed requisites)
			        continue;

				if(isset($req["NEW_$t"]) && isset($GLOBALS["REF_typs"][$t]))
					if(strlen($req["NEW_$t"])) # Check if we got a new Object to create for reference
					{
						$value = $req["NEW_$t"];
						if($row = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE val='".addslashes($req["NEW_$t"])
																."' AND t=".$GLOBALS["REF_typs"][$t], "Check if the Ref exists")))
							$v = $row["id"];
						elseif(Grant_1level($GLOBALS["REF_typs"][$t]) == "WRITE")
							$v = Insert(1, 1, $GLOBALS["REF_typs"][$t], addslashes($req["NEW_$t"]), "Insert the new Ref Obj");
						else
							OpFail(t9n("[RU]У вас нет прав на создание объектов этого типа (".$GLOBALS["REF_typs"][$t].").[EN]You don't have permission to create (".$GLOBALS["REF_typs"][$t].") type of object."));
					}
				# Check if the user tries to set a read-only Object in a report
    		    if($base_typ == "REPORT_COLUMN")
					if(($t == REP_COL_SET) || ($t == $typ))
					    if((strlen($req["t".REP_COL_SET]) != 0))
                            if(($req["t$typ"] !== $GLOBALS["REQS"][$typ]) || ($req["t".REP_COL_SET] != $GLOBALS["REQS"][REP_COL_SET]))
        					    CheckRepColGranted($req["t$typ"], "WRITE");
                
			    trace("Check if the value was modified");
				if(isset($GLOBALS["MULTI"][$t])){
					trace("Compile the array of current refs, if any");
					$cur_value = Array(); # Compile the array of current refs, if any
					if(is_array($GLOBALS["ObjectReqs"][$t]["multiselect"]["val"])){
						trace(" there are some");
						foreach($GLOBALS["ObjectReqs"][$t]["multiselect"]["val"] as $ref){
							$cur_value[$ref] = $ref;
							trace("current refs - $ref");
						}
					}
					$GLOBALS["REQS"][$t] = implode(",", $cur_value);
				}
				if($v != $GLOBALS["REQS"][$t]){	# Check if the value was modified
				    trace(" it was");
					if($t == $typ){
						Check_Grant($id); # Check the grant to change the Object
    					# Check if the user tries to set a forbidden Object - barred in their role
            		    if($base_typ == "REPORT_COLUMN")
            		        CheckRepColGranted((int)$v);
    					# Check if the user tries to rename the admin
            	        if(($typ == USER) && ($GLOBALS["REQS"][$t] === $z))
							my_die(t9n("[RU]Нельзя изменить имя администратора, лучше создайте нового[EN]Please create another user instead of renaming the admin"));
					}
					elseif($t == REP_COL_SET)
					    CheckRepColGranted($cur_val, "WRITE");
					elseif(!Check_Grant($id, $t, "WRITE", FALSE)){ # Check the grant to change the Req
					    trace("REQS:");
						foreach($GLOBALS["REQS"] as $k => $v)
						    trace(" $k => $v");
					    trace("ObjectReqs:");
						foreach($GLOBALS["ObjectReqs"] as $k => $v)
						    trace(" $k => ".print_r($v, true));
						my_die(t9n("[RU]У вас нет доступа к реквизиту объекта: $id, $t (".$GLOBALS["GRANTS"][$row["t"]]
                    			.")[EN]The object is not granted: $id, $t (".$GLOBALS["GRANTS"][$row["t"]].")"));
					}
					trace("Is empty or what?");
					if(is_array($value) || strlen($value) != 0){  # Non empty Value
						trace("Non empty Value for $t");
						if(isset($GLOBALS["REF_typs"][$t])){
       				        if(!is_array($value))
       				            $value = explode(",", $value); # There might be comma separated IDs
							foreach($value as $ref){
								if((int)$ref > 0){
									if($row = mysqli_fetch_array(Exec_sql("SELECT t, val FROM $z WHERE id=".((int)$ref)." AND (t=".$GLOBALS["REF_typs"][$t]." OR ".$GLOBALS["REF_typs"][$t]."=1)", "Check Ref's Type"))){
										if($GLOBALS["REF_typs"][$t] === "1") # Link to any table
											$GLOBALS["REF_typs"][$t] = $row["t"];
										Check_Val_granted($GLOBALS["REF_typs"][$t], $row["val"], (int)$ref);
										if(isset($search[$t]))
											unset($search[$t]); # Clean the search criteria to leave the form
										if(isset($GLOBALS["MULTI"][$t])){
											trace("Check the current list of refs");
											foreach($cur_value as $cur_ref){ # Check the current list of refs
												trace(" $cur_ref === $ref");
												if($cur_ref === $ref){
													trace("Ref $ref is on the list - drop as existing and continue");
													unset($cur_value[$ref]); # The ref is on the list - drop as existing and continue
													continue 2;
												}
											}
											Insert($id, 1, (int)$ref, "$t", "Insert new Ref"); # A new Value
											checkDuplicatedReqs($id, $t);
										}
										elseif($req_id == 0){
											Insert($id, 1, (int)$ref, "$t", "Insert new Ref"); # A new Value
											checkDuplicatedReqs($id, $t);
											break; # Take the first one only
										}
										else{
											Exec_sql("UPDATE $z SET t=".((int)$ref)." WHERE id=$req_id", "Update Reference");
											break; # Take the first one only
										}
									}
									else
										my_die(t9n("[RU]Неверный тип объекта с ID=$v или объект не найден[EN]Invalid object type with ID=$v or the object was not found"));
								}
							}
							$cleaned = FALSE;
							if(isset($GLOBALS["MULTI"][$t])) # Clean the refs that was not found on the new list
								foreach($cur_value as $cur_ref){
									$cleaned = TRUE;
       				                Exec_sql("DELETE FROM $z WHERE t=$cur_ref AND up=$id AND val='$t'", "Drop the removed Ref Attr");
								}
						}
						else{
        					if($t == PASSWORD) // Encrypt the password in case it's updated
        						$v = Pwd_hash($v);
        					elseif(Mail_is_settings_pwd($id, $t))	# #5494: пароль приложения почты - шифротекст сервера
        						$v = Mail_secret_encrypt($v);
            				trace("BuiltIn $v of ".$t." = ".BuiltIn($v));
            				trace(" base = ".$GLOBALS["REV_BT"][$t]);
        					#$v = Format_Val($t, BuiltIn($v));
							if((int)$req_id === 0){
								Insert($id, 1, $t, $v, "Insert new non-empty rec");
                    			checkDuplicatedReqs($id, $t);
							}
							else
								Update_Val($req_id, $v);
						}
					}
					elseif(isset($GLOBALS["MULTI"][$t])){ # The multi Ref Value was cleared
						foreach($cur_value as $cur_ref) # Clean all the refs
							Exec_sql("DELETE FROM $z WHERE t=$cur_ref AND up=$id AND val='$t'", "Drop the removed Ref Attr");
					}
					else{ # The Value was cleared, and it's not a multi Ref
					    if($req_id == 0)
							$GLOBALS["warning"] .= t9n("[RU]Пустой тип реквизита![EN]Empty attribute type")."<br>";
						elseif($t != $typ){
							if($base_typ === "FILE"){ // Remove the file from the server
								Delete($req_id);
								@RemoveDir(GetSubdir($req_id)."/".GetFilename($req_id).".".substr(strrchr($value,'.'),1));
							}
							else
								Exec_sql("DELETE FROM $z WHERE id=$req_id OR up=$req_id", "Delete Empty Obj");
						}
						else # We cannot clear the Object's Val (just skip the action)
							$GLOBALS["warning"] .= t9n("[RU]Нельзя оставить пустым имя объекта![EN]Object name cannot be blank!")."<br>";
					}
				}
				if($GLOBALS["REV_BT"][$t] == "BOOLEAN")  # Forget the processed boolean Req
					unset($GLOBALS["BOOLEANS"][$t]);
			}
#print_r($GLOBALS); die();
# Drop all empty Logical Object's Reqs (those not confirmed by the edit form)
			if(isset($GLOBALS["BOOLEANS"]))
				foreach($GLOBALS["BOOLEANS"] as $key => $value)
					if(isset($req["b$key"]))	# The Req wasn't present in the edit form
						if(Check_Grant($id, $key, "WRITE", FALSE))	# Don't stop in case the user has no Grant - we won't change anything
							Exec_sql("DELETE FROM $z WHERE id=".$GLOBALS["REQ_TYPS"][$key], "Clear empty boolean Reqs");
#print_r($GLOBALS); die();
			foreach($files as $key => $value)
				if(strlen($value["name"]) > 0)
				{
					$t = substr($key, 1); # Cut the Typ from the Var named tTyp
					if((substr($key, 0, 1) != "t") || ($t == 0)) # Out of scope
						continue;
					$tmp = explode("/", $value["name"]);
					$value["name"] = array_pop($tmp);

					if(Check_Grant($id, $t))
					{
						BlackList(substr(strrchr($value["name"], '.'), 1));
						if(!file_exists(UPLOAD_DIR))
							mkdir(UPLOAD_DIR);

						$req_id = $GLOBALS["REQ_TYPS"][$t]; # Current Requisite's ID
						if((int)$req_id > 0)
							Update_Val($req_id, $value["name"]); # update the filename in the DB
						else  # The filename was empty
							$req_id = Insert($id, 1, $t, $value["name"], "Insert new Filename");

						$subdir = GetSubdir($req_id);
						if(!file_exists($subdir))
							@mkdir($subdir);
						if(!move_uploaded_file($value['tmp_name']
											, $subdir."/".GetFilename($req_id).".".substr(strrchr($value["name"],'.'),1)))
							OpFail(t9n("[RU]Не удалось загрузить файл[EN]File uploading failed")." ".$value['tmp_name']."->".$subdir."/".GetFilename($req_id).".".substr(strrchr($value["name"],'.'),1));
					}
				}
#print_r($GLOBALS); die();
			if(isset($search))  # We're searching the dropdown list
			{
				$a = "edit_obj";
				$arg = str_replace("%", "%25", $search_str);
				return $id;	# Выходим из обработчика: это режим поиска по выпадающему списку
			}
# Check, if there are NOT NULL reqs not filled in, and stay in Edit mode, if any
			if(isset($GLOBALS["NOT_NULL"]))
				foreach($GLOBALS["NOT_NULL"] as $key => $value)
					if(Check_Grant($typ, $key, "WRITE", FALSE)) # The object is NOT_NULL and we have the grant to change it
					{
						if((isset($req["t$key"]) ? strlen($req["t$key"]) : TRUE) // Skip not received reqs
						  || (isset($req["NEW_$key"]) ? strlen($req["NEW_$key"]) : FALSE)
						  || (isset($GLOBALS["ARR_typs"][$key]) && ($GLOBALS["REQS"][$key] != 0))
						  || isset($req["copybtn"])
						  || (isset($GLOBALS["MULTI"][$key]) && (count($GLOBALS["ObjectReqs"][$key]["multiselect"]["id"])>0)))
							continue;
						if(!isset($GLOBALS["warning"]))
						    $GLOBALS["warning"] = "";
						$GLOBALS["warning"] .= t9n("[RU]Данные сохранены. Необходимо заполнить реквизиты, выделенные красным[EN]The data are saved. The attributes marked red are mandatory")."!<br>";
					    $next_act = ""; # Prevent redirection in case something is missing
						
						break;
					}
			if(isset($GLOBALS["warning"])) # In case we got warnings - stay in Edit mode
			{
    			$a = "edit_obj";
				$arg .= (isset($req["tab"]) ? "tab=".(int)$req["tab"] : "")."&warning=".$GLOBALS["warning"];
            	$obj = $id;
			}
			else
			{
				$arg .= "F_U=$up&F_I=$id";
    			$a = "object"; # Show this Object after we finish editing it
            	$obj = $id;
            	$id = $typ;
			}
	return $id;
}
# </m-batch-4981>

# <button-triggers-866> Триггеры колонок-кнопок (python2node#866): связка движка
# include/button_triggers.php с ядром. Движок вызывает функции порта (BtCorePort), здесь
# они сделаны на Exec_sql/ApplyOp/ИИ-агенте. Описание — docs/kb/button-columns.md.
function BtCorePort(){
	return array("meta" => "BtMeta", "record" => "BtRecord", "write" => "BtCoreWrite"
		, "query" => "BtQueryLoopback", "check" => "BtCheckQuery", "prompt" => "BtPromptSubmit", "promptGate" => "BtPromptGate"
		, "user" => "BtLoadUser", "defer" => "BtDefer", "warn" => "BtWarn", "log" => "BtLog");
}
function BtLog($msg){ wlog("[button] ".$msg, "log"); }
function BtWarn($msg){ $GLOBALS["BT_WARN"][] = $msg; }
# Накопленные предупреждения триггеров одной строкой (и очистка)
function BtDrainWarnings(){
	$w = isset($GLOBALS["BT_WARN"]) ? $GLOBALS["BT_WARN"] : array();
	$GLOBALS["BT_WARN"] = array();
	return count($w) ? implode("<br>", $w)."<br>" : "";
}
# Запрос пишет сам ИИ-агент (client=ai) — его записи триггеры не запускают
function BtSkipRequest(){
	foreach(array($_GET, $_POST) as $src)
		if(isset($src["client"]) && is_string($src["client"]) && strtolower($src["client"]) === "ai")
			return TRUE;
	return FALSE;
}
# Цепочка триггеров, пришедшая с запросом (запрос отчёта триггера: bt_chain=колонки через запятую)
function BtChainFromRequest(){
	$raw = isset($_GET["bt_chain"]) ? (string)$_GET["bt_chain"] : (isset($_POST["bt_chain"]) && is_string($_POST["bt_chain"]) ? $_POST["bt_chain"] : "");
	$chain = array();
	foreach(explode(",", $raw) as $c)
		if(ctype_digit(trim($c)) && count($chain) < 10)
			$chain[] = (int)trim($c);
	return $chain;
}
# Метаданные таблицы для движка: имя, базовый тип, колонки в порядке ord (кешируется на запрос)
function BtMeta($typ){
	global $z;
	$typ = (int)$typ;
	if(isset($GLOBALS["BT_META"][$typ]))
		return $GLOBALS["BT_META"][$typ];
	$meta = null;
	$row = mysqli_fetch_array(Exec_sql("SELECT val, t FROM $z WHERE id=$typ AND up=0", "Button triggers: table"));
	if($row){
		$cols = array();
		$data_set = Exec_sql("SELECT a.id, a.val attrs, CASE WHEN a.t=1 OR refs.id IS NOT NULL THEN 1 ELSE 0 END isref"
				.", CASE WHEN refs.id IS NULL THEN typs.t ELSE refs.t END base_typ"
				.", CASE WHEN a.t=1 THEN a.val WHEN refs.id IS NULL THEN typs.val ELSE refs.val END val"
			." FROM $z a LEFT JOIN $z typs ON typs.id=a.t AND a.t!=1"
			." LEFT JOIN $z refs ON refs.id=typs.t AND refs.t!=refs.id"
			." WHERE a.up=$typ AND NOT (a.t=a.up AND a.ord=0) ORDER BY a.ord", "Button triggers: columns");
		while($c = mysqli_fetch_array($data_set))
			$cols[] = array("id" => (int)$c["id"], "name" => FieldAttrsAlias($c["attrs"], (string)$c["val"])
				, "base" => isset($GLOBALS["REV_BT"][$c["base_typ"]]) ? $GLOBALS["REV_BT"][$c["base_typ"]] : ""
				, "ref" => (bool)$c["isref"], "attrs" => (string)$c["attrs"]);
		$meta = array("id" => $typ, "name" => (string)$row["val"]
			, "base" => isset($GLOBALS["REV_BT"][$row["t"]]) ? $GLOBALS["REV_BT"][$row["t"]] : "", "cols" => $cols);
	}
	$GLOBALS["BT_META"][$typ] = $meta;
	return $meta;
}
# Значение для подстановок — как его видит пользователь
function BtViewValue($base, $val){
	$val = (string)$val;
	$tz = isset($GLOBALS["tzone"]) ? (int)$GLOBALS["tzone"] : 0;
	if($val === "")
		return $val;
	if($base === "DATE")
		return strlen($val) > 8 ? date("d.m.Y", (int)$val + $tz) : substr($val, 6, 2).".".substr($val, 4, 2).".".substr($val, 0, 4);
	if($base === "DATETIME" && is_numeric($val))
		return date("d.m.Y H:i:s", (int)$val + $tz);
	if($base === "FILE" && strpos($val, ":"))
		return substr($val, strpos($val, ":") + 1);
	return $val;
}
# Снимок записи: тип, главное значение и значения колонок (ссылки — значения записей, через запятую)
function BtRecord($id){
	global $z;
	$id = (int)$id;
	if($id <= 0)
		return null;
	$row = mysqli_fetch_array(Exec_sql("SELECT t, val, up FROM $z WHERE id=$id", "Button triggers: record"));
	if(!$row || (int)$row["up"] === 0)
		return null;
	$meta = BtMeta((int)$row["t"]);
	if(!$meta)
		return null;
	$scalar = array();
	$refs = array();
	foreach($meta["cols"] as $col)
		if($col["ref"])
			$refs[$col["id"]] = TRUE;
		else
			$scalar[$col["id"]] = $col["base"];
	$values = array();
	$data_set = Exec_sql("SELECT c.t, c.val, r.val rval FROM $z c LEFT JOIN $z r ON r.id=c.t WHERE c.up=$id ORDER BY c.ord", "Button triggers: record values");
	while($c = mysqli_fetch_array($data_set)){
		$t = (int)$c["t"];
		if(isset($scalar[$t]))	# Реквизит опознаём по t (колонке), а ссылку — по val, только если t не колонка
			$values[$t] = BtViewValue($scalar[$t], $c["val"]);
		elseif(ctype_digit((string)$c["val"]) && isset($refs[(int)$c["val"]])){
			$k = (int)$c["val"];
			$values[$k] = (isset($values[$k]) && $values[$k] !== "" ? $values[$k]."," : "").(string)$c["rval"];
		}
	}
	return array("id" => $id, "type" => (int)$row["t"], "up" => (int)$row["up"], "val" => BtViewValue($meta["base"], $row["val"]), "values" => $values);
}
# Пользователь, от имени которого выполняется действие: id записи «Пользователь» или логин.
# Удалён — не найден; без роли — закрыт (Validate_Token такого не пускает). Нет токена —
# выпускается, как при входе (updateTokens).
function BtLoadUser($ref){
	global $z;
	if((is_int($ref) || ctype_digit((string)$ref)) && (int)$ref === 0 && isset($GLOBALS["GLOBAL_VARS"]["user_id"]) && (string)$GLOBALS["GLOBAL_VARS"]["user_id"] === "0")
		return array("user" => "admin", "user_id" => 0, "role" => "admin", "role_id" => ADMINROLE
			, "token" => Admin_token($z), "xsrf" => Admin_xsrf($z), "grants" => FALSE);
	$where = (is_int($ref) || ctype_digit((string)$ref)) ? "u.id=".(int)$ref : "u.val='".addslashes((string)$ref)."'";
	$row = mysqli_fetch_array(Exec_sql("SELECT u.id, u.val, role_def.id r, role_def.val role, tok.val tok, xsrf.val xsrf FROM $z u"
			." LEFT JOIN ($z r CROSS JOIN $z role_def) ON r.up=u.id AND role_def.id=r.t AND role_def.t=".ROLE
			." LEFT JOIN $z tok ON tok.up=u.id AND tok.t=".TOKEN." AND ".Token_key_sql("tok")
			." LEFT JOIN $z xsrf ON xsrf.up=u.id AND xsrf.t=".XSRF
			." WHERE u.t=".USER." AND $where LIMIT 1", "Button triggers: run-as user"));
	if(!$row)
		throw new Exception(t9n("[RU]пользователь «".$ref."» не найден — действие не выполнено[EN]user '".$ref."' not found — the action was not run"));
	if(!$row["r"])
		throw new Exception(t9n("[RU]у пользователя «".$row["val"]."» нет роли (доступ закрыт) — действие не выполнено[EN]user '".$row["val"]."' has no role (access closed) — the action was not run"));
	$tok = (string)$row["tok"];
	$xsrf = (string)$row["xsrf"];
	if($tok === ""){
		$tok = secureToken();
		Insert($row["id"], 1, TOKEN, $tok, "Issue token for a button action user");
	}
	if($xsrf === ""){
		$xsrf = xsrf($tok, $z);
		Insert($row["id"], 1, XSRF, $xsrf, "Issue xsrf for a button action user");
	}
	return array("user" => strtolower($row["val"]), "user_id" => (int)$row["id"], "role" => strtolower($row["role"])
		, "role_id" => $row["r"], "token" => $tok, "xsrf" => $xsrf, "grants" => TRUE);
}
# Выполнить $fn от имени пользователя $user (null — текущий): подменяются GLOBAL_VARS и GRANTS
function BtAsUser($user, $fn){
	if(!$user)
		return $fn();
	$savedVars = isset($GLOBALS["GLOBAL_VARS"]) ? $GLOBALS["GLOBAL_VARS"] : array();
	$savedGrants = isset($GLOBALS["GRANTS"]) ? $GLOBALS["GRANTS"] : array();
	foreach(array("user", "user_id", "role", "role_id", "token", "xsrf") as $k)
		$GLOBALS["GLOBAL_VARS"][$k] = $user[$k];
	$GLOBALS["GRANTS"] = array();
	if(!empty($user["grants"]))
		getGrants($user["role_id"]);
	try{
		return $fn();
	}
	finally{
		$GLOBALS["GLOBAL_VARS"] = $savedVars;
		$GLOBALS["GRANTS"] = $savedGrants;
	}
}
# Запись значения колонки кнопки: тот же обработчик, что _m_set, с проверкой прав. Отказ ядра
# (OpFail/my_die) внутри — исключение, а не exit: BATCH_OP переводит их в IntegramOpError.
# Запись ИИ ($asAi) идёт с client=ai — в журнале логин~ai.
function BtCoreWrite($rec, $col, $value, $runAs, $asAi, $chain){
	$fields = array("t".(int)$col => $value);
	if($asAi)
		$fields["client"] = "ai";
	BtAsUser($runAs, function() use ($rec, $col, $value, $fields, $chain){
		$wasBatch = isset($GLOBALS["BATCH_OP"]) ? $GLOBALS["BATCH_OP"] : NULL;
		$GLOBALS["BATCH_OP"] = TRUE;
		try{
			$check = BtHookBefore("set", (int)$rec, TRUE);	# crm#5892: запись триггера проходит проверки таблицы
			$w = ApplyOp("set", (int)$rec, $fields);
			BtHookAfter($check);
			BtLog("#$rec t$col ← «".mb_substr((string)$value, 0, 200)."» (цепочка ".implode(",", $chain).")".($w !== "" ? "; $w" : ""));
		}
		finally{
			if($wasBatch === NULL)
				unset($GLOBALS["BATCH_OP"]);
			else
				$GLOBALS["BATCH_OP"] = $wasBatch;
		}
	});
}
# Адрес этого сервера для запросов к самому себе (отчёт триггера). Запрос несёт токен
# исполнителя, поэтому адрес берётся из настройки или из имени сервера в конфигурации
# веб-сервера (SERVER_NAME), а не из заголовка Host, который присылает клиент.
function BtLoopbackBase(){
	$base = aiConfigValue(array("BUTTON_TRIGGER_BASE_URL", "AI_AGENT_CALLBACK_BASE_URL", "INTEGRAM_AGENT_CALLBACK_BASE_URL"));
	if($base === ""){
		$host = isset($_SERVER["SERVER_NAME"]) ? preg_replace('/[^a-z0-9.\-:]/i', '', (string)$_SERVER["SERVER_NAME"]) : "";
		if($host === "" || strpos($host, ".") === false)
			return "";
		$base = "https://".$host;
	}
	return rtrim($base, "/");
}
# Запрос report/{имя}?JSON_KV отдельным HTTP-запросом к себе с токеном исполнителя: отчёт
# работает в своём процессе со своими глобалами, а цепочка уходит параметром bt_chain.
function BtQueryLoopback($name, $params, $runAs, $chain){
	global $z;
	$token = $runAs ? $runAs["token"] : (isset($GLOBALS["GLOBAL_VARS"]["token"]) ? (string)$GLOBALS["GLOBAL_VARS"]["token"] : "");
	$base = BtLoopbackBase();
	if($base === "")
		throw new Exception(t9n("[RU]не задан адрес сервера (BUTTON_TRIGGER_BASE_URL)[EN]server address is not set (BUTTON_TRIGGER_BASE_URL)"));
	if(!function_exists("curl_init"))
		throw new Exception("PHP cURL недоступен");
	$url = "$base/$z/report/".BtEncodeUriComponent($name)."?JSON_KV".($params !== "" ? "&$params" : "")
		.(count($chain) ? "&bt_chain=".implode(",", array_map("intval", $chain)) : "");
	$ch = curl_init($url);
	curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
	curl_setopt($ch, CURLOPT_HTTPHEADER, array("X-Authorization: $token", "Accept: application/json", "User-Agent: Integram button trigger"));
	curl_setopt($ch, CURLOPT_TIMEOUT, 60);
	$raw = curl_exec($ch);
	$errno = curl_errno($ch);
	$error = curl_error($ch);
	$code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
	curl_close($ch);
	if($errno)
		throw new Exception("запрос «".$name."»: ".$error);
	$data = json_decode((string)$raw, true);
	if(!is_array($data))
		throw new Exception("запрос «".$name."» вернул не JSON (HTTP $code)");
	if(isset($data[0]["error"]) && count($data) === 1)
		throw new Exception("запрос «".$name."»: ".$data[0]["error"]);
	if(isset($data["error"]))
		throw new Exception("запрос «".$name."»: ".(is_scalar($data["error"]) ? $data["error"] : json_encode($data["error"])));
	return $data;
}
# Запрос проверки (action.check, crm#5892) — в этом же процессе и соединении: проверка видит
# незафиксированную запись. Параметры — как в адресе report/{имя}?{params}. Отказ движка отчётов
# (my_die) — исключение (BATCH_OP), его текст становится отказом записи. Ответ — строки,
# как у BtQueryLoopback; нужен только первый столбец первой строки.
function BtCheckQuery($name, $params, $runAs){
	global $z;
	$name = trim((string)$name);
	$row = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE t=".REPORT." AND "
		.(ctype_digit($name) ? "id=".(int)$name : "val='".addslashes($name)."'")." LIMIT 1", "Button check: query id"));
	if(!$row)
		throw new Exception("запрос «".$name."» не найден");
	$id = (int)$row["id"];
	$req = array();
	parse_str((string)$params, $req);
	unset($req["confirmed"], $req["RECORD_COUNT"]);	# проверка только читает
	return BtAsUser($runAs, function() use ($id, $req){
		$saved = array("request" => $_REQUEST, "batch" => isset($GLOBALS["BATCH_OP"]) ? $GLOBALS["BATCH_OP"] : NULL
			, "rep" => isset($GLOBALS["STORED_REPS"][$id]) ? $GLOBALS["STORED_REPS"][$id] : NULL
			, "data" => isset($GLOBALS["blocks"]["_data_col"][$id]) ? $GLOBALS["blocks"]["_data_col"][$id] : NULL);
		$_REQUEST = $req;
		$GLOBALS["BATCH_OP"] = TRUE;
		unset($GLOBALS["STORED_REPS"][$id], $GLOBALS["blocks"]["_data_col"][$id]);
		ob_start();
		try{
			Compile_Report($id, "btcheck$id", TRUE, TRUE);
			$cols = isset($GLOBALS["blocks"]["_data_col"][$id]) && is_array($GLOBALS["blocks"]["_data_col"][$id]) ? $GLOBALS["blocks"]["_data_col"][$id] : array();
		}
		finally{
			ob_end_clean();
			$_REQUEST = $saved["request"];
			if($saved["batch"] === NULL)
				unset($GLOBALS["BATCH_OP"]);
			else
				$GLOBALS["BATCH_OP"] = $saved["batch"];
			unset($GLOBALS["STORED_REPS"][$id], $GLOBALS["blocks"]["_data_col"][$id]);
			if($saved["rep"] !== NULL)
				$GLOBALS["STORED_REPS"][$id] = $saved["rep"];
			if($saved["data"] !== NULL)
				$GLOBALS["blocks"]["_data_col"][$id] = $saved["data"];
		}
		$first = count($cols) ? reset($cols) : array();
		return (is_array($first) && count($first)) ? array(array("v" => (string)reset($first))) : array();
	});
}
# Хранилище задач ИИ-агента от кнопок — отдельный файл базы (не вытесняет задачи чата)
function BtJobsStore(){ global $z; return "trg:".$z; }
# Проверка перед промптом триггера: "" — можно, FALSE — молча пропустить (не оплачено, в журнал),
# иначе текст отказа (лимит в час, по этой записи и колонке задача уже идёт)
function BtPromptGate($key){
	global $z;
	$payment = checkAiAgentPayment($z);
	if(empty($payment["ok"])){
		BtLog("ИИ-агент не оплачен — промпт триггера пропущен ($key)");
		return FALSE;
	}
	$jobs = aiAgentJobsLoadRaw(BtJobsStore());
	$now = time();
	$hour = 0;
	foreach($jobs as $job){
		if(!isset($job["trigger"]) || !isset($job["createdAt"]))
			continue;
		if(isset($job["viewer"]))	# нажатие через _m_action — не триггер
			continue;
		if($now - (int)$job["createdAt"] < 3600)
			$hour++;
		if(BtJobPending($job, $key, $now))
			return t9n("[RU]по этой записи уже выполняется задача ИИ-агента — повторная не ставится[EN]an AI agent job is already running for this record — no second one");
	}
	if($hour >= BT_PROMPT_HOURLY_CAP)
		return t9n("[RU]лимит промпт-задач триггеров исчерпан (".BT_PROMPT_HOURLY_CAP." в час на базу) — промпт не отправлен[EN]trigger prompt limit reached (".BT_PROMPT_HOURLY_CAP." per hour per database) — the prompt was not sent");
	return "";
}
# Задача по той же записи и колонке ещё в работе (не старше 15 минут)
function BtJobPending($job, $key, $now){
	return isset($job["trigger"]["key"]) && $job["trigger"]["key"] === $key
		&& in_array(isset($job["status"]) ? $job["status"] : "", array("queued", "processing"), TRUE)
		&& ($now - (int)$job["createdAt"]) < 900;
}
# Поставить задачу ИИ-агенту от имени исполнителя. Повторная задача по той же записи и колонке,
# пока прежняя в работе, не ставится (проверка под блокировкой файла задач). Синхронный агент
# отвечает сразу — content возвращается движку для записи.
function BtPromptSubmit($job){
	global $z;
	return BtAsUser($job["runAs"], function() use ($job, $z){
		$payment = checkAiAgentPayment($z);
		if(empty($payment["ok"])){
			BtLog("ИИ-агент не оплачен — промпт пропущен (#".$job["trigger"]["rec"].")");
			return array();
		}
		$now = time();
		$rec = aiAgentJobNew($job["message"], array(), $now, aiAgentCurrentUser());
		$rec["status"] = "processing";
		$rec["trigger"] = $job["trigger"];
		$rec["trigger"]["uid"] = isset($GLOBALS["GLOBAL_VARS"]["user_id"]) ? (int)$GLOBALS["GLOBAL_VARS"]["user_id"] : null;
		if(isset($job["viewer"]))
			$rec["viewer"] = $job["viewer"];
		$rec["callbackSecret"] = aiAgentJobId();
		$key = $job["trigger"]["key"];
		$created = aiAgentJobsMutate(BtJobsStore(), function($jobs) use ($rec, $now, $key){
			$jobs = aiAgentJobsPrune($jobs, $now, AI_AGENT_JOBS_TTL);
			foreach($jobs as $j)
				if(BtJobPending($j, $key, $now))
					return array($jobs, FALSE);
			return array(aiAgentJobsAppend($jobs, $rec, 500), TRUE);
		});
		if(!$created){
			BtLog("по записи ".$key." уже идёт задача ИИ-агента — повторная не поставлена");
			return array();
		}
		$id = $rec["id"];
		try{
			$response = callIntegramAgent($z, $job["message"], array(), $payment, $id, aiAgentCallbackUrl($z), $rec["callbackSecret"], $job["context"]);
		}
		catch(Exception $e){
			aiAgentJobUpdate(BtJobsStore(), $id, array("status" => "error", "error" => $e->getMessage()));
			BtLog("промпт #".$job["trigger"]["rec"].": ".$e->getMessage());
			return array("job" => $id);
		}
		if(!empty($response["pending"])){
			aiAgentJobUpdate(BtJobsStore(), $id, array("agentJobId" => isset($response["agentJobId"]) ? (string)$response["agentJobId"] : ""));
			return array("job" => $id);
		}
		aiAgentJobUpdate(BtJobsStore(), $id, array("status" => "done", "result" => $response, "error" => null, "applied" => "sync"));
		$content = isset($response["assistant"]["content"]) ? (string)$response["assistant"]["content"] : "";
		return array("job" => $id, "content" => $content);
	});
}
# Работа триггеров — после отправки ответа: запись пользователя уже сохранена и отдана.
# Одинаковый ключ (запись:колонка:событие) за запрос выполняется один раз — с последним снимком.
function BtDefer($key, $fn){
	if(!isset($GLOBALS["BT_DEFERRED"])){
		$GLOBALS["BT_DEFERRED"] = array();
		register_shutdown_function("BtRunDeferred");
	}
	$GLOBALS["BT_DEFERRED"][$key] = $fn;
}
function BtRunDeferred(){
	if(empty($GLOBALS["BT_DEFERRED"]))
		return;
	UniqueKeyUnlock();	# #5465: запись сохранена — триггеры не держат блокировку уникального значения
	if(function_exists("fastcgi_finish_request"))
		@fastcgi_finish_request();
	ob_start(function($buffer){ return ""; });	# вывод ядра после ответа никуда не идёт
	Limit_time(300);
	while(count($GLOBALS["BT_DEFERRED"])){
		reset($GLOBALS["BT_DEFERRED"]);
		$key = key($GLOBALS["BT_DEFERRED"]);
		$fn = $GLOBALS["BT_DEFERRED"][$key];
		unset($GLOBALS["BT_DEFERRED"][$key]);
		try{
			$fn();
		}
		catch(Throwable $e){
			BtLog("$key: ".$e->getMessage());
		}
		foreach(isset($GLOBALS["BT_WARN"]) ? $GLOBALS["BT_WARN"] : array() as $w)
			BtLog($w);
		$GLOBALS["BT_WARN"] = array();
	}
	@ob_end_clean();
}
# Перед записью: нужна ли работа триггеров, и снимок записи до изменения (UPDATE — для
# сравнения, DELETE — значения удаляемой записи)
# crm#5892: колонки-проверки (action.check) — и для записей ИИ-агента (client=ai). Есть проверки
# CREATE/UPDATE — открывается транзакция записи ("check"), BtHookAfter проверяет и фиксирует или
# откатывает. DELETE проверяется здесь же, по записи до удаления: отказ — my_die, удаления нет.
# $checkOnly — только проверки, без триггеров (запись самого триггера, BtCoreWrite).
function BtHookBefore($op, $id, $checkOnly=FALSE){
	global $z;
	$trigOn = !$checkOnly && !BtSkipRequest();
	$checks = FALSE;
	try{
		if($op === "new"){
			$meta = BtMeta((int)$id);
			if(!$meta)
				return null;
			$checks = count(BtCheckColumns($meta, "CREATE")) > 0;
			$trig = $trigOn && count(BtTriggerColumns($meta, "CREATE"));
			if(!$checks && !$trig)
				return null;
			return array("op" => "new", "type" => (int)$id, "trig" => $trig, "check" => $checks, "tx" => $checks && Write_tx_begin("check"));
		}
		$row = mysqli_fetch_array(Exec_sql("SELECT t FROM $z WHERE id=".(int)$id." AND up!=0", "Button triggers: record type"));
		$meta = $row ? BtMeta((int)$row["t"]) : null;
		if(!$meta)
			return null;
		$events = $op === "del" ? array("DELETE") : array("UPDATE", "CREATE");
		$trig = FALSE;
		foreach($events as $e){
			$trig = $trig || ($trigOn && count(BtTriggerColumns($meta, $e)) > 0);
			$checks = $checks || count(BtCheckColumns($meta, $e)) > 0;
		}
		if(!$trig && !$checks)
			return null;
		$h = array("op" => $op, "rec" => (int)$id, "type" => (int)$row["t"], "before" => BtRecord((int)$id), "trig" => $trig, "check" => $checks, "tx" => FALSE);
		if($checks && $op === "del")
			$h["denial"] = BtCheck(BtCorePort(), "DELETE", $h["before"]);
		elseif($checks)
			$h["tx"] = Write_tx_begin("check");
	}
	catch(Throwable $e){
		if($checks)	# запись, которую не проверить, не делается
			my_die(t9n("[RU]Проверка перед записью не выполнена: [EN]The pre-write check failed: ").$e->getMessage());
		BtLog("before $op #$id: ".$e->getMessage());
		return null;
	}
	if(isset($h["denial"]) && $h["denial"] !== ""){
		BtLog("отказ в удалении #$id: ".$h["denial"]);
		my_die($h["denial"]);
	}
	return $h;
}
# crm#5892: проверки записи после изменения, до фиксации. Отказ — my_die: откат транзакции записи
# (или всего пакета с tx=1) и ошибка запроса / операции пакета. Пройдено — фиксация своей транзакции.
function BtCheckAfter($h, $newRec){
	$port = BtCorePort();
	$msg = "";
	try{
		if($h["op"] === "new" || ($newRec && (int)$newRec !== $h["rec"])){
			if($newRec)
				$msg = BtCheck($port, "CREATE", BtRecord((int)$newRec));
		}
		elseif($h["op"] !== "del"){
			$after = BtRecord($h["rec"]);
			$changed = BtDiff($h["before"], $after);
			if(count($changed))
				$msg = BtCheck($port, "UPDATE", $after, $changed);
		}
	}
	catch(Throwable $e){
		$msg = t9n("[RU]Проверка перед записью не выполнена: [EN]The pre-write check failed: ").$e->getMessage();
	}
	if($msg !== ""){
		BtLog("отказ в записи ".($newRec ? "#$newRec" : (isset($h["rec"]) ? "#".$h["rec"] : "")).": ".$msg);
		my_die($msg);
	}
	if(!empty($h["tx"]))
		Report_tx_commit("check");
}
# Отказ проверки DELETE (crm#5892) для _m_del_batch: "" — удалять можно
function BtDeleteDenial($id){
	$rec = BtRecord((int)$id);
	$meta = $rec ? BtMeta($rec["type"]) : null;
	if(!$meta || !count(BtCheckColumns($meta, "DELETE")))
		return "";
	$msg = BtCheck(BtCorePort(), "DELETE", $rec);
	if($msg !== "")
		BtLog("отказ в удалении #$id: ".$msg);
	return $msg;
}
# crm#5892: проверки перед записью при импорте файла DATA. Флаг tx (как у _m_batch) — весь файл одной
# транзакцией: первый отказ откатывает файл и останавливает импорт с номером строки. Без флага каждая
# строка с проверками пишется в своей транзакции: отказ откатывает строку, она считается отклонённой
# (rejected в сводке, причина — в предупреждениях). Пробный прогон проверок не выполняет: записей нет.
# null — проверять нечего и транзакции нет.
function ImportChecks($id){
	if(!empty($GLOBALS["IMPORT_DRY"]))
		return null;
	$tx = isset($_REQUEST["tx"]) && is_scalar($_REQUEST["tx"])
		&& !in_array(strtolower(trim((string)$_REQUEST["tx"])), array("", "0", "false", "no", "off"), TRUE);
	$ic = array("tx" => $tx && Write_tx_begin("import"), "rowTx" => FALSE, "before" => null, "saved" => null);
	$meta = BtMeta((int)$id);
	foreach(array("create" => "CREATE", "update" => "UPDATE", "delete" => "DELETE") as $k => $e)
		$ic[$k] = $meta && count(BtCheckColumns($meta, $e)) > 0;
	return ($ic["tx"] || $ic["create"] || $ic["update"] || $ic["delete"]) ? $ic : null;
}
# Начало строки файла: закрыть строку, оставшуюся открытой (пропущена через continue), открыть
# транзакцию строки и запомнить то, что откат строки должен вернуть: сводку и кэш справочников
function ImportRowBegin(&$ic, $stat){
	if(!$ic || !($ic["create"] || $ic["update"]))
		return;
	ImportRowCommit($ic);
	if(!$ic["tx"])
		$ic["rowTx"] = Write_tx_begin("check");
	$ic["before"] = null;
	$ic["saved"] = array("stat" => $stat, "refs" => isset($GLOBALS["refs"]) ? $GLOBALS["refs"] : null);
}
# Снимок существующей записи до изменения — для проверок UPDATE (какие колонки изменились)
function ImportRowBefore(&$ic, $rec){
	if($ic && $ic["update"])
		$ic["before"] = BtRecord((int)$rec);
}
function ImportRowCommit(&$ic){
	if($ic && $ic["rowTx"]){
		$ic["rowTx"] = FALSE;
		Report_tx_commit("check");
	}
}
# Конец строки: дописать её реквизиты из батча и проверить. TRUE — строка принята.
function ImportRowCheck(&$ic, $rec, $created, $line, &$stat){
	if(!$ic || !($created ? $ic["create"] : $ic["update"])){
		ImportRowCommit($ic);
		return TRUE;
	}
	Insert_batch("", "", "", "", "Import check #$line");	# проверка читает запись из базы
	$msg = "";
	try{
		$after = BtRecord((int)$rec);
		if($created)
			$msg = BtCheck(BtCorePort(), "CREATE", $after);
		elseif($ic["before"]){
			$changed = BtDiff($ic["before"], $after);
			if(count($changed))
				$msg = BtCheck(BtCorePort(), "UPDATE", $after, $changed);
		}
	}
	catch(Throwable $e){
		$msg = t9n("[RU]Проверка перед записью не выполнена: [EN]The pre-write check failed: ").$e->getMessage();
	}
	if($msg === ""){
		ImportRowCommit($ic);
		return TRUE;
	}
	BtLog("импорт, строка $line, #$rec: ".$msg);
	if($ic["tx"])	# останов импорта, откат файла
		ImportReject($ic, $line, $msg, $stat);
	Report_tx_rollback();
	$ic["rowTx"] = FALSE;
	$stat = $ic["saved"]["stat"];
	if($ic["saved"]["refs"] === null)
		unset($GLOBALS["refs"]);
	else
		$GLOBALS["refs"] = $ic["saved"]["refs"];
	ImportReject($ic, $line, $msg, $stat);
	return FALSE;
}
# Удаление строкой файла (пустая первая колонка): TRUE — проверка DELETE запретила, удалять нельзя
function ImportDeleteDenied(&$ic, $rec, $line, &$stat){
	if(!$ic || !$ic["delete"])
		return FALSE;
	try{
		$msg = BtDeleteDenial($rec);
	}
	catch(Throwable $e){
		$msg = t9n("[RU]Проверка перед записью не выполнена: [EN]The pre-write check failed: ").$e->getMessage();
	}
	if($msg === "")
		return FALSE;
	ImportReject($ic, $line, $msg, $stat);
	return TRUE;
}
# Отказ строки: с tx — останов импорта и откат файла (my_die). Без tx — счётчик rejected, причина
# в сводке (rejects: строка файла и текст, первые 50) и в предупреждениях
function ImportReject($ic, $line, $msg, &$stat){
	if($ic["tx"])
		my_die(t9n("[RU]Строка $line: $msg. Файл не загружен[EN]Line $line: $msg. The file is not loaded"));
	$stat["rejected"] = (isset($stat["rejected"]) ? $stat["rejected"] : 0) + 1;
	if(!isset($stat["rejects"]) || (count($stat["rejects"]) < 50))
		$stat["rejects"][] = array("line" => $line, "error" => $msg);
	if(!isset($GLOBALS["warning"]))
		$GLOBALS["warning"] = "";
	$GLOBALS["warning"] .= t9n("[RU]Строка $line отклонена: [EN]Line $line rejected: ").$msg."<br>";
}
# После успешной записи: проверки (crm#5892), затем события CREATE / UPDATE / DELETE.
# Возвращает предупреждения. $newRec — созданная запись (new, копия при save) или null.
function BtHookAfter($h, $newRec=null){
	if(!$h)
		return "";
	if(!empty($h["check"]))
		BtCheckAfter($h, $newRec);
	if(isset($h["trig"]) && !$h["trig"])
		return "";
	try{
		$port = BtCorePort();
		$opts = array("chain" => BtChainFromRequest());
		if($h["op"] === "new"){
			if($newRec)
				BtFire($port, "CREATE", BtRecord((int)$newRec), $opts);
		}
		elseif($h["op"] === "del")
			BtFire($port, "DELETE", $h["before"], $opts);
		elseif($newRec && (int)$newRec !== $h["rec"])
			BtFire($port, "CREATE", BtRecord((int)$newRec), $opts);
		else{
			$after = BtRecord($h["rec"]);
			$opts["changed"] = BtDiff($h["before"], $after);
			if(count($opts["changed"]))
				BtFire($port, "UPDATE", $after, $opts);
		}
	}
	catch(Throwable $e){
		BtWarn("button trigger: ".$e->getMessage());
	}
	return BtDrainWarnings();
}
# То же для одиночной команды: предупреждения — в ответ запроса
function BtHookAfterWarn($h, $newRec=null){
	$w = BtHookAfter($h, $newRec);
	if($w !== "")
		$GLOBALS["warning"] = (isset($GLOBALS["warning"]) ? $GLOBALS["warning"] : "").$w;
	return $w;
}
# Callback агента по задаче кнопки с записью результата. Пришёл без сессии (handleAiAgentCallback),
# поэтому пишем от имени исполнителя задачи (trigger.uid), а не через Validate_Token.
function BtCallbackApply(){
	$jobId = $GLOBALS["BT_CALLBACK"]["job"];
	$job = aiAgentJobGet(BtJobsStore(), $jobId);
	$status = ($job && !empty($job["applied"])) ? (string)$job["applied"] : "skipped";
	$attempted = FALSE;
	try{
		if($job && !empty($job["trigger"]["write"]) && empty($job["applied"])){
			$attempted = TRUE;
			$runAs = BtLoadUser(isset($job["trigger"]["uid"]) ? (int)$job["trigger"]["uid"] : (string)$job["user"]);
			$content = isset($job["result"]["assistant"]["content"]) ? (string)$job["result"]["assistant"]["content"] : "";
			$ok = BtAsUser($runAs, function() use ($job, $content, $runAs){
				return BtApplyAnswer(BtCorePort(), $job["trigger"], $content, $runAs);
			});
			$status = $ok ? "written" : "skipped";
		}
	}
	catch(Throwable $e){
		$status = "error";
		BtLog("callback $jobId: ".$e->getMessage());
	}
	if($attempted)
		aiAgentJobUpdate(BtJobsStore(), $jobId, array("applied" => $status));
	foreach(isset($GLOBALS["BT_WARN"]) ? $GLOBALS["BT_WARN"] : array() as $w)
		BtLog($w);
	$GLOBALS["BT_WARN"] = array();
	api_dump(json_encode(array("ok" => true, "status" => "done", "applied" => $status), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "ai-agent.json");
}
# POST /{db}/_m_action/{запись}?col={колонка}: выполнить действие колонки на сервере от имени
# исполнителя (action.user) — браузер так не умеет. nowrite=1 — не записывать (READ с recompute).
# Ответ: {result, written} или {job} для промпта (браузер опрашивает ai/agent?job=…).
function BtActionRequest($recId, $colId, $noWrite){
	global $z;
	$port = BtCorePort();
	$rec = BtRecord($recId);
	if(!$rec)
		my_die(t9n("[RU]Запись не найдена[EN]Record not found"), "404 Not Found");
	Check_Grant($recId, 0, "READ");
	$meta = BtMeta($rec["type"]);
	$col = null;
	foreach($meta["cols"] as $c)
		if($c["id"] === (int)$colId && !$c["ref"] && $c["base"] === "BUTTON")
			$col = $c;
	$action = $col ? BtColumnAction($col) : null;
	if(!$action || $action["type"] === "link")
		my_die(t9n("[RU]У колонки нет действия, выполняемого на сервере[EN]The column has no server-side action"));
	$col["action"] = $action;
	try{
		$runAs = BtRunAs($port, $action);
	}
	catch(Exception $e){
		my_die($e->getMessage());
	}
	$ctx = BtContext($meta, $rec);
	$write = !empty($action["write"]) && !$noWrite;
	$chain = array_merge(BtChainFromRequest(), array((int)$colId));
	try{
		if($action["type"] === "prompt"){
			$job = array(
				"message" => BtBuildPrompt($action, $ctx, $col["name"], $write),
				"context" => array("page" => "table", "table_id" => $rec["type"], "object_id" => $recId, "label" => "Кнопка «".$col["name"]."»"),
				"trigger" => array("rec" => $recId, "type" => $rec["type"], "col" => (int)$colId, "colName" => $col["name"], "event" => "PRESS"
					, "write" => $write, "chain" => $chain, "start" => isset($rec["values"][(int)$colId]) ? $rec["values"][(int)$colId] : ""
					, "key" => "$recId:$colId"),
				"runAs" => $runAs,
				"viewer" => aiAgentCurrentUser()
			);
			$res = BtPromptSubmit($job);
			if(empty($res["job"]))
				my_die(t9n("[RU]Задача ИИ-агента не поставлена: не оплачено или по записи уже идёт задача[EN]The AI agent job was not queued: not paid or a job is already running"));
			if(isset($res["content"]))
				BtAsUser($runAs, function() use ($port, $job, $res, $runAs){ BtApplyAnswer($port, $job["trigger"], $res["content"], $runAs); });
			return array("job" => aiAgentJobPublic(aiAgentJobGet(BtJobsStore(), $res["job"])));
		}
		if($action["type"] === "formula")
			$value = BtFormulaFormat(BtFormulaEval(isset($action["formula"]) ? $action["formula"] : "", $ctx));
		else
			$value = BtAsUser($runAs, function() use ($action, $ctx, $runAs, $chain){
				$params = ltrim(BtSubstitute(isset($action["params"]) ? $action["params"] : "", $ctx, "BtEncodeUriComponent"), "?&");
				return BtFirstValue(BtQueryLoopback(isset($action["query"]) ? $action["query"] : "", $params, $runAs, $chain));
			});
		$written = FALSE;
		if($write)
			$written = BtWrite($port, $recId, $rec["type"], $col, $value, $chain, $runAs, FALSE, null);
		return array("result" => $value, "written" => $written, "warnings" => BtDrainWarnings());
	}
	catch(BtFormulaError $e){
		my_die($col["name"].": ".$e->getMessage());
	}
}
# </button-triggers-866>

# #5704: id из адреса /{db}/<действие>/<номер|имя>[/<имя записи>]. Имя ищется среди запросов
# (report/smartq/sql) или таблиц, запись — среди записей найденной таблицы. Промах по таблице
# или записи не отвечает сразу (разбор идёт до входа — иначе 404 без входа выдаёт, какие имена
# и значения есть): id пустой, промах — в $GLOBALS["ROUTE_MISS"], ответ даёт Route_miss() после
# Validate_Token(). Пустой id не уходит в SQL действия, id таблицы не подменяет запись.
function Route_id($a, $com){
	global $z;
	if(!isset($com[3]) || $com[3] === "")	# «/{db}/object/» — номера нет
		return "";
	if(is_numeric($com[3]))
		return (int)$com[3];
	if($a === "ai")	# /{db}/ai/agent, /{db}/ai/chat — третий сегмент не имя
		return "";
	$name = addslashes(urldecode($com[3]));
	if($a === "report" || $a === "smartq" || $a === "sql"){
		if($row = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE t=".REPORT." AND val='$name'", "Get report by name")))
			return $row["id"];
		my_die(t9n("[RU]Запрос не найден[EN]Report not found"), "404 Not Found");
	}
	if(!($row = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE up=0 AND val='$name'", "Get object by name")))){
		$GLOBALS["ROUTE_MISS"] = 0;
		return "";
	}
	$id = $row["id"];
	if(!isset($com[4]) || $com[4] === "")	# #5242: «object/Таблица/» — пустой сегмент не имя записи
		return $id;
	if($row = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE t=$id AND up!=0 AND val='".addslashes(urldecode($com[4]))."'", "Get record by name")))
		return $row["id"];
	$GLOBALS["ROUTE_MISS"] = (int)$id;	# таблица есть, записи нет
	return "";
}
# #5704: ответ на промах Route_id — вызывается после входа. Нет таблицы — 404 «Таблица не найдена».
# Нет записи — 404 «Запись не найдена» только тому, кто читает таблицу; без права на таблицу —
# 403, как и для существующей записи: отсутствие значения не выдаётся тому, кто его не видит.
function Route_miss($table){
	if(!$table)
		my_die(t9n("[RU]Таблица не найдена[EN]Table not found"), "404 Not Found");
	if(!Grant_1level($table))
		my_die(t9n("[RU]У вас нет доступа к таблице ".$table."[EN]The table ".$table." is not granted"), "403 Forbidden");
	my_die(t9n("[RU]Запись не найдена[EN]Record not found"), "404 Not Found");
}

# ################# Start here #################
$time_start = microtime(TRUE);
$blocks = array();
$a = $GLOBALS["GLOBAL_VARS"]["action"] = isset($com[2]) ? $com[2] : "";
$next_act = isset($_REQUEST["next_act"]) ? addslashes($_REQUEST["next_act"]) : "";

$id = Route_id($a, $com);
$GLOBALS["GLOBAL_VARS"]["id"] = $id;

#Exec_sql("Set transaction isolation level read uncommitted", "No lock");
Exec_sql("SET SESSION optimizer_search_depth = 9", "Search depth");
Exec_sql("SET SESSION sort_buffer_size = 33554432", "Sort_buffer_size");

switch($a)  # Check actions, which don't require authentication
{
	# #1043: обмен MCP-токена на короткий токен ядра (RFC 8693). Клиент — ideav-mcp со своим секретом
	# (client credentials); MCP-токен в API не ходит, ядро получает токен со своей аудиторией и сроком.
	case "_mcp_exchange":
		if($_SERVER["REQUEST_METHOD"] !== "POST")
			Mcp_json(array("error" => "invalid_request"), "405 Method Not Allowed");
		$mcpClient = Mcp_client_ok();
		if($mcpClient === NULL)
			Mcp_json(array("error" => "exchange_disabled"), "503 Service Unavailable");
		if(!$mcpClient)
			Mcp_json(array("error" => "invalid_client"), "401 Unauthorized");
		$mcpRow = Mcp_token_row(isset($_POST["token"]) && is_string($_POST["token"]) ? trim($_POST["token"]) : "");
		if(!$mcpRow)
			Mcp_json(array("error" => "invalid_token"), "401 Unauthorized");
		$mcpTtl = max(1, min(MCP_EXCHANGE_TTL, $mcpRow["exp"] - time()));
		$mcpAccess = Session_new($mcpRow["uid"], "m", $mcpRow["scope"], $mcpTtl);
		Mcp_json(array("access_token" => $mcpAccess, "token_type" => "Bearer", "expires_in" => $mcpTtl
			, "scope" => Token_scope_names($mcpRow["scope"]), "user" => strtolower($mcpRow["user"]), "user_id" => $mcpRow["uid"]
			, "_xsrf" => xsrf($mcpAccess, $z)));
		break;

	# #5205: обновление пары refresh/access (POST refresh_token). Refresh ротируется в своей строке;
	# прежний refresh, предъявленный повторно, закрывает сессию устройства (его увели).
	case "_refresh":
		if($_SERVER["REQUEST_METHOD"] !== "POST")
			Mcp_json(array("error" => "invalid_request"), "405 Method Not Allowed");
		if(!Refresh_mode())
			Mcp_json(array("error" => "refresh_disabled"), "404 Not Found");
		$rfPair = Refresh_rotate(isset($_POST["refresh_token"]) && is_string($_POST["refresh_token"]) ? trim($_POST["refresh_token"]) : "");
		if($rfPair === NULL)
			Mcp_json(array("error" => "invalid_grant"), "401 Unauthorized");
		Mcp_json($rfPair);
		break;

	# #1043: выход браузера. Кука входа HttpOnly — скрипт страницы её не снимет, снимает сервер:
	# эта база (или все базы браузера при all=1), строки сессий удаляются. GET уводит на вход, POST — JSON.
	case "_logout":
		# #5205: API-клиент закрывает свою refresh-сессию — гаснут и её access
		if(($lgR = Refresh_parse(isset($_POST["refresh_token"]) && is_string($_POST["refresh_token"]) ? trim($_POST["refresh_token"]) : "")) !== NULL)
			Exec_sql("DELETE FROM $z WHERE t=".TOKEN." AND val LIKE 'r.".$lgR["exp"].".".hash("sha256", $lgR["secret"])."%'", "Drop the refresh session");
		foreach($_COOKIE as $ckName => $ckVal){
			if((strpos($ckName, "idb_") !== 0) || !is_string($ckVal))
				continue;
			$ckDb = substr($ckName, 4);
			if(!checkDbName(DB_MASK, $ckDb) || (!isset($_REQUEST["all"]) && ($ckDb !== $z)))
				continue;
			$ckTok = Token_parse($ckVal);
			if(($ckTok !== NULL) && ($ckTok["kind"] === "s"))
				@mysqli_query($connection, "DELETE FROM $ckDb WHERE t=".TOKEN." AND val='"
					.Token_stored_val("s", $ckTok["exp"], "", $ckTok["secret"])."'");
			Auth_cookie($ckDb, "", 0);
		}
		Auth_cookie($z, "", 0);
		if($_SERVER["REQUEST_METHOD"] === "POST")
			api_dump(json_encode(array("result" => "ok")), "logout.json");
		$lgU = isset($_GET["u"]) && is_string($_GET["u"]) ? $_GET["u"] : "";
		header("Location: /start.html?".http_build_query($lgU === "" ? array("db" => $z) : array("db" => $z, "u" => $lgU)));
		die();

	# backlogram#930: нужна ли капча на start.html. Куки входа idb_* HttpOnly — страница их не видит,
	# сервер видит: есть валидная не-гостевая кука хоть одной базы — капчу не показываем.
	case "_captcha":
		header("Content-Type: application/json; charset=utf-8");
		header("Cache-Control: no-store");
		die(json_encode(array("bypass" => hasValidTokenCookie())));

	case "jwt":
        $params = verifyJWT($_POST["jwt"], JWT_PUBLIC_KEY);
        if($params){
            $params = json_decode($params["payload"], false);
            authJWT($params->data->userId);
        }
        else
            die("{\"error\":\"JWT verification failed\"}");
		break;
		
	case "auth":
		$GLOBALS["GLOBAL_VARS"]["uri"] = isset($_POST["uri"]) ? htmlentities($_POST["uri"]) : "/$z";
		if(isset($_POST["login"]))
			$u = $_POST["login"];
		elseif(isset($_GET["login"]))
			$u = $_GET["login"];
		else
			my_die("Login is not defined");
		$u = addslashes(strtolower(trim($u)));
		if(isset($_POST["reset"]) || isset($_GET["reset"]))  # A new user wants to get the password
			pwd_reset($u);
		if(isset($_POST["tzone"])){
			$GLOBALS["tzone"] = round(((int)$_POST["tzone"] - time() - date("Z"))/1800)*1800; # Round the time zone shift to 30 min
			setcookie("tzone", $GLOBALS["tzone"], time() + COOKIES_EXPIRE, "/"); # 30 days
		}
		# Присланная капча обязана быть верной (свою валидную куку — #2906 — вправе не решать);
		# обязательной капча становится после неудач (ниже, по счётчику логина) и для входа admin.
		if(isset($_POST["smart-token"]) && !hasValidTokenCookie() && !Login_captcha_passed())
			Login_captcha_die();
		$msg = "";
		$captchaMasked = FALSE;  # #5909: капчу пропустил сбой сервиса там, где она обязательна
		$p = isset($_POST["pwd"]) && is_string($_POST["pwd"]) ? $_POST["pwd"] : "";
		$sql = "SELECT u.id uid, u.val, pwd.id pwd_id, pwd.val pwd, tok.id tok, tok.val token, act.id act, xsrf.id xsrf, retries.id retries_id, retries.val retries
								FROM $z pwd, $z u LEFT JOIN $z act ON act.up=u.id AND act.t=".ACTIVITY
									." LEFT JOIN $z tok ON tok.up=u.id AND tok.t=".TOKEN." AND ".Token_key_sql("tok")
									." LEFT JOIN $z xsrf ON xsrf.up=u.id AND xsrf.t=".XSRF
									." LEFT JOIN $z retries ON retries.up=u.id AND retries.t=".RETRIES
								." WHERE u.t=".USER." AND u.val='$u' AND pwd.up=u.id AND pwd.t=".PASSWORD;
		$data_set = Exec_sql($sql, "Authenticate user");
		$dupUids = [];
		while($probe = mysqli_fetch_array($data_set))
			$dupUids[$probe["uid"]] = true;
		mysqli_data_seek($data_set, 0);
		if(count($dupUids) > 1){
			$dupMsg = t9n("[RU]Найдено несколько пользователей с таким логином — обратитесь к администратору.[EN]Multiple users found with this login — contact your administrator.");
			wlog("Authenticate user: duplicate logins '$u' -> uids ".implode(",", array_keys($dupUids)), "log");
			if(isApi()){
				header("HTTP/1.0 409 Conflict");
				api_dump(json_encode(["error" => $dupMsg], JSON_UNESCAPED_UNICODE));
			}
			my_die($dupMsg);
		}
		if($row = mysqli_fetch_array($data_set)){
			# #1043: после RETRIES_LIMIT неудач подряд — окно LOGIN_LOCK_S, в которое не входит и верный пароль
			$lockLeft = Login_lock_left($row["retries"], time());
			if($lockLeft > 0)
				Login_locked_die($u, $lockLeft);
			if(Login_captcha_required($row["retries"]) && !Login_captcha_passed())
				Login_captcha_die();  # #1139: пароль не сверяем — перебор без капчи не узнаёт ответа
			$captchaMasked = Login_captcha_required($row["retries"]) && !empty($GLOBALS["CAPTCHA_FAIL_OPEN"]);
			if(!Pwd_verify($p, $row["pwd"])){
				incrementRetries($row["uid"], $row["retries_id"], $row["retries"]);
				$row = false;
			}
			elseif(Pwd_needs_rehash($row["pwd"]))
				Update_Val($row["pwd_id"], Pwd_hash($p));  # прежний sha512 — в password_hash при входе
		}
		else
			wlog("Authenticate user: $u not found", "log");
		if(!$row){ # Check the user Cabinet
		    wlog("Authenticate $u in Cabinet", "log");
    		$data_set = Exec_sql("SELECT pwd.id, pwd.val FROM my email JOIN my pwd ON pwd.up=email.up AND pwd.t=".PASSWORD
                					."     JOIN my db ON db.up=email.up AND db.val='$z' AND db.t=".DATABASE
                					." WHERE email.t=".EMAIL." AND email.val='$u'"
					    , "Authenticate in Cabinet");
		    $prevz = $z;
		    $z = "my";  # перец пароля кабинета — SALT."my"
		    $row = FALSE;
    		while(!$row && ($cab = mysqli_fetch_array($data_set)))
    			if(Pwd_verify($p, $cab["val"])){
    				$row = $cab;
    				if(Pwd_needs_rehash($cab["val"]))
    					Exec_sql("UPDATE my SET val='".addslashes(Pwd_hash($p))."' WHERE id=".(int)$cab["id"], "Rehash the cabinet password");
    			}
		    $z = $prevz;
    		if($row){
				wlog(" OK", "log");
        		$data_set = Exec_sql("SELECT u.id uid, u.val, pwd.id pwd_id, pwd.val pwd, tok.id tok, tok.val token, act.id act, xsrf.id xsrf
        								FROM $z pwd, $z u LEFT JOIN $z act ON act.up=u.id AND act.t=".ACTIVITY
        									." LEFT JOIN $z tok ON tok.up=u.id AND tok.t=".TOKEN." AND ".Token_key_sql("tok")
        									." LEFT JOIN $z xsrf ON xsrf.up=u.id AND xsrf.t=".XSRF
        								." WHERE u.t=".USER." AND u.val='$z' AND pwd.up=u.id"
        						, "Authenticate user from Cabinet");
        		$row = mysqli_fetch_array($data_set);
    		}
			else
				wlog(" Failed", "log");
		}
		if($row){
			# #3576: успешный вход обнуляет счётчик неудачных попыток
			if(!empty($row["retries_id"]) && (int)$row["retries"] > 0)
				Update_Val($row["retries_id"], 0);
			$GLOBALS["GLOBAL_VARS"]["user"] = $row["val"];
			$GLOBALS["GLOBAL_VARS"]["user_id"] = $row["uid"];
			if(isset($_POST["change"]))
			{
				$npw1 = isset($_POST["npw1"]) ? $_POST["npw1"] : "";
				$npw2 = isset($_POST["npw2"]) ? $_POST["npw2"] : "";
				
				if(mb_strlen($npw1) < 6)
					$msg .= t9n("[RU]Новый пароль должен быть не короче 6 символов[EN]Password must be at lest 6 symbols long")." [errShort]. ";
				elseif($npw1 === $p)
					$msg .= t9n("[RU]Новый пароль должен отличаться от старого[EN]The new password must differ from the old one")." [errOld]. ";
				elseif($npw1 != $npw2)
					$msg .= t9n("[RU]Введите новый пароль дважды одинаково[EN]Please input the same password twice")." [errDiffer]. ";
				else
				{
					Update_Val($row["pwd_id"], Pwd_hash($npw1));
					$msg = t9n("[RU]Пароль успешно изменен[EN]The password has been changed");
					$pwdChanged = true;
				}
			}
			# Токен, равный хешу пароля этой базы или кабинета my (копируется в базу при регистрации), заменяется.
			# После смены пароля заменяется и текущий токен (#1036): украденная сессия не переживает смену пароля.
			# Смена пароля закрывает и прочие сессии пользователя: украденная сессия её не переживает.
			if(!empty($pwdChanged))
				Exec_sql("DELETE FROM $z WHERE up=".(int)$row["uid"]." AND t=".TOKEN." AND val REGEXP '^(s|m|r)[.]'", "Drop sessions on password change");
			updateTokens($row, Rotate_token_hashes($row, $u, $p, !empty($pwdChanged)));
		}
		# Пропуск капчи при сбое сервиса (#5909) admin не касается: у пароля сервера нет счётчика неудач
		elseif((strtolower($u) == "admin") && ((Login_captcha_passed() && empty($GLOBALS["CAPTCHA_FAIL_OPEN"])) || Login_captcha_die())
				&& hash_equals(ADMINHASH, sha1($_SERVER["SERVER_NAME"].$z.$p))){
			$GLOBALS["GLOBAL_VARS"]["user"] = $GLOBALS["GLOBAL_VARS"]["role"] = "admin";
			$GLOBALS["GLOBAL_VARS"]["user_id"] = 0;
			$GLOBALS["GLOBAL_VARS"]["xsrf"] = Admin_xsrf($z);
			$GLOBALS["GLOBAL_VARS"]["token"] = Admin_token($z);
			setcookie("idb_$z", Admin_token($z), Auth_cookie_opts(0));
		}
		# #5909: при сбое сервиса неверный пароль там, где капча обязательна, получает тот же отказ
		# «нужна капча», что и без сбоя, — по ответу не видно, что капча не применяется (неудача засчитана)
		elseif($captchaMasked)
			Login_captcha_die();
		elseif(isApi()){
			header("HTTP/1.0 401 Unauthorized");
		    api_dump(json_encode(["error" => t9n("[RU]Неверный логин или пароль $u @ $z [EN]Wrong credentials for user $u in $z")
							 	,"hint" => t9n("[RU]Логин и пароль следует отправлять POST-параметрами.[EN]Please send login and password as POST-parameters.")], JSON_UNESCAPED_UNICODE));
		}
		else
			login($z, $_REQUEST["u"], "wrong");
		if(isApi())
			api_dump(json_encode(Login_json_fields(array("_xsrf"=>$GLOBALS["GLOBAL_VARS"]["xsrf"],"token"=>$GLOBALS["GLOBAL_VARS"]["token"],"id"=>$GLOBALS["GLOBAL_VARS"]["user_id"],"msg"=>$msg), $GLOBALS["GLOBAL_VARS"]["user_id"])), "login.json");
		if($msg !== "")
			die($msg.BACK_LINK);
	    if(substr($GLOBALS["GLOBAL_VARS"]["uri"],0,strlen($z)+1) != "/$z")
		    $GLOBALS["GLOBAL_VARS"]["uri"] = "/$z";
		header("Location: ".$GLOBALS["GLOBAL_VARS"]["uri"]);
		die();
		break;

	case "confirm":
		# #1043: в ссылке — новый хеш p и подпись o (Pwd_reset_sig) от имени, p и текущего хеша:
		# без письма ссылку не собрать, и p не подменить; после смены пароля подпись уже не сходится.
		$cu = isset($_REQUEST["u"]) && is_string($_REQUEST["u"]) ? $_REQUEST["u"] : "";
		$cp = isset($_REQUEST["p"]) && is_string($_REQUEST["p"]) ? $_REQUEST["p"] : "";
		$co = isset($_REQUEST["o"]) && is_string($_REQUEST["o"]) ? $_REQUEST["o"] : "";
		$row = FALSE;
		if(Pwd_is_modern($cp) && ($co !== "")){
			$data_set = Exec_sql("SELECT pwd.id, pwd.up, pwd.val FROM $z pwd, $z u WHERE pwd.up=u.id AND pwd.t=".PASSWORD
						." AND u.t=".USER." AND u.val='".addslashes($cu)."'", "Get user's pwd");
			while(!$row && ($cand = mysqli_fetch_array($data_set)))
				if(hash_equals(Pwd_reset_sig($cu, $cp, (string)$cand["val"]), $co))
					$row = $cand;
		}
		if($row)
		{
			Exec_sql("UPDATE $z SET val='".addslashes($cp)."' WHERE id=".(int)$row["id"], "Reset the password");
			# #1036: сброс пароля гасит прежние сессии — ключ пользователя заменяется новым, сессии удаляются
			Exec_sql("UPDATE $z SET val='".secureToken()."' WHERE up=".(int)$row["up"]." AND t=".TOKEN." AND ".str_replace("tok.", "", Token_key_sql("tok")), "Reset the token");
			Exec_sql("DELETE FROM $z WHERE up=".(int)$row["up"]." AND t=".TOKEN." AND val REGEXP '^(s|m|r)[.]'", "Drop sessions on reset");
			Exec_sql("UPDATE $z SET val='0' WHERE up=".(int)$row["up"]." AND t=".RETRIES, "Reset retries on password reset");
			if(isApi())
				login($z, $_REQUEST["u"], "confirm");
			else
				header("Location: /$z");
			die();
		}
		login($z, urlencode($_REQUEST["u"]), "obsolete");
		break;

	case "login":
		login($z,htmlentities($_REQUEST["u"]));
		break;
    
	case "getcode":
		$u = addslashes(strtolower($_REQUEST["u"]));
		if(preg_match(MAIL_MASK, $u)){
    		if(isset($_POST["tzone"])){
    			$GLOBALS["tzone"] = round(((int)$_POST["tzone"] - time() - date("Z"))/1800)*1800; # Round the time zone shift to 30 min
    			setcookie("tzone", $GLOBALS["tzone"], time() + COOKIES_EXPIRE, "/"); # 30 days
    		}
    		$data_set = Exec_sql("SELECT tok.val FROM $z u LEFT JOIN $z tok ON tok.up=u.up AND tok.t=".TOKEN." AND ".Token_key_sql("tok")." WHERE u.t=".EMAIL." AND u.val='$u'"
    						, "Get the user token");
    		if(mysqli_num_rows($data_set) > 1)
    		    die('{"error":"'.t9n("[RU]Найдено несколько пользователей с таким email[EN]Several users with this email were found.").'"}');
    		if($row = mysqli_fetch_array($data_set)){
				mysendmail($u, t9n("[RU]Одноразовый пароль [EN]One time password ").$u
					, t9n("[RU]Ваш код для входа: [EN]Your password is: ").strtoupper(substr($row["val"], 0, 4))
                		."\r\n\r\n".t9n("[RU]Если вы не хотите получать от нас писем, связанных с регистрацией $u, вы можете отписаться от оповещений:"
                                        ."\r\nhttps://".$_SERVER["SERVER_NAME"]."/my/register?optout=$u"
                	                ."[EN]In case you do not want to receive messages regarding your registration and the $u database, unsubscribe here:"
                                        ."\r\nhttps://".$_SERVER["SERVER_NAME"]."/my/register?optout=$u")
					    );
    		    die('{"msg":"ok"}');
    		}
    		else
    		    die('{"msg":"new"}');
		}
	    die('{"error":"invalid user"}');
		break;
		
	case "checkcode":
		$c = addslashes(strtolower($_REQUEST["c"]));
		$u = addslashes(strtolower($_REQUEST["u"]));
		if(preg_match(MAIL_MASK, $u) && (strlen($c) == 4)){
			$data_set = Exec_sql("SELECT u.id, tok.id tok, tok.val token, xsrf.id xsrf, act.id act, retries.id retries_id, retries.val retries FROM $z email"
								." JOIN $z u ON email.up=u.id AND u.t=".USER
								." LEFT JOIN $z tok ON tok.up=u.id AND tok.t=".TOKEN." AND ".Token_key_sql("tok")
								." LEFT JOIN $z act ON act.up=u.id AND act.t=".ACTIVITY
								." LEFT JOIN $z xsrf ON xsrf.up=u.id AND xsrf.t=".XSRF
								." LEFT JOIN $z retries ON retries.up=u.id AND retries.t=".RETRIES
								." WHERE email.t=".EMAIL." AND email.val='$u'"
							, "Check the user token");
			if(mysqli_num_rows($data_set) > 1)
				die('{"error":"найдено несколько пользователей с таким email"}');
			if($row = mysqli_fetch_array($data_set)){
				if((int)$row["retries"] >= CHECKCODE_RETRIES_LIMIT)
					die(json_encode(["error" => t9n("[RU]Превышено количество попыток входа с кодом. Войдите с паролем.[EN]Too many code login attempts. Please sign in with your password.")], JSON_UNESCAPED_UNICODE));
				if(strtolower(substr((string)$row["token"], 0, 4)) !== $c){
					$newRetries = incrementRetries($row["id"], $row["retries_id"], $row["retries"], "Increment code retries count");
					if($newRetries >= CHECKCODE_RETRIES_LIMIT)
						die(json_encode(["error" => t9n("[RU]Превышено количество попыток входа с кодом. Войдите с паролем.[EN]Too many code login attempts. Please sign in with your password.")], JSON_UNESCAPED_UNICODE));
					die(json_encode(["error" => t9n("[RU]Неверный код[EN]Invalid code")], JSON_UNESCAPED_UNICODE));
				}
				# #3576: верный код обнуляет общий счётчик неудачных попыток (см. парольный вход).
				if(!empty($row["retries_id"]) && (int)$row["retries"] > 0)
					Update_Val($row["retries_id"], 0);
    			# Код одноразовый: ключ, из которого он взят, заменяется. Входу — своя сессия (#1043),
    			# кука ставится здесь же: скрипт страницы HttpOnly-куку поставить не может.
    			$key = secureToken();
				Update_Val($row["tok"], $key);
    			if($row["xsrf"])
    				Update_Val($row["xsrf"], xsrf($key, $z));
    			else
    				Insert($row["id"], 1, XSRF, xsrf($key, $z), "Save xsrf");
    			$token = Session_new($row["id"]);
    			$xsrf = xsrf($token, $z);
    			Auth_cookie($z, $token, NULL);
    			if($row["act"])
    				Update_Val($row["act"], microtime(TRUE));
    			else
    				Insert($row["id"], 1, ACTIVITY, microtime(TRUE), "Save activity time");
    		    die(json_encode(Login_json_fields(array("token" => $token, "_xsrf" => $xsrf), $row["id"])));
    		}
    		else
    		    die('{"error":"user not found"}');
		}
	    die('{"error":"invalid data"}');
		break;

	# #4667: экран входа просит временный код и рисует QR со ссылкой на qrlogin.
	case "qrnew":
		if($_SERVER["REQUEST_METHOD"] !== "POST")
			qrLoginJson(array("error" => t9n("[RU]Только POST[EN]POST only")), "405 Method Not Allowed");
		$session = qrLoginCreate($z, qrLoginClientHint(), isset($_SERVER["REMOTE_ADDR"]) ? $_SERVER["REMOTE_ADDR"] : "");
		if(!$session)
			qrLoginJson(array("error" => t9n("[RU]Слишком много запросов кода. Подождите две минуты и повторите."
			                               ."[EN]Too many code requests. Wait two minutes and try again.")), "429 Too Many Requests");
		qrLoginJson(array(
			"code" => $session["code"],
			"secret" => $session["secret"],
			"pair" => qrLoginPairCode($session["code"]),
			"url" => qrLoginBaseUrl()."/$z/qrlogin?c=".$session["code"],
			"ttl" => QR_LOGIN_TTL
		));
		break;

	# #4667: опрос состояния кода браузером, который показывает QR. Токен отдаётся
	# только вместе с секретом — он известен лишь создателю сессии, в QR его нет.
	case "qrpoll":
		# ТОЛЬКО POST и только тело: секрет отпирает выдачу постоянного токена, а
		# строка запроса оседает в access-логе сервера, в логе приложения, в логах
		# прокси и в истории браузера (#4677).
		if($_SERVER["REQUEST_METHOD"] !== "POST")
			qrLoginJson(array("error" => t9n("[RU]Только POST[EN]POST only")), "405 Method Not Allowed");
		$c = isset($_POST["c"]) ? (string)$_POST["c"] : "";
		$s = isset($_POST["s"]) ? (string)$_POST["s"] : "";
		if(!preg_match(QR_CODE_MASK, $c) || !preg_match(QR_CODE_MASK, $s))
			qrLoginJson(array("status" => "expired"));
		$claim = qrLoginClaim($z, $c, $s);
		if(!$claim)
			qrLoginJson(array("status" => "expired"));
		if($claim["status"] === "confirmed"){
			if(Token_parse($claim["session"]["token"]) !== NULL)
				Auth_cookie($z, $claim["session"]["token"], NULL);
			qrLoginJson(array(
				"status" => "confirmed",
				"token" => $claim["session"]["token"],
				"_xsrf" => $claim["session"]["xsrf"],
				"user" => $claim["session"]["user"]
			));
		}
		if($claim["status"] === "denied")
			qrLoginJson(array("status" => "denied"), "403 Forbidden");
		qrLoginJson(array("status" => $claim["status"]));
		break;

	# #4667: телефон открыл ссылку из QR. Страницу подтверждения рисует уже
	# авторизованная ветка (см. switch ниже) — здесь только запоминаем код, чтобы
	# вход через Яндекс/Google вернул телефон на неё же (см. qrLoginPendingRedirect).
	case "qrlogin":
		# Кука техническая (база и код, секрета в ней нет), но флаги ставим: JS её не
		# читает, по http на https-сайте не уходит, с чужого сайта не отправляется (#4677).
		if(isset($_GET["c"]) && preg_match(QR_CODE_MASK, $_GET["c"]))
			setcookie("qr_pending", "$z:".$_GET["c"], array(
				"expires" => time() + QR_LOGIN_TTL,
				"path" => "/",
				"secure" => qrLoginIsHttps(),
				"httponly" => true,
				"samesite" => "Lax"
			));
		break;

	case "restore_admin":
		if(!Restore_admin_allowed()){
			header("HTTP/1.0 403 Forbidden");
			die('{"result":"error, the DB owner token required"}');
		}
		if($_SERVER["REQUEST_METHOD"] === "POST"){
    		$data_set = Exec_sql("SELECT u.id, r.id rid, r.t rol FROM $z u LEFT JOIN $z r ON r.up=u.id AND r.val='115' WHERE u.t=".USER." AND u.val='$z'"
								, "Check the admin");
    		if($row = mysqli_fetch_array($data_set)){ # There is the user
				if($row["rid"]){ # The role is assigned
					if((int)$row["rol"] !== ADMINROLE) # but not admin
						UpdateTyp($row["rid"], ADMINROLE);
				}
				else
    				Insert($row["id"], 1, ROLE, ADMINROLE, "Restore admin role");
			}
			else{ # No admin found
   				$id = Insert(1, 0, USER, $z, "Restore admin ");
   				Insert($id, 1, ROLE, ADMINROLE, "Set admin role");
			}
		}
		else
			die('{"result":"error, use POST"}');
	    die('{"result":"ok"}');
		break;
}

# python2node#866: callback агента с ответом для поля записи (см. handleAiAgentCallback)
if(isset($GLOBALS["BT_CALLBACK"]))
	BtCallbackApply();
$GLOBALS["GLOBAL_VARS"]["uri"] = htmlentities($_SERVER["REQUEST_URI"]);
$GLOBALS["GLOBAL_VARS"]["ws"] = defined("WS_PUBLIC_URL") ? htmlspecialchars(WS_PUBLIC_URL, ENT_QUOTES) : "";	# #5269: адрес web-socket для main.html
Api_always_json_mark($a);
if(Validate_Token())
{
	if((isset($_GET["TRACE_IT"]) || isset($_COOKIE["TRACE_IT"])) && Trace_allowed($z))
		Trace_start($z);
#print_r($GLOBALS); die();
	# #1043: короткий токен MCP (m.*) действует только в пределах своих прав
	if(isset($GLOBALS["TOKEN_SCOPE"]) && !Token_scope_allows($GLOBALS["TOKEN_SCOPE"], $a, $_SERVER["REQUEST_METHOD"])){
		header("HTTP/1.0 403 Forbidden");
		api_dump(json_encode(array("error" => "insufficient_scope", "scope" => Token_scope_names($GLOBALS["TOKEN_SCOPE"]))), "scope.json");
	}
	if(Json_body_merge())	# #5242: тело application/json — те же параметры, что и форма; ответ — JSON
		$GLOBALS["dumpAPI"] = 1;
	if(isset($GLOBALS["ROUTE_MISS"]))	# #5704: промах адреса по имени — ответ только вошедшему
		Route_miss($GLOBALS["ROUTE_MISS"]);
	if(Guest_forbidden_action($a, $com)){	# #5873
		header("HTTP/1.0 403 Forbidden");
		api_dump(json_encode(array("error" => t9n("[RU]Действие доступно только вошедшему пользователю базы[EN]This action is available only to a signed-in database user"))
			, JSON_UNESCAPED_UNICODE), "guest.json");
	}
    $_REQUEST = array_merge($_POST, $_GET);
    $up = isset($_REQUEST["up"]) ? (int)$_REQUEST["up"] : 0;
    $t = isset($_REQUEST["t"]) ? (int)$_REQUEST["t"] : 0;
    $val = isset($_REQUEST["val"]) ? $_REQUEST["val"] : "";
    $unique = isset($_REQUEST["unique"]) ? 1 : 0;
	if(isset($_REQUEST["F_U"]))
			$_REQUEST["F_U"] = BuiltIn($_REQUEST["F_U"]);
	if(isset($_REQUEST["F_I"]))
			$_REQUEST["F_I"] = BuiltIn($_REQUEST["F_I"]);
    $arg = "";

	if(substr($a, 0, 3) == "_m_") # This is a DML action
		check();
	elseif(substr($a, 0, 3) == "_d_") # This is a DDL action
		if((Check_Types_Grant() == "WRITE") && check())
    		$next_act = $next_act=="" ? "edit_types" : $next_act;
    	else
			die($GLOBALS["GLOBAL_VARS"]["role"].": ".t9n("[RU]У вас нет прав на редактирование типов(".$GLOBALS["GRANTS"][0].").[EN]You don't have permission to edit types (".$GLOBALS["GRANTS"][0].")."));
	# #5798: offline-годность таблицы — флаг "offline" в self-descriptor
	# таблицы (up=id, t=id, ord=0), создаётся при необходимости, как alias (#2967).
	# Гейт _d_* уже проверил право на структуру базы; тут — право на саму таблицу.
	function D_toggle_offline($id)
	{
		if(!$row = mysqli_fetch_array(Exec_sql("SELECT id, t FROM ".$GLOBALS["z"]." WHERE id=$id AND up=0 AND id!=t AND t!=0", "Check table for offline flag")))
			my_die(t9n("[RU]Таблица $id не найдена [EN]Table $id not found"));
		if(Grant_1level($id) !== "WRITE")
			my_die(t9n("[RU]У вас нет прав на изменение структуры таблицы[EN]You don't have permission to change the table structure"));
		$desc = mysqli_fetch_array(Exec_sql("SELECT id, val FROM ".$GLOBALS["z"]." WHERE up=$id AND t=$id AND ord=0 LIMIT 1", "Get table self-descriptor"));
		$parsed = FieldAttrsParse($desc ? $desc["val"] : "");
		if(empty($parsed["offline"]))
			$parsed["offline"] = true;
		else
			unset($parsed["offline"]);
		$val = FieldAttrsSerialize($parsed);
		if($desc)
			Update_Val($desc["id"], $val);
		else
			Insert($id, 0, $id, $val, "Create table self-descriptor");
		return $id;
	}

	# gram-mobile#5798: offline-флаг рабочего места — маркер "offline=1" в параметрах пункта
	# меню (ребёнок up=пункт, t=158; таблица 151 — docs/kb/roles.md:24). check=1 — только состояние.
	# Десктоп параметры пункта в меню не показывает (MyRoleMenu: id/up/name/href/icon), снапшот
	# (#5818) парсит маркер в поле offline пункта menu[]. Гейт _d_* уже проверил право на
	# структуру базы; тут — право на таблицу Меню.
	function D_toggle_offline_ws($id, $check = FALSE)
	{
		# Только пункты ВЕРХНЕГО уровня (up = роль, t=42): снапшот собирает прямых детей роли,
		# маркер на подпункте сохранился бы, но никуда бы не доехал (#5798 ревью п.5).
		if(!$row = mysqli_fetch_array(Exec_sql("SELECT i.id, i.up FROM ".$GLOBALS["z"]." i JOIN ".$GLOBALS["z"]." p ON p.id=i.up AND p.t=42 WHERE i.id=$id AND i.t=151", "Check menu item for offline flag")))
			my_die(t9n("[RU]Пункт меню $id не найден (верхнего уровня) [EN]Top-level menu item $id not found"));
		if(Grant_1level(151) !== "WRITE")
			my_die(t9n("[RU]У вас нет прав на редактирование меню[EN]You don't have permission to edit the menu"));
		# ORDER BY id — выбор строки параметров детерминирован и совпадает со снапшотом (ревью п.3)
		$params = mysqli_fetch_array(Exec_sql("SELECT id, val FROM ".$GLOBALS["z"]." WHERE up=$id AND t=158 ORDER BY id LIMIT 1", "Get menu item params"));
		$val = $params ? (string)$params["val"] : "";
		$has = Menu_offline_marked($val);
		if($check)
			return array("id" => (int)$id, "offline" => $has);
		if($has){
			# Маркер снимаем сегментным фильтром, а не регэкспом по всей строке: значения вида
			# note=offline=1 и хвостовые ";" остаются как набрал владелец (ревью п.4)
			$out = array();
			foreach(explode(";", $val) as $seg)
				if(trim($seg) !== "offline=1" && trim($seg) !== "") $out[] = $seg;
			$val = implode(";", $out);
		}else
			$val = ((string)$val === "") ? "offline=1" : $val.";offline=1";
		if($params)
			Update_Val($params["id"], $val);
		else
			Insert($id, 0, 158, $val, "Create menu item params");
		return array("id" => (int)$id, "offline" => !$has);
	}

	# gram-mobile#5798: объём offline-снапшота таблицы — attr "offline_n" self-descriptor:
	# сколько ПОСЛЕДНИХ записей (по id — порядок создания) отдаёт снапшот; 0/нет — все
	# (потолок 5000). Гейт _d_* уже проверил право на структуру базы; тут — право на таблицу.
	function D_set_offline_n($id, $n)
	{
		if(!$row = mysqli_fetch_array(Exec_sql("SELECT id, t FROM ".$GLOBALS["z"]." WHERE id=$id AND up=0 AND id!=t AND t!=0", "Check table for offline flag")))
			my_die(t9n("[RU]Таблица $id не найдена [EN]Table $id not found"));
		if(Grant_1level($id) !== "WRITE")
			my_die(t9n("[RU]У вас нет прав на изменение структуры таблицы[EN]You don't have permission to change the table structure"));
		$n = (int)$n;
		if($n < 0)
			my_die(t9n("[RU]Неверный лимит $n [EN]Invalid limit $n"));
		$desc = mysqli_fetch_array(Exec_sql("SELECT id, val FROM ".$GLOBALS["z"]." WHERE up=$id AND t=$id AND ord=0 LIMIT 1", "Get table self-descriptor"));
		$parsed = FieldAttrsParse($desc ? $desc["val"] : "");
		if($n > 0)
			$parsed["offline_n"] = $n;
		else
			unset($parsed["offline_n"]);
		$val = FieldAttrsSerialize($parsed);
		if($desc)
			Update_Val($desc["id"], $val);
		else
			Insert($id, 0, $id, $val, "Create table self-descriptor");
		return $id;
	}

	switch ($a)
	{
        case "ws_auth":
            # #5269: демон web-socket (ws-server/) проверяет подключение клиента его же куки или
            # токеном: кто это, и (с t=<тип>) может ли он подписаться на таблицу — читать её записи.
            $gv = $GLOBALS["GLOBAL_VARS"];
            # fp — отпечаток прав (Ws_rights_fp): одинаковый у тех, кто видит одни и те же строки;
            # masked — у таблицы есть маски этого пользователя (Ws_type_masked)
            $wsCtx = Ws_core_ctx();
            $res = array("user" => (string)$gv["user"], "user_id" => isset($gv["user_id"]) ? (string)$gv["user_id"] : ""
                        , "role" => isset($gv["role"]) ? (string)$gv["role"] : "", "fp" => Ws_rights_fp($wsCtx));
            if(isset($_REQUEST["t"])){
                $res["t"] = $t;
                $res["read"] = Ws_type_readable($t, $wsCtx);
                $res["masked"] = $res["read"] && Ws_type_masked($t, $wsCtx);
            }
            api_dump(json_encode($res, JSON_UNESCAPED_UNICODE), "ws_auth.json");
        case "_push_token":
            # #5797: регистрация/отзыв токена пушей приложения (include/push_tokens.php).
            # Префикса _m_ нет, поэтому XSRF проверяется здесь; не POST и гость отклоняются до проверки.
            $pushUser = array("login" => (string)$GLOBALS["GLOBAL_VARS"]["user"]
                        , "id" => isset($GLOBALS["GLOBAL_VARS"]["user_id"]) ? (int)$GLOBALS["GLOBAL_VARS"]["user_id"] : 0);
            $r = array("code" => 403, "body" => array("error" => t9n("[RU]Нужен вход в базу[EN]Login required")));
            if($_SERVER["REQUEST_METHOD"] !== "POST")
                $r = array("code" => 405, "body" => array("error" => t9n("[RU]Только POST[EN]POST only")));
            elseif($pushUser["login"] !== "guest" && $pushUser["id"] > 0){
                check();
                $r = Push_token_request($connection, $z, $pushUser, $_SERVER["REQUEST_METHOD"], $_POST);
            }
            if($r["code"] !== 200)
                header("HTTP/1.0 ".$r["code"]." ".aiChatHttpStatusText($r["code"]));
            api_dump(json_encode($r["body"], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "push_token.json");
        case "_m_notify":
            # #5269: уведомление пользователям базы через web-socket (POST, _xsrf).
            # to — логины через запятую (до 50), msg — текст (до 2000 символов), link — ссылка /… или http(s)://…
            $msg = isset($_REQUEST["msg"]) && is_string($_REQUEST["msg"]) ? mb_substr(trim($_REQUEST["msg"]), 0, 2000) : "";
            $to = isset($_REQUEST["to"]) && is_string($_REQUEST["to"]) ? array_slice(array_filter(array_map("trim", explode(",", $_REQUEST["to"])), "strlen"), 0, 50) : array();
            if(($GLOBALS["GLOBAL_VARS"]["user"] === "guest") || !strlen($msg) || !count($to)){
                header("HTTP/1.0 400 Bad Request");
                api_dump(json_encode(array("error" => t9n("[RU]Нужны to и msg[EN]to and msg are required"))), "notify.json");
            }
            $data = array("msg" => $msg);
            if(isset($_REQUEST["link"]) && is_string($_REQUEST["link"]) && preg_match('~^(/[^/\\\\]|https?://)~i', $_REQUEST["link"]))
                $data["link"] = mb_substr($_REQUEST["link"], 0, 1000);
            api_dump(json_encode(array("ok" => Ws_notify($to, $data) ? 1 : 0, "to" => count($to))), "notify.json");
        case "ai":
            # Issue #3392: /{db}/ai/agent — упрощённый чат с фиксированным ИИ-агентом
            # (любой вошедший пользователь + проверка оплаты). Старый /{db}/ai/chat
            # сохранён как backend, но скрыт из интерфейса.
            if(isset($com[3]) && $com[3] === "agent")
                handleAiAgentRequest($com);
            else
                handleAiChatRequest($com);
            break;

		# Issue #3308: серверный прокси для загрузки файла по ссылке в рабочем месте
		# templates/upload.html. Качает URL на сервере (обход CORS) и отдаёт содержимое
		# в base64. XSRF уже проверен выше (префикс _m_ → check()).
		case "_m_fetchurl":
			$fetchUrl = isset($_REQUEST["url"]) ? trim($_REQUEST["url"]) : "";
			if($fetchUrl === "" || !preg_match('#^https?://#i', $fetchUrl)){
				api_dump(json_encode(array("status" => "error", "error" => "Допустимы только http(s) ссылки.")), "fetchurl.json");
				break;
			}
			$fetchData = fetchUrlSafe($fetchUrl);
			if($fetchData === false){
				api_dump(json_encode(array("status" => "error", "error" => "Не удалось загрузить файл по ссылке (недоступный адрес, превышен размер 10 МБ или таймаут).")), "fetchurl.json");
				break;
			}
			api_dump(json_encode(array("status" => "ok", "content" => base64_encode($fetchData), "length" => strlen($fetchData))), "fetchurl.json");
			break;

		# Issue #5494: отправка письма с вложением через SMTP ящика клиента.
		case "_mail":
			Mail_endpoint($com);
			break;

		case "_m_up":
			Check_Grant($id);
			Check_Rec_masks($id);
			OrdLockOf($id);	# #5262: ord соседей читаем под блокировкой родителя
			$result = Exec_sql("SELECT obj.t, obj.up, obj.ord, max(peers.ord) new_ord
								FROM $z obj LEFT JOIN $z peers ON peers.up=obj.up AND peers.t=obj.t AND peers.ord<obj.ord
								WHERE obj.id=$id", "Get new Order and other Reqs");
#print_r($GLOBALS); die();
			if($row = mysqli_fetch_array($result))
			{
				$up = $row["up"];
				$id = $row["t"];
				if($row["new_ord"] > 0)
					Exec_sql("UPDATE $z SET ord=(CASE WHEN ord=".$row["ord"]." THEN ".$row["new_ord"]
												." WHEN ord=".$row["new_ord"]." THEN ".$row["ord"]
							." END) WHERE up=$up AND (ord=".$row["ord"]." OR ord=".$row["new_ord"].")", "Change Req order");
			}
			else
				exit("No arr recs");
			$arg = "F_U=$up";
			$a = "object";
			break;

		case "_m_ord":
	        if(!is_numeric($_REQUEST["order"]) || ((int)$_REQUEST["order"] < 1))
        		die("Invalid order");
			Check_Grant($id);
			Check_Rec_masks($id);
        	$newOrd = (int)$_REQUEST["order"];
			OrdLockOf($id);	# #5262
			$result = Exec_sql("SELECT obj.ord, obj.up FROM $z obj, $z par WHERE obj.id=$id AND par.id=obj.up AND par.up!=0", "Check the obj");
			if($row = mysqli_fetch_array($result)){
			    if("$newOrd" !== $row["ord"]){
			        $rid = $id;
    				$id = $row["up"];
    				$ord = $row["ord"];
					Exec_sql("UPDATE $z CROSS JOIN (SELECT MAX(ord) as max_ord FROM $z WHERE up = $id) m
							  SET ord = CASE WHEN id = $rid THEN LEAST($newOrd, m.max_ord) ELSE ord + SIGN($ord - $newOrd) END
							  WHERE up = $id AND ord BETWEEN LEAST($ord, $newOrd) AND GREATEST($ord, $newOrd)",
							  "Set exact obj order");
			    }
    			$obj=$id;
			}
			else
			    my_die(t9n("[RU]Не найден id=$id [EN] Id=$id not found"));
			break;

		case "_m_id":
	        if(!is_numeric($_REQUEST["new_id"]) || ((int)$_REQUEST["new_id"] < 1))
        		die("Invalid ID");
			Check_Grant($id);
			Check_Rec_masks($id);
        	$newId = (int)$_REQUEST["new_id"];
			$result = Exec_sql("SELECT up FROM $z WHERE id=$newId OR (id=$id AND up=0)", "Check the new id");
			if($row = mysqli_fetch_array($result))
			    if($row["up"] === "0")
    			    my_die(t9n("[RU]Это id метаданных[EN]This id belongs to metadata"));
    		    else
    			    my_die(t9n("[RU]Новый id занят[EN]The new id is occupied"));
			Exec_sql("UPDATE $z SET id=$newId WHERE id=$id", "Set exact ID");
			Exec_sql("UPDATE $z SET up=$newId WHERE up=$id", "Set up to exact ID");
			Exec_sql("UPDATE $z SET t=$newId WHERE t=$id", "Set t for exact ID");
			$obj=$newId;
			$id=$newId;
			break;

		case "_m_set":
			if(isset($_REQUEST["fields"]))	# #5242: поля по именам — fields={"Имя поля": значение}
				Named_fields_to_request(Sj_record_type($id));
			$btHook = BtHookBefore("set", $id);	# python2node#866: триггеры колонок-кнопок
			$id = ApplyMSet($id, $_REQUEST, $_FILES);
			BtHookAfterWarn($btHook);
			break;

		# python2node#866: действие колонки-кнопки на сервере от имени action.user
		# URL: /{db}/_m_action/{запись}?col={колонка}  (POST, _xsrf; nowrite=1 — без записи)
		case "_m_action":
			api_dump(json_encode(BtActionRequest((int)$id, isset($_REQUEST["col"]) ? (int)$_REQUEST["col"] : 0, !empty($_REQUEST["nowrite"]))
				, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "action.json");
			break;

		# Issue #4981, #4988: пакетная запись — _m_save, _m_set, _m_new и _m_del одним запросом.
		# URL:  /{db}/_m_batch  (POST)
		# Тело: _xsrf=<токен>&ops=<массив JSON>, по объекту на операцию (op: save|set|new|del):
		#   [{"op":"save","id":831921,"fields":{"t1078":"1790106240"}}
		#   ,{"op":"set", "id":824686,"fields":{"t1085":"12"}}
		#   ,{"op":"new", "id":1078,"up":1,"fields":{"t1078":"Чай"}}		# id — таблица
		#   ,{"op":"new", "id":1081,"up":1,"fields":{"t1083":":id2"}}		# ссылка на запись операции 2
		#   ,{"op":"del", "id":824687}]
		# ":id" — запись последней new, ":idN" — запись new с номером N (BatchRefs). Не больше
		# BATCH_OPS_LIMIT операций, без tx пакет не атомарен (у каждой операции свой ok/error); ?tx=1 — одна транзакция, первый отказ откатывает всё (crm#5892).
		# Ответ: {"results":[{"n":0,"op":"save","id":831921,"ok":true}
		#   ,{"n":2,"op":"new","type":1078,"id":<новая запись>,"ok":true} ...],"ok":N,"failed":M}
		case "_m_batch":
			# Ответ всегда JSON, без ?JSON в адресе: признак ставит Api_always_json_mark до Validate_Token
			if($_SERVER["REQUEST_METHOD"] !== "POST")
				my_die(t9n("[RU]Для пакетной записи используйте POST[EN]Use POST for batch write"), "405 Method Not Allowed");
			Limit_time(300);	# Пакет — это десятки сохранений, лимит по умолчанию мал
			api_dump(json_encode(ApplyMBatch(isset($_POST["ops"]) ? $_POST["ops"] : ""), JSON_UNESCAPED_UNICODE), "batch.json");
			break;

		case "_m_save":
			$btHook = BtHookBefore("save", $id);
			$id = ApplyMSave($id, $_REQUEST, $_FILES);
			BtHookAfterWarn($btHook, isset($_REQUEST["copybtn"]) ? $obj : null);
			break;

		case "_m_move":
			if($id==0)
				die(t9n("[RU]Неверный id: {$id}[EN]Wrong id: $id"));
			Check_Grant($id);
			Check_Rec_masks($id);
			if($up > 1)
				Check_Rec_masks($up);
			# #5262: новый ord у нового родителя (MAX+1) и сдвиг соседей у старого — под блокировками обоих
			# родителей; берём в порядке возрастания id, чтобы встречные переносы не ждали друг друга по кругу
			$moveRow = mysqli_fetch_array(Exec_sql("SELECT up FROM $z WHERE id=$id", "Get parent to lock order"));
			$moveUps = array((int)$up, $moveRow ? (int)$moveRow["up"] : 0);
			sort($moveUps);
			foreach($moveUps as $moveUp)
				OrdLock($moveUp);
			# Get the Object
			$result = Exec_sql("SELECT a.up, a.t, up.t ut, a.ord, target.t tt, COALESCE(MAX(reqs.ord)+1,1) new_ord
									FROM $z a, $z up, $z target, $z reqs
									WHERE up.id=a.up AND a.id=$id AND target.id=$up AND reqs.up=$up"
								, "Get Obj to move");
			if($row = mysqli_fetch_array($result)){
			    $arg = "moved&";
				if($up != 1){
					Check_Grant($up, $row["t"]);
					$arg .= "&F_U=$up";  # Retain this for Array elements only
					$ord = $row["new_ord"];
				}
				elseif(Grant_1level($row["t"]) != "WRITE")
					die(t9n("[RU]У вас нет прав на создание объектов этого типа.[EN]You don't have permission to create this type of object."));
				else
					$ord = 1;
				if($row["up"]==0)
					exit("Cannot update meta-data");
				if($row["ut"] !== $row["tt"]){
					# The target is of a different type - check the req's presence
					$result = Exec_sql("SELECT 1 FROM $z obj, $z reqs WHERE obj.id=reqs.up AND obj.id=".$row["tt"]." AND reqs.t=".$row["t"]
										, "Check if the target parent has this req");
					if(!mysqli_fetch_array($result))
						exit("Types mismatch ".$row["ut"]."!==".$row["tt"]);
				}
				if($row["up"]!=$up){
#					echo("The same parent $up");
					$btHook = BtHookBefore("move", $id);	# #5290: перенос к другому родителю — событие UPDATE
					Exec_sql("UPDATE $z SET ord=$ord, up=$up WHERE id=$id", "Move Obj");
					Exec_sql("UPDATE $z SET ord=ord-1 WHERE up=".$row["up"]." AND t=".$row["t"]." AND ord>".$row["ord"], "Move peers up");
					BtHookAfterWarn($btHook);
				}
			}
			else
				exit("No such record");
            $a = "object";
			break;

		case "_m_del":
			$btHook = BtHookBefore("del", $id);
			$id = ApplyMDel($id);
			BtHookAfterWarn($btHook);
			break;

		case "_m_del_batch":
			# Bulk delete a chunk of records of a single type in ONE request (issue #2749).
			# Replaces the per-record _m_del/{id} loop bulkDeleteByFilter used to do.
			# URL: /db/_m_del_batch/{type_id}?JSON  (POST)
			# Body: ids=1,2,3,...  OR  ids[]=1&ids[]=2&...
			# Returns: {"deleted":[1,2], "errors":{"3":"reason", ...}}
			if($_SERVER["REQUEST_METHOD"] !== "POST")
				my_die(t9n("[RU]Для массового удаления используйте POST[EN]Use POST for batch delete"), "405 Method Not Allowed");
			if($id == 0)
				my_die(t9n("[RU]Не указан тип записей (table id)[EN]Table id is required"));

			# Parse ids — accept both ids=1,2,3 and ids[]=1&ids[]=2 conventions
			$idsRaw = isset($_POST["ids"]) ? $_POST["ids"] : (isset($_REQUEST["ids"]) ? $_REQUEST["ids"] : "");
			if(is_array($idsRaw))
				$idsList = $idsRaw;
			elseif(is_string($idsRaw) && $idsRaw !== "")
				$idsList = explode(",", $idsRaw);
			else
				$idsList = array();
			$ids = array();
			$seen = array();
			foreach($idsList as $rid){
				$rid = (int)$rid;
				if($rid > 0 && !isset($seen[$rid])){
					$seen[$rid] = true;
					$ids[] = $rid;
				}
			}
			if(empty($ids))
				my_die(t9n("[RU]Пустой список идентификаторов[EN]Empty list of ids"));
			if(count($ids) > 10000)
				my_die(t9n("[RU]Слишком большой батч (max 10000)[EN]Batch too large (max 10000)"));

			# Permission check at type level — mirrors the legacy _m_del_select gate (index.php "case &uni_obj")
			if(!isset($GLOBALS["GRANTS"]["DELETE"][1])
				&& !isset($GLOBALS["GRANTS"]["DELETE"][$id])
				&& ($GLOBALS["GLOBAL_VARS"]["user"] != "admin")
				&& (Grant_1level($id) != "WRITE"))
				my_die(t9n("[RU]У вас нет прав на массовое удаление объектов этого типа[EN]You do not have access to delete this type of object in bulk"), "403 Forbidden");

			$idsCsv = implode(",", $ids);
			$userIdNum = (int)$GLOBALS["GLOBAL_VARS"]["user_id"];

			# One SELECT validates the entire batch: type match, has real parent (not metadata),
			# has no incoming references. Mirrors per-record checks in case "_m_del" (above).
			$data_set = Exec_sql(
				"SELECT obj.id, obj.up, obj.ord, obj.t, obj.val, par.up pup, type.up tup, COUNT(r.id) ref_cnt"
				." FROM $z obj"
				." LEFT JOIN $z type ON type.id=obj.t"
				." LEFT JOIN $z par ON par.id=obj.up"
				." LEFT JOIN $z r ON r.t=obj.id"
				." WHERE obj.id IN ($idsCsv) AND obj.t=$id AND obj.t!=obj.up"
				." GROUP BY obj.id, obj.up, obj.ord, obj.t, obj.val, par.up, type.up"
				, "Get batch info for _m_del_batch");

			$deleted = array();
			$errors = array();
			$found = array();
			while($row = mysqli_fetch_array($data_set)){
				$rid = (int)$row["id"];
				$found[$rid] = true;
				if($row["pup"] == 0){
					$errors[(string)$rid] = t9n("[RU]Нельзя удалить метаданные[EN]Can't delete metadata");
					continue;
				}
				if($rid === $userIdNum){
					$errors[(string)$rid] = t9n("[RU]Нельзя удалить себя как пользователя[EN]Can't delete yourself");
					continue;
				}
				if(($maskDenial = Rec_masks_denial($rid)) !== ""){	# python2node#1008
					$errors[(string)$rid] = $maskDenial;
					continue;
				}
				$refCnt = (int)$row["ref_cnt"];
				if($refCnt <= 0)
					$refCnt = DeleteTreeRefsCount($rid);
				if($refCnt > 0){
					$errors[(string)$rid] = t9n("[RU]Нельзя удалить объект, на который существуют ссылки (всего: [EN]Can't delete an object with incoming references (total: ").$refCnt.")";
					continue;
				}
				# Adjust peer order in arrays / multiselect refs (same as case "_m_del")
				if($row["up"] > 1){
					if($row["tup"] === "0")
						Exec_sql("UPDATE $z SET ord=ord-1 WHERE up=".$row["up"]." AND t=".$row["t"]." AND ord>".$row["ord"], "Move peers");
					elseif(is_numeric($row["val"]))
						Exec_sql("UPDATE $z SET ord=ord-1 WHERE up=".$row["up"]." AND val='".$row["val"]."' AND ord>".$row["ord"], "Move peers");
				}
				if(($checkDenial = BtDeleteDenial($rid)) !== ""){	# crm#5892: проверка перед удалением
					$errors[(string)$rid] = $checkDenial;
					continue;
				}
				BatchDelete($rid);
				$deleted[] = $rid;
			}
			BatchDelete(""); // Flush batch (single grouped DELETE per the BatchDelete contract)

			foreach($ids as $rid)
				if(!isset($found[$rid]))
					$errors[(string)$rid] = t9n("[RU]Не найден или другой тип[EN]Not found or wrong type");

			api_dump(json_encode(array("deleted" => $deleted, "errors" => $errors), JSON_UNESCAPED_UNICODE), "del_batch.json");
			break;

		case "_m_new":
			if(isset($_REQUEST["fields"]))	# #5242: поля по именам — fields={"Имя поля": значение}
				Named_fields_to_request($id);
			$btHook = BtHookBefore("new", $id);
			$res = ApplyMNew($id, $up, $_FILES);
			$btWarn = BtHookAfterWarn($btHook, ($res["json"] !== "" && !isset($res["warning"])) ? $res["rec"] : null);
			if(isApi() && ($res["json"] !== "")){
				if($btWarn !== "" && is_array($btJson = json_decode($res["json"], TRUE)))
					$res["json"] = json_encode($btJson + array("warnings" => $btWarn), JSON_UNESCAPED_UNICODE);
			    die($res["json"]);
			}
			$id = $res["id"];
			break;
# Type editor commands
		case "_d_req":
			if(($id == 0) || ($t == 0))
				my_die(t9n("[RU]Неверный реквизит ($t) или ID ($id)[EN] Invalid requisite($t) or ID ($id)"));
			if($t === 1){ // Add a free link Req
				if(trim($val) == "")
					my_die(t9n("[RU]Пустой тип[EN]Empty type"));
				$val = addslashes(trim($val));
				if($row = mysqli_fetch_array(Exec_sql("SELECT new.id FROM $z obj"
													." LEFT JOIN $z new ON new.t=1 AND new.up=obj.id AND new.val='$val'"
													." WHERE obj.id=$id AND obj.up=0"
												, "Check the new free link"))){
					if($row["id"])
						my_die(t9n("[RU]Реквизит уже сущесвует [EN]Invalid requisite ").$row["id"]);
					$obj = $id;
					$id = Insert($id, Get_Ord($id), 1, $val, "Add free link Req");
				}
				else
					my_die(t9n("[RU]Некорректный тип {$id}[EN]Incorrect term $id"));
				break;
			}
			if($row = mysqli_fetch_array(Exec_sql("SELECT obj.up objup, new.t, obj.val, new.id, new.up, ex.id existing"
		                                        ." FROM $z obj LEFT JOIN $z new ON new.id=$t"
		                                        ."  LEFT JOIN ($z ex CROSS JOIN $z ext CROSS JOIN $z exb) ON ex.up=obj.id AND ex.t=$t AND ext.id=ex.t AND exb.id=ext.t AND exb.t=exb.id"
		                                        ." WHERE obj.id=$id"
							                , "Check the new req"))){
				if(($row["id"] == 0) || ($row["up"] != 0))
					my_die(t9n("[RU]Неверный реквизит $t [EN]Invalid requisite($t)"));
				if($row["objup"] != 0)
					my_die(t9n("[RU]Некорректный тип $id - ".$row["val"]." (это не метаданные)[EN]Incorrect term $id, not metadata"));
				if($row["t"] == $t)
					my_die(t9n("[RU]Некорректный тип $t - это базовый тип[EN]Invalid type $t is the base type"));
				if($row["existing"]){
				    $obj = $id;
				    $id = $row["existing"];
					$GLOBALS["warning"] = (t9n("[RU]Реквизит $t уже существует![EN]Requisite $t already exists!"));
				    break;
				}
			}
			else
				my_die(t9n("[RU]Не найден тип $id [EN]$id type not found"));
			$obj = $id;
			if(!isset($GLOBALS["basics"][$row["t"]]) && isset($_REQUEST["multiselect"]))
			    $attr = FieldAttrsBuild("", false, true); # It is a reference and it must be multi-selectable
			else
			    $attr = "";
			$id = Insert($id, Get_Ord($id), $t, $attr, "Add Req");
			break;
			
		case "_d_save":
			if($val == "")
				my_die(t9n("[RU]Неверный тип[EN]Invalid type"));
			if($row = mysqli_fetch_array(Exec_sql("SELECT obj.t, obj.val, obj.ord, dup.id dup FROM $z obj
									LEFT JOIN $z dup ON dup.id!=$id AND dup.id!=dup.t AND dup.val='".addslashes($val)
								."' AND dup.t=$t WHERE obj.id=$id AND obj.up=0", "Get Object and check duplicates"))){
				if($row["dup"])
					my_die(t9n("[RU]Тип $val с базовым типом ".$GLOBALS["REV_BT"][$t]." уже существует. [EN]The $val type with the base type ". $GLOBALS ["REV_BT"][$t]. " already exists."));
				if(($row["t"] != 0) && ($t == 0))
					my_die(t9n("[RU]Неверный базовый тип ($t) [EN]Invalid base type ($t)"));
				if(($row["t"] != $t) || ($row["val"] != $val) || ($row["ord"] != $unique))
					Exec_sql("UPDATE $z SET t=$t, val='".addslashes($val)."', ord='$unique' WHERE id=$id", "Change typ");
			}
			else
				my_die(t9n("[RU]Тип не найден. [EN]The type was not found."));
			$obj=$id;
			break;

		case "_d_alias":
			if(strpos($val, ":") !== false)
				my_die(t9n("[RU]Недопустимый символ &laquo;:&raquo; в псевдониме $val [EN] Invalid character &laquo;:&raquo; in the alias $val"));
			if($row = mysqli_fetch_array(Exec_sql("SELECT term.val, term.t, par.up, term.up myup FROM $z term, $z par WHERE term.id=$id AND par.id=term.t", "Get Ref alias"))){
				if($row["t"] === "1"){ // Free link
					if($val != "")
						Exec_sql("UPDATE $z SET val='".addslashes($val)."' WHERE id=$id", "Set free link alias");
					$id = $obj = $up;
					break;
				}
				if($row["up"] != 0)
					my_die(t9n("[RU]Ошибка подчиненности объекта ссылки [EN]Error in subordination of the link object"));
				$up = $row["myup"];
				Update_Val($id, FieldAttrsSetAlias($row["val"], $val));
			}
			else
				my_die(t9n("[RU]Тип $id не найден [EN]Type $id not found"));
			$id = $obj = $up;
			break;

		case "_t_alias":      // issue #2967: set/clear the alias (displayed name) of a table's first column
		case "_settablealias":
			if(strpos($val, ":") !== false)
				my_die(t9n("[RU]Недопустимый символ &laquo;:&raquo; в псевдониме $val [EN] Invalid character &laquo;:&raquo; in the alias $val"));
			if(!$row = mysqli_fetch_array(Exec_sql("SELECT id, t FROM $z WHERE id=$id AND up=0 AND id!=t AND t!=0", "Check table for alias")))
				my_die(t9n("[RU]Таблица $id не найдена [EN]Table $id not found"));
			if(Grant_1level($id) !== "WRITE")
				my_die(t9n("[RU]У вас нет прав на изменение структуры таблицы[EN]You don't have permission to change the table structure"));
			// The first column of a table is the term's own value, so its attrs are kept in a
			// "self-descriptor" req (up=table, t=table, ord=0). Find it or create it on demand.
			if($desc = mysqli_fetch_array(Exec_sql("SELECT id, val FROM $z WHERE up=$id AND t=$id AND ord=0 LIMIT 1", "Get table self-descriptor"))) // #3587: ord=0 — именно self-descriptor; самоссылающаяся подчинённая таблица (ord>0) сюда попасть не должна
				Update_Val($desc["id"], FieldAttrsSetAlias($desc["val"], $val));
			else
				Insert($id, 0, $id, FieldAttrsSetAlias("", $val), "Create table self-descriptor");
			$obj = $id;
			break;

		# #5242: схема одним JSON — таблицы, поля, ссылки, подчинённые таблицы, роли с правами и
		# отчёты по именам; существующее находится по имени. Формат — docs/kb/schema-json.md.
		case "_d_schema":
			api_dump(json_encode(Schema_apply(Schema_json_input()), JSON_UNESCAPED_UNICODE), "schema.json");
			break;

		case "_d_new":
			if($val == "")
				my_die(t9n("[RU]Пустой тип[EN]Empty type"));
			if(!isset($_REQUEST["t"]))
				my_die(t9n("[RU]Не задан базовый тип[EN]Base type is not set"));
			if(!isset($GLOBALS["basics"][$_REQUEST["t"]]) && ($_REQUEST["t"] !== "0"))
				my_die(t9n("[RU]Неверный базовый тип[EN]Base type is invalid").": ".htmlentities($_REQUEST["t"]));
			if(!$row = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE val='".addslashes($val)."' AND t=$t AND id!=t", "Check Typ presence")))
				$obj = Insert(0, $unique, $t, $val, "Create Typ");
			else{
			    $obj = $row["id"];
				$GLOBALS["warning"] = (t9n("[RU]Тип $val уже существует![EN]The Type $val already exists!"));
			}
#print($GLOBALS["TRACE"]); die($id);
			break;

		case "_d_ref":
			if($id == 0)
				my_die(t9n("[RU]Неверная ссылка ($id) [EN]Invalid link ($id)"));
			if($row = mysqli_fetch_array(Exec_sql("SELECT obj.up, obj.t, ref.id FROM $z obj LEFT JOIN $z ref ON ref.up=0 AND ref.t=$id AND ref.val='' WHERE obj.id=$id"
			                                    , "Check the new ref")))
			{
				if(($row["up"] != 0) || ($row["t"] == $id))
					my_die(t9n("[RU]Неверный тип $id - [EN]Invalid $id type -".$row["val"]));
				if($row["id"] > 0){
				    $obj = $row["id"];
				    break;
				}
			}
			else
				my_die(t9n("[RU]Не найден тип $id [EN]$Id type not found"));
			$obj = Insert(0, 0, $id, "", "Create Ref");
			break;

		case "_d_null":
			$result = Exec_sql("SELECT obj.id, req.val FROM $z req LEFT JOIN $z obj ON obj.id=req.up WHERE req.id=$id and obj.up=0"
							, "Check the req and obj");
			if($row = mysqli_fetch_array($result))
				Update_Val($id, FieldAttrsToggleFlag($row["val"], "required"));
			else
				my_die(t9n("[RU]Неверный реквизит $id [EN]Invalid requisite $id "));
			$obj = $row["id"];
			break;

		case "_d_multi":
			$result = Exec_sql("SELECT obj.id, req.val FROM $z req LEFT JOIN $z obj ON obj.id=req.up WHERE req.id=$id and obj.up=0"
							, "Check the req and obj");
			if($row = mysqli_fetch_array($result))
				Update_Val($id, FieldAttrsToggleFlag($row["val"], "multi"));
    		else
    		    my_die(t9n("[RU]Неверный реквизит $id [EN]Invalid requisite $id "));
    		$obj = $row["id"];
			break;

		case "_d_key":
			$result = Exec_sql("SELECT obj.id, req.val FROM $z req LEFT JOIN $z obj ON obj.id=req.up WHERE req.id=$id and obj.up=0"
							, "Check the req and obj");
			if($row = mysqli_fetch_array($result))
				Update_Val($id, FieldAttrsToggleFlag($row["val"], "key"));
			else
				my_die(t9n("[RU]Неверный реквизит $id [EN]Invalid requisite $id "));
			$obj = $row["id"];
			break;

		case "_d_offline":
			if(isset($_REQUEST["n"]))
				$obj = D_set_offline_n($id, $_REQUEST["n"]);
			else
				$obj = D_toggle_offline($id);
			break;

		case "_d_offline_ws":
			# gram-mobile#5798: offline-флаг рабочего места (пункта меню). check=1 — только
			# прочитать состояние, не переключать (чекбокс редактора меню читает его при открытии).
			$wsOffline = D_toggle_offline_ws($id, isset($_REQUEST["check"]) && $_REQUEST["check"] === "1");
			api_dump(json_encode($wsOffline, JSON_UNESCAPED_UNICODE), "offline_ws.json");
			break;

		case "_d_attrs":
			$prevAttrs = "";
			if($row = mysqli_fetch_array(Exec_sql("SELECT val FROM $z WHERE id=$id", "Get req attrs")))
				$prevAttrs = $row["val"];
			$val = FieldAttrsBuild(
				$val,
				isset($_REQUEST["set_null"]),
				isset($_REQUEST["multi"]),
				isset($_REQUEST["alias"]) ? $_REQUEST["alias"] : null,
				isset($_REQUEST["key"]),
				$prevAttrs
			);
			Update_Val($id, $val);
			$obj = $up;
			break;

		# Issue #5116: действие колонки-кнопки (ссылка / промпт ИИ / формула / запрос)
		# пишется в модификатор под ключом "action"; пустое action — снять действие.
		case "_d_action":
			$action = FieldAttrsNormalizeAction(isset($_REQUEST["action"]) ? $_REQUEST["action"] : "", $actionError);
			if($action === false)
				my_die(t9n("[RU]Неверное описание действия кнопки: {$actionError}[EN]Invalid button action: $actionError"));
			# python2node#866: исполнитель хранится id записи пользователя (логин переименовывают)
			if(is_array($action) && isset($action["user"])){
				$userWhere = is_int($action["user"]) ? "id=".$action["user"] : "val='".addslashes($action["user"])."'";
				if($userRow = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE t=".USER." AND $userWhere LIMIT 1", "Find the button action user")))
					$action["user"] = (int)$userRow["id"];
				else
					my_die(t9n("[RU]Пользователь «".$action["user"]."» не найден[EN]User '".$action["user"]."' not found"));
			}
			$result = Exec_sql("SELECT obj.id, req.val FROM $z req LEFT JOIN $z obj ON obj.id=req.up WHERE req.id=$id and obj.up=0"
							, "Check the req and obj");
			if($row = mysqli_fetch_array($result))
				Update_Val($id, FieldAttrsSetAction($row["val"], $action));
			else
				my_die(t9n("[RU]Неверный реквизит $id [EN]Invalid requisite $id "));
			$obj = $row["id"];
			break;

		case "_d_up":
			OrdLockOf($id);	# #5262
			$result = Exec_sql("SELECT obj.up, obj.ord, max(peers.ord) new_ord
								FROM $z obj LEFT JOIN $z peers ON peers.up=obj.up AND peers.ord<obj.ord WHERE obj.id=$id"
							, "Get new Order");
			if($row = mysqli_fetch_array($result))
			{
				$id = $row["up"];
    			if($row["new_ord"] > 0)
    				Exec_sql("UPDATE $z SET ord=(CASE WHEN ord=".$row["ord"]." THEN ".$row["new_ord"]
    											." WHEN ord=".$row["new_ord"]." THEN ".$row["ord"]
    						." END) WHERE up=$id AND (ord=".$row["ord"]." OR ord=".$row["new_ord"].")", "Change order");
    			$obj=$id;
			}
			else
			    my_die(t9n("[RU]Не найден id=$id [EN] Id=$id not found"));
			break;

		case "_d_ord":
	        if(!is_numeric($_REQUEST["order"]) || ((int)$_REQUEST["order"] < 1))
        		die("Invalid order");
        	$newOrd = (int)$_REQUEST["order"];
			OrdLockOf($id);	# #5262
			$result = Exec_sql("SELECT req.ord, req.up FROM $z req, $z par WHERE req.id=$id AND par.id=req.up AND par.up=0", "Check the req");
			if($row = mysqli_fetch_array($result)){
			    if("$newOrd" !== $row["ord"]){
			        $rid = $id;
    				$id = $row["up"];
    				$ord = $row["ord"];
    				Exec_sql("UPDATE $z SET ord = CASE 
								WHEN id = $rid THEN LEAST($newOrd, (SELECT * FROM (SELECT MAX(ord) FROM $z WHERE up = $id) AS tmp))
								ELSE ord + SIGN($ord - $newOrd) END
							WHERE up = $id AND ord BETWEEN LEAST($ord, $newOrd) AND GREATEST($ord, $newOrd)", "Set exact req order");
			    }
    			$obj=$id;
			}
			else
			    my_die(t9n("[RU]Не найден id=$id [EN] Id=$id not found"));
			break;

		case "_d_del":
			$data_set = Exec_sql("SELECT COUNT(id) FROM $z WHERE t=$id AND t!=up", "Check, if the Typ is being used");
			if($row = mysqli_fetch_array($data_set))
				if($row[0] > 0)
					die(t9n("[RU]Нельзя удалить тип при наличии его экземпляров (всего: "
					    ."[EN]Cannot delete the Type in case there are objects of this type (total objects: ").$row[0].")!");
			$sql = "SELECT reqs.id FROM $z, $z reqs WHERE $z.t=".REP_COLS." AND $z.val=reqs.id AND (reqs.up=$id OR reqs.id=$id) LIMIT 1";
			if($row = mysqli_fetch_array(Exec_sql($sql, "Check, if the Reqs are being used in Reports")))
				my_die (t9n("[RU]Тип или его реквизиты используются в <a href=\"/$z/object/".REPORT."/?F_".REP_COLS."=".$row["id"]."\">отчетах</a>"
				        ."[EN]The type or its requisites are used in <a href=\"/$z/object/".REPORT."/?F_".REP_COLS."=".$row["id"]."\">reports</a>"));
			$sql = "SELECT objs.t, objs.val FROM $z, $z r, $z objs WHERE r.t=".ROLE." AND r.up=1 AND objs.up=r.id AND objs.val=$z.id AND ($z.up=$id OR $z.id=$id) LIMIT 1";
			if($row = mysqli_fetch_array(Exec_sql($sql, "Check, if the Reqs are being used in Roles")))
				die(t9n("[RU]Тип или его реквизиты используются в <a href=\"/$z/object/".ROLE."/?F_".$row["t"]."=".$row["val"]."\">ролях</a>!)
				    .[EN]The type or its requisites are used in <a href=\"/$z/object/".ROLE."/?F_".$row["t"]."=".$row["val"]."\">roles</a>!"));
#print_r($GLOBALS); die($sql);
			Delete($id);
			break;

		case "_d_del_req":
			$data_set = Exec_sql("SELECT def.up, def.t typ, def.ord, r.t, r.val FROM $z def, $z r WHERE def.id=$id AND r.id=def.t", "Get Req's typ");
			if($row = mysqli_fetch_array($data_set))
			{
				$myord = $row["ord"]; # Save Up and Ord to move other reqs up
				$myup = $row["up"];
				if(isset($GLOBALS["basics"][$row["t"]]))	# It's not a reference
					$sql = "SELECT count(1) FROM $z obj, $z req WHERE obj.t=$myup AND (req.t=".$row["typ"]." OR req.t=$id) AND req.up=obj.id";
				else
					$sql = "SELECT count(1) FROM $z obj, $z req WHERE obj.t=$myup AND req.up=obj.id AND req.val='$id'";
				if($row = mysqli_fetch_array(Exec_sql($sql, "Check, if the Req is being used"))){
					if($row[0] > 0){
					    if(isset($_POST["forced"])){
					        $sql = str_replace("count(1)", "req.id", $sql);
					        $data_set = Exec_sql($sql, "Get col data to clean");
            				while($row = mysqli_fetch_array($data_set))
            					Delete($row[0]);
            				$sql = "SELECT reqs.id FROM $z, $z reqs WHERE $z.t=".ROLE." AND $z.up=1 AND reqs.up=$z.id AND reqs.val='$id'";
					        $data_set = Exec_sql($sql, "Get grants to clean");
            				while($row = mysqli_fetch_array($data_set))
            					Delete($row[0]);
					    }
					    else
    						my_die("ERROR_COLUMN_DATA ".t9n("[RU]Вы хотите удалить реквизит у типа при наличии этого реквизита у экземпляров (всего: "
    						        ."[EN]You are going to delete a requisite if there are records of this type (total records: ").$row[0].")!");
					}
					$sql = "SELECT ".REP_COLS." t FROM $z WHERE t=".REP_COLS." AND val='$id' "
							."UNION SELECT reqs.t FROM $z, $z reqs WHERE $z.t=".ROLE." AND $z.up=1 AND reqs.up=$z.id AND reqs.val='$id' LIMIT 1";
					if($row = mysqli_fetch_array(Exec_sql($sql, "Check, if the Req is being used in Reports or Roles")))
						my_die(t9n("[RU]Этот реквизит используется в <a href=\"/$z/object/".REPORT."/?F_".REP_COLS
    							."=$id\">отчетах</a> или <a href=\"/$z/object/".ROLE."/?F_116=$id\">ролях</a>!"
							."[EN]The requisite is used in <a href=\"/$z/object/".REPORT."/?F_".REP_COLS
	       						."=$id\">reports</a> or <a href=\"/$z/object/".ROLE."/?F_116=$id\">roles</a>!"), "", TRUE);
					Delete($id);
					Exec_sql("UPDATE $z SET ord=ord-1 WHERE up=$myup AND ord>$myord", "Move up other Reqs");
					$id = $obj = $myup;
				}
			}
			break;

		case "_ext_rebuild":	# #5373: SQL-доступ пользователя — вьюхи по правам его роли и учётка-читатель (docs/ext-views.md)
			if(!Restore_allowed())
				my_die(t9n("[RU]Выдать SQL-доступ может владелец базы[EN]Only the database owner can grant SQL access"));
			check();
			$extAct = isset($_POST["action"]) && in_array($_POST["action"], array("list", "revoke"), TRUE) ? $_POST["action"] : "rebuild";
			if(($extAct !== "list") && !(isset($_POST["user"]) && ctype_digit((string)$_POST["user"])))
				my_die(t9n("[RU]Не задан пользователь (user=<id>)[EN]No user given (user=<id>)"));
			api_dump(json_encode(Ext_core_action($extAct, isset($_POST["user"]) ? (int)$_POST["user"] : 0
				, isset($_POST["password"]) ? $_POST["password"] : ""), JSON_UNESCAPED_UNICODE), "ext_rebuild.json");
			break;

		case "_new_db":
		    if($z !== "my")
		        my_die(t9n("[RU]Создайте базу в Личном кабинете![EN]Create DB in your private space!"));
		    $db = strtolower($_GET["db"]);
		    if(checkDbNameReserved($db))
        		my_die(t9n("[RU]Имя базы $db занято или зарезервировано[EN]This DB name is reserved")."[errDbNameReserved]");
        	if(!checkDbName(USER_DB_MASK, $db))
        		my_die(t9n("[RU]Недопустимое имя базы $db (от 3 до 15 латинских букв и цифр, начиная с буквы)"
        		        ."[EN]Please correct the username: $db (3 to 15 latin letters or digits, starting with a letter)")."[errDbName]");
			$result = Exec_sql("SELECT count(1) dbs, plan.t plan FROM $z db LEFT JOIN $z plan ON plan.up=db.up AND plan.val=1143"
			                    ." LEFT JOIN $z name ON name.up=db.up AND name.t=33" // User name
			                    ." LEFT JOIN $z mail ON mail.up=db.up AND mail.t=".EMAIL // User email
			                    ." WHERE db.up=".$GLOBALS["GLOBAL_VARS"]["user_id"]." AND db.t=".DATABASE, "Count the existing DBs");
			if($row = mysqli_fetch_array($result))
			    if($row["dbs"] >= 3 && (int)$row["plan"] < 1147)
    			    my_die(t9n("[RU]В бесплатном тарифе доступно не более 3 баз[EN]Maximum 3 DBs available on a free plan"));
            if(!isDbVacant($db))
			    my_die(t9n("[RU]Имя базы $db занято[EN]The DB name for $db is occupied"));
			$template=strtolower($_REQUEST["template"]);
			newDb($db, $template, $row["name"], $row["email"], "");
            $id = Insert($GLOBALS["GLOBAL_VARS"]["user_id"], 1, DATABASE, $db, "Register extra DB");
            # #5481: ord записи базы — счётчик «Расход» (updateBilling); при вставке под пользователем
            # он выставляется сам, новая база начинает с нуля
            Exec_sql("UPDATE $z SET ord=0 WHERE id=$id", "Reset new DB counter");
            Insert($id, 1, 275, date("Ymd"), "Insert new DB date");
            Insert($id, 1, 283, $template, "Insert new DB template");
            Insert($id, 1, 276, $_POST["descr"], "Insert new DB notes");
            if(function_exists("Gd_db_created"))  # #5654: страж прежней записи с тем же именем не наследуется
                Gd_db_created($db, $id);
			api_dump(json_encode(array("status"=>"Ok","id"=>$id)), "_new_db.json");
			break;

		# #5637: включённый объём ИИ по базам текущего пользователя (ЛК): GET /my/_ai_included?JSON
		case "_ai_included":
			if($z !== "my")
				my_die(t9n("[RU]Доступно в Личном кабинете[EN]Available in your private space"));
			api_dump(json_encode(array("included" => (object)aiIncludedUnitsMap($connection, $GLOBALS["GLOBAL_VARS"]["user_id"]))
				, JSON_UNESCAPED_UNICODE), "_ai_included.json");
			break;

		# #5573: свой домен базы — состояние, привязка, проверка DNS, отвязка, оплата с баланса
		case "_domain_status":
		case "_domain_set":
		case "_domain_check":
		case "_domain_del":
		case "_domain_pay":
			if($z !== "my")
				my_die(t9n("[RU]Домен подключается в Личном кабинете[EN]Domains are managed in your private space"));
			$cdDb = isset($_REQUEST["db"]) ? (string)$_REQUEST["db"] : "";
			if($a !== "_domain_status")
				check();
			if($a === "_domain_set")
				$cdRes = Cd_action_set($cdDb, isset($_POST["domain"]) ? $_POST["domain"] : "");
			elseif($a === "_domain_check")
				$cdRes = Cd_check($cdDb);
			elseif($a === "_domain_del")
				$cdRes = Cd_action_del($cdDb);
			elseif($a === "_domain_pay")
				$cdRes = Cd_action_pay($cdDb, isset($_POST["period"]) ? $_POST["period"] : "month");
			else
				$cdRes = Cd_status($cdDb);
			api_dump(json_encode($cdRes, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "_domain.json");
			break;

		# #5654: страж данных ИИ-чата базы — состояние, настройка, оплата с баланса
		case "_guard_status":
		case "_guard_set":
		case "_guard_pay":
			if($z !== "my")
				my_die(t9n("[RU]Страж данных настраивается в Личном кабинете[EN]The data guard is managed in your private space"));
			$gdDb = isset($_REQUEST["db"]) ? (string)$_REQUEST["db"] : "";
			if($a !== "_guard_status"){
				if($_SERVER["REQUEST_METHOD"] !== "POST")
					my_die(t9n("[RU]Используйте POST[EN]Use POST"));
				check();
			}
			if($a === "_guard_set")
				$gdRes = Gd_action_set($gdDb, $_REQUEST);
			elseif($a === "_guard_pay")
				$gdRes = Gd_action_pay($gdDb, isset($_REQUEST["plan"]) ? (string)$_REQUEST["plan"] : "", isset($_REQUEST["period"]) ? (string)$_REQUEST["period"] : "");
			else
				$gdRes = Gd_status($gdDb);
			api_dump(json_encode($gdRes, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "_guard.json");
			break;

		# #5364: шаблоны баз — список (в my — для выбора при создании базы и модерации; в своей базе — её шаблон)
		case "_tpl_list":
			api_dump(json_encode(array("templates" => Tpl_list(), "moderator" => Tpl_moderator() ? 1 : 0)
				, JSON_UNESCAPED_UNICODE), "_tpl_list.json");
			break;
		# Зафиксировать версию шаблона из этой базы: POST id, title, descr, _xsrf
		case "_tpl_publish":
			if($_SERVER["REQUEST_METHOD"] !== "POST")
				my_die(t9n("[RU]Используйте POST[EN]Use POST"));
			check();
			Limit_time(300);
			api_dump(json_encode(Tpl_publish(isset($_REQUEST["id"]) ? $_REQUEST["id"] : ""
				, isset($_REQUEST["title"]) ? $_REQUEST["title"] : "", isset($_REQUEST["descr"]) ? $_REQUEST["descr"] : "")
				, JSON_UNESCAPED_UNICODE), "_tpl_publish.json");
			break;
		# Статус версии: POST id, ver, status (approved | rejected | withdrawn), note, _xsrf
		case "_tpl_status":
			if($_SERVER["REQUEST_METHOD"] !== "POST")
				my_die(t9n("[RU]Используйте POST[EN]Use POST"));
			check();
			api_dump(json_encode(Tpl_set_status(isset($_REQUEST["id"]) ? $_REQUEST["id"] : "", isset($_REQUEST["ver"]) ? $_REQUEST["ver"] : 0
				, isset($_REQUEST["status"]) ? (string)$_REQUEST["status"] : "", isset($_REQUEST["note"]) ? $_REQUEST["note"] : "")
				, JSON_UNESCAPED_UNICODE), "_tpl_status.json");
			break;

		case "get_record":
			if($id == 0)
				die(t9n("[RU]Ошибка: id=0 или не задан[EN]The id is empty or 0"));
			Check_Grant($id, 0, "READ");
			$data_set = Exec_sql("SELECT rec.id, rec.val, rec.up, rec.t obj, typs.val type, typs.t base
									FROM $z rec, $z typs WHERE rec.id=$id AND rec.up!=0 AND typs.id=rec.t AND typs.up=0"
								, "Get record & type name");
			if($row = mysqli_fetch_assoc($data_set))
				api_dump(json_encode($row, JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE), "rec_$id.json");
			else
				api_dump(json_encode(array("error"=>t9n("[RU]Запись $id не найдена, вероятно, она была удалена или не является данными[EN]Record #$id not found, it might be deleted or is not a record"))), "rec_$id.json");
			break;
			
		case "obj_meta":
        	$sql = "SELECT obj.id, obj.up, obj.t, obj.val, req.id req_t, req.t ref_id, refs.id ref, req.val attrs, req.ord
        				, CASE WHEN refs.id IS NULL THEN typs.t ELSE refs.t END base_typ
        				, CASE WHEN refs.id IS NULL THEN typs.val ELSE refs.val END req_val
        				, CASE WHEN arrs.id IS NULL THEN NULL ELSE typs.id END arr_id
        			FROM $z obj
        			    LEFT JOIN $z req ON req.up=$id
        			    LEFT JOIN $z typs ON typs.id=req.t
        			    LEFT JOIN $z refs ON refs.id=typs.t AND refs.t!=refs.id
        				LEFT JOIN $z arrs ON refs.id IS NULL AND arrs.up=typs.id AND arrs.ord=1
        			WHERE obj.id=$id ORDER BY req.ord";
        	$data_set = Exec_sql($sql, "Get the Obj meta");
        	$meta = "{";
        	while($row = mysqli_fetch_array($data_set)){
                if($meta === "{")
        	        $meta .= "\"id\":\"".$row["id"]."\",\"up\":\"".$row["up"]."\",\"type\":\"".$row["t"]."\",\"val\":\"".Json_str($row["val"])."\"";
                if(!is_null($row["ref_id"]) && $row["ref_id"] === $row["id"] && !$row["ord"]) // issue #2967: skip the table self-descriptor row (ord=0). #3587: самоссылающаяся подчинённая таблица (ord>0) — настоящий реквизит, не пропускать
                    continue;
                if(!isset($reqs))
                    $reqs = ",\"reqs\":{";
                else
                    $reqs .= ",";
                $reqs .= "\"".$row["ord"]."\":{\"id\":\"".$row["req_t"]."\""
                            .",\"val\":\"".Json_str($row["req_val"])."\""
                            .",\"type\":\"".$row["base_typ"]."\""
                            .($row["arr_id"]?",\"arr_id\":\"".$row["arr_id"]."\"":"")
                            .($row["ref"]?",\"ref\":\"".$row["ref"]."\",\"ref_id\":\"".$row["ref_id"]."\"":"")
                            .FieldAttrsJsonProperty($row["attrs"])
                        ."}";
        	}
            if(isset($reqs))
                $reqs .= "}";
	        $meta .= $reqs . "}";
			api_dump($meta, "$id.json");
		    break;
		    
		case "metadata":
		    $isOne = $id > 0;
        	$sql = "SELECT obj.id, obj.up, obj.t, obj.ord uniq, obj.val, req.id req_t, req.t ref_id, refs.id ref, req.val attrs, req.ord
        				, CASE WHEN refs.id IS NULL THEN typs.t ELSE refs.t END base_typ
        				, CASE WHEN req.t=1 THEN req.val WHEN refs.id IS NULL THEN typs.val ELSE refs.val END req_val
        				, CASE WHEN arrs.id IS NULL THEN NULL ELSE typs.id END arr_id
        			FROM $z obj
                        LEFT JOIN $z req ON req.up=".($isOne ? $id : "obj.id")."
                        LEFT JOIN $z typs ON typs.id=req.t AND req.t!=1
                        LEFT JOIN $z refs ON refs.id=typs.t AND refs.t!=refs.id
                        LEFT JOIN $z arrs ON refs.id IS NULL AND arrs.up=typs.id AND arrs.ord=1
        			WHERE ".($isOne ? "obj.id=$id" : "obj.up=0 AND obj.id!=obj.t AND obj.t!=0")
        		." ORDER BY obj.id, req.ord";
        	$data_set = Exec_sql($sql, "Get the Term meta");
            $data = $data_set->fetch_all(MYSQLI_ASSOC);
            $reqs = Array();
			$refs = Array();
			$tableAttrs = Array(); // issue #2967: table alias stored in a self-descriptor req
        	foreach($data as $row) // Collect all the reqs to skip them later
        	    if(!is_null($row["ref_id"]) && $row["ref_id"] === $row["id"] && !$row["ord"]) // Self-descriptor (ord=0): req.t == own table id, holds the first-column attrs/alias. #3587: ord>0 — это самоссылающаяся подчинённая таблица (напр. «Меню→Меню»), а не self-descriptor
        	        $tableAttrs[$row["id"]] = $row["attrs"];
        	    elseif(!is_null($row["ref_id"]))
        	        $reqs[$row["ref_id"]] = $row["id"];
        	    elseif((int)$row["t"] > 17) // Reference: the type is not a base type
        	        $refs[$row["t"]] = $row["id"];
        	$meta = Array();
            $metaReqs = Array();
        	foreach($data as $row){
    		    if(($row["id"] === $row["t"]) || ($row["up"] !== "0"))
    		        die("Invalid Term id $id");
				$selfDesc = !is_null($row["ref_id"]) && $row["ref_id"] === $row["id"] && !$row["ord"]; // issue #2967: table self-descriptor row (ord=0). #3587: у самоссылающейся подчинённой таблицы ord>0 — это настоящий реквизит, не self-descriptor
                if(!$selfDesc && !$row["ord"] && isset($reqs[$row["id"]])) // Skip reqs with no reqs
                    continue;
                if((int)$row["t"] > 17) // Skip refs
                    continue;
				if(isset($GLOBALS["GRANTS"][$row["id"]]))
					$granted = ",\"granted\":\"".$GLOBALS["GRANTS"][$row["id"]]."\"";
				elseif(isset($GLOBALS["GRANTS"][1]))
					$granted = ",\"granted\":\"".$GLOBALS["GRANTS"][1]."\"";
				else
					$granted = "";
				if(!isset($meta[$row["id"]])){
					$tblAttrs = isset($tableAttrs[$row["id"]]) ? (string)$tableAttrs[$row["id"]] : "";
					$tblAlias = strlen($tblAttrs) ? FieldAttrsAlias($tblAttrs, "") : "";
					$meta[$row["id"]] = "\"id\":\"".$row["id"]."\",\"up\":\"".$row["up"]."\",\"type\":\"".$row["t"]."\",\"val\":\"".Json_str($row["val"])."\",\"unique\":\"".$row["uniq"]."\""
									.$granted . (isset($refs[$row["id"]]) ? ",\"referenced\":\"".$refs[$row["id"]]."\"" : "")
									.(strlen($tblAttrs) ? FieldAttrsMetaProperties($tblAttrs) : "") // #5250: + parsed field_attrs
									.($tblAlias !== "" ? ",\"alias\":\"".Json_str($tblAlias)."\"" : "")
									.(isset($GLOBALS["GRANTS"]["EXPORT"][$row["id"]]) || isset($GLOBALS["GRANTS"]["EXPORT"][1]) ? ",\"export\":\"1\"" : "")
									.(isset($GLOBALS["GRANTS"]["DELETE"][$row["id"]]) || isset($GLOBALS["GRANTS"]["DELETE"][1]) ? ",\"delete\":\"1\"" : "");
				}
				if($selfDesc) // The self-descriptor is never emitted as a column
					continue;
                if($row["ord"])
					if(!isset($GLOBALS["GRANTS"][$row["req_t"]]) || ($GLOBALS["GRANTS"][$row["req_t"]] !== "BARRED"))
						$metaReqs[$row["id"]][] = "{\"num\":".$row["ord"].",\"id\":\"".$row["req_t"]."\""
                                .",\"val\":\"".Json_str($row["req_val"])."\""
                                .",\"orig\":\"".($row["ref"]?$row["ref"]:$row["ref_id"])."\""
                                .",\"type\":\"".($row["base_typ"]??"1")."\""
                                .($row["arr_id"]?",\"arr_id\":\"".$row["arr_id"]."\"":"")
                                .($row["ref"]?",\"ref\":\"".$row["ref"]."\",\"ref_id\":\"".$row["ref_id"]."\"":"")
                                .FieldAttrsMetaProperties($row["attrs"]) // #5250: attrs as is + parsed field_attrs
								.(isset($GLOBALS["GRANTS"][$row["req_t"]]) ? ",\"granted\":\"".$GLOBALS["GRANTS"][$row["req_t"]]."\"" : "")."}";
        	}
	        foreach($meta as $k => $m)
	            if(isset($metaReqs[$k]))
    	            $meta[$k] = "{".$m.",\"reqs\":[".implode(",", $metaReqs[$k])."]}";
                else
    	            $meta[$k] = "{".$m.",\"reqs\":[]}";
            if($isOne)
    			api_dump(implode(",", $meta), "metadata_$id.json");
    		else
    			api_dump("[".implode(",", $meta)."]", "metadata_all.json");
		    break;

		# #5798: offline-снапшот роли — GET /{db}/snapshot, ответ всегда JSON. Сбор —
		# Snapshot_build(): offline-таблицы схемы (#5815), их записи в рамках грантов и масок роли,
		# цели ссылок и пункты меню роли. Таблица без READ или BARRED в данные не попадает молча
		# (прецедент — docs/kb/roles.md:236, #5786), ответ не роняется.
		case "snapshot":
			api_dump(json_encode(Snapshot_build($z, $GLOBALS["GRANTS"], ($_REQUEST["ver"] ?? "") === "1"), JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE), "snapshot.json");
			break;

    	case "exit":
            # #1043: выход сессии гасит только её; exit?all=1, а также выход по ключу API — все токены пользователя
            if(isset($_REQUEST["all"]) || !Session_drop($GLOBALS["GLOBAL_VARS"]["token"]))
                Exec_sql("DELETE FROM $z WHERE up=".(int)$GLOBALS["GLOBAL_VARS"]["user_id"]." AND t=".TOKEN, "Exit - drop the token");
            Auth_cookie($z, "", 0);
    		if(strlen($next_act))
    			die(Exit_redirect_script($z, $next_act));
            login($z);
    		break;

		# #5103: журнал базы (формат — docs/kb/logs.md). Только admin базы.
		case "journal":
			if(!logJournalAllowed()){
				header("HTTP/1.0 403 Forbidden");
				api_dump(json_encode(array("error" => t9n("[RU]Журнал доступен только администратору базы[EN]The journal is available to the DB administrator only")), JSON_UNESCAPED_UNICODE), "journal.json");
			}
			$jMode = isset($_REQUEST["mode"]) ? (string)$_REQUEST["mode"] : "log";
			$jLimit = isset($_REQUEST["limit"]) ? (int)$_REQUEST["limit"] : LOG_READ_LIMIT;
			$jFilter = logJournalFilter();
			if(!in_array($jMode, array("log", "sql"), TRUE))
				$jFilter = array("error" => t9n("[RU]mode: log или sql[EN]mode: log or sql"));
			elseif(($jLimit < 1) || ($jLimit > LOG_READ_LIMIT))
				$jFilter = array("error" => t9n("[RU]limit: от 1 до ".LOG_READ_LIMIT."[EN]limit: 1 to ".LOG_READ_LIMIT));
			$jPage = isset($jFilter["error"]) ? $jFilter
				: logJournalRead($jMode, $jFilter, isset($_REQUEST["cursor"]) ? (string)$_REQUEST["cursor"] : "", $jLimit);
			if(isset($jPage["error"])){
				header("HTTP/1.0 400 Bad Request");
				api_dump(json_encode(array("error" => $jPage["error"]), JSON_UNESCAPED_UNICODE), "journal.json");
			}
			api_dump("{\"rows\":[".implode(",", $jPage["rows"])."],\"more\":".($jPage["more"] ? "true" : "false")
				.",\"next\":".json_encode($jPage["next"])."}", "journal.json");
			break;

		# #1043: MCP-токены пользователя. GET — страница выпуска и списка, POST — выпуск (токен показывается
		# один раз), _mcp_revoke — отзыв своего. Права токена не шире прав пользователя: ядро проверяет роль.
		case "_mcp_token":
			if((int)$GLOBALS["GLOBAL_VARS"]["user_id"] <= 0)
				Mcp_json(array("error" => t9n("[RU]MCP-токен выпускается пользователю базы[EN]An MCP token is issued to a DB user")), "403 Forbidden");
			if($_SERVER["REQUEST_METHOD"] === "POST"){
				check();
				$mcpScope = Token_scope_code(isset($_REQUEST["scope"]) && is_string($_REQUEST["scope"]) ? $_REQUEST["scope"] : "read,write");
				$mcpDays = isset($_REQUEST["ttl"]) ? (int)$_REQUEST["ttl"] : 30;
				if(($mcpScope === FALSE) || ($mcpDays < 1) || ($mcpDays > MCP_TOKEN_TTL_DAYS))
					Mcp_json(array("error" => t9n("[RU]scope — из ".str_replace(array(":r", ":w", ":d", ":g", ":s"), "", MCP_SCOPES)
						."; ttl — от 1 до ".MCP_TOKEN_TTL_DAYS." дней[EN]scope: one of ".str_replace(array(":r", ":w", ":d", ":g", ":s"), "", MCP_SCOPES)
						."; ttl: 1 to ".MCP_TOKEN_TTL_DAYS." days")), "400 Bad Request");
				$mcpTok = Session_new($GLOBALS["GLOBAL_VARS"]["user_id"], "mcp", $mcpScope, $mcpDays * 86400);
				$mcpP = Token_parse($mcpTok);
				Mcp_json(array("token" => $mcpTok, "expires" => $mcpP["exp"], "scope" => Token_scope_names($mcpScope)));
			}
			header("Content-Type: text/html; charset=UTF-8");
			die(Mcp_token_page($z, Mcp_token_list($GLOBALS["GLOBAL_VARS"]["user_id"]), $GLOBALS["GLOBAL_VARS"]["xsrf"]));

		case "_mcp_revoke":
			if($_SERVER["REQUEST_METHOD"] !== "POST")
				Mcp_json(array("error" => "POST only"), "405 Method Not Allowed");
			check();
			Exec_sql("DELETE FROM $z WHERE id=".(isset($_REQUEST["id"]) ? (int)$_REQUEST["id"] : 0)." AND up=".(int)$GLOBALS["GLOBAL_VARS"]["user_id"]
				." AND t=".TOKEN." AND val LIKE 'mcp.%'", "Revoke an MCP token");
			Mcp_json(array("result" => "ok"));

		case "xsrf":
			api_dump(json_encode(array("_xsrf"=>$GLOBALS["GLOBAL_VARS"]["xsrf"],"token"=>$GLOBALS["GLOBAL_VARS"]["token"],"user"=>$GLOBALS["GLOBAL_VARS"]["user"]
			    ,"role"=>$GLOBALS["GLOBAL_VARS"]["role"],"id"=>$GLOBALS["GLOBAL_VARS"]["user_id"],"msg"=>""), JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE), "login.json");
		    break;

		# #4667: страница, на которую ведёт QR-код с экрана входа. Сюда попадают уже
		# авторизованными: гостя и неопознанный токен Validate_Token отправляет на
		# /start.html, а параметр uri (и кука qr_pending для входа через OAuth)
		# возвращают телефон обратно. Подтверждение — ТОЛЬКО POST с xsrf: по одной
		# лишь ссылке чужой вход не подтверждается, даже если её открыть из письма.
		case "qrlogin":
			header("Content-Type: text/html; charset=UTF-8");
			$qrUser = $GLOBALS["GLOBAL_VARS"]["user"];
			if($qrUser === "guest")
				login($z, "", "InvalidToken");
			$qrCode = isset($_POST["c"]) ? (string)$_POST["c"] : (isset($_GET["c"]) ? (string)$_GET["c"] : "");
			setcookie("qr_pending", "", time() - 3600, "/");
			if(!preg_match(QR_CODE_MASK, $qrCode))
				qrLoginDie(t9n("[RU]Вход по QR-коду[EN]QR sign-in")
					, '<h1>'.t9n("[RU]Ссылка не распознана[EN]Unrecognized link").'</h1>'
					.'<p>'.t9n("[RU]Откройте страницу входа на компьютере и отсканируйте QR-код заново."
					        ."[EN]Open the sign-in page on your computer and scan the QR code again.").'</p>');
			$qrSession = qrLoginGet($z, $qrCode);
			if(!$qrSession)
				qrLoginDie(t9n("[RU]Вход по QR-коду[EN]QR sign-in")
					, '<h1>'.t9n("[RU]Код устарел[EN]The code has expired").'</h1>'
					.'<p>'.t9n("[RU]QR-код живёт две минуты. Обновите его на компьютере и отсканируйте заново."
					        ."[EN]A QR code is valid for two minutes. Refresh it on your computer and scan again.").'</p>');
			if($_SERVER["REQUEST_METHOD"] === "POST"){
				check();
				# Компьютеру — СВОЯ сессия пользователя (#1043), а не то, чем телефон
				# аутентифицировался в этом запросе (это мог быть, например, secret).
				$qrToken = $GLOBALS["GLOBAL_VARS"]["token"];
				$qrXsrf = $GLOBALS["GLOBAL_VARS"]["xsrf"];
				if((int)$GLOBALS["GLOBAL_VARS"]["user_id"] > 0){
					$qrToken = Session_new($GLOBALS["GLOBAL_VARS"]["user_id"]);
					$qrXsrf = xsrf($qrToken, $z);
				}
				if(qrLoginConfirm($z, $qrCode, $qrUser, $qrToken, $qrXsrf) !== "confirmed")
					qrLoginDie(t9n("[RU]Вход по QR-коду[EN]QR sign-in")
						, '<h1>'.t9n("[RU]Код устарел[EN]The code has expired").'</h1>'
						.'<p>'.t9n("[RU]QR-код живёт две минуты. Обновите его на компьютере и отсканируйте заново."
						        ."[EN]A QR code is valid for two minutes. Refresh it on your computer and scan again.").'</p>');
				wlog("[QR] confirmed for $qrUser@$z from ".$_SERVER["REMOTE_ADDR"], "log");
				qrLoginDie(t9n("[RU]Вход подтверждён[EN]Sign-in confirmed")
					, '<h1>'.t9n("[RU]Вход подтверждён[EN]Sign-in confirmed").'</h1>'
					.'<p>'.t9n("[RU]Вернитесь к компьютеру — там уже открывается база."
					        ."[EN]Get back to your computer — the database is opening there.").'</p>'
					.'<a class="btn-primary" style="text-decoration:none;" href="/'.htmlspecialchars($z).'">'
						.t9n("[RU]Открыть базу здесь[EN]Open the database here").'</a>');
			}
			qrLoginDie(t9n("[RU]Вход по QR-коду[EN]QR sign-in")
				, '<h1>'.t9n("[RU]Подтвердите вход[EN]Confirm the sign-in").'</h1>'
				# Проверочное число — против подсунутого чужого QR: подтверждать можно
				# только если оно совпало с числом на своём экране (#4677).
				.'<p style="margin-bottom:0.25rem;">'.t9n("[RU]Проверочное число[EN]Verification number").':</p>'
				.'<p style="font-size:2rem; font-weight:700; letter-spacing:0.2em; margin:0 0 0.75rem;">'
					.htmlspecialchars(qrLoginPairCode($qrCode)).'</p>'
				.'<p style="margin-top:0;"><b>'.t9n("[RU]Подтверждайте, только если это же число показано на том экране, где вы отсканировали код."
				        ."[EN]Confirm only if the same number is shown on the screen where you scanned the code.").'</b></p>'
				.'<p>'.t9n("[RU]База[EN]Database").': <b>'.htmlspecialchars($z).'</b><br>'
					.t9n("[RU]Пользователь[EN]User").': <b>'.htmlspecialchars($qrUser).'</b>'
					.($qrSession["client"] !== "" ? '<br>'.t9n("[RU]Запрос с устройства[EN]Requested from")
						.': '.htmlspecialchars($qrSession["client"]) : '').'</p>'
				.'<form method="post" action="/'.htmlspecialchars($z).'/qrlogin?c='.htmlspecialchars($qrCode).'">'
					.'<input type="hidden" name="c" value="'.htmlspecialchars($qrCode).'">'
					.'<input type="hidden" name="_xsrf" value="'.htmlspecialchars($GLOBALS["GLOBAL_VARS"]["xsrf"]).'">'
					.'<button type="submit" class="btn-primary">'.t9n("[RU]Подтвердить вход[EN]Confirm sign-in").'</button>'
				.'</form>'
				.'<p style="margin-top:1.5rem; margin-bottom:0; font-size:0.85rem;">'
					.t9n("[RU]Если вы не открывали вход на другом устройстве — просто закройте страницу."
					    ."[EN]If you did not start a sign-in on another device, just close this page.").'</p>');
		    break;

		case "terms":
			$sql = "SELECT a.id, a.val, a.t, reqs.t reqs_t, reqs.val reqs_val, reqs.ord reqs_ord FROM $z a LEFT JOIN $z reqs ON reqs.up=a.id
					WHERE a.up=0 AND a.id!=a.t AND a.val!='' AND a.t!=0 ORDER BY a.val";
			$data_set = Exec_sql($sql, "Get all independent Terms");

			$typ = [];
			$base = [];
			$req = [];
			$aliasByTerm = []; // issue #2967: table alias stored in a self-descriptor req

			while($row = mysqli_fetch_array($data_set)) {
				// All but buttons and calculatables
				if(($GLOBALS["REV_BT"][$row["t"]] != "CALCULATABLE") && ($GLOBALS["REV_BT"][$row["t"]] != "BUTTON")) {
					$base[$row["id"]] = $row["t"];

					if($row["reqs_t"] === $row["id"]) { // Самоссылка: self-descriptor (ord=0, псевдоним 1-й колонки) ЛИБО самоссылающаяся подчинённая таблица (ord>0). В обоих случаях таблица остаётся независимой — НЕ убираем её из $typ.
						if(!$row["reqs_ord"]) // #3587: псевдоним 1-й колонки держит только self-descriptor (ord=0); у подчинённой таблицы (ord>0) reqs_val — это её атрибуты, не псевдоним
							$aliasByTerm[$row["id"]] = FieldAttrsAlias($row["reqs_val"], "");
						if(!isset($req[$row["id"]])) // Keep the table listed even if it has no other columns
							$typ[$row["id"]] = $row["val"];
						continue;
					}

					if(!isset($req[$row["id"]])) { // Not used as Req yet
						$typ[$row["id"]] = $row["val"];
					}

					if($row["reqs_t"]) { // Check if our Reqs are on list of independents and remove them
						unset($typ[$row["reqs_t"]]);
						$req[$row["reqs_t"]] = ""; // Remember the Req ID
					}
				}
			}

			$result = [];
			if(count($typ)) {
				foreach($typ as $id => $val) {
					if(Grant_1level($id)) {
						$item = [
							"id" => (int)$id,
							"type" => (int)$base[$id],
							"name" => htmlspecialchars($val)
						];
						if(isset($aliasByTerm[$id]) && $aliasByTerm[$id] !== "")
							$item["alias"] = htmlspecialchars($aliasByTerm[$id]);
						$result[] = $item;
					}
				}
			}
			api_dump(json_encode($result, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "terms.json");

		    break;

		case "_ref_reqs":
		    if((int)$id === 0)
		        die("{\"error\":\"Invalid id\"}");
#		    trace("grants $id:".Grant_1level($id));
#		    if(Grant_1level($id) !== "WRITE")
#		        my_die("{\"error\":\"No grants to id $id\"}");
			$data_set = Exec_sql("SELECT dic.t dic, r.val attr, def_reqs.t, req_orig.t base, base.id!=base.t is_ref, req.id req_id
							FROM $z r LEFT JOIN $z dic ON dic.id=r.t
								LEFT JOIN $z par ON par.id=r.up AND par.up=0
								LEFT JOIN $z def_reqs ON def_reqs.up=r.t AND r.t!=1 AND def_reqs.t!=def_reqs.up
								LEFT JOIN $z req_orig ON req_orig.id=def_reqs.t
								LEFT JOIN $z base ON base.id=req_orig.t
								LEFT JOIN $z req ON req.up=dic.t AND req.t=def_reqs.t
							WHERE r.id=$id ORDER BY def_reqs.ord"
						, "Get refs reqs");
			# Fetch extra fields for the value of the Ref list
			$ref_reqs = Array();
			$joins = Array();
		    $list = Array();
			$reqs = $reqs_granted = $sub_reqs = $search_req = $restrict = $wild_search = "";
			while($row = mysqli_fetch_array($data_set)){
			    if(!isset($dic)){
    			    $dic = $row["dic"];
    			    if(strlen($row["attr"]) > 0){
					$attrs = FieldAttrsDefaultValue($row["attr"]);
    					if(strlen($attrs) > 0){ # Some value - this might be a report
    						$id_bak = $id;
    						$block_bak = $block;
    						if(isset($_REQUEST["q"])) // Apply the filter on ID or Value
    						    if(substr($_REQUEST["q"], 0, 1) === "@")
        						    $GLOBALS["REQREF"]["1"] = $_REQUEST["q"];
        						elseif(strpos($_REQUEST["q"], "%") === false)
        						    $GLOBALS["REQREF"]["2"] = "%".$_REQUEST["q"]."%";
        						else
        						    $GLOBALS["REQREF"]["2"] = $_REQUEST["q"];
    						Get_block_data($attrs);
    						$id = $id_bak;   # Restore ID and Block info
    						$block = $block_bak;
                            if(isset($blocks[$attrs])){
                                $ids = array_shift($blocks[$attrs]);
                                $vals = array_shift($blocks[$attrs]);
                                $alts = array_shift($blocks[$attrs]);
    							foreach($ids as $k => $i)
                			        if(!is_numeric($i))
                                		die("Invalid id for the dropdown list ($i)");
                            	    elseif(!isset($list[$i]))
                            			$list[$i] = strlen($vals[$k])>0 ? $vals[$k] : (isset($alts)&&strlen($alts[$k])>0 ? $alts[$k] : $v);
                    			die(json_encode($list));
                            }
    					}
    			    }
			    }
        	    trace(" row: ".implode(",",$row));
				if(isset($row["t"])){
    				$ref_reqs[] = $req = $row["req_id"];
					if($row["is_ref"])	# Join requisites' tables
						$joins[$req] = " LEFT JOIN ($z r$req CROSS JOIN $z a$req) ON r$req.up=vals.id AND a$req.id=r$req.t AND a$req.t=".$row["base"];
					else
						$joins[$req] = " LEFT JOIN $z a$req ON a$req.up=vals.id AND a$req.t=".$row["req_id"];
					$reqs .= ", $req"."val";	# Fetch Requisites' values
					$sub_reqs .= ", a$req.val $req"."val";
					$wild_search .= ",'/',COALESCE(a$req.val,'')";
        			if(isset($_REQUEST["r"]) && ($restrict === "")){
        			    if(strpos($_REQUEST["r"], ",") !== FALSE){
        			        $tmp = explode(",", $_REQUEST["r"]);
        			        foreach($tmp as $v)
                			    if(is_numeric($v))
        			                $restrict .= ",".$v;
        			        $restrict = " AND a$req.id IN(".substr($restrict, 1).")";
        			    }
        			    elseif(is_numeric($_REQUEST["r"]))
        				    $restrict = " AND a$req.id=".$_REQUEST["r"];
        				trace("restrict = $restrict");
        			}
				}
			}
		    //trace("wild_search $wild_search");
		    if(!isset($dic))
		        my_die("{\"error\":\"No suitable dictionary found\"}");
			if(isset($_REQUEST["q"]) && strlen($_REQUEST["q"])){	# Apply Req filter, if any
    		    $wild_search = $wild_search === "" ? "vals.val" : "concat(vals.val $wild_search)";
				$GLOBALS["REV_BT"][1] = "SHORT";
				$GLOBALS["where"] = "";
				if(strpos($_REQUEST["q"],"%") === false)
    				$search = preg_replace("( ?\/ ?)","%/%",$_REQUEST["q"]);
				else
				    $search = $_REQUEST["q"];
				Construct_WHERE(1, array("F" => "%".addslashes($search)."%"), 1, FALSE);
				$search_req = str_replace("a1.val",$wild_search, $GLOBALS["where"]);
			}
		    trace("search_req $search_req");
			# Fetch grants
			if(isset($GLOBALS["GRANTS"]["mask"])){
    			# Fetch grants to the Referenced Object itself
    			if(isset($GLOBALS["GRANTS"]["mask"][$dic])){
    				unset($granted);
    				foreach($GLOBALS["GRANTS"]["mask"][$dic] as $mask => $level){ # Apply all masks
    					$GLOBALS["where"] = "";
    					$GLOBALS["REV_BT"][$dic] = "SHORT";
    					Construct_WHERE($dic, array("F" => $mask), 1, FALSE);
    					if(isset($granted))
    						$granted .= " OR ".substr($GLOBALS["where"], 4);
    					else
    						$granted = substr($GLOBALS["where"], 4);
    				}
    				$reqs_granted .= str_replace("a$dic.val", "vals.val", str_replace("a$dic.id", "vals.id", " AND ($granted) "));
    			}
    			$data_set = Exec_sql("SELECT req.id, req.t, CASE WHEN orig.id!=orig.t THEN orig.id END ref FROM $z req, $z def, $z orig WHERE req.up=$dic AND def.id=req.t AND orig.id=def.t"
   			                , "Get refs obj reqs");
    			unset($granted);
    			while($row = mysqli_fetch_array($data_set))
    			    foreach($GLOBALS["GRANTS"]["mask"] as $key => $masks)
    			        if($key == $row["id"])
    			            foreach($masks as $mask => $level){
    			                trace("  req mask $key - $mask");
    			                if($row["ref"]){
        			                $GLOBALS["REV_BT"][$key] = "REFERENCE";
        			                $GLOBALS["REF_typs"][$key] = $row["ref"];
    			                }
    			                else
        			                $GLOBALS["REV_BT"][$key] = "SHORT";
        						$GLOBALS["where"] = $GLOBALS["join"] = "";
        						Construct_WHERE($key, array("F" => $mask), $id, $key);
        						$joins[$req] = $GLOBALS["join"];
        						if(isset($granted))
        							$granted .= " OR ".substr($GLOBALS["where"], 4);
        						else
        							$granted = substr($GLOBALS["where"], 4);
    			                trace("   join_granted[$key] ".$GLOBALS["join"]);
    			                trace("   reqs_granted ".$GLOBALS["where"]);
            			    }
				if(isset($granted))
					$reqs_granted = "AND ($granted)";
        	}
			$sql = "SELECT vals.id, vals.val ref_val $reqs 
						FROM (SELECT vals.id, vals.val $sub_reqs FROM $z vals ".implode(" ", $joins).", $z pars
						WHERE pars.id=vals.up AND pars.up!=0 AND vals.t=$dic $reqs_granted $search_req $restrict LIMIT ".DDLIST_ITEMS.") vals
					    ORDER BY vals.val";
			$data_set = Exec_sql($sql, "Get ref reqs");
			while($row = mysqli_fetch_array($data_set)){
			    if(!isset($list[$row["id"]]))
    			    $list[$row["id"]] = $row["ref_val"];
				foreach($ref_reqs as $v)  # Append more identifying info to the dropdown list values
    			    $list[$row["id"]] .= isset($row[$v."val"]) ? " / ".$row[$v."val"] : " / --";
			    trace($row["id"]." = ".$list[$row["id"]]);
			}
			die(json_encode($list, JSON_UNESCAPED_UNICODE));
			break;
			
		case "rep_cols":
			$existing = $on_list = array();  # Existing columns with parent Objects, columns added to the list
			$req = Array();
			$data_set = Exec_sql("SELECT a.id, a.val, a.t, reqs.t reqs_t FROM $z a LEFT JOIN $z reqs ON reqs.up=a.id AND reqs.t!=reqs.up
									WHERE a.up=0 AND a.id!=a.t AND a.val!='' AND a.t!=0 ORDER BY a.val"
							, "Get all independent singles");
			while($row = mysqli_fetch_array($data_set))  # All but buttons and calculatables
				if(($GLOBALS["REV_BT"][$row["t"]] != "CALCULATABLE") && ($GLOBALS["REV_BT"][$row["t"]] != "BUTTON"))
					if($row["reqs_t"])	# Check if our Reqs are on list of independents and remove them
						$req[$row["reqs_t"]] = "";	# Remember the Req ID
			$data_set = Exec_sql("SELECT pars.id par_id, reqs.id req_id, pars.val par_name, reqs.val ref_name, NULL cols
							, req_typs.id req_typ, ref_reqs.id ref_typ
							, CASE WHEN req_typs.val='' THEN ref_reqs.val ELSE req_typs.val END req_name, arr.id arr
							, CASE WHEN req_typs.val='' THEN ref_reqs.t ELSE req_typs.t END base
						FROM $z pars
							LEFT JOIN $z reqs ON reqs.up=pars.id AND reqs.t!=reqs.up
							LEFT JOIN $z req_typs ON req_typs.id=reqs.t
							LEFT JOIN $z ref_reqs ON ref_reqs.id=req_typs.t AND ref_reqs.id!=ref_reqs.t
							LEFT JOIN $z arr ON ref_reqs.id IS NULL AND arr.up=req_typs.id AND arr.ord=1
						WHERE pars.up=0 AND pars.val!='' AND pars.t!=pars.id ORDER BY pars.val, reqs.ord"
						, "Get All Report Columns");
            $i = 0;
			while($row = mysqli_fetch_array($data_set)){
				$pid = $row["par_id"];
			    if(isset($req[$pid]))
			        continue;
				# Do not allow to create reports including the object forbidden in the role
			    if(!Grant_1level($pid))
			        continue;
				if(!isset($on_list[$pid])){  # Add a separate record for the Object's Value
					$on_list[$pid] = ""; # Mark it listed
						
					$GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["id"] = $pid;
					$GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["name"] = $row["par_name"];
					$GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["type"] = $pid;
					$GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["table"] = $pid;
					$GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["base"] = $GLOBALS["REV_BT"][$row["par_base"]];
					$i++;
				}
#print_r($blocks);die();
				if(strlen($row["arr"]) || !isset($row["req_id"])) # Skip Array reqs or objects without reqs
					continue;
				if(!Check_Grant($pid, $row["req_id"], "READ", FALSE))
					continue;
				$alias = $row["par_name"]." -> ".$row["req_name"];
				# Correct the column name in case there is an alias
				if(isset($row["ref_typ"]) && strlen($row["ref_name"])){
					$tmp = FetchAlias($row["ref_name"], $row["req_name"]);
					if($tmp != $row["req_name"])
						$alias = $row["par_name"]." -> $tmp (".$row["req_name"].")";
				}
    			if($row["base"]){
        		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["id"] = $row["req_id"];
        		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["name"] = $alias;
        		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["type"] = $row["req_typ"];
        		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["base"] = $GLOBALS["REV_BT"][$row["base"]];
        		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["table"] = $pid;
    				if(isset($row["ref_typ"]) && strlen($row["ref_name"]))
            		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["ref"] = $row["ref_typ"];
    			}
    		    $i++;
 			}
			# Add Calculated field, which is to be calculated by an expression, constructed from aliases
   		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["id"] = "0";
   		    $GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"][$i]["name"] = CUSTOM_REP_COL;
			api_dump(json_encode($GLOBALS["GLOBAL_VARS"]["api"]["rep_col_list"], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "rep_cols	.json");
			break;

		case "grants":
			$existing = $req = array();  # Existing grants
			$result = [];
			$data_set = Exec_sql("SELECT gr.id, gr.val, reqs.id req_id, reqs.t req_t, req_typ.val req_val, ref_reqs.val ref_val
									FROM $z gr LEFT JOIN ($z reqs CROSS JOIN $z req_typ) ON gr.id!=1 AND reqs.up=gr.id AND reqs.t!=reqs.up AND req_typ.id=reqs.t
										LEFT JOIN $z ref_reqs ON ref_reqs.id!=ref_reqs.t AND ref_reqs.id=req_typ.t
									WHERE gr.up=0 AND gr.t!=gr.id AND gr.val!='' AND !COALESCE(gr.t=0 OR req_typ.t=0, false)
									ORDER BY gr.val, reqs.ord"
					, "Get all Grants");
			while($row = mysqli_fetch_array($data_set)){
				$i = $row["id"];
				if(!isset($existing[$i]) && !isset($req[$i])){ # Add the parent Object to the list
					$existing[$i] = "";
					$result[$i] = [
						"id" => $i,
						"name" => htmlspecialchars($row["val"])
					];
				}
				if(($row["req_id"] != 0) && !isset($existing[$row["req_id"]])){	# Add the requisites
					$req[$row["req_t"]] = "";
					if(isset($existing[$row["req_t"]]))	# Drop the record on this Req
						unset($result[$row["req_t"]]);
					$result[$row["req_id"]] = [
						"id" => (int)$row["req_id"],
						"name" => htmlspecialchars($row["val"])." -> ".htmlspecialchars($row["req_val"].$row["ref_val"])
					];
				}
			}
			$tmp = [];
			foreach($result as $val)
				$tmp[] = $val;
			foreach(array(0, 1, 10) as $key) # Add "All objects" & "Type Editor" grants on the list
				$tmp[] = [
					"id" => $key,
					"name" => htmlspecialchars(Format_Val_View($GLOBALS["BT"]["GRANT"], "$key"))
				];
			api_dump(json_encode($tmp, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "grants.json");
			break;

		case "_connect":
			if($id == 0)
				my_die(t9n("[RU]Неверный id ($id) [EN]Invalid id ($id)"));
			Check_Grant($id, 0, "READ"); # #1036: чужой коннектор (с ключами в адресе) — только при доступе к записи
			$sql = "SELECT val FROM $z WHERE up=$id AND t=".CONNECT;
			if($row = mysqli_fetch_array(Exec_sql($sql, "Get the connector")))
			{
			    trace("Got connector: ".$row["val"]);
				$url = Connect_url($row["val"], $_GET);
			    trace("url: $url");
				if(!Report_url_allowed($url))
					my_die(t9n("[RU]Адрес коннектора должен быть http(s) на публичный хост [EN]Connector URL must be http(s) on a public host"));
				$ch = curl_init();
				curl_setopt($ch, CURLOPT_HEADER, 0);
				curl_setopt($ch, CURLOPT_HTTPHEADER, array("User-Agent: Integram"));
				curl_setopt($ch, CURLOPT_RETURNTRANSFER, 1);
				$val = Report_curl_exec($ch, $url);
				if(curl_errno($ch)){
					$val = curl_errno($ch).": $val";
					$file_failed = true;
				}
				curl_close($ch);
				die("$val");
			}
		    break;

		default:
    		$user = $GLOBALS["GLOBAL_VARS"]["user"];
    		$f_u = isset($_REQUEST["F_U"]) ? (int)$_REQUEST["F_U"] : "1"; # Filter for associated (linked) objects
    		if(isset($_GET["warning"]))
    			$GLOBALS["warning"] = Safe_msg_html($_GET["warning"]);	# python2node#1138
    
    		if($a == "report"){
    			unset($blocks); # We might get some stuff there already
    			$text = Get_file("report.html"); # Avoid UI header and styles
    			if(isset($_REQUEST["obj"]))
    				if($_REQUEST["obj"] != 0)
    					$obj = (int)$_REQUEST["obj"];  # Set the exact object for calculatables
    		}
    		elseif($a == "dir_admin") # Admin should be able to fix the files anyway,
    		{
    			Make_tree(Get_file("dir_admin.html"), ""); # thus, avoid UI header and styles
    			die(Parse_block(""));
    		}
    		else
    			$text = Get_file("main.html");
#    		wlog("$user@".$_SERVER["REMOTE_ADDR"], "log");

			if(isset($GLOBALS["GRANTS"]))
				$GLOBALS["GLOBAL_VARS"]["grants"] = base64_encode(json_encode($GLOBALS["GRANTS"], JSON_UNESCAPED_UNICODE));
			$GLOBALS["GLOBAL_VARS"]["menu_layout"] = Menu_layout_setting();
        	Make_tree($text, "&main");
        	$html = Parse_block("&main");

        	$time = substr(microtime(TRUE) - $time_start, 0, 6);
        	$stime = round($GLOBALS["sql_time"], 4);
        	$scount = $GLOBALS["sqls"];
        	$tzone = $GLOBALS["tzone"];
			updateBilling();
			if(isApi())
			    if(isset($_REQUEST["JSON_DATA"]))
    				Json_die("[".implode(",", $GLOBALS["GLOBAL_VARS"]["newapi"])."]");
			    elseif(isset($_REQUEST["JSON_OBJ"]))
    				api_dump(json_encode(isset($_REQUEST["NAMED"]) && ($a === "object")	# #5242: записи с ключами-именами полей
    						? Named_rows($id, $GLOBALS["GLOBAL_VARS"]["newapi"], $GLOBALS["GLOBAL_VARS"]["api"])
    						: $GLOBALS["GLOBAL_VARS"]["newapi"], JSON_UNESCAPED_UNICODE), "object_$id.json");
				else
    				Json_die(json_encode($GLOBALS["GLOBAL_VARS"]["api"], JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE));
        	if(($z == $GLOBALS["GLOBAL_VARS"]["user"]) || ($GLOBALS["GLOBAL_VARS"]["user"] == "admin"))
        		echo str_replace("<!--Elapsed-->"
        		                , "<font  size=\"-1\"><a href=\"/$z/dir_admin\">[$user]</a> $scount / $stime / $time ($tzone)</font>", $html);
        	else
        		echo str_replace("<!--Elapsed-->", "<font size=\"-1\">[$user] $scount / $stime / $time ($tzone)</font>", $html);
        	myexit();
	}
}
elseif(isApi())
    my_die(t9n("[RU]Ошибка проверки токена {$z}[EN]Not logged into $z"));
else
	login($z);
#print_r($GLOBALS); die();

if(isset($_REQUEST["message"]))
	die("<h3>".Safe_msg_html($_REQUEST["message"])."</h3>");	# python2node#1138
if($next_act == "nul")
	Json_die(json_encode(array("id" => (string)$id, "obj" => (string)$obj, "a" => (string)$a, "args" => (string)$arg)
		, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
elseif($next_act == "")
    $next_act = $a;
else
    $next_act = str_replace("[id]", isset($obj)?$obj:"", $next_act);
if(substr($a, 0, 3) == "_d_")
    $arg .= "ext";
if(isApi())
	api_dump(json_encode(array("id"=>$id, "obj"=>$obj, "next_act"=>"$next_act", "args"=>$arg
	                            , "warnings"=>(isset($GLOBALS["warning"])?$GLOBALS["warning"]:"")), JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE));
header("Location: /$z/$next_act/$id".(strlen($arg) ? "/?$arg" : "").(isset($obj)?"#$obj":""));
?>
