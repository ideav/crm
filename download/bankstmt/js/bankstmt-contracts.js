/* Разнесение банковских выписок: экран «Договоры» - реестр с согласованием по ступеням (ступени - настройка), привязка платежей, платежи без договора. */
(function () {
    'use strict';
    var P = window.Bk, C = P.core, K = P.calc;
    var st = { tab: 'all' };
    var KIND = { 'Согласован': 'good', 'Подписан': 'good', 'На согласовании': 'warn', 'Черновик': 'muted', 'Отклонён': 'bad' };

    function journalOf(M, num) { return M.journal.filter(function (j) { return j.contract === num; }); }
    function stageInfo(M, c) {
        var j = journalOf(M, c.num), act = c.status === 'На согласовании' ? j.filter(function (x) { return x.order === c.cur; })[0] || null : null;
        return { j: j, act: act };
    }
    function reload(host) { P.reload(function (M2) { render(host, M2); }); }
    function decide(M, host, c, step, decision) {
        var cm = P.input('text', '', { placeholder: decision === 'Отклонено' ? 'Причина отказа (обязательно)' : 'Комментарий (необязательно)' }), err = P.el('div', { 'class': 'bk-warnbox bk-e', style: 'display:none' });
        P.modal((decision === 'Согласовано' ? 'Согласовать: ' : 'Отклонить: ') + c.num, P.el('div', {}, [P.el('p', { text: c.cp + ', ' + P.rub(c.sum) + '. Ступень «' + step.stage + '».' }), P.field('Комментарий', cm), err]),
            [{ text: 'Отмена' }, { text: decision === 'Согласовано' ? 'Согласовать' : 'Отклонить', cls: decision === 'Согласовано' ? 'bk-primary' : 'bk-danger', fn: function (close, bt) {
                var e = K.decisionError(step, c, P.ctx.user, cm.value, decision); if (e) { err.style.display = ''; err.textContent = e; return false; }
                bt.disabled = true; var aft = K.afterDecision(c, step, decision), status = aft.status;
                var ops = [{ op: 'set', id: step.id, fields: { 'Решение': decision, 'Дата решения': P.DEMO_TODAY, 'Комментарий согласования': cm.value.trim() } }];
                ops.push({ op: 'set', id: c.id, fields: { 'Статус договора': status, 'Ступень в работе': aft.cur, 'Дата согласования': status === 'Согласован' ? P.DEMO_TODAY : '' } });
                P.batch(ops).then(function () { close(); P.toast(status === 'Согласован' ? 'Договор ' + c.num + ' согласован: платежи по нему разблокированы' : status === 'Отклонён' ? 'Договор отклонён' : 'Ступень пройдена'); reload(host); }).catch(function (x) { bt.disabled = false; err.style.display = ''; err.textContent = x.message; }); return false; } }]);
    }
    function send(M, host, c) {
        var route = K.stageRoute(c.sum, M.stages);
        if (!route.length) { P.toast('Нет включённых ступеней для суммы ' + P.rub(c.sum) + '. Включите их в настройках.', true); return; }
        P.modal('Отправить на согласование', P.el('div', {}, [P.el('p', { text: c.num + ', ' + c.cp + ', ' + P.rub(c.sum) + '. Маршрут по сумме:' }), P.el('ol', {}, route.map(function (s) { return P.el('li', { text: s.name + ' - ' + s.who }); })),
            P.el('p', { 'class': 'bk-muted', text: 'Пока договор не согласован, платежи по нему блокируются (настройка «Блокировать платёж по несогласованному договору»).' })]),
        [{ text: 'Отмена' }, { text: 'Отправить', cls: 'bk-primary', fn: function (close, bt) {
            bt.disabled = true; var ops = route.map(function (s) { return { op: 'new', id: 'Согласование договора', up: 1, fields: { 'Согласование договора': c.num + ' · ' + s.name, 'Договор': c.num, 'Ступень согласования': s.name, 'Порядок согласования': s.order, 'Согласующий': s.who, 'Логин согласующего': s.login, 'Логин ответственного': c.login } }; });
            ops.push({ op: 'set', id: c.id, fields: { 'Статус договора': 'На согласовании', 'Отправлен на согласование': P.DEMO_TODAY, 'Маршрут согласования': route.map(function (s) { return s.order; }).join(','), 'Ступень в работе': route[0].order } });
            P.batch(ops).then(function () { close(); P.toast('Отправлено: ' + route.length + ' ' + (route.length === 1 ? 'ступень' : 'ступени')); reload(host); }).catch(function (e) { bt.disabled = false; P.toast(e.message, true); }); return false; } }]);
    }
    function newDialog(M, host) {
        var mine = M.contracts.filter(function (x) { return x.login === P.ctx.user; })[0], no = P.input('text', '', { placeholder: 'Д-2026-130' }), cp = P.select([['', '- выберите -']].concat(M.cps.map(function (x) { return [x.name, x.name]; }).sort(function (a, b) { return a[0].localeCompare(b[0]); })), ''), sub = P.input('text', ''), sum = P.input('number', ''), dir = P.select(['Покупка', 'Продажа'], 'Покупка'), err = P.el('div', { 'class': 'bk-warnbox bk-e', style: 'display:none' });
        P.modal('Новый договор', P.el('div', {}, [P.el('div', { 'class': 'bk-grid2' }, [P.field('Номер', no), P.field('Контрагент', cp), P.field('Предмет', sub), P.field('Сумма, ₽', sum), P.field('Направление', dir)]), err]), [{ text: 'Отмена' }, { text: 'Создать черновик', cls: 'bk-primary', fn: function (close, bt) {
            var n = no.value.trim(), msg = !n ? 'Введите номер' : M.contractBy[n] ? 'Договор с таким номером уже есть' : !cp.value ? 'Выберите контрагента' : !(C.num(sum.value) > 0) ? 'Введите сумму' : ''; if (msg) { err.style.display = ''; err.textContent = msg; return false; }
            bt.disabled = true; P.batch([{ op: 'new', id: 'Договор', up: 1, fields: { 'Договор': n, 'Контрагент': cp.value, 'Предмет договора': sub.value.trim(), 'Сумма договора': C.num(sum.value), 'Дата договора': P.DEMO_TODAY, 'Статус договора': 'Черновик', 'Направление договора': dir.value, 'Ответственный': mine ? mine.resp : P.ctx.user, 'Логин ответственного': P.ctx.user } }])
                .then(function () { close(); P.toast('Черновик создан'); reload(host); }).catch(function (e) { bt.disabled = false; err.style.display = ''; err.textContent = e.message; }); return false; } }]);
    }
    function card(M, host, c) {
        var si = stageInfo(M, c), pay = K.contractPayments(c, M.rows), days = K.daysWaiting(c, M.today), mineStep = si.act && si.act.login === P.ctx.user ? si.act : null; /* текущая ступень по договору */
        var tl = si.j.slice().sort(function (a, b) { return a.order - b.order; }).map(function (j) {
            var cls = j.decision === 'Согласовано' ? 'good' : j.decision === 'Отклонено' ? 'bad' : si.act && si.act.id === j.id ? 'warn' : 'muted';
            return P.el('li', { html: P.badge(j.decision === 'Ждёт' && si.act && si.act.id === j.id ? 'Сейчас здесь' : j.decision, cls) + ' <b>' + P.esc(j.stage) + '</b>, ' + P.esc(j.who) + (j.date ? ' · ' + C.fmtD(j.date) : '') + (j.comment ? '<br><small class="bk-muted">' + P.esc(j.comment) + '</small>' : '') });
        });
        var body = P.el('div', {}, [P.el('p', { html: P.badge(c.status, KIND[c.status] || 'muted') + ' ' + P.esc(c.cp) + ' · ' + P.esc(c.subject) }), P.el('dl', { 'class': 'bk-dl' }, [['Сумма', P.rub(c.sum)], ['Дата договора', C.fmtD(c.date)], ['Ответственный', c.resp], ['Направление', c.dir], ['На согласовании с', c.sent ? C.fmtD(c.sent) + (days ? ' (' + C.plural(days, 'день', 'дня', 'дней') + ')' : '') : '-']].map(function (x) { return [P.el('dt', { text: x[0] }), P.el('dd', { text: x[1] })]; }).reduce(function (a, b) { return a.concat(b); }, [])),
            tl.length ? P.el('div', {}, [P.el('h4', { text: 'Журнал согласования' }), P.el('ul', { 'class': 'bk-timeline' }, tl)]) : P.el('p', { 'class': 'bk-muted', text: 'Согласование не запускалось.' }),
            P.el('h4', { text: 'Платежи по договору' })]);
        if (pay.count || pay.blockedCount) {
            body.appendChild(P.el('p', { html: 'Разнесено платежей: <b>' + pay.count + '</b>, оплачено ' + P.rub(pay.paid) + ', получено ' + P.rub(pay.received) + (pay.before ? '<br><span class="bk-why">Ушло до согласования: ' + P.rub(pay.before) + ' (' + pay.beforeCount + ')</span>' : '') + (pay.blockedCount ? '<br><span class="bk-why">Заблокировано в очереди: ' + P.rub(pay.blocked) + ' (' + pay.blockedCount + ')</span>' : '') }));
            body.appendChild(P.table([{ t: 'Дата', html: function (r) { return C.fmtDM(r.date); } }, { t: 'Платёж', html: function (r) { return P.esc(r.cpName) + '<br>' + P.rowSub(r); } }, { t: 'Сумма', num: true, html: P.sumHtml }, { t: 'Статус', html: function (r) { return P.statusBadge(r.status); } }],
                M.rows.filter(function (r) { return r.contract === c.num; }).slice(0, 6)));
        } else body.appendChild(P.el('p', { 'class': 'bk-muted', text: P.canRead('Строка выписки') ? 'Платежей по договору пока нет.' : 'Платежи вам не показываются.' }));
        var btns = [{ text: 'Закрыть' }], canC = P.canWrite('Договор'), mineC = c.login === P.ctx.user || P.ctx.role === 'Финансовый директор';
        if (mineStep) { btns.push({ text: 'Отклонить', cls: 'bk-danger', fn: function () { decide(M, host, c, mineStep, 'Отклонено'); } }); btns.push({ text: 'Согласовать', cls: 'bk-primary', fn: function () { decide(M, host, c, mineStep, 'Согласовано'); } }); }
        if (c.status === 'Черновик' && canC && mineC && P.canWrite('Согласование договора')) btns.push({ text: 'Отправить на согласование', cls: 'bk-primary', fn: function () { send(M, host, c); } });
        P.modal('Договор ' + c.num, body, btns, true);
    }
    function render(host, M) {
        host.innerHTML = '';
        P.head('Договоры и согласование', 'Договор до платежа: статус и ступень согласования видны в одном месте, платежи по несогласованному договору блокируются. Ступени и пороги по сумме - в настройках. Дата демо ' + C.fmtD(M.today) + '.').forEach(function (e) { host.appendChild(e); });
        var list = M.contracts, warn = M.params.warn, onAp = list.filter(function (c) { return c.status === 'На согласовании'; }), stuck = onAp.filter(function (c) { return K.daysWaiting(c, M.today) > warn; });
        var nc = K.noContract(M.rows, M.ddsBy, M.contractBy), blocked = M.rows.filter(function (r) { return r.status === 'Заблокировано'; }), bsum = 0; blocked.forEach(function (r) { bsum += r.sum; });
        var nrows = blocked.concat(nc.filter(function (r) { return r.status !== 'Заблокировано'; }));
        host.appendChild(P.el('div', { 'class': 'bk-kpis' }, [P.kpi('Договоров', String(list.length), 'в реестре'), P.kpi('На согласовании', String(onAp.length), stuck.length ? 'дольше ' + C.plural(warn, 'дня', 'дней', 'дней') + ': ' + stuck.length : 'в срок', stuck.length ? 'bad' : 'good'),
            P.kpi('Платежей заблокировано', String(blocked.length), blocked.length ? P.rub(bsum) + ' ждут договора' : 'нет', blocked.length ? 'bad' : 'good'), P.kpi('Платежей без договора', String(nrows.length), 'списания, где договор не согласован или не указан', nrows.length ? 'warn' : 'good')]));
        var mine = M.journal.filter(function (j) { var c = M.contractBy[j.contract]; return c && c.status === 'На согласовании' && c.cur === j.order && j.login === P.ctx.user; });
        if (mine.length) { host.appendChild(P.el('h2', { text: 'Ждут вашего решения (' + mine.length + ')' })); mine.forEach(function (j) { var c = M.contractBy[j.contract]; host.appendChild(P.el('div', { 'class': 'bk-card bk-card-hl' }, [P.el('div', { 'class': 'bk-card-h' }, [P.el('span', { html: '<b>' + P.esc(c.num) + '</b> ' + P.esc(c.cp) }), P.el('span', { 'class': 'bk-card-sum', text: P.rub(c.sum) })]), P.el('div', { 'class': 'bk-muted', text: c.subject + ' · ступень «' + j.stage + '» · ' + C.plural(K.daysWaiting(c, M.today), 'день', 'дня', 'дней') + ' на согласовании' }), P.el('div', { 'class': 'bk-acts' }, [P.btn('Согласовать', function () { decide(M, host, c, j, 'Согласовано'); }, 'bk-primary'), P.btn('Отклонить', function () { decide(M, host, c, j, 'Отклонено'); }, 'bk-danger'), P.btn('Открыть', function () { card(M, host, c); }, 'bk-small')])])); }); }
        var cnt = { all: list.length, 'На согласовании': onAp.length, ok: list.filter(function (c) { return c.status === 'Согласован' || c.status === 'Подписан'; }).length, 'Черновик': list.filter(function (c) { return c.status === 'Черновик'; }).length, 'Отклонён': list.filter(function (c) { return c.status === 'Отклонён'; }).length };
        var tabs = [['all', 'Все', cnt.all], ['На согласовании', 'На согласовании', cnt['На согласовании']], ['ok', 'Согласованы и подписаны', cnt.ok], ['Черновик', 'Черновики', cnt['Черновик']], ['Отклонён', 'Отклонены', cnt['Отклонён']]];
        if (P.canRead('Строка выписки')) tabs.push(['nocontract', 'Платежи без договора', nrows.length]);
        var bar = P.el('div', { 'class': 'bk-bar' }); if (P.canWrite('Договор') && P.canWrite('Согласование договора') && P.ctx.role !== 'Согласующий договоров') bar.appendChild(P.btn('Новый договор', function () { newDialog(M, host); }, 'bk-primary')); if (bar.childNodes.length) host.appendChild(bar);
        host.appendChild(P.tabs(tabs, st.tab, function (k) { st.tab = k; render(host, M); }));
        if (st.tab === 'nocontract') {
            var rows = nrows;
            host.appendChild(P.table([{ t: 'Дата', html: function (r) { return C.fmtDM(r.date); } }, { t: 'Платёж', html: function (r) { return '<b>' + P.esc(r.cpName) + '</b><br>' + P.rowSub(r); } }, { t: 'Сумма', num: true, html: P.sumHtml }, { t: 'Статус', html: function (r) { return P.statusBadge(r.status); } },
                { t: 'Договор', html: function (r) { var c = M.contractBy[r.contract]; return r.contract ? P.esc(r.contract) + '<br><small class="bk-why">' + P.esc(c ? c.status : '') + '</small>' : '<span class="bk-why">не указан</span>'; } }], rows, { onrow: function (r) { var c = M.contractBy[r.contract]; if (c) card(M, host, c); }, empty: 'Нет платежей без договора' }));
            return;
        }
        var shown = list.filter(function (c) { return st.tab === 'all' || (st.tab === 'ok' ? c.status === 'Согласован' || c.status === 'Подписан' : c.status === st.tab); }).sort(function (a, b) { return (b.status === 'На согласовании') - (a.status === 'На согласовании') || K.daysWaiting(b, M.today) - K.daysWaiting(a, M.today) || b.date - a.date; });
        host.appendChild(P.table([{ t: 'Договор', html: function (c) { return '<b>' + P.esc(c.num) + '</b><br><small class="bk-muted">' + P.esc(c.cp) + '</small>'; } }, { t: 'Предмет', k: 'subject' }, { t: 'Сумма, ₽', num: true, html: function (c) { return C.money(c.sum); } }, { t: 'Статус', html: function (c) { return P.badge(c.status, KIND[c.status] || 'muted'); } },
            { t: 'Ступень', html: function (c) { var a = M.stages.filter(function (x) { return x.order === c.cur; })[0]; return c.status === 'На согласовании' && a ? '<b>' + P.esc(a.name) + '</b><br><small class="bk-muted">' + P.esc(a.who) + '</small>' : '<span class="bk-muted">-</span>'; } },
            { t: 'Дней', num: true, html: function (c) { var d = K.daysWaiting(c, M.today); return d ? '<b class="' + (d > warn ? 'bk-red' : '') + '">' + d + '</b>' : ''; } },
            { t: 'Платежи', html: function (c) { var p = K.contractPayments(c, M.rows); if (!p.count && !p.blockedCount) return '<span class="bk-muted">-</span>'; return (p.count ? P.esc(P.rub(p.paid + p.received)) : '') + (p.before ? '<br><small class="bk-why">до согласования ' + P.esc(P.rub(p.before)) + '</small>' : '') + (p.blockedCount ? '<br><small class="bk-why">заблокировано ' + P.esc(P.rub(p.blocked)) + '</small>' : ''); } }], shown,
            { onrow: function (c) { card(M, host, c); }, rowCls: function (c) { return c.status === 'На согласовании' && K.daysWaiting(c, M.today) > warn ? 'bk-r-red' : ''; } }));
        var open = P.hash().c; if (open && M.contractBy[open] && !render.opened) { render.opened = 1; card(M, host, M.contractBy[open]); }
    }
    P.mount(render);
})();
