/* SED: Аудит доступа — журнал по всем документам с счётчиками. */
(function () {
    'use strict';
    var C = self.SedCore, W = self.Sed;

    W.mount(function () {
        return Promise.all([W.rows('Журнал доступа'), W.rows('Документ')]).then(function (r) {
            var jr = r[0], docs = r[1];
            var today = C.todayIso();
            var root = document.getElementById('sed-app');
            root.innerHTML = '';

            var head = W.el('div', 'sed-head');
            head.appendChild(W.el('h2', null, 'Аудит доступа'));
            head.appendChild(W.badge(jr.length + ' ' + C.plural(jr.length, 'запись', 'записи', 'записей') + ' журнала', 'blue'));
            root.appendChild(head);

            var week = {};
            jr.forEach(function (j) {
                var d = (j['Когда'] || '').slice(0, 10);
                var dd = d.split('.').reverse().join('-');
                if (!dd || dd < C.addDays(today, -7)) return;
                week[dd] = (week[dd] || 0) + 1;
            });
            var cards = W.el('div', 'sed-stats');
            ['Просмотр', 'Скачивание', 'Версия', 'Печать'].forEach(function (a) {
                var n = jr.filter(function (j) { return W.val(j['Журнал доступа']) === a; }).length;
                cards.appendChild(W.el('div', 'sed-stat',
                    '<b>' + n + '</b><span>' + W.esc(a) + '</span>'));
            });
            var days = Object.keys(week).sort();
            var last = days.length ? week[days[days.length - 1]] : 0;
            cards.appendChild(W.el('div', 'sed-stat', '<b>' + last + '</b><span>событий за последние сутки журнала</span>'));
            root.appendChild(cards);

            var tbl = W.el('table', 'sed-table');
            tbl.innerHTML = '<thead><tr><th>Действие</th><th>Документ</th><th>Кто</th><th>Когда</th></tr></thead>';
            var tb = W.el('tbody');
            jr.slice().reverse().forEach(function (j) {
                var tr = W.el('tr', 'sed-row');
                tr.innerHTML = '<td>' + W.badgeHtml(W.esc(W.val(j['Журнал доступа'])), 'muted') + '</td>' +
                    '<td>' + W.esc(W.val(j['Документ'])) + '</td>' +
                    '<td>' + W.esc(W.val(j['Кто'])) + '</td>' +
                    '<td class="sed-mono">' + W.esc(j['Когда'] || '') + '</td>';
                tr.onclick = function () { W.openDoc(W.refId(j['Документ'])); };
                tb.appendChild(tr);
            });
            if (!jr.length) tb.appendChild(W.el('tr', null, '<td colspan="4" class="sed-muted">Журнал пуст или закрыт ролью</td>'));
            tbl.appendChild(tb);
            root.appendChild(tbl);
        });
    });
})();
