'use strict';
// Пустая выборка с флагом CreateIfEmpty (issue #5889, шаг 7; решение владельца: «пустая выборка
// создаёт запись только при флаге на запросе»). Ядро index.php создаёт ОДНУ запись главной
// таблицы (up=1) с реквизитами из SET, перечитывает выборку в той же транзакции и дальше идёт
// обычным путём: связанные и подчинённые записи создаются для найденной строки. Созданная запись
// не проходит фильтры — откат и ошибка. Повторный вызов находит запись и не дублирует.
// Не создаёт: без флага, превью (без EXECUTE/confirmed), главная таблица — подчинённая (up неизвестен).
// Ядро integram.io флага не знает: пустая выборка ничего не пишет.
const assert = require('node:assert/strict');
const { run, only, call, changes, byCore, stand, NOTHING } = require('./lib.js');

const FLAG = { EXECUTE: 1, CreateIfEmpty: 1 };
const orderQ = (params, name = "'З-9'", extra = []) => ({ id: 7000, name: 'q', params,
  cols: [{ f: 1100, name: 'order', from: 'З-9', set: name }, { f: 1111, name: 'st', set: "'новый'" }, ...extra] });
const CREATED = only({ added: ['#1: up=1 ord=1 t=1100 val=З-9', '#2: up=#1 ord=1 t=1111 val=новый'] });

stand('флаг, выборка пуста: одна запись с реквизитами из SET; повтор не дублирует', async () => {
  const { diff } = await run([orderQ(FLAG)]);
  assert.deepEqual(diff, byCore({ main: CREATED, io: NOTHING }));
  const again = await changes(() => call('report/7000?JSON_KV'));
  assert.deepEqual(again.diff, NOTHING);
});

stand('без флага: пустая выборка ничего не создаёт', async () => {
  const { diff } = await run([orderQ({ EXECUTE: 1 })]);
  assert.deepEqual(diff, NOTHING);
});

stand('флаг без EXECUTE и confirmed (превью): ничего не создаётся', async () => {
  const { diff } = await run([orderQ({ CreateIfEmpty: 1 })]);
  assert.deepEqual(diff, NOTHING);
});

stand('созданная запись не проходит фильтры запроса: откат и ошибка', async () => {
  const { res, diff } = await run([orderQ(FLAG, "'З-8'")]);
  assert.deepEqual(diff, NOTHING);
  assert.equal(/не проходит фильтры запроса/.test(res.text), byCore({ main: true, io: false }), res.text.slice(0, 300));
});

stand('главная таблица подчинённая (Позиция): родитель неизвестен — ничего не создаётся', async () => {
  const { diff } = await run([{ id: 7000, name: 'q', params: FLAG,
    cols: [{ f: 1120, name: 'pos', from: 'П-9', set: "'П-9'" }] }]);
  assert.deepEqual(diff, NOTHING);
});

stand('флаги CreateIfEmpty и LinkCreated, SET связанной таблицы: заказ, затем Клиент со ссылкой — уже для найденной строки', async () => {
  const { diff } = await run([orderQ({ ...FLAG, LinkCreated: 1 }, "'З-9'", [{ f: 1130, name: 'client', set: "'Новый'" }])]);
  assert.deepEqual(diff, byCore({
    main: only({ added: ['#1: up=1 ord=1 t=1100 val=З-9', '#2: up=#1 ord=1 t=1111 val=новый',
      '#3: up=1 ord=1 t=1130 val=Новый', '#4: up=#1 ord=1 t=#3 val=1132'] }),
    io: NOTHING }));
});

// Запись пустой выборки проходит то же, что запись _m_new (#5889, решение 6): незаполненный
// реквизит Заказа (Сумма, 1113) получает значение по умолчанию.
stand('CreateIfEmpty: незаполненный реквизит новой записи — значение по умолчанию', async () => {
  const { diff } = await run([`UPDATE setlab SET val='{"default":"7"}' WHERE id=1113;`, orderQ(FLAG)]);
  assert.deepEqual(diff, byCore({
    main: only({ added: ['#1: up=1 ord=1 t=1100 val=З-9', '#2: up=#1 ord=1 t=1111 val=новый', '#3: up=#1 ord=1 t=1113 val=7'] }),
    io: NOTHING }));
});
