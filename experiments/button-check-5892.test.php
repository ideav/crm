<?php
# crm#5892: проверка перед записью — колонка-кнопка с action.check (формула или запрос).
# Пусто — запись допустима, иначе текст отказа; отказ отменяет запись. _m_batch?tx=1 — пакет
# одной транзакцией: первый отказ откатывает весь пакет.
#
# Часть 1 — движок include/button_triggers.php и нормализатор include/field_attrs.php со стаб-портом.
# Часть 2 — связка ядра: Write_tx_begin, Report_tx_*, my_die, BtHookBefore/BtCheckAfter/BtHookAfter,
# BtDeleteDenial, ApplyMBatch берутся ИЗ index.php токенайзером и исполняются в пространстве имён
# Test5892, где mysqli_* — транзакции над базой в памяти (снимок при BEGIN, возврат при ROLLBACK),
# ApplyOp/BtMeta/BtRecord — заглушки над той же базой.
#
# Прогон: php experiments/button-check-5892.test.php  (php:8.2-cli, расширений не нужно)
# Отказ — только exit(1): die("…") выходит с кодом 0 и обёртка засчитала бы PASS.

namespace Test5892;

use Exception;
use Throwable;

error_reporting(E_ALL & ~E_DEPRECATED);
mb_internal_encoding("UTF-8");

$failed = 0;
function ok($cond, $name, $info = ""){
    global $failed;
    if($cond) echo "  ok   $name\n";
    else { echo "  FAIL $name".($info === "" ? "" : " — $info")."\n"; $failed++; }
}
function eq($got, $want, $name){
    ok($got === $want, $name, "got ".json_encode($got, JSON_UNESCAPED_UNICODE)." want ".json_encode($want, JSON_UNESCAPED_UNICODE));
}

require __DIR__."/../include/field_attrs.php";
require __DIR__."/../include/button_triggers.php";

# ── Часть 1. Нормализатор ──────────────────────────────────────────────────────
echo "1. Нормализатор action.check\n";
$n = \FieldAttrsNormalizeAction(array("type" => "formula", "formula" => "IF({Вал}>400,\"Вал вне диапазона\",\"\")", "check" => "1", "write" => true, "on" => "create,update"), $err);
eq($n, array("type" => "formula", "formula" => "IF({Вал}>400,\"Вал вне диапазона\",\"\")", "on" => array("CREATE", "UPDATE"), "check" => true), "формула-проверка: check=true, write отброшен");
$n = \FieldAttrsNormalizeAction(array("type" => "query", "query" => "Стоп-лист", "params" => "FR_K=[ID]", "check" => true, "on" => array("DELETE")), $err);
eq(array($n["check"], $n["on"]), array(true, array("DELETE")), "запрос-проверка на DELETE принят");
eq(\FieldAttrsNormalizeAction(array("type" => "prompt", "prompt" => "?", "check" => true, "on" => array("CREATE")), $err), false, "промпт проверкой быть не может");
ok(strpos($err, "check") !== false, "причина отказа называет check", $err);
eq(\FieldAttrsNormalizeAction(array("type" => "formula", "formula" => "1", "check" => true), $err), false, "проверка без событий (по нажатию) не принимается");
eq(\FieldAttrsNormalizeAction(array("type" => "formula", "formula" => "1", "check" => true, "on" => array("CREATE", "READ")), $err), false, "проверка с READ не принимается");
$n = \FieldAttrsNormalizeAction(array("type" => "formula", "formula" => "1", "check" => false, "write" => true, "on" => array("CREATE")), $err);
ok(!isset($n["check"]) && $n["write"] === true, "check=false — обычный триггер, модификатор как раньше");

# ── Часть 1. Движок ────────────────────────────────────────────────────────────
echo "2. Движок: выбор колонок и BtCheck\n";
function act($a){ return json_encode(array("action" => $a), JSON_UNESCAPED_UNICODE); }
# Таблица «Задание» (500): Станок 502, Дата 503, Вал 504; кнопки — с 510
function meta500($buttons){
    $cols = array(
        array("id" => 502, "name" => "Станок", "base" => "SHORT", "ref" => false, "attrs" => ""),
        array("id" => 503, "name" => "Дата", "base" => "SHORT", "ref" => false, "attrs" => ""),
        array("id" => 504, "name" => "Вал", "base" => "SHORT", "ref" => false, "attrs" => ""),
    );
    foreach($buttons as $id => $b)
        $cols[] = array("id" => $id, "name" => $b[0], "base" => "BUTTON", "ref" => false, "attrs" => act($b[1]));
    return array("id" => 500, "name" => "Задание", "base" => "SHORT", "cols" => $cols);
}
$GLOBALS["CHECKS"] = array();      # вызовы запроса проверки
$GLOBALS["CHECK_ANSWER"] = array(); # имя запроса → первое значение
$GLOBALS["LOG"] = array();
function stub_port($meta){
    return array(
        "meta" => function($t) use ($meta){ return $t == 500 ? $meta : null; },
        "check" => function($name, $params, $runAs){
            $GLOBALS["CHECKS"][] = array($name, $params, $runAs ? $runAs["user"] : "текущий");
            $v = isset($GLOBALS["CHECK_ANSWER"][$name]) ? $GLOBALS["CHECK_ANSWER"][$name] : "";
            if($v instanceof Throwable) throw $v;
            return $v === null ? array() : array(array("v" => $v));
        },
        "user" => function($ref){ if($ref == 17) return array("user" => "petrov", "user_id" => 17); throw new Exception("пользователь «".$ref."» не найден"); },
        "log" => function($m){ $GLOBALS["LOG"][] = $m; },
        "warn" => function($m){},
    );
}
$meta = meta500(array(
    510 => array("Диапазон", array("type" => "formula", "formula" => "IF({Вал}>400,\"Вал вне диапазона станка\",\"\")", "check" => true, "on" => array("CREATE", "UPDATE"))),
    511 => array("Отпуск", array("type" => "query", "query" => "Станок в отпуске", "params" => "FR_Станок={Станок}&FR_Дата={Дата}", "check" => true, "on" => array("CREATE", "UPDATE"), "user" => 17)),
    512 => array("Сумма", array("type" => "formula", "formula" => "{Вал}*2", "write" => true, "on" => array("CREATE", "UPDATE"))),
    513 => array("Удаление", array("type" => "formula", "formula" => "IF({Дата}<>\"\",\"Задание с датой не удаляется\",\"\")", "check" => true, "on" => array("DELETE"))),
));
$ids = function($cols){ return array_map(function($c){ return $c["id"]; }, $cols); };
eq($ids(\BtTriggerColumns($meta, "CREATE")), array(512), "триггеры CREATE: колонки-проверки не входят");
eq($ids(\BtCheckColumns($meta, "CREATE")), array(510, 511), "проверки CREATE — по порядку колонок");
eq($ids(\BtCheckColumns($meta, "DELETE")), array(513), "проверки DELETE");
$port = stub_port($meta);
$rec = function($vals){ return array("id" => 7, "type" => 500, "val" => "З-7", "values" => $vals); };
eq(\BtCheck($port, "CREATE", $rec(array(502 => "С1", 503 => "01.12.2026", 504 => "300"))), "", "CREATE: условия выполнены — пусто");
eq($GLOBALS["CHECKS"], array(array("Станок в отпуске", "FR_Станок=".rawurlencode("С1")."&FR_Дата=01.12.2026", "petrov")), "запрос проверки: параметры подставлены, от имени action.user");
eq(\BtCheck($port, "CREATE", $rec(array(502 => "С1", 504 => "450"))), "Вал вне диапазона станка", "CREATE: формула вернула текст — это отказ");
$GLOBALS["CHECK_ANSWER"]["Станок в отпуске"] = "Станок С1 в отпуске 01.12.2026";
$GLOBALS["CHECKS"] = array();
eq(\BtCheck($port, "CREATE", $rec(array(502 => "С1", 503 => "01.12.2026", 504 => "100"))), "Станок С1 в отпуске 01.12.2026", "CREATE: первое значение запроса — текст отказа");
# UPDATE: проверка срабатывает, только если изменилась колонка, на которую она ссылается
$GLOBALS["CHECKS"] = array();
eq(\BtCheck($port, "UPDATE", $rec(array(502 => "С1", 503 => "01.12.2026", 504 => "100")), array(504)), "", "UPDATE: изменён Вал — запрос «Отпуск» (Станок, Дата) не выполняется");
eq(count($GLOBALS["CHECKS"]), 0, "UPDATE: запрос по неизменённым колонкам не вызывался");
eq(\BtCheck($port, "UPDATE", $rec(array(502 => "С1", 503 => "01.12.2026", 504 => "100")), array(503)), "Станок С1 в отпуске 01.12.2026", "UPDATE: изменена Дата — запрос выполняется и отказывает");
# Сбой проверки — тоже отказ
$GLOBALS["CHECK_ANSWER"]["Станок в отпуске"] = new Exception("запрос «Станок в отпуске» не найден");
$msg = \BtCheck($port, "CREATE", $rec(array(502 => "С1", 504 => "1")));
ok(strpos($msg, "«Отпуск» не выполнена") !== false && strpos($msg, "не найден") !== false, "сбой запроса проверки — отказ с причиной", $msg);
$bad = meta500(array(520 => array("Кривая", array("type" => "formula", "formula" => "{Вал} +", "check" => true, "on" => array("CREATE")))));
ok(strpos(\BtCheck(stub_port($bad), "CREATE", $rec(array(504 => "1"))), "«Кривая» не выполнена") !== false, "ошибка формулы проверки — отказ");
$who = meta500(array(521 => array("Чужой", array("type" => "query", "query" => "Q", "check" => true, "on" => array("CREATE"), "user" => 99))));
ok(strpos(\BtCheck(stub_port($who), "CREATE", $rec(array())), "не найден") !== false, "исполнитель не найден — отказ, а не пропуск проверки");
$when = meta500(array(522 => array("Условная", array("type" => "formula", "formula" => "\"нельзя\"", "when" => "{Вал}>10", "check" => true, "on" => array("CREATE")))));
eq(\BtCheck(stub_port($when), "CREATE", $rec(array(504 => "5"))), "", "when ложно — проверка не применяется");
eq(\BtCheck(stub_port($when), "CREATE", $rec(array(504 => "50"))), "нельзя", "when истинно — проверка применяется");
eq(\BtCheck($port, "DELETE", $rec(array(503 => "01.12.2026"))), "Задание с датой не удаляется", "DELETE: проверка по записи до удаления");

# ── Часть 2. Ядро ──────────────────────────────────────────────────────────────
echo "3. Ядро: транзакция проверки, одиночная запись\n";
function core_function($src, $name){
    $tokens = token_get_all($src);
    $n = count($tokens);
    for($i = 0; $i < $n; $i++){
        if(!is_array($tokens[$i]) || $tokens[$i][0] !== T_FUNCTION) continue;
        $j = $i + 1;
        while($j < $n && is_array($tokens[$j]) && in_array($tokens[$j][0], array(T_WHITESPACE, T_COMMENT, T_DOC_COMMENT))) $j++;
        if($j >= $n || !is_array($tokens[$j]) || $tokens[$j][0] !== T_STRING || $tokens[$j][1] !== $name) continue;
        $code = ""; $depth = 0; $started = FALSE;
        for($k = $i; $k < $n; $k++){
            $t = $tokens[$k];
            $code .= is_array($t) ? $t[1] : $t;
            if(!is_array($t)){
                if($t === "{"){ $depth++; $started = TRUE; }
                elseif($t === "}"){ $depth--; if($started && $depth === 0) return $code."\n"; }
            }
            elseif($t[0] === T_CURLY_OPEN || $t[0] === T_DOLLAR_OPEN_CURLY_BRACES) $depth++;
        }
    }
    echo "FAIL: в index.php нет функции $name\n";
    exit(1);
}

# База в памяти: записи таблицы 500 и транзакции снимком
$GLOBALS["DB"] = array();
$GLOBALS["TX"] = null;
$GLOBALS["TX_LOG"] = array();
$GLOBALS["NEXT_ID"] = 100;
function mysqli_begin_transaction($c){ $GLOBALS["TX_LOG"][] = "BEGIN"; $GLOBALS["TX"] = array($GLOBALS["DB"], $GLOBALS["NEXT_ID"]); return TRUE; }
function mysqli_commit($c){ $GLOBALS["TX_LOG"][] = "COMMIT"; $GLOBALS["TX"] = null; return TRUE; }
function mysqli_rollback($c){
    $GLOBALS["TX_LOG"][] = "ROLLBACK";
    if($GLOBALS["TX"] !== null) list($GLOBALS["DB"], $GLOBALS["NEXT_ID"]) = $GLOBALS["TX"];
    $GLOBALS["TX"] = null;
    return TRUE;
}
function mysqli_error($c){ return ""; }
function Exec_sql($sql, $msg){
    if(preg_match('/WHERE id=(\d+) AND up!=0/', $sql, $m))
        return isset($GLOBALS["DB"][(int)$m[1]]) ? array(array("t" => 500)) : array();
    throw new Exception("неожиданный SQL: $sql");
}
function mysqli_fetch_array($set){ return is_array($set) && count($set) ? $set[0] : null; }
function trace($t){}
function t9n($s){ return preg_match('/^\[RU\](.*?)\[EN\]/su', $s, $m) ? $m[1] : $s; }
function isApi(){ return TRUE; }
function header($h){}
class ApiDump extends Exception {}
function api_dump($json){ throw new ApiDump($json); }   # в ядре api_dump завершает запрос
function die_info($m){ throw new Exception("die_info: ".$m); }
function Safe_msg_html($m){ return $m; }
function Ws_tx_end($commit){}
function BtLog($m){ $GLOBALS["LOG"][] = $m; }
function BtWarn($m){ $GLOBALS["BT_WARN"][] = $m; }
function BtFire($port, $event, $rec, $opts = array()){ $GLOBALS["FIRED"][] = $event.":".$rec["id"]; }
function Insert_batch($a, $b, $c, $d, $e){}
class IntegramOpError extends Exception {}
class IntegramBatchStop extends IntegramOpError {}
define("Test5892\\BATCH_OPS_LIMIT", 1000);
$GLOBALS["connection"] = null;

$GLOBALS["META"] = meta500(array(
    510 => array("Диапазон", array("type" => "formula", "formula" => "IF({Вал}>400,\"Вал вне диапазона станка\",\"\")", "check" => true, "on" => array("CREATE", "UPDATE"))),
    511 => array("Отпуск", array("type" => "query", "query" => "Станок в отпуске", "params" => "FR_Станок={Станок}", "check" => true, "on" => array("CREATE", "UPDATE"))),
    512 => array("Сумма", array("type" => "formula", "formula" => "{Вал}*2", "write" => true, "on" => array("CREATE", "UPDATE"))),
    513 => array("Удаление", array("type" => "formula", "formula" => "IF({Дата}<>\"\",\"Задание с датой не удаляется\",\"\")", "check" => true, "on" => array("DELETE"))),
));
function BtMeta($t){ return $t == 500 ? $GLOBALS["META"] : null; }
function BtRecord($id){ return isset($GLOBALS["DB"][(int)$id]) ? $GLOBALS["DB"][(int)$id] : null; }
# Запрос проверки «видит» базу в том же соединении: станок в отпуске, если он в списке
$GLOBALS["VACATION"] = array();
function BtCorePort(){
    return array("meta" => __NAMESPACE__."\\BtMeta", "record" => __NAMESPACE__."\\BtRecord", "log" => __NAMESPACE__."\\BtLog", "warn" => __NAMESPACE__."\\BtWarn",
        "user" => function($r){ throw new Exception("нет пользователя"); },
        "check" => function($name, $params, $runAs){
            parse_str($params, $p);
            $st = isset($p["FR_Станок"]) ? $p["FR_Станок"] : "";
            return in_array($st, $GLOBALS["VACATION"], TRUE) ? array(array("v" => "Станок $st в отпуске")) : array();
        });
}
# Обработчик записи: пишет в базу (в открытой транзакции — откатываемо)
function ApplyOp($op, $id, $fields, $up = 0, &$rec = NULL){
    if(!empty($fields["fail"])) OpFail("отказ обработчика");
    $vals = array();
    foreach($fields as $k => $v) if(preg_match('/^t(\d+)$/', $k, $m)) $vals[(int)$m[1]] = (string)$v;
    if($op === "new"){
        $rec = $GLOBALS["NEXT_ID"]++;
        $GLOBALS["DB"][$rec] = array("id" => $rec, "type" => 500, "up" => 1, "val" => "З-$rec", "values" => $vals);
        $GLOBALS["BT_NEW_CREATED"] = TRUE;
    }
    elseif($op === "del")
        unset($GLOBALS["DB"][$id]);
    else
        $GLOBALS["DB"][$id]["values"] = $vals + $GLOBALS["DB"][$id]["values"];
    return "";
}
function OpFail($msg){ if(InBatchOp()) throw new IntegramOpError($msg); throw new ApiDump("exit: $msg"); }

$src = file_get_contents(__DIR__."/../index.php");
$code = "namespace Test5892;\nuse Exception;\nuse Throwable;\n";
foreach(array("Write_tx_begin", "Report_tx_commit", "Report_tx_rollback", "my_die", "InBatchOp", "BtSkipRequest", "BtChainFromRequest",
        "BtDrainWarnings", "BtHookBefore", "BtCheckAfter", "BtHookAfter", "BtDeleteDenial", "BatchRefs", "ApplyMBatch") as $fn)
    $code .= core_function($src, $fn);
eval($code);
# ApplyMBatch зовёт триггеры через function_exists("BtHookBefore") — имя проверяется в глобальном
# пространстве, поэтому там нужен его двойник (сам вызов уходит в Test5892\BtHookBefore)
eval('namespace { function BtHookBefore(...$a){ return \Test5892\BtHookBefore(...$a); } }');

function reset_db(){
    $GLOBALS["DB"] = array(
        1 => array("id" => 1, "type" => 500, "up" => 1, "val" => "З-1", "values" => array(502 => "С1", 504 => "100")),
        2 => array("id" => 2, "type" => 500, "up" => 1, "val" => "З-2", "values" => array(502 => "С2", 503 => "01.12.2026", 504 => "200")),
    );
    $GLOBALS["NEXT_ID"] = 100;
    $GLOBALS["TX"] = null;
    $GLOBALS["TX_LOG"] = array();
    $GLOBALS["FIRED"] = array();
    $GLOBALS["VACATION"] = array();
    $GLOBALS["LOG"] = array();
    unset($GLOBALS["REPORT_TX"], $GLOBALS["BATCH_OP"]);
    $_GET = $_POST = array();
}
# Одиночная команда так, как её выполняет index.php: BtHookBefore → обработчик → BtHookAfterWarn
function single($op, $id, $fields){
    try{
        $h = BtHookBefore($op, $id);
        $new = null;
        ApplyOp($op, $id, $fields, 1, $new);
        BtHookAfter($h, $op === "new" ? $new : null);
        return "ok";
    }
    catch(ApiDump $e){
        $j = json_decode($e->getMessage(), TRUE);
        return is_array($j) && isset($j[0]["error"]) ? $j[0]["error"] : $e->getMessage();
    }
}

reset_db();
eq(single("set", 1, array("t504" => "300")), "ok", "_m_set в пределах — записано");
eq($GLOBALS["DB"][1]["values"][504], "300", "_m_set: значение в базе");
eq($GLOBALS["TX_LOG"], array("BEGIN", "COMMIT"), "_m_set с проверками: одна транзакция, фиксация");
eq($GLOBALS["FIRED"], array("UPDATE:1"), "после фиксации триггеры записи запускаются");
ok(!isset($GLOBALS["REPORT_TX"]), "транзакция закрыта");

reset_db();
eq(single("set", 1, array("t504" => "450")), "Вал вне диапазона станка", "_m_set вне диапазона — ошибка с текстом проверки");
eq($GLOBALS["DB"][1]["values"][504], "100", "_m_set отказ: значение не изменилось (откат)");
eq($GLOBALS["TX_LOG"], array("BEGIN", "ROLLBACK"), "_m_set отказ: BEGIN, ROLLBACK");
eq($GLOBALS["FIRED"], array(), "_m_set отказ: триггеры не запускаются");

reset_db();
$GLOBALS["VACATION"] = array("С3");
eq(single("new", 500, array("t502" => "С3", "t504" => "10")), "Станок С3 в отпуске", "_m_new: запрос проверки видит новую запись и отказывает");
eq(array_keys($GLOBALS["DB"]), array(1, 2), "_m_new отказ: записи нет");
eq(single("new", 500, array("t502" => "С1", "t504" => "10")), "ok", "_m_new по допустимому станку — создано");
ok(isset($GLOBALS["DB"][100]), "_m_new: запись в базе");

reset_db();
eq(single("del", 2, array()), "Задание с датой не удаляется", "_m_del: проверка DELETE отказывает до удаления");
ok(isset($GLOBALS["DB"][2]), "_m_del отказ: запись на месте");
eq($GLOBALS["TX_LOG"], array(), "_m_del: проверка до удаления — без транзакции");
eq(single("del", 1, array()), "ok", "_m_del без даты — удалено");
ok(!isset($GLOBALS["DB"][1]), "_m_del: записи нет");

reset_db();
$_GET["client"] = "ai";
eq(single("set", 1, array("t504" => "999")), "Вал вне диапазона станка", "запись ИИ-агента (client=ai) проверку не обходит");
eq($GLOBALS["DB"][1]["values"][504], "100", "client=ai: откат");
eq(single("set", 1, array("t504" => "5")), "ok", "client=ai: допустимое значение записано");
eq($GLOBALS["FIRED"], array(), "client=ai: триггеры, как и раньше, не запускаются");

reset_db();
eq(single("set", 1, array("fail" => 1)), "exit: отказ обработчика", "отказ обработчика (exit) при открытой проверке");
eq($GLOBALS["REPORT_TX"], "check", "до завершения запроса транзакция открыта — её откатывает обработчик завершения");

# Запись триггера (BtCoreWrite): только проверки, без триггеров
reset_db();
$GLOBALS["BATCH_OP"] = TRUE;
$h = BtHookBefore("set", 1, TRUE);
ok($h && !$h["trig"] && $h["check"], "checkOnly: проверки есть, триггеров нет");
ApplyOp("set", 1, array("t504" => "999"));
$thrown = "";
try{ BtHookAfter($h); } catch(IntegramOpError $e){ $thrown = $e->getMessage(); }
eq($thrown, "Вал вне диапазона станка", "запись триггера с нарушением — исключение (BtWrite пишет его в журнал)");
eq($GLOBALS["DB"][1]["values"][504], "100", "запись триггера с нарушением откатилась");
unset($GLOBALS["BATCH_OP"]);

echo "4. _m_batch: без tx и с tx=1\n";
reset_db();
$out = ApplyMBatch(array(
    array("op" => "set", "id" => 1, "fields" => array("t504" => "300")),
    array("op" => "set", "id" => 2, "fields" => array("t504" => "900")),
    array("op" => "new", "id" => 500, "fields" => array("t502" => "С1", "t504" => "1")),
));
eq(array_map(function($r){ return $r["ok"]; }, $out["results"]), array(TRUE, FALSE, TRUE), "без tx: отказ одной операции, соседние выполнены");
eq($out["results"][1]["error"], "Вал вне диапазона станка", "без tx: у отказанной операции текст проверки");
eq(array($GLOBALS["DB"][1]["values"][504], $GLOBALS["DB"][2]["values"][504], isset($GLOBALS["DB"][100])), array("300", "200", TRUE), "без tx: 1 и 3 записаны, 2 откачена");
ok(!isset($out["rolledBack"]) && !isset($GLOBALS["REPORT_TX"]), "без tx: пакет не откатывается, транзакций не осталось");

reset_db();
$out = ApplyMBatch(array(
    array("op" => "set", "id" => 1, "fields" => array("fail" => 1)),
    array("op" => "set", "id" => 2, "fields" => array("t504" => "250")),
));
ok(!$out["results"][0]["ok"] && $out["results"][1]["ok"] && !isset($GLOBALS["REPORT_TX"]), "без tx: отказ обработчика (OpFail) закрывает транзакцию проверки своей операции");
eq($GLOBALS["DB"][2]["values"][504], "250", "без tx: следующая операция записана и зафиксирована");

reset_db();
$_GET["tx"] = "1";
$out = ApplyMBatch(array(
    array("op" => "set", "id" => 1, "fields" => array("t504" => "300")),
    array("op" => "new", "id" => 500, "fields" => array("t502" => "С1", "t504" => "1")),
    array("op" => "set", "id" => 2, "fields" => array("t504" => "900")),
    array("op" => "set", "id" => 1, "fields" => array("t504" => "5")),
));
eq(array_map(function($r){ return $r["ok"]; }, $out["results"]), array(FALSE, FALSE, FALSE, FALSE), "tx=1: отказ откатывает весь пакет — ни одной ok");
eq($out["results"][2]["error"], "Вал вне диапазона станка", "tx=1: у упавшей операции текст проверки");
ok(strpos($out["results"][0]["error"], "Откачена") === 0 && strpos($out["results"][3]["error"], "остановлен на операции 2") !== false, "tx=1: выполненные помечены откаченными, следующие не выполнялись", json_encode($out["results"], JSON_UNESCAPED_UNICODE));
eq(array($out["ok"], $out["failed"], $out["stopped"], $out["rolledBack"]), array(0, 4, 2, TRUE), "tx=1: сводка ok/failed/stopped/rolledBack");
eq(array($GLOBALS["DB"][1]["values"][504], $GLOBALS["DB"][2]["values"][504], isset($GLOBALS["DB"][100])), array("100", "200", FALSE), "tx=1: база как до пакета");
eq($GLOBALS["TX_LOG"], array("BEGIN", "ROLLBACK"), "tx=1: одна транзакция на пакет, откат");
ok(!isset($GLOBALS["REPORT_TX"]), "tx=1: транзакция закрыта");

reset_db();
$_POST["tx"] = "1";
$out = ApplyMBatch(array(
    array("op" => "set", "id" => 1, "fields" => array("t504" => "300")),
    array("op" => "new", "id" => 500, "fields" => array("t502" => "С1", "t504" => "1")),
));
ok($out["results"][0]["ok"] && $out["results"][1]["ok"] && !isset($out["rolledBack"]), "tx=1 без отказов: всё выполнено");
eq($GLOBALS["TX_LOG"], array("BEGIN", "COMMIT"), "tx=1 без отказов: одна фиксация на пакет (операции свои транзакции не открывают)");
eq(array($GLOBALS["DB"][1]["values"][504], isset($GLOBALS["DB"][100])), array("300", TRUE), "tx=1 без отказов: записи в базе");

reset_db();
$_GET["tx"] = "1";
$out = ApplyMBatch(array(
    array("op" => "set", "id" => 1, "fields" => array("t504" => "300")),
    array("op" => "set", "id" => 2, "fields" => array("fail" => 1)),
));
ok(!$out["results"][0]["ok"] && !empty($out["rolledBack"]) && $GLOBALS["DB"][1]["values"][504] === "100", "tx=1: любой отказ операции (не только проверки) откатывает пакет");

echo "5. _m_del_batch: BtDeleteDenial\n";
reset_db();
eq(BtDeleteDenial(2), "Задание с датой не удаляется", "запись с датой — отказ удаления");
eq(BtDeleteDenial(1), "", "запись без даты — удалять можно");

echo $failed ? "\nFAILED: $failed\n" : "\nALL PASSED\n";
exit($failed ? 1 : 0);
