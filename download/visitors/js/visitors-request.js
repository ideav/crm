/* Бюро пропусков: экран «Новая заявка» и «Мои заявки». Форма за минуту, маршрут и проверки видны до отправки. */
(function () {
    'use strict';
    var P = window.Vis, C = P.core;
    var st = { tab: 'new', f: null, filter: 'live' };
    var KINDS = [['Гость', 'Гость (один или несколько)'], ['Бригада', 'Бригада подрядчика'], ['Авто', 'Автомобиль'], ['Груз', 'Груз с автомобилем']];
    function blank(M) {
        var me = M.me ? M.me.name : '';
        return { host: me, kind: 'Гость', type: 'Разовый', org: '', visitDay: M.today + 1, visitTime: '10:00', endDay: null, post: M.posts[0] ? M.posts[0].name : '', purpose: '', plate: '', cargo: '', guests: [{ name: '', doc: '', phone: '', plate: '', consent: true }] };
    }
    function stageText(M, q) {
        if (q.stage === 'Ожидает согласования') return 'Ждёт: ' + q.waiting + (q.stepSince !== null ? ' (' + C.span(M.now - q.stepSince) + ')' : '');
        if (q.stage === 'Отклонена') return 'Отказ: ' + q.reason;
        if (q.stage === 'Согласована') return 'Согласована, бюро передаёт на КПП';
        if (q.stage === 'Допущена на КПП') return 'Пост ждёт вас';
        if (q.stage === 'На территории') return 'Гость на территории';
        return '';
    }
    function route(M, f) {
        var host = M.staffBy[f.host], dept = host && M.deptBy[host.dept];
        if (!dept) return [];
        var names = {}; M.staff.forEach(function (s) { names[s.login] = s.name; });
        return C.planApprovals({ kind: f.kind, orgKind: (M.orgBy[f.org] || {}).kind || '', plate: f.plate, cargo: f.cargo }, M.steps, { headName: dept.head, headLogin: dept.login, nameByLogin: names });
    }
    function newForm(host, M) {
        var f = st.f = st.f || blank(M), box = P.el('div', {}), out = P.el('div', {});
        function inp(type, key, attrs) { var i = P.input(type, f[key] === null ? '' : f[key], attrs); i.oninput = i.onchange = function () { f[key] = i.value; check(); }; return i; }
        function sel(opts, key, after) { var s = P.select(opts, f[key]); s.onchange = function () { f[key] = s.value; if (after) after(); check(); }; return s; }
        var canPick = P.ctx.role !== 'Принимающий сотрудник' && P.ctx.role !== 'Руководитель-согласующий';
        var hostSel = sel(M.staff.map(function (s) { return [s.name, s.name + ', ' + s.dept]; }), 'host'); hostSel.disabled = !canPick && !!M.me;
        var dayI = P.input('date', C.isoOf(f.visitDay)); dayI.onchange = function () { f.visitDay = C.parseD(dayI.value); check(); };
        var endI = P.input('date', f.endDay === null ? '' : C.isoOf(f.endDay)); endI.onchange = function () { f.endDay = C.parseD(endI.value); check(); };
        var orgSel = sel([['', 'Выберите организацию']].concat(M.orgs.map(function (o) { return [o.name, o.name + (o.kind ? ' - ' + o.kind.toLowerCase() : '')]; })), 'org');
        var plate = inp('text', 'plate', { placeholder: 'К 902 ТМ 52' }), cargo = inp('text', 'cargo', { placeholder: 'Что везут, сколько мест' });
        var kindSel = sel(KINDS, 'kind', function () { if (f.kind === 'Бригада' && f.guests.length < 2) f.guests.push({ name: '', doc: '', phone: '', plate: '', consent: true }); vis(); });
        var typeSel = sel(['Разовый', 'Постоянный'], 'type', function () { vis(); });
        var plateF = P.field('Номер автомобиля', plate, 'нужен для авто и груза'), cargoF = P.field('Груз', cargo), endF = P.field('Постоянный пропуск до', endI);
        function vis() { plateF.style.display = f.kind === 'Авто' || f.kind === 'Груз' ? '' : 'none'; cargoF.style.display = f.kind === 'Груз' ? '' : 'none'; endF.style.display = f.type === 'Постоянный' ? '' : 'none'; guestsBox.style.display = f.kind === 'Авто' || f.kind === 'Груз' ? 'none' : ''; }
        var guestsBox = P.el('div', {});
        function drawGuests() {
            guestsBox.innerHTML = '';
            guestsBox.appendChild(P.el('h2', { text: f.kind === 'Бригада' ? 'Состав бригады' : 'Посетители' }));
            f.guests.forEach(function (g, i) {
                function gi(key, ph, w) { var x = P.input('text', g[key], { placeholder: ph }); x.oninput = function () { g[key] = x.value; check(); }; if (w) x.style.width = w; return x; }
                var cons = P.el('input', { type: 'checkbox' }); cons.checked = g.consent !== false; cons.onchange = function () { g.consent = cons.checked; check(); };
                guestsBox.appendChild(P.el('div', { 'class': 'vs-guestrow' }, [gi('name', 'Фамилия Имя Отчество'), gi('doc', 'Документ: серия и номер'), gi('phone', 'Телефон'), P.el('label', { 'class': 'vs-chk' }, [cons, ' согласие на обработку ПДн']),
                    f.guests.length > 1 ? P.btn('Убрать', function () { f.guests.splice(i, 1); drawGuests(); check(); }, 'vs-small') : null]));
            });
            guestsBox.appendChild(P.btn('+ Добавить посетителя', function () { f.guests.push({ name: '', doc: '', phone: '', plate: '', consent: true }); drawGuests(); }, 'vs-small'));
            guestsBox.appendChild(P.el('p', { 'class': 'vs-muted', text: 'Ссылка-приглашение: гость сам вносит данные и согласие - опция, подключаем в день обращения.' }));
        }
        var send = P.btn('Отправить на согласование', function () { submit(host, M); }, 'vs-primary');
        function check() {
            var r = C.checkRequest({ host: f.host, org: f.org, kind: f.kind, guests: f.guests, plate: f.plate, cargo: f.cargo, purpose: f.purpose, visitDay: f.visitDay, visitTime: f.visitTime, type: f.type, endDay: f.endDay }, M.params, M.now, M.black);
            f.res = r; out.innerHTML = '';
            var rt = route(M, f);
            out.appendChild(P.el('div', { 'class': 'vs-note', html: '<b>Маршрут согласования:</b> ' + (rt.length ? rt.map(function (a) { return P.esc(a.approver) + ' <span class="vs-muted">(' + P.esc(a.step.replace(/^\d+\. /, '').toLowerCase()) + ')</span>'; }).join(' &rarr; ') : 'ступени не включены - включите их в настройках режима') }));
            r.errors.forEach(function (e) { out.appendChild(P.el('div', { 'class': 'vs-warnbox vs-e', text: e })); });
            r.warns.forEach(function (e) { out.appendChild(P.el('div', { 'class': 'vs-warnbox vs-w', text: e })); });
            send.disabled = r.errors.length > 0 || !rt.length;
        }
        var purpose = inp('text', 'purpose', { placeholder: 'Например: монтаж оборудования, переговоры' });
        var time = P.input('time', f.visitTime); time.onchange = function () { f.visitTime = time.value; check(); };
        box.appendChild(P.el('div', { 'class': 'vs-grid2' }, [P.field('Принимающий сотрудник', hostSel), P.field('Вид визита', kindSel), P.field('Тип пропуска', typeSel), P.field('Организация', orgSel), P.field('Дата визита', dayI), P.field('Время прибытия', time), endF,
            P.field('Пост', sel(M.posts.map(function (p) { return [p.name, p.name]; }), 'post')), P.field('Цель визита', purpose), plateF, cargoF]));
        box.appendChild(guestsBox); box.appendChild(out); box.appendChild(P.el('div', { 'class': 'vs-bar' }, [send]));
        drawGuests(); vis(); check(); host.appendChild(box);
    }
    function submit(host, M) {
        var f = st.f;
        P.submitRequest(M, f).then(function (r) {
            st.f = null; st.tab = 'my'; P.toast('Заявка ' + r.no + ' отправлена. Ждёт: ' + r.plan[0].approver);
            P.reload(function (M2) { render(host, P.decorate(M2)); });
        }).catch(function (x) { P.toast(x.message, true); });
    }
    function myList(host, M) {
        var all = M.reqs.slice().sort(function (a, b) { return b.submitted - a.submitted; });
        var live = all.filter(function (q) { return ['Ожидает согласования', 'Согласована', 'Допущена на КПП', 'На территории'].indexOf(q.stage) >= 0; });
        var rows = st.filter === 'live' ? live : all;
        host.appendChild(P.el('div', { 'class': 'vs-bar' }, [P.btn('Активные (' + live.length + ')', function () { st.filter = 'live'; render(host, M); }, st.filter === 'live' ? 'vs-primary' : ''), P.btn('Все (' + all.length + ')', function () { st.filter = 'all'; render(host, M); }, st.filter === 'all' ? 'vs-primary' : '')]));
        host.appendChild(P.table([{ t: 'Заявка', html: function (q) { return '<b>' + P.esc(q.no) + '</b>'; } }, { t: 'Кто', html: function (q) { return P.esc(q.org) + '<br><span class="vs-muted">' + P.esc(P.who(q)) + '</span>'; } },
            { t: 'Визит', html: function (q) { return C.fmtDM(q.visitDay) + ' ' + C.wd(q.visitDay) + ', ' + P.esc(q.time); } }, { t: 'Состояние', html: function (q) { return P.stageBadge(q); } }, { t: 'Где сейчас', html: function (q) { return P.esc(stageText(M, q)); } }],
            rows.slice(0, 80), { onrow: function (q) { P.reqCard(M, q, []); }, empty: 'Заявок пока нет' }));
    }
    function render(host, M) {
        host.innerHTML = '';
        host.appendChild(P.el('h1', { text: 'Заявки на пропуск' }));
        host.appendChild(P.el('p', { 'class': 'vs-sub', text: 'Гость, бригада, автомобиль или груз. Заявка идёт по маршруту согласования, согласованная появляется на посту охраны. Статус виден здесь - звонить в бюро не нужно.' }));
        host.appendChild(P.tabs([['new', 'Новая заявка'], ['my', 'Мои заявки', M.reqs.length]], st.tab, function (t) { st.tab = t; render(host, M); }));
        if (st.tab === 'new') newForm(host, M); else myList(host, M);
    }
    P.mount(function (host, M) { if (P.hash().tab === 'my') st.tab = 'my'; render(host, P.decorate(M)); });
})();
