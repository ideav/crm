process.env.TZ = 'America/New_York';
// ideav/crm#5800 — планирование производства считает день и время по Москве (серверу), не по
// поясу и часам браузера.
//
// Решение владельца 29.11.2026: ВСЕ даты и время atex, включая алгоритм планирования (начало
// дня, рабочий день / выходные / праздники «Календаря», отпуска, полночь базы плана, конец
// смены), — московское время сервера (UTC+3 круглый год). Тест гоняет бандл в чужом поясе
// (America/New_York) со сбитыми часами устройства: всё должно выйти московским и по часам
// сервера (заголовок Date). Входы — только Date.UTC, без локального конструктора.
//
// Run with: node experiments/atex-msk-clock-5800-planning.test.js
//
// rules: none (defect #5800)

global.window = { db: 'ateh1', xsrf: 'x' };
var C = require('../download/atex/js/atex-common.js');
var M = require('../download/atex/js/production-planning.js');
var P = M.planning;
var Controller = M.Controller;

var passed = 0, total = 0;
function eq(actual, expected, name) {
    total++;
    var ok = JSON.stringify(actual) === JSON.stringify(expected);
    console.log((ok ? 'PASS' : 'FAIL') + ' - ' + name + (ok ? '' : '  actual=' + JSON.stringify(actual) + ' expected=' + JSON.stringify(expected)));
    if (ok) passed++; else process.exitCode = 1;
}
var H = 3600 * 1000;
// Московская стена → мс (UTC+3).
function msk(y, mo, d, h, mi) { return Date.UTC(y, mo - 1, d, h || 0, mi || 0, 0) - 3 * H; }
function sec(ms) { return Math.floor(ms / 1000); }

// Пятница 05.06.2026 22:00 UTC = суббота 06.06 01:00 МСК (в Нью-Йорке ещё пятница 18:00).
var friLateUtc = Date.UTC(2026, 5, 5, 22, 0, 0);
var satMid = msk(2026, 6, 6);
var friMid = msk(2026, 6, 5);

// ── день, полночь, рабочий день ──
eq(P.dayKeyFromMs(friLateUtc), 20260606, 'dayKeyFromMs: московский день');
eq(P.dayIsWorking(friLateUtc, {}), false, 'dayIsWorking: пт 22:00 UTC = сб МСК → выходной');
eq(P.dayIsWorking(Date.UTC(2026, 5, 7, 21, 30), {}), true, 'dayIsWorking: вс 21:30 UTC = пн МСК → рабочий');
eq(P.dayIsWorking(friLateUtc, { 20260606: 'Рабочий день' }), true, 'dayIsWorking: исключение «Календаря» по московскому ключу');
eq(P.planDateDayKey(String(sec(friLateUtc))), 20260606, 'planDateDayKey: unix → московский день');
eq(P.planStartDayKey(sec(friLateUtc)), 20260606, 'planStartDayKey: московский день старта');
// База — московская полночь пятницы; выходные — дни 1 и 2.
eq(P.calendarBlockedRanges({}, friMid, 3), [[1440, 4320]], 'calendarBlockedRanges: сб+вс по Москве от базы пт');
eq(P.calendarBlockedRanges({ 20260608: 'Праздничный день' }, friMid, 4), [[1440, 5760]],
    'calendarBlockedRanges: праздник пн сливается с выходными');
eq(P.dayOffsetFromBase(String(sec(friLateUtc)), friMid), 1, 'dayOffsetFromBase: unix → день от базы по Москве');
eq(P.dayOffsetFromBase('2026-06-08', friMid), 3, 'dayOffsetFromBase: «ГГГГ-ММ-ДД» — московская полночь');
eq(P.dayKeyFromOffset(friMid, 1), 20260606, 'dayKeyFromOffset: индекс дня → московский ключ');
eq(P.dayKeyFromOffset(friMid, 27), 20260702, 'dayKeyFromOffset: переход месяца');
eq(P.dayKeyToDate(20260606).getTime(), satMid, 'dayKeyToDate: московская полночь');
eq(P.formatDayKey(20260606), '06.06.2026', 'formatDayKey: подпись дня');
eq(P.formatPlanDayHeading(friMid, 1), 'Сб, 06.06.2026', 'formatPlanDayHeading: день недели и дата по Москве');

// ── отпуск ──
// 02.07 01:00 МСК → 02.07 23:00 МСК — один московский день (в Нью-Йорке — 01.07 и 02.07).
var vacS = sec(msk(2026, 7, 2, 1)), vacE = sec(msk(2026, 7, 2, 23));
eq(P.downtimeSpanDays(vacS, vacE), 1, 'downtimeSpanDays: календарные дни по Москве');
eq(P.downtimeSpanDays(sec(msk(2026, 7, 2, 8)), sec(msk(2026, 7, 4))), 2, 'downtimeSpanDays: окончание в 00:00 МСК день не добавляет');
eq(P.vacationSpanDaysOnDay([{ start: vacS, end: vacE }], msk(2026, 7, 2)), 1, 'vacationSpanDaysOnDay: окно на московском дне');
eq(P.formatDowntimeBound(sec(msk(2026, 7, 2))), '02.07.2026', 'formatDowntimeBound: московская полночь без времени');
eq(P.formatDowntimeBound(vacS), '02.07.2026 01:00', 'formatDowntimeBound: московское время');
eq(P.unixToDatetimeLocal(vacS), '2026-07-02T01:00', 'unixToDatetimeLocal: значение поля — московское');
eq(P.datetimeLocalToUnix('2026-07-02T01:00'), vacS, 'datetimeLocalToUnix: поле читается как московское');

// ── подписи времени ──
var early = Date.UTC(2026, 5, 1, 2, 30, 0);   // 05:30 МСК 01.06
eq(P.formatPlanStamp(sec(early)), '01.06 05:30', 'formatPlanStamp: московское время старта');
eq(P.formatCutNumber(String(sec(early))), '01.06.2026 05:30', 'formatCutNumber: номер-штамп по Москве');

// ── «сейчас» — часы сервера ──
// Часы устройства отстают на 5 часов: сервер говорит «сб 06.06 01:00 МСК».
var device = Date.now();
var target = friLateUtc;
C.noteServerDate(new Date(target).toUTCString(), device);
var mainVal = P.nextCutMainValue([], undefined, null);
eq(Math.abs(mainVal - sec(target + (Date.now() - device))) <= 2, true, 'nextCutMainValue: «сейчас» — часы сервера');

// Полночь базы плана: ближайший свободный день от СЕРВЕРНОГО «сегодня» по Москве.
var ctl = Object.create(Controller.prototype);
ctl.dayOpenForWork = function() { return true; };
eq(ctl.nearestFreeDayMs('1'), satMid, 'nearestFreeDayMs: сегодня = московский день серверного «сейчас»');

// Журнал: главное значение строки и метка сессии — серверные секунды.
function journalMetaFixture() {
    return { id: '665850', val: 'Журнал', reqs: [
        { id: '665852', val: 'Сессия' }, { id: '665854', val: 'Действие' }, { id: '665856', val: 'Событие' },
        { id: '665858', val: 'Задание' }, { id: '665860', val: 'Заказ' }, { id: '665862', val: 'Станок' },
        { id: '665864', val: 'День' }, { id: '665866', val: 'Было' }, { id: '665868', val: 'Стало' },
        { id: '665870', val: 'Детали' }, { id: '665872', val: 'Пользователь' }
    ] };
}
function makeCtx() {
    var ctx = {
        _metaAll: [journalMetaFixture()], _ppOp: 'applySplitPlan', userName: 'claude', posts: [],
        post: function(path, fields) { ctx.posts.push(fields); return Promise.resolve({ obj: '1' }); },
        postImport: function() { return Promise.resolve({}); },
        notify: function() {}
    };
    return ctx;
}
var ctx1 = makeCtx();
var serverSecNow = sec(target + (Date.now() - device));
P.planJournal(ctx1, { event: 'X', cut: '1' }).then(function() {
    var f = ctx1.posts[0] || {};
    eq(Math.abs(Number(f.t665850) - serverSecNow) <= 2, true, 'журнал: главное значение — серверное «сейчас»');
    var sess = String(f.t665852 || '');
    eq(Math.abs(Number(sess.split('-').pop()) - serverSecNow) <= 2, true, 'журнал: метка сессии — серверное «сейчас»');
    // День в строке PLAN_MOVE — московский.
    var ctx2 = makeCtx();
    var snapshot = [{ id: '7', plannedRuns: 2, planStartTs: sec(msk(2026, 6, 5, 20)) }];
    return P.journalApplyDetails(ctx2, snapshot, { updates: [{ cutId: '7', planStartTs: sec(friLateUtc) }] })
        .then(function() {
            var dayVals = ctx2.posts.map(function(r) { return r.t665864; }).filter(Boolean);
            eq(dayVals, ['06.06.2026'], 'журнал: день переноса — московский');
        });
}).then(function() {
    C.noteServerDate(new Date().toUTCString());
    console.log('\n' + passed + '/' + total + ' passed');
}).catch(function(e) { console.error(e); process.exitCode = 1; });
