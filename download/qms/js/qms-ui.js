/* QMS: общие компоненты экранов (DOM, окна, таблица, вкладки, светофор, значки). */
(function () {
    'use strict';
    var P = window.Qms, C = P.core;
    var host = document.getElementById('qms-app');
    P.el = function (tag, attrs, kids) {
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
    P.btn = function (text, fn, cls) { return P.el('button', { type: 'button', 'class': 'q-btn ' + (cls || ''), onclick: fn, text: text }); };
    P.toast = function (msg, bad) {
        var t = P.el('div', { 'class': 'q-toast' + (bad ? ' q-toast-bad' : ''), text: msg, role: 'status' });
        document.body.appendChild(t); setTimeout(function () { t.remove(); }, bad ? 6000 : 3000);
    };
    /* Модальное окно (не alert/confirm/prompt). buttons: [{text, fn(close) -> false оставляет окно, cls}] */
    P.modal = function (title, body, buttons, wide) {
        var back = P.el('div', { 'class': 'q-modal-back' });
        function close() { back.remove(); }
        var foot = P.el('div', { 'class': 'q-modal-foot' }, (buttons || [{ text: 'Закрыть' }]).map(function (b) {
            var bt = P.btn(b.text, function () { var r = b.fn ? b.fn(close, bt) : true; if (r !== false) close(); }, b.cls); return bt;
        }));
        var box = P.el('div', { 'class': 'q q-modal' + (wide ? ' q-modal-wide' : ''), role: 'dialog', 'aria-label': title }, [P.el('h3', { text: title }), body, foot]);
        back.addEventListener('mousedown', function (e) { if (e.target === back) close(); });
        back.appendChild(box); document.body.appendChild(back);
        return { close: close, box: box };
    };
    P.field = function (label, input, hint) { return P.el('label', { 'class': 'q-field' }, [P.el('span', { text: label }), input, hint ? P.el('small', { text: hint }) : null]); };
    P.select = function (opts, value) {
        var s = P.el('select', {}, opts.map(function (o) { var v = Array.isArray(o) ? o[0] : o, t = Array.isArray(o) ? o[1] : o; return P.el('option', { value: v, text: t }); }));
        s.value = value === undefined ? '' : value; return s;
    };
    P.input = function (type, value, attrs) { var i = P.el(type === 'textarea' ? 'textarea' : 'input', Object.assign(type === 'textarea' ? { rows: 3 } : { type: type }, attrs || {})); i.value = value === undefined ? '' : value; return i; };
    P.download = function (name, text) {
        var a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' })); a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
    };
    P.badge = function (text, kind) { return '<span class="q-badge q-' + (kind || 'info') + '">' + P.esc(text) + '</span>'; };
    P.tabs = function (items, active, onpick) {
        return P.el('div', { 'class': 'q-tabs', role: 'tablist' }, items.map(function (it) {
            return P.el('button', { type: 'button', role: 'tab', 'class': 'q-tab' + (it[0] === active ? ' q-tab-on' : ''), 'aria-selected': it[0] === active ? 'true' : 'false', onclick: function () { onpick(it[0]); }, html: P.esc(it[1]) + (it[2] !== undefined ? ' <b>' + it[2] + '</b>' : '') });
        }));
    };
    /* Таблица: cols = [{k, t, num, cls(r), html(r)}] */
    P.table = function (cols, rows, opts) {
        opts = opts || {};
        var thead = P.el('thead', {}, [P.el('tr', {}, cols.map(function (c) { return P.el('th', { text: c.t, 'class': c.num ? 'q-num' : '' }); }))]);
        var tbody = P.el('tbody', {}, rows.map(function (r) {
            return P.el('tr', { 'class': (opts.rowCls ? opts.rowCls(r) : '') + (opts.onrow ? ' q-click' : ''), onclick: opts.onrow ? function (e) { if (e.target.closest('button,input,select')) return; opts.onrow(r); } : undefined },
                cols.map(function (c) {
                    var td = P.el('td', { 'class': (c.num ? 'q-num ' : '') + (c.cls ? c.cls(r) : '') });
                    if (c.node) td.appendChild(c.node(r)); else if (c.html) td.innerHTML = c.html(r); else td.textContent = r[c.k] === undefined ? '' : r[c.k];
                    return td;
                }));
        }));
        if (!rows.length) tbody.appendChild(P.el('tr', {}, [P.el('td', { colspan: cols.length, 'class': 'q-empty', text: opts.empty || 'Нет данных' })]));
        return P.el('div', { 'class': 'q-tablewrap' }, [P.el('table', { 'class': 'q-table' }, [thead, tbody])]);
    };
    P.kpi = function (label, value, sub, kind) {
        return P.el('div', { 'class': 'q-kpi' + (kind ? ' q-kpi-' + kind : '') }, [P.el('div', { 'class': 'q-kpi-v', html: value }), P.el('div', { 'class': 'q-kpi-l', text: label }), sub ? P.el('div', { 'class': 'q-kpi-s', text: sub }) : null]);
    };
    P.fail = function (e) { if (!host) return; host.innerHTML = ''; host.appendChild(P.el('div', { 'class': 'q-error', text: 'Ошибка: ' + (e && e.message || e) })); };
    P.mount = function (fn) {
        if (!host) return;
        host.textContent = 'Загрузка...';
        P.meta().then(function () { return P.model(); }).then(function (M) { host.innerHTML = ''; return fn(host, M); }).catch(P.fail);
    };
    P.head = function (title, sub) { return [P.el('h1', { text: title }), P.el('p', { 'class': 'q-sub', text: sub })]; };
    P.hash = function () { var o = {}; location.hash.replace(/^#/, '').split('&').forEach(function (p) { var a = p.split('='); if (a[0]) o[a[0]] = decodeURIComponent(a[1] || ''); }); return o; };


    /* ---------- светофор и значки ---------- */
    var LIGHT = { red: 'требует внимания', yellow: 'срок на носу', green: 'в графике' };
    P.lightHtml = function (r) {
        var l = r.light, h = '<span class="q-light q-light-' + l.color + '" title="' + LIGHT[l.color] + '"></span>';
        if (l.closed || r.closed) return h + '<span class="q-muted">' + P.esc(r.status) + '</span>';
        if (l.reasons.length) h += l.reasons.slice(0, 2).map(function (x) { return '<span class="q-why">' + P.esc(x.text) + (x.days ? ' (' + C.plural(x.days, 'день', 'дня', 'дней') + ')' : '') + '</span>'; }).join('');
        else if (l.color === 'yellow') h += '<span class="q-why q-why-soon">срок ' + (l.left === 0 ? 'сегодня' : 'через ' + C.plural(l.left, 'день', 'дня', 'дней')) + '</span>';
        else h += '<span class="q-muted">' + LIGHT.green + '</span>';
        return h;
    };
    P.stateBadge = function (s) { return P.badge(s || '-', { 'Годна': 'good', 'Карантин': 'bad', 'Брак': 'bad', 'Использована': 'muted' }[s] || 'info'); };
    P.statusBadge = function (s) { return P.badge(s, { 'Зарегистрировано': 'violet', 'Расследование': 'info', 'Действия назначены': 'info', 'Проверка эффективности': 'warn', 'Закрыто': 'good', 'Получена': 'violet', 'Ответ отправлен': 'warn', 'Закрыта': 'good' }[s] || 'info'); };
    P.clsBadge = function (c) { return c ? P.badge(c, { 'Критическое': 'bad', 'Значительное': 'warn', 'Малозначительное': 'info' }[c] || 'info') : ''; };
    P.dueHtml = function (r, M) {
        if (r.due === null || r.due === undefined) return '<span class="q-muted">нет срока</span>';
        var d = r.due - M.today, s = C.fmtDM(r.due) + ' <small class="q-muted">' + C.wd(r.due) + '</small>';
        if (r.closed) return s;
        return s + '<br><small class="' + (d < 0 ? 'q-red' : d <= M.rules.warn ? 'q-amber' : 'q-muted') + '">' + (d < 0 ? 'просрочено на ' + C.plural(-d, 'день', 'дня', 'дней') : d === 0 ? 'сегодня' : 'через ' + C.plural(d, 'день', 'дня', 'дней')) + '</small>';
    };
    P.ownerHtml = function (o) { return C.owned(o) ? P.esc(o.replace(/^(\S+) (\S)\S* (\S)\S*$/, '$1 $2.$3.')) : '<b class="q-red">нет владельца</b>'; };
    P.canAct = function (name) { return P.canWrite(name); };
    P.pickList = function (arr, value, blank) { return P.select((blank === false ? [] : [['', 'не выбрано']]).concat(arr.map(function (x) { return Array.isArray(x) ? x : [x, x]; })), value); };
})();
