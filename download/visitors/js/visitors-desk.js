/* Бюро пропусков: экран «Пульт бюро». Первый клик: согласованные заявки, которые не дошли до поста, и застрявшие согласования. */
(function () {
    'use strict';
    var P = window.Vis, C = P.core;

    function say(fn, okText, M) {
        return fn().then(function () { P.reload(function (M2) { render(document.getElementById('visitors-app'), P.decorate(M2)); P.toast(okText); }); }).catch(function (x) { P.toast(x.message, true); });
    }
    function open(host, M, q) {
        var acts = [];
        if (q.state === 'Согласована' && !q.onPost && P.canWrite('Заявка на пропуск')) acts.push({ text: 'Передать на КПП', cls: 'vs-primary', fn: function (close) { say(function () { return P.deliver(q); }, q.no + ' передана на пост', M); close(); return false; } });
        P.reqCard(M, q, acts);
    }
    function deliverAll(host, M, list) {
        var ops = [], at = C.isoDT(M.now);
        list.forEach(function (q) {
            ops.push(P.setOp(q.id, { 'На посту': 'да', 'Передана на пост': at, 'Состояние заявки': 'Допущена на КПП' }));
            q.guests.forEach(function (g) { ops.push(P.setOp(g.id, { 'На посту': 'да' })); });
        });
        say(function () { return P.batch(ops); }, 'На КПП передано заявок: ' + list.length + '. Охрана видит их в списке «ожидаются»', M);
    }
    function toggleAuto(host, M) {
        var row = M.paramRows[P.PARAM.autopost], on = !!M.params.autopost;
        say(function () { return P.batch([P.setOp(row._id, { 'Значение параметра': on ? '0' : '1' })]); }, on ? 'Автопередача выключена: бюро передаёт заявки вручную' : 'Автопередача включена: согласованные заявки сразу появляются на посту', M);
    }
    function who(q) { return '<b>' + P.esc(q.org) + '</b><br><span class="vs-muted">' + P.esc(P.who(q)) + (q.plate ? ', ' + P.esc(q.plate) : '') + '</span>'; }
    function visit(q) { return C.fmtDM(q.visitDay) + ' ' + C.wd(q.visitDay) + ', ' + P.esc(q.time) + '<br><span class="vs-muted">' + P.esc(q.post.replace(/ .*/, '')) + '</span>'; }
    function render(host, M) {
        host.innerHTML = ''; var B = C.deskBuckets(M.reqs, M.params, M.now), canW = P.canWrite('Заявка на пропуск');
        var forgot = C.onSite(M.guests.filter(function (g) { return g.req && g.req.onPost; }), M.params, M.now), late = forgot.filter(function (g) { return g.overstay; });
        host.appendChild(P.el('h1', { text: 'Пульт бюро пропусков' }));
        host.appendChild(P.el('p', { 'class': 'vs-sub', text: C.wd(M.today) + ' ' + C.fmtD(M.today) + ', ' + C.fmtT(M.now) + ' (дата демо). Что сейчас мешает людям пройти: согласовано, но пост не знает; согласующий молчит; кто остался на территории.' }));
        if (B.notDelivered.length) {
            var lead = P.el('div', { 'class': 'vs-alert' }, [P.el('div', { html: '<b>' + C.plural(B.notDelivered.length, 'заявка согласована', 'заявки согласованы', 'заявок согласовано') + ', но на КПП их нет.</b> Охрана о них не знает: у ворот ждут люди, а в списке поста пусто.' }),
                canW ? P.btn('Передать все на КПП', function () { deliverAll(host, M, B.notDelivered); }, 'vs-primary') : null]);
            host.appendChild(lead);
        }
        var auto = P.el('div', { 'class': 'vs-note vs-auto' }, [P.el('div', { html: '<b>Передача на КПП после согласования:</b> ' + (M.params.autopost ? '<span class="vs-badge vs-good">автоматически</span> - заявка появляется на посту в момент последнего согласования.' : '<span class="vs-badge vs-bad">вручную через бюро</span> - пока оператор не нажмёт «Передать», пост заявку не видит.') })]);
        if (P.canWrite('Параметр режима')) auto.appendChild(P.btn(M.params.autopost ? 'Выключить автопередачу' : 'Включить автопередачу', function () { toggleAuto(host, M); }, M.params.autopost ? '' : 'vs-primary'));
        else auto.appendChild(P.el('span', { 'class': 'vs-muted', text: 'Переключает начальник режима' }));
        host.appendChild(auto);
        host.appendChild(P.el('div', { 'class': 'vs-kpis' }, [
            P.kpi('Не дошли до поста', B.notDelivered.length, 'согласованы, на КПП не переданы', B.notDelivered.length ? 'bad' : 'good'),
            P.kpi('Застряли на согласовании', B.stuck.length, 'дольше ' + M.params.escalate + ' ч без ответа', B.stuck.length ? 'bad' : 'good'),
            P.kpi('Ожидают согласования', B.pending.length + B.stuck.length, 'всего в работе у согласующих'),
            P.kpi('Ожидаются на КПП', B.expected.length, 'заявки уже на посту, гости ещё не вошли', 'good'),
            P.kpi('На территории', forgot.length, late.length ? 'выход не отмечен дольше ' + M.params.overstay + ' ч: ' + late.length : 'выходы отмечены', late.length ? 'warn' : '')]));
        function sec(title, sub, list, cols, cls) {
            host.appendChild(P.el('h2', { text: title + ' (' + list.length + ')' }));
            if (sub) host.appendChild(P.el('p', { 'class': 'vs-sub', text: sub }));
            host.appendChild(P.table(cols, list, { rowCls: cls, onrow: function (q) { open(host, M, q); }, empty: 'Пусто' }));
        }
        var stage = function (q) { return P.stageBadge(q); };
        sec('Согласовано, но КПП не знает', 'Визит сегодня, заявка согласована, на пост не передана. Охранник не впустит - в его списке этих людей нет.', B.notDelivered, [
            { t: 'Заявка', html: function (q) { return '<b>' + P.esc(q.no) + '</b>'; } }, { t: 'Кто', html: who }, { t: 'Визит', html: visit }, { t: 'Принимает', html: function (q) { return P.esc(q.host); } },
            { t: 'Согласована', html: function (q) { return q.approvedAt === null ? '' : C.fmtT(q.approvedAt) + '<br><span class="vs-red">' + C.span(q.lagMin) + ' назад, пост не знает</span>'; } },
            { t: '', node: function (q) { return canW ? P.btn('Передать на КПП', function () { say(function () { return P.deliver(q); }, q.no + ' передана на пост', M); }, 'vs-small vs-primary') : P.el('span'); } }], function () { return 'vs-r-red'; });
        sec('Застряли на согласовании', 'Согласующий не отвечает дольше порога эскалации (' + M.params.escalate + ' ч). Порог - в настройках режима.', B.stuck, [
            { t: 'Заявка', html: function (q) { return '<b>' + P.esc(q.no) + '</b>'; } }, { t: 'Кто', html: who }, { t: 'Визит', html: visit },
            { t: 'Ждёт', html: function (q) { return P.esc(q.waiting) + '<br><span class="vs-muted">' + P.esc(q.step.replace(/^\d+\. /, '')) + '</span>'; } },
            { t: 'Висит', html: function (q) { return '<span class="vs-red"><b>' + C.span(q.waitMin) + '</b></span>' + (q.escal === 'нет' ? '' : '<br><span class="vs-muted">' + P.esc(q.escal) + '</span>'); } },
            { t: '', node: function (q) { return q.escal === 'нет' && canW ? P.btn('Эскалировать', function () { say(function () { return P.batch([P.setOp(q.id, { 'Эскалация': 'сигнал отправлен ' + C.fmtT(M.now) })]); }, 'Сигнал ушёл: ' + q.waiting + ' и начальнику режима', M); }, 'vs-small') : P.el('span', { 'class': 'vs-muted', text: q.escal === 'нет' ? '' : 'сигнал отправлен' }); } }], function () { return 'vs-r-red'; });
        sec('Ожидают согласования', '', B.pending, [{ t: 'Заявка', html: function (q) { return '<b>' + P.esc(q.no) + '</b>'; } }, { t: 'Кто', html: who }, { t: 'Визит', html: visit }, { t: 'Ждёт', html: function (q) { return P.esc(q.waiting) + '<br><span class="vs-muted">' + C.span(q.waitMin) + '</span>'; } },
            { t: 'Проверка', html: function (q) { return q.hits.length ? '<span class="vs-badge vs-bad">чёрный список</span>' : '<span class="vs-muted">чисто</span>'; } }], function (q) { return q.hits.length ? 'vs-r-red' : ''; });
        sec('Ожидаются на КПП сегодня', 'Заявки уже на посту: охранник видит их и отмечает вход.', B.expected, [{ t: 'Заявка', html: function (q) { return '<b>' + P.esc(q.no) + '</b>'; } }, { t: 'Кто', html: who }, { t: 'Визит', html: visit }, { t: 'Принимает', html: function (q) { return P.esc(q.host); } }, { t: 'Этап', html: function (q) { return P.stageBadge(q); } }]);
    }
    P.mount(function (host, M) { render(host, P.decorate(M)); });
})();
