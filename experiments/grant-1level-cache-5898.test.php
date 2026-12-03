<?php
namespace Test5898;   # свои mysqli_fetch_array/Exec_sql — без конфликта с расширением mysqli
# Мерка к #5898: Grant_1level вызывается на каждую запись сырого дампа (Check_Grant), но её
# SQL-вывод «таблица видна по ссылке» зависит только от id таблицы и грантов роли — константа
# в рамках запроса. Кэш обязан: (1) повторные вызовы с теми же грантами не повторяют SQL;
# (2) кэшировать и отрицательный результат; (3) НЕ переживать смену грантов/роли в одном
# процессе (гейт 1449 переключает роли в одном processе); (4) не трогать админский short-circuit.
#
# Запуск: php experiments/grant-1level-cache-5898.test.php [путь к index.php] (в гейте — через .test.js)
# Из ядра берётся Grant_1level как есть; подменён только SQL.

$failures = 0;
function expect($cond, $name){
    global $failures;
    if($cond){ echo "PASS: $name\n"; } else { echo "FAIL: $name\n"; $failures++; }
}
function trace($m){}
function BuiltIn($v){ return $v; }

class FakeResult { public $rows; public $i = 0; function __construct($r){ $this->rows = array_values($r); } }
function mysqli_fetch_array($res){
    if(!($res instanceof FakeResult)) return FALSE;
    return isset($res->rows[$res->i]) ? $res->rows[$res->i++] : FALSE;
}
$GLOBALS["SQL_CALLS"] = 0;
function Exec_sql($sql, $msg){
    if($msg === "Check grants to parent of this as ref"){
        $GLOBALS["SQL_CALLS"]++;
        preg_match('/ref\.t=(\d+)/', $sql, $m);
        $id = (int)$m[1];
        $rows = array();
        foreach($GLOBALS["REFS"] as $from => $to)      # «from» ссылается на таблицу «to»
            if($to === $id) $rows[] = array("up" => $from);
        return new FakeResult($rows);
    }
    throw new \Exception("неожиданный запрос: $msg");
}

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
eval("namespace Test5898;\n".core_function(file_get_contents($path), "Grant_1level"));

$z = "srm";
function as_role($grants, $user = "tester"){
    $GLOBALS["GLOBAL_VARS"] = array("user" => $user);
    $GLOBALS["GRANTS"] = $grants;
}
# «Заявку» 474 видят по ссылке из разрешённой «Поставки» 482; явных грантов на 474 нет.
$GLOBALS["REFS"] = array(482 => 474, 483 => 474);

# 1. Повторные вызовы с теми же грантами — SQL один раз (до правки здесь 5).
as_role(array(482 => "READ"));
$GLOBALS["SQL_CALLS"] = 0;
$results = array();
for($i = 0; $i < 5; $i++) $results[] = Grant_1level(474);
expect($GLOBALS["SQL_CALLS"] === 1, "5 вызовов Grant_1level — 1 SQL (сейчас: {$GLOBALS["SQL_CALLS"]})");
expect(count(array_unique($results)) === 1 && $results[0] === "READ", "все 5 вернули READ по ссылке");

# 2. Отрицательный результат тоже кэшируется: на таблицу ни ссылки, ни гранта.
as_role(array(482 => "READ"));
$GLOBALS["SQL_CALLS"] = 0;
$r1 = Grant_1level(999);
$r2 = Grant_1level(999);
expect($GLOBALS["SQL_CALLS"] === 1, "отрицательный результат не перевыполняет SQL");
expect($r1 === FALSE && $r2 === FALSE, "без ссылки и гранта — FALSE");

# 3. Смена грантов (другая роль в том же процессе, как в гейте 1449) — кэш не отдаёт старое.
as_role(array(483 => "READ"));   # тот же SQL-ответ (READ по ссылке), другой отпечаток грантов
$GLOBALS["SQL_CALLS"] = 0;
expect(Grant_1level(474) === "READ", "другая роль по своей ссылке — READ");
expect($GLOBALS["SQL_CALLS"] === 1, "смена грантов инвалидирует кэш");

# 4. Админский short-circuit не зависит от кэша и SQL не зовёт.
as_role(array(482 => "READ"), "admin");
$GLOBALS["SQL_CALLS"] = 0;
expect(Grant_1level(474) === "WRITE", "admin — WRITE");
expect($GLOBALS["SQL_CALLS"] === 0, "admin не выполняет SQL");

# 5. BARRED-ветка: явный BARRED кэшируется без SQL и не пробивается ссылкой (семантика 1449).
as_role(array(474 => "BARRED"));
$GLOBALS["SQL_CALLS"] = 0;
expect(Grant_1level(474) === FALSE, "явный BARRED — FALSE");
expect(Grant_1level(474) === FALSE, "BARRED повторно — FALSE из кэша");
expect($GLOBALS["SQL_CALLS"] === 0, "BARRED не выполняет SQL");

# 6. ROOT-ветка: грант на все таблицы возвращается без SQL и кэшируется.
as_role(array(1 => "READ"));
$GLOBALS["SQL_CALLS"] = 0;
expect(Grant_1level(474) === "READ", "ROOT READ — READ");
expect(Grant_1level(474) === "READ", "ROOT READ повторно — READ из кэша");
expect($GLOBALS["SQL_CALLS"] === 0, "ROOT READ не выполняет SQL");

exit($failures ? 1 : 0);
