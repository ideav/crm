// rules: none (defect #5783)
// Бронирование рабочих мест (демо-копия, ideav/backlogram#1005): правила брони (горизонт, лимит дней в неделю, закрепления, парковка), неявки, расчёт загрузки и «сколько столов нужно».
const test = require('node:test');
const assert = require('node:assert');
require('../download/seats/js/seats-core.js');
require('../download/seats/js/seats-stats.js');
const C = globalThis.SeatsCore;

const TODAY = '2026-12-03'; // чт
const P = C.params([]);
const desk = (name, o) => Object.assign({ name, type: 'Рабочее место' }, o || {});
const bk = (o) => Object.assign({ res: '5-01', type: 'Рабочее место', day: TODAY, part: 'День', status: 'Забронировано', who: 'Белова', dept: 'Аналитика' }, o || {});
const me = { name: 'Белова', dept: 'Аналитика', deptRow: { name: 'Аналитика', limit: 2 }, car: 'А123ВС77' };
const run = (res, day, bookings, o) => C.check(Object.assign({ me, res, day, part: 'День', today: TODAY, p: P, ix: C.index(bookings), bookings }, o || {}));

test('даты: дни недели, начало недели, выходные, ДД.ММ.ГГГГ приводится к ISO', () => {
    assert.strictEqual(C.fmtLong(TODAY), 'чт 03.12');
    assert.strictEqual(C.weekStart(TODAY), '2026-11-30');
    assert.strictEqual(C.nextWorkday('2026-12-04', 1), '2026-12-07');
    assert.strictEqual(C.nextWorkday('2026-12-07', -1), '2026-12-04');
    assert.strictEqual(C.normDay('03.12.2026'), '2026-12-03');
    assert.strictEqual(C.normDay('2026-12-03'), '2026-12-03');
});

test('параметры: значения по умолчанию и переключатели 1/0', () => {
    assert.strictEqual(P.horizon, 14);
    const p = C.params([{ name: 'Дней в офисе в неделю', value: '4' }, { name: 'Автоснятие неявок', value: '0' }]);
    assert.strictEqual(p.perWeek, 4);
    assert.strictEqual(p.autoRelease, false);
    assert.strictEqual(C.limitFor({ limit: 2 }, p), 2);
    assert.strictEqual(C.limitFor({ limit: 0 }, p), 4);
});

test('третий день при лимите отдела 2: отказ с причиной и перечнем дней', () => {
    const mine = [bk({ day: '2026-12-01', status: 'В офисе' }), bk({ day: '2026-12-03' })];
    const r = run(desk('5-07'), '2026-12-04', mine);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, 'limit');
    assert.match(r.text, /2 дня в неделю для отдела Аналитика/);
    assert.match(r.text, /вт 01\.12/);
    assert.strictEqual(run(desk('5-07'), '2026-12-08', mine).ok, true); // следующая неделя свободна
});

test('отменённая бронь и неявка не расходуют лимит', () => {
    const mine = [bk({ day: '2026-12-01', status: 'Неявка' }), bk({ day: '2026-12-02', status: 'Отменена' })];
    assert.strictEqual(run(desk('5-07'), '2026-12-04', mine).ok, true);
});

test('горизонт: за границей - отказ, на границе - можно; прошлый день и выходной - отказ', () => {
    assert.strictEqual(run(desk('5-07'), '2026-12-17', []).ok, true);
    const far = run(desk('5-07'), '2026-12-18', []);
    assert.strictEqual(far.code, 'horizon');
    assert.strictEqual(run(desk('5-07'), '2026-12-02', []).code, 'past');
    assert.strictEqual(run(desk('5-07'), '2026-12-05', []).code, 'weekend');
});

test('место занято, закреплено за человеком или отделом, закрыто на ремонт', () => {
    const other = [bk({ res: '5-07', who: 'Орлов', dept: 'Продажи', day: '2026-12-04' })];
    assert.strictEqual(run(desk('5-07'), '2026-12-04', other).code, 'busy');
    assert.strictEqual(run(desk('5-08', { pinName: 'Крылова' }), '2026-12-04', []).code, 'pinned');
    assert.strictEqual(run(desk('5-09', { pinDept: 'Разработка' }), '2026-12-04', []).code, 'pinned');
    assert.strictEqual(run(desk('5-09', { pinDept: 'Аналитика' }), '2026-12-04', []).ok, true);
    assert.strictEqual(run(desk('5-10', { closed: true, closedUntil: '2026-12-10', closeReason: 'Ремонт розеток' }), '2026-12-04', []).code, 'closed');
    assert.strictEqual(run(desk('5-10', { closed: true, closedUntil: '2026-12-03' }), '2026-12-04', []).ok, true);
});

test('утро и вторая половина не пересекаются, весь день пересекается с любой; одно место на слот на человека', () => {
    const am = [bk({ res: '5-07', who: 'Орлов', day: '2026-12-04', part: 'Утро' })];
    assert.strictEqual(run(desk('5-07'), '2026-12-04', am, { part: 'Вторая половина' }).ok, true);
    assert.strictEqual(run(desk('5-07'), '2026-12-04', am, { part: 'День' }).code, 'busy');
    const own = [bk({ res: '5-01', day: '2026-12-04' })];
    assert.strictEqual(run(desk('5-07'), '2026-12-04', own).code, 'twice');
});

test('парковка: нужна бронь места в тот же день, если правило включено; номер авто обязателен', () => {
    const park = { name: 'П-03', type: 'Парковка' };
    assert.strictEqual(run(park, '2026-12-08', []).code, 'parkdesk');
    const withDesk = [bk({ day: '2026-12-08' })];
    assert.strictEqual(run(park, '2026-12-08', withDesk).ok, true);
    const off = C.params([{ name: 'Парковка только в дни брони места', value: '0' }]);
    assert.strictEqual(run(park, '2026-12-08', [], { p: off }).ok, true);
    assert.strictEqual(C.check({ me: Object.assign({}, me, { car: '' }), res: park, day: '2026-12-08', part: 'День', today: TODAY, p: off, ix: {}, bookings: [] }).code, 'nocar');
});

test('неявки: после окна прибытия бронь без отметки попадает в снятие; вторая половина считается от 13:00', () => {
    const list = [bk({ who: 'А' }), bk({ who: 'Б', status: 'В офисе' }), bk({ who: 'В', part: 'Вторая половина' }), bk({ who: 'Г', day: '2026-12-04' }), bk({ who: 'Д', type: 'Переговорная', res: 'ПК Ока' })];
    assert.deepStrictEqual(C.overdue(list, TODAY, 9 * 60 + 29, P).map(b => b.who), []);
    assert.deepStrictEqual(C.overdue(list, TODAY, 9 * 60 + 50, P).map(b => b.who), ['А']);
    assert.deepStrictEqual(C.overdue(list, TODAY, 13 * 60 + 31, P).map(b => b.who), ['А', 'В']);
    assert.strictEqual(C.windowLeft(list[0], 9 * 60 + 10, P), 20);
});

test('загрузка по дням: вес половины дня 0,5, отменённые отдельно, доля неявок по известным исходам', () => {
    const days = ['2026-12-01', '2026-12-02'];
    const list = [bk({ day: days[0], status: 'В офисе' }), bk({ day: days[0], status: 'Неявка', who: 'Б' }), bk({ day: days[0], part: 'Утро', status: 'В офисе', who: 'В' }), bk({ day: days[0], status: 'Отменена', who: 'Г' }), bk({ day: days[1], status: 'В офисе', who: 'А' })];
    const st = C.dayStats(list, days, 10);
    assert.strictEqual(st[0].booked, 2.5);
    assert.strictEqual(st[0].visits, 1.5);
    assert.strictEqual(st[0].cancelled, 1);
    assert.strictEqual(st[0].peopleN, 2);
    assert.strictEqual(st[0].bookedPct, 25);
    assert.strictEqual(C.noShowShare(st), 28.6); // неявка 1 из 3,5 известных исходов
});

test('сколько столов нужно: штат x доля пика x (1 + запас); прогноз при меньшем лимите', () => {
    const n = C.needDesks(140, 75, 12);
    assert.strictEqual(n.share, 53.6);
    assert.strictEqual(n.need, 84);
    const pd = { a: 3, b: 3, c: 2, d: 1 };
    assert.strictEqual(C.forecastLimit(pd, 75, 3, 140, 12, 3).need, n.need); // лимит не менялся - прогноз равен расчёту по факту
    const f2 = C.forecastLimit(pd, 75, 2, 140, 12, 3);
    assert.ok(f2.need < n.need);
    assert.strictEqual(C.forecastLimit(pd, 75, 5, 140, 12, 3).need, n.need); // лимит выше фактических дней: прогноз не растёт
});

test('закреплённые места: доля дней, когда хозяин был в офисе; простаивающие выше в списке', () => {
    const days = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'];
    const list = [bk({ res: 'A', day: days[0], status: 'В офисе' }), bk({ res: 'A', day: days[1], status: 'В офисе' }), bk({ res: 'A', day: days[2], status: 'В офисе' }), bk({ res: 'B', day: days[0], status: 'В офисе' })];
    const u = C.pinnedUsage([{ res: 'A', who: 'x' }, { res: 'B', who: 'y' }], list, days);
    assert.strictEqual(u[0].res, 'B');
    assert.strictEqual(u[0].pct, 25);
    assert.strictEqual(u[0].idle, false); // ровно четверть - ещё не простой
    assert.strictEqual(C.pinnedUsage([{ res: 'B', who: 'y' }], list.slice(3), days.concat(['2026-12-04']))[0].idle, true);
});

test('парковка на день: занято, свободно, без брони места', () => {
    const list = [bk({ res: 'П-01', type: 'Парковка', who: 'А' }), bk({ type: 'Рабочее место', who: 'А' }), bk({ res: 'П-02', type: 'Парковка', who: 'Б' })];
    const r = C.parkDay(list, TODAY, 12);
    assert.strictEqual(r.busy, 2);
    assert.strictEqual(r.free, 10);
    assert.deepStrictEqual(r.noDesk.map(b => b.who), ['Б']);
    const ns = C.parkDay(list.concat([bk({ res: 'П-03', type: 'Парковка', who: 'В', status: 'Неявка' })]), TODAY, 12);
    assert.strictEqual(ns.busy, 2); // не явившийся место уже не занимает
    assert.deepStrictEqual(ns.noDeskAll.map(b => b.who), ['Б', 'В']); // но в отчёте парковку он занимал зря
});
