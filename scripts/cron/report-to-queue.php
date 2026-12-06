<?php
# Постановка в очередь из запроса базы по крону (#5850, docs/kb/queue.md «Из запроса по крону»).
#   php report-to-queue.php <база> <запрос> <файл с токеном> [--base=https://ideav.ru]
# Строки запроса (report/<запрос>?JSON_KV) — задания POST /<база>/_queue одним пакетом.
# Колонки-контракт: channel, to, subject, body, key (mail); text, chat (telegram);
# url, method, headers, body (http); необязательные not_before, rec, req,
# callback_obj + callback_fields (JSON объекта «поле: шаблон»).
# Повтор строки с тем же key очередь не дублирует, поэтому запрос может отдавать строку,
# пока обратный вызов не отметит запись («Напомнено»).
# Токен — машинного пользователя: READ на запрос и на «Очередь», право на канал,
# WRITE на поля обратного вызова. Вывод — одна строка журнала.
if(PHP_SAPI !== "cli"){
    http_response_code(404);
    exit;
}
$args = array_values(array_filter(array_slice($argv, 1), function($a){ return strpos($a, "--") !== 0; }));
$opt = getopt("", array("base:"));
if(!defined("RQ_LIB_ONLY") && (count($args) < 3 || !preg_match('/^[a-z0-9_]+$/', $args[0]))){
    fwrite(STDERR, "usage: report-to-queue.php <db> <report> <token-file> [--base=https://host]\n");
    exit(2);
}
list($db, $rep, $tokFile) = array_pad($args, 3, "");
$base = rtrim(isset($opt["base"]) ? $opt["base"] : "https://ideav.ru", "/");
$tok = $tokFile !== "" ? trim((string)@file_get_contents($tokFile)) : "";
$t0 = microtime(TRUE);
function Rq_log($msg){
    global $db, $rep, $t0;
    echo date("Y-m-d H:i:s")." $db/$rep ".sprintf("%.2fs", microtime(TRUE) - $t0)." $msg\n";
}
function Rq_http($url, $tok, $json = NULL){
    $ch = curl_init($url);
    $h = array("X-Authorization: ".$tok);
    if($json !== NULL){
        $h[] = "Content-Type: application/json; charset=utf-8";
        curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($json, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    }
    curl_setopt_array($ch, array(CURLOPT_RETURNTRANSFER => TRUE, CURLOPT_HTTPHEADER => $h,
        CURLOPT_CONNECTTIMEOUT => 10, CURLOPT_TIMEOUT => 120));
    $body = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return array($code, json_decode((string)$body, TRUE), (string)$body);
}
# Строка запроса → задание очереди. Пустые колонки не передаются; JSON-колонки
# (headers, callback_fields) раскрываются. Строка без channel — NULL (пропускается).
function Rq_job($row){
    if(!is_array($row) || !isset($row["channel"]) || trim((string)$row["channel"]) === "")
        return NULL;
    $job = array();
    foreach(array("channel", "to", "subject", "body", "key", "text", "chat", "url", "method", "not_before", "rec", "req") as $k)
        if(isset($row[$k]) && (string)$row[$k] !== "")
            $job[$k] = (string)$row[$k];
    if(isset($row["headers"]) && (string)$row["headers"] !== "")
        $job["headers"] = json_decode((string)$row["headers"], TRUE);
    if(isset($row["callback_obj"]) && (int)$row["callback_obj"] > 0 && isset($row["callback_fields"]) && (string)$row["callback_fields"] !== "")
        $job["callback"] = array("obj" => (int)$row["callback_obj"], "fields" => json_decode((string)$row["callback_fields"], TRUE));
    return $job;
}
function Rq_main($db, $rep, $base, $tok){
    list($code, $x) = Rq_http("$base/$db/xsrf?JSON", $tok);
    if($code !== 200 || empty($x["_xsrf"]))
        return Rq_log("xsrf FAIL http=$code");
    list($code, $rows, $raw) = Rq_http("$base/$db/report/".rawurlencode($rep)."?JSON_KV", $tok);
    if($code !== 200 || !is_array($rows))
        return Rq_log("report FAIL http=$code ".mb_substr($raw, 0, 300));
    $jobs = array_values(array_filter(array_map("Rq_job", $rows)));
    if(!count($jobs))
        return Rq_log("rows=".count($rows)." jobs=0");
    $n = array("queued" => 0, "exists" => 0);
    foreach(array_chunk($jobs, 1000) as $part){
        list($code, $res, $raw) = Rq_http("$base/$db/_queue?JSON", $tok, array("_xsrf" => $x["_xsrf"], "jobs" => $part));
        if($code !== 202 || !isset($res["jobs"]))
            return Rq_log("rows=".count($rows)." _queue FAIL http=$code ".mb_substr($raw, 0, 300));
        foreach($res["jobs"] as $j)
            $n[$j["status"] === "queued" ? "queued" : "exists"]++;
    }
    Rq_log("rows=".count($rows)." queued=".$n["queued"]." exists=".$n["exists"]);
}
if(!defined("RQ_LIB_ONLY"))
    Rq_main($db, $rep, $base, $tok);
