/* QMS: экран «Реестр». Несоответствия и рекламации одним списком: владелец, срок, светофор; карточка рекламации с цепочкой партий. */
(function () {
    'use strict';
    var Q = window.Qms, C = Q.core;
    var st = { tab: 'all', kind: '', mine: false };
    var TABS = [['all', 'Открытые'], ['late', 'Просрочены'], ['noOwner', 'Без владельца'], ['soon', 'Срок на носу'], ['noChain', 'Рекламации без цепочки'], ['closed', 'Закрытые']];

    function claimCard(host, M, r) {
        var c = r.ref, m, cands = c.prodNo ? [] : C.candidates(c, M, M.I), flow = { 'Получена': 'Расследование', 'Расследование': 'Ответ отправлен', 'Ответ отправлен': 'Закрыта' };
        function again(no) { Q.reload(function (M2) { render(host, M2, no); }); }
        var body = Q.el('div', {}, [
            Q.el('div', { html: Q.lightHtml(r) + ' ' + Q.statusBadge(c.status) }),
            Q.el('p', { text: c.text }),
            Q.el('div', { 'class': 'q-fields' }, [Q.el('div', { html: '<small>Покупатель</small>' + Q.esc(c.cust) }), Q.el('div', { html: '<small>Получена</small>' + C.fmtD(c.got) }), Q.el('div', { html: '<small>Владелец</small>' + Q.ownerHtml(c.owner) }), Q.el('div', { html: '<small>Срок ответа</small>' + Q.dueHtml(r, M) }),
                Q.el('div', { html: '<small>Продукт</small>' + Q.esc(c.prodName) }), Q.el('div', { html: '<small>Партия продукции</small>' + (c.prodNo ? '<b>' + Q.esc(c.prodNo) + '</b>' : '<b class="q-red">не установлена</b>') }), Q.el('div', { html: '<small>Несоответствие</small>' + (c.ncrNo ? Q.esc(c.ncrNo) : 'не заведено') })]),
            Q.el('div', { 'class': 'q-acts' }, [
                c.prodNo ? Q.btn('Цепочка партий', function () { var n = M.ncrBy[c.ncrNo]; location.href = Q.url('trace') + '#prod=' + encodeURIComponent(c.prodNo) + (n && n.rawNo ? '&sus=' + encodeURIComponent(n.rawNo) : ''); }, 'q-primary') : null,
                Q.canWrite('Рекламация') && !C.owned(c.owner) ? Q.btn('Назначить владельца', function () { m.close(); Q.assign(M, r, function () { again(c.no); }); }, 'q-primary') : null,
                Q.canWrite('Несоответствие') && !c.ncrNo ? Q.btn('Завести несоответствие', function () { m.close(); Q.newNcr(M, { text: 'По рекламации ' + c.no + ' (' + c.cust + '): ' + c.text, src: 'Рекламация', prodNo: c.prodNo, cls: 'Значительное' }, function (no) { Q.update(c.id, { 'Несоответствие': no }).then(function () { again(no); }).catch(function (e) { Q.toast(e.message, true); }); }); }) : null,
                Q.canWrite('Рекламация') && flow[c.status] && C.owned(c.owner) ? Q.btn('Перевести: ' + flow[c.status], function () { var f = { 'Статус рекламации': flow[c.status] }; if (flow[c.status] === 'Ответ отправлен') f['Дата ответа'] = C.isoOf(M.today); Q.update(c.id, f).then(function () { Q.toast(c.no + ': ' + flow[c.status].toLowerCase()); m.close(); again(c.no); }).catch(function (e) { Q.toast(e.message, true); }); }) : null])
        ]);
        if (!c.prodNo) {
            body.appendChild(Q.el('h3', { text: 'Какая партия? Кандидаты по отгрузкам' }));
            body.appendChild(Q.el('p', { 'class': 'q-sub', text: 'Отгрузки этого покупателя по этому продукту за 45 дней до рекламации. Выберите партию - цепочка до сырья и поставщиков откроется сразу.' }));
            body.appendChild(Q.table([
                { t: 'Партия', html: function (x) { return '<b>' + Q.esc(x.prodNo) + '</b>'; } }, { t: 'Отгрузок', num: true, k: 'ships' }, { t: 'Штук', num: true, html: function (x) { return String(x.qty); } }, { t: 'Последняя отгрузка', html: function (x) { return C.fmtD(x.last); } },
                { t: '', node: function (x) { return Q.canWrite('Рекламация') ? Q.btn('Это она', function () { var ps = M.I.prodBy[x.prodNo]; Q.update(c.id, { 'Партия продукции': x.prodNo }).then(function () { Q.toast('Партия ' + x.prodNo + ' привязана к ' + c.no); m.close(); again(c.no); }).catch(function (e) { Q.toast(e.message, true); }); }, 'q-small') : Q.el('span'); } }], cands, { empty: 'Отгрузок этому покупателю по этому продукту не найдено - запросите партию у клиента.' }));
        }
        m = Q.modal(c.no + ' - рекламация', body, [{ text: 'Закрыть' }], true);
    }
    function open(host, M, r) { if (r.kind === 'Рекламация') claimCard(host, M, r); else Q.ncrCard(M, r, function (no) { Q.reload(function (M2) { render(host, M2, no); }); }); }
    function render(host, M, openNo) {
        host.innerHTML = '';
        var rows = M.reg.filter(function (r) { return (!st.kind || r.kind === st.kind); }), b = C.buckets(rows), esc = rows.filter(function (r) { return C.escalated(r, M.today, M.rules.esc); });
        C.buckets(M.reg);
        host.appendChild(Q.el('h1', { text: 'Реестр несоответствий и рекламаций' }));
        host.appendChild(Q.el('p', { 'class': 'q-sub', text: 'У каждого пункта владелец и срок по классу. Красный - просрочено, нет владельца или не установлена партия рекламации; жёлтый - срок через ' + M.rules.warn + ' дн. Дата демо ' + C.fmtD(M.today) + ', ' + C.wd(M.today) + '.' }));
        var chainless = b.noChain.length;
        host.appendChild(Q.el('div', { 'class': 'q-kpis' }, [
            Q.kpi('Открыто', String(b.all.length), 'несоответствий и рекламаций'), Q.kpi('Просрочено', String(b.late.length), b.late.length ? 'эскалация директору: ' + esc.length : 'всё в сроке', b.late.length ? 'bad' : 'good'),
            Q.kpi('Без владельца', String(b.noOwner.length), b.noOwner.length ? 'никто не отвечает за срок' : 'владельцы назначены', b.noOwner.length ? 'bad' : 'good'), Q.kpi('Рекламации без цепочки', String(chainless), chainless ? 'партия не установлена' : 'у всех есть партия', chainless ? 'warn' : 'good')]));
        var kind = Q.pickList([['', 'Все типы'], ['Несоответствие', 'Несоответствия'], ['Рекламация', 'Рекламации']], st.kind, false); kind.onchange = function () { st.kind = kind.value; render(host, M); };
        host.appendChild(Q.el('div', { 'class': 'q-bar' }, [Q.field('Тип', kind), Q.el('div', { 'class': 'q-grow' }),
            Q.canWrite('Несоответствие') ? Q.btn('Зарегистрировать несоответствие', function () { Q.newNcr(M, {}, function (no) { Q.reload(function (M2) { render(host, M2, no); }); }); }, 'q-primary') : null,
            Q.btn('Выгрузить CSV', function () { Q.download('reestr-kachestva.csv', C.csv(b[st.tab], [{ t: 'Тип', k: 'kind' }, { t: 'Номер', k: 'no' }, { t: 'Описание', k: 'text' }, { t: 'Класс', k: 'cls' }, { t: 'Владелец', v: function (r) { return C.owned(r.owner) ? r.owner : 'нет'; } }, { t: 'Срок', v: function (r) { return C.fmtD(r.due); } }, { t: 'Статус', k: 'status' }])); })]));
        host.appendChild(Q.tabs(TABS.map(function (x) { return [x[0], x[1], b[x[0]].length]; }), st.tab, function (k) { st.tab = k; render(host, M); }));
        host.appendChild(Q.table([
            { t: 'Пункт', html: function (r) { return '<span class="q-kind">' + Q.esc(r.kind) + '</span><br><b>' + Q.esc(r.no) + '</b>'; } },
            { t: 'Что случилось', html: function (r) { return Q.esc(r.text.length > 110 ? r.text.slice(0, 108) + '...' : r.text) + (r.cust ? '<br><small class="q-muted">' + Q.esc(r.cust) + (r.prodNo ? ', ' + Q.esc(r.prodNo) : '') + '</small>' : (r.rawNo || r.prodNo ? '<br><small class="q-muted">' + Q.esc(r.prodNo || r.rawNo) + '</small>' : '')); } },
            { t: 'Класс', html: function (r) { return Q.clsBadge(r.cls) || '<span class="q-muted">-</span>'; } }, { t: 'Владелец', html: function (r) { return Q.ownerHtml(r.owner); } }, { t: 'Срок', html: function (r) { return Q.dueHtml(r, M); } },
            { t: 'Светофор', html: function (r) { return Q.lightHtml(r) + (C.escalated(r, M.today, M.rules.esc) ? '<span class="q-why">эскалация директору</span>' : ''); } }
        ], b[st.tab], { onrow: function (r) { open(host, M, r); }, rowCls: function (r) { return r.closed ? '' : 'q-r-' + r.light.color; }, empty: 'Пусто' }));
        if (openNo) { var r = M.reg.filter(function (x) { return x.no === openNo; })[0]; if (r) open(host, M, r); }
        var h = Q.hash(); if (h.open) { history.replaceState(null, '', location.pathname); var r2 = M.reg.filter(function (x) { return x.no === h.open; })[0]; if (r2) open(host, M, r2); }
    }
    Q.mount(render);
})();
