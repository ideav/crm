process.env.TZ = 'America/New_York';
// #5800: Гант резок и календарь станков считают дни/часы/«сейчас» по Москве (UTC+3),
// а не по поясу браузера. Тест гонится в America/New_York: любая зависимость от local-геттеров
// браузера даёт расхождение. Run with: node experiments/atex-msk-clock-5800-gantt.test.js

var g = require('../download/atex/js/cut-gantt.js').gantt;
var c = require('../download/atex/js/machine-calendar.js').calendar;

var passed = 0, failed = 0;
function eq(actual, expected, name) {
    var ok = JSON.stringify(actual) === JSON.stringify(expected);
    console.log((ok ? 'PASS' : 'FAIL') + ' — ' + name);
    if (ok) passed++; else { failed++; process.exitCode = 1; console.log('  expected:', JSON.stringify(expected), 'actual:', JSON.stringify(actual)); }
}

// 14.10.2026 22:30 UTC = 15.10.2026 01:30 МСК (чт)
var M = Date.UTC(2026, 9, 14, 22, 30);
var mskMidnight15 = Date.UTC(2026, 9, 14, 21);
// 16.10 22:30 UTC = сб 17.10 01:30 МСК; 18.10 22:30 UTC = пн 19.10 01:30 МСК
var SAT = Date.UTC(2026, 9, 16, 22, 30);
var MON = Date.UTC(2026, 9, 18, 22, 30);

[['gantt', g, g.ganttRange, g.shiftAnchor, g.parseDateTimeMs], ['calendar', c, c.calendarRange, c.shiftCalendarAnchor, c.parseCalendarDateTimeMs]].forEach(function(t) {
    var n = t[0], api = t[1], range = t[2], shift = t[3], parse = t[4];
    eq(parse('2026-10-15 01:30'), M, n + ': parse «15.10 01:30» = МСК');
    eq(parse(String(M / 1000)), M, n + ': unix-штамп остаётся моментом');
    eq(api.shiftIsoDate('2026-10-15', 3), '2026-10-18', n + ': shiftIsoDate +3');
    var day = range('2026-10-15', 'day');
    eq([day.startMs, day.startIso, day.label, day.days[0].label], [mskMidnight15, '2026-10-15', '15.10.2026', '15.10'], n + ': день');
    var week = range('2026-10-15', 'week');
    eq([week.startMs, week.startIso, week.label], [Date.UTC(2026, 9, 11, 21), '2026-10-12', '12.10.2026 - 18.10.2026'], n + ': неделя с понедельника МСК');
    var month = range('2026-10-15', 'month');
    eq([month.startMs, month.endMs, month.label], [Date.UTC(2026, 8, 30, 21), Date.UTC(2026, 9, 31, 21), '01.10.2026 - 31.10.2026'], n + ': месяц');
    eq(shift('2026-10-15', 'month', 1), '2026-11-01', n + ': месяц вперёд');
    eq(shift('2026-10-15', 'month', -1), '2026-09-01', n + ': месяц назад');
    eq(shift('2026-10-15', 'week', 1), '2026-10-19', n + ': неделя вперёд');
    // «сейчас» — часы устройства (+ сдвиг сервера), день по Москве
    var realNow = Date.now;
    Date.now = function() { return M; };
    try {
        eq(api.todayISO(), '2026-10-15', n + ': todayISO по Москве');
        eq(range('', 'day').startIso, '2026-10-15', n + ': пустой якорь = сегодня по Москве');
    } finally { Date.now = realNow; }
});

eq(g.formatTime(M), '01:30', 'gantt: formatTime по Москве');
eq(g.dayKeyFromMs(SAT), 20261017, 'gantt: dayKeyFromMs');
eq(g.dayIsWorking(SAT, {}), false, 'gantt: 01:30 МСК субботы — нерабочий день');
eq(g.dayIsWorking(MON, {}), true, 'gantt: 01:30 МСК понедельника — рабочий день');
eq(g.dayIsWorking(MON, { 20261019: 'Праздничный день' }), false, 'gantt: праздник по ключу московского дня');
var fr = g.modeRangeFromDate('2026-10-15', 'week');
eq([fr.fromIso, fr.toIso], ['2026-10-15', '2026-10-21'], 'gantt: modeRangeFromDate неделя');
eq(g.modeRangeFromDate('2026-10-15', 'month').toIso, '2026-11-14', 'gantt: modeRangeFromDate месяц');
var ft = g.ganttRangeFromTo('2026-10-15', '2026-10-16');
eq([ft.startMs, ft.endMs, ft.label], [mskMidnight15, mskMidnight15 + 2 * 86400000, '15.10.2026 - 16.10.2026'], 'gantt: ganttRangeFromTo');

var startMs = Date.UTC(2026, 9, 15, 5, 0), endMs = Date.UTC(2026, 9, 15, 9, 0);
var scale = { segments: [{ startMs: startMs, endMs: endMs, leftPx: 0, widthPx: 240 }],
    toPx: function(ms) { return (ms - startMs) / 60000; } };
var ticks = g.hourTicks(scale, 1);
eq([ticks[0].hour, ticks[0].label, ticks[0].dateLabel], [8, '08:00', '15.10'], 'gantt: тик начала окна — 08:00 МСК');
eq(ticks.slice(1).map(function(t) { return t.hour; })[0], 9, 'gantt: следующий часовой тик — 09 МСК');

console.log('\n' + passed + ' passed, ' + failed + ' failed');
