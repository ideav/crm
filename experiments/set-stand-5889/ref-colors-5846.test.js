'use strict';
// crm#5846: цвета значений справочника в metadata/{id} на настоящей MariaDB (стенд #5889).
// У справочника «Клиент» (1130) появляется колонка «Цвет»; REF-колонка Заказа на Клиента (1132)
// в metadata/1100 получает colors {id записи: hex}. Только ядро main — у io этой функции нет.
const assert = require('node:assert/strict');
const { CORE, stand, reset, call, sqlRun, OPER } = require('./lib.js');

// тип «Цвет» (1135), колонка справочника Клиент (1136), значения: Альфа — валидный hex, Бета — не цвет
const COLOR = "INSERT INTO setlab (id, up, ord, t, val) VALUES (1135, 0, 0, 3, 'Цвет'), (1136, 1130, 2, 1135, ''),"
  + " (3005, 3001, 2, 1136, '#d64545'), (3006, 3003, 2, 1136, 'url(x)');";
const level = (name) => sqlRun(`SELECT id FROM setlab WHERE t=47 AND val='${name}' ORDER BY id LIMIT 1;`).trim();
// грант роли operator (2050) на объект: строка гранта (t=116) и уровень под ней
const grant = (id, obj, lvl) => `INSERT INTO setlab (id, up, ord, t, val) VALUES (${id}, 2050, ${id - 2050}, 116, '${obj}'), (${id + 100}, ${id}, 1, ${level(lvl)}, '');`;
const refCol = (res) => (res.json && Array.isArray(res.json.reqs) ? res.json.reqs : []).find((r) => r.id === '1132');
const main = (name, fn) => stand(name, CORE === 'main' ? fn : () => {});

main('справочник с колонкой «Цвет»: REF-колонка получает colors только с валидным hex', async () => {
  reset(COLOR);
  const res = await call('metadata/1100?JSON=1');
  assert.equal(res.status, 200, res.text.slice(0, 300));
  const col = refCol(res);
  assert.ok(col, 'REF-колонка 1132 в metadata/1100: ' + res.text.slice(0, 300));
  assert.deepEqual(col.colors, { 3001: '#d64545' });
});

main('без колонки «Цвет» — colors нет, контракт прежний', async () => {
  reset();
  const col = refCol(await call('metadata/1100?JSON=1'));
  assert.ok(col);
  assert.equal(col.colors, undefined);
});

main('общий metadata (все таблицы) colors не несёт', async () => {
  reset(COLOR);
  const res = await call('metadata?JSON=1');
  assert.ok(Array.isArray(res.json), res.text.slice(0, 300));
  const order = res.json.find((t) => t.id === '1100');
  assert.ok(order);
  assert.equal(order.reqs.find((r) => r.id === '1132').colors, undefined);
});

main('колонка «Цвет» с BARRED для роли — цвета не отдаются', async () => {
  reset(COLOR, grant(2060, 1100, 'READ'), grant(2061, 1136, 'BARRED'));
  const res = await call('metadata/1100?JSON=1', { token: OPER });
  assert.equal(res.status, 200, res.text.slice(0, 300));
  const col = refCol(res);
  assert.ok(col, res.text.slice(0, 300));
  assert.equal(col.colors, undefined);
});

main('роль с READ на таблицу: цвета справочника видны (чтение через ссылку)', async () => {
  reset(COLOR, grant(2060, 1100, 'READ'));
  const col = refCol(await call('metadata/1100?JSON=1', { token: OPER }));
  assert.ok(col);
  assert.deepEqual(col.colors, { 3001: '#d64545' });
});
