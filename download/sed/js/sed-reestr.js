/* SED: Реестр документов — фильтры по виду/статусу/контрагенту, клик — карточка. */
(function () {
    'use strict';
    var C = self.SedCore, W = self.Sed;

    W.mount(function () {
        return Promise.all([
            W.rows('Документ'),
            W.rows('Вид документа'), W.rows('Статус документа'), W.rows('Контрагент'),
            W.soft('object/' + W.tid('Настройки СЭД') + '/?JSON_OBJ&NAMED')
        ]).then(function (r) {
            var docs = r[0], kinds = r[1], stats = r[2], partners = r[3], settings = r[4][0] || {};
            var root = document.getElementById('sed-app');
            root.innerHTML = '';

            var st = { kind: '', status: '', partner: '', q: '' };

            var head = W.el('div', 'sed-head');
            head.appendChild(W.el('h2', null, 'Реестр документов'));
            head.appendChild(W.badge(docs.length + ' ' + C.plural(docs.length, 'документ', 'документа', 'документов'), 'blue'));
            var search = W.el('input', 'sed-input sed-search');
            search.placeholder = 'Подстрока в названии или номере…';
            search.oninput = function () { st.q = search.value.toLowerCase(); draw(); };
            head.appendChild(search);
            root.appendChild(head);

            if (settings.id) {
                var note = W.el('div', 'sed-note', C.crossDeptNote(settings));
                root.appendChild(note);
            }

            var bar = W.el('div', 'sed-filters');
            [['Все виды', kinds, 'kind'], ['Все статусы', stats, 'status'], ['Все контрагенты', partners, 'partner']].forEach(function (f) {
                var sel = W.el('select', 'sed-input');
                sel.appendChild(W.el('option', null, f[0]));
                var fname = f[2] === 'kind' ? 'Вид документа' : f[2] === 'status' ? 'Статус документа' : 'Контрагент';
                f[1].forEach(function (o) {
                    var op = W.el('option', null, W.esc(W.val(o[fname])));
                    sel.appendChild(op);
                });
                sel.onchange = function () { st[f[2]] = sel.selectedIndex ? sel.value : ''; draw(); };
                bar.appendChild(sel);
            });
            root.appendChild(bar);

            var box = W.el('div');
            root.appendChild(box);

            function filtered() {
                return docs.filter(function (d) {
                    if (st.kind && W.val(d['Вид']) !== st.kind) return false;
                    if (st.status && W.val(d['Статус документа']) !== st.status) return false;
                    if (st.partner && W.val(d['Контрагент']) !== st.partner) return false;
                    if (st.q && (W.val(d['Документ']) + ' ' + (d['Номер документа'] || '')).toLowerCase().indexOf(st.q) < 0) return false;
                    return true;
                });
            }
            function draw() {
                box.innerHTML = '';
                var rows = filtered();
                var tbl = W.el('table', 'sed-table');
                tbl.innerHTML = '<thead><tr><th>Документ</th><th>Номер</th><th>Вид</th><th>Контрагент</th><th>Дата</th><th>Статус</th><th>Ответственный</th></tr></thead>';
                var tb = W.el('tbody');
                rows.forEach(function (d) {
                    var tr = W.el('tr', 'sed-row');
                    tr.innerHTML =
                        '<td>' + W.esc(W.val(d['Документ'])) + '</td>' +
                        '<td class="sed-mono">' + W.esc(d['Номер документа'] || '') + '</td>' +
                        '<td>' + W.esc(W.val(d['Вид'])) + '</td>' +
                        '<td>' + W.esc(W.val(d['Контрагент'])) + '</td>' +
                        '<td>' + W.esc(d['Дата документа'] || '') + '</td>' +
                        '<td>' + W.badgeHtml(W.esc(W.val(d['Статус документа'])), W.statusKind(W.val(d['Статус документа']))) + '</td>' +
                        '<td>' + W.esc(W.val(d['Ответственный'])) + '</td>';
                    tr.onclick = function () { W.openDoc(d.id); };
                    tb.appendChild(tr);
                });
                if (!rows.length) tb.appendChild(W.el('tr', null, '<td colspan="7" class="sed-muted">Нет документов по фильтру</td>'));
                tbl.appendChild(tb);
                box.appendChild(tbl);
            }
            draw();
        });
    });
})();
