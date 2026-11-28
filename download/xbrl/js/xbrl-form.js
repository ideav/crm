/* Формы и показатели: значение, учёт, разрыв, источник у каждого числа; правка значения, добавка с обоснованием, пересчёт итогов. */
(function () {
    'use strict';
    var P = window.Xb, C = P.core, N = C.fmtN;
    function again() { P.resetModel(); render(); }
    function fail(e) { P.toast(e.message || e, true); }
    function addCorrection(M, period, ind) {
        var sum = P.input('number', '', { step: '1' }), why = P.input('textarea', '', { rows: 3 }), err = P.el('div', { 'class': 'xb-warnbox xb-e', style: 'display:none' });
        P.modal('Добавка к ' + ind.code, P.el('div', {}, [P.el('p', { 'class': 'xb-sub', text: ind.name + ', ' + period.name + '. Добавка уходит на согласование и в учёт не входит, пока её не примет главный бухгалтер.' }),
            P.field('Сумма, тыс. руб. (минус - уменьшить)', sum), P.field('Обоснование', why, 'Основание, документ, кто подтвердил: от 10 знаков'), err]),
        [{ text: 'Отмена' }, { text: 'Отправить на согласование', cls: 'xb-primary', fn: function (close, btn) {
            var n = C.num(sum.value), msg = !sum.value || n === 0 ? 'Введите сумму, не равную нулю' : why.value.trim().length < 10 ? 'Обоснование от 10 знаков: оно нужно аудитору' : '';
            if (msg) { err.textContent = msg; err.style.display = ''; return false; }
            var ops = [{ op: 'new', id: 'Ручная корректировка', up: 1, fields: { 'Ручная корректировка': ('К-' + ind.code + ' ' + P.when().slice(11, 19)), 'Отчётный период': period.name, 'Показатель формы': ind.key, 'Сумма корректировки, тыс. руб': n, 'Обоснование корректировки': why.value.trim(), 'Автор корректировки': P.myName(M), 'Логин автора корректировки': P.ctx.user, 'Состояние корректировки': 'На согласовании' } }];
            P.withLog(ops, period, 'Добавка к ' + ind.code + ' на ' + N(n) + ' отправлена на согласование: ' + why.value.trim());
            btn.disabled = true; P.batch(ops).then(function () { close(); P.toast('Добавка отправлена на согласование'); again(); }).catch(function (e) { btn.disabled = false; fail(e); }); return false;
        } }]);
    }
    function editValue(M, period, ind, row) {
        var inp = P.input('number', row.v, { step: '1' }), why = P.input('textarea', '', { rows: 2 }), err = P.el('div', { 'class': 'xb-warnbox xb-e', style: 'display:none' });
        P.modal('Изменить ' + ind.code, P.el('div', {}, [P.el('p', { 'class': 'xb-sub', text: 'Значение, которое уйдёт в форму. Причину запишем в журнал.' }), P.field('Новое значение, ' + ind.unit, inp), P.field('Причина', why, 'от 10 знаков'), err]),
        [{ text: 'Отмена' }, { text: 'Сохранить', cls: 'xb-primary', fn: function (close, btn) {
            if (why.value.trim().length < 10 || inp.value === '') { err.textContent = 'Введите значение и причину (от 10 знаков)'; err.style.display = ''; return false; }
            var ops = [{ op: 'set', id: row.id, fields: { 'Значение в форме, тыс. руб': C.num(inp.value), 'Источник значения': 'вручную', 'Дата загрузки значения': C.fmtD(M.today) } }];
            P.withLog(ops, period, ind.code + ': значение ' + N(row.v) + ' заменено на ' + N(C.num(inp.value)) + ' вручную - ' + why.value.trim());
            btn.disabled = true; P.batch(ops).then(function () { close(); P.toast('Значение изменено: пересчитайте итоги и перепроверьте'); again(); }).catch(function (e) { btn.disabled = false; fail(e); }); return false;
        } }]);
    }
    function indModal(M, period, A, ind, rec) {
        var row = (M.valRow[period.name] || {})[ind.code], rules = A.run.results.filter(function (x) { return P.leafCodes(M, x.rule).indexOf(ind.code) >= 0 || C.codesOf(x.rule.left).concat(C.codesOf(x.rule.right)).indexOf(ind.code) >= 0; });
        var vals = {}; M.periods.forEach(function (p) { vals[p.id] = P.vmap(M, p); });
        var tr = C.trend(ind.code, M.periods, vals);
        var corr = A.corrs.filter(function (c) { return c.code === ind.code; });
        var acts = [];
        if (P.isManager() && row && rec && rec.status === 'gap') acts.push(P.btn('Принять значение из учёта', function () { P.acceptFromBook(M, period, A, [rec]).then(function () { P.toast('Значение принято из учёта, итоги пересчитаны'); again(); }).catch(fail); }, 'xb-primary'));
        if (P.isManager() && row && !ind.formula) acts.push(P.btn('Изменить вручную', function () { editValue(M, period, ind, row); }));
        if (P.canWrite('Ручная корректировка') && !ind.formula) acts.push(P.btn('Добавить корректировку', function () { addCorrection(M, period, ind); }));
        var body = P.el('div', {}, [
            P.el('p', { 'class': 'xb-why', html: P.sourceHtml(M, A, ind.code) }),
            row ? P.el('p', { 'class': 'xb-muted', text: 'Источник значения: ' + row.src + (row.dated ? ', загружено ' + C.fmtD(row.dated) : '') + '. Ответственный: ' + ind.resp + '.' }) : null,
            P.el('h3', { text: 'Динамика по периодам' }),
            P.el('div', { html: P.spark(tr.map(function (t) { return t.v; }), 160, 34) + ' ' + tr.map(function (t) { return '<span class="xb-muted">' + P.esc(t.period.name) + ':</span> ' + (t.v === null ? '-' : N(t.v)); }).join(' &nbsp; ') }),
            P.el('h3', { text: 'Правила, в которых участвует' }),
            rules.length ? P.el('ul', { 'class': 'xb-ul' }, rules.map(function (x) { return P.el('li', { html: '<span class="xb-sev ' + (x.status === 'fail' ? (x.rule.severity === 'Предупреждение' ? 'xb-sev-w' : '') : 'xb-sev-ok') + '"></span><span class="xb-code">' + P.esc(x.rule.code) + '</span> ' + P.esc(x.rule.name) + (x.status === 'fail' ? ' - <b>не сходится</b>' : x.status === 'skip' ? ' - не проверено: ' + P.esc(x.note) : '') }); })) : P.el('p', { 'class': 'xb-muted', text: 'Правил нет.' }),
            corr.length ? P.el('h3', { text: 'Добавки к учёту' }) : null,
            corr.length ? P.el('ul', { 'class': 'xb-ul' }, corr.map(function (c) { return P.el('li', { html: P.stateBadge(c.state) + ' ' + C.fmtSigned(c.amount) + ' тыс. - ' + P.esc(c.why) + ' <span class="xb-muted">(' + P.esc(c.author) + ')</span>' }); })) : null]);
        P.modal(ind.code + ' ' + ind.name, body, [{ text: 'Закрыть' }].concat(acts.map(function (b) { return { text: b.textContent, cls: b.className.indexOf('xb-primary') >= 0 ? 'xb-primary' : '', fn: function (close) { close(); b.click(); return false; } }; })), true);
    }
    function render() {
        P.mount(function (host, M) {
            var period = P.period(M), A = P.analyze(M, period), hf = P.hash().f, form = M.formBy[hf] || M.forms[0];
            P.head('Формы и показатели', 'Значения за период, учётное значение по ОСВ, источник и проверки у каждого числа. Коды показателей и формы - демо.').forEach(function (e) { host.appendChild(e); });
            host.appendChild(P.periodBar(M, period));
            host.appendChild(P.tabs(M.forms.map(function (f) { return [f.name, f.code]; }), form.name, function (k) { location.hash = 'p=' + encodeURIComponent(period.name) + '&f=' + encodeURIComponent(k); }));
            var inds = M.inds.filter(function (i) { return i.form === form.name; }), recBy = {}; A.recon.forEach(function (r) { recBy[r.code] = r; });
            var failBy = {}; A.run.fails.forEach(function (f) { C.codesOf(f.rule.left).concat(C.codesOf(f.rule.right)).forEach(function (c) { (failBy[c] = failBy[c] || []).push(f); }); });
            var after = C.derive(M.inds.map(function (i) { return { code: i.code, formula: i.formula }; }), A.cur), stale = inds.filter(function (i) { return i.formula && after[i.code] !== A.cur[i.code]; });
            host.appendChild(P.el('p', { 'class': 'xb-muted', text: form.purpose + ' Версия набора: ' + form.tax + '. Ответственный: ' + form.resp + '.' }));
            var cols = [
                { t: 'Код', html: function (i) { return '<span class="xb-code">' + P.esc(i.code) + '</span>'; } }, { t: 'Показатель', html: function (i) { return P.esc(i.name) + (i.formula ? ' <small class="xb-muted">расчёт</small>' : ''); } },
                { t: 'В форме', num: true, html: function (i) { return A.cur[i.code] === undefined ? '-' : '<b>' + N(A.cur[i.code]) + '</b>'; } },
                { t: 'По учёту', num: true, html: function (i) { var r = recBy[i.code]; return r && r.book !== undefined ? N(r.book) : '<span class="xb-muted">-</span>'; } },
                { t: 'Разрыв', num: true, html: function (i) { var r = recBy[i.code]; return r && r.status === 'gap' ? '<span class="xb-neg">' + C.fmtSigned(r.gap) + '</span>' : r && r.status === 'ok' ? '<span class="xb-pos">0</span>' : ''; } },
                { t: 'К прошлому', num: true, html: function (i) { var a = A.cur[i.code], b = A.prev ? A.prev[i.code] : undefined; return a === undefined || b === undefined || b === 0 ? '' : (a - b >= 0 ? '+' : '') + (Math.round((a - b) / Math.abs(b) * 1000) / 10).toString().replace('.', ',') + '%'; } },
                { t: 'Источник', html: function (i) { var r = (M.valRow[period.name] || {})[i.code]; return r ? '<small class="xb-muted">' + P.esc(r.src) + '</small>' : ''; } },
                { t: 'Проверки', html: function (i) { var f = failBy[i.code] || []; return f.length ? f.map(function (x) { return '<span class="xb-code ' + (x.rule.severity === 'Предупреждение' ? '' : 'xb-red') + '">' + P.esc(x.rule.code) + '</span>'; }).join(' ') : '<span class="xb-pos">ок</span>'; } }];
            host.appendChild(P.table(cols, inds, { onrow: function (i) { indModal(M, period, A, i, recBy[i.code]); }, rowCls: function (i) { var r = recBy[i.code]; return (i.formula ? 'xb-r-calc ' : '') + (r && r.status === 'gap' ? 'xb-r-gap ' : '') + (failBy[i.code] ? 'xb-r-bad' : ''); } }));
            var acts = [];
            if (P.isManager() && stale.length) acts.push(P.btn('Пересчитать итоги (' + stale.length + ')', function () { P.recalcTotals(M, period, A).then(function () { P.toast('Итоги пересчитаны по формулам формы'); again(); }).catch(fail); }, 'xb-primary'));
            acts.push(P.btn('Выгрузить форму (CSV)', function () {
                P.download(form.code + '-' + period.name + '.csv', C.toCsv(inds, [{ t: 'Код', f: function (i) { return i.code; } }, { t: 'Показатель', f: function (i) { return i.name; } }, { t: 'Значение, ' + 'тыс. руб.', f: function (i) { return A.cur[i.code]; } }, { t: 'По учёту', f: function (i) { var r = recBy[i.code]; return r && r.book !== undefined ? r.book : ''; } }, { t: 'Источник', f: function (i) { var r = (M.valRow[period.name] || {})[i.code]; return r ? r.src : ''; } }]));
            }));
            host.appendChild(P.el('div', { 'class': 'xb-acts', style: 'margin-top:10px' }, acts));
            if (stale.length) host.appendChild(P.el('div', { 'class': 'xb-note', text: 'Итоги ' + stale.map(function (i) { return i.code; }).join(', ') + ' не равны сумме своих статей: пересчитайте.' }));
            if (hf && !M.formBy[hf]) host.appendChild(P.el('div', { 'class': 'xb-note', text: 'Такой формы нет, показана первая.' }));
            var hi = P.hash().i; if (hi && M.indBy[hi] && !P.shown) { P.shown = 1; indModal(M, period, A, M.indBy[hi], recBy[hi]); }
        });
    }
    window.addEventListener('hashchange', render);
    render();
})();
