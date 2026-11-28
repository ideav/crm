/* Бронирование мест: расчёты отчёта загрузки (по дням, отделам, неявки, закреплённые места, парковка, «сколько столов нужно»). */
(function (root) {
    'use strict';
    var C = root.SeatsCore;
    var W = function (b) { return b.part === 'День' ? 1 : 0.5; };

    /* По дню: забронировано мест (вес: день 1, половина 0,5), пришли, неявки, число людей в офисе. */
    C.dayStats = function (bookings, days, deskCount) {
        var by = {};
        days.forEach(function (d) { by[d] = { day: d, booked: 0, visits: 0, ns: 0, cancelled: 0, people: {}, peopleN: 0, deptPeople: {} }; });
        bookings.forEach(function (b) {
            var s = by[b.day]; if (!s || b.type !== 'Рабочее место') return;
            if (b.status === 'Отменена') { s.cancelled++; return; }
            s.booked += W(b);
            if (b.status === 'В офисе') { s.visits += W(b); s.people[b.who] = 1; (s.deptPeople[b.dept] = s.deptPeople[b.dept] || {})[b.who] = 1; }
            if (b.status === 'Неявка') s.ns += W(b);
        });
        return days.map(function (d) {
            var s = by[d]; s.peopleN = Object.keys(s.people).length;
            s.bookedPct = deskCount ? Math.round(s.booked * 100 / deskCount) : 0;
            s.visitPct = deskCount ? Math.round(s.visits * 100 / deskCount) : 0;
            return s;
        });
    };
    /* Доля неявок среди броней, по которым уже известен исход (пришли или не пришли). */
    C.noShowShare = function (stats) {
        var v = 0, n = 0; stats.forEach(function (s) { v += s.visits; n += s.ns; });
        return v + n ? Math.round(n * 1000 / (v + n)) / 10 : 0;
    };
    /* Средние по дням недели за прошедшие дни: брони, пришли, доля неявок. */
    C.weekdayAvg = function (stats) {
        var out = [0, 1, 2, 3, 4].map(function (i) { return { i: i, n: 0, booked: 0, visits: 0, ns: 0 }; });
        stats.forEach(function (s) { var o = out[C.weekday(s.day)]; if (!o) return; o.n++; o.booked += s.booked; o.visits += s.visits; o.ns += s.ns; });
        out.forEach(function (o) {
            o.bookedAvg = o.n ? o.booked / o.n : 0; o.visitsAvg = o.n ? o.visits / o.n : 0;
            o.nsPct = o.visits + o.ns ? Math.round(o.ns * 1000 / (o.visits + o.ns)) / 10 : 0;
        });
        return out;
    };
    /* Тепловая карта: отдел x день недели - средняя явка (человек) за прошедшие дни. */
    C.deptHeat = function (stats, depts) {
        var rows = depts.map(function (d) {
            var sum = [0, 0, 0, 0, 0], cnt = [0, 0, 0, 0, 0];
            stats.forEach(function (s) { var w = C.weekday(s.day); if (w > 4) return; cnt[w]++; sum[w] += Object.keys(s.deptPeople[d.name] || {}).length; });
            var avg = sum.map(function (x, i) { return cnt[i] ? Math.round(x * 10 / cnt[i]) / 10 : 0; });
            var share = avg.map(function (a) { return d.staff ? Math.round(a * 100 / d.staff) : 0; });
            return { dept: d.name, staff: d.staff, avg: avg, share: share, peak: Math.max.apply(null, avg) };
        });
        return rows;
    };
    /* Пик явки по факту и расчёт «сколько столов нужно»: штат x доля пика x (1 + запас). */
    C.needDesks = function (staffCount, peakPeople, bufferPct) {
        var share = staffCount ? peakPeople / staffCount : 0;
        return { staff: staffCount, peak: peakPeople, share: Math.round(share * 1000) / 10, need: Math.ceil(peakPeople * (1 + bufferPct / 100) - 1e-9), buffer: bufferPct };
    };
    /* Средние дни в офисе на человека в неделю за указанные недели: основа прогноза по лимиту. */
    C.personDays = function (bookings, days) {
        var set = {}, ds = {}; days.forEach(function (d) { ds[d] = 1; });
        bookings.forEach(function (b) { if (b.type !== 'Рабочее место' || b.status !== 'В офисе' || !ds[b.day]) return; var w = C.weekStart(b.day), a = set[b.who] = set[b.who] || {}, wk = a[w] = a[w] || {}; wk[b.day] = 1; });
        var out = {};
        Object.keys(set).forEach(function (who) { var ws = Object.keys(set[who]); var tot = ws.reduce(function (s, w) { return s + Object.keys(set[who][w]).length; }, 0); out[who] = tot / ws.length; });
        return out;
    };
    /* Прогноз пика при другом лимите дней: пик x (сумма min(дней, новый лимит) / сумма min(дней, действующий лимит)). */
    C.forecastLimit = function (personDays, peakPeople, limit, staffCount, bufferPct, curLimit) {
        var base = 0, cap = 0, cur = curLimit === undefined ? Infinity : curLimit;
        Object.keys(personDays).forEach(function (w) { var d = personDays[w]; base += Math.min(d, cur); cap += Math.min(d, limit); });
        var peak = base ? peakPeople * cap / base : peakPeople;
        return C.needDesks(staffCount, Math.round(peak), bufferPct);
    };
    /* Закреплённые места: сколько дней из рабочих хозяин реально был в офисе. */
    C.pinnedUsage = function (pinned, bookings, days) {
        var ds = {}; days.forEach(function (d) { ds[d] = 1; });
        return pinned.map(function (p) {
            var att = {}; bookings.forEach(function (b) { if (b.res === p.res && b.status === 'В офисе' && ds[b.day]) att[b.day] = 1; });
            var n = Object.keys(att).length;
            return { res: p.res, who: p.who, dept: p.dept, days: n, of: days.length, pct: days.length ? Math.round(n * 100 / days.length) : 0, idle: days.length && n * 4 < days.length };
        }).sort(function (a, b) { return a.pct - b.pct; });
    };
    /* Парковка на день: занято, из них без брони места и без прихода. */
    C.parkDay = function (bookings, day, total) {
        var list = bookings.filter(function (b) { return b.type === 'Парковка' && b.day === day && C.occupies(b.status); });
        var withDesk = {}; bookings.forEach(function (b) { if (b.type === 'Рабочее место' && b.day === day && C.occupies(b.status)) withDesk[b.who] = 1; });
        var nodesk = list.filter(function (b) { return !withDesk[b.who]; });
        var held = bookings.filter(function (b) { return b.type === 'Парковка' && b.day === day && b.status !== 'Отменена' && !withDesk[b.who]; });
        /* held: и не явившиеся, у кого не было места в офисе, - парковку они занимали зря */
        return { total: total, busy: list.length, free: Math.max(0, total - list.length), noDesk: nodesk, noDeskAll: held, list: list };
    };
    C.csv = function (rows, cols) {
        var q = function (v) { v = String(v === undefined || v === null ? '' : v); return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
        return [cols.map(function (c) { return q(c.t); }).join(';')].concat(rows.map(function (r) { return cols.map(function (c) { return q(c.v(r)); }).join(';'); })).join('\n');
    };
})(typeof window !== 'undefined' ? window : globalThis);
