/* Бронирование мест: «Сегодня» - кто ждёт отметки, автоснятие неявок по окну прибытия, ручная правка с причиной, парковка и гости на день. */
(function () {
    'use strict';
    var P = window.Seats, C = P.core;
    var S = { day: P.today(), dept: '', loaded: '' };
    var CLOCKS = [[560, '09:20 (окно ещё идёт)'], [590, '09:50 (окно прошло)'], [650, '10:50'], [820, '13:40 (вторая половина)']];

    function attach(M, day) {
        if (S.loaded === day) return Promise.resolve();
        return P.dayRows(day).then(function (rows) {
            var by = P.mapBy(M.bookings.filter(function (b) { return b.day === day; }), 'code');
            rows.forEach(function (x) { var b = by[x['Бронь']]; if (b) b.id = x._id; });
            S.loaded = day;
        });
    }
    function editDialog(M, b) {
        var st = P.select(['Забронировано', 'В офисе', 'Неявка', 'Отменена'], b.status, function () { }), why = P.el('input', { type: 'text', placeholder: 'Например: человек на выезде, отметили по звонку' });
        P.modal('Правка брони ' + b.res + (b.who ? ', ' + b.who : ''), P.el('div', { 'class': 'st-form' }, [P.field('Новый статус', st), P.field('Причина (обязательно, попадёт в журнал)', why)]), [{ text: 'Отмена' }, { text: 'Сохранить', cls: 'st-primary', fn: function () {
            if (!why.value.trim()) { P.toast('Укажите причину правки', true); return false; }
            var f = { 'Статус брони': st.value, 'Причина правки': why.value.trim() }; if (st.value === 'В офисе' && !b.check) f['Отметка прихода'] = C.fmtMin(P.nowMin());
            var ops = [{ op: 'set', id: b.id, fields: f }]; if (M.can.journal) ops.push(P.journalOp(M, P.who(M), 'Правка брони ' + b.code + ' (' + b.res + ', ' + (b.who || b.dept) + '): ' + b.status + ' -> ' + st.value + ', причина: ' + why.value.trim()));
            P.batch(ops).then(function () { b.status = st.value; if (f['Отметка прихода']) b.check = f['Отметка прихода']; P.reindex(M); P.toast('Сохранено'); draw(M); }, function (e) { P.toast(e.message, true); });
        } }]);
    }
    function sweep(M, list) {
        var ops = list.filter(function (b) { return b.id; }).map(function (b) { return { op: 'set', id: b.id, fields: { 'Статус брони': 'Неявка', 'Причина правки': 'Автоснятие: нет отметки в окне ' + M.p.window + ' мин' } }; });
        if (!ops.length) { P.toast('Нет прав на снятие броней', true); return; }
        var desks = list.filter(function (b) { return b.type === 'Рабочее место'; }).length;
        if (M.can.journal) ops.push(P.journalOp(M, 'Система', 'Автоснятие ' + C.fmtD(S.day) + ' ' + C.fmtMin(P.nowMin()) + ': ' + list.length + ' броней без отметки сняты, мест освобождено: ' + desks));
        P.batch(ops).then(function () { list.forEach(function (b) { b.status = 'Неявка'; }); P.reindex(M); P.toast('Снято броней: ' + list.length + ', места свободны'); draw(M); }, function (e) { P.toast(e.message, true); });
    }
    function draw(M) {
        var host = document.getElementById('seats-app'), day = S.day, isToday = day === M.today, now = P.nowMin();
        P.page(host, 'Сегодня в офисе', 'Кто пришёл, чьи брони пустуют и что с парковкой. Бронь без отметки в окне прибытия снимается автоматически (настройка в «Правилах офиса»).');
        var bar = P.el('div', { 'class': 'st-bar' }, [P.dayPicker(day, function (d) { S.day = d; attach(M, d).then(function () { draw(M); }, function () { draw(M); }); })]);
        if (isToday) bar.appendChild(P.field('Время демо', P.select(CLOCKS.map(function (c) { return { v: c[0], t: c[1] }; }), now, function (v) { P.setNowMin(+v); draw(M); }), 'в бою - текущее время'));
        host.appendChild(bar);
        var list = M.bookings.filter(function (b) { return b.day === day && b.status !== 'Отменена'; });
        var desks = list.filter(function (b) { return b.type === 'Рабочее место'; });
        var overdue = isToday ? C.overdue(desks.concat(list.filter(function (b) { return b.type === 'Парковка'; })), day, now, M.p) : [];
        var overdueDesk = overdue.filter(function (b) { return b.type === 'Рабочее место'; });
        var pd = C.parkDay(M.bookings, day, M.p.parkTotal);
        host.appendChild(P.el('div', { 'class': 'st-kpis' }, [
            P.kpi('Мест забронировано', String(desks.length), 'из ' + M.deskCount + ' мест, брони с отменёнными не считаются'),
            P.kpi('Уже на месте', String(desks.filter(function (b) { return b.status === 'В офисе'; }).length), 'отметились'),
            P.kpi('Без отметки после окна', String(overdueDesk.length), isToday ? 'окно ' + M.p.window + ' мин от начала' : 'только за сегодня', overdueDesk.length ? 'bad' : 'good'),
            P.kpi('Парковка', pd.busy + ' из ' + pd.total, pd.noDesk.length ? C.plural(pd.noDesk.length, 'место', 'места', 'мест') + ' - без брони места в офисе' : 'занято по договору', pd.noDesk.length ? 'warn' : '')]));
        var can = M.can.book || M.can.manage || P.canWrite('Бронь');
        if (isToday) {
            var box = P.el('div', { 'class': 'st-note' }), nm = overdue.length;
            if (!nm) box.innerHTML = '<b>Пустых броней нет.</b> Все, у кого окно прибытия уже прошло, отметились или сняты.';
            else {
                var pk = nm - overdueDesk.length;
                box.innerHTML = '<b>' + C.plural(overdueDesk.length, 'бронь места без отметки', 'брони мест без отметки', 'броней мест без отметки') + (pk ? ' и ' + C.plural(pk, 'парковка', 'парковки', 'парковок') : '') + '</b>: окно прибытия (' + M.p.window + ' мин) прошло. ' + (M.p.autoRelease ? 'Автоснятие включено: места вернутся в свободные.' : 'Автоснятие выключено в правилах офиса: бронь остаётся за человеком, снимать вручную.');
                var mine = overdue.filter(function (b) { return b.id; });
                if (can && M.p.autoRelease && mine.length) { var bt = P.btn('Снять неявки (' + mine.length + (mine.length < nm ? ', ваша команда' : '') + ')', function () { bt.disabled = true; sweep(M, mine); }, 'st-primary'); bt.style.marginLeft = '12px'; box.appendChild(bt); }
            }
            host.appendChild(box);
        }
        function who(b) { return b.who ? '<b>' + P.esc(b.who) + '</b><br><small class="st-muted">' + P.esc(b.dept) + '</small>' : P.deptDot(M, b.dept) + P.esc(b.dept || 'Занято'); }
        if (overdueDesk.length) {
            host.appendChild(P.el('h2', { text: 'Ждём отметки' }));
            host.appendChild(P.table([
                { t: 'Кто', html: who }, { t: 'Место', html: function (b) { var r = M.resBy[b.res]; return '<b>' + P.esc(b.res) + '</b><br><small class="st-muted">' + P.esc(r ? r.zone : '') + '</small>'; } },
                { t: 'Время', html: function (b) { return P.esc(C.partLabel(b.part)); } },
                { t: 'Окно', html: function (b) { return '<span class="st-warn">прошло ' + (now - (C.startMin(b.part, M.p) + M.p.window)) + ' мин назад</span>'; } },
                { t: '', node: function (b) {
                    var bx = P.el('div', { 'class': 'st-inline' }); if (!can || !b.id) return bx;
                    bx.appendChild(P.btn('Пришёл', function () { P.setStatus(M, b, 'В офисе', { 'Отметка прихода': C.fmtMin(now), 'Причина правки': 'Отметка вручную' }).then(function () { P.toast('Отмечен: ' + (b.who || b.res)); draw(M); }, function (e) { P.toast(e.message, true); }); }));
                    bx.appendChild(P.btn('Править', function () { editDialog(M, b); }));
                    return bx;
                } }], overdueDesk));
        }
        var depts = M.depts.map(function (d) { return d.name; });
        host.appendChild(P.el('h2', { text: 'Все брони мест на день' }));
        host.appendChild(P.el('div', { 'class': 'st-bar' }, [P.field('Отдел', P.select([{ v: '', t: 'Все отделы' }].concat(depts.map(function (d) { return { v: d, t: d }; })), S.dept, function (v) { S.dept = v; draw(M); }))]));
        var shown = desks.filter(function (b) { return !S.dept || b.dept === S.dept; }).sort(function (a, b) { return a.res < b.res ? -1 : 1; });
        host.appendChild(P.table([
            { t: 'Место', k: 'res' }, { t: 'Кто', html: who }, { t: 'Время', html: function (b) { return P.esc(C.partLabel(b.part)); } },
            { t: 'Статус', node: function (b) { var late = overdue.indexOf(b) >= 0; return b.status === 'В офисе' ? P.chip('на месте ' + b.check, 'green') : b.status === 'Неявка' ? P.chip('снята: нет отметки', 'red') : late ? P.chip('нет отметки', 'red') : P.chip(isToday ? 'ждём' : 'забронировано', 'gray'); } },
            { t: '', node: function (b) { return can && b.id ? P.btn('Править', function () { editDialog(M, b); }) : null; } }], shown));
        host.appendChild(P.el('h2', { text: 'Парковка' }));
        var park = list.filter(function (b) { return b.type === 'Парковка'; }).sort(function (a, b) { return a.res < b.res ? -1 : 1; });
        var noDesk = {}; pd.noDesk.forEach(function (b) { noDesk[b.code] = 1; });
        host.appendChild(P.table([{ t: 'Место', k: 'res' }, { t: 'Кто', html: who }, { t: 'Номер авто', html: function (b) { var s = (M.staff.filter(function (x) { return x.name === b.who; })[0]) || {}; return P.esc(s.car || '-'); } },
            { t: 'Статус', node: function (b) { return noDesk[b.code] ? P.chip('нет брони места в офисе', 'amber') : b.status === 'В офисе' ? P.chip('приехал', 'green') : P.chip(b.status === 'Неявка' ? 'не приехал' : 'ждём', b.status === 'Неявка' ? 'red' : 'gray'); } }], park, 'Парковка на этот день не занята.'));
        var guests = list.filter(function (b) { return b.guest; });
        host.appendChild(P.el('h2', { text: 'Гости на день (для охраны)' }));
        host.appendChild(P.table([{ t: 'Гость', k: 'guest' }, { t: 'Переговорная', k: 'res' }, { t: 'Время', html: function (b) { return P.esc(C.partLabel(b.part)); } }, { t: 'Принимает', html: who }], guests, 'Гостевых броней на день нет.'));
        var rooms = list.filter(function (b) { return b.type === 'Переговорная'; }).sort(function (a, b) { return a.res < b.res ? -1 : 1; });
        host.appendChild(P.el('h2', { text: 'Переговорные' }));
        host.appendChild(P.table([{ t: 'Переговорная', k: 'res' }, { t: 'Время', html: function (b) { return P.esc(C.partLabel(b.part)); } }, { t: 'Организатор', html: who }], rooms, 'Переговорные на этот день не заняты.'));
    }
    P.start(function (host, M) { attach(M, S.day).then(function () { draw(M); }, function () { draw(M); }); });
})();
