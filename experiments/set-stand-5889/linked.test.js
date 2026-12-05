'use strict';
// SET на главной колонке СВЯЗАННОЙ таблицы, когда связанной записи нет (issue #5889, шаг 6).
// Фильтр колонки связанной таблицы уходит из WHERE в ON, поэтому строки возвращаются и без
// связанной записи. Ядро index.php создаёт запись для каждой исходной записи и ставит ссылку по
// реквизиту, по которому построен JOIN:
//   исходная → связанная (Заказ.Клиент 1132): ссылка у исходной — up=заказ, t=новая;
//   связанная → исходная (Журнал.Заказ 1152): ссылка у новой — up=новая, t=заказ.
// Не создаёт (причина — в превью): между таблицами несколько ссылок; у исходной уже есть ссылка
// (не мультиссылка), а связанная запись не проходит фильтр; ссылку задаёт явная SET-колонка
// реквизита исходной. Явная SET-колонка реквизита связанной ставит ссылку сама.
// Ссылку ядро ставит только у запроса с флагом LinkCreated (решение владельца 05.12: «флаг»);
// без флага запись связанной таблицы создаётся up=1 без ссылки — на это рассчитан cron_regular (#5850).
// Ядро integram.io не менялось: одна запись up=1 без ссылки на вызов, строки 2…N пропущены.
const assert = require('node:assert/strict');
const { run, only, call, changes, column, byCore, stand, EXECUTE, NOTHING } = require('./lib.js');

const Z4 = "INSERT INTO setlab (id, up, ord, t, val) VALUES (4301, 1, 4, 1100, 'З-4');";
const LINKED = { ...EXECUTE, LinkCreated: 1 };
const clientQ = (from, params = LINKED) => ({ id: 7000, name: 'q', params,
  cols: [{ f: 1100, name: 'order' }, { f: 1130, name: 'client', from, set: "'Новый'" }] });

stand('исходная → связанная, фильтр: запись и ссылка у заказов без Клиента; повтор не дублирует', async () => {
  const { res, diff } = await run([Z4, clientQ('Нет такого')]);
  assert.deepEqual(diff, byCore({
    main: only({ added: [
      '#1: up=1 ord=1 t=1130 val=Новый', '#2: up=4101 ord=1 t=#1 val=1132',
      '#3: up=1 ord=1 t=1130 val=Новый', '#4: up=4301 ord=1 t=#3 val=1132'] }),
    io: only({ added: ['#1: up=1 ord=1 t=1130 val=Новый'] }) }));
  assert.deepEqual(column(res, 'client'), byCore({ main: ['', 'Новый', '', 'Новый'], io: ['', '', '', ''] }));
  // у З-2 и З-4 теперь есть ссылка (Новый не проходит фильтр) — новых записей нет
  const again = await changes(() => call('report/7000?JSON_KV'));
  assert.deepEqual(again.diff, byCore({ main: NOTHING, io: only({ added: ['#1: up=1 ord=1 t=1130 val=Новый'] }) }));
});

stand('без фильтра: у кого Клиент есть — он переименован, остальным — свой новый со ссылкой', async () => {
  const { diff } = await run([Z4, clientQ(undefined)]);
  const changed = [
    '3001: up=1 ord=1 t=1130 val=Альфа => 3001: up=1 ord=1 t=1130 val=Новый',
    '3003: up=1 ord=2 t=1130 val=Бета => 3003: up=1 ord=2 t=1130 val=Новый',
  ];
  assert.deepEqual(diff, byCore({
    main: only({ changed, added: [
      '#1: up=1 ord=1 t=1130 val=Новый', '#2: up=4101 ord=1 t=#1 val=1132',
      '#3: up=1 ord=1 t=1130 val=Новый', '#4: up=4301 ord=1 t=#3 val=1132'] }),
    io: only({ changed, added: ['#1: up=1 ord=1 t=1130 val=Новый'] }) }));
  const again = await changes(() => call('report/7000?JSON_KV'));
  assert.deepEqual(again.diff, byCore({ main: NOTHING, io: only({ added: ['#1: up=1 ord=1 t=1130 val=Новый'] }) }));
});

stand('связанная → исходная (Журнал ссылается на Заказ): своя запись со ссылкой на каждый заказ', async () => {
  const { diff } = await run([{ id: 7000, name: 'q', params: LINKED,
    cols: [{ f: 1100, name: 'order' }, { f: 1150, name: 'jr', from: 'нет', set: "'Новая'" }] }]);
  assert.deepEqual(diff, byCore({
    main: only({ added: [
      '#1: up=1 ord=1 t=1150 val=Новая', '#2: up=#1 ord=1 t=4001 val=1152',
      '#3: up=1 ord=1 t=1150 val=Новая', '#4: up=#3 ord=1 t=4101 val=1152',
      '#5: up=1 ord=1 t=1150 val=Новая', '#6: up=#5 ord=1 t=4201 val=1152'] }),
    io: only({ added: ['#1: up=1 ord=1 t=1150 val=Новая'] }) }));
});

stand('связанная → исходная с колонкой-ссылкой SET = id: ссылку ставит колонка, у каждой строки своя', async () => {
  const { diff } = await run([{ id: 7000, name: 'q', params: LINKED, cols: [
    { f: 1100, name: 'order' },
    { f: 1150, name: 'jr', from: 'нет', set: "'Новая'" },
    { f: 1152, name: 'jref', set: 'a1100.id' }] }]);
  assert.deepEqual(diff, byCore({
    main: only({ added: [
      '#1: up=1 ord=1 t=1150 val=Новая', '#2: up=1 ord=1 t=1150 val=Новая', '#3: up=1 ord=1 t=1150 val=Новая',
      '#4: up=#1 ord=1 t=4001 val=1152', '#5: up=#2 ord=1 t=4101 val=1152', '#6: up=#3 ord=1 t=4201 val=1152'] }),
    io: only({ added: ['#1: up=1 ord=1 t=1150 val=Новая', '#2: up=#1 ord=1 t=4001 val=1152'] }) }));
});

// Второй реквизит Заказа со ссылкой на Клиента: по какому из двух ставить ссылку — неизвестно.
const PAYER = "INSERT INTO setlab (id, up, ord, t, val) VALUES (1135, 1100, 9, 1131, '');";

// Причину (текст превью) проверяет experiments/report-set-prepare-5889.test.php.
stand('несколько ссылок между таблицами: запись не создаётся', async () => {
  const { diff } = await run([PAYER, clientQ('Нет такого')]);
  assert.deepEqual(diff, byCore({ main: NOTHING, io: only({ added: ['#1: up=1 ord=1 t=1130 val=Новый'] }) }));
});

// Без флага LinkCreated ссылка не ставится: прошлая запись снова не проходит JOIN, и следующий
// вызов создаёт новую (режим «всегда создавать», cron_regular базы solutions, #5850).
stand('без флага LinkCreated: запись связанной таблицы без ссылки, повтор создаёт снова', async () => {
  const noLink = (d) => d.added.filter((r) => / val=1132$/.test(r));
  const { diff } = await run([Z4, clientQ('Нет такого', EXECUTE)]);
  assert.deepEqual(noLink(diff), [], 'ссылок нет');
  assert.ok(diff.added.some((r) => /t=1130 val=Новый$/.test(r)), 'запись Клиента создана');
  const again = await changes(() => call('report/7000?JSON_KV'));
  assert.deepEqual(noLink(again.diff), [], 'повтор: ссылок нет');
  assert.ok(again.diff.added.some((r) => /t=1130 val=Новый$/.test(r)), 'повтор: снова новая запись');
});

// Запись по флагу LinkCreated проходит то же, что запись _m_new (#5889, решение 6): незаполненный
// реквизит получает значение по умолчанию (атрибут default реквизита Клиент.Город).
const CITY_DEFAULT = `UPDATE setlab SET val='{"default":"Тверь"}' WHERE id=1134;`;
stand('LinkCreated: новый Клиент получает Город по умолчанию, как запись _m_new', async () => {
  const { diff } = await run([Z4, CITY_DEFAULT, clientQ('Нет такого')]);
  assert.deepEqual(diff, byCore({
    main: only({ added: [
      '#1: up=1 ord=1 t=1130 val=Новый', '#2: up=4101 ord=1 t=#1 val=1132',
      '#3: up=1 ord=1 t=1130 val=Новый', '#4: up=4301 ord=1 t=#3 val=1132',
      '#5: up=#1 ord=1 t=1134 val=Тверь', '#6: up=#3 ord=1 t=1134 val=Тверь'] }),
    io: only({ added: ['#1: up=1 ord=1 t=1130 val=Новый'] }) }));
});
