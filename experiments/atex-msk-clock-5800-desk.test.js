process.env.TZ = 'America/New_York';
// #5800: orders / cut-optimizer / intake / ref-search / export — любое время МОСКОВСКОЕ серверное,
// а не пояс браузера и не часы устройства. Тест идёт в поясе Нью-Йорка (UTC-4 летом):
// в 02:30 UTC (05:30 МСК) в Нью-Йорке ещё 31 мая. Только поведение, без разбора исходников.
//
// Run with: node experiments/atex-msk-clock-5800-desk.test.js

var fs = require('fs');
var path = require('path');
var vm = require('vm');
var jsDir = path.join(__dirname, '..', 'download', 'atex', 'js');

var passed = 0, total = 0;
function eq(actual, expected, name) {
    total++;
    var ok = JSON.stringify(actual) === JSON.stringify(expected);
    console.log((ok ? 'PASS' : 'FAIL') + ' — ' + name + (ok ? '' : '\n  получено ' + JSON.stringify(actual) + ', ждали ' + JSON.stringify(expected)));
    if (ok) passed++; else process.exitCode = 1;
}

// «Сейчас» сервера: 2026-06-01 02:30:00 UTC = 05:30 МСК 1 июня = 22:30 31 мая в Нью-Йорке.
var TARGET = Date.UTC(2026, 5, 1, 2, 30, 0);

// orders.js — IIFE в песочнице, atex-common.js — в той же песочнице раньше него.
var sandbox = {
    window: {}, console: console, URLSearchParams: URLSearchParams, URL: URL,
    setTimeout: setTimeout, clearTimeout: clearTimeout,
    document: { readyState: 'loading', addEventListener: function() {}, getElementById: function() { return null; } },
    fetch: function() { throw new Error('no fetch'); }
};
sandbox.window.window = sandbox.window;
sandbox.window.document = sandbox.document;
vm.runInNewContext(fs.readFileSync(path.join(jsDir, 'atex-common.js'), 'utf8'), sandbox);
vm.runInNewContext(fs.readFileSync(path.join(jsDir, 'orders.js'), 'utf8'), sandbox, { filename: 'orders.js' });
var ordersC = sandbox.window.AtexCommon;
var orders = sandbox.window.AtexOrdersTesting;

// Остальные файлы — модули; atex-common у них общий (require), часы выставляем в нём.
var C = require(path.join(jsDir, 'atex-common.js'));
var cut = require(path.join(jsDir, 'cut-optimizer.js'));
var intake = require(path.join(jsDir, 'intake.js'));
var refSearch = require(path.join(jsDir, 'ref-search.js'));
var exp = require(path.join(jsDir, 'export.js'));

function setNow(common, ms) { common.noteServerDate(new Date(ms).toUTCString(), Date.now()); }
setNow(ordersC, TARGET);
setNow(C, TARGET);

// ── orders.js ──
eq(orders.todayIso(), '2026-06-01', 'orders: дата создания заказа — московская (не 2026-05-31)');
eq(orders.defaultFilterFrom(), '2026-05-31', 'orders: фильтр «вчера» — московское вчера');

// ── cut-optimizer.js: дата создания заказа и подпись партии ──
eq(cut.todayIso(), '2026-06-01', 'cut-optimizer: дата создания заказа — московская');
// 1780281000 = 2026-06-01 02:30:00 UTC = 05:30 МСК
eq(cut.formatBatchTimestamp('1780281000'), '01.06.2026 05:30', 'cut-optimizer: подпись партии — московская');

// ── intake.js: штамп журнала и «сейчас» ──
eq(Math.abs(intake.nowUnix() - TARGET / 1000) < 5, true, 'intake: nowUnix — по серверным часам (не часам устройства)');
eq(intake.formatStamp('1780281000'), '01.06.2026 05:30', 'intake: штамп журнала — московский');

// ── ref-search.js ──
eq(refSearch.formatDateTime('1780281000'), '01.06.2026 05:30', 'ref-search: DATETIME — московский');

// ── export.js: имя файла и exportedAt ──
eq(exp.exportFileName(TARGET, { orders: true, tasks: false }), '2026-06-01_05-30_заказы.json', 'export: штамп имени файла — московский (мс)');
eq(exp.exportFileName(new Date(TARGET), { orders: true, tasks: false }), '2026-06-01_05-30_заказы.json', 'export: штамп имени файла — московский (Date)');
eq(exp.exportedAtStamp(TARGET), '2026-06-01T05:30:00+03:00', 'export: exportedAt — московское со смещением +03:00');

console.log('\n' + passed + '/' + total + ' passed');
