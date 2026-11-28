/* Личный кабинет сотрудника: чистые функции (рабочие дни и срок заявления, состояние срока, маршрут согласования, правила автоотказа, строки для передачи в учёт, отчёт по видам и срокам). Без DOM и сети: работает и в браузере, и в Node. */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.StaffCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    var ST = { MGR: 'На согласовании руководителя', DIR: 'На согласовании директора', WORK: 'В работе', EXP: 'Передано в учёт', DONE: 'Готово', REJ: 'Отклонено' };
    var CLOSED = {}; CLOSED[ST.DONE] = 1; CLOSED[ST.REJ] = 1;
    var RULE = { NOTICE: 'Подача не позднее, дн до начала', BALANCE: 'Дней не больше остатка отпуска', LIMIT: 'Не более N заявлений за 90 дней' };
    /* Нерабочие праздничные дни на периоды демо и ближайший год (производственный календарь РФ). */
    var HOLIDAYS = ['2026-11-04', '2026-12-31', '2027-01-01', '2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08'];

    function num(v) { var n = parseFloat(String(v === undefined || v === null ? '' : v).replace(',', '.').replace(/\s/g, '')); return isNaN(n) ? 0 : n; }
    function pad(n) { return ('0' + n).slice(-2); }
    function fromIso(s) { var p = s.split('-'); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000); }
    function isoOf(d) { var x = new Date(d * 86400000); return x.getUTCFullYear() + '-' + pad(x.getUTCMonth() + 1) + '-' + pad(x.getUTCDate()); }
    /* 'ГГГГ-ММ-ДД', 'ДД.ММ.ГГГГ', 'ГГГГММДД' или epoch-секунды (московское время) -> номер дня. */
    function parseD(v) {
        if (v === undefined || v === null || v === '') return null;
        var s = String(v).trim(), m = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(s);
        if (m) return fromIso(m[3] + '-' + m[2] + '-' + m[1]);
        if (/^\d{9,11}$/.test(s)) return Math.floor((num(s) + 3 * 3600) / 86400);
        m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(s);
        if (m) return fromIso(m[1] + '-' + m[2] + '-' + m[3]);
        return null;
    }
    function fmtD(d) { if (d === null || d === undefined) return ''; var s = isoOf(d); return s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4); }
    function fmtDM(d) { return d === null || d === undefined ? '' : fmtD(d).slice(0, 5); }
    function dow(d) { var w = new Date(d * 86400000).getUTCDay(); return w === 0 ? 7 : w; }
    var WD = ['', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
    function wd(d) { return WD[dow(d)]; }
    function plural(n, a, b, c) { var m = Math.abs(n) % 100, k = m % 10; return n + ' ' + (m > 10 && m < 20 ? c : k === 1 ? a : k > 1 && k < 5 ? b : c); }
    var HOL = {}; HOLIDAYS.forEach(function (h) { HOL[fromIso(h)] = 1; });
    function isWork(d) { return dow(d) < 6 && !HOL[d]; }
    /* Дата через n рабочих дней после d (день подачи не считается; n=0 - сам день). */
    function addWork(d, n) { var x = d; while (n > 0) { x++; if (isWork(x)) n--; } return x; }
    /* Рабочих дней между a (не включая) и b (включая); отрицательно, если b раньше a. */
    function workBetween(a, b) { var n = 0, x; if (b >= a) { for (x = a + 1; x <= b; x++) if (isWork(x)) n++; return n; } for (x = b + 1; x <= a; x++) if (isWork(x)) n--; return n; }
    function dueDate(submitted, days) { return submitted === null ? null : addWork(submitted, days); }

    /* Состояние срока: closed (в срок или с опозданием), overdue, soon (осталось не больше warn раб. дн.), ok. */
    function reqState(r, today, warn) {
        var closed = !!CLOSED[r.status];
        if (closed) { var end = r.answered === null || r.answered === undefined ? today : r.answered; return { key: 'closed', late: r.due !== null && end > r.due, left: 0, over: 0 }; }
        if (r.due === null || r.due === undefined) return { key: 'ok', left: 0, over: 0 };
        var left = workBetween(today, r.due);
        if (r.due < today) return { key: 'overdue', left: left, over: -left || today - r.due };
        return { key: left <= warn ? 'soon' : 'ok', left: left, over: 0 };
    }
    /* Где заявка сейчас и кто на ходу: по статусу и маршруту вида. */
    function holder(r, emp) {
        if (r.status === ST.MGR) return { name: (emp && emp.manager) || 'Руководитель', login: (emp && emp.managerLogin) || '' };
        if (r.status === ST.DIR) return { name: 'HR-директор', login: 'hrdir' };
        if (r.status === ST.WORK || r.status === ST.EXP) return { name: r.exec || 'Исполнитель не назначен', login: r.execLogin || '' };
        return { name: '', login: '' };
    }
    /* Первый статус после подачи по маршруту вида. */
    function firstStatus(route) { if (route && route.mgr) return ST.MGR; if (route && route.dir) return ST.DIR; return ST.WORK; }
    /* Статус после согласования на текущем шаге. */
    function afterApprove(status, route) { if (status === ST.MGR) return route && route.dir ? ST.DIR : ST.WORK; return ST.WORK; }
    function routeText(route) {
        var a = []; if (route && route.mgr) a.push('руководитель'); if (route && route.dir) a.push('директор'); a.push('исполнитель');
        return a.join(' - ');
    }

    /* Значения полей заявления по названию. vals: [{name, value}] */
    function valOf(vals, name) { for (var i = 0; i < vals.length; i++) if (vals[i].name === name) return vals[i].value; return ''; }
    /* Правила автоотказа. ctx: {today, vals, balance, history:[{submitted, status}]}. Возвращает нарушения [{rule, text}]. */
    function checkRules(rules, ctx) {
        var out = [];
        (rules || []).forEach(function (r) {
            if (!r.on) return;
            var bad = false;
            if (r.type === RULE.NOTICE) {
                var s = parseD(valOf(ctx.vals, 'Дата начала'));
                bad = s !== null && s - ctx.today < r.limit;
            } else if (r.type === RULE.BALANCE) {
                var dd = num(valOf(ctx.vals, 'Количество дней'));
                bad = dd > 0 && ctx.balance !== undefined && dd > ctx.balance;
            } else if (r.type === RULE.LIMIT) {
                var n = (ctx.history || []).filter(function (h) { return h.status !== ST.REJ && ctx.today - h.submitted <= 90; }).length;
                bad = n >= r.limit;
            }
            if (bad) out.push({ rule: r.name, text: r.text });
        });
        return out;
    }
    /* Ошибки формы: обязательные поля не заполнены, даты и числа в нужном виде. fields: [{name, type, required}] */
    function formErrors(fields, vals) {
        var e = [];
        fields.forEach(function (f) {
            var v = String(valOf(vals, f.name) || '').trim();
            if (f.required && !v) { e.push('Заполните поле «' + f.name + '»'); return; }
            if (v && f.type === 'дата' && parseD(v) === null) e.push('Поле «' + f.name + '»: дата в виде ДД.ММ.ГГГГ');
            if (v && f.type === 'число' && !/^\d+([.,]\d+)?$/.test(v)) e.push('Поле «' + f.name + '»: нужно число');
        });
        return e;
    }
    /* Строки для передачи в учёт: каждая заявка - набор пар «показатель - значение», а не файл. */
    function exportLines(req, emp, vals) {
        var L = [['Номер заявления', req.no], ['Вид заявления', req.kind], ['Табельный номер', emp ? emp.tab : ''], ['Сотрудник', req.emp], ['Дата подачи', fmtD(req.submitted)]];
        vals.slice().sort(function (a, b) { return a.order - b.order; }).forEach(function (v) { L.push([v.name, v.value]); });
        return L.map(function (p) { return { indicator: p[0], value: String(p[1] === undefined ? '' : p[1]) }; });
    }
    function ruleError(vals, fields) { return formErrors(fields, vals); }

    /* Отчёт по видам: обращения, висят дольше срока, закрыто в срок, средние рабочие дни. */
    function kindReport(reqs, today, warn) {
        var by = {}, rows = [];
        reqs.forEach(function (r) {
            var k = by[r.kind] = by[r.kind] || { kind: r.kind, total: 0, open: 0, overdue: 0, soon: 0, closed: 0, onTime: 0, rejected: 0, days: 0 };
            var st = reqState(r, today, warn);
            k.total++;
            if (st.key === 'closed') { k.closed++; if (!st.late) k.onTime++; if (r.status === ST.REJ) k.rejected++; if (r.answered !== null && r.answered !== undefined) k.days += workBetween(r.submitted, r.answered); }
            else { k.open++; if (st.key === 'overdue') k.overdue++; if (st.key === 'soon') k.soon++; }
        });
        Object.keys(by).forEach(function (n) { var k = by[n]; k.avg = k.closed ? Math.round(k.days * 10 / k.closed) / 10 : 0; k.onTimePct = k.closed ? Math.round(k.onTime * 100 / k.closed) : 100; rows.push(k); });
        return rows.sort(function (a, b) { return b.total - a.total; });
    }
    /* Загрузка исполнителей: открытые и просроченные по исполнителю. */
    function execReport(reqs, today, warn) {
        var by = {};
        reqs.forEach(function (r) {
            if (CLOSED[r.status] || r.status === ST.MGR || r.status === ST.DIR) return;
            var n = r.exec || 'Исполнитель не назначен', e = by[n] = by[n] || { name: n, open: 0, overdue: 0, worst: 0 };
            e.open++; var st = reqState(r, today, warn); if (st.key === 'overdue') { e.overdue++; e.worst = Math.max(e.worst, st.over); }
        });
        return Object.keys(by).map(function (n) { return by[n]; }).sort(function (a, b) { return b.overdue - a.overdue || b.open - a.open; });
    }
    /* Заявки, которые висят на согласовании дольше N раб. дней: по тем, кто согласует. */
    function approvalReport(reqs, today, limit) {
        var by = {};
        reqs.forEach(function (r) {
            if (r.status !== ST.MGR && r.status !== ST.DIR) return;
            var who = r.status === ST.DIR ? 'HR-директор' : (r.manager || 'Руководитель'), e = by[who] = by[who] || { name: who, waiting: 0, stale: 0 };
            e.waiting++; if (workBetween(r.submitted, today) > limit) e.stale++;
        });
        return Object.keys(by).map(function (n) { return by[n]; }).sort(function (a, b) { return b.stale - a.stale || b.waiting - a.waiting; });
    }
    /* Корзины очереди кадровика. */
    function queueBucket(r, today, warn) {
        if (CLOSED[r.status]) return 'closed';
        if (r.status === ST.MGR || r.status === ST.DIR) return 'approve';
        if (r.status === ST.EXP) return 'exported';
        var st = reqState(r, today, warn); return st.key === 'overdue' ? 'overdue' : 'work';
    }
    function toCsv(rows) { return rows.map(function (r) { return r.map(function (v) { var s = String(v === undefined || v === null ? '' : v); return /[";\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(';'); }).join('\r\n'); }
    function payslipDelta(list) {
        if (list.length < 2) return null;
        var a = list[0], b = list[1]; return a.pay - b.pay;
    }
    return {
        ST: ST, RULE: RULE, num: num, parseD: parseD, fmtD: fmtD, fmtDM: fmtDM, isoOf: isoOf, fromIso: fromIso, dow: dow, wd: wd, plural: plural,
        isWork: isWork, addWork: addWork, workBetween: workBetween, dueDate: dueDate, reqState: reqState, holder: holder, firstStatus: firstStatus, afterApprove: afterApprove,
        routeText: routeText, valOf: valOf, checkRules: checkRules, formErrors: formErrors, ruleError: ruleError, exportLines: exportLines, kindReport: kindReport, execReport: execReport,
        approvalReport: approvalReport, queueBucket: queueBucket, toCsv: toCsv, payslipDelta: payslipDelta
    };
});
