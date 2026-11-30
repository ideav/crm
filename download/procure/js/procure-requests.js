/* PROCURE: «Заявки подразделений» - лимиты, ступени согласования, видимость только своих. */
(function () {
    'use strict';
    var W = window.Procure, C = W.core;
    W.mount(function (host) {
        return Promise.all([
            W.rows('Заявка подразделения'), W.rows('Позиция заявки', { up: 0 }), W.rows('Подразделение'),
            W.rows('Номенклатура'), W.getMaybe('object/' + W.tid('Настройки закупок') + '/?JSON_OBJ&NAMED&LIMIT=0,10')
        ]).then(function (r) {
            var reqs = r[0], poss = r[1], depts = r[2], nom = r[3], sRaw = r[4][0] || {};
            var nomBy = W.map(nom, 'Номенклатура');
            var deptBy = W.map(depts, 'Подразделение');
            var secondStepOn = function () { return sRaw['Второе согласование'] === '1'; };
            function positionsOf(req) {
                return poss.filter(function (p) { return p._up === req._id; });
            }
            function limitOf(req) {
                var d = deptBy[req['Подразделение заявки']];
                return d ? W.num(d['Лимит заявки']) : 0;
            }
            function newStatus(req) { /* пересчёт статуса сверх лимита для бейджа */
                return C.requestCheck(W.num(req['Сумма заявки']), limitOf(req), secondStepOn());
            }
            var canCreate = W.canWrite('Заявка подразделения');
            var canApprove = W.isDirector() && W.canWrite('Заявка подразделения');
            var body = W.el('div');
            function render() {
                body.innerHTML = '';
                var rows = reqs.slice().sort(function (a, b) { return (b['Дата заявки'] || '') < (a['Дата заявки'] || '') ? -1 : 1; });
                var tbl = W.table([
                    { t: 'Заявка', k: 'Заявка подразделения' },
                    { t: 'Подразделение', k: 'Подразделение заявки' },
                    { t: 'Заявитель', k: 'Заявитель' },
                    { t: 'Дата', html: function (q) { return q['Дата заявки']; } },
                    { t: 'Сумма', html: function (q) { return W.money(q['Сумма заявки']); }, num: true },
                    { t: 'Лимит', html: function (q) { return W.money(limitOf(q)); }, num: true },
                    { t: 'Статус', html: function (q) {
                        var st = q['Статус заявки'], kind = st === 'Согласована' ? 'ok' : st === 'Отклонена' ? 'muted' : st === 'Черновик' ? 'muted' : 'warn';
                        var c = newStatus(q);
                        if (c.over > 0 && st.indexOf('Согласована') !== 0) kind = 'crit';
                        return W.badge(st, kind);
                    } },
                    { t: 'Сверх лимита', html: function (q) { var c = newStatus(q); return c.over > 0 ? '<span class="pc-bad">' + W.money(c.over) + '</span>' : ''; }, num: true },
                    { t: 'Действия', html: function (q) { return actionsHtml(q); } }
                ], rows, { empty: reqs.length ? '' : 'Заявок нет: роль видит только свои заявки', rowCls: function (q) {
                    return newStatus(q).over > 0 && q['Статус заявки'].indexOf('Согласована') !== 0 ? 'pc-row-warn' : '';
                } });
                body.appendChild(tbl);
                bindActions(tbl);
            }
            function actionsHtml(q) {
                var mine = q['Заявитель'] === W.ctx.user;
                var st = q['Статус заявки'];
                var out = '<button class="pc-btn pc-btn-sm" data-act="open" data-id="' + q._id + '">Позиции</button> ';
                if (canApprove && !mine && (st === 'На согласовании' || st === 'Согласована (ступень 1)')) {
                    var label = st === 'Согласована (ступень 1)' ? 'Согласовать (ступень 2)' : 'Согласовать';
                    out += '<button class="pc-btn pc-btn-sm pc-primary" data-act="ok" data-id="' + q._id + '">' + label + '</button> ' +
                           '<button class="pc-btn pc-btn-sm pc-danger" data-act="no" data-id="' + q._id + '">Отклонить</button>';
                }
                if (canCreate && mine && (st === 'Черновик' || st === 'На согласовании')) {
                    out += '<button class="pc-btn pc-btn-sm" data-act="edit" data-id="' + q._id + '">Изменить</button>';
                }
                return out;
            }
            function bindActions(tbl) {
                tbl.querySelectorAll('button[data-act]').forEach(function (b) {
                    b.addEventListener('click', function () {
                        var q = reqs.filter(function (x) { return x._id === b.dataset.id; })[0];
                        if (!q) return;
                        if (b.dataset.act === 'open') showPositions(q);
                        else if (b.dataset.act === 'ok') approve(q);
                        else if (b.dataset.act === 'no') reject(q);
                        else if (b.dataset.act === 'edit') newRequestModal(q);
                    });
                });
            }
            function setStatus(q, fields) {
                return W.post('_m_set/' + q._id + '?JSON', fields).then(function () {
                    Object.keys(fields).forEach(function (k) { q[k] = fields[k]; });
                    render();
                }).catch(function (e) { W.toast(e.message, true); });
            }
            function approve(q) {
                var c = newStatus(q);
                var stamp = W.ctx.user + ', ' + W.fmtDate(W.TODAY);
                if (!c.needsSecond) return setStatus(q, { 'Статус заявки': 'Согласована', 'Утверждение 1': stamp });
                if (q['Утверждение 1']) return setStatus(q, { 'Статус заявки': 'Согласована', 'Утверждение 2': stamp });
                return setStatus(q, { 'Статус заявки': 'Согласована (ступень 1)', 'Утверждение 1': stamp });
            }
            function reject(q) { return setStatus(q, { 'Статус заявки': 'Отклонена' }); }
            function showPositions(q) {
                var list = positionsOf(q);
                var t = W.table([
                    { t: 'Позиция', k: 'Позиция' },
                    { t: 'Кол-во', k: 'Кол-во заявки', num: true },
                    { t: 'Цена', html: function (p) { return W.money(p['Цена позиции']); }, num: true },
                    { t: 'Сумма', html: function (p) { return W.money(p['Сумма позиции']); }, num: true }
                ], list, { empty: 'Позиции не добавлены' });
                W.modal('Заявка ' + q['Заявка подразделения'] + ' — ' + W.money(q['Сумма заявки']) +
                    ' (лимит ' + W.money(limitOf(q)) + ')', t, [{ text: 'Закрыть' }]);
            }
            function editRequest(q) { /* черновик/свою заявку правит целиком: состав и подразделение */
                newRequestModal(q);
            }
            var createBtn = canCreate ? W.btn('Новая заявка', function () { createRequest(); }, 'pc-primary') : null;
            render();
            host.innerHTML = '';
            host.appendChild(W.el('h1', { text: 'Заявки подразделений' }));
            host.appendChild(W.el('p', { 'class': 'pc-sub', text: 'Маршрут: ступень 1 — директор по закупкам; сверх лимита подразделения — второе согласование (правило переключается в настройках закупок). Руководитель видит только заявки своего подразделения.' }));
            if (createBtn) host.appendChild(W.el('div', { 'class': 'pc-row' }, [createBtn]));
            host.appendChild(body);
            function createRequest() { newRequestModal(null); }
            var nextNumP = W.get('report/' + encodeURIComponent('Номера заявок') + '?JSON_KV').then(function (rep) {
                var nums = String((rep[0] || {}).Номера || '').split(',');
                var max = 100;
                nums.forEach(function (s) { var m = /(\d+)$/.exec(s.trim()); if (m) max = Math.max(max, +m[1]); });
                return max + 1;
            }).catch(function () { return 101; });
            function newRequestModal(existing) {
                var deptSel = W.select(depts.map(function (d) { return [d['Подразделение'], d['Подразделение'] + ' (лимит ' + W.money(d['Лимит заявки']) + ')']; }), existing ? existing['Подразделение заявки'] : (depts[0] ? depts[0]['Подразделение'] : ''));
                var lines = (existing ? positionsOf(existing) : []).map(function (p) {
                    return { nom: p['Позиция'], qty: W.num(p['Кол-во заявки']) };
                });
                if (!lines.length) lines.push({ nom: nom[0] ? nom[0]['Номенклатура'] : '', qty: 1 });
                var editor = W.el('div', { 'class': 'pc-editor' });
                var sumView = W.el('div', { 'class': 'pc-kv-strong' });
                var limitView = W.el('div', { 'class': 'pc-muted' });
                function price(n) { return nomBy[n] ? W.num(nomBy[n]['Цена закупа']) : 0; }
                function total() { return C.sumRows(lines.map(function (l) { return { qty: l.qty, price: price(l.nom) }; })); }
                function refresh() {
                    var lim = deptBy[deptSel.value] ? W.num(deptBy[deptSel.value]['Лимит заявки']) : 0;
                    var c = C.requestCheck(total(), lim, secondStepOn());
                    sumView.textContent = 'Сумма: ' + W.money(total()) + (c.over > 0 ? ' — сверх лимита на ' + W.money(c.over) : '');
                    sumView.className = 'pc-kv-strong' + (c.over > 0 ? ' pc-bad' : '');
                    limitView.textContent = 'Лимит: ' + W.money(lim) + (c.needsSecond ? ' — потребуется второе согласование' : c.over > 0 ? ' — правило второго согласования выключено' : '');
                    editor.querySelectorAll('.pc-line select').forEach(function (s, i) { if (lines[i]) lines[i].nom = s.value; });
                    editor.querySelectorAll('.pc-line input').forEach(function (s, i) { if (lines[i]) lines[i].qty = W.num(s.value); });
                }
                function lineRow(l) {
                    var row = W.el('div', { 'class': 'pc-line' });
                    var s = W.select(nom.map(function (n) { return [n['Номенклатура'], n['Номенклатура'] + ' (' + W.money(n['Цена закупа']) + ')']; }), l.nom);
                    var q = W.el('input', { type: 'number', min: '1', step: '1', value: l.qty });
                    var del = W.btn('×', function () { lines.splice(lines.indexOf(l), 1); row.remove(); refresh(); });
                    s.addEventListener('change', refresh); q.addEventListener('input', refresh);
                    row.appendChild(s); row.appendChild(q); row.appendChild(del);
                    return row;
                }
                lines.forEach(function (l) { editor.appendChild(lineRow(l)); });
                var wrap = W.el('div', {}, [
                    W.field('Подразделение', deptSel),
                    W.el('div', { 'class': 'pc-muted', text: 'Заявитель: ' + W.ctx.user + ', дата: ' + W.fmtDate(W.TODAY) }),
                    editor,
                    W.btn('+ позиция', function () { var l = { nom: nom[0] ? nom[0]['Номенклатура'] : '', qty: 1 }; lines.push(l); editor.appendChild(lineRow(l)); refresh(); }),
                    sumView, limitView
                ]);
                deptSel.addEventListener('change', refresh);
                refresh();
                W.modal(existing ? 'Изменение заявки ' + existing['Заявка подразделения'] : 'Новая заявка', wrap, [
                    { text: existing ? 'Сохранить' : 'Отправить на согласование', cls: 'pc-primary', fn: async function (close) {
                        var sum = total();
                        var nextNum = await nextNumP;
                        var fields = { 'Подразделение заявки': deptSel.value, 'Заявитель': W.ctx.user,
                            'Дата заявки': existing ? existing['Дата заявки'] : W.TODAY, 'Сумма заявки': sum,
                            'Комментарий заявки': existing ? existing['Комментарий заявки'] : '' };
                        var reqName = existing ? existing['Заявка подразделения'] : 'З-' + nextNum;
                        var ops = [];
                        var headIdx;
                        if (existing) {
                            ops.push({ op: 'set', id: existing._id, fields: fields });
                            positionsOf(existing).forEach(function (p) { ops.push({ op: 'del', id: p._id }); });
                            headIdx = -1;
                        } else {
                            headIdx = ops.length;
                            ops.push({ op: 'new', id: 'Заявка подразделения', up: 1, fields: Object.assign({ 'Заявка подразделения': reqName, 'Статус заявки': 'На согласовании' }, fields) });
                        }
                        lines.forEach(function (l) {
                            if (!l.nom || !l.qty) return;
                            var f = { 'Позиция заявки': reqName + ' / ' + l.nom,
                                'Позиция': l.nom, 'Кол-во заявки': l.qty, 'Цена позиции': price(l.nom), 'Сумма позиции': l.qty * price(l.nom),
                                'Заявитель позиции': W.ctx.user };
                            ops.push(existing ? { op: 'new', id: 'Позиция заявки', up: existing._id, fields: f }
                                              : { op: 'new', id: 'Позиция заявки', up: ':id' + headIdx, fields: f });
                        });
                        return W.batch(ops).then(function (res) {
                            if (res && res.failed) throw new Error('Отказано операций: ' + res.failed);
                            close();
                            W.toast('Заявка сохранена');
                            return Promise.all([W.rows('Заявка подразделения'), W.rows('Позиция заявки', { up: 0 })]).then(function (x) {
                                reqs = x[0]; poss = x[1]; render();
                            });
                        }).catch(function (e) { W.toast(e.message, true); return false; });
                    } },
                    { text: 'Отмена' }
                ]);
            }
        });
    });
})();
