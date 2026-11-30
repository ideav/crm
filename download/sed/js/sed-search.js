/* SED: Поиск по смыслу — запрос словами, результат по описанию, а не по имени файла. */
(function () {
    'use strict';
    var C = self.SedCore, W = self.Sed;

    W.mount(function () {
        return Promise.all([W.rows('Документ')]).then(function (r) {
            var docs = r[0].map(function (d) {
                return {
                    id: d.id, name: W.val(d['Документ']), number: d['Номер документа'] || '',
                    kind: W.val(d['Вид']), partner: W.val(d['Контрагент']),
                    status: W.val(d['Статус документа']), date: d['Дата документа'] || '',
                    summary: d['Краткое содержание'] || ''
                };
            });
            var root = document.getElementById('sed-app');
            root.innerHTML = '';

            var head = W.el('div', 'sed-head');
            head.appendChild(W.el('h2', null, 'Поиск по смыслу'));
            head.appendChild(W.badge('по описанию и реквизитам', 'blue'));
            root.appendChild(head);

            var wrap = W.el('div', 'sed-search-panel');
            var inp = W.el('input', 'sed-input sed-search-big');
            inp.placeholder = 'Например: где договор с АО Пример на оборудование';
            wrap.appendChild(inp);
            var go = W.btn('Найти', 'btn-primary', run);
            inp.onkeydown = function (e) { if (e.key === 'Enter') run(); };
            wrap.appendChild(go);
            root.appendChild(wrap);

            var hint = W.el('div', 'sed-note', 'Находит по словам и синонимам, даже если ни одно из них не входит в имя файла: «скан_0041.pdf» находится по описанию «поставка двух обрабатывающих центров с АО Пример».');
            root.appendChild(hint);

            var box = W.el('div');
            root.appendChild(box);

            function run() {
                var q = inp.value.trim();
                if (!q) return;
                var res = C.semanticSearch(docs, q, { limit: 8 });
                box.innerHTML = '';
                box.appendChild(W.el('p', 'sed-muted', q ? 'Запрос: «' + W.esc(q) + '» — найдено ' + res.length + ' из ' + docs.length : ''));
                if (!res.length) {
                    box.appendChild(W.el('div', 'sed-empty', 'Ничего не нашлось. Попробуйте другими словами: «перевозка», «кровля», «канцтовары».'));
                    return;
                }
                res.forEach(function (d) {
                    var card = W.el('div', 'sed-card sed-row');
                    var hits = (d.hit || []).map(function (h) { return '<span class="sed-hit">' + W.esc(h) + '</span>'; }).join(' ');
                    card.innerHTML =
                        '<div class="sed-card-title">' + W.esc(d.name) + ' <span class="sed-mono">' + W.esc(d.number) + '</span> ' +
                        W.badgeHtml(W.esc(d.status), W.statusKind(d.status)) + '</div>' +
                        '<div class="sed-card-sub">' + W.esc(d.kind) + ' · ' + W.esc(d.partner || 'без контрагента') + ' · ' + W.esc(d.date) +
                        ' · совпадения: ' + hits + ' · вес ' + d.score + '</div>' +
                        '<div class="sed-card-text">' + W.esc((d.summary || '').slice(0, 220)) + (d.summary && d.summary.length > 220 ? '…' : '') + '</div>';
                    card.onclick = function () { W.openDoc(d.id); };
                    box.appendChild(card);
                });
            }
            /* первый клик демо: подставляем сцену боли */
            inp.value = 'где договор с АО Пример на оборудование';
            run();
        });
    });
})();
