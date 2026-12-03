'use strict';
// Замер (issue #5889, тест 17): 1000 новых подчинённых записей с реквизитом одним вызовом —
// базис для создания связанных записей. Утверждает только результат; время печатает.
const assert = require('node:assert/strict');
const { reset, call, sqlRun, stand, EXECUTE, CORE } = require('./lib.js');

stand('1000 подчинённых с реквизитом одним вызовом', async () => {
  const rows = [];
  for (let i = 0; i < 1000; i++) rows.push(`(${20000 + i}, 1, ${10 + i}, 1100, 'Б-${i}')`);
  reset(`INSERT INTO setlab (id, up, ord, t, val) VALUES ${rows.join(',')};`,
    { id: 7000, name: 'q', params: EXECUTE, cols: [
      { f: 1100, name: 'order', from: 'Б-%' }, { f: 1120, name: 'pos', set: "'П'" }, { f: 1123, name: 'qty', set: "'1'" }] });
  const t0 = Date.now();
  const res = await call('report/7000?JSON_KV');
  const ms = Date.now() - t0;
  assert.equal(res.status, 200);
  const counts = sqlRun('SELECT t, COUNT(*) FROM setlab WHERE up >= 9001 OR (up BETWEEN 20000 AND 20999) GROUP BY t ORDER BY t;');
  assert.equal(counts.trim(), '1120\t1000\n1123\t1000');
  console.log(`# замер ${CORE}: 1000 подчинённых + 1000 реквизитов — ${ms} мс`);
});
