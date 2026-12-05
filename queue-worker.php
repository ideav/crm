<?php
# Воркер очереди API (#5850, docs/kb/queue.md). Запускается кроном раз в минуту:
#   * * * * * /usr/bin/flock -n /tmp/integram-queue.lock php <сайт>/queue-worker.php --base=https://ideav.ru >> <сайт>/logs/queue-worker.log 2>&1
# Обходит метки logs/_queue/<база> (их ставит ядро при постановке) и по каждой базе зовёт
# POST <base>/<база>/_queue/run, подписанный секретом очереди: отправка идёт внутри ядра базы
# с её настройками и правами автора. Базы — по одной; цикл 55 с с паузой 2 с; метка снимается,
# когда в базе нет незавершённых заданий.
if(PHP_SAPI !== "cli"){
    http_response_code(404);
    exit;
}
require_once __DIR__."/include/queue_worker_lib.php";
$opt = getopt("", array("base:", "budget::", "once"));
$base = isset($opt["base"]) ? rtrim((string)$opt["base"], "/") : (string)getenv("INTEGRAM_QUEUE_BASE_URL");
if(!preg_match('~^https?://~', $base)){
    fwrite(STDERR, "queue-worker: --base=https://host is required\n");
    exit(2);
}
$dir = __DIR__."/logs/_queue/";
$budget = isset($opt["budget"]) ? max(5, (int)$opt["budget"]) : 55;
$end = time() + $budget;
$sleepTill = array();	# база => когда будить: раньше её «Следующей попытки» звать незачем
do{
    $secret = Qw_secret($dir);
    $busy = FALSE;
    foreach(Qw_marked($dir) as $db){
        if(time() >= $end)
            break;
        clearstatcache(TRUE, $dir.$db);
        if(isset($sleepTill[$db]) && time() < $sleepTill[$db]["till"] && @filemtime($dir.$db) <= $sleepTill[$db]["seen"])
            continue;	# новых постановок не было (метка не трогалась), созревших нет
        $r = Qw_run($base, $db, $secret);
        $sleepTill[$db] = array("till" => $r["ok"] ? $r["next"] : time() + 30, "seen" => $r["started"]);
        Qw_log($db, $r);
        if($r["ok"] && $r["open"] === 0)
            Qw_unmark($dir, $db, $r["started"]);
        $busy = $busy || ($r["ok"] && $r["done"] > 0);
    }
    if(isset($opt["once"]))
        break;
    if(!$busy && time() + 2 < $end)
        sleep(2);
}while(time() + 2 < $end);
