<?php
namespace Test5798ws;   # свои mysqli-заглушки в неймспейсе — CI-php грузит ext mysqli, глобальные
                        # mysqli_* рушатся Cannot redeclare (см. PR #5482)
# crm#5798 gram-mobile: offline-годность РАБОЧЕГО МЕСТА — маркер "offline=1" в параметрах
# пункта меню (ребёнок up=пункт, t=158; таблица 151 — docs/kb/roles.md:24). Настоящая
# D_toggle_offline_ws ядра + хелпер Menu_offline_marked (его же читает снапшот #5818).
# Десктоп параметры пункта меню не использует (MyRoleMenu отдаёт только id/up/name/href/icon),
# поэтому маркер в параметрах для него инертен.
#   1) id не пункт меню (t!=151 или up=0) — отказ;
#   2) нет WRITE на таблицу Меню (151) — отказ (гейт _d_* уже проверил право на структуру базы);
#   3) строки параметров нет — Insert(up, 0, 158, "offline=1"), ответ offline=true;
#   4) параметры есть ("FR_X=1") — Update_Val("FR_X=1;offline=1"), прежний текст сохранён;
#   5) повторное переключение снимает маркер ("FR_X=1;offline=1" → "FR_X=1"), offline=false;
#   6) маркер стоял первым ("offline=1;FR_X=1") — снятие без мусорных разделителей;
#   7) check=1 возвращает состояние и НЕ пишет;
#   8) Menu_offline_marked: точное совпадение токена offline=1 (не offline=12, не xoffline=1).
#
# Запуск: php experiments/offline-ws-5798.test.php (в гейте — через одноимённый .test.js)

$failures = 0;
function expect($cond, $name, $out = ""){
    global $failures;
    if($cond){ echo "PASS: $name\n"; }
    else { echo "FAIL: $name".($out === "" ? "" : " — ".trim(substr($out, 0, 300)))."\n"; $failures++; }
}
function t9n($v){ return preg_match('/^\[RU\](.*?)\[EN\]/s', $v, $m) ? $m[1] : $v; }
class MyDie extends \Exception {}
function my_die($v){ throw new MyDie(is_string($v) ? $v : json_encode($v)); }
function Grant_1level($id){ return isset($GLOBALS["GRANTS"][$id]) ? $GLOBALS["GRANTS"][$id] : FALSE; }
$GLOBALS["__updated"] = array(); $GLOBALS["__inserted"] = array();
function Update_Val($id, $val){ $GLOBALS["__updated"][] = array($id, $val); }
function Insert($up, $ord, $t, $val, $message){ $GLOBALS["__inserted"][] = array($up, $ord, $t, $val); return 999; }

# --- база в памяти: пункт меню 6010 (роль 6000), его параметры -------------------------------
# id => [up, t, ord, val] — как в ядре; параметры пункта — ребёнок up=6010, t=158, ord=0
$GLOBALS["DB"] = array(
    6000 => array(1, 42, 0, "Менеджер"),          # роль
    6010 => array(6000, 151, 1, "Заявки"),        # пункт меню верхнего уровня
    6030 => array(6010, 151, 2, "Подпункт"),      # подпункт (up = другой пункт, не роль)
    7000 => array(1, 8, 0, "Заявки"),             # обычная таблица (не пункт меню)
    6020 => array(6010, 158, 0, "FR_X=1"),        # параметры пункта меню
);

class FakeResult {
    public $rows; public $i = 0;
    function __construct($r){ $this->rows = array_values($r); }
    function fetch_all($mode = 1){ return $this->rows; }
}
function mysqli_fetch_array($res){
    if(!($res instanceof FakeResult)) return FALSE;
    return isset($res->rows[$res->i]) ? $res->rows[$res->i++] : FALSE;
}
function Exec_sql($sql, $msg){
    if($msg === "Check menu item for offline flag"){
        preg_match('/WHERE i\.id=(\d+) AND i\.t=151/', $sql, $m);
        $id = (int)$m[1];
        $r = isset($GLOBALS["DB"][$id]) ? $GLOBALS["DB"][$id] : NULL;
        $ok = $r && $r[1] == 151 && $r[0] != 0
            && isset($GLOBALS["DB"][(int)$r[0]]) && $GLOBALS["DB"][(int)$r[0]][1] == 42;   # родитель — роль
        return new FakeResult($ok ? array(array("id" => (string)$id, "up" => (string)$r[0])) : array());
    }
    if($msg === "Get menu item params"){
        preg_match('/WHERE up=(\d+) AND t=158/', $sql, $m);
        $up = (int)$m[1];
        $hits = array();
        foreach($GLOBALS["DB"] as $id => $r)
            if($r[0] == $up && $r[1] == 158) $hits[(int)$id] = array("id" => (string)$id, "val" => $r[3]);
        ksort($hits);
        return new FakeResult($hits ? array(array_shift($hits)) : array());
    }
    throw new \Exception("неожиданный запрос: $msg");
}

# --- функции ядра как есть -------------------------------------------------------------------
function core_function($src, $name){
    $tokens = token_get_all($src);
    for($i = 0, $n = count($tokens); $i < $n; $i++){
        if(!is_array($tokens[$i]) || $tokens[$i][0] !== T_FUNCTION) continue;
        $j = $i + 1;
        while(is_array($tokens[$j]) && $tokens[$j][0] === T_WHITESPACE) $j++;
        if(!is_array($tokens[$j]) || $tokens[$j][1] !== $name) continue;
        $code = ""; $depth = 0;
        for($k = $i; $k < $n; $k++){
            $t = $tokens[$k];
            $code .= is_array($t) ? $t[1] : $t;
            if($t === "{" || (is_array($t) && in_array($t[0], array(T_CURLY_OPEN, T_DOLLAR_OPEN_CURLY_BRACES)))) $depth++;
            elseif($t === "}" && --$depth === 0) return $code;
        }
    }
    fwrite(STDERR, "В ядре нет функции $name — мерка потеряла предмет\n");
    exit(1);
}
$path = isset($argv[1]) ? $argv[1] : __DIR__."/../index.php";
$core = file_get_contents($path);
$code = "";
foreach(array("D_toggle_offline_ws", "Menu_offline_marked") as $fn)
    $code .= core_function($core, $fn);
eval("namespace Test5798ws;\n".$code);
$GLOBALS["z"] = "db5798ws";

function run_toggle($user, $grants, $check = FALSE){
    $GLOBALS["GRANTS"] = $grants;
    $GLOBALS["__updated"] = array(); $GLOBALS["__inserted"] = array();
    try { $st = \Test5798ws\D_toggle_offline_ws(6010, $check); }
    catch(MyDie $d){ return array("die" => $d->getMessage()); }
    return array("state" => $st, "updated" => $GLOBALS["__updated"], "inserted" => $GLOBALS["__inserted"]);
}

// 1) не пункт меню (таблица 7000 имеет t=8)
$GLOBALS["GRANTS"] = array();
try { \Test5798ws\D_toggle_offline_ws(7000); expect(FALSE, "не пункт меню — отказ", "не упал"); }
catch(MyDie $d){ expect(strpos($d->getMessage(), "не найден") !== FALSE, "не пункт меню — отказ", $d->getMessage()); }

// 1б) подпункт меню (up = другой пункт, не роль t=42) — отказ
try { \Test5798ws\D_toggle_offline_ws(6030); expect(FALSE, "подпункт — отказ", "не упал"); }
catch(MyDie $d){ expect(strpos($d->getMessage(), "не найден") !== FALSE, "подпункт — отказ", $d->getMessage()); }

// 2) нет WRITE на Меню (151)
$r = run_toggle("petrov", array());
expect(isset($r["die"]) && strpos($r["die"], "нет прав") !== FALSE, "нет WRITE на Меню — отказ", isset($r["die"]) ? $r["die"] : json_encode($r));

// 3) WRITE, строки параметров нет → Insert(up,0,158,"offline=1")
unset($GLOBALS["DB"][6020]);
$r = run_toggle("admin", array(151 => "WRITE"));
$GLOBALS["DB"][6020] = array(6010, 158, 0, "FR_X=1");
expect(isset($r["inserted"][0]) && $r["inserted"][0] == array(6010, 0, 158, "offline=1"),
    "параметров нет: Insert(6010,0,158,\"offline=1\")", json_encode($r));
expect(isset($r["state"]["offline"]) && $r["state"]["offline"] === TRUE, "включение: offline=true", json_encode($r));
expect(!isset($r["updated"][0]), "включение: Update_Val не зовётся", json_encode($r));

// 4) WRITE, параметры "FR_X=1" → "FR_X=1;offline=1", прежний текст сохранён
$r = run_toggle("admin", array(151 => "WRITE"));
expect(isset($r["updated"][0]) && $r["updated"][0] == array(6020, "FR_X=1;offline=1"),
    "параметры есть: Update_Val(6020, \"FR_X=1;offline=1\")", json_encode($r));

// 5) повторное переключение снимает маркер
$GLOBALS["DB"][6020][3] = "FR_X=1;offline=1";
$r = run_toggle("admin", array(151 => "WRITE"));
expect(isset($r["updated"][0]) && $r["updated"][0] == array(6020, "FR_X=1"),
    "повторное переключение: маркер снят, текст сохранён", json_encode($r));
expect(isset($r["state"]["offline"]) && $r["state"]["offline"] === FALSE, "снятие: offline=false", json_encode($r));

// 6) маркер стоял первым — без мусорных разделителей
$GLOBALS["DB"][6020][3] = "offline=1;FR_X=1";
$r = run_toggle("admin", array(151 => "WRITE"));
expect(isset($r["updated"][0]) && $r["updated"][0] == array(6020, "FR_X=1"),
    "маркер первым: снятие без лиш разделителей", json_encode($r));

// 6б) снятие маркера не трогает значения вида note=offline=1 и хвостовые разделители
$GLOBALS["DB"][6020][3] = "note=offline=1;offline=1;FR=2;";
$r = run_toggle("admin", array(151 => "WRITE"));
expect(isset($r["updated"][0]) && $r["updated"][0] == array(6020, "note=offline=1;FR=2"),
    "снятие: note=offline=1 не тронут, хвост нормализован", json_encode($r));

// 7) check=1 — только состояние, nothing writes
$GLOBALS["DB"][6020][3] = "offline=1";
$r = run_toggle("admin", array(151 => "WRITE"), TRUE);
expect(isset($r["state"]["offline"]) && $r["state"]["offline"] === TRUE, "check=1: состояние offline=true", json_encode($r));
expect(!count($r["updated"]) && !count($r["inserted"]), "check=1: ничего не записано", json_encode($r));

// 8) Menu_offline_marked — точный токен
expect(\Test5798ws\Menu_offline_marked("offline=1") === TRUE, "маркер: ровно offline=1");
expect(\Test5798ws\Menu_offline_marked("FR_X=1;offline=1") === TRUE, "маркер: в середине параметров");
expect(\Test5798ws\Menu_offline_marked("offline=1;FR_X=1") === TRUE, "маркер: в начале параметров");
expect(\Test5798ws\Menu_offline_marked("offline=12") === FALSE, "маркер: offline=12 не маркер");
expect(\Test5798ws\Menu_offline_marked("xoffline=1") === FALSE, "маркер: xoffline=1 не маркер");
expect(\Test5798ws\Menu_offline_marked("") === FALSE, "маркер: пустые параметры");
expect(\Test5798ws\Menu_offline_marked("offline=1 ") === TRUE, "маркер: с хвостовым пробелом");

if($failures){ echo "\n$failures FAIL\n"; exit(1); }
echo "\nOK\n";
exit(0);
