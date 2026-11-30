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
    ctx.dbName = 'db5798';
    const calls = [];
    ctx.fetch = async (url, opts) => {
        calls.push({ url: url, method: (opts && opts.method) || 'GET', body: opts && opts.body });
        if (url.indexOf('check=1') !== -1)
            return { ok: true, json: async () => ({ id: 1, offline: true }) };
        return { ok: true, json: async () => ({ id: 1, offline: false }) };
    };
    const app = new ctx.__MainAppController();
    const box = stubBox();
    app.wireOfflineToggle(stubModal(box), 1);
    await new Promise(function (r) { setTimeout(r, 0); });

    assert.strictEqual(calls[0].url, '/db5798/_d_offline_ws/1?JSON&check=1',
        'on wire the state is read via check=1');
    assert.strictEqual(box.checked, true, 'checkbox painted from check=1 response');

    box.checked = true;
    box.listeners['change']();
    await new Promise(function (r) { setTimeout(r, 0); });
    let post = null;
    for (const c of calls)
        if (c.method === 'POST') post = c;
    assert.ok(post, 'toggle issues a POST');
    assert.strictEqual(post.url, '/db5798/_d_offline_ws/1?JSON', 'POST goes to _d_offline_ws/{id}?JSON');
    assert.ok(String(post.body).indexOf('_xsrf=xsrf-stub') !== -1, 'POST carries _xsrf');

    ctx.fetch = async () => ({ ok: true, json: async () => ({}) });
    box.checked = false;
    box.listeners['change']();
    await new Promise(function (r) { setTimeout(r, 0); });
    assert.strictEqual(box.checked, false, 'response without offline - box untouched');

    ctx.fetch = async () => { throw new Error('network down'); };
    box.checked = false;
    box.listeners['change']();
    await new Promise(function (r) { setTimeout(r, 0); });
    assert.strictEqual(box.checked, false, 'network failure - box untouched, no crash');

    console.log('OK - offline-ws-ui-5798');
}

run().catch(function (e) { console.error(e && e.stack ? e.stack : e); process.exit(1); });
