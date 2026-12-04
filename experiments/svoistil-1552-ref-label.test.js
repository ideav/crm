// СвойСтиль (ideav/python2node#1552): значение ссылки с запятой в подписи приходит из API как «Офис&comma; смарт-кэжуал».
// Таблица рабочих мест (SS.table) показывает подпись с запятой, а не служебное «&comma;».
// rules: none (defect #5915)
// задача: python2node#1552
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function loadSS() {
  const noop = () => {};
  const el = () => ({ appendChild: noop, addEventListener: noop, classList: { add: noop, remove: noop, toggle: noop }, style: {}, setAttribute: noop, querySelector: () => null, querySelectorAll: () => [] });
  const document = { getElementById: () => null, createElement: el, querySelector: () => null, querySelectorAll: () => [], addEventListener: noop, body: el(), head: el(), readyState: 'complete' };
  const window = { location: { pathname: '/db1341756924wan/x', search: '' }, addEventListener: noop, localStorage: { getItem: () => null, setItem: noop } };
  /* как в браузере: глобальный объект — это window */
  Object.assign(window, { document, atob: (s) => Buffer.from(s, 'base64').toString('binary'), console, setTimeout, clearTimeout, localStorage: window.localStorage });
  window.window = window;
  const ctx = vm.createContext(window);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../download/db1341756924wan/js/ss-core.js'), 'utf8'), ctx);
  return ctx.SS;
}

test('SS.table: подпись ссылки показывается с запятой, без «&comma;»', () => {
  const SS = loadSS();
  const box = { innerHTML: '' };
  SS.table(box, { rows: [{ f: { 'Повод': 'Офис&comma; смарт-кэжуал', 'Посыл': 'Забота&comma; опека' } }], columns: [{ label: 'Повод', key: 'Повод' }, { label: 'Посыл', key: 'Посыл' }] });
  assert.ok(box.innerHTML.includes('Офис, смарт-кэжуал'), box.innerHTML);
  assert.ok(!box.innerHTML.includes('&amp;comma;') && !box.innerHTML.includes('&comma;'), box.innerHTML);
});
