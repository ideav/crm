<?php
// Issue #5463: SET-запрос в реквизит, которого у записи ещё нет (ветка «A new record» блока
// Execute UPDATEs), резал текст по всему, что не буква/цифра/пробел, и вставлял каждый кусок
// отдельной строкой: e1@x.ru -> ru. Значение новой строки реквизита — одно, как подготовлено
// (для ссылки это id типа, сама ссылка — в t, мультиссылка раскладывается через tList).
// Исполняется настоящее применение SET (Report_set_apply, include/report_set.php, операция create); БД — заглушки.
// rules: none (defect #5463)
// Заглушки не заполняют ref_typ для текстовых реквизитов — предупреждения ветки о ключах не по делу.
error_reporting(E_ALL & ~E_WARNING);

$ROWS = array();
$FLUSHED = 0;
function trace($s) {}
function Exec_sql($sql, $m) {}
function Delete($id) {}
function Update_Val($id, $val) {}
function Format_Val($typ, $val) { return $val; }
if (!defined("REP_COL_FUNC")) define("REP_COL_FUNC", "col_func");
if (!defined("REP_HREFS")) define("REP_HREFS", "hrefs");
function Calc_Order($up, $t) { return 1; }
function Insert($up, $ord, $t, $val, $message) {
    $GLOBALS["ROWS"][] = array("up" => $up, "t" => $t, "val" => $val);
    return 9000 + count($GLOBALS["ROWS"]);
}
function Insert_batch($up, $ord, $t, $val, $message) {
    if ($up === "") { $GLOBALS["FLUSHED"]++; return; }
    $GLOBALS["ROWS"][] = array("up" => $up, "t" => $t, "val" => $val);
}

require __DIR__ . "/../include/report_set.php";

// Одна новая строка реквизита типа $t под записью 501 со значением $val.
function runBranch($t, $val, $refTyp = array(), $tList = null) {
    global $blocks;
    $GLOBALS["ROWS"] = array();
    $GLOBALS["FLUSHED"] = 0;
    $GLOBALS["STORED_REPS"] = array(530 => array("ref_typ" => $refTyp, REP_COL_FUNC => array()));
    $blocks = array("_data_col" => array(530 => array("c2" => array(7 => ""))));
    $new_id_needed = array();
    $dsRefs = array(4242 => "Москва", 4243 => "Тверь");
    $value = array("id" => array(0 => 7), "ord" => array(7 => 1), "up" => array(7 => 501), "t" => array(7 => $t),
                   "val" => array(7 => $val), "new_id" => array(7 => 501));
    if ($tList !== null) $value["tList"] = array(7 => $tList);
    $set_update = array(2 => $value);
    $fields = array(2 => "a2.val");
    Report_set_apply(530, $set_update, Report_set_plan($set_update, $fields), array(2 => "c2"), null, $dsRefs, $new_id_needed);
    return $GLOBALS["ROWS"];
}

$fail = 0;
function check($name, $rows, $want, &$fail) {
    $got = json_encode($rows, JSON_UNESCAPED_UNICODE);
    if ($got === json_encode($want, JSON_UNESCAPED_UNICODE) && $GLOBALS["FLUSHED"] > 0)
        echo "✔ $name\n";
    else { echo "✖ $name: записано $got, сброс пакета " . $GLOBALS["FLUSHED"] . "\n"; $fail = 1; }
}

// Текстовые реквизиты: значение целиком, одной строкой.
foreach (array("e1@x.ru", "anna@example.com", "+7 911 111-22-33", "Анна Смирнова", "1.5", "@@@") as $v)
    check("текст «" . $v . "» — одной строкой", runBranch(495, $v),
          array(array("up" => 501, "t" => 495, "val" => $v)), $fail);

// Ссылка: t = id записи справочника, val = id типа реквизита.
check("ссылка — одной строкой", runBranch(4242, "497", array(497 => 120)),
      array(array("up" => 501, "t" => 4242, "val" => "497")), $fail);

// Мультиссылка: первая ссылка — основной строкой, остальные из tList — соседними.
check("мультиссылка — строка на каждую ссылку", runBranch(4242, "497", array(497 => 120), array(4242, 4243)),
      array(array("up" => 501, "t" => 4242, "val" => "497"), array("up" => 501, "t" => 4243, "val" => "497")), $fail);

exit($fail);
