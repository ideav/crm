/* SED: слой данных и общие компоненты рабочих мест. Контекст из data-атрибутов шаблона. */
(function (global) {
    'use strict';
    var W = global.Sed = { ctx: {} };

    var host = document.getElementById('sed-app');
    var ds = host ? host.dataset : {};
    W.ctx = {
        db: ds.db || location.pathname.split('/')[1],
        xsrf: ds.xsrf || '',
        user: ds.user || '',
        role: ds.role || '',
        screen: ds.screen || ''
    };

    W.url = function (p) { return '/' + W.ctx.db + '/' + p; };

    W.get = function (p) {
        return fetch(W.url(p), { credentials: 'same-origin' }).then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + p);
            return r.json();
        });
    };
    /* мягкое чтение: закрытая ролью таблица — пустой список, не ошибка экрана (#5786) */
    W.soft = function (p) {
        return fetch(W.url(p), { credentials: 'same-origin' }).then(function (r) {
            return r.ok ? r.json() : [];
        }).then(function (j) { return Array.isArray(j) ? j : []; }).catch(function () { return []; });
    };
    W.post = function (p, body) {
        body = body || {};
        body._xsrf = W.ctx.xsrf;
        return fetch(W.url(p), {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        }).then(function (r) {
            return r.json().then(function (j) { return { status: r.status, body: j }; });
        });
    };
    W.set = function (id, fields) { return W.post('/_m_set/' + id + '?JSON', { fields: fields }); };
    W.newRec = function (table, fields) { return W.post('/_m_new/' + encodeURIComponent(table) + '?JSON', { up: 1, fields: fields }); };

    var metaP = null;
    W.meta = function () {
        if (metaP) return metaP;
        metaP = W.get('metadata?JSON=1').then(function (m) {
            var by = {};
            (Array.isArray(m) ? m : []).forEach(function (t) { by[t.val] = t; });
            W.metaBy = by;
            return by;
        });
        return metaP;
    };
    W.tid = function (name) { return W.metaBy && W.metaBy[name] && W.metaBy[name].id; };
    W.canWrite = function (name) { return !!(W.metaBy && W.metaBy[name] && W.metaBy[name].granted === 'WRITE'); };

    /* постраничное чтение по именам; 403 — пустой список (BARRED-справочник) */
    W.rows = function (name, params) {
        params = params || {};
        var id = typeof name === 'number' ? name : W.tid(name);
        var PAGE = 250, out = [], off = 0;
        function qs(extra) {
            var a = ['JSON_OBJ&NAMED'];
            Object.keys(params).forEach(function (k) { a.push(k + '=' + encodeURIComponent(params[k])); });
            if (extra) a.push(extra);
            return a.join('&');
        }
        function page() {
            return W.soft('object/' + id + '/?' + qs('LIMIT=' + off + ',' + PAGE)).then(function (j) {
                j.forEach(function (o) { out.push(o); });
                if (j.length >= PAGE && off < 5000) { off += PAGE; return page(); }
                return out;
            });
        }
        return page();
    };

    /* --- DOM --- */
    W.el = function (tag, cls, html) {
        var e = document.createElement(tag);
        if (cls) e.className = cls;
        if (html !== undefined) e.innerHTML = html;
        return e;
    };
    W.btn = function (label, cls, fn) {
        var b = W.el('button', 'btn ' + (cls || ''), label);
        b.onclick = fn;
        return b;
    };
    W.badge = function (text, kind) { return W.el('span', 'sed-badge sed-' + (kind || 'muted'), text); };
    W.badgeHtml = function (text, kind) { return '<span class="sed-badge sed-' + (kind || 'muted') + '">' + text + '</span>'; };
    W.toast = function (msg, kind) {
        var t = W.el('div', 'sed-toast' + (kind ? ' sed-toast-' + kind : ''), msg);
        document.body.appendChild(t);
        setTimeout(function () { t.remove(); }, 4200);
    };
    W.modal = function (title, node) {
        var back = W.el('div', 'sed-backdrop');
        var box = W.el('div', 'sed-modal');
        box.appendChild(W.el('h3', null, title));
        box.appendChild(node);
        var close = W.btn('Закрыть', 'btn-ghost', function () { back.remove(); });
        box.appendChild(close);
        back.appendChild(box);
        document.body.appendChild(back);
        return back;
    };
    W.ask = function (title, label, fn) {
        var wrap = W.el('div');
        wrap.appendChild(W.el('p', null, label));
        var ta = document.createElement('textarea');
        ta.className = 'sed-input';
        ta.rows = 3;
        wrap.appendChild(ta);
        var ok = W.btn('Записать', 'btn-primary', function () { back.remove(); fn(ta.value); });
        wrap.appendChild(ok);
        var back = W.modal(title, wrap);
    };
    W.statusKind = function (s) {
        var m = { 'На согласовании': 'amber', 'Согласовано': 'green', 'Отклонён': 'red', 'Отклонено': 'red', 'В деле': 'blue', 'Черновик': 'muted', 'Ожидает': 'amber' };
        return m[s] || 'muted';
    };
    W.esc = function (s) {
        return String(s === undefined || s === null ? '' : s).replace(/[&<>"]/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
        });
    };
    W.val = function (v) { /* ссылка {id,val} → текст */
        if (v && typeof v === 'object') return v.val === undefined ? '' : v.val;
        return v === undefined || v === null ? '' : v;
    };
    W.refId = function (v) { return v && typeof v === 'object' ? v.id : null; };

    W.mount = function (load) {
        W.meta().then(function () { return load(); }).catch(function (e) { W.fail(e); });
    };
    W.fail = function (e) {
        var h = document.getElementById('sed-app');
        h.innerHTML = '<div class="sed-error">Ошибка экрана: ' + W.esc(e && e.message || e) + '</div>';
    };
    W.roleIs = function (re) { return re.test(W.ctx.role); };
    W.openDoc = function (id) { location.href = '/' + W.ctx.db + '/doc?id=' + id; };
})(self);
