// Обвязка регрессионного прогона SET (issue #5902, experiments/set-regress-5902/run.js):
// нормализация ответа и журнала записи и классы итога — без контейнеров.
const assert = require('assert');
const path = require('path');
const R = require(path.join(__dirname, 'set-regress-5902', 'run.js'));

const cases = [];
function check(name, fn) { cases.push(name); fn(); }
const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
const st = { admin: 500, cols: ['id', 'up', 'ord', 't', 'val'] };

check('текущее время — метка, даты данных не трогаются', () => {
    assert.strictEqual(R.stamp('a 2026-12-03 11:59:58 b 2020-01-01 10:00:00', NOW), 'a <NOW> b 2020-01-01 10:00:00');
    assert.strictEqual(R.stamp('03.12.2026 и 01.02.2019', NOW), '<NOW> и 01.02.2019');
    assert.strictEqual(R.stamp('t=' + (NOW / 1000 - 3) + '.25 id=1234567', NOW), 't=<NOW> id=1234567');
});

check('журнал: новые id — метки по порядку, служебные строки админа отброшены, порядок не важен', () => {
    const j = [
        { op: 'U', o: { id: 501, up: 500, ord: 0, t: 124, val: '1' }, n: { id: 501, up: 500, ord: 0, t: 124, val: '2' } },
        { op: 'I', o: null, n: { id: 9002, up: 9001, ord: 1, t: 33, val: 'x' } },
        { op: 'I', o: null, n: { id: 9001, up: 1, ord: 0, t: 30, val: 'y' } },
        { op: 'U', o: { id: 7, up: 1, ord: 0, t: 30, val: 'a' }, n: { id: 7, up: 1, ord: 0, t: 30, val: 'b' } },
    ];
    const p = R.plan(st, j, NOW);
    assert.strictEqual(p.writes, 3);
    assert.ok(p.lines.some((l) => l === 'I  => id=#2 up=#1 ord=1 t=33 val=x'));
    assert.ok(p.lines.some((l) => l === 'I  => id=#1 up=1 ord=0 t=30 val=y'));
    // те же изменения с другими id и в другом порядке — тот же план
    const j2 = [j[3], { op: 'I', o: null, n: { id: 9101, up: 1, ord: 0, t: 30, val: 'y' } },
        { op: 'I', o: null, n: { id: 9102, up: 9101, ord: 1, t: 33, val: 'x' } }];
    assert.deepStrictEqual(R.plan(st, j2, NOW).lines, p.lines);
});

check('журнал схемы: запись в другую таблицу-базу — строка «[таблица]», в счёт записей запроса не идёт', () => {
    const me = Object.assign({ t: 'b1' }, st);
    const other = { t: 'my', admin: 77, cols: st.cols };
    Object.defineProperty(me, 'peers', { value: { b1: me, my: other } });
    const j = [{ tbl: 'my', op: 'U', o: { id: 5, up: 1, ord: 3, t: 271, val: 'b1' }, n: { id: 5, up: 1, ord: 4, t: 271, val: 'b1' } }];
    const p = R.plan(me, j, NOW);
    assert.strictEqual(p.writes, 0);
    // счётчик использования базы (ord записи t=271) — метка: прибавка зависит от времени вызова
    assert.deepStrictEqual(p.lines, ['[my] U id=5 up=1 ord=<CNT> t=271 val=b1 => id=5 up=1 ord=<CNT> t=271 val=b1']);
    // тот же счётчик в таблице самого запроса (база my) — тоже не запись запроса
    assert.strictEqual(R.plan(me, [Object.assign({}, j[0], { tbl: 'b1' })], NOW).writes, 0);
});

check('ответ: xsrf и id новых записей — метки', () => {
    const map = new Map([['9001', '#1']]);
    const s = R.normResponse({ status: 200, text: '[{"id":"9001","x":"abcabcabcabcabcabcabca"}]' }, map, 'abcabcabcabcabcabcabca', NOW);
    assert.strictEqual(s, '200\n[{"id":"#1","x":"<XSRF>"}]');
});

check('ответ: номер строки исходника в ошибке ядра — метка (у SHA разный)', () => {
    const a = R.normResponse({ status: 504, text: '{"error":"Time limit exceeded","line":6802}' }, new Map(), null, NOW);
    const b = R.normResponse({ status: 504, text: '{"error":"Time limit exceeded","line":4062}' }, new Map(), null, NOW);
    assert.strictEqual(a, b);
});

check('литерал SQL отката: \\r\\n, \\0, обратная косая и кавычка — escape-последовательностями', () => {
    assert.strictEqual(R.q('a\r\nb\\c\'d\0'), "'a\\r\\nb\\\\c''d\\0'");
    assert.strictEqual(R.q(null), 'NULL');
});

check('классы: одинаковые, ошибка одинаково, недетерминированные, ожидаемые, неожиданные', () => {
    const v = (a, b, c, err) => ({ old: { sig: a, err: !!err }, old2: { sig: b }, new: { sig: c } });
    const exp = new Map([['aaaaaaaaaaaa', 'фича']]);
    assert.strictEqual(R.classify({ preview: v(1, 1, 1), apply: v(2, 2, 2) }, exp, 'h'), 'same');
    assert.strictEqual(R.classify({ execute: v(1, 1, 1, true) }, exp, 'h'), 'error_same');
    assert.strictEqual(R.classify({ preview: v(1, 1, 1), apply: v(2, 3, 2) }, exp, 'h'), 'nondet');
    assert.strictEqual(R.classify({ execute: v(1, 1, 2) }, exp, 'aaaaaaaaaaaa'), 'expected');
    assert.strictEqual(R.classify({ execute: v(1, 1, 2) }, exp, 'bbbbbbbbbbbb'), 'unexpected');
});

check('агрегаты: только числа, покрытие по выборке и записи', () => {
    const rec = (cls, rows, writes) => ({ server: 'S', cls, variants: { execute: { old: { rows, writes } } } });
    const a = R.aggregate([rec('same', 2, 0), rec('same', 0, 1), rec('unexpected', 0, 0)]);
    assert.strictEqual(a.same, 2); assert.strictEqual(a.unexpected, 1);
    assert.strictEqual(a.cov_rows, 1); assert.strictEqual(a.cov_writes, 1);
});

check('триггеры журнала: три события, без переменных сеанса', () => {
    const s = R.triggersSql('b1', st.cols);
    for (const ev of ['AFTER INSERT', 'AFTER UPDATE', 'AFTER DELETE']) assert.ok(s.includes(ev));
    assert.strictEqual((s.match(/BEGIN INSERT INTO _j5902/g) || []).length, 3);
    assert.ok(!/@\w/.test(s),'без переменных сеанса в теле триггера');
});

console.log('PASS — set-regress-5902: ' + cases.length + ' проверок');
