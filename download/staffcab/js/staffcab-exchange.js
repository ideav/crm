/* Личный кабинет сотрудника: «Обмен с учётом». Партии выгрузки и строки «показатель - значение»: что и когда ушло в 1С, что принято, что с ошибкой. */
(function () {
    'use strict';
    var P = window.Staff, C = P.core;

    function linesOf(M, b) { return M.lines.filter(function (l) { return l.batch === b.name; }); }
    function isErr(l) { return /^ошибка/.test(l.st); }
    function confirmBatch(M, b, rerender) {
        var ls = linesOf(M, b), ops = [];
        ls.forEach(function (l) { if (l.st !== 'принято') ops.push({ op: 'set', id: l.id, fields: { 'Статус строки учёта': 'принято' } }); });
        ops.push({ op: 'set', id: b.id, fields: { 'Ответ учёта': 'принято' + (ls.some(isErr) ? ' после исправления' : '') } });
        return P.batch(ops).then(function () { P.toast('Партия ' + b.name + ': принято учётом'); P.reload(rerender); }).catch(function (e) { P.toast(e.message, true); });
    }
    function openBatch(M, b, rerender) {
        var ls = linesOf(M, b), canW = P.canWrite('Партия выгрузки'), pending = b.answer !== 'принято';
        var btns = [{ text: 'Закрыть' }];
        if (canW && pending) btns.unshift({ text: ls.some(isErr) ? 'Исправлено - отправить заново' : 'Учёт принял партию', cls: 'sc-primary', fn: function () { confirmBatch(M, b, rerender); } });
        P.modal('Партия ' + b.name, P.el('div', {}, [
            P.el('p', { html: P.esc(b.system) + ', выгрузил ' + P.esc(b.who) + ', ' + P.esc(b.when) + '. Ответ учёта: <b>' + P.esc(b.answer) + '</b>' }),
            P.table([{ t: 'Заявление', k: 'no' }, { t: 'Табельный', k: 'tab' }, { t: 'Показатель', k: 'ind' }, { t: 'Значение', k: 'val' }, { t: 'Статус', html: function (l) { return isErr(l) ? '<span class="sc-red">' + P.esc(l.st) + '</span>' : P.esc(l.st); } }], ls, { rowCls: function (l) { return isErr(l) ? 'sc-row-hl' : ''; } })
        ]), btns, true);
    }
    function render(host, M) {
        host.innerHTML = '';
        var rerender = function (M2) { render(host, M2); };
        P.head('Обмен с учётом', 'Каждая заявка уходит в учётную систему набором строк «показатель - значение», а не файлом. Журнал показывает, что и когда выгружено и что учёт принял.').forEach(function (n) { host.appendChild(n); });
        var bad = M.lines.filter(isErr).length, pend = M.batches.filter(function (b) { return b.answer !== 'принято' && !/ошибк/.test(b.answer); }).length;
        var errBatches = M.batches.filter(function (b) { return /ошибк/.test(b.answer); }).length;
        host.appendChild(P.el('div', { 'class': 'sc-kpis' }, [P.kpi('Партий выгрузки', String(M.batches.length), 'за период с 26.10.2026'), P.kpi('Строк передано', String(M.lines.length), 'параметры заявок полями'),
            P.kpi('Строки с ошибкой', String(bad), errBatches ? 'партий с ошибкой: ' + errBatches : 'ошибок нет', bad ? 'bad' : 'good'), P.kpi('Ждут ответа учёта', String(pend), 'партии отправлены сегодня', pend ? 'warn' : '')]));
        host.appendChild(P.table([{ t: 'Партия', html: function (b) { return '<b>' + P.esc(b.name) + '</b>'; } }, { t: 'Когда', k: 'when' }, { t: 'Строк', num: true, k: 'n' }, { t: 'Система', k: 'system' }, { t: 'Выгрузил', k: 'who' },
            { t: 'Ответ учёта', html: function (b) { return /ошибк/.test(b.answer) ? P.badge(b.answer, 'bad') : b.answer === 'принято' ? P.badge(b.answer, 'good') : P.badge(b.answer, 'warn'); } }],
            M.batches, { onrow: function (b) { openBatch(M, b, rerender); }, empty: 'Выгрузок ещё не было' }));
        host.appendChild(P.el('p', { 'class': 'sc-muted sc-foot', text: 'Прямой коннектор с ЗУП КОРП 3.1 / 2.5, КА и ERP, расписание обмена и повтор по ошибке - по запросу; в демо ответ учёта подтверждается вручную.' }));
    }
    P.need = ['Партия выгрузки', 'Строка выгрузки'];
    P.mount(render);
})();
