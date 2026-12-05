<?php
# Постановка письма с вложением из записи (#5850, тест-план P7b): вложение проверяется при
# постановке, как у синхронного _mail. Нет файла или права на реквизит — ответ 400/403 сразу,
# задание не создаётся (а не 202 и шесть повторов «Файл не найден»).
# Queue_accept и Queue_validate — из include/queue.php; хранилище, права и загрузка файла —
# заглушки в неймспейсе (в CI php грузит mysqli, глобальные функции конфликтуют).
namespace TestQattach;

$fails = 0;
function ok($cond, $name){
    global $fails;
    echo ($cond ? "PASS: " : "FAIL: ").$name."\n";
    if(!$cond) $fails++;
}
class Died extends \Exception { public $http; }
class Replied extends \Exception { public $data; public $http; }
define("LOGS_DIR", sys_get_temp_dir()."/qattach_".getmypid()."/");
@mkdir(LOGS_DIR, 0777, TRUE);
$z = "q";
$GLOBALS["GLOBAL_VARS"] = array("user_id" => 7, "user" => "robot");
$GLOBALS["PUT"] = array();
$GLOBALS["ATTACH"] = array();     # "rec:req" => NULL (есть) или array(текст, код)
$GLOBALS["ATTACH_CALLS"] = 0;
function t9n($s){ return preg_replace('/^\[RU\](.*?)\[EN\].*$/s', '$1', $s); }
function my_die($m, $c = ""){ $e = new Died($m); $e->http = $c; throw $e; }
function Queue_table_id(){ return 464; }
function Queue_fields(){ return array("Статус" => 1); }
function Queue_reqs(){ return array("Статус" => 2); }
function Queue_ensure_schema(){}
function Mail_is_admin(){ return FALSE; }
function Queue_may_use(){ return TRUE; }
function Queue_channel_allowed($ch){ return TRUE; }
function Mail_parse_recipients($to){ return array($to); }
function Queue_sql_port(){ return array(); }
function Queue_put($port, $v, $uid){ $GLOBALS["PUT"][] = $v["job"]; return array("job" => 100 + count($GLOBALS["PUT"]), "status" => "queued"); }
function Mail_unlock($h){ if($h) fclose($h); }
function Queue_mark($db){}
function Queue_json($data, $code = ""){ $e = new Replied("reply"); $e->data = $data; $e->http = $code; throw $e; }
function Mail_attach_record($rec, $req){
    $GLOBALS["ATTACH_CALLS"]++;
    $k = (int)$rec.":".(int)$req;
    if(!array_key_exists($k, $GLOBALS["ATTACH"]))
        my_die("Запись не найдена", "400 Bad Request");
    if(is_array($GLOBALS["ATTACH"][$k]))
        my_die($GLOBALS["ATTACH"][$k][0], $GLOBALS["ATTACH"][$k][1]);
    return array("name" => "a.txt", "data" => "x");
}

function extract_function_source($source, $name){
    $start = strpos($source, "function ".$name."(");
    if($start === false) throw new \Exception("not found: ".$name);
    $depth = 0; $len = strlen($source);
    for($i = strpos($source, "{", $start); $i < $len; $i++){
        if($source[$i] === "{") $depth++;
        elseif($source[$i] === "}"){ $depth--; if($depth === 0) return substr($source, $start, $i - $start + 1); }
    }
    throw new \Exception("not closed: ".$name);
}
$src = file_get_contents(__DIR__."/../include/queue.php");
if(preg_match_all('/^define\("(QUEUE_\w+)", (.+?)\);/m', $src, $mm, PREG_SET_ORDER))
    foreach($mm as $m) eval('namespace TestQattach; define("'.$m[1].'", '.$m[2].');');
foreach(array("Queue_validate", "Queue_accept") as $fn)
    eval("namespace TestQattach; ".extract_function_source($src, $fn));

# Постановка: что ответила очередь (код и данные) или чем отказала (код и текст).
function accept($list, $batch = FALSE){
    $GLOBALS["PUT"] = array();
    try{
        Queue_accept($list, $batch);
    }
    catch(Replied $e){ return array("reply", $e->http, $e->data); }
    catch(Died $e){ return array("die", $e->http, $e->getMessage()); }
    return array("none");
}
$mail = function($extra = array()){ return array_merge(array("channel" => "mail", "to" => "a@b.ru", "subject" => "S", "body" => "B"), $extra); };

$GLOBALS["ATTACH"] = array("639:1012" => NULL, "639:597" => array("Файл не найден на сервере", "400 Bad Request"),
    "639:601" => array("Нет права на чтение этого реквизита записи", "403 Forbidden"));
$r = accept(array($mail(array("rec" => 639, "req" => 1012))));
ok($r[0] === "reply" && $r[1] === "202 Accepted" && count($GLOBALS["PUT"]) === 1, "a mail with an existing attachment is queued");
$r = accept(array($mail(array("rec" => 639, "req" => 597))));
ok($r[0] === "die" && $r[1] === "400 Bad Request" && count($GLOBALS["PUT"]) === 0, "a missing file is refused with 400 at enqueue, no job (got ".json_encode($r, JSON_UNESCAPED_UNICODE).")");
$r = accept(array($mail(array("rec" => 639, "req" => 601))));
ok($r[0] === "die" && $r[1] === "403 Forbidden" && count($GLOBALS["PUT"]) === 0, "no right to read the requisite is refused with 403 at enqueue, no job");
$r = accept(array($mail(array("rec" => 999, "req" => 1))));
ok($r[0] === "die" && count($GLOBALS["PUT"]) === 0, "an unknown record is refused at enqueue");
$r = accept(array($mail(), $mail(array("rec" => 639, "req" => 597))), TRUE);
ok($r[0] === "die" && count($GLOBALS["PUT"]) === 0, "one bad attachment refuses the whole batch");
$r = accept(array($mail(array("rec" => 639))));
ok($r[0] === "die" && count($GLOBALS["PUT"]) === 0, "rec without req is refused at enqueue");
$GLOBALS["ATTACH_CALLS"] = 0;
$r = accept(array($mail(), array("channel" => "http", "url" => "https://example.com/")));
ok($r[0] === "reply" && $GLOBALS["ATTACH_CALLS"] === 0, "jobs without an attachment do not load files");

if($fails){ echo "FAILED $fails\n"; exit(1); }
echo "ALL PASS\n";
