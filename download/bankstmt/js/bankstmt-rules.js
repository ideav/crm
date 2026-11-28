/* Разнесение банковских выписок: экран «Правила» - правила как данные: условие (ИНН, слова в назначении, направление), результат (контрагент, договор, статья ДДС), приоритет, пробный прогон. */
(function () {
    'use strict';
    var P = window.Bk, C = P.core, K = P.calc;
    var st = { q: '' };

    function fields(r) {
        return { 'Правило разнесения': r.name, 'Приоритет': r.prio, 'ИНН в правиле': r.inn, 'Слова в назначении': r.words.join('|'), 'Направление правила': r.dir, 'Тип правила': r.kind, 'Контрагент': r.cp, 'Договор': r.contract, 'Договор из назначения': r.fromText ? 1 : -1,
            'Статья ДДС': r.dds, 'Уверенность правила': r.conf, 'Включено': r.on ? 1 : -1, 'Источник правила': r.source || 'Вручную' };
    }
    function condHtml(r) {
        var b = []; if (r.inn) b.push('ИНН <b>' + P.esc(r.inn) + '</b>'); if (r.words.length) b.push('в назначении: <b>' + P.esc(r.words.join(' / ')) + '</b>'); if (r.dir && r.dir !== 'любое') b.push(P.esc(r.dir.toLowerCase()));
        return b.join('<br>');
    }
    function resHtml(r) {
        if (r.kind === 'Внутренний') return '<span class="bk-muted">исключить из разнесения</span>';
        var b = []; if (r.kind === 'Физлица') b.push('без контрагента'); else if (r.cp) b.push('<b>' + P.esc(r.cp) + '</b>');
        if (r.fromText) b.push('договор из номера в назначении'); else if (r.contract) b.push('договор ' + P.esc(r.contract)); b.push(P.esc(r.dds));
        return b.join('<br>');
    }
    function editDialog(M, host, r0) {
        var isNew = !r0, r = r0 || { name: '', prio: 50, inn: '', words: [], dir: 'Списание', kind: 'Обычное', cp: '', contract: '', fromText: false, dds: '', conf: 'Высокая', on: true, source: 'Вручную' };
        var name = P.input('text', r.name), prio = P.input('number', r.prio), inn = P.input('text', r.inn), words = P.input('text', r.words.join('|'), { placeholder: 'слово1|слово2' });
        var dir = P.select(['любое', 'Поступление', 'Списание'], r.dir), kind = P.select([['Обычное', 'Обычное: контрагент, договор, статья'], ['Физлица', 'Платёж физлица: без контрагента'], ['Внутренний', 'Внутренний перевод: исключить']], r.kind);
        var cp = P.select([['', '- по ИНН из справочника -']].concat(M.cps.map(function (c) { return [c.name, c.name]; })), r.cp), ct = P.select([['', '- нет -']].concat(M.contracts.map(function (c) { return [c.num, c.num + ' · ' + c.cp]; })), r.contract);
        var dds = P.select([['', '- выберите -']].concat(M.dds.map(function (d) { return [d.name, d.name]; })), r.dds), conf = P.select(['Высокая', 'Средняя'], r.conf), ft = P.el('input', { type: 'checkbox' }), on = P.el('input', { type: 'checkbox' });
        ft.checked = r.fromText; on.checked = r.on;
        var test = P.el('div', { 'class': 'bk-note' }), err = P.el('div', { 'class': 'bk-warnbox bk-e', style: 'display:none' });
        function cur() { return { name: name.value.trim(), prio: C.num(prio.value), inn: inn.value.trim(), words: words.value.split('|').map(function (x) { return x.trim().toLowerCase(); }).filter(Boolean), dir: dir.value, kind: kind.value, cp: cp.value, contract: ct.value, fromText: ft.checked, dds: dds.value, conf: conf.value, on: on.checked, source: r.source }; }
        function probe() {
            var x = cur(), q = K.dryRun(x, M.rows), all = M.rows.filter(function (z) { return C.ruleMatches(Object.assign({}, x, { on: true }), z); });
            test.textContent = !x.inn && !x.words.length ? 'Задайте ИНН или слова в назначении: правило без условий не срабатывает.' : 'Пробный прогон: подходит к ' + C.plural(all.length, 'строке', 'строкам', 'строкам') + ' выписок, из них в очереди сейчас ' + q.length + (q.length ? ' (' + q.slice(0, 3).map(function (z) { return z.cpName; }).join(', ') + (q.length > 3 ? '...' : '') + ')' : '') + '.';
        }
        [inn, words, dir].forEach(function (e) { e.oninput = probe; e.onchange = probe; }); probe();
        var body = P.el('div', {}, [P.el('div', { 'class': 'bk-grid2' }, [P.field('Название правила', name), P.field('Приоритет', prio, 'меньше - раньше; первое подошедшее правило побеждает')]),
            P.el('h4', { text: 'Условие (все заданные признаки сразу)' }), P.el('div', { 'class': 'bk-grid2' }, [P.field('ИНН контрагента', inn), P.field('Слова в назначении', words, 'через |, регистр не важен'), P.field('Направление', dir)]), test,
            P.el('h4', { text: 'Результат' }), P.el('div', { 'class': 'bk-grid2' }, [P.field('Тип правила', kind), P.field('Контрагент', cp), P.field('Статья ДДС', dds), P.field('Договор', ct), P.field('Уверенность правила', conf, 'ниже порога - строка уйдёт в очередь на проверку')]),
            P.el('label', { 'class': 'bk-check' }, [ft, ' Договор - по номеру из назначения платежа']), P.el('label', { 'class': 'bk-check' }, [on, ' Правило включено']), err]);
        var btns = [{ text: 'Отмена' }]; if (!isNew && P.canWrite('Правило разнесения')) btns.push({ text: 'Удалить', cls: 'bk-danger', fn: function (close, bt) { bt.disabled = true; P.batch([{ op: 'del', id: r.rowId }]).then(function () { close(); P.toast('Правило удалено'); P.reload(function (M2) { render(host, M2); }); }).catch(function (e) { bt.disabled = false; P.toast(e.message, true); }); return false; } });
        if (P.canWrite('Правило разнесения')) btns.push({ text: 'Сохранить', cls: 'bk-primary', fn: function (close, bt) {
            var x = cur(); err.style.display = 'none';
            var msg = !x.name ? 'Введите название' : !x.inn && !x.words.length ? 'Нужен ИНН или слова в назначении' : x.kind !== 'Внутренний' && !x.dds ? 'Выберите статью ДДС' : isNew && M.rules.some(function (z) { return z.name === x.name; }) ? 'Правило с таким названием уже есть' : '';
            if (msg) { err.style.display = ''; err.textContent = msg; return false; }
            bt.disabled = true; var ops = [isNew ? { op: 'new', id: 'Правило разнесения', up: 1, fields: Object.assign(fields(x), { 'Создано': P.DEMO_TODAY }) } : { op: 'save', id: r.rowId, fields: fields(x) }];
            P.batch(ops).then(function () { close(); P.toast('Правило сохранено'); P.reload(function (M2) { render(host, M2); }); }).catch(function (e) { bt.disabled = false; err.style.display = ''; err.textContent = e.message; }); return false; } });
        P.modal(isNew ? 'Новое правило' : 'Правило: ' + r.name, body, btns, true);
    }
    function move(M, host, sorted, i, dirn) {
        var a = sorted[i], b = sorted[i + dirn]; if (!b) return;
        var pa = a.prio, pb = b.prio; if (pa === pb) pb = pa + dirn;
        P.batch([{ op: 'set', id: a.rowId, fields: { 'Приоритет': pb } }, { op: 'set', id: b.rowId, fields: { 'Приоритет': pa } }]).then(function () { P.reload(function (M2) { render(host, M2); }); }).catch(function (e) { P.toast(e.message, true); });
    }
    function render(host, M) {
        host.innerHTML = '';
        P.head('Правила разнесения', 'Правила - это данные, а не код: условие (ИНН, слова в назначении), результат (контрагент, договор, статья ДДС) и приоритет. Первое подошедшее правило побеждает; порог уверенности ' + M.params.threshold + '% задан в настройках.').forEach(function (e) { host.appendChild(e); });
        var canW = P.canWrite('Правило разнесения'), sorted = C.sortedRules(M.rules), used = M.useCount, total = 0, unused = 0;
        sorted.forEach(function (r) { total += used[r.id] || 0; if (!(used[r.id] || 0)) unused++; });
        host.appendChild(P.el('div', { 'class': 'bk-kpis' }, [P.kpi('Правил', String(sorted.length), 'включено ' + sorted.filter(function (r) { return r.on; }).length), P.kpi('Разнесено правилами', String(total), 'строк за всё время', 'good'), P.kpi('Без срабатываний', String(unused), 'можно отключить', unused ? 'warn' : '')]));
        var qi = P.input('search', st.q, { placeholder: 'Поиск по названию, ИНН, статье' }); qi.oninput = function () { st.q = qi.value; fill(); };
        var bar = P.el('div', { 'class': 'bk-bar' }, [P.field('Поиск', qi)]); if (canW) bar.appendChild(P.btn('Добавить правило', function () { editDialog(M, host, null); }, 'bk-primary')); host.appendChild(bar);
        var box = P.el('div', {}); host.appendChild(box);
        function fill() {
            var q = st.q.toLowerCase(), list = sorted.filter(function (r) { return !q || (r.name + ' ' + r.inn + ' ' + r.dds + ' ' + r.cp).toLowerCase().indexOf(q) >= 0; });
            box.innerHTML = ''; box.appendChild(P.table([
                { t: 'Приор.', node: function (r) { var i = sorted.indexOf(r); return P.el('span', { 'class': 'bk-acts' }, [P.el('b', { text: String(r.prio) }), canW && !st.q ? P.btn('▲', function () { move(M, host, sorted, i, -1); }, 'bk-small bk-ghost') : null, canW && !st.q ? P.btn('▼', function () { move(M, host, sorted, i, 1); }, 'bk-small bk-ghost') : null]); } },
                { t: 'Правило', html: function (r) { return '<b>' + P.esc(r.name) + '</b><br><small class="bk-muted">' + P.esc(r.source || '') + (r.created ? ', ' + C.fmtD(r.created) : '') + '</small>'; } }, { t: 'Условие', html: condHtml }, { t: 'Результат', html: resHtml },
                { t: 'Уверенность', html: function (r) { return P.badge(r.conf, r.conf === 'Высокая' ? 'good' : 'warn'); } }, { t: 'Сработало', num: true, html: function (r) { return String(used[r.id] || 0); } },
                { t: 'Включено', node: function (r) { var cb = P.el('input', { type: 'checkbox', 'aria-label': 'Включено: ' + r.name }); cb.checked = r.on; cb.disabled = !canW; cb.onchange = function () { P.update(r.rowId, { 'Включено': cb.checked ? 1 : -1 }).then(function () { P.toast(cb.checked ? 'Правило включено' : 'Правило отключено'); P.reload(function (M2) { render(host, M2); }); }).catch(function (e) { cb.checked = !cb.checked; P.toast(e.message, true); }); }; return cb; } }],
                list, { onrow: function (r) { editDialog(M, host, canW ? r : r); }, rowCls: function (r) { return r.on ? '' : 'bk-dim'; } }));
        }
        fill();
    }
    P.mount(render);
})();
