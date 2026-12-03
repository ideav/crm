'use strict';
// Характеризация SET (issue #5889, разбор: ловушки 3 и 5; тесты 2 и 13): два SET-запроса в ОДНОМ
// HTTP-вызове. Рабочее место settwo.html (templates/ стенда) — два блока, у каждого свой запрос:
// q_a (7000) и q_b (7100). Оба запроса ставят SET на колонку № 2 — ядро ключует состояние SET
// номером колонки, поэтому запросы видят состояние друг друга.
const assert = require('node:assert/strict');
const { run, only, byCore, stand, EXECUTE } = require('./lib.js');

const page = (a, b, tpl = 'settwo') => run([a, b].filter(Boolean), tpl, { cookie: true });

// ИЗВЕСТНЫЙ ДЕФЕКТ (ловушка 3): превью q_a (без EXECUTE) применяет q_b с EXECUTE, да ещё и со
// своими значениями по номеру строки: строка 0 q_b («5» для Суммы З-2) уходит в Статус З-1,
// а Сумма З-2, которую q_b и должен был изменить, не меняется.
// Должно быть: меняется только Сумма З-2 (200 => 5), превью q_a базу не трогает.
stand('превью первого запроса применяет второй, с EXECUTE — известный дефект', async () => {
  const { diff } = await page(
    { id: 7000, name: 'q_a', cols: [{ f: 1100, name: 'order' }, { f: 1111, name: 'st', set: "'A-preview'" }] },
    { id: 7100, name: 'q_b', params: EXECUTE, cols: [{ f: 1100, name: 'order', from: 'З-2' }, { f: 1113, name: 'st', set: "'5'" }] });
  const leaked = [
    '4002: up=4001 ord=1 t=1111 val=новый => 4002: up=4001 ord=1 t=1111 val=5',
    '4102: up=4101 ord=1 t=1111 val=новый => 4102: up=4101 ord=1 t=1111 val=A-preview',
    '4202: up=4201 ord=1 t=1111 val=готов => 4202: up=4201 ord=1 t=1111 val=A-preview',
  ];
  // io Сумму З-2 всё же пишет: «значение не изменилось» там сверяется иначе
  assert.deepEqual(diff, byCore({
    main: only({ changed: leaked }),
    io: only({ changed: [...leaked.slice(0, 2), '4103: up=4101 ord=2 t=1113 val=200 => 4103: up=4101 ord=2 t=1113 val=5', leaked[2]] }),
  }));
});

// ИЗВЕСТНЫЙ ДЕФЕКТ (ловушка 3): «объект меняется один раз» помнится между запросами, поэтому q_b
// пропускает З-1, уже изменённый q_a. Должно быть: q_b ставит З-1 «B».
stand('два EXECUTE с одним номером колонки: второй пропускает записи первого — известный дефект', async () => {
  const { diff } = await page(
    { id: 7000, name: 'q_a', params: EXECUTE, cols: [{ f: 1100, name: 'order' }, { f: 1111, name: 'st', set: "'A'" }] },
    { id: 7100, name: 'q_b', params: EXECUTE, cols: [{ f: 1100, name: 'order', from: 'З-1' }, { f: 1111, name: 'st', set: "'B'" }] });
  assert.deepEqual(diff, only({ changed: [
    '4002: up=4001 ord=1 t=1111 val=новый => 4002: up=4001 ord=1 t=1111 val=A',
    '4102: up=4101 ord=1 t=1111 val=новый => 4102: up=4101 ord=1 t=1111 val=A',
    '4202: up=4201 ord=1 t=1111 val=готов => 4202: up=4201 ord=1 t=1111 val=A',
  ] }));
});

stand('контроль: два EXECUTE над разными записями применяются оба', async () => {
  const { diff } = await page(
    { id: 7000, name: 'q_a', params: EXECUTE, cols: [{ f: 1100, name: 'order', from: 'З-1' }, { f: 1111, name: 'st', set: "'A'" }] },
    { id: 7100, name: 'q_b', params: EXECUTE, cols: [{ f: 1130, name: 'order', from: 'Бета' }, { f: 1134, name: 'st', set: "'Тверь'" }] });
  assert.deepEqual(diff, only({
    added: ['#1: up=3003 ord=1 t=1134 val=Тверь'],
    changed: ['4002: up=4001 ord=1 t=1111 val=новый => 4002: up=4001 ord=1 t=1111 val=A'],
  }));
});

stand('контроль: q_b с EXECUTE, у q_a нет SET — меняется только Сумма З-2', async () => {
  const { diff } = await page(
    { id: 7000, name: 'q_a', cols: [{ f: 1100, name: 'order', from: 'нет такого' }] },
    { id: 7100, name: 'q_b', params: EXECUTE, cols: [{ f: 1100, name: 'order', from: 'З-2' }, { f: 1113, name: 'st', set: "'5'" }] });
  assert.deepEqual(diff, only({ changed: ['4103: up=4101 ord=2 t=1113 val=200 => 4103: up=4101 ord=2 t=1113 val=5'] }));
});

// Ловушка 5: повтор того же запроса в одном вызове отдаёт сохранённую выборку, SET второй раз
// не исполняется. setsame.html — два блока одного запроса q_a.
stand('тот же запрос дважды в одном вызове — SET применяется один раз', async () => {
  const { diff } = await page(
    { id: 7000, name: 'q_a', params: EXECUTE, cols: [{ f: 1100, name: 'order', from: 'З-1' }, { f: 1113, name: 'st', set: 'a1113.val+1' }] },
    null, 'setsame');
  assert.deepEqual(diff, only({ changed: ['4003: up=4001 ord=2 t=1113 val=100 => 4003: up=4001 ord=2 t=1113 val=101'] }));
});
