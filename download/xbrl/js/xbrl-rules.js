/* Правила контроля: библиотека контрольных соотношений как данные (формула, допуск, серьёзность, ответственный), предпросмотр на периоде, параметры проверки. */
(function () {
    'use strict';
    var P = window.Xb, C = P.core, N = C.fmtN, kind = '';
    function again() { P.resetModel(); render(); }
    function fail(e) { P.toast(e.message || e, true); }
    function people(M) { var m = {}; M.inds.forEach(function (i) { if (i.login) m[i.login] = i.resp; }); return Object.keys(m).map(function (l) { return [l, m[l]]; }); }
    function ruleModal(M, period, A, r) {
        var isNew = !r; r = r || { code: '', name: '', kind: 'Внутри формы', left: '', op: '=', right: '', tol: '', tolPct: '', severity: 'Ошибка', expl: '', active: true, login: '', resp: '' };
        var known = M.inds.map(function (i) { return i.code; }), ppl = people(M);
        var f = {
            code: P.input('text', r.code, { placeholder: 'R-BAL-07', disabled: isNew ? undefined : 'disabled' }), name: P.input('text', r.name), kind: P.select(['Внутри формы', 'Между формами', 'С прошлым периодом'], r.kind),
            left: P.input('text', r.left, { placeholder: 'BAL-100' }), op: P.select(C.OPS.map(function (o) { return [o, o]; }), r.op), right: P.input('text', r.right, { placeholder: 'BAL-010 + BAL-040' }),
            tol: P.input('number', r.tol === '' ? '' : C.num(r.tol), { step: 'any', placeholder: 'по умолчанию' }), pct: P.input('number', r.tolPct === '' ? '' : C.num(r.tolPct), { step: 'any', placeholder: 'для динамики' }),
            sev: P.select(['Ошибка', 'Предупреждение'], r.severity), expl: P.input('textarea', r.expl, { rows: 2 }), who: P.select(ppl, r.login), on: P.input('checkbox', '')
        };
        f.on.checked = r.active; if (!r.login && ppl.length) f.who.value = ppl[0][0];
        var out = P.el('div', { 'class': 'xb-note', text: 'Нажмите «Проверить на периоде», чтобы увидеть результат на числах ' + period.name + '.', style: 'margin-top:8px' });
        function cur() { return { code: f.code.value.trim(), left: f.left.value.trim(), op: f.op.value, right: f.right.value.trim(), tol: f.tol.value, tolPct: f.pct.value }; }
        function preview() {
            var c = cur(), errs = C.validateRule(c, known);
            if (errs.length) { out.className = 'xb-warnbox xb-e'; out.textContent = errs.join('. '); return false; }
            var x = C.evalRule(c, A.cur, A.prev, M.par);
            out.className = 'xb-note'; out.textContent = x.status === 'skip' ? 'Не проверено: ' + x.note : (x.status === 'ok' ? 'Выполняется: ' : 'Не выполняется: ') + x.text + (x.diff !== null && c.op !== 'динамика' ? ' (разница ' + N(x.diff) + ')' : '');
            return true;
        }
        var body = P.el('div', {}, [P.el('div', { 'class': 'xb-grid2' }, [P.field('Код правила', f.code), P.field('Название', f.name), P.field('Вид контроля', f.kind), P.field('Серьёзность', f.sev), P.field('Левая часть', f.left, 'коды показателей, + и -, @prev - прошлый период'), P.field('Сравнение', f.op), P.field('Правая часть', f.right),
            P.field('Допуск, тыс. руб.', f.tol, 'пусто - из параметров (' + M.par.tol + ')'), P.field('Допуск динамики, %', f.pct, 'для сравнения «динамика»'), P.field('Ответственный', f.who)]), P.field('Пояснение для бухгалтера', f.expl), P.field('Правило включено', f.on), out]);
        var dis = !P.canWrite('Правило контроля');
        P.modal(isNew ? 'Новое правило' : r.code + ': ' + r.name, body, [{ text: 'Закрыть' }, { text: 'Проверить на периоде', fn: function () { preview(); return false; } }].concat(dis ? [] : [{ text: 'Сохранить', cls: 'xb-primary', fn: function (close, btn) {
            var c = cur(); c.name = f.name.value.trim(); var errs = C.validateRule(c, known); if (!c.name) errs.push('Нужно название');
            if (isNew && M.ruleBy[c.code]) errs.push('Правило с таким кодом уже есть');
            if (errs.length) { out.className = 'xb-warnbox xb-e'; out.textContent = errs.join('. '); return false; }
            var fields = { 'Название правила': c.name, 'Вид контроля': f.kind.value, 'Левая часть формулы': c.left, 'Сравнение': c.op, 'Правая часть формулы': c.right, 'Допуск, тыс. руб': f.tol.value, 'Допуск динамики, %': f.pct.value, 'Серьёзность': f.sev.value, 'Пояснение для бухгалтера': f.expl.value, 'Правило включено': f.on.checked ? 'да' : 'нет', 'Ответственный по правилу': f.who.options[f.who.selectedIndex].textContent, 'Логин ответственного по правилу': f.who.value };
            var ops; if (isNew) { fields['Правило контроля'] = c.code; fields['Происхождение правила'] = 'добавлено пользователем, не из таксономии ЦБ'; fields['Порядок правила'] = M.rules.length + 1; ops = [{ op: 'new', id: 'Правило контроля', up: 1, fields: fields }]; } else ops = [{ op: 'set', id: r.id, fields: fields }];
            P.withLog(ops, period, (isNew ? 'Добавлено правило ' : 'Изменено правило ') + c.code + ': ' + c.left + ' ' + c.op + ' ' + c.right);
            btn.disabled = true; P.batch(ops).then(function () { close(); P.toast('Правило сохранено: перепроверьте период'); again(); }).catch(function (e) { btn.disabled = false; fail(e); }); return false;
        } }]), true);
    }
    function render() {
        P.mount(function (host, M) {
            var period = P.period(M), A = P.analyze(M, period), resBy = {}; A.run.results.forEach(function (x) { resBy[x.rule.code] = x; });
            var canEdit = P.canWrite('Правило контроля');
            P.head('Правила контроля', 'Библиотека контрольных соотношений: внутри формы, между формами и с прошлым периодом. Правило - строка данных: формула, допуск, серьёзность, ответственный.').forEach(function (e) { host.appendChild(e); });
            host.appendChild(P.el('div', { 'class': 'xb-note', html: '<b>Правила демо.</b> Они показывают, как работает проверка, и не являются официальными контрольными соотношениями Банка России. Официальный набор и их обновление при смене таксономии подключим по заявке.' }));
            var kinds = ['', 'Внутри формы', 'Между формами', 'С прошлым периодом'];
            host.appendChild(P.el('div', { 'class': 'xb-filter' }, kinds.map(function (k) { return P.el('button', { type: 'button', 'class': 'xb-pillbtn' + (k === kind ? ' xb-pillbtn-on' : ''), text: k || 'Все (' + M.rules.length + ')', onclick: function () { kind = k; render(); } }); }).concat(canEdit ? [P.el('span', { 'class': 'xb-grow' }), P.btn('Новое правило', function () { ruleModal(M, period, A, null); }, 'xb-primary')] : [])));
            var list = M.rules.filter(function (r) { return !kind || r.kind === kind; });
            host.appendChild(P.table([
                { t: 'Код', html: function (r) { return '<span class="xb-code">' + P.esc(r.code) + '</span>'; } }, { t: 'Правило', html: function (r) { return P.esc(r.name); } }, { t: 'Вид', k: 'kind' },
                { t: 'Соотношение', html: function (r) { return '<span class="xb-code">' + P.esc(r.left + ' ' + r.op + ' ' + r.right) + '</span>'; } },
                { t: 'Допуск', html: function (r) { return r.op === 'динамика' ? '±' + (C.num(r.tolPct) || M.par.pct) + '%' : C.hasVal(r.tol) ? '±' + N(C.num(r.tol)) : '±' + M.par.tol + ' (общий)'; } }, { t: 'Серьёзность', html: function (r) { return P.sevBadge(r.severity); } },
                { t: 'Ответственный', k: 'resp' }, { t: period.name, html: function (r) { var x = resBy[r.code]; return !r.active ? P.badge('выключено', 'muted') : !x ? '' : x.status === 'ok' ? P.badge('сходится', 'good') : x.status === 'skip' ? P.badge('нет данных', 'muted') : P.badge('не сходится', r.severity === 'Предупреждение' ? 'warn' : 'bad'); } }],
            list, { onrow: function (r) { ruleModal(M, period, A, r); }, rowCls: function (r) { return r.active ? '' : 'xb-r-calc'; } }));
            host.appendChild(P.el('h2', { text: 'Параметры проверки' }));
            host.appendChild(P.el('p', { 'class': 'xb-sub', text: 'Спорные места у каждой организации свои: допуск округления, порог динамики, что блокирует подпись. Меняется здесь, без программиста.' }));
            var rows = Object.keys(M.parRow).map(function (k) { return M.parRow[k]; });
            host.appendChild(P.table([{ t: 'Параметр', k: 'name' }, { t: 'Значение', node: function (p) {
                var inp = P.input('number', p.v, { step: 'any', disabled: canEdit ? undefined : 'disabled' }); inp.addEventListener('change', function () {
                    var ops = [{ op: 'set', id: p.id, fields: { 'Величина параметра': C.num(inp.value) } }]; P.withLog(ops, period, 'Параметр «' + p.name + '»: ' + N(p.v) + ' > ' + N(C.num(inp.value)));
                    P.batch(ops).then(function () { P.toast('Параметр сохранён'); again(); }).catch(fail); });
                return P.el('span', { 'class': 'xb-edit' }, [inp]); } }, { t: 'Пояснение', k: 'note' }], rows));
            host.appendChild(P.optNote('Официальные контрольные соотношения ЦБ как набор правил, проверка заполненности граф и разбор файлов прошлых отправок для подбора правил - опции: подключим в день обращения.'));
        });
    }
    window.addEventListener('hashchange', render);
    render();
})();
