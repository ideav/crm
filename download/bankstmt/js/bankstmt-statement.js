/* Разнесение банковских выписок: экран «Разнесение» - выписка, доли статусов, загрузка файла 1CClientBankExchange, выгрузка разнесённого в 1С. */
(function () {
    'use strict';
    var P = window.Bk, C = P.core, K = P.calc, S = window.BankSample;
    var st = { id: '', tab: 'all', q: '' };
    var TABS = [['all', 'Все'], ['Разнесено автоматом', 'Автоматом'], ['Разнесено вручную', 'Вручную'], ['Проверить', 'Проверить'], ['Не найдено', 'Не найдено'], ['Заблокировано', 'Заблокировано'], ['Исключено', 'Исключено']];

    function counts(rows) { var c = {}; rows.forEach(function (r) { c[r.status] = (c[r.status] || 0) + 1; }); return c; }
    function rowFields(M, d, r, stId) {
        var c = M.contractBy[r.contract];
        return { 'Строка выписки': 'Платёж №' + d.num, 'Выписка': stId, 'Дата платежа': C.isoOf(d.date), 'Направление платежа': d.dir, 'Сумма платежа': d.sum, 'Номер документа': d.num, 'Контрагент в выписке': d.cpName, 'ИНН в выписке': d.cpInn, 'КПП в выписке': d.cpKpp || '',
            'Назначение платежа': d.purpose, 'Статус разнесения': r.status, 'Контрагент': r.cp || '', 'Договор': r.contract || '', 'Статья ДДС': r.dds || '', 'Правило разнесения': r.ruleId || '', 'Уверенность, %': Math.round(r.conf || 0), 'Подсказка разнесения': r.hint || '',
            'Причина очереди': r.reason || '', 'Месяц строки': C.monthOf(d.date), 'Логин ответственного': c ? c.login || 'нет' : 'нет', 'Выгружено в 1С': '' };
    }
    /* Разбор файла и пробное разнесение без записи: для предпросмотра. */
    function plan(M, text) {
        var res = C.parseClientBank(text), ctx = P.classifyCtx(M), seen = {};
        M.rows.forEach(function (r) { seen[r.date + '|' + r.num + '|' + r.sum + '|' + r.inn] = 1; });
        var items = res.docs.map(function (d) { var dup = !!seen[d.date + '|' + d.num + '|' + d.sum + '|' + d.cpInn]; return { doc: d, dup: dup, res: dup ? null : C.classify(d, ctx) }; });
        return { parsed: res, items: items };
    }
    function save(M, pl, accNum, fileName, done) {
        var fresh = pl.items.filter(function (i) { return !i.dup; }); if (!fresh.length) throw new Error('Все документы уже загружены ранее');
        var dates = fresh.map(function (i) { return i.doc.date; }), from = Math.min.apply(null, dates), to = Math.max.apply(null, dates);
        var acc = M.accounts.filter(function (a) { return a.num === accNum; })[0], base = (acc ? acc.bank : 'Банк') + ', выписка за ' + (from === to ? C.fmtD(from) : C.fmtD(from) + '-' + C.fmtD(to)), name = base, k = 1;
        while (M.statements.some(function (s) { return s.name === name; })) name = base + ' (' + (++k) + ')';
        return P.batch([{ op: 'new', id: 'Выписка', up: 1, fields: { 'Выписка': name, 'Расчётный счёт': accNum, 'Дата загрузки': P.DEMO_TODAY, 'Период с': C.isoOf(from), 'Период по': C.isoOf(to), 'Файл выписки': fileName, 'Месяц выписки': C.monthOf(to) } }]).then(function (j) {
            var stId = String(j.results[0].id), ops = fresh.map(function (i) { return { op: 'new', id: 'Строка выписки', up: 1, fields: rowFields(M, i.doc, i.res, stId) }; }), p = Promise.resolve();
            for (var n = 0; n < ops.length; n += 150) (function (chunk) { p = p.then(function () { return P.batch(chunk); }); })(ops.slice(n, n + 150));
            return p.then(function () { return { id: stId, name: name, n: fresh.length, counts: counts(fresh.map(function (i) { return i.res; })) }; });
        });
    }
    function loadDialog(M, host) {
        var ta = P.input('textarea', '', { rows: 7, placeholder: '1CClientBankExchange\nВерсияФормата=1.03\n...', 'class': 'bk-mono' }), out = P.el('div', {}), file = P.el('input', { type: 'file', accept: '.txt,.1c,.csv' }), fname = 'vypiska.txt';
        var accSel = P.select(M.accounts.map(function (a) { return [a.num, a.bank + ' ' + a.num.slice(-4) + ' (' + a.ent + ')']; }), M.accounts[0] && M.accounts[0].num), cur = null;
        function preview() {
            out.innerHTML = ''; cur = null; if (!ta.value.trim()) { P.toast('Выберите файл или вставьте текст выписки', true); return; }
            var pl = plan(M, ta.value); cur = pl;
            if (pl.parsed.account && M.accounts.some(function (a) { return a.num === pl.parsed.account; })) accSel.value = pl.parsed.account;
            if (!pl.items.length) { out.appendChild(P.el('div', { 'class': 'bk-warnbox bk-e', text: (pl.parsed.errors[0] || 'В файле нет платёжных документов') })); return; }
            var c = counts(pl.items.filter(function (i) { return !i.dup; }).map(function (i) { return i.res; })), dups = pl.items.filter(function (i) { return i.dup; }).length, fresh = pl.items.length - dups;
            out.appendChild(P.el('div', { 'class': 'bk-note' }, [P.el('b', { text: 'Файл разобран: ' + C.plural(pl.items.length, 'документ', 'документа', 'документов') + '. ' }), 'Пробное разнесение по правилам (в базу ещё не записано):']));
            if (fresh) out.appendChild(P.segBar(c, fresh));
            if (dups) out.appendChild(P.el('p', { 'class': 'bk-muted', text: 'Уже загружены ранее и будут пропущены: ' + dups }));
            if (pl.parsed.errors.length) out.appendChild(P.el('div', { 'class': 'bk-warnbox bk-e', text: pl.parsed.errors.slice(0, 3).join('; ') }));
            if (fresh) out.appendChild(P.table([{ t: 'Платёж', html: function (i) { return '<b>' + P.esc(i.doc.cpName) + '</b><br>' + P.rowSub(i.doc); } }, { t: 'Сумма', num: true, html: function (i) { return P.sumHtml(i.doc); } },
                { t: 'Результат', html: function (i) { return i.dup ? '<span class="bk-muted">уже загружен</span>' : P.statusBadge(i.res.status) + '<br><small>' + P.resultHtml(i.res) + '</small>'; } }], pl.items.slice(0, 12), { rowCls: function (i) { return i.dup ? 'bk-dim' : ''; } }));
            if (pl.items.length > 12) out.appendChild(P.el("p", { "class": "bk-muted", text: "Показаны первые 12 из " + pl.items.length + ", остальные разнесутся так же" }));
        }
        file.onchange = function () { var f = file.files[0]; if (!f) return; fname = f.name; var rd = new FileReader(); rd.onload = function () { ta.value = rd.result; preview(); }; rd.readAsText(f, 'windows-1251'); };
        var demo = P.btn('Подставить демо-файл за 03.12.2026', function () { ta.value = S.text(); fname = 'sber_20261203.txt'; preview(); }, 'bk-small');
        var body = P.el('div', {}, [P.el('p', { 'class': 'bk-muted', text: 'Выписка клиент-банка в формате 1С (1CClientBankExchange): файл из интернет-банка или текст из буфера.' }),
            P.el('div', { 'class': 'bk-bar' }, [P.field('Файл', file), demo]), P.field('Или вставьте текст выписки', ta), P.el('div', { 'class': 'bk-bar' }, [P.field('Расчётный счёт', accSel), P.btn('Разобрать и показать разнесение', preview, 'bk-small')]), out]);
        P.modal('Загрузка выписки', body, [{ text: 'Отмена' }, { text: 'Загрузить и разнести', cls: 'bk-primary', fn: function (close, bt) {
            if (!cur) { preview(); if (!cur) return false; return false; }
            bt.disabled = true;
            try { save(M, cur, accSel.value, fname).then(function (r) { close(); st.id = r.id; P.toast('Загружено ' + C.plural(r.n, 'строка', 'строки', 'строк') + ': автоматом ' + (r.counts['Разнесено автоматом'] || 0) + ', в очередь ' + ((r.counts['Проверить'] || 0) + (r.counts['Не найдено'] || 0) + (r.counts['Заблокировано'] || 0))); P.reload(function (M2) { render(host, M2); }); }).catch(function (e) { bt.disabled = false; P.toast(e.message, true); }); } catch (e) { bt.disabled = false; P.toast(e.message, true); }
            return false;
        } }], true);
    }
    function exportDialog(M, host, rows, stm) {
        var list = rows.filter(K.exportable), sum = 0; list.forEach(function (r) { sum += r.dir === 'Поступление' ? r.sum : -r.sum; });
        if (!list.length) { P.toast('Нет разнесённых строк, не выгруженных в 1С', true); return; }
        var body = P.el('div', {}, [P.el('p', { text: 'К выгрузке: ' + C.plural(list.length, 'документ', 'документа', 'документов') + '. Файл: вид операции, дата, номер, сумма, контрагент 1С, договор, статья ДДС, назначение. Строки из очереди и заблокированные не выгружаются.' }),
            P.el('p', { 'class': 'bk-muted', text: 'Загрузка в 1С - обработкой «Загрузка из табличного документа» по колонкам файла; прямая запись документов «Поступление/Списание» через обмен - по запросу.' }),
            P.table(K.ONEC_HEAD.slice(0, 3).concat(['Сумма', 'Контрагент 1С', 'Договор', 'Статья ДДС']).map(function (h, i) { return { t: h, k: String(i) }; }), K.oneCRows(list).slice(0, 5).map(function (a) { return { 0: a[0], 1: a[1], 2: a[2], 3: a[3], 4: a[6], 5: a[7], 6: a[8] }; }))]);
        P.modal('Выгрузка в 1С', body, [{ text: 'Отмена' }, { text: 'Скачать файл', fn: function () { P.download('1c_' + stm.file.replace(/\.\w+$/, '') + '.txt', K.oneCText(list)); } }, { text: 'Скачать и отметить выгруженными', cls: 'bk-primary', fn: function (close, bt) {
            P.download('1c_' + stm.file.replace(/\.\w+$/, '') + '.txt', K.oneCText(list));
            P.batch(list.map(function (r) { return { op: 'set', id: r.id, fields: { 'Выгружено в 1С': P.DEMO_TODAY } }; })).then(function () { close(); P.toast('Отмечено выгруженными: ' + list.length); P.reload(function (M2) { render(host, M2); }); }).catch(function (e) { P.toast(e.message, true); });
            return false; } }]);
    }
    function removeDialog(M, host, stm, rows) {
        P.modal('Удалить загрузку?', P.el('p', { text: 'Выписка «' + stm.name + '» и её ' + C.plural(rows.length, 'строка', 'строки', 'строк') + ' будут удалены. Правила, созданные из очереди, останутся.' }), [{ text: 'Отмена' }, { text: 'Удалить', cls: 'bk-danger', fn: function (close, bt) {
            bt.disabled = true; var ops = rows.map(function (r) { return { op: 'del', id: r.id }; }).concat([{ op: 'del', id: stm.id }]), p = Promise.resolve();
            for (var n = 0; n < ops.length; n += 150) (function (c) { p = p.then(function () { return P.batch(c); }); })(ops.slice(n, n + 150));
            p.then(function () { close(); st.id = ''; P.toast('Загрузка удалена'); P.reload(function (M2) { render(host, M2); }); }).catch(function (e) { bt.disabled = false; P.toast(e.message, true); });
            return false; } }]);
    }
    function detail(M, r, host) {
        var rule = M.rules.filter(function (x) { return x.id === r.ruleId; })[0], mine = [['Дата', C.fmtD(r.date)], ['Документ', '№' + r.num], ['Контрагент в выписке', r.cpName + (r.inn ? ', ИНН ' + r.inn : '')], ['Сумма', (r.dir === 'Поступление' ? '+' : '−') + P.rub(r.sum)],
            ['Контрагент 1С', r.cp || '-'], ['Договор', r.contract || '-'], ['Статья ДДС', r.dds || '-'], ['Правило', rule ? rule.name + ' (приоритет ' + rule.prio + ', уверенность ' + rule.conf + ')' : r.status === 'Разнесено вручную' ? 'вручную, правило не записано' : '-'], ['Выгружено в 1С', r.exported ? C.fmtD(r.exported) : 'нет']];
        var body = P.el('div', {}, [P.el('p', { html: P.statusBadge(r.status) + ' ' + (r.conf ? '<span class="bk-conf">уверенность ' + Math.round(r.conf) + '%</span>' : '') }), P.el('div', { 'class': 'bk-descr', text: r.purpose }),
            P.el('dl', { 'class': 'bk-dl' }, mine.map(function (x) { return [P.el('dt', { text: x[0] }), P.el('dd', { text: x[1] })]; }).reduce(function (a, b) { return a.concat(b); }, [])), r.hint ? P.el('div', { 'class': 'bk-note', text: r.hint }) : null]);
        var btns = [{ text: 'Закрыть' }]; if (K.QUEUE[r.status]) btns.push({ text: 'Открыть в очереди', cls: 'bk-primary', fn: function () { location.href = P.url('queue') + '#row=' + r.id; } });
        P.modal('Платёж №' + r.num, body, btns);
    }
    function render(host, M) {
        host.innerHTML = '';
        var stm = M.stBy[st.id] || M.statements[0]; if (stm) st.id = stm.id;
        P.head('Разнесение выписок', 'Выписка клиент-банка разносится по правилам само: контрагент, договор, статья ДДС. Что правила не взяли, попадает в очередь. Дата демо ' + C.fmtD(M.today) + '.').forEach(function (e) { host.appendChild(e); });
        var canW = P.canWrite('Строка выписки'), rows = stm ? M.rows.filter(function (r) { return r.stId === stm.id; }) : [];
        var sel = P.select(M.statements.map(function (s) { return [s.id, s.name]; }), st.id); sel.onchange = function () { st.id = sel.value; st.tab = 'all'; render(host, M); };
        var bar = P.el('div', { 'class': 'bk-bar' }, [P.field('Выписка', sel)]);
        var toExport = rows.filter(K.exportable).length;
        if (P.canWrite('Выписка')) bar.appendChild(P.btn('Загрузить выписку', function () { loadDialog(M, host); }, 'bk-primary'));
        if (stm && P.canRead('Строка выписки')) bar.appendChild(P.btn('Выгрузить в 1С' + (toExport ? ' (' + toExport + ')' : ''), function () { exportDialog(M, host, rows, stm); }, ''));
        if (stm && canW) bar.appendChild(P.btn('Удалить загрузку', function () { removeDialog(M, host, stm, rows); }, 'bk-danger bk-small'));
        host.appendChild(bar);
        if (!stm) { host.appendChild(P.el('div', { 'class': 'bk-note', text: 'Выписок пока нет. ' + (P.canWrite('Выписка') ? 'Нажмите «Загрузить выписку» и возьмите демо-файл.' : '') })); return; }
        var cnt = counts(rows), real = rows.filter(function (r) { return r.status !== 'Исключено'; }).length, auto = cnt['Разнесено автоматом'] || 0, q = (cnt['Проверить'] || 0) + (cnt['Не найдено'] || 0) + (cnt['Заблокировано'] || 0);
        var blockedSum = 0; rows.forEach(function (r) { if (r.status === 'Заблокировано') blockedSum += r.sum; });
        host.appendChild(P.el('div', { 'class': 'bk-kpis' }, [P.kpi('Строк в выписке', String(rows.length), C.fmtD(stm.from) + (stm.to !== stm.from ? ' - ' + C.fmtD(stm.to) : '') + ', ' + stm.file),
            P.kpi('Разнесено автоматом', real ? Math.round(100 * auto / real) + '%' : '-', auto + ' из ' + real, 'good'), P.kpi('В очереди', String(q), 'проверить ' + (cnt['Проверить'] || 0) + ', не найдено ' + (cnt['Не найдено'] || 0), q ? 'warn' : 'good'),
            P.kpi('Заблокировано', String(cnt['Заблокировано'] || 0), blockedSum ? P.rub(blockedSum) + ': договор не согласован' : 'нет', cnt['Заблокировано'] ? 'bad' : 'good'), P.kpi('К выгрузке в 1С', String(toExport), 'разнесено, ещё не выгружено')]));
        if (rows.length) host.appendChild(P.segBar(cnt, rows.length));
        if (q) host.appendChild(P.el('div', { 'class': 'bk-note' }, [P.el('b', { text: 'Очередь: ' + q + '. ' }), 'Подтвердите подсказки одним кликом, и правило запомнится. ', P.el('a', { href: P.url('queue'), text: 'Открыть очередь' })]));
        host.appendChild(P.tabs(TABS.map(function (t) { return [t[0], t[1], t[0] === 'all' ? rows.length : cnt[t[0]] || 0]; }), st.tab, function (k) { st.tab = k; render(host, M); }));
        var qi = P.input('search', st.q, { placeholder: 'Поиск по контрагенту, назначению, сумме' }); qi.oninput = function () { st.q = qi.value; fill(); };
        host.appendChild(P.el('div', { 'class': 'bk-bar' }, [P.field('Поиск', qi)]));
        var box = P.el('div', {}); host.appendChild(box);
        function fill() {
            var q2 = st.q.toLowerCase(), list = rows.filter(function (r) { return (st.tab === 'all' || r.status === st.tab) && (!q2 || (r.cpName + ' ' + r.purpose + ' ' + r.cp + ' ' + r.contract + ' ' + r.sum).toLowerCase().indexOf(q2) >= 0); });
            box.innerHTML = ''; box.appendChild(P.table([{ t: 'Дата', html: function (r) { return C.fmtDM(r.date) + '<br><small class="bk-muted">№' + P.esc(r.num) + '</small>'; } }, { t: 'Контрагент в выписке и назначение', html: function (r) { return '<b>' + P.esc(r.cpName) + '</b><br>' + P.rowSub(r); } },
                { t: 'Сумма, ₽', num: true, html: P.sumHtml }, { t: 'Статус', html: function (r) { return P.statusBadge(r.status) + '<br>' + P.confHtml(r); } }, { t: 'Разнесено как', html: function (r) { return P.resultHtml(r) + (r.reason && r.status !== 'Разнесено автоматом' ? '<br><small class="bk-why">' + P.esc(r.reason) + '</small>' : ''); } }],
                list.slice(0, 150), { onrow: function (r) { detail(M, r, host); }, rowCls: function (r) { return r.status === 'Заблокировано' ? 'bk-r-red' : r.status === 'Не найдено' ? 'bk-r-red' : r.status === 'Проверить' ? 'bk-r-yellow' : ''; }, empty: 'Нет строк по этому фильтру' }));
            if (list.length > 150) box.appendChild(P.el('p', { 'class': 'bk-muted', text: 'Показаны первые 150 из ' + list.length + ': уточните поиск' }));
        }
        fill();
    }
    P.mount(render);
})();
