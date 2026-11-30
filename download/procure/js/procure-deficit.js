/* PROCURE: «Дефицит и излишки» - сводка: срочный заказ, замороженные деньги. */
(function () {
    'use strict';
    var W = window.Procure, C = W.core;
    W.mount(function (host) {
        return Promise.all([W.rows('Номенклатура'), W.rows('Остаток'), W.rows('Потребление'), W.rows('Поставщик'),
            W.getMaybe('object/' + W.tid('Настройки закупок') + '/?JSON_OBJ&NAMED&LIMIT=0,10')])
            .then(function (r) {
                var nom = r[0], ost = r[1], cons = r[2], sup = r[3], sRaw = r[4][0] || {};
                if (!nom.length || (!ost.length && !cons.length)) {
                    host.innerHTML = '';
                    host.appendChild(W.el('h1', { text: 'Дефицит и излишки' }));
                    host.appendChild(W.el('div', { 'class': 'pc-error', text: 'Данные недоступны вашей роли: нужны остатки и потребление. Обратитесь к администратору.' }));
                    return;
                }
                var nomBy = W.map(nom, 'Номенклатура');
                var supBy = W.map(sup, 'Поставщик');
                var stock = {}, transit = {}, use = {};
                ost.forEach(function (o) {
                    var n = o['Номенклатура'];
                    stock[n] = (stock[n] || 0) + W.num(o['Кол-во на складе']);
                    transit[n] = (transit[n] || 0) + W.num(o['Кол-во в пути']);
                });
                cons.forEach(function (c) {
                    var n = c['Номенклатура'];
                    (use[n] = use[n] || []).push({ date: c['Дата потребления'], qty: c['Кол-во потребления'] });
                });
                var p = { safetyDays: W.num(sRaw['Страховой запас']), season: W.num(sRaw['Сезонный коэффициент']) || 1 };
                var rows = nom.map(function (n) {
                    var s = supBy[n['Поставщик']] || {};
                    var name = n['Номенклатура'];
                    return C.planRow({ name: name, price: n['Цена закупа'], normDays: n['Норма запаса'], minLot: n['Мин. партия'],
                        leadDays: W.num(n['Срок поставки поз.']) || W.num(s['Срок поставки']), supplier: n['Поставщик'] },
                        stock[name] || 0, transit[name] || 0, C.avgDaily(use[name] || [], W.WIN_FROM, W.TODAY).avg, p);
                });
                var sum = C.deficitSummary(rows);
                function tile(t, v, kind) { return W.el('div', { 'class': 'pc-tile pc-tile-' + kind }, [W.el('div', { 'class': 'pc-tile-v', text: v }), W.el('div', { 'class': 'pc-tile-t', text: t })]); }
                var host2 = W.el('div');
                host2.appendChild(W.el('h1', { text: 'Дефицит и излишки' }));
                host2.appendChild(W.el('p', { 'class': 'pc-sub', text: 'Экономика запасов на ' + W.fmtDate(W.TODAY) + ': срочный заказ против замороженных денег в излишках.' }));
                host2.appendChild(W.el('div', { 'class': 'pc-tiles' }, [
                    tile('К заказу (дефицит + в горизонте)', sum.deficit.length + ' поз. на ' + W.money(sum.orderTotal), 'crit'),
                    tile('Заморожено в излишках', W.money(sum.frozenTotal), 'warn'),
                    tile('Позиций в дефиците', String(sum.deficit.filter(function (x) { return x.status === 'deficit'; }).length), 'info')
                ]));
                host2.appendChild(W.el('h2', { text: 'Дефицит: заказать, пока не кончилось' }));
                host2.appendChild(W.table([
                    { t: 'Позиция', k: 'name' }, { t: 'Поставщик', k: 'supplier' },
                    { t: 'Хватит, дн', html: function (x) { return x.daysLeft === Infinity ? 'нет расхода' : W.qty(x.daysLeft); }, num: true },
                    { t: 'Заказать', html: function (x) { return W.qty(x.qty); }, num: true },
                    { t: 'Сумма', html: function (x) { return W.money(x.amount); }, num: true },
                    { t: 'Статус', html: function (x) { return W.badge(W.STATUS[x.status], W.KIND[x.status]); } }
                ], sum.deficit, { empty: 'Дефицита нет' }));
                host2.appendChild(W.el('h2', { text: 'Излишки: деньги стоят на полке' }));
                host2.appendChild(W.table([
                    { t: 'Позиция', k: 'name' },
                    { t: 'На складе', k: 'stock', num: true },
                    { t: 'Цель', k: 'target', num: true },
                    { t: 'Заморожено', html: function (x) { return W.money(x.frozen); }, num: true },
                    { t: 'Рекомендация', html: function () { return 'не пополнять, акция/возврат поставщику'; } }
                ], sum.excess, { empty: 'Излишков нет' }));
                host.innerHTML = '';
                host.appendChild(host2);
            });
    });
})();
