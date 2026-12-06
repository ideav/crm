/* Трекер с живой спецификацией: чистые функции (спека, условия переходов, детектор «нет продолжения», варианты «куда дальше», цикл одобрения, отчёты). Без DOM и сети: работает в браузере и в Node. */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.TrackerCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    var HOUR = 3600000;
    var SIDES = ['Передающий', 'Принимающий', 'Бизнес-администратор'];

    function num(v) { var n = parseFloat(String(v === undefined || v === null ? '' : v).replace(/\s/g, '').replace(',', '.')); return isNaN(n) ? 0 : n; }
    /* 'ДД.ММ.ГГГГ' или 'ГГГГ-ММ-ДД' -> 'ГГГГ-ММ-ДД' */
    function toIso(v) {
        if (!v) return '';
        var m = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(v);
        return m ? m[3] + '-' + m[2] + '-' + m[1] : String(v).slice(0, 10);
    }
    function toDmy(s) { return s ? s.slice(0, 10).split('-').reverse().join('.') : ''; }
    function stamp(date, time) { var p = toIso(date).split('-'), t = String(time || '00:00').split(':'); return Date.UTC(+p[0], +p[1] - 1, +p[2], +t[0] || 0, +t[1] || 0); }
    function hoursBetween(d1, t1, d2, t2) { return Math.max(0, Math.round((stamp(d2, t2) - stamp(d1, t1)) / HOUR)); }
    function fmtHours(h) { if (h < 24) return h + ' ч'; var d = Math.floor(h / 24), r = h % 24; return d + ' дн' + (r ? ' ' + r + ' ч' : ''); }
    function isFinal(step) { return !!step && step.kind === 'Конечное'; }

    /* Условие перехода: «Поле оп значение», оп: >= <= != > < =. Пусто — всегда да. */
    function parseCond(c) {
        c = String(c || '').trim();
        if (!c) return null;
        var m = /^(.+?)\s*(>=|<=|!=|>|<|=)\s*(.*)$/.exec(c);
        return m ? { field: m[1].trim(), op: m[2], value: m[3].trim() } : { bad: c };
    }
    function evalCond(c, obj) {
        var p = parseCond(c);
        if (!p) return true;
        if (p.bad) return false;
        var a = obj ? obj[p.field] : undefined, b = p.value;
        if (a === undefined || a === null) a = '';
        var numeric = /^-?[\d\s]+([.,]\d+)?$/.test(String(b)) && /^-?[\d\s]*([.,]\d+)?$/.test(String(a)) && String(a) !== '';
        var x = numeric ? num(a) : String(a).toLowerCase(), y = numeric ? num(b) : String(b).toLowerCase();
        switch (p.op) {
            case '>=': return x >= y; case '<=': return x <= y; case '>': return x > y; case '<': return x < y;
            case '!=': return x !== y; default: return x === y;
        }
    }
    function condText(c) {
        var p = parseCond(c);
        if (!p) return '';
        if (p.bad) return p.bad;
        var v = /^\d+$/.test(p.value) ? String(p.value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') : '«' + p.value + '»';
        var op = { '>=': '≥', '<=': '≤', '!=': '≠', '>': '>', '<': '<', '=': '=' }[p.op];
        return p.field.toLowerCase() + ' ' + op + ' ' + v;
    }

    /* Состояние перехода по голосам сторон текущей версии.
       effective — действует (записан «Действует» или все стороны согласны); counter — есть контрпредложение; proposed — ждёт голосов. */
    function transitionState(tr, votes, today) {
        var ver = num(tr.version) || 1;
        var cur = (votes || []).filter(function (v) { return v.proposal === tr.code; });
        if (tr.status === 'Действует') return { state: tr.since && today && tr.since > today ? 'scheduled' : 'effective', since: tr.since, version: ver, pending: [], counter: null, votes: cur };
        if (tr.status === 'Отменён') return { state: 'cancelled', version: ver, pending: [], counter: null, votes: cur };
        var counter = null, pending = [], last = '';
        var sides = sidesOf(cur);
        sides.forEach(function (side) {
            var v = cur.filter(function (x) { return x.side === side; })[0];
            if (v && num(v.version) === ver && v.decision === 'Контрпредложение' && !counter) counter = v;
            if (!v || num(v.version) !== ver || v.decision !== 'Согласен') pending.push(side);
            else if (v.date > last) last = v.date;
        });
        if (counter) return { state: 'counter', version: ver, pending: pending, counter: counter, votes: cur };
        if (!pending.length && sides.length) return { state: 'effective', since: last || today, version: ver, pending: [], counter: null, votes: cur, derived: true };
        return { state: 'proposed', version: ver, pending: pending, counter: null, votes: cur };
    }
    function sidesOf(votes) { var s = []; SIDES.forEach(function (x) { if (votes.some(function (v) { return v.side === x; })) s.push(x); }); return s.length ? s : SIDES.slice(); }

    /* Спека: шаги по порядку, переходы с состоянием. */
    function buildSpec(steps, trans, votes, today) {
        var list = (steps || []).slice().sort(function (a, b) { return num(a.order) - num(b.order); });
        var by = {}; list.forEach(function (s) { by[s.name] = s; });
        var all = (trans || []).map(function (t) { var st = transitionState(t, votes, today); return Object.assign({}, t, { st: st }); });
        var out = {}; list.forEach(function (s) { out[s.name] = []; });
        all.forEach(function (t) { (out[t.from] = out[t.from] || []).push(t); });
        return { steps: list, by: by, trans: all, out: out, today: today };
    }
    function effectiveOut(spec, step) { return (spec.out[step] || []).filter(function (t) { return t.st.state === 'effective'; }); }
    /* Куда заявка может идти по правилу: действующие переходы из её шага, условие выполнено. */
    function nextSteps(spec, req) { return effectiveOut(spec, req.step).filter(function (t) { return evalCond(t.cond, req.fields || req); }); }
    function isUncertain(spec, req) { var s = spec.by[req.step]; return !!s && !isFinal(s) && nextSteps(spec, req).length === 0; }

    /* Журнал заявки по времени. */
    function chain(journal, reqCode) {
        return (journal || []).filter(function (e) { return e.req === reqCode; }).sort(function (a, b) { return stamp(a.date, a.time) - stamp(b.date, b.time) || String(a.code).localeCompare(String(b.code)); });
    }
    function moves(journal, reqCode) { return chain(journal, reqCode).filter(function (e) { return e.kind === 'Шаг' || e.kind === 'Исключение'; }); }
    /* Когда заявка вошла в текущий шаг: последнее событие «Шаг/Исключение» с этим шагом. */
    function enteredAt(journal, req) {
        var ev = moves(journal, req.code).filter(function (e) { return e.step === req.step; });
        var e = ev[ev.length - 1];
        return e ? { date: e.date, time: e.time, ev: e } : { date: req.since || '', time: '00:00', ev: null };
    }
    /* Детектор живой спеки: заявки, у шага которых нет продолжения. Запись spec.uncertainty — одна на вход в шаг (без дублей). */
    function detect(spec, reqs, journal) {
        return (reqs || []).filter(function (r) { return isUncertain(spec, r); }).map(function (r) {
            var at = enteredAt(journal, r);
            var logged = chain(journal, r.code).some(function (e) { return e.kind === 'Неопределённость' && e.step === r.step && stamp(e.date, e.time) >= stamp(at.date, at.time); });
            return { req: r, step: r.step, since: at, logged: logged };
        });
    }
    /* Откуда заявка пришла в текущий шаг. */
    function cameFrom(journal, req) {
        var ev = moves(journal, req.code);
        for (var i = ev.length - 1; i > 0; i--) if (ev[i].step === req.step && ev[i - 1].step !== req.step) return ev[i - 1].step;
        return '';
    }
    function big(x) { return num(x) >= 1000000; }
    /* Варианты «куда дальше» для шага без продолжения: похожие заявки, регламент, предложения на согласовании и обычный путь по спеке. */
    function variants(spec, req, journal, regs) {
        var cand = {}, f = req.fields || {};
        function add(step, score, why) {
            if (!step || step === req.step || !spec.by[step]) return;
            var c = cand[step] = cand[step] || { step: step, score: 0, why: [] };
            c.score += score; c.why.push(why);
        }
        var codes = {};
        (journal || []).forEach(function (e) { if (e.req !== req.code) codes[e.req] = 1; });
        Object.keys(codes).forEach(function (code) {
            var ev = moves(journal, code);
            for (var i = 0; i < ev.length - 1; i++) {
                if (ev[i].step !== req.step || ev[i + 1].step === req.step) continue;
                var w = 1, same = [];
                if (ev[i].reqKind && ev[i].reqKind === f['Вид заявки']) { w += 1; same.push('тот же вид'); }
                if (ev[i].reqSum !== undefined && ev[i].reqSum !== '' && big(ev[i].reqSum) === big(f['Сумма заявки'])) { w += 1; same.push(big(ev[i].reqSum) ? 'сумма от 1 млн' : 'сумма до 1 млн'); }
                add(ev[i + 1].step, w, 'похожая ' + code + (same.length ? ' (' + same.join(', ') + ')' : '') + (ev[i + 1].kind === 'Исключение' ? ': решили исключением' : ': по правилу'));
            }
        });
        (regs || []).forEach(function (g) { if (g.step === req.step) add(g.next, 3, 'регламент, п. ' + g.name); });
        (spec.out[req.step] || []).forEach(function (t) { if (t.st.state === 'proposed' || t.st.state === 'counter') add(t.to, 1, 'предложение ' + t.code + ' на согласовании'); });
        var from = cameFrom(journal, req);
        if (from) effectiveOut(spec, from).forEach(function (t) { add(t.to, 1, 'обычный путь после «' + from + '»'); });
        return Object.keys(cand).map(function (k) { return cand[k]; }).sort(function (a, b) { return b.score - a.score || num(spec.by[a.step].order) - num(spec.by[b.step].order); });
    }

    /* Проверка спеки: нет старта/конечного, недостижимые шаги, тупики, переходы в никуда, дубли. */
    function lint(spec) {
        var issues = [], starts = spec.steps.filter(function (s) { return s.start; }), seen = {}, reach = {};
        if (!starts.length) issues.push({ kind: 'no-start', text: 'Нет стартового шага' });
        if (!spec.steps.some(isFinal)) issues.push({ kind: 'no-final', text: 'Нет конечного шага' });
        spec.trans.forEach(function (t) {
            if (t.st.state !== 'effective') return;
            if (!spec.by[t.to]) issues.push({ kind: 'dangling', step: t.from, text: 'Переход ' + t.code + ' ведёт в несуществующий шаг «' + t.to + '»' });
            var k = t.from + '>' + t.to + '>' + (t.cond || '');
            if (seen[k]) issues.push({ kind: 'duplicate', step: t.from, text: 'Дубль перехода «' + t.from + ' → ' + t.to + '» (' + seen[k] + ', ' + t.code + ')' });
            seen[k] = t.code;
        });
        var queue = starts.map(function (s) { return s.name; });
        queue.forEach(function (n) { reach[n] = 1; });
        while (queue.length) { var n = queue.shift(); effectiveOut(spec, n).forEach(function (t) { if (!reach[t.to] && spec.by[t.to]) { reach[t.to] = 1; queue.push(t.to); } }); }
        spec.steps.forEach(function (s) {
            if (!reach[s.name]) issues.push({ kind: 'unreachable', step: s.name, text: 'Шаг «' + s.name + '» недостижим от старта' });
            if (!isFinal(s) && !effectiveOut(spec, s.name).length) issues.push({ kind: 'dead-end', step: s.name, text: 'У шага «' + s.name + '» нет продолжения' });
        });
        return issues;
    }

    /* Застрявшие: время в шаге против норматива. */
    function stuck(spec, reqs, journal, nowDate, nowTime) {
        return (reqs || []).filter(function (r) { var s = spec.by[r.step]; return s && !isFinal(s); }).map(function (r) {
            var at = enteredAt(journal, r), h = hoursBetween(at.date, at.time, nowDate, nowTime), norm = num((spec.by[r.step] || {}).norm);
            return { req: r, hours: h, norm: norm, over: norm > 0 && h > norm, ratio: norm > 0 ? Math.round(h / norm * 10) / 10 : 0, uncertain: isUncertain(spec, r) };
        }).sort(function (a, b) { return (b.uncertain - a.uncertain) || (b.ratio - a.ratio); });
    }
    /* Метрики руководителя: доля исключений, время цикла закрытых, среднее время в шаге. */
    function metrics(journal) {
        var all = (journal || []).filter(function (e) { return (e.kind === 'Шаг' || e.kind === 'Исключение') && e.basis !== 'Старт процесса'; });
        var exc = all.filter(function (e) { return e.kind === 'Исключение'; }).length, cyc = [], inStep = {}, codes = {};
        (journal || []).forEach(function (e) { codes[e.req] = 1; });
        Object.keys(codes).forEach(function (k) {
            var ev = moves(journal, k);
            if (!ev.length) return;
            for (var i = 0; i < ev.length - 1; i++) (inStep[ev[i].step] = inStep[ev[i].step] || []).push(hoursBetween(ev[i].date, ev[i].time, ev[i + 1].date, ev[i + 1].time));
            var last = ev[ev.length - 1];
            if (last.step === 'Закрыта') cyc.push(hoursBetween(ev[0].date, ev[0].time, last.date, last.time));
        });
        function avg(a) { return a.length ? Math.round(a.reduce(function (s, x) { return s + x; }, 0) / a.length) : 0; }
        var steps = {}; Object.keys(inStep).forEach(function (k) { steps[k] = { avg: avg(inStep[k]), n: inStep[k].length }; });
        return { moves: all.length, exceptions: exc, excShare: all.length ? Math.round(exc / all.length * 1000) / 10 : 0, cycleAvg: avg(cyc), closed: cyc.length, steps: steps,
            uncertain: (journal || []).filter(function (e) { return e.kind === 'Неопределённость'; }).length };
    }

    /* Стороны одобрения перехода: передающий (руководитель подразделения шага-источника), принимающий (шага-цели), бизнес-администратор.
       Если объект никому не передаётся (одно подразделение) — две стороны. */
    function parties(spec, from, to, depts, ba) {
        var dep = {}; (depts || []).forEach(function (d) { dep[d.name] = d; });
        var a = dep[(spec.by[from] || {}).dept], b = dep[(spec.by[to] || {}).dept], out = [];
        if (a) out.push({ side: 'Передающий', name: a.head, login: a.login });
        if (b && (!a || b.name !== a.name)) out.push({ side: 'Принимающий', name: b.head, login: b.login });
        out.push({ side: 'Бизнес-администратор', name: ba.name, login: ba.login });
        return out;
    }
    function nextCode(codes, prefix, width) {
        var max = 0;
        (codes || []).forEach(function (c) { if (String(c).indexOf(prefix) === 0) max = Math.max(max, num(String(c).slice(prefix.length))); });
        return prefix + String(max + 1).padStart(width || 3, '0');
    }
    /* Как записать перемещение заявки: по правилу — «Шаг», перехода нет — «Исключение» с причиной. */
    function moveKind(spec, req, to) {
        var rule = nextSteps(spec, req).filter(function (t) { return t.to === to; })[0];
        return rule ? { kind: 'Шаг', basis: 'Переход «' + req.step + ' → ' + to + '»' + (rule.code.indexOf('ПР-') === 0 ? ', ' + rule.code : ''), rule: rule }
            : { kind: 'Исключение', basis: 'Перехода «' + req.step + ' → ' + to + '» нет в спецификации', rule: null };
    }
    /* Голос: отказа нет — либо «Согласен», либо контрпредложение (своё условие). */
    function votePatch(tr, decision, counter, today) {
        var ver = num(tr.version) || 1;
        var pc = parseCond(counter);
        if (decision === 'Контрпредложение' && (!pc || pc.bad)) throw new Error('Контрпредложение — это своё условие, например «Сумма заявки >= 1000000»');
        return { 'Решение стороны': decision, 'Версия голоса': ver, 'Контрпредложение': decision === 'Контрпредложение' ? counter : '', 'Дата голоса': today };
    }
    function canVote(vote, user, role) { return !!vote && (vote.login === user || /Бизнес-администратор/.test(role || '')) && vote.decision !== 'Согласен'; }
    /* Бизнес-администратор принимает контрпредложение: новая версия с условием автора; автор и администратор согласны, остальные голосуют заново. */
    function acceptCounter(tr, st, today) {
        if (!st.counter) throw new Error('Нет контрпредложения');
        var ver = (num(tr.version) || 1) + 1;
        var votes = st.votes.filter(function (v) { return v.id === st.counter.id || v.side === 'Бизнес-администратор'; })
            .map(function (v) { return { id: v.id, fields: { 'Решение стороны': 'Согласен', 'Версия голоса': ver, 'Контрпредложение': '', 'Дата голоса': today } }; });
        return { trans: { 'Условие перехода': st.counter.counter, 'Версия предложения': ver }, votes: votes };
    }
    /* Действия исполнителя в один тап: взять свободную, сдать дальше по правилу, «другое — написать как есть». */
    function queueActions(spec, req, user) {
        var mine = req.login === user, free = !req.login;
        return { take: free, mine: mine, next: mine ? nextSteps(spec, req) : [], other: mine, uncertain: isUncertain(spec, req) };
    }
    function money(x) { var n = Math.round(num(x)); return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ₽'; }

    /* --- Реквизиты задачи (crm#5846): «Реквизит задачи» (3906) — определения по процессу, «Значение реквизита» (3907) — значения заявки. --- */
    var COLOR_WORDS = { 'красный': '#d64545', 'оранжевый': '#ea7a1a', 'жёлтый': '#f2c230', 'зелёный': '#2e9d57', 'голубой': '#3aa6dd', 'синий': '#2f6fd6', 'фиолетовый': '#8a4fd6', 'серый': '#8a94a3', 'чёрный': '#1f2933' };
    function lowerYo(s) { return String(s || '').trim().toLowerCase().replace(/ё/g, 'е'); }
    /* Цвет метки: строка вариантов «значение = цвет» (слово из COLOR_WORDS или #RRGGBB). Не цвет — ''. */
    function labelColor(variants, value) {
        var want = lowerYo(value), out = '';
        if (!want) return '';
        String(variants || '').split(/\r?\n/).forEach(function (line) {
            var i = line.lastIndexOf('=');
            if (out || i < 0 || lowerYo(line.slice(0, i)) !== want) return;
            var c = lowerYo(line.slice(i + 1));
            if (/^#[0-9a-f]{6}$/.test(c)) { out = c; return; }
            Object.keys(COLOR_WORDS).forEach(function (w) { if (lowerYo(w) === c) out = COLOR_WORDS[w]; });
        });
        return out;
    }
    /* Цвет текста на фоне hex: тёмный или белый — что контрастнее (яркость по WCAG). */
    function labelText(hex) {
        var m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
        if (!m) return '#1f2933';
        var lum = [m[1], m[2], m[3]].map(function (h) { var c = parseInt(h, 16) / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); });
        var L = 0.2126 * lum[0] + 0.7152 * lum[1] + 0.0722 * lum[2];
        return (L + 0.05) / (0.0212 + 0.05) >= 1.05 / (L + 0.05) ? '#1f2933' : '#ffffff';
    }
    function dayNum(v) { var iso = toIso(v), p = iso.split('-'); return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? Date.UTC(+p[0], +p[1] - 1, +p[2]) / DAY_MS : null; }
    var DAY_MS = 86400000;
    /* Итог по «Формуле расчёта»: имена реквизитов, числа, + − × / и скобки; хвост после запятой («, в днях») — пояснение.
       Даты (types[имя] === 'дата') считаются в днях. Пустой аргумент, деление на 0, чужие символы — null. Округление до сотых. */
    function evalFormula(formula, vals, types) {
        var src = String(formula || '').split(',')[0].replace(/[×·]/g, '*').replace(/[−–]/g, '-').replace(/÷/g, '/');
        var names = Object.keys(vals || {}).sort(function (a, b) { return b.length - a.length; }), args = [], bad = false;
        names.forEach(function (n) {
            if (src.indexOf(n) < 0) return;
            var raw = vals[n], v = (types && types[n] === 'дата') ? dayNum(raw) : (String(raw === undefined || raw === null ? '' : raw).trim() === '' ? null : num(raw));
            if (v === null) bad = true;
            src = src.split(n).join(' $' + args.length + ' '); args.push(v);
        });
        if (bad) return null;
        var toks = src.match(/\$\d+|\d+(?:[.,]\d+)?|[-+*/()]|\S/g) || [], p = 0;
        function peek() { return toks[p]; }
        function prim() {
            var t = toks[p++];
            if (t === undefined) throw 0;
            if (t === '-') return -prim();
            if (t === '(') { var v = expr(); if (toks[p++] !== ')') throw 0; return v; }
            if (/^\$\d+$/.test(t)) return args[+t.slice(1)];
            if (/^\d/.test(t)) return parseFloat(t.replace(',', '.'));
            throw 0;
        }
        function term() { var v = prim(); while (peek() === '*' || peek() === '/') { var o = toks[p++], r = prim(); if (o === '/' && r === 0) throw 0; v = o === '*' ? v * r : v / r; } return v; }
        function expr() { var v = term(); while (peek() === '+' || peek() === '-') { var o = toks[p++], r = term(); v = o === '+' ? v + r : v - r; } return v; }
        try { var res = expr(); if (p !== toks.length || !isFinite(res)) return null; return Math.round(res * 100) / 100; } catch (e) { return null; }
    }
    /* Реквизиты процесса заявки по «Порядку». Процесс — по реквизитам, у которых у заявки есть значения.
       over — правки из карточки поверх сохранённого. Формулы пересчитываются, сохранённое значение формулы не показывается. */
    function reqFields(defs, values, code, over) {
        var mine = (values || []).filter(function (v) { return v.req === code; }), byName = {}, vals = {}, ids = {};
        (defs || []).forEach(function (d) { byName[d.name] = d; });
        mine.forEach(function (v) { vals[v.field] = v.value; ids[v.field] = v.id; });
        var proc = (mine.map(function (v) { return byName[v.field]; }).filter(Boolean)[0] || {}).process;
        if (!proc) return [];
        Object.keys(over || {}).forEach(function (k) { vals[k] = over[k]; });
        var own = defs.filter(function (d) { return d.process === proc; }).sort(function (a, b) { return num(a.order) - num(b.order); }), types = {}, plain = {};
        own.forEach(function (d) { types[d.name] = d.type; if (d.type !== 'формула') plain[d.name] = vals[d.name] === undefined ? '' : vals[d.name]; });
        return own.map(function (d) {
            var f = { name: d.name, type: d.type, variants: d.variants, why: d.why, valueId: ids[d.name] };
            if (d.type === 'формула') { var r = evalFormula(d.formula, plain, types); f.value = r === null ? '' : String(r); f.computed = true; f.formula = d.formula; }
            else f.value = plain[d.name];
            f.color = d.type === 'метка' ? labelColor(d.variants, f.value) : '';
            return f;
        });
    }

    /* Строка таблицы «Шаг процесса» (474) → шаг модели. Лимит — реквизит «WIP-лимит» (NUMBER), 0/пусто = без лимита. */
    function stepFromRow(x) {
        return { id: x._id, name: x['Шаг процесса'], kind: x['Вид шага'], order: num(x['Порядок шага']), start: x['Стартовый шаг'] === '1' || x['Стартовый шаг'] === 'X', dept: x['Подразделение'], norm: num(x['Норматив, ч']), wip: num(x['WIP-лимит']), added: toIso(x['Шаг введён']), addedBy: x['Кто ввёл шаг'] };
    }

    /* WIP-лимиты (crm#5847): шаги, где заявок сейчас строго больше «WIP-лимита». 0/пусто = без лимита. */
    function wipOver(spec, reqs) {
        return (spec.steps || []).map(function (s) {
            var limit = num(s.wip);
            return { step: s.name, limit: limit, count: (reqs || []).filter(function (q) { return q.step === s.name; }).length };
        }).filter(function (x) { return x.limit > 0 && x.count > x.limit; });
    }

    /* md5 нижним hex, строки в UTF-8 (crm#5849: контракт нитей ИИ-чата «task:477:<id>» и «digest:<db>»). */
    function md5(str) {
        var s = unescape(encodeURIComponent(String(str)));
        function cmn(q, a, b, x, sh, t) { a = (((a + q) | 0) + ((x + t) | 0)) | 0; return (((a << sh) | (a >>> (32 - sh))) + b) | 0; }
        function ff(a, b, c, d, x, sh, t) { return cmn((b & c) | (~b & d), a, b, x, sh, t); }
        function gg(a, b, c, d, x, sh, t) { return cmn((b & d) | (c & ~d), a, b, x, sh, t); }
        function hh(a, b, c, d, x, sh, t) { return cmn(b ^ c ^ d, a, b, x, sh, t); }
        function ii(a, b, c, d, x, sh, t) { return cmn(c ^ (b | ~d), a, b, x, sh, t); }
        var x = [], n = s.length, i;
        for (i = 0; i < n; i += 4) x[i >> 2] = s.charCodeAt(i) | (i + 1 < n ? s.charCodeAt(i + 1) << 8 : 0) | (i + 2 < n ? s.charCodeAt(i + 2) << 16 : 0) | (i + 3 < n ? s.charCodeAt(i + 3) << 24 : 0);
        x[n >> 2] = (x[n >> 2] || 0) | (0x80 << ((n % 4) * 8));
        var words = (((n + 8) >> 6) + 1) * 16;
        x[words - 2] = n * 8; /* длина в битах — слово 14 последнего блока (x[15] остаётся нулём) */
        var a = 1732584193, b = -271733879, c = -1732584194, d = 271733878;
        for (i = 0; i < words; i += 16) {
            var oa = a, ob = b, oc = c, od = d;
            a = ff(a, b, c, d, x[i] || 0, 7, -680876936); d = ff(d, a, b, c, x[i + 1] || 0, 12, -389564586); c = ff(c, d, a, b, x[i + 2] || 0, 17, 606105819); b = ff(b, c, d, a, x[i + 3] || 0, 22, -1044525330);
            a = ff(a, b, c, d, x[i + 4] || 0, 7, -176418897); d = ff(d, a, b, c, x[i + 5] || 0, 12, 1200080426); c = ff(c, d, a, b, x[i + 6] || 0, 17, -1473231341); b = ff(b, c, d, a, x[i + 7] || 0, 22, -45705983);
            a = ff(a, b, c, d, x[i + 8] || 0, 7, 1770035416); d = ff(d, a, b, c, x[i + 9] || 0, 12, -1958414417); c = ff(c, d, a, b, x[i + 10] || 0, 17, -42063); b = ff(b, c, d, a, x[i + 11] || 0, 22, -1990404162);
            a = ff(a, b, c, d, x[i + 12] || 0, 7, 1804603682); d = ff(d, a, b, c, x[i + 13] || 0, 12, -40341101); c = ff(c, d, a, b, x[i + 14] || 0, 17, -1502002290); b = ff(b, c, d, a, x[i + 15] || 0, 22, 1236535329);
            a = gg(a, b, c, d, x[i + 1] || 0, 5, -165796510); d = gg(d, a, b, c, x[i + 6] || 0, 9, -1069501632); c = gg(c, d, a, b, x[i + 11] || 0, 14, 643717713); b = gg(b, c, d, a, x[i] || 0, 20, -373897302);
            a = gg(a, b, c, d, x[i + 5] || 0, 5, -701558691); d = gg(d, a, b, c, x[i + 10] || 0, 9, 38016083); c = gg(c, d, a, b, x[i + 15] || 0, 14, -660478335); b = gg(b, c, d, a, x[i + 4] || 0, 20, -405537848);
            a = gg(a, b, c, d, x[i + 9] || 0, 5, 568446438); d = gg(d, a, b, c, x[i + 14] || 0, 9, -1019803690); c = gg(c, d, a, b, x[i + 3] || 0, 14, -187363961); b = gg(b, c, d, a, x[i + 8] || 0, 20, 1163531501);
            a = gg(a, b, c, d, x[i + 13] || 0, 5, -1444681467); d = gg(d, a, b, c, x[i + 2] || 0, 9, -51403784); c = gg(c, d, a, b, x[i + 7] || 0, 14, 1735328473); b = gg(b, c, d, a, x[i + 12] || 0, 20, -1926607734);
            a = hh(a, b, c, d, x[i + 5] || 0, 4, -378558); d = hh(d, a, b, c, x[i + 8] || 0, 11, -2022574463); c = hh(c, d, a, b, x[i + 11] || 0, 16, 1839030562); b = hh(b, c, d, a, x[i + 14] || 0, 23, -35309556);
            a = hh(a, b, c, d, x[i + 1] || 0, 4, -1530992060); d = hh(d, a, b, c, x[i + 4] || 0, 11, 1272893353); c = hh(c, d, a, b, x[i + 7] || 0, 16, -155497632); b = hh(b, c, d, a, x[i + 10] || 0, 23, -1094730640);
            a = hh(a, b, c, d, x[i + 13] || 0, 4, 681279174); d = hh(d, a, b, c, x[i] || 0, 11, -358537222); c = hh(c, d, a, b, x[i + 3] || 0, 16, -722521979); b = hh(b, c, d, a, x[i + 6] || 0, 23, 76029189);
            a = hh(a, b, c, d, x[i + 9] || 0, 4, -640364487); d = hh(d, a, b, c, x[i + 12] || 0, 11, -421815835); c = hh(c, d, a, b, x[i + 15] || 0, 16, 530742520); b = hh(b, c, d, a, x[i + 2] || 0, 23, -995338651);
            a = ii(a, b, c, d, x[i] || 0, 6, -198630844); d = ii(d, a, b, c, x[i + 7] || 0, 10, 1126891415); c = ii(c, d, a, b, x[i + 14] || 0, 15, -1416354905); b = ii(b, c, d, a, x[i + 5] || 0, 21, -57434055);
            a = ii(a, b, c, d, x[i + 12] || 0, 6, 1700485571); d = ii(d, a, b, c, x[i + 3] || 0, 10, -1894986606); c = ii(c, d, a, b, x[i + 10] || 0, 15, -1051523); b = ii(b, c, d, a, x[i + 1] || 0, 21, -2054922799);
            a = ii(a, b, c, d, x[i + 8] || 0, 6, 1873313359); d = ii(d, a, b, c, x[i + 15] || 0, 10, -30611744); c = ii(c, d, a, b, x[i + 6] || 0, 15, -1560198380); b = ii(b, c, d, a, x[i + 13] || 0, 21, 1309151649);
            a = ii(a, b, c, d, x[i + 4] || 0, 6, -145523070); d = ii(d, a, b, c, x[i + 11] || 0, 10, -1120210379); c = ii(c, d, a, b, x[i + 2] || 0, 15, 718787259); b = ii(b, c, d, a, x[i + 9] || 0, 21, -343485551);
            a = (a + oa) | 0; b = (b + ob) | 0; c = (c + oc) | 0; d = (d + od) | 0;
        }
        function hex(w) { var out = '', j; for (j = 0; j < 4; j++) { var bt = (w >>> (j * 8)) & 255; out += (bt < 16 ? '0' : '') + bt.toString(16); } return out; }
        return hex(a) + hex(b) + hex(c) + hex(d);
    }

    return {
        SIDES: SIDES, num: num, toIso: toIso, toDmy: toDmy, stamp: stamp, hoursBetween: hoursBetween, fmtHours: fmtHours, isFinal: isFinal, money: money,
        parseCond: parseCond, evalCond: evalCond, condText: condText, transitionState: transitionState, buildSpec: buildSpec, effectiveOut: effectiveOut,
        nextSteps: nextSteps, isUncertain: isUncertain, chain: chain, enteredAt: enteredAt, detect: detect, cameFrom: cameFrom, variants: variants,
        lint: lint, stuck: stuck, metrics: metrics, parties: parties, nextCode: nextCode, moveKind: moveKind, votePatch: votePatch, canVote: canVote,
        acceptCounter: acceptCounter, queueActions: queueActions, wipOver: wipOver, stepFromRow: stepFromRow, labelColor: labelColor, labelText: labelText, evalFormula: evalFormula, reqFields: reqFields, md5: md5
    };
});
