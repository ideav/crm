'use strict';
// Характеризация SET (issue #5889, разбор: ловушки 3 и 5; тесты 2 и 13): два SET-запроса в ОДНОМ
// HTTP-вызове. Рабочее место settwo.html (templates/ стенда) — два блока, у каждого свой запрос:
// q_a (7000) и q_b (7100). Оба запроса ставят SET на колонку № 2 — ядро ключует состояние SET
// номером колонки, поэтому запросы видят состояние друг друга.
const assert = require('node:assert/strict');
const { run, only, byCore, stand, EXECUTE } = require('./lib.js');

const page = (a, b, tpl = 'settwo') => run([a, b].filter(Boolean), tpl, { cookie: true });

// Ловушка 3: состояние SET принадлежит вызову запроса. Превью q_a (без EXECUTE) базу не трогает,
// q_b с EXECUTE меняет только Сумму З-2.
// io — ИЗВЕСТНЫЙ ДЕФЕКТ (состояние общее): превью q_a применяет q_b, значения смешиваются по номеру строки.
stand('превью первого запроса не применяется вторым, с EXECUTE (io — известный дефект)', async () => {
  const { diff } = await page(
    { id: 7000, name: 'q_a', cols: [{ f: 1100, name: 'order' }, { f: 1111, name: 'st', set: "'A-preview'" }] },
    { id: 7100, name: 'q_b', params: EXECUTE, cols: [{ f: 1100, name: 'order', from: 'З-2' }, { f: 1113, name: 'st', set: "'5'" }] });
  const own = '4103: up=4101 ord=2 t=1113 val=200 => 4103: up=4101 ord=2 t=1113 val=5';
  assert.deepEqual(diff, byCore({
    main: only({ changed: [own] }),
    io: only({ changed: [
      '4002: up=4001 ord=1 t=1111 val=новый => 4002: up=4001 ord=1 t=1111 val=5',
      '4102: up=4101 ord=1 t=1111 val=новый => 4102: up=4101 ord=1 t=1111 val=A-preview',
      own,
      '4202: up=4201 ord=1 t=1111 val=готов => 4202: up=4201 ord=1 t=1111 val=A-preview',
    ] }),
  }));
});

// Ловушка 3: «объект меняется один раз» — в пределах одного вызова запроса. q_b ставит З-1 «B»
// после q_a. io — ИЗВЕСТНЫЙ ДЕФЕКТ: q_b пропускает З-1, уже изменённый q_a.
stand('два EXECUTE с одним номером колонки: второй меняет и записи первого (io — известный дефект)', async () => {
  const { diff } = await page(
    { id: 7000, name: 'q_a', params: EXECUTE, cols: [{ f: 1100, name: 'order' }, { f: 1111, name: 'st', set: "'A'" }] },
    { id: 7100, name: 'q_b', params: EXECUTE, cols: [{ f: 1100, name: 'order', from: 'З-1' }, { f: 1111, name: 'st', set: "'B'" }] });
  const rest = [
    '4102: up=4101 ord=1 t=1111 val=новый => 4102: up=4101 ord=1 t=1111 val=A',
    '4202: up=4201 ord=1 t=1111 val=готов => 4202: up=4201 ord=1 t=1111 val=A',
  ];
  assert.deepEqual(diff, byCore({
    main: only({ changed: ['4002: up=4001 ord=1 t=1111 val=новый => 4002: up=4001 ord=1 t=1111 val=B', ...rest] }),
    io: only({ changed: ['4002: up=4001 ord=1 t=1111 val=новый => 4002: up=4001 ord=1 t=1111 val=A', ...rest] }),
  }));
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

// Отметки «запись уже изменена» живут один вызов запроса. setnested.html — блок q_a вложен в q_p,
// фильтр q_a берёт значение из блока q_p (q_p.st), поэтому ядро не кэширует выборку q_a и
// исполняет запрос заново на каждой строке q_p (здесь — две строки, З-1 и З-2 со статусом «новый»).
// Каждый вызов q_a прибавляет 1 к Сумме З-1: 100 → 101 → 102, побеждает последний вызов.
// io — прежнее поведение: отметки живут весь HTTP-вызов, второй вызов пропускает З-1 (101).
stand('вложенный блок с точкой вставки из родителя: каждый вызов запроса меняет запись (io — один раз)', async () => {
  const { diff } = await page(
    { id: 7000, name: 'q_a', params: EXECUTE, cols: [{ f: 1100, name: 'order', from: 'З-1' }, { f: 1111, name: 'st', from: 'q_p.st' },
      { f: 1113, name: 'sum', set: 'a1113.val+1' }] },
    { id: 7100, name: 'q_p', cols: [{ f: 1100, name: 'order' }, { f: 1111, name: 'st', from: 'новый' }] },
    'setnested');
  assert.deepEqual(diff, only({ changed: [byCore({
    main: '4003: up=4001 ord=2 t=1113 val=100 => 4003: up=4001 ord=2 t=1113 val=102',
    io: '4003: up=4001 ord=2 t=1113 val=100 => 4003: up=4001 ord=2 t=1113 val=101',
  })] }));
});
