// Мерка к backlogram#1057: страница решения /solutions/<адрес> открывается только при наличии
// templates/solutions/<адрес>.html (переходник на общий solution.html). Без него ядро отдаёт
// страницу базы (info.html) — так открывались sed и procure.
// rules: none (defect backlogram#1057)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const scripts = path.join(root, 'docs', 'scripts');
const tdir = path.join(root, 'templates', 'solutions');

// все адреса решений, известные репозиторию: исходники карточек и демо-блоки
const slugs = new Set();
for (const f of fs.readdirSync(scripts)) {
  if (!/^solutions-bl\d+(-cards|-demo)\.json$/.test(f)) continue;
  for (const c of JSON.parse(fs.readFileSync(path.join(scripts, f), 'utf8'))) if (c.slug) slugs.add(c.slug);
}
assert(slugs.has('sed') && slugs.has('procure'), 'исходники карточек sed и procure есть в репо');
assert(slugs.size >= 36, 'адресов решений: ' + slugs.size);

const missing = [];
for (const s of slugs) {
  const f = path.join(tdir, s + '.html');
  if (!fs.existsSync(f)) { missing.push(s); continue; }
  assert(/<!--\s*File:\s*solution\s*-->/.test(fs.readFileSync(f, 'utf8')), s + '.html встраивает общий solution.html');
}
assert.deepStrictEqual(missing, [], 'нет переходника templates/solutions/<адрес>.html для: ' + missing.join(', '));

// новые карточки: ссылки отрасли и «Надстройка над» заполнены, как у остальных решений
for (const c of JSON.parse(fs.readFileSync(path.join(scripts, 'solutions-bl1057-cards.json'), 'utf8'))) {
  assert(c.industry_ids.length > 0 && c.platform_ids.length > 0, c.slug + ': отрасли и системы заданы');
}
console.log('ok: переходники для ' + slugs.size + ' адресов');
