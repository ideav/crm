/* Разнесение банковских выписок: расчёты над данными (маршрут согласования договора, платежи по договору, процент автоматизации по месяцам, выгрузка в 1С, дубли контрагентов, сводка). Без DOM и сети. */
(function (root, factory) {
    var api = factory(typeof module === 'object' && module.exports ? require('./bankstmt-core.js') : root.BankCore);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.BankCalc = api;
})(typeof self !== 'undefined' ? self : this, function (C) {
    'use strict';
    var QUEUE = { 'Проверить': 1, 'Не найдено': 1, 'Заблокировано': 1 };
    var DONE = { 'Разнесено автоматом': 'auto', 'Разнесено вручную': 'manual' };

    /* Ступени по сумме договора: включённые, с порогом «от суммы» не выше суммы, по порядку. */
    function stageRoute(sum, stages) {
        return (stages || []).filter(function (s) { return s.on && s.from <= sum; }).sort(function (a, b) { return a.order - b.order; });
    }
    /* Журнал одного договора (для показа): первая ступень со значением «Ждёт», если до неё нет отказа. */
    function activeStep(journal) {
        var j = (journal || []).slice().sort(function (a, b) { return a.order - b.order; });
        for (var i = 0; i < j.length; i++) { if (j[i].decision === 'Отклонено') return null; if (j[i].decision === 'Ждёт') return j[i]; }
        return null;
    }
    /* Согласующий видит в журнале только свои ступени, поэтому очередь хранится в договоре: маршрут «1,2,3» и номер ступени в работе. */
    function routeList(route) { return String(route || '').split(',').map(function (x) { return parseInt(x, 10); }).filter(function (x) { return x > 0; }); }
    function afterDecision(contract, step, decision) {
        if (decision === 'Отклонено') return { status: 'Отклонён', cur: 0 };
        var next = routeList(contract.route).filter(function (o) { return o > step.order; }).sort(function (a, b) { return a - b; })[0];
        return next ? { status: 'На согласовании', cur: next } : { status: 'Согласован', cur: 0 };
    }
    /* Решение вправе принять только владелец ступени, которая сейчас в работе. */
    function decisionError(step, contract, login, comment, decision) {
        if (!step || !contract) return 'Ступень не найдена';
        if (contract.status !== 'На согласовании') return 'Договор сейчас не на согласовании';
        if (contract.cur !== step.order) return 'Сейчас на очереди другая ступень';
        if (step.login !== login) return 'Ступень ведёт ' + step.who + ': решение принимает он';
        if (decision === 'Отклонено' && !String(comment || '').trim()) return 'Отказ сохраняется только с причиной';
        return '';
    }
    function daysWaiting(contract, today) { return contract.status === 'На согласовании' && contract.sent !== null ? today - contract.sent : 0; }

    /* Платежи по договору: оплачено/получено, число платежей, сколько ушло до согласования. */
    function contractPayments(contract, rows) {
        var mine = rows.filter(function (r) { return r.contract === contract.num && r.status !== 'Исключено' && r.status !== 'Заблокировано' && r.status !== 'Проверить' && r.status !== 'Не найдено'; });
        var o = { rows: mine, count: mine.length, paid: 0, received: 0, before: 0, beforeCount: 0, blocked: 0, blockedCount: 0 };
        mine.forEach(function (r) {
            if (r.dir === 'Списание') o.paid += r.sum; else o.received += r.sum;
            if (r.dir === 'Списание' && (contract.approved === null ? !C.OK_STATUS[contract.status] : r.date < contract.approved)) { o.before += r.sum; o.beforeCount++; }
        });
        rows.forEach(function (r) { if (r.contract === contract.num && r.status === 'Заблокировано') { o.blocked += r.sum; o.blockedCount++; } });
        return o;
    }
    /* Платежи без договора: списания и поступления, где статья требует договор, а он не указан или не согласован на момент платежа. */
    function noContract(rows, ddsBy, contractBy) {
        return rows.filter(function (r) {
            if (r.status === 'Исключено' || r.dir !== 'Списание') return false;
            var d = ddsBy[r.dds], need = d ? d.need : false; if (!need) return false;
            if (!r.contract) return true;
            var c = contractBy[r.contract]; return !!c && !C.OK_STATUS[c.status];
        });
    }

    /* Процент автоматизации по месяцам: автоматом / все строки без исключённых; потеря времени - ручные строки на минуты. */
    function monthStats(rows, minPerRow) {
        var by = {}, mpr = minPerRow || 2;
        rows.forEach(function (r) {
            if (r.status === 'Исключено') return;
            var m = r.month || C.monthOf(r.date), o = by[m] = by[m] || { month: m, total: 0, auto: 0, manual: 0, open: 0 };
            o.total++; if (DONE[r.status] === 'auto') o.auto++; else if (DONE[r.status] === 'manual') o.manual++; else o.open++;
        });
        return Object.keys(by).sort().map(function (m) { var o = by[m]; o.pct = o.total ? Math.round(100 * o.auto / o.total) : 0; o.hours = Math.round((o.manual + o.open) * mpr / 6) / 10; return o; });
    }
    /* Что не удалось разнести автоматом - по причинам для отчёта по нераспознанным. */
    function unmatchedReasons(rows) {
        var by = {};
        rows.forEach(function (r) { if (r.status === 'Исключено' || DONE[r.status] !== 'manual' && !QUEUE[r.status]) return; var k = r.reason || 'Без правила'; by[k] = (by[k] || 0) + 1; });
        return Object.keys(by).map(function (k) { return { reason: k, n: by[k] }; }).sort(function (a, b) { return b.n - a.n; });
    }
    /* Пробный прогон правила по строкам очереди: сколько строк оно бы разнесло. */
    function dryRun(rule, rows) { return rows.filter(function (r) { return QUEUE[r.status] && C.ruleMatches(Object.assign({ on: true }, rule), r); }); }
    function ruleUse(rules, rows) { var n = {}; rows.forEach(function (r) { if (r.ruleId) n[r.ruleId] = (n[r.ruleId] || 0) + 1; }); return n; }

    /* Дубли контрагентов: одинаковое нормализованное имя или один ИНН при разных КПП и именах. */
    function dupCounterparties(cps) {
        var by = {}; cps.forEach(function (c) { var k = C.normName(c.name); (by[k] = by[k] || []).push(c); });
        var out = []; Object.keys(by).forEach(function (k) { if (by[k].length > 1) out.push({ why: 'одно имя', items: by[k] }); });
        var byInn = {}; cps.forEach(function (c) { (byInn[c.inn] = byInn[c.inn] || []).push(c); });
        Object.keys(byInn).forEach(function (k) { if (byInn[k].length > 1 && !out.some(function (o) { return o.items[0] === byInn[k][0]; })) out.push({ why: 'один ИНН', items: byInn[k] }); });
        return out;
    }
    function nearName(cps) { /* имена, различающиеся только пробелами и формой («Корзина24» и «КОРЗИНА 24»), с разным ИНН */
        var out = [], seen = {}; cps.forEach(function (a, i) { cps.slice(i + 1).forEach(function (b) { if (C.normName(a.name) === C.normName(b.name) && a.inn !== b.inn && !seen[a.name + b.name]) { seen[a.name + b.name] = 1; out.push({ why: 'ИНН разные, имя то же', items: [a, b] }); } }); });
        return out;
    }

    /* ---------- выгрузка разнесённого в 1С ---------- */
    var OPS = { 'Поступление': 'Поступление на расчётный счёт', 'Списание': 'Списание с расчётного счёта' };
    function exportable(r) { return (r.status === 'Разнесено автоматом' || r.status === 'Разнесено вручную') && !r.exported; }
    function oneCRows(rows) {
        return rows.filter(exportable).sort(function (a, b) { return a.date - b.date || String(a.num).localeCompare(String(b.num)); }).map(function (r) {
            return [OPS[r.dir], C.fmtD(r.date), r.num, r.sum.toFixed(2).replace('.', ','), r.cpName, r.inn, r.cp || '', r.contract || '', r.dds, String(r.purpose || '').replace(/[\t\r\n]+/g, ' ')];
        });
    }
    var ONEC_HEAD = ['ВидОперации', 'Дата', 'Номер', 'Сумма', 'Контрагент в выписке', 'ИНН', 'Контрагент 1С', 'Договор', 'СтатьяДДС', 'НазначениеПлатежа'];
    function oneCText(rows) { return [ONEC_HEAD].concat(oneCRows(rows)).map(function (l) { return l.join('\t'); }).join('\r\n'); }

    /* Сводка в мессенджер: короткий текст на утро. */
    function summaryText(s) {
        var l = ['Выписка ' + s.title + ': строк ' + s.total + ', автоматом ' + s.pct + '%.'];
        l.push('Очередь: проверить ' + s.check + ', не найдено ' + s.notfound + ', заблокировано ' + s.blocked + (s.blockedSum ? ' на ' + C.money(s.blockedSum) + ' ₽' : '') + '.');
        if (s.stuck) l.push('Договоры на согласовании дольше ' + s.warn + ' дн.: ' + s.stuck + '.');
        return l.join('\n');
    }
    return { QUEUE: QUEUE, DONE: DONE, stageRoute: stageRoute, activeStep: activeStep, routeList: routeList, afterDecision: afterDecision, decisionError: decisionError, daysWaiting: daysWaiting, contractPayments: contractPayments,
        noContract: noContract, monthStats: monthStats, unmatchedReasons: unmatchedReasons, dryRun: dryRun, ruleUse: ruleUse, dupCounterparties: dupCounterparties, nearName: nearName,
        exportable: exportable, oneCRows: oneCRows, oneCText: oneCText, ONEC_HEAD: ONEC_HEAD, summaryText: summaryText };
});
