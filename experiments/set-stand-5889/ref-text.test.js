'use strict';
// Характеризация SET (issue #5889, тест 4; ловушка 2): SET на колонке-ссылке.
// main: число — id записи справочника; текст режется регулярным выражением [а-яА-Яa-zA-Z0-9\s]+
// на куски, каждый ищется по значению (без учёта регистра — сравнивает MySQL) или создаётся.
// io: ссылка только по id — текст подставляется в SQL как есть и вызов падает ошибкой SQL;
// неверный id записывается как висячая ссылка.
const assert = require('node:assert/strict');
const { run, only, byCore, stand, EXECUTE, NOTHING } = require('./lib.js');

const SQL_ERROR = /Couldn't execute query/;
const refQ = (f, set, from) => ({ id: 7000, name: 'q', params: EXECUTE,
  cols: [{ f: 1100, name: 'order', from }, { f, name: 'cl', set }] });
const client = (set, from) => run([refQ(1132, set, from)]);
const tags = (set, from) => run([refQ(1142, set, from)]);
// у io любой текст в SET ссылки — ошибка SQL, база не меняется
async function textCase(r, mainDiff) {
  const { res, diff } = await r;
  assert.deepEqual(diff, byCore({ main: mainDiff, io: NOTHING }));
  if (byCore({ main: false, io: true })) assert.match(res.text, SQL_ERROR);
}

stand('текст: найдено по значению — ссылка на существующую запись', () =>
  textCase(client("'Бета'", 'З-2'), only({ added: ['#1: up=4101 ord=1 t=3003 val=1132'] })));

stand('текст: поиск без учёта регистра', () =>
  textCase(client("'бета'", 'З-2'), only({ added: ['#1: up=4101 ord=1 t=3003 val=1132'] })));

stand('текст: новое значение создаётся один раз на все строки', () =>
  textCase(client("'Гамма'"), only({
    added: ['#1: up=1 ord=1 t=1130 val=Гамма', '#2: up=4101 ord=1 t=#1 val=1132'],
    changed: [
      '4004: up=4001 ord=5 t=3001 val=1132 => 4004: up=4001 ord=5 t=#1 val=1132',
      '4204: up=4201 ord=5 t=3003 val=1132 => 4204: up=4201 ord=5 t=#1 val=1132',
    ],
  })));

// Пробел входит в класс символов: несколько слов через пробел — одно значение, не мультиссылка
stand('текст: слова через пробел — одно значение', () =>
  textCase(client("'Гамма Дельта'", 'З-2'), only({
    added: ['#1: up=1 ord=1 t=1130 val=Гамма Дельта', '#2: up=4101 ord=1 t=#1 val=1132'],
  })));

// ё, дефис, точка не входят в класс символов — значение режется на куски; у НЕ-мультиссылки
// создаются все куски и по строке-ссылке на каждый
stand('текст: «Берёза» на не-мультиссылке — два значения «Бер», «за» и две ссылки', () =>
  textCase(client("'Берёза'", 'З-2'), only({ added: [
    '#1: up=1 ord=1 t=1130 val=Бер', '#2: up=1 ord=1 t=1130 val=за',
    '#3: up=4101 ord=1 t=#1 val=1132', '#4: up=4101 ord=1 t=#2 val=1132',
  ] })));

stand('текст: «Санкт-Петербург» — два значения и две ссылки', () =>
  textCase(client("'Санкт-Петербург'", 'З-2'), only({ added: [
    '#1: up=1 ord=1 t=1130 val=Санкт', '#2: up=1 ord=1 t=1130 val=Петербург',
    '#3: up=4101 ord=1 t=#1 val=1132', '#4: up=4101 ord=1 t=#2 val=1132',
  ] })));

stand('мультиссылка: «срочно опт» — одно новое значение, не две метки', () =>
  textCase(tags("'срочно опт'", 'З-1'), only({
    added: ['#1: up=1 ord=1 t=1140 val=срочно опт', '#2: up=4001 ord=1 t=#1 val=1142'],
  })));

stand('мультиссылка с меткой: существующая ссылка перенацеливается, а не дописывается', () =>
  textCase(tags("'опт новая'", 'З-2'), only({
    added: ['#1: up=1 ord=1 t=1140 val=опт новая'],
    changed: ['4104: up=4101 ord=6 t=3101 val=1142 => 4104: up=4101 ord=6 t=#1 val=1142'],
  })));

stand('число: id существующей записи — ссылка', async () => {
  const { diff } = await client('3003', 'З-2');
  assert.deepEqual(diff, only({ added: ['#1: up=4101 ord=1 t=3003 val=1132'] }));
});

// main: неверный id в превью помечается «invalid», а применение падает ошибкой SQL (пустой t);
// io: записывает ссылку на несуществующую запись
stand('неверный id, ссылки нет: main — ошибка SQL, io — висячая ссылка', async () => {
  const { res, diff } = await client("'999999'", 'З-2');
  assert.deepEqual(diff, byCore({ main: NOTHING, io: only({ added: ['#1: up=4101 ord=1 t=999999 val=1132'] }) }));
  if (byCore({ main: true, io: false })) assert.match(res.text, SQL_ERROR);
});

stand('неверный id, ссылка есть: main — ошибка SQL, io — ссылка перенацелена в никуда', async () => {
  const { res, diff } = await client("'999999'", 'З-1');
  assert.deepEqual(diff, byCore({ main: NOTHING,
    io: only({ changed: ['4004: up=4001 ord=5 t=3001 val=1132 => 4004: up=4001 ord=5 t=999999 val=1132'] }) }));
  if (byCore({ main: true, io: false })) assert.match(res.text, SQL_ERROR);
});
