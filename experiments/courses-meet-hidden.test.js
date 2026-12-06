// Видеовстречи портала курсов (ideav/courses#200) выложены без сервера Jitsi: кнопка «Встречи»
// показывается только при LMS.meet = true (флаг в templates/courses/info.html и download/courses/core.html).
// Поведение проверяется отрисовкой A.views.map (map.js) на поддельном DOM.
// rules: none (defect #5936)
// Run with: node experiments/courses-meet-hidden.test.js
const assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const file = path.join(__dirname, '..', 'download', 'courses', 'js', 'map.js');

function node(tag) {
  return { tag, attrs: {}, children: [], text: '', setAttribute(k, v) { this.attrs[k] = String(v); }, appendChild(c) { this.children.push(c); return c; },
    addEventListener() {}, set textContent(v) { this.text = String(v); this.children = []; }, get textContent() { return this.text + this.children.map((c) => c.textContent).join(''); } };
}
function all(n, pred, out = []) { if (pred(n)) out.push(n); (n.children || []).forEach((c) => all(c, pred, out)); return out; }

function renderMap(meet) {
  const A = { views: {}, isGuest: () => false, loginButtons: () => [], refId: (v) => String(v), route() {},
    el(tag, attrs, kids) {
      const e = node(tag);
      Object.keys(attrs || {}).forEach((k) => { const v = attrs[k]; if (v == null || v === false) return; if (k === 'text') e.textContent = v; else if (k.slice(0, 2) !== 'on') e.setAttribute(k, v); });
      [].concat(kids == null ? [] : kids).forEach((c) => { if (c != null && c !== false) e.appendChild(typeof c === 'string' ? Object.assign(node('#text'), { text: c }) : c); });
      return e;
    } };
  const course = { code: 'adept', title: 'Адепт', price: 9900, lessons: [] };
  A.data = { course: () => course, myCourses: () => [course], hasAccess: () => true, progress: {}, isDone: () => false, requests: [], firstOpen: () => null };
  const ctx = { console, Number, encodeURIComponent, setTimeout, sessionStorage: { getItem() {}, setItem() {} }, location: { search: '' } };
  ctx.window = ctx; ctx.LMSApp = A; if (meet !== undefined) ctx.LMS = { meet };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: 'map.js' });
  const root = node('main');
  A.views.map(root);
  return all(root, (n) => /^#\/meet\//.test(n.attrs.href || '')).length;
}

assert.strictEqual(renderMap(undefined), 0, 'без флага кнопки «Встречи» нет');
assert.strictEqual(renderMap(false), 0, 'LMS.meet = false — кнопки нет');
assert.strictEqual(renderMap(true), 1, 'LMS.meet = true — кнопка есть у курса с доступом');
console.log('ok');
