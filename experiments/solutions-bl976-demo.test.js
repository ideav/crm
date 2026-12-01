// Мерка к backlogram#976: на странице решения — блок «Демо»: кнопка «Открыть демо» на демо-базу
// и 1–2 демо-учётки («логин / пароль — роль»); у решений без публичных учёток — «доступ по заявке».
// rules: none (defect #976)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const C = require(path.join(root, 'download', 'solutions', 'app.js'));

// разбор учёток из колонки «Демо учётки»: «логин / пароль — роль»
assert.deepStrictEqual(C.demoAccounts('hr / Demo-0001 — HR по адаптации\nnewbie / Demo-0002 — Новичок'), [
  { login: 'hr', pass: 'Demo-0001', role: 'HR по адаптации' },
  { login: 'newbie', pass: 'Demo-0002', role: 'Новичок' }
]);
// роль может содержать тире и скобки, пароль — до первого « — »; без роли пусто; мусорные строки отбрасываются
assert.deepStrictEqual(C.demoAccounts('a / p1 — Мастер — цех №2 (Ковалёв Д. С.)\nb / p2\nмусор без дроби\nx / p3 — роль')[0],
  { login: 'a', pass: 'p1', role: 'Мастер — цех №2 (Ковалёв Д. С.)' });
assert.deepStrictEqual(C.demoAccounts('b / p2')[0], { login: 'b', pass: 'p2', role: '' });
assert.deepStrictEqual(C.demoAccounts('мусор без дроби'), []);
assert.deepStrictEqual(C.demoAccounts(''), []);
assert.deepStrictEqual(C.demoAccounts(null), []);
// пароль с пробелом не рвётся, если « — » дальше
assert.deepStrictEqual(C.demoAccounts('u / dva slova — роль')[0], { login: 'u', pass: 'dva slova', role: 'роль' });
// backlogram#1056: гостевая учётка без пароля — «логин — роль», без дроби; мусор по-прежнему отбрасывается
assert.deepStrictEqual(C.demoAccounts('guest — весь сервис на просмотр, без права правки')[0],
  { login: 'guest', pass: '', role: 'весь сервис на просмотр, без права правки' });
assert.deepStrictEqual(C.demoAccounts('мусор без дроби и без роли'), []);
assert.deepStrictEqual(C.demoAccounts('guest — вход на просмотр\nhr / p — HR')[1],
  { login: 'hr', pass: 'p', role: 'HR' });

const s = C.normalize({
  id: '561', 'Решение': 'Онбординг', 'Опубликовано': '1', 'Адрес': 'onboarding',
  'Демо ссылка': 'https://ideav.ru/onboard/', 'Демо учётки': 'hr / Demo-0001 — HR по адаптации'
});
assert.strictEqual(s.demo, 'https://ideav.ru/onboard/');
assert.strictEqual(s.demoAccounts.length, 1);

// блок «Демо»: кнопка «Открыть демо», учётки моноширинно, роль в конце; всё из базы экранируется
const html = C.demoHtml(s, '#/apply/561');
assert.ok(html.indexOf('<section class="sl-demo">') === 0, html);
assert.ok(html.indexOf('href="https://ideav.ru/onboard/"') > 0, html);
assert.ok(html.indexOf('Открыть демо') < 0, 'кнопка «Открыть демо» только в шапке, в блоке не дублируется');
assert.ok(html.indexOf('<code>hr</code> / <code>Demo-0001</code> — HR по адаптации') > 0, html);
// гостевая учётка без пароля: логин кодом, «вход без пароля», без второго кода
const g = C.normalize({ id: '7', 'Решение': 'X', 'Опубликовано': '1', 'Адрес': 'x',
  'Демо ссылка': 'https://ideav.ru/x/', 'Демо учётки': 'guest — весь сервис на просмотр, без права правки' });
const ghtml = C.demoHtml(g, '#/apply/7');
assert.ok(ghtml.indexOf('<code>guest</code> — вход без пароля — весь сервис на просмотр, без права правки') > 0, ghtml);
assert.ok(ghtml.indexOf('оставьте заявку') < 0, 'есть публичная гостевая учётка — «доступ по заявке» не показываем');
const evil = C.normalize({ id: '2', 'Решение': 'X', 'Опубликовано': '1', 'Демо ссылка': 'https://ideav.ru/x/',
  'Демо учётки': 'a / p — <b>роль</b>' });
assert.ok(C.demoHtml(evil, '#').indexOf('&lt;b&gt;роль&lt;/b&gt;') > 0);
// не-http «демо-ссылка» и мусор в учётках не ломают страницу
const dirty = C.normalize({ id: '3', 'Решение': 'X', 'Опубликовано': '1', 'Демо ссылка': 'javascript:alert(1)',
  'Демо учётки': 'мусор\nok / p — роль' });
assert.strictEqual(dirty.demo, '');
assert.strictEqual(C.demoHtml(dirty, '#'), '');
assert.strictEqual(dirty.demoAccounts.length, 1);

// без публичных учёток — «доступ по заявке» со ссылкой на заявку этого решения
const ask = C.demoHtml(C.normalize({ id: '4', 'Решение': 'X', 'Опубликовано': '1', 'Демо ссылка': 'https://ideav.ru/wfm/' }), '#/apply/4');
assert.ok(ask.indexOf('href="https://ideav.ru/wfm/"') > 0, ask);
assert.ok(ask.indexOf('href="#/apply/4">оставьте заявку') > 0, ask);
assert.ok(ask.indexOf('<code>') < 0, 'учёток нет — кодов нет');

// при «Демо скоро» блока нет: шапка показывает «Демо скоро», учётки не светим
assert.strictEqual(C.demoHtml(C.normalize({ id: '6', 'Решение': 'X', 'Опубликовано': '1', 'Демо ссылка': 'https://ideav.ru/x/', 'Демо скоро': '1', 'Демо учётки': 'a / p — r' }), '#'), '');

// без демо-ссылки блока нет вовсе
assert.strictEqual(C.demoHtml(C.normalize({ id: '5', 'Решение': 'X', 'Опубликовано': '1' }), '#'), '');

// контракт данных: solutions-bl976-demo.json — 34 карточки, паролей в репозитории нет
const j = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'scripts', 'solutions-bl976-demo.json'), 'utf8'));
assert.strictEqual(j.length, 34, 'карточек с демо: 34 (все базы backlogram#976)');
const slugs = new Set(j.map(c => c.slug));
assert.strictEqual(slugs.size, 34, 'адреса карточек не повторяются');
for (const c of j) {
  assert.ok(/^[a-z0-9][a-z0-9-]{0,60}$/.test(c.slug), 'slug ' + c.slug);
  assert.ok(/^[a-z0-9][a-z0-9-]{0,60}$/.test(c.db), 'db ' + c.db);
  assert.strictEqual(c.url, 'https://ideav.ru/' + c.db + '/', c.slug);
  assert.ok(Array.isArray(c.accounts) && c.accounts.length <= 2, 'учёток не больше двух: ' + c.slug);
  for (const a of c.accounts) {
    assert.deepStrictEqual(Object.keys(a).sort(), ['login', 'role'], 'в карточке ' + c.slug + ' только логин и роль — паролей в репозитории нет');
    assert.ok(/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(a.login), 'login ' + a.login);
    assert.ok(a.role.length >= 2 && a.role.length <= 60, 'role ' + a.role);
  }
}
assert.strictEqual(j.filter(c => c.slug === 'club')[0].db, 'netclub', 'карточка клуба живёт в базе netclub');
assert.strictEqual(j.filter(c => c.accounts.length).length, 21, 'карточек с публичными учётками');
assert.strictEqual(j.filter(c => c.accounts.length === 0).length, 13, 'карточек «доступ по заявке»');

// локально: у каждого логина карточки есть пароль в локальном файле базы (в CI файлов нет — пропускается)
const pwDir = 'C:/Users/Al/demo-accounts';
if (fs.existsSync(pwDir)) {
  const L = require(path.join(root, 'docs', 'scripts', 'solutions-bl976-demo.cjs'));
  const self = fs.readFileSync(__filename, 'utf8');
  for (const c of j) for (const a of c.accounts) {
    const map = L.readPasswords(pwDir, c.db);
    assert.ok(self.indexOf(map[a.login]) < 0, 'в тесте настоящий пароль ' + c.db + '/' + a.login + ' — репозиторий публичный');
    assert.ok(map[a.login], c.slug + ': логин ' + a.login + ' есть в ' + c.db + '.txt');
    assert.ok(!/[\s;']/.test(map[a.login]), 'пароль без пробелов и служебных символов: ' + c.db + '/' + a.login);
  }
  // файл паролей не должен попасть в репозиторий ни при каком раскладе
  assert.ok(!fs.existsSync(path.join(root, 'docs', 'scripts', 'solutions-bl976-demo.pw.json')), 'файла паролей в репо нет');
}
console.log('solutions-bl976-demo: ok');
