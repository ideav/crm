/* Экран «Журнал и качество»: история прогонов, качество по месяцам, «как получена цифра» по шагам, журнал действий. */
(function () {
    'use strict';
    var P = window.Dp;
    if (!P || P.ctx.screen !== 'journal') return;
    var C = P.core, tab = 'runs', kind = '';

    P.model().then(function (M) { return Promise.all([P.runsOf(), P.rows('Действие')]).then(function (a) { a.unshift(M); return a; }); }).then(function (a) { render(a[0], a[1], a[2].map(function (x) { return { at: x['Когда'], who: x['Автор действия'], kind: x['Вид действия'], text: x['Действие'], period: x['Период действия'], login: x['Логин автора'] }; }).sort(function (x, y) { return P.dtSort(y.at) - P.dtSort(x.at); })); }).catch(P.fail);

    function render(M, runs, acts) {
        var nodes = [].concat(P.head('Журнал и качество', 'Кто, когда и по какой версии рецепта получил цифру; как менялось качество данных от месяца к месяцу; что делали в системе.'));
        nodes.push(P.tabs([['runs', 'Прогоны и качество', runs.length], ['acts', 'Журнал действий', acts.length]], tab, function (t) { tab = t; render(M, runs, acts); }));
        var holder = P.el('div', {}); nodes.push(holder); P.mount(nodes);
        if (tab === 'runs') runsTab(M, holder, runs); else actsTab(holder, acts);
    }

    function runsTab(M, holder, runs) {
        if (!runs.length) { holder.appendChild(P.el('p', { 'class': 'dp-muted', text: 'Прогонов пока нет.' })); return; }
        var chron = runs.slice().sort(function (a, b) { return a.period < b.period ? -1 : 1; });
        var mx = Math.max.apply(null, chron.map(function (r) { return r.empty + r.dups + r.unm; }).concat([1]));
        holder.appendChild(P.el('h2', { text: 'Качество по месяцам' }));
        holder.appendChild(P.el('div', { 'class': 'dp-quality' }, chron.map(function (r) {
            var bad = r.empty + r.dups + r.unm;
            return P.el('div', { 'class': 'dp-q' + (bad ? ' dp-q-warn' : ' dp-q-good') }, [P.el('h4', { text: P.periodLabel(M, r.period) }), P.el('div', { 'class': 'dp-q-v', text: bad ? String(bad) : 'чисто' }), P.el('p', { text: 'пустых ' + r.empty + ', повторов ' + r.dups + ', не сопоставлено ' + r.unm + '; ' + r.ctl.toLowerCase() })]);
        })));
        holder.appendChild(P.el('h2', { text: 'Прогоны' }));
        holder.appendChild(P.table([{ t: 'Период', html: function (r) { return P.esc(P.periodLabel(M, r.period)); } }, { t: 'Прогон', k: 'name' }, { t: 'Версия', num: true, k: 'version' }, { t: 'Запустил', html: function (r) { return P.esc(r.who) + '<small class="dp-muted" style="display:block">' + P.dt(r.at) + '</small>'; } }, { t: 'Вход → выход', num: true, html: function (r) { return r.rin + ' → ' + r.rout; } },
            { t: 'Пустых', num: true, k: 'empty' }, { t: 'Повторов', num: true, k: 'dups' }, { t: 'Не сопоставлено', num: true, k: 'unm' }, { t: 'Контроль итога', k: 'ctl' }, { t: 'Результат', html: function (r) { return P.statusBadge(r.status); } }], runs, { onrow: function (r) { steps(M, r); } }));
        holder.appendChild(P.el('p', { 'class': 'dp-muted', text: 'Нажмите на прогон: откроется цепочка шагов, по которой получена цифра.' }));
    }

    function steps(M, r) {
        var body = P.el('div', {}, [P.el('p', { 'class': 'dp-muted', text: 'Читаю журнал...' })]);
        P.modal('Как получен свод: ' + P.periodLabel(M, r.period), body, [{ text: 'Закрыть' }], true);
        P.rows('Шаг прогона', 'F_' + P.reqId('Шаг прогона', 'Прогон') + '=' + encodeURIComponent(r.name)).then(function (rows) {
            rows = rows.map(function (x) { return { n: P.num(x['Порядок в прогоне']), type: x['Тип шага'], name: x['Шаг прогона'], before: P.num(x['Строк до']), after: P.num(x['Строк после']), note: x['Что сделано'] }; }).sort(function (a, b) { return a.n - b.n; });
            body.innerHTML = '';
            body.appendChild(P.el('p', { text: 'Рецепт «' + r.recipe + '», версия ' + r.version + ', запустил ' + r.who + ', ' + P.dt(r.at) + '.' }));
            body.appendChild(P.table([{ t: '№', num: true, k: 'n' }, { t: 'Шаг', html: function (x) { return '<b>' + P.esc(x.type) + '</b><small class="dp-muted" style="display:block">' + P.esc(x.name) + '</small>'; } }, { t: 'Строк до → после', num: true, html: function (x) { return x.before + ' → ' + x.after; } }, { t: 'Что сделано', k: 'note' }], rows));
        }).catch(function (e) { body.innerHTML = ''; body.appendChild(P.el('div', { 'class': 'dp-error', text: e.message })); });
    }

    function actsTab(holder, acts) {
        var kinds = acts.map(function (a) { return a.kind; }).filter(function (k, i, a) { return k && a.indexOf(k) === i; });
        var sel = P.select([['', 'все виды']].concat(kinds.map(function (k) { return [k, k]; })), kind), tb = P.el('div', {});
        function draw() { kind = sel.value; tb.innerHTML = ''; tb.appendChild(P.table([{ t: 'Когда', html: function (a) { return P.dt(a.at); } }, { t: 'Кто', html: function (a) { return P.esc(a.who) + '<small class="dp-muted" style="display:block">' + P.esc(a.login) + '</small>'; } }, { t: 'Вид', html: function (a) { return P.badge(a.kind, 'info'); } }, { t: 'Что', k: 'text' }, { t: 'Период', k: 'period' }], acts.filter(function (a) { return !kind || a.kind === kind; }).slice(0, 200))); }
        sel.addEventListener('change', draw); holder.appendChild(P.el('div', { 'class': 'dp-bar' }, [P.field('Вид действия', sel)])); holder.appendChild(tb); draw();
    }
})();
