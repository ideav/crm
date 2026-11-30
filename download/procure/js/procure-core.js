/* PROCURE: чистые функции расчёта закупок (потребление, точка заказа, автозаказ, лимиты, заказы). Без DOM и сети. */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ProcureCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    var DAY = 86400000;
    function num(v) {
        var n = parseFloat(String(v === undefined || v === null || v === '' ? 0 : v).replace(',', '.'));
        return isNaN(n) ? 0 : n;
    }
    function round2(x) { return Math.round(x * 100) / 100; }
    function toIso(v) {
        if (!v) return '';
        var m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(String(v));
        if (m) return m[3] + '-' + m[2] + '-' + m[1];
        return String(v).slice(0, 10);
    }
    function addDays(iso, n) { return new Date(Date.UTC(+iso.slice(0,4), +iso.slice(5,7)-1, +iso.slice(8,10)) + n*DAY).toISOString().slice(0,10); }
    function diffDays(a, b) { return Math.round((Date.UTC(+b.slice(0,4),+b.slice(5,7)-1,+b.slice(8,10)) - Date.UTC(+a.slice(0,4),+a.slice(5,7)-1,+a.slice(8,10))) / DAY); }
    function roundUpTo(x, step) {
        if (!step || step <= 0) return Math.ceil(x);
        return Math.ceil(x / step) * step;
    }
    /* Среднедневное потребление: строки [{date, qty}] в окне [from, to] (даты ISO) делятся на длину окна. */
    function avgDaily(rows, from, to) {
        var days = diffDays(from, to) + 1;
        var total = 0;
        rows.forEach(function (r) { var d = toIso(r.date); if (d >= from && d <= to) total += num(r.qty); });
        return { avg: round2(total / days), total: total, days: days };
    }
    /* Потребление по неделям, от последней даты назад: [{from,to,qty}] для спарклайна. */
    function weekly(rows, today, weeks) {
        var end = toIso(today), out = [];
        for (var w = weeks - 1; w >= 0; w--) {
            var to = addDays(end, -7 * w), from = addDays(to, -6), q = 0;
            rows.forEach(function (r) { var d = toIso(r.date); if (d >= from && d <= to) q += num(r.qty); });
            out.push({ from: from, to: to, qty: round2(q) });
        }
        return out;
    }
    function daysLeft(stock, transit, avg) {
        if (avg <= 0) return stock + transit > 0 ? Infinity : null;
        return round2((stock + transit) / avg);
    }
    /* Точка заказа: среднее потребление на срок поставки + страховой запас, с сезонностью. */
    function reorderPoint(avg, leadDays, safetyDays, season) {
        return round2(avg * (leadDays + safetyDays) * (season || 1));
    }
    /* Целевой запас: покрытие срока поставки + страхового запаса + нормы запаса позиции. */
    function targetStock(avg, leadDays, safetyDays, normDays, season) {
        return round2(avg * (leadDays + safetyDays + normDays) * (season || 1));
    }
    /* Расчёт позиции плана. item: {name, price, point, normDays, minLot, leadDays, supplier};
       stock/transit - количества; use - {avg}; p - {safetyDays, season}. */
    function planRow(item, stock, transit, avg, p) {
        var lead = num(item.leadDays), safety = num(p.safetyDays), season = num(p.season) || 1;
        var target = targetStock(avg, lead, safety, num(item.normDays), season);
        var point = reorderPoint(avg, lead, safety, season);
        var left = daysLeft(stock, transit, avg);
        var need = round2(target - stock - transit);
        var qty = need >= num(item.minLot) && need > 0 ? roundUpTo(need, num(item.minLot)) : 0;
        var status;
        var horizon = (lead + safety) || 1;
        if (left !== null && left < horizon) status = 'deficit';
        else if (stock + transit < point) status = 'deficit';
        else if (qty > 0) status = 'order';
        else if (need <= 0 && stock > target && left !== null && left > (lead + safety + num(item.normDays)) * season * 1.5) status = 'excess';
        else status = 'norm';
        /* излишек считается по наличию: то, что уже в пути, излишком не является */
        var frozen = status === 'excess' ? round2(Math.max(0, stock - target) * num(item.price)) : 0;
        return { name: item.name, supplier: item.supplier, leadDays: lead, stock: stock, transit: transit, avg: avg,
            daysLeft: left, point: point, target: target, need: Math.max(0, need), qty: qty,
            amount: round2(qty * num(item.price)), frozen: frozen, status: status };
    }
    /* Заявка: превышение лимита подразделения и число ступеней согласования. */
    function requestCheck(sum, limit, secondStepOn) {
        var over = round2(Math.max(0, sum - num(limit)));
        var needsSecond = !!(secondStepOn && over > 0);
        return { over: over, needsSecond: needsSecond };
    }
    /* Статус заявки после решения директора. */
    function approveStatus(sum, limit, secondStepOn, stage1Done) {
        var c = requestCheck(sum, limit, secondStepOn);
        if (!c.needsSecond) return 'Согласована';
        return stage1Done ? 'Согласована' : 'Согласована (ступень 1)';
    }
    /* Сборка заказов по поставщикам из строк плана. lines: [{name, supplier, leadDays, qty, price, minSum}]. */
    function groupBySupplier(lines) {
        var m = {};
        lines.forEach(function (l) {
            if (!num(l.qty)) return;
            var g = m[l.supplier] || (m[l.supplier] = { supplier: l.supplier, leadDays: num(l.leadDays), rows: [], sum: 0, minSum: num(l.minSum) });
            g.rows.push({ name: l.name, qty: num(l.qty), price: num(l.price), amount: round2(num(l.qty) * num(l.price)) });
            g.sum = round2(g.sum + num(l.qty) * num(l.price));
            if (num(l.leadDays) < g.leadDays) g.leadDays = num(l.leadDays);
        });
        return Object.keys(m).sort().map(function (k) {
            var g = m[k];
            g.belowMin = num(g.minSum) > 0 && g.sum < num(g.minSum);
            return g;
        });
    }
    /* Дата прихода заказа: today + срок поставки. */
    function etaDate(today, leadDays) { return addDays(toIso(today), num(leadDays)); }
    /* Сводка дефицита/излишков по строкам плана. */
    function deficitSummary(rows) {
        var deficit = [], excess = [], orderTotal = 0, frozenTotal = 0;
        rows.forEach(function (r) {
            if (r.status === 'deficit' || r.status === 'order') { deficit.push(r); orderTotal += r.amount; }
            if (r.status === 'excess') { excess.push(r); frozenTotal += r.frozen; }
        });
        deficit.sort(function (a, b) { return (a.daysLeft === null ? 1e15 : a.daysLeft) - (b.daysLeft === null ? 1e15 : b.daysLeft); });
        excess.sort(function (a, b) { return b.frozen - a.frozen; });
        return { deficit: deficit, excess: excess, orderTotal: round2(orderTotal), frozenTotal: round2(frozenTotal) };
    }
    /* Сумма позиций [{qty, price}] */
    function sumRows(rows) { return round2(rows.reduce(function (s, r) { return s + num(r.qty) * num(r.price); }, 0)); }
    /* Поля шапки новой заявки. «Статус заявки» не передаётся: у руководителя подразделения он
       только на чтение, начальное «На согласовании» ставит default реквизита. */
    function newRequestHead(name, fields) {
        var h = { 'Заявка подразделения': name };
        Object.keys(fields).forEach(function (k) { if (k !== 'Статус заявки') h[k] = fields[k]; });
        return h;
    }
    function toCsv(rows, cols) {
        var esc = function (v) { v = v === undefined || v === null ? '' : String(v); return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
        return cols.map(function (c) { return esc(c[1]); }).join(';') + '\n' +
            rows.map(function (r) { return cols.map(function (c) { return esc(r[c[0]]); }).join(';'); }).join('\n');
    }
    return {
        num: num, round2: round2, roundUpTo: roundUpTo, toIso: toIso, addDays: addDays, diffDays: diffDays,
        avgDaily: avgDaily, weekly: weekly, daysLeft: daysLeft, reorderPoint: reorderPoint, targetStock: targetStock,
        planRow: planRow, requestCheck: requestCheck, approveStatus: approveStatus, groupBySupplier: groupBySupplier,
        etaDate: etaDate, deficitSummary: deficitSummary, sumRows: sumRows, newRequestHead: newRequestHead, toCsv: toCsv
    };
});
