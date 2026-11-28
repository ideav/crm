/* QMS: экран «Отчёт». Повторяющиеся причины, поставщики с отклонениями, показатели качества. */
(function () {
    'use strict';
    var Q = window.Qms, C = Q.core;
    var st = { win: 180 };
    function quarters(M) { var q = {}; M.ncrs.forEach(function (n) { q[C.quarter(n.found)] = 1; }); return Object.keys(q).sort(); }
    function render(host, M) {
        host.innerHTML = '';
        var qs = quarters(M), cs = C.causes(M.ncrs, M.capas, M.today, st.win, M.rules.threshold), sp = C.suppliers(M.raws, M.protocols, M.ncrs, M.today, st.win), k = C.kpi(M.ncrs, M.claims, M.capas, M.today);
        var rep = cs.filter(function (c) { return c.repeat; });
        host.appendChild(Q.el('h1', { text: 'Повторяющиеся причины и поставщики' }));
        host.appendChild(Q.el('p', { 'class': 'q-sub', text: 'Причина считается повторяющейся, когда за выбранный период набралось ' + M.rules.threshold + ' и больше несоответствий. Пороги и период настраиваются. Дата демо ' + C.fmtD(M.today) + '.' }));
        var win = Q.pickList([['90', 'За 90 дней'], ['180', 'За 180 дней'], ['365', 'За год']], String(st.win), false); win.onchange = function () { st.win = +win.value; render(host, M); };
        host.appendChild(Q.el('div', { 'class': 'q-bar' }, [Q.field('Период', win), Q.el('div', { 'class': 'q-grow' }), Q.btn('Выгрузить причины CSV', function () { Q.download('prichiny.csv', C.csv(cs, [{ t: 'Причина', k: 'cause' }, { t: 'За период', k: 'inWin' }, { t: 'Всего', k: 'total' }, { t: 'Повтор', v: function (c) { return c.repeat ? 'да' : 'нет'; } }, { t: 'Главный поставщик', k: 'topSup' }])); }),
            Q.btn('Выгрузить поставщиков CSV', function () { Q.download('postavshchiki.csv', C.csv(sp, [{ t: 'Поставщик', k: 'sup' }, { t: 'Партий', k: 'batches' }, { t: 'Отклонений входного контроля', k: 'rejected' }, { t: '% отклонений', k: 'pct' }, { t: 'Несоответствий', k: 'ncr' }, { t: 'Главная причина', k: 'top' }])); })]));
        host.appendChild(Q.el('div', { 'class': 'q-kpis' }, [
            Q.kpi('Повторяющиеся причины', String(rep.length), rep.length ? rep.slice(0, 2).map(function (c) { return c.cause; }).join('; ') : 'нет', rep.length ? 'bad' : 'good'), Q.kpi('Открытых несоответствий', String(k.open), 'просрочено ' + k.late + ', без владельца ' + k.noOwner, k.late ? 'warn' : ''),
            Q.kpi('Действий в срок', k.capaOnTime + '%', 'доля выполненных не позже срока', k.capaOnTime < 80 ? 'warn' : 'good'), Q.kpi('Расследование рекламации', k.avgHours + ' ч', 'среднее по закрытым; в этой системе цепочка строится за минуты')]));
        host.appendChild(Q.el('h2', { text: 'Причины несоответствий' }));
        host.appendChild(Q.table([
            { t: 'Причина', html: function (c) { return '<b>' + Q.esc(c.cause) + '</b>' + (c.repeat ? ' ' + Q.badge('повтор', 'bad') : '') + (c.after && c.repeat ? '<br><small class="q-red">после «эффективно» ' + C.fmtDM(c.effectiveAt) + ': ' + C.plural(c.after, 'раз', 'раза', 'раз') + '</small>' : ''); } },
            { t: 'За период', num: true, html: function (c) { return '<b>' + c.inWin + '</b>'; } },
            { t: 'По кварталам', html: function (c) { var mx = Math.max.apply(null, qs.map(function (x) { return c.q[x] || 0; }).concat([1])); return '<span class="q-q" title="' + qs.map(function (x) { return x + ': ' + (c.q[x] || 0); }).join(', ') + '">' + qs.map(function (x) { var v = c.q[x] || 0; return '<i class="' + (v >= M.rules.threshold ? 'q-q-hi' : '') + '" style="height:' + Math.max(3, Math.round(34 * v / mx)) + 'px" title="' + x + ': ' + v + '"></i>'; }).join('') + '</span><br><small class="q-muted">' + qs.join(' · ') + '</small>'; } },
            { t: 'Главный поставщик', html: function (c) { return c.topSup ? Q.esc(c.topSup) + ' <small class="q-muted">' + c.sups[c.topSup] + ' из ' + c.total + '</small>' : '<span class="q-muted">-</span>'; } }
        ], cs.filter(function (c) { return c.inWin > 0; }), { onrow: function (c) {
            Q.modal(c.cause, Q.table([{ t: 'Номер', html: function (n) { return '<a href="' + Q.url('registry') + '#open=' + encodeURIComponent(n.no) + '"><b>' + Q.esc(n.no) + '</b></a>'; } }, { t: 'Выявлено', html: function (n) { return C.fmtD(n.found); } }, { t: 'Поставщик / участок', html: function (n) { return Q.esc(n.sup || n.line || '-'); } }, { t: 'Статус', html: function (n) { return Q.statusBadge(n.status); } }],
                c.items.slice().sort(function (a, b) { return b.found - a.found; }), {}), [{ text: 'Закрыть' }], true);
        }, rowCls: function (c) { return c.repeat ? 'q-r-red' : ''; }, empty: 'Нет несоответствий за период' }));
        host.appendChild(Q.el('h2', { text: 'Поставщики' }));
        var mxN = Math.max.apply(null, sp.map(function (s) { return s.ncr; }).concat([1]));
        host.appendChild(Q.table([
            { t: 'Поставщик', html: function (s) { return '<b>' + Q.esc(s.sup) + '</b>'; } }, { t: 'Партий', num: true, html: function (s) { return String(s.batches); } },
            { t: 'Отклонений при приёмке', num: true, html: function (s) { return s.rejected + ' <small class="q-muted">(' + s.pct + '%)</small>'; } },
            { t: 'Несоответствий', html: function (s) { return '<div class="q-bars"><i style="width:' + Math.round(100 * s.ncr / mxN) + '%"></i></div><small class="q-muted">' + s.ncr + '</small>'; } },
            { t: 'Главная причина', html: function (s) { return Q.esc(s.top || '-'); } }
        ], sp, { rowCls: function (s) { return s.pct >= 15 ? 'q-r-red' : ''; }, empty: 'Нет данных' }));
        host.appendChild(Q.el('p', { 'class': 'q-note', text: 'Рейтинг поставщиков и претензии в их адрес по расчётам - опция: подключаем в день обращения.' }));
    }
    Q.mount(render);
})();
