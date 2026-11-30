/* PROCURE: общий слой рабочих мест (данные, запись, окна, таблицы). Расчёты - в procure-core.js. */
(function () {
    'use strict';
    var Core = window.ProcureCore;
    var W = window.Procure = { core: Core };
    var host = document.getElementById('procure-app');
    var ds = host ? host.dataset : {};
    W.ctx = { db: ds.db || location.pathname.split('/')[1], xsrf: ds.xsrf || '', user: ds.user || '', role: ds.role || '', screen: ds.screen || '' };
    W.TODAY = '2026-11-30';           /* дата демо */
    W.WIN_FROM = '2026-10-05';        /* окно потребления, 8 недель */
    W.isDirector = function () { return /директор/i.test(W.ctx.role); };
    W.canWriteScreen = function (name) { return !!(W.metaBy[name] && W.metaBy[name].granted === 'WRITE'); };

    W.dec = function (s) { return typeof s === 'string' ? s.replace(/&comma;/g, ',') : s; };
    W.esc = function (s) { return String(s === undefined || s === null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
    W.url = function (p) { return '/' + W.ctx.db + '/' + p; };
    W.get = function (p) {
        return fetch(W.url(p), { credentials: 'same-origin' }).then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + p);
            return r.json();
        });
    };
    /* Чтение, которое может быть закрыто ролью: 403 -> пустой список, экран деградирует, а не падает. */
    W.getMaybe = function (p) {
        return fetch(W.url(p), { credentials: 'same-origin' }).then(function (r) { return r.status === 200 ? r.json() : []; })
            .then(function (j) { return Array.isArray(j) ? j : []; });
    };
    W.post = function (p, fields) {
        var body, ct;
        if (p.indexOf('_m_batch') === 0) {
            body = JSON.stringify({ _xsrf: W.ctx.xsrf, ops: (fields || {}).ops });
            ct = 'application/json';
        } else {
            body = JSON.stringify({ _xsrf: W.ctx.xsrf, fields: fields || {} });
            ct = 'application/json';
        }
        return fetch(W.url(p), { method: 'POST', body: body, credentials: 'same-origin',
            headers: { 'Content-Type': ct } }).then(function (r) { return r.json().catch(function () { return {}; }); })
            .then(function (j) {
                var e = Array.isArray(j) ? j[0] : j;
                if (e && e.error) throw new Error(e.error);
                return j;
            });
    };
    W.batch = function (ops) { return W.post('_m_batch', { ops: ops }); };
    var metaP = null;
    W.meta = function () { return metaP || (metaP = W.get('metadata?JSON=1').then(function (m) { var by = {}; m.forEach(function (t) { by[t.val] = t; }); W.metaBy = by; return by; })); };
    W.tid = function (name) { return W.metaBy[name] && W.metaBy[name].id; };
    W.canWrite = function (name) { return !!(W.metaBy[name] && W.metaBy[name].granted === 'WRITE'); };

    /* Запись NAMED -> плоский объект; ссылки как строка значения, id в _ref. */
    function norm(o) {
        var r = { _id: String(o.id), _up: String(o.up), _ref: {} };
        Object.keys(o).forEach(function (k) {
            if (k === 'id' || k === 'up' || k === 'ord') return;
            var v = o[k];
            if (v && typeof v === 'object') { if (v.id !== undefined) { r[k] = W.dec(v.val); r._ref[k] = String(v.id); } return; }
            r[k] = v === null ? '' : W.dec(v);
        });
        return r;
    }
    W.rows = function (name, opts) {
        var id = W.tid(name), out = [], PAGE = 2000;
        opts = opts || {};
        function page(off) {
            return W.getMaybe('object/' + id + '/?JSON_OBJ&NAMED&LIMIT=' + off + ',' + PAGE +
                (opts.up ? '&F_U=' + opts.up : '') + (opts.filter || '')).then(function (j) {
                    j.forEach(function (o) { out.push(norm(o)); });
                    return j.length < PAGE ? out : page(off + PAGE);
                });
        }
        return page(0);
    };
    W.all = function (names) { return Promise.all(names.map(function (n) { return W.rows(n); })); };
    W.map = function (rows, key) { var m = {}; rows.forEach(function (r) { m[r[key]] = r; }); return m; };
    W.num = Core.num;
    W.money = function (x) { return String(Math.round(Core.num(x))).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ₽'; };
    W.qty = function (x) { var n = Core.num(x); return String(Math.round(n * 100) / 100).replace('.', ','); };
    W.fmtDate = function (iso) { return iso ? iso.split('-').reverse().join('.') : ''; };

    /* ---------- DOM ---------- */
    W.el = function (tag, attrs, kids) {
        var e = document.createElement(tag);
        Object.keys(attrs || {}).forEach(function (k) {
            if (k === 'text') e.textContent = attrs[k];
            else if (k === 'html') e.innerHTML = attrs[k];
            else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), attrs[k]);
            else if (attrs[k] !== false && attrs[k] !== undefined) e.setAttribute(k, attrs[k]);
        });
        [].concat(kids || []).forEach(function (c) { if (c !== null && c !== undefined && c !== false) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
        return e;
    };
    W.btn = function (text, fn, cls) { return W.el('button', { type: 'button', 'class': 'pc-btn ' + (cls || ''), onclick: fn, text: text }); };
    W.toast = function (msg, bad) {
        var t = W.el('div', { 'class': 'pc-toast' + (bad ? ' pc-toast-bad' : ''), text: msg, role: 'status' });
        document.body.appendChild(t); setTimeout(function () { t.remove(); }, bad ? 6000 : 2500);
    };
    W.modal = function (title, body, buttons) {
        var back = W.el('div', { 'class': 'pc-modal-back' });
        function close() { back.remove(); }
        var foot = W.el('div', { 'class': 'pc-modal-foot' }, (buttons || [{ text: 'Закрыть' }]).map(function (b) {
            return W.btn(b.text, function () { if (!b.fn || b.fn(close) !== false) { if (!b.keep) close(); } }, b.cls);
        }));
        var box = W.el('div', { 'class': 'pc-modal', role: 'dialog', 'aria-label': title }, [W.el('h3', { text: title }), body, foot]);
        back.appendChild(box); document.body.appendChild(back);
        var f = box.querySelector('input,select,textarea'); if (f) f.focus();
        return { close: close, box: box };
    };
    W.field = function (label, input) { return W.el('label', { 'class': 'pc-field' }, [W.el('span', { text: label }), input]); };
    W.select = function (opts, value) {
        var s = W.el('select', {}, opts.map(function (o) { var v = Array.isArray(o) ? o[0] : o, t = Array.isArray(o) ? o[1] : o; return W.el('option', { value: v, text: t }); }));
        s.value = value === undefined ? '' : value; return s;
    };
    W.download = function (name, text) {
        var a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' })); a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
    };
    /* Таблица: cols = [{k, t, num, cls(r), html(r)}], rows = [{...}] */
    W.table = function (cols, rows, opts) {
        opts = opts || {};
        var thead = W.el('thead', {}, [W.el('tr', {}, cols.map(function (c) { return W.el('th', { text: c.t, 'class': c.num ? 'pc-num' : '' }); }))]);
        var tbody = W.el('tbody', {}, rows.map(function (r) {
            var tr = W.el('tr', { 'class': (opts.rowCls ? opts.rowCls(r) : '') + (opts.onrow ? ' pc-click' : ''), onclick: opts.onrow ? function () { opts.onrow(r); } : undefined },
                cols.map(function (c) {
                    var td = W.el('td', { 'class': (c.num ? 'pc-num ' : '') + (c.cls ? c.cls(r) : '') });
                    if (c.html) td.innerHTML = c.html(r); else td.textContent = c.num ? W.qty(r[c.k]) : (r[c.k] === undefined ? '' : r[c.k]);
                    return td;
                }));
            return tr;
        }));
        if (!rows.length) tbody.appendChild(W.el('tr', {}, [W.el('td', { colspan: cols.length, 'class': 'pc-empty', text: opts.empty || 'Нет данных' })]));
        return W.el('div', { 'class': 'pc-tablewrap' }, [W.el('table', { 'class': 'pc-table' }, [thead, tbody])]);
    };
    W.badge = function (text, kind) { return '<span class="pc-badge pc-' + (kind || 'info') + '">' + W.esc(text) + '</span>'; };
    W.STATUS = { deficit: 'Дефицит', order: 'К заказу', norm: 'Норма', excess: 'Излишек' };
    W.KIND = { deficit: 'crit', order: 'warn', norm: 'ok', excess: 'muted' };
    W.fail = function (e) { host.innerHTML = ''; host.appendChild(W.el('div', { 'class': 'pc-error', text: 'Ошибка: ' + (e && e.message || e) })); };
    W.mount = function (fn) {
        if (!host) return;
        host.textContent = 'Загрузка...';
        W.meta().then(function () { return fn(host); }).catch(W.fail);
    };
    W.host = host;
})();
