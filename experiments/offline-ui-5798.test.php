<?php
namespace Test5798ui;   # свои mysqli-заглушки в неймспейсе — CI-php грузит ext mysqli (см. PR #5482)
# crm#5798 gram-mobile: переключатель «Offline-таблица» в редакторе структуры (edit_types).
# Две половины проводки, обе проверяются без живой базы:
#   A) кейс "&edit_typs" ядра (index.php, настоящий код кейса под mysqli-заглушкой) обязан
#      выбирать attrs таблицы (self-descriptor up=id,t=id,ord=0 — флаг offline из #5815)
#      в поле attrs_tbl: у offline-таблицы — JSON флага, у прочих — пусто;
#   B) edit_types.html рендерится настоящими Make_tree/Parse_block (харнесс #5231): блок
#      &Edit_Typs не теряется, значение attrs_tbl доезжает до t[1001] в JS, чекбокс
#      «Offline-таблица (доступна без сети в мобильном)» есть в сборке меню таблицы.
# Переключение — существующее действие _d_offline (#5815), оно покрыто своими тестами.
#
# Запуск: php experiments/offline-ui-5798.test.php (в гейте — через одноимённый .test.js)

$failures = 0;
function expect($cond, $name){
    global $failures;
    if($cond){ echo "PASS: $name\n"; } else { echo "FAIL: $name\n"; $failures++; }
}
function trace($text){}
function isApi(){ return FALSE; }
function BuiltIn($par){ return $par; }
function t9n($text){ return $text; }
function die_info($msg){ throw new \Exception($msg); }
defined("MYSQLI_ASSOC") || define("MYSQLI_ASSOC", 1);

# --- база в памяти: up=0 объекты, self-descriptors, реквизиты -------------------------------
$GLOBALS["OBJS"] = array(   # id => [t, val, ord, sd_attrs]  (sd = self-descriptor, NULL если нет)
    1001 => array(8, "Заявки", 0, '{"offline":true}'),      # offline-таблица
    1002 => array(8, "Комментарии", 0, NULL),               # обычная таблица
    2002 => array(13, "Сумма", 0, NULL),                    # термин (тип реквизита)
    5021 => array(1003, "Поставщики", 0, NULL),             # тип ссылки на 1003
);
$GLOBALS["REQS"] = array(   # id => [up, t, ord, val]
    5011 => array(1001, 5021, 1, "Контрагент"),
    5022 => array(1002, 2002, 1, "Текст"),
);

class FakeResult {
    public $rows; public $i = 0;
    function __construct($r){ $this->rows = array_values($r); }
    function fetch_all($mode = MYSQLI_ASSOC){ return $this->rows; }
}
function mysqli_fetch_array($res){
    if(!($res instanceof FakeResult)) return FALSE;
    return isset($res->rows[$res->i]) ? $res->rows[$res->i++] : FALSE;
}
# Строка (obj × req) — как отдал бы настоящий JOIN &edit_typs. Ключи строки = колонки
# ЗАПРОСА: MySQL не может вернуть колонку, которой запрос не выбирает, поэтому attrs_tbl
# попадает в строку, только если кейс запросил её в SELECT.
function edit_typs_rows($sql){
    $hasAttrsTbl = strpos($sql, "attrs_tbl") !== FALSE;
    $out = array();
    foreach($GLOBALS["OBJS"] as $id => $o){
        $reqs = array();
        foreach($GLOBALS["REQS"] as $rid => $r)
            if($r[0] === $id && $r[1] != $r[0]) $reqs[] = $rid;
        if(!count($reqs)) $reqs = array(NULL);
        foreach($reqs as $rid){
            $r = $rid === NULL ? array(NULL, NULL, NULL, NULL) : $GLOBALS["REQS"][$rid];
            $isRef = isset($GLOBALS["OBJS"][$o[0]]) && ($GLOBALS["OBJS"][$o[0]][0] != $o[0]);   # refs join: refs.id=typs.t, refs.t!=refs.id
            $row = array(
                "id" => (string)$id, "t" => (string)$o[0],
                "ref_val" => $isRef ? (string)$o[0] : NULL,
                "uniq" => (string)$o[2],
                "val" => $isRef ? $GLOBALS["OBJS"][$o[0]][1] : $o[1],
                "req_id" => $rid === NULL ? NULL : (string)$rid,
                "req_t" => $r[1] === NULL ? NULL : (string)$r[1],
                "ord" => $r[2] === NULL ? NULL : (string)$r[2],
                "attrs" => $r[3],
                "reft" => ($rid !== NULL && isset($GLOBALS["OBJS"][(int)$r[1]]) && $GLOBALS["OBJS"][(int)$r[1]][0] != $r[1])
                            ? (string)$GLOBALS["OBJS"][(int)$r[1]][0] : NULL,
            );
            if($hasAttrsTbl) $row["attrs_tbl"] = $o[3];
            $out[] = $row;
        }
    }
    return $out;
}
function Exec_sql($sql, $msg){
    if($msg === "Get Typs & Reqs")
        return new FakeResult(edit_typs_rows($sql));
    throw new \Exception("неожиданный запрос: $msg");
}

# --- настоящий код кейса &edit_typs из index.php -------------------------------------------
function extract_case_source($source, $name){
    $start = strpos($source, 'case "'.$name.'":');
    if($start === false) throw new \Exception("not found: ".$name);
    $depth = 0; $len = strlen($source);
    for($i = $start; $i < $len; $i++){
        $ch = $source[$i];
        if($ch === "{") $depth++;
        elseif($ch === "}"){
            $depth--;
            if($depth < 0) throw new \Exception("кейс $name закрылся скобкой, break не найден");
        }
        elseif($depth === 0 && substr($source, $i, 6) === "break;")
            return substr($source, $start, $i - $start + 6);
    }
    throw new \Exception("not closed: ".$name);
}
$core = file_get_contents(isset($argv[1]) ? $argv[1] : __DIR__."/../index.php");
$case = extract_case_source($core, "&edit_typs");
eval("namespace Test5798ui;\nfunction edit_typs_case(\$block){\nglobal \$blocks, \$z;\nswitch(\$block){\n".$case."default: break;\n}\nreturn \$blocks;\n}");
$GLOBALS["z"] = "shop5798";
require_once __DIR__."/../include/field_attrs.php";

# A. Контракт кейса: attrs_tbl доходит до блока
$GLOBALS["blocks"] = array();
$blocks = edit_typs_case("&edit_typs");
expect(isset($blocks["&edit_typs"]["attrs_tbl"]), "кейс &edit_typs выдаёт attrs_tbl таблицы");
$sdVals = $blocks["&edit_typs"]["attrs_tbl"] ?? array();
$vals = array();
foreach($blocks["&edit_typs"]["id"] ?? array() as $k => $tid)
    if($tid === "1001") $vals[] = $sdVals[$k];
expect(in_array('{\"offline\":true}', $vals, TRUE), "offline-таблица: JSON флага в attrs_tbl (экранированный для JS)");
$vals = array();
foreach($blocks["&edit_typs"]["id"] ?? array() as $k => $tid)
    if($tid === "1002") $vals[] = $sdVals[$k];
expect($vals === array(""), "таблица без флага: attrs_tbl пуст");

# B. Рендер edit_types.html настоящим шаблонизатором (харнесс #5231)
function extract_function_source($source, $name){
    $start = strpos($source, "
function ".$name."(");
    if($start === false) throw new \Exception("not found: ".$name);
    $end = strpos($source, "
function ", $start + 1);
    return substr($source, $start, ($end === false ? strlen($source) : $end) - $start);
}
foreach(array("Make_tree", "Parse_block", "Get_file", "Asset_versions") as $fn)
    eval("namespace Test5798ui;\n".extract_function_source($core, $fn));   # без префикса функции уедут в глобальный namespace

$GLOBALS["EDIT_ROWS"] = edit_typs_rows("SELECT c attrs_tbl");   # полная форма строки с attrs_tbl
function Get_block_data($block){
    global $blocks, $z;
    if($block === "&main")
        $blocks[$block]["z"][] = $z;
    $tmp = explode(".", $block);
    if(array_pop($tmp) === "&edit_typs")
        foreach($GLOBALS["EDIT_ROWS"] as $row)
            foreach($row as $key => $value)
                $blocks[$block][$key][] = \FieldAttrsJsString($value);
}
$_SERVER["DOCUMENT_ROOT"] = realpath(__DIR__."/..");
$z = "shop5798";
$GLOBALS["GLOBAL_VARS"] = array("z"=>$z, "user"=>"user", "role"=>"user", "role_id"=>"1",
    "user_id"=>"2", "action"=>"edit_types", "xsrf"=>"x", "token"=>"t", "grants"=>"e30=", "menu_layout"=>"");
$blocks = array();
$_GET = $_REQUEST = array();
Make_tree(Get_file("main.html"), "&main");
$page = Parse_block("&main");

expect(strlen($page) > 0, "edit_types: страница не пустая");
expect(strpos($page, "{_block_.") === FALSE, "edit_types: нет незаполненных вложенных блоков");
expect(strpos($page, "{ATTRS_TBL}") === FALSE, "edit_types: точка attrs_tbl заполнена, не потеряна");
$pos = strpos($page, 'if(t[1001]===undefined)');
expect($pos !== FALSE, "edit_types: блок &Edit_Typs не потерян (t[1001] на странице)");
expect($pos !== FALSE && strpos(substr($page, $pos, 400), '{\"offline\":true}') !== FALSE,
    "edit_types: флаг offline доезжает до t[1001] в JS");
expect(strpos($page, "Offline-таблица (доступна без сети в мобильном)") !== FALSE,
    "edit_types: чекбокс Offline-таблица в сборке меню таблицы");
expect(strpos($page, "toggleOffline") !== FALSE, "edit_types: переключение зовёт toggleOffline");
expect(strpos($page, "Offline: последние N записей (0 — все)") !== FALSE, "edit_types: поле «последние N» в сборке меню таблицы");
expect(strpos($page, "setOfflineN") !== FALSE, "edit_types: поле зовёт setOfflineN");

echo $failures ? "\n$failures FAIL\n" : "\nвсе проверки пройдены\n";
exit($failures ? 1 : 0);
