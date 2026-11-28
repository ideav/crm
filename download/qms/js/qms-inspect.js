/* QMS: экран «Входной контроль». Приёмка партии сырья с протоколом по чек-листу: заключение считается сразу, отклонение уводит партию в карантин и заводит несоответствие. */
(function () {
    'use strict';
    var Q = window.Qms, C = Q.core;
    function render(host, M) {
        host.innerHTML = '';
        var wrap = Q.el('div', { 'class': 'q-phone' });
        host.appendChild(Q.el('h1', { text: 'Входной контроль' }));
        host.appendChild(Q.el('p', { 'class': 'q-sub', text: 'Приёмка партии сырья в 5 касаний. Протокол по чек-листу: если показатель вне допуска, партия сразу уходит в карантин (склад видит красный статус), а несоответствие заводится с классом и сроком.' }));
        var can = Q.canWrite('Протокол входного контроля') && Q.canWrite('Партия сырья');
        var mat = Q.pickList(M.mats.map(function (m) { return [m.name, m.name]; }), '', false), sup = Q.pickList(M.sups.map(function (s) { return s.name; }), '', false), kg = Q.input('number', '1000', { min: 1 }), inv = Q.input('text', '', { placeholder: 'ТН-12345' }),
            org = Q.pickList(['В норме', 'Посторонний запах', 'Посторонние вкрапления', 'Повреждена тара'], 'В норме', false), hum = Q.input('number', '', { step: '0.01', min: 0 }), doc = Q.pickList(['Есть', 'Нет'], 'Есть', false), res = Q.el('div', { 'class': 'q-note' }), err = Q.el('div', {});
        var hint = Q.el('small', { 'class': 'q-muted' }); mat.selectedIndex = 0; sup.selectedIndex = 0;
        function calc() {
            var m = M.matBy[mat.value]; if (m && M.matBy[mat.value].sup && sup.dataset.auto !== '0') sup.value = m.sup; hint.textContent = m && m.humMax ? 'допуск влажности не более ' + String(m.humMax).replace('.', ',') + '%' : 'влажность для этого материала не нормируется';
            var r = C.inspect({ hum: hum.value, org: org.value, doc: doc.value }, m);
            res.className = 'q-note ' + (r.result === 'Годна' ? '' : 'q-e'); res.innerHTML = r.result === 'Годна' ? '<b>Годна</b>: партия принимается на склад.' : '<b>Отклонение</b>: ' + Q.esc(r.why.join('; ')) + '. Партия уйдёт в карантин, будет заведено несоответствие.';
            return r;
        }
        sup.onchange = function () { sup.dataset.auto = '0'; };
        [mat, hum, org, doc].forEach(function (x) { x.onchange = calc; x.oninput = calc; });
        wrap.appendChild(Q.el('div', { 'class': 'q-card' }, [Q.field('Материал', mat, null), hint, Q.field('Поставщик', sup), Q.field('Количество, кг', kg), Q.field('Накладная', inv), Q.field('Органолептика', org), Q.field('Влажность факт, %', hum), Q.field('Документы поставки', doc), res, err,
            Q.btn('Принять партию', function () {
                err.innerHTML = ''; var r = calc(), m = M.matBy[mat.value];
                if (m.humMax > 0 && hum.value === '') { err.innerHTML = '<div class="q-warnbox q-e">Укажите влажность.</div>'; return; }
                var rawNo = Q.nextNo(M.raws, 'ПС-26-'), pNo = Q.nextNo(M.protocols, 'ВК-26-'), bad = r.result !== 'Годна', ops = [];
                ops.push({ op: 'new', id: 'Партия сырья', up: 1, fields: { 'Партия сырья': rawNo, 'Материал': mat.value, 'Поставщик': sup.value, 'Дата приёмки': C.isoOf(M.today), 'Количество, кг': kg.value, 'Накладная': inv.value || 'без номера', 'Состояние партии': bad ? 'Карантин' : 'Годна', 'Дата блокировки': bad ? C.isoOf(M.today) : '', 'Основание блокировки': bad ? 'Входной контроль: ' + r.why.join('; ') : '' } });
                var ncrNo = '';
                if (bad && Q.canWrite('Несоответствие')) {
                    var n = C.ncrFromInspection(r.why, rawNo, mat.value); ncrNo = Q.nextNo(M.ncrs, 'НС-26-');
                    ops.push({ op: 'new', id: 'Несоответствие', up: 1, fields: { 'Несоответствие': ncrNo, 'Описание несоответствия': n.text, 'Класс несоответствия': n.cls, 'Статус несоответствия': 'Зарегистрировано', 'Дата выявления': C.isoOf(M.today), 'Срок устранения': C.isoOf(C.dueFor(M.today, n.cls, M.classes)), 'Источник': 'Входной контроль', 'Партия сырья': rawNo, 'Поставщик': sup.value, 'Причина': n.cause, 'Участок': 'Склад сырья', 'Решение по партии': 'Ждёт решения', 'Логин владельца': 'нет', 'Логин регистратора': Q.ctx.user || 'нет' } });
                }
                var pf = { 'Протокол входного контроля': pNo, 'Партия сырья': rawNo, 'Дата контроля': C.isoOf(M.today), 'Органолептика': org.value, 'Документы поставки': doc.value, 'Результат контроля': r.result, 'Логин контролёра': Q.ctx.user || 'нет' };
                if (M.me) pf['Контролёр'] = M.me.name; if (hum.value !== '') pf['Влажность факт, %'] = hum.value; if (ncrNo) pf['Несоответствие'] = ncrNo; ops.push({ op: 'new', id: 'Протокол входного контроля', up: 1, fields: pf });
                if (Q.canWrite('Журнал качества')) ops.push(Q.logOp(M, rawNo, 'Входной контроль ' + pNo + ': ' + r.result.toLowerCase() + (bad ? '; партия в карантине, ' + (ncrNo || 'несоответствие не заведено') : '')));
                Q.batch(ops).then(function () { Q.toast(bad ? rawNo + ' в карантине' + (ncrNo ? ', ' + ncrNo + ' заведено' : '') : rawNo + ' принята'); Q.reload(function (M2) { render(host, M2); }); }).catch(function (e) { Q.toast(e.message, true); });
            }, can ? 'q-primary' : 'q-disabled')]));
        if (!can) wrap.appendChild(Q.el('p', { 'class': 'q-note', text: 'У вашей роли нет права записи протоколов: форма показана для просмотра.' }));
        host.appendChild(wrap); calc();
        host.appendChild(Q.el('h2', { text: 'Последние протоколы' }));
        var list = M.protocols.slice().sort(function (a, b) { return b.date - a.date || b.no.localeCompare(a.no); }).slice(0, 25);
        host.appendChild(Q.table([
            { t: 'Протокол', html: function (p) { return '<b>' + Q.esc(p.no) + '</b><br><small class="q-muted">' + C.fmtD(p.date) + '</small>'; } },
            { t: 'Партия', html: function (p) { var r = M.I.rawBy[p.rawNo]; return Q.esc(p.rawNo) + (r ? '<br><small class="q-muted">' + Q.esc(r.mat) + ', ' + Q.esc(r.sup) + '</small>' : ''); } },
            { t: 'Влажность', num: true, html: function (p) { return p.hum === '' ? '-' : String(p.hum).replace('.', ','); } },
            { t: 'Заключение', html: function (p) { return Q.badge(p.result, p.result === 'Годна' ? 'good' : 'bad'); } },
            { t: 'Партия сейчас', html: function (p) { var r = M.I.rawBy[p.rawNo]; return r ? Q.stateBadge(r.state) : ''; } },
            { t: 'Несоответствие', html: function (p) { return p.ncrNo ? '<a href="' + Q.url('registry') + '#open=' + encodeURIComponent(p.ncrNo) + '">' + Q.esc(p.ncrNo) + '</a>' : ''; } }
        ], list, { rowCls: function (p) { return p.result === 'Годна' ? '' : 'q-r-red'; } }));
    }
    Q.mount(render);
})();
