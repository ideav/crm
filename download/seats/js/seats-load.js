/* Бронирование мест: «Загрузка офиса» - по дням недели и отделам, неявки, пустующие закреплённые места, парковка и расчёт «сколько столов нужно». */
(function () {
    'use strict';
    var P = window.Seats, C = P.core;

    function heat(share) { var a = Math.min(1, share / 90); return 'background:rgba(37,99,235,' + (0.08 + a * 0.62).toFixed(2) + ');color:' + (a > 0.55 ? '#fff' : 'inherit'); }
    function bars(M, A) {
        var cap = M.deskCount, box = P.el('div', { 'class': 'st-bars', role: 'img', 'aria-label': 'Забронировано и пришло в среднем по дням недели, мест всего ' + cap });
        A.avg.forEach(function (o) {
            box.appendChild(P.el('div', { 'class': 'st-bcol' }, [
                P.el('div', { 'class': 'st-bpair' }, [P.el('div', { 'class': 'st-bar-b', style: 'height:' + (o.bookedAvg * 100 / cap) + '%', html: '<em>' + Math.round(o.bookedAvg) + '</em>' }), P.el('div', { 'class': 'st-bar-v', style: 'height:' + (o.visitsAvg * 100 / cap) + '%', html: '<em>' + Math.round(o.visitsAvg) + '</em>' })]),
                P.el('div', { 'class': 'st-blabel', text: C.DOW[o.i] })]));
        });
        box.appendChild(P.el('div', { 'class': 'st-cap', style: 'top:10px', html: '<span>всего мест: ' + cap + '</span>' }));
        return box;
    }
    function draw(M) {
        var host = document.getElementById('seats-app'), A = P.analysis(M);
        P.page(host, 'Загрузка офиса', 'Факт за ' + C.fmtD(A.days[0]) + ' - ' + C.fmtD(A.days[A.days.length - 1]) + ': сколько мест держали под брони и сколько людей реально приходило. Данные явки - для решений по площади, а не для контроля людей.');
        var nd = C.needDesks(A.staff, A.peak, M.p.buffer), ws = A.avg;
        var peakBooked = Math.max.apply(null, ws.map(function (o) { return o.bookedAvg; })), lowDay = ws.slice().sort(function (a, b) { return a.visitsAvg - b.visitsAvg; })[0];
        host.appendChild(P.el('div', { 'class': 'st-kpis' }, [
            P.kpi('Брони в пиковый день', Math.round(peakBooked) + ' из ' + M.deskCount, 'в среднем в самый загруженный день недели'),
            P.kpi('Пришли в пик', String(A.peak) + ' чел.', nd.share + '% штата (' + A.staff + ')'),
            P.kpi('Брони без прихода', A.noShow + '%', 'неявки среди броней с известным исходом', A.noShow >= 15 ? 'bad' : 'warn'),
            P.kpi('Столов нужно', String(nd.need), 'вместо ' + M.deskCount + ': пик x запас ' + M.p.buffer + '%', 'good')]));
        host.appendChild(P.el('h2', { text: 'По дням недели' }));
        host.appendChild(P.el('div', { 'class': 'st-legend', html: '<span><i class="st-lg" style="background:var(--s-amber-soft);border-color:var(--s-amber)"></i>забронировано</span><span><i class="st-lg" style="background:var(--s-blue)"></i>пришли</span>' }));
        host.appendChild(bars(M, A));
        host.appendChild(P.table([
            { t: 'День', html: function (o) { return '<b>' + C.DOW_FULL[o.i] + '</b>'; } },
            { t: 'Забронировано, в среднем', num: true, html: function (o) { return String(Math.round(o.bookedAvg)); } },
            { t: 'Пришли, в среднем', num: true, html: function (o) { return String(Math.round(o.visitsAvg)); } },
            { t: 'Мест занято по факту', num: true, html: function (o) { return Math.round(o.visitsAvg * 100 / M.deskCount) + '%'; } },
            { t: 'Неявок', num: true, html: function (o) { return '<b class="' + (o.nsPct >= 20 ? 'st-warn' : '') + '">' + o.nsPct + '%</b>'; } }], A.avg));
        host.appendChild(P.el('p', { 'class': 'st-muted', text: 'Самый тихий день - ' + C.DOW_FULL[lowDay.i] + ': в среднем ' + Math.round(lowDay.visitsAvg) + ' человек на ' + M.deskCount + ' мест.' }));
        host.appendChild(P.el('h2', { text: 'Отделы по дням недели: доля штата в офисе' }));
        var heatRows = C.deptHeat(A.stats, M.depts);
        var tb = P.table([{ t: 'Отдел', html: function (r) { return P.deptDot(M, r.dept) + '<b>' + P.esc(r.dept) + '</b>'; } }, { t: 'Штат', num: true, html: function (r) { return String(r.staff); } }].concat([0, 1, 2, 3, 4].map(function (i) { return { t: C.DOW[i], node: function (r) { var td = P.el('div', { 'class': 'st-hc', style: heat(r.share[i]) + ';padding:4px 6px;border-radius:6px;text-align:center;font-weight:600', title: r.avg[i] + ' чел. в среднем', text: r.share[i] + '%' }); return td; } }; })), heatRows);
        host.appendChild(tb);
        host.appendChild(P.el('h2', { text: 'Сколько столов нужно' }));
        host.appendChild(P.el('div', { 'class': 'st-card' }, [P.el('div', { 'class': 'st-formula', html: 'Штат <b>' + A.staff + '</b> × пик явки <b>' + nd.share + '%</b> × запас <b>' + (100 + M.p.buffer) + '%</b> = <b>' + nd.need + '</b> мест вместо ' + M.deskCount + '<br><span class="st-muted">пик явки - ' + A.peak + ' человек в самый людный день; запас и лимит дней меняются в «Правилах офиса», там же прогноз по лимиту</span>' })]));
        host.appendChild(P.el('h2', { text: 'Закреплённые места: кто ими пользуется' }));
        var pinned = M.res.filter(function (r) { return r.pinName; }).map(function (r) { var s = M.staff.filter(function (x) { return x.name === r.pinName; })[0]; return { res: r.name, who: r.pinName, dept: s ? s.dept : '' }; });
        var use = C.pinnedUsage(pinned, M.bookings, A.days), idle = use.filter(function (u) { return u.idle; }).length;
        host.appendChild(P.el('p', { 'class': 'st-sub', text: idle ? C.plural(idle, 'закреплённое место', 'закреплённых места', 'закреплённых мест') + ' из ' + use.length + ' простаивает: хозяин бывает в офисе реже чем в один день из четырёх. Решение - освободить место, закрепить за отделом или оставить: это не автоматика, а повод для разговора.' : 'Все закреплённые места используются.' }));
        host.appendChild(P.table([{ t: 'Место', k: 'res' }, { t: 'Закреплено за', html: function (u) { return '<b>' + P.esc(u.who) + '</b>' + (u.dept ? '<br><small class="st-muted">' + P.esc(u.dept) + '</small>' : ''); } }, { t: 'Дней в офисе', num: true, html: function (u) { return u.days + ' из ' + u.of; } }, { t: 'Использование', node: function (u) { return P.chip(u.pct + '%', u.idle ? 'red' : u.pct < 50 ? 'amber' : 'green'); } }], use));
        host.appendChild(P.el('h2', { text: 'Парковка по дням недели' }));
        var pk = [0, 1, 2, 3, 4].map(function (i) { return { i: i, n: 0, busy: 0, nodesk: 0 }; });
        A.days.forEach(function (d) { var r = C.parkDay(M.bookings, d, M.p.parkTotal), o = pk[C.weekday(d)]; o.n++; o.busy += r.busy; o.nodesk += r.noDeskAll.length; });
        host.appendChild(P.table([{ t: 'День', html: function (o) { return C.DOW_FULL[o.i]; } }, { t: 'Занято мест, в среднем', num: true, html: function (o) { return (o.n ? Math.round(o.busy / o.n * 10) / 10 : 0) + ' из ' + M.p.parkTotal; } }, { t: 'Без брони места в офисе', num: true, html: function (o) { return String(o.n ? Math.round(o.nodesk / o.n * 10) / 10 : 0); } }], pk));
        var bt = P.btn('Выгрузить по дням (CSV)', function () {
            var csv = C.csv(A.stats, [{ t: 'День', v: function (s) { return s.day; } }, { t: 'Забронировано мест', v: function (s) { return s.booked; } }, { t: 'Пришли', v: function (s) { return s.visits; } }, { t: 'Неявки', v: function (s) { return s.ns; } }, { t: 'Человек в офисе', v: function (s) { return s.peopleN; } }, { t: 'Мест занято по факту, %', v: function (s) { return s.visitPct; } }]);
            var a = P.el('a', { href: 'data:text/csv;charset=utf-8,' + encodeURIComponent('﻿' + csv), download: 'seats-load.csv' }); document.body.appendChild(a); a.click(); a.remove();
        }); bt.style.marginTop = '14px'; host.appendChild(bt);
    }
    P.start(function (host, M) { draw(M); });
})();
