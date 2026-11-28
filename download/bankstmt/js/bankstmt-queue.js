/* Разнесение банковских выписок: экран «Очередь» - строки, которые правила не разнесли. Подсказка, подтверждение одним кликом, правило из ручного разнесения. */
(function () {
    'use strict';
    var P = window.Bk, C = P.core, K = P.calc;
    var st = { tab: 'all', stId: '' };
    var TABS = [['all', 'Вся очередь'], ['Проверить', 'Проверить'], ['Не найдено', 'Не найдено'], ['Заблокировано', 'Заблокировано']];

    function prettyName(bank) { return String(bank || '').replace(/"([^"]*)"/g, function (m, x) { return '«' + x.toLowerCase().replace(/(^|[\s-])([а-яёa-z])/g, function (a, b, c) { return b + c.toUpperCase(); }) + '»'; }); }
    function ddsFor(M, dir) { return M.dds.filter(function (d) { return d.dir === dir || d.dir === 'Любое'; }); }
    function patch(res, M) {
        var c = M.contractBy[res.contract];
        return { 'Статус разнесения': res.status, 'Контрагент': res.cp || '', 'Договор': res.contract || '', 'Статья ДДС': res.dds || '', 'Правило разнесения': res.ruleId || '', 'Уверенность, %': Math.round(res.conf || 0), 'Подсказка разнесения': res.hint || '', 'Логин ответственного': c ? c.login || 'нет' : 'нет' };
    }
    function ruleName(M, cp, dds) { var base = 'Из очереди: ' + cp + ' → ' + dds, name = base, k = 1; while (M.rules.some(function (r) { return r.name === name; })) name = base + ' (' + (++k) + ')'; return name; }
    /* Сохранить ручное разнесение; remember - создать правило. Возвращает Promise с новым правилом (или null). */
    function confirmRow(M, r, v, remember) {
        var d = M.ddsBy[v.dds], c = M.contractBy[v.contract];
        if (!v.dds) return Promise.reject(new Error('Выберите статью ДДС'));
        if (!v.cp && d && d.need) return Promise.reject(new Error('Статья «' + v.dds + '» требует контрагента и договор'));
        if (d && d.need && !v.contract) return Promise.reject(new Error('Платёж без договора: статья «' + v.dds + '» требует договор. Выберите договор или заведите его на экране «Договоры»'));
        if (c && M.params.block && r.dir === 'Списание' && !C.OK_STATUS[c.status]) return Promise.reject(new Error('Договор ' + c.num + ' в статусе «' + c.status + '»: платёж по нему заблокирован до согласования'));
        var ops = [{ op: 'set', id: r.id, fields: { 'Статус разнесения': 'Разнесено вручную', 'Контрагент': v.cp, 'Договор': v.contract, 'Статья ДДС': v.dds, 'Правило разнесения': '', 'Уверенность, %': 0, 'Логин ответственного': c ? c.login || 'нет' : 'нет' } }], rule = null;
        if (remember && r.inn) {
            var no = C.extractContractNo(r.purpose);
            rule = { name: ruleName(M, v.cp || r.cpName, v.dds), id: '', prio: 0, inn: r.inn, words: [], dir: r.dir, kind: 'Обычное', cp: v.cp, contract: v.contract, fromText: !!(v.contract && no === v.contract), dds: v.dds, conf: 'Высокая', on: true };
            if (rule.fromText) rule.contract = ''; rule.id = rule.name; rule.prio = C.newRulePrio(rule);
            ops.push({ op: 'new', id: 'Правило разнесения', up: 1, fields: { 'Правило разнесения': rule.name, 'Приоритет': rule.prio, 'ИНН в правиле': rule.inn, 'Слова в назначении': '', 'Направление правила': rule.dir, 'Тип правила': 'Обычное', 'Контрагент': rule.cp, 'Договор': rule.contract,
                'Договор из назначения': rule.fromText ? 1 : -1, 'Статья ДДС': rule.dds, 'Уверенность правила': 'Высокая', 'Включено': 1, 'Источник правила': 'Из очереди', 'Создано': P.DEMO_TODAY } });
        }
        return P.batch(ops).then(function () { return rule; });
    }
    function applyDialog(M, host, rule, skipId) {
        var rules = M.rules.concat([rule]), ctx = P.classifyCtx(M, rules), hits = [];
        M.rows.forEach(function (x) { if (!K.QUEUE[x.status] || x.id === skipId) return; var res = C.classify(P.docOf(x), ctx); if (res.status === 'Разнесено автоматом' && res.ruleId === rule.name) hits.push({ row: x, res: res }); });
        if (!hits.length) { P.toast('Правило сохранено: «' + rule.name + '»'); return Promise.resolve(); }
        return new Promise(function (resolve) {
            P.modal('Правило сохранено', P.el('div', {}, [P.el('p', { text: '«' + rule.name + '» подходит ещё к ' + C.plural(hits.length, 'строке', 'строкам', 'строкам') + ' очереди. Разнести их автоматом?' }),
                P.table([{ t: 'Платёж', html: function (h) { return P.esc(h.row.cpName) + '<br>' + P.rowSub(h.row); } }, { t: 'Сумма', num: true, html: function (h) { return P.sumHtml(h.row); } }, { t: 'Результат', html: function (h) { return P.resultHtml(h.res); } }], hits.slice(0, 8))]),
            [{ text: 'Нет, оставить в очереди', fn: function () { resolve(); } }, { text: 'Разнести ' + hits.length, cls: 'bk-primary', fn: function (close, bt) {
                bt.disabled = true; P.batch(hits.map(function (h) { return { op: 'set', id: h.row.id, fields: patch(h.res, M) }; })).then(function () { close(); P.toast('Разнесено автоматом: ' + hits.length); resolve(); }).catch(function (e) { bt.disabled = false; P.toast(e.message, true); }); return false; } }]);
        });
    }
    function editDialog(M, host, r) {
        var cpSel = P.select([['', '- не определён -']].concat(M.cps.map(function (c) { return [c.name, c.name]; }).sort(function (a, b) { return a[0].localeCompare(b[0]); })), r.cp), ctSel = P.el('select', {}), ddSel = P.select([['', '- выберите -']].concat(ddsFor(M, r.dir).map(function (d) { return [d.name, d.name + (d.need ? '' : ' (без договора)')]; })), r.dds);
        var mem = P.el('input', { type: 'checkbox' }); mem.checked = !!r.inn;
        function fillCt() { var cur = ctSel.value || r.contract; ctSel.innerHTML = ''; [['', '- нет договора -']].concat(M.contracts.filter(function (c) { return !cpSel.value || c.cp === cpSel.value; }).map(function (c) { return [c.num, c.num + ' (' + c.status + ')']; })).forEach(function (o) { ctSel.appendChild(P.el('option', { value: o[0], text: o[1] })); }); ctSel.value = cur; if (ctSel.value !== cur) ctSel.value = ''; }
        cpSel.onchange = function () { ctSel.value = ''; fillCt(); }; fillCt();
        var err = P.el('div', { 'class': 'bk-warnbox bk-e', style: 'display:none' });
        var body = P.el('div', {}, [P.el('div', { 'class': 'bk-descr', text: r.cpName + ', ИНН ' + (r.inn || 'нет') + '\n' + r.purpose }), r.hint ? P.el('div', { 'class': 'bk-note', text: r.hint }) : null,
            P.el('div', { 'class': 'bk-grid2' }, [P.field('Контрагент', cpSel), P.field('Договор', ctSel), P.field('Статья ДДС', ddSel)]),
            P.el('label', { 'class': 'bk-check' }, [mem, ' Запомнить как правило: платежи с этим ИНН разносятся так же']), err]);
        P.modal('Разнести: ' + r.cpName, body, [{ text: 'Отмена' }, { text: 'Разнести', cls: 'bk-primary', fn: function (close, bt) {
            bt.disabled = true; confirmRow(M, r, { cp: cpSel.value, contract: ctSel.value, dds: ddSel.value }, mem.checked && !!cpSel.value).then(function (rule) { close(); return rule ? applyDialog(M, host, rule, r.id) : P.toast('Разнесено вручную'); }).then(function () { P.reload(function (M2) { render(host, M2); }); })
                .catch(function (e) { bt.disabled = false; err.style.display = ''; err.textContent = e.message; }); return false; } }], true);
    }
    function card(M, host, r, hl) {
        var c = M.contractBy[r.contract], blocked = r.status === 'Заблокировано', canW = P.canWrite('Строка выписки');
        var cpSel = P.select([['', '- не определён -']].concat(M.cps.map(function (x) { return [x.name, x.name]; }).sort(function (a, b) { return a[0].localeCompare(b[0]); })), r.cp);
        var ctSel = P.select([['', '- нет -']].concat(M.contracts.filter(function (x) { return !r.cp || x.cp === r.cp; }).map(function (x) { return [x.num, x.num + ' (' + x.status + ')']; })), r.contract);
        var ddSel = P.select([['', '- выберите -']].concat(ddsFor(M, r.dir).map(function (d) { return [d.name, d.name]; })), r.dds);
        var mem = P.el('input', { type: 'checkbox' }); mem.checked = !!(r.inn && r.cp && !blocked);
        var kids = [P.el('div', { 'class': 'bk-card-h' }, [P.el('span', { html: P.statusBadge(r.status) + ' <b>' + P.esc(r.cpName) + '</b> <span class="bk-muted">ИНН ' + P.esc(r.inn || 'нет') + '</span>' }), P.el('span', { 'class': 'bk-card-sum', html: P.sumHtml(r) + ' ₽' })]),
            P.el('div', { 'class': 'bk-muted bk-small-t', text: C.fmtD(r.date) + ', №' + r.num + ' · ' + r.purpose })];
        if (r.hint) kids.push(P.el('div', { 'class': blocked ? 'bk-warnbox bk-e' : 'bk-note', text: r.hint }));
        if (blocked && c) {
            var days = K.daysWaiting(c, M.today);
            kids.push(P.el('div', { 'class': 'bk-acts' }, [P.el('span', { text: 'Договор ' + c.num + ': ' + c.status + (days ? ', ' + C.plural(days, 'день', 'дня', 'дней') + ' на согласовании' : '') }), P.el('a', { 'class': 'bk-btn bk-small', href: P.url('contracts') + '#c=' + encodeURIComponent(c.num), text: 'Открыть договор' })]));
        } else if (canW) {
            kids.push(P.el('div', { 'class': 'bk-grid3' }, [P.field('Контрагент', cpSel), P.field('Договор', ctSel), P.field('Статья ДДС', ddSel)]));
            var acts = [P.el('label', { 'class': 'bk-check' }, [mem, ' запомнить правило по ИНН']),
                P.btn(r.cp && r.dds ? 'Подтвердить' : 'Разнести', function () {
                    this.disabled = true; var self = this;
                    confirmRow(M, r, { cp: cpSel.value, contract: ctSel.value, dds: ddSel.value }, mem.checked && !!cpSel.value).then(function (rule) { return rule ? applyDialog(M, host, rule, r.id) : P.toast('Разнесено вручную'); }).then(function () { P.reload(function (M2) { render(host, M2); }); })
                        .catch(function (e) { self.disabled = false; P.toast(e.message, true); }); }, 'bk-primary')];
            if (!r.cp && r.inn && P.canWrite('Контрагент') && !C.isPerson(r.cpName, r.inn)) acts.push(P.btn('Создать контрагента', function () {
                var nm = prettyName(r.cpName), self = this; self.disabled = true;
                P.batch([{ op: 'new', id: 'Контрагент', up: 1, fields: { 'Контрагент': nm, 'ИНН': r.inn, 'КПП': r.kpp || '', 'Вид контрагента': r.dir === 'Поступление' ? 'Покупатель' : 'Поставщик' } }]).then(function () { P.toast('Контрагент создан: ' + nm); P.reload(function (M2) { render(host, M2); }); }).catch(function (e) { self.disabled = false; P.toast(e.message, true); });
            }, 'bk-small'));
            acts.push(P.btn('Подробнее', function () { editDialog(M, host, r); }, 'bk-small'));
            if (r.status === 'Не найдено') acts.push(P.btn('Исключить', function () { var self = this; self.disabled = true; P.update(r.id, { 'Статус разнесения': 'Исключено', 'Причина очереди': 'Исключено вручную' }).then(function () { P.toast('Исключено из разнесения'); P.reload(function (M2) { render(host, M2); }); }).catch(function (e) { self.disabled = false; P.toast(e.message, true); }); }, 'bk-small'));
            kids.push(P.el('div', { 'class': 'bk-acts' }, acts));
        }
        return P.el('div', { 'class': 'bk-card' + (blocked ? ' bk-card-red' : '') + (hl ? ' bk-card-hl' : ''), id: 'row-' + r.id }, kids);
    }
    function render(host, M) {
        host.innerHTML = '';
        P.head('Очередь: не разнесено', 'Строки, где правила не уверены. Подсказка строится по справочникам и прошлым платежам; «Подтвердить» разносит строку и запоминает правило, чтобы такой платёж в следующий раз разнёсся сам.').forEach(function (e) { host.appendChild(e); });
        var all = M.rows.filter(function (r) { return K.QUEUE[r.status]; }), sel = P.select([['', 'Все выписки']].concat(M.statements.map(function (s) { return [s.id, s.name]; })), st.stId); sel.onchange = function () { st.stId = sel.value; render(host, M); };
        var list = all.filter(function (r) { return (!st.stId || r.stId === st.stId) && (st.tab === 'all' || r.status === st.tab); }), cnt = {}; all.forEach(function (r) { cnt[r.status] = (cnt[r.status] || 0) + 1; });
        var sum = 0; all.forEach(function (r) { sum += r.dir === 'Списание' ? r.sum : 0; });
        host.appendChild(P.el('div', { 'class': 'bk-kpis' }, [P.kpi('В очереди', String(all.length), 'на ' + C.fmtD(M.today), all.length ? 'warn' : 'good'), P.kpi('Проверить', String(cnt['Проверить'] || 0), 'есть подсказка'), P.kpi('Не найдено', String(cnt['Не найдено'] || 0), 'нужен человек', cnt['Не найдено'] ? 'bad' : ''), P.kpi('Заблокировано', String(cnt['Заблокировано'] || 0), 'договор не согласован', cnt['Заблокировано'] ? 'bad' : '')]));
        host.appendChild(P.el('div', { 'class': 'bk-bar' }, [P.field('Выписка', sel)]));
        host.appendChild(P.tabs(TABS.map(function (t) { return [t[0], t[1], t[0] === 'all' ? all.length : cnt[t[0]] || 0]; }), st.tab, function (k) { st.tab = k; render(host, M); }));
        var hl = P.hash().row, order = { 'Заблокировано': 0, 'Проверить': 1, 'Не найдено': 2 };
        list.sort(function (a, b) { return order[a.status] - order[b.status] || b.sum - a.sum; });
        if (!list.length) host.appendChild(P.el('div', { 'class': 'bk-note', text: 'Очередь пуста: всё разнесено.' }));
        list.slice(0, 60).forEach(function (r) { host.appendChild(card(M, host, r, hl === r.id)); });
        if (list.length > 60) host.appendChild(P.el('p', { 'class': 'bk-muted', text: 'Показаны первые 60 из ' + list.length }));
        if (hl) { var e = document.getElementById('row-' + hl); if (e && e.scrollIntoView) e.scrollIntoView({ block: 'center' }); }
    }
    P.mount(render);
})();
