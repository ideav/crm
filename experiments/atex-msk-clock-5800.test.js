// ideav/crm#5800 — время пультов только серверное (Москва), не планшета.
//
// Правило #5339 D12, решение владельца 29.11.2026: «не привязываемся к планшету нигде».
// Упаковщик показывал время задания, «данные на ЧЧ:ММ», день задания и штамп
// «События смены» по поясу и часам планшета. Тест гоняет пульты в чужом поясе
// (America/New_York) со сбитыми часами устройства: всё должно выйти московским
// и по часам сервера (заголовок Date).
//
// Run with: node experiments/atex-msk-clock-5800.test.js

process.env.TZ = 'America/New_York';

var passed = 0, total = 0;
function eq(actual, expected, name) {
    total++;
    var ok = JSON.stringify(actual) === JSON.stringify(expected);
    console.log((ok ? 'PASS' : 'FAIL') + ' - ' + name + (ok ? '' : '  actual=' + JSON.stringify(actual) + ' expected=' + JSON.stringify(expected)));
    if (ok) passed++; else process.exitCode = 1;
}

var C = require('../download/atex/js/atex-common.js');
var packer = require('../download/atex/js/packer.js').core;
var sleeve = require('../download/atex/js/sleeve-cutter.js').core;

// 2026-06-01 02:30 UTC = 05:30 МСК; в Нью-Йорке ещё 31 мая, 22:30.
var early = Date.UTC(2026, 5, 1, 2, 30, 0);
var earlyUnix = early / 1000;

// ── общие часы ──
eq(C.mskParts(early), { y: 2026, mo: 6, d: 1, h: 5, mi: 30, s: 0 }, 'mskParts: московские части момента');
eq(C.mskWallToMs(2026, 6, 1, 5, 30, 0), early, 'mskWallToMs: обратное преобразование');
eq(C.unixToMs(earlyUnix), early, 'unixToMs: секунды → мс');
eq(C.unixToMs(early), early, 'unixToMs: мс как есть');
eq(C.unixToMs(''), 0, 'unixToMs: пусто → 0');

// Часы устройства отстают на 2 часа: сервер прислал Date на 2 часа вперёд.
var device = Date.now();
eq(C.noteServerDate(new Date(device + 2 * 3600 * 1000).toUTCString(), device), true, 'noteServerDate: заголовок принят');
var drift = C.serverNowMs() - Date.now();
eq(Math.abs(drift - 2 * 3600 * 1000) < 2000, true, 'serverNowMs: часы устройства + сдвиг по серверу');
eq(C.noteServerDate('мусор'), false, 'noteServerDate: негодный заголовок не меняет сдвиг');
eq(Math.abs(C.serverNowMs() - Date.now() - 2 * 3600 * 1000) < 2000, true, 'serverNowMs: сдвиг прежний после мусора');
eq(C.noteResponseDate({ headers: { get: function() { return new Date(device).toUTCString(); } } }), true,
    'noteResponseDate: Date из ответа fetch');
C.noteServerDate(new Date().toUTCString());

// ── упаковщик ──
eq(packer.unixToLocalTime(earlyUnix), '05:30', 'упаковщик: время задания по Москве');
eq(packer.unixToLocalDate(earlyUnix), '01.06.2026', 'упаковщик: дата задания по Москве');
eq(packer.freshnessLabel(early, false), 'данные на 05:30', 'упаковщик: «данные на» по Москве');
eq(packer.eventStamp(new Date(early)), '2026-06-01 05:30:00', 'упаковщик: штамп события смены — московский');
eq(packer.dayKeyOf(earlyUnix), 20260601, 'упаковщик: день задания по Москве');
// «Сейчас» — 1 июня 10:00 МСК; задание 05:30 того же московского дня → только время.
var nowMsk = Date.UTC(2026, 5, 1, 7, 0, 0);
eq(packer.taskWhenLabel(earlyUnix, new Date(nowMsk)), '05:30', 'упаковщик: «сегодня» сравнивается по Москве');
eq(packer.taskWhenLabel(Date.UTC(2026, 5, 2, 5, 15) / 1000, new Date(nowMsk)), '02.06, 08:15',
    'упаковщик: не сегодня — московские дата и время');
// Без аргумента «сейчас» — серверное: часы устройства на сутки назад не делают
// сегодняшнее задание «не сегодня».
C.noteServerDate(new Date(Date.now()).toUTCString());
var todayTask = Math.floor(C.serverNowMs() / 1000);
eq(/^\d\d:\d\d$/.test(packer.taskWhenLabel(todayTask)), true, 'упаковщик: «сегодня» по серверному «сейчас»');
eq(packer.eventStamp().slice(0, 10), (function() { var p = C.mskParts(C.serverNowMs());
    return p.y + '-' + String(p.mo).padStart(2, '0') + '-' + String(p.d).padStart(2, '0'); })(),
    'упаковщик: штамп события без аргумента — серверная московская дата');

// ── резчик втулок: та же модель ──
eq(sleeve.unixToLocalTime(earlyUnix), '05:30', 'резчик втулок: время по Москве');
eq(sleeve.unixToLocalIso(earlyUnix), '2026-06-01', 'резчик втулок: дата по Москве');

console.log('\n' + passed + '/' + total + ' passed');

// ── ревью #5800: «часы сервера известны» и Гант/календарь узнают сдвиг ──
(function() {
    var commonPath = require.resolve('../download/atex/js/atex-common.js');
    delete require.cache[commonPath];
    var C2 = require(commonPath);                       // свежий модуль: часы сервера ещё неизвестны
    var calls = 0;
    C2.onServerClock(function() { calls++; });
    eq(calls, 0, 'onServerClock: до первого ответа сервера подписчик не вызван');
    C2.noteServerDate('мусор');
    eq(calls, 0, 'onServerClock: негодный заголовок — часы всё ещё неизвестны');
    C2.noteServerDate(new Date().toUTCString());
    eq(calls, 1, 'onServerClock: первый заголовок Date — подписчик вызван');
    C2.noteServerDate(new Date().toUTCString());
    eq(calls, 1, 'onServerClock: повторные ответы — не вызывается снова');
    C2.onServerClock(function() { calls++; });
    eq(calls, 2, 'onServerClock: подписка после — вызывается сразу');
})();

function getJsonNotesServerClock(modPath, ctrlName, label) {
    var Ctrl = require(modPath)[ctrlName];
    var C = require("../download/atex/js/atex-common.js");   // тот экземпляр, что получил модуль
    var ahead = 5 * 3600 * 1000;
    var savedFetch = global.fetch;
    global.fetch = function() {
        return Promise.resolve({ ok: true, status: 200,
            headers: { get: function(h) { return h === 'Date' ? new Date(Date.now() + ahead).toUTCString() : null; } },
            text: function() { return Promise.resolve('[]'); }, json: function() { return Promise.resolve([]); } });
    };
    C.noteServerDate(new Date().toUTCString());
    return Ctrl.prototype.getJson.call({ url: function(p) { return p; }, db: 'x' }, 'report/x').then(function() {
        global.fetch = savedFetch;
        eq(Math.abs(C.serverNowMs() - Date.now() - ahead) < 2000, true, label + ': getJson уточняет часы сервера по заголовку Date');
    }, function(e) { global.fetch = savedFetch; eq(String(e), 'ok', label + ': getJson'); });
}
getJsonNotesServerClock('../download/atex/js/cut-gantt.js', 'Controller', 'Гант')
    .then(function() { return getJsonNotesServerClock('../download/atex/js/machine-calendar.js', 'Controller', 'календарь станков'); })
    .then(function() { console.log('\n' + passed + '/' + total + ' passed (с ревью)'); });
