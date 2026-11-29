// Экран базы не может называться как действие ядра (bl#976).
// rules: none (defect #5811)
// Ядро сначала разбирает /<база>/<действие> своим switch в index.php (case "journal", "confirm" …),
// и шаблон templates/<база>/<действие>.html с тем же именем не показывается никогда.
// Так пропали экраны mdm/dispatch/visitors/dataprep «journal» и grc «confirm».
// Запуск: node experiments/template-action-collision-976.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
// Шаблоны, которые намеренно подменяют стандартную страницу ядра.
const ALLOWED = new Set(['main', 'info']);

function coreActions(src) {
  const acts = new Set();
  const re = /^\s*case\s+"([a-z_][a-z0-9_]*)"\s*:/gm;
  let m;
  while ((m = re.exec(src))) acts.add(m[1]);
  return acts;
}

function screens(dir) {
  const out = [];
  for (const db of fs.readdirSync(dir)) {
    const d = path.join(dir, db);
    if (!fs.statSync(d).isDirectory()) continue;
    for (const f of fs.readdirSync(d)) {
      const m = /^([a-z_][a-z0-9_]*)\.html$/.exec(f);
      if (m && !ALLOWED.has(m[1])) out.push({ db, name: m[1] });
    }
  }
  return out;
}

// Самопроверка разбора: на заведомо известных действиях ядра.
const acts = coreActions(fs.readFileSync(path.join(root, 'index.php'), 'utf8'));
assert.ok(acts.has('journal') && acts.has('confirm') && acts.has('edit_obj'), 'разбор case "…" в index.php не нашёл известных действий');
const bad = screens(path.join(root, 'templates'))
  .filter(s => acts.has(s.name))
  .map(s => `templates/${s.db}/${s.name}.html`);
assert.deepStrictEqual(bad, [], 'экран совпадает с действием ядра и не откроется: ' + bad.join(', '));
console.log('ok: ' + acts.size + ' действий ядра, коллизий экранов нет');
