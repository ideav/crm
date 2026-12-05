<?php
# crm#5889, решение 6: запись, которую создаёт запрос с флагом (LinkCreated — запись связанной
# таблицы, CreateIfEmpty — запись на пустой выборке), проходит то же, что запись _m_new:
#   - незаполненные реквизиты получают значения по умолчанию (атрибут default реквизита);
#     заполненные запросом не трогаются; ссылка по умолчанию — только id;
#   - обязательные реквизиты: не заполнены — отказ (my_die), проверки и триггеры не идут;
#   - проверки и триггеры CREATE колонок-кнопок: BtHookBefore("new", тип) и BtHookAfterWarn(..., запись).
# Права не проверяются: грант на запрос и есть разрешение (решение 8).
# Функция Report_set_created_finish (include/report_set.php) исполняется в пространстве имён теста,
# обращения к базе и ядру — заглушки с журналом.
#
# Запуск: php experiments/report-set-created-5889.test.php
namespace SetCreated5889;

error_reporting(E_ERROR | E_PARSE);

$GLOBALS["failures"] = 0;
function eq($got, $want, $name){
	if($got === $want) echo "PASS: $name\n";
	else{
		echo "FAIL: $name — got ".json_encode($got, JSON_UNESCAPED_UNICODE)." want ".json_encode($want, JSON_UNESCAPED_UNICODE)."\n";
		$GLOBALS["failures"]++;
	}
}

$GLOBALS["z"] = "db";
define("REP_COL_SET", 132);
function trace($t){}
# База: метаданные типа (META) и строки созданной записи (ROWS)
function Exec_sql($sql, $m){
	if(strpos($m, "Reqs of the type") === 0)
		$GLOBALS["CUR"] = $GLOBALS["META"];
	elseif(strpos($m, "Reqs of the record") === 0)
		$GLOBALS["CUR"] = $GLOBALS["ROWS"];
	else
		$GLOBALS["CUR"] = array();
	return $m;
}
function mysqli_fetch_array($res){ return array_shift($GLOBALS["CUR"]); }
function Insert($up, $ord, $t, $v, $m){ $GLOBALS["LOG"][] = "Insert $up $t $v"; return 0; }
function Format_Val($t, $v){ return $v; }
function FieldAttrsDefaultValue($attrs){ $a = json_decode((string)$attrs, TRUE); return isset($a["default"]) ? (string)$a["default"] : ""; }
function Req_default_value($typ, $attrs){ return $attrs === "Нет" ? NULL : $attrs; }	# NULL — несколько значений, пропуск
function Required_missing($typ, $req, $files, $isNew){
	$m = array();
	foreach($GLOBALS["REQUIRED"] as $k)
		if(!isset($req["t$k"]) || !strlen((string)$req["t$k"]))
			$m[] = "R$k (t$k)";
	return $m;
}
function t9n($s){ return preg_replace("/^\[RU\](.*)\[EN\].*$/s", "$1", $s); }
class Died extends \Exception {}
function my_die($m, $status = ""){ $GLOBALS["LOG"][] = "die $m"; throw new Died($m); }
function BtHookBefore($op, $typ){ $GLOBALS["LOG"][] = "before $op $typ"; return array("type" => $typ); }
function BtHookAfterWarn($h, $rec){ $GLOBALS["LOG"][] = "after ".$h["type"]." $rec"; return ""; }

eval("namespace SetCreated5889; ?>".file_get_contents(__DIR__."/../include/report_set.php"));

# Тип 30: 31 — текст с default, 32 — текст без default, 33 — ссылка (на тип 99) с default 501,
# 34 — текст с default, уже заполнен запросом, 35 — ссылка с default-текстом (не id),
# 36 — кнопка с default, 37 — default с несколькими значениями
$m = function($id, $attrs, $ref = NULL, $base = 3){ return array("id" => $id, "attrs" => $attrs, "ref_id" => $ref, "base_typ" => $base); };
$GLOBALS["BUTTON_BASE"] = 77;
$GLOBALS["REV_BT"] = array(77 => "BUTTON", 3 => "SHORT");
$meta = array($m(31, '{"default":"Новый"}'), $m(32, ""), $m(33, '{"default":"501"}', 99), $m(34, '{"default":"X"}'),
	$m(35, '{"default":"Москва"}', 99), $m(36, '{"default":"1"}', NULL, 77), $m(37, '{"default":"Нет"}'));
$run = function($rows, $required = array()) use ($meta){
	$GLOBALS["META"] = $meta;
	$GLOBALS["ROWS"] = $rows;
	$GLOBALS["REQUIRED"] = $required;
	$GLOBALS["LOG"] = array();
	try{ Report_set_created_finish(30, 900); }
	catch(Died $e){}
	return $GLOBALS["LOG"];
};

eq($run(array(array("t" => 34, "val" => "есть"))), array(
	"Insert 900 31 Новый", "Insert 900 501 33",
	"before new 30", "after 30 900"), "умолчания незаполненных: текст, ссылка по id; заполненное, кнопка, не id — нет; затем проверки и триггеры CREATE");
eq($run(array(array("t" => 501, "val" => "33"), array("t" => 31, "val" => "Своё"), array("t" => 34, "val" => "есть"))), array(
	"before new 30", "after 30 900"), "ссылка и тексты заполнены запросом — умолчаний нет");
eq($run(array(array("t" => 34, "val" => "есть")), array(32)), array(
	"Insert 900 31 Новый", "Insert 900 501 33", "die Не заполнены обязательные поля: R32 (t32)"),
	"обязательный не заполнен — отказ, проверки и триггеры не идут");
eq($run(array(), array(31, 33)), array(
	"Insert 900 31 Новый", "Insert 900 501 33", "Insert 900 34 X", "before new 30", "after 30 900"),
	"обязательные заполнены умолчаниями — отказа нет");

# Запись пустой выборки: умолчания сразу, проверки и триггеры — когда повторная выборка её нашла
$GLOBALS["META"] = $meta; $GLOBALS["ROWS"] = array(); $GLOBALS["REQUIRED"] = array(); $GLOBALS["LOG"] = array();
Report_set_created_finish(30, 900, FALSE);
eq($GLOBALS["LOG"], array("Insert 900 31 Новый", "Insert 900 501 33", "Insert 900 34 X"), "без хуков: только умолчания");
$GLOBALS["LOG"] = array();
$GLOBALS["STORED_REPS"][7]["EMPTY_CREATED"] = array(30, 900);
Report_set_empty_hooks(7);
Report_set_empty_hooks(7);
eq($GLOBALS["LOG"], array("before new 30", "after 30 900"), "хуки записи пустой выборки — один раз");
Report_set_empty_hooks(8);
eq(count($GLOBALS["LOG"]), 2, "запрос без созданной записи — хуков нет");

echo $GLOBALS["failures"] ? "\n".$GLOBALS["failures"]." FAILED\n" : "\nALL PASSED\n";
exit($GLOBALS["failures"] ? 1 : 0);
