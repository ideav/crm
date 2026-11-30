<?php
# 5846: цветные метки значений справочника в metadata. Если таблица-справочник, на которую
# ссылается REF-колонка (поле ref = id целевой таблицы), имеет колонку «Цвет» (без учёта
# регистра), metadata этой REF-колонки отдаёт "colors": {id записи: "#hex"}.
#
# Проверяется поведение ветви case "metadata" из index.php: сбор цветов одним запросом по
# целевым таблицам, серверная валидация hex (^#[0-9a-fA-F]{3,8}$, некорректные значения
# пропускаются молча), попадание colors только в REF-колонки и только при валидном ref.
#
# Запуск: php experiments/ref-colors-metadata-5846.test.php (в гейте — через одноимённый .test.js)
#
# Исполняется РЕАЛЬНЫЙ код ветви case "metadata" из index.php: он вырезается по меткам case
# и исполняется eval-ом; Exec_sql и api_dump подменены — вместо БД строки, какие отдал бы запрос
# (запрос цветов узнаётся по подписи "ref colors" в why).

error_reporting(E_ALL & ~E_DEPRECATED);
require __DIR__ . "/../include/field_attrs.php";

$failures = 0;
function expect($cond, $name){
    global $failures;
    if($cond){ echo "PASS: $name\n"; } else { echo "FAIL: $name\n"; $failures++; }
}

$src = file_get_contents(__DIR__."/../index.php");
$start = strpos($src, "case \"obj_meta\":");
$end = $start === false ? false : strpos($src, "case \"exit\":", $start);
if($start === false || $end === false || strpos(substr($src, $start, $end - $start), "case \"metadata\":") === false){
    echo "FAIL: ветви obj_meta/metadata не найдены по меткам case (дрейф index.php)\n"; exit(1);
}
# Функции index.php, которыми пользуются ветви (если они есть), — настоящие, не подмены.
foreach(array("Json_str") as $fn)
    if(preg_match("/\nfunction $fn\(.*?\n\}\n/s", str_replace("\r\n", "\n", $src), $m))
        eval(substr($m[0], 1));

if(!defined("MYSQLI_ASSOC")) define("MYSQLI_ASSOC", 1); # php без расширения mysqli
class FakeResult {
    public $rows; public $i = 0;
    function __construct($rows){ $this->rows = $rows; }
    function fetch_all($mode = 0){ return $this->rows; }
}
# Запрос цветов приходит вторым Exec_sql и узнаётся по why ("Get ref colors").
function Exec_sql($sql, $why){
    return new FakeResult(strpos((string)$why, "ref colors") !== false ? $GLOBALS['__color_rows'] : $GLOBALS['__rows']);
}
class ApiDump extends Exception {}
function api_dump($json, $name = "api.json"){ $GLOBALS['__out'] = $json; throw new ApiDump(); }

function run_action($a, $id, $rows, $color_rows = array()){
    $GLOBALS['__rows'] = $rows; $GLOBALS['__color_rows'] = $color_rows; $GLOBALS['__out'] = null;
    $GLOBALS["GRANTS"] = array(1 => "WRITE");
    $z = "base";
    try { eval("switch(\$a){ ".$GLOBALS['__fragment']." }"); } catch(ApiDump $e) {}
    return $GLOBALS['__out'];
}
$GLOBALS['__fragment'] = substr($src, $start, $end - $start);

# --- таблица «Задачи» (100): self-descriptor + REF «Класс» (ref-тип 90, справочник 200) + строка ---
# ВАЖНО: «ref» в каждой строке отдельно (оператор + взял бы null из $base, как в SQL все
# колонки выборки присутствуют в каждой строке).
function taskRows(){
    $base = array("id" => "100", "up" => "0", "t" => "3", "uniq" => "0", "val" => "Задачи", "arr_id" => null, "ref" => null);
    return array(
        $base + array("req_t" => "98", "ref_id" => "100", "attrs" => "", "ord" => "0", "base_typ" => "3", "req_val" => ""),
        array("id" => "100", "up" => "0", "t" => "3", "uniq" => "0", "val" => "Задачи", "arr_id" => null,
              "req_t" => "101", "ref_id" => "90", "attrs" => "", "ord" => "1", "base_typ" => "3", "req_val" => "Класс", "ref" => "200"),
        $base + array("req_t" => "102", "ref_id" => "5", "attrs" => "", "ord" => "2", "base_typ" => "3", "req_val" => "Описание"),
    );
}
# --- что отдал бы запрос цветов: валидные hex, мусор, NULL, инъекция в style ---
$colorRows = array(
    array("tid" => "200", "rid" => "61", "color" => "#FF0000"),
    array("tid" => "200", "rid" => "62", "color" => "#0f0"),
    array("tid" => "200", "rid" => "63", "color" => "red"),                          // не hex — пропуск
    array("tid" => "200", "rid" => "64", "color" => "#12345678"),                    // 8 цифр — ок
    array("tid" => "200", "rid" => "65", "color" => null),                           // NULL — пропуск
    array("tid" => "200", "rid" => "66", "color" => "#12345"),                       // 5 цифр — по allowlist ТЗ {3,8} проходит
    array("tid" => "200", "rid" => "67", "color" => "#0f0;background:url(x)"),       // инъекция — пропуск
    array("tid" => "999", "rid" => "71", "color" => "#00ff00"),                      // другая таблица — не мешает
);

# 1. REF-колонка получает colors только из валидных hex
$out = run_action("metadata", 100, taskRows(), $colorRows);
$j = json_decode((string)$out, true);
expect(is_array($j), "metadata: валидный JSON");
if(is_array($j)){
    $t = $j;
    expect(isset($t["reqs"]) && count($t["reqs"]) === 2, "metadata: обе колонки на месте");
    $klass = null; $descr = null;
    foreach($t["reqs"] as $req){
        if($req["val"] === "Класс") $klass = $req;
        if($req["val"] === "Описание") $descr = $req;
    }
    expect(is_array($klass), "metadata: REF-колонка «Класс» выдана");
    expect(is_array($descr), "metadata: строковая колонка «Описание» выдана");
    if(is_array($klass)){
        expect(isset($klass["colors"]) && $klass["colors"] === array(61 => "#FF0000", 62 => "#0f0", 64 => "#12345678", 66 => "#12345"),
            "metadata: colors = только валидные hex (мусор/NULL/инъекция пропущены) — ".json_encode(isset($klass["colors"]) ? $klass["colors"] : null));
        expect(isset($klass["ref"]) && $klass["ref"] === "200", "metadata: ref/ref_id не задеты добавкой colors");
    }
    if(is_array($descr))
        expect(!isset($descr["colors"]), "metadata: не-REF колонке colors не достаётся");
}

# 2. Тот же ответ одной таблицей (metadata/100)
$out = run_action("metadata", 100, taskRows(), $colorRows);
$j = json_decode((string)$out, true);
expect(is_array($j) && isset($j["reqs"]), "metadata/100: валидный JSON одной таблицы");

# 3. Справочник без колонки «Цвет» (пустой ответ запроса цветов) — colors нет, контракт прежний
$out = run_action("metadata", 100, taskRows(), array());
$j = json_decode((string)$out, true);
expect(is_array($j), "без «Цвет»: валидный JSON");
if(is_array($j)){
    $noColors = true;
    foreach($j["reqs"] as $req) if(isset($req["colors"])) $noColors = false;
    expect($noColors, "без «Цвет»: ни у одной колонки нет colors");
    expect(isset($j["reqs"]) && count($j["reqs"]) === 2, "без «Цвет»: состав колонок прежний");
}

# 4. REF без валидного ref (refs join не сошёлся, ref=null) — colors не собираются и не выдаются
$rows = taskRows();
$rows[1]["ref"] = null;
$out = run_action("metadata", 100, $rows, $colorRows);
$j = json_decode((string)$out, true);
$noColors = true;
if(is_array($j)) foreach($j["reqs"] as $req) if(isset($req["colors"])) $noColors = false;
expect(is_array($j) && $noColors, "ref=null: colors не выдаются, JSON валиден");

exit($failures ? 1 : 0);
