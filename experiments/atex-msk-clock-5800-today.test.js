// ideav/crm#5800 — «сегодня» фильтра планирования по часам сервера, а не устройства.
// rules: none (defect #5800)
//
// Фильтр даты плана заполняется в конструкторе — до первого ответа сервера, то есть по
// часам устройства. Когда приходит первый заголовок Date, нетронутый фильтр должен
// перейти на серверное «сегодня»; выбранную пользователем дату — не трогать.
//
// Run with: node experiments/atex-msk-clock-5800-today.test.js

process.env.TZ = 'America/New_York';

var passed = 0, total = 0;
function eq(actual, expected, name) {
    total++;
    var ok = JSON.stringify(actual) === JSON.stringify(expected);
    console.log((ok ? 'PASS' : 'FAIL') + ' - ' + name + (ok ? '' : '  actual=' + JSON.stringify(actual) + ' expected=' + JSON.stringify(expected)));
    if (ok) passed++; else process.exitCode = 1;
}

global.window = { db: 'testdb' };
global.document = { createElement: function() { return { style: {}, appendChild: function() {}, setAttribute: function() {}, addEventListener: function() {} }; }, createTextNode: function() { return {}; }, addEventListener: function() {}, getElementById: function() { return null; }, readyState: 'loading' };
var C = require('../download/atex/js/atex-common.js');
var M = require('../download/atex/js/production-planning.js');

function root() { return { attributes: {}, getAttribute: function() { return 'testdb'; }, appendChild: function() {} }; }
var DAY = 86400000;

// Часы устройства отстают на сутки: сервер пришлёт Date на сутки вперёд.
var a = new M.Controller(root());
var b = new M.Controller(root());
var deviceToday = a.filter.date;
eq(a.filter.date === a.filter.dateTo, true, 'до ответа сервера: С = По = «сегодня» устройства');
b.filter.date = '2026-03-02'; b.filter.dateTo = '2026-03-02';   // пользователь выбрал день сам

C.noteServerDate(new Date(Date.now() + DAY).toUTCString());
var serverToday = C.localIsoDateFromMs(C.serverNowMs());
eq(serverToday !== deviceToday, true, 'серверное «сегодня» отличается от устройства (условие теста)');
eq([a.filter.date, a.filter.dateTo], [serverToday, serverToday], 'нетронутый фильтр переведён на серверное «сегодня»');
eq([b.filter.date, b.filter.dateTo], ['2026-03-02', '2026-03-02'], 'выбранный пользователем день не тронут');

console.log('\n' + passed + '/' + total + ' passed');
