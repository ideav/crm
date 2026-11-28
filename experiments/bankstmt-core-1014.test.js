// rules: none (defect #5786)
// Разнесение выписок (демо-копия, ideav/backlogram#1014): разбор 1CClientBankExchange, правила с приоритетом, подсказки, платёж без договора, согласование договора по ступеням, статистика, выгрузка в 1С.
const test = require('node:test');
const assert = require('node:assert');
const C = require('../download/bankstmt/js/bankstmt-core.js');
const K = require('../download/bankstmt/js/bankstmt-calc.js');
const S = require('../download/bankstmt/js/bankstmt-sample.js');

const D = (s) => C.fromIso(s);
const rule = (o) => Object.assign({ id: 'r', prio: 40, inn: '', words: [], dir: 'любое', kind: 'Обычное', cp: '', contract: '', fromText: false, dds: 'Закупка', conf: 'Высокая', on: true }, o);
const doc = (o) => Object.assign({ num: '1', date: D('2026-12-03'), sum: 1000, dir: 'Списание', cpName: 'ООО "СЕВЕР"', cpInn: '5024118830', cpKpp: '502401001', purpose: 'Оплата по договору П-2026-005, счёт 12' }, o);
const cps = [{ name: 'ООО «Север»', inn: '5024118830', kpp: '502401001' }, { name: 'ООО «Лето»', inn: '5018449271', kpp: '501801001' }];
const contracts = [{ num: 'П-2026-005', cp: 'ООО «Север»', status: 'Подписан' }, { num: 'Д-2026-118', cp: 'ООО «Север»', status: 'На согласовании' }, { num: 'К-2026-031', cp: 'ООО «Лето»', status: 'Согласован' }];
const ddsBy = { 'Закупка': { need: true }, 'Налоги': { need: false }, 'Продажи': { need: true } };
const ctx = (rules, extra) => Object.assign({ rules, cps, contracts, ddsBy, history: [], params: { threshold: 80, block: 1 } }, extra || {});

test('файл 1CClientBankExchange: направление по нашему счёту, контрагент - противоположная сторона', () => {
    const r = C.parseClientBank(S.text());
    assert.strictEqual(r.account, S.ACCOUNT); assert.strictEqual(r.docs.length, 24); assert.deepStrictEqual(r.errors, []);
    const inc = r.docs[0], out = r.docs[10];
    assert.strictEqual(inc.dir, 'Поступление'); assert.strictEqual(inc.cpInn, '7714508821'); assert.strictEqual(inc.cpName, 'ООО "ГАСТРОМАРКЕТ"');
    assert.strictEqual(out.dir, 'Списание'); assert.strictEqual(out.cpInn, '5024118830'); assert.strictEqual(out.sum, 1120000);
    assert.strictEqual(C.fmtD(inc.date), '03.12.2026');
});
test('не выписка и битый документ: понятная ошибка, строка пропускается', () => {
    assert.match(C.parseClientBank('просто текст').errors[0], /1CClientBankExchange/);
    const t = '1CClientBankExchange\r\nРасчСчет=40702\r\nСекцияДокумент=Платежное поручение\r\nНомер=1\r\nСумма=0\r\nКонецДокумента\r\nКонецФайла';
    const r = C.parseClientBank(t); assert.strictEqual(r.docs.length, 0); assert.strictEqual(r.errors.length, 1);
});
test('номер договора и счетов из назначения платежа', () => {
    assert.strictEqual(C.extractContractNo('Оплата по договору У-26/17, счёт 5'), 'У-26/17');
    assert.strictEqual(C.extractContractNo('Оплата по договору Д-2026-011 и Д-2026-012'), 'Д-2026-011');
    assert.strictEqual(C.extractContractNo('Оплата без номера'), '');
    assert.deepStrictEqual(C.extractInvoices('Оплата по счетам №2231, 2236 и 2240'), ['2231', '2236', '2240']);
    assert.deepStrictEqual(C.extractInvoices('по счёту №2641 от 24.11.2026'), ['2641']);
});
test('правило по ИНН разносит само: контрагент, договор из назначения, статья', () => {
    const r = C.classify(doc(), ctx([rule({ inn: '5024118830', fromText: true })]));
    assert.strictEqual(r.status, 'Разнесено автоматом'); assert.strictEqual(r.cp, 'ООО «Север»'); assert.strictEqual(r.contract, 'П-2026-005'); assert.strictEqual(r.dds, 'Закупка');
});
test('приоритет: первое подошедшее правило побеждает, выключенное не участвует', () => {
    const a = rule({ id: 'a', prio: 50, inn: '5024118830', dds: 'Налоги' }), b = rule({ id: 'b', prio: 10, words: ['договор'], dds: 'Закупка', contract: 'П-2026-005' });
    assert.strictEqual(C.firstRule([a, b], doc()).id, 'b');
    assert.strictEqual(C.firstRule([a, Object.assign({}, b, { on: false })], doc()).id, 'a');
    assert.strictEqual(C.firstRule([rule({ inn: '', words: [] })], doc()), null);
});
test('уверенность ниже порога - в очередь; порог из настройки меняет исход', () => {
    const mid = rule({ inn: '5024118830', contract: 'П-2026-005', conf: 'Средняя' });
    assert.strictEqual(C.classify(doc(), ctx([mid])).status, 'Проверить');
    assert.strictEqual(C.classify(doc(), ctx([mid], { params: { threshold: 60, block: 1 } })).status, 'Разнесено автоматом');
});
test('договор из назначения не найден - на проверку с подсказкой', () => {
    const r = C.classify(doc({ purpose: 'Оплата по договору У-26/17' }), ctx([rule({ inn: '5024118830', fromText: true })]));
    assert.strictEqual(r.status, 'Проверить'); assert.match(r.hint, /У-26\/17/);
});
test('платёж без договора: статья требует договор, а его нет', () => {
    const r = C.classify(doc({ purpose: 'Оплата' }), ctx([rule({ inn: '5024118830' })]));
    assert.strictEqual(r.status, 'Проверить'); assert.strictEqual(r.block, 'Платёж без договора');
    assert.strictEqual(C.classify(doc({ purpose: 'Налог' }), ctx([rule({ inn: '5024118830', dds: 'Налоги' })])).status, 'Разнесено автоматом');
});
test('списание по несогласованному договору заблокировано; настройка снимает блокировку; поступление не блокируется', () => {
    const rl = rule({ inn: '5024118830', contract: 'Д-2026-118' });
    const r = C.classify(doc(), ctx([rl])); assert.strictEqual(r.status, 'Заблокировано'); assert.match(r.block, /На согласовании/);
    assert.strictEqual(C.classify(doc(), ctx([rl], { params: { threshold: 80, block: 0 } })).status, 'Разнесено автоматом');
    assert.strictEqual(C.classify(doc({ dir: 'Поступление' }), ctx([rl])).status, 'Разнесено автоматом');
});
test('без правила: контрагент по ИНН даёт подсказку и статью по прошлым платежам; неизвестный ИНН - не найдено', () => {
    const hist = [{ purpose: 'Оплата за овощи', dir: 'Поступление', dds: 'Продажи', cp: 'ООО «Лето»', contract: 'К-2026-031', date: D('2026-11-02') }, { purpose: 'Оплата за овощи', dir: 'Поступление', dds: 'Продажи', cp: 'ООО «Лето»', contract: 'К-2026-031', date: D('2026-11-09') }];
    const r = C.classify(doc({ dir: 'Поступление', cpInn: '5018449271', cpName: 'ООО "ЛЕТО"', purpose: 'Оплата по дог. К-2026-031' }), ctx([], { history: hist }));
    assert.strictEqual(r.status, 'Проверить'); assert.strictEqual(r.cp, 'ООО «Лето»'); assert.strictEqual(r.contract, 'К-2026-031'); assert.strictEqual(r.dds, 'Продажи'); assert.ok(r.conf >= 80);
    const none = C.classify(doc({ cpInn: '7700000001', cpName: 'ООО "ТРИАДА"', purpose: 'Оплата по счёту' }), ctx([]));
    assert.strictEqual(none.status, 'Не найдено'); assert.strictEqual(none.cp, '');
});
test('подтверждённое ручное разнесение как правило: следующий такой платёж разносится сам', () => {
    const first = doc({ dir: 'Поступление', cpInn: '5018449271', purpose: 'Оплата по дог. К-2026-031' });
    assert.notStrictEqual(C.classify(first, ctx([])).status, 'Разнесено автоматом');
    const learned = rule({ id: 'новое', inn: '5018449271', dir: 'Поступление', cp: 'ООО «Лето»', fromText: true, dds: 'Продажи' }); learned.prio = C.newRulePrio(learned);
    assert.strictEqual(learned.prio, 40);
    const next = C.classify(doc({ dir: 'Поступление', cpInn: '5018449271', purpose: 'Оплата за овощи по дог. К-2026-031, счёт 9' }), ctx([learned]));
    assert.strictEqual(next.status, 'Разнесено автоматом'); assert.strictEqual(next.contract, 'К-2026-031');
    assert.strictEqual(C.newRulePrio({ inn: '1', words: ['x'] }), 30); assert.strictEqual(C.newRulePrio({ inn: '', words: ['x'] }), 60);
});
test('физлица и внутренние переводы: правила особого типа', () => {
    const p = rule({ id: 'ф', prio: 15, words: ['сбп'], dir: 'Поступление', kind: 'Физлица', dds: 'Продажи' }), v = rule({ id: 'в', prio: 10, words: ['между своими счетами'], kind: 'Внутренний' });
    const person = C.classify(doc({ dir: 'Поступление', cpName: 'Иванова Е.А.', cpInn: '771234567890', purpose: 'Оплата заказа через СБП' }), ctx([p, v]));
    assert.strictEqual(person.status, 'Разнесено автоматом'); assert.strictEqual(person.cp, '');
    assert.strictEqual(C.classify(doc({ purpose: 'Перевод между своими счетами' }), ctx([p, v])).status, 'Исключено');
    assert.strictEqual(C.classify(doc({ cpName: 'Мельников К.Р.', cpInn: '502912447803', purpose: 'Возврат' }), ctx([])).status, 'Не найдено');
    assert.ok(C.isPerson('Мельников К.Р.', '502912447803')); assert.ok(!C.isPerson('ИП Орлов А.С.', '502901345290'));
});
test('дубль контрагента: тот же состав имени при другом ИНН выводится в подсказке', () => {
    const r = C.classify(doc({ cpInn: '5018449999', cpName: 'ООО "ЛЕТО"', purpose: 'Оплата' }), ctx([], { cps: cps.concat([{ name: 'ООО «ЛЕТО»', inn: '5018449999', kpp: '' }]) }));
    assert.match(r.hint, /дубль/);
    assert.strictEqual(K.dupCounterparties([{ name: 'ООО «Север-Снаб»', inn: '1' }, { name: 'ООО «Север Снаб»', inn: '1' }]).length, 1);
    assert.strictEqual(K.nearName([{ name: 'АО «Корзина24»', inn: '1' }, { name: 'ООО «КОРЗИНА 24»', inn: '2' }]).length, 1);
});
test('демо-файл на 03.12.2026 разносится: большая часть автоматом, остальное - очередь', () => {
    const rules = [rule({ id: 'север', inn: '5024118830', cp: 'ООО «Север»', fromText: true }), rule({ id: 'нал', prio: 20, words: ['ндфл'], dir: 'Списание', dds: 'Налоги' })];
    const res = S.docs().map((d) => C.classify(d, ctx(rules)).status), cnt = {}; res.forEach((s) => { cnt[s] = (cnt[s] || 0) + 1; });
    assert.strictEqual(res.length, 24); assert.ok(cnt['Разнесено автоматом'] >= 3); assert.ok(cnt['Не найдено'] >= 1);
});
test('маршрут согласования: ступени по сумме, включённые, по порядку', () => {
    const stages = [{ id: '3', name: 'ФД', order: 3, from: 1000000, on: true }, { id: '1', name: 'Юрист', order: 1, from: 0, on: true }, { id: '2', name: 'Руководитель', order: 2, from: 100000, on: false }];
    assert.deepStrictEqual(K.stageRoute(4200000, stages).map((s) => s.name), ['Юрист', 'ФД']);
    assert.deepStrictEqual(K.stageRoute(50000, stages).map((s) => s.name), ['Юрист']);
    assert.deepStrictEqual(K.stageRoute(50000, []), []);
});
test('журнал и очередь ступени: активная в журнале, следующая ступень и итог по маршруту договора', () => {
    const j = (a, b, c) => [{ id: '1', order: 1, decision: a }, { id: '2', order: 2, decision: b }, { id: '3', order: 3, decision: c }];
    assert.strictEqual(K.activeStep(j('Согласовано', 'Ждёт', 'Ждёт')).id, '2'); assert.strictEqual(K.activeStep(j('Отклонено', 'Ждёт', 'Ждёт')), null);
    assert.deepStrictEqual(K.routeList('1, 2,3'), [1, 2, 3]); assert.deepStrictEqual(K.routeList(''), []);
    const c = { route: '1,2,3', cur: 1, status: 'На согласовании' };
    assert.deepStrictEqual(K.afterDecision(c, { order: 1 }, 'Согласовано'), { status: 'На согласовании', cur: 2 });
    assert.deepStrictEqual(K.afterDecision(c, { order: 3 }, 'Согласовано'), { status: 'Согласован', cur: 0 });
    assert.deepStrictEqual(K.afterDecision({ route: '1,3' }, { order: 1 }, 'Согласовано'), { status: 'На согласовании', cur: 3 });
    assert.deepStrictEqual(K.afterDecision(c, { order: 2 }, 'Отклонено'), { status: 'Отклонён', cur: 0 });
});
test('решение: только владелец ступени в работе, даже если ему видна одна своя строка журнала', () => {
    const step = { order: 2, login: 'head', who: 'Руководитель' }, c = { status: 'На согласовании', cur: 2 };
    assert.strictEqual(K.decisionError(step, c, 'head', '', 'Согласовано'), '');
    assert.match(K.decisionError(step, Object.assign({}, c, { cur: 1 }), 'head', '', 'Согласовано'), /другая ступень/);
    assert.match(K.decisionError(step, c, 'jurist', '', 'Согласовано'), /Руководитель/);
    assert.match(K.decisionError(step, c, 'head', ' ', 'Отклонено'), /причиной/);
    assert.match(K.decisionError(step, { status: 'Согласован', cur: 0 }, 'head', '', 'Согласовано'), /не на согласовании/);
});
test('дни на согласовании считаются от даты демо', () => {
    assert.strictEqual(K.daysWaiting({ status: 'На согласовании', sent: D('2026-11-24') }, D('2026-12-03')), 9);
    assert.strictEqual(K.daysWaiting({ status: 'Подписан', sent: D('2026-11-24') }, D('2026-12-03')), 0);
});
test('платежи по договору: ушло до согласования, заблокировано, платежи без договора', () => {
    const row = (o) => Object.assign({ status: 'Разнесено вручную', dir: 'Списание', sum: 100, contract: 'Д-1', date: D('2026-11-27'), dds: 'Закупка' }, o);
    const rows = [row({ sum: 310 }), row({ status: 'Заблокировано', sum: 1840 }), row({ dir: 'Поступление', sum: 50 }), row({ contract: '' })];
    const pending = { num: 'Д-1', status: 'На согласовании', approved: null }, p = K.contractPayments(pending, rows);
    assert.strictEqual(p.count, 2); assert.strictEqual(p.before, 310); assert.strictEqual(p.blocked, 1840); assert.strictEqual(p.blockedCount, 1);
    const signed = { num: 'Д-1', status: 'Согласован', approved: D('2026-11-20') }; assert.strictEqual(K.contractPayments(signed, rows).before, 0);
    assert.strictEqual(K.noContract(rows.filter((r) => r.status !== 'Заблокировано'), ddsBy, { 'Д-1': pending }).length, 2);
});
test('процент автоматизации по месяцам и потерянное время', () => {
    const r = (m, s) => ({ month: m, status: s });
    const ms = K.monthStats([r('2026-10', 'Разнесено автоматом'), r('2026-10', 'Разнесено автоматом'), r('2026-10', 'Разнесено вручную'), r('2026-10', 'Исключено'), r('2026-11', 'Разнесено автоматом'), r('2026-11', 'Проверить'), r('2026-11', 'Не найдено'), r('2026-11', 'Разнесено автоматом')], 6);
    assert.deepStrictEqual(ms.map((m) => [m.month, m.total, m.pct]), [['2026-10', 3, 67], ['2026-11', 4, 50]]); assert.strictEqual(ms[0].hours, 0.1); assert.strictEqual(ms[1].hours, 0.2);
    assert.deepStrictEqual(K.unmatchedReasons([{ status: 'Разнесено вручную', reason: 'А' }, { status: 'Проверить', reason: 'А' }, { status: 'Разнесено вручную', reason: 'Б' }, { status: 'Разнесено автоматом', reason: 'А' }]).map((x) => x.reason + x.n), ['А2', 'Б1']);
});
test('пробный прогон правила считает только строки очереди', () => {
    const rows = [{ status: 'Проверить', cpInn: '5', purpose: 'x', dir: 'Списание' }, { status: 'Разнесено автоматом', cpInn: '5', purpose: 'x', dir: 'Списание' }, { status: 'Не найдено', cpInn: '6', purpose: 'x', dir: 'Списание' }];
    assert.strictEqual(K.dryRun({ inn: '5', words: [], dir: 'любое' }, rows).length, 1);
});
test('выгрузка в 1С: только разнесённое и ещё не выгруженное, файл с заголовком и разделителем табуляции', () => {
    const r = (o) => Object.assign({ status: 'Разнесено автоматом', dir: 'Поступление', date: D('2026-12-02'), num: '7', sum: 1500.5, cpName: 'ООО "А"', inn: '1', cp: 'ООО «А»', contract: 'Д-1', dds: 'Продажи', purpose: 'Оплата\tсчёта', exported: null }, o || {});
    const rows = [r(), r({ status: 'Проверить' }), r({ exported: D('2026-12-01') }), r({ status: 'Разнесено вручную', dir: 'Списание', sum: 10 })];
    assert.strictEqual(rows.filter(K.exportable).length, 2);
    const lines = K.oneCText(rows).split('\r\n'); assert.strictEqual(lines.length, 3);
    assert.deepStrictEqual(lines[0].split('\t'), K.ONEC_HEAD); assert.strictEqual(lines[1].split('\t')[0], 'Поступление на расчётный счёт'); assert.strictEqual(lines[1].split('\t')[3], '1500,50'); assert.ok(!/Оплата\tсчёта/.test(lines[1]));
});
test('сводка для мессенджера и форматы: деньги, даты, склонение', () => {
    assert.strictEqual(C.money(1840000), '1 840 000'); assert.strictEqual(C.money(12340.5), '12 340,50'); assert.strictEqual(C.fmtD(D('2026-12-03')), '03.12.2026'); assert.strictEqual(C.parseD('03.12.2026'), D('2026-12-03'));
    assert.strictEqual(C.plural(2, 'день', 'дня', 'дней'), '2 дня'); assert.strictEqual(C.monthName('2026-11'), 'ноябрь 2026');
    assert.match(K.summaryText({ title: '01-02.12.2026', total: 99, pct: 83, check: 9, notfound: 5, blocked: 3, blockedSum: 2231400, stuck: 1, warn: 5 }), /автоматом 83%[\s\S]*заблокировано 3 на 2 231 400/);
});
