/* Экран «Справочники»: очередь несопоставленных, подтверждённые соответствия, эталоны. */
(function () {
    'use strict';
    var P = window.Dp;
    if (!P || P.ctx.screen !== 'matches') return;
    var C = P.core, tab = 'queue', period = P.NEW_PERIOD, q = '';

    P.model().then(render).catch(P.fail);

    function canConfirm(M) { return P.canWrite('Написание в файле') && (M.rules.approver === 'Аналитик' ? P.ctx.role === 'Аналитик данных' : P.ctx.role === 'Руководитель аналитики'); }

    function render(M) {
        var nodes = [].concat(P.head('Справочники', 'Как написания из файлов сопоставляются с эталонами номенклатуры и контрагентов. Подтверждает: ' + M.rules.approver.toLowerCase() + ' (меняется в правилах рецепта).'));
        var conf = M.matches.filter(function (m) { return m.status === 'Подтверждено'; });
        nodes.push(P.tabs([['queue', 'Очередь на подтверждение'], ['syn', 'Подтверждённые', conf.length], ['ref', 'Эталоны', M.items.length + M.clients.length]], tab, function (t) { tab = t; render(M); }));
        var holder = P.el('div', {}); nodes.push(holder); P.mount(nodes);
        if (tab === 'queue') queue(M, holder); else if (tab === 'syn') syn(M, holder, conf); else refs(M, holder);
    }

    function queue(M, holder) {
        var psel = P.select(M.periods.map(function (p) { return [p.code, p.name]; }), period);
        psel.addEventListener('change', function () { period = psel.value; render(M); });
        holder.appendChild(P.el('div', { 'class': 'dp-bar' }, [P.field('Период', psel)]));
        var body = P.el('div', {}, [P.el('p', { 'class': 'dp-muted', text: 'Считаю...' })]); holder.appendChild(body);
        P.sourcesFor(M, period).then(function (src) {
            var fixes = src.some(function (s) { return s.upload && C.mapHeader(s.header, M.colSyn[s.name] || {}).missing.some(function (c) { return (M.sourceBy[s.name].required || []).indexOf(c) >= 0; }); });
            body.innerHTML = '';
            if (fixes) { body.appendChild(P.el('div', { 'class': 'dp-banner', html: 'В выгрузках периода не распознаны колонки. Сначала привяжите их на экране «Прогон месяца».' })); return; }
            var res = C.runRecipe(P.cfg(M, period, src));
            body.appendChild(P.el('p', { 'class': 'dp-sub', text: 'Ждут решения: ' + res.unmatched.length + ' написаний. Автоматически уже сопоставлено: ' + (res.quality.matched.auto || 0) + ' строк, по подтверждённым соответствиям: ' + (res.quality.matched.synonym || 0) + '.' }));
            body.appendChild(P.unmatchedBox(res, M, function (m) { m.period = period; P.confirmMatch(m).then(function () { P.toast('Подтверждено: ' + m.spelling + ' → ' + m.target); return P.reload(render); }).catch(function (e) { P.toast(e.message, true); }); }, canConfirm(M), null));
            if (res.auto.length) { body.appendChild(P.el('h2', { text: 'Сопоставлено системой (для контроля)' })); body.appendChild(P.table([{ t: 'Справочник', k: 'kind' }, { t: 'В файле', k: 'spelling' }, { t: 'Эталон', k: 'target' }, { t: 'Похожесть', num: true, html: function (r) { return Math.round(r.score * 100) + '%'; } }], res.auto)); }
        }).catch(P.fail);
    }

    function syn(M, holder, conf) {
        var inp = P.input('search', q, { placeholder: 'Поиск по написанию или эталону', 'aria-label': 'Поиск' }), tb = P.el('div', {});
        function draw() { var s = inp.value.toLowerCase(); q = inp.value; tb.innerHTML = ''; tb.appendChild(P.table([{ t: 'Справочник', k: 'kind' }, { t: 'Написание в файле', k: 'spelling' }, { t: 'Эталон', k: 'target' }, { t: 'Похожесть', num: true, html: function (r) { return r.score ? r.score + '%' : ''; } }, { t: 'Подтвердил', html: function (r) { return P.esc(r.who) + '<small class="dp-muted" style="display:block">' + P.esc(r.date) + '</small>'; } },
            { t: '', node: function (r) { return P.canWrite('Написание в файле') ? P.btn('Отозвать', function () { P.batch([{ op: 'del', id: r.id }, P.actionOp('Соответствие отозвано: ' + r.spelling, 'Подтверждение', '')]).then(function () { P.toast('Отозвано'); return P.reload(render); }).catch(function (e) { P.toast(e.message, true); }); }, 'dp-small dp-danger') : null; } }],
            conf.filter(function (m) { return !s || (m.spelling + ' ' + m.target).toLowerCase().indexOf(s) >= 0; }).slice(0, 200))); }
        inp.addEventListener('input', draw); holder.appendChild(P.el('div', { 'class': 'dp-bar' }, [P.field('Найти', inp)])); holder.appendChild(tb); draw();
    }

    function refs(M, holder) {
        holder.appendChild(P.el('h2', { text: 'Номенклатура' }));
        holder.appendChild(P.table([{ t: 'Эталон', k: 'name' }, { t: 'Группа', k: 'group' }], M.items));
        holder.appendChild(P.el('h2', { text: 'Контрагенты' }));
        holder.appendChild(P.table([{ t: 'Эталон', k: 'name' }, { t: 'Регион', k: 'region' }], M.clients));
    }
})();
