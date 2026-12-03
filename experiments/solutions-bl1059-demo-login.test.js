// Мерка к backlogram#1059: на странице решения клик по логину или паролю демо-учётки входит в демо-базу
// и открывает её во вкладке с именем базы (одна вкладка на базу); пароль при этом копируется в буфер.
// Рядом с заголовком «Демо» — короткая подсказка про это поведение.
// rules: none (defect #1059)
const assert = require('assert');
const path = require('path');
const C = require(path.join(__dirname, '..', 'download', 'solutions', 'app.js'));

// имя базы — первый сегмент пути демо-ссылки
assert.strictEqual(C.demoDb('https://ideav.ru/onboard/'), 'onboard');
assert.strictEqual(C.demoDb('https://ideav.ru/toir/#/main'), 'toir');
assert.strictEqual(C.demoDb('https://ideav.ru/'), '');
assert.strictEqual(C.demoDb('javascript:alert(1)'), '');
assert.strictEqual(C.demoDb(''), '');

const s = C.normalize({ id: '561', 'Решение': 'Онбординг', 'Опубликовано': '1',
  'Демо ссылка': 'https://ideav.ru/onboard/', 'Демо учётки': 'hr / Demo-0001 — HR\nguest — просмотр' });

// учётка с паролем: POST на /<база>/auth той же площадки, вкладка = имя базы, после входа — демо-страница
assert.deepStrictEqual(C.demoLogin(s, s.demoAccounts[0]), {
  action: 'https://ideav.ru/onboard/auth', target: 'onboard',
  fields: { login: 'hr', pwd: 'Demo-0001', uri: '/onboard/' }
});
// гостевая без пароля — просто демо-ссылка в той же именованной вкладке
assert.deepStrictEqual(C.demoLogin(s, s.demoAccounts[1]), { href: 'https://ideav.ru/onboard/', target: 'onboard' });

// клик: пароль уходит в буфер, форма входа отправляется в вкладку базы
function fakeDoc() {
  const made = [];
  return {
    made,
    body: { appendChild(n) { n.parent = this; }, removeChild(n) { n.removed = true; } },
    createElement(tag) {
      const n = { tag, children: [], appendChild(c) { this.children.push(c); }, submit() { this.submitted = true; } };
      made.push(n);
      return n;
    }
  };
}
const copied = [];
const opened = [];
const clip = (t) => copied.push(t);
const open = (u, t) => opened.push([u, t]);
let doc = fakeDoc();
C.demoGo(s, s.demoAccounts[0], { doc, clip, open });
assert.deepStrictEqual(copied, ['Demo-0001']);
const form = doc.made.find((n) => n.tag === 'form');
assert.ok(form && form.submitted, 'форма входа отправлена');
assert.strictEqual(form.method, 'post');
assert.strictEqual(form.action, 'https://ideav.ru/onboard/auth');
assert.strictEqual(form.target, 'onboard');
assert.deepStrictEqual(form.children.map((i) => [i.type, i.name, i.value]), [
  ['hidden', 'login', 'hr'], ['hidden', 'pwd', 'Demo-0001'], ['hidden', 'uri', '/onboard/']]);
assert.ok(form.removed, 'форма убрана со страницы после отправки');
assert.deepStrictEqual(opened, []);

// гость: копировать нечего, открывается демо-ссылка во вкладке базы
doc = fakeDoc();
copied.length = 0;
C.demoGo(s, s.demoAccounts[1], { doc, clip, open });
assert.deepStrictEqual(copied, []);
assert.deepStrictEqual(opened, [['https://ideav.ru/onboard/', 'onboard']]);
assert.strictEqual(doc.made.length, 0);

// разметка: строка учётки несёт её номер (клик по логину/паролю внутри), подсказка рядом с заголовком,
// ссылка на демо-копию открывается в той же вкладке базы
const html = C.demoHtml(s, '#/apply/561');
assert.ok(/<h2 class="sl-h2">Демо<\/h2><span class="sl-hint">[^<]+<\/span>/.test(html), html);
assert.ok(html.indexOf('<li class="sl-go" data-acc="0" tabindex="0" title="Войти в демо"><code>hr</code> / <code>Demo-0001</code>') > 0, html);
assert.ok(html.indexOf('<li class="sl-go" data-acc="1" tabindex="0" title="Войти в демо"><code>guest</code>') > 0, html);
assert.ok(html.indexOf('href="https://ideav.ru/onboard/" target="onboard"') > 0, html);
// без учёток подсказки нет
const none = C.demoHtml(C.normalize({ id: '4', 'Решение': 'X', 'Опубликовано': '1', 'Демо ссылка': 'https://ideav.ru/wfm/' }), '#');
assert.strictEqual(none.indexOf('sl-hint'), -1, none);

console.log('solutions-bl1059-demo-login: ok');
