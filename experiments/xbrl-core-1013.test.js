// rules: none (defect #5787)
// Проверки форм отчётности (демо-копия, ideav/backlogram#1013): формулы контрольных соотношений, допуск, динамика, сверка с учётом, причины, переносы статусов.
const test = require('node:test');
const assert = require('node:assert');
const C = require('../download/xbrl/js/xbrl-core.js');

const rule = (o) => Object.assign({ code: 'R', left: 'BAL-100', op: '=', right: 'BAL-170', tol: '', tolPct: '', severity: 'Ошибка', active: true }, o || {});
const P = { tol: 1, pct: 30 };

test('формулы: слагаемые со знаками, @prev и числа; ошибки разбора называются', () => {
    const r = C.evalExpr('BAL-010 + BAL-040 - BAL-050 + 5', { 'BAL-010': 100, 'BAL-040': 50, 'BAL-050': 30 }, null);
    assert.strictEqual(r.value, 125);
    assert.strictEqual(C.evalExpr('BAL-150 - BAL-150@prev', { 'BAL-150': 90 }, { 'BAL-150': 60 }).value, 30);
    assert.ok(C.parseExpr('BAL-010 BAL-020').error, 'нет знака между слагаемыми');
    assert.ok(C.parseExpr('').error);
    assert.deepStrictEqual(C.codesOf('BAL-010 + PL-020@prev - BAL-010'), ['BAL-010', 'PL-020']);
});

test('нет значения - правило пропускается, а не падает; нет прошлого периода называется отдельно', () => {
    const x = C.evalRule(rule({ left: 'BAL-100@prev', right: 'BAL-100' }), { 'BAL-100': 5 }, null, P);
    assert.strictEqual(x.status, 'skip');
    assert.match(x.note, /прошлого периода/);
    assert.strictEqual(C.evalRule(rule(), { 'BAL-100': 5 }, null, P).status, 'skip');
});

test('допуск: равенство в пределах допуска проходит, за ним - нарушение; свой допуск правила сильнее общего', () => {
    const v = { 'BAL-100': 1001, 'BAL-170': 1000 };
    assert.strictEqual(C.evalRule(rule(), v, null, P).status, 'ok');
    assert.strictEqual(C.evalRule(rule(), v, null, { tol: 0 }).status, 'fail');
    assert.strictEqual(C.evalRule(rule({ tol: 5 }), { 'BAL-100': 1004, 'BAL-170': 1000 }, null, { tol: 0 }).status, 'ok');
    assert.strictEqual(C.evalRule(rule({ tol: 0 }), v, null, P).status, 'fail');
    const f = C.evalRule(rule(), { 'BAL-100': 200532, 'BAL-170': 199032 }, null, P);
    assert.strictEqual(f.diff, 1500);
    assert.match(f.text, /BAL-100 \(200.532\)/);
});

test('неравенства и динамика к прошлому периоду', () => {
    assert.strictEqual(C.evalRule(rule({ left: 'BAL-010', op: '>=', right: '0' }), { 'BAL-010': -5 }, null, P).status, 'fail');
    assert.strictEqual(C.evalRule(rule({ left: 'BAL-010', op: '>=', right: '0' }), { 'BAL-010': 0 }, null, P).status, 'ok');
    const dyn = rule({ left: 'PL-010', op: 'динамика', right: 'PL-010@prev', tolPct: 30 });
    const up = C.evalRule(dyn, { 'PL-010': 11560 }, { 'PL-010': 8200 }, P);
    assert.strictEqual(up.status, 'fail');
    assert.strictEqual(up.pct, 41);
    assert.strictEqual(C.evalRule(dyn, { 'PL-010': 9000 }, { 'PL-010': 8200 }, P).status, 'ok');
    assert.strictEqual(C.evalRule(dyn, { 'PL-010': 5000 }, { 'PL-010': 8200 }, P).status, 'fail', 'спад тоже динамика');
});

test('проверка правила до сохранения: неизвестный код, динамика без @prev, пустой допуск процентов', () => {
    const known = ['BAL-100', 'BAL-170', 'PL-010'];
    assert.deepStrictEqual(C.validateRule(rule(), known), []);
    assert.ok(C.validateRule(rule({ right: 'BAL-999' }), known).some((e) => /BAL-999/.test(e)));
    assert.ok(C.validateRule(rule({ left: 'PL-010', op: 'динамика', right: 'PL-010', tolPct: 30 }), known).some((e) => /прошлого периода/.test(e)));
    assert.ok(C.validateRule(rule({ left: 'PL-010', op: 'динамика', right: 'PL-010@prev' }), known).some((e) => /процентах/.test(e)));
    assert.ok(C.validateRule(rule({ op: '!=' }), known).length);
    assert.ok(C.validateRule(rule({ tol: -1 }), known).some((e) => /отрицательным/.test(e)));
});

test('прогон: выключенные правила не считаются, итоги по серьёзности', () => {
    const rules = [rule({ code: 'A' }), rule({ code: 'B', left: 'XX-01', right: 'XX-02', severity: 'Предупреждение' }), rule({ code: 'C', active: false })];
    const run = C.runChecks(rules, { 'BAL-100': 10, 'BAL-170': 10, 'XX-01': 1, 'XX-02': 9 }, null, P);
    assert.deepStrictEqual(run.summary, { errors: 0, warnings: 1, ok: 1, skipped: 0 });
    assert.strictEqual(run.fails[0].rule.code, 'B');
});

test('расчётные показатели считаются в порядке зависимостей', () => {
    const inds = [{ code: 'BAL-170', formula: 'BAL-130 + BAL-160' }, { code: 'BAL-130', formula: 'BAL-110 + BAL-120' }, { code: 'BAL-160', formula: 'BAL-140 + BAL-150' }];
    const out = C.derive(inds, { 'BAL-110': 10, 'BAL-120': 5, 'BAL-140': 3, 'BAL-150': 2 });
    assert.strictEqual(out['BAL-130'], 15);
    assert.strictEqual(out['BAL-170'], 20);
});

test('учёт: сальдо счетов со знаком в тысячах, принятые добавки входят, ожидающие - нет', () => {
    const maps = [{ code: 'BAL-060', acc: '01', sign: 1 }, { code: 'BAL-060', acc: '02', sign: -1 }, { code: 'BAL-050', acc: '60.02', sign: 1 }];
    const osv = [{ acc: '01', saldo: 10500400 }, { acc: '02', saldo: 4000000 }, { acc: '60.02', saldo: 1000000 }, { acc: '76.09.2', saldo: 310000 }];
    const corrs = [{ code: 'BAL-050', amount: 420, state: 'Принята' }, { code: 'BAL-050', amount: 1500, state: 'На согласовании' }, { code: 'BAL-050', amount: 99, state: 'Отклонена' }];
    const a = C.accounting(maps, osv, corrs);
    assert.strictEqual(a['BAL-060'].total, 6500);
    assert.strictEqual(a['BAL-050'].total, 1420);
    assert.strictEqual(a['BAL-050'].pending, 1500);
    assert.deepStrictEqual(C.unmapped(osv, maps).map((o) => o.acc), ['76.09.2']);
});

test('сверка: разрыв сверх допуска, расчётные и ручные показатели не сверяются; причина идёт через формулы', () => {
    const inds = [{ code: 'BAL-020', formula: '' }, { code: 'BAL-040', formula: 'BAL-020 - BAL-030' }, { code: 'LN-090', formula: '' }, { code: 'BAL-030', formula: '' }];
    const acct = { 'BAL-020': { code: 'BAL-020', accounts: [{ acc: '58' }], total: 183900, pending: 0 }, 'BAL-030': { code: 'BAL-030', accounts: [{ acc: '63' }], total: 100, pending: 0 } };
    const rec = C.reconcile(inds, { 'BAL-020': 179080, 'BAL-030': 100, 'BAL-040': 178980, 'LN-090': 5 }, acct, 1);
    const by = {}; rec.forEach((r) => { by[r.code] = r; });
    assert.strictEqual(by['BAL-020'].status, 'gap');
    assert.strictEqual(by['BAL-020'].gap, -4820);
    assert.strictEqual(by['BAL-030'].status, 'ok');
    assert.strictEqual(by['BAL-040'].status, 'calc');
    assert.strictEqual(by['LN-090'].status, 'manual');
    const indBy = {}; inds.forEach((i) => { indBy[i.code] = i; });
    const why = C.explain({ rule: rule({ left: 'BAL-040', right: '0' }) }, indBy, rec);
    assert.deepStrictEqual(why.map((w) => w.code), ['BAL-020']);
    assert.match(C.explainText(why), /BAL-020: в форме 179.080, по учёту 183.900/);
});

test('перепроверка: статус и обоснование переносятся, если нарушение то же; изменились числа - снова Новое', () => {
    const f = (l, r) => ({ rule: { code: 'R-T-02' }, left: l, right: r });
    const prev = [{ ruleCode: 'R-T-02', left: 11560, right: 8200, state: 'Принято с обоснованием', comment: 'сезонная акция' }];
    assert.deepStrictEqual(C.carryStatus(prev, [f(11560, 8200)]).map((c) => [c.state, c.comment]), [['Принято с обоснованием', 'сезонная акция']]);
    assert.strictEqual(C.carryStatus(prev, [f(12000, 8200)])[0].state, 'Новое');
    assert.strictEqual(C.carryStatus([{ ruleCode: 'R-T-02', left: 1, right: 2, state: 'В работе', comment: '' }], [f(1, 2)])[0].state, 'В работе');
});

test('принять без правки можно только предупреждение и только с обоснованием', () => {
    assert.ok(C.acceptError('Ошибка', 'очень длинное обоснование'));
    assert.ok(C.acceptError('Предупреждение', 'коротко'));
    assert.strictEqual(C.acceptError('Предупреждение', 'сезонная акция по выдачам'), null);
});

test('готовность к подписи: открытые ошибки и разрывы блокируют по настройкам, разобранные и предупреждения - нет', () => {
    const v = (state, sev) => ({ state, sev });
    const rec = [{ status: 'gap' }, { status: 'ok' }];
    let r = C.readiness([v('Новое', 'Ошибка'), v('В работе', 'Ошибка'), v('Новое', 'Предупреждение')], rec, { blockGaps: true });
    assert.strictEqual(r.ready, false);
    assert.strictEqual(r.errors, 2);
    assert.strictEqual(r.blockers.length, 2);
    r = C.readiness([v('Исправлено', 'Ошибка'), v('Принято с обоснованием', 'Предупреждение'), v('Новое', 'Предупреждение')], rec, { blockGaps: false, blockWarns: false });
    assert.strictEqual(r.ready, true);
    r = C.readiness([v('Новое', 'Предупреждение')], [], { blockWarns: true });
    assert.strictEqual(r.ready, false);
});

test('даты: три формата дают один день; числа с пробелами и минусом', () => {
    assert.strictEqual(C.parseD('07.12.2026'), C.fromIso('2026-12-07'));
    assert.strictEqual(C.parseD('20261207'), C.fromIso('2026-12-07'));
    assert.strictEqual(C.wd(C.fromIso('2026-12-03')), 'чт');
    assert.strictEqual(C.fmtN(-4820), '−4 820');
    assert.strictEqual(C.fmtSigned(1500), '+1 500');
});
