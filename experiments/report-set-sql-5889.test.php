<?php
# crm#5889, шаг 4: SET в сборке SQL — Report_set_select / Report_set_on (include/report_set.php).
# Эталон — тела этих блоков из Compile_Report до переноса (origin/main a57a53e6, index.php
# 5622–5684 и 5788–5820), скопированные ниже дословно как Old_select / Old_on. Тест перебирает
# входы (префиксы запроса и вложенного запроса, ссылка/не ссылка, колонка главной/связанной
# таблицы, формулы SET, фильтр есть/нет, родитель есть/нет/уже выбран) и требует, чтобы новые
# функции давали те же части SQL: field_names, displayName, displayVal, joined, fields, names,
# tables, joinedOn, filters, masterFilters. Плюс несколько явных эталонов SQL-фрагментов.
#
# Запуск: php experiments/report-set-sql-5889.test.php
namespace SetSql5889;

error_reporting(E_ERROR | E_PARSE);
define("SetSql5889\\REP_COL_SET", 132);

$GLOBALS["failures"] = 0;
$GLOBALS["passes"] = 0;
function eq($got, $want, $name, $quiet = FALSE){
	if($got === $want){
		$GLOBALS["passes"]++;
		if(!$quiet) echo "PASS: $name\n";
	}
	else{
		echo "FAIL: $name\n  got  ".json_encode($got, JSON_UNESCAPED_UNICODE)."\n  want ".json_encode($want, JSON_UNESCAPED_UNICODE)."\n";
		$GLOBALS["failures"]++;
	}
}

function trace($t){}
function isRef($id, $par, $typ){ return !empty($GLOBALS["IS_REF"]); }
function BuiltIn($v){ return str_replace("[TODAY]", "05.12.2026", $v); }

eval("namespace SetSql5889; ?>".file_get_contents(__DIR__."/../include/report_set.php"));

# ---- Эталон: старый код, дословно (обёрнут в функции с теми же переменными) ----
function Old_select($id, $key, $par, $typ, $alias, $par_alias, $master, $field, $pfx,
		&$field_names, &$displayName, &$displayVal, &$joined, &$fields, &$names){
	list($p, $pi, $pr, $pu) = $pfx;
							if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_SET][$key])){ # We have a value to set
								# Fetch the value for UPDATE stmt
							    trace("REP_COL_SET for $key - ".$GLOBALS["STORED_REPS"][$id][REP_COL_SET][$key]);
								# Fetch the ID to update the value
								$displayName["$pi$key"] = "$pi$key";
								if(isRef($id, $par, $typ))
								{
									$field_names["$pi$key"] = "$pr$alias.id $pi$key";   # Fetch the ID to update the value
    								if($master == $par_alias)
    								{
        								$joined["$p$par_alias"]["$pi$key"] = "";
        								$displayVal["$pi$key"] = "$pr$alias.id";
    								}
        							else
        							{
        								$joined["$p$par_alias"]["$pi$key"] = "$pr$alias.id $pi$key";
        								$displayVal["$pi$key"] = "";
        							}
								}
								else
								{
									$field_names["$pi$key"] = "$p$alias.id $pi$key";
    								if($master == $par_alias)
    								{
        								$joined["$p$par_alias"]["$pi$key"] = "";
        								$displayVal["$pi$key"] = "$p$alias.id";
    								}
        							else
        							{
        								$joined["$p$par_alias"]["$pi$key"] = "$p$alias.id $pi$key";
        								$displayVal["$pi$key"] = "";
        							}
								}
								$fields["$pi$key"] = "$p$alias.id";
								$names["$pi$key"] = "$pi$key";

								$update_val = BuiltIn($GLOBALS["STORED_REPS"][$id][REP_COL_SET][$key]);
								if($GLOBALS["STORED_REPS"][$id][REP_COL_SET][$key] != $update_val)
									$update_val = "'$update_val'";	# BuiltIn gave something, freeze the result
        					    elseif(mb_strpos($update_val,"[THIS]") !== FALSE)
        	    				    $update_val = str_replace("[THIS]", $field, $update_val);
								$field_names["$pu$key"] = "$update_val $pu$key";

								$displayVal["$pu$key"] = $update_val;
								$displayName["$pu$key"] = "$pu$key";

								$fields["$pu$key"] = "$pu$alias.id";
								$names["$pu$key"] = "$pu$key";
								if(!isset($field_names["$pi$par"]) && ($par != $typ))
								{
									$field_names["$pi$par"] = "$p$par.id $pi$par";
    								$displayName["$pi$par"] = "$pi$par";
    								$displayVal["$pi$par"] = "$p$par".($par == $master ? "." : "_")."id";

    								if($master == $par_alias)
        								$joined["$p$par_alias"]["$pi$par"] = "";
        							elseif(strpos(implode(" ", $joined["$p$par_alias"]), "$p$par".($par == $master ? "." : "_")."id") === false)
        								$joined["$p$par_alias"]["$pi$par"] = "$p$par.id $p$par".($par == $master ? "." : "_")."id";

									$fields["$pi$par"] = "$p$par.id";
									$names["$pi$par"] = "$pi$par";
								}
							}
}

function Old_on($id, $key, $typ, $p, $par_alias, $master, $hasCond,
		&$tables, &$joinedOn, &$filters, &$masterFilters, &$field_names, &$displayName, &$displayVal, &$joined){
	$par = "par-is-not-master";	# вызов идёт только при $par != $master
					if($hasCond)
					{
                        if(isset($GLOBALS["STORED_REPS"][$id][REP_COL_SET][$key]) && ($par != $master)){
                            # We have a value to set, so return an empty line even in case the condition fails
							$tables[$typ] .= $filters[$key];	# Move the condition from WHERE to JOIN
							$joinedOn["$p$par_alias"] .= $masterFilters[$key];
							unset($filters[$key]);
							unset($masterFilters[$key]);
							if(isset($GLOBALS["STORED_REPS"][$id]["PARENT"][$typ])){
								$par_id = $GLOBALS["STORED_REPS"][$id]["PARENT"][$typ];
								if(!strpos($field_names[$key], "a$par_id.id i$par_id")) # Fetch parent ID to create a req
								{
									$field_names[$key] .= ", a$par_id.id i$par_id";

    								$displayVal["i$par_id"] = $par_id == $master ? "a$par_id.id, a$par_id.id i$par_id" : "i$par_id";
                        		    $joined["a$par_id"]["a$par_id.id"] = "a$par_id.id i$par_id ";
								}
							}
						}
					}
					elseif(isset($GLOBALS["STORED_REPS"][$id][REP_COL_SET][$key]) && ($par != $master))
						# We have a value to set, so fetch the parent's ID just in case there's no Value
						if(isset($GLOBALS["STORED_REPS"][$id]["PARENT"][$typ]))
						{

							$par_id = $GLOBALS["STORED_REPS"][$id]["PARENT"][$typ];
							if(!strpos($field_names[$key], "a$par_id.id i$par_id")) # Fetch parent ID to create a req
							{
								$field_names[$key] .= ", a$par_id.id i$par_id";
								$displayName["i$par_id"] = "i$par_id";
								$displayVal["i$par_id"] = "a$par_id.id";
//#[AS] 20220925         		    $joined["a$par_id"]["a$par_id.id"] = "a$par_id.id i$par_id";
                    		    $joined["a$par_id"]["a$par_id.id"] = "a$par_id.id";
							}
						}
}

# Части запроса, которые уже набраны к моменту SET-колонки
function parts($pfx, $par, $par_alias, $parPicked, $joinedHasPar){
	list($p, $pi) = $pfx;
	$q = array("field_names" => array(10 => "a10.val v10"), "displayName" => array(), "displayVal" => array(),
		"joined" => array(), "fields" => array(), "names" => array());
	if($parPicked)
		$q["field_names"]["$pi$par"] = "$p$par.id $pi$par";
	$q["joined"]["$p$par_alias"] = array(11 => $joinedHasPar ? "$p$par.id $p$par"."_id" : "a11.val a11_val");
	return $q;
}

# ---- 1. Report_set_select ≡ старый блок ----
$prefixes = array("запрос" => array("a", "i", "r", "u"), "вложенный" => array("a5_", "i5_", "r5_", "u5_"));
$formulas = array("'Готово'", "[THIS]+1", "[TODAY]", "CONCAT([THIS],'-x')", "[THIS]-[TODAY]");
$n = 0;
foreach($prefixes as $pn => $pfx)
foreach(array(FALSE, TRUE) as $ref)
foreach(array(array(20, 20), array(20, 21), array(30, 21)) as list($par, $typ))	# par==typ — главная колонка
foreach(array("20", "40") as $master)
foreach(array("20", "21") as $par_alias)
foreach($formulas as $formula)
foreach(array(FALSE, TRUE) as $parPicked)
foreach(array(FALSE, TRUE) as $joinedHasPar){
	$GLOBALS["IS_REF"] = $ref;
	$GLOBALS["STORED_REPS"] = array(5 => array(REP_COL_SET => array(7 => $formula)));
	$field = "a$typ.val";
	$a = parts($pfx, $par, $par_alias, $parPicked, $joinedHasPar);
	$b = $a;
	Old_select(5, 7, $par, $typ, $typ, $par_alias, $master, $field, $pfx,
		$a["field_names"], $a["displayName"], $a["displayVal"], $a["joined"], $a["fields"], $a["names"]);
	Report_set_select(5, 7, $par, $typ, $typ, $par_alias, $master, $field, $pfx,
		$b["field_names"], $b["displayName"], $b["displayVal"], $b["joined"], $b["fields"], $b["names"]);
	eq($b, $a, "select $pn ref=".(int)$ref." par=$par typ=$typ master=$master par_alias=$par_alias $formula picked=".(int)$parPicked." joinedHasPar=".(int)$joinedHasPar, TRUE);
	$n++;
}
echo "PASS: Report_set_select совпадает со старым блоком на $n сочетаниях\n";

# ---- 2. Report_set_on ≡ старый блок ----
$n = 0;
foreach(array(TRUE, FALSE) as $cond)
foreach(array(NULL, 50, 40) as $parent)	# нет родителя; родитель не главная; родитель — главная (master=40)
foreach(array("a21.val v21", "a50.id i50, a21.val v21", "a21.val v21, a50.id i50", "a40.id i40", "") as $fn)
foreach(array("21", "22") as $par_alias)
foreach(array(TRUE, FALSE) as $prior){	# у таблицы уже есть ON/соединение с главной
	$GLOBALS["STORED_REPS"] = array(5 => array(REP_COL_SET => array(7 => "'x'")));
	if($parent)
		$GLOBALS["STORED_REPS"][5]["PARENT"][21] = $parent;
	$s = array("tables" => array(21 => " LEFT JOIN db a21 ON a21.up=a50.id AND a21.t=21"),
		"joinedOn" => $prior ? array("a$par_alias" => ") a$par_alias ON a$par_alias.up=a50_id") : array(),
		"filters" => $cond ? array(7 => " AND a21.val='П-9'", 8 => " AND a40.val>0") : array(8 => " AND a40.val>0"),
		"masterFilters" => $cond ? array(7 => " AND a21_val='П-9'", 8 => " AND a40.val>0") : array(8 => " AND a40.val>0"),
		"field_names" => array(7 => $fn), "displayName" => array(), "displayVal" => array(),
		"joined" => array("a$par_alias" => array(9 => "a21.val a21_val")));
	$t = $s;
	Old_on(5, 7, 21, "a", $par_alias, "40", $cond, $s["tables"], $s["joinedOn"], $s["filters"], $s["masterFilters"],
		$s["field_names"], $s["displayName"], $s["displayVal"], $s["joined"]);
	Report_set_on(5, 7, 21, "a", $par_alias, "40", $cond, $t["tables"], $t["joinedOn"], $t["filters"], $t["masterFilters"],
		$t["field_names"], $t["displayName"], $t["displayVal"], $t["joined"]);
	eq($t, $s, "on cond=".(int)$cond." parent=".var_export($parent, TRUE)." fn='$fn' par_alias=$par_alias prior=".(int)$prior, TRUE);
	$n++;
}
echo "PASS: Report_set_on совпадает со старым блоком на $n сочетаниях\n";

# ---- 3. Явные эталоны фрагментов SQL ----
# Подчинённая колонка «pos» (тип 1120 под 1100) с фильтром и SET 'П-new': i — id позиции из соединения,
# u — значение, фильтр уходит в ON, в SELECT — id родителя-заказа.
$GLOBALS["IS_REF"] = FALSE;
$GLOBALS["STORED_REPS"] = array(5 => array(REP_COL_SET => array(7 => "'П-new'"), "PARENT" => array(1120 => 1100)));
$q = parts(array("a", "i", "r", "u"), 1100, "1120", FALSE, FALSE);
$q["field_names"][7] = "a1120.val v7";
Report_set_select(5, 7, 1100, 1120, 1120, "1120", "1100", "a1120.val", array("a", "i", "r", "u"),
	$q["field_names"], $q["displayName"], $q["displayVal"], $q["joined"], $q["fields"], $q["names"]);
eq($q["field_names"]["i7"], "a1120.id i7", "SELECT: id цели i7");
eq($q["field_names"]["u7"], "'П-new' u7", "SELECT: значение u7");
eq($q["field_names"]["i1100"], "a1100.id i1100", "SELECT: id родителя i1100");
eq($q["joined"]["a1120"]["i7"], "a1120.id i7", "соединение: id цели выносится из подзапроса");
eq($q["joined"]["a1120"]["i1100"], "a1100.id a1100.id", "соединение: id родителя — главной таблицы, без подзапроса");
$tables = array(1120 => " LEFT JOIN db a1120 ON a1120.up=a1100.id AND a1120.t=1120");
$joinedOn = array("a1120" => ") a1120 ON a1120.up=a1100_id");
$filters = array(7 => " AND a1120.val='П-9'");
$masterFilters = array(7 => " AND a1120_val='П-9'");
Report_set_on(5, 7, 1120, "a", "1120", "1100", TRUE, $tables, $joinedOn, $filters, $masterFilters,
	$q["field_names"], $q["displayName"], $q["displayVal"], $q["joined"]);
eq($tables[1120], " LEFT JOIN db a1120 ON a1120.up=a1100.id AND a1120.t=1120 AND a1120.val='П-9'", "фильтр SET-колонки — в ON таблицы");
eq($joinedOn["a1120"], ") a1120 ON a1120.up=a1100_id AND a1120_val='П-9'", "фильтр — в ON соединения с главной");
eq(array($filters, $masterFilters), array(array(), array()), "фильтр ушёл из WHERE");
eq($q["field_names"][7], "a1120.val v7, a1100.id i1100", "id родителя в SELECT колонки");
# [THIS] — значение колонки в формуле; BuiltIn ([TODAY]) замораживается строкой
$GLOBALS["STORED_REPS"][5][REP_COL_SET][7] = "[THIS]+1";
$q = parts(array("a", "i", "r", "u"), 30, "30", FALSE, FALSE);
Report_set_select(5, 7, 30, 30, 30, "30", "30", "a30.val", array("a", "i", "r", "u"),
	$q["field_names"], $q["displayName"], $q["displayVal"], $q["joined"], $q["fields"], $q["names"]);
eq($q["field_names"]["u7"], "a30.val+1 u7", "[THIS] в формуле — поле колонки");
eq(isset($q["field_names"]["i30"]), FALSE, "главная колонка — id родителя не нужен");
$GLOBALS["STORED_REPS"][5][REP_COL_SET][7] = "[TODAY]";
$GLOBALS["IS_REF"] = TRUE;
$q = parts(array("a5_", "i5_", "r5_", "u5_"), 30, "31", FALSE, FALSE);
Report_set_select(5, 7, 30, 31, 31, "31", "31", "a5_31.val", array("a5_", "i5_", "r5_", "u5_"),
	$q["field_names"], $q["displayName"], $q["displayVal"], $q["joined"], $q["fields"], $q["names"]);
eq($q["field_names"]["u5_7"], "'05.12.2026' u5_7", "BuiltIn — строкой, префикс вложенного запроса");
eq($q["field_names"]["i5_7"], "r5_31.id i5_7", "ссылка — id реквизита-ссылки r…");

echo ($GLOBALS["failures"] ? "FAILED: ".$GLOBALS["failures"] : "ALL PASSED")." (".$GLOBALS["passes"]." проверок)\n";
exit($GLOBALS["failures"] ? 1 : 0);
