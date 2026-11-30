<?php
namespace Test5798;
# #5798: _d_offline — флаг offline-годности таблицы. Настоящая D_toggle_offline
# из index.php (eval в неймспейс теста: CI-php грузит ext mysqli — глобальные заглушки
# mysqli_* рушатся, см. #5482); флаг живёт в self-descriptor таблицы (up=id, t=id, ord=0),
# создаётся по требованию — как alias (#2967). Стабы: mysqli-очереди, Grant_1level,
# my_die/t9n, Insert/Update_Val — записи вызовов.
#   1) таблица не найдена — отказ;
#   2) нет WRITE на таблицу — отказ (гейт _d_* уже проверил право на структуру);
#   3) self-descriptor есть — Update_Val с {"offline":true};
#   4) self-descriptor нет — Insert с флагом;
#   5) повторный вызов снимает флаг (val возвращается в "");
#   6) флаг доезжает до metadata: FieldAttrsPublic показывает offline.
# rules: none (defect #5798)

$failures = 0;
function expect($cond, $name, $out = ""){
    global $failures;
    if($cond){ echo "PASS: $name\n"; }
    else { echo "FAIL: $name".($out === "" ? "" : " — ".trim(substr($out, 0, 300)))."\n"; $failures++; }
}
class MyDie extends \Exception {}
function my_die($v){ throw new MyDie(is_string($v) ? $v : json_encode($v)); }
function t9n($v){ return preg_match('/^\[RU\](.*?)\[EN\]/s', $v, $m) ? $m[1] : $v; }
function Grant_1level($id){ return isset($GLOBALS["GRANTS"][$id]) ? $GLOBALS["GRANTS"][$id] : FALSE; }
$GLOBALS["__q"] = array(); $GLOBALS["__n"] = 0;
function Exec_sql($sql, $msg){
    $i = $GLOBALS["__n"]++;
    $GLOBALS["__q"][$i] = isset($GLOBALS["__rows_queue"][0]) ? array_shift($GLOBALS["__rows_queue"]) : array();
    $GLOBALS["__last_sql"] = $sql;
    return $i;
}
function mysqli_fetch_array($res){
    if(empty($GLOBALS["__q"][$res])) return false;
    return array_shift($GLOBALS["__q"][$res]);
}
$GLOBALS["__updated"] = array(); $GLOBALS["__inserted"] = array();
function Update_Val($id, $val){ $GLOBALS["__updated"][] = array($id, $val); }
function Insert($up, $ord, $t, $val, $message){ $GLOBALS["__inserted"][] = array($up, $ord, $t, $val); return 999; }

require_once __DIR__."/../include/field_attrs.php";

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
$source = file_get_contents(__DIR__."/../index.php");
# eval не наследует неймспейс файла — неймспейс задаём явно (#5482);
# unqualified-вызовы резолвят Test5798 первыми (заглушки), глобальное — фолбэком (FieldAttrs*).
eval("namespace ".__NAMESPACE__.";\n".extract_function_source($source, "D_toggle_offline").extract_function_source($source, "D_set_offline_n"));
$GLOBALS["z"] = "db5798";

function run($user, $grants, $q1, $q2){
    $GLOBALS["GRANTS"] = $grants;
    $GLOBALS["__updated"] = array(); $GLOBALS["__inserted"] = array();
    $GLOBALS["__q"] = array(); $GLOBALS["__n"] = 0;
    $GLOBALS["__rows_queue"] = array($q1, $q2);
    try { $id = \Test5798\D_toggle_offline(401); }
    catch(MyDie $d){ return array("die" => $d->getMessage()); }
    return array("id" => $id, "updated" => $GLOBALS["__updated"], "inserted" => $GLOBALS["__inserted"]);
}

// 1) таблицы нет
$r = run("admin", array(), array(), array());
expect(isset($r["die"]) && strpos($r["die"], "не найдена") !== false, "таблица не найдена — отказ", isset($r["die"]) ? $r["die"] : json_encode($r));

// 2) нет WRITE на таблицу
$r = run("petrov", array(401 => "READ"), array(array("id" => "401", "t" => "401")), array());
expect(isset($r["die"]) && strpos($r["die"], "нет прав") !== false, "нет WRITE — отказ", isset($r["die"]) ? $r["die"] : json_encode($r));

// 3) WRITE + self-descriptor есть → Update_Val с флагом
$r = run("admin", array(401 => "WRITE"), array(array("id" => "401", "t" => "401")), array(array("id" => "701", "val" => "")));
expect(isset($r["updated"][0]) && $r["updated"][0] == array("701", '{"offline":true}'),
    "self-descriptor есть: Update_Val(701, {\"offline\":true})", json_encode($r));
expect(strpos($GLOBALS["__last_sql"], "up=401 AND t=401 AND ord=0") !== false,
    "self-descriptor ищется по ord=0 (issue #3587)");

// 4) self-descriptor нет → Insert с флагом
$r = run("admin", array(401 => "WRITE"), array(array("id" => "401", "t" => "401")), array());
expect(isset($r["inserted"][0]) && $r["inserted"][0] == array("401", 0, "401", '{"offline":true}'),
    "self-descriptor нет: Insert(401,0,401,{\"offline\":true})", json_encode($r));

// 5) повторный вызов снимает флаг
$r = run("admin", array(401 => "WRITE"), array(array("id" => "401", "t" => "401")), array(array("id" => "701", "val" => '{"offline":true}')));
expect(isset($r["updated"][0]) && $r["updated"][0] == array("701", ''),
    "повторный вызов снимает флаг (val = \"\")", json_encode($r));

// 6) флаг и лимит «последние N» доезжают до metadata (FieldAttrsPublic = весь parsed)
$pub = FieldAttrsPublic('{"offline":true}');
expect(isset($pub["offline"]) && $pub["offline"] === true, "offline виден в field_attrs метаданных");
$pub = FieldAttrsPublic('{"offline_n":500}');
expect(isset($pub["offline_n"]) && $pub["offline_n"] === 500, "offline_n виден в field_attrs метаданных");

// 7) D_set_offline_n: set 500 / clear 0 / отказ на отрицательном
$GLOBALS["__rows_queue"] = array(array(array("id" => "401", "t" => "401")), array(array("id" => "701", "val" => "")));
$GLOBALS["GRANTS"] = array(401 => "WRITE");
$GLOBALS["__updated"] = array(); $GLOBALS["__inserted"] = array();
\Test5798\D_set_offline_n(401, 500);
expect(isset($GLOBALS["__updated"][0]) && $GLOBALS["__updated"][0] == array("701", '{"offline_n":500}'),
    "offline_n=500: Update_Val self-descriptor", json_encode($GLOBALS["__updated"]));
$GLOBALS["__rows_queue"] = array(array(array("id" => "401", "t" => "401")), array(array("id" => "701", "val" => '{"offline":true,"offline_n":500}')));
$GLOBALS["__updated"] = array(); $GLOBALS["__inserted"] = array();
\Test5798\D_set_offline_n(401, 0);
expect(isset($GLOBALS["__updated"][0]) && $GLOBALS["__updated"][0] == array("701", '{"offline":true}'),
    "offline_n=0: лимит снят, флаг offline не тронут", json_encode($GLOBALS["__updated"]));
$GLOBALS["__rows_queue"] = array(array(array("id" => "401", "t" => "401")));
$GLOBALS["GRANTS"] = array(401 => "WRITE");
try { \Test5798\D_set_offline_n(401, -5); expect(FALSE, "отрицательный лимит — отказ", "не упал"); }
catch(MyDie $d){ expect(strpos($d->getMessage(), "Неверный лимит") !== FALSE, "отрицательный лимит — отказ", $d->getMessage()); }

if($failures){ echo "\n$failures D_set_offline_n FAIL\n"; exit(1); }
echo "\nOK\n";
exit(0);
