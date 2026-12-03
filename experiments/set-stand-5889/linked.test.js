'use strict';
// Характеризация SET (issue #5889, тест 1): SET на главной колонке СВЯЗАННОЙ таблицы, когда связанной
// записи нет. Фильтр колонки связанной таблицы уходит из WHERE в ON, поэтому строки возвращаются
// и без связанной записи. Сегодня ядро создаёт ОДНУ запись `up=1` на вызов и ссылку не заполняет:
// ключ «объект меняется один раз» у всех строк общий (up=1), строки 2…N пропускаются.
const assert = require('node:assert/strict');
const { run, only, call, changes, column, byCore, stand, EXECUTE } = require('./lib.js');

const Z4 = "INSERT INTO setlab (id, up, ord, t, val) VALUES (4301, 1, 4, 1100, 'З-4');";
const clientQ = (from) => ({ id: 7000, name: 'q', params: EXECUTE,
  cols: [{ f: 1100, name: 'order' }, { f: 1130, name: 'client', from, set: "'Новый'" }] });

stand('исходная → связанная: одна запись up=1 без ссылки на вызов, остальные строки пропущены', async () => {
  const { res, diff } = await run([Z4, clientQ('Нет такого')]);
  assert.deepEqual(diff, only({ added: ['#1: up=1 ord=1 t=1130 val=Новый'] }));
  // ответ: main показывает новое значение в первой строке, io — прежнее (пусто)
  assert.deepEqual(column(res, 'client'), byCore({ main: ['Новый', '', '', ''], io: ['', '', '', ''] }));
  // запись не связана и под фильтр не подходит — следующий вызов создаёт ещё одну
  const again = await changes(() => call('report/7000?JSON_KV'));
  assert.deepEqual(again.diff, only({ added: ['#1: up=1 ord=1 t=1130 val=Новый'] }));
});

stand('без фильтра: у кого Клиент есть — он переименован, на строки без Клиента — одна новая запись', async () => {
  const { diff } = await run([Z4, clientQ(undefined)]);
  assert.deepEqual(diff, only({
    added: ['#1: up=1 ord=1 t=1130 val=Новый'],
    changed: [
      '3001: up=1 ord=1 t=1130 val=Альфа => 3001: up=1 ord=1 t=1130 val=Новый',
      '3003: up=1 ord=2 t=1130 val=Бета => 3003: up=1 ord=2 t=1130 val=Новый',
    ],
  }));
});

stand('связанная → исходная (Журнал ссылается на Заказ): одна запись up=1 без ссылки', async () => {
  const { diff } = await run([{ id: 7000, name: 'q', params: EXECUTE,
    cols: [{ f: 1100, name: 'order' }, { f: 1150, name: 'jr', from: 'нет', set: "'Новая'" }] }]);
  assert.deepEqual(diff, only({ added: ['#1: up=1 ord=1 t=1150 val=Новая'] }));
});

stand('связанная → исходная с колонкой-ссылкой SET = id: ссылку получает только первая строка', async () => {
  const { diff } = await run([{ id: 7000, name: 'q', params: EXECUTE, cols: [
    { f: 1100, name: 'order' },
    { f: 1150, name: 'jr', from: 'нет', set: "'Новая'" },
    { f: 1152, name: 'jref', set: 'a1100.id' }] }]);
  assert.deepEqual(diff, only({ added: ['#1: up=1 ord=1 t=1150 val=Новая', '#2: up=#1 ord=1 t=4001 val=1152'] }));
});
