/* Личный кабинет сотрудника: общие компоненты экранов (DOM, окна, таблица, вкладки, карточки, срок заявления). */
(function () {
    'use strict';
    var P = window.Staff, C = P.core;
    var host = document.getElementById('staffcab-app');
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
    P.btn = function (text, fn, cls) { return P.el('button', { type: 'button', 'class': 'sc-btn ' + (cls || ''), onclick: fn, text: text }); };
    P.toast = function (msg, bad) {
        var t = P.el('div', { 'class': 'sc-toast' + (bad ? ' sc-toast-bad' : ''), text: msg, role: 'status' });
        document.body.appendChild(t); setTimeout(function () { t.remove(); }, bad ? 6000 : 3000);
    };
    /* Модальное окно (не alert/confirm/prompt). buttons: [{text, fn(close) -> false оставляет окно, cls}] */
    P.modal = function (title, body, buttons, wide) {
        var back = P.el('div', { 'class': 'sc-modal-back' });
        function close() { back.remove(); }
        var foot = P.el('div', { 'class': 'sc-modal-foot' }, (buttons || [{ text: 'Закрыть' }]).map(function (b) {
            var bt = P.btn(b.text, function () { var r = b.fn ? b.fn(close, bt) : true; if (r !== false) close(); }, b.cls); return bt;
        }));
        var box = P.el('div', { 'class': 'sc sc-modal' + (wide ? ' sc-modal-wide' : ''), role: 'dialog', 'aria-label': title }, [P.el('h3', { text: title }), body, foot]);
        back.addEventListener('mousedown', function (e) { if (e.target === back) close(); });
        back.appendChild(box); document.body.appendChild(back);
        return { close: close, box: box };
    };
    P.field = function (label, input, hint) { return P.el('label', { 'class': 'sc-field' }, [P.el('span', { text: label }), input, hint ? P.el('small', { text: hint }) : null]); };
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
    P.badge = function (text, kind) { return '<span class="sc-badge sc-' + (kind || 'info') + '">' + P.esc(text) + '</span>'; };
    P.tabs = function (items, active, onpick) {
        return P.el('div', { 'class': 'sc-tabs', role: 'tablist' }, items.map(function (it) {
            return P.el('button', { type: 'button', role: 'tab', 'class': 'sc-tab' + (it[0] === active ? ' sc-tab-on' : ''), 'aria-selected': it[0] === active ? 'true' : 'false', onclick: function () { onpick(it[0]); }, html: P.esc(it[1]) + (it[2] !== undefined ? ' <b>' + it[2] + '</b>' : '') });
        }));
    };
    /* Таблица: cols = [{k, t, num, cls(r), html(r)}] */
    P.table = function (cols, rows, opts) {
        opts = opts || {};
        var thead = P.el('thead', {}, [P.el('tr', {}, cols.map(function (c) { return P.el('th', { text: c.t, 'class': c.num ? 'sc-num' : '' }); }))]);
        var tbody = P.el('tbody', {}, rows.map(function (r) {
            return P.el('tr', { 'class': (opts.rowCls ? opts.rowCls(r) : '') + (opts.onrow ? ' sc-click' : ''), onclick: opts.onrow ? function (e) { if (e.target.closest('button,input,select')) return; opts.onrow(r); } : undefined },
                cols.map(function (c) {
                    var td = P.el('td', { 'class': (c.num ? 'sc-num ' : '') + (c.cls ? c.cls(r) : '') });
                    if (c.node) td.appendChild(c.node(r)); else if (c.html) td.innerHTML = c.html(r); else td.textContent = r[c.k] === undefined ? '' : r[c.k];
                    return td;
                }));
        }));
        if (!rows.length) tbody.appendChild(P.el('tr', {}, [P.el('td', { colspan: cols.length, 'class': 'sc-empty', text: opts.empty || 'Нет данных' })]));
        return P.el('div', { 'class': 'sc-tablewrap' }, [P.el('table', { 'class': 'sc-table' }, [thead, tbody])]);
    };
    P.kpi = function (label, value, sub, kind) {
        return P.el('div', { 'class': 'sc-kpi' + (kind ? ' sc-kpi-' + kind : '') }, [P.el('div', { 'class': 'sc-kpi-v', html: value }), P.el('div', { 'class': 'sc-kpi-l', text: label }), sub ? P.el('div', { 'class': 'sc-kpi-s', text: sub }) : null]);
    };
    P.fail = function (e) { if (!host) return; host.innerHTML = ''; host.appendChild(P.el('div', { 'class': 'sc-error', text: 'Ошибка: ' + (e && e.message || e) })); };
    P.mount = function (fn) {
        if (!host) return;
        host.textContent = 'Загрузка...';
        P.meta().then(function () { return P.model(); }).then(function (M) { host.innerHTML = ''; return fn(host, M); }).catch(P.fail);
    };
    P.head = function (title, sub) { return [P.el('h1', { text: title }), P.el('p', { 'class': 'sc-sub', text: sub })]; };
    P.hash = function () { var o = {}; location.hash.replace(/^#/, '').split('&').forEach(function (p) { var a = p.split('='); if (a[0]) o[a[0]] = decodeURIComponent(a[1] || ''); }); return o; };

    /* ---------- срок, статус, карточка заявления ---------- */
    P.stateHtml = function (q) {
        var s = q.state;
        if (s.key === 'closed') return s.late ? P.badge('закрыто с опозданием', 'warn') : P.badge('закрыто в срок', 'good');
        if (s.key === 'overdue') return '<span class="sc-timer sc-timer-bad">просрочено на ' + C.plural(s.over, 'раб. день', 'раб. дня', 'раб. дней') + '</span>';
        if (s.key === 'soon') return '<span class="sc-timer sc-timer-warn">' + (s.left === 0 ? 'срок сегодня' : 'осталось ' + C.plural(s.left, 'раб. день', 'раб. дня', 'раб. дней')) + '</span>';
        return '<span class="sc-timer">до ' + C.fmtDM(q.due) + ' ' + C.wd(q.due) + '</span>';
    };
    P.statusBadge = function (s) {
        var k = {}; k[C.ST.MGR] = 'violet'; k[C.ST.DIR] = 'violet'; k[C.ST.WORK] = 'info'; k[C.ST.EXP] = 'warn'; k[C.ST.DONE] = 'good'; k[C.ST.REJ] = 'bad';
        return P.badge(s, k[s] || 'info');
    };
    P.who = function (q) { return q.holder.name ? q.holder.name : ''; };
    P.whoHtml = function (q) { return P.esc(P.who(q)) || (q.state.key === 'closed' ? '-' : '<span class="sc-red">не назначен</span>'); };
    P.timeline = function (q) {
        if (!q.events.length) return null;
        return P.el('ol', { 'class': 'sc-timeline' }, q.events.map(function (e) { return P.el('li', {}, [P.el('time', { text: e.when }), P.el('b', { text: e.who }), P.el('span', { text: e.text })]); }));
    };
    /* Параметры заявления - полями, а не файлом. */
    P.paramsBox = function (q) {
        if (!q.vals.length) return P.el('p', { 'class': 'sc-muted', text: 'Параметров нет.' });
        return P.el('dl', { 'class': 'sc-params' }, q.vals.reduce(function (a, v) { return a.concat([P.el('dt', { text: v.name }), P.el('dd', { text: v.value })]); }, []));
    };
    P.reqHead = function (M, q) {
        return P.el('div', { 'class': 'sc-grid2' }, [
            P.el('div', { html: '<small class="sc-muted">Сотрудник</small><br>' + P.esc(q.emp) + (q.e ? ', ' + P.esc(q.e.pos) + ' (' + P.esc(q.e.tab) + ')' : '') }),
            P.el('div', { html: '<small class="sc-muted">Статус</small><br>' + P.statusBadge(q.status) + ' ' + P.stateHtml(q) }),
            P.el('div', { html: '<small class="sc-muted">Подано / срок</small><br>' + C.fmtD(q.submitted) + ' / <b>' + C.fmtD(q.due) + '</b>' }),
            P.el('div', { html: '<small class="sc-muted">У кого сейчас</small><br>' + (P.esc(P.who(q)) || '-') }),
            P.el('div', { html: '<small class="sc-muted">Маршрут</small><br>' + P.esc(q.k ? C.routeText(M.routeBy[q.k.route]) : '-') }),
            q.batch ? P.el('div', { html: '<small class="sc-muted">Передано в учёт</small><br>' + P.esc(q.expAt) + ', партия ' + P.esc(q.batch) }) : null
        ]);
    };
    /* Карточка заявки: шапка, параметры, ход; extra - узлы действий. */
    P.reqCard = function (M, q, extra, buttons) {
        var body = P.el('div', {}, [P.reqHead(M, q), q.answer ? P.el('div', { 'class': 'sc-note', text: (q.status === C.ST.REJ ? 'Причина отказа: ' : 'Ответ: ') + q.answer }) : null,
            P.el('h3', { text: 'Параметры заявления' }), P.paramsBox(q), P.el('h3', { text: 'Ход заявления' }), P.timeline(q)].concat(extra || []));
        return P.modal(q.no + ' - ' + q.kind, body, buttons || null, true);
    };
    P.tableOf = function (reqs, opts) {
        opts = opts || {};
        var cols = [{ t: 'Номер', k: 'no' }, { t: 'Вид', k: 'kind' }];
        if (!opts.noEmp) cols.push({ t: 'Сотрудник', k: 'emp' });
        cols.push({ t: 'Подано', html: function (r) { return C.fmtDM(r.submitted); } });
        cols.push({ t: 'Срок', html: function (r) { return P.stateHtml(r); } });
        cols.push({ t: 'Статус', html: function (r) { return P.statusBadge(r.status); } });
        if (!opts.noHolder) cols.push({ t: 'У кого', html: P.whoHtml });
        return P.table(cols, reqs, { onrow: opts.onrow, empty: opts.empty, rowCls: function (r) { return r.state.key === 'overdue' ? 'sc-r-red' : r.state.key === 'soon' ? 'sc-r-yellow' : ''; } });
    };
})();
