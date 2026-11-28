/* Мои замечания: бухгалтер видит только свои замечания последнего прогона - что не сходится, где числа, что исправить. */
(function () {
    'use strict';
    var P = window.Xb, C = P.core, N = C.fmtN;
    function again() { P.resetModel(); render(); }
    function render() {
        P.mount(function (host, M) {
            var period = P.period(M), A = P.analyze(M, period), run = P.latestRun(M, period), mine = P.violOf(M, run).filter(function (v) { return P.isManager() || v.login === P.ctx.user; });
            var open = mine.filter(function (v) { return v.state === 'Новое' || v.state === 'В работе'; }), days = P.daysLeft(M, period), myCorr = M.corrs.filter(function (c) { return c.period === period.name; });
            P.head('Мои замечания', 'Что не сходится в вашей части отчётности за ' + period.name + ': числа, вероятная причина и что исправить. Правила читать не нужно.').forEach(function (e) { host.appendChild(e); });
            host.appendChild(P.periodBar(M, period));
            host.appendChild(P.el('div', { 'class': 'xb-kpis' }, [P.kpi('Открытых замечаний', open.length, 'нужно исправить или обосновать', open.length ? 'bad' : 'good'), P.kpi('Разобрано', mine.length - open.length, 'из ' + mine.length + ' ваших'),
                P.kpi('До срока отправки', days === null ? '-' : days, days === null ? '' : 'дн., срок ' + C.fmtD(period.due), days !== null && days <= 5 ? 'warn' : '')]));
            if (!mine.length) host.appendChild(P.el('p', { 'class': 'xb-empty', text: run ? 'Замечаний на вас нет.' : 'Проверок за этот период ещё не было.' }));
            mine.slice().sort(function (a, b) { return (a.sev === 'Предупреждение') - (b.sev === 'Предупреждение'); }).forEach(function (v) { host.appendChild(P.violCard(M, period, A, v, again)); });
            if (mine.length) host.appendChild(P.el('p', { 'class': 'xb-muted', html: 'После правки в 1С отметьте замечание исправленным: специалист по отчётности обновит выгрузку и перепроверит. Числа смотрите на экране <a href="' + P.url('form') + '#p=' + encodeURIComponent(period.name) + '">«Формы и показатели»</a>: там же можно предложить добавку с обоснованием.' }));
            host.appendChild(P.el('h2', { text: 'Добавки к учёту' }));
            host.appendChild(P.table([{ t: 'Показатель', html: function (c) { return '<span class="xb-code">' + P.esc(c.code) + '</span>'; } }, { t: 'Сумма, тыс. руб.', num: true, html: function (c) { return C.fmtSigned(c.amount); } }, { t: 'Обоснование', k: 'why' }, { t: 'Состояние', html: function (c) { return P.stateBadge(c.state); } }], myCorr, { empty: 'Ваших добавок за период нет.' }));
        });
    }
    window.addEventListener('hashchange', render);
    render();
})();
