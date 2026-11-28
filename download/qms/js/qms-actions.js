/* QMS: экран «Действия (CAPA)». Корректирующие и предупреждающие действия: сроки, проверка эффективности, повтор причины после «эффективного» действия. Технолог видит свои действия. */
(function () {
    'use strict';
    var Q = window.Qms, C = Q.core;
    var st = { tab: 'work' };
    var TABS = [['late', 'Просрочены'], ['work', 'В работе'], ['check', 'Ждут проверки эффективности'], ['bad', 'Неэффективные'], ['done', 'Закрыты эффективно']];
    function state(a, M) {
        if (a.done === null) return a.due < M.today ? { k: 'late', color: 'red', text: 'просрочено на ' + C.plural(M.today - a.due, 'день', 'дня', 'дней') } : { k: 'work', color: a.due - M.today <= M.rules.warn ? 'yellow' : 'green', text: 'срок ' + C.fmtDM(a.due) };
        if (a.check === 'Неэффективно') return { k: 'bad', color: 'red', text: 'признано неэффективным' };
        if (a.check === 'Эффективно') return { k: 'done', color: 'green', text: 'эффективно, проверено ' + C.fmtDM(a.checkDate) };
        return a.checkDue !== null && a.checkDue < M.today ? { k: 'check', color: 'red', text: 'проверка просрочена на ' + C.plural(M.today - a.checkDue, 'день', 'дня', 'дней') } : { k: 'check', color: 'yellow', text: 'проверка до ' + C.fmtDM(a.checkDue) };
    }
    function render(host, M, openNo) {
        host.innerHTML = '';
        var rows = M.capas.map(function (a) { a.st = state(a, M); return a; }), b = {}; TABS.forEach(function (t) { b[t[0]] = rows.filter(function (a) { return a.st.k === t[0] || (t[0] === 'check' && a.st.k === 'check'); }); });
        host.appendChild(Q.el('h1', { text: Q.roleIs(/технолог/i) ? 'Мои действия' : 'Действия по несоответствиям (CAPA)' }));
        host.appendChild(Q.el('p', { 'class': 'q-sub', text: 'Корректирующее действие доходит до проверки эффективности: после выполнения ставится срок проверки (' + M.rules.checkDays + ' дн), а повтор причины после «эффективно» виден отдельно. Форма расследования в карточке: ' + M.rules.form + '.' }));
        var cs = C.causes(M.ncrs, M.capas, M.today, 180, M.rules.threshold).filter(function (c) { return c.after > 0 && c.repeat; });
        host.appendChild(Q.el('div', { 'class': 'q-kpis' }, [Q.kpi('Просрочены', String(b.late.length), b.late.length ? 'срок действия прошёл' : 'в сроке', b.late.length ? 'bad' : 'good'), Q.kpi('Ждут проверки эффективности', String(b.check.length), 'через ' + M.rules.checkDays + ' дн после выполнения', b.check.length ? 'warn' : ''), Q.kpi('Причина повторилась после «эффективно»', String(cs.length), cs.length ? 'действие не сработало' : 'повторов нет', cs.length ? 'bad' : 'good')]));
        cs.forEach(function (c) { host.appendChild(Q.el('div', { 'class': 'q-warnbox q-e', html: '<b>' + Q.esc(c.cause) + '</b>: действие признано эффективным ' + C.fmtD(c.effectiveAt) + ', после этого причина повторилась ' + C.plural(c.after, 'раз', 'раза', 'раз') + (c.topSup ? ' (чаще всего поставщик ' + Q.esc(c.topSup) + ')' : '') + '. Нужно новое действие.' })); });
        host.appendChild(Q.tabs(TABS.map(function (t) { return [t[0], t[1], b[t[0]].length]; }), st.tab, function (k) { st.tab = k; render(host, M); }));
        var list = b[st.tab].slice().sort(function (x, y) { return x.due - y.due; });
        host.appendChild(Q.table([
            { t: 'Действие', html: function (a) { return '<b>' + Q.esc(a.no) + '</b> ' + Q.badge(a.kind, 'info') + '<br>' + Q.esc(a.text); } },
            { t: 'Несоответствие', html: function (a) { var n = M.ncrBy[a.ncrNo]; return Q.esc(a.ncrNo) + (n ? '<br><small class="q-muted">' + Q.esc(n.cause) + '</small>' : ''); } },
            { t: 'Исполнитель', html: function (a) { return Q.ownerHtml(a.exec); } },
            { t: 'Срок', html: function (a) { return C.fmtDM(a.due) + ' <small class="q-muted">' + C.wd(a.due) + '</small>'; } },
            { t: 'Состояние', html: function (a) { return '<span class="q-light q-light-' + a.st.color + '"></span>' + Q.esc(a.st.text); } }
        ], list, { onrow: function (a) { var r = M.reg.filter(function (x) { return x.no === a.ncrNo; })[0]; if (r) Q.ncrCard(M, r, function (no) { Q.reload(function (M2) { render(host, M2); }); }); }, rowCls: function (a) { return 'q-r-' + a.st.color; }, empty: 'Нет действий в этом списке' }));
    }
    Q.mount(render);
})();
