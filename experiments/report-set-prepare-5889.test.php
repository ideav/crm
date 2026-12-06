<?php
# crm#5889: подготовка SET запроса — Report_set_value / Report_set_target / Report_set_ref
# (include/report_set.php). Модуль исполняется в пространстве имён теста, чтобы обращения к базе
# (Exec_sql, mysqli_fetch_array) шли в заглушки со справочником в памяти. Проверяется:
#   - значение из формулы: [THIS], substring([THIS],…), поле ответа CURL, иначе — значение из SQL;
#   - цель: существующая запись; новая — под записью выборки, под 1, под записью, которую создаёт
#     соседняя SET-колонка (её id ждут), или «родителя пока нет»;
#   - новая запись связанной таблицы: своя на исходную запись ("L<id>") и ссылка в нужную сторону,
#     или причина не создавать (связь неоднозначна, нет исходной, у исходной уже есть ссылка,
#     ссылку задаёт явная SET-колонка реквизита исходной);
#   - ссылка: id справочника, слова мультиссылки — найденные и новые (placeholder < 0), один поиск
#     на слово без учёта регистра.
#
# Запуск: php experiments/report-set-prepare-5889.test.php
namespace SetPrepare5889;

error_reporting(E_ERROR | E_PARSE);

$GLOBALS["failures"] = 0;
function eq($got, $want, $name){
	$ok = $got === $want;
	if($ok) echo "PASS: $name\n";
	else{
		echo "FAIL: $name — got ".json_encode($got, JSON_UNESCAPED_UNICODE)." want ".json_encode($want, JSON_UNESCAPED_UNICODE)."\n";
		$GLOBALS["failures"]++;
	}
}

# Справочник: тип 99, записи id => val
$GLOBALS["REF"] = array(501 => "Москва", 502 => "Тверь");
$GLOBALS["z"] = "db";
define("REP_COL_SET", 132);
function trace($t){}
function Exec_sql($sql, $m){ $GLOBALS["SQL"][] = $m; return $sql; }
function mysqli_fetch_array($sql){
	if(preg_match("/WHERE up=(\d+) AND val='(\d+)' LIMIT 1/", $sql, $m))	# ссылка исходной записи
		return isset($GLOBALS["SRC_LINKS"][$m[1]][$m[2]]) ? array("id" => 1) : NULL;
	if(preg_match("/t=99 AND up>0 AND id=(\d+)/", $sql, $m))
		return isset($GLOBALS["REF"][$m[1]]) ? array("val" => $GLOBALS["REF"][$m[1]]) : NULL;
	if(preg_match("/t=99 AND up>0 AND val='(.*)' LIMIT 1/", $sql, $m))
		foreach($GLOBALS["REF"] as $id => $v)
			if(mb_strtolower($v) === mb_strtolower(stripslashes($m[1])))	# сравнение MySQL без учёта регистра
				return array("id" => (string)$id, "val" => $v);
	return NULL;
}
function getJsonVal($k, $json){ $a = json_decode($json, TRUE); return $a[$k]; }
function Boolean_Store_Val($v){ $b = strtolower(trim((string)$v)); return $b === "" ? "" : (in_array($b, array("-1", "0", "false"), TRUE) ? "-1" : "1"); }

eval("namespace SetPrepare5889; ?>".file_get_contents(__DIR__."/../include/report_set.php"));

# Отчёт 5: колонка c — показанное значение «Привет, мир», SET-колонки a (тип 30), r (ссылка, тип 40)
function reps(){
	global $blocks;
	$blocks = array("_data_col" => array(5 => array("C" => array("x", "Привет, мир"))));
	$GLOBALS["STORED_REPS"] = array(5 => array(
		"head" => array("a" => "C"),
		"types" => array("a" => 30, "b" => 31, "s" => 32, "r" => 40, "m" => 33),
		"PARENT" => array(32 => "p"),
		"ref_typ" => array(40 => 99),
	), "parents" => array(31 => 30, 33 => 34));
}

# 1. Значение
reps();
$val = function($setVal, $curl = NULL){ $row = array("ua" => "из SQL"); Report_set_value(5, "a", $setVal, $row, $curl); return $row["ua"]; };
eq($val("[THIS]"), "Привет, мир", "[THIS] — показанное значение колонки");
eq($val("substring([THIS],8)"), "мир", "substring([THIS],с)");
eq($val("substring([THIS],0,6)"), "Привет", "substring([THIS],с,длина)");
eq($val("'CURL.city'", '{"city":"Тверь"}'), "Тверь", "поле ответа CURL");
eq($val("'CURL.city'"), "из SQL", "CURL без ответа — значение из SQL");
eq($val("[a]+1"), "из SQL", "прочая формула — значение из SQL");

# 2. Цель
reps();
$su = NULL; $need = NULL;
eq(Report_set_target(5, "a", array("ia" => 77), 0, $su, $need), array(77, FALSE, 30, NULL, NULL, NULL), "существующая запись");
eq($su, NULL, "существующая запись — план не тронут");
eq(Report_set_target(5, "a", array("ia" => 0), 3, $su, $need), array(1, TRUE, 30, 1, 1, NULL), "новая независимая — под 1");
eq($su, array("a" => array("new_id" => array(3 => 1))), "новая — ключ для реквизитов");
$su = NULL;
eq(Report_set_target(5, "b", array("ib" => 0, "i30" => 12), 0, $su, $need), array(12, TRUE, 31, 12, 1, NULL), "новый реквизит — под записью выборки");
eq(Report_set_target(5, "s", array("is" => 0, "ip" => 8), 0, $su, $need), array(8, TRUE, 32, 8, 0, NULL), "новый элемент массива — порядок вычислить");
$su = array("a" => array("t" => array(2 => 30), "new_id" => array(2 => 1)));
eq(Report_set_target(5, "b", array("ib" => 0, "i30" => 0), 2, $su, $need), array("a_1", TRUE, 31, "a_1", 1, NULL), "реквизит записи, которую создаёт соседняя колонка");
eq($need, array("a_1" => ""), "id создаваемой записи ждут");
$su = NULL; $need = NULL;
eq(Report_set_target(5, "m", array("im" => 0, "i34" => 0), 0, $su, $need), NULL, "родителя нет — строку позже");
eq(array($su, $need), array(NULL, NULL), "родителя нет — план не тронут");

# 2а. Связанная таблица (шаг 6): колонка a — главная колонка связанной таблицы
$link = function($l, $extra = array()){
	reps();
	$GLOBALS["STORED_REPS"][5]["LINK_KEY"]["a"] = $l;
	$GLOBALS["STORED_REPS"][5][REP_COL_SET] = array("a" => "'x'");
	foreach($extra as $k => $v)
		$GLOBALS["STORED_REPS"][5][$k] = $v + $GLOBALS["STORED_REPS"][5][$k];
};
$out = array("dir" => "out", "req" => 1132, "src" => "a1100.id");
$su = NULL; $need = NULL; $GLOBALS["SRC_LINKS"] = array(4001 => array(1132 => TRUE));
$link($out);
eq(Report_set_target(5, "a", array("ia" => 0, "sa" => "4101"), 3, $su, $need),
	array("L4101", TRUE, 30, 1, 1, array("dir" => "out", "req" => 1132, "src" => 4101, "auto" => TRUE)), "связанная: своя запись на исходную, ссылка у исходной");
eq($su, array("a" => array("new_id" => array(3 => "L4101"))), "связанная: ключ новой записи — по исходной");
$su = NULL;
eq(Report_set_target(5, "a", array("ia" => 0, "sa" => "4001"), 0, $su, $need),
	"у записи #4001 уже есть ссылка, связанная запись не проходит фильтры запроса", "связанная: у исходной уже есть ссылка — не создавать");
eq(Report_set_target(5, "a", array("ia" => 0, "sa" => NULL), 0, $su, $need), "нет исходной записи", "связанная: исходной нет — не создавать");
eq($su, NULL, "связанная: не создаётся — план не тронут");
$GLOBALS["MULTI"] = array(1132 => 1130);
eq(Report_set_target(5, "a", array("ia" => 0, "sa" => "4001"), 0, $su, $need)[5]["src"], 4001, "связанная: мультиссылка — ещё одна ссылка у исходной");
unset($GLOBALS["MULTI"]); $su = NULL;
$link($out, array("types" => array("k" => 1132), "head" => array("k" => "Клиент"), REP_COL_SET => array("k" => "'Бета'")));
eq(Report_set_target(5, "a", array("ia" => 0, "sa" => "4101"), 0, $su, $need), "ссылку задаёт колонка «Клиент»", "связанная: ссылку исходной задаёт явная колонка — не создавать");
$link(array("dir" => "in", "req" => 1152, "src" => "a1100.id"), array("types" => array("k" => 1152), REP_COL_SET => array("k" => "a1100.id")));
eq(Report_set_target(5, "a", array("ia" => 0, "sa" => "4101"), 0, $su, $need)[5],
	array("dir" => "in", "req" => 1152, "src" => 4101, "auto" => FALSE), "связанная → исходная с явной колонкой: запись создаётся, ссылку ставит колонка");
$su = NULL;
$link(array("dir" => "out", "req" => 1135, "src" => "a1100.id", "skip" => "между таблицами несколько ссылок, связь неоднозначна"));
eq(Report_set_target(5, "a", array("ia" => 0, "sa" => "4101"), 0, $su, $need), "между таблицами несколько ссылок, связь неоднозначна", "связанная: неоднозначная связь — не создавать");
$link($out);
eq(Report_set_target(5, "a", array("ia" => 9, "sa" => "4101"), 0, $su, $need), array(9, FALSE, 30, NULL, NULL, NULL), "связанная: запись есть — обычное обновление");
$su = NULL; $need = NULL;

# 2б. Автоссылка — по флагу запроса LinkCreated (решение владельца 05.12: «флаг»). Без флага сборка
# JOIN связь не запоминает: SET создаёт запись связанной таблицы как раньше, up=1 без ссылки.
$joinFor = function($flag){
	reps();
	if($flag !== NULL)
		$GLOBALS["STORED_REPS"][5]["rep_params"]["LinkCreated"] = $flag;
	Report_set_link_join(5, "a1130", "out", 1132, "a1100.id", 1);
	return isset($GLOBALS["STORED_REPS"][5]["LINK"]["a1130"]);
};
eq($joinFor(NULL), FALSE, "автоссылка: флага нет — связь не запоминается");
eq($joinFor("-1"), FALSE, "автоссылка: флаг снят (-1) — связь не запоминается");
eq($joinFor(""), FALSE, "автоссылка: флаг пустой — связь не запоминается");
eq($joinFor("1"), TRUE, "автоссылка: флаг стоит — связь запомнена");
reps();
Report_set_link_join(5, "a1130", "manual", 0, "", 0);
eq(isset($GLOBALS["STORED_REPS"][5]["LINK"]["a1130"]), FALSE, "автоссылка: без флага и JOIN ON — причины в превью нет");

# 3. Ссылка
reps();
$ref = function($u, &$su, &$ds){ $GLOBALS["SQL"] = array(); $row = array("ur" => $u); Report_set_ref(5, "r", 40, 0, $row, $su, $ds); return $row["ur"]; };
$su = array(); $ds = array();
eq($ref("502", $su, $ds), "502", "id справочника");
eq(array($ds, $su, $GLOBALS["SQL"]), array(array(502 => "Тверь"), array(), array("Seek Ref by ID")), "id справочника — название найдено");
$su = array(); $ds = array(); $GLOBALS["_pendingRefSeq"] = 0;
eq($ref("Москва, Казань; москва", $su, $ds), 501, "мультиссылка — первая цель");
eq($su["r"]["tList"][0], array(501, -1), "мультиссылка — цели без повторов, новое слово с placeholder");
eq($su["r"]["tListPending"][0], array(-1 => array("val" => "Казань", "refOrig" => 99)), "новое слово — к созданию");
eq($ds, array(501 => "Москва", -1 => "Казань"), "названия целей");
eq($GLOBALS["SQL"], array("Seek Ref by val", "Seek Ref by val"), "один поиск на слово без учёта регистра");
eq($ref("казань", $su, $ds), -1, "та же колонка, другая строка — тот же placeholder без поиска");
eq($GLOBALS["SQL"], array(), "повторное слово не ищется");
$su = array(); $ds = array();
eq($ref("999", $su, $ds), "999", "несуществующий id");
eq($ds, array(), "несуществующий id — без названия (ответ покажет invalid)");

echo $GLOBALS["failures"] ? "\n".$GLOBALS["failures"]." FAILED\n" : "\nALL PASSED\n";
exit($GLOBALS["failures"] ? 1 : 0);
