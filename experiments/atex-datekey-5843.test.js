// ideav/crm#5843 — AtexCommon.dateKey: дата → ключ дня ГГГГММДД, текст-номер — не дата.
//
// 1. Таблица «вход → ключ» для канона AtexCommon.dateKey: какие форматы даты понимаются,
//    а какие строки (номера партий, короткие числа, мусор) — «без даты» (Infinity, в конец FIFO).
// 2. Сверка FIFO «планировщик = пульт = склад» на партиях, у которых главное значение —
//    текстовый номер, а не DATETIME.
//
// rules: none (defect #5843)
// Run with: node experiments/atex-datekey-5843.test.js

var fs = require('fs'), path = require('path'), vm = require('vm');

var passed = 0, total = 0;
function eq(actual, expected, name) {
    total++;
    var ok = JSON.stringify(actual) === JSON.stringify(expected);
    console.log((ok ? 'PASS' : 'FAIL') + ' - ' + name + (ok ? '' : '  actual=' + JSON.stringify(actual) + ' expected=' + JSON.stringify(expected)));
    if (ok) passed++; else process.exitCode = 1;
}

var JS = path.join(__dirname, '..', 'download', 'atex', 'js');
var C = require(path.join(JS, 'atex-common.js'));
var PP = require(path.join(JS, 'production-planning.js')).planning;
var Sl = require(path.join(JS, 'slitter.js')).core;

var Wh = (function() {
    var doc = { readyState: 'loading', addEventListener: function() {} };
    var sb = { window: { document: doc }, document: doc, console: console, URLSearchParams: URLSearchParams,
               URL: URL, Date: Date, setTimeout: setTimeout, clearTimeout: clearTimeout };
    sb.window.window = sb.window;
    ['atex-common.js', 'atex-schema.js', 'warehouse.js'].forEach(function(f) {
        vm.runInNewContext(fs.readFileSync(path.join(JS, f), 'utf8'), sb, { filename: f });
    });
    return sb.window.AtexWarehouseTesting;
})();

function mskSec(y, mo, d, h, mi) { return Math.floor(C.mskWallToMs(y, mo, d, h, mi || 0, 0) / 1000); }
var NONE = 'Infinity';
function key(v) { var k = C.dateKey(v); return k === Infinity ? NONE : k; }

// ── 1. Таблица «вход → ключ» ──
var TABLE = [
    // даты
    ['2026-01-05', 20260105],
    ['2026-01-05 23:30:00', 20260105],
    ['2026-01-05T23:30:00', 20260105],
    ['05.01.2026', 20260105],
    ['5.1.2026', 20260105],
    ['05.01.2026 10:00:00', 20260105],
    ['05/01/2026', 20260105],
    ['05-01-2026', 20260105],
    ['2026/01/05', 20260105],
    ['2026/1/5 10:00', 20260105],
    ['2026.01.05', 20260105],
    [String(mskSec(2026, 1, 5, 0, 30)), 20260105],              // unix, секунды, день по Москве
    [String(mskSec(2026, 1, 5, 23, 59)), 20260105],
    [String(C.mskWallToMs(2026, 1, 5, 12, 0, 0)), 20260105],     // unix, мс
    [mskSec(2026, 1, 5, 12), 20260105],                          // число, не строка
    // без даты
    ['', NONE], [null, NONE], [undefined, NONE], ['   ', NONE],
    // текстовые номера и короткие числа — не дата (Date.parse принял бы их за 2000–2001 год)
    ['5', NONE], ['0', NONE], ['100', NONE], ['123', NONE], ['1000', NONE], ['12345678', NONE],
    ['999999999', NONE], ['123456789', NONE],                 // 9 цифр — ещё не unix-штамп (< 1e9)
    ['B-1', NONE], ['НК-9', NONE], ['RM-7', NONE], ['A-100', NONE], ['1.5', NONE], ['3,2', NONE],
    ['мусор', NONE], ['Партия 12', NONE],
    // похоже на дату, но такого дня нет
    ['31.02.2026', NONE], ['2026-13-01', NONE], ['00.01.2026', NONE], ['2026/02/30', NONE]
];
TABLE.forEach(function(t) { eq(key(t[0]), t[1], 'dateKey(' + JSON.stringify(t[0]) + ')'); });
eq(key(new Date(C.mskWallToMs(2026, 1, 5, 0, 30, 0))), 20260105, 'dateKey(Date) — день по Москве');

// ── 2. FIFO: планировщик = пульт = склад, главное значение — текстовый номер ──
// Партии с номером вместо даты — «без даты», в конец; среди них — меньший id.
var BATCHES = [
    { id: '11', main: 'B-1' },
    { id: '12', main: String(mskSec(2026, 1, 7, 12)) },
    { id: '13', main: 'НК-9' },
    { id: '14', main: '05.01.2026' },
    { id: '15', main: 'A-100' },
    { id: '16', main: '5' }
];
var WANT = ['14', '12', '11', '13', '15', '16'];
function order(keyOf) {
    return BATCHES.slice().sort(function(a, b) {
        var ka = keyOf(a), kb = keyOf(b);
        if (ka !== kb) return ka < kb ? -1 : 1;
        return Number(a.id) - Number(b.id);
    }).map(function(x) { return x.id; });
}
eq(order(function(x) { return PP.batchDateKey(x.main); }), WANT, 'FIFO на номерах: планировщик (batchDateKey главного значения)');
eq(Sl.sortFifo(Sl.rowsToActiveBatches(BATCHES.map(function(x) {
    return { batch_id: x.id, batch_no: x.main, batch_material_id: '1', batch_remainder_m2: '10', batch_active: '1' };
}))).map(function(b) { return b.id; }), WANT, 'FIFO на номерах: пульт (rowsToActiveBatches → sortFifo)');
eq(order(function(x) { return Wh.arrivalKey({ id: x.id, values: { arrived: x.main } }); }), WANT, 'FIFO на номерах: склад (arrivalKey)');

// Срок позиции/день задания текстом-номером — тоже «без даты», а не 2001 год.
eq(PP.batchDateKey('НК-9') === Infinity, true, 'планировщик: срок «НК-9» — без даты');
eq(Sl.dateKey('100') === Infinity, true, 'пульт: день задания «100» — без даты');

console.log('\n' + passed + '/' + total + ' проверок пройдено');
