/* Личный кабинет сотрудника: «Очередь заявлений» кадровика и расчётчика. Таймер срока, параметры заявки полями, «Передать в учёт» строками, ответ сотруднику, отказ с причиной. */
(function () {
    'use strict';
    var P = window.Staff, C = P.core, ST = C.ST;
    var st = { tab: '', kind: '', sel: {} };

    /* Передача заявок в учёт: партия, строки «показатель - значение», статус и ход - одним пакетом. */
    P.exportReqs = function (M, list, who) {
        var base = 'ПВ-' + P.DEMO_TODAY, name = base, n = 1;
        var names = {}; M.batches.forEach(function (b) { names[b.name] = 1; });
        while (names[name]) name = base + '-' + (++n);
        var when = P.when(), ops = [], lines = [];
        list.forEach(function (q) { C.exportLines(q, q.e, q.vals).forEach(function (l) { lines.push({ q: q, l: l }); }); });
        ops.push({ op: 'new', id: 'Партия выгрузки', up: 1, fields: { 'Партия выгрузки': name, 'Когда выгружено': when, 'Строк в партии': lines.length, 'Выгрузил': who, 'Система учёта': '1С:ЗУП КОРП 3.1', 'Ответ учёта': 'ожидает подтверждения' } });
        lines.forEach(function (x) { ops.push({ op: 'new', id: 'Строка выгрузки', up: 1, fields: { 'Строка выгрузки': x.q.no + ': ' + x.l.indicator, 'К заявлению': x.q.no, 'Номер партии': name, 'Табельный номер': x.q.e ? x.q.e.tab : '', 'Показатель': x.l.indicator, 'Передаваемое значение': x.l.value || '-', 'Статус строки учёта': 'отправлено', 'Когда выгружено': when } }); });
        list.forEach(function (q) {
            ops.push({ op: 'set', id: q.id, fields: { 'Статус заявления': ST.EXP, 'Передано в учёт': when, 'Номер партии': name } });
            ops.push(P.evOp(q, who, 'Передано в учёт: партия ' + name));
        });
        return P.batch(ops).then(function () { return { name: name, lines: lines.length }; });
    };
    function execOptions(M) { var m = {}; M.kinds.forEach(function (k) { if (k.exec) m[k.exec] = k.execLogin; }); return m; }

    function finish(M, q, answer, rerender, close) {
        var ops = [{ op: 'set', id: q.id, fields: { 'Статус заявления': ST.DONE, 'Дата ответа': C.isoOf(M.today), 'Ответ сотруднику': answer } }, P.evOp(q, P.myName(M), 'Ответ отправлен сотруднику: ' + answer)];
        return P.batch(ops).then(function () { close(); P.toast('Ответ отправлен: ' + q.emp); P.reload(rerender); }).catch(function (e) { P.toast(e.message, true); });
    }
    function reject(M, q, reason, rerender, close) {
        var ops = [{ op: 'set', id: q.id, fields: { 'Статус заявления': ST.REJ, 'Дата ответа': C.isoOf(M.today), 'Причина отказа': reason, 'Ответ сотруднику': reason } }, P.evOp(q, P.myName(M), 'Отклонено: ' + reason)];
        return P.batch(ops).then(function () { close(); P.toast('Заявление отклонено'); P.reload(rerender); }).catch(function (e) { P.toast(e.message, true); });
    }
    function openCard(M, q, rerender) {
        var m, extra = [], btns = [{ text: 'Закрыть' }], canW = P.canWrite('Заявление');
        if (canW && (q.status === ST.WORK || q.status === ST.EXP)) {
            var ans = P.input('textarea', q.k && q.k.exp ? 'Заявление исполнено, данные приняты в учёт' : 'Документ готов, получите в кадровой службе');
            var why = P.input('text', '', { placeholder: 'Причина отказа' });
            var ex = execOptions(M), selEx = P.select([['', '- исполнитель -']].concat(Object.keys(ex).map(function (n) { return [n, n]; })), '');
            if (!q.exec) extra.push(P.el('div', { 'class': 'sc-warnbox sc-e' }, [P.el('b', { text: 'У вида «' + q.kind + '» нет ответственного. ' }), 'Назначьте исполнителя: ', selEx, ' ', P.btn('Назначить', function () {
                if (!selEx.value) { P.toast('Выберите исполнителя', true); return; }
                P.batch([{ op: 'set', id: q.id, fields: { 'Исполнитель заявления': selEx.value, 'Логин исполнителя': ex[selEx.value] || 'нет' } }, P.evOp(q, P.myName(M), 'Назначен исполнитель: ' + selEx.value)]).then(function () { m.close(); P.toast('Исполнитель назначен'); P.reload(rerender); }).catch(function (e) { P.toast(e.message, true); });
            }, 'sc-small')]));
            if (q.status === ST.WORK && q.k && q.k.exp) {
                extra.push(P.el('p', { 'class': 'sc-muted', text: 'Вид передаётся в учёт строками: каждый параметр заявки - отдельная строка «показатель - значение» в партии выгрузки.' }));
                btns.unshift({ text: 'Передать в учёт', cls: 'sc-primary', fn: function (close, bt) { bt.disabled = true; P.exportReqs(M, [q], P.myName(M)).then(function (r) { close(); P.toast('Партия ' + r.name + ': ' + r.lines + ' строк'); P.reload(rerender); }).catch(function (e) { bt.disabled = false; P.toast(e.message, true); }); return false; } });
            } else {
                extra.push(P.field(q.status === ST.EXP ? 'Ответ сотруднику (учёт подтвердил)' : 'Ответ сотруднику', ans));
                btns.unshift({ text: q.status === ST.EXP ? 'Учёт подтвердил - ответить' : 'Выполнено - ответить', cls: 'sc-primary', fn: function () { finish(M, q, ans.value, rerender, function () { m.close(); }); return false; } });
            }
            extra.push(P.field('Отказ', why));
            btns.splice(btns.length - 1, 0, { text: 'Отклонить', cls: 'sc-danger', fn: function () { if (!why.value.trim()) { P.toast('Для отказа нужна причина', true); return false; } reject(M, q, why.value.trim(), rerender, function () { m.close(); }); return false; } });
        }
        m = P.reqCard(M, q, extra, btns);
    }

    function render(host, M) {
        host.innerHTML = '';
        P.head('Очередь заявлений', 'Заявки сотрудников с параметрами полями и сроком. Здесь же: передача в учёт строками и ответ сотруднику. Дата демо: чт 03.12.2026.').forEach(function (n) { host.appendChild(n); });
        var all = M.reqs.filter(function (q) { return !st.kind || q.kind === st.kind; });
        var B = {}; all.forEach(function (q) { var b = C.queueBucket(q, M.today, M.rules.warn); (B[b] = B[b] || []).push(q); });
        var cnt = function (k) { return (B[k] || []).length; };
        var noExec = all.filter(function (q) { return !q.exec && q.status === ST.WORK; }).length;
        var soon = all.filter(function (q) { return q.state.key === 'soon' && q.status === ST.WORK; }).length;
        host.appendChild(P.el('div', { 'class': 'sc-kpis' }, [
            P.kpi('Просрочено', String(cnt('overdue')), 'срок вышел, заявка у исполнителя', cnt('overdue') ? 'bad' : 'good'),
            P.kpi('Срок на носу', String(soon), 'осталось до ' + M.rules.warn + ' раб. дн', soon ? 'warn' : ''),
            P.kpi('Без исполнителя', String(noExec), 'вид без ответственного', noExec ? 'bad' : ''),
            P.kpi('Ждут согласования', String(cnt('approve')), 'у руководителей и директора'),
            P.kpi('В учёте, ждут ответа', String(cnt('exported')), 'передано строками')
        ]));
        if (!st.tab) st.tab = cnt('overdue') ? 'overdue' : 'work';
        var tabs = [['overdue', 'Просрочены', cnt('overdue')], ['work', 'В работе', cnt('work')], ['approve', 'На согласовании', cnt('approve')], ['exported', 'В учёте', cnt('exported')], ['closed', 'Закрытые', cnt('closed')]];
        var kindSel = P.select([['', 'Все виды']].concat(M.kinds.map(function (k) { return [k.name, k.name]; })), st.kind); kindSel.addEventListener('change', function () { st.kind = kindSel.value; render(host, M); });
        host.appendChild(P.el('div', { 'class': 'sc-bar' }, [P.tabs(tabs, st.tab, function (t) { st.tab = t; st.sel = {}; render(host, M); }), P.el('span', { 'class': 'sc-grow' }), kindSel]));
        var list = (B[st.tab] || []).slice();
        if (st.tab === 'overdue') list.sort(function (a, b) { return b.state.over - a.state.over; });
        if (st.tab === 'closed') list = list.slice(0, 60);
        var canExport = P.canWrite('Строка выгрузки') && (st.tab === 'work' || st.tab === 'overdue');
        var pickable = list.filter(function (q) { return q.k && q.k.exp && q.status === ST.WORK; });
        if (canExport && pickable.length) {
            var n = Object.keys(st.sel).filter(function (k) { return st.sel[k]; }).length;
            host.appendChild(P.el('div', { 'class': 'sc-bar' }, [P.btn('Передать в учёт' + (n ? ' (' + n + ')' : ''), function () {
                var chosen = pickable.filter(function (q) { return st.sel[q.id]; });
                if (!chosen.length) { P.toast('Отметьте заявки видов, которые идут в учёт', true); return; }
                P.exportReqs(M, chosen, P.myName(M)).then(function (r) { P.toast('Партия ' + r.name + ': ' + r.lines + ' строк по ' + chosen.length + ' заявкам'); P.reload(function (M2) { render(host, M2); }); }).catch(function (e) { P.toast(e.message, true); });
            }, 'sc-primary'), P.el('span', { 'class': 'sc-muted', text: 'Заявки уходят в учёт строками (показатель - значение), а не файлом; журнал - в разделе «Обмен с учётом».' })]));
        }
        var cols = [];
        if (canExport && pickable.length) cols.push({ t: '', node: function (q) { if (!(q.k && q.k.exp && q.status === ST.WORK)) return document.createTextNode(''); var c = P.el('input', { type: 'checkbox', 'aria-label': 'Выбрать ' + q.no }); c.checked = !!st.sel[q.id]; c.addEventListener('change', function () { st.sel[q.id] = c.checked; }); return c; } });
        cols = cols.concat([{ t: 'Номер', k: 'no' }, { t: 'Вид', k: 'kind' }, { t: 'Сотрудник', k: 'emp' }, { t: 'Подано', html: function (r) { return C.fmtDM(r.submitted); } }, { t: 'Срок', html: function (r) { return P.stateHtml(r); } },
            { t: 'Статус', html: function (r) { return P.statusBadge(r.status); } }, { t: 'У кого', html: P.whoHtml },
            { t: 'Параметры', html: function (r) { return '<span class="sc-muted">' + P.esc(r.vals.slice(0, 2).map(function (v) { return v.name + ': ' + v.value; }).join('; ')) + '</span>'; } }]);
        host.appendChild(P.table(cols, list, { onrow: function (q) { openCard(M, q, function (M2) { render(host, M2); }); }, empty: 'В этой корзине заявок нет', rowCls: function (r) { return r.state.key === 'overdue' ? 'sc-r-red' : r.state.key === 'soon' ? 'sc-r-yellow' : ''; } }));
    }
    P.need = ['Маршрут согласования', 'Вид заявления', 'Поле вида заявления', 'Правило отказа', 'Параметр кабинета', 'Сотрудник', 'Заявление', 'Значение поля заявления', 'Ход заявления', 'Партия выгрузки'];
    P.mount(render);
})();
