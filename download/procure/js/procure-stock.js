/* PROCURE: «Остатки и потребление» - остатки по складам, история расхода, карточка позиции. */
(function () {
    'use strict';
    var W = window.Procure, C = W.core;
    W.mount(function (host) {
        return Promise.all([W.rows('Остаток'), W.rows('Номенклатура'), W.rows('Склад'), W.rows('Потребление')])
            .then(function (r) {
                var ost = r[0], nom = r[1], skl = r[2], cons = r[3];
                var nomBy = W.map(nom, 'Номенклатура');
                var stockClosed = !ost.length && !W.canWrite('Остаток'); /* пусто и без прав - таблица не для этой роли */
                var canWrite = W.canWrite('Остаток');
                var fSkl = W.select([['', 'Все склады']].concat(skl.map(function (s) { return [s['Склад'], s['Склад']]; })));
                function useOf(name) { return cons.filter(function (c) { return c['Номенклатура'] === name; }); }
                function body() {
                    var sklName = fSkl.value;
                    var rows = ost.filter(function (o) { return !sklName || o['Склад остатка'] === sklName; })
                        .sort(function (a, b) { return a['Номенклатура'] < b['Номенклатура'] ? -1 : 1; });
                    return W.table([
                        { t: 'Склад', k: 'Склад остатка' },
                        { t: 'Позиция', k: 'Номенклатура' },
                        { t: 'Артикул', html: function (o) { var n = nomBy[o['Номенклатура']]; return n ? n['Артикул'] : ''; } },
                        { t: 'На складе', k: 'Кол-во на складе', num: true },
                        { t: 'В пути', k: 'Кол-во в пути', num: true },
                        { t: 'Точка заказа', html: function (o) { var n = nomBy[o['Номенклатура']]; return n ? W.qty(n['Точка заказа']) : ''; }, num: true },
                        { t: 'Расход/день', html: function (o) {
                            var u = useOf(o['Номенклатура']);
                            return W.qty(C.avgDaily(u, W.WIN_FROM, W.TODAY).avg);
                        }, num: true },
                        { t: 'Пересчитан', html: function (o) { return o['Дата пересчёта'] || ''; } },
                        { t: '', html: function (o) {
                            var out = '<button class="pc-btn pc-btn-sm" data-act="card" data-id="' + o._id + '">История</button>';
                            if (canWrite) out += ' <button class="pc-btn pc-btn-sm pc-primary" data-act="edit" data-id="' + o._id + '">Правка</button>';
                            return out;
                        } }
                    ], rows, { empty: stockClosed ? 'Остатки недоступны вашей роли — показан каталог позиций' : 'Нет записей',
                        rowCls: function (o) {
                            var n = nomBy[o['Номенклатура']];
                            if (!n) return '';
                            var u = C.avgDaily(useOf(o['Номенклатура']), W.WIN_FROM, W.TODAY);
                            var left = C.daysLeft(W.num(o['Кол-во на складе']), W.num(o['Кол-во в пути']), u.avg);
                            return left !== null && left < W.num(n['Срок поставки поз.']) ? 'pc-row-bad' : '';
                        } });
                }
                function render() {
                    var tblHost = W.el('div');
                    if (ost.length) tblHost.appendChild(body());
                    tblHost.querySelectorAll('button[data-act]').forEach(function (b) {
                        b.addEventListener('click', function () {
                            var o = ost.filter(function (x) { return x._id === b.dataset.id; })[0];
                            if (!o) return;
                            if (b.dataset.act === 'card') showCard(o); else editStock(o);
                        });
                    });
                    return tblHost;
                }
                function editStock(o) {
                    var q = W.el('input', { type: 'number', min: '0', step: '1', value: W.num(o['Кол-во на складе']) });
                    var t = W.el('input', { type: 'number', min: '0', step: '1', value: W.num(o['Кол-во в пути']) });
                    var wrap = W.el('div', {}, [W.field('На складе, ' + (nomBy[o['Номенклатура']] ? nomBy[o['Номенклатура']]['Ед.'] : ''), q),
                        W.field('В пути', t)]);
                    W.modal('Остаток: ' + o['Номенклатура'] + ' — ' + o['Склад остатка'], wrap, [
                        { text: 'Сохранить', cls: 'pc-primary', fn: function (close) {
                            return W.post('_m_set/' + o._id + '?JSON', { 'Кол-во на складе': q.value, 'Кол-во в пути': t.value, 'Дата пересчёта': W.TODAY })
                                .then(function () {
                                    o['Кол-во на складе'] = q.value; o['Кол-во в пути'] = t.value; o['Дата пересчёта'] = W.fmtDate(W.TODAY);
                                    refresh(); close(); W.toast('Остаток сохранён');
                                }).catch(function (e) { W.toast(e.message, true); return false; });
                        } }
                    ]);
                }
                function showCard(o) {
                    var name = o['Номенклатура'];
                    var n = nomBy[name];
                    var u = useOf(name);
                    var avg = C.avgDaily(u, W.WIN_FROM, W.TODAY);
                    var weeks = C.weekly(u, W.TODAY, 8);
                    var maxQ = Math.max.apply(null, weeks.map(function (w) { return w.qty; }).concat([1]));
                    var hist = W.el('div', { 'class': 'pc-spark' }, weeks.map(function (w) {
                        var bar = W.el('div', { 'class': 'pc-spark-bar', title: W.fmtDate(w.from) + '–' + W.fmtDate(w.to) + ': ' + W.qty(w.qty) });
                        bar.style.height = Math.max(4, Math.round(w.qty / maxQ * 64)) + 'px';
                        return bar;
                    }));
                    var info = n ? W.el('div', { 'class': 'pc-cards' }, [
                        kv('Категория', n['Категория']), kv('Поставщик', n['Поставщик']),
                        kv('Цена закупа', W.money(n['Цена закупа'])), kv('Точка заказа', W.qty(n['Точка заказа'])),
                        kv('Норма запаса', W.qty(n['Норма запаса']) + ' дн'), kv('Мин. партия', W.qty(n['Мин. партия'])),
                        kv('Расход/день (8 нед)', W.qty(avg.avg)), kv('Приходов в окне', String(u.length))
                    ]) : null;
                    W.modal('История потребления: ' + name, W.el('div', {}, [info, W.el('p', { 'class': 'pc-muted', text: 'Недели, с 05.10 по 30.11.2026' }), hist]), [{ text: 'Закрыть' }]);
                }
                function kv(t, v) { return W.el('div', { 'class': 'pc-card' }, [W.el('div', { 'class': 'pc-muted', text: t }), W.el('div', { text: String(v) })]); }
                function refresh() {
                    var newHost = render();
                    var old = document.getElementById('pc-stock-table');
                    if (old) old.replaceWith(newHost);
                    else { newHost.id = 'pc-stock-table'; host.appendChild(newHost); }
                }
                host.innerHTML = '';
                host.appendChild(W.el('h1', { text: 'Остатки и потребление' }));
                host.appendChild(W.el('p', { 'class': 'pc-sub', text: stockClosed
                    ? 'Ваша роль видит каталог позиций без остатков.'
                    : 'Остатки по складам на ' + W.fmtDate(W.TODAY) + '. Красные строки — запаса меньше срока поставки позиции.' }));
                var bar = W.el('div', { 'class': 'pc-bar' }, [W.field('Склад', fSkl)]);
                host.appendChild(bar);
                fSkl.addEventListener('change', refresh);
                refresh();
                /* каталог без остатков (роль без доступа) */
                if (!ost.length) {
                    var cat = W.table([
                        { t: 'Позиция', k: 'Номенклатура' }, { t: 'Артикул', k: 'Артикул' }, { t: 'Ед.', k: 'Ед.' },
                        { t: 'Категория', k: 'Категория' }, { t: 'Цена закупа', html: function (n) { return W.money(n['Цена закупа']); }, num: true }
                    ], nom, { empty: 'Нет позиций' });
                    host.appendChild(cat);
                }
            });
    });
})();
