// backlogram#1060: ссылка «← Каталог» на карточке решения — серый 14px текст без фона,
// на странице её не замечают. Должна быть заметной плашкой: фон, отступы, акцентный цвет,
// жирное начертание. Шаблоны обязаны подключать версию app.css с плашкой: ассет отдаётся
// с immutable-кешем, правка без бампа ?v до посетителя не доходит (#5441).
// rules: none (defect #1060) — backlogram#1060
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'download', 'solutions', 'app.css'), 'utf8');
const rule = css.match(/\.sl-back\{[^}]*\}/);
assert.ok(rule, 'нет правила .sl-back в app.css');
assert.ok(/background:\s*var\(--sl-soft\)/.test(rule[0]), '.sl-back без фона — серый текст никто не замечает: ' + rule[0]);
assert.ok(/padding:/.test(rule[0]), '.sl-back без отступов — не плашка: ' + rule[0]);
assert.ok(/--sl-acc/.test(rule[0]) && !/color:\s*var\(--sl-mut\)/.test(rule[0]), '.sl-back должен быть акцентного цвета, не mut: ' + rule[0]);
assert.ok(/font-weight:\s*[67]00/.test(rule[0]), '.sl-back без жирного начертания: ' + rule[0]);
assert.ok(/\.sl-back:hover\{/.test(css), 'у .sl-back нет отклика на наведение');

// обе страницы портала подключают обновлённый css (app.js не менялся — остаётся ?v=13)
for (const name of ['catalog.html', 'solution.html']) {
  const tpl = fs.readFileSync(path.join(__dirname, '..', 'templates', 'solutions', name), 'utf8');
  assert.ok(/app\.css\?v=12"/.test(tpl), name + ' подключает старый app.css — правка не дойдёт до посетителя (immutable-кеш)');
}
console.log('solutions-bl1060-backlink: ok');
