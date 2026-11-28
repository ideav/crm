/* Бюро пропусков: чистые функции (маршрут согласования, проверка заявки, решение, этап заявки, «кто на территории», отчёты). Без DOM и сети. */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.VisitorsCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    function num(v) { var n = parseFloat(String(v === undefined || v === null ? '' : v).replace(',', '.').replace(/\s/g, '')); return isNaN(n) ? 0 : n; }
    function pad(n) { return ('0' + n).slice(-2); }
    function fromIso(s) { var p = s.split('-'); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000); }
    function isoOf(d) { var x = new Date(d * 86400000); return x.getUTCFullYear() + '-' + pad(x.getUTCMonth() + 1) + '-' + pad(x.getUTCDate()); }
    /* Дата -> номер дня. 'ДД.ММ.ГГГГ', 'ГГГГ-ММ-ДД' или эпоха в секундах (часовой пояс сервера +3). */
    function parseD(v) {
        if (v === undefined || v === null || v === '') return null;
        var s = String(v).trim(), m = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(s);
        if (m) return fromIso(m[3] + '-' + m[2] + '-' + m[1]);
        if (/^\d{9,11}$/.test(s)) return Math.floor((num(s) + 10800) / 86400);
        m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
        return m ? fromIso(m[1] + '-' + m[2] + '-' + m[3]) : null;
    }
    /* Момент -> минуты от 1970 по местному времени (+3). Принимает эпоху, 'ДД.ММ.ГГГГ ЧЧ:ММ', 'ГГГГ-ММ-ДД ЧЧ:ММ:СС'. */
    function parseDT(v) {
        if (v === undefined || v === null || v === '') return null;
        var s = String(v).trim(), m;
        if (/^\d{9,11}$/.test(s)) return Math.floor(num(s) / 60) + 180;
        if ((m = /^(\d{2})\.(\d{2})\.(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(s))) return fromIso(m[3] + '-' + m[2] + '-' + m[1]) * 1440 + (m[4] ? +m[4] * 60 + +m[5] : 0);
        if ((m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?/.exec(s))) return fromIso(m[1] + '-' + m[2] + '-' + m[3]) * 1440 + (m[4] ? +m[4] * 60 + +m[5] : 0);
        return null;
    }
    function fmtD(d) { if (d === null || d === undefined) return ''; var s = isoOf(d); return s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4); }
    function fmtDM(d) { return d === null || d === undefined ? '' : fmtD(d).slice(0, 5); }
    function fmtT(t) { if (t === null || t === undefined) return ''; var m = ((t % 1440) + 1440) % 1440; return pad(Math.floor(m / 60)) + ':' + pad(m % 60); }
    function fmtDT(t) { return t === null || t === undefined ? '' : fmtDM(Math.floor(t / 1440)) + ' ' + fmtT(t); }
    function isoDT(t) { return isoOf(Math.floor(t / 1440)) + ' ' + fmtT(t) + ':00'; }
    function dow(d) { var w = new Date(d * 86400000).getUTCDay(); return w === 0 ? 7 : w; }
    var WD = ['', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
    function wd(d) { return WD[dow(d)]; }
    function plural(n, a, b, c) { var m = Math.abs(n) % 100, k = m % 10; return n + ' ' + (m > 10 && m < 20 ? c : k === 1 ? a : k >= 2 && k <= 4 ? b : c); }
    function span(mins) {
        if (mins === null || mins === undefined) return '';
        var m = Math.max(0, Math.round(mins));
        if (m < 60) return m + ' мин';
        if (m < 1440) return Math.floor(m / 60) + ' ч' + (m % 60 ? ' ' + pad(m % 60) + ' мин' : '');
        var d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
        return d + ' сут' + (h ? ' ' + h + ' ч' : '');
    }
    var LAT = { A: 'А', B: 'В', E: 'Е', K: 'К', M: 'М', H: 'Н', O: 'О', P: 'Р', C: 'С', T: 'Т', Y: 'У', X: 'Х' };
    /* Номер автомобиля в единый вид: «К 902 ТМ 52» (латиница-двойники в кириллицу, без лишних пробелов). */
    function normPlate(s) {
        var t = String(s || '').toUpperCase().replace(/[^A-ZА-ЯЁ0-9]/g, '').replace(/[A-Z]/g, function (c) { return LAT[c] || c; });
        var m = /^([А-Я])(\d{3})([А-Я]{2})(\d{2,3})$/.exec(t);
        return m ? m[1] + ' ' + m[2] + ' ' + m[3] + ' ' + m[4] : t;
    }
    function normName(s) { return String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim(); }

    /* Нужна ли ступень этой заявке: включена и подходит по условию «Для заявок». */
    function stepApplies(step, req) {
        if (String(step.enabled).toLowerCase() !== 'да') return false;
        var f = step.forWhom || 'Все';
        if (f === 'Все') return true;
        if (f === 'Бригады и подрядчики') return req.kind === 'Бригада' || req.orgKind === 'Подрядчик';
        if (f === 'С автомобилем или грузом') return req.kind === 'Авто' || req.kind === 'Груз' || !!req.plate || !!req.cargo;
        return false;
    }
    function stepsFor(req, steps) { return steps.filter(function (s) { return stepApplies(s, req); }).sort(function (a, b) { return a.order - b.order; }); }
    /* Строки согласования: руководитель принимающего или закреплённый за ступенью согласующий. */
    function planApprovals(req, steps, ctx) {
        return stepsFor(req, steps).map(function (s) {
            var boss = s.role === 'Руководитель принимающего';
            return { step: s.name, order: s.order, approver: boss ? ctx.headName : (ctx.nameByLogin[s.login] || s.login || ''), login: boss ? (ctx.headLogin || 'нет') : (s.login || 'нет') };
        });
    }

    /* Маршрут хранится в заявке строкой «порядок~ступень~согласующий~логин|…»: согласующему видна только своя строка, остальные ступени берутся отсюда. */
    function routeText(plan) { return plan.map(function (a) { return [a.order, a.step, a.approver, a.login].join('~'); }).join('|'); }
    function parseRoute(s) { return String(s || '').split('|').filter(Boolean).map(function (p) { var x = p.split('~'); return { order: num(x[0]), step: x[1], approver: x[2], login: x[3] }; }); }
    /* Проверка заявки до отправки. form: {kind, guests[{name,doc,consent,plate}], orgId, visitDay, visitTime, plate, cargo, purpose, type, endDay}. */
    function checkRequest(form, params, nowTm, black) {
        var errors = [], warns = [], hits = [];
        var kind = form.kind || '';
        var guests = (form.guests || []).filter(function (g) { return g.name && g.name.trim(); });
        if (!form.host) errors.push('Укажите принимающего сотрудника');
        if (!form.org) errors.push('Укажите организацию');
        if (kind !== 'Авто' && kind !== 'Груз' && !guests.length) errors.push('Добавьте хотя бы одного посетителя');
        if ((kind === 'Авто' || kind === 'Груз') && !form.plate) errors.push('Укажите номер автомобиля');
        if (kind === 'Груз' && !(form.cargo || '').trim()) errors.push('Опишите груз');
        if (!form.purpose || !form.purpose.trim()) errors.push('Укажите цель визита');
        if (form.visitDay === null || form.visitDay === undefined) errors.push('Укажите дату визита');
        if (form.type === 'Постоянный' && (form.endDay === null || form.endDay === undefined || form.endDay < form.visitDay)) errors.push('Для постоянного пропуска укажите дату окончания не раньше начала');
        guests.forEach(function (g, i) { if (g.consent === false) errors.push('Нет согласия на обработку персональных данных: посетитель ' + (i + 1)); if (!g.doc || !g.doc.trim()) warns.push('Не указан документ у посетителя ' + (i + 1) + ': охрана сверит при входе'); });
        if (form.plate && !/^[А-Я] \d{3} [А-Я]{2} \d{2,3}$/.test(normPlate(form.plate))) warns.push('Номер автомобиля не похож на российский: проверьте раскладку');
        if (form.visitDay !== null && form.visitDay !== undefined && form.visitDay < Math.floor(nowTm / 1440)) errors.push('Дата визита в прошлом');
        else if (form.visitDay !== null && form.visitDay !== undefined) {
            var start = form.visitDay * 1440 + parseHM(form.visitTime), lead = (start - nowTm) / 60, need = num(params.lead);
            if (lead < need) {
                if (num(params.urgent) && form.visitDay === Math.floor(nowTm / 1440)) warns.push('Срочный въезд: заявка подана позже, чем за ' + need + ' ч, согласование пойдёт вне очереди');
                else errors.push('Заявка подаётся не позднее чем за ' + need + ' ч до визита');
            }
        }
        (black || []).forEach(function (b) {
            if (b.kind === 'Автомобиль' && form.plate && normPlate(b.key) === normPlate(form.plate)) hits.push({ what: 'автомобиль ' + normPlate(form.plate), reason: b.reason });
            if (b.kind === 'Человек') guests.forEach(function (g) { if (normName(g.name) === normName(b.key)) hits.push({ what: g.name, reason: b.reason }); });
            if (b.kind === 'Автомобиль') guests.forEach(function (g) { if (g.plate && normPlate(g.plate) === normPlate(b.key)) hits.push({ what: 'автомобиль ' + normPlate(g.plate), reason: b.reason }); });
        });
        if (hits.length) errors.push('Совпадение с чёрным списком: ' + hits.map(function (h) { return h.what; }).join(', '));
        return { errors: errors, warns: warns, hits: hits };
    }
    function parseHM(s) { var m = /^(\d{1,2}):(\d{2})/.exec(String(s || '')); return m ? +m[1] * 60 + +m[2] : 9 * 60; }

    /* Решение согласующего. approvals - строки заявки (id, order, login, decision). Возвращает правки строки и заявки. */
    function decide(req, approvals, login, decision, comment, params, nowTm, canAny) {
        var list = approvals.slice().sort(function (a, b) { return a.order - b.order; });
        var cur = list.filter(function (a) { return a.decision === 'Ожидает'; })[0];
        if (req.state !== 'Ожидает согласования' || !cur) return { error: 'Заявка уже не ждёт согласования' };
        if (!canAny && cur.login !== login) return { error: 'Сейчас ход другого согласующего: ' + cur.approver };
        if (decision === 'Отказано' && !(comment || '').trim()) return { error: 'При отказе нужна причина' };
        var res = { approval: { id: cur.id, fields: { 'Решение': decision, 'Решено': isoDT(nowTm), 'Комментарий решения': comment || '' } }, request: { id: req.id, fields: {} }, done: false, final: false, delivered: false };
        var f = res.request.fields;
        if (decision === 'Отказано') {
            f['Состояние заявки'] = 'Отклонена'; f['Причина отказа'] = comment; f['Ступень сейчас'] = ''; f['Ждёт согласующего'] = ''; f['Эскалация'] = 'нет'; res.done = true; return res;
        }
        var route = parseRoute(req.route), next = route.length ? route.filter(function (r) { return r.order > cur.order; })[0] : list.filter(function (a) { return a.decision === 'Ожидает' && a.id !== cur.id; })[0];
        if (next) { f['Ступень сейчас'] = next.step; f['Ждёт согласующего'] = next.approver; f['На ступени с'] = isoDT(nowTm); f['Эскалация'] = 'нет'; return res; }
        f['Состояние заявки'] = 'Согласована'; f['Согласована'] = isoDT(nowTm); f['Ступень сейчас'] = 'Согласована'; f['Ждёт согласующего'] = ''; f['Эскалация'] = 'нет';
        res.final = true; res.done = true;
        if (num(params.autopost)) { f['На посту'] = 'да'; f['Передана на пост'] = isoDT(nowTm); f['Состояние заявки'] = 'Допущена на КПП'; res.delivered = true; }
        return res;
    }

    /* Этап заявки для светофора: учитывает, кто из гостей уже вошёл и вышел. guests - [{in, out}] в минутах. */
    function stageOf(req, guests, nowTm) {
        var s = req.state, today = Math.floor(nowTm / 1440);
        if (s === 'Отклонена' || s === 'Просрочена' || s === 'Отменена') return s;
        if (s === 'Ожидает согласования') return 'Ожидает согласования';
        var gs = guests || [], inside = gs.filter(function (g) { return g.in !== null && g.out === null; }).length;
        var passed = gs.filter(function (g) { return g.in !== null; }).length;
        if (inside) return 'На территории';
        if (gs.length && passed === gs.length && req.type !== 'Постоянный') return 'Завершена';
        if (s === 'Допущена на КПП' || req.onPost) return req.visitDay !== null && req.visitDay < today && !passed ? 'Просрочена' : 'Допущена на КПП';
        if (s === 'Согласована') return 'Согласована';
        return s;
    }
    var BUCKETS = ['Не дошли до поста', 'Застряли на согласовании', 'Ожидают согласования', 'Ожидаются на КПП', 'На территории'];
    /* Корзины пульта бюро. reqs - объекты заявок с полем guests. */
    function deskBuckets(reqs, params, nowTm) {
        var today = Math.floor(nowTm / 1440), esc = num(params.escalate) * 60;
        var out = { notDelivered: [], stuck: [], pending: [], expected: [], onSite: [] };
        reqs.forEach(function (r) {
            r.stage = stageOf(r, r.guests, nowTm);
            if (r.state === 'Ожидает согласования') {
                r.waitMin = r.stepSince === null ? null : nowTm - r.stepSince;
                (r.waitMin !== null && r.waitMin >= esc ? out.stuck : out.pending).push(r);
            } else if (r.state === 'Согласована' && !r.onPost && r.visitDay !== null && r.visitDay <= today) {
                r.lagMin = r.approvedAt === null ? null : nowTm - r.approvedAt; out.notDelivered.push(r);
            } else if (r.stage === 'Допущена на КПП' && r.visitDay === today) out.expected.push(r);
            if (r.stage === 'На территории') out.onSite.push(r);
        });
        out.stuck.sort(function (a, b) { return b.waitMin - a.waitMin; });
        out.notDelivered.sort(function (a, b) { return (a.visitDay * 1440 + parseHM(a.time)) - (b.visitDay * 1440 + parseHM(b.time)); });
        out.pending.sort(function (a, b) { return b.waitMin - a.waitMin; });
        out.expected.sort(function (a, b) { return parseHM(a.time) - parseHM(b.time); });
        return out;
    }
    /* Кто сейчас на территории: гости со входом без выхода; долгое пребывание помечается. */
    function onSite(guests, params, nowTm) {
        var limit = num(params.overstay) * 60;
        return guests.filter(function (g) { return g.in !== null && g.out === null && g.in <= nowTm; }).map(function (g) {
            var mins = nowTm - g.in; return Object.assign({}, g, { mins: mins, overstay: limit > 0 && mins > limit });
        }).sort(function (a, b) { return b.mins - a.mins; });
    }
    /* Ожидаемые на посту сегодня: заявка допущена на КПП, гость ещё не вошёл. */
    function expectedToday(guests, reqById, nowTm) {
        var today = Math.floor(nowTm / 1440);
        return guests.filter(function (g) { var r = reqById[g.reqId]; return r && r.onPost && g.in === null && r.state !== 'Отклонена' && (r.visitDay === today || (r.type === 'Постоянный' && r.visitDay <= today && (r.endDay === null || r.endDay >= today))); })
            .sort(function (a, b) { return parseHM(a.time) - parseHM(b.time); });
    }
    /* Отчёт «заявка -> допуск»: среднее время до согласования и до появления на посту по видам визита, в часах. */
    function leadReport(reqs) {
        var by = {};
        reqs.forEach(function (r) {
            if (r.submitted === null || r.approvedAt === null) return;
            var x = by[r.kind] = by[r.kind] || { kind: r.kind, n: 0, appr: 0, post: 0, nPost: 0, lag: 0, rejected: 0 };
            x.n++; x.appr += r.approvedAt - r.submitted;
            if (r.postedAt !== null) { x.nPost++; x.post += r.postedAt - r.submitted; x.lag += Math.max(0, r.postedAt - r.approvedAt); }
        });
        reqs.forEach(function (r) { if (r.state === 'Отклонена') { var x = by[r.kind] = by[r.kind] || { kind: r.kind, n: 0, appr: 0, post: 0, nPost: 0, lag: 0, rejected: 0 }; x.rejected++; } });
        return Object.keys(by).map(function (k) { var x = by[k]; return { kind: k, n: x.n, rejected: x.rejected, toApprove: x.n ? x.appr / x.n : 0, toPost: x.nPost ? x.post / x.nPost : 0, lag: x.nPost ? x.lag / x.nPost : 0 }; });
    }
    function csv(rows, cols) {
        function q(v) { v = String(v === undefined || v === null ? '' : v); return /[";\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
        return '﻿' + [cols.map(function (c) { return q(c.title); }).join(';')].concat(rows.map(function (r) { return cols.map(function (c) { return q(r[c.key]); }).join(';'); })).join('\r\n');
    }
    return { num: num, fromIso: fromIso, isoOf: isoOf, parseD: parseD, parseDT: parseDT, parseHM: parseHM, fmtD: fmtD, fmtDM: fmtDM, fmtT: fmtT, fmtDT: fmtDT, isoDT: isoDT, dow: dow, wd: wd, plural: plural, span: span,
        routeText: routeText, parseRoute: parseRoute, normPlate: normPlate, normName: normName, stepApplies: stepApplies, stepsFor: stepsFor, planApprovals: planApprovals, checkRequest: checkRequest, decide: decide, stageOf: stageOf, BUCKETS: BUCKETS,
        deskBuckets: deskBuckets, onSite: onSite, expectedToday: expectedToday, leadReport: leadReport, csv: csv };
});
