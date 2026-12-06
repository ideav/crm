<?php
# #5889, шаг 5: режим «только выборка» для вложенного исполнения запроса.
# Report_set_commits — одно условие «вызов применяет изменения» (заголовок «Выполнено», применение
# SET, InTransaction); Report_select_only — исполнение запроса, которое только читает; BtCheckQuery
# (проверка перед записью, crm#5892) идёт через него.
#
# Report_set_commits/Report_select_only берутся из include/report_set.php, BtCheckQuery,
# Report_tx_begin/Report_tx_commit, Boolean_Store_Val — из index.php как есть, и исполняются в
# пространстве имён Test5889ro. Compile_Report — заглушка, которая делает то же, что ядро на пути
# к записи: загружает параметры запроса, открывает транзакцию Report_tx_begin, пишет строку, если
# вызов применяет изменения, и кладёт выборку в $blocks["_data_col"].
#
# Прогон: php -d extension=pdo_sqlite experiments/report-select-only-5889.test.php (pdo_sqlite есть в php CI)
# Отказ — только exit(1).

namespace Test5889ro;

function extract_function_source($source, $name){
    $start = strpos($source, "function ".$name."(");
    if($start === false) throw new \Exception("not found: ".$name);
    $brace = strpos($source, "{", $start);
    $depth = 0; $len = strlen($source);
    for($i = $brace; $i < $len; $i++){
        if($source[$i] === "{") $depth++;
        elseif($source[$i] === "}"){ $depth--; if($depth === 0) return substr($source, $start, $i - $start + 1); }
    }
    throw new \Exception("not closed: ".$name);
}

# ---- поддельный mysqli поверх SQLite ----------------------------------------------------
$GLOBALS["PDO"] = new \PDO("sqlite::memory:");
$GLOBALS["PDO"]->exec("CREATE TABLE z (id INTEGER PRIMARY KEY AUTOINCREMENT, up INTEGER, ord INTEGER, t INTEGER, val TEXT)");
$GLOBALS["TX_LOG"] = array();
function mysqli_begin_transaction($c){ $GLOBALS["TX_LOG"][] = "BEGIN"; return $GLOBALS["PDO"]->beginTransaction(); }
function mysqli_commit($c){ $GLOBALS["TX_LOG"][] = "COMMIT"; return $GLOBALS["PDO"]->commit(); }
function mysqli_rollback($c){ $GLOBALS["TX_LOG"][] = "ROLLBACK"; return $GLOBALS["PDO"]->rollBack(); }
function mysqli_error($c){ return implode(" ", $GLOBALS["PDO"]->errorInfo()); }
function Exec_sql($sql, $msg){ return $sql; }   # BtCheckQuery ищет id запроса по имени
function mysqli_fetch_array($res){ return preg_match("/val='([^']*)'/", $res, $m) && isset($GLOBALS["REPS_BY_NAME"][$m[1]])
    ? array("id" => $GLOBALS["REPS_BY_NAME"][$m[1]]) : NULL; }
function BtAsUser($runAs, $fn){ return $fn(); }
function trace($t){}
function die_info($m){ throw new \Exception("die_info: ".$m); }
define("REP_COL_SET", 132);
define("REPORT", 22);
$GLOBALS["connection"] = null;
$GLOBALS["z"] = "z";

# Запросы базы: параметры (rep_params) и выборка. Заглушка ядра.
$GLOBALS["REPS"] = array();
$GLOBALS["SEEN"] = array();
function Compile_Report($id, $block, $exe = TRUE, $check = FALSE){
    $rep = $GLOBALS["REPS"][$id];
    $GLOBALS["SEEN"][] = array("id" => $id, "request" => $_REQUEST, "fresh" => !isset($GLOBALS["STORED_REPS"][$id]),
        "select_only" => !empty($GLOBALS["REPORT_SELECT_ONLY"]));
    $GLOBALS["STORED_REPS"][$id] = array("rep_params" => $rep["params"], REP_COL_SET => array(1 => "[THIS]+1"));
    echo "<table>вывод запроса $id</table>";
    if(isset($rep["inner"]))   # запрос внутри запроса (значение по умолчанию, блок)
        Compile_Report($rep["inner"], "inner");
    Report_tx_begin($id);
    if(applies($id))
        $GLOBALS["PDO"]->exec("INSERT INTO z (up, ord, t, val) VALUES (1, 1, 3, 'set$id')");
    if(isset($rep["fail"]))
        throw new \Exception($rep["fail"]);
    $GLOBALS["blocks"]["_data_col"][$id] = $rep["data"];
    Report_tx_commit($id);
}
function written($id){ return (int)$GLOBALS["PDO"]->query("SELECT COUNT(*) FROM z WHERE val='set$id'")->fetchColumn(); }

require_once __DIR__."/../include/ws_push.php";   # Report_tx_commit сообщает о транзакции Ws_tx_end
$source = file_get_contents(__DIR__."/../index.php");
$code = "namespace Test5889ro;\n";
foreach(array("Boolean_Store_Val", "Report_tx_begin", "Report_tx_commit", "BtCheckQuery") as $fn){
    try{ $code .= extract_function_source($source, $fn)."\n"; }
    catch(\Exception $e){ fwrite(STDERR, "FAIL: ".$e->getMessage()." — в index.php нет функции\n"); exit(1); }
}
$setSource = file_get_contents(__DIR__."/../include/report_set.php");
foreach(array("Report_set_commits", "Report_select_only") as $fn){
    try{ $code .= extract_function_source($setSource, $fn)."\n"; }
    catch(\Exception $e){ echo "FAIL - include/report_set.php: нет функции $fn\n"; }
}
eval($code);
# Условие применения SET в ядре; в ядре без Report_set_commits оно было встроено в Compile_Report
# дословно этим выражением — так тот же тест показывает поведение старого ядра.
function applies($id){ return function_exists(__NAMESPACE__."\Report_set_commits") ? Report_set_commits($id)
    : (isset($_REQUEST["confirmed"]) || isset($GLOBALS["STORED_REPS"][$id]["rep_params"]["EXECUTE"])); }
function Report_set_commits_or_absent($id){ return function_exists(__NAMESPACE__."\\Report_set_commits") ? Report_set_commits($id) : NULL; }

$fails = 0;
function ok($cond, $msg){
    global $fails;
    if($cond) echo "ok   - $msg\n";
    else { echo "FAIL - $msg\n"; $fails++; }
}
function reset_state(){
    $_REQUEST = array();
    $GLOBALS["STORED_REPS"] = array();
    $GLOBALS["blocks"] = array();
    $GLOBALS["SEEN"] = array();
    $GLOBALS["TX_LOG"] = array();
    unset($GLOBALS["REPORT_SELECT_ONLY"], $GLOBALS["REPORT_TX"], $GLOBALS["BATCH_OP"]);
}

$GLOBALS["REPS"] = array(
    201 => array("params" => array("EXECUTE" => "1", "InTransaction" => "1"), "data" => array("c1" => array("да", "нет"))),
    202 => array("params" => array(), "data" => array("c1" => array("42"))),
    203 => array("params" => array("EXECUTE" => "1"), "inner" => 204, "data" => array("c1" => array("x"))),
    204 => array("params" => array("EXECUTE" => "1"), "data" => array("c1" => array("y"))),
    205 => array("params" => array("EXECUTE" => "1"), "fail" => "ошибка SQL", "data" => array()),
);
$GLOBALS["REPS_BY_NAME"] = array("Проверка" => 201, "Чистая" => 202);

# 1. Проверка перед записью (BtCheckQuery) запросом с EXECUTE и InTransaction только читает
reset_state();
$_REQUEST = array("confirmed" => "1", "внешний" => "1");
$GLOBALS["STORED_REPS"][201] = array("last_res" => array("c1" => array("из кеша")));
$res = BtCheckQuery("Проверка", "FR_a=1&confirmed=1&RECORD_COUNT=1", "");
ok($res === array(array("v" => "да")), "проверка: ответ — первый столбец первой строки выборки");
ok(written(201) === 0, "проверка запросом с EXECUTE: SET не применён");
ok($GLOBALS["TX_LOG"] === array(), "проверка запросом с InTransaction: транзакция не открыта");
ok($GLOBALS["SEEN"][0]["request"] === array("FR_a" => "1"), "проверка: confirmed и RECORD_COUNT из параметров отброшены");
ok($GLOBALS["SEEN"][0]["fresh"], "проверка: выборка не берётся из кеша вызвавшего");
ok($_REQUEST === array("confirmed" => "1", "внешний" => "1"), "после проверки параметры вызвавшего на месте");
ok($GLOBALS["STORED_REPS"][201] === array("last_res" => array("c1" => array("из кеша"))), "после проверки состояние запроса вызвавшего на месте");
ok(!isset($GLOBALS["REPORT_SELECT_ONLY"]) && !isset($GLOBALS["BATCH_OP"]), "после проверки признаки режима сняты");
ok(Report_set_commits_or_absent(999) === TRUE, "после проверки confirmed вызвавшего снова применяет изменения");

# 2. Вне режима условие прежнее: confirmed или EXECUTE
reset_state();
$GLOBALS["STORED_REPS"][301]["rep_params"] = array("EXECUTE" => "1");
$GLOBALS["STORED_REPS"][302]["rep_params"] = array();
ok(Report_set_commits_or_absent(301) === TRUE, "EXECUTE: изменения применяются");
ok(Report_set_commits_or_absent(302) === FALSE, "без EXECUTE и confirmed — превью");
$_REQUEST["confirmed"] = "";
ok(Report_set_commits_or_absent(302) === TRUE, "confirmed: изменения применяются");
ok(Report_set_commits_or_absent(303) === TRUE, "confirmed у запроса без rep_params: применяются, без предупреждений");

# 3. Вложенный запрос с EXECUTE внутри «только выборки» тоже только читает; вне режима — пишет
reset_state();
Report_select_only(203, array(), "b");
ok(written(203) === 0 && written(204) === 0, "только выборка: ни внешний, ни вложенный запрос с EXECUTE не пишут");
ok($GLOBALS["SEEN"][1]["select_only"] === TRUE, "вложенный запрос видит режим «только выборка»");
reset_state();
ob_start(); Compile_Report(203, "b"); ob_end_clean();
ok(written(203) === 1 && written(204) === 1, "обычный вызов: оба запроса с EXECUTE применяют SET");

# 4. Вложенная «только выборка» не снимает режим внешней
reset_state();
$GLOBALS["REPS"][206] = array("params" => array("EXECUTE" => "1"), "data" => array("c1" => array("z")));
$GLOBALS["STORED_REPS"][207]["rep_params"] = array("EXECUTE" => "1");
ob_start();
$GLOBALS["REPORT_SELECT_ONLY"] = 1;   # внешняя «только выборка» уже идёт
$cols = Report_select_only(206, array(), "i");
$still = !empty($GLOBALS["REPORT_SELECT_ONLY"]) && Report_set_commits_or_absent(207) === FALSE;
ob_end_clean();
ok($cols === array("c1" => array("z")), "вложенная только выборка: ответ — выборка");
ok($still, "после вложенной режим внешней сохранён");
unset($GLOBALS["REPORT_SELECT_ONLY"]);

# 5. Ошибка внутри: состояние возвращено, ошибка не проглочена, вывод отброшен
reset_state();
$_REQUEST = array("p" => "1");
$GLOBALS["STORED_REPS"][205] = array("last_res" => array("c1" => array("старое")));
ob_start();
$thrown = FALSE;
try{ Report_select_only(205, array(), "e"); }
catch(\Exception $e){ $thrown = $e->getMessage() === "ошибка SQL"; }
$out = ob_get_clean();
ok($thrown, "ошибка запроса доходит до вызвавшего");
ok($out === "", "вывод вложенного запроса отброшен");
ok($_REQUEST === array("p" => "1") && $GLOBALS["STORED_REPS"][205] === array("last_res" => array("c1" => array("старое"))),
    "после ошибки параметры и состояние запроса вызвавшего на месте");
ok(!isset($GLOBALS["REPORT_SELECT_ONLY"]), "после ошибки режим снят");
ok(written(205) === 0, "запрос с ошибкой ничего не записал");

if($fails){ fwrite(STDERR, "$fails проверок упало\n"); exit(1); }
echo "Все проверки #5889 (только выборка) прошли\n";
