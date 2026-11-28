/* Личный кабинет сотрудника: «Обращения и сроки». Отчёт руководителю: сколько обращений, о чём, сколько висит дольше срока, кто держит согласование, автоотказы. */
(function () {
    'use strict';
    var P = window.Staff, C = P.core, ST = C.ST;
    var st = { period: 'all' };

    function pctBar(p, bad) { return '<div class="sc-pbar' + (bad ? ' sc-pbar-bad' : '') + '"><i style="width:' + Math.max(2, p) + '%"></i><span>' + p + '%</span></div>'; }
    function render(host, M) {
        host.innerHTML = '';
        P.head('Обращения и сроки', 'Сколько обращений приходит, о чём, сколько висит дольше срока и кто держит согласование. Дата демо: чт 03.12.2026.').forEach(function (n) { host.appendChild(n); });
        var per = P.select([['all', 'Весь период с 01.09.2026'], ['30', 'Последние 30 дней']], st.period); per.addEventListener('change', function () { st.period = per.value; render(host, M); });
        var reqs = M.reqs.filter(function (q) { return st.period === 'all' || M.today - q.submitted <= 30; });
        var open = reqs.filter(function (q) { return q.state.key !== 'closed'; }), over = open.filter(function (q) { return q.state.key === 'overdue'; });
        var closed = reqs.filter(function (q) { return q.state.key === 'closed' && q.status === ST.DONE; }), inTime = closed.filter(function (q) { return !q.state.late; });
        var texts = {}; M.kinds.forEach(function (k) { k.rules.forEach(function (r) { texts[r.text] = 1; }); });
        var auto = reqs.filter(function (q) { return q.status === ST.REJ && texts[q.reason]; });
        var pct = closed.length ? Math.round(inTime.length * 100 / closed.length) : 100;
        host.appendChild(P.el('div', { 'class': 'sc-bar' }, [per, P.el('span', { 'class': 'sc-grow' }), P.btn('Скачать CSV', function () {
            P.download('staffcab-obrascheniya.csv', C.toCsv([['Вид', 'Обращений', 'Открыто', 'Просрочено', 'Закрыто в срок, %', 'Среднее, раб. дн']].concat(C.kindReport(reqs, M.today, M.rules.warn).map(function (k) { return [k.kind, k.total, k.open, k.overdue, k.onTimePct, k.avg]; }))));
        })]));
        host.appendChild(P.el('div', { 'class': 'sc-kpis' }, [
            P.kpi('Обращений', String(reqs.length), 'за выбранный период'), P.kpi('Открыто сейчас', String(open.length), 'в работе и на согласовании'),
            P.kpi('Висит дольше срока', String(over.length), 'срок по ст. 62 ТК РФ - 3 раб. дня для справок', over.length ? 'bad' : 'good'),
            P.kpi('Закрыто в срок', pct + '%', closed.length + ' выполненных', pct < 90 ? 'warn' : 'good'), P.kpi('Автоотказов', String(auto.length), 'сработали правила компании')]));
        host.appendChild(P.el('h2', { text: 'По видам заявлений' }));
        var kr = C.kindReport(reqs, M.today, M.rules.warn);
        host.appendChild(P.table([{ t: 'Вид', k: 'kind' }, { t: 'Обращений', num: true, k: 'total' }, { t: 'Открыто', num: true, k: 'open' }, { t: 'Просрочено', num: true, html: function (k) { return k.overdue ? '<b class="sc-red">' + k.overdue + '</b>' : '0'; } },
            { t: 'Закрыто в срок', html: function (k) { return pctBar(k.onTimePct, k.onTimePct < 85); } }, { t: 'Среднее, раб. дн', num: true, k: 'avg' }], kr));
        host.appendChild(P.el('h2', { text: 'У кого висят заявки' }));
        var er = C.execReport(reqs, M.today, M.rules.warn);
        host.appendChild(P.table([{ t: 'Исполнитель', html: function (e) { return e.name === 'Исполнитель не назначен' ? '<b class="sc-red">' + P.esc(e.name) + '</b>' : P.esc(e.name); } }, { t: 'В работе', num: true, k: 'open' }, { t: 'Просрочено', num: true, html: function (e) { return e.overdue ? '<b class="sc-red">' + e.overdue + '</b>' : '0'; } },
            { t: 'Самая старая просрочка', num: true, html: function (e) { return e.worst ? C.plural(e.worst, 'раб. день', 'раб. дня', 'раб. дней') : '-'; } }], er));
        host.appendChild(P.el('h2', { text: 'Согласование: кто держит дольше ' + M.rules.stale + ' раб. дн' }));
        var ar = C.approvalReport(M.reqs, M.today, M.rules.stale);
        host.appendChild(P.table([{ t: 'Согласующий', k: 'name' }, { t: 'Ждут решения', num: true, k: 'waiting' }, { t: 'Дольше порога', num: true, html: function (a) { return a.stale ? '<b class="sc-red">' + a.stale + '</b>' : '0'; } }], ar, { empty: 'Согласований в ожидании нет' }));
        host.appendChild(P.el('h2', { text: 'Что висит дольше срока' }));
        host.appendChild(P.tableOf(over.slice().sort(function (a, b) { return b.state.over - a.state.over; }).slice(0, 12), { empty: 'Просрочек нет', onrow: function (q) { P.reqCard(M, q, null); } }));
        host.appendChild(P.el('p', { 'class': 'sc-muted sc-foot', html: 'Границы: подпись заявлений и ознакомление - модуль КЭДО (#991), график отпусков - #977, адаптация новичка - #1003. Кабинет с этими модулями обменивается ссылкой на заявление.' }));
    }
    P.need = ['Маршрут согласования', 'Вид заявления', 'Поле вида заявления', 'Правило отказа', 'Параметр кабинета', 'Сотрудник', 'Заявление'];
    P.mount(render);
})();
