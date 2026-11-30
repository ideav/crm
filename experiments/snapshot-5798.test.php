<?php
namespace Test5798snap;   # свои mysqli-заглушки в неймспейсе — CI-php грузит ext mysqli, глобальные
                          # mysqli_* рушатся Cannot redeclare (см. PR #5482)
# crm#5798 gram-mobile: GET /{db}/snapshot — offline-снапшот роли. Настоящая Snapshot_build ядра
# берётся как есть; SQL подменён таблицей в памяти (Exec_sql/mysqli_fetch_array в неймспейсе),
# права — настоящим Grant_1level ядра, маски строк — заглушкой Rec_masks_denial: здесь проверяется
# проводка масок снапшотом, сам канонический механизм масок (Construct_WHERE) покрыт своими тестами.
#   1) meta собирает только offline-таблицы (#5815: флаг offline в self-descriptor таблицы),
#      ссылочная колонка несёт цель; цель ссылки — в refs и в rows (справочники читаются целиком);
#   2) не-offline таблица отсутствует и в meta, и в rows;
#   3) BARRED/не выданная роли таблица исключена из rows молча, ответ не роняется (roles.md:236);
#      в meta остаётся — как metadata (#5786); admin читает и её;
#   4) generated есть; count = числу строк снапшота; строка вне маски роли скрыта и из count,
#      и из rows;
#   5) db в ответе = имя базы; пункты меню роли — name/url/icon/params (151/153/391/158);
#      суперпользователь (user_id=0) получает меню роли admin (#5173).
#
# Запуск: php experiments/snapshot-5798.test.php (в гейте — через одноимённый .test.js)

$failures = 0;
function expect($cond, $name){
    global $failures;
    if($cond){ echo "PASS: $name\n"; } else { echo "FAIL: $name\n"; $failures++; }
}
function t9n($v){ return preg_match('/^\[RU\](.*?)\[EN\]/s', $v, $m) ? $m[1] : $v; }
function trace($m){}
class Died extends \Exception {}
function my_die($msg, $code = ""){ throw new Died("$code|$msg"); }
define(__NAMESPACE__."\\ADMINROLE", 145);
define(__NAMESPACE__."\\TOKEN", 41); define(__NAMESPACE__."\\SECRET", 40); define(__NAMESPACE__."\\XSRF", 39);
define(__NAMESPACE__."\\PASSWORDSTARS", "***");
defined("MYSQLI_ASSOC") || define("MYSQLI_ASSOC", 1);

# --- база в памяти: id => [up, t, ord, val] ------------------------------------------------
# t у up=0-объектов — как в ядре: таблица и термин несут базовый тип (≤17), тип ссылки несёт
# id таблицы-цели (>17) — «Reference: the type is not a base type» (case "metadata").
$GLOBALS["DB"] = array(
    # термины (типы реквизитов)
    2002 => array(0, 13, 0, "Сумма"),
    # таблицы
    1001 => array(0, 8, 0, "Заявки"),      # offline
    1002 => array(0, 8, 0, "Комментарии"), # не offline
    1003 => array(0, 3, 0, "Поставщики"),  # справочник — цель ссылки
    1004 => array(0, 8, 0, "Секретное"),   # offline, но BARRED у роли
    5021 => array(0, 1003, 0, "Поставщик"),   # тип ссылки на 1003
    153  => array(0, 13, 0, "Адрес"), 158 => array(0, 13, 0, "Параметры"), 391 => array(0, 13, 0, "Иконка"),
    # self-descriptors (up=id, t=id, ord=0) — флаг offline живёт здесь (#5815)
    5001 => array(1001, 1001, 0, '{"offline":true}'),
    5002 => array(1002, 1002, 0, ""),
    5003 => array(1003, 1003, 0, ""),
    5004 => array(1004, 1004, 0, '{"offline":true,"offline_n":1}'),
    # колонки
    5011 => array(1001, 5021, 1, "Контрагент"), 5012 => array(1001, 2002, 2, "Сумма"),
    5022 => array(1002, 2002, 1, "Текст"), 5031 => array(1003, 2002, 1, "ИНН"),
    5013 => array(1001, 5023, 3, "Гриф-ссылка"), 5023 => array(0, 1004, 0, "Гриф-тип"),
    5014 => array(1001, 2002, 4, "Партии"),   # массивовая колонка (arr_id) — слот r[] остаётся пустым
    5041 => array(1004, 2002, 1, "Гриф"),
    # записи
    7001 => array(1, 1001, 0, "З-2026-0101"), 7002 => array(1, 1001, 0, "З-2026-0102"),
    7100 => array(7001, 1001, 1, "строка заявки"),   # подчинённая запись
    # значения колонок — как пишет ядро (_m_new, «Insert new non-empty req» / «Insert new Ref req»):
    # обычное — up=запись, t=колонка (id реквизита), val=значение; ссылка — up=запись, t=цель, val=колонка
    7201 => array(7001, 8001, 1, "5011"), 7202 => array(7001, 5012, 1, "1200"),
    7203 => array(7001, 9500, 1, "5013"), 7204 => array(7002, 8002, 1, "5011"),
    7205 => array(7002, 5012, 1, "1300"), 7101 => array(7100, 8001, 1, "5011"),
    8001 => array(1, 1003, 0, "ООО Альфа"), 8002 => array(1, 1003, 0, "ООО Бета"),
    9001 => array(1, 1002, 0, "К1"),
    9500 => array(1, 1004, 0, "секрет"), 9501 => array(1, 1004, 0, "гриф-запись"),
    # роль и её меню (151/153/391/158 — docs/kb/roles.md:24)
    6000 => array(1, 42, 0, "Менеджер"),
    6010 => array(6000, 151, 1, "Заявки"), 6011 => array(6000, 151, 2, "Отчёт"),
    6013 => array(6010, 153, 0, "object/1001"), 6014 => array(6010, 391, 0, "cart"),
    6015 => array(6011, 153, 0, "report/1"), 6016 => array(6011, 158, 0, "FR_X=1"),
    6020 => array(6010, 158, 0, "FR_X=1;offline=1"),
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
function db_rows($pred){
    $out = array();
    foreach($GLOBALS["DB"] as $id => $r)
        if($pred($id, $r)) $out[] = array("id" => (string)$id, "up" => (string)$r[0], "t" => (string)$r[1], "ord" => (string)$r[2], "val" => $r[3]);
    usort($out, function($a, $b){ return array((int)$a["id"], (int)$a["ord"]) <=> array((int)$b["id"], (int)$b["ord"]); });
    return $out;
}
function Exec_sql($sql, $msg){
    if($msg === "Snapshot: tables and reqs"){   # тот же сбор, что у metadata: одна строка на (obj × req),
        $out = array();                         # NULL-строка req_* — только у obj без реквизитов (настоящий LEFT JOIN)
        foreach(db_rows(function($id, $r){ return $r[0] === 0 && $id != $r[1] && $r[1] != 0; }) as $obj){
            $reqs = db_rows(function($id, $r) use ($obj){ return $r[0] == $obj["id"]; });
            if(!count($reqs))
                $out[] = array("id" => $obj["id"], "up" => $obj["up"], "t" => $obj["t"], "uniq" => $obj["ord"], "val" => $obj["val"]
                    , "req_t" => NULL, "ref_id" => NULL, "ref" => NULL, "attrs" => NULL, "ord" => NULL
                    , "base_typ" => NULL, "req_val" => NULL, "arr_id" => NULL);
            foreach($reqs as $req){
                $typ = isset($GLOBALS["DB"][(int)$req["t"]]) ? $GLOBALS["DB"][(int)$req["t"]] : NULL;   # typs join
                $ref = ($typ !== NULL && isset($GLOBALS["DB"][(int)$typ[1]])
                        && $GLOBALS["DB"][(int)$typ[1]][1] != $typ[1]) ? (int)$typ[1] : NULL;           # refs join: refs.id=typs.t, refs.t!=refs.id
                $baseTyp = $ref !== NULL ? (string)$GLOBALS["DB"][$ref][1] : ($typ !== NULL ? (string)$typ[1] : NULL);
                $refVal = $ref !== NULL ? $GLOBALS["DB"][$ref][3] : ($typ !== NULL ? $typ[3] : "");
                $out[] = array("id" => $obj["id"], "up" => $obj["up"], "t" => $obj["t"], "uniq" => $obj["ord"], "val" => $obj["val"]
                    , "req_t" => (string)$req["id"], "ref_id" => $req["t"], "ref" => $ref !== NULL ? (string)$ref : NULL
                    , "attrs" => $req["val"], "ord" => $req["ord"], "base_typ" => $baseTyp, "req_val" => $refVal, "arr_id" => ($req["id"] === "5014" ? "4999" : NULL));
            }
        }
        return new FakeResult($out);
    }
    if(strpos($msg, "Snapshot: rows of ") === 0){
        $tid = (int)substr($msg, strlen("Snapshot: rows of "));
        $rows = db_rows(function($id, $r) use ($tid){ return $r[1] == $tid && $r[1] != $r[0] && $r[0] != 0; });
        if(strpos($sql, "ORDER BY vals.id DESC") !== FALSE){
            $rows = array_reverse($rows);
            if(preg_match('/LIMIT (\d+)/', $sql, $lm))
                $rows = array_slice($rows, 0, (int)$lm[1]);
        }
        $out = array();
        foreach($rows as $row)
            $out[] = array("id" => $row["id"], "t" => $row["t"], "val" => $row["val"], "up" => $row["up"], "val_ord" => $row["ord"]);
        return new FakeResult($out);
    }
    if(strpos($msg, "Snapshot: values of ") === 0){
        preg_match('/vals\.up IN\(([^)]*)\) AND vals\.t IN\(([^)]*)\)/', $sql, $m);
        $ups = isset($m[1]) ? array_map('intval', explode(",", $m[1])) : array();
        $ters = isset($m[2]) ? array_map('intval', explode(",", $m[2])) : array();
        $out = array();
        foreach(db_rows(function($id, $r) use ($ups, $ters){ return in_array($r[0], $ups) && in_array($r[1], $ters) && $r[0] != 0; }) as $row)
            $out[] = array("up" => $row["up"], "t" => $row["t"], "val" => $row["val"]);
        return new FakeResult($out);
    }
    if(strpos($msg, "Snapshot: missing of ") === 0){
        $tid = (int)substr($msg, strlen("Snapshot: missing of "));
        preg_match('/AND vals\.id IN\(([^)]*)\)/', $sql, $m);
        $ids = array_map('intval', explode(",", $m[1]));
        $out = array();
        foreach(db_rows(function($id, $r) use ($tid, $ids){ return $r[1] == $tid && in_array((int)$id, $ids) && $r[0] != 0; }) as $row)
            $out[] = array("id" => $row["id"], "t" => $row["t"], "val" => $row["val"], "up" => $row["up"], "val_ord" => $row["ord"]);
        return new FakeResult($out);
    }
    if(strpos($msg, "Snapshot: colver of ") === 0){
        preg_match('/SELECT id FROM \w+ WHERE t=(\d+) AND t!=up AND up!=0\)/', $sql, $s);
        $tid = (int)$s[1];
        $recs = array();
        foreach(db_rows(function($id, $r) use ($tid){ return $r[1] == $tid && $r[1] != $r[0] && $r[0] != 0; }) as $rec)
            $recs[] = (string)$rec["id"];
        $cn = 0; $sl = 0; $sc = 0;
        foreach(db_rows(function($id, $r) use ($recs){ return in_array($r[0], $recs); }) as $row){
            $cn++; $sl += strlen((string)$row["val"]); $sc += crc32((string)$row["val"]);
        }
        return new FakeResult(array(array("cn" => (string)$cn, "sl" => (string)$sl, "sc" => (string)$sc)));
    }
    if($msg === "Snapshot: values"){   # значения записей: up IN(...) ORDER BY up, ord, id
        preg_match('/up IN\(([^)]+)\)/', $sql, $m);
        $ids = array_map('intval', explode(",", $m[1]));
        $out = db_rows(function($id, $r) use ($ids){ return in_array($r[0], $ids); });
        usort($out, function($a, $b){ return array((int)$a["up"], (int)$a["ord"], (int)$a["id"]) <=> array((int)$b["up"], (int)$b["ord"], (int)$b["id"]); });
        return new FakeResult($out);
    }
    if($msg === "Snapshot: masked reqs"){   # колонки таблицы и базовый тип их определения (def.t)
        preg_match('/req\.up=(\d+)/', $sql, $m);
        $out = array();
        foreach(db_rows(function($id, $r) use ($m){ return $r[0] == $m[1]; }) as $req)
            if(isset($GLOBALS["DB"][(int)$req["t"]]))
                $out[] = array("id" => $req["id"], "t" => (string)$GLOBALS["DB"][(int)$req["t"]][1]);
        return new FakeResult($out);
    }
    if($msg === "Snapshot: masked values"){   # значения колонок с масками у записей таблицы
        preg_match('/r\.t=(\d+)/', $sql, $mt);
        $ts = preg_match('/v\.t IN\(([^)]+)\)/', $sql, $m1) ? array_map('intval', explode(",", $m1[1])) : array();
        $vs = preg_match('/v\.val IN\(([^)]+)\)/', $sql, $m2) ? array_map(function($x){ return trim($x, "'"); }, explode(",", $m2[1])) : array();
        return new FakeResult(db_rows(function($id, $r) use ($mt, $ts, $vs){
            $own = isset($GLOBALS["DB"][$r[0]]) ? $GLOBALS["DB"][$r[0]] : NULL;
            return $own !== NULL && $own[1] == $mt[1] && $own[0] != 0 && (in_array($r[1], $ts) || in_array((string)$r[3], $vs, TRUE));
        }));
    }
    if(strpos($msg, "Snapshot: parents of ") === 0){   # родители подчинённых записей таблицы
        preg_match('/t=(\d+)/', $sql, $m);
        $ups = array();
        foreach(db_rows(function($id, $r) use ($m){ return $r[1] == $m[1] && $r[0] > 1; }) as $row)
            $ups[$row["up"]] = array("up" => $row["up"]);
        return new FakeResult(array_values($ups));
    }
    if($msg === "Snapshot: parents"){
        preg_match('/id IN\(([^)]+)\)/', $sql, $m);
        $ids = array_map('intval', explode(",", $m[1]));
        return new FakeResult(db_rows(function($id, $r) use ($ids){ return in_array($id, $ids) && $r[0] != 0; }));
    }
    if($msg === "Snapshot: masked main values"){
        preg_match('/t=(\d+)/', $sql, $m);
        return new FakeResult(db_rows(function($id, $r) use ($m){ return $r[1] == $m[1] && $r[0] != 0; }));
    }
    if($msg === "Check grants to parent of this as ref"){   # таблицы, на которые ссылается колонка разрешённой таблицы
        preg_match('/ref\.t=(\d+)/', $sql, $m);
        $up = array();
        foreach($GLOBALS["DB"] as $id => $r)   # типы ссылок на эту таблицу
            if($r[0] === 0 && $r[1] == $m[1] && $id != $r[1])
                foreach($GLOBALS["DB"] as $id2 => $r2)   # колонки этого типа
                    if($r2[0] != 0 && $r2[1] == $id && !isset($up[$r2[0]]))
                        $up[$r2[0]] = array("up" => $r2[0]);
        return new FakeResult(array_values($up));
    }
    if(strpos($msg, "Snapshot: menu of role ") === 0){
        preg_match('/up=(\d+)/', $sql, $m);
        $out = array();
        foreach(db_rows(function($id, $r) use ($m){ return $r[1] == 151 && $r[0] == $m[1]; }) as $row)
            $out[] = array("id" => $row["id"], "val" => $row["val"], "ord" => $row["ord"]);
        return new FakeResult($out);
    }
    if($msg === "Snapshot: menu values"){
        preg_match('/up IN\(([^)]+)\)/', $sql, $m);
        $ids = array_map('intval', explode(",", $m[1]));
        $out = array();
        foreach(db_rows(function($id, $r) use ($ids){ return in_array($r[0], $ids); }) as $row)
            $out[] = array("up" => $row["up"], "t" => $row["t"], "val" => $row["val"]);
        return new FakeResult($out);
    }
    throw new \Exception("неожиданный запрос: $msg");
}
function Rec_masks_denial($id, $fields = NULL, $typ = 0, $write = TRUE){
    return in_array((int)$id, $GLOBALS["MASK_DENIED"]) ? "вне маски роли" : "";
}
# Сравнение значения с маской (Construct_WHERE + SELECT) без MySQL: значение «вне маски», если его
# запись — в MASK_DENIED (ids у маски по значению — id строк значений, их up — запись).
function Mask_denial($req, $list, $kind, $ids = array()){
    foreach($ids as $vid)
        if(isset($GLOBALS["DB"][$vid]) && in_array($GLOBALS["DB"][$vid][0], $GLOBALS["MASK_DENIED"]))
            return "вне маски роли";
    return "";
}
$GLOBALS["basics"] = array(3 => "SHORT", 8 => "CHARS", 13 => "NUMBER");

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
    fwrite(STDERR, "В ядре нет функции $name — мерка потеряла предмет\n");
    exit(1);
}
$path = isset($argv[1]) ? $argv[1] : __DIR__."/../index.php";
$core = file_get_contents($path);
$code = "";
foreach(array("Snapshot_build", "Snapshot_row_values", "Snapshot_masks_denied", "Snapshot_parents_denied", "Grant_1level", "Superuser_role_menu_request", "Menu_offline_marked", "Secret_req_hidden") as $fn)
    $code .= core_function($core, $fn);
eval("namespace Test5798snap;\n".$code);
# Диспетчеризация: кейс "snapshot" обязан стоять в switch ядра — в #5818 он однажды исчез
# между проверкой и коммитом, и тест этого не заметил. Поведенчески кейс без живой базы
# не проверить — точечная текстовая стража, законное исключение (TEXT-ASSERT-OK в PR).
expect(strpos($core, 'case "snapshot":') !== FALSE, "диспетчеризация: кейс snapshot в switch ядра");
require_once __DIR__."/../include/field_attrs.php";
$GLOBALS["z"] = "db5798snap";

function run_snapshot($user, $grants, $role_id = 6000){
    $GLOBALS["GLOBAL_VARS"] = array("user" => $user, "user_id" => ($user === "admin") ? 0 : 4263, "role_id" => $role_id);
    $GLOBALS["GRANTS"] = $grants;
    $_REQUEST = array();
    return json_decode(json_encode(Snapshot_build("db5798snap", $grants)), true);   # как на проводе: строковые ключи
}

$GLOBALS["MASK_DENIED"] = array();
$reader = array(1001 => "READ");   # «Поставщики» 1003 — READ по ссылке из «Заявок» (Grant_1level)

# 1+5. offline-таблицы, ссылка, db/generated
$r = run_snapshot("ivan", $reader);
expect($r["db"] === "db5798snap", "db в ответе = имя базы");
expect(isset($r["generated"]) && strtotime($r["generated"]) !== FALSE, "generated — дата в формате date(c)");
expect(isset($r["meta"]["1001"]) && $r["meta"]["1001"]["field_attrs"]["offline"] === TRUE, "meta: offline-таблица «Заявки» с флагом");
expect($r["meta"]["1001"]["granted"] === "READ", "meta: уровень гранта роли, как в metadata");
expect($r["meta"]["1001"]["reqs"][0]["orig"] === 1003 && $r["meta"]["1001"]["reqs"][0]["ref"] === 1003, "meta: ссылочная колонка несёт цель");
expect($r["meta"]["1001"]["reqs"][1]["id"] === 5012 && $r["meta"]["1001"]["reqs"][1]["type"] === "13", "meta: обычная колонка — id колонки, базовый тип в type");
expect($r["refs"] === array("1003" => array(1001), "1004" => array(1001)), "refs: цели ссылок отдельными ключами, у каждой — offline-таблицы");
expect(isset($r["rows"]["1003"]) && $r["rows"]["1003"]["count"] === 2, "rows: справочник-цель читается целиком");

# 2. не-offline — нигде
expect(!isset($r["meta"]["1002"]) && !isset($r["rows"]["1002"]), "не-offline таблица отсутствует в meta и rows");
expect(!isset($r["meta"]["1003"]), "справочник без флага не попадает в meta");
expect(!isset($r["meta"]["153"]) && !isset($r["meta"]["391"]), "типы реквизитов меню не попадают в meta");

# 4. count/generated и состав строк
expect($r["rows"]["1001"]["count"] === 3 && count($r["rows"]["1001"]["rows"]) === 3, "count соответствует числу строк снапшота");
$ids = array_map(function($x){ return $x["i"]; }, $r["rows"]["1001"]["rows"]);
expect($ids === array(7001, 7002, 7100), "подчинённые строки тоже в снапшоте");
expect($r["rows"]["1001"]["rows"][0] === array("i" => 7001, "u" => 1, "o" => 0, "r" => array("З-2026-0101", "8001", "1200", "9500", "")), "строка — i/u/o/r: главное, значения по порядку reqs; массивовая колонка — пустой слот, ключи сплошные");

# 3. BARRED и без гранта — молча из rows, в meta остаются (roles.md:236, #5786)
$r = run_snapshot("ivan", array(1001 => "READ", 1004 => "BARRED"));
expect(isset($r["meta"]["1004"]) && $r["meta"]["1004"]["granted"] === "BARRED", "BARRED-таблица видна в meta, как в metadata");
expect(!isset($r["rows"]["1004"]), "BARRED-таблица исключена из rows молча");
expect($r["rows"]["1001"]["count"] === 3, "ответ не роняется, остальные offline-таблицы собраны");
$r = run_snapshot("ivan", $reader);
# 1004 читается производным READ (по ссылке с 1001, Grant_1level); offline_n=1 отдаёт последнюю
# запись (9501), 9500 за краем N донесён связью из 7001 («обновление при появлении связи»)
$ids1004 = array_map(function($x){ return $x["i"]; }, $r["rows"]["1004"]["rows"]);
expect(isset($r["rows"]["1004"]) && $ids1004 === array(9500, 9501), "цель ссылки — производный READ; 9500 за краем offline_n донесён связью");
$r = run_snapshot("admin", array());
expect(isset($r["rows"]["1004"]) && $r["rows"]["1004"]["count"] === 2, "admin: offline_n=1 — последняя запись, count полный");
$ids1004 = array_map(function($x){ return $x["i"]; }, $r["rows"]["1004"]["rows"]);
expect($ids1004 === array(9500, 9501), "admin: 9500 донесён связью, выдача в порядке id");

# 4б. маска строки: скрытая строка уходит и из rows, и из count
$GLOBALS["MASK_DENIED"] = array(7002);
$r = run_snapshot("ivan", array(1001 => "READ", "mask" => array(5012 => array("@0" => "READ"))));
expect($r["rows"]["1001"]["count"] === 2, "строка вне маски роли не в count");
$ids = array_map(function($x){ return $x["i"]; }, $r["rows"]["1001"]["rows"]);
expect($ids === array(7001, 7100), "строка вне маски роли не в rows");

# menu роли и суперпользователь (#5173)
$r = run_snapshot("ivan", $reader);
expect(count($r["menu"]) === 2, "menu: пункты меню роли собраны");
expect($r["menu"][0] === array("id" => 6010, "name" => "Заявки", "url" => "object/1001", "icon" => "cart", "params" => "FR_X=1;offline=1", "offline" => TRUE), "menu: name/url/icon/params/offline по ключам");
expect($r["menu"][1]["name"] === "Отчёт" && $r["menu"][1]["url"] === "report/1" && $r["menu"][1]["params"] === "FR_X=1", "menu: второй пункт со своими значениями");
expect(!isset($r["menu"][1]["offline"]), "menu: без маркера поля offline нет");
$r = run_snapshot("admin", array(), 0);
expect($r["menu"] === array(), "суперпользователь: меню роли admin (FR_RoleID=ADMINROLE)");

# 7. BARRED-колонка: значения в r[] выравниваются по reqs meta без дырок
$GLOBALS["MASK_DENIED"] = array();
$r = run_snapshot("ivan", array(1001 => "READ", 1004 => "READ", 5011 => "BARRED"));
expect($r["meta"]["1001"]["reqs"][0]["id"] === 5012, "BARRED-колонка скрыта из meta");
expect($r["rows"]["1001"]["rows"][0]["r"] === array("З-2026-0101", "1200", "9500", ""), "BARRED-колонка: значения в r без дырок (слот массивовой колонки — пустой)");
expect(!isset($r["rows"]["1003"]), "BARRED-ссылка: цель без производного READ не читается");

# 8. Инвалидация: ver — [max_id, count, crc32 главных, N дочерних строк записей, длина+CRC32
# дочерних]; ?ver=1 — лёгкий ответ без значений/донесения/сборки; ver меняется при добавлении
# и при правке значения (в том числе той же длины)
$GLOBALS["MASK_DENIED"] = array();
$r = run_snapshot("ivan", array(1001 => "READ", 1004 => "READ"));
$mainCrc = crc32("З-2026-0101") + crc32("З-2026-0102") + crc32("строка заявки");
$colVals = array("строка заявки", "5011", "5011", "1200", "5013", "5011", "1300");
$colSig = 0;
foreach($colVals as $cv) $colSig += strlen((string)$cv) + crc32((string)$cv);
expect($r["ver"]["1001"] === array(7100, 3, $mainCrc, 7, $colSig), "ver: [max_id, count, crc главных, N дочерних строк, сигнатура дочерних]");
expect($r["ver"]["1004"] === array(9501, 2, crc32("секрет") + crc32("гриф-запись"), 0, 0), "ver на offline_n-пути (выдача DESC) — не перезаписан частичной прогулкой");
expect(!isset($r["ver"]["1002"]), "не-offline таблица без ver");
$_REQUEST["ver"] = "1";
$light = Snapshot_build("db5798snap", array(1001 => "READ", 1004 => "READ"), TRUE);
$_REQUEST = array();
expect(!isset($light["meta"]) && !isset($light["rows"]) && !isset($light["refs"]), "лёгкий режим: meta/rows/refs нет");
expect(isset($light["ver"]["1001"]) && $light["ver"]["1001"] === $r["ver"]["1001"], "лёгкий режим: ver совпадает с полным");
expect(count($light["menu"]) === 2, "лёгкий режим: меню отдаётся");
$GLOBALS["DB"][7003] = array(1, 1001, 0, "З-2026-0103");
$light2 = Snapshot_build("db5798snap", array(1001 => "READ", 1004 => "READ"), TRUE);
expect($light2["ver"]["1001"][1] === 4 && $light2["ver"]["1001"][2] === $mainCrc + crc32("З-2026-0103"), "ver ловит добавление записи");
unset($GLOBALS["DB"][7003]);
$GLOBALS["DB"][7202][3] = "9600";
$light3 = Snapshot_build("db5798snap", array(1001 => "READ", 1004 => "READ"), TRUE);
expect($light3["ver"]["1001"][4] !== $light["ver"]["1001"][4], "ver ловит правку значения колонки");
$GLOBALS["DB"][7202][3] = "1200";
$GLOBALS["DB"][7001][3] = "З-2026-0199";
$light4 = Snapshot_build("db5798snap", array(1001 => "READ", 1004 => "READ"), TRUE);
expect($light4["ver"]["1001"][2] !== $light["ver"]["1001"][2], "ver ловит правку главного значения той же длины");
$GLOBALS["DB"][7001][3] = "З-2026-0101";

# 9. Пустой снапшот (#5835): в базе без offline-таблиц $verOf не определяется вовсе (первое
# присваивание — внутри цикла по таблицам с READ), на проводе ver выходил null; meta/rows/refs
# из PHP array() кодируются как JSON-массивы. Контракт (#5798): словари с ключом-таблицей —
# объекты, у пустого снапшота "meta":{},"rows":{},"refs":{},"ver":{} — и в полном, и в лёгком.
$savedAttrs = array(5001 => $GLOBALS["DB"][5001][3], 5004 => $GLOBALS["DB"][5004][3]);
$GLOBALS["DB"][5001][3] = ""; $GLOBALS["DB"][5004][3] = "";	# снять флаги offline у обеих таблиц
$emptyJson = json_encode(Snapshot_build("db5798snap", array(1001 => "READ")));
expect(strpos($emptyJson, '"ver":{}') !== FALSE, "пустой снапшот: ver — {} на проводе, не null/[] (#5835)");
expect(strpos($emptyJson, '"meta":{}') !== FALSE && strpos($emptyJson, '"rows":{}') !== FALSE && strpos($emptyJson, '"refs":{}') !== FALSE, "пустой снапшот: meta/rows/refs — {} на проводе (#5835)");
$emptyLightJson = json_encode(Snapshot_build("db5798snap", array(1001 => "READ"), TRUE));
expect(strpos($emptyLightJson, '"ver":{}') !== FALSE, "пустой лёгкий: ver — {} на проводе (#5835)");
$GLOBALS["DB"][5001][3] = $savedAttrs[5001]; $GLOBALS["DB"][5004][3] = $savedAttrs[5004];

# 9б. Смешанный случай (#5835, ревью #5836 п.1): offline-таблицы в meta есть (BARRED-таблица в
# meta остаётся, roles.md:236), но READ ни у одной — $read непустой, а Grant_1level даёт
# BARRED/FALSE каждой, continue стоит до первого присваивания $verOf. ver всё равно {}.
$barred = run_snapshot("ivan", array(1001 => "BARRED", 1004 => "BARRED", 5011 => "BARRED", 5013 => "BARRED"));
expect(isset($barred["meta"]["1001"]) && isset($barred["meta"]["1004"]) && !isset($barred["rows"]["1001"]), "смешанный: offline-таблицы в meta, из rows молча (roles.md:236)");
expect($barred["ver"] === array(), "смешанный: ver — {} (не null), ни одной таблицы с ver (#5835)");

echo $failures ? "\n$failures FAIL\n" : "\nвсе проверки пройдены\n";
exit($failures ? 1 : 0);
