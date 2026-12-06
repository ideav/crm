<?php
# Очередь API (#5850, docs/api-queue-tz.md §4, docs/kb/queue.md).
# POST /<db>/_queue — поставить задание (mail / http / telegram), ответ 202 сразу.
# Задания лежат служебной таблицей «Очередь» в базе; разбирает их queue-worker.php из крона,
# вызывая подписанный POST /<db>/_queue/run, — отправка идёт внутри ядра базы.
if(!defined("QUEUE_TABLE_NAME")){
    define("QUEUE_TABLE_NAME", "Очередь");
    define("QUEUE_TG_TABLE_NAME", "Telegram для отправки");
    define("QUEUE_TG_RECORD_NAME", "Бот");
    define("QUEUE_TG_REQ_TOKEN", "Токен бота");
    define("QUEUE_TG_REQ_CHAT", "Чат по умолчанию");
    define("QUEUE_ST_WAIT", "Ожидает");
    define("QUEUE_ST_SENDING", "Отправляется");
    define("QUEUE_ST_DONE", "Отправлено");
    define("QUEUE_ST_FAILED", "Ошибка");
    define("QUEUE_ST_CANCELLED", "Отменено");
    define("QUEUE_MAX_JOBS", 1000);		# заданий в одном вызове
    define("QUEUE_MAX_ATTEMPTS", 6);	# первая попытка + 5 повторов
    define("QUEUE_CLAIM_SEC", 300);		# захват задания: истёкший подбирается снова
    define("QUEUE_RUN_BUDGET", 25);		# секунд на один вызов _queue/run
    define("QUEUE_SIGN_WINDOW", 300);	# допустимый сдвиг часов подписи, с
    define("QUEUE_KEEP_DONE_DAYS", 7);
    define("QUEUE_KEEP_FAILED_DAYS", 30);
    define("QUEUE_TG_API", getenv("INTEGRAM_TGAPI_URL") ? rtrim(getenv("INTEGRAM_TGAPI_URL"), "/") : "https://api.telegram.org");
}
# Реквизиты таблицы «Очередь»: имя => тип. Порядок — порядок колонок.
function Queue_fields(){
    return array("Статус" => "SHORT", "Автор" => "NUMBER", "Задание" => "MEMO", "Обратный вызов" => "MEMO",
        "Ключ" => "SHORT", "Попытки" => "NUMBER", "Следующая попытка" => "DATETIME",
        "Захвачено до" => "DATETIME", "Результат" => "MEMO", "Создано" => "DATETIME", "Завершено" => "DATETIME");
}
# Пауза перед попыткой номер $attempts+1, с; NULL — попытки кончились (§4.5: повторы через 1, 5, 15, 60, 240 мин).
function Queue_backoff($attempts){
    $steps = array(60, 300, 900, 3600, 14400);
    if($attempts >= QUEUE_MAX_ATTEMPTS)
        return NULL;
    return $steps[max(0, $attempts - 1)];
}
# SMTP: 4xx и обрыв без кода (0) — повтор; 5xx — окончательная ошибка.
function Queue_classify_smtp($code){
    $code = (int)$code;
    return ($code >= 500 && $code < 600) ? "fail" : "retry";
}
# HTTP: 2xx — ok; 429, 5xx и сетевая ошибка (0) — повтор; прочее (3xx/4xx) — ошибка.
function Queue_classify_http($code){
    $code = (int)$code;
    if($code >= 200 && $code < 300)
        return "ok";
    if($code === 0 || $code === 429 || $code >= 500)
        return "retry";
    return "fail";
}
# Подстановки обратного вызова: {status} {result} {job} {finished}.
function Queue_subst($v, $vars){
    if(is_array($v)){
        foreach($v as $k => $x)
            $v[$k] = Queue_subst($x, $vars);
        return $v;
    }
    return strtr((string)$v, array("{status}" => $vars["status"], "{result}" => $vars["result"],
        "{job}" => $vars["job"], "{finished}" => $vars["finished"]));
}
# --- подпись внутреннего вызова воркера ------------------------------------------
# Секрет подписи: INTEGRAM_QUEUE_SECRET или файл logs/_queue/.secret (каталог logs закрыт от веба,
# файл создаёт ядро при первой постановке; воркер под тем же пользователем читает его же).
function Queue_secret(){
    $s = getenv("INTEGRAM_QUEUE_SECRET");
    if($s !== FALSE && $s !== "")
        return $s;
    $f = Queue_marker_dir().".secret";
    $s = is_file($f) ? trim((string)@file_get_contents($f)) : "";
    return strlen($s) >= 32 ? $s : "";
}
function Queue_secret_ensure(){
    $f = Queue_marker_dir().".secret";
    if(is_file($f))
        return;
    $tmp = $f.".".getmypid();
    if(@file_put_contents($tmp, bin2hex(random_bytes(32))) !== FALSE){
        @chmod($tmp, 0600);
        @link($tmp, $f);	# первый создавший побеждает, готовый файл не перезаписывается
        @unlink($tmp);
    }
}
function Queue_sign($db, $ts, $secret){
    return hash_hmac("sha256", "queue-run:".$db.":".(int)$ts, (string)$secret);
}
# Подпись верна, секрет задан и метка времени не старше окна.
function Queue_sign_ok($db, $ts, $sig, $secret, $now){
    if((string)$secret === "" || !ctype_digit((string)$ts) || abs($now - (int)$ts) > QUEUE_SIGN_WINDOW)
        return FALSE;
    return hash_equals(Queue_sign($db, $ts, $secret), (string)$sig);
}
# --- проверка задания ------------------------------------------------------------
# Возвращает array("job" => нормализованное задание) или array("error" => текст).
function Queue_validate($j){
    if(!is_array($j))
        return array("error" => "job must be an object");
    $ch = isset($j["channel"]) ? (string)$j["channel"] : "";
    $out = array("channel" => $ch);
    if($ch === "mail"){
        $to = isset($j["to"]) ? trim((string)$j["to"]) : "";
        if($to === "")
            return array("error" => "mail: to is required");
        $out["to"] = $to;
        $out["subject"] = isset($j["subject"]) ? (string)$j["subject"] : "";
        $out["body"] = isset($j["body"]) ? (string)$j["body"] : "";
        if($out["subject"] === "" && $out["body"] === "")
            return array("error" => "mail: subject or body is required");
        foreach(array("rec", "req") as $k)
            if(isset($j[$k]) && (int)$j[$k] > 0)
                $out[$k] = (int)$j[$k];
    }
    elseif($ch === "telegram"){
        $out["text"] = isset($j["text"]) ? (string)$j["text"] : (isset($j["body"]) ? (string)$j["body"] : "");
        if($out["text"] === "")
            return array("error" => "telegram: text is required");
        if(mb_strlen($out["text"]) > 4096)
            return array("error" => "telegram: text is longer than 4096");
        if(isset($j["chat"]) && (string)$j["chat"] !== ""){
            if(!preg_match('/^(-?\d{1,20}|@[A-Za-z0-9_]{5,64})$/', (string)$j["chat"]))
                return array("error" => "telegram: wrong chat");
            $out["chat"] = (string)$j["chat"];
        }
    }
    elseif($ch === "http"){
        $url = isset($j["url"]) ? trim((string)$j["url"]) : "";
        if(!preg_match('~^https?://[^\s/]+~i', $url))
            return array("error" => "http: url must be http(s)");
        $m = strtoupper(isset($j["method"]) ? (string)$j["method"] : "POST");
        if(!in_array($m, array("GET", "POST", "PUT", "PATCH", "DELETE"), TRUE))
            return array("error" => "http: wrong method");
        $out["url"] = $url;
        $out["method"] = $m;
        $out["headers"] = array();
        if(isset($j["headers"])){
            if(!is_array($j["headers"]))
                return array("error" => "http: headers must be an object");
            foreach($j["headers"] as $hk => $hv){
                if(!preg_match('/^[A-Za-z0-9-]{1,64}$/', (string)$hk) || preg_match('/[\r\n]/', (string)$hv))
                    return array("error" => "http: wrong header");
                $out["headers"][(string)$hk] = (string)$hv;
            }
        }
        $out["body"] = isset($j["body"]) ? (is_array($j["body"]) ? json_encode($j["body"], JSON_UNESCAPED_UNICODE) : (string)$j["body"]) : "";
    }
    else
        return array("error" => "unknown channel, expected mail, telegram or http");
    $key = isset($j["key"]) ? (string)$j["key"] : "";
    if(mb_strlen($key) > 127)
        return array("error" => "key is longer than 127");
    $nb = 0;
    if(isset($j["not_before"]) && (string)$j["not_before"] !== ""){
        $nb = ctype_digit((string)$j["not_before"]) ? (int)$j["not_before"] : strtotime((string)$j["not_before"]);
        if(!$nb)
            return array("error" => "wrong not_before");
    }
    $cb = NULL;
    if(isset($j["callback"]) && $j["callback"] !== NULL){
        $c = $j["callback"];
        if(!is_array($c) || !isset($c["obj"]) || (int)$c["obj"] <= 0 || !isset($c["fields"]) || !is_array($c["fields"]) || !count($c["fields"]))
            return array("error" => "callback must be {obj, fields}");
        $cb = array("obj" => (int)$c["obj"], "fields" => $c["fields"]);
    }
    return array("job" => $out, "key" => $key, "not_before" => max($nb, 0), "callback" => $cb);
}
# --- ядро очереди над портом хранилища ------------------------------------------
# Порт — массив замыканий (как в button_triggers.php): боевой — Queue_sql_port(), в тестах — память.
#   now() | find_key($key) → id|NULL | add($channel, $fields) → id | due($now, $limit) → [row]
#   get($id) → row|NULL | cas($id, $field, $old, $new) → bool | set($id, $field, $val)
#   send($channel, $job, $uid) → ["res" => ok|retry|fail, "text" => …] | callback($uid, $cb, $vars) → текст
#   log($rec)
# row = ["id" => …, "channel" => …, "f" => [имя реквизита => значение]]
function Queue_put($port, $v, $uid){
    $now = $port["now"]();
    if($v["key"] !== "" && ($old = $port["find_key"]($v["key"])))
        return array("job" => (int)$old, "status" => "exists");
    $id = $port["add"]($v["job"]["channel"], array(
        "Статус" => QUEUE_ST_WAIT, "Автор" => (string)(int)$uid,
        "Задание" => json_encode($v["job"], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
        "Обратный вызов" => $v["callback"] ? json_encode($v["callback"], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : "",
        "Ключ" => $v["key"], "Попытки" => "0", "Следующая попытка" => (string)max($now, $v["not_before"]),
        "Захвачено до" => "0", "Результат" => "", "Создано" => (string)$now, "Завершено" => ""));
    return array("job" => (int)$id, "status" => "queued");
}
# Захват: сравнение-с-обменом по «Захвачено до». Выигрывает один воркер; запись,
# захваченная упавшим воркером, подбирается после истечения захвата.
function Queue_claim($port, $row, $now){
    $st = $row["f"]["Статус"];
    $until = (string)$row["f"]["Захвачено до"];
    if($st === QUEUE_ST_WAIT){
        if((int)$row["f"]["Следующая попытка"] > $now)
            return FALSE;
    }
    elseif($st !== QUEUE_ST_SENDING || (int)$until > $now)
        return FALSE;
    if(!$port["cas"]($row["id"], "Захвачено до", $until, (string)($now + QUEUE_CLAIM_SEC)))
        return FALSE;
    $fresh = $port["get"]($row["id"]);	# между выборкой и захватом задание могли завершить или отменить
    if(!$fresh || !in_array($fresh["f"]["Статус"], array(QUEUE_ST_WAIT, QUEUE_ST_SENDING), TRUE))
        return FALSE;
    if($fresh["f"]["Статус"] === QUEUE_ST_WAIT && !$port["cas"]($row["id"], "Статус", QUEUE_ST_WAIT, QUEUE_ST_SENDING))
        return FALSE;	# отменили в тот же миг
    $fresh["f"]["Статус"] = QUEUE_ST_SENDING;
    return $fresh;
}
# Одна попытка отправки захваченного задания. send() отвечает ok / retry / fail, а лимит
# ящика — defer (через after секунд, попытка не считается).
function Queue_handle($port, $row, $now){
    $id = $row["id"];
    $job = json_decode((string)$row["f"]["Задание"], TRUE);
    $r = is_array($job) ? $port["send"]($row["channel"], $job, (int)$row["f"]["Автор"]) : array("res" => "fail", "text" => "broken job");
    $text = isset($r["text"]) ? mb_substr((string)$r["text"], 0, 2000) : "";
    if($r["res"] === "defer"){
        $port["set"]($id, "Следующая попытка", (string)($now + max(30, (int)$r["after"])));
        $port["set"]($id, "Результат", $text);
        $port["set"]($id, "Статус", QUEUE_ST_WAIT);
        return "defer";
    }
    $attempts = (int)$row["f"]["Попытки"] + 1;
    $port["set"]($id, "Попытки", (string)$attempts);
    if($r["res"] === "retry" && ($pause = Queue_backoff($attempts)) !== NULL){
        $port["set"]($id, "Следующая попытка", (string)($now + $pause));
        $port["set"]($id, "Результат", $text);
        $port["set"]($id, "Статус", QUEUE_ST_WAIT);
        $port["log"](array("job" => $id, "ch" => $row["channel"], "res" => "retry", "try" => $attempts, "text" => $text));
        return "retry";
    }
    $final = $r["res"] === "ok" ? QUEUE_ST_DONE : QUEUE_ST_FAILED;
    $port["set"]($id, "Результат", $text);
    $port["set"]($id, "Завершено", (string)$now);
    $port["set"]($id, "Статус", $final);
    $cb = json_decode((string)$row["f"]["Обратный вызов"], TRUE);
    $cbText = "";
    if(is_array($cb)){
        $cbText = (string)$port["callback"]((int)$row["f"]["Автор"], $cb, array("status" => $final === QUEUE_ST_DONE ? "done" : "failed",
            "result" => $text, "job" => (string)$id, "finished" => date("Y-m-d H:i:s", $now)));
        if($cbText !== "")
            $port["set"]($id, "Результат", mb_substr($text."\ncallback: ".$cbText, 0, 2000));
    }
    $port["log"](array("job" => $id, "ch" => $row["channel"], "res" => $r["res"], "try" => $attempts, "text" => $text, "cb" => $cbText));
    return $r["res"];
}
# Разобрать созревшие задания до $deadline. Возвращает счётчики по исходам.
function Queue_process($port, $deadline, $limit = 20){
    $n = array("ok" => 0, "retry" => 0, "fail" => 0, "defer" => 0, "skipped" => 0);
    foreach($port["due"]($port["now"](), $limit) as $row){
        $now = $port["now"]();
        if($now >= $deadline)
            break;
        $claimed = Queue_claim($port, $row, $now);
        if(!$claimed){
            $n["skipped"]++;
            continue;
        }
        $n[Queue_handle($port, $claimed, $now)]++;
    }
    return $n;
}
# Отмена: только из «Ожидает»; захваченное задание уже отправляется.
function Queue_cancel($port, $id){
    if(!$port["cas"]((int)$id, "Статус", QUEUE_ST_WAIT, QUEUE_ST_CANCELLED))
        return FALSE;
    $port["set"]((int)$id, "Завершено", (string)$port["now"]());
    return TRUE;
}
# --- таблица «Очередь» в базе ----------------------------------------------------
function Queue_table_id(){
    if(!isset($GLOBALS["QUEUE_TABLE_ID"])){
        $t = Sj_find_table(QUEUE_TABLE_NAME);
        $GLOBALS["QUEUE_TABLE_ID"] = $t ? (int)$t["id"] : 0;
    }
    return $GLOBALS["QUEUE_TABLE_ID"];
}
function Queue_reqs(){
    if(!isset($GLOBALS["QUEUE_REQS"])){
        $GLOBALS["QUEUE_REQS"] = array();
        foreach(Sj_type_reqs(Queue_table_id()) as $r)
            $GLOBALS["QUEUE_REQS"][$r["name"]] = (int)$r["id"];
    }
    return $GLOBALS["QUEUE_REQS"];
}
function Queue_spec(){
    $fields = array();
    foreach(Queue_fields() as $name => $type)
        $fields[] = array("name" => $name, "type" => $type);
    return array("tables" => array(array("name" => QUEUE_TABLE_NAME, "fields" => $fields)),
        "roles" => array(array("name" => "Администратор", "grants" => array(array("table" => QUEUE_TABLE_NAME, "level" => "WRITE")))));
}
function Queue_tg_spec(){
    return array("tables" => array(array("name" => QUEUE_TG_TABLE_NAME, "fields" => array(
            array("name" => QUEUE_TG_REQ_TOKEN, "type" => "PWD"), array("name" => QUEUE_TG_REQ_CHAT)))),
        "roles" => array(array("name" => "Администратор", "grants" => array(array("table" => QUEUE_TG_TABLE_NAME, "level" => "WRITE")))));
}
# Таблица создаётся при первой постановке, как «Почта для отправки» (include/mail.php).
function Queue_ensure_schema(){
    if(Queue_table_id() && count(Queue_reqs()) >= count(Queue_fields()))
        return;
    Schema_apply(Queue_spec());
    unset($GLOBALS["QUEUE_TABLE_ID"], $GLOBALS["QUEUE_REQS"]);
}
function Queue_tg_table_id(){
    if(!isset($GLOBALS["QUEUE_TG_TABLE_ID"])){
        $t = Sj_find_table(QUEUE_TG_TABLE_NAME);
        $GLOBALS["QUEUE_TG_TABLE_ID"] = $t ? (int)$t["id"] : 0;
    }
    return $GLOBALS["QUEUE_TG_TABLE_ID"];
}
# --- боевой порт: SQL по таблице базы + каналы + обратный вызов ------------------
function Queue_row($id){
    global $z;
    $tid = Queue_table_id();
    $j = mysqli_fetch_array(Exec_sql("SELECT id, val FROM $z WHERE id=".(int)$id." AND t=$tid", "Queue: job"));
    if(!$j)
        return NULL;
    $names = array_flip(Queue_reqs());
    $f = array_fill_keys(array_keys(Queue_fields()), "");
    $res = Exec_sql("SELECT t, val FROM $z WHERE up=".(int)$id, "Queue: job values");
    while($v = mysqli_fetch_array($res))
        if(isset($names[(int)$v[0]]))
            $f[$names[(int)$v[0]]] = (string)$v[1];
    return array("id" => (int)$j[0], "channel" => (string)$j[1], "f" => $f);
}
function Queue_sql_set($id, $field, $val){
    global $z;
    $r = Queue_reqs();
    $t = (int)$r[$field];
    $row = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE up=".(int)$id." AND t=$t LIMIT 1", "Queue: find value"));
    if($row)
        Exec_sql("UPDATE $z SET val='".Sql_escape($val)."' WHERE id=".(int)$row[0], "Queue: set $field");
    elseif((string)$val !== "")
        Insert((int)$id, 1, $t, (string)$val, "Queue: set $field");
}
# Сравнение-с-обменом: значение меняется, только если в базе всё ещё $old.
function Queue_sql_cas($id, $field, $old, $new){
    global $z;
    $r = Queue_reqs();
    Exec_sql("UPDATE $z SET val='".Sql_escape($new)."' WHERE up=".(int)$id." AND t=".(int)$r[$field]
        ." AND val='".Sql_escape($old)."'", "Queue: claim $field");
    return (int)$GLOBALS["affected_rows"] === 1;	# число строк UPDATE, снятое Exec_sql до журнала
}
function Queue_sql_add($channel, $fields){
    global $z;
    $id = Insert(1, 1, Queue_table_id(), $channel, "Queue: new job");
    $r = Queue_reqs();
    $values = array();
    foreach($fields as $name => $val)
        if((string)$val !== "")
            $values[] = "($id,1,".(int)$r[$name].",'".Sql_escape($val)."')";
    Exec_sql("INSERT INTO $z (up, ord, t, val) VALUES ".implode(",", $values), "Queue: job values");
    return $id;
}
function Queue_sql_find_key($key){
    global $z;
    $r = Queue_reqs();
    $row = mysqli_fetch_array(Exec_sql("SELECT k.up FROM $z k JOIN $z j ON j.id=k.up AND j.t=".Queue_table_id()
        ." WHERE k.t=".(int)$r["Ключ"]." AND k.val='".Sql_escape($key)."' LIMIT 1", "Queue: find key"));
    return $row ? (int)$row[0] : NULL;
}
# Созревшие: «Ожидает» со сроком попытки или «Отправляется» с истёкшим захватом.
function Queue_sql_due($now, $limit){
    global $z;
    $r = Queue_reqs();
    $now = (int)$now;
    $res = Exec_sql("SELECT j.id FROM $z j JOIN $z s ON s.up=j.id AND s.t=".(int)$r["Статус"]
        ." JOIN $z n ON n.up=j.id AND n.t=".(int)$r["Следующая попытка"]
        ." JOIN $z c ON c.up=j.id AND c.t=".(int)$r["Захвачено до"]
        ." WHERE j.up=1 AND j.t=".Queue_table_id()
        ." AND ((s.val='".QUEUE_ST_WAIT."' AND CAST(n.val AS UNSIGNED)<=$now) OR (s.val='".QUEUE_ST_SENDING."' AND CAST(c.val AS UNSIGNED)<$now))"
        ." ORDER BY j.id LIMIT ".(int)$limit, "Queue: due jobs");
    $out = array();
    while($row = mysqli_fetch_array($res))
        if($full = Queue_row($row[0]))
            $out[] = $full;
    return $out;
}
# Есть ли незавершённые задания (метка базы для воркера снимается, когда их нет).
function Queue_sql_open_count(){
    global $z;
    $r = Queue_reqs();
    $row = mysqli_fetch_array(Exec_sql("SELECT COUNT(*) FROM $z j JOIN $z s ON s.up=j.id AND s.t=".(int)$r["Статус"]
        ." WHERE j.up=1 AND j.t=".Queue_table_id()." AND s.val IN ('".QUEUE_ST_WAIT."','".QUEUE_ST_SENDING."')", "Queue: open jobs"));
    return $row ? (int)$row[0] : 0;
}
# Ближайший момент, когда в базе что-то созреет (0 — незавершённых нет): воркер до него базу не будит.
function Queue_sql_next(){
    global $z;
    $r = Queue_reqs();
    $row = mysqli_fetch_array(Exec_sql("SELECT MIN(CASE WHEN s.val='".QUEUE_ST_WAIT."' THEN CAST(n.val AS UNSIGNED) ELSE CAST(c.val AS UNSIGNED) END)"
        ." FROM $z j JOIN $z s ON s.up=j.id AND s.t=".(int)$r["Статус"]
        ." JOIN $z n ON n.up=j.id AND n.t=".(int)$r["Следующая попытка"]
        ." JOIN $z c ON c.up=j.id AND c.t=".(int)$r["Захвачено до"]
        ." WHERE j.up=1 AND j.t=".Queue_table_id()." AND s.val IN ('".QUEUE_ST_WAIT."','".QUEUE_ST_SENDING."')", "Queue: next due"));
    return $row ? (int)$row[0] : 0;
}
function Queue_marker_dir(){
    return LOGS_DIR."_queue/";
}
function Queue_mark($db){
    if(!is_dir(Queue_marker_dir()))
        @mkdir(Queue_marker_dir(), 0770, TRUE);
    Queue_secret_ensure();
    @touch(Queue_marker_dir().$db);
}
function Queue_log($rec){
    logWrite("queue", array_merge(logHead(), $rec));
}
# --- каналы -----------------------------------------------------------------------
# Каждый канал: Queue_send_<канал>($job) → ["res" => ok|retry|fail|defer, "text" => …, "after" => с].
function Queue_send_mail($job){
    $cfg = Mail_read_settings();	# отказ настроек — исключение (BATCH_OP), см. Queue_send
    $tos = Mail_parse_recipients($job["to"]);
    $attach = (isset($job["rec"]) && isset($job["req"])) ? Mail_attach_record($job["rec"], $job["req"]) : NULL;
    $lock = Mail_lock();
    try{
        $left = Mail_left_this_hour($cfg["limit"]);
        if($left < 1)
            return array("res" => "defer", "after" => 300, "text" => "hourly limit ".$cfg["limit"]." reached");
        $res = Mail_smtp_send($cfg, $tos, $job["subject"], $job["body"], $attach);
        $j = array("act" => "mail", "to" => $tos, "from" => $cfg["addr"], "subject" => mb_substr((string)$job["subject"], 0, 300),
            "ok" => !empty($res["ok"]), "queue" => 1);
        if(!empty($res["ok"]))
            $j["message_id"] = $res["message_id"];
        else
            $j["error"] = (string)$res["error"];
        Mail_log($j);
    }
    finally{
        Mail_unlock($lock);
    }
    if(!empty($res["ok"]))
        return array("res" => "ok", "text" => "message_id ".$res["message_id"]);
    $smtp = isset($res["smtp"]) ? (int)$res["smtp"] : 0;
    return array("res" => Queue_classify_smtp($smtp), "text" => ($smtp ? "SMTP $smtp: " : "").strip_tags(html_entity_decode((string)$res["error"])));
}
# Настройки бота: первая запись «Telegram для отправки», токен — шифротекст сервера.
function Queue_tg_settings(){
    global $z;
    $tid = Queue_tg_table_id();
    if(!$tid)
        throw new Exception("Telegram is not configured: no table ".QUEUE_TG_TABLE_NAME);
    $row = mysqli_fetch_array(Exec_sql("SELECT id FROM $z WHERE up=1 AND t=$tid ORDER BY id LIMIT 1", "Queue: telegram settings"));
    if(!$row)
        throw new Exception("Telegram is not configured: no record in ".QUEUE_TG_TABLE_NAME);
    $names = array();
    foreach(Sj_type_reqs($tid) as $r)
        $names[(int)$r["id"]] = $r["name"];
    $cfg = array("token" => "", "chat" => "");
    $res = Exec_sql("SELECT t, val FROM $z WHERE up=".(int)$row[0], "Queue: telegram values");
    while($v = mysqli_fetch_array($res)){
        $n = isset($names[(int)$v[0]]) ? $names[(int)$v[0]] : "";
        if($n === QUEUE_TG_REQ_TOKEN)
            $cfg["token"] = (string)Mail_secret_decrypt($v[1]);
        elseif($n === QUEUE_TG_REQ_CHAT)
            $cfg["chat"] = trim((string)$v[1]);
    }
    if(!preg_match('/^\d+:[A-Za-z0-9_-]{20,}$/', $cfg["token"]))
        throw new Exception("Telegram bot token is not set or cannot be read - re-enter it");
    return $cfg;
}
# Ответ HTTP-вызова → исход очереди. $code — HTTP-код (0 — сети нет), $body — тело ответа.
function Queue_http_result($code, $body, $err){
    $res = Queue_classify_http($code);
    $text = $code ? "HTTP $code".($res === "ok" ? "" : ": ".mb_substr((string)$body, 0, 500)) : "network: ".$err;
    return array("res" => $res, "text" => $text);
}
function Queue_curl($method, $url, $headers, $body){
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, TRUE);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 10);
    curl_setopt($ch, CURLOPT_TIMEOUT, 20);
    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
    $h = array();
    foreach($headers as $k => $v)
        $h[] = $k.": ".$v;
    curl_setopt($ch, CURLOPT_HTTPHEADER, $h);
    if($method !== "GET" && $body !== "")
        curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
    return $ch;
}
function Queue_send_telegram($job){
    $cfg = Queue_tg_settings();
    $chat = isset($job["chat"]) ? $job["chat"] : $cfg["chat"];
    if($chat === "")
        return array("res" => "fail", "text" => "telegram: no chat and no default chat");
    $ch = Queue_curl("POST", "", array("Content-Type" => "application/json"),
        json_encode(array("chat_id" => $chat, "text" => $job["text"]), JSON_UNESCAPED_UNICODE));
    curl_setopt($ch, CURLOPT_URL, QUEUE_TG_API."/bot".$cfg["token"]."/sendMessage");
    $body = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err = curl_error($ch);
    curl_close($ch);
    $r = Queue_http_result($body === FALSE ? 0 : $code, $body, $err);
    $j = json_decode((string)$body, TRUE);
    if($r["res"] === "ok")
        $r["text"] = "message_id ".(isset($j["result"]["message_id"]) ? $j["result"]["message_id"] : "?");
    elseif(isset($j["description"]))
        $r["text"] = "Telegram $code: ".$j["description"];
    return $r;
}
function Queue_send_http($job){
    if(!Report_url_allowed($job["url"]))
        return array("res" => "fail", "text" => "http: address is not allowed (local or private network)");
    $ch = Queue_curl($job["method"], $job["url"], $job["headers"], $job["body"]);
    $body = Report_curl_exec($ch, $job["url"]);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err = curl_error($ch);
    curl_close($ch);
    if($body === "Redirect is not allowed")
        return array("res" => "fail", "text" => "http: redirect is not allowed");
    return Queue_http_result($body === FALSE ? 0 : $code, $body, $err);
}
# --- от имени автора --------------------------------------------------------------
# Отправка и обратный вызов идут с правами автора задания (как действия кнопок,
# BtLoadUser/BtAsUser): вложение из записи и запись результата проверяют его гранты.
function Queue_as_author($uid, $fn){
    global $z;
    $user = ((int)$uid === 0)
        ? array("user" => "admin", "user_id" => 0, "role" => "admin", "role_id" => ADMINROLE,
            "token" => Admin_token($z), "xsrf" => Admin_xsrf($z), "grants" => FALSE)
        : BtLoadUser((int)$uid);
    $was = isset($GLOBALS["BATCH_OP"]) ? $GLOBALS["BATCH_OP"] : NULL;
    $GLOBALS["BATCH_OP"] = TRUE;	# отказ ядра (my_die) — исключение, а не конец запроса
    try{
        return BtAsUser($user, $fn);
    }
    finally{
        if($was === NULL)
            unset($GLOBALS["BATCH_OP"]);
        else
            $GLOBALS["BATCH_OP"] = $was;
    }
}
function Queue_send($channel, $job, $uid){
    $fn = "Queue_send_".$channel;
    if(!in_array($channel, array("mail", "telegram", "http"), TRUE) || !function_exists($fn))
        return array("res" => "fail", "text" => "unknown channel ".$channel);
    try{
        return Queue_as_author($uid, function() use ($fn, $job){ return $fn($job); });
    }
    catch(Throwable $e){	# настройки канала, права, пользователь — повтор даёт время поправить
        return array("res" => "retry", "text" => strip_tags(html_entity_decode($e->getMessage())));
    }
}
# Обратный вызов: запись полей записи-цели от имени автора; "" — записано, иначе текст ошибки.
function Queue_callback($uid, $cb, $vars){
    global $z;
    try{
        return Queue_as_author($uid, function() use ($cb, $vars, $z){
            $row = mysqli_fetch_array(Exec_sql("SELECT t FROM $z WHERE id=".(int)$cb["obj"], "Queue: callback record"));
            if(!$row)
                return "record ".(int)$cb["obj"]." not found";
            $ids = array();
            foreach(Sj_type_reqs((int)$row[0]) as $r)
                $ids[mb_strtolower($r["name"])] = (int)$r["id"];
            $fields = array();
            foreach($cb["fields"] as $k => $tpl){
                $id = ctype_digit((string)$k) ? (int)$k : (isset($ids[mb_strtolower((string)$k)]) ? $ids[mb_strtolower((string)$k)] : 0);
                if(!$id)
                    return "no field «".$k."» in record ".(int)$cb["obj"];
                $fields["t".$id] = Queue_subst($tpl, $vars);
            }
            ApplyOp("set", (int)$cb["obj"], $fields);
            return "";
        });
    }
    catch(Throwable $e){
        return strip_tags(html_entity_decode($e->getMessage()));
    }
}
function Queue_sql_port(){
    return array(
        "now" => function(){ return time(); },
        "find_key" => "Queue_sql_find_key", "add" => "Queue_sql_add", "due" => "Queue_sql_due",
        "get" => "Queue_row", "cas" => "Queue_sql_cas", "set" => "Queue_sql_set",
        "send" => "Queue_send", "callback" => "Queue_callback", "log" => "Queue_log");
}
# Чистка (§4.5): «Отправлено» старше 7 дней, «Ошибка» и «Отменено» старше 30; итог — в журнале.
function Queue_cleanup($now, $limit = 200){
    global $z;
    $r = Queue_reqs();
    $res = Exec_sql("SELECT j.id FROM $z j JOIN $z s ON s.up=j.id AND s.t=".(int)$r["Статус"]
        ." JOIN $z f ON f.up=j.id AND f.t=".(int)$r["Завершено"]
        ." WHERE j.up=1 AND j.t=".Queue_table_id()
        ." AND ((s.val='".QUEUE_ST_DONE."' AND CAST(f.val AS UNSIGNED)<".((int)$now - QUEUE_KEEP_DONE_DAYS * 86400).")"
        ." OR (s.val IN ('".QUEUE_ST_FAILED."','".QUEUE_ST_CANCELLED."') AND CAST(f.val AS UNSIGNED)<".((int)$now - QUEUE_KEEP_FAILED_DAYS * 86400)."))"
        ." LIMIT ".(int)$limit, "Queue: old jobs");
    $ids = array();
    while($row = mysqli_fetch_array($res))
        $ids[] = (int)$row[0];
    if(!count($ids))
        return 0;
    $in = implode(",", $ids);
    Exec_sql("DELETE FROM $z WHERE up IN ($in)", "Queue: drop old job values");
    Exec_sql("DELETE FROM $z WHERE id IN ($in)", "Queue: drop old jobs");
    Queue_log(array("cleanup" => count($ids)));
    return count($ids);
}
# Тело запроса: JSON целиком, либо форма с полем jobs/job (JSON), либо плоские поля формы.
function Queue_input(){
    $ct = isset($_SERVER["CONTENT_TYPE"]) ? strtolower($_SERVER["CONTENT_TYPE"]) : "";
    if(strpos($ct, "application/json") !== FALSE){
        $in = json_decode((string)file_get_contents("php://input"), TRUE);
        return is_array($in) ? $in : NULL;
    }
    foreach(array("jobs", "job") as $k)
        if(isset($_POST[$k]) && is_string($_POST[$k])){
            $v = json_decode($_POST[$k], TRUE);
            return is_array($v) ? ($k === "jobs" ? array("jobs" => $v) : $v) : NULL;
        }
    $in = $_POST;
    unset($in["_xsrf"]);
    foreach(array("callback", "headers") as $k)
        if(isset($in[$k]) && is_string($in[$k]))
            $in[$k] = json_decode($in[$k], TRUE);
    return $in;
}
# --- эндпоинты ----------------------------------------------------------------------
function Queue_json($data, $code = ""){
    if($code !== "" && !headers_sent())
        header("HTTP/1.0 $code");
    api_dump(json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "queue.json");
}
function Queue_may_use(){
    return Mail_is_admin() || Check_Grant(1, Queue_table_id(), "READ", FALSE) === TRUE;
}
# Право на канал: mail — как у POST _mail; telegram — грант на «Telegram для отправки».
function Queue_channel_allowed($ch){
    if(Mail_is_admin())
        return TRUE;
    if($ch === "mail")
        return Mail_table_id() && Mail_send_allowed(Mail_table_id());
    if($ch === "telegram")
        return Queue_tg_table_id() && Check_Grant(1, Queue_tg_table_id(), "READ", FALSE) === TRUE;
    return TRUE;
}
# /<db>/_queue: GET — список; POST — постановка; POST /<id>/cancel — отмена.
function Queue_endpoint($com){
    global $z;
    $sub = isset($com[3]) ? (string)$com[3] : "";
    if($_SERVER["REQUEST_METHOD"] !== "POST"){
        if(!Queue_table_id())
            Queue_json(array("jobs" => array()));
        if(!Queue_may_use())
            my_die(t9n("[RU]Нет доступа к очереди[EN]no access to the queue"), "403 Forbidden");
        Queue_list_endpoint();
    }
    check();
    if(ctype_digit($sub) && isset($com[4]) && $com[4] === "cancel"){
        if(!Queue_table_id())
            my_die(t9n("[RU]Задание не найдено[EN]job not found"), "404 Not Found");
        Check_Grant((int)$sub, 0, "WRITE");
        Queue_json(array("job" => (int)$sub, "cancelled" => Queue_cancel(Queue_sql_port(), (int)$sub)));
    }
    if($sub !== "")
        my_die(t9n("[RU]Неизвестное действие очереди[EN]unknown queue action"), "404 Not Found");
    $in = Queue_input();
    if(!is_array($in))
        my_die(t9n("[RU]Тело задания не JSON[EN]the job body is not JSON"), "400 Bad Request");
    $batch = isset($in["jobs"]);
    $list = $batch ? $in["jobs"] : array($in);
    if(!is_array($list) || !count($list) || count($list) > QUEUE_MAX_JOBS)
        my_die(t9n("[RU]Ожидается от 1 до ".QUEUE_MAX_JOBS." заданий[EN]expected 1 to ".QUEUE_MAX_JOBS." jobs"), "400 Bad Request");
    Queue_accept($list, $batch);
}
# Постановка (после check()): таблица, права, проверка всех заданий, вставка под замком, метка, ответ 202.
# Зовут POST _queue и POST _mail?async=1.
function Queue_accept($list, $batch){
    global $z;
    if(!Queue_table_id() || count(Queue_reqs()) < count(Queue_fields())){
        if(!Mail_is_admin())
            my_die(t9n("[RU]Очередь не включена: первое задание ставит администратор базы[EN]the queue is not set up: the database admin puts the first job"), "403 Forbidden");
        Queue_ensure_schema();
    }
    if(!Queue_may_use())
        my_die(t9n("[RU]Нет доступа к очереди[EN]no access to the queue"), "403 Forbidden");
    $valid = array();
    foreach(array_values($list) as $i => $j){
        $v = Queue_validate($j);
        if(isset($v["error"]))
            my_die(($batch ? "jobs[$i]: " : "").$v["error"], "400 Bad Request");
        if($v["job"]["channel"] === "mail")
            Mail_parse_recipients($v["job"]["to"]);	# неверный адрес — 400 сейчас, а не шесть попыток потом
        if(!Queue_channel_allowed($v["job"]["channel"]))
            my_die(($batch ? "jobs[$i]: " : "").t9n("[RU]Нет права на канал ".$v["job"]["channel"]."[EN]no right to the channel ".$v["job"]["channel"]), "403 Forbidden");
        if($v["job"]["channel"] === "mail" && (isset($v["job"]["rec"]) || isset($v["job"]["req"])))
            Mail_attach_record(isset($v["job"]["rec"]) ? $v["job"]["rec"] : 0, isset($v["job"]["req"]) ? $v["job"]["req"] : 0);	# нет файла или права — 400/403 сейчас, как у _mail
        $valid[] = $v;
    }
    $uid = isset($GLOBALS["GLOBAL_VARS"]["user_id"]) ? (int)$GLOBALS["GLOBAL_VARS"]["user_id"] : 0;
    $port = Queue_sql_port();
    $lock = @fopen(LOGS_DIR.$z."_queue.lock", "c");	# ключ идемпотентности: проверка и вставка одним шагом
    if($lock)
        flock($lock, LOCK_EX);
    $out = array();
    foreach($valid as $v)
        $out[] = Queue_put($port, $v, $uid);
    Mail_unlock($lock);
    Queue_mark($z);
    if($batch)
        Queue_json(array("jobs" => $out), "202 Accepted");
    Queue_json($out[0], $out[0]["status"] === "queued" ? "202 Accepted" : "200 OK");
}
# Список заданий: ?status=Ожидает&from=<id>, по 100. Заголовки http-заданий скрыты.
function Queue_list_endpoint(){
    global $z;
    $from = isset($_GET["from"]) ? (int)$_GET["from"] : 0;
    $st = isset($_GET["status"]) ? (string)$_GET["status"] : "";
    $res = Exec_sql("SELECT id FROM $z WHERE up=1 AND t=".Queue_table_id()." AND id>$from ORDER BY id LIMIT 500", "Queue: list");
    $jobs = array();
    while(count($jobs) < 100 && ($row = mysqli_fetch_array($res))){
        $j = Queue_row($row[0]);
        if(!$j || ($st !== "" && $j["f"]["Статус"] !== $st))
            continue;
        $p = json_decode($j["f"]["Задание"], TRUE);
        if(isset($p["headers"]) && is_array($p["headers"]))
            foreach($p["headers"] as $k => $v)
                $p["headers"][$k] = "***";
        $jobs[] = array("id" => $j["id"], "channel" => $j["channel"], "status" => $j["f"]["Статус"],
            "author" => (int)$j["f"]["Автор"], "key" => $j["f"]["Ключ"], "attempts" => (int)$j["f"]["Попытки"],
            "next_try" => (int)$j["f"]["Следующая попытка"], "created" => (int)$j["f"]["Создано"],
            "finished" => (int)$j["f"]["Завершено"], "result" => $j["f"]["Результат"], "job" => $p);
    }
    Queue_json(array("jobs" => $jobs));
}
# POST /<db>/_queue/run — вызывает только queue-worker.php: подпись HMAC секретом сервера
# (заголовки X-Queue-Ts, X-Queue-Sign), токена пользователя нет. Разбирает созревшие задания
# базы QUEUE_RUN_BUDGET секунд и отвечает, сколько осталось незавершённых.
function Queue_run_endpoint(){
    global $z;
    $GLOBALS["dumpAPI"] = 1;
    $ts = isset($_SERVER["HTTP_X_QUEUE_TS"]) ? (string)$_SERVER["HTTP_X_QUEUE_TS"] : "";
    $sig = isset($_SERVER["HTTP_X_QUEUE_SIGN"]) ? (string)$_SERVER["HTTP_X_QUEUE_SIGN"] : "";
    if($_SERVER["REQUEST_METHOD"] !== "POST" || !Queue_sign_ok($z, $ts, $sig, Queue_secret(), time()))
        Queue_json(array("error" => "bad signature"), "403 Forbidden");
    if(!Queue_table_id() || count(Queue_reqs()) < count(Queue_fields()))
        Queue_json(array("open" => 0));
    ignore_user_abort(TRUE);
    set_time_limit(QUEUE_RUN_BUDGET + 60);
    $deadline = time() + QUEUE_RUN_BUDGET;
    $port = Queue_sql_port();
    $total = array("ok" => 0, "retry" => 0, "fail" => 0, "defer" => 0, "skipped" => 0);
    do{
        $n = Queue_process($port, $deadline);
        foreach($n as $k => $v)
            $total[$k] += $v;
    }while(array_sum($n) - $n["skipped"] > 0 && time() < $deadline);
    $total["cleaned"] = Queue_cleanup(time());
    Queue_json(array("open" => Queue_sql_open_count(), "next" => Queue_sql_next(), "n" => $total));
}
