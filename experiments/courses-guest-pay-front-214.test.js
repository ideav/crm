// ideav/courses#214: гость платит без регистрации. На карте курсов и на странице курса у гостя —
// кнопка «Оплатить … без регистрации», она раскрывает форму: почта, телефон (по желанию), согласие,
// капча. Отправка — POST /courses-pay.php; ответ {redirect} уводит на оплату, {error:'exists'} просит
// войти (кнопки входа), прочие ошибки — сообщение. Без почты, согласия или капчи запрос не уходит.
// Поведение проверяется отрисовкой A.views.map и A.views.course (map.js + catalog.js) на поддельном DOM.
//
// Run with: node experiments/courses-guest-pay-front-214.test.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const dir = path.join(__dirname, '..', 'download', 'courses', 'js');

function node(tag) {
    return {
        tag, attrs: {}, children: [], text: '', listeners: {}, value: '', checked: false, style: {},
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return this.attrs[k]; },
        appendChild(c) { this.children.push(c); return c; },
        addEventListener(ev, fn) { this.listeners[ev] = fn; },
        set textContent(v) { this.text = String(v); this.children = []; },
        get textContent() { return this.text + this.children.map(c => c.textContent).join(''); },
    };
}
function all(n, pred, out = []) { if (pred(n)) out.push(n); (n.children || []).forEach(c => all(c, pred, out)); return out; }
const tick = () => new Promise(r => setTimeout(r, 0));

function setup({ answer } = {}) {
    const sent = [];
    const ctx = { console, Promise, Number, encodeURIComponent, setTimeout, location: { search: '', href: '' }, history: { replaceState() {} } };
    const document = { createElement: node, head: node('head') };
    ctx.document = document;
    ctx.FormData = function () { this.f = {}; this.append = (k, v) => { this.f[k] = v; }; };
    ctx.fetch = (url, opts) => { sent.push({ url, opts }); return Promise.resolve({ json: () => Promise.resolve(answer || {}) }); };
    ctx.smartCaptcha = { render(el, o) { ctx.__captcha = o; return 1; }, reset() {} };
    const A = {
        views: {}, isGuest: () => true, loginButtons: () => [Object.assign(node('button'), { text: 'Войти' })], refId: v => String(v), route() {},
        priceText: c => c.price + ' ₽', goal() {},
        el(tag, attrs, kids) {
            const e = node(tag);
            Object.keys(attrs || {}).forEach(k => {
                const v = attrs[k];
                if (v == null || v === false) return;
                if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
                else if (k === 'text') e.textContent = v;
                else e.setAttribute(k, v === true ? '' : v);
            });
            [].concat(kids == null ? [] : kids).forEach(c => { if (c != null && c !== false) e.appendChild(typeof c === 'string' ? Object.assign(node('#text'), { text: c }) : c); });
            return e;
        },
    };
    const course = { code: 'adept', title: 'Адепт', free: false, price: 9900, payUrl: '', lessons: [{ id: '1-1', title: 'урок' }] };
    A.data = {
        uid: '', requests: [], progress: {}, PROMO_MSG: {}, requestNote: '', course: c => (c === 'adept' ? course : null), catalogList: () => [course],
        hasAccess: () => false, firstOpen: () => null, isDone: () => false, myCourses: () => [course], courseManifest: () => Promise.reject(new Error('нет')),
    };
    ctx.window = ctx; ctx.LMSApp = A;
    vm.createContext(ctx);
    for (const f of ['map.js', 'catalog.js']) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx, { filename: f });
    return { A, ctx, sent };
}
const byText = (root, tag, re) => all(root, n => n.tag === tag && re.test(n.textContent))[0];

async function openForm(view, opts) {
    const s = setup(opts);
    const root = node('main');
    if (view === 'map') s.A.views.map(root); else s.A.views.course(root, 'adept');
    const open = byText(root, 'button', /без регистрации/);
    assert.ok(open, 'нет кнопки «Оплатить без регистрации»: ' + root.textContent.slice(0, 300));
    open.listeners.click();
    const email = all(root, n => n.tag === 'input' && n.attrs.type === 'email')[0];
    const phone = all(root, n => n.tag === 'input' && n.attrs.type === 'tel')[0];
    const agree = all(root, n => n.tag === 'input' && n.attrs.type === 'checkbox')[0];
    const pay = byText(root, 'button', /^Оплатить(?!.*без регистрации)/);
    assert.ok(email && phone && agree && pay, 'в форме нет почты/телефона/согласия/кнопки');
    return Object.assign(s, { root, email, phone, agree, pay });
}

let failed = 0;
async function t(name, fn) { try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + e.message); } }

(async () => {
    for (const view of ['map', 'course']) {
        await t(view + ': форма гостя уводит на оплату по ответу redirect', async () => {
            const f = await openForm(view, { answer: { redirect: 'https://merch.securepaytb.ru/order/?uuid=1' } });
            f.email.value = 'a@b.ru'; f.phone.value = '+79120000000'; f.agree.checked = true;
            f.ctx.__captcha.callback('TOKEN');
            f.pay.listeners.click();
            await tick(); await tick();
            assert.strictEqual(f.sent.length, 1, 'запрос не ушёл');
            assert.strictEqual(f.sent[0].url, '/courses-pay.php');
            assert.strictEqual(f.sent[0].opts.method, 'POST');
            assert.deepStrictEqual(f.sent[0].opts.body.f, { course: 'adept', email: 'a@b.ru', phone: '+79120000000', agree: '1', 'smart-token': 'TOKEN' });
            assert.strictEqual(f.ctx.location.href, 'https://merch.securepaytb.ru/order/?uuid=1');
        });
    }
    await t('без согласия или капчи запрос не уходит', async () => {
        const f = await openForm('map', {});
        f.email.value = 'a@b.ru';
        f.pay.listeners.click(); await tick();
        f.agree.checked = true;
        f.pay.listeners.click(); await tick();
        assert.strictEqual(f.sent.length, 0, 'запрос ушёл без согласия/капчи');
    });
    await t('почта уже зарегистрирована: просим войти, кнопки входа', async () => {
        const f = await openForm('course', { answer: { error: 'exists' } });
        f.email.value = 'old@b.ru'; f.agree.checked = true; f.ctx.__captcha.callback('TOKEN');
        f.pay.listeners.click(); await tick(); await tick();
        assert.ok(/уже зарегистрирована/.test(f.root.textContent), f.root.textContent.slice(-300));
        assert.ok(all(f.root, n => n.tag === 'button' && n.text === 'Войти').length >= 2, 'нет кнопок входа после exists');
        assert.strictEqual(f.ctx.location.href, '');
    });
    if (failed) { console.log(failed + ' FAIL'); process.exitCode = 1; } else console.log('OK');
})();
