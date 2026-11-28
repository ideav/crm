/* Бронирование мест: «Правила офиса» - правила как настройка (горизонт, дни в неделю, гибрид по отделам, окно прибытия, автоснятие, парковка) и прогноз «сколько столов нужно» при смене правила. */
(function () {
    'use strict';
    var P = window.Seats, C = P.core;
    var S = { draft: null, deptDraft: null, limit: null };
    var DEFS = [
        { name: 'Горизонт брони, дн', key: 'horizon', t: 'Горизонт брони', hint: 'На сколько дней вперёд можно бронировать', min: 1, max: 60, unit: 'дн' },
        { name: 'Дней в офисе в неделю', key: 'perWeek', t: 'Дней в офисе в неделю', hint: 'Общий лимит на человека; отдел может задать свой (ниже)', min: 1, max: 5, unit: 'дн' },
        { name: 'Парковка только в дни брони места', key: 'parkNeedsDesk', t: 'Парковка только в дни брони места', hint: 'Включено: парковку нельзя занять без места в офисе', bool: true },
        { name: 'Окно прибытия, мин', key: 'window', t: 'Окно прибытия', hint: 'Сколько ждём отметку после начала дня или половины', min: 5, max: 180, unit: 'мин' },
        { name: 'Автоснятие неявок', key: 'autoRelease', t: 'Автоснятие неявок', hint: 'Включено: бронь без отметки снимается, место свободно. Выключено: решает офис-менеджер', bool: true },
        { name: 'Запас столов, %', key: 'buffer', t: 'Запас столов в расчёте', hint: 'Буфер в формуле «сколько столов нужно»', min: 0, max: 50, unit: '%' },
        { name: 'Начало дня, час', key: 'dayStart', t: 'Начало рабочего дня', hint: 'Отсчёт окна прибытия для брони на день и утро', min: 6, max: 12, unit: 'ч' },
        { name: 'Начало второй половины, час', key: 'pmStart', t: 'Начало второй половины дня', hint: 'Отсчёт окна для брони на вторую половину', min: 12, max: 16, unit: 'ч' }];

    function forecast(M, A, lim, buffer) { return C.forecastLimit(A.personDays, A.peak, lim, A.staff, buffer, M.p.perWeek); }
    function draw(M) {
        var host = document.getElementById('seats-app'), A = P.analysis(M), edit = M.can.rules;
        P.page(host, 'Правила офиса', 'Правила - это настройка, а не код: меняются здесь, действуют на следующую же бронь. Справа сразу видно, что изменится в потребности в столах.');
        if (!S.draft) { S.draft = {}; DEFS.forEach(function (d) { S.draft[d.key] = M.p[d.key]; }); }
        if (!S.deptDraft) { S.deptDraft = {}; M.depts.forEach(function (d) { S.deptDraft[d.id] = d.limit || ''; }); }
        if (S.limit === null) S.limit = S.draft.perWeek;
        var left = P.el('div', {}), right = P.el('div', {});
        left.appendChild(P.el('h2', { text: 'Бронь и неявки' }));
        var rows = DEFS.map(function (d) {
            var inp;
            if (d.bool) inp = P.el('label', { 'class': 'st-switch' }, [P.el('input', { type: 'checkbox', checked: S.draft[d.key] ? 'checked' : false, disabled: edit ? false : 'disabled', onchange: function (e) { S.draft[d.key] = e.target.checked; } }), P.el('span', { text: 'включено' })]);
            else inp = P.el('div', { 'class': 'st-inline' }, [P.el('input', { type: 'number', 'class': 'st-input-s', value: S.draft[d.key], min: d.min, max: d.max, disabled: edit ? false : 'disabled', oninput: function (e) { S.draft[d.key] = e.target.value === '' ? '' : +e.target.value; if (d.key === 'perWeek') { S.limit = S.draft.perWeek; } }, onchange: function () { draw(M); } }), P.el('span', { 'class': 'st-muted', text: d.unit })]);
            return { d: d, inp: inp };
        });
        left.appendChild(P.table([{ t: 'Правило', html: function (r) { return '<b>' + P.esc(r.d.t) + '</b><br><small class="st-muted">' + P.esc(r.d.hint) + '</small>'; } }, { t: 'Значение', node: function (r) { return r.inp; } }], rows));
        left.appendChild(P.el('h2', { text: 'Гибрид по отделам: сколько дней в офисе' }));
        left.appendChild(P.el('p', { 'class': 'st-sub', text: 'У отдела свой лимит дней в неделю; пусто - действует общий. Закреплённые места не считаются в лимит.' }));
        var drows = M.depts.map(function (d) {
            var inp = P.el('input', { type: 'number', 'class': 'st-input-s', min: 1, max: 5, placeholder: 'общий', value: S.deptDraft[d.id], disabled: edit ? false : 'disabled', oninput: function (e) { S.deptDraft[d.id] = e.target.value === '' ? '' : +e.target.value; } });
            var pins = M.res.filter(function (r) { return r.pinDept === d.name; }).length + M.res.filter(function (r) { return r.pinName && (M.staff.filter(function (s) { return s.name === r.pinName; })[0] || {}).dept === d.name; }).length;
            return { d: d, inp: inp, pins: pins };
        });
        left.appendChild(P.table([{ t: 'Отдел', html: function (r) { return P.deptDot(M, r.d.name) + '<b>' + P.esc(r.d.name) + '</b>'; } }, { t: 'Штат', num: true, html: function (r) { return String(r.d.staff); } }, { t: 'Дней в неделю', node: function (r) { return r.inp; } }, { t: 'Закреплено мест', num: true, html: function (r) { return String(r.pins); } }], drows));
        if (edit) {
            var save = P.btn('Сохранить правила', function () { save.disabled = true; doSave(M); }, 'st-primary'); save.style.marginTop = '14px'; left.appendChild(save);
        } else left.appendChild(P.el('p', { 'class': 'st-muted', text: 'Менять правила может офис-менеджер или руководитель АХО; у вашей роли - просмотр.' }));
        // прогноз
        var cur = forecast(M, A, M.p.perWeek, S.draft.buffer), nw = forecast(M, A, S.limit, S.draft.buffer);
        var affected = Object.keys(A.personDays).filter(function (k) { return A.personDays[k] > S.limit + 0.01; }).length;
        right.appendChild(P.el('div', { 'class': 'st-card' }, [
            P.el('h3', { text: 'Что будет, если изменить правило' }),
            P.field('Лимит дней в неделю на человека', P.select([1, 2, 3, 4, 5].map(function (n) { return { v: n, t: n + (n === 1 ? ' день' : n < 5 ? ' дня' : ' дней') + (n === M.p.perWeek ? ' (сейчас)' : '') }; }), S.limit, function (v) { S.limit = +v; S.draft.perWeek = +v; draw(M); })),
            P.el('div', { 'class': 'st-formula', html: 'Пик явки по факту: <b>' + A.peak + '</b> из ' + A.staff + ' человек<br>Нужно столов при лимите ' + S.limit + ': <b>' + nw.need + '</b> вместо ' + M.deskCount + '<br><span class="st-muted">сейчас по факту: ' + cur.need + '; штат x пик ' + nw.share + '% x запас ' + S.draft.buffer + '%</span>' }),
            P.el('p', { 'class': affected ? 'st-warn' : 'st-muted', text: affected ? 'Лимит заденет ' + C.plural(affected, 'человека', 'человек', 'человек') + ', которые сейчас бывают в офисе чаще. Нужно предупредить их и согласовать правило с HR и юристом (трудовой договор, ПДн).' : 'При таком лимите фактическая явка не меняется: никто не ходит чаще.' }),
            P.el('p', { 'class': 'st-muted', text: 'Расчёт по факту прошлых недель (пик явки и дни на человека). Это прогноз: поведение людей после смены правила проверяется неделями.' })]));
        host.appendChild(P.el('div', { 'class': 'st-sc' }, [left, right]));
        host.appendChild(P.el('div', { 'class': 'st-opts', html: '<b>Подключается по запросу, в день обращения:</b> лист ожидания с удержанием места, QR-чек-ин и печатные QR-листы, бронь из Telegram, приоритет для руководителей, парковка по очереди или по статусу, видимость коллег (все, команда, никто), СКУД как факт прихода, календарная синхронизация, экран у переговорной.' }));
    }
    function doSave(M) {
        var ops = [];
        for (var i = 0; i < DEFS.length; i++) {
            var d = DEFS[i], v = S.draft[d.key];
            if (!d.bool && (v === '' || isNaN(v) || v < d.min || v > d.max)) { P.toast(d.t + ': число от ' + d.min + ' до ' + d.max, true); draw(M); return; }
            var row = M.paramRows.filter(function (r) { return r.name === d.name; })[0], nv = d.bool ? (v ? 1 : 0) : v;
            if (row && C.num(row.value) !== nv) ops.push({ op: 'set', id: row.id, fields: { 'Значение параметра': String(nv) } });
        }
        M.depts.forEach(function (d) {
            var v = S.deptDraft[d.id], nv = v === '' || v === undefined ? 0 : +v;
            if (nv && (nv < 1 || nv > 5)) { ops.length = 0; ops.bad = d.name; return; }
            if (nv !== (d.limit || 0)) ops.push({ op: 'set', id: d.id, fields: { 'Лимит дней отдела': nv ? String(nv) : '' } });
        });
        if (ops.bad) { P.toast('Лимит отдела ' + ops.bad + ': от 1 до 5 дней', true); draw(M); return; }
        if (!ops.length) { P.toast('Изменений нет'); draw(M); return; }
        if (M.can.journal) ops.push(P.journalOp(M, P.who(M), 'Изменены правила офиса: ' + (ops.length - 1) + ' знач.'));
        P.batch(ops).then(function () { S.draft = null; S.deptDraft = null; S.limit = null; P.toast('Правила сохранены, действуют со следующей брони'); P.reload(function (M2) { draw(M2); }); }, function (e) { P.toast(e.message, true); draw(M); });
    }
    P.start(function (host, M) { draw(M); });
})();
