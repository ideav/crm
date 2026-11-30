/* PROCURE: «План закупок» - дефицит, автозаказ по формуле, сборка заказов по поставщикам. */
(function () {
    'use strict';
    var W = window.Procure, C = W.core;
    W.mount(function (host) {
        return Promise.all([
            W.rows('Номенклатура'), W.rows('Остаток'), W.rows('Потребление'), W.rows('Поставщик'),
            W.getMaybe('object/' + W.tid('Настройки закупок') + '/?JSON_OBJ&NAMED&LIMIT=0,10')
        ]).then(function (r) {
            var nom = r[0], ost = r[1], cons = r[2], sup = r[3], settingsRaw = r[4][0] || {};
            var nomBy = W.map(nom, 'Номенклатура');
            var supBy = W.map(sup, 'Поставщик');
            var stock = {}, transit = {};
            ost.forEach(function (o) {
                var n = o['Номенклатура'];
                stock[n] = (stock[n] || 0) + W.num(o['Кол-во на складе']);
                transit[n] = (transit[n] || 0) + W.num(o['Кол-во в пути']);
            });
            var use = {};
            cons.forEach(function (c) {
                var n = c['Номенклатура'];
                (use[n] = use[n] || []).push({ date: c['Дата потребления'], qty: c['Кол-во потребления'] });
            });
            var params = function () {
                return { safetyDays: W.num(settingsRaw['Страховой запас']), season: W.num(settingsRaw['Сезонный коэффициент']) || 1,
                    horizon: W.num(settingsRaw['Горизонт плана']), secondStep: settingsRaw['Второе согласование'] === '1' };
            };
            function build() {
                var p = params();
                return nom.map(function (n) {
                    var s = supBy[n['Поставщик']] || {};
                    var name = n['Номенклатура'];
                    var a = C.avgDaily(use[name] || [], W.WIN_FROM, W.TODAY);
                    return C.planRow({
                        name: name, price: n['Цена закупа'], point: n['Точка заказа'], normDays: n['Норма запаса'],
                        minLot: n['Мин. партия'], leadDays: W.num(n['Срок поставки поз.']) || W.num(s['Срок поставки']),
                        supplier: n['Поставщик'], minSum: s['Мин. сумма заказа'], art: n['Артикул'], unit: n['Ед.']
                    }, stock[name] || 0, transit[name] || 0, a.avg, p);
                });
            }
            var rows = build();
            var sum = C.deficitSummary(rows);
            var edit = W.canWrite('Настройки закупок');
            var fSafety = W.el('input', { type: 'number', step: '0.5', min: '0', value: params().safetyDays, disabled: !edit });
            var fSeason = W.el('input', { type: 'number', step: '0.05', min: '1', value: params().season, disabled: !edit });
            var fHorizon = W.el('input', { type: 'number', step: '1', min: '1', value: params().horizon, disabled: !edit });
            function saveFormula() {
                if (!edit) return;
                W.post('_m_set/' + settingsRaw._id + '?JSON', { 'Страховой запас': fSafety.value, 'Сезонный коэффициент': fSeason.value, 'Горизонт плана': fHorizon.value })
                    .then(function () { settingsRaw['Страховой запас'] = fSafety.value; settingsRaw['Сезонный коэффициент'] = fSeason.value; settingsRaw['Горизонт плана'] = fHorizon.value; })
                    .then(function () { W.toast('Формула сохранена'); })
                    .catch(function (e) { W.toast('Параметры применены на экране, сохранить не удалось: ' + e.message, true); });
            }
            [fSafety, fSeason, fHorizon].forEach(function (f) { f.addEventListener('change', saveFormula); });
            var bar = W.el('div', { 'class': 'pc-bar' }, [
                W.el('strong', { text: 'Формула пополнения: ' }),
                W.field('Страховой запас, дн', fSafety), W.field('Сезонный коэффициент', fSeason), W.field('Горизонт плана, дн', fHorizon),
                edit ? null : W.el('span', { 'class': 'pc-muted', text: 'только просмотр' })
            ]);
            var tiles = W.el('div', { 'class': 'pc-tiles' }, [
                tile('К заказу сейчас', sum.deficit.filter(function (x) { return x.status === 'deficit'; }).length + ' поз. на ' + W.money(sum.orderTotal), 'crit'),
                tile('Заморожено в излишках', W.money(sum.frozenTotal), 'warn'),
                tile('В пути', W.money(rows.reduce(function (s, x) { return s + x.transit * (nomBy[x.name] ? W.num(nomBy[x.name]['Цена закупа']) : 0); }, 0)), 'info')
            ]);
            function tile(t, v, kind) { return W.el('div', { 'class': 'pc-tile pc-tile-' + kind }, [W.el('div', { 'class': 'pc-tile-v', text: v }), W.el('div', { 'class': 'pc-tile-t', text: t })]); }
            var sel = {};
            var tblHost = W.el('div');
            function renderTable() {
                rows = build();
                sum = C.deficitSummary(rows);
                var sorted = rows.slice().sort(function (a, b) {
                    var w = { deficit: 0, order: 1, norm: 2, excess: 3 };
                    return w[a.status] - w[b.status] || (a.daysLeft === null ? 9e9 : a.daysLeft) - (b.daysLeft === null ? 9e9 : b.daysLeft);
                });
                tblHost.innerHTML = '';
                tblHost.appendChild(W.table([
                    { t: '', html: function (r) { return r.qty ? '<input type="checkbox" data-n="' + W.esc(r.name) + '"' + (sel[r.name] ? ' checked' : '') + ' class="pc-pick">' : ''; } },
                    { t: 'Позиция', k: 'name' },
                    { t: 'Поставщик', k: 'supplier' },
                    { t: 'Срок, дн', k: 'leadDays', num: true },
                    { t: 'Остаток', html: function (r) { return W.qty(r.stock) + (r.transit ? ' <span class="pc-muted">+' + W.qty(r.transit) + ' в пути</span>' : ''); } },
                    { t: 'Расход/день', html: function (r) { return W.qty(r.avg); }, num: true },
                    { t: 'Хватит, дн', html: function (r) { return r.daysLeft === null ? '—' : r.daysLeft === Infinity ? 'нет расхода' : W.qty(r.daysLeft); }, num: true },
                    { t: 'Точка заказа', html: function (r) { return W.qty(r.point); }, num: true },
                    { t: 'Статус', html: function (r) { return W.badge(W.STATUS[r.status], W.KIND[r.status]); } },
                    { t: 'Заказать', html: function (r) { return r.qty ? W.qty(r.qty) : ''; }, num: true },
                    { t: 'Сумма', html: function (r) { return r.amount ? W.money(r.amount) : (r.frozen ? '<span class="pc-muted">' + W.money(r.frozen) + '</span>' : ''); }, num: true }
                ], sorted, { rowCls: function (r) { return r.status === 'deficit' ? 'pc-row-bad' : r.status === 'order' ? 'pc-row-warn' : ''; },
                    onrow: null, empty: 'Нет позиций' }));
                tblHost.querySelectorAll('.pc-pick').forEach(function (cb) {
                    cb.addEventListener('click', function (ev) { ev.stopPropagation(); sel[cb.dataset.n] = cb.checked; updateCollect(); });
                });
            }
            var collect = W.btn('Собрать заказы по поставщикам', function () { collectOrders(); }, 'pc-primary');
            var collectState = W.el('span', { 'class': 'pc-muted', text: '' });
            function updateCollect() {
                var n = Object.keys(sel).filter(function (k) { return sel[k]; }).length;
                collectState.textContent = n ? ' выбрано: ' + n : '';
            }
            function collectOrders() {
                var picked = rows.filter(function (r) { return sel[r.name] && r.qty; });
                if (!picked.length) { W.toast('Отметьте позиции с предложением к заказу', true); return; }
                var groups = C.groupBySupplier(picked.map(function (r) {
                    var n = nomBy[r.name], s = supBy[r.supplier];
                    return { name: r.name, supplier: r.supplier, leadDays: r.leadDays, qty: r.qty, price: n ? n['Цена закупа'] : 0, minSum: s ? s['Мин. сумма заказа'] : 0 };
                }));
                var body = W.el('div', {}, groups.map(function (g) {
                    return W.el('div', { 'class': 'pc-kv' }, [W.el('span', { text: g.supplier + ' — ' + g.rows.length + ' поз.' }),
                        W.el('strong', { text: W.money(g.sum) + (g.belowMin ? ' (меньше мин. суммы заказа)' : '') })]);
                }));
                W.modal('Собрать заказы поставщикам', body, [
                    { text: 'Собрать', cls: 'pc-primary', fn: function (close) {
                        return W.rows('Заказ поставщику').then(function (existing) {
                            var maxNum = 200;
                            existing.forEach(function (o) { var m = /(\d+)$/.exec(o['Заказ поставщику'] || ''); if (m) maxNum = Math.max(maxNum, +m[1]); });
                            var ops = [];
                            groups.forEach(function (g) {
                                maxNum++;
                                var num = 'Зак-' + maxNum;
                                var headIdx = ops.length;
                                ops.push({ op: 'new', id: 'Заказ поставщику', up: 1, fields: {
                                    'Заказ поставщику': num, 'Поставщик заказа': g.supplier, 'Дата заказа': W.TODAY,
                                    'Ожидаемая дата': C.etaDate(W.TODAY, g.leadDays), 'Сумма заказа': g.sum,
                                    'Статус заказа': 'Собирается', 'Автор заказа': W.ctx.user } });
                                g.rows.forEach(function (it) {
                                    ops.push({ op: 'new', id: 'Позиция заказа', up: ':id' + headIdx, fields: {
                                        'Позиция заказа': num + ' / ' + it.name, 'Товар заказа': it.name,
                                        'Кол-во заказа': it.qty, 'Цена заказа': it.price, 'Сумма заказа поз.': it.amount } });
                                });
                            });
                            return W.batch(ops);
                        }).then(function (res) {
                            if (res && res.failed) throw new Error('Отказано операций: ' + res.failed);
                            Object.keys(sel).forEach(function (k) { sel[k] = false; });
                            renderTable(); updateCollect();
                            W.toast('Заказы собраны: ' + groups.length + ' — раздел «Заказы поставщикам»');
                            close();
                        }).catch(function (e) { W.toast(e.message, true); return false; });
                    } },
                    { text: 'Отмена' }
                ]);
            }
            collect.style.display = W.canWrite('Заказ поставщику') ? '' : 'none';
            renderTable();
            host.innerHTML = '';
            host.appendChild(W.el('h1', { text: 'План закупок и автозаказ' }));
            host.appendChild(W.el('p', { 'class': 'pc-sub', text: 'Потребление за 8 недель (' + W.fmtDate(W.WIN_FROM) + ' — ' + W.fmtDate(W.TODAY) + '), остатки на 29.11.2026. Строки отсортированы от критичных.' }));
            host.appendChild(tiles);
            host.appendChild(bar);
            host.appendChild(W.el('div', { 'class': 'pc-row' }, [collect, collectState]));
            host.appendChild(tblHost);
        });
    });
})();
