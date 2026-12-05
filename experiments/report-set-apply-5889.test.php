<?php
# crm#5889: применение SET запроса — Report_set_plan / Report_set_apply (include/report_set.php).
# Ядро подменено заглушками, которые пишут журнал вызовов; проверяется, ЧТО и в каком порядке
# уходит в базу и что показывается в ответе запроса:
#   - тип операции по плану (новая запись, порядок, удаление, ссылка, значение);
#   - справочное значение создаётся один раз на значение без учёта регистра, ссылка получает его id;
#   - id новой записи-родителя доходит до её реквизитов;
#   - неизменённое значение не пишется, колонка с формулой по старому значению пишется всегда;
#   - мультиссылка раскладывается на записи-сиблинги.
#
# Запуск: php experiments/report-set-apply-5889.test.php
# Модуль исполняется в пространстве имён теста: заглушки (mysqli_fetch_array и др.) не спорят с расширениями PHP.
namespace SetApply5889;

# Предупреждения о неопределённых ключах — те же, что у ядра на боевом пути; в тесте они шум.
error_reporting(E_ERROR | E_PARSE);

$failures = 0;
function expect($cond, $name){
	global $failures;
	if($cond){ echo "PASS: $name\n"; } else { echo "FAIL: $name\n"; $failures++; }
}
function eq($got, $want, $name){
	$ok = $got === $want;
	expect($ok, $name.($ok ? "" : " — got ".json_encode($got, JSON_UNESCAPED_UNICODE)." want ".json_encode($want, JSON_UNESCAPED_UNICODE)));
}

define("REP_COL_FUNC", "col_func");
define("REP_HREFS", "hrefs");
$GLOBALS["z"] = "db";
$GLOBALS["NEXT_ID"] = 1000;
function trace($t){}
function J($s){ $GLOBALS["LOG"][] = $s; }
function Insert($up, $ord, $t, $val, $m){ $id = ++$GLOBALS["NEXT_ID"]; J("Insert $up $ord $t $val => $id"); return $id; }
function Insert_batch($up, $ord, $t, $val, $m){ J($up === "" ? "Flush" : "Batch $up $ord $t $val"); }
function Calc_Order($up, $t){ return 7; }
function Delete($id){ J("Delete $id"); }
function Exec_sql($sql, $m){ J($sql); }
function Update_Val($id, $val){ J("Val $id $val"); }
function Format_Val($typ, $val){ return $val; }
# Доводка записи по флагу (Report_set_created_finish): у типа нет реквизитов, проверок и триггеров
function mysqli_fetch_array($res){ return NULL; }
function FieldAttrsDefaultValue($attrs){ return ""; }
function Req_default_value($typ, $attrs){ return NULL; }
function Required_missing($typ, $req, $files, $isNew){ return array(); }
function BtHookBefore($op, $typ){ return NULL; }
function BtHookAfterWarn($h, $rec){ J("CREATE hooks $rec"); return ""; }

eval("namespace SetApply5889; ?>".file_get_contents(__DIR__."/../include/report_set.php"));

function run($set_update, $fields, $names, $data, $curLineOld = NULL, $dsRefs = array(), $new_id_needed = array()){
	global $blocks;
	$GLOBALS["LOG"] = array();
	$GLOBALS["NEXT_ID"] = 1000;
	$blocks = array("_data_col" => array(5 => $data));
	$GLOBALS["STORED_REPS"] = array(5 => array(REP_COL_FUNC => array(), "params" => array(), "ref_typ" => array(), "base_out" => array()), "parents" => array());
	$ops = Report_set_plan($set_update, $fields);
	Report_set_apply(5, $set_update, $ops, $names, $curLineOld, $dsRefs, $new_id_needed);
	return array("ops" => array_map(function($o){ return $o["op"].":".$o["key"].(isset($o["i"]) ? ":".$o["i"] : ""); }, $ops)
		, "log" => $GLOBALS["LOG"], "data" => $blocks["_data_col"][5], "new" => $new_id_needed);
}

# 1. Типы операций и порядок: колонка за колонкой, строки в порядке подготовки
$r = run(array(
	"a" => array("id" => array(11 => 0, 12 => 1, 13 => 2), "val" => array(0 => "x", 1 => "y"), "t" => array(2 => 40), "delete" => array(1 => "")),
	"b" => array("id" => array(21 => 0), "val" => array(0 => "3")),
), array("a" => "a1.val", "b" => "b1.ord"), array("a" => "A", "b" => "B"),
	array("A" => array("old", "y", "r-old"), "B" => array("1")), NULL, array(40 => "r-new"));
eq($r["ops"], array("column:a", "val:a:11", "delete:a:12", "ref:a:13", "column:b", "ord:b:21"), "план: типы и порядок операций");
eq($r["log"], array("Val 11 x", "Delete 12", "UPDATE db SET t=40 WHERE id=13", "UPDATE db SET ord=3 WHERE id=21"), "запись в базу по плану");
eq($r["data"]["A"], array("x", "", "r-new"), "ответ показывает новые значения");

# 2. Неизменённое значение не пишется; колонка с формулой по старому значению — пишется
$set = array("a" => array("id" => array(11 => 0), "val" => array(0 => "same")));
$r = run($set, array("a" => "a1.val"), array("a" => "A"), array("A" => array("same")));
eq($r["log"], array(), "значение не изменилось — записи нет");
$r = run($set, array("a" => "a1.val"), array("a" => "A"), array("A" => array("same")), array("a" => "old"));
eq($r["log"], array("Val 11 same"), "формула по старому значению — запись всегда");

# 3. Справочное значение: одно на значение без учёта регистра, ссылки получают настоящий id
$r = run(array("a" => array(
	"id" => array(11 => 0, 12 => 1),
	"t" => array(0 => -1, 1 => -2),
	"tListPending" => array(0 => array(-1 => array("refOrig" => 99, "val" => "Чёрный")), 1 => array(-2 => array("refOrig" => 99, "val" => "чёрный"))),
)), array("a" => "a1.val"), array("a" => "A"), array("A" => array("", "")), NULL, array(-1 => "Чёрный", -2 => "чёрный"));
eq($r["log"], array("Insert 1 1 99 Чёрный => 1001", "UPDATE db SET t=1001 WHERE id=11", "UPDATE db SET t=1001 WHERE id=12"), "справочное значение создано один раз, отрицательный id не записан");
eq($r["data"]["A"], array("Чёрный", "Чёрный"), "ответ показывает созданное значение");

# 4. Новая запись-родитель и её реквизит: реквизит встаёт под id родителя
$r = run(array(
	"m" => array("id" => array("n1" => 0), "val" => array(0 => "Новая"), "t" => array(0 => 30), "up" => array(0 => 1), "ord" => array(0 => 0), "new_id" => array(0 => "n1")),
	"q" => array("id" => array("n2" => 0), "val" => array(0 => "5"), "t" => array(0 => 31), "up" => array(0 => "m_n1"), "ord" => array(0 => 1)),
), array("m" => "m1.val", "q" => "q1.val"), array("m" => "M", "q" => "Q"), array("M" => array(""), "Q" => array("")), NULL, array(), array("m_n1" => ""));
eq($r["log"], array("Insert 1 7 30 Новая => 1001", "Flush", "Batch 1001 1 31 5", "Flush"), "реквизит новой записи встаёт под её id");
eq($r["new"], array("m_n1" => 1001), "id новой записи сохранён для реквизитов");
eq($r["data"], array("M" => array("Новая"), "Q" => array("5")), "ответ показывает созданные значения");

# 5. Мультиссылка в новой записи: первая цель — в записи, остальные — сиблинги
$r = run(array("a" => array("id" => array("n" => 0), "val" => array(0 => "88"), "t" => array(0 => 41), "tList" => array(0 => array(41, 42, 43)), "up" => array(0 => 9), "ord" => array(0 => 2))),
	array("a" => "a1.val"), array("a" => "A"), array("A" => array("")));
eq($r["log"], array("Batch 9 2 41 88", "Batch 9 7 42 88", "Batch 9 8 43 88", "Flush"), "мультиссылка: сиблинги со своим порядком");

# 6. Новая запись связанной таблицы (#5889, шаг 6): своя на исходную и ссылка по реквизиту JOIN
$linked = function($links){
	return run(array("c" => array("id" => array("L41" => 0, "L42" => 1), "val" => array(0 => "Новый", 1 => "Новый"),
		"t" => array(0 => 30, 1 => 30), "up" => array(0 => 1, 1 => 1), "ord" => array(0 => 1, 1 => 1),
		"new_id" => array(0 => "L41", 1 => "L42"), "link" => $links)),
		array("c" => "c1.val"), array("c" => "C"), array("C" => array("", "")));
};
$r = $linked(array(0 => array("dir" => "out", "req" => 77, "src" => 41, "auto" => TRUE), 1 => array("dir" => "out", "req" => 77, "src" => 42, "auto" => TRUE)));
$fin = function($rec){ return array("SELECT a.id", "SELECT t, val FROM db WHERE up=$rec", "CREATE hooks $rec"); };
$short = function($log){ return array_map(function($l){ return strpos($l, "SELECT a.id") === 0 ? "SELECT a.id" : $l; }, $log); };
eq($short($r["log"]), array_merge(array("Insert 1 1 30 Новый => 1001", "Insert 41 1 1001 77 => 1002", "Flush", "Insert 1 1 30 Новый => 1003", "Insert 42 1 1003 77 => 1004", "Flush"),
	$fin(1001), $fin(1003)),
	"исходная → связанная: ссылка у исходной на новую; новые записи — как _m_new (решение 6)");
$r = $linked(array(0 => array("dir" => "in", "req" => 78, "src" => 41, "auto" => TRUE)));
eq($short($r["log"]), array_merge(array("Insert 1 1 30 Новый => 1001", "Insert 1001 1 41 78 => 1002", "Flush", "Batch 1 1 30 Новый", "Flush"), $fin(1001)),
	"связанная → исходная: ссылка у новой на исходную; строка без связи — как раньше, без доводки");
$r = $linked(array(0 => array("dir" => "in", "req" => 78, "src" => 41, "auto" => FALSE)));
eq(array_slice($r["log"], 0, 2), array("Insert 1 1 30 Новый => 1001", "Flush"), "ссылку ставит явная колонка — своей ссылки нет");

echo $failures ? "\n$failures FAILED\n" : "\nALL PASSED\n";
exit($failures ? 1 : 0);
