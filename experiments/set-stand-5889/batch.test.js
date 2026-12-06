'use strict';
// Характеризация SET (issue #5889, тест 12) после #5900: EXECUTE-запрос как значение по умолчанию —
// в одиночном _m_new и в операциях new пакета _m_batch; ошибки внутри пакета. Запрос-дефолт q_def
// прибавляет 1 к Сумме З-1 и возвращает её первой колонкой — её значение ядро кладёт в поле
// Примечание создаваемой записи. В одиночном _m_new io кладёт в дефолт значение первой колонки
// до применения SET, main — после.
// Фактическое поведение main: запрос-дефолт вызывается на каждую операцию new, но повторное
// исполнение того же запроса в одном HTTP-вызове отдаёт выборку из кеша (тест 13), поэтому SET
// применяется один раз — первой операцией; значением по умолчанию у последующих операций
// становится содержимое блочного кеша ('З-1', отрендеренное превью 'sum: 100 => 101<br>') —
// дефолт уходит мимо. До #5900 было то же (кеш), расхождение после #5900 здесь не проявляется:
// перезапуск запроса на каждом вызове (побеждает последний) дает только вложенный блок с
// точкой вставки из родителя (state-leak.test.js). Ядро io команды _m_batch не знает.
const assert = require('node:assert/strict');
const { CORE, reset, changes, call, xsrf, only, byCore, stand, EXECUTE, NOTHING } = require('./lib.js');

// Первая колонка q_def — Сумма З-1 после SET: её значение и становится значением по умолчанию
// (ядро берёт первую колонку единственной строки выборки). Фильтр по Имени — чтобы строка была одна.
const DEFQ = { id: 7000, name: 'q_def', params: EXECUTE,
  cols: [{ f: 1113, name: 'sum', set: 'a1113.val+1' }, { f: 1100, name: 'order', from: 'З-1' }] };
const SET_DEFAULT = "UPDATE setlab SET val='q_def' WHERE id=1115;";
const Z1 = (to) => `4003: up=4001 ord=2 t=1113 val=100 => 4003: up=4001 ord=2 t=1113 val=${to}`;
const newOrder = (name) => ({ op: 'new', id: 1100, up: 1, fields: { t1100: name } });

// Сид + объявление q_def, затем токен (reset пересоздаёт setlab вместе с токенами) и вызов.
// _m_new без ?JSON — 302 на форму без записи.
async function mNew(name) {
  reset(DEFQ, SET_DEFAULT);
  const token = await xsrf();
  return changes(() => call('_m_new/1100?JSON', { form: { _xsrf: token, up: '1', t1100: name } }));
}
async function mBatch(ops) {
  reset(DEFQ, SET_DEFAULT);
  const token = await xsrf();
  return changes(() => call('_m_batch', { form: { _xsrf: token, ops: JSON.stringify(ops) } }));
}

// Созданная запись (up=1, ord=1) и её реквизит Примечание (ord реквизитной строки = 1).
const addedOrder = (n, name, defVal) => [
  `#${n}: up=1 ord=1 t=1100 val=${name}`,
  `#${n + 1}: up=#${n} ord=1 t=1115 val=${defVal}`,
];

// ── тест 12а: EXECUTE-запрос как значение по умолчанию в одиночном _m_new ──────────────────────
// SET применяется на обоих ядрах; в дефолт уходит первая колонка выборки, но main читает её
// ПОСЛЕ применения SET (101), io — ДО (100) — расхождение ядер.
stand('_m_new: SET-запрос в значении по умолчанию (io — значение до применения SET)', async () => {
  const { res, diff } = await mNew('З-н');
  assert.deepEqual(diff, only({
    added: addedOrder(1, 'З-н', byCore({ main: 101, io: 100 })),
    changed: [Z1(101)],
  }));
  assert.ok(res.status < 400, `status ${res.status}: ${res.text.slice(0, 200)}`);
});

// ── тест 12б: тот же дефолт внутри операций пакета _m_batch ─────────────────────────────────────
// Запрос вызывается на каждую операцию, но выборка у него одна (кеш повтора, тест 13): SET
// применяет только первая операция (100 → 101), у второй и третьей значением по умолчанию
// становится содержимое блочного кеша — Имя З-1 и отрендеренное превью SET-колонки.
stand('_m_batch: запрос-дефолт — SET один раз на пакет, дефолт последующих операций уходит мимо (io — нет _m_batch)', async () => {
  const { res, diff } = await mBatch([newOrder('З-б1'), newOrder('З-б2'), newOrder('З-б3')]);
  assert.deepEqual(diff, byCore({
    main: only({
      added: [...addedOrder(1, 'З-б1', 101), ...addedOrder(3, 'З-б2', 'З-1'), ...addedOrder(5, 'З-б3', 'sum: 100 => 101<br>')],
      changed: [Z1(101)],
    }),
    io: NOTHING,
  }));
  if (CORE === 'main') {
    assert.equal(res.json.ok, 3);
    assert.equal(res.json.failed, 0);
  }
});

// ── тест 12в: ошибка внутри операции пакета ─────────────────────────────────────────────────────
// Обычная ошибка операции (IntegramOpError) пакет НЕ останавливает: операция failed, пакет
// продолжается — не атомарен. Дефолт второй new — тот же артефакт кеша, что и в 12б.
stand('_m_batch: ошибка операции — пакет продолжается (io — нет _m_batch)', async () => {
  const { res, diff } = await mBatch([newOrder('З-о1'), { op: 'setx', id: 4001 }, newOrder('З-о2')]);
  assert.deepEqual(diff, byCore({
    main: only({ added: [...addedOrder(1, 'З-о1', 101), ...addedOrder(3, 'З-о2', 'З-1')], changed: [Z1(101)] }),
    io: NOTHING,
  }));
  if (CORE === 'main') {
    assert.equal(res.json.ok, 2);
    assert.equal(res.json.failed, 1);
    assert.equal(res.json.stopped, undefined);
    assert.match(res.json.results[1].error, /Неизвестная операция/);
  }
});

// Остановка пакета — только IntegramBatchStop: new с занятым уникальным значением. Заказ делается
// уникальным по имени (ord=1 у типа), дубль роняет вторую операцию, третья не выполняется.
stand('_m_batch: new с занятым уникальным значением останавливает пакет (io — нет _m_batch)', async () => {
  const UNIQUE = 'UPDATE setlab SET ord=1 WHERE id=1100;';
  reset(DEFQ, SET_DEFAULT, UNIQUE);
  const token = await xsrf();
  const { res, diff } = await changes(() => call('_m_batch', { form: { _xsrf: token, ops: JSON.stringify([newOrder('З-д1'), newOrder('З-д1'), newOrder('З-д3')]) } }));
  assert.deepEqual(diff, byCore({
    main: only({ added: addedOrder(1, 'З-д1', 101), changed: [Z1(101)] }),
    io: NOTHING,
  }));
  if (CORE === 'main') {
    assert.equal(res.json.ok, 1);
    assert.equal(res.json.failed, 2);
    assert.equal(res.json.stopped, 1);
    assert.match(res.json.results[1].error, /Запись уже существует/);
    assert.match(res.json.results[2].error, /остановлен на операции 1/);
  }
});

