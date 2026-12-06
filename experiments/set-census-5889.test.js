// Классификатор переписи SET-запросов (issue #5889, docs/scripts/set-census-5889.js)
// на синтетических определениях: учебная схема «Заказ — Клиент — Позиция — Платёж».

const assert = require('assert');
const path = require('path');
const C = require(path.join(__dirname, '..', 'docs', 'scripts', 'set-census-5889.js'));

// Схема: id → {up:0, t, emptyVal} для таблиц и типов, реквизиты — {up, t, ord}
const objects = {
    3: { up: 0, t: 3, emptyVal: false },        // SHORT
    1000: { up: 0, t: 3, emptyVal: false },     // Заказ (главная)
    2000: { up: 0, t: 3, emptyVal: false },     // Клиент: Заказ ссылается на Клиента
    3000: { up: 0, t: 3, emptyVal: false },     // Позиция: подчинённая Заказа
    4000: { up: 0, t: 3, emptyVal: false },     // Платёж: ссылается на Заказ
    1100: { up: 0, t: 2000, emptyVal: true },   // тип-ссылка → Клиент
    1200: { up: 0, t: 1000, emptyVal: true },   // тип-ссылка → Заказ
};
const reqs = {
    1001: { up: 1000, t: 3, ord: 1 },     // Заказ.Номер
    1002: { up: 1000, t: 1100, ord: 2 },  // Заказ.Клиент (ссылка)
    1003: { up: 1000, t: 3000, ord: 3 },  // Заказ.Позиции (подчинённая)
    2001: { up: 2000, t: 3, ord: 1 },
    3001: { up: 3000, t: 3, ord: 1 },
    4001: { up: 4000, t: 1200, ord: 1 },  // Платёж.Заказ (ссылка)
};
const schema = C.buildSchema(objects, reqs);

let n = 0;
function rep(cols, set, extra) {
    const def = Object.assign({ id: 500 + (++n), name: 'Запрос ' + n, columns: [], set: {}, formula: {}, joins: 0, execute: false }, extra || {});
    cols.forEach((colDef, i) => {
        def.columns.push({ rowId: 10 * (i + 1), ord: i + 1, colDef });
        if (set[i] !== undefined) def.set[10 * (i + 1)] = set[i];
    });
    return def;
}
const run = (def, ctx) => C.classifyReport(def, Object.assign({ schema }, ctx || {}));
const cases = [];
function check(name, fn) { cases.push(name); fn(); }

check('схема: подчинённая и ссылки в обе стороны', () => {
    assert.strictEqual(C.relation(schema, 1000, 1000, [1000]), 'main');
    assert.strictEqual(C.relation(schema, 1000, 3000, [1000, 3000]), 'sub');
    assert.strictEqual(C.relation(schema, 1000, 2000, [1000, 2000]), 'src_to_linked');
    assert.strictEqual(C.relation(schema, 1000, 4000, [1000, 4000]), 'linked_to_src');
});

check('SET на главной колонке главной таблицы — затронет пустая выборка', () => {
    const r = run(rep([1000, 1001], ["'Новый'"]));
    assert.ok(r.set_main_master && r.affected_empty && r.affected);
    assert.ok(!r.affected_linked);
});

check('SET только на реквизите главной — не затронет', () => {
    const r = run(rep([1000, 1001], [undefined, "'X'"]));
    assert.ok(r.set_req_master_only);
    assert.ok(!r.affected);
});

check('пустое значение SET не считается SET', () => {
    const r = run(rep([1000], ['  ']));
    assert.ok(!r.has_set && !r.affected);
});

check('SET на главной колонке связанной (главная → связанная)', () => {
    const r = run(rep([1000, 2000], [undefined, "'Иванов'"]));
    assert.ok(r.set_main_linked && r.set_main_linked_src_to_linked && r.affected_linked);
    assert.deepStrictEqual(r.linked_tables, [2000]);
    assert.ok(!r.affected_empty);
});

check('SET на главной колонке связанной (связанная → главная)', () => {
    const r = run(rep([1000, 4000], [undefined, '[NOW]']));
    assert.ok(r.set_main_linked_linked_to_src && r.affected_linked);
});

check('SET на главной колонке подчинённой — создание уже есть, фича не трогает', () => {
    const r = run(rep([1000, 3000, 3001], [undefined, "'поз'", "'1'"]));
    assert.ok(r.set_main_sub && r.set_req_linked);
    assert.ok(!r.affected);
});

check('SET текстом на колонку-ссылку и id на неё же', () => {
    assert.ok(run(rep([1000, 1002], [undefined, "'Москва'"])).set_ref_text);
    const byId = run(rep([1000, 1002], [undefined, '42']));
    assert.ok(!byId.set_ref_text && !byId.set_ref_expr);
    assert.ok(run(rep([1000, 1002], [undefined, 'CONCAT(Город, "-1")'])).set_ref_expr);
});

check('NULL: литерал — да, IS NULL и NULL в строке — нет', () => {
    assert.ok(C.exprNullLiteral("IF(x>1, NULL, 'a')"));
    assert.ok(C.exprNullLiteral('NULLIF(a, 0)'));
    assert.ok(!C.exprNullLiteral("IF(x IS NULL, '', 'a')"));
    assert.ok(!C.exprNullLiteral("IF(x IS NOT NULL, 'NULL', 'a')"));
    assert.ok(!C.exprNullLiteral('IFNULL(x, 0)'));
});

check('ссылки на колонки строки: псевдонимы, [Колонка], [THIS]; встроенные и строки — не ссылки', () => {
    assert.deepStrictEqual(C.exprColumnRefs('[Сумма]*Доля/100'), ['[Сумма]', 'Доля']);
    assert.deepStrictEqual(C.exprColumnRefs('[THIS]'), ['[THIS]']);
    assert.deepStrictEqual(C.exprColumnRefs("CONCAT('[NOW] _request_.x', [TODAY])"), []);
    assert.deepStrictEqual(C.exprColumnRefs("IF(a123.val IS NULL, 1, 2)"), ['a123.val']);
});

check('NULL в выражении: колонка строки при нескольких таблицах', () => {
    assert.ok(run(rep([1000, 2000, 1001], [undefined, undefined, '[Клиент]'])).set_null_expr);
    assert.ok(!run(rep([1000, 1001], [undefined, '[Номер]'])).set_null_expr);   // одна таблица
    assert.ok(run(rep([1000, 1001], [undefined, 'NULL'])).set_null_expr);       // литерал
});

check('значение главной колонки из строки выборки — при пустой выборке будет NULL', () => {
    assert.ok(run(rep([1000, 1001], ['[Номер]'])).empty_value_from_row);
    assert.ok(!run(rep([1000], ["'Константа'"])).empty_value_from_row);
});

check('EXECUTE + гостевой грант — порядок Check_Grant', () => {
    const d = rep([1000], ["'x'"], { execute: true });
    assert.ok(run(d, { guestGrants: { 22: 'READ' } }).execute_guest);
    assert.ok(!run(d, { guestGrants: { 22: 'READ', [d.id]: 'BARRED' } }).guest);   // явный запрет на запрос
    assert.ok(run(d, { guestGrants: { 1: 'WRITE' } }).guest);                       // глобальный
    assert.ok(!run(d, { guestGrants: { 22: 'BARRED', 1: 'WRITE' } }).guest);        // на тип запроса важнее
    assert.ok(!run(rep([1000], ["'x'"]), { guestGrants: { 22: 'READ' } }).execute_guest);  // без EXECUTE
});

check('вызов колонкой-кнопкой: по имени и по id', () => {
    const refs = C.triggerQueryRefs('{"action":{"type":"query","query":"Отмена билета","on":["CREATE"]}}')
        .concat(C.triggerQueryRefs('{"action":{"type":"query","query":777}}'));
    assert.deepStrictEqual(refs, ['Отмена билета', '777']);
    assert.ok(run(rep([1000], ["'x'"], { name: ' отмена БИЛЕТА ' }), { triggerRefs: refs }).trigger);
    assert.ok(run(rep([1000], ["'x'"], { id: 777 }), { triggerRefs: refs }).trigger);
    assert.ok(!run(rep([1000], ["'x'"], { name: 'Другой' }), { triggerRefs: refs }).trigger);
});

check('неоднозначная связь: две ссылки между главной и связанной (#5058)', () => {
    const r2 = Object.assign({}, reqs, { 1004: { up: 1000, t: 1100, ord: 4 } });
    const s2 = C.buildSchema(objects, r2);
    const r = C.classifyReport(rep([1000, 2000], [undefined, "'x'"]), { schema: s2 });
    assert.ok(r.ambiguous_link && r.affected_linked);
});

check('главная таблица — по первой колонке в порядке ord', () => {
    const d = rep([1000, 2000], ["'x'"]);
    d.columns.reverse();                         // строки пришли не по порядку
    assert.ok(run(d).set_main_master);
});

check('корпус #5902: базы без повторов, запрос — база, id и признаки классов', () => {
    const r1 = Object.assign({ server: 'S', schema: 'x', base: 'b1', report: 7 }, run(rep([1000], ["'x'"], { execute: true })));
    const r2 = Object.assign({ server: 'S', schema: 'x', base: 'b1', report: 8 }, run(rep([1000, 1001], [undefined, "'y'"])));
    const c = C.buildCorpus([{ server: 'S', results: [r1, r2] }]);
    assert.deepStrictEqual(c.bases, [{ server: 'S', schema: 'x', base: 'b1' }]);
    assert.deepStrictEqual(c.queries.map(q => q.report), [7, 8]);
    assert.ok(c.queries[0].classes.includes('execute') && c.queries[0].classes.includes('set_main_master'));
    assert.ok(c.queries[1].classes.includes('set_req_master_only') && !c.queries[1].classes.includes('execute'));
});

console.log('PASS — set-census-5889: ' + cases.length + ' проверок');
