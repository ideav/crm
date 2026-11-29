/* Экран «Прогон месяца»: файлы периода, проверка колонок, предпросмотр «до/после» по шагам рецепта, отчёт о качестве, сохранение свода. */
(function () {
    'use strict';
    var P = window.Dp;
    if (!P || P.ctx.screen !== 'prep') return;
    var C = P.core;
    var period = P.NEW_PERIOD, busy = false;

    P.model().then(render).catch(P.fail);

    function render(M) {
        if (!M.periods.some(function (p) { return p.code === period; })) period = M.periods[0] ? M.periods[0].code : '';
        var canRun = P.canWrite('Прогон'), recipe = M.recipes[0];
        var psel = P.select(M.periods.map(function (p) { return [p.code, p.name + ' - ' + p.status.toLowerCase()]; }), period);
        psel.addEventListener('change', function () { period = psel.value; render(M); });
        P.mount([].concat(P.head('Прогон месяца', 'Загруженные файлы месяца проходят сохранённый рецепт: слева то, что пришло, справа то, что получилось. Ничего не пишется, пока вы не нажмёте «Сохранить свод».'),
            P.el('div', { 'class': 'dp-bar' }, [P.field('Период', psel), P.field('Рецепт', P.el('div', { 'class': 'dp-big', text: recipe ? recipe.name + ' (версия ' + recipe.version + ')' : 'рецепта нет' })), P.el('div', { 'class': 'dp-grow' })]),
            P.el('div', { id: 'dp-body' }, [P.el('p', { 'class': 'dp-muted', text: 'Читаю файлы периода...' })])));
        P.sourcesFor(M, period).then(function (sources) { body(M, sources, canRun); }).catch(P.fail);
    }

    function fileCards(M, sources) {
        return P.el('div', { 'class': 'dp-files' }, sources.map(function (s) {
            var u = s.upload, src = M.sourceBy[s.name];
            if (!u) return P.el('div', { 'class': 'dp-file' }, [P.el('h4', { html: P.esc(s.name) + P.badge('файла нет', 'bad') }), P.el('small', { text: 'Загрузите выгрузку на экране «Источники и загрузка» или попросите ' + (src && src.channel ? 'владельца канала «' + src.channel + '»' : 'владельца источника') + '.' })]);
            return P.el('div', { 'class': 'dp-file' }, [P.el('h4', { html: P.esc(s.name) + P.statusBadge(u.status) }),
                P.el('small', { text: u.file + ' - ' + u.rows + ' строк' }), P.el('small', { text: 'загрузил ' + u.who + ', ' + P.dt(u.at) }),
                P.el('small', { text: src && src.footer !== 'нет' ? 'итог выгрузки: ' + (u.control === null ? 'не найден' : C.fmtNum(u.control)) : 'итоговой строки у источника нет' })]);
        }));
    }
    /* Колонки, которых не хватает: предлагаем привязать нераспознанные заголовки. */
    function columnFix(M, sources) {
        var fixes = [];
        sources.forEach(function (s) {
            if (!s.upload) return;
            var mh = C.mapHeader(s.header, M.colSyn[s.name] || {}), req = (M.sourceBy[s.name].required || C.CANON);
            var miss = mh.missing.filter(function (c) { return req.indexOf(c) >= 0; });
            if (miss.length) fixes.push({ source: s.name, miss: miss, unmapped: mh.unmapped });
        });
        return fixes;
    }
    function bindColumn(M, fx, header, canon, done) {
        P.addColumnSynonym(fx.source, header, canon, period).then(function () { P.toast('Запомнил: «' + header + '» - это «' + canon + '» в источнике ' + fx.source); return P.reload(render); }).catch(function (e) { P.toast(e.message, true); });
    }

    function body(M, sources, canRun) {
        var box = document.getElementById('dp-body'); box.innerHTML = '';
        box.appendChild(fileCards(M, sources));
        var have = sources.filter(function (s) { return s.upload; });
        if (!have.length) { box.appendChild(P.el('div', { 'class': 'dp-note', text: 'За этот период ещё нет ни одного файла.' })); return; }
        var fixes = columnFix(M, sources);
        if (fixes.length) {
            fixes.forEach(function (fx) {
                var b = P.el('div', { 'class': 'dp-banner' }, [P.el('div', { html: '<b>Формат выгрузки изменился: ' + P.esc(fx.source) + '.</b> Рецепту не хватает колонки: ' + fx.miss.map(function (m) { return '«' + P.esc(m) + '»'; }).join(', ') + '. В файле есть незнакомые заголовки: ' + fx.unmapped.map(function (m) { return '«' + P.esc(m) + '»'; }).join(', ') + '.' })]);
                var acts = P.el('div', { 'class': 'dp-acts', style: 'margin-top:8px' });
                fx.miss.forEach(function (m) {
                    var sel = P.select(fx.unmapped.map(function (h) { return [h, h]; }), fx.unmapped.length === 1 ? fx.unmapped[0] : (fx.unmapped.filter(function (h) { return C.key(h).indexOf(C.key(m).slice(0, 5)) === 0; })[0] || fx.unmapped[0]));
                    acts.appendChild(P.el('span', {}, ['«' + m + '» это ']));
                    acts.appendChild(sel);
                    acts.appendChild(canRun ? P.btn('Привязать и продолжить', function () { if (sel.value) bindColumn(M, fx, sel.value, m); }, 'dp-primary dp-small') : P.el('span', { 'class': 'dp-muted', text: 'привязывает аналитик' }));
                });
                b.appendChild(acts); box.appendChild(b);
            });
            box.appendChild(P.el('p', { 'class': 'dp-muted', text: 'Пока колонки не сопоставлены, предпросмотр не строится: цифры были бы неполными. Привязка запоминается в рецепте для следующих месяцев.' }));
            return;
        }
        var res = C.runRecipe(P.cfg(M, period, sources));
        box.appendChild(P.el('h2', { text: 'Отчёт о качестве' }));
        box.appendChild(P.qualityCards(res.quality, res.rowsIn, res.rowsOut));
        if (res.quality.control.length && !res.quality.control[0].rawOk) box.appendChild(P.el('div', { 'class': 'dp-note', html: '<b>Почему итог не сходился.</b> В выгрузке 1С строки идут второй раз (' + res.quality.dups + ' повторов, ' + C.fmtNum(res.quality.control[0].diff) + ' руб. лишних). Рецепт убирает повторы, и сумма строк совпадает с итогом выгрузки.' }));
        if (res.auto.length) {
            var det = P.el('details', { 'class': 'dp-card' }, [P.el('summary', { text: 'Сопоставлено автоматически: ' + res.auto.length + ' написаний (похожесть выше порога ' + Math.round(M.rules.threshold * 100) + '%)' })]);
            det.appendChild(P.table([{ t: 'Справочник', k: 'kind' }, { t: 'В файле', k: 'spelling' }, { t: 'Эталон', k: 'target' }, { t: 'Похожесть', num: true, html: function (r) { return Math.round(r.score * 100) + '%'; } }, { t: 'Строк', num: true, k: 'rows' }], res.auto));
            if (canRun && M.rules.approver === 'Аналитик' || P.canWrite('Написание в файле') && M.rules.approver === 'Руководитель') det.appendChild(P.el('div', { 'class': 'dp-acts', style: 'margin-top:8px' }, [P.btn('Подтвердить все автосопоставления', function () { confirmMany(M, res.auto); }, 'dp-small')]));
            box.appendChild(det);
        }
        box.appendChild(P.el('h2', { text: 'Ждут вашего решения: ' + res.unmatched.length }));
        var canConfirm = P.canWrite('Написание в файле') && (M.rules.approver === 'Аналитик' ? P.ctx.role === 'Аналитик данных' : P.ctx.role === 'Руководитель аналитики');
        box.appendChild(P.unmatchedBox(res, M, function (m) { m.period = period; P.confirmMatch(m).then(function () { P.toast('Сопоставление подтверждено: ' + m.spelling + ' → ' + m.target); return P.reload(render); }).catch(function (e) { P.toast(e.message, true); }); }, canConfirm, canRun ? function (u) { newRef(M, u); } : null));
        box.appendChild(P.el('h2', { text: 'Шаги рецепта: до и после' }));
        box.appendChild(P.el('p', { 'class': 'dp-sub', text: 'Откройте шаг, чтобы увидеть примеры строк до и после. Те же числа попадут в журнал прогона.' }));
        box.appendChild(P.stepList(res.log));
        box.appendChild(P.el('h2', { text: 'Свод: первые строки' }));
        box.appendChild(P.table([{ t: 'Группа', k: 'Группа номенклатуры' }, { t: 'Контрагент', k: 'Контрагент' }, { t: 'Количество', num: true, html: function (r) { return C.fmtNum(r['Количество']); } }, { t: 'Сумма, руб.', num: true, html: function (r) { return C.fmtNum(r['Сумма']); } }, { t: 'Источники', k: 'Источники' }], res.final.rows.slice(0, 10)));
        var save = P.btn('Сохранить свод за ' + P.periodLabel(M, period).toLowerCase(), function () { saveRun(M, res, save); }, 'dp-primary');
        var bar = P.el('div', { 'class': 'dp-bar' }, [canRun ? save : P.el('span', { 'class': 'dp-muted', text: 'Сохраняет свод аналитик.' }), P.el('span', { 'class': 'dp-muted', text: res.final.rows.length + ' строк свода; в журнал уйдут ' + res.log.length + ' шагов' })]);
        box.appendChild(bar);
    }

    function newRef(M, u) {
        var groups = M.items.map(function (i) { return i.group; }).filter(function (g, i, a) { return a.indexOf(g) === i; });
        var gs = u.kind === 'Номенклатура' ? P.select(groups.map(function (g) { return [g, g]; }), groups[0]) : P.input('text', '', { placeholder: 'Регион' });
        P.modal('Завести эталон: ' + u.spelling, P.el('div', {}, [P.el('p', { 'class': 'dp-muted', text: 'В справочник попадёт новая запись с этим названием, и следующий прогон сопоставит такие строки сам.' }), P.field(u.kind === 'Номенклатура' ? 'Группа' : 'Регион', gs)]), [{ text: 'Отмена' }, { text: 'Завести', cls: 'dp-primary', fn: function () { P.newReference(u.kind, u.spelling, gs.value, period).then(function () { P.toast('Эталон заведён'); return P.reload(render); }).catch(function (e) { P.toast(e.message, true); }); } }]);
    }
    function confirmMany(M, list) {
        var ops = [];
        list.forEach(function (a) { ops.push({ op: 'new', id: 'Написание в файле', up: 1, fields: { 'Написание в файле': a.spelling, 'Справочник соответствия': a.kind, 'Эталон': a.target, 'Статус сопоставления': 'Подтверждено', 'Схожесть': Math.round(a.score * 100), 'Кто подтвердил': P.who(), 'Дата подтверждения': P.DEMO_TODAY } }); });
        ops.push(P.actionOp('Подтверждены автосопоставления: ' + list.length, 'Подтверждение', period));
        P.batchAll(ops).then(function () { P.toast('Подтверждено: ' + list.length); return P.reload(render); }).catch(function (e) { P.toast(e.message, true); });
    }
    function saveRun(M, res, btn) {
        if (busy) return; busy = true; btn.disabled = true; btn.textContent = 'Сохраняю...';
        P.runsOf().then(function (runs) {
            var n = runs.filter(function (r) { return r.period === period; }).length + 1;
            return P.saveRun(M, period, res, M.recipes[0].name, n);
        }).then(function (name) {
            busy = false; P.toast('Свод сохранён: ' + name);
            btn.textContent = 'Сохранено'; document.getElementById('dp-body').appendChild(P.el('div', { 'class': 'dp-note', html: 'Прогон записан в журнал. Смотрите <a href="/' + P.ctx.db + '/svod">свод</a> и <a href="/' + P.ctx.db + '/history">журнал и качество</a>.' }));
        }).catch(function (e) { busy = false; btn.disabled = false; btn.textContent = 'Сохранить свод'; P.toast(e.message, true); });
    }
})();
