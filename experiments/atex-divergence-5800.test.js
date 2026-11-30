// ideav/crm#5800 — одна бизнес-логика в разных рабочих местах atex ведёт себя одинаково
// (сверка дивергенций 30.11: флаги BOOLEAN, FIFO по дате прихода, «резка завершена»,
// синонимы колонок cut_planning, штамп-«номер» задания).
//
// Проверка поведением: один и тот же вход отдаётся каждому рабочему месту, ответы
// сравниваются между собой и с каноном AtexCommon/AtexSchema.
//
// rules: none (defect #5800)
// Run with: node experiments/atex-divergence-5800.test.js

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
var G = require(path.join(JS, 'cut-gantt.js')).gantt;
var M = require(path.join(JS, 'machine-calendar.js')).calendar;
var D = require(path.join(JS, 'dashboards.js'));
D = D.agg;

// Склад — браузерный модуль: песочница, порядок подключения как в шаблоне.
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

// ── 1. Флаг BOOLEAN: «1» да, «-1» нет (#5442/#5475) — одинаково у всех ──
var FLAGS = [['1', true], ['-1', false], ['0', false], ['', false], [1, true], [-1, false], ['X', true], ['нет', false]];
FLAGS.forEach(function(f) {
    eq(C.truthyFlag(f[0]), f[1], 'AtexCommon.truthyFlag(' + JSON.stringify(f[0]) + ')');
});
var NOW = Date.UTC(2026, 0, 10, 9, 0);
eq(G.cutStatus({ id: '1', status: '-1' }, NOW).key !== 'unfinished', true, 'Гант: флаг «-1» — не «Не завершено»');
eq(M.cutCalendarStatus({ id: '1', status: '-1' }, NOW).key !== 'unfinished', true, 'календарь: флаг «-1» — не «Не завершено»');
[['', true], ['1', true], ['-1', false], ['Действует', true], ['неактивно', false]].forEach(function(f) {
    var a = PP.batchIsActive({ active: f[0] });
    var b = Sl.isActiveBatch({ active: f[0] });
    var c = Wh.isActiveBatch({ values: { active: f[0] } });
    eq([a, b, c], [f[1], f[1], f[1]], 'активность партии ' + JSON.stringify(f[0]) + ': планировщик = пульт = склад');
});

// ── 2. FIFO по дате прихода: один порядок на смешанных форматах ──
function mskSec(y, mo, d, h) { return Math.floor(C.mskWallToMs(y, mo, d, h, 0, 0) / 1000); }
var ARRIVALS = [
    { id: '1', arrived: '10.01.2026' },
    { id: '2', arrived: String(mskSec(2026, 1, 7, 12)) },          // unix, секунды
    { id: '3', arrived: '2026-01-05' },
    { id: '4', arrived: String(C.mskWallToMs(2026, 1, 8, 1, 0, 0)) }, // unix, мс
    { id: '5', arrived: '' }
];
var WANT = ['3', '2', '4', '1', '5'];
function order(keyOf) {
    return ARRIVALS.slice().sort(function(a, b) {
        var ka = keyOf(a), kb = keyOf(b);
        if (ka !== kb) return ka < kb ? -1 : 1;
        return Number(a.id) - Number(b.id);
    }).map(function(x) { return x.id; });
}
eq(order(function(x) { return C.dateKey(x.arrived); }), WANT, 'FIFO: канон AtexCommon.dateKey');
eq(order(function(x) { return PP.batchDateKey(x.arrived); }), WANT, 'FIFO: планировщик (batchDateKey)');
eq(order(function(x) { return Sl.dateKey(x.arrived); }), WANT, 'FIFO: пульт слиттера (dateKey)');
eq(order(function(x) { return Wh.arrivalKey({ id: x.id, values: { arrived: x.arrived } }); }), WANT, 'FIFO: склад (arrivalKey)');
// Внутри дня — меньший id ЧИСЛОМ (id растёт со временем создания): 99999 раньше 100000.
var SAME_DAY = [{ id: '100000', materialId: '1', remainder: 5, dateKey: 20260105, arrivalKey: 20260105, freeLinearM: 10, active: '1' },
                { id: '99999', materialId: '1', remainder: 5, dateKey: 20260105, arrivalKey: 20260105, freeLinearM: 10, active: '1' }];
eq(PP.pickBatchFIFO(SAME_DAY, '1'), '99999', 'планировщик: партия по умолчанию в один день — меньший id числом');
eq(PP.reserveFifo(SAME_DAY, 5, 0).allocations[0].batchId, '99999', 'планировщик: резерв FIFO в один день — меньший id числом');
eq(Wh.arrivalKey({ id: '99999', values: { arrived: '2026-01-05' } }) === Wh.arrivalKey({ id: '100000', values: { arrived: '2026-01-05' } }), true,
    'склад: один день — равные ключи, решает id');
eq(Sl.sortFifo([{ id: '1', date: '10.01.2026' }, { id: '2', date: '15.12.2025' }, { id: '3', date: '' },
                { id: '100000', date: '2025-12-15' }, { id: '99999', date: '2025-12-15' }]).map(function(b) { return b.id; }),
    ['2', '99999', '100000', '1', '3'], 'пульт: FIFO партий по дню прихода, без даты — в конец, в один день — меньший id');
eq(PP.batchDateKey(String(mskSec(2026, 1, 7, 2))), 20260107, 'планировщик: unix-штамп → день ГГГГММДД по Москве (тот же масштаб, что у дат)');

// ── 3. «Резка завершена» — одно множество слов (словарь AtexSchema) ──
['Завершён', 'Завершена', 'Готова', 'Готово'].forEach(function(s) {
    eq(Wh.isCompletedCutting({ values: { status: s } }), true, 'склад: «' + s + '» — резка готова к оприходованию');
    eq(Sl.isDone(s), true, 'пульт: «' + s + '» — резка завершена');
    var flow = D.productionFlow({ orders: [{ id: '1', status: 'Новый' }], positions: [{ id: '2', orderId: '1' }],
        provisions: [{ id: '3', positionId: '2', cutId: '4' }], cuts: [{ id: '4', status: s }] });
    var cutStage = flow.rows[0].stages.filter(function(st) { return st.key === 'cut'; })[0];
    eq(cutStage && cutStage.state, 'done', 'дашборд: «' + s + '» — этап «Резка» пройден');
});
['Завершён', 'Завершена', 'Готова', 'завершен'].forEach(function(s) {
    eq([PP.isCutVisible({ status: s }, '', ''), PP.cutIsFinishedWork({ status: s })], [false, true],
        'планировщик: «' + s + '» — резка сделана (скрыта из очереди, заправка — от неё)');
});
eq([PP.isCutVisible({ status: 'В работе' }, '', ''), PP.cutIsFinishedWork({ status: 'В работе' })], [true, false],
    'планировщик: «В работе» — резка открыта');
eq(Wh.isCompletedCutting({ values: { status: 'Пропущена' } }), false, 'склад: пропущенная резка не оприходуется');
eq(Sl.isDone('Пропущена'), true, 'пульт: «Пропущена» — вне активной очереди (#3646)');

// ── 4. Синонимы колонок cut_planning — Гант и календарь читают словарь ──
var ROW = { cut_id: '7', cut_footage_m: '1200', cut_plan_runs: '3', position_due_date: '2026-01-12' };
var gc = G.rowsToCuts([ROW])[0];
eq([gc.length, gc.plannedRuns, gc.dueDate], [1200, 3, '2026-01-12'], 'Гант: метраж, «× N» и срок — по синонимам словаря');
var mc = M.rowsToCuts([ROW])[0];
eq(mc.dueDate, '2026-01-12', 'календарь: срок — по синонимам словаря');

// ── 6. Статус нового заказа — по имени «Новый», как у оптимизатора (id у сборок свои) ──
var Or = (function() {
    var doc = { readyState: 'loading', addEventListener: function() {}, getElementById: function() { return null; } };
    var sb = { window: { document: doc }, document: doc, console: console, URLSearchParams: URLSearchParams,
               URL: URL, setTimeout: setTimeout, clearTimeout: clearTimeout };
    sb.window.window = sb.window;
    ['atex-common.js', 'orders.js'].forEach(function(f) {
        vm.runInNewContext(fs.readFileSync(path.join(JS, f), 'utf8'), sb, { filename: f });
    });
    return sb.window.AtexOrdersTesting;
})();
var OTHER_BUILD = [{ id: '501', text: 'Согласован' }, { id: '502', text: 'Новый' }];
eq(Or.defaultOrderStatusId(OTHER_BUILD), '502', 'заказы: статус по умолчанию — запись «Новый» этой сборки');
eq(Or.ensureDefaultOrderStatusOption(OTHER_BUILD).length, 2, 'заказы: чужой id в список не подмешивается');
eq(Or.defaultOrderStatusId([]), Or.DEFAULT_ORDER_STATUS_ID, 'заказы: справочник пуст — id боевой базы');

// ── 7. Штамп-«номер» задания: окно 2001–2100 по Москве у всех ──
var FAR = '99999999999';                   // год ~5138 — не штамп
var STAMP = String(mskSec(2026, 1, 7, 12));
globalThis.AtexRefSearch = { formatDateTime: function() { return 'ДАТА'; } };   // форматтер страницы
eq([G.formatCutNumber(STAMP), G.formatCutNumber(FAR), G.formatCutNumber('4512')], ['ДАТА', FAR, '4512'],
    'Гант: штамп форматируется, число вне окна лет и короткий id — как есть');
eq([M.formatCutNumber(STAMP), M.formatCutNumber(FAR), M.formatCutNumber('4512')], ['ДАТА', FAR, '4512'],
    'календарь: штамп форматируется, число вне окна лет и короткий id — как есть');
delete globalThis.AtexRefSearch;
// Граница года — по Москве: 01:00 МСК 1 янв 2001 = 31 дек 2000 по UTC.
[String(mskSec(2001, 1, 1, 1)), STAMP, FAR, '4512', 'abc'].forEach(function(v) {
    eq(Sl.isTimestampSeconds(v), C.isUnixSeconds(v), 'пульт: штамп «' + v + '» — как канон AtexCommon.isUnixSeconds');
});

console.log('\n' + passed + ' проверок прошли из ' + total);
