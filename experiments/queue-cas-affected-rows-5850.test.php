<?php
# Захват задания очереди (#5850) через настоящие Exec_sql и журнал изменений (#5104).
# Журнал перед UPDATE читает подходящие строки, после — те же строки по id. Если
# сравнение-с-обменом смотрит mysqli_affected_rows() после Exec_sql, оно видит число
# строк последнего SELECT журнала, и проигравший воркер тоже «захватывает» задание.
# Заглушки mysqli_* — в неймспейсе (в CI php грузит mysqli, глобальные конфликтуют).
namespace TestQcas;

$fails = 0;
function ok($cond, $name){
    global $fails;
    echo ($cond ? "PASS: " : "FAIL: ").$name."\n";
    if(!$cond) $fails++;
}
define("LOG_ROWS_MAX", 1000);
$z = "q";
$connection = NULL;
$GLOBALS["ROWS"] = array();      # id => up, ord, t, val
$GLOBALS["AFFECTED"] = 0;
$GLOBALS["BEFORE_UPDATE"] = NULL;
# mysqli над таблицей в памяти: affected_rows после SELECT — число строк (как у mysqlnd).
function where_ok($row, $id, $w){
    $w = trim($w);
    if(preg_match('/^id IN \(([0-9,]+)\)$/', $w, $m))
        return in_array($id, array_map("intval", explode(",", $m[1])), TRUE);
    if(preg_match("/^up=([0-9]+) AND t=([0-9]+) AND val='([^']*)'$/", $w, $m))
        return $row["up"] === (int)$m[1] && $row["t"] === (int)$m[2] && $row["val"] === $m[3];
    throw new \Exception("unexpected WHERE: $w");
}
function mysqli_query($c, $sql){
    if(preg_match("/^SELECT id, up, ord, t, val FROM q WHERE (.+) LIMIT [0-9]+$/", $sql, $m)){
        $out = array();
        foreach($GLOBALS["ROWS"] as $id => $r)
            if(where_ok($r, $id, $m[1]))
                $out[] = array("id" => (string)$id, "up" => (string)$r["up"], "ord" => (string)$r["ord"], "t" => (string)$r["t"], "val" => $r["val"]);
        $GLOBALS["AFFECTED"] = count($out);
        return new \ArrayObject($out);
    }
    if(preg_match("/^UPDATE q SET val='([^']*)' WHERE (.+)$/", $sql, $m)){
        if($GLOBALS["BEFORE_UPDATE"])
            ($GLOBALS["BEFORE_UPDATE"])();	# другой воркер успел между чтением журнала и UPDATE
        $n = 0;
        foreach($GLOBALS["ROWS"] as $id => $r)
            if(where_ok($r, $id, $m[2]) && $r["val"] !== $m[1]){
                $GLOBALS["ROWS"][$id]["val"] = $m[1];
                $n++;
            }
        $GLOBALS["AFFECTED"] = $n;
        return TRUE;
    }
    throw new \Exception("unexpected SQL: $sql");
}
function mysqli_fetch_assoc($set){
    if(!$set || !count($set)) return NULL;
    $a = $set->getArrayCopy(); $row = array_shift($a); $set->exchangeArray($a);
    return $row;
}
function mysqli_affected_rows($c){ return $GLOBALS["AFFECTED"]; }
function mysqli_insert_id($c){ return 0; }
function mysqli_errno($c){ return 0; }
function mysqli_error($c){ return ""; }
function trace($s){}
function Sql_running($s){}
function Sql_running_done(){}
function logHead(){ return array(); }
function logCut($v){ return $v; }
function logPutVal(&$rec, $key, $val, $t){ $rec[$key] = $val; }
function logMaskSql($s){ return $s; }
function logChange($rec){ $GLOBALS["JOURNAL"][] = $rec; }
function die_info($m){ throw new \Exception($m); }
function Sql_escape($v){ return addslashes((string)$v); }
function Queue_reqs(){ return array("Захвачено до" => 7); }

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
$core = file_get_contents(getenv("INDEX_PHP") ?: __DIR__."/../index.php");
foreach(array("Exec_sql", "logWherePos", "logRows", "logRowRec", "logChangeBefore", "logChangeAfter") as $fn)
    eval("namespace TestQcas; ".extract_function_source($core, $fn));
eval("namespace TestQcas; ".extract_function_source(file_get_contents(__DIR__."/../include/queue.php"), "Queue_sql_cas"));

# Задание 5, «Захвачено до» (t=7) = 0. Без гонки захват проходит.
$GLOBALS["ROWS"] = array(11 => array("up" => 5, "ord" => 1, "t" => 7, "val" => "0"));
ok(Queue_sql_cas(5, "Захвачено до", "0", "1800000300") === TRUE, "a free job is claimed");
ok($GLOBALS["ROWS"][11]["val"] === "1800000300", "the claim is written");
ok(count($GLOBALS["JOURNAL"]) === 1 && $GLOBALS["JOURNAL"][0]["op"] === "update", "the claim goes to the change journal");

# Гонка: журнал прочёл строку со старым значением, второй воркер захватил задание раньше UPDATE.
$GLOBALS["ROWS"] = array(11 => array("up" => 5, "ord" => 1, "t" => 7, "val" => "0"));
$GLOBALS["BEFORE_UPDATE"] = function(){ $GLOBALS["ROWS"][11]["val"] = "1800000300"; };
ok(Queue_sql_cas(5, "Захвачено до", "0", "1800000300") === FALSE, "the loser of a race does not claim the job (affected rows of the UPDATE, not of the journal SELECT)");
$GLOBALS["BEFORE_UPDATE"] = NULL;

# Значение уже другое до начала: журнал ничего не читает, захват не проходит.
$GLOBALS["ROWS"] = array(11 => array("up" => 5, "ord" => 1, "t" => 7, "val" => "1800000300"));
ok(Queue_sql_cas(5, "Захвачено до", "0", "1800000600") === FALSE, "a claimed job is not claimed again");

if($fails){ echo "FAILED $fails\n"; exit(1); }
echo "ALL PASS\n";
