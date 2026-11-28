/* Сверка с учётом: значения форм против ОСВ из 1С и добавок, счета без привязки, решения по добавкам. */
(function () {
    'use strict';
    var P = window.Xb, C = P.core, N = C.fmtN;
    function again() { P.resetModel(); render(); }
    function fail(e) { P.toast(e.message || e, true); }
    function hint(r) {
        var a = r.acct || {}; if (a.pending && Math.abs(r.gap - a.pending) <= 1) return 'В форме учтена добавка ' + N(a.pending) + ', она ещё на согласовании и в учёт не входит';
        var d = r.valDate; return 'В ОСВ другие числа, чем при выгрузке' + (d ? ' ' + C.fmtD(d) : '') + ': после неё в учёте появились проводки';
    }
    function decide(M, period, c, state) {
        var ops = [{ op: 'set', id: c.id, fields: { 'Состояние корректировки': state } }];
        P.withLog(ops, period, 'Добавка к ' + c.code + ' на ' + N(c.amount) + ': ' + state.toLowerCase() + ' (' + P.myName(M) + ')');
        P.batch(ops).then(function () { P.toast('Добавка: ' + state.toLowerCase()); again(); }).catch(fail);
    }
    function bindModal(M, period, o) {
        var sel = P.select(M.inds.filter(function (i) { return !i.formula; }).map(function (i) { return [i.code, i.code + ' ' + i.name]; }), '');
        sel.insertBefore(P.el('option', { value: '', text: 'Выберите показатель' }), sel.firstChild); sel.value = '';
        var sign = P.select([['1', 'плюс'], ['-1', 'минус']], '1');
        P.modal('Привязать счёт ' + o.acc, P.el('div', {}, [P.el('p', { 'class': 'xb-sub', text: o.name + ': ' + N(Math.round(o.saldo / 1000)) + ' тыс. руб. Привязка действует для всех периодов.' }), P.field('Показатель', sel), P.field('Знак', sign)]),
        [{ text: 'Отмена' }, { text: 'Привязать', cls: 'xb-primary', fn: function (close, btn) {
            if (!sel.value) { P.toast('Выберите показатель', true); return false; }
            var ind = M.indBy[sel.value], ops = [{ op: 'new', id: 'Привязка счёта', up: 1, fields: { 'Привязка счёта': ind.code + ' <- ' + o.acc, 'Показатель формы': ind.key, 'Номер счёта': o.acc, 'Знак привязки': C.num(sign.value) } }];
            P.withLog(ops, period, 'Счёт ' + o.acc + ' привязан к ' + ind.code); btn.disabled = true;
            P.batch(ops).then(function () { close(); P.toast('Счёт привязан'); again(); }).catch(function (e) { btn.disabled = false; fail(e); }); return false;
        } }]);
    }
    function render() {
        P.mount(function (host, M) {
            var period = P.period(M), A = P.analyze(M, period), gaps = A.recon.filter(function (r) { return r.status === 'gap'; }), pending = A.corrs.filter(function (c) { return c.state === 'На согласовании'; });
            var manager = P.isManager();
            gaps.forEach(function (r) { var vr = (M.valRow[period.name] || {})[r.code]; r.valDate = vr ? vr.dated : null; });
            P.head('Сверка с учётом', 'Значение в форме против ОСВ из 1С плюс принятые добавки. Разрыв значит: форму выгрузили раньше, чем поправили учёт, или в неё внесли число вручную.').forEach(function (e) { host.appendChild(e); });
            host.appendChild(P.periodBar(M, period));
            host.appendChild(P.el('div', { 'class': 'xb-kpis' }, [P.kpi('Разрывов', gaps.length, 'показатели, где форма не равна учёту', gaps.length ? 'bad' : 'good'), P.kpi('Счетов без привязки', A.unmapped.length, 'есть сальдо, но ни один показатель его не берёт', A.unmapped.length ? 'warn' : 'good'),
                P.kpi('Добавок на согласовании', pending.length, pending.length ? 'на ' + N(pending.reduce(function (s, c) { return s + c.amount; }, 0)) + ' тыс. руб.' : '', pending.length ? 'warn' : 'good'), P.kpi('Строк ОСВ', A.osv.length, 'загружено из 1С за период')]));
            host.appendChild(P.el('h2', { text: 'Расхождения формы с учётом' }));
            var acts = [];
            if (manager && gaps.length) acts.push(P.btn('Принять из учёта все (' + gaps.length + ')', function () { P.acceptFromBook(M, period, A, gaps).then(function () { P.toast('Значения приняты из учёта, итоги пересчитаны. Перепроверьте на экране «Готовность»'); again(); }).catch(fail); }, 'xb-primary'));
            if (acts.length) host.appendChild(P.el('div', { 'class': 'xb-acts' }, acts));
            host.appendChild(P.table([
                { t: 'Показатель', html: function (r) { return '<span class="xb-code">' + P.esc(r.code) + '</span> ' + P.esc(r.ind.name); } }, { t: 'В форме', num: true, html: function (r) { return N(r.value); } }, { t: 'По учёту', num: true, html: function (r) { return N(r.book); } },
                { t: 'Разрыв', num: true, html: function (r) { return '<b class="xb-neg">' + C.fmtSigned(r.gap) + '</b>'; } }, { t: 'Вероятная причина', html: function (r) { return P.esc(hint(r)); } }, { t: 'Счета', html: function (r) { return '<small class="xb-muted">' + P.esc(r.acct.accounts.map(function (x) { return x.acc; }).join(', ')) + '</small>'; } },
                { t: '', node: function (r) { return manager ? P.btn('Принять из учёта', function () { P.acceptFromBook(M, period, A, [r]).then(function () { P.toast('Значение принято из учёта'); again(); }).catch(fail); }, 'xb-small') : document.createTextNode(''); } }], gaps, { empty: 'Расхождений нет: все показатели с привязкой равны учёту.' }));
            host.appendChild(P.el('h2', { text: 'Добавки к учёту' }));
            host.appendChild(P.table([{ t: 'Показатель', html: function (c) { return '<span class="xb-code">' + P.esc(c.code) + '</span>'; } }, { t: 'Сумма, тыс. руб.', num: true, html: function (c) { return C.fmtSigned(c.amount); } }, { t: 'Обоснование', k: 'why' }, { t: 'Автор', k: 'author' }, { t: 'Состояние', html: function (c) { return P.stateBadge(c.state); } },
                { t: '', node: function (c) {
                    var d = P.el('div', { 'class': 'xb-acts' });
                    if (manager && c.state === 'На согласовании' && P.canWrite('Ручная корректировка')) { d.appendChild(P.btn('Принять', function () { decide(M, period, c, 'Принята'); }, 'xb-small')); d.appendChild(P.btn('Отклонить', function () { decide(M, period, c, 'Отклонена'); }, 'xb-small xb-danger')); }
                    return d; } }], A.corrs, { empty: 'Добавок за период нет.' }));
            if (pending.length) host.appendChild(P.el('div', { 'class': 'xb-note', text: 'Если принять добавку без встречной проводки, сверка с учётом сойдётся, а баланс - нет: добавка меняет одну сторону. Отклоните её и примите значение из учёта, если подтверждения нет.' }));
            host.appendChild(P.el('h2', { text: 'Счета без привязки к показателям' }));
            host.appendChild(P.table([{ t: 'Счёт', html: function (o) { return '<span class="xb-code">' + P.esc(o.acc) + '</span>'; } }, { t: 'Название', k: 'name' }, { t: 'Сальдо, тыс. руб.', num: true, html: function (o) { return N(Math.round(o.saldo / 1000)); } }, { t: 'Бухгалтер', k: 'login' },
                { t: '', node: function (o) { return manager && P.canWrite('Привязка счёта') ? P.btn('Привязать', function () { bindModal(M, period, o); }, 'xb-small') : document.createTextNode(''); } }], A.unmapped, { empty: 'Все счета с сальдо привязаны.' }));
            host.appendChild(P.optNote('Загрузка ОСВ из 1С и Excel-добавок файлом - опция: подключим в день обращения. В демо ОСВ уже загружена, привязка счетов к показателям лежит в таблице «Привязка счёта».'));
        });
    }
    window.addEventListener('hashchange', render);
    render();
})();
