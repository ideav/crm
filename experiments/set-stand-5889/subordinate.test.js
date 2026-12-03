'use strict';
// Характеризация SET (issue #5889, тесты 5 и 6): SET на подчинённой таблице. «Запись есть» — нашлась
// по JOIN и фильтру колонки в ON; нет — создаётся под родителем, порядок — следующий за соседями.
const assert = require('node:assert/strict');
const { run, only, call, changes, stand, EXECUTE, NOTHING } = require('./lib.js');

const posQ = (from, posFrom, set, extra = []) => ({ id: 7000, name: 'q', params: EXECUTE,
  cols: [{ f: 1100, name: 'order', from }, { f: 1120, name: 'pos', from: posFrom, set }, ...extra] });

stand('подчинённой нет — создаётся под родителем', async () => {
  const { diff } = await run([posQ('З-2', undefined, "'П-new'")]);
  assert.deepEqual(diff, only({ added: ['#1: up=4101 ord=1 t=1120 val=П-new'] }));
});

stand('созданная не проходит фильтр колонки — каждый вызов добавляет ещё одну, порядок за соседями', async () => {
  const { diff } = await run([posQ('З-1', 'П-9', "'П-new'")]);
  assert.deepEqual(diff, only({ added: ['#1: up=4001 ord=3 t=1120 val=П-new'] }));
  const again = await changes(() => call('report/7000?JSON_KV'));
  assert.deepEqual(again.diff, only({ added: ['#1: up=4001 ord=4 t=1120 val=П-new'] }));
});

stand('созданная проходит фильтр — повторный вызов её находит и ничего не пишет', async () => {
  const { diff } = await run([posQ('З-2', 'П-new', "'П-new'")]);
  assert.deepEqual(diff, only({ added: ['#1: up=4101 ord=1 t=1120 val=П-new'] }));
  const again = await changes(() => call('report/7000?JSON_KV'));
  assert.deepEqual(again.diff, NOTHING);
});

stand('реквизит новой подчинённой тем же вызовом — под новой записью', async () => {
  const { diff } = await run([posQ('З-2', undefined, "'П-new'", [{ f: 1123, name: 'qty', set: "'3'" }])]);
  assert.deepEqual(diff, only({ added: ['#1: up=4101 ord=1 t=1120 val=П-new', '#2: up=#1 ord=1 t=1123 val=3'] }));
});

// Второй уровень (Серия под новой Позицией) и его реквизит тем же вызовом не создаются
stand('два уровня вложенности: создаётся только первый', async () => {
  const { diff } = await run([posQ('З-2', undefined, "'П-new'",
    [{ f: 1124, name: 'ser', set: "'С-new'" }, { f: 1127, name: 'exp', set: "'2027'" }])]);
  assert.deepEqual(diff, only({ added: ['#1: up=4101 ord=1 t=1120 val=П-new'] }));
});

// Тест 6: запись, попавшая в несколько строк выборки, меняется один раз — значением первой строки.
// З-1 стоит в строках П-1 и П-2: Примечание З-1 получает «П-1».
stand('запись в нескольких строках выборки меняется один раз, по первой строке', async () => {
  const { diff } = await run([{ id: 7000, name: 'q', params: EXECUTE,
    cols: [{ f: 1120, name: 'pos' }, { f: 1100, name: 'order' }, { f: 1115, name: 'note', set: 'a1120.val' }] }]);
  assert.deepEqual(diff, only({ added: ['#1: up=4001 ord=1 t=1115 val=П-1', '#2: up=4201 ord=1 t=1115 val=П-3'] }));
});

stand('значение не изменилось — не пишется', async () => {
  const { diff } = await run([{ id: 7000, name: 'q', params: EXECUTE,
    cols: [{ f: 1100, name: 'order', from: 'З-1' }, { f: 1111, name: 'st', set: "'новый'" }] }]);
  assert.deepEqual(diff, NOTHING);
});
