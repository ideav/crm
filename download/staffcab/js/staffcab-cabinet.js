/* Личный кабинет сотрудника: «Мой кабинет». Остаток отпуска, расчётные листки, подать заявление (поля по виду, правила автоотказа), мои заявления со сроком и статусом. */
(function () {
    'use strict';
    var P = window.Staff, C = P.core;
    var st = { tab: 'reqs', emp: '' };

    function fieldInput(f) {
        var inp;
        if (f.type === 'дата') inp = P.input('date', '');
        else if (f.type === 'число') inp = P.input('number', '', { min: '0', step: '1' });
        else if (f.type === 'список') inp = P.select([['', '- выберите -']].concat(String(f.opt || '').split(';').filter(Boolean)), '');
        else inp = P.input('text', '');
        return inp;
    }
    function valueOf(f, inp) { var v = inp.value; return f.type === 'дата' && v ? C.fmtD(C.parseD(v)) : v; }

    function newRequest(M, emp, onDone) {
        var kinds = M.kinds.filter(function (k) { return k.active; });
        var sel = P.select([['', '- выберите вид -']].concat(kinds.map(function (k) { return [k.name, k.name]; })), '');
        var holder = P.el('div', {}), info = P.el('div', {}), inputs = [], err = P.el('div', { 'class': 'sc-warnbox sc-e', hidden: true });
        function draw() {
            holder.innerHTML = ''; info.innerHTML = ''; inputs = [];
            var k = M.kindBy[sel.value]; if (!k) return;
            var due = C.dueDate(M.today, k.days);
            info.appendChild(P.el('div', { 'class': 'sc-note', html: P.esc(k.note || '') + '<br><b>Срок:</b> ' + C.plural(k.days, 'рабочий день', 'рабочих дня', 'рабочих дней') + ', до ' + C.fmtD(due) + '. <b>Маршрут:</b> ' + P.esc(C.routeText(M.routeBy[k.route])) + (k.exec ? '. <b>Исполнитель:</b> ' + P.esc(k.exec) : '.') }));
            k.fields.forEach(function (f) {
                var i = fieldInput(f); inputs.push({ f: f, i: i });
                holder.appendChild(P.field(f.name + (f.required ? ' *' : ''), i));
            });
        }
        sel.addEventListener('change', draw);
        var body = P.el('div', {}, [P.field('Вид заявления', sel), info, holder, err]);
        P.modal('Подать заявление', body, [{ text: 'Отмена' }, { text: 'Подать', cls: 'sc-primary', fn: function (close, bt) {
            var k = M.kindBy[sel.value];
            if (!k) { err.hidden = false; err.textContent = 'Выберите вид заявления'; return false; }
            var vals = inputs.map(function (x) { return { name: x.f.name, value: valueOf(x.f, x.i) }; });
            var e = C.formErrors(k.fields, vals);
            if (e.length) { err.hidden = false; err.innerHTML = e.map(P.esc).join('<br>'); return false; }
            bt.disabled = true;
            P.submit(M, k, emp, vals).then(function (res) { close(); onDone(res, k); }).catch(function (x) { bt.disabled = false; err.hidden = false; err.textContent = x.message; });
            return false;
        } }]);
    }

    function result(res, k) {
        if (res.rejected) P.modal('Заявление отклонено правилом компании', P.el('div', {}, [P.el('p', { html: '<b>' + P.esc(res.no) + '</b>, ' + P.esc(k.name) }), P.el('div', { 'class': 'sc-warnbox sc-e', text: res.reasons.map(function (r) { return r.text; }).join('; ') }), P.el('p', { 'class': 'sc-muted', text: 'Отказ записан в журнал заявлений: кадровая служба видит, по какому правилу. Подайте заявление заново, учтя правило.' })]));
        else P.toast('Заявление ' + res.no + ' подано. Срок до ' + C.fmtD(res.due));
    }

    function reqSection(M, emp, rerender) {
        var mine = M.reqs.filter(function (q) { return q.empLogin === emp.login; });
        var open = mine.filter(function (q) { return q.state.key !== 'closed'; });
        var node = P.el('div', {}, [
            P.el('div', { 'class': 'sc-bar' }, [P.el('h2', { text: 'Мои заявления' }), P.el('span', { 'class': 'sc-grow' }), P.canWrite('Заявление') ? P.btn('Подать заявление', function () { newRequest(M, emp, function (res, k) { result(res, k); P.reload(rerender); }); }, 'sc-primary') : null]),
            P.tableOf(mine, { noEmp: true, empty: 'Заявлений пока нет', onrow: function (q) { P.reqCard(M, q, null); } })
        ]);
        node.dataset.open = open.length;
        return node;
    }

    function slipSection(M, emp) {
        var list = M.slips.filter(function (s) { return s.login === emp.login; });
        if (!list.length) return P.el('p', { 'class': 'sc-muted', text: 'Расчётных листков пока нет.' });
        var d = list.length > 1 ? list[0].pay - list[1].pay : 0;
        return P.el('div', {}, [
            P.el('h2', { text: 'Расчётные листки' }),
            P.el('div', { 'class': 'sc-note', html: 'Последний листок за <b>' + P.esc(list[0].period) + '</b>: к выплате <b>' + P.esc(fmtMoney(list[0].pay)) + '</b>' + (d ? (d > 0 ? ', на ' : ', на -') + fmtMoney(Math.abs(d)) + ' ' + (d > 0 ? 'больше' : 'меньше') + ' предыдущего' : '') + '. Листки видит только владелец и расчётная группа.' }),
            P.table([{ t: 'Период', k: 'period' }, { t: 'Начислено', num: true, html: function (s) { return fmtMoney(s.acc); } }, { t: 'Удержано', num: true, html: function (s) { return fmtMoney(s.ded); } }, { t: 'К выплате', num: true, html: function (s) { return '<b>' + fmtMoney(s.pay) + '</b>'; } }, { t: 'Состав', k: 'comp' }], list)
        ]);
    }
    function fmtMoney(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ₽'; }

    function render(host, M) {
        host.innerHTML = '';
        var emp = M.me;
        if (!emp) {
            var opts = M.staff.map(function (s) { return [s.name, s.name]; });
            if (!st.emp) st.emp = opts.length ? opts[0][0] : '';
            emp = M.staffBy[st.emp];
            var pick = P.select(opts, st.emp); pick.addEventListener('change', function () { st.emp = pick.value; render(host, M); });
            host.appendChild(P.el('div', { 'class': 'sc-note' }, ['Просмотр от имени сотрудника: ', pick]));
        }
        if (!emp) { host.appendChild(P.el('p', { text: 'Сотрудник не найден.' })); return; }
        P.head('Мой кабинет', emp.name + ', ' + emp.pos + ', ' + emp.dept + '. Руководитель: ' + emp.manager + '.').forEach(function (n) { host.appendChild(n); });
        var mine = M.reqs.filter(function (q) { return q.empLogin === emp.login; });
        var open = mine.filter(function (q) { return q.state.key !== 'closed'; });
        var late = open.filter(function (q) { return q.state.key === 'overdue'; });
        var slips = M.slips.filter(function (s) { return s.login === emp.login; });
        host.appendChild(P.el('div', { 'class': 'sc-kpis' }, [
            P.kpi('Остаток отпуска', emp.bal + ' <small>дн</small>', 'на 03.12.2026, из учёта', 'good'),
            P.kpi('Ближайший отпуск', '<span class="sc-kpi-t">' + P.esc(emp.vac || 'не запланирован') + '</span>', 'график отпусков - отдельный модуль (#977)'),
            P.kpi('Последний листок', slips.length ? fmtMoney(slips[0].pay) : '-', slips.length ? 'за ' + slips[0].period : 'нет данных'),
            P.kpi('Заявления в работе', String(open.length), late.length ? 'просрочено: ' + late.length : 'по плану', late.length ? 'bad' : '')
        ]));
        host.appendChild(P.tabs([['reqs', 'Заявления', open.length], ['slips', 'Расчётные листки'], ['data', 'Мои данные']], st.tab, function (t) { st.tab = t; render(host, M); }));
        if (st.tab === 'reqs') host.appendChild(reqSection(M, emp, function (M2) { render(host, M2); }));
        else if (st.tab === 'slips') host.appendChild(slipSection(M, emp));
        else host.appendChild(P.el('div', { 'class': 'sc-card' }, [
            P.el('div', { 'class': 'sc-grid2' }, [['Табельный номер', emp.tab], ['Принят', C.fmtD(emp.hire)], ['Телефон', emp.phone], ['Рабочая почта', emp.mail], ['Подразделение', emp.dept], ['Руководитель', emp.manager]].map(function (p) { return P.el('div', { html: '<small class="sc-muted">' + p[0] + '</small><br>' + P.esc(p[1]) }); })),
            P.el('p', { 'class': 'sc-muted', text: 'Данные приходят из учётной системы по расписанию. Нашли ошибку - подайте заявление нужного вида (кнопка «Сообщить о неверных данных» подключается по запросу).' })
        ]));
        host.appendChild(P.el('p', { 'class': 'sc-muted sc-foot', html: 'Подпись заявлений и ознакомление - модуль КЭДО (#991). Вход в кабинет сотрудника - после подключения вашей корпоративной учётки или Telegram.' }));
    }
    P.need = ['Маршрут согласования', 'Вид заявления', 'Поле вида заявления', 'Правило отказа', 'Параметр кабинета', 'Сотрудник', 'Заявление', 'Расчётный листок', 'Значение поля заявления', 'Ход заявления'];
    P.mount(render);
})();
