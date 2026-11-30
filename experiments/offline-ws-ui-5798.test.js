// crm#5798 offline checkbox in menu editor (js/main-app.js): on modal open the checkbox
// reads its state via _d_offline_ws?check=1, on toggle it POSTs _d_offline_ws and paints
// itself from the response. main-app.js is a browser file (not CommonJS): it is loaded
// into a vm context like in test-issue-2988-menu-edit-rights.js. Behavior is checked,
// not source text.
//
// Run with: node experiments/offline-ws-ui-5798.test.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function loadController() {
    const source = fs.readFileSync(path.join(__dirname, '../js/main-app.js'), 'utf8');
    const context = {
        console: { log: () => {}, error: () => {} },
        setTimeout: () => {},
        URLSearchParams: URLSearchParams,
        window: { xsrf: 'xsrf-stub', fetch: null },
        document: { addEventListener: () => {} },
    };
    context.fetch = null;
    vm.createContext(context);
    vm.runInContext(source + '\nglobalThis.__MainAppController = MainAppController;', context);
    return context;
}

function stubBox() {
    return { checked: false, listeners: {}, addEventListener(t, fn) { this.listeners[t] = fn; } };
}

function stubModal(box) {
    return { querySelector(sel) { return sel === '#modal-offline' ? box : null; } };
}

async function run() {
    const ctx = loadController();
    ctx.db = 'db5798';
    const errs = [];
    ctx.console = { log: () => {}, error: (m) => errs.push(String(m)) };
    const calls = [];
    ctx.fetch = async (url, opts) => {
        calls.push({ url: url, method: (opts && opts.method) || 'GET', body: opts && opts.body });
        const isCheck = calls.length === 1;
        return { ok: true, json: async () => (isCheck ? { id: 1, offline: true } : { id: 1, offline: false }) };
    };
    const app = new ctx.__MainAppController();
    const box = stubBox();
    app.wireOfflineToggle(stubModal(box), 1);
    await new Promise(function (r) { setTimeout(r, 0); });

    assert.strictEqual(calls[0].method, 'POST', 'state read is a POST (GET _d_* is always 403)');
    assert.strictEqual(calls[0].url, '/db5798/_d_offline_ws/1?JSON', 'POST goes to _d_offline_ws/{id}?JSON');
    assert.ok(String(calls[0].body).indexOf('check=1') !== -1, 'state read carries check=1');
    assert.ok(String(calls[0].body).indexOf('_xsrf=xsrf-stub') !== -1, 'state read carries _xsrf');
    assert.strictEqual(box.checked, true, 'checkbox painted from check response');

    box.checked = true;
    box.listeners['change']();
    await new Promise(function (r) { setTimeout(r, 0); });
    assert.ok(String(calls[1].body).indexOf('check=') === -1, 'toggle POST carries no check');
    assert.ok(String(calls[1].body).indexOf('_xsrf=xsrf-stub') !== -1, 'toggle POST carries _xsrf');
    assert.strictEqual(box.checked, false, 'checkbox painted from toggle response');

    // сбой ответа (нет offline в payload) — чекбокс откатывается, сбой не молчит
    ctx.fetch = async () => ({ ok: true, json: async () => ({}) });
    box.checked = true;
    box.listeners['change']();
    await new Promise(function (r) { setTimeout(r, 0); });
    assert.strictEqual(box.checked, true, 'bad payload - box reverted to previous state');
    assert.ok(errs.length > 0, 'bad payload - failure is logged, not silent');

    // сеть отвалилась — откат и лог, без падения
    ctx.fetch = async () => { throw new Error('network down'); };
    box.checked = false;
    box.listeners['change']();
    await new Promise(function (r) { setTimeout(r, 0); });
    assert.strictEqual(box.checked, false, 'network failure - box reverted, no crash');
    assert.ok(errs.length > 1, 'network failure - logged, not silent');

    console.log('OK - offline-ws-ui-5798');
}

run().catch(function (e) { console.error(e && e.stack ? e.stack : e); process.exit(1); });
