// rules: none (defect #5789)
// Бюро пропусков (демо-копия, ideav/backlogram#1006): маршрут согласования, проверка заявки, решение, этап заявки, корзины пульта, кто на территории, отчёт.
const test = require('node:test');
const assert = require('node:assert');
const C = require('../download/visitors/js/visitors-core.js');

const NOW = C.parseDT('2026-12-03 11:40');
const params = { lead: 2, urgent: 1, escalate: 3, autopost: 0, overstay: 10 };
const steps = [
    { id: 's1', name: '1. Руководитель принимающего', order: 1, role: 'Руководитель принимающего', forWhom: 'Все', enabled: 'да', login: '' },
    { id: 's2', name: '2. Служба безопасности', order: 2, role: 'Служба безопасности', forWhom: 'Бригады и подрядчики', enabled: 'да', login: 'rezhim' },
    { id: 's3', name: '3. Режимный отдел', order: 3, role: 'Режимный отдел', forWhom: 'С автомобилем или грузом', enabled: 'нет', login: 'rezhim' }
];
const ctx = { headName: 'Белова И.С.', headLogin: 'i.belova', nameByLogin: { rezhim: 'Громов В.П.' } };

test('время: эпоха сервера (+3), ДД.ММ.ГГГГ ЧЧ:ММ и ISO дают один момент', () => {
    assert.strictEqual(C.parseDT('1796275200'), C.parseDT('2026-12-03 08:20'));
    assert.strictEqual(C.parseDT('03.12.2026 11:40'), NOW);
    assert.strictEqual(C.fmtDT(NOW), '03.12 11:40');
    assert.strictEqual(C.isoDT(NOW), '2026-12-03 11:40:00');
    assert.strictEqual(C.wd(Math.floor(NOW / 1440)), 'чт');
    assert.strictEqual(C.span(190), '3 ч 10 мин');
});

test('номер автомобиля: латиница, пробелы и регистр приводятся к одному виду', () => {
    assert.strictEqual(C.normPlate('k902tm52'), 'К 902 ТМ 52');
    assert.strictEqual(C.normPlate('К 902 ТМ 52'), 'К 902 ТМ 52');
    assert.strictEqual(C.normPlate('К902ТМ152'), 'К 902 ТМ 152');
});

test('маршрут: подрядчик проходит СБ, гость - только руководителя; выключенная ступень не в маршруте', () => {
    const brig = C.planApprovals({ kind: 'Бригада', orgKind: 'Подрядчик' }, steps, ctx);
    assert.deepStrictEqual(brig.map(a => a.login), ['i.belova', 'rezhim']);
    const guest = C.planApprovals({ kind: 'Гость', orgKind: 'Гость' }, steps, ctx);
    assert.deepStrictEqual(guest.map(a => a.approver), ['Белова И.С.']);
    const cargo = C.planApprovals({ kind: 'Груз', orgKind: 'Поставщик', plate: 'К 233 ХМ 52' }, steps, ctx);
    assert.strictEqual(cargo.length, 1);
    const on = steps.map(s => Object.assign({}, s, { enabled: 'да' }));
    assert.strictEqual(C.planApprovals({ kind: 'Груз', orgKind: 'Поставщик', plate: 'К 233 ХМ 52' }, on, ctx).length, 2);
});

test('маршрут хранится в заявке и читается обратно', () => {
    const plan = C.planApprovals({ kind: 'Бригада', orgKind: 'Подрядчик' }, steps, ctx);
    assert.deepStrictEqual(C.parseRoute(C.routeText(plan)).map(r => [r.order, r.login]), [[1, 'i.belova'], [2, 'rezhim']]);
});

const form = (o) => Object.assign({ host: 'Соколов', org: 'Теплоком-Сервис', kind: 'Бригада', guests: [{ name: 'Щукин В.О.', doc: 'Паспорт 22', consent: true }], purpose: 'Ремонт', visitDay: Math.floor(NOW / 1440) + 1, visitTime: '10:00', type: 'Разовый' }, o || {});

test('проверка заявки: полнота, срок подачи, срочный въезд, согласие, чёрный список', () => {
    assert.deepStrictEqual(C.checkRequest(form(), params, NOW, []).errors, []);
    assert.ok(C.checkRequest(form({ org: '' }), params, NOW, []).errors.some(e => /организацию/.test(e)));
    assert.ok(C.checkRequest(form({ guests: [] }), params, NOW, []).errors.some(e => /посетителя/.test(e)));
    assert.ok(C.checkRequest(form({ kind: 'Авто', guests: [] }), params, NOW, []).errors.some(e => /номер автомобиля/.test(e)));
    assert.ok(C.checkRequest(form({ guests: [{ name: 'А', consent: false }] }), params, NOW, []).errors.some(e => /согласия/.test(e)));
    const today = Math.floor(NOW / 1440);
    const late = form({ visitDay: today, visitTime: '12:30' });
    assert.deepStrictEqual(C.checkRequest(late, params, NOW, []).errors, []);
    assert.ok(C.checkRequest(late, params, NOW, []).warns.some(e => /Срочный/.test(e)));
    assert.ok(C.checkRequest(late, Object.assign({}, params, { urgent: 0 }), NOW, []).errors.some(e => /не позднее чем за 2 ч/.test(e)));
    assert.ok(C.checkRequest(form({ visitDay: today - 1 }), params, NOW, []).errors.some(e => /прошлом/.test(e)));
    const black = [{ kind: 'Человек', key: 'Рогов Станислав Викторович', reason: 'нарушение' }, { kind: 'Автомобиль', key: 'К 902 ТМ 52', reason: 'повторно' }];
    const hit = C.checkRequest(form({ guests: [{ name: 'рогов  станислав викторович', consent: true }] }), params, NOW, black);
    assert.strictEqual(hit.hits.length, 1); assert.ok(hit.errors.some(e => /чёрным списком/.test(e)));
    assert.strictEqual(C.checkRequest(form({ kind: 'Авто', guests: [], plate: 'k902tm52' }), params, NOW, black).hits.length, 1);
});

const appr = (o) => Object.assign({ id: 'a', order: 1, login: 'i.belova', approver: 'Белова', step: '1. Руководитель принимающего', decision: 'Ожидает' }, o);
const req = (o) => Object.assign({ id: 'r1', state: 'Ожидает согласования', type: 'Разовый', route: 'order~x' }, o);

test('решение: следующая ступень по маршруту заявки, даже если строка другого согласующего не видна', () => {
    const q = req({ route: '1~1. Руководитель принимающего~Белова~i.belova|2~2. Служба безопасности~Громов~rezhim' });
    const res = C.decide(q, [appr()], 'i.belova', 'Согласовано', '', params, NOW, false);
    assert.strictEqual(res.request.fields['Ждёт согласующего'], 'Громов');
    assert.strictEqual(res.request.fields['Ступень сейчас'], '2. Служба безопасности');
    assert.strictEqual(res.final, false); assert.strictEqual(res.request.fields['Состояние заявки'], undefined);
});

test('решение: последняя ступень - «Согласована»; передача на КПП зависит от настройки', () => {
    const q = req({ route: '1~1. Руководитель принимающего~Белова~i.belova' });
    const manual = C.decide(q, [appr()], 'i.belova', 'Согласовано', '', params, NOW, false);
    assert.strictEqual(manual.request.fields['Состояние заявки'], 'Согласована');
    assert.strictEqual(manual.request.fields['На посту'], undefined); assert.strictEqual(manual.delivered, false);
    const auto = C.decide(q, [appr()], 'i.belova', 'Согласовано', '', Object.assign({}, params, { autopost: 1 }), NOW, false);
    assert.strictEqual(auto.request.fields['На посту'], 'да'); assert.strictEqual(auto.request.fields['Состояние заявки'], 'Допущена на КПП'); assert.strictEqual(auto.delivered, true);
});

test('решение: чужая ступень, отказ без причины и повторное решение отклоняются; отказ закрывает заявку', () => {
    assert.ok(C.decide(req(), [appr()], 'rezhim', 'Согласовано', '', params, NOW, false).error);
    assert.ok(C.decide(req(), [appr()], 'i.belova', 'Отказано', '  ', params, NOW, false).error);
    assert.ok(C.decide(req({ state: 'Согласована' }), [appr()], 'i.belova', 'Согласовано', '', params, NOW, false).error);
    const no = C.decide(req(), [appr()], 'i.belova', 'Отказано', 'Нет договора', params, NOW, false);
    assert.strictEqual(no.request.fields['Состояние заявки'], 'Отклонена'); assert.strictEqual(no.request.fields['Причина отказа'], 'Нет договора');
    assert.ok(!C.decide(req(), [appr()], 'rezhim', 'Согласовано', '', params, NOW, true).error);
});

const T = (s) => C.parseDT(s);
const mk = (o) => Object.assign({ state: 'Допущена на КПП', onPost: true, type: 'Разовый', visitDay: Math.floor(NOW / 1440), time: '10:00', guests: [], stepSince: null, approvedAt: null }, o);

test('этап заявки: вошёл без выхода - на территории; все прошли - завершена; вчерашняя без явки - просрочена', () => {
    assert.strictEqual(C.stageOf(mk(), [{ in: T('2026-12-03 09:00'), out: null }], NOW), 'На территории');
    const g = [{ in: T('2026-12-03 09:00'), out: T('2026-12-03 10:00') }];
    assert.strictEqual(C.stageOf(mk(), g, NOW), 'Завершена');
    assert.strictEqual(C.stageOf(mk({ visitDay: Math.floor(NOW / 1440) - 1 }), [{ in: null, out: null }], NOW), 'Просрочена');
    assert.strictEqual(C.stageOf(mk({ state: 'Согласована', onPost: false }), [{ in: null, out: null }], NOW), 'Согласована');
});

test('пульт: согласована, но не на посту - отдельная корзина; застрявшие по порогу эскалации', () => {
    const reqs = [
        mk({ id: 'a', state: 'Согласована', onPost: false, approvedAt: T('2026-12-03 08:05'), time: '09:00' }),
        mk({ id: 'b', state: 'Согласована', onPost: false, approvedAt: T('2026-12-03 10:40'), time: '12:00' }),
        mk({ id: 'c', state: 'Согласована', onPost: false, visitDay: Math.floor(NOW / 1440) + 1, approvedAt: T('2026-12-03 09:00') }),
        mk({ id: 'd', state: 'Ожидает согласования', onPost: false, stepSince: T('2026-12-03 08:30') }),
        mk({ id: 'e', state: 'Ожидает согласования', onPost: false, stepSince: T('2026-12-03 10:50') }),
        mk({ id: 'f', guests: [{ in: null, out: null }] })
    ];
    const B = C.deskBuckets(reqs, params, NOW);
    assert.deepStrictEqual(B.notDelivered.map(r => r.id), ['a', 'b']);
    assert.strictEqual(B.notDelivered[0].lagMin, 215);
    assert.deepStrictEqual(B.stuck.map(r => r.id), ['d']); assert.deepStrictEqual(B.pending.map(r => r.id), ['e']);
    assert.deepStrictEqual(B.expected.map(r => r.id), ['f']);
});

test('кто на территории: входы без выходов, долгое пребывание помечается', () => {
    const gs = [{ name: 'А', in: T('2026-12-02 13:20'), out: null }, { name: 'Б', in: T('2026-12-03 09:40'), out: T('2026-12-03 10:55') }, { name: 'В', in: T('2026-12-03 10:05'), out: null }, { name: 'Г', in: null, out: null }];
    const s = C.onSite(gs, params, NOW);
    assert.deepStrictEqual(s.map(g => g.name), ['А', 'В']);
    assert.deepStrictEqual(s.map(g => g.overstay), [true, false]);
});

test('отчёт «заявка - допуск»: среднее до согласования и до поста, пролежавшие в бюро', () => {
    const r = C.leadReport([
        { kind: 'Бригада', state: 'Допущена на КПП', submitted: T('2026-12-01 09:00'), approvedAt: T('2026-12-01 13:00'), postedAt: T('2026-12-01 14:00') },
        { kind: 'Бригада', state: 'Допущена на КПП', submitted: T('2026-12-01 09:00'), approvedAt: T('2026-12-01 11:00'), postedAt: T('2026-12-01 12:00') },
        { kind: 'Бригада', state: 'Отклонена', submitted: T('2026-12-01 09:00'), approvedAt: null, postedAt: null }]);
    assert.deepStrictEqual([r[0].n, r[0].rejected, r[0].toApprove, r[0].toPost, r[0].lag], [2, 1, 180, 240, 60]);
});

test('CSV: точка с запятой и кавычки экранируются', () => {
    assert.strictEqual(C.csv([{ a: 'a;b', b: 'c"d' }], [{ key: 'a', title: 'А' }, { key: 'b', title: 'Б' }]), '﻿А;Б\r\n"a;b";"c""d"');
});
