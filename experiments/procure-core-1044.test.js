// PROCURE (демо-копия, ideav/crm#5834): чистые функции плана закупок, автозаказа и лимитов.
// rules: none (defect #5834)
const test = require('node:test');
const assert = require('node:assert');
const C = require('../download/procure/js/procure-core.js');

const use = pairs => pairs.map(([date, qty]) => ({ date, qty }));

test('среднедневное потребление: окно делится целиком, а не по числу дней с расходом', () => {
    const a = C.avgDaily(use([['2026-11-01', 10], ['2026-11-15', 11]]), '2026-10-01', '2026-11-25');
    assert.strictEqual(a.total, 21);
    assert.strictEqual(a.days, 56);
    assert.strictEqual(a.avg, 0.38);
});

test('недели: последние 8 недель, суммы по границам', () => {
    const w = C.weekly(use([['2026-11-24', 4], ['2026-11-28', 6], ['2026-11-22', 2]]), '2026-11-30', 8);
    assert.strictEqual(w.length, 8);
    assert.strictEqual(w[7].qty, 10); /* 24.11 и 28.11 в последней неделе */
    assert.strictEqual(w[6].qty, 2);  /* 22.11 - предпоследняя */
    assert.strictEqual(w[7].to, '2026-11-30');
});

test('запас в днях: среднее 0 - бесконечность при остатке и null при пустом', () => {
    assert.strictEqual(C.daysLeft(20, 6, 2.6), 10);
    assert.strictEqual(C.daysLeft(3, 0, 0), Infinity);
    assert.strictEqual(C.daysLeft(0, 0, 0), null);
});

test('план: гипсокартон - дефицит, заказ кратен минимальной партии', () => {
    const item = { name: 'Гипсокартон', price: 415, normDays: 7, minLot: 40, leadDays: 5 };
    const r = C.planRow(item, 40, 0, 8.75, { safetyDays: 3, season: 1.15 });
    assert.strictEqual(r.status, 'deficit');
    assert.strictEqual(r.daysLeft, 4.57);
    assert.strictEqual(r.qty, 120); /* цель 150,9 - 40 в наличии = 110,9 -> крат 40 */
    assert.strictEqual(r.amount, 49800);
});

test('план: потребления нет, склад большой - излишек с суммой заморозки', () => {
    const r = C.planRow({ name: 'Перфоратор', price: 9900, normDays: 2, minLot: 2, leadDays: 14 }, 3, 0, 0, { safetyDays: 3, season: 1.15 });
    assert.strictEqual(r.status, 'excess');
    assert.strictEqual(r.qty, 0);
    assert.strictEqual(r.frozen, 29700);
});

test('план: потребность меньше минимальной партии не превращается в заказ', () => {
    const r = C.planRow({ name: 'ПН 50х40', price: 148, normDays: 7, minLot: 25, leadDays: 5 }, 105, 0, 4.2, { safetyDays: 3, season: 1.15 });
    assert.strictEqual(r.qty, 0);
    assert.strictEqual(r.status, 'norm');
});

test('план: в пути закрывает потребность - без заказа и без излишка', () => {
    const item = { name: 'Кабель', price: 3650, normDays: 7, minLot: 4, leadDays: 5 };
    const r = C.planRow(item, 9, 6, 0.55, { safetyDays: 3, season: 1.15 });
    assert.strictEqual(r.qty, 0);
    assert.strictEqual(r.status, 'norm');
    assert.strictEqual(r.daysLeft, 27.27);
});

test('план: ниже точки заказа раньше, чем кончится срок - дефицит', () => {
    const item = { name: 'Диск', price: 74, normDays: 7, minLot: 20, leadDays: 14 };
    const r = C.planRow(item, 26, 0, 2.11, { safetyDays: 3, season: 1.15 });
    assert.strictEqual(r.status, 'deficit'); /* 12,3 дн < 17 дн срока + запаса */
    assert.strictEqual(r.qty, 40);
});

test('сезонность и страховой запас двигают точку заказа', () => {
    assert.strictEqual(C.reorderPoint(2.6, 5, 3, 1), 20.8);
    assert.strictEqual(C.reorderPoint(2.6, 5, 3, 1.15), 23.92);
    assert.strictEqual(C.targetStock(2.6, 5, 3, 10, 1.15), 53.82);
});

test('лимит заявки: сверх лимита и вторая ступень', () => {
    const c = C.requestCheck(159180, 150000, true);
    assert.strictEqual(c.over, 9180);
    assert.strictEqual(c.needsSecond, true);
    assert.strictEqual(C.requestCheck(48000, 150000, true).needsSecond, false);
    assert.strictEqual(C.requestCheck(159180, 150000, false).needsSecond, false); /* правило выключено */
});

test('статус согласования: ступень 1 фиксируется, ступень 2 закрывает', () => {
    assert.strictEqual(C.approveStatus(159180, 150000, true, false), 'Согласована (ступень 1)');
    assert.strictEqual(C.approveStatus(159180, 150000, true, true), 'Согласована');
    assert.strictEqual(C.approveStatus(48000, 150000, true, false), 'Согласована');
});

test('заказы по поставщикам: группировка, сумма, флаг минимальной суммы', () => {
    const g = C.groupBySupplier([
        { name: 'Гипсокартон', supplier: 'КрепёжОпт', qty: 120, price: 415, leadDays: 5, minSum: 30000 },
        { name: 'Саморез', supplier: 'КрепёжОпт', qty: 40, price: 190, leadDays: 5, minSum: 30000 },
        { name: 'Розетка', supplier: 'ЭлектроБаза', qty: 100, price: 96, leadDays: 5, minSum: 20000 }
    ]);
    assert.deepStrictEqual(g.map(x => x.supplier), ['КрепёжОпт', 'ЭлектроБаза']);
    assert.strictEqual(g[0].sum, 57400);
    assert.strictEqual(g[0].rows.length, 2);
    assert.strictEqual(g[1].belowMin, true); /* 9600 < 20000 */
    assert.strictEqual(g[0].belowMin, false);
});

test('дата прихода от срока поставки и сводка дефицита', () => {
    assert.strictEqual(C.etaDate('2026-11-30', 14), '2026-12-14');
    const s = C.deficitSummary([
        { name: 'B', status: 'order', daysLeft: 12, amount: 500, frozen: 0 },
        { name: 'A', status: 'deficit', daysLeft: 4.6, amount: 1000, frozen: 0 },
        { name: 'X', status: 'excess', daysLeft: 700, amount: 0, frozen: 300 },
        { name: 'N', status: 'norm', daysLeft: 30, amount: 0, frozen: 0 }
    ]);
    assert.deepStrictEqual(s.deficit.map(r => r.name), ['A', 'B']);
    assert.strictEqual(s.orderTotal, 1500);
    assert.deepStrictEqual(s.excess.map(r => r.name), ['X']);
    assert.strictEqual(s.frozenTotal, 300);
});

test('сумма позиций и CSV с кириллицей', () => {
    assert.strictEqual(C.sumRows([{ qty: 20, price: 190 }, { qty: 100, price: 96 }]), 13400);
    const csv = C.toCsv([{ n: 'Саморез; 3,5', q: 20 }], [['n', 'Позиция'], ['q', 'Кол-во']]);
    assert.ok(csv.startsWith('Позиция;Кол-во\n'));
    assert.ok(csv.includes('"Саморез; 3,5"'));
});
