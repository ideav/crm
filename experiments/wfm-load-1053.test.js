// WFM (демо, backlogram#1053): загрузка данных экранов — число запросов и фильтры на сервере.
// rules: none (defect #1053)
// Экраны грузились 8–15 с: «Запись табеля» шла отдельным запросом на каждый табель,
// «Смена» — вся таблица, хотя экрану нужен месяц. Тест гоняет настоящие wfm-app.js и
// wfm-model.js на подставном fetch и считает, какие запросы ушли на сервер.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const JS = path.join(__dirname, '..', 'download', 'wfm', 'js');
const META = [
    { id: '481', val: 'Подразделение', granted: 'WRITE' }, { id: '483', val: 'Сотрудник', granted: 'WRITE' },
    { id: '486', val: 'График', granted: 'WRITE' }, { id: '487', val: 'Смена', granted: 'WRITE' },
    { id: '479', val: 'Шаблон смены', granted: 'WRITE' }, { id: '478', val: 'Правило', granted: 'WRITE' },
    { id: '409', val: 'Статус', granted: 'WRITE' }, { id: '488', val: 'Табель', granted: 'WRITE' },
    { id: '472', val: 'Вид времени', granted: 'WRITE' }, { id: '489', val: 'Запись табеля', granted: 'WRITE' }
];
const TABELS = Array.from({ length: 10 }, (_, i) => ({ id: 1780 + i, up: 1, 'Табель': 'Т-' + i, 'Период': '01.11.2026' }));
const RECS = TABELS.flatMap(t => [1, 2].map(d => ({ id: t.id * 10 + d, up: t.id, 'Запись табеля': '0' + d + '.11.2026',
    'Сотрудник': { id: 5, val: 'ТН-1' }, 'Вид времени': { id: 7, val: 'Явка' }, 'Часы план': '8.00', 'Часы факт': '8.00' })));

function load(store) {
    const calls = [];
    const answer = url => {
        if (url.indexOf('metadata') >= 0) return META;
        const id = (url.match(/object\/(\d+)\//) || [])[1];
        if (id === '488') return TABELS;
        if (id === '489') {
            const up = (url.match(/F_U=(\d+)/) || [])[1];
            return up === '0' ? RECS : RECS.filter(r => String(r.up) === up);
        }
        return [];
    };
    const ss = store || {};
    const win = {
        location: { pathname: '/wfm/schedule' },
        document: { getElementById: () => null },
        sessionStorage: { getItem: k => (k in ss ? ss[k] : null), setItem: (k, v) => { ss[k] = String(v); }, removeItem: k => { delete ss[k]; } },
        fetch: url => { calls.push(url); return Promise.resolve({ ok: true, json: () => Promise.resolve(answer(url)) }); },
        Promise, Date, JSON, Math, String, Object, Array, Number
    };
    win.window = win; win.self = win;
    const ctx = vm.createContext(win);
    for (const f of ['wfm-core.js', 'wfm-app.js', 'wfm-model.js']) vm.runInContext(fs.readFileSync(path.join(JS, f), 'utf8'), ctx, { filename: f });
    return { W: win.Wfm, calls, store: ss };
}

test('записи всех табелей — одним запросом F_U=0, а не запросом на каждый табель', async () => {
    const { W, calls } = load();
    await W.meta();
    const f = await W.loadFacts();
    const recCalls = calls.filter(u => u.indexOf('object/489/') >= 0);
    assert.strictEqual(recCalls.length, 1, 'запросы записей: ' + recCalls.join(' | '));
    assert.match(recCalls[0], /F_U=0/);
    assert.strictEqual(f.recs.length, RECS.length);
    assert.strictEqual(f.recs[0].tabel, 'Т-0', 'запись привязана к своему табелю по up');
});

test('записи табеля за период — фильтр по дате уходит на сервер', async () => {
    const { W, calls } = load();
    await W.meta();
    await W.loadFacts({ from: '2026-11-01', to: '2026-11-30' });
    const u = calls.filter(x => x.indexOf('object/489/') >= 0)[0];
    assert.match(u, /FR_489=20261101/);
    assert.match(u, /TO_489=20261130/);
});

test('смены за период — фильтр по дате уходит на сервер, остальная модель как раньше', async () => {
    const { W, calls } = load();
    await W.meta();
    const m = await W.loadSchedule({ from: '2026-10-25', to: '2026-12-07' });
    const u = calls.filter(x => x.indexOf('object/487/') >= 0);
    assert.strictEqual(u.length, 1);
    assert.match(u[0], /FR_487=20261025/);
    assert.match(u[0], /TO_487=20261207/);
    assert.ok(m.rules && m.emps, 'модель собрана');
    assert.strictEqual(calls.filter(x => x.indexOf('object/481/') >= 0)[0].indexOf('FR_'), -1, 'справочники без фильтра');
});

test('диапазон месяца с запасом для проверок на стыке месяцев', () => {
    const { W } = load();
    assert.strictEqual(JSON.stringify(W.monthWindow('2026-11')), JSON.stringify({ from: '2026-10-25', to: '2026-12-07' }));
});

test('метаданные берутся из sessionStorage при повторном открытии экрана', async () => {
    const first = load();
    await first.W.meta();
    assert.strictEqual(first.calls.filter(u => u.indexOf('metadata') >= 0).length, 1);
    const second = load(first.store);
    await second.W.meta();
    assert.strictEqual(second.calls.filter(u => u.indexOf('metadata') >= 0).length, 0);
    assert.strictEqual(second.W.tid('Смена'), '487');
});
