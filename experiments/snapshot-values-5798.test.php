<?php
namespace Test5798val;   # заглушки в неймспейсе: CI-php грузит ext mysqli (см. PR #5482)
# crm#5798: GET /{db}/snapshot — значения колонок, маски строк одним проходом, меню своей роли.
# Настоящие Snapshot_build, Rec_masks_denial, Grant_1level, Secret_req_hidden ядра; SQL — таблица
# в памяти, которая честно исполняет условия запросов (в т.ч. vals.up!=0). Сравнение значения с
# маской (Construct_WHERE + SELECT в MySQL) заменено Mask_denial: запрещено значение «B» и цель 8003.
#   1) r[1..] строки — значения колонок meta.reqs по порядку: обычное, ссылка id цели, мульти-ссылка
#      через запятую, пароль и чужой Token звёздами, незаполненное — "";
#   2) строка-определение ссылки (up=0, t=цель) — не запись справочника;
#   3) маски: набор строк снапшота = набору записей, которые пропускает Rec_masks_denial на чтение,
#      и для подчинённой таблицы (маски родителя); число запросов не растёт с числом записей;
#   4) меню: FR_RoleID выбирает чужую роль только администратору базы.
# rules: none (defect #5798)
#
# Запуск: php experiments/snapshot-values-5798.test.php (в гейте — через одноимённый .test.js)

$failures = 0;
function expect($cond, $name){
    global $failures;
    if($cond){ echo "PASS: $name\n"; } else { echo "FAIL: $name\n"; $failures++; }
}
function t9n($v){ return preg_match('/^\[RU\](.*?)\[EN\]/s', $v, $m) ? $m[1] : $v; }
function trace($m){}
class Died extends \Exception {}
function my_die($msg, $code = ""){ throw new Died("$code|$msg"); }
foreach(array("ADMINROLE" => 145, "TOKEN" => 125, "SECRET" => 130, "XSRF" => 40, "PASSWORDSTARS" => "******") as $k => $v)
    define(__NAMESPACE__."\\$k", $v);
defined("MYSQLI_ASSOC") || define("MYSQLI_ASSOC", 1);
$GLOBALS["basics"] = array(3 => "SHORT", 6 => "PWD", 8 => "CHARS", 13 => "NUMBER");
function Mask_denial($req, $list, $kind, $ids = array()){
    foreach($list as $v)
        if((string)$v === "B" || (string)$v === "8003")
            return "вне маски ($v)";
    return "";
}

# --- база в памяти: id => [up, t, ord, val] ------------------------------------------------
function build_db($n){
    $db = array(
        2002 => array(0, 13, 0, "Сумма"), 2003 => array(0, 3, 0, "Текст"), 2006 => array(0, 6, 0, "Пароль"),
        1001 => array(0, 8, 0, "Заказы"), 1002 => array(0, 8, 0, "Строки"),
        1003 => array(0, 8, 0, "Клиенты"), 1005 => array(0, 8, 0, "Пользователи"),
        5021 => array(0, 1003, 0, ""),   # определение ссылки на «Клиенты» — up=0, t=цель
        5001 => array(1001, 1001, 0, '{"offline":true}'), 5002 => array(1002, 1002, 0, '{"offline":true}'),
        5003 => array(1003, 1003, 0, ""), 5005 => array(1005, 1005, 0, '{"offline":true}'),
        5011 => array(1001, 5021, 1, "Клиент"), 5012 => array(1001, 2002, 2, "Сумма"),
        5013 => array(1001, 2006, 3, "Пароль"), 5014 => array(1001, 2003, 4, "Отдел"),
        5022 => array(1002, 2003, 1, "Комментарий"), 125 => array(1005, 2003, 1, "Token"),
        8001 => array(1, 1003, 0, "ООО Альфа"), 8002 => array(1, 1003, 0, "ООО Бета"), 8003 => array(1, 1003, 0, "ООО Гамма"),
        9101 => array(1, 1005, 0, "ivan"), 9102 => array(1, 1005, 0, "petr"),
        9201 => array(9101, 125, 1, "tok-ivan"), 9202 => array(9102, 125, 1, "tok-petr"),
        6000 => array(1, 42, 0, "Менеджер"), 6100 => array(1, 42, 0, "Бухгалтер"),
        6010 => array(6000, 151, 1, "Заказы"), 6110 => array(6100, 151, 1, "Зарплаты"),
    );
    $vid = 100000;
    for($k = 0; $k < $n; $k++){
        $rec = 10000 + $k;
        $db[$rec] = array(1, 1001, 0, "З-$k");
        $db[++$vid] = array($rec, 5012, 2, (string)(100 + $k));
        if($k % 4 !== 3)   # каждый четвёртый — без отдела
            $db[++$vid] = array($rec, 5014, 4, array("A", "B", "C")[$k % 3]);
        $db[++$vid] = array($rec, 8001 + ($k % 3), 1, "5011");
        if($k % 5 === 0)   # мульти-ссылка
            $db[++$vid] = array($rec, 8003, 1, "5011");
        if($k === 1)
            $db[++$vid] = array($rec, 5013, 3, "hash");
        if($k % 2 === 0){   # подчинённая запись «Строки» под заказом
            $db[20000 + $k] = array($rec, 1002, 1, "строка $k");
            $db[++$vid] = array(20000 + $k, 5022, 1, $k % 12 === 0 ? "B" : "ок");
        }
    }
    return $db;
}

class FakeResult {
    public $rows; public $i = 0;
    function __construct($r){ $this->rows = array_values($r); }
    function fetch_all($mode = MYSQLI_ASSOC){ return $this->rows; }
}
function mysqli_fetch_array($res){
    if(!($res instanceof FakeResult)) return FALSE;
    return isset($res->rows[$res->i]) ? $res->rows[$res->i++] : FALSE;
}
function db_rows($pred){
    $out = array();
    foreach($GLOBALS["DB"] as $id => $r)
        if($pred($id, $r)) $out[] = array("id" => (string)$id, "up" => (string)$r[0], "t" => (string)$r[1], "ord" => (string)$r[2], "val" => $r[3]);
    usort($out, function($a, $b){ return array((int)$a["up"], (int)$a["ord"], (int)$a["id"]) <=> array((int)$b["up"], (int)$b["ord"], (int)$b["id"]); });
    return $out;
}
function num($re, $sql){ return preg_match($re, $sql, $m) ? (int)$m[1] : NULL; }
function ids_in($re, $sql){ return preg_match($re, $sql, $m) ? array_map(function($x){ return trim($x, " '"); }, explode(",", $m[1])) : array(); }
function owner($r){ return isset($GLOBALS["DB"][$r[0]]) ? $GLOBALS["DB"][$r[0]] : NULL; }
function tables_and_reqs(){   # одна строка на (obj × req), NULL-строка req_* — у obj без реквизитов
    $out = array();
    foreach(db_rows(function($id, $r){ return $r[0] === 0 && $id != $r[1] && $r[1] != 0; }) as $obj){
        $reqs = db_rows(function($id, $r) use ($obj){ return $r[0] == $obj["id"]; });
        usort($reqs, function($a, $b){ return (int)$a["ord"] <=> (int)$b["ord"]; });
        $base = array("id" => $obj["id"], "up" => $obj["up"], "t" => $obj["t"], "uniq" => $obj["ord"], "val" => $obj["val"]);
        if(!count($reqs))
            $out[] = $base + array("req_t" => NULL, "ref_id" => NULL, "ref" => NULL, "attrs" => NULL, "ord" => NULL
                , "base_typ" => NULL, "req_val" => NULL, "arr_id" => NULL);
        foreach($reqs as $req){
            $typ = isset($GLOBALS["DB"][(int)$req["t"]]) ? $GLOBALS["DB"][(int)$req["t"]] : NULL;
            $ref = ($typ !== NULL && $typ[0] === 0 && isset($GLOBALS["DB"][(int)$typ[1]])
                    && $GLOBALS["DB"][(int)$typ[1]][1] != $typ[1] && (int)$typ[1] > 17) ? (int)$typ[1] : NULL;
            $out[] = $base + array("req_t" => (string)$req["id"], "ref_id" => $req["t"], "ref" => $ref !== NULL ? (string)$ref : NULL
                , "attrs" => $req["val"], "ord" => $req["ord"]
                , "base_typ" => $ref !== NULL ? (string)$GLOBALS["DB"][$ref][1] : ($typ !== NULL ? (string)$typ[1] : NULL)
                , "req_val" => $ref !== NULL ? $GLOBALS["DB"][$ref][3] : ($typ !== NULL ? $typ[3] : ""), "arr_id" => NULL);
        }
    }
    return $out;
}

function Exec_sql_parents($sql, $msg){
    if(strpos($msg, "Snapshot: parents of ") === 0){
        $tid = num('/t=(\d+)/', $sql);
        $ups = array();
        foreach(db_rows(function($id, $r) use ($tid){ return $r[1] === $tid && $r[0] > 1; }) as $row)
            $ups[$row["up"]] = array("up" => $row["up"]);
        return new FakeResult(array_values($ups));
    }
    if($msg === "Snapshot: parents"){
        $ids = ids_in('/id IN\(([^)]+)\)/', $sql);
        return new FakeResult(db_rows(function($id, $r) use ($ids){ return in_array((string)$id, $ids, TRUE) && $r[0] !== 0; }));
    }
    return NULL;
}

function Exec_sql($sql, $msg){
    $GLOBALS["QN"]++;
    if(($res = Exec_sql_parents($sql, $msg)) !== NULL)
        return $res;
    if($msg === "Snapshot: tables and reqs")
        return new FakeResult(tables_and_reqs());
    if(strpos($msg, "Snapshot: rows of ") === 0){   # условия запроса исполняются как написаны
        $tid = num('/vals\.t=(\d+)/', $sql);
        $noMeta = strpos($sql, "vals.up!=0") !== FALSE;
        $out = array();
        foreach(db_rows(function($id, $r) use ($tid, $noMeta){ return $r[1] == $tid && $r[1] != $id && $r[1] != $r[0] && (!$noMeta || $r[0] != 0); }) as $row)
            $out[] = array("id" => $row["id"], "t" => $row["t"], "val" => $row["val"], "up" => $row["up"], "val_ord" => $row["ord"]);
        usort($out, function($a, $b){ return (int)$a["id"] <=> (int)$b["id"]; });
        return new FakeResult($out);
    }
    if($msg === "Snapshot: values"){
        $ids = ids_in('/up IN\(([^)]+)\)/', $sql);
        return new FakeResult(db_rows(function($id, $r) use ($ids){ return in_array((string)$r[0], $ids, TRUE); }));
    }
    if(($msg === "Snapshot: masked reqs") || ($msg === "Get masked reqs")){   # колонки и t их определения
        $up = num('/req\.up=(\d+)/', $sql);
        $out = array();
        foreach(db_rows(function($id, $r) use ($up){ return $r[0] === $up; }) as $req)
            if(isset($GLOBALS["DB"][(int)$req["t"]]))
                $out[] = array("id" => $req["id"], "t" => (string)$GLOBALS["DB"][(int)$req["t"]][1]);
        return new FakeResult($out);
    }
    if($msg === "Snapshot: masked values"){
        $tid = num('/r\.t=(\d+)/', $sql);
        $ts = ids_in('/v\.t IN\(([^)]+)\)/', $sql);
        $vs = ids_in('/v\.val IN\(([^)]+)\)/', $sql);
        return new FakeResult(db_rows(function($id, $r) use ($tid, $ts, $vs){
            $own = owner($r);
            return $own !== NULL && $own[1] === $tid && $own[0] !== 0 && (in_array((string)$r[1], $ts, TRUE) || in_array((string)$r[3], $vs, TRUE));
        }));
    }
    if($msg === "Snapshot: masked main values"){
        $tid = num('/t=(\d+)/', $sql);
        return new FakeResult(db_rows(function($id, $r) use ($tid){ return $r[1] === $tid && $r[0] !== 0; }));
    }
    if($msg === "Get record for masks"){
        $id = num('/id=(\d+)/', $sql);
        return new FakeResult(isset($GLOBALS["DB"][$id]) ? array(array("t" => (string)$GLOBALS["DB"][$id][1], "up" => (string)$GLOBALS["DB"][$id][0], "val" => $GLOBALS["DB"][$id][3])) : array());
    }
    if($msg === "Get record values for masks"){
        $up = num('/up=(\d+)/', $sql);
        return new FakeResult(db_rows(function($id, $r) use ($up){ return $r[0] === $up; }));
    }
    if($msg === "Check grants to parent of this as ref")
        return new FakeResult(array());
    if(strpos($msg, "Snapshot: menu of role ") === 0){
        $up = num('/up=(\d+)/', $sql);
        return new FakeResult(db_rows(function($id, $r) use ($up){ return $r[1] === 151 && $r[0] === $up; }));
    }
    if($msg === "Snapshot: menu values")
        return new FakeResult(array());
    if(strpos($msg, "Snapshot: colver of ") === 0){
        $tid = num('/SELECT id FROM \w+ WHERE t=(\d+) AND t!=up AND up!=0\)/', $sql);
        $recs = array();
        foreach(db_rows(function($id, $r) use ($tid){ return $r[1] == $tid && $r[1] != $r[0] && $r[0] != 0; }) as $rec)
            $recs[] = (string)$rec["id"];
        $cn = 0; $sl = 0; $sc = 0;
        foreach(db_rows(function($id, $r) use ($recs){ return in_array($r[0], $recs); }) as $row){
            $cn++; $sl += strlen((string)$row["val"]); $sc += crc32((string)$row["val"]);
        }
        return new FakeResult(array(array("cn" => (string)$cn, "sl" => (string)$sl, "sc" => (string)$sc)));
    }
    throw new \Exception("неожиданный запрос: $msg");
}

# --- функции ядра как есть -----------------------------------------------------------------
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
    return NULL;
}
$core = file_get_contents(isset($argv[1]) ? $argv[1] : __DIR__."/../index.php");
$code = "";
foreach(array("Snapshot_build", "Rec_masks_denial", "Grant_1level", "Superuser_role_menu_request", "Secret_req_hidden") as $fn){
    $f = core_function($core, $fn);
    if($f === NULL){ fwrite(STDERR, "В ядре нет функции $fn — мерка потеряла предмет\n"); exit(1); }
    $code .= $f;
}
foreach(array("Snapshot_row_values", "Snapshot_masks_denied", "Snapshot_parents_denied") as $fn)   # помощники сбора — если есть
    $code .= (string)core_function($core, $fn);
eval("namespace ".__NAMESPACE__.";\n".$code);
require_once __DIR__."/../include/field_attrs.php";
$GLOBALS["z"] = "db5798val";

function run_snapshot($user, $grants, $req = array(), $role_id = 6000){
    $GLOBALS["GLOBAL_VARS"] = array("user" => $user, "user_id" => ($user === "admin") ? 0 : 9101, "role_id" => $role_id);
    $GLOBALS["GRANTS"] = $grants;
    $_REQUEST = $req;
    $GLOBALS["QN"] = 0;
    return json_decode(json_encode(Snapshot_build("db5798val", $grants)), true);
}
function by_id($r, $tid){
    $out = array();
    foreach(isset($r["rows"][$tid]["rows"]) ? $r["rows"][$tid]["rows"] : array() as $row) $out[$row["i"]] = $row;
    return $out;
}
$reader = array(1001 => "READ", 1002 => "READ", 1003 => "READ", 1005 => "READ");

# 1) значения колонок
$GLOBALS["DB"] = build_db(12);
$r = run_snapshot("ivan", $reader);
$cols = array_map(function($q){ return $q["id"]; }, $r["meta"]["1001"]["reqs"]);
expect($cols === array(5011, 5012, 5013, 5014), "meta.reqs «Заказов» — колонки по порядку");
$o = by_id($r, 1001);
expect(isset($o[10000]) && $o[10000]["r"] === array("З-0", "8001,8003", "100", "", "A"), "r: главное, мульти-ссылка через запятую, число, пустой пароль, текст");
expect(isset($o[10001]) && $o[10001]["r"] === array("З-1", "8002", "101", "******", "B"), "r: пароль звёздами, не хешем");
expect(isset($o[10003]) && $o[10003]["r"] === array("З-3", "8001", "103", "", ""), "r: незаполненная колонка — пустая строка");
$s = by_id($r, 1002);
expect(isset($s[20000]) && $s[20000]["u"] === 10000 && $s[20000]["r"] === array("строка 0", "B"), "подчинённая таблица: родитель в u, значение колонки в r");
$u = by_id($r, 1005);
expect(isset($u[9101]) && $u[9101]["r"] === array("ivan", "tok-ivan"), "свой Token виден владельцу");
expect(isset($u[9102]) && $u[9102]["r"] === array("petr", "******"), "чужой Token — звёздами (python2node#1449)");

# 2) определение ссылки — не запись справочника
$c = by_id($r, 1003);
expect(array_keys($c) === array(8001, 8002, 8003) && $r["rows"]["1003"]["count"] === 3, "справочник-цель: только записи, без строки-определения ссылки up=0");

# 3) маски: тот же отбор, что Rec_masks_denial на чтение, и запросов не больше на больших таблицах
$masks = $reader + array("mask" => array(5014 => array("%" => "READ"), 5011 => array("%" => "READ"), 5022 => array("%" => "READ")));
$counts = array();
foreach(array(30, 300) as $n){
    $GLOBALS["DB"] = build_db($n);
    $r = run_snapshot("ivan", $masks);
    $counts[$n] = $GLOBALS["QN"];
    foreach(array(1001, 1002, 1003) as $tid){
        $GLOBALS["GLOBAL_VARS"]["user"] = "ivan"; $GLOBALS["GRANTS"] = $masks;
        $want = array();
        foreach($GLOBALS["DB"] as $id => $row)
            if($row[1] === $tid && $row[0] !== 0 && $row[0] !== $tid && Rec_masks_denial($id, NULL, 0, FALSE) === "")
                $want[] = $id;
        $got = array_keys(by_id($r, $tid));
        $total = count(array_filter($GLOBALS["DB"], function($row) use ($tid){ return $row[1] === $tid && $row[0] !== 0 && $row[0] !== $tid; }));
        expect($got === $want && $r["rows"][$tid]["count"] === count($want), "маски, $n заказов: таблица $tid — те же записи, что пропускает Rec_masks_denial (".count($want)." из $total)");
    }
}
expect($counts[300] - $counts[30] <= 4, "маски: запросов при 300 заказах не больше, чем при 30 (+чанки): ".$counts[30]." → ".$counts[300]);

# 4) меню: чужая роль — только администратору базы
$GLOBALS["DB"] = build_db(2);
$r = run_snapshot("ivan", $reader, array("FR_RoleID" => "6100"));
expect(count($r["menu"]) === 1 && $r["menu"][0]["name"] === "Заказы", "не-админ с FR_RoleID чужой роли получает меню своей роли");
$r = run_snapshot("admin", array(), array("FR_RoleID" => "6100"), 0);
expect(count($r["menu"]) === 1 && $r["menu"][0]["name"] === "Зарплаты", "администратор выбирает роль через FR_RoleID");

echo $failures ? "\n$failures FAIL\n" : "\nвсе проверки пройдены\n";
exit($failures ? 1 : 0);
