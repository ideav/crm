/* Проверки форм отчётности до отправки (демо): разбор формул контрольных соотношений, прогон правил с допуском, сверка показателей с учётом, причины нарушений, динамика. Без DOM и сети: работает и в браузере, и в Node. Коды показателей и правила демо, не официальная таксономия. */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.XbrlCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    var DAY = 86400000, NB = ' ';
    function num(x) { if (x === null || x === undefined || x === '') return 0; var n = parseFloat(String(x).replace(/\s/g, '').replace(',', '.')); return isNaN(n) ? 0 : n; }
    function hasVal(x) { return x !== null && x !== undefined && x !== '' && !isNaN(parseFloat(String(x).replace(',', '.'))); }
    function fromIso(s) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s); return m ? Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY) : null; }
    function parseD(s) {
        if (s === null || s === undefined || s === '') return null;
        s = String(s).trim(); var m;
        if ((m = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(s))) return Math.round(Date.UTC(+m[3], +m[2] - 1, +m[1]) / DAY);
        if ((m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s))) return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY);
        if ((m = /^(\d{4})(\d{2})(\d{2})$/.exec(s))) return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY);
        return null;
    }
    function p2(n) { return (n < 10 ? '0' : '') + n; }
    function fmtD(d) { if (d === null || d === undefined) return ''; var x = new Date(d * DAY); return p2(x.getUTCDate()) + '.' + p2(x.getUTCMonth() + 1) + '.' + x.getUTCFullYear(); }
    function wd(d) { return ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'][new Date(d * DAY).getUTCDay()]; }
    function plural(n, a, b, c) { var m = Math.abs(n) % 100, k = m % 10; return n + ' ' + (m > 10 && m < 20 ? c : k === 1 ? a : k >= 2 && k <= 4 ? b : c); }
    /* Число с пробелами между разрядами, минус - настоящий. */
    function fmtN(n, digits) {
        if (n === null || n === undefined || isNaN(n)) return '-';
        var neg = n < 0, s = Math.abs(n).toFixed(digits || 0), parts = s.split('.');
        parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, NB);
        return (neg ? '−' : '') + parts.join(',');
    }
    function fmtSigned(n) { return (n > 0 ? '+' : '') + fmtN(n); }

    /* ---------- формулы ---------- */
    var TERM = /^([+-]?)\s*(?:([A-Z]{2,3}-\d{2,3})(@prev)?|(\d+(?:[.,]\d+)?))\s*/;
    /* Формула: сумма слагаемых; слагаемое - код показателя (с @prev - прошлый период) или число. */
    function parseExpr(str) {
        var s = String(str === undefined || str === null ? '' : str).trim(), terms = [], first = true, m;
        if (!s) return { error: 'формула пустая', terms: [] };
        while (s.length) {
            m = TERM.exec(s);
            if (!m || !m[0].length || (!first && !m[1])) return { error: 'не разобрано: «' + s.slice(0, 18) + '»', terms: terms };
            terms.push({ sign: m[1] === '-' ? -1 : 1, code: m[2] || null, prev: !!m[3], k: m[4] ? num(m[4]) : null });
            s = s.slice(m[0].length); first = false;
        }
        return { error: null, terms: terms };
    }
    function codesOf(str) { var e = parseExpr(str), r = []; e.terms.forEach(function (t) { if (t.code && r.indexOf(t.code) < 0) r.push(t.code); }); return r; }
    /* Значение формулы по значениям текущего и прошлого периода (карты код -> число). */
    function evalExpr(str, cur, prev) {
        var e = parseExpr(str), sum = 0, missing = [], parts = [];
        if (e.error) return { error: e.error, value: null, missing: [], text: '' };
        e.terms.forEach(function (t, i) {
            if (t.code === null) { sum += t.sign * t.k; parts.push((i ? (t.sign < 0 ? ' − ' : ' + ') : (t.sign < 0 ? '−' : '')) + fmtN(t.k)); return; }
            var src = t.prev ? prev : cur, v = src ? src[t.code] : undefined, nm = t.code + (t.prev ? ' (пред.)' : '');
            if (v === undefined || v === null) { missing.push(nm); parts.push((i ? (t.sign < 0 ? ' − ' : ' + ') : (t.sign < 0 ? '−' : '')) + nm + ' [нет]'); return; }
            sum += t.sign * v;
            parts.push((i ? (t.sign < 0 ? ' − ' : ' + ') : (t.sign < 0 ? '−' : '')) + nm + ' (' + fmtN(v) + ')');
        });
        return { error: null, value: missing.length ? null : sum, missing: missing, text: parts.join('') };
    }
    var OPS = ['=', '>=', '<=', 'динамика'];
    /* Правило -> замечания к вводу (до сохранения). known - коды показателей базы. */
    function validateRule(r, known) {
        var errs = [], L = parseExpr(r.left), R = parseExpr(r.right);
        if (!r.code) errs.push('Нужен код правила');
        if (OPS.indexOf(r.op) < 0) errs.push('Сравнение: одно из =, >=, <=, динамика');
        if (L.error) errs.push('Левая часть: ' + L.error);
        if (R.error) errs.push('Правая часть: ' + R.error);
        [].concat(codesOf(r.left), codesOf(r.right)).forEach(function (c) { if (known && known.indexOf(c) < 0) errs.push('Показателя ' + c + ' нет в формах'); });
        if (r.op === 'динамика') {
            if (!/@prev/.test(r.right || '')) errs.push('Для динамики справа нужен показатель прошлого периода (код@prev)');
            if (!(num(r.tolPct) > 0)) errs.push('Для динамики задайте допуск в процентах больше нуля');
        }
        if (r.tol !== '' && r.tol !== undefined && num(r.tol) < 0) errs.push('Допуск не может быть отрицательным');
        return errs;
    }
    /* Один прогон правила. params: tol - допуск по умолчанию, тыс. руб. */
    function evalRule(r, cur, prev, params) {
        var L = evalExpr(r.left, cur, prev), R = evalExpr(r.right, cur, prev), out = { rule: r, status: 'ok', left: L.value, right: R.value, diff: null, text: '', note: '' };
        if (L.error || R.error) { out.status = 'skip'; out.note = L.error || R.error; return out; }
        if (L.missing.length || R.missing.length) {
            var ms = L.missing.concat(R.missing); out.status = 'skip';
            out.note = ms.some(function (x) { return /пред/.test(x); }) ? 'нет данных прошлого периода' : 'нет значений: ' + ms.join(', ');
            return out;
        }
        var tol = hasVal(r.tol) ? num(r.tol) : (params && params.tol !== undefined ? params.tol : 0);
        out.diff = L.value - R.value; out.tol = tol;
        out.text = L.text + ' ' + (r.op === 'динамика' ? 'к' : r.op) + ' ' + R.text;
        if (r.op === '=') { if (Math.abs(out.diff) > tol) out.status = 'fail'; }
        else if (r.op === '>=') { if (L.value < R.value - tol) out.status = 'fail'; }
        else if (r.op === '<=') { if (L.value > R.value + tol) out.status = 'fail'; }
        else if (r.op === 'динамика') {
            var lim = num(r.tolPct) || (params && params.pct) || 30;
            out.pct = R.value === 0 ? (L.value === 0 ? 0 : 100) : Math.round((L.value - R.value) / Math.abs(R.value) * 1000) / 10;
            out.tolPct = lim; if (Math.abs(out.pct) > lim) out.status = 'fail';
            out.text = L.text + ' к ' + R.text + ': ' + (out.pct > 0 ? '+' : '') + String(out.pct).replace('.', ',') + '% при допуске ±' + lim + '%';
        }
        return out;
    }
    /* Прогон библиотеки правил: только активные; итог по серьёзности. */
    function runChecks(rules, cur, prev, params) {
        var res = rules.filter(function (r) { return r.active !== false; }).map(function (r) { return evalRule(r, cur, prev, params); });
        var sum = { errors: 0, warnings: 0, ok: 0, skipped: 0 };
        res.forEach(function (x) {
            if (x.status === 'ok') sum.ok++; else if (x.status === 'skip') sum.skipped++;
            else if (x.rule.severity === 'Предупреждение') sum.warnings++; else sum.errors++;
        });
        return { results: res, summary: sum, fails: res.filter(function (x) { return x.status === 'fail'; }) };
    }
    /* Расчётные показатели: formula у показателя - сумма других; считаем в порядке зависимостей. */
    function derive(inds, values) {
        var out = {}, k, n = 0, left;
        Object.keys(values).forEach(function (c) { out[c] = values[c]; });
        left = inds.filter(function (i) { return i.formula; });
        while (left.length && n++ < 10) {
            left = left.filter(function (i) {
                var r = evalExpr(i.formula, out, null);
                if (r.value === null || r.error) return true;
                out[i.code] = r.value; return false;
            });
        }
        return out;
    }
    function dependsOn(code, indBy, seen) {
        seen = seen || {}; var i = indBy[code]; if (!i || !i.formula || seen[code]) return [code];
        seen[code] = 1; var r = [];
        codesOf(i.formula).forEach(function (c) { dependsOn(c, indBy, seen).forEach(function (x) { if (r.indexOf(x) < 0) r.push(x); }); });
        return r;
    }

    /* ---------- сверка с учётом ---------- */
    /* Учётное значение показателя, тыс. руб.: сумма сальдо счетов привязки со знаком + принятые добавки. */
    function accounting(maps, osv, corrs) {
        var bal = {}, out = {};
        osv.forEach(function (o) { bal[o.acc] = (bal[o.acc] || 0) + num(o.saldo); });
        maps.forEach(function (m) {
            var a = out[m.code] || (out[m.code] = { code: m.code, accounts: [], sumRub: 0, corr: 0, pending: 0 });
            var s = bal[m.acc] === undefined ? 0 : bal[m.acc];
            a.accounts.push({ acc: m.acc, sign: m.sign, saldo: s, found: bal[m.acc] !== undefined }); a.sumRub += m.sign * s;
        });
        (corrs || []).forEach(function (c) {
            var a = out[c.code]; if (!a) a = out[c.code] = { code: c.code, accounts: [], sumRub: 0, corr: 0, pending: 0 };
            if (c.state === 'Принята') a.corr += num(c.amount); else if (c.state === 'На согласовании') a.pending += num(c.amount);
        });
        Object.keys(out).forEach(function (k) { out[k].base = Math.round(out[k].sumRub / 1000); out[k].total = out[k].base + out[k].corr; });
        return out;
    }
    /* Строки сверки: показатель - значение в форме - учёт - разрыв (допуск tol). */
    function reconcile(inds, values, acct, tol) {
        return inds.map(function (i) {
            var a = acct[i.code], v = values[i.code], row = { code: i.code, ind: i, value: v === undefined ? null : v };
            if (i.formula) { row.status = 'calc'; return row; }
            if (!a || !a.accounts.length) { row.status = 'manual'; row.acct = a || null; return row; }
            row.acct = a; row.book = a.total; row.gap = v === undefined ? null : v - a.total;
            row.status = row.gap === null ? 'nodata' : Math.abs(row.gap) > (tol || 0) ? 'gap' : 'ok';
            return row;
        });
    }
    function unmapped(osv, maps) {
        var m = {}; maps.forEach(function (x) { m[x.acc] = 1; });
        return osv.filter(function (o) { return !m[o.acc] && num(o.saldo) !== 0; });
    }
    /* Почему не сходится: расхождения с учётом у показателей, из которых собрана проверка. */
    function explain(res, indBy, recon) {
        var rb = {}; recon.forEach(function (r) { rb[r.code] = r; });
        var codes = [].concat(codesOf(res.rule.left), codesOf(res.rule.right)), seen = {}, out = [];
        codes.forEach(function (c) { dependsOn(c, indBy).forEach(function (l) {
            var r = rb[l]; if (!r || seen[l]) return; seen[l] = 1;
            if (r.status === 'gap') out.push({ code: l, gap: r.gap, value: r.value, book: r.book, pending: r.acct ? r.acct.pending : 0 });
        }); });
        return out.sort(function (a, b) { return (b.pending ? 1 : 0) - (a.pending ? 1 : 0); });
    }
    function explainText(list) {
        return list.map(function (e) {
            return e.code + ': в форме ' + fmtN(e.value) + ', по учёту ' + fmtN(e.book) + ' (' + fmtSigned(e.gap) + ')' + (e.pending ? ', есть добавка на согласовании ' + fmtN(e.pending) : '');
        }).join('; ');
    }
    /* Новые нарушения прогона: статус и комментарий переносятся, если такое же нарушение уже разобрано. */
    function carryStatus(prevViol, fails) {
        var by = {}; (prevViol || []).forEach(function (v) { by[v.ruleCode] = v; });
        return fails.map(function (f) {
            var p = by[f.rule.code], same = p && p.left === f.left && p.right === f.right;
            return { res: f, state: same && p.state !== 'Исправлено' ? p.state : 'Новое', comment: same && p.state === 'Принято с обоснованием' ? p.comment : '' };
        });
    }
    /* Допустимо ли принять нарушение без правки: только предупреждение и только с обоснованием. */
    function acceptError(sev, comment) {
        if (sev !== 'Предупреждение') return 'Ошибку нельзя принять: исправьте данные или обоснуйте в форме отчётности';
        if (String(comment || '').trim().length < 10) return 'Напишите обоснование (от 10 знаков): оно уйдёт в журнал для аудитора';
        return null;
    }
    /* Готовность к подписи: нет открытых ошибок, нет расхождений с учётом сверх допуска (по настройке). */
    function readiness(viol, recon, params) {
        var open = viol.filter(function (v) { return v.state === 'Новое' || v.state === 'В работе'; });
        var errs = open.filter(function (v) { return v.sev !== 'Предупреждение'; }), warns = open.filter(function (v) { return v.sev === 'Предупреждение'; });
        var gaps = recon.filter(function (r) { return r.status === 'gap'; });
        var blockers = [];
        if (errs.length) blockers.push(plural(errs.length, 'открытая ошибка контроля', 'открытые ошибки контроля', 'открытых ошибок контроля'));
        if (params && params.blockGaps && gaps.length) blockers.push(plural(gaps.length, 'расхождение с учётом', 'расхождения с учётом', 'расхождений с учётом'));
        if (params && params.blockWarns && warns.length) blockers.push(plural(warns.length, 'предупреждение без обоснования', 'предупреждения без обоснования', 'предупреждений без обоснования'));
        return { ready: !blockers.length, blockers: blockers, errors: errs.length, warns: warns.length, gaps: gaps.length };
    }
    function trend(code, periods, valuesBy) {
        return periods.map(function (p) { var m = valuesBy[p.id]; return { period: p, v: m && m[code] !== undefined ? m[code] : null }; });
    }
    function toCsv(rows, cols) {
        function q(s) { s = String(s === undefined || s === null ? '' : s); return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
        return [cols.map(function (c) { return q(c.t); }).join(';')].concat(rows.map(function (r) { return cols.map(function (c) { return q(c.f(r)); }).join(';'); })).join('\r\n');
    }
    return {
        num: num, hasVal: hasVal, fromIso: fromIso, parseD: parseD, fmtD: fmtD, wd: wd, plural: plural, fmtN: fmtN, fmtSigned: fmtSigned,
        parseExpr: parseExpr, codesOf: codesOf, evalExpr: evalExpr, validateRule: validateRule, evalRule: evalRule, runChecks: runChecks, derive: derive, dependsOn: dependsOn,
        accounting: accounting, reconcile: reconcile, unmapped: unmapped, explain: explain, explainText: explainText, carryStatus: carryStatus, acceptError: acceptError,
        readiness: readiness, trend: trend, toCsv: toCsv, OPS: OPS
    };
});
