/* Бюро пропусков: экран «Журнал и территория». Кто сейчас на территории, журнал проходов за любой день, заявки, время от заявки до допуска. */
(function () {
    'use strict';
    var P = window.Vis, C = P.core;
    var st = { tab: 'site', day: null, q: '', state: '' };
    function csvBtn(name, rows, cols) { return P.btn('Выгрузить в CSV', function () { P.download(name, C.csv(rows, cols).replace(/^﻿/, '')); }, 'vs-small'); }
    function site(host, M) {
        var list = C.onSite(M.guests, M.params, M.now), late = list.filter(function (g) { return g.overstay; });
        host.appendChild(P.el('div', { 'class': 'vs-kpis' }, [P.kpi('Сейчас на территории', list.length, 'человек, вход без выхода'), P.kpi('Выход не отмечен', late.length, 'дольше ' + M.params.overstay + ' ч', late.length ? 'bad' : 'good'),
            P.kpi('Постоянные пропуска', list.filter(function (g) { return g.type === 'Постоянный'; }).length, 'бригады подрядчиков с доступом по сроку')]));
        var rows = list.map(function (g) { return { name: g.name, org: g.org, host: g.host, since: C.fmtDT(g.in), dur: C.span(g.mins), plate: g.plate || '', no: g.reqNo, late: g.overstay ? 'да' : '' }; });
        host.appendChild(P.el('div', { 'class': 'vs-bar' }, [csvBtn('na-territorii-' + C.isoOf(M.today) + '.csv', rows, [{ key: 'name', title: 'Посетитель' }, { key: 'org', title: 'Организация' }, { key: 'host', title: 'Принимающий' }, { key: 'since', title: 'Вошёл' }, { key: 'dur', title: 'На территории' }, { key: 'plate', title: 'Авто' }, { key: 'no', title: 'Заявка' }])]));
        host.appendChild(P.table([{ t: 'Посетитель', html: function (g) { return '<b>' + P.esc(g.name) + '</b>'; } }, { t: 'Организация', k: 'org' }, { t: 'К кому', k: 'host' }, { t: 'Вошёл', html: function (g) { return C.fmtDT(g.in); } },
            { t: 'На территории', html: function (g) { return g.overstay ? '<span class="vs-red"><b>' + C.span(g.mins) + '</b></span><br><span class="vs-muted">выход не отмечен</span>' : C.span(g.mins); } }, { t: 'Авто', k: 'plate' }, { t: 'Заявка', html: function (g) { return P.esc(g.reqNo) + (g.type === 'Постоянный' ? '<br><span class="vs-muted">постоянный</span>' : ''); } }],
        list, { rowCls: function (g) { return g.overstay ? 'vs-r-red' : ''; }, empty: 'На территории никого нет', onrow: function (g) { if (g.req) P.reqCard(M, g.req, []); } }));
    }
    function day(host, M) {
        var d = st.day === null ? M.today : st.day, di = P.input('date', C.isoOf(d)); di.onchange = function () { st.day = C.parseD(di.value); render(host, M); };
        var rows = M.passes.filter(function (p) { return Math.floor(p.at / 1440) === d; }).sort(function (a, b) { return a.at - b.at; }).map(function (p) { return { t: C.fmtT(p.at), guest: p.guest, dir: p.dir, no: p.no, post: p.post, guard: p.guard }; });
        host.appendChild(P.el('div', { 'class': 'vs-bar' }, [P.field('День', di), P.el('div', { 'class': 'vs-grow' }), csvBtn('zhurnal-' + C.isoOf(d) + '.csv', rows, [{ key: 't', title: 'Время' }, { key: 'guest', title: 'Посетитель' }, { key: 'dir', title: 'Отметка' }, { key: 'no', title: 'Заявка' }, { key: 'post', title: 'Пост' }, { key: 'guard', title: 'Охранник' }])]));
        host.appendChild(P.el('p', { 'class': 'vs-sub', text: C.wd(d) + ' ' + C.fmtD(d) + ': отметок ' + rows.length + '. Журнал хранится по сроку, который задаёт регламент организации.' }));
        host.appendChild(P.table([{ t: 'Время', k: 't' }, { t: 'Посетитель', k: 'guest' }, { t: 'Отметка', html: function (r) { return P.badge(r.dir, r.dir === 'Вход' ? 'good' : r.dir === 'Выход' ? 'info' : 'bad'); } }, { t: 'Заявка', k: 'no' }, { t: 'Пост', k: 'post' }, { t: 'Охранник', k: 'guard' }], rows, { empty: 'В этот день проходов нет' }));
    }
    function requests(host, M) {
        var q = P.input('search', st.q, { placeholder: 'Заявка, организация, принимающий, номер авто' }); q.onchange = function () { st.q = q.value; render(host, M); };
        var stg = P.select([['', 'Все состояния'], 'Ожидает согласования', 'Согласована', 'Допущена на КПП', 'На территории', 'Завершена', 'Отклонена', 'Просрочена'], st.state); stg.onchange = function () { st.state = stg.value; render(host, M); };
        var t = st.q.trim().toLowerCase();
        var rows = M.reqs.filter(function (r) { return (!st.state || r.stage === st.state) && (!t || (r.no + ' ' + r.org + ' ' + r.host + ' ' + r.plate + ' ' + r.guests.map(function (g) { return g.name; }).join(' ')).toLowerCase().indexOf(t) >= 0); }).sort(function (a, b) { return b.submitted - a.submitted; });
        var csv = rows.map(function (r) { return { no: r.no, org: r.org, host: r.host, kind: r.kind, day: C.fmtD(r.visitDay), st: r.stage, sub: C.fmtDT(r.submitted), apr: C.fmtDT(r.approvedAt), post: C.fmtDT(r.postedAt) }; });
        host.appendChild(P.el('div', { 'class': 'vs-bar' }, [P.field('Поиск', q), P.field('Состояние', stg), P.el('div', { 'class': 'vs-grow' }), csvBtn('zayavki.csv', csv, [{ key: 'no', title: 'Заявка' }, { key: 'org', title: 'Организация' }, { key: 'host', title: 'Принимающий' }, { key: 'kind', title: 'Вид' }, { key: 'day', title: 'Дата визита' }, { key: 'st', title: 'Состояние' }, { key: 'sub', title: 'Подана' }, { key: 'apr', title: 'Согласована' }, { key: 'post', title: 'На посту' }])]));
        host.appendChild(P.table([{ t: 'Заявка', html: function (r) { return '<b>' + P.esc(r.no) + '</b>'; } }, { t: 'Организация', html: function (r) { return P.esc(r.org) + '<br><span class="vs-muted">' + P.esc(P.who(r)) + '</span>'; } }, { t: 'Принимающий', k: 'host' }, { t: 'Визит', html: function (r) { return C.fmtDM(r.visitDay) + ', ' + P.esc(r.time); } },
            { t: 'Подана', html: function (r) { return C.fmtDT(r.submitted); } }, { t: 'Состояние', html: function (r) { return P.stageBadge(r); } }], rows.slice(0, 100), { onrow: function (r) { P.reqCard(M, r, []); }, empty: 'Ничего не найдено' }));
        if (rows.length > 100) host.appendChild(P.el('p', { 'class': 'vs-muted', text: 'Показаны первые 100 из ' + rows.length + ': уточните поиск или выгрузите CSV.' }));
    }
    function lead(host, M) {
        var rep = C.leadReport(M.reqs), h = function (m) { return m ? (m / 60).toFixed(1).replace('.', ',') + ' ч' : '-'; };
        host.appendChild(P.el('p', { 'class': 'vs-sub', text: 'Среднее время от подачи заявки до согласования и до появления на посту охраны, по видам визита. Разница между ними - время, которое согласованная заявка пролежала в бюро. Все заявки в базе.' }));
        var mx = Math.max.apply(null, rep.map(function (r) { return r.toPost; }).concat([1]));
        host.appendChild(P.table([{ t: 'Вид визита', html: function (r) { return '<b>' + P.esc(r.kind) + '</b>'; } }, { t: 'Заявок', k: 'n', num: true }, { t: 'Отказов', html: function (r) { return String(r.rejected); }, num: true }, { t: 'До согласования', html: function (r) { return h(r.toApprove); }, num: true },
            { t: 'До поста охраны', html: function (r) { return '<b>' + h(r.toPost) + '</b>'; }, num: true }, { t: 'Пролежала в бюро', html: function (r) { return '<span class="vs-red">' + h(r.lag) + '</span>'; }, num: true },
            { t: '', html: function (r) { return '<div class="vs-bars"><i class="vs-b-pass" style="width:' + Math.round(r.toApprove / mx * 100) + '%"></i><i class="vs-b-left" style="width:' + Math.round(Math.max(0, r.toPost - r.toApprove) / mx * 100) + '%"></i></div>'; } }], rep));
        host.appendChild(P.el('div', { 'class': 'vs-legend' }, [P.el('span', { html: '<i class="vs-b-pass"></i>до согласования' }), P.el('span', { html: '<i class="vs-b-left"></i>согласована, но ещё не на посту' })]));
    }
    function render(host, M) {
        host.innerHTML = '';
        host.appendChild(P.el('h1', { text: 'Журнал и территория' }));
        host.appendChild(P.el('p', { 'class': 'vs-sub', text: 'Для проверки и для режима: кто на территории сейчас, журнал входов и выходов за любой день, реестр заявок и время от заявки до допуска.' }));
        host.appendChild(P.tabs([['site', 'Кто на территории'], ['day', 'Журнал за день'], ['reqs', 'Заявки'], ['lead', 'Заявка - допуск']], st.tab, function (t) { st.tab = t; render(host, M); }));
        ({ site: site, day: day, reqs: requests, lead: lead })[st.tab](host, M);
    }
    P.mount(function (host, M) { render(host, P.decorate(M)); });
})();
