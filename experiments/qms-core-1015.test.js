// rules: none (defect #5784)
// QMS (демо-копия, ideav/backlogram#1015): срок и светофор несоответствия, реестр, цепочка партий вперёд и назад, блокировка, входной контроль, закрытие, повторяющиеся причины, поставщики.
const test = require('node:test');
const assert = require('node:assert');
const C = require('../download/qms/js/qms-core.js');

const D = (s) => C.fromIso(s);
const TODAY = D('2026-12-03');
const classes = [{ name: 'Критическое', days: 3 }, { name: 'Значительное', days: 10 }, { name: 'Малозначительное', days: 30 }];

test('даты: три формата дают один день, четверг', () => {
    assert.strictEqual(C.parseD('03.12.2026'), TODAY);
    assert.strictEqual(C.parseD('2026-12-03'), TODAY);
    assert.strictEqual(C.parseD(''), null);
    assert.strictEqual(C.wd(TODAY), 'чт');
    assert.strictEqual(C.quarter(D('2026-11-30')), '2026 К4');
});

test('срок по классу считается от даты выявления', () => {
    assert.strictEqual(C.fmtD(C.dueFor(D('2026-11-28'), 'Критическое', classes)), '01.12.2026');
    assert.strictEqual(C.fmtD(C.dueFor(D('2026-11-25'), 'Значительное', classes)), '05.12.2026');
});

test('светофор: просрочка и отсутствие владельца красные, близкий срок жёлтый, закрытое зелёное', () => {
    const base = { kind: 'Несоответствие', owner: 'Сидоров П.А.', found: D('2026-11-20'), due: D('2026-11-30') };
    assert.strictEqual(C.light(base, TODAY, 2).color, 'red');
    assert.strictEqual(C.light(base, TODAY, 2).reasons[0].days, 3);
    assert.strictEqual(C.light(Object.assign({}, base, { due: D('2026-12-05') }), TODAY, 2).color, 'yellow');
    assert.strictEqual(C.light(Object.assign({}, base, { due: D('2026-12-20') }), TODAY, 2).color, 'green');
    const no = C.light(Object.assign({}, base, { owner: 'нет', due: D('2026-12-20') }), TODAY, 2);
    assert.strictEqual(no.color, 'red'); assert.strictEqual(no.reasons[0].code, 'owner');
    assert.strictEqual(C.light(Object.assign({}, base, { closed: true }), TODAY, 2).color, 'green');
});

test('рекламация без партии красная с причиной «цепочка не установлена»; эскалация после N дней просрочки', () => {
    const c = { kind: 'Рекламация', owner: 'Мельников А.С.', found: D('2026-11-17'), due: D('2026-11-27'), prodNo: '' };
    const l = C.light(c, TODAY, 2);
    assert.deepStrictEqual(l.reasons.map((r) => r.code), ['late', 'chain']);
    assert.strictEqual(C.escalated(c, TODAY, 3), true);
    assert.strictEqual(C.escalated(Object.assign({}, c, { due: D('2026-12-01') }), TODAY, 3), false);
});

test('реестр: корзины и порядок, ответ клиенту отправлен - не просрочка', () => {
    const ncrs = [{ no: 'НС-1', text: 'a', cls: 'Критическое', owner: '', found: D('2026-11-28'), due: D('2026-12-01'), status: 'Зарегистрировано' }, { no: 'НС-2', text: 'b', cls: 'Значительное', owner: 'Иванов', found: D('2026-11-30'), due: D('2026-12-20'), status: 'Закрыто' }];
    const claims = [{ no: 'Р-1', text: 'c', cust: 'Сеть', got: D('2026-11-20'), due: D('2026-11-30'), status: 'Ответ отправлен', owner: 'Иванов', prodNo: 'ПП-1' }, { no: 'Р-2', text: 'd', cust: 'Сеть', got: D('2026-11-12'), due: D('2026-11-22'), status: 'Получена', owner: '', prodNo: '' }];
    const rows = C.sortRegistry(C.registry(ncrs, claims, TODAY, 2)), b = C.buckets(rows);
    assert.strictEqual(b.closed.length, 2);
    assert.deepStrictEqual(b.all.map((r) => r.no), ['НС-1', 'Р-2']); // красные: критическое выше рекламации
    assert.strictEqual(b.noOwner.length, 2); assert.strictEqual(b.noChain.length, 1); assert.strictEqual(b.late.length, 2);
});

const M = {
    raws: [{ no: 'ПС-1', mat: 'Мука', sup: 'Зерновая', date: 1, state: 'Годна', kg: 1000 }, { no: 'ПС-2', mat: 'Фундук', sup: 'Ореховый', date: 2, state: 'Годна', kg: 500 }, { no: 'ПС-3', mat: 'Сахар', sup: 'Сахарный', date: 3, state: 'Карантин', kg: 500 }],
    prods: [{ no: 'ПП-1', name: 'Вафли', qty: 1000, state: 'Годна', blockDate: null }, { no: 'ПП-2', name: 'Брауни', qty: 600, state: 'Годна', blockDate: null }, { no: 'ПП-3', name: 'Вафли', qty: 800, state: 'Карантин', blockDate: D('2026-11-28') }],
    links: [{ prodNo: 'ПП-1', rawNo: 'ПС-1' }, { prodNo: 'ПП-1', rawNo: 'ПС-2' }, { prodNo: 'ПП-2', rawNo: 'ПС-2' }, { prodNo: 'ПП-2', rawNo: 'ПС-3' }, { prodNo: 'ПП-3', rawNo: 'ПС-1' }],
    ships: [{ no: 'О-1', prodNo: 'ПП-1', cust: 'Сеть А', date: D('2026-11-05'), qty: 400 }, { no: 'О-2', prodNo: 'ПП-2', cust: 'Сеть Б', date: D('2026-11-10'), qty: 200 }, { no: 'О-3', prodNo: 'ПП-3', cust: 'Сеть В', date: D('2026-11-30'), qty: 100 }, { no: 'О-4', prodNo: 'ПП-3', cust: 'Сеть А', date: D('2026-11-20'), qty: 100 }]
};

test('цепочка назад: сырьё и поставщики партии; без подозрения вперёд только своя партия', () => {
    const I = C.index(M), t = C.trace(I, 'ПП-1', []);
    assert.deepStrictEqual(t.back, ['ПС-1', 'ПС-2']);
    assert.deepStrictEqual(Object.keys(t.sups).sort(), ['Зерновая', 'Ореховый']);
    assert.deepStrictEqual(t.prods, ['ПП-1']);
    assert.strictEqual(t.ships.length, 1);
});

test('цепочка вперёд: подозрительное сырьё раскрывает все партии продукции и отгрузки', () => {
    const I = C.index(M), t = C.trace(I, 'ПП-1', ['ПС-2']);
    assert.deepStrictEqual(t.prods, ['ПП-1', 'ПП-2']);
    assert.deepStrictEqual(Object.keys(t.custs).sort(), ['Сеть А', 'Сеть Б']);
    assert.strictEqual(C.trace(I, '', ['ПС-1']).prods.join(), 'ПП-1,ПП-3');
    assert.deepStrictEqual(C.usedIn(I, 'ПС-1'), ['ПП-1', 'ПП-3']);
});

test('план блокировки: уже заблокированное пропускается, считаются отгруженное и остаток на складе', () => {
    const I = C.index(M), p = C.blockPlan(I, C.trace(I, 'ПП-1', ['ПС-2', 'ПС-3']));
    assert.deepStrictEqual(p.toBlock.map((x) => x.no).sort(), ['ПП-1', 'ПП-2', 'ПС-2']);
    assert.strictEqual(p.items.filter((x) => x.skip).length, 1);
    assert.strictEqual(p.shipped, 600); assert.strictEqual(p.stock, 1000);
});

test('отгрузки после блокировки находятся по дате блокировки партии', () => {
    const I = C.index(M);
    assert.deepStrictEqual(C.shippedAfterBlock(I, 'ПП-3').map((s) => s.no), ['О-3']);
    assert.deepStrictEqual(C.shippedAfterBlock(I, 'ПП-1'), []);
});

test('рекламация без партии: кандидаты по отгрузкам покупателю и продукту за 45 дней до даты', () => {
    const I = C.index(M), c = C.candidates({ cust: 'Сеть А', prodName: 'Вафли', got: D('2026-11-25') }, M, I);
    assert.deepStrictEqual(c.map((x) => x.prodNo), ['ПП-3', 'ПП-1']);
    assert.strictEqual(C.candidates({ cust: 'Сеть А', prodName: 'Вафли', got: D('2026-10-01') }, M, I).length, 0);
});

test('входной контроль: влажность выше допуска, органолептика и документы дают отклонение с причинами', () => {
    assert.strictEqual(C.inspect({ hum: '13.8', org: 'В норме', doc: 'Есть' }, { humMax: 14.5 }).result, 'Годна');
    const r = C.inspect({ hum: '15.2', org: 'Посторонний запах', doc: 'Нет' }, { humMax: 14.5 });
    assert.strictEqual(r.result, 'Отклонение'); assert.strictEqual(r.why.length, 3);
    assert.strictEqual(C.inspect({ hum: '', org: 'В норме', doc: 'Есть' }, { humMax: 14.5 }).result, 'Отклонение');
    assert.strictEqual(C.inspect({ hum: '', org: 'В норме', doc: 'Есть' }, { humMax: 0 }).result, 'Годна');
    const n = C.ncrFromInspection(r.why.slice(0, 1), 'ПС-9', 'Мука');
    assert.strictEqual(n.cause, 'Влажность сырья выше нормы'); assert.strictEqual(n.cls, 'Значительное');
});

test('регистрация и закрытие: нельзя без привязки, решения, действий и подтверждённой эффективности', () => {
    assert.strictEqual(C.validateNcr({ text: 'коротко', cls: '', src: '' }).length, 4);
    assert.strictEqual(C.validateNcr({ text: 'Найден металл на сите', cls: 'Критическое', src: 'Производство', line: 'Линия 1' }).length, 0);
    const n = { owner: 'Иванов', decision: 'Брак' };
    assert.strictEqual(C.closeErrors(n, []).length, 1);
    assert.match(C.closeErrors(n, [{ done: null, check: 'Не проверялась' }])[0], /невыполненные/);
    assert.match(C.closeErrors(n, [{ done: 5, check: 'Ждёт проверки' }])[0], /эффективности/);
    assert.deepStrictEqual(C.closeErrors(n, [{ done: 5, check: 'Эффективно' }]), []);
    assert.strictEqual(C.closeErrors({ owner: '', decision: 'Ждёт решения' }, [{ done: 5, check: 'Эффективно' }]).length, 2);
    assert.strictEqual(C.statusFor({ status: 'Расследование' }, [{ done: null }, { done: 4 }]), 'Действия назначены');
    assert.strictEqual(C.statusFor({ status: 'Действия назначены' }, [{ done: 3 }]), 'Проверка эффективности');
    assert.strictEqual(C.checkDue(D('2026-12-03'), 30), D('2027-01-02'));
});

test('повторяющиеся причины: порог за окно, повтор после «эффективного» действия, главный поставщик', () => {
    const mk = (no, d, cause, sup) => ({ no, found: D(d), cause, sup });
    const ncrs = [mk('A', '2026-09-05', 'Влажность', 'Зерновая'), mk('B', '2026-10-20', 'Влажность', 'Зерновая'), mk('C', '2026-11-03', 'Влажность', 'Зерновая'), mk('D', '2026-11-18', 'Влажность', 'Какао'), mk('E', '2026-11-01', 'Износ', '')];
    const capas = [{ ncrNo: 'A', check: 'Эффективно', checkDate: D('2026-10-12') }, { ncrNo: 'E', check: 'Ждёт проверки', checkDate: null }];
    const r = C.causes(ncrs, capas, TODAY, 180, 3);
    assert.strictEqual(r[0].cause, 'Влажность'); assert.strictEqual(r[0].inWin, 4); assert.strictEqual(r[0].repeat, true);
    assert.strictEqual(r[0].after, 3); assert.strictEqual(r[0].topSup, 'Зерновая');
    assert.strictEqual(r[1].repeat, false); assert.strictEqual(r[1].after, 0);
    assert.strictEqual(C.causes(ncrs, capas, TODAY, 30, 3)[0].inWin, 2);
});

test('поставщики: доля отклонений входного контроля и главная причина за период', () => {
    const raws = [{ no: 'R1', sup: 'Зерновая', date: D('2026-11-01') }, { no: 'R2', sup: 'Зерновая', date: D('2026-11-10') }, { no: 'R3', sup: 'Сахарный', date: D('2026-11-12') }, { no: 'R4', sup: 'Зерновая', date: D('2026-01-10') }];
    const protocols = [{ rawNo: 'R1', result: 'Отклонение' }, { rawNo: 'R2', result: 'Годна' }, { rawNo: 'R3', result: 'Годна' }, { rawNo: 'R4', result: 'Отклонение' }];
    const ncrs = [{ sup: 'Зерновая', found: D('2026-11-02'), cause: 'Влажность' }, { sup: 'Зерновая', found: D('2026-11-20'), cause: 'Влажность' }];
    const s = C.suppliers(raws, protocols, ncrs, TODAY, 180);
    assert.strictEqual(s[0].sup, 'Зерновая'); assert.strictEqual(s[0].batches, 2); assert.strictEqual(s[0].rejected, 1); assert.strictEqual(s[0].pct, 50); assert.strictEqual(s[0].ncr, 2); assert.strictEqual(s[0].top, 'Влажность');
});

test('показатели и CSV: время расследования, доля действий в срок; запятая и кавычки в ячейке', () => {
    const k = C.kpi([{ status: 'Расследование', due: D('2026-12-01'), owner: '' }, { status: 'Закрыто', due: D('2026-11-01'), owner: 'x' }], [{ hours: 20 }, { hours: 30 }, { hours: 0 }], [{ done: 5, due: 6 }, { done: 9, due: 6 }, { done: null, due: 1 }], TODAY);
    assert.deepStrictEqual([k.avgHours, k.capaOnTime, k.open, k.late, k.noOwner], [25, 50, 1, 1, 1]);
    assert.strictEqual(C.csv([{ a: 'x;y', b: 'он сказал "да"' }], [{ t: 'А', k: 'a' }, { t: 'Б', k: 'b' }]), 'А;Б\r\n"x;y";"он сказал ""да"""');
});
