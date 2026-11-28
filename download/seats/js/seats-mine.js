/* Бронирование мест: «Мои брони» - ближайшие брони сотрудника, отмена, отметка «Я на месте», итог по неделе. */
(function () {
    'use strict';
    var P = window.Seats, C = P.core;

    function draw(M) {
        var host = document.getElementById('seats-app');
        P.page(host, 'Мои брони', 'Места, переговорные и парковка на ближайшие дни. В день брони отметьтесь, что вы на месте: бронь без отметки в окне прибытия снимается, место освобождается для коллег.');
        if (!M.me) { host.appendChild(P.el('div', { 'class': 'st-error', text: 'Под этим логином нет карточки сотрудника.' })); return; }
        var mine = M.bookings.filter(function (b) { return b.who === M.me.name; });
        var upcoming = mine.filter(function (b) { return b.day >= M.today && b.status !== 'Отменена'; }).sort(function (a, b) { return a.day === b.day ? (a.part === 'Вторая половина' ? 1 : -1) : (a.day < b.day ? -1 : 1); });
        var past = mine.filter(function (b) { return b.day < M.today; }).sort(function (a, b) { return a.day < b.day ? 1 : -1; }).slice(0, 8);
        var now = P.nowMin();
        var wm = P.weekMeter(M, M.today);
        host.appendChild(P.el('div', { 'class': 'st-kpis' }, [
            P.kpi('Брони впереди', String(upcoming.length), 'с ' + C.fmtLong(M.today)),
            P.kpi('Дней в офисе на этой неделе', (function () { var ws = C.weekStart(M.today), set = {}; mine.forEach(function (b) { if (b.type === 'Рабочее место' && C.occupies(b.status) && b.day >= ws && b.day <= C.addDays(ws, 6)) set[b.day] = 1; }); return Object.keys(set).length + ' из ' + C.limitFor(M.me.deptRow, M.p); })(), M.me.dept + (M.me.deptRow && M.me.deptRow.limit > 0 ? ': свой лимит отдела' : ': общий лимит офиса')),
            P.kpi('Окно прибытия', M.p.window + ' мин', 'после начала дня или половины дня')]));
        host.appendChild(P.el('h2', { text: 'Ближайшие брони' }));
        host.appendChild(P.table([
            { t: 'День', html: function (b) { return '<b>' + C.fmtLong(b.day) + '</b>' + (b.day === M.today ? ' <span class="st-muted">сегодня</span>' : ''); } },
            { t: 'Что', html: function (b) { return P.esc(b.res) + '<br><small class="st-muted">' + P.esc(b.type) + (b.guest ? ' · гость: ' + P.esc(b.guest) : '') + '</small>'; } },
            { t: 'Время', html: function (b) { return P.esc(C.partLabel(b.part)); } },
            { t: 'Статус', node: function (b) {
                if (b.status === 'В офисе') return P.chip('На месте с ' + b.check, 'green');
                if (b.status === 'Неявка') return P.chip('Снята: нет отметки', 'red');
                if (b.day === M.today && b.type !== 'Переговорная') {
                    var left = C.windowLeft(b, now, M.p);
                    return left >= 0 ? P.chip('Отметьтесь: осталось ' + left + ' мин', left <= 10 ? 'amber' : 'blue') : P.chip('Окно закрыто', 'red');
                }
                return P.chip('Забронировано', 'gray');
            } },
            { t: '', node: function (b) {
                var box = P.el('div', { 'class': 'st-inline' });
                if (b.day === M.today && b.status === 'Забронировано') box.appendChild(P.btn('Я на месте', function () { act(M, b, 'В офисе', 'Отмечено: вы на месте'); }, 'st-primary'));
                if (b.status === 'Забронировано') box.appendChild(P.btn('Отменить', function () {
                    P.modal('Отменить бронь?', P.el('p', { text: b.res + ', ' + C.fmtLong(b.day) + ', ' + C.partLabel(b.part) + '. Место освободится для коллег.' }), [{ text: 'Оставить' }, { text: 'Отменить бронь', cls: 'st-primary', fn: function () { act(M, b, 'Отменена', 'Бронь отменена'); } }]);
                }));
                return box;
            } }], upcoming, 'Броней нет: откройте «Карту» и выберите место.'));
        if (wm) { host.appendChild(P.el('h2', { text: 'Неделя' })); host.appendChild(P.el('div', { 'class': 'st-card' }, [wm])); }
        host.appendChild(P.el('h2', { text: 'Недавно' }));
        host.appendChild(P.table([
            { t: 'День', html: function (b) { return C.fmtLong(b.day); } }, { t: 'Что', k: 'res' }, { t: 'Время', html: function (b) { return P.esc(C.partLabel(b.part)); } },
            { t: 'Итог', node: function (b) { return P.chip(b.status === 'В офисе' ? 'Были на месте' : b.status === 'Неявка' ? 'Не пришли, бронь снята' : b.status === 'Отменена' ? 'Отменена' : b.status, b.status === 'В офисе' ? 'green' : b.status === 'Неявка' ? 'red' : 'gray'); } }], past, 'Истории пока нет.'));
    }
    function act(M, b, status, msg) {
        if (!b.id) { P.toast('У брони нет номера записи, обновите страницу', true); return; }
        var extra = status === 'В офисе' ? { 'Отметка прихода': C.fmtMin(P.nowMin()) } : {};
        P.setStatus(M, b, status, extra).then(function () { P.toast(msg); draw(M); }, function (e) { P.toast(e.message, true); });
    }
    P.start(function (host, M) { draw(M); });
})();
