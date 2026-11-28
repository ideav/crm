/* Периоды и пакеты: история сдач, возвраты и какое правило поймало бы ошибку до отправки, динамика показателя, журнал для аудитора. */
(function () {
    'use strict';
    var P = window.Xb, C = P.core, N = C.fmtN, code = 'BAL-020', jperiod = '';
    function render() {
        P.mount(function (host, M) {
            P.head('Периоды и пакеты', 'Все версии пакетов, возвраты и их причины, динамика показателей и журнал действий для аудитора.').forEach(function (e) { host.appendChild(e); });
            var returns = M.vers.filter(function (v) { return v.state === 'Возвращён'; }), caught = returns.filter(function (v) { return v.caught; }), sent = M.periods.filter(function (p) { return p.state === 'Сдан'; });
            host.appendChild(P.el('div', { 'class': 'xb-kpis' }, [P.kpi('Сдано периодов', sent.length, 'из ' + M.periods.length + ' в базе'), P.kpi('Возвратов', returns.length, 'пакет вернули после отправки', returns.length ? 'bad' : 'good'),
                P.kpi('Поймала бы проверка', caught.length + ' из ' + returns.length, 'правила библиотеки сработали бы до отправки', caught.length ? 'warn' : 'good')]));
            host.appendChild(P.el('h2', { text: 'Периоды' }));
            host.appendChild(P.table([{ t: 'Период', html: function (p) { return '<b>' + P.esc(p.name) + '</b>'; } }, { t: 'Отчётная дата', html: function (p) { return C.fmtD(p.date); } }, { t: 'Срок отправки', html: function (p) { return C.fmtD(p.due); } }, { t: 'Состояние', html: function (p) { return P.stateBadge(p.state); } },
                { t: 'Версий', num: true, html: function (p) { return M.vers.filter(function (v) { return v.period === p.name; }).length; } }, { t: 'Возвратов', num: true, html: function (p) { var n = returns.filter(function (v) { return v.period === p.name; }).length; return n ? '<b class="xb-neg">' + n + '</b>' : '0'; } },
                { t: 'Последняя версия', html: function (p) { var l = M.vers.filter(function (v) { return v.period === p.name; }); return l.length ? P.stateBadge(l[l.length - 1].state) : ''; } },
                { t: '', node: function (p) { return P.el('a', { href: P.url('ready') + '#p=' + encodeURIComponent(p.name), text: 'Открыть' }); } }], M.periods.slice().reverse()));
            host.appendChild(P.el('h2', { text: 'Версии пакетов и возвраты' }));
            host.appendChild(P.table([{ t: 'Версия', k: 'label' }, { t: 'Дата', html: function (v) { return C.fmtD(v.date); } }, { t: 'Состояние', html: function (v) { return P.stateBadge(v.state); } }, { t: 'Подготовил', k: 'by' }, { t: 'Подписал', k: 'signed' },
                { t: 'Причина возврата', html: function (v) { return P.esc(v.reason) || '<span class="xb-muted">-</span>'; } }, { t: 'Поймала бы проверка', html: function (v) { var r = M.ruleBy[v.caught]; return v.caught ? '<span class="xb-code">' + P.esc(v.caught) + '</span> ' + P.esc(r ? r.name : '') : (v.state === 'Возвращён' ? '<small class="xb-muted">' + P.esc(v.note) + '</small>' : ''); } }],
            M.vers.slice().sort(function (a, b) { return (b.date || 0) - (a.date || 0) || b.n - a.n; })));
            host.appendChild(P.el('h2', { text: 'Динамика показателя по периодам' }));
            var sel = P.select(M.inds.map(function (i) { return [i.code, i.code + ' ' + i.name]; }), code); sel.addEventListener('change', function () { code = sel.value; render(); });
            host.appendChild(P.el('div', { 'class': 'xb-bar' }, [P.field('Показатель', sel)]));
            var vals = {}; M.periods.forEach(function (p) { vals[p.id] = P.vmap(M, p); });
            var tr = C.trend(code, M.periods, vals);
            host.appendChild(P.el('div', { 'class': 'xb-card', html: P.spark(tr.map(function (t) { return t.v; }), 220, 44) }));
            var trRows = tr.map(function (t, i) {
                var pv = i ? tr[i - 1].v : null, d = t.v !== null && pv !== null && pv !== 0 ? Math.round((t.v - pv) / Math.abs(pv) * 1000) / 10 : null;
                return { name: t.period.name, v: t.v, delta: d === null ? '' : (d > 0 ? '+' : '') + String(d).replace('.', ',') + '%' };
            });
            host.appendChild(P.table([{ t: 'Период', k: 'name' }, { t: 'Значение, ' + (M.indBy[code].unit || ''), num: true, html: function (t) { return t.v === null ? '-' : N(t.v); } }, { t: 'К прошлому периоду', num: true, k: 'delta' }], trRows));
            host.appendChild(P.el('h2', { text: 'Журнал действий' }));
            var sp = P.select([['', 'Все периоды']].concat(M.periods.map(function (p) { return [p.name, p.name]; })), jperiod); sp.addEventListener('change', function () { jperiod = sp.value; render(); });
            var log = M.log.filter(function (l) { return !jperiod || l.period === jperiod; });
            host.appendChild(P.el('div', { 'class': 'xb-bar' }, [P.field('Период', sp), P.el('span', { 'class': 'xb-grow' }), P.btn('Выгрузить журнал (CSV)', function () {
                P.download('zhurnal.csv', C.toCsv(log, [{ t: 'Период', f: function (l) { return l.period; } }, { t: 'Когда', f: function (l) { return P.whenText(l.when); } }, { t: 'Кто', f: function (l) { return l.who; } }, { t: 'Действие', f: function (l) { return l.text; } }]));
            })]));
            host.appendChild(P.el('ol', { 'class': 'xb-timeline' }, log.slice(0, 40).map(function (l) { return P.el('li', {}, [P.el('time', { text: P.whenText(l.when) }), P.el('b', { text: l.who + ' · ' + l.period }), P.el('span', { text: l.text })]); })));
            if (!log.length) host.appendChild(P.el('p', { 'class': 'xb-empty', text: 'Записей нет.' }));
            host.appendChild(P.optNote('Хранение отправлённых пакетов файлами, электронная подпись и календарь сроков по всем формам организации - опции: подключим в день обращения.'));
        });
    }
    render();
})();
