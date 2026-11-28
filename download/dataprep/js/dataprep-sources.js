/* Экран «Источники и загрузка»: описание источников, загрузка файла с распознаванием структуры, ответ «принято / ошибки в строках», список выгрузок. */
(function () {
    'use strict';
    var P = window.Dp;
    if (!P || P.ctx.screen !== 'sources') return;
    var C = P.core, cur = null;
    var DEMO = [['wh_2026-11_errors.tsv', 'Склад: Отгрузки', '2026-11', 'Склад, ноябрь: две строки с ошибками'], ['wh_2026-11.tsv', 'Склад: Отгрузки', '2026-11', 'Склад, ноябрь: чистый файл'], ['crm_2026-10.csv', 'CRM: Заказы', '2026-10', 'CRM, октябрь']];

    P.model().then(render).catch(P.fail);

    function decode(buf) {
        try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { return new TextDecoder('windows-1251').decode(buf); }
    }

    function render(M) {
        var canUp = P.canWrite('Выгрузка'), nodes = [].concat(P.head('Источники и загрузка', 'Выгрузки из систем кладут сюда. Файл сразу проверяется: видно структуру, незнакомые колонки и строки, которые не разобрались. Ответ - «принято» или «ошибки в строках 5, 12».'));
        nodes.push(P.el('h2', { text: 'Источники' }));
        nodes.push(P.table([{ t: 'Источник', node: function (r) { return P.el('div', {}, [P.el('b', { text: r.name }), P.el('small', { 'class': 'dp-muted', style: 'display:block', text: r.descr })]); } }, { t: 'Система', k: 'system' }, { t: 'Файл', html: function (r) { return P.esc(r.kind) + ', разделитель «' + P.esc(r.delim) + '»'; } }, { t: 'Итоговая строка', k: 'footer' }, { t: 'Обязательные колонки', html: function (r) { return P.esc(r.required.join(', ')); } }], M.sources));
        if (canUp) {
            nodes.push(P.el('h2', { text: 'Загрузить файл' }));
            var ssel = P.select(M.sources.map(function (s) { return [s.name, s.name]; }), M.sources[0] && M.sources[0].name), psel = P.select(M.periods.map(function (p) { return [p.code, p.name]; }), P.NEW_PERIOD);
            var fin = P.el('input', { type: 'file', accept: '.csv,.tsv,.txt', 'aria-label': 'Файл выгрузки' });
            fin.addEventListener('change', function () { if (fin.files[0]) readFile(M, fin.files[0], ssel.value, psel.value); });
            var drop = P.el('div', { 'class': 'dp-drop' }, ['Перетащите файл сюда или выберите: ', fin]);
            drop.addEventListener('dragover', function (e) { e.preventDefault(); drop.classList.add('dp-over'); });
            drop.addEventListener('dragleave', function () { drop.classList.remove('dp-over'); });
            drop.addEventListener('drop', function (e) { e.preventDefault(); drop.classList.remove('dp-over'); if (e.dataTransfer.files[0]) readFile(M, e.dataTransfer.files[0], ssel.value, psel.value); });
            nodes.push(P.el('div', { 'class': 'dp-bar' }, [P.field('Источник', ssel), P.field('За период', psel)]));
            nodes.push(drop);
            nodes.push(P.el('div', { 'class': 'dp-acts', style: 'margin-top:8px' }, [P.el('span', { 'class': 'dp-muted', text: 'Нет файла под рукой? Демо-файлы:' })].concat(DEMO.map(function (d) { return P.btn(d[3], function () { ssel.value = d[1]; psel.value = d[2]; fetch('/download/' + P.ctx.db + '/demo/' + d[0], { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('Демо-файл ещё не выложен'); return r.arrayBuffer(); }).then(function (b) { analyse(M, decode(b), d[0], d[1], d[2]); }).catch(function (e) { P.toast(e.message, true); }); }, 'dp-small'); }))));
            nodes.push(P.el('div', { id: 'dp-result' }));
        }
        nodes.push(P.el('h2', { text: 'Загруженные выгрузки' }));
        var ups = M.uploads.slice().sort(function (a, b) { return P.dtSort(b.at) - P.dtSort(a.at); });
        nodes.push(P.table([{ t: 'Файл', k: 'file' }, { t: 'Источник', k: 'source' }, { t: 'Период', k: 'period' }, { t: 'Строк', num: true, k: 'rows' }, { t: 'Ответ', node: function (u) { return P.el('div', {}, [P.el('span', { html: P.statusBadge(u.status) }), u.errors ? P.el('small', { 'class': 'dp-muted', style: 'display:block', text: u.errors }) : null]); } }, { t: 'Загрузил', html: function (u) { return P.esc(u.who) + '<small class="dp-muted" style="display:block">' + P.dt(u.at) + '</small>'; } },
            { t: '', node: function (u) { return P.canWrite('Прогон') ? P.btn('Убрать', function () { P.modal('Убрать выгрузку?', P.el('p', { text: u.file + ': вместе со строками. Сохранённые прогоны не изменятся.' }), [{ text: 'Отмена' }, { text: 'Убрать', cls: 'dp-danger', fn: function () { P.delUpload(u).then(function () { P.toast('Выгрузка убрана'); return P.reload(render); }).catch(function (e) { P.toast(e.message, true); }); } }]); }, 'dp-small dp-danger') : null; } }], ups, { empty: canUp ? 'Вы ещё ничего не загружали' : 'Нет выгрузок' }));
        P.mount(nodes);
    }

    function readFile(M, file, source, period) { file.arrayBuffer().then(function (b) { analyse(M, decode(b), file.name, source, period); }); }

    function analyse(M, text, fname, source, period) {
        var src = M.sourceBy[source], delim = src.delim === 'табуляция' ? '\t' : src.delim;
        var p = C.parseCsv(text, delim.length === 1 ? delim : undefined), sp = C.splitFooter(p.header, p.rows, src.footer);
        var it = C.intake(p.header, sp.rows, M.colSyn[source] || {}, src.required);
        cur = { src: src, period: period, fname: fname, header: p.header, rows: sp.rows, control: sp.control, intake: it };
        var box = document.getElementById('dp-result'); box.innerHTML = '';
        var kind = it.ok ? 'good' : 'bad';
        var card = P.el('div', { 'class': 'dp-card' }, [
            P.el('h3', { html: P.esc(fname) + ' ' + P.badge(it.text, kind) }),
            P.el('p', { 'class': 'dp-muted', text: 'Разделитель «' + (p.delimiter === '\t' ? 'табуляция' : p.delimiter) + '», колонок ' + p.header.length + ', строк данных ' + sp.rows.length + (sp.control !== null ? ', итоговая строка: ' + C.fmtNum(sp.control) : '') + '.' }),
            P.el('div', { 'class': 'dp-cols' }, p.header.map(function (h) { var c = it.map[h]; return P.el('span', { 'class': 'dp-col ' + (c ? 'dp-col-ok' : (it.missing.length ? 'dp-col-bad' : 'dp-col-skip')), text: c ? h + ' → ' + c : h + ' (не распознана)' }); }))]);
        if (it.missing.length) card.appendChild(P.el('div', { 'class': 'dp-banner', html: '<b>Не хватает колонок:</b> ' + it.missing.map(P.esc).join(', ') + '. Файл можно принять: аналитик привяжет незнакомые заголовки в рецепте, и они запомнятся.' }));
        if (it.errors.length) card.appendChild(P.table([{ t: 'Строка', num: true, k: 'row' }, { t: 'Что не так', k: 'text' }], it.errors.slice(0, 20)));
        card.appendChild(P.el('h3', { text: 'Первые строки' }));
        card.appendChild(P.mini(C.rowObjects(p.header, sp.rows.slice(0, 5)).map(function (o) { delete o._n; return o; }), p.header));
        card.appendChild(P.el('div', { 'class': 'dp-bar', style: 'margin-top:10px' }, [P.btn(it.ok ? 'Принять файл' : 'Загрузить с пометкой «Есть ошибки»', save, 'dp-primary'), P.el('span', { 'class': 'dp-muted', text: 'за ' + P.periodLabel(M, period).toLowerCase() })]));
        box.appendChild(card);
        box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    function save(ev) {
        var b = ev.target; b.disabled = true; b.textContent = 'Сохраняю...';
        var M = P.cur, taken = M.uploads.filter(function (u) { return u.file === cur.fname || u.file.indexOf(cur.fname + ' (') === 0; }).length;
        var name = taken ? cur.fname + ' (' + (taken + 1) + ')' : cur.fname;
        P.saveUpload(cur.src, cur.period, name, cur.header, cur.rows, cur.control, cur.intake).then(function () { P.toast('Файл загружен: ' + (cur.intake.ok ? 'принято' : cur.intake.text)); return P.reload(render); }).catch(function (e) { b.disabled = false; b.textContent = 'Повторить'; P.toast(e.message, true); });
    }
})();
