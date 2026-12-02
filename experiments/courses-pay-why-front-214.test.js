// ideav/courses#214: courses-pay.php, отказав из-за входа, возвращает на карту с причиной
// ?payfail=<код>&why=admin|login. Карта говорит, что делать: системный admin — войти своим
// пользователем; гость — войти. Без why — прежнее «Оплата не прошла».
// Поведение проверяется отрисовкой A.views.map (map.js) на поддельном DOM.
//
// Run with: node experiments/courses-pay-why-front-214.test.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const file = path.join(__dirname, '..', 'download', 'courses', 'js', 'map.js');

function node(tag) {
    return {
        tag, attrs: {}, children: [], text: '', listeners: {},
        setAttribute(k, v) { this.attrs[k] = String(v); },
        appendChild(c) { this.children.push(c); return c; },
        addEventListener(ev, fn) { this.listeners[ev] = fn; },
        set textContent(v) { this.text = String(v); this.children = []; },
        get textContent() { return this.text + this.children.map(c => c.textContent).join(''); },
    };
}
function all(n, pred, out = []) { if (pred(n)) out.push(n); (n.children || []).forEach(c => all(c, pred, out)); return out; }

function renderMap(search, guest) {
    const A = {
        views: {}, isGuest: () => guest, loginButtons: () => [Object.assign(node('button'), { text: 'Войти' })], refId: v => String(v), route() {},
        el(tag, attrs, kids) {
            const e = node(tag);
            Object.keys(attrs || {}).forEach(k => {
                const v = attrs[k];
                if (v == null || v === false) return;
                if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
                else if (k === 'text') e.textContent = v;
                else e.setAttribute(k, v);
            });
            [].concat(kids == null ? [] : kids).forEach(c => { if (c != null && c !== false) e.appendChild(typeof c === 'string' ? Object.assign(node('#text'), { text: c }) : c); });
            return e;
        },
    };
    const course = { code: 'adept', title: 'Адепт', price: 9900, lessons: [] };
    A.data = { course: c => (c === 'adept' ? course : null), myCourses: () => [], hasAccess: () => false, progress: {}, isDone: () => false, requests: [] };
    const ctx = { console, Number, encodeURIComponent, setTimeout, sessionStorage: { getItem() {}, setItem() {} }, location: { search } };
    ctx.window = ctx; ctx.LMSApp = A;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: 'map.js' });
    const root = node('main');
    A.views.map(root);
    return root;
}
const warn = root => all(root, n => /\bwarn\b/.test(n.attrs.class || ''))[0];

let failed = 0;
function t(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + e.message); } }

t('why=admin: объясняем, что платить надо своим пользователем, и даём вход', () => {
    const r = renderMap('?payfail=adept&why=admin', false);
    const w = warn(r);
    assert.ok(w, 'нет плашки');
    assert.ok(/admin/.test(w.textContent) && /сво(им|его) пользовател/.test(w.textContent), w.textContent);
    assert.ok(!/Оплата не прошла/.test(w.textContent), w.textContent);
    assert.ok(all(w, n => n.tag === 'button').length > 0, 'в плашке нет кнопок входа');
});
t('why=login: просим войти, кнопки входа в плашке', () => {
    const w = warn(renderMap('?payfail=adept&why=login', true));
    assert.ok(w && /Войдите/.test(w.textContent) && /Адепт/.test(w.textContent), w && w.textContent);
    assert.ok(all(w, n => n.tag === 'button').length > 0, 'в плашке нет кнопок входа');
});
t('без why — прежнее «Оплата не прошла»', () => {
    const w = warn(renderMap('?payfail=adept', false));
    assert.ok(w && /Оплата не прошла/.test(w.textContent), w && w.textContent);
});

if (failed) { console.log(failed + ' FAIL'); process.exitCode = 1; } else console.log('OK');
