/* Разнесение банковских выписок: экран «Автоматизация» - процент автоматического разнесения по месяцам, потерянное время, причины ручной работы, дубли контрагентов, сводка в мессенджер. */
(function () {
    'use strict';
    var P = window.Bk, C = P.core, K = P.calc;

    function bars(items, max, cls) {
        return P.el('div', { 'class': 'bk-hbars' }, items.map(function (it) { return P.el('div', { 'class': 'bk-hbar' }, [P.el('span', { 'class': 'bk-hbar-l', text: it.label }), P.el('span', { 'class': 'bk-hbar-t' }, [P.el('i', { 'class': cls || '', style: 'width:' + Math.max(2, 100 * it.v / max) + '%' })]), P.el('span', { 'class': 'bk-hbar-v', text: it.text })]); }));
    }
    function copy(text) {
        if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(function () { P.toast('Сводка скопирована'); }, function () { P.toast('Не удалось скопировать: выделите текст вручную', true); });
        P.toast('Выделите текст и скопируйте вручную', true); return Promise.resolve();
    }
    function render(host, M) {
        host.innerHTML = '';
        P.head('Автоматизация разнесения', 'Какая доля строк разнесена правилами, сколько времени остаётся на ручную работу и что мешает дальше. Дата демо ' + C.fmtD(M.today) + '.').forEach(function (e) { host.appendChild(e); });
        var rows = M.rows, ms = K.monthStats(rows, M.params.minutes), done = ms.filter(function (m) { return m.month !== '2026-12'; }), cur = ms[ms.length - 1], first = done[0], last = done[done.length - 1];
        if (!ms.length) { host.appendChild(P.el('div', { 'class': 'bk-note', text: 'Данных пока нет.' })); return; }
        var save = first && last ? Math.round((first.hours - last.hours) * 10) / 10 : 0;
        host.appendChild(P.el('div', { 'class': 'bk-kpis' }, [P.kpi('Автоматом в ' + C.monthName(last.month).split(' ')[0], last.pct + '%', last.auto + ' из ' + last.total + ' строк', 'good'), P.kpi('Рост с ' + C.monthName(first.month).split(' ')[0], '+' + (last.pct - first.pct) + ' п.п.', first.pct + '% → ' + last.pct + '% за ' + done.length + ' мес.', 'good'),
            P.kpi('Ручной работы в месяц', last.hours + ' ч', 'было ' + first.hours + ' ч, по ' + M.params.minutes + ' мин на строку', ''), P.kpi('Текущая выписка', cur.pct + '%', 'выписка за ' + C.monthName(cur.month) + ': в очереди ' + cur.open, cur.open ? 'warn' : 'good')]));
        host.appendChild(P.el('h2', { text: 'Процент автоматизации по месяцам' }));
        host.appendChild(P.table([{ t: 'Месяц', html: function (m) { return P.esc(C.monthName(m.month)); } }, { t: 'Строк', num: true, html: function (m) { return String(m.total); } }, { t: 'Автоматом, %', html: function (m) { return '<div class="bk-pbar"><i style="width:' + m.pct + '%"></i><span>' + m.pct + '%</span></div>'; } },
            { t: 'Вручную', num: true, html: function (m) { return String(m.manual); } }, { t: 'В очереди', num: true, html: function (m) { return m.open ? '<b class="bk-red">' + m.open + '</b>' : '0'; } }, { t: 'Время на ручное, ч', num: true, html: function (m) { return String(m.hours); } }], ms));
        host.appendChild(P.el('div', { 'class': 'bk-cols2' }, [reasons(M), noRules(M)]));
        host.appendChild(top(M));
        host.appendChild(dups(M));
        host.appendChild(summary(M));
    }
    function reasons(M) {
        var rs = K.unmatchedReasons(M.rows), max = rs.length ? rs[0].n : 1, box = P.el('div', {}, [P.el('h2', { text: 'Почему строки шли вручную' })]);
        box.appendChild(rs.length ? bars(rs.map(function (r) { return { label: r.reason, v: r.n, text: String(r.n) }; }), max, 'bk-bar-warn') : P.el('p', { 'class': 'bk-muted', text: 'Нет данных' })); return box;
    }
    function noRules(M) {
        var by = {}; M.rows.forEach(function (r) { if (r.status === 'Разнесено вручную' && r.reason === 'Нет правила для контрагента') { var o = by[r.cp] = by[r.cp] || { cp: r.cp, n: 0, sum: 0 }; o.n++; o.sum += r.sum; } });
        var list = Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return b.n - a.n; }), box = P.el('div', {}, [P.el('h2', { text: 'Контрагенты без правила: ручная работа' })]);
        box.appendChild(list.length ? P.table([{ t: 'Контрагент', k: 'cp' }, { t: 'Платежей', num: true, html: function (o) { return String(o.n); } }, { t: 'На сумму, ₽', num: true, html: function (o) { return C.money(o.sum); } }], list) : P.el('p', { 'class': 'bk-muted', text: 'Все повторяющиеся контрагенты покрыты правилами' }));
        if (list.length) box.appendChild(P.el('p', { 'class': 'bk-muted', text: 'Правило по таким контрагентам создаётся одним кликом из очереди.' })); return box;
    }
    function top(M) {
        var used = M.useCount, list = M.rules.map(function (r) { return { r: r, n: used[r.id] || 0 }; }).sort(function (a, b) { return b.n - a.n; }).slice(0, 8), max = list.length && list[0].n || 1;
        return P.el('div', {}, [P.el('h2', { text: 'Какие правила работают больше всего' }), bars(list.map(function (x) { return { label: x.r.name, v: x.n, text: String(x.n) }; }), max, 'bk-bar-good')]);
    }
    function dups(M) {
        var d = K.dupCounterparties(M.cps).concat(K.nearName(M.cps)), box = P.el('div', {}, [P.el('h2', { text: 'Возможные дубли контрагентов' })]);
        box.appendChild(d.length ? P.table([{ t: 'Признак', k: 'why' }, { t: 'Записи справочника', html: function (g) { return g.items.map(function (c) { return P.esc(c.name) + ' <small class="bk-muted">ИНН ' + P.esc(c.inn) + ', КПП ' + P.esc(c.kpp || '-') + '</small>'; }).join('<br>'); } }], d)
            : P.el('p', { 'class': 'bk-muted', text: 'Дублей нет' }));
        box.appendChild(P.el('p', { 'class': 'bk-muted', text: 'Платёж от дубля уходит в очередь с подсказкой, а не в новую карточку контрагента. Слияние дублей - по запросу.' })); return box;
    }
    function summary(M) {
        var stm = M.statements[0], rows = stm ? M.rows.filter(function (r) { return r.stId === stm.id; }) : [], real = rows.filter(function (r) { return r.status !== 'Исключено'; }), auto = real.filter(function (r) { return r.status === 'Разнесено автоматом'; }).length;
        var blocked = rows.filter(function (r) { return r.status === 'Заблокировано'; }), bs = 0; blocked.forEach(function (r) { bs += r.sum; });
        var stuck = M.contracts.filter(function (c) { return K.daysWaiting(c, M.today) > M.params.warn; }).length;
        var text = stm ? K.summaryText({ title: stm.name.replace(/^[^,]*, выписка за /, ''), total: real.length, pct: real.length ? Math.round(100 * auto / real.length) : 0, check: rows.filter(function (r) { return r.status === 'Проверить'; }).length, notfound: rows.filter(function (r) { return r.status === 'Не найдено'; }).length, blocked: blocked.length, blockedSum: bs, stuck: stuck, warn: M.params.warn }) : 'Выписок нет';
        return P.el('div', {}, [P.el('h2', { text: 'Сводка казначею и финансовому директору' }), P.el('pre', { 'class': 'bk-descr', text: text }), P.el('div', { 'class': 'bk-acts' }, [P.btn('Скопировать', function () { copy(text); }), P.el('span', { 'class': 'bk-muted', text: 'Отправка в Telegram или MAX по расписанию после загрузки выписки - по запросу.' })])]);
    }
    P.mount(render);
})();
