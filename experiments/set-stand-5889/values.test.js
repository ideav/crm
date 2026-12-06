'use strict';
// Характеризация SET (issue #5889, тест 16): как ядро вычисляет и форматирует значение SET.
const assert = require('node:assert/strict');
const { run, only, stand, EXECUTE, NOTHING } = require('./lib.js');

const z1 = (...cols) => run([{ id: 7000, name: 'q', params: EXECUTE, cols: [{ f: 1100, name: 'order', from: 'З-1' }, ...cols] }]);

stand('[THIS] — текущее значение колонки: не изменилось, не пишется', async () => {
  const { diff } = await z1({ f: 1111, name: 'st', set: '[THIS]' });
  assert.deepEqual(diff, NOTHING);
});

// substring([THIS],n) ровно в такой записи считает PHP (mb_substr, отсчёт с нуля)
stand('substring([THIS],2) — PHP, отсчёт с нуля: «новый» → «вый»', async () => {
  const { diff } = await z1({ f: 1111, name: 'st', set: 'substring([THIS],2)' });
  assert.deepEqual(diff, only({ changed: ['4002: up=4001 ord=1 t=1111 val=новый => 4002: up=4001 ord=1 t=1111 val=вый'] }));
});

stand('MID([THIS],2) — SQL, отсчёт с единицы: «новый» → «овый»', async () => {
  const { diff } = await z1({ f: 1111, name: 'st', set: 'MID([THIS],2)' });
  assert.deepEqual(diff, only({ changed: ['4002: up=4001 ord=1 t=1111 val=новый => 4002: up=4001 ord=1 t=1111 val=овый'] }));
});

// NUMBER: пробел-разделитель убран, дробная часть после запятой отброшена
stand("NUMBER: '1 234,50' → 1234", async () => {
  const { diff } = await z1({ f: 1113, name: 'sum', set: "'1 234,50'" });
  assert.deepEqual(diff, only({ changed: ['4003: up=4001 ord=2 t=1113 val=100 => 4003: up=4001 ord=2 t=1113 val=1234'] }));
});

stand("DATE: '31.12.2026' → 20261231", async () => {
  const { diff } = await z1({ f: 1117, name: 'd', set: "'31.12.2026'" });
  assert.deepEqual(diff, only({ added: ['#1: up=4001 ord=1 t=1117 val=20261231'] }));
});

stand('BOOLEAN: 1 → 1', async () => {
  const { diff } = await z1({ f: 1119, name: 'b', set: '1' });
  assert.deepEqual(diff, only({ added: ['#1: up=4001 ord=1 t=1119 val=1'] }));
});

// Колонка с формулой a1120.ord — не колонка порядка: SET пишет в val Позиции
stand('колонка-формула a1120.ord: SET пишет в значение записи, не в порядок', async () => {
  const { diff } = await z1({ f: 1120, name: 'pos', from: 'П-1' }, { f: 1120, name: 'posord', formula: 'a1120.ord', set: '5' });
  assert.deepEqual(diff, only({ changed: ['4010: up=4001 ord=1 t=1120 val=П-1 => 4010: up=4001 ord=1 t=1120 val=5'] }));
});
