/* QMS: чистые функции (срок и светофор несоответствия, цепочка партий вперёд и назад, план блокировки, входной контроль, повторяющиеся причины, отчёт по поставщикам). Без DOM и сети: работает и в браузере, и в Node. */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.QmsCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    function num(v) { var n = parseFloat(String(v === undefined || v === null ? '' : v).replace(',', '.').replace(/\s/g, '')); return isNaN(n) ? 0 : n; }
    function pad(n) { return ('0' + n).slice(-2); }
    function fromIso(s) { var p = s.split('-'); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000); }
    function isoOf(d) { var x = new Date(d * 86400000); return x.getUTCFullYear() + '-' + pad(x.getUTCMonth() + 1) + '-' + pad(x.getUTCDate()); }
    function parseD(v) {
        if (v === undefined || v === null || v === '') return null;
        var s = String(v).trim(), m = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(s);
        if (m) return fromIso(m[3] + '-' + m[2] + '-' + m[1]);
        m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(s);
        if (m && s.length <= 19 && !/^\d{9,11}$/.test(s)) return fromIso(m[1] + '-' + m[2] + '-' + m[3]);
        return null;
    }
    function fmtD(d) { if (d === null || d === undefined) return ''; var s = isoOf(d); return s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4); }
    function fmtDM(d) { return d === null || d === undefined ? '' : fmtD(d).slice(0, 5); }
    var WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
    function wd(d) { return WD[new Date(d * 86400000).getUTCDay()]; }
    function plural(n, a, b, c) { var m = Math.abs(n) % 100, k = m % 10; return n + ' ' + (m > 10 && m < 20 ? c : k === 1 ? a : k >= 2 && k <= 4 ? b : c); }
    function quarter(d) { var s = isoOf(d); return s.slice(0, 4) + ' К' + (Math.floor((+s.slice(5, 7) - 1) / 3) + 1); }
    function owned(o) { return !!(o && String(o).trim() && String(o).trim() !== 'нет'); }

    /* Срок несоответствия по классу: дата выявления плюс срок класса в календарных днях. */
    function dueFor(found, cls, classes) { var c = (classes || []).filter(function (x) { return x.name === cls; })[0]; return found === null ? null : found + (c ? c.days : 10); }

    /* Светофор пункта реестра (несоответствие или рекламация): красный - просрочка или нет владельца, жёлтый - срок на носу, зелёный - в графике. */
    function light(it, today, warn) {
        var reasons = [];
        if (it.closed) return { color: 'green', reasons: [], closed: true };
        if (!owned(it.owner)) reasons.push({ code: 'owner', text: 'нет владельца', days: it.due !== null && it.due !== undefined ? Math.max(0, today - (it.found !== null && it.found !== undefined ? it.found : today)) : 0 });
        if (it.due !== null && it.due !== undefined && it.due < today && it.status !== 'Проверка эффективности') reasons.push({ code: 'late', text: 'просрочено', days: today - it.due });
        if (it.kind === 'Рекламация' && !it.prodNo) reasons.push({ code: 'chain', text: 'цепочка партий не установлена', days: 0 });
        var color = reasons.length ? 'red' : (it.due !== null && it.due !== undefined && it.due - today <= warn ? 'yellow' : 'green');
        return { color: color, reasons: reasons, left: it.due === null || it.due === undefined ? null : it.due - today };
    }
    function escalated(it, today, escDays) { return !it.closed && it.due !== null && today - it.due > escDays; }

    /* Реестр: несоответствия и рекламации одним списком. Закрытые и «ответ отправлен» не считаются просрочкой. */
    function registry(ncrs, claims, today, warn) {
        var out = [];
        ncrs.forEach(function (n) { out.push({ kind: 'Несоответствие', no: n.no, id: n.id, text: n.text, cls: n.cls, owner: n.owner, found: n.found, due: n.due, closed: n.status === 'Закрыто', status: n.status, rawNo: n.rawNo, prodNo: n.prodNo, sup: n.sup, ref: n }); });
        claims.forEach(function (c) { out.push({ kind: 'Рекламация', no: c.no, id: c.id, text: c.text, cls: '', owner: c.owner, found: c.got, due: c.due, closed: c.status === 'Закрыта' || c.status === 'Ответ отправлен', status: c.status, prodNo: c.prodNo, cust: c.cust, ref: c }); });
        out.forEach(function (r) { r.light = light(r, today, warn); });
        return out;
    }
    var RANK = { red: 0, yellow: 1, green: 2 };
    var CLS = { 'Критическое': 0, 'Значительное': 1 };
    function clsRank(r) { return CLS[r.cls] === undefined ? 2 : CLS[r.cls]; }
    function sortRegistry(rows) { return rows.slice().sort(function (a, b) { return (a.closed ? 1 : 0) - (b.closed ? 1 : 0) || RANK[a.light.color] - RANK[b.light.color] || clsRank(a) - clsRank(b) || (a.due === null ? 9e9 : a.due) - (b.due === null ? 9e9 : b.due); }); }
    function buckets(rows) {
        var b = { all: [], late: [], noOwner: [], noChain: [], soon: [], closed: [] };
        rows.forEach(function (r) {
            if (r.closed) { b.closed.push(r); return; }
            b.all.push(r);
            var codes = r.light.reasons.map(function (x) { return x.code; });
            if (codes.indexOf('late') >= 0) b.late.push(r);
            if (codes.indexOf('owner') >= 0) b.noOwner.push(r);
            if (codes.indexOf('chain') >= 0) b.noChain.push(r);
            if (r.light.color === 'yellow') b.soon.push(r);
        });
        return b;
    }

    /* Индексы партий: model = { prods: [{no, name, qty, date, state, blockDate, line}], raws: [{no, mat, sup, date, state, kg}], links: [{prodNo, rawNo, kg}], ships: [{no, prodNo, cust, date, qty}] } */
    function index(M) {
        var I = { prodBy: {}, rawBy: {}, rawsOf: {}, prodsOf: {}, shipsOf: {} };
        M.prods.forEach(function (p) { I.prodBy[p.no] = p; });
        M.raws.forEach(function (r) { I.rawBy[r.no] = r; });
        M.links.forEach(function (l) { (I.rawsOf[l.prodNo] = I.rawsOf[l.prodNo] || []).push(l.rawNo); (I.prodsOf[l.rawNo] = I.prodsOf[l.rawNo] || []).push(l.prodNo); });
        M.ships.forEach(function (s) { (I.shipsOf[s.prodNo] = I.shipsOf[s.prodNo] || []).push(s); });
        return I;
    }
    /* Цепочка: назад от партии продукции к сырью и поставщикам; вперёд от выбранных «подозрительных» партий сырья ко всем партиям продукции и отгрузкам. */
    function trace(I, prodNo, suspectRaws) {
        var back = (I.rawsOf[prodNo] || []).slice(), sus = (suspectRaws || []).filter(function (r) { return I.rawBy[r]; });
        var prods = {}; if (prodNo) prods[prodNo] = 1;
        sus.forEach(function (r) { (I.prodsOf[r] || []).forEach(function (p) { prods[p] = 1; }); });
        var prodList = Object.keys(prods).filter(function (p) { return I.prodBy[p]; }).sort();
        var ships = []; prodList.forEach(function (p) { (I.shipsOf[p] || []).forEach(function (s) { ships.push(s); }); });
        ships.sort(function (a, b) { return a.date - b.date; });
        var sups = {}; back.concat(sus.filter(function (r) { return back.indexOf(r) < 0; })).forEach(function (r) { var x = I.rawBy[r]; if (x) sups[x.sup] = (sups[x.sup] || []).concat(r); });
        var custs = {}; ships.forEach(function (s) { custs[s.cust] = (custs[s.cust] || 0) + s.qty; });
        return { seed: prodNo, back: back, suspects: sus, prods: prodList, ships: ships, sups: sups, custs: custs, hops: back.length + prodList.length + ships.length };
    }
    /* Партии продукции, в которых использовано сырьё партии. */
    function usedIn(I, rawNo) { return (I.prodsOf[rawNo] || []).slice(); }
    /* План блокировки: что блокируется, что уже заблокировано, сколько ушло клиентам и сколько осталось на складе. */
    function blockPlan(I, t) {
        var items = [], shipped = 0, stock = 0;
        t.suspects.forEach(function (r) { var x = I.rawBy[r]; if (x) items.push({ kind: 'сырьё', no: r, state: x.state, skip: x.state === 'Карантин' || x.state === 'Брак' }); });
        t.prods.forEach(function (p) {
            var x = I.prodBy[p], sh = (I.shipsOf[p] || []).reduce(function (s, y) { return s + y.qty; }, 0), left = Math.max(0, x.qty - sh);
            shipped += sh; stock += left;
            items.push({ kind: 'продукция', no: p, state: x.state, skip: x.state === 'Карантин' || x.state === 'Брак', shipped: sh, left: left });
        });
        return { items: items, toBlock: items.filter(function (i) { return !i.skip; }), shipped: shipped, stock: stock };
    }
    /* Отгрузки, прошедшие после даты блокировки партии. */
    function shippedAfterBlock(I, prodNo) { var p = I.prodBy[prodNo]; if (!p || p.blockDate === null || p.blockDate === undefined) return []; return (I.shipsOf[prodNo] || []).filter(function (s) { return s.date > p.blockDate; }); }
    /* Кандидаты на партию для рекламации без партии: отгрузки этого покупателя и продукта до даты рекламации, не старше 45 дней. */
    function candidates(claim, M, I) {
        var map = {}; M.ships.forEach(function (s) {
            var p = I.prodBy[s.prodNo]; if (!p || p.name !== claim.prodName || s.cust !== claim.cust) return;
            if (s.date > claim.got || claim.got - s.date > 45) return;
            var c = map[s.prodNo] = map[s.prodNo] || { prodNo: s.prodNo, ships: 0, qty: 0, last: 0 }; c.ships++; c.qty += s.qty; c.last = Math.max(c.last, s.date);
        });
        return Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) { return b.last - a.last; });
    }

    /* Входной контроль: заключение по протоколу. mat = { humMax } (0 - влажность не нормируется). */
    function inspect(f, mat) {
        var why = [], hum = f.hum === '' || f.hum === undefined || f.hum === null ? null : num(f.hum);
        if (mat && mat.humMax > 0) { if (hum === null) why.push('не указана влажность'); else if (hum > mat.humMax) why.push('влажность ' + String(hum).replace('.', ',') + '% при допуске ' + String(mat.humMax).replace('.', ',') + '%'); }
        if (f.org && f.org !== 'В норме') why.push('органолептика: ' + f.org.toLowerCase());
        if (f.doc === 'Нет') why.push('нет документов поставки');
        return { result: why.length ? 'Отклонение' : 'Годна', why: why };
    }
    /* Класс и текст несоответствия из причин отклонения. */
    function ncrFromInspection(why, batchNo, matName) {
        var cause = /влажн/.test(why.join(' ')) ? 'Влажность сырья выше нормы' : /докум/.test(why.join(' ')) ? 'Нет сопроводительных документов' : 'Посторонние включения в сырье';
        return { cause: cause, cls: cause === 'Нет сопроводительных документов' ? 'Малозначительное' : 'Значительное', text: matName + ', партия ' + batchNo + ': ' + why.join('; ') };
    }
    /* Проверка перед сохранением нового несоответствия. */
    function validateNcr(f) {
        var e = [];
        if (!f.text || f.text.trim().length < 10) e.push('Опишите, что произошло (не короче 10 символов).');
        if (!f.cls) e.push('Выберите класс несоответствия: от него зависит срок.');
        if (!f.src) e.push('Укажите, где выявлено.');
        if (!f.rawNo && !f.prodNo && !f.line) e.push('Укажите партию или участок: без привязки несоответствие не попадёт в отчёт по причинам.');
        return e;
    }
    /* Закрытие несоответствия: решение по партии, выполненные действия и проверка эффективности. */
    function closeErrors(n, capas) {
        var e = [];
        if (!n.decision || n.decision === 'Ждёт решения') e.push('Не принято решение по партии (годна, доработка, брак, возврат поставщику).');
        if (!owned(n.owner)) e.push('Не назначен владелец.');
        if (!capas.length) e.push('Нет ни одного корректирующего действия.');
        else {
            if (capas.some(function (c) { return c.done === null; })) e.push('Есть невыполненные действия.');
            else if (capas.some(function (c) { return c.check !== 'Эффективно'; })) e.push('Проверка эффективности не выполнена или действие неэффективно.');
        }
        return e;
    }
    /* Следующий статус по состоянию действий: нет действий - расследование; есть невыполненные - действия назначены; все сделаны - проверка эффективности. */
    function statusFor(n, capas) {
        if (n.status === 'Закрыто') return 'Закрыто';
        if (!capas.length) return n.status === 'Зарегистрировано' ? 'Зарегистрировано' : 'Расследование';
        if (capas.some(function (c) { return c.done === null; })) return 'Действия назначены';
        return 'Проверка эффективности';
    }
    /* Проверка эффективности действия: срок = дата выполнения плюс N дней. */
    function checkDue(doneDay, days) { return doneDay === null ? null : doneDay + days; }

    /* Повторяющиеся причины: число за окно, по кварталам, поставщики, признак повтора и повтор после «эффективного» действия. */
    function causes(ncrs, capas, today, windowDays, threshold) {
        var by = {};
        ncrs.forEach(function (n) { if (!n.cause) return; var c = by[n.cause] = by[n.cause] || { cause: n.cause, total: 0, inWin: 0, q: {}, sups: {}, last: 0, items: [], effectiveAt: null }; c.total++; c.q[quarter(n.found)] = (c.q[quarter(n.found)] || 0) + 1; if (today - n.found <= windowDays) c.inWin++; if (n.sup) c.sups[n.sup] = (c.sups[n.sup] || 0) + 1; c.last = Math.max(c.last, n.found); c.items.push(n); });
        var byNo = {}; ncrs.forEach(function (n) { byNo[n.no] = n; });
        capas.forEach(function (a) { var n = byNo[a.ncrNo]; if (!n || a.check !== 'Эффективно' || a.checkDate === null) return; var c = by[n.cause]; if (c && (c.effectiveAt === null || a.checkDate > c.effectiveAt)) c.effectiveAt = a.checkDate; });
        var list = Object.keys(by).map(function (k) {
            var c = by[k]; c.repeat = c.inWin >= threshold; c.after = c.effectiveAt === null ? 0 : c.items.filter(function (n) { return n.found > c.effectiveAt; }).length;
            c.topSup = Object.keys(c.sups).sort(function (a, b) { return c.sups[b] - c.sups[a]; })[0] || ''; return c;
        });
        return list.sort(function (a, b) { return b.inWin - a.inWin || b.total - a.total; });
    }
    /* Отчёт по поставщикам: партии, отклонения при входном контроле, несоответствия, главная причина. */
    function suppliers(raws, protocols, ncrs, today, windowDays) {
        var by = {};
        function g(n) { return by[n] = by[n] || { sup: n, batches: 0, rejected: 0, ncr: 0, causes: {} }; }
        raws.forEach(function (r) { if (today - r.date <= windowDays) g(r.sup).batches++; });
        var rawBy = {}; raws.forEach(function (r) { rawBy[r.no] = r; });
        protocols.forEach(function (p) { var r = rawBy[p.rawNo]; if (r && today - r.date <= windowDays && p.result === 'Отклонение') g(r.sup).rejected++; });
        ncrs.forEach(function (n) { if (n.sup && today - n.found <= windowDays) { var s = g(n.sup); s.ncr++; s.causes[n.cause] = (s.causes[n.cause] || 0) + 1; } });
        return Object.keys(by).map(function (k) { var s = by[k]; s.pct = s.batches ? Math.round(100 * s.rejected / s.batches) : 0; s.top = Object.keys(s.causes).sort(function (a, b) { return s.causes[b] - s.causes[a]; })[0] || ''; return s; }).sort(function (a, b) { return b.ncr - a.ncr || b.pct - a.pct; });
    }
    /* Показатели: время расследования рекламации, доля действий в срок, просрочки. */
    function kpi(ncrs, claims, capas, today) {
        var hrs = claims.filter(function (c) { return c.hours > 0; }).map(function (c) { return c.hours; });
        var doneCapa = capas.filter(function (a) { return a.done !== null; }), onTime = doneCapa.filter(function (a) { return a.done <= a.due; });
        var open = ncrs.filter(function (n) { return n.status !== 'Закрыто'; });
        return { avgHours: hrs.length ? Math.round(hrs.reduce(function (s, x) { return s + x; }, 0) / hrs.length) : 0, capaOnTime: doneCapa.length ? Math.round(100 * onTime.length / doneCapa.length) : 0, open: open.length,
            late: open.filter(function (n) { return n.due < today; }).length, noOwner: open.filter(function (n) { return !owned(n.owner); }).length };
    }
    function csv(rows, cols) {
        function q(v) { v = v === undefined || v === null ? '' : String(v); return /[";\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
        return [cols.map(function (c) { return q(c.t); }).join(';')].concat(rows.map(function (r) { return cols.map(function (c) { return q(typeof c.v === 'function' ? c.v(r) : r[c.k]); }).join(';'); })).join('\r\n');
    }
    return { num: num, fromIso: fromIso, isoOf: isoOf, parseD: parseD, fmtD: fmtD, fmtDM: fmtDM, wd: wd, plural: plural, quarter: quarter, owned: owned, dueFor: dueFor, light: light, escalated: escalated, registry: registry, sortRegistry: sortRegistry, buckets: buckets,
        index: index, trace: trace, usedIn: usedIn, blockPlan: blockPlan, shippedAfterBlock: shippedAfterBlock, candidates: candidates, inspect: inspect, ncrFromInspection: ncrFromInspection, validateNcr: validateNcr, closeErrors: closeErrors, statusFor: statusFor,
        checkDue: checkDue, causes: causes, suppliers: suppliers, kpi: kpi, csv: csv };
});
