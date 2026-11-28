/* Подготовка данных: общие компоненты экранов (DOM, окна, таблица, плитки качества, предпросмотр до/после). */
(function () {
    'use strict';
    var P = window.Dp, C = P.core;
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
    P.btn = function (text, fn, cls) { return P.el('button', { type: 'button', 'class': 'dp-btn ' + (cls || ''), onclick: fn, text: text }); };
    P.toast = function (msg, bad) {
        var t = P.el('div', { 'class': 'dp dp-toast' + (bad ? ' dp-toast-bad' : ''), text: msg, role: 'status' });
        document.body.appendChild(t); setTimeout(function () { t.remove(); }, bad ? 6000 : 3000);
    };
    /* Модальное окно (не alert/confirm/prompt). buttons: [{text, fn(close) -> false оставляет окно, cls}] */
    P.modal = function (title, body, buttons, wide) {
        var back = P.el('div', { 'class': 'dp dp-modal-back' });
        function close() { back.remove(); }
        var foot = P.el('div', { 'class': 'dp-modal-foot' }, (buttons || [{ text: 'Закрыть' }]).map(function (b) {
            var bt = P.btn(b.text, function () { var r = b.fn ? b.fn(close, bt) : true; if (r !== false) close(); }, b.cls); return bt;
        }));
        var box = P.el('div', { 'class': 'dp-card dp-modal' + (wide ? ' dp-modal-wide' : ''), role: 'dialog', 'aria-label': title }, [P.el('h3', { text: title }), body, foot]);
        back.addEventListener('mousedown', function (e) { if (e.target === back) close(); });
        back.appendChild(box); document.body.appendChild(back);
        return { close: close, box: box };
    };
    P.field = function (label, input, hint) { return P.el('label', { 'class': 'dp-field' }, [P.el('span', { text: label }), input, hint ? P.el('small', { text: hint }) : null]); };
    P.select = function (opts, value) {
        var s = P.el('select', {}, opts.map(function (o) { var v = Array.isArray(o) ? o[0] : o, t = Array.isArray(o) ? o[1] : o; return P.el('option', { value: v, text: t }); }));
        s.value = value === undefined ? '' : value; return s;
    };
    P.input = function (type, value, attrs) { var i = P.el(type === 'textarea' ? 'textarea' : 'input', Object.assign(type === 'textarea' ? { rows: 3 } : { type: type }, attrs || {})); i.value = value === undefined || value === null ? '' : value; return i; };
    P.download = function (name, text) {
        var a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' })); a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
    };
    P.badge = function (text, kind) { return '<span class="dp-badge dp-' + (kind || 'info') + '">' + P.esc(text) + '</span>'; };
    P.statusBadge = function (s) { return P.badge(s, /^(Принято|Готов|Подтверждено|Сходится|Закрыт|Открыт)$/.test(s) && s !== 'Открыт' ? 'good' : /ошиб|Расхожд|Отклон/i.test(s) ? 'bad' : s === 'Открыт' ? 'info' : 'warn'); };
    P.tabs = function (items, active, onpick) {
        return P.el('div', { 'class': 'dp-tabs', role: 'tablist' }, items.map(function (it) {
            return P.el('button', { type: 'button', role: 'tab', 'class': 'dp-tab' + (it[0] === active ? ' dp-tab-on' : ''), 'aria-selected': it[0] === active ? 'true' : 'false', onclick: function () { onpick(it[0]); } }, [it[1], it[2] !== undefined ? P.el('b', { text: String(it[2]) }) : null]);
        }));
    };
    /* Таблица: cols = [{k, t, num, html(r), node(r)}] */
    P.table = function (cols, rows, opts) {
        opts = opts || {};
        var thead = P.el('thead', {}, [P.el('tr', {}, cols.map(function (c) { return P.el('th', { text: c.t, 'class': c.num ? 'dp-num' : '' }); }))]);
        var tbody = P.el('tbody', {}, rows.map(function (r) {
            return P.el('tr', { 'class': (opts.rowCls ? opts.rowCls(r) : '') + (opts.onrow ? ' dp-click' : ''), onclick: opts.onrow ? function (e) { if (e.target.closest('button,input,select')) return; opts.onrow(r); } : undefined },
                cols.map(function (c) {
                    var td = P.el('td', { 'class': c.num ? 'dp-num' : '' });
                    if (c.node) { var n = c.node(r); if (n) td.appendChild(n); } else if (c.html) td.innerHTML = c.html(r); else td.textContent = r[c.k] === undefined ? '' : r[c.k];
                    return td;
                }));
        }));
        if (!rows.length) tbody.appendChild(P.el('tr', {}, [P.el('td', { colspan: cols.length, 'class': 'dp-empty', text: opts.empty || 'Нет данных' })]));
        return P.el('div', { 'class': 'dp-tablewrap' }, [P.el('table', { 'class': 'dp-table' }, [thead, tbody])]);
    };
    P.head = function (title, sub) { return [P.el('h1', { text: title }), P.el('p', { 'class': 'dp-sub', text: sub })]; };
    P.mount = function (nodes) { host().innerHTML = ''; [].concat(nodes).forEach(function (n) { if (n) host().appendChild(n); }); };
    function host() { return document.getElementById('dataprep-app'); }
    P.fail = function (e) { P.mount([P.el('div', { 'class': 'dp-error', text: 'Не удалось загрузить экран: ' + (e && e.message || e) })]); };

    /* Плитка качества. kind: '', good, warn, bad */
    P.qcard = function (title, value, text, kind) { return P.el('div', { 'class': 'dp-q' + (kind ? ' dp-q-' + kind : '') }, [P.el('h4', { text: title }), P.el('div', { 'class': 'dp-q-v', text: String(value) }), P.el('p', { text: text || '' })]); };
    P.qualityCards = function (q, rowsIn, rowsOut) {
        var ctl = q.control[0], emptyShare = q.emptyShare;
        return P.el('div', { 'class': 'dp-quality' }, [
            P.qcard('Пустые значения', q.empty, q.empty ? 'в ' + q.emptyRows.length + ' строках из ' + rowsIn + ' (' + emptyShare + '%): ' + Object.keys(q.emptyByField).map(function (f) { return f.toLowerCase() + ' ' + q.emptyByField[f]; }).join(', ') : 'все обязательные поля заполнены', q.empty ? 'warn' : 'good'),
            P.qcard('Повторы строк', q.dups, q.dups ? 'одна выгрузка попала в файл дважды: строки убраны из свода' : 'повторов нет', q.dups ? 'warn' : 'good'),
            P.qcard('Не сопоставлено', q.unmatchedSpellings, q.unmatchedSpellings ? q.unmatchedRows + ' строк на ' + C.fmtNum(q.unmatchedSum) + ' руб. ждут решения' : 'все написания сопоставлены', q.unmatchedSpellings ? 'bad' : 'good'),
            P.qcard('Контрольный итог', ctl ? (ctl.ok ? 'сходится' : 'расхождение') : 'нет', ctl ? (ctl.rawOk ? 'сумма строк равна итогу выгрузки' : 'сумма строк ' + C.fmtNum(ctl.raw) + ' против итога ' + C.fmtNum(ctl.control) + (ctl.ok ? '; после удаления повторов совпала' : '; после повторов разница ' + C.fmtNum(ctl.afterDedupe - ctl.control))) : 'у источников нет итоговой строки', ctl ? (ctl.ok ? 'good' : 'bad') : ''),
            P.qcard('Вне периода и лишние', q.filtered, q.filtered ? 'строк исключено фильтрами (отменённые, тестовые, без суммы, чужой месяц)' : 'фильтры ничего не исключили', q.filtered ? 'warn' : 'good'),
            P.qcard('В своде', rowsOut, 'строк свода из ' + rowsIn + ' строк выгрузок', 'good')]);
    };
    /* Мини-таблица из массива объектов. */
    P.mini = function (rows, keys, cls) {
        keys = keys || (rows[0] ? Object.keys(rows[0]).filter(function (k) { return k.charAt(0) !== '_'; }) : []);
        function v(r, k) { var x = r[k]; if (x === undefined || x === null || x === '') return '(пусто)'; if (k === 'Дата') return C.fmtDate(x); if (typeof x === 'number') return C.fmtNum(x); return String(x); }
        return P.el('table', { 'class': 'dp-mini ' + (cls || '') }, [P.el('tr', {}, keys.map(function (k) { return P.el('th', { text: k }); }))].concat(rows.map(function (r) { return P.el('tr', {}, keys.map(function (k) { return P.el('td', { text: v(r, k) }); })); })));
    };
    /* Шаги рецепта с предпросмотром до/после; log - из runRecipe. */
    P.stepList = function (log) {
        var open = {};
        var ul = P.el('ul', { 'class': 'dp-steps' });
        log.forEach(function (l) {
            var body = P.el('div', { 'class': 'dp-step-body', hidden: true });
            if (!l.examples.length) body.appendChild(P.el('p', { 'class': 'dp-muted', text: 'Менять нечего: данные уже в нужном виде.' }));
            l.examples.forEach(function (ex) {
                body.appendChild(P.el('div', { 'class': 'dp-ex' }, [P.el('small', { text: ex.title || '' }), P.el('div', { 'class': 'dp-ba' }, [
                    P.el('div', {}, [P.el('h5', { text: 'До' }), ex.before.length ? P.mini(ex.before, ex.keys, 'dp-before') : P.el('span', { 'class': 'dp-muted', text: '-' })]),
                    P.el('div', {}, [P.el('h5', { text: 'После' }), P.mini(ex.after, ex.keys, 'dp-after')])])]));
            });
            var head = P.el('div', { 'class': 'dp-step-h', role: 'button', tabindex: '0', 'aria-expanded': 'false', onclick: toggle, onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } } }, [
                P.el('span', { 'class': 'dp-step-n', text: String(l.idx) }),
                P.el('div', { 'class': 'dp-step-t' }, [l.type, P.el('small', { text: l.name })]),
                P.el('div', { 'class': 'dp-flow', html: '<b>' + l.before + '</b> → <b>' + l.after + '</b> строк' }),
                P.el('div', { 'class': 'dp-muted', text: l.note }),
                P.el('span', { 'class': 'dp-muted', text: 'до / после' })]);
            function toggle() { var o = body.hidden; body.hidden = !o; head.setAttribute('aria-expanded', o ? 'true' : 'false'); }
            ul.appendChild(P.el('li', { 'class': 'dp-step' }, [head, body]));
        });
        return ul;
    };
    P.unmatchedBox = function (res, M, onConfirm, canConfirm, onNew) {
        var rows = res.unmatched.map(function (u) {
            var sel = P.select([['', 'выбрать эталон...']].concat(M.refs[u.kind].names.map(function (n) { return [n, n]; })), '');
            var cands = (u.candidates || []).map(function (c) { return P.el('span', { 'class': 'dp-cand' }, [P.btn(c.target + ' (' + Math.round(c.score * 100) + '%)', function () { onConfirm({ kind: u.kind, spelling: u.spelling, target: c.target, score: c.score }); }, 'dp-small')]); });
            return { kind: u.kind, u: u, sel: sel, cands: cands };
        });
        var cols = [
            { t: 'Справочник', k: 'kind' },
            { t: 'Написание в файле', node: function (r) { return P.el('div', {}, [P.el('b', { text: r.u.spelling }), P.el('small', { 'class': 'dp-muted', text: ' ' + r.u.rows + ' строк, ' + C.fmtNum(r.u.sum) + ' руб.' })]); } },
            { t: 'Похоже на', node: function (r) { return r.cands.length ? P.el('div', {}, r.cands) : P.el('span', { 'class': 'dp-muted', text: 'похожего нет - выберите вручную или заведите эталон' }); } },
            { t: 'Другой эталон', node: function (r) { return canConfirm ? P.el('div', { 'class': 'dp-acts' }, [r.sel, P.btn('Подтвердить', function () { if (!r.sel.value) { P.toast('Выберите эталон из списка', true); return; } onConfirm({ kind: r.u.kind, spelling: r.u.spelling, target: r.sel.value, score: 0 }); }, 'dp-small'), onNew ? P.btn('Это новый эталон', function () { onNew(r.u); }, 'dp-small') : null]) : P.el('span', { 'class': 'dp-muted', text: 'подтверждает ' + M.rules.approver.toLowerCase() }); } }];
        return P.table(cols, rows, { empty: 'Всё сопоставлено' });
    };
    P.periodLabel = function (M, code) { var p = M.periods.filter(function (x) { return x.code === code; })[0]; return p ? p.name : C.periodName(code); };
})();
