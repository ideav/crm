/* Экран «Свод»: готовая таблица на выходе, сравнение с прошлым месяцем, выгрузка в Excel (CSV). */
(function () {
    'use strict';
    var P = window.Dp;
    if (!P || P.ctx.screen !== 'svod') return;
    var C = P.core, runName = '', group = '';

    P.model().then(function (M) { return P.runsOf().then(function (r) { render(M, r); }); }).catch(P.fail);

    function svodRows(name) {
        return P.rows('Строка свода', 'F_' + P.reqId('Строка свода', 'Прогон') + '=' + encodeURIComponent(name)).then(function (r) {
            return r.map(function (x) { return { group: x['Группа номенклатуры'], client: x['Контрагент'], qty: P.num(x['Количество свода']), sum: P.num(x['Сумма свода']), rows: P.num(x['Строк в группе']), src: x['Источники свода'] }; });
        });
    }
    function bucket(rows) { var g = {}; rows.forEach(function (r) { var o = g[r.group] = g[r.group] || { group: r.group, qty: 0, sum: 0 }; o.qty += r.qty; o.sum += r.sum; }); return Object.keys(g).map(function (k) { return g[k]; }).sort(function (a, b) { return b.sum - a.sum; }); }

    function render(M, runs) {
        if (!runs.length) { P.mount(P.head('Свод', 'Сохранённых прогонов пока нет.')); return; }
        var cur = runs.filter(function (r) { return r.name === runName; })[0] || runs[0];
        runName = cur.name;
        var prev = runs.filter(function (r) { return r.period < cur.period; }).sort(function (a, b) { return a.period < b.period ? 1 : -1; })[0];
        var sel = P.select(runs.map(function (r) { return [r.name, P.periodLabel(M, r.period) + ' - ' + P.dt(r.at) + (r.status !== 'Готов' ? ' (' + r.status.toLowerCase() + ')' : '')]; }), runName);
        sel.addEventListener('change', function () { runName = sel.value; group = ''; render(M, runs); });
        P.mount([].concat(P.head('Свод', 'Готовая таблица после рецепта: группа номенклатуры × контрагент из трёх источников. Выгружается в Excel.'),
            P.el('div', { 'class': 'dp-bar' }, [P.field('Прогон', sel), P.el('div', { 'class': 'dp-grow' })]), P.el('div', { id: 'dp-svod' }, [P.el('p', { 'class': 'dp-muted', text: 'Загружаю свод...' })])));
        Promise.all([svodRows(cur.name), prev ? svodRows(prev.name) : Promise.resolve([])]).then(function (a) { body(M, cur, prev, a[0], a[1]); }).catch(P.fail);
    }

    function body(M, cur, prev, rows, prevRows) {
        var box = document.getElementById('dp-svod'); box.innerHTML = '';
        var total = rows.reduce(function (a, r) { return a + r.sum; }, 0), ptotal = prevRows.reduce(function (a, r) { return a + r.sum; }, 0);
        var delta = ptotal ? Math.round((total - ptotal) / ptotal * 1000) / 10 : null;
        box.appendChild(P.el('div', { 'class': 'dp-quality' }, [
            P.qcard('Выручка периода, руб.', C.fmtNum(total), delta === null ? 'прошлого месяца в базе нет' : (delta >= 0 ? '+' : '') + delta + '% к прошлому месяцу', ''),
            P.qcard('Строк свода', rows.length, 'из ' + cur.rin + ' строк выгрузок'),
            P.qcard('Качество', cur.status, 'пустых ' + cur.empty + ', повторов ' + cur.dups + ', не сопоставлено ' + cur.unm, cur.status === 'Готов' ? 'good' : 'warn'),
            P.qcard('Контроль итога', cur.ctl, 'рецепт версии ' + cur.version + ', запустил ' + cur.who, /Расхожд/.test(cur.ctl) ? 'bad' : 'good')]));
        var pb = {}; bucket(prevRows).forEach(function (b) { pb[b.group] = b; });
        box.appendChild(P.el('h2', { text: 'По группам номенклатуры' }));
        box.appendChild(P.table([{ t: 'Группа', node: function (b) { return P.btn(b.group, function () { group = group === b.group ? '' : b.group; body(M, cur, prev, rows, prevRows); }, 'dp-small' + (group === b.group ? ' dp-primary' : '')); } }, { t: 'Количество', num: true, html: function (b) { return C.fmtNum(b.qty); } }, { t: 'Сумма, руб.', num: true, html: function (b) { return C.fmtNum(b.sum); } }, { t: 'Прошлый месяц, руб.', num: true, html: function (b) { return pb[b.group] ? C.fmtNum(pb[b.group].sum) : '-'; } },
            { t: 'Изменение', num: true, html: function (b) { var p = pb[b.group]; if (!p || !p.sum) return '-'; var d = Math.round((b.sum - p.sum) / p.sum * 100); return P.badge((d >= 0 ? '+' : '') + d + '%', Math.abs(d) >= 25 ? 'warn' : 'info'); } }], bucket(rows)));
        var shown = rows.filter(function (r) { return !group || r.group === group; }).sort(function (a, b) { return b.sum - a.sum; });
        box.appendChild(P.el('h2', { text: 'Строки свода' + (group ? ': ' + group : '') }));
        var exp = P.btn('Выгрузить в Excel (CSV)', function () {
            P.download('svod-' + cur.period + '.csv', C.toCsv(shown.map(function (r) { return { 'Группа номенклатуры': r.group, 'Контрагент': r.client, 'Количество': r.qty, 'Сумма': r.sum, 'Строк': r.rows, 'Источники': r.src }; }), ['Группа номенклатуры', 'Контрагент', 'Количество', 'Сумма', 'Строк', 'Источники']));
            P.batch([P.actionOp('Выгрузка свода в CSV: ' + cur.period + ' (' + shown.length + ' строк)', 'Выгрузка', cur.period)]).catch(function () {});
        }, 'dp-primary');
        box.appendChild(P.el('div', { 'class': 'dp-bar' }, [exp, P.el('span', { 'class': 'dp-muted', text: 'Выгрузка в BI и по API - опция, подключаем в день обращения.' })]));
        box.appendChild(P.table([{ t: 'Группа', k: 'group' }, { t: 'Контрагент', html: function (r) { return /^\(/.test(r.client) ? '<span class="dp-red">' + P.esc(r.client) + '</span>' : P.esc(r.client); } }, { t: 'Количество', num: true, html: function (r) { return C.fmtNum(r.qty); } }, { t: 'Сумма, руб.', num: true, html: function (r) { return C.fmtNum(r.sum); } }, { t: 'Строк', num: true, k: 'rows' }, { t: 'Источники', k: 'src' }], shown.slice(0, 150)));
    }
})();
