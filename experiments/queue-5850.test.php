<?php
# Очередь API (#5850, docs/api-queue-tz.md §4–§6): приём, захват без двойной отправки,
# расписание повторов, классификация ошибок SMTP/HTTP, подпись вызова воркера, метки баз.
# Ядро очереди работает над портом хранилища; здесь порт — память с той же семантикой
# сравнения-с-обменом, что UPDATE … WHERE val='<старое>' в Queue_sql_cas.
define("LOGS_DIR", sys_get_temp_dir()."/queue5850_".getmypid()."/");
@mkdir(LOGS_DIR, 0777, TRUE);
class Died extends Exception { public $code2; }
function t9n($s){ return preg_replace('/^\[RU\](.*?)\[EN\].*$/s', '$1', $s); }
function my_die($m, $c = ""){ $e = new Died($m); $e->code2 = $c; throw $e; }
function api_dump($j, $n = ""){ throw new Died($j); }
function mime_word($s){ return "=?UTF-8?B?".base64_encode($s)."?="; }
require __DIR__."/../include/mail.php";
require __DIR__."/../include/queue.php";
require __DIR__."/../include/queue_worker_lib.php";

$fails = 0;
function ok($cond, $name){
    global $fails;
    echo ($cond ? "ok   " : "FAIL ").$name."\n";
    if(!$cond)
        $fails++;
}
# Порт в памяти: задания — массив, время — управляемое, отправка — по сценарию.
function mem_port(&$store, &$clock, &$sent, $script){
    return array(
        "now" => function() use (&$clock){ return $clock; },
        "find_key" => function($k) use (&$store){
            foreach($store as $id => $r) if($r["f"]["Ключ"] === $k) return $id;
            return NULL; },
        "add" => function($ch, $f) use (&$store){
            $id = 100 + count($store);
            $store[$id] = array("id" => $id, "channel" => $ch, "f" => $f);
            return $id; },
        "due" => function($now, $limit) use (&$store){ return array_values($store); },
        "get" => function($id) use (&$store){ return isset($store[$id]) ? $store[$id] : NULL; },
        "cas" => function($id, $f, $old, $new) use (&$store){
            if((string)$store[$id]["f"][$f] !== (string)$old || (string)$old === (string)$new) return FALSE;
            $store[$id]["f"][$f] = (string)$new;
            return TRUE; },
        "set" => function($id, $f, $v) use (&$store){ $store[$id]["f"][$f] = (string)$v; },
        "send" => function($ch, $job, $uid) use (&$sent, &$script){
            $sent[] = array($ch, $job, $uid);
            return count($script) ? array_shift($script) : array("res" => "ok", "text" => "sent"); },
        "callback" => function($uid, $cb, $vars) use (&$sent){
            $GLOBALS["CB"][] = array($uid, Queue_subst($cb["fields"], $vars));
            return ""; },
        "log" => function($r){});
}
function job($extra = array()){
    $v = Queue_validate(array_merge(array("channel" => "mail", "to" => "a@b.ru", "subject" => "S", "body" => "B"), $extra));
    return $v;
}

# --- приём: формат -------------------------------------------------------------
ok(isset(Queue_validate(array("channel" => "fax"))["error"]), "unknown channel is refused");
ok(isset(Queue_validate(array("channel" => "mail", "subject" => "x"))["error"]), "mail without to is refused");
ok(isset(Queue_validate(array("channel" => "mail", "to" => "a@b.ru"))["error"]), "mail without subject and body is refused");
ok(isset(Queue_validate(array("channel" => "telegram"))["error"]), "telegram without text is refused");
ok(isset(Queue_validate(array("channel" => "telegram", "text" => "x", "chat" => "1; drop"))["error"]), "telegram with a wrong chat is refused");
ok(isset(Queue_validate(array("channel" => "http", "url" => "ftp://x"))["error"]), "http with a non-http url is refused");
ok(isset(Queue_validate(array("channel" => "http", "url" => "https://x.ru", "headers" => array("X-A" => "1\r\nHost: evil")))["error"]), "http header injection is refused");
ok(isset(Queue_validate(array("channel" => "http", "url" => "https://x.ru", "method" => "TRACE"))["error"]), "http method outside the list is refused");
ok(isset(job(array("key" => str_repeat("k", 128)))["error"]), "key longer than 127 is refused");
ok(isset(job(array("callback" => array("obj" => 5)))["error"]), "callback without fields is refused");
$v = job(array("not_before" => "2026-12-04 09:00", "callback" => array("obj" => 5, "fields" => array("Статус отправки" => "{status}"))));
ok(!isset($v["error"]) && $v["not_before"] === strtotime("2026-12-04 09:00") && $v["callback"]["obj"] === 5, "valid mail job is accepted with not_before and callback");
$v = Queue_validate(array("channel" => "http", "url" => "https://x.ru/h", "body" => array("a" => 1)));
ok(!isset($v["error"]) && $v["job"]["method"] === "POST" && $v["job"]["body"] === '{"a":1}', "http body object becomes JSON, method defaults to POST");

# --- приём: идемпотентность по key ----------------------------------------------
$store = array(); $clock = 1000; $sent = array(); $script = array();
$port = mem_port($store, $clock, $sent, $script);
$a = Queue_put($port, job(array("key" => "remind:1")), 7);
$b = Queue_put($port, job(array("key" => "remind:1")), 7);
$c = Queue_put($port, job(), 7);
$d = Queue_put($port, job(), 7);
ok($a["status"] === "queued" && $b["status"] === "exists" && $a["job"] === $b["job"], "repeat with the same key returns the same job");
ok(count($store) === 3 && $c["job"] !== $d["job"], "jobs without key are never merged");
ok($store[$a["job"]]["f"]["Статус"] === QUEUE_ST_WAIT && $store[$a["job"]]["f"]["Автор"] === "7", "new job waits and remembers the author");

# --- захват: два воркера, одна отправка -----------------------------------------
$store = array(); $clock = 1000; $sent = array(); $script = array();
$port = mem_port($store, $clock, $sent, $script);
$j = Queue_put($port, job(), 7)["job"];
$rowW1 = $port["due"]($clock, 20)[0];
$rowW2 = $port["due"]($clock, 20)[0];	# оба воркера выбрали задание до захвата
$c1 = Queue_claim($port, $rowW1, $clock);
$c2 = Queue_claim($port, $rowW2, $clock);
ok($c1 !== FALSE && $c2 === FALSE, "of two workers that saw the same job only one claims it");
Queue_handle($port, $c1, $clock);
ok(count($sent) === 1 && $store[$j]["f"]["Статус"] === QUEUE_ST_DONE, "the job is sent once and done");
$n = Queue_process($port, $clock + 50);
ok(count($sent) === 1 && $n["skipped"] === 1, "a done job is not sent again");

# упавший воркер: захват истекает, задание подбирается снова
$store = array(); $clock = 1000; $sent = array(); $script = array();
$port = mem_port($store, $clock, $sent, $script);
$j = Queue_put($port, job(), 7)["job"];
ok(Queue_claim($port, $port["due"]($clock, 20)[0], $clock) !== FALSE, "worker 1 claims and dies");
ok(Queue_claim($port, $port["due"]($clock, 20)[0], $clock + 10) === FALSE, "a live claim is not taken");
Queue_process($port, $clock + QUEUE_CLAIM_SEC + 60);
ok(count($sent) === 0, "process before the claim expires sends nothing");
$clock += QUEUE_CLAIM_SEC + 1;
Queue_process($port, $clock + 50);
ok(count($sent) === 1 && $store[$j]["f"]["Статус"] === QUEUE_ST_DONE, "after the claim expires another worker sends it");

# отмена и захват исключают друг друга
$store = array(); $clock = 1000; $sent = array(); $script = array();
$port = mem_port($store, $clock, $sent, $script);
$j = Queue_put($port, job(), 7)["job"];
$row = $port["due"]($clock, 20)[0];
ok(Queue_cancel($port, $j) === TRUE, "a waiting job is cancelled");
ok(Queue_claim($port, $row, $clock) === FALSE && count($sent) === 0, "a cancelled job is not claimed from a stale read");
$j2 = Queue_put($port, job(), 7)["job"];
$c = Queue_claim($port, $port["get"]($j2), $clock);
ok($c !== FALSE && Queue_cancel($port, $j2) === FALSE, "a claimed job cannot be cancelled");

# not_before: раньше срока не уходит
$store = array(); $clock = 1000; $sent = array(); $script = array();
$port = mem_port($store, $clock, $sent, $script);
Queue_put($port, job(array("not_before" => "2000")), 7);
Queue_process($port, $clock + 50);
ok(count($sent) === 0, "a job with not_before in the future waits");
$clock = 2000;
Queue_process($port, $clock + 50);
ok(count($sent) === 1, "it is sent when not_before comes");

# --- расписание повторов --------------------------------------------------------
$store = array(); $clock = 1000; $sent = array();
$script = array_fill(0, 6, array("res" => "retry", "text" => "SMTP 451: try later"));
$port = mem_port($store, $clock, $sent, $script);
$GLOBALS["CB"] = array();
$j = Queue_put($port, job(array("callback" => array("obj" => 5, "fields" => array("Статус отправки" => "{status}: {result}")))), 7)["job"];
$gaps = array();
for($i = 0; $i < 6; $i++){
    $before = $clock;
    Queue_process($port, $clock + 50);
    if($store[$j]["f"]["Статус"] === QUEUE_ST_WAIT){
        $gaps[] = (int)$store[$j]["f"]["Следующая попытка"] - $before;
        $clock = (int)$store[$j]["f"]["Следующая попытка"];
    }
}
ok($gaps === array(60, 300, 900, 3600, 14400), "retries wait 1, 5, 15, 60, 240 minutes (got ".implode(",", $gaps).")");
ok(count($sent) === 6 && $store[$j]["f"]["Статус"] === QUEUE_ST_FAILED && $store[$j]["f"]["Попытки"] === "6", "after the first attempt and 5 retries the job fails");
ok(count($GLOBALS["CB"]) === 1 && $GLOBALS["CB"][0][0] === 7 && $GLOBALS["CB"][0][1]["Статус отправки"] === "failed: SMTP 451: try later",
    "callback runs once, after the final status, as the author, with substitutions");

$store = array(); $clock = 1000; $sent = array();
$script = array(array("res" => "defer", "after" => 300, "text" => "hourly limit"), array("res" => "ok", "text" => "id"));
$port = mem_port($store, $clock, $sent, $script);
$j = Queue_put($port, job(), 7)["job"];
Queue_process($port, $clock + 50);
ok($store[$j]["f"]["Попытки"] === "0" && (int)$store[$j]["f"]["Следующая попытка"] === 1300, "hourly limit defers without spending an attempt");
$clock = 1300;
Queue_process($port, $clock + 50);
ok($store[$j]["f"]["Статус"] === QUEUE_ST_DONE, "deferred job is sent later");

$store = array(); $clock = 1000; $sent = array();
$script = array(array("res" => "fail", "text" => "SMTP 550: no such user"));
$port = mem_port($store, $clock, $sent, $script);
$j = Queue_put($port, job(), 7)["job"];
Queue_process($port, $clock + 50);
ok(count($sent) === 1 && $store[$j]["f"]["Статус"] === QUEUE_ST_FAILED && $store[$j]["f"]["Результат"] === "SMTP 550: no such user", "a permanent error fails at once with the server text");

# --- классификация ошибок --------------------------------------------------------
ok(Queue_classify_smtp(0) === "retry" && Queue_classify_smtp(421) === "retry" && Queue_classify_smtp(451) === "retry", "SMTP without code and 4xx are retried");
ok(Queue_classify_smtp(550) === "fail" && Queue_classify_smtp(535) === "fail", "SMTP 5xx fails");
ok(Queue_classify_http(200) === "ok" && Queue_classify_http(204) === "ok", "HTTP 2xx is ok");
ok(Queue_classify_http(0) === "retry" && Queue_classify_http(429) === "retry" && Queue_classify_http(503) === "retry", "network, 429 and 5xx are retried");
ok(Queue_classify_http(400) === "fail" && Queue_classify_http(404) === "fail" && Queue_classify_http(301) === "fail", "HTTP 4xx and unfollowed 3xx fail");

# --- SMTP: код ответа сервера доходит до очереди ---------------------------------
function smtp_fake($replies){
    return array("rd" => function() use (&$replies){ return count($replies) ? array_shift($replies) : FALSE; },
        "wr" => function($s){ return TRUE; }, "tls" => function(){ return TRUE; }, "close" => function(){ return TRUE; });
}
$cfg = array("host" => "smtp.x.ru", "port" => 465, "login" => "l", "pwd" => "p", "addr" => "me@x.ru", "name" => "");
$head = array("220 hi", "250 x.ru", "334 VXNlcm5hbWU6", "334 UGFzc3dvcmQ6", "235 ok", "250 ok");
$r = Mail_smtp_send($cfg, array("a@b.ru"), "S", "B", NULL, smtp_fake(array_merge($head, array("450 4.2.1 mailbox busy"))));
ok($r["ok"] === FALSE && $r["smtp"] === 450 && Queue_classify_smtp($r["smtp"]) === "retry", "RCPT 450 is reported as smtp=450 and retried");
$r = Mail_smtp_send($cfg, array("a@b.ru"), "S", "B", NULL, smtp_fake(array_merge($head, array("550 5.1.1 no such user"))));
ok($r["ok"] === FALSE && $r["smtp"] === 550 && Queue_classify_smtp($r["smtp"]) === "fail", "RCPT 550 is reported as smtp=550 and fails");
$r = Mail_smtp_send($cfg, array("a@b.ru"), "S", "B", NULL, smtp_fake(array("220 hi", "250 x.ru")));
ok($r["ok"] === FALSE && $r["smtp"] === 0 && Queue_classify_smtp($r["smtp"]) === "retry", "a dropped connection has smtp=0 and is retried");

# свой почтовый сервер на том же хосте (exim с самоподписанным сертификатом): на loopback
# письмо идёт без STARTTLS — трафик не покидает машину, а TLS упал бы на проверке сертификата
$wr = array();
$loopConn = array("rd" => function() use (&$replies){ return count($replies) ? array_shift($replies) : FALSE; },
    "wr" => function($s) use (&$wr){ $wr[] = $s; return TRUE; }, "tls" => function(){ return FALSE; }, "close" => function(){ return TRUE; });
$replies = array("220 mail.ideav.ru ESMTP", "250-mail.ideav.ru\r\n250-AUTH PLAIN LOGIN\r\n250-STARTTLS\r\n250 HELP",
    "334 VXNlcm5hbWU6", "334 UGFzc3dvcmQ6", "235 ok", "250 ok", "250 ok", "354 go", "250 queued");
$r = Mail_smtp_send(array_merge($cfg, array("host" => "127.0.0.1", "port" => 25)), array("a@b.ru"), "S", "B", NULL, $loopConn);
ok($r["ok"] === TRUE && !in_array("STARTTLS", $wr, TRUE), "loopback SMTP with STARTTLS offered sends without TLS");
$wr = array();
$replies = array("220 smtp.x.ru", "250-smtp.x.ru\r\n250-STARTTLS\r\n250 AUTH LOGIN", "220 go");
$r = Mail_smtp_send($cfg = array_merge($cfg, array("host" => "smtp.x.ru", "port" => 587)), array("a@b.ru"), "S", "B", NULL, $loopConn);
ok($r["ok"] === FALSE && in_array("STARTTLS", $wr, TRUE), "a remote server still gets STARTTLS (and a failed TLS stops the letter)");
$cfg["port"] = 465;

# --- подпись вызова воркера: без неё отправки и обратные вызовы не запускаются ----
$now = 1700000000;
$sig = Queue_sign("solutions", $now, "s3cret-s3cret-s3cret-s3cret-s3cret");
ok(Queue_sign_ok("solutions", (string)$now, $sig, "s3cret-s3cret-s3cret-s3cret-s3cret", $now + 10), "a fresh signature of this database passes");
ok(!Queue_sign_ok("other", (string)$now, $sig, "s3cret-s3cret-s3cret-s3cret-s3cret", $now), "a signature for another database fails");
ok(!Queue_sign_ok("solutions", (string)$now, $sig, "another-secret-another-secret-xx", $now), "a signature with another secret fails");
ok(!Queue_sign_ok("solutions", (string)$now, $sig, "s3cret-s3cret-s3cret-s3cret-s3cret", $now + QUEUE_SIGN_WINDOW + 1), "an old signature fails");
ok(!Queue_sign_ok("solutions", "", Queue_sign("solutions", 0, ""), "", 0), "with no secret nothing passes");
$GLOBALS["z"] = $z = "solutions";
$_SERVER["REQUEST_METHOD"] = "POST";
$_SERVER["HTTP_X_QUEUE_TS"] = (string)time();
$_SERVER["HTTP_X_QUEUE_SIGN"] = "forged";
putenv("INTEGRAM_QUEUE_SECRET=s3cret-s3cret-s3cret-s3cret-s3cret");
$out = "";
try{ Queue_run_endpoint(); }catch(Died $e){ $out = $e->getMessage(); }	# дальше подписи вызов не идёт: Sj_find_table не определена
ok($out === '{"error":"bad signature"}', "_queue/run with a forged signature is refused before any job is touched");

# --- постановка из запроса по крону: строка JSON_KV → задание (scripts/cron/report-to-queue.php)
define("RQ_LIB_ONLY", 1);
require __DIR__."/../scripts/cron/report-to-queue.php";
$row = array("callback_obj" => "1724", "to" => "no-reply@ideav.ru", "channel" => "mail", "subject" => "Срок задачи: X",
    "body" => "B", "key" => "remind:1724:20261204", "rec" => "",
    "callback_fields" => '{"Напомнено":"{finished}","Статус отправки":"{status}: {result}"}');
$j = Rq_job($row);
$v = Queue_validate($j);
ok(!isset($v["error"]) && $v["key"] === "remind:1724:20261204" && $v["callback"]["obj"] === 1724
    && $v["callback"]["fields"]["Статус отправки"] === "{status}: {result}" && !isset($j["rec"]), "a report row becomes a valid job with callback; empty columns are dropped");
ok(Rq_job(array("to" => "a@b.ru")) === NULL, "a row without channel is skipped");
$j = Rq_job(array("channel" => "http", "url" => "https://x.ru/h", "headers" => '{"X-Token":"1"}'));
ok($j["headers"] === array("X-Token" => "1") && !isset(Queue_validate($j)["error"]), "http headers column is JSON");

# --- метки баз воркера -----------------------------------------------------------
$dir = LOGS_DIR."_queue/";
Queue_mark("solutions");
ok(Qw_marked($dir) === array("solutions") && strlen(Queue_secret()) >= 32, "enqueue marks the database; the secret is there");
putenv("INTEGRAM_QUEUE_SECRET");
ok(strlen(Queue_secret()) === 64 && Queue_secret() === trim(file_get_contents($dir.".secret")), "without env the secret comes from logs/_queue/.secret");
touch($dir."solutions", 5000);
Qw_unmark($dir, "solutions", 5000);
ok(is_file($dir."solutions"), "a mark touched during the run stays");
Qw_unmark($dir, "solutions", 5001);
ok(!is_file($dir."solutions"), "a mark older than the run is removed when nothing is open");

array_map("unlink", glob(LOGS_DIR."_queue/.secret*") ?: array());
@rmdir(LOGS_DIR."_queue"); @rmdir(LOGS_DIR);
echo $fails ? "FAILED: $fails\n" : "ALL OK\n";
exit($fails ? 1 : 0);
