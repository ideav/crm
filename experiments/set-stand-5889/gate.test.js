'use strict';
// Характеризация SET (issue #5889, тесты 7–10 и 14): когда SET применяется, а когда нет.
const assert = require('node:assert/strict');
const { run, only, call, changes, reset, xsrf, byCore, stand, EXECUTE, OPER, NOTHING } = require('./lib.js');

// from: null — без фильтра по Заказу
const stQ = (params, from = 'З-1', set = "'x'") => ({ id: 7000, name: 'q', params,
  cols: [{ f: 1100, name: 'order', from: from === null ? undefined : from }, { f: 1111, name: 'st', set }] });
const Z1_X = only({ changed: ['4002: up=4001 ord=1 t=1111 val=новый => 4002: up=4001 ord=1 t=1111 val=x'] });

// ── 7. пустая выборка ничего не пишет ──────────────────────────────────────────────────────────
stand('пустая выборка — записей нет', async () => {
  const { res, diff } = await run([stQ(EXECUTE, 'нет такого')]);
  assert.deepEqual(diff, NOTHING);
  assert.deepEqual(res.json, []);
});

stand('IF_NULL — строка-заглушка, записей нет', async () => {
  const { res, diff } = await run([stQ({ EXECUTE: 1, IF_NULL: 'пусто' }, 'нет такого')]);
  assert.deepEqual(diff, NOTHING);
  assert.deepEqual(res.json, [{ order: 'пусто', st: 'пусто' }]);
});

stand('ошибка SQL в выражении SET — записей нет, ошибка в ответе', async () => {
  const { res, diff } = await run([stQ(EXECUTE, undefined, 'no_such_col')]);
  assert.deepEqual(diff, NOTHING);
  assert.match(res.text, /Unknown column 'no_such_col'/);
});

stand('RECORD_COUNT — только счёт, записей нет', async () => {
  const { res, diff } = await run([stQ(EXECUTE, null)], 'report/7000?JSON_KV&RECORD_COUNT');
  assert.deepEqual(diff, NOTHING);
  assert.deepEqual(res.json, { count: '3' });
});

// ── 8. шлюз применения ─────────────────────────────────────────────────────────────────────────
stand('без confirmed и EXECUTE — превью, база не меняется', async () => {
  const { diff } = await run([stQ({})]);
  assert.deepEqual(diff, NOTHING);
});

stand('confirmed GET-ом без _xsrf — отказ CSRF (main 400, io 403), база не меняется', async () => {
  const { res, diff } = await run([stQ({})], 'report/7000?JSON_KV&confirmed=1');
  assert.deepEqual(diff, NOTHING);
  assert.equal(res.status, byCore({ main: 400, io: 403 }));
  assert.match(res.text, /CSRF/);
});

stand('confirmed POST-ом с _xsrf — применено', async () => {
  reset(stQ({}));
  const token = await xsrf();
  const { diff } = await changes(() => call('report/7000?JSON_KV&confirmed=1', { form: { _xsrf: token } }));
  assert.deepEqual(diff, Z1_X);
});

stand('EXECUTE GET-ом без _xsrf — применено', async () => {
  const { diff } = await run([stQ(EXECUTE)]);
  assert.deepEqual(diff, Z1_X);
});

// ── 9. LIMIT ───────────────────────────────────────────────────────────────────────────────────
stand('LIMIT определения: SET только на строках в пределах лимита; LIMIT вызова его не превышает', async () => {
  const { diff } = await run([stQ({ EXECUTE: 1, LIMIT: '1' }, null)], 'report/7000?JSON_KV&LIMIT=5');
  assert.deepEqual(diff, Z1_X);
});

stand('LIMIT вызова меньше определения — сужает', async () => {
  const { diff } = await run([stQ({ EXECUTE: 1, LIMIT: '2' }, null)], 'report/7000?JSON_KV&LIMIT=1');
  assert.deepEqual(diff, Z1_X);
});

// ── 10. права: проверяется только грант на сам запрос ──────────────────────────────────────────
stand('роль без гранта на запрос — отказ (main 403, io 200 с ошибкой), база не меняется', async () => {
  const { res, diff } = await run([stQ(EXECUTE)], 'report/7000?JSON_KV', { token: OPER });
  assert.deepEqual(diff, NOTHING);
  assert.equal(res.status, byCore({ main: 403, io: 200 }));
  assert.match(res.text, /нет доступа/);
});

stand('роль с грантом READ только на запрос, без гранта на таблицы — SET применён', async () => {
  const grant = "INSERT INTO setlab (id, up, ord, t, val) VALUES (2051, 2050, 1, 116, '7000'), (2052, 2051, 1, 171, '');";
  const { diff } = await run([stQ(EXECUTE), grant], 'report/7000?JSON_KV', { token: OPER });
  assert.deepEqual(diff, Z1_X);
});

stand('без токена — 401, база не меняется', async () => {
  const { res, diff } = await run([stQ(EXECUTE)], 'report/7000?JSON_KV', { token: '' });
  assert.deepEqual(diff, NOTHING);
  assert.equal(res.status, 401);
});

// ── 14. InTransaction: отказ на второй записи откатывает первую ────────────────────────────────
// Вторая колонка — ссылка на несуществующий id: main падает ошибкой SQL на её применении (после
// Статуса). io InTransaction не знает и ошибки не даёт — пишет обе колонки.
const txQ = (params) => ({ id: 7000, name: 'q', params,
  cols: [{ f: 1100, name: 'order', from: 'З-1' }, { f: 1111, name: 'st', set: "'x'" }, { f: 1132, name: 'cl', set: "'999999'" }] });
const IO_BOTH = only({ changed: [
  '4002: up=4001 ord=1 t=1111 val=новый => 4002: up=4001 ord=1 t=1111 val=x',
  '4004: up=4001 ord=5 t=3001 val=1132 => 4004: up=4001 ord=5 t=999999 val=1132',
] });

stand('без InTransaction: ошибка на второй колонке, первая уже записана', async () => {
  const { diff } = await run([txQ(EXECUTE)]);
  assert.deepEqual(diff, byCore({ main: Z1_X, io: IO_BOTH }));
});

stand('InTransaction: ошибка на второй колонке откатывает первую', async () => {
  const { diff } = await run([txQ({ EXECUTE: 1, InTransaction: 1 })]);
  assert.deepEqual(diff, byCore({ main: NOTHING, io: IO_BOTH }));
});
