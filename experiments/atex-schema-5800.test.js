// ideav/crm#5800, пакет 2 — словарь схемы atex (download/atex/js/atex-schema.js).
//
// Имя таблицы, отчёта, колонки отчёта и лимит строк, которые знают несколько рабочих мест,
// задаются в словаре ОДИН раз. Проверка поведением: словарь правится ДО загрузки рабочих
// мест — и рабочие места идут уже по новым именам. Копия имени где-то у себя этот тест роняет.
//
// Run with: node experiments/atex-schema-5800.test.js

var path = require('path');
var fs = require('fs');

var passed = 0, total = 0;
function eq(actual, expected, name) {
    total++;
    var ok = JSON.stringify(actual) === JSON.stringify(expected);
    console.log((ok ? 'PASS' : 'FAIL') + ' - ' + name + (ok ? '' : '  actual=' + JSON.stringify(actual) + ' expected=' + JSON.stringify(expected)));
    if (ok) passed++; else process.exitCode = 1;
}

var JS = path.join(__dirname, '..', 'download', 'atex', 'js');
var S = require(path.join(JS, 'atex-schema.js'));

// ── 1. Построитель адреса и помощники ──
eq(S.reportUrl('cut_planning', { FR_cut_slitter_id: 12 }, 5000),
    'report/cut_planning?JSON_KV&LIMIT=0,5000&FR_cut_slitter_id=12', 'reportUrl: имя, лимит, фильтр');
eq(S.reportUrl('x', { FR_a: '%', FR_b: '>12', FR_c: '', FR_d: null, FR_e: 'Цех №1' }),
    'report/x?JSON_KV&FR_a=%25&FR_b=%3E12&FR_e=%D0%A6%D0%B5%D1%85%20%E2%84%961',
    'reportUrl: значения кодируются, пустые фильтры не ставятся, без лимита — без LIMIT');
eq(S.reportUrl('x', null, [2000, 1000]), 'report/x?JSON_KV&LIMIT=2000,1000', 'reportUrl: страница [смещение, сколько]');
eq(S.report('taskJumbo', { FR_task_id: 7 }), 'report/task_jumbo?JSON_KV&LIMIT=0,100&FR_task_id=7', 'report: имя и лимит из словаря');
eq(S.report('materialStock'), 'report/material_stock?JSON_KV', 'report: отчёт без лимита');
eq(S.tableName('cut'), 'Задание в производство', 'tableName: текущее имя');
eq(S.tableNames('cut'), ['Задание в производство', 'Производственная резка'], 'tableNames: текущее, затем прежнее');
var copy = S.tableNames('position'); copy.push('мусор');
eq(S.tableNames('position').length, 2, 'tableNames: копия, словарь снаружи не портится');
eq((function() { try { S.tableName('нет такой'); return 'нет ошибки'; } catch (e) { return 'ошибка'; } })(), 'ошибка',
    'tableName: неизвестный ключ — ошибка, а не undefined');
eq(S.rowValue({ a: '', b: 0, c: 5 }, ['a', 'b', 'c']), 0, 'rowValue: первое непустое (0 — значение)');
eq(S.rowValue(null, ['a']), '', 'rowValue: нет строки — пусто');

// ── 2. Рабочие места берут имена из словаря ──
// Правим словарь до загрузки модулей (require отдаёт им этот же экземпляр).
S.REPORTS.packers = 'packers_t';
S.LIMITS.packers = 77;
S.REPORTS.cutPlanning = 'cut_planning_t';
S.REPORTS.slitterCuts = 'slitter_cuts_t';
S.REPORTS.sleeveTasks = 'sleeve_tasks_t';
S.LIMITS.sleeveTasks = 33;
S.TABLES.cut = ['Резка-т', 'Производственная резка'];
S.CUT_PLANNING_COLUMNS.duration = ['dur_t'];
S.CUT_PLANNING_COLUMNS.runLength = ['len_t'];

global.window = undefined;
var packer = require(path.join(JS, 'packer.js'));
eq(packer.core.itemsPath({ label: '3' }), 'report/packers_t?JSON_KV&LIMIT=0,77&FR_packer_no=3', 'упаковщик: отчёт и лимит из словаря');

var PP = require(path.join(JS, 'production-planning.js'));
var plan = PP.planning.rowsToPlanning([{ cut_id: '1', dur_t: '42', len_t: '600', cut_duration: '9' }]);
eq([plan.cuts[0].duration, plan.cuts[0].length], [42, 600], 'планирование: колонки cut_planning из словаря');

function captureGets(proto, method, self) {
    var got = [];
    self.getJson = function(p) { got.push(p); return Promise.resolve([]); };
    // Остальные методы контроллера — заглушки: тесту нужны только адреса запросов.
    var stub = new Proxy(self, { get: function(t, k) {
        return k in t ? t[k] : (typeof proto[k] === "function" ? function() { return Promise.resolve([]); } : undefined);
    } });
    var run;
    try { run = Promise.resolve(proto[method].call(stub)); } catch (e) { run = Promise.resolve(); }
    return run.catch(function() {}).then(function() { return got; });
}

var slitter = require(path.join(JS, 'slitter.js'));
var sleeve = require(path.join(JS, 'sleeve-cutter.js'));
var pending = [];
pending.push(captureGets(slitter.Controller.prototype, 'loadCuts', {
    selectedSlitterId: '5', loadCutsFromTable: function() {}, loadCutOrders: function() {}
}).then(function(got) {
    eq(got[0], 'report/slitter_cuts_t?JSON_KV&LIMIT=0,2000&FR_cut_slitter_id=5', 'слиттер: отчёт заданий станка из словаря');
}));
pending.push(captureGets(slitter.Controller.prototype, 'loadCutOrders', { selectedSlitterId: '5' }).then(function(got) {
    eq(got[0], 'report/cut_planning_t?JSON_KV&LIMIT=0,5000&FR_cut_slitter_id=5', 'слиттер: cut_planning из словаря');
}));
pending.push(captureGets(sleeve.Controller.prototype, 'loadTasks', { selectedCutterId: '9', selectedDate: '' }).then(function(got) {
    eq(got[0].indexOf('report/sleeve_tasks_t?JSON_KV&LIMIT=0,33&FR_cutter_id=9'), 0, 'втулкорез: отчёт и лимит из словаря');
}));

// Поиск таблицы резки по метаданным: текущее имя словаря, затем прежнее.
var gantt = require(path.join(JS, 'cut-gantt.js'));
pending.push(captureGets(gantt.Controller.prototype, 'collect', {
    loadSlitters: function() { return []; }, loadStrips: function() { return []; }, loadOpTimes: function() { return []; },
    loadDowntimes: function() { return []; }, loadCalendar: function() { return []; }, loadCutWriteGrant: function() {},
    loadMaterialWidths: function() {}, loadActualWidths: function() {}
}).then(function(got) {
    eq(got.indexOf('report/cut_planning_t?JSON_KV&LIMIT=0,5000') >= 0, true, 'Гант: cut_planning из словаря');
}));

// ── 3. Подключение в шаблонах: словарь — раньше рабочего места ──
// TEXT-ASSERT-OK: порядок тегов в шаблоне — свойство HTML, поведением его не выразить.
var TPL = path.join(__dirname, '..', 'templates', 'atex');
var users = fs.readdirSync(JS).filter(function(f) {
    return /\.js$/.test(f) && f !== 'atex-schema.js' && f !== 'production-planning.js'
        && /\bAtexSchema\b/.test(fs.readFileSync(path.join(JS, f), 'utf8'));
}).concat(['production-planning.js']);
users.forEach(function(file) {
    var re = new RegExp('/download/\\{_global_\\.z\\}/js/' + file.replace(/[.\-]/g, '\\$&') + '\\?');
    fs.readdirSync(TPL).filter(function(t) { return /\.html$/.test(t); }).forEach(function(t) {
        var html = fs.readFileSync(path.join(TPL, t), 'utf8');
        var own = html.search(re);
        if (own < 0) return;
        var common = html.search(/<script src="\/download\/\{_global_\.z\}\/js\/atex-common\.js\?[^"]+" defer><\/script>/);
        var schema = html.search(/<script src="\/download\/\{_global_\.z\}\/js\/atex-schema\.js\?[^"]+" defer><\/script>/);
        eq(schema > common && schema < own, true, 'templates/atex/' + t + ': atex-schema.js (с версией, defer) после atex-common.js и раньше ' + file);
    });
});

Promise.all(pending).then(function() { console.log('\n' + passed + '/' + total + ' passed'); });
