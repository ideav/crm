/* Личный кабинет сотрудника: «Согласования». Руководитель подразделения согласует заявки своей команды и видит остатки отпусков; директор по персоналу - заявки своего шага маршрута. */
(function () {
    'use strict';
    var P = window.Staff, C = P.core, ST = C.ST;
    var st = { tab: 'wait' };

    function decide(M, q, ok, reason, rerender) {
        var route = M.routeBy[q.k.route], to = ok ? C.afterApprove(q.status, route) : ST.REJ, who = P.myName(M);
        var f = { 'Статус заявления': to }, ops = [];
        if (!ok) { f['Дата ответа'] = C.isoOf(M.today); f['Причина отказа'] = reason; f['Ответ сотруднику'] = reason; }
        ops.push({ op: 'set', id: q.id, fields: f });
        ops.push(P.evOp(q, who, ok ? (q.status === ST.DIR ? 'Согласовано директором' : 'Согласовано руководителем') : 'Отклонено: ' + reason));
        return P.batch(ops).then(function () { P.toast(ok ? 'Согласовано: ' + q.no : 'Отклонено: ' + q.no); P.reload(rerender); }).catch(function (e) { P.toast(e.message, true); });
    }
    function openCard(M, q, rerender) {
        var extra = [], btns = [{ text: 'Закрыть' }], mine = (q.status === ST.MGR && q.managerLogin === P.ctx.user) || (q.status === ST.DIR && /^hr/i.test(P.ctx.role)) || P.ctx.role === 'admin';
        var m;
        if (mine && P.canWrite('Заявление')) {
            var why = P.input('text', '', { placeholder: 'Причина отказа' });
            if (q.kind === 'Ежегодный отпуск' && q.e) extra.push(P.el('div', { 'class': 'sc-note', text: 'Остаток отпуска сотрудника: ' + q.e.bal + ' дн.' }));
            extra.push(P.field('Отказ', why));
            btns.unshift({ text: 'Согласовать', cls: 'sc-primary', fn: function () { decide(M, q, true, '', rerender).then(function () { m.close(); }); return false; } });
            btns.splice(1, 0, { text: 'Отклонить', cls: 'sc-danger', fn: function () { if (!why.value.trim()) { P.toast('Для отказа нужна причина', true); return false; } decide(M, q, false, why.value.trim(), rerender).then(function () { m.close(); }); return false; } });
        }
        m = P.reqCard(M, q, extra, btns);
    }
    function render(host, M) {
        host.innerHTML = '';
        var dir = /^hr/i.test(P.ctx.role) || P.ctx.role === 'admin';
        P.head('Согласования', dir ? 'Заявки на шаге директора и сводка по тем, кто держит согласование дольше порога.' : 'Заявки вашей команды и остатки отпусков. Согласуйте или откажите с причиной - сотрудник увидит ответ в кабинете.').forEach(function (n) { host.appendChild(n); });
        var wait = M.reqs.filter(function (q) { return dir ? q.status === ST.DIR : q.status === ST.MGR; });
        var stale = wait.filter(function (q) { return C.workBetween(q.submitted, M.today) > M.rules.stale; });
        host.appendChild(P.el('div', { 'class': 'sc-kpis' }, [P.kpi('Ждут решения', String(wait.length), dir ? 'на шаге директора' : 'у вас'), P.kpi('Дольше ' + M.rules.stale + ' раб. дн', String(stale.length), 'сотрудники ждут ответа', stale.length ? 'bad' : 'good'),
            P.kpi('В команде', String(M.staff.length), dir ? 'сотрудников компании' : 'сотрудников')]));
        host.appendChild(P.tabs([['wait', 'Ждут решения', wait.length], ['done', 'Решённые'], ['team', 'Остатки отпусков']], st.tab, function (t) { st.tab = t; render(host, M); }));
        var rerender = function (M2) { render(host, M2); };
        if (st.tab === 'wait') {
            host.appendChild(P.table([{ t: 'Номер', k: 'no' }, { t: 'Вид', k: 'kind' }, { t: 'Сотрудник', k: 'emp' }, { t: 'Подано', html: function (r) { return C.fmtDM(r.submitted); } },
                { t: 'Ждёт', html: function (r) { var d = C.workBetween(r.submitted, M.today); return '<span class="' + (d > M.rules.stale ? 'sc-red' : '') + '">' + C.plural(d, 'раб. день', 'раб. дня', 'раб. дней') + '</span>'; } },
                { t: 'Параметры', html: function (r) { return '<span class="sc-muted">' + P.esc(r.vals.slice(0, 2).map(function (v) { return v.name + ': ' + v.value; }).join('; ')) + '</span>'; } },
                { t: '', node: function (r) { return P.btn('Согласовать', function () { decide(M, r, true, '', rerender); }, 'sc-small sc-primary'); } }],
                wait.slice().sort(function (a, b) { return a.submitted - b.submitted; }), { onrow: function (q) { openCard(M, q, rerender); }, empty: 'Решений не ждут' }));
        } else if (st.tab === 'done') {
            var d = M.reqs.filter(function (q) { return q.state.key === 'closed' || q.status === ST.WORK || q.status === ST.EXP; }).slice(0, 40);
            host.appendChild(P.tableOf(d, { onrow: function (q) { openCard(M, q, rerender); }, empty: 'Решённых заявок нет' }));
        } else {
            var team = M.staff.filter(function (s) { return dir || s.managerLogin === P.ctx.user; }).sort(function (a, b) { return b.bal - a.bal; });
            host.appendChild(P.table([{ t: 'Сотрудник', k: 'name' }, { t: 'Должность', k: 'pos' }, { t: 'Остаток, дн', num: true, html: function (s) { return '<b class="' + (s.bal > 24 ? 'sc-red' : '') + '">' + s.bal + '</b>'; } }, { t: 'Ближайший отпуск', k: 'vac' }], team, { empty: 'Нет сотрудников' }));
            host.appendChild(P.el('p', { 'class': 'sc-muted', text: 'Больше 24 дней остатка - риск накопления неиспользованного отпуска. Полный график отпусков - отдельный модуль (#977).' }));
        }
    }
    P.need = ['Маршрут согласования', 'Вид заявления', 'Поле вида заявления', 'Правило отказа', 'Параметр кабинета', 'Сотрудник', 'Заявление', 'Значение поля заявления', 'Ход заявления'];
    P.mount(render);
})();
