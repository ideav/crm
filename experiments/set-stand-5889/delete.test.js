'use strict';
// Характеризация SET (issue #5889, ловушка 4; тест 3): пустое значение SET — и NULL, и '' —
// у существующей цели означает удаление, у отсутствующей — пропуск.
const assert = require('node:assert/strict');
const { run, only, snapshot, stand, EXECUTE, NOTHING } = require('./lib.js');

stand('NULL в SET удаляет существующий реквизит', async () => {
  const { diff } = await run([{ id: 7000, name: 'q', params: EXECUTE,
    cols: [{ f: 1100, name: 'order' }, { f: 1111, name: 'st', set: 'NULL' }] }]);
  assert.deepEqual(diff, only({ removed: [
    '4002: up=4001 ord=1 t=1111 val=новый',
    '4102: up=4101 ord=1 t=1111 val=новый',
    '4202: up=4201 ord=1 t=1111 val=готов',
  ] }));
});

stand("'' на реквизите, которого нет, — ничего не пишется", async () => {
  const { diff } = await run([{ id: 7000, name: 'q', params: EXECUTE,
    cols: [{ f: 1100, name: 'order', from: 'З-1' }, { f: 1115, name: 'note', set: "''" }] }]);
  assert.deepEqual(diff, NOTHING);
});

stand("'' на главной колонке подчинённой: удаляются запись, её реквизиты и подчинённые", async () => {
  const { diff } = await run([{ id: 7000, name: 'q', params: EXECUTE,
    cols: [{ f: 1100, name: 'order', from: 'З-1' }, { f: 1120, name: 'pos', from: 'П-1', set: "''" }] }]);
  assert.deepEqual(diff, only({ removed: [
    '4010: up=4001 ord=1 t=1120 val=П-1',
    '4011: up=4010 ord=1 t=1123 val=5',
    '4014: up=4010 ord=1 t=1124 val=С-1',
  ] }));
});

stand("'' на записи, на которую ссылаются: запись удалена, ссылки на неё остаются", async () => {
  const { diff } = await run([{ id: 7000, name: 'q', params: EXECUTE,
    cols: [{ f: 1130, name: 'client', from: 'Альфа', set: "''" }] }]);
  assert.deepEqual(diff, only({ removed: [
    '3001: up=1 ord=1 t=1130 val=Альфа',
    '3002: up=3001 ord=1 t=1134 val=Москва',
  ] }));
  // ссылка Заказа З-1 на удалённого Клиента (4004 → 3001) осталась висеть
  assert.equal(snapshot().get(4004).t, 3001);
});
