/* Проверки форм отчётности (демо): общие компоненты экранов - DOM, окна, таблицы, замечания с расчётом и причиной, цепочка подписи, динамика. */
(function () {
    'use strict';
    var P = window.Xb, C = P.core;
    var host = document.getElementById('xbrl-app');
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
    P.btn = function (text, fn, cls) { return P.el('button', { type: 'button', 'class': 'xb-btn ' + (cls || ''), onclick: fn, text: text }); };
    P.toast = function (msg, bad) {
        var t = P.el('div', { 'class': 'xb-toast' + (bad ? ' xb-toast-bad' : ''), text: msg, role: 'status' });
        document.body.appendChild(t); setTimeout(function () { t.remove(); }, bad ? 6000 : 3000);
    };
    /* Модальное окно (не alert/confirm/prompt). buttons: [{text, fn(close) -> false оставляет окно, cls}] */
    P.modal = function (title, body, buttons, wide) {
        var back = P.el('div', { 'class': 'xb-modal-back' });
        function close() { back.remove(); }
        var foot = P.el('div', { 'class': 'xb-modal-foot' }, (buttons || [{ text: 'Закрыть' }]).map(function (b) {
            var bt = P.btn(b.text, function () { var r = b.fn ? b.fn(close, bt) : true; if (r !== false) close(); }, b.cls); return bt;
        }));
        var box = P.el('div', { 'class': 'xb xb-modal' + (wide ? ' xb-modal-wide' : ''), role: 'dialog', 'aria-label': title }, [P.el('h3', { text: title }), body, foot]);
        back.addEventListener('mousedown', function (e) { if (e.target === back) close(); });
        back.appendChild(box); document.body.appendChild(back);
        return { close: close, box: box };
    };
    P.field = function (label, input, hint) { return P.el('label', { 'class': 'xb-field' }, [P.el('span', { text: label }), input, hint ? P.el('small', { text: hint }) : null]); };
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
    P.badge = function (text, kind) { return '<span class="xb-badge xb-' + (kind || 'info') + '">' + P.esc(text) + '</span>'; };
    P.tabs = function (items, active, onpick) {
        return P.el('div', { 'class': 'xb-tabs', role: 'tablist' }, items.map(function (it) {
            return P.el('button', { type: 'button', role: 'tab', 'class': 'xb-tab' + (it[0] === active ? ' xb-tab-on' : ''), 'aria-selected': it[0] === active ? 'true' : 'false', onclick: function () { onpick(it[0]); }, html: P.esc(it[1]) + (it[2] !== undefined ? ' <b>' + it[2] + '</b>' : '') });
        }));
    };
    /* Таблица: cols = [{k, t, num, cls(r), html(r)}] */
    P.table = function (cols, rows, opts) {
        opts = opts || {};
        var thead = P.el('thead', {}, [P.el('tr', {}, cols.map(function (c) { return P.el('th', { text: c.t, 'class': c.num ? 'xb-num' : '' }); }))]);
        var tbody = P.el('tbody', {}, rows.map(function (r) {
            return P.el('tr', { 'class': (opts.rowCls ? opts.rowCls(r) : '') + (opts.onrow ? ' xb-click' : ''), onclick: opts.onrow ? function (e) { if (e.target.closest('button,input,select')) return; opts.onrow(r); } : undefined },
                cols.map(function (c) {
                    var td = P.el('td', { 'class': (c.num ? 'xb-num ' : '') + (c.cls ? c.cls(r) : '') });
                    if (c.node) td.appendChild(c.node(r)); else if (c.html) td.innerHTML = c.html(r); else td.textContent = r[c.k] === undefined ? '' : r[c.k];
                    return td;
                }));
        }));
        if (!rows.length) tbody.appendChild(P.el('tr', {}, [P.el('td', { colspan: cols.length, 'class': 'xb-empty', text: opts.empty || 'Нет данных' })]));
        return P.el('div', { 'class': 'xb-tablewrap' }, [P.el('table', { 'class': 'xb-table' }, [thead, tbody])]);
    };
    P.kpi = function (label, value, sub, kind) {
        return P.el('div', { 'class': 'xb-kpi' + (kind ? ' xb-kpi-' + kind : '') }, [P.el('div', { 'class': 'xb-kpi-v', html: value }), P.el('div', { 'class': 'xb-kpi-l', text: label }), sub ? P.el('div', { 'class': 'xb-kpi-s', text: sub }) : null]);
    };
    P.fail = function (e) { if (!host) return; host.innerHTML = ''; host.appendChild(P.el('div', { 'class': 'xb-error', text: 'Ошибка: ' + (e && e.message || e) })); };
    P.mount = function (fn) {
        if (!host) return;
        host.textContent = 'Загрузка...';
        P.meta().then(function () { return P.model(); }).then(function (M) { host.innerHTML = ''; return fn(host, M); }).catch(P.fail);
    };
    P.head = function (title, sub) { return [P.el('h1', { text: title }), P.el('p', { 'class': 'xb-sub', text: sub })]; };

    /* ---------- общие виджеты проверок ---------- */
    var N = C.fmtN;
    P.sevBadge = function (sev) { return P.badge(sev === 'Предупреждение' ? 'Предупреждение' : 'Ошибка', sev === 'Предупреждение' ? 'warn' : 'bad'); };
    var ST_KIND = { 'Новое': 'bad', 'В работе': 'info', 'Исправлено': 'good', 'Принято с обоснованием': 'violet', 'Черновик': 'muted', 'На согласовании': 'info', 'Согласован': 'violet', 'Подписан': 'good', 'Отправлен': 'info', 'Принят': 'good', 'Возвращён': 'bad', 'Принята': 'good', 'Отклонена': 'muted', 'Сдан': 'good', 'Идёт подготовка': 'warn' };
    P.stateBadge = function (s) { return P.badge(s, ST_KIND[s] || 'muted'); };
    P.spark = function (vals, w, h) {
        w = w || 90; h = h || 26; var xs = vals.filter(function (v) { return v !== null; });
        if (xs.length < 2) return '';
        var mn = Math.min.apply(null, xs), mx = Math.max.apply(null, xs), rng = mx - mn || 1, n = vals.length, pts = [];
        vals.forEach(function (v, i) { if (v !== null) pts.push([Math.round(3 + i * (w - 6) / (n - 1)), Math.round(h - 4 - (v - mn) / rng * (h - 8))]); });
        var last = pts[pts.length - 1];
        return '<svg class="xb-spark" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="динамика по периодам"><polyline points="' + pts.map(function (p) { return p.join(','); }).join(' ') + '"/><circle cx="' + last[0] + '" cy="' + last[1] + '" r="3"/></svg>';
    };
    P.periodBar = function (M, period, extra) {
        var sel = P.select(M.periods.slice().reverse().map(function (p) { return [p.name, p.name + (p.state === 'Сдан' ? ' (сдан)' : '')]; }), period.name);
        sel.addEventListener('change', function () { location.hash = 'p=' + encodeURIComponent(sel.value); });
        return P.el('div', { 'class': 'xb-bar' }, [P.field('Отчётный период', sel)].concat(extra || []));
    };
    P.daysLeft = function (M, period) { return period.due === null ? null : period.due - M.today; };
    /* Откуда число: счета привязки с сальдо и принятые добавки. */
    P.sourceHtml = function (M, A, code) {
        var ind = M.indBy[code], a = A.acct[code], v = A.cur[code];
        if (ind && ind.formula) return '<b>' + P.esc(code) + '</b> ' + N(v) + ' = ' + P.esc(ind.formula) + ' (расчёт по форме)';
        if (!a || !a.accounts.length) return '<b>' + P.esc(code) + '</b> ' + N(v) + ': вводится вручную, привязки к счетам нет';
        var lines = a.accounts.map(function (x) { return (x.sign < 0 ? '− ' : '+ ') + P.esc(x.acc) + ' ' + N(Math.round(x.saldo / 1000)) + ' тыс.'; });
        if (a.corr) lines.push('+ добавки (приняты) ' + N(a.corr));
        if (a.pending) lines.push('<span class="xb-red">добавка на согласовании ' + N(a.pending) + ' (в учёт не входит)</span>');
        return '<b>' + P.esc(code) + '</b> в форме ' + N(v) + '; по учёту ' + N(a.total) + ': ' + lines.join('; ');
    };
    P.leafCodes = function (M, rule) {
        var indBy = {}; M.inds.forEach(function (i) { indBy[i.code] = { code: i.code, formula: i.formula }; });
        var out = []; [].concat(C.codesOf(rule.left), C.codesOf(rule.right)).forEach(function (c) { C.dependsOn(c, indBy).forEach(function (l) { if (out.indexOf(l) < 0) out.push(l); }); });
        return out;
    };
    P.canAct = function (v) { return P.canWrite('Нарушение контроля') && (P.isManager() || v.login === P.ctx.user); };
    P.setViol = function (M, period, v, fields, logText) {
        var ops = [{ op: 'set', id: v.id, fields: fields }]; P.withLog(ops, period, logText);
        return P.batch(ops);
    };
    P.askText = function (title, label, hint, ok, minLen) {
        return new Promise(function (resolve) {
            var ta = P.input('textarea', '', { rows: 4 }), err = P.el('div', { 'class': 'xb-warnbox xb-e', style: 'display:none' });
            P.modal(title, P.el('div', {}, [P.field(label, ta, hint), err]), [{ text: 'Отмена', fn: function () { resolve(null); } },
                { text: ok, cls: 'xb-primary', fn: function () { if (ta.value.trim().length < (minLen || 1)) { err.textContent = 'Напишите не меньше ' + (minLen || 1) + ' знаков'; err.style.display = ''; return false; } resolve(ta.value.trim()); } }]);
        });
    };
    /* Карточка замечания: правило, числа, причина, источник, действия. */
    P.violCard = function (M, period, A, v, onChange) {
        var rule = M.ruleBy[v.ruleCode] || { name: v.ruleCode, expl: '' }, done = v.state === 'Исправлено' || v.state === 'Принято с обоснованием';
        function act(fields, text, msg) { P.setViol(M, period, v, fields, text).then(function () { P.toast(msg); onChange(); }).catch(function (e) { P.toast(e.message, true); }); }
        var acts = [];
        if (P.canAct(v) && !done) {
            if (v.state === 'Новое') acts.push(P.btn('Взял в работу', function () { act({ 'Состояние нарушения': 'В работе' }, v.ruleCode + ': взято в работу', 'Взято в работу'); }, 'xb-small'));
            acts.push(P.btn('Исправлено', function () {
                P.askText('Что исправлено', 'Комментарий для журнала', 'Например: проводка от 02.12 учтена, выгрузка обновлена', 'Отметить исправленным', 5).then(function (t) { if (t) act({ 'Состояние нарушения': 'Исправлено', 'Комментарий исполнителя': t }, v.ruleCode + ': исправлено - ' + t, 'Отмечено исправленным: после правки нужна перепроверка'); });
            }, 'xb-small'));
            if (v.sev === 'Предупреждение') acts.push(P.btn('Принять с обоснованием', function () {
                P.askText('Принять предупреждение', 'Обоснование', 'Оно попадёт в журнал для аудитора', 'Принять', 10).then(function (t) { if (!t) return; var e = C.acceptError(v.sev, t); if (e) { P.toast(e, true); return; } act({ 'Состояние нарушения': 'Принято с обоснованием', 'Комментарий исполнителя': t }, v.ruleCode + ': принято с обоснованием - ' + t, 'Принято с обоснованием'); });
            }, 'xb-small'));
        }
        acts.push(P.btn('Откуда числа', function () {
            var body = P.el('div', {}, [P.el('p', { 'class': 'xb-sub', text: rule.expl || '' })].concat(P.leafCodes(M, rule).map(function (c) { return P.el('p', { 'class': 'xb-why', html: P.sourceHtml(M, A, c) }); })));
            P.modal(v.ruleCode + ': ' + rule.name, body, null, true);
        }, 'xb-small'));
        return P.el('div', { 'class': 'xb-viol' + (v.sev === 'Предупреждение' ? ' xb-viol-w' : '') + (done ? ' xb-viol-done' : '') }, [
            P.el('div', { 'class': 'xb-viol-head' }, [P.el('div', { html: '<span class="xb-code">' + P.esc(v.ruleCode) + '</span> <b>' + P.esc(rule.name) + '</b>' }),
                P.el('div', { 'class': 'xb-acts', html: P.sevBadge(v.sev) + ' ' + P.stateBadge(v.state) + (v.who ? ' <span class="xb-muted">' + P.esc(v.who) + '</span>' : '') })]),
            P.el('div', { 'class': 'xb-math', text: v.text }),
            v.why ? P.el('div', { 'class': 'xb-why', html: '<b>Вероятная причина:</b> ' + P.esc(v.why) }) : (rule.expl ? P.el('div', { 'class': 'xb-why', html: '<small>' + P.esc(rule.expl) + '</small>' }) : null),
            v.comment ? P.el('div', { 'class': 'xb-why', html: '<small>Комментарий: ' + P.esc(v.comment) + '</small>' }) : null,
            P.el('div', { 'class': 'xb-acts' }, acts)]);
    };
    P.chain = function (state) {
        var i = P.STATES.indexOf(state), steps = ['Черновик', 'На согласовании', 'Согласован', 'Подписан'];
        return P.el('div', { 'class': 'xb-chain' }, steps.map(function (s) { var on = s === state, past = i > P.STATES.indexOf(s); return P.el('span', { 'class': 'xb-step' + (on ? ' xb-step-on' : past ? ' xb-step-past' : ''), text: s }); }));
    };
    P.optNote = function (text) { return P.el('div', { 'class': 'xb-opt', html: text }); };
})();
