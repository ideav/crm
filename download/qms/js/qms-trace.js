/* QMS: экран «Цепочка партий». Рекламация или партия -> сырьё и поставщики назад, партии продукции и отгрузки вперёд; блокировка связанных партий. */
(function () {
    'use strict';
    var Q = window.Qms, C = Q.core;
    var st = { prod: '', sus: [] };

    function blockDialog(host, M, t, reason, claimNo) {
        var plan = C.blockPlan(M.I, t), checks = [];
        var body = Q.el('div', {}, [Q.el('p', { 'class': 'q-sub', text: 'Партии уйдут в карантин: склад и отгрузка видят красный статус. Уже отгруженное вернуть не получится - ниже видно, сколько штук ушло покупателям и сколько осталось на складе.' })]);
        plan.items.forEach(function (it) {
            var cb = Q.el('input', { type: 'checkbox' }); cb.checked = !it.skip && (M.rules.autoblock || it.kind === 'сырьё' || it.no === t.seed); cb.disabled = it.skip; checks.push([it, cb]);
            body.appendChild(Q.el('label', { 'class': 'q-chk' }, [cb, Q.el('span', { html: '<b>' + Q.esc(it.no) + '</b> ' + Q.esc(it.kind) + ' ' + Q.stateBadge(it.state) + (it.kind === 'продукция' ? ' <small class="q-muted">отгружено ' + it.shipped + ' шт, на складе ' + it.left + ' шт</small>' : '') + (it.skip ? ' <small class="q-muted">уже заблокирована</small>' : '') })]));
        });
        body.appendChild(Q.el('p', { 'class': 'q-note', text: 'Всего в цепочке: ушло покупателям ' + plan.shipped + ' шт, на складе ' + plan.stock + ' шт.' + (M.rules.autoblock ? ' Правило «блокировать связанные партии сразу» включено - отмечены все.' : '') }));
        var why = Q.input('text', reason || ''); body.appendChild(Q.field('Основание блокировки', why));
        var err = Q.el('div', {}); body.appendChild(err);
        Q.modal('Заблокировать партии', body, [{ text: 'Отмена' }, { text: 'Заблокировать отмеченные', cls: 'q-primary q-danger', fn: function (close) {
            var sel = checks.filter(function (x) { return x[1].checked; }).map(function (x) { return x[0]; });
            if (!sel.length) { err.innerHTML = '<div class="q-warnbox q-e">Отметьте хотя бы одну партию.</div>'; return false; }
            if (!why.value.trim()) { err.innerHTML = '<div class="q-warnbox q-e">Укажите основание блокировки.</div>'; return false; }
            var ops = sel.map(function (it) { var o = it.kind === 'сырьё' ? M.I.rawBy[it.no] : M.I.prodBy[it.no]; return { op: 'set', id: o.id, fields: { 'Состояние партии': 'Карантин', 'Дата блокировки': C.isoOf(M.today), 'Основание блокировки': why.value } }; });
            if (Q.canWrite('Журнал качества')) ops.push(Q.logOp(M, claimNo || t.seed || sel[0].no, 'Заблокировано партий: ' + sel.length + ' (' + sel.map(function (x) { return x.no; }).join(', ') + '). Основание: ' + why.value));
            Q.batch(ops).then(function () { close(); Q.toast('Заблокировано партий: ' + sel.length); Q.reload(function (M2) { render(host, M2); }); }).catch(function (e) { Q.toast(e.message, true); });
            return false;
        } }], true);
    }
    function release(host, M, no, kind) {
        var o = kind === 'raw' ? M.I.rawBy[no] : M.I.prodBy[no];
        Q.batch([{ op: 'set', id: o.id, fields: { 'Состояние партии': 'Годна', 'Дата блокировки': '', 'Основание блокировки': '' } }].concat(Q.canWrite('Журнал качества') ? [Q.logOp(M, no, 'Блокировка снята, решение: годна')] : []))
            .then(function () { Q.toast('Блокировка снята: ' + no); Q.reload(function (M2) { render(host, M2); }); }).catch(function (e) { Q.toast(e.message, true); });
    }
    function node(cls, html, extra) { return Q.el('div', { 'class': 'q-node ' + cls }, [Q.el('div', { html: html })].concat(extra || [])); }
    function render(host, M) {
        host.innerHTML = '';
        var h = Q.hash(); if (h.prod || h.raw) { st.prod = h.prod || ''; st.sus = h.sus ? [h.sus] : (h.raw ? [h.raw] : []); history.replaceState(null, '', location.pathname); }
        if (!st.prod && !st.sus.length) { var c0 = M.claims.filter(function (c) { return c.prodNo && c.status !== 'Закрыта'; }).sort(function (a, b) { return b.got - a.got; })[0]; if (c0) { st.prod = c0.prodNo; var n0 = M.ncrBy[c0.ncrNo]; if (n0 && n0.rawNo) st.sus = [n0.rawNo]; } }
        host.appendChild(Q.el('h1', { text: 'Цепочка партий' }));
        host.appendChild(Q.el('p', { 'class': 'q-sub', text: 'От рекламации или партии: сырьё и поставщики назад, партии продукции и отгрузки покупателям вперёд. Отметьте партию сырья «под подозрением» - вперёд раскроются все партии, где она использована.' }));
        var cl = M.claims.filter(function (c) { return c.prodNo; }).sort(function (a, b) { return b.got - a.got; });
        var selC = Q.pickList(cl.map(function (c) { return [c.no, c.no + ' ' + c.cust + ', ' + c.prodName.slice(0, 28) + ' (' + c.prodNo + ')']; }), '');
        var cur = cl.filter(function (c) { return c.prodNo === st.prod; })[0]; if (cur) selC.value = cur.no;
        selC.onchange = function () { var c = M.claims.filter(function (x) { return x.no === selC.value; })[0]; if (!c) return; st.prod = c.prodNo; var n = M.ncrBy[c.ncrNo]; st.sus = n && n.rawNo ? [n.rawNo] : []; render(host, M); };
        var inp = Q.input('text', st.prod, { list: 'qms-prods', placeholder: 'ПП-26-0114' });
        var dl = Q.el('datalist', { id: 'qms-prods' }, M.prods.slice().reverse().map(function (p) { return Q.el('option', { value: p.no, text: p.name }); }));
        inp.onchange = function () { st.prod = M.I.prodBy[inp.value.trim()] ? inp.value.trim() : ''; st.sus = []; render(host, M); };
        host.appendChild(Q.el('div', { 'class': 'q-bar' }, [Q.field('Рекламация', selC), Q.field('или партия продукции', inp), dl]));
        if (!st.prod && !st.sus.length) { host.appendChild(Q.el('p', { 'class': 'q-note', text: 'Выберите рекламацию или введите номер партии продукции.' })); return; }
        var t0 = Date.now(), t = C.trace(M.I, st.prod, st.sus), ms = Date.now() - t0;
        var rawList = t.back.concat(t.suspects.filter(function (r) { return t.back.indexOf(r) < 0; }));
        var shipped = t.ships.reduce(function (s, x) { return s + x.qty; }, 0), plan = C.blockPlan(M.I, t), after = [];
        t.prods.forEach(function (p) { C.shippedAfterBlock(M.I, p).forEach(function (s) { after.push(s); }); });
        host.appendChild(Q.el('div', { 'class': 'q-sumbar' }, [
            Q.el('span', { html: 'Цепочка собрана за <b>' + Math.max(ms, 1) + ' мс</b>' }), Q.el('span', { html: 'поставщиков <b>' + Object.keys(t.sups).length + '</b>' }), Q.el('span', { html: 'партий сырья <b>' + rawList.length + '</b>' }), Q.el('span', { html: 'партий продукции <b>' + t.prods.length + '</b>' }),
            Q.el('span', { html: 'отгрузок <b>' + t.ships.length + '</b>, покупателей <b>' + Object.keys(t.custs).length + '</b>' }), Q.el('span', { html: 'ушло <b>' + shipped + '</b> шт, на складе <b>' + plan.stock + '</b> шт' }),
            Q.el('div', { 'class': 'q-grow' }),
            Q.canWrite('Партия сырья') && Q.canWrite('Партия продукции') && plan.toBlock.length ? Q.btn('Заблокировать партии (' + plan.toBlock.length + ')', function () { var c = M.claims.filter(function (x) { return x.prodNo === t.seed; })[0]; blockDialog(host, M, t, c ? 'Рекламация ' + c.no + ', ' + c.cust : 'Подозрение на качество', c && c.no); }, 'q-primary q-danger') : null,
            Q.btn('Выгрузить CSV', function () { Q.download('tsepochka-' + (t.seed || t.suspects[0]) + '.csv', C.csv(t.ships, [{ t: 'Отгрузка', k: 'no' }, { t: 'Партия продукции', k: 'prodNo' }, { t: 'Покупатель', k: 'cust' }, { t: 'Дата', v: function (s) { return C.fmtD(s.date); } }, { t: 'Штук', k: 'qty' }])); })]));
        if (after.length) host.appendChild(Q.el('div', { 'class': 'q-warnbox q-e', html: '<b>Отгружено после блокировки: ' + after.length + '</b> - ' + after.map(function (s) { return Q.esc(s.no) + ' ' + C.fmtDM(s.date) + ' ' + Q.esc(s.cust); }).join('; ') + '. Остановите отгрузку на складе.' }));
        var lane1 = Q.el('div', { 'class': 'q-lane' }, [Q.el('h3', { text: '1. Поставщики' })]), lane2 = Q.el('div', { 'class': 'q-lane' }, [Q.el('h3', { text: '2. Партии сырья' })]), lane3 = Q.el('div', { 'class': 'q-lane' }, [Q.el('h3', { text: '3. Партии продукции' })]), lane4 = Q.el('div', { 'class': 'q-lane' }, [Q.el('h3', { text: '4. Отгрузки покупателям' })]);
        Object.keys(t.sups).forEach(function (s) { var sus = t.sups[s].some(function (r) { return t.suspects.indexOf(r) >= 0; }); lane1.appendChild(node(sus ? 'q-node-sus' : '', '<b>' + Q.esc(s) + '</b><small>' + t.sups[s].length + ' парт. в цепочке</small>')); });
        rawList.forEach(function (r) {
            var x = M.I.rawBy[r], sus = t.suspects.indexOf(r) >= 0, acts = [];
            var cb = Q.el('input', { type: 'checkbox', 'aria-label': 'Под подозрением ' + r }); cb.checked = sus; cb.onchange = function () { st.sus = cb.checked ? st.sus.concat(r) : st.sus.filter(function (y) { return y !== r; }); render(host, M); };
            acts.push(Q.el('label', { 'class': 'q-chk' }, [cb, Q.el('span', { text: 'под подозрением' })]));
            if ((x.state === 'Карантин') && Q.canWrite('Партия сырья') && (Q.isAdmin() || Q.roleIs(/директор|инженер/i))) acts.push(Q.btn('Снять блокировку', function () { release(host, M, r, 'raw'); }, 'q-small'));
            lane2.appendChild(node(sus ? 'q-node-sus' : x.state === 'Годна' || x.state === 'Использована' ? '' : 'q-node-bad', '<b>' + Q.esc(r) + '</b> ' + Q.stateBadge(x.state) + '<small>' + Q.esc(x.mat) + ', ' + C.fmtDM(x.date) + ', ' + x.kg + ' кг</small>' + (x.blockDate !== null ? '<small>заблокирована ' + C.fmtDM(x.blockDate) + ': ' + Q.esc(x.blockWhy) + '</small>' : ''), acts));
        });
        if (!rawList.length) lane2.appendChild(Q.el('p', { 'class': 'q-muted', text: 'Расход сырья для этой партии не найден.' }));
        t.prods.forEach(function (p) {
            var x = M.I.prodBy[p], seed = p === t.seed, sh = (M.I.shipsOf[p] || []).length, acts = [];
            if (x.state === 'Карантин' && Q.canWrite('Партия продукции') && (Q.isAdmin() || Q.roleIs(/директор|инженер/i))) acts.push(Q.btn('Снять блокировку', function () { release(host, M, p, 'prod'); }, 'q-small'));
            lane3.appendChild(node(seed ? 'q-node-seed' : x.state === 'Карантин' ? 'q-node-bad' : '', '<b>' + Q.esc(p) + '</b> ' + Q.stateBadge(x.state) + (seed ? ' ' + Q.badge('партия рекламации', 'info') : '') + '<small>' + Q.esc(x.name) + '</small><small>выпуск ' + C.fmtDM(x.date) + ', ' + Q.esc(x.line) + ', ' + x.qty + ' шт, отгрузок ' + sh + '</small>' + (x.blockDate !== null ? '<small>заблокирована ' + C.fmtDM(x.blockDate) + ': ' + Q.esc(x.blockWhy) + '</small>' : ''), acts));
        });
        var by = {}; t.ships.forEach(function (s) { (by[s.cust] = by[s.cust] || []).push(s); });
        Object.keys(by).sort(function (a, b) { return t.custs[b] - t.custs[a]; }).forEach(function (cu) {
            lane4.appendChild(node('', '<b>' + Q.esc(cu) + '</b><small>' + by[cu].length + ' отгр., ' + t.custs[cu] + ' шт</small>' + by[cu].map(function (s) { var late = M.I.prodBy[s.prodNo].blockDate !== null && s.date > M.I.prodBy[s.prodNo].blockDate; return '<small class="' + (late ? 'q-red' : '') + '">' + C.fmtDM(s.date) + ' ' + Q.esc(s.prodNo) + ', ' + s.qty + ' шт' + (late ? ' - после блокировки' : '') + '</small>'; }).join('')));
        });
        if (!t.ships.length) lane4.appendChild(Q.el('p', { 'class': 'q-muted', text: 'Отгрузок нет.' }));
        host.appendChild(Q.el('div', { 'class': 'q-lanes' }, [lane1, lane2, lane3, lane4]));
    }
    Q.mount(render);
})();
