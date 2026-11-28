/* Бюро пропусков: общие компоненты экранов (DOM, окна, таблица, вкладки, карточка заявки). */
(function () {
    'use strict';
    var P = window.Vis, C = P.core;
    var host = document.getElementById('visitors-app');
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
    P.btn = function (text, fn, cls) { return P.el('button', { type: 'button', 'class': 'vs-btn ' + (cls || ''), onclick: fn, text: text }); };
    P.toast = function (msg, bad) {
        var t = P.el('div', { 'class': 'vs-toast' + (bad ? ' vs-toast-bad' : ''), text: msg, role: 'status' });
        document.body.appendChild(t); setTimeout(function () { t.remove(); }, bad ? 6000 : 3000);
    };
    /* Модальное окно (не alert/confirm/prompt). buttons: [{text, fn(close) -> false оставляет окно, cls}] */
    P.modal = function (title, body, buttons, wide) {
        var back = P.el('div', { 'class': 'vs-modal-back' });
        function close() { back.remove(); }
        var foot = P.el('div', { 'class': 'vs-modal-foot' }, (buttons || [{ text: 'Закрыть' }]).map(function (b) {
            var bt = P.btn(b.text, function () { var r = b.fn ? b.fn(close, bt) : true; if (r !== false) close(); }, b.cls); return bt;
        }));
        var box = P.el('div', { 'class': 'vs vs-modal' + (wide ? ' vs-modal-wide' : ''), role: 'dialog', 'aria-label': title }, [P.el('h3', { text: title }), body, foot]);
        back.addEventListener('mousedown', function (e) { if (e.target === back) close(); });
        back.appendChild(box); document.body.appendChild(back);
        return { close: close, box: box };
    };
    P.field = function (label, input, hint) { return P.el('label', { 'class': 'vs-field' }, [P.el('span', { text: label }), input, hint ? P.el('small', { text: hint }) : null]); };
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
    P.badge = function (text, kind) { return '<span class="vs-badge vs-' + (kind || 'info') + '">' + P.esc(text) + '</span>'; };
    P.tabs = function (items, active, onpick) {
        return P.el('div', { 'class': 'vs-tabs', role: 'tablist' }, items.map(function (it) {
            return P.el('button', { type: 'button', role: 'tab', 'class': 'vs-tab' + (it[0] === active ? ' vs-tab-on' : ''), 'aria-selected': it[0] === active ? 'true' : 'false', onclick: function () { onpick(it[0]); }, html: P.esc(it[1]) + (it[2] !== undefined ? ' <b>' + it[2] + '</b>' : '') });
        }));
    };
    /* Таблица: cols = [{k, t, num, cls(r), html(r)}] */
    P.table = function (cols, rows, opts) {
        opts = opts || {};
        var thead = P.el('thead', {}, [P.el('tr', {}, cols.map(function (c) { return P.el('th', { text: c.t, 'class': c.num ? 'vs-num' : '' }); }))]);
        var tbody = P.el('tbody', {}, rows.map(function (r) {
            return P.el('tr', { 'class': (opts.rowCls ? opts.rowCls(r) : '') + (opts.onrow ? ' vs-click' : ''), onclick: opts.onrow ? function (e) { if (e.target.closest('button,input,select')) return; opts.onrow(r); } : undefined },
                cols.map(function (c) {
                    var td = P.el('td', { 'class': (c.num ? 'vs-num ' : '') + (c.cls ? c.cls(r) : '') });
                    if (c.node) td.appendChild(c.node(r)); else if (c.html) td.innerHTML = c.html(r); else td.textContent = r[c.k] === undefined ? '' : r[c.k];
                    return td;
                }));
        }));
        if (!rows.length) tbody.appendChild(P.el('tr', {}, [P.el('td', { colspan: cols.length, 'class': 'vs-empty', text: opts.empty || 'Нет данных' })]));
        return P.el('div', { 'class': 'vs-tablewrap' }, [P.el('table', { 'class': 'vs-table' }, [thead, tbody])]);
    };
    P.kpi = function (label, value, sub, kind) {
        return P.el('div', { 'class': 'vs-kpi' + (kind ? ' vs-kpi-' + kind : '') }, [P.el('div', { 'class': 'vs-kpi-v', html: value }), P.el('div', { 'class': 'vs-kpi-l', text: label }), sub ? P.el('div', { 'class': 'vs-kpi-s', text: sub }) : null]);
    };
    P.fail = function (e) { if (!host) return; host.innerHTML = ''; host.appendChild(P.el('div', { 'class': 'vs-error', text: 'Ошибка: ' + (e && e.message || e) })); };
    P.mount = function (fn) {
        if (!host) return;
        host.textContent = 'Загрузка...';
        P.meta().then(function () { return P.model(); }).then(function (M) { host.innerHTML = ''; return fn(host, M); }).catch(P.fail);
    };
    P.head = function (title, sub) { return [P.el('h1', { text: title }), P.el('p', { 'class': 'vs-sub', text: sub })]; };
    P.hash = function () { var o = {}; location.hash.replace(/^#/, '').split('&').forEach(function (p) { var a = p.split('='); if (a[0]) o[a[0]] = decodeURIComponent(a[1] || ''); }); return o; };

    /* ---------- этапы заявки, чёрный список, карточка заявки ---------- */
    var STAGE = { 'Ожидает согласования': ['warn', 'ожидает согласования'], 'Согласована': ['info', 'согласована'], 'Допущена на КПП': ['good', 'допущена на КПП'], 'На территории': ['violet', 'на территории'], 'Завершена': ['muted', 'визит завершён'], 'Отклонена': ['bad', 'отклонена'], 'Просрочена': ['bad', 'просрочена'], 'Отменена': ['muted', 'отменена'] };
    P.decorate = function (M) {
        M.reqs.forEach(function (q) {
            q.stage = C.stageOf(q, q.guests, M.now);
            q.hits = P.hits(M, q);
        });
        return M;
    };
    P.hits = function (M, q) {
        var out = [];
        M.black.forEach(function (b) {
            if (b.kind === 'Автомобиль') {
                var plates = [q.plate].concat(q.guests.map(function (g) { return g.plate; })).filter(Boolean);
                if (plates.some(function (p) { return C.normPlate(p) === C.normPlate(b.key); })) out.push({ what: 'автомобиль ' + C.normPlate(b.key), reason: b.reason });
            } else q.guests.forEach(function (g) { if (C.normName(g.name) === C.normName(b.key)) out.push({ what: g.name, reason: b.reason, guest: g }); });
        });
        return out;
    };
    P.stageBadge = function (q) { var s = STAGE[q.stage] || ['info', q.stage]; return P.badge(s[1], s[0]); };
    P.who = function (q) { return q.kind === 'Бригада' ? 'бригада, ' + q.guests.length + ' чел.' : q.kind === 'Авто' ? 'автомобиль' : q.kind === 'Груз' ? 'груз' : 'гость'; };
    P.mins = C.span;
    P.hasDoc = function (g) { return g.doc !== undefined; };
    /* Карточка заявки: состав, цепочка согласования, проходы, чёрный список. actions - узлы в подвал. */
    P.reqCard = function (M, q, actions, onclose) {
        var kids = [];
        if (q.hits && q.hits.length) kids.push(P.el('div', { 'class': 'vs-warnbox vs-e', html: '<b>Чёрный список:</b> ' + q.hits.map(function (h) { return P.esc(h.what) + ' (' + P.esc(h.reason) + ')'; }).join('; ') }));
        var rows = [['Принимающий', q.host], ['Организация', q.org + (q.orgKind ? ' (' + q.orgKind.toLowerCase() + ')' : '')], ['Вид и тип', q.kind + ', ' + q.type.toLowerCase() + ' пропуск'],
            ['Когда', C.fmtD(q.visitDay) + ' ' + C.wd(q.visitDay) + ', ' + q.time + (q.type === 'Постоянный' && q.endDay !== null ? ' - до ' + C.fmtD(q.endDay) : '')], ['Пост', q.post], ['Цель', q.purpose]];
        if (q.plate) rows.push(['Автомобиль', q.plate]); if (q.cargo) rows.push(['Груз', q.cargo]);
        rows.push(['Подана', C.fmtDT(q.submitted)]);
        kids.push(P.el('div', { 'class': 'vs-grid2' }, rows.map(function (r) { return P.el('div', {}, [P.el('div', { 'class': 'vs-muted', text: r[0] }), P.el('div', { text: r[1] })]); })));
        kids.push(P.el('h2', { text: 'Посетители' }));
        kids.push(P.table([{ t: 'ФИО', k: 'name' }, { t: 'Документ', html: function (g) { return g.doc === undefined ? '<span class="vs-muted">скрыт</span>' : P.esc(g.doc); } }, { t: 'Телефон', k: 'phone' }, { t: 'Авто', k: 'plate' },
            { t: 'Вход', html: function (g) { return g.in === null ? '-' : C.fmtDT(g.in); } }, { t: 'Выход', html: function (g) { return g.out === null ? '-' : C.fmtDT(g.out); } }], q.guests, { empty: 'Посетители не указаны' }));
        kids.push(P.el('h2', { text: 'Согласование' }));
        var tl = q.approvals.map(function (a) {
            var cls = a.decision === 'Согласовано' ? 'vs-ok' : a.decision === 'Отказано' ? 'vs-no' : 'vs-wait';
            var when = a.at !== null ? C.fmtDT(a.at) : (a.decision === 'Ожидает' && q.state === 'Ожидает согласования' && q.waiting === a.approver && q.stepSince !== null ? 'ждёт ' + C.span(M.now - q.stepSince) : '');
            return P.el('li', { 'class': cls }, [P.el('time', { text: when }), P.el('b', { text: a.step.replace(/^\d+\. /, '') + ': ' + a.decision.toLowerCase() }), P.el('span', { text: a.approver + (a.comment ? ' - ' + a.comment : '') })]);
        });
        kids.push(tl.length ? P.el('ul', { 'class': 'vs-timeline' }, tl) : P.el('p', { 'class': 'vs-muted', text: 'Строк согласования нет' }));
        if (q.state === 'Согласована' || q.onPost) kids.push(P.el('p', { 'class': q.onPost ? 'vs-muted' : 'vs-red', text: q.onPost ? 'На посту с ' + C.fmtDT(q.postedAt) : 'Согласована ' + C.fmtDT(q.approvedAt) + ', на КПП НЕ передана' }));
        if (q.reason) kids.push(P.el('div', { 'class': 'vs-warnbox vs-e', text: 'Причина отказа: ' + q.reason }));
        var mine = M.passes.filter(function (p) { return p.no === q.no; });
        if (mine.length) { kids.push(P.el('h2', { text: 'Проходы' })); kids.push(P.table([{ t: 'Когда', html: function (p) { return C.fmtDT(p.at); } }, { t: 'Посетитель', k: 'guest' }, { t: 'Что', k: 'dir' }, { t: 'Пост', k: 'post' }], mine)); }
        var m = P.modal(q.no + ' - ' + q.org, P.el('div', {}, kids), [{ text: 'Закрыть', fn: function () { if (onclose) onclose(); } }].concat((actions || []).map(function (a) { return { text: a.text, cls: a.cls, fn: function (close) { return a.fn(close); } }; })), true);
        return m;
    };
    P.ask = function (title, label, required, ok) {
        var inp = P.input('textarea', ''), err = P.el('div', {});
        P.modal(title, P.el('div', {}, [P.field(label, inp), err]), [{ text: 'Отмена' }, { text: 'Сохранить', cls: 'vs-primary', fn: function (close) {
            if (required && !inp.value.trim()) { err.innerHTML = '<div class="vs-warnbox vs-e">Нужно заполнить поле</div>'; return false; }
            ok(inp.value.trim()); return true;
        } }]);
    };
})();
