/* Бронирование мест: «Карта офиса» - места по зонам (свободно, занято, закреплено, закрыто, моё), переговорные и парковка, бронь на день или часть дня с проверкой правил. */
(function () {
    'use strict';
    var P = window.Seats, C = P.core;
    var S = { day: P.today(), kind: 'Рабочее место', floor: '', zone: '', eq: '', sel: '', msg: null };
    var KINDS = [['Рабочее место', 'Рабочие места'], ['Переговорная', 'Переговорные'], ['Парковка', 'Парковка']];
    var EQS = ['монитор', 'у окна', 'розетка', 'стоячий', 'тихая'];

    function stateOf(M, r) { return C.resState(r, S.day, M.ix, M.me ? M.me.name : '', M.me ? M.me.dept : ''); }
    function occDept(st) { return st.bookings.length ? st.bookings[0].dept : ''; }

    function cell(M, r, st, x0, y0) {
        var short = r.type === 'Парковка' ? r.name.replace('П-', '') : r.name.split('-')[1] || r.name;
        var bar = (st.code === 'busy' || st.code === 'half' || st.code === 'mine') && occDept(st) ? ' style="--dept:' + (M.deptBy[occDept(st)] ? M.deptBy[occDept(st)].color : '#94a3b8') + '"' : '';
        var who = M.can.names && st.bookings.length ? ' - ' + st.bookings.map(function (b) { return b.who; }).join(', ') : '';
        var e = P.el('button', { type: 'button', 'class': 'st-cell st-c-' + st.code + (S.sel === r.name ? ' sel' : ''), title: r.name + ': ' + st.text + who + (r.eq ? ' (' + r.eq + ')' : ''), 'aria-label': r.name + ', ' + st.text, style: 'grid-column:' + (r.x - x0 + 1) + ';grid-row:' + (r.y - y0 + 1), onclick: function () { S.sel = r.name; S.msg = null; draw(M); } });
        e.innerHTML = '<span>' + P.esc(short) + '</span>' + (bar ? '<i class="st-cell-bar"' + bar + '></i>' : '') + (r.pinName || r.pinDept ? '<i class="st-cell-pin" aria-hidden="true"></i>' : '');
        return e;
    }
    function zoneCards(M, list) {
        var zones = {}; list.forEach(function (r) { (zones[r.zone] = zones[r.zone] || []).push(r); });
        return Object.keys(zones).map(function (zn) {
            var rs = zones[zn], x0 = Math.min.apply(null, rs.map(function (r) { return r.x; })), y0 = Math.min.apply(null, rs.map(function (r) { return r.y; }));
            var cols = Math.max.apply(null, rs.map(function (r) { return r.x; })) - x0 + 1;
            var free = rs.filter(function (r) { var c = stateOf(M, r).code; return c === 'free' || c === 'half'; }).length;
            var z = M.zones.filter(function (q) { return q.name === zn; })[0];
            var grid = P.el('div', { 'class': 'st-zgrid', style: 'grid-template-columns:repeat(' + cols + ',var(--st-cell))' });
            rs.forEach(function (r) { grid.appendChild(cell(M, r, stateOf(M, r), x0, y0)); });
            return P.el('section', { 'class': 'st-zone' }, [P.el('header', {}, [P.el('b', { text: zn }), P.el('small', { text: (z ? z.kind + ' · ' : '') + 'свободно ' + free + ' из ' + rs.length })]), grid]);
        });
    }
    function roomCards(M, list) {
        return list.map(function (r) {
            var st = stateOf(M, r), slots = ['Утро', 'Вторая половина'].map(function (part) {
                var b = (M.ix[S.day + '|' + r.name] || []).filter(function (x) { return C.overlap(x.part, part); })[0];
                return '<div class="st-slot' + (b ? ' busy' : '') + '"><span>' + C.partLabel(part) + '</span><b>' + (b ? (M.can.names && b.who ? P.esc(b.who) : P.esc(b.dept || 'Занято')) + (b.guest ? ' · гость' : '') : 'свободно') + '</b></div>';
            }).join('');
            var e = P.el('button', { type: 'button', 'class': 'st-room st-c-' + st.code + (S.sel === r.name ? ' sel' : ''), onclick: function () { S.sel = r.name; S.msg = null; draw(M); } });
            e.innerHTML = '<div class="st-room-h"><b>' + P.esc(r.name) + '</b><span>' + r.cap + ' мест</span></div><div class="st-muted">' + P.esc(r.floor + ' · ' + r.eq) + '</div>' + slots;
            return e;
        });
    }

    function panel(M) {
        var box = P.el('aside', { 'class': 'st-panel' });
        var r = M.resBy[S.sel];
        if (!r) { box.appendChild(P.el('div', { 'class': 'st-panel-empty', html: '<b>Выберите место на карте</b><p>Нажмите на стол, переговорную или парковочное место: справа появятся детали и кнопки брони. Правила офиса проверяются при нажатии.</p>' })); var wm0 = M.can.book ? P.weekMeter(M, S.day) : null; if (wm0) box.appendChild(wm0); return box; }
        var st = stateOf(M, r);
        box.appendChild(P.el('h3', { text: (r.type === 'Рабочее место' ? 'Место ' : '') + r.name }));
        box.appendChild(P.el('div', { 'class': 'st-muted', text: r.floor + (r.type === 'Парковка' ? '' : ' · ' + r.zone) + (r.eq ? ' · ' + r.eq : '') }));
        var tone = { free: 'green', mine: 'blue', busy: 'red', half: 'amber', pinned: 'violet', closed: 'gray' }[st.code];
        box.appendChild(P.el('div', { 'class': 'st-panel-state' }, [P.chip(st.text, tone), P.el('span', { 'class': 'st-muted', text: C.fmtLong(S.day) })]));
        var bs = M.ix[S.day + '|' + r.name] || [];
        if (bs.length) box.appendChild(P.el('ul', { 'class': 'st-blist' }, bs.map(function (b) { return P.el('li', { html: P.deptDot(M, b.dept) + '<b>' + P.esc(M.can.names && b.who ? b.who : (b.who === (M.me && M.me.name) ? 'Вы' : b.dept || 'Занято')) + '</b> ' + P.esc(C.partLabel(b.part)) + (b.status === 'В офисе' ? ' · на месте ' + P.esc(b.check) : '') + (b.guest ? ' · гость: ' + P.esc(b.guest) : '') }); })));
        if (M.can.book) {
            var guest = r.type === 'Переговорная' ? P.el('input', { type: 'text', placeholder: 'Гость: фамилия, организация (для списка охраны)', 'class': 'st-guest' }) : null;
            var parts = r.type === 'Парковка' ? ['День'] : C.PARTS;
            if (st.code !== 'closed' && st.code !== 'pinned') {
                if (guest) box.appendChild(guest);
                box.appendChild(P.el('div', { 'class': 'st-actions' }, parts.map(function (part) {
                    var b = P.btn(part === 'День' ? 'Забронировать на день' : 'Забронировать: ' + C.partLabel(part), function () {
                        b.disabled = true;
                        P.book(M, r, S.day, part, guest ? guest.value.trim() : '').then(function (res) { S.msg = res; if (res.ok) P.toast(res.text); draw(M); }, function (e) { S.msg = { ok: false, text: e.message }; draw(M); });
                    }, part === 'День' ? 'st-primary' : '');
                    return b;
                })));
            }
            if (S.msg) box.appendChild(P.el('div', { 'class': 'st-rule ' + (S.msg.ok ? 'ok' : 'no'), role: 'alert', html: '<b>' + (S.msg.ok ? 'Готово' : 'Правило офиса') + '</b><p>' + P.esc(S.msg.text) + '</p>' }));
            var wm = r.type === 'Рабочее место' ? P.weekMeter(M, S.day) : null; if (wm) box.appendChild(wm);
            if (r.type === 'Парковка' && M.p.parkNeedsDesk) box.appendChild(P.el('p', { 'class': 'st-muted', text: 'Правило: парковка - в дни, когда есть бронь места в офисе.' }));
        } else box.appendChild(P.el('p', { 'class': 'st-muted', text: M.me ? 'У роли нет права создавать брони.' : 'Бронь создаёт сотрудник под своим логином; здесь - просмотр и управление местами.' }));
        if (M.can.manage && r.type !== 'Парковка') {
            box.appendChild(P.btn(r.closed ? 'Открыть место' : 'Закрыть на ремонт или мероприятие', function () { closeDialog(M, r); }, 'st-ghost'));
        }
        return box;
    }
    function closeDialog(M, r) {
        if (r.closed) {
            P.batch([{ op: 'set', id: r.id, fields: { 'Состояние места': 'Активно', 'Причина закрытия': '', 'Закрыто до': '' } }, P.journalOp(M, P.who(M), 'Место ' + r.name + ' снова открыто')]).then(function () { r.closed = false; r.closeReason = ''; r.closedUntil = ''; P.toast('Место открыто'); draw(M); }, function (e) { P.toast(e.message, true); });
            return;
        }
        var reason = P.el('input', { type: 'text', value: 'Ремонт', maxlength: 60 }), until = P.el('input', { type: 'date', value: C.addDays(S.day, 7) });
        var hit = M.bookings.filter(function (b) { return b.res === r.name && C.occupies(b.status) && b.day >= S.day; });
        var body = P.el('div', { 'class': 'st-form' }, [P.field('Причина', reason), P.field('Закрыто до (включительно)', until), P.el('p', { 'class': hit.length ? 'st-warn' : 'st-muted', text: hit.length ? 'Затронуто броней: ' + hit.length + ' (' + hit.slice(0, 4).map(function (b) { return C.fmtD(b.day) + (b.who ? ' ' + b.who : ''); }).join(', ') + (hit.length > 4 ? '…' : '') + '). Их нужно перенести: массовый перенос с уведомлением подключается по запросу.' : 'Броней на этом месте нет.' })]);
        P.modal('Закрыть место ' + r.name, body, [{ text: 'Отмена' }, { text: 'Закрыть место', cls: 'st-primary', fn: function (close) {
            if (!reason.value.trim()) { P.toast('Укажите причину', true); return false; }
            var u = until.value; if (!u) { P.toast('Укажите дату', true); return false; }
            P.batch([{ op: 'set', id: r.id, fields: { 'Состояние места': 'Закрыто', 'Причина закрытия': reason.value.trim(), 'Закрыто до': u } }, P.journalOp(M, P.who(M), 'Закрыто место ' + r.name + ' до ' + C.fmtD(u) + ': ' + reason.value.trim() + '; затронутых броней: ' + hit.length)]).then(function () { r.closed = true; r.closeReason = reason.value.trim(); r.closedUntil = u; P.toast('Место закрыто'); draw(M); }, function (e) { P.toast(e.message, true); });
        } }]);
    }

    function draw(M) {
        var host = document.getElementById('seats-app');
        P.page(host, 'Карта офиса', 'Выберите день и место: свободное бронируется в два нажатия, лишнее по правилам офиса система не даст и объяснит почему.');
        host.appendChild(P.el('div', { 'class': 'st-bar' }, [P.dayPicker(S.day, function (d) { S.day = d; S.msg = null; draw(M); })].concat([P.el('div', { 'class': 'st-tabs', role: 'tablist' }, KINDS.map(function (k) { return P.el('button', { type: 'button', role: 'tab', 'class': 'st-tab' + (S.kind === k[0] ? ' on' : ''), onclick: function () { S.kind = k[0]; S.sel = ''; S.msg = null; S.floor = ''; S.zone = ''; draw(M); }, text: k[1] }); }))])));
        var all = M.res.filter(function (r) { return r.type === S.kind; });
        var floors = M.floors.filter(function (f) { return all.some(function (r) { return r.floor === f.name; }); });
        if (!S.floor || !floors.some(function (f) { return f.name === S.floor; })) S.floor = floors.length ? floors[0].name : '';
        var bar2 = P.el('div', { 'class': 'st-bar' });
        if (floors.length > 1) bar2.appendChild(P.el('div', { 'class': 'st-tabs' }, floors.map(function (f) { return P.el('button', { type: 'button', 'class': 'st-tab' + (S.floor === f.name ? ' on' : ''), onclick: function () { S.floor = f.name; S.zone = ''; draw(M); }, text: f.name }); })));
        var list = all.filter(function (r) { return r.floor === S.floor; });
        if (S.kind === 'Рабочее место') {
            var zs = M.zones.filter(function (z) { return z.floor === S.floor; }).map(function (z) { return z.name; });
            bar2.appendChild(P.field('Зона', P.select([{ v: '', t: 'Все зоны' }].concat(zs.map(function (z) { return { v: z, t: z }; })), S.zone, function (v) { S.zone = v; draw(M); })));
        }
        if (S.kind !== 'Парковка') bar2.appendChild(P.field('Оснащение', P.select([{ v: '', t: 'Любое' }].concat(EQS.map(function (e) { return { v: e, t: e }; })), S.eq, function (v) { S.eq = v; draw(M); })));
        host.appendChild(bar2);
        if (S.zone) list = list.filter(function (r) { return r.zone === S.zone; });
        if (S.eq) list = list.filter(function (r) { return r.eq.toLowerCase().indexOf(S.eq) >= 0; });
        var free = list.filter(function (r) { var c = stateOf(M, r).code; return c === 'free' || c === 'half'; }).length;
        var left = P.el('div', { 'class': 'st-mapcol' });
        var legend = S.kind === 'Переговорная' ? '' : '<span><i class="st-lg st-c-free"></i>свободно</span><span><i class="st-lg st-c-half"></i>занята часть дня</span><span><i class="st-lg st-c-busy"></i>занято</span><span><i class="st-lg st-c-pinned"></i>закреплено</span><span><i class="st-lg st-c-closed"></i>закрыто</span><span><i class="st-lg st-c-mine"></i>моё</span>';
        left.appendChild(P.el('div', { 'class': 'st-legend', html: '<b>' + (S.kind === 'Парковка' ? 'Свободно ' + free + ' из ' + list.length + ' мест по договору' : 'Свободно ' + free + ' из ' + list.length) + '</b>' + legend + '<span class="st-muted">полоска под номером - отдел, занявший место</span>' }));
        if (S.kind === 'Переговорная') left.appendChild(P.el('div', { 'class': 'st-rooms' }, roomCards(M, list)));
        else left.appendChild(P.el('div', { 'class': 'st-zones' }, zoneCards(M, list)));
        if (S.kind === 'Парковка') {
            var pd = C.parkDay(M.bookings, S.day, list.length);
            if (pd.noDesk.length) left.appendChild(P.el('div', { 'class': 'st-note', html: '<b>' + C.plural(pd.noDesk.length, 'место занято', 'места заняты', 'мест занято') + ' людьми без брони места в офисе</b> - так парковка уходит тем, кто не приедет. Правило «парковка только в дни брони места» включается в настройках.' }));
        }
        host.appendChild(P.el('div', { 'class': 'st-split' }, [left, panel(M)]));
    }
    P.start(function (host, M) { draw(M); });
})();
