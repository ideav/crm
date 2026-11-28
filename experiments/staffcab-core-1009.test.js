// rules: none (defect #5790)
// Личный кабинет сотрудника (демо-копия, ideav/backlogram#1009): рабочие дни и срок заявления, состояние срока, маршрут согласования, правила автоотказа, строки для учёта, отчёт по видам и срокам.
const test = require('node:test');
const assert = require('node:assert');
const C = require('../download/staffcab/js/staffcab-core.js');

const D = (s) => C.fromIso(s);
const TODAY = D('2026-12-03');
const ST = C.ST;
const req = (o) => Object.assign({ no: 'З-1', kind: 'Справка с места работы', emp: 'Иванов', status: ST.WORK, submitted: D('2026-12-01'), due: D('2026-12-04'), answered: null, exec: 'Кадровик', execLogin: 'k' }, o || {});

test('рабочие дни: выходные и праздник 04.11 не считаются, срок справки - три рабочих дня', () => {
    assert.strictEqual(C.isoOf(C.dueDate(D('2026-11-26'), 3)), '2026-12-01');
    assert.strictEqual(C.isoOf(C.dueDate(D('2026-11-02'), 3)), '2026-11-06');
    assert.strictEqual(C.isoOf(C.dueDate(D('2026-12-04'), 3)), '2026-12-09');
    assert.strictEqual(C.workBetween(D('2026-11-30'), D('2026-12-03')), 3);
    assert.strictEqual(C.workBetween(D('2026-12-03'), D('2026-11-30')), -3);
});

test('даты: ДД.ММ.ГГГГ, ГГГГ-ММ-ДД и epoch-секунды дают один день', () => {
    assert.strictEqual(C.parseD('03.12.2026'), TODAY);
    assert.strictEqual(C.parseD('2026-12-03'), TODAY);
    assert.strictEqual(C.parseD(String(Date.UTC(2026, 11, 3, 8) / 1000)), TODAY);
    assert.strictEqual(C.parseD(''), null);
    assert.strictEqual(C.fmtD(TODAY), '03.12.2026');
});

test('срок заявления: просрочено, срок на носу, в графике, закрыто в срок и с опозданием', () => {
    const over = C.reqState(req({ due: D('2026-11-27') }), TODAY, 1);
    assert.strictEqual(over.key, 'overdue');
    assert.strictEqual(over.over, 4);
    assert.strictEqual(C.reqState(req({ due: D('2026-12-04') }), TODAY, 1).key, 'soon');
    assert.strictEqual(C.reqState(req({ due: D('2026-12-09') }), TODAY, 1).key, 'ok');
    const okClosed = C.reqState(req({ status: ST.DONE, answered: D('2026-12-02') }), TODAY, 1);
    assert.deepStrictEqual([okClosed.key, okClosed.late], ['closed', false]);
    assert.strictEqual(C.reqState(req({ status: ST.DONE, answered: D('2026-12-07'), due: D('2026-12-04') }), TODAY, 1).late, true);
});

test('маршрут: по виду заявка идёт к руководителю, директору или сразу исполнителю', () => {
    assert.strictEqual(C.firstStatus({ mgr: false, dir: false }), ST.WORK);
    assert.strictEqual(C.firstStatus({ mgr: true, dir: false }), ST.MGR);
    assert.strictEqual(C.firstStatus({ mgr: false, dir: true }), ST.DIR);
    assert.strictEqual(C.afterApprove(ST.MGR, { mgr: true, dir: true }), ST.DIR);
    assert.strictEqual(C.afterApprove(ST.MGR, { mgr: true, dir: false }), ST.WORK);
    assert.strictEqual(C.afterApprove(ST.DIR, { mgr: true, dir: true }), ST.WORK);
    assert.strictEqual(C.routeText({ mgr: true, dir: true }), 'руководитель - директор - исполнитель');
});

test('кто на ходу: по статусу; у вида без ответственного исполнителя нет', () => {
    assert.strictEqual(C.holder(req({ status: ST.MGR }), { manager: 'Белова И.С.', managerLogin: 'b' }).name, 'Белова И.С.');
    assert.strictEqual(C.holder(req({ status: ST.DIR }), null).name, 'HR-директор');
    assert.strictEqual(C.holder(req({ status: ST.WORK, exec: '', execLogin: '' }), null).name, 'Исполнитель не назначен');
    assert.strictEqual(C.holder(req({ status: ST.DONE }), null).name, '');
});

const vac = (start, days) => [{ name: 'Дата начала', value: start }, { name: 'Количество дней', value: days }];
const R = (type, limit, on) => ({ name: 'r', type, limit, on: on !== false, text: 'отказ: ' + type });

test('автоотказ: подача менее чем за N дней до начала отпуска', () => {
    const rules = [R(C.RULE.NOTICE, 14)];
    assert.strictEqual(C.checkRules(rules, { today: TODAY, vals: vac('10.12.2026', '14'), balance: 20 }).length, 1);
    assert.strictEqual(C.checkRules(rules, { today: TODAY, vals: vac('17.12.2026', '14'), balance: 20 }).length, 0);
    assert.strictEqual(C.checkRules([R(C.RULE.NOTICE, 7)], { today: TODAY, vals: vac('10.12.2026', '14'), balance: 20 }).length, 0, 'порог меняет компания');
});

test('автоотказ: больше дней, чем остаток; выключенное правило молчит', () => {
    assert.strictEqual(C.checkRules([R(C.RULE.BALANCE, 0)], { today: TODAY, vals: vac('01.02.2027', '28'), balance: 18 }).length, 1);
    assert.strictEqual(C.checkRules([R(C.RULE.BALANCE, 0)], { today: TODAY, vals: vac('01.02.2027', '14'), balance: 18 }).length, 0);
    assert.strictEqual(C.checkRules([R(C.RULE.BALANCE, 0, false)], { today: TODAY, vals: vac('01.02.2027', '28'), balance: 18 }).length, 0);
});

test('автоотказ: не более N заявлений за 90 дней, отклонённые не считаются', () => {
    const rules = [R(C.RULE.LIMIT, 2)];
    const hist = [{ submitted: D('2026-11-20'), status: ST.DONE }, { submitted: D('2026-10-20'), status: ST.DONE }, { submitted: D('2026-11-25'), status: ST.REJ }];
    assert.strictEqual(C.checkRules(rules, { today: TODAY, vals: [], history: hist }).length, 1);
    assert.strictEqual(C.checkRules(rules, { today: TODAY, vals: [], history: hist.slice(0, 1) }).length, 0);
    assert.strictEqual(C.checkRules(rules, { today: TODAY, vals: [], history: [{ submitted: D('2026-08-01'), status: ST.DONE }, { submitted: D('2026-08-02'), status: ST.DONE }] }).length, 0, 'старше 90 дней не считается');
});

test('форма: обязательные поля, формат даты и числа', () => {
    const fields = [{ name: 'Дата начала', type: 'дата', required: true }, { name: 'Количество дней', type: 'число', required: true }, { name: 'Комментарий', type: 'текст', required: false }];
    assert.strictEqual(C.formErrors(fields, []).length, 2);
    assert.strictEqual(C.formErrors(fields, vac('вчера', '14')).length, 1);
    assert.strictEqual(C.formErrors(fields, vac('10.12.2026', 'много')).length, 1);
    assert.deepStrictEqual(C.formErrors(fields, vac('10.12.2026', '14')), []);
});

test('в учёт уходят строки «показатель - значение», по порядку полей, а не файл', () => {
    const lines = C.exportLines({ no: 'З-5', kind: 'Ежегодный отпуск', emp: 'Соколова А.П.', submitted: D('2026-12-01') }, { tab: 'ТН-10231' },
        [{ name: 'Количество дней', value: '14', order: 2 }, { name: 'Дата начала', value: '14.12.2026', order: 1 }]);
    assert.deepStrictEqual(lines.map((l) => l.indicator), ['Номер заявления', 'Вид заявления', 'Табельный номер', 'Сотрудник', 'Дата подачи', 'Дата начала', 'Количество дней']);
    assert.strictEqual(lines[2].value, 'ТН-10231');
    assert.strictEqual(lines[5].value, '14.12.2026');
});

test('отчёт по видам: обращения, просрочено, закрыто в срок, среднее; загрузка исполнителей', () => {
    const reqs = [
        req({ no: '1', due: D('2026-11-27') }),
        req({ no: '2', exec: '', execLogin: '', due: D('2026-11-30') }),
        req({ no: '3', status: ST.DONE, submitted: D('2026-11-02'), due: D('2026-11-06'), answered: D('2026-11-05') }),
        req({ no: '4', status: ST.DONE, submitted: D('2026-11-02'), due: D('2026-11-06'), answered: D('2026-11-09') }),
        req({ no: '5', kind: 'Ежегодный отпуск', status: ST.MGR, due: D('2026-12-08') })
    ];
    const rep = C.kindReport(reqs, TODAY, 1);
    const sp = rep.filter((k) => k.kind === 'Справка с места работы')[0];
    assert.deepStrictEqual([sp.total, sp.open, sp.overdue, sp.closed, sp.onTimePct], [4, 2, 2, 2, 50]);
    assert.strictEqual(sp.avg, 3);
    const ex = C.execReport(reqs, TODAY, 1);
    assert.strictEqual(ex[0].overdue, 1);
    assert.strictEqual(ex.length, 2, 'заявка на согласовании у исполнителя не числится');
    const ap = C.approvalReport(reqs, TODAY, 1);
    assert.deepStrictEqual([ap[0].waiting, ap[0].stale], [1, 1]);
});

test('корзины очереди: просрочено, в работе, согласование, в учёте, закрыто', () => {
    const b = (o) => C.queueBucket(req(o), TODAY, 1);
    assert.strictEqual(b({ due: D('2026-11-27') }), 'overdue');
    assert.strictEqual(b({ due: D('2026-12-09') }), 'work');
    assert.strictEqual(b({ status: ST.MGR }), 'approve');
    assert.strictEqual(b({ status: ST.EXP }), 'exported');
    assert.strictEqual(b({ status: ST.REJ, answered: TODAY }), 'closed');
});
