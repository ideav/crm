/* PROCURE: «Заказы поставщикам» - реестр, позиции, статусы, ожидаемые приходы. */
(function () {
    'use strict';
    var W = window.Procure, C = W.core;
    var ST_KIND = { 'Собирается': 'warn', 'Согласование': 'warn', 'В пути': 'info', 'Поступил': 'ok', 'Отменён': 'muted' };
    W.mount(function (host) {
        return Promise.all([W.rows('Заказ поставщику'), W.rows('Позиция заказа', { up: 0 }), W.rows('Поставщик')])
            .then(function (r) {
                var orders = r[0], poss = r[1], sup = r[2];
                var canWrite = W.canWrite('Заказ поставщику');
                var body = W.el('div');
                function render() {
                    body.innerHTML = '';
                    var rows = orders.slice().sort(function (a, b) { return (a['Дата заказа'] || '') < (b['Дата заказа'] || '') ? 1 : -1; });
                    body.appendChild(W.table([
                        { t: 'Заказ', k: 'Заказ поставщику' },
                        { t: 'Поставщик', k: 'Поставщик заказа' },
                        { t: 'Дата', k: 'Дата заказа' },
                        { t: 'Ожидается', html: function (o) {
                            var eta = o['Ожидаемая дата'];
                            var late = eta && C.toIso(eta) < W.TODAY && o['Статус заказа'] !== 'Поступил' && o['Статус заказа'] !== 'Отменён';
                            return (late ? '<span class="pc-bad">' : '') + W.fmtDate(eta) + (late ? ' — просрочен</span>' : '');
                        } },
                        { t: 'Сумма', html: function (o) { return W.money(o['Сумма заказа']); }, num: true },
                        { t: 'Статус', html: function (o) { return W.badge(o['Статус заказа'], ST_KIND[o['Статус заказа']] || 'info'); } },
                        { t: 'Автор', k: 'Автор заказа' },
                        { t: 'Действия', html: function (o) {
                            if (!canWrite) return '<button class="pc-btn pc-btn-sm" data-act="open" data-id="' + o._id + '">Позиции</button>';
                            var out = '<button class="pc-btn pc-btn-sm" data-act="open" data-id="' + o._id + '">Позиции</button> ';
                            if (o['Статус заказа'] === 'Собирается') out += '<button class="pc-btn pc-btn-sm pc-primary" data-act="ship" data-id="' + o._id + '">В пути</button>';
                            if (o['Статус заказа'] === 'Согласование') out += '<button class="pc-btn pc-btn-sm pc-primary" data-act="ship" data-id="' + o._id + '">Подтвердить</button>';
                            if (o['Статус заказа'] === 'В пути') out += '<button class="pc-btn pc-btn-sm pc-ok" data-act="recv" data-id="' + o._id + '">Поступил</button>';
                            return out;
                        } }
                    ], rows, { empty: 'Заказов нет', rowCls: function (o) {
                        return o['Ожидаемая дата'] && C.toIso(o['Ожидаемая дата']) < W.TODAY && o['Статус заказа'] === 'В пути' ? 'pc-row-warn' : '';
                    } }));
                    bind();
                }
                function bind() {
                    body.querySelectorAll('button[data-act]').forEach(function (b) {
                        b.addEventListener('click', function () {
                            var o = orders.filter(function (x) { return x._id === b.dataset.id; })[0];
                            if (!o) return;
                            if (b.dataset.act === 'open') showPositions(o);
                            else if (b.dataset.act === 'ship') setStatus(o, 'В пути');
                            else if (b.dataset.act === 'recv') setStatus(o, 'Поступил');
                        });
                    });
                }
                function setStatus(o, st) {
                    return W.post('_m_set/' + o._id + '?JSON', { 'Статус заказа': st }).then(function () {
                        o['Статус заказа'] = st; render(); W.toast('Заказ ' + o['Заказ поставщику'] + ': ' + st);
                    }).catch(function (e) { W.toast(e.message, true); });
                }
                function showPositions(o) {
                    var list = poss.filter(function (p) { return p._up === o._id; });
                    var t = W.table([
                        { t: 'Позиция', k: 'Товар заказа' },
                        { t: 'Кол-во', k: 'Кол-во заказа', num: true },
                        { t: 'Цена', html: function (p) { return W.money(p['Цена заказа']); }, num: true },
                        { t: 'Сумма', html: function (p) { return W.money(p['Сумма заказа поз.']); }, num: true }
                    ], list, { empty: 'Позиции не добавлены' });
                    var supRow = sup.filter(function (s) { return s['Поставщик'] === o['Поставщик заказа']; })[0];
                    var note = supRow ? W.el('p', { 'class': 'pc-muted', text: 'Поставщик: срок поставки ' + W.qty(supRow['Срок поставки']) + ' дн, мин. сумма заказа ' + W.money(supRow['Мин. сумма заказа']) + (W.num(o['Сумма заказа']) < W.num(supRow['Мин. сумма заказа']) ? ' — заказ ниже минимальной суммы' : '') }) : null;
                    W.modal('Заказ ' + o['Заказ поставщику'] + ' — ' + W.money(o['Сумма заказа']), W.el('div', {}, [note, t].filter(Boolean)), [{ text: 'Закрыть' }]);
                }
                render();
                host.innerHTML = '';
                host.appendChild(W.el('h1', { text: 'Заказы поставщикам' }));
                host.appendChild(W.el('p', { 'class': 'pc-sub', text: 'Заказ собирается из плана закупок по поставщику. «Поступил» — остатки на складе можно пересчитать по приходу.' }));
                host.appendChild(body);
            });
    });
})();
