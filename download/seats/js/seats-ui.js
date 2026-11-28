/* Бронирование мест: общие компоненты экранов (DOM, окна, таблица, вкладки, показатели, выбор дня). */
(function () {
    'use strict';
    var P = window.Seats, C = P.core;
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
    P.btn = function (text, fn, cls) { return P.el('button', { type: 'button', 'class': 'st-btn ' + (cls || ''), onclick: fn, text: text }); };
    P.toast = function (msg, bad) {
        var t = P.el('div', { 'class': 'st st-toast' + (bad ? ' st-toast-bad' : ''), text: msg, role: 'status' });
        document.body.appendChild(t); setTimeout(function () { t.remove(); }, bad ? 6000 : 3000);
    };
    /* Модальное окно (не alert/confirm/prompt). buttons: [{text, fn(close) -> false оставляет окно, cls}] */
    P.modal = function (title, body, buttons) {
        var back = P.el('div', { 'class': 'st st-modal-back' });
        function close() { back.remove(); }
        var foot = P.el('div', { 'class': 'st-modal-foot' }, (buttons || [{ text: 'Закрыть' }]).map(function (b) {
            return P.btn(b.text, function () { var r = b.fn ? b.fn(close) : true; if (r !== false) close(); }, b.cls);
        }));
        var box = P.el('div', { 'class': 'st-modal', role: 'dialog', 'aria-label': title }, [P.el('h3', { text: title }), body, foot]);
        back.addEventListener('mousedown', function (e) { if (e.target === back) close(); });
        back.appendChild(box); document.body.appendChild(back);
        return { close: close, box: box };
    };
    P.field = function (label, input, hint) { return P.el('label', { 'class': 'st-field' }, [P.el('span', { text: label }), input, hint ? P.el('small', { text: hint }) : null]); };
    P.select = function (opts, value, onchange) {
        var s = P.el('select', { onchange: function () { onchange(s.value); } }, opts.map(function (o) { var v = typeof o === 'object' ? o.v : o, t = typeof o === 'object' ? o.t : o; return P.el('option', { value: v, text: t, selected: String(v) === String(value) ? 'selected' : false }); }));
        return s;
    };
    P.kpi = function (label, value, sub, tone) {
        return P.el('div', { 'class': 'st-kpi' + (tone ? ' st-kpi-' + tone : '') }, [P.el('div', { 'class': 'st-kpi-l', text: label }), P.el('div', { 'class': 'st-kpi-v', text: value }), sub ? P.el('div', { 'class': 'st-kpi-s', text: sub }) : null]);
    };
    P.chip = function (text, tone) { return P.el('span', { 'class': 'st-chip st-chip-' + (tone || 'gray'), text: text }); };
    P.deptDot = function (M, dept) { var d = M.deptBy[dept]; return '<i class="st-dot" style="background:' + (d ? d.color : '#94a3b8') + '"></i>'; };
    /* Таблица: cols [{t, k|html(row)|node(row), num}] */
    P.table = function (cols, rows, empty) {
        var tb = P.el('table', { 'class': 'st-table' });
        tb.appendChild(P.el('thead', {}, [P.el('tr', {}, cols.map(function (c) { return P.el('th', { 'class': c.num ? 'st-num' : '', text: c.t }); }))]));
        var body = P.el('tbody');
        rows.forEach(function (r) {
            body.appendChild(P.el('tr', {}, cols.map(function (c) {
                var td = P.el('td', { 'class': c.num ? 'st-num' : '' });
                if (c.node) { var n = c.node(r); if (n) td.appendChild(n); } else if (c.html) td.innerHTML = c.html(r); else td.textContent = r[c.k] === undefined ? '' : r[c.k];
                return td;
            })));
        });
        if (!rows.length) body.appendChild(P.el('tr', {}, [P.el('td', { colspan: cols.length, 'class': 'st-muted', text: empty || 'Нет данных' })]));
        tb.appendChild(body);
        return P.el('div', { 'class': 'st-table-wrap' }, [tb]);
    };
    /* Выбор дня: стрелки по рабочим дням, поле даты, кнопка «Сегодня». onchange(iso). */
    P.dayPicker = function (day, onchange) {
        var inp = P.el('input', { type: 'date', value: day, onchange: function () { if (inp.value && !C.isWeekend(inp.value)) onchange(inp.value); else if (inp.value) P.toast('Выходной: бронь не принимается', true); } });
        return P.el('div', { 'class': 'st-daypick' }, [
            P.btn('‹', function () { onchange(C.nextWorkday(day, -1)); }, 'st-icon'),
            P.el('div', { 'class': 'st-daytxt' }, [P.el('b', { text: C.fmtLong(day) }), P.el('small', { text: day === P.today() ? 'сегодня (дата демо)' : C.DOW_FULL[C.weekday(day)] })]),
            P.btn('›', function () { onchange(C.nextWorkday(day, 1)); }, 'st-icon'),
            inp,
            day !== P.today() ? P.btn('Сегодня', function () { onchange(P.today()); }) : null]);
    };
    P.page = function (host, title, sub) {
        host.innerHTML = '';
        host.appendChild(P.el('h1', { text: title }));
        if (sub) host.appendChild(P.el('p', { 'class': 'st-sub', text: sub }));
    };
    P.fail = function (host, e) { host.innerHTML = ''; host.appendChild(P.el('div', { 'class': 'st-error', text: 'Не удалось загрузить данные: ' + (e && e.message || e) })); };
    P.start = function (render) {
        var h = document.getElementById('seats-app');
        P.model().then(function (M) { render(h, M); }).catch(function (e) { P.fail(h, e); });
    };
    /* Неделя человека: пять точек пн-пт, закрашены дни с местом, красная - лимит исчерпан. */
    P.weekMeter = function (M, day) {
        var me = M.me; if (!me) return null;
        var ws = C.weekStart(day), lim = C.limitFor(me.deptRow, M.p), used = {};
        M.bookings.forEach(function (b) { if (b.who === me.name && b.type === 'Рабочее место' && C.occupies(b.status) && b.day >= ws && b.day <= C.addDays(ws, 6)) used[b.day] = 1; });
        var n = Object.keys(used).length, dots = [0, 1, 2, 3, 4].map(function (i) { var d = C.addDays(ws, i); return P.el('span', { 'class': 'st-wd' + (used[d] ? ' on' : '') + (d === day ? ' cur' : ''), title: C.fmtLong(d), text: C.DOW[i] }); });
        return P.el('div', { 'class': 'st-meter' + (n >= lim ? ' full' : '') }, [P.el('div', { 'class': 'st-meter-t', html: 'Ваша неделя: <b>' + n + ' из ' + lim + '</b> дн. в офисе' + (me.deptRow && me.deptRow.limit > 0 ? ' (правило отдела ' + P.esc(me.dept) + ')' : '') }), P.el('div', { 'class': 'st-wds' }, dots)]);
    };
})();
