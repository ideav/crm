/* WFM: общий слой рабочих мест (данные, запись, окна, таблицы). Расчёты - в wfm-core.js. */
(function () {
    'use strict';
    var Core = window.WfmCore;
    var W = window.Wfm = { core: Core };
    var host = document.getElementById('wfm-app');
    var ds = host ? host.dataset : {};
    W.ctx = { db: ds.db || location.pathname.split('/')[1], xsrf: ds.xsrf || '', user: ds.user || '', role: ds.role || '', screen: ds.screen || '' };
    W.TODAY = '2026-11-23'; /* дата демо */
    W.FACT_DAY = '2026-11-22'; /* последний день с фактом */

    W.dec = function (s) { return typeof s === 'string' ? s.replace(/&comma;/g, ',') : s; };
    W.esc = function (s) { return String(s === undefined || s === null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
    W.url = function (p) { return '/' + W.ctx.db + '/' + p; };
    W.get = function (p) {
        return fetch(W.url(p), { credentials: 'same-origin' }).then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + p);
            return r.json();
        });
    };
    /* POST с XSRF; fields - объект значений, вложенные объекты уходят JSON-строкой. */
    W.post = function (p, fields) {
        var fd = new FormData();
        fd.append('_xsrf', W.ctx.xsrf);
        Object.keys(fields || {}).forEach(function (k) {
            var v = fields[k]; fd.append(k, typeof v === 'object' ? JSON.stringify(v) : v);
        });
        return fetch(W.url(p), { method: 'POST', body: fd, credentials: 'same-origin' }).then(function (r) { return r.json().catch(function () { return {}; }); })
            .then(function (j) {
                var e = Array.isArray(j) ? j[0] : j;
                if (e && e.error) throw new Error(e.error);
                return j;
            });
    };
    /* Метаданные нужны каждому экрану до первого запроса данных: держим их в sessionStorage
       (ключ - база и пользователь, срок 10 минут), чтобы переход между экранами не ждал лишний запрос. */
    var metaP = null, META_TTL = 600000, metaKey = 'wfm-meta:' + W.ctx.db + ':' + W.ctx.user;
    function metaCached() {
        try {
            var c = JSON.parse(window.sessionStorage.getItem(metaKey) || 'null');
            return c && Date.now() - c.at < META_TTL && Array.isArray(c.m) ? c.m : null;
        } catch (e) { return null; }
    }
    W.meta = function () {
        if (metaP) return metaP;
        var cached = metaCached();
        metaP = (cached ? Promise.resolve(cached) : W.get('metadata?JSON=1').then(function (m) {
            try { window.sessionStorage.setItem(metaKey, JSON.stringify({ at: Date.now(), m: m })); } catch (e) { /* хранилище недоступно - работаем без кеша */ }
            return m;
        })).then(function (m) { var by = {}; m.forEach(function (t) { by[t.val] = t; }); W.metaBy = by; return by; });
        return metaP;
    };
    W.tid = function (name) { return W.metaBy[name] && W.metaBy[name].id; };
    W.canWrite = function (name) { return !!(W.metaBy[name] && W.metaBy[name].granted === 'WRITE'); };
    W.canRead = function (name) { return !!W.metaBy[name]; };

    /* Запись NAMED -> плоский объект: ссылки как строка значения, id ссылок в _ref, счётчики подчинённых пропускаются. */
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
    /* Строки таблицы. up: id родителя подчинённой таблицы; 0 - записи всех родителей одним запросом
       (ядро: F_U=0 -> vals.up!=0), родитель - в поле _up. range {from,to} (ГГГГ-ММ-ДД) фильтрует
       по первой колонке-дате на сервере (FR_/TO_ с id таблицы). */
    W.rows = function (name, up, range) {
        var id = W.tid(name), out = [], PAGE = 5000;
        var q = (up || up === 0 ? '&F_U=' + up : '') +
            (range ? '&FR_' + id + '=' + range.from.replace(/-/g, '') + '&TO_' + id + '=' + range.to.replace(/-/g, '') : '');
        function page(off) {
            return W.get('object/' + id + '/?JSON_OBJ&NAMED&LIMIT=' + off + ',' + PAGE + q).then(function (j) {
                if (!Array.isArray(j)) throw new Error('Нет доступа к таблице «' + name + '»');
                j.forEach(function (o) { out.push(norm(o)); });
                return j.length < PAGE ? out : page(off + PAGE);
            });
        }
        return page(0);
    };
    W.report = function (name, query) {
        return W.get('report/' + encodeURIComponent(name) + '?JSON_KV' + (query || '')).then(function (j) { return Array.isArray(j) ? j : []; });
    };
    W.all = function (names) { return Promise.all(names.map(function (n) { return W.rows(n); })); };
    W.map = function (rows, key) { var m = {}; rows.forEach(function (r) { m[r[key]] = r; }); return m; };
    W.num = Core.num;
    W.fmt = function (x, d) { return Core.num(x).toFixed(d === undefined ? 2 : d).replace(/\.?0+$/, function (m) { return d === 0 ? '' : ''; }).replace('.', ','); };
    W.right = function (x) { return String(Core.round2(Core.num(x))).replace('.', ','); };

    W.rules = function (rows) {
        var m = {};
        rows.forEach(function (r) { m[r['Правило']] = Core.num(r['Значение правила']); });
        return { minRest: m['Мин. отдых между сменами, ч'] || 12, weekRest: 7, tolerance: m['Допуск расхождения план-факт, ч'] || 0.25,
            minPart: m['Мин. часть отпуска, дн'] || 14, yearNorm: m['Норма года 2026, ч'] || 1972, norm9m: m['Норма с 01.01 по 30.09.2026, ч'] || 1461 };
    };
    W.calendar = function (rows) { var m = {}; rows.forEach(function (r) { m[Core.toIso(r['Календарь'])] = Core.num(r['Норма часов']); }); return m; };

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
    W.btn = function (text, fn, cls) { return W.el('button', { type: 'button', 'class': 'wfm-btn ' + (cls || ''), onclick: fn, text: text }); };
    W.toast = function (msg, bad) {
        var t = W.el('div', { 'class': 'wfm-toast' + (bad ? ' wfm-toast-bad' : ''), text: msg, role: 'status' });
        document.body.appendChild(t); setTimeout(function () { t.remove(); }, bad ? 6000 : 2500);
    };
    /* Модальное окно (не alert/confirm/prompt). body - узел, buttons - [{text, fn, cls}]. */
    W.modal = function (title, body, buttons) {
        var back = W.el('div', { 'class': 'wfm-modal-back' });
        function close() { back.remove(); }
        var foot = W.el('div', { 'class': 'wfm-modal-foot' }, (buttons || [{ text: 'Закрыть' }]).map(function (b) {
            return W.btn(b.text, function () { if (!b.fn || b.fn(close) !== false) { if (!b.keep) close(); } }, b.cls);
        }));
        var box = W.el('div', { 'class': 'wfm-modal', role: 'dialog', 'aria-label': title }, [W.el('h3', { text: title }), body, foot]);
        back.appendChild(box); document.body.appendChild(back);
        var f = box.querySelector('input,select,textarea'); if (f) f.focus();
        return { close: close, box: box };
    };
    W.field = function (label, input) { return W.el('label', { 'class': 'wfm-field' }, [W.el('span', { text: label }), input]); };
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
        var thead = W.el('thead', {}, [W.el('tr', {}, cols.map(function (c) { return W.el('th', { text: c.t, 'class': c.num ? 'wfm-num' : '' }); }))]);
        var tbody = W.el('tbody', {}, rows.map(function (r) {
            var tr = W.el('tr', { 'class': (opts.rowCls ? opts.rowCls(r) : '') + (opts.onrow ? ' wfm-click' : ''), onclick: opts.onrow ? function () { opts.onrow(r); } : undefined },
                cols.map(function (c) {
                    var td = W.el('td', { 'class': (c.num ? 'wfm-num ' : '') + (c.cls ? c.cls(r) : '') });
                    if (c.html) td.innerHTML = c.html(r); else td.textContent = c.num ? W.right(r[c.k]) : (r[c.k] === undefined ? '' : r[c.k]);
                    return td;
                }));
            return tr;
        }));
        if (!rows.length) tbody.appendChild(W.el('tr', {}, [W.el('td', { colspan: cols.length, 'class': 'wfm-empty', text: opts.empty || 'Нет данных' })]));
        return W.el('div', { 'class': 'wfm-tablewrap' }, [W.el('table', { 'class': 'wfm-table' }, [thead, tbody])]);
    };
    W.badge = function (text, kind) { return '<span class="wfm-badge wfm-' + (kind || 'info') + '">' + W.esc(text) + '</span>'; };
    W.tabs = function (items, active, onpick) {
        return W.el('div', { 'class': 'wfm-tabs', role: 'tablist' }, items.map(function (it) {
            return W.el('button', { type: 'button', role: 'tab', 'class': 'wfm-tab' + (it[0] === active ? ' wfm-tab-on' : ''), 'aria-selected': it[0] === active ? 'true' : 'false', onclick: function () { onpick(it[0]); }, text: it[1] });
        }));
    };
    W.fail = function (e) { host.innerHTML = ''; host.appendChild(W.el('div', { 'class': 'wfm-error', text: 'Ошибка: ' + (e && e.message || e) })); };
    W.mount = function (fn) {
        if (!host) return;
        host.textContent = 'Загрузка...';
        W.meta().then(function () { return fn(host); }).catch(W.fail);
    };
    W.host = host;
    W.monthOf = function (d) { return d.slice(0, 7); };
    W.REASONS = { rest: 'Отдых между сменами', streak: 'Серия смен без недельного отдыха', night: 'Ночь при ограничении', coverage: 'Покрытие ниже минимума' };
})();
