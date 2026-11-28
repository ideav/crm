/* Личный кабинет сотрудника: «Каталог заявлений». Свои виды заявлений, срок, исполнитель, маршрут согласования, поля, правила автоотказа - настройка компании без программиста. */
(function () {
    'use strict';
    var P = window.Staff, C = P.core;
    var TYPES = ['текст', 'число', 'дата', 'список'];

    function execList(M) { var m = {}; M.kinds.forEach(function (k) { if (k.exec) m[k.exec] = k.execLogin; }); return m; }
    function checkbox(v) { var c = P.el('input', { type: 'checkbox' }); c.checked = !!v; return c; }
    function b1(v) { return v ? 1 : ''; }

    /* Редактор вида: k - существующий вид или null (новый). */
    function editKind(M, k, rerender) {
        var W = P.canWrite('Вид заявления'), ex = execList(M), isNew = !k;
        var f = {
            name: P.input('text', k ? k.name : '', { disabled: !isNew }), days: P.input('number', k ? k.days : 3, { min: '1', max: '60' }),
            exec: P.select([['', 'не назначен']].concat(Object.keys(ex).map(function (n) { return [n, n]; })), k ? k.exec : ''),
            route: P.select(M.routes.map(function (r) { return [r.name, r.name + ' (' + r.text + ')']; }), k ? k.route : M.routes[0].name),
            note: P.input('textarea', k ? k.note : ''), active: checkbox(k ? k.active : true), exp: checkbox(k ? k.exp : false), sign: checkbox(k ? k.sign : false)
        };
        var rows = (k ? k.fields : []).map(function (x) { return { id: x.id, name: x.name, type: x.type, required: x.required, opt: x.opt, ord: x.order }; });
        if (isNew && !rows.length) rows.push({ name: '', type: 'текст', required: true, opt: '' });
        var box = P.el('div', { 'class': 'sc-edit' });
        function drawFields() {
            box.innerHTML = '';
            rows.forEach(function (r, i) {
                var nm = P.input('text', r.name, { placeholder: 'Название поля' }), tp = P.select(TYPES, r.type), rq = checkbox(r.required), op = P.input('text', r.opt, { placeholder: 'Варианты через ;' });
                nm.addEventListener('input', function () { r.name = nm.value; }); tp.addEventListener('change', function () { r.type = tp.value; }); rq.addEventListener('change', function () { r.required = rq.checked; }); op.addEventListener('input', function () { r.opt = op.value; });
                box.appendChild(P.el('div', { 'class': 'sc-fieldrow' }, [nm, tp, P.el('label', { 'class': 'sc-inline' }, [rq, ' обязательное']), op, P.btn('Убрать', function () {
                    if (r.id) { P.post('_m_del/' + r.id + '?JSON', {}).then(function () { rows.splice(i, 1); drawFields(); }).catch(function (e) { P.toast(e.message, true); }); } else { rows.splice(i, 1); drawFields(); }
                }, 'sc-small')]));
            });
        }
        drawFields();
        var body = P.el('div', {}, [
            P.el('div', { 'class': 'sc-grid2' }, [P.field('Название вида', f.name), P.field('Срок, рабочих дней', f.days), P.field('Исполнитель', f.exec), P.field('Маршрут согласования', f.route)]),
            P.field('Пояснение сотруднику', f.note),
            P.el('div', { 'class': 'sc-bar' }, [P.el('label', { 'class': 'sc-inline' }, [f.active, ' вид действует']), P.el('label', { 'class': 'sc-inline' }, [f.exp, ' идёт в учёт строками']), P.el('label', { 'class': 'sc-inline' }, [f.sign, ' идёт в подпись (КЭДО, #991)'])]),
            P.el('h3', { text: 'Поля заявления' }), box, P.btn('Добавить поле', function () { rows.push({ name: '', type: 'текст', required: false, opt: '' }); drawFields(); }, 'sc-small')
        ]);
        var buttons = [{ text: 'Закрыть' }];
        if (W) buttons.unshift({ text: 'Сохранить', cls: 'sc-primary', fn: function (close, bt) {
            var name = f.name.value.trim(), days = C.num(f.days.value);
            if (!name) { P.toast('Укажите название вида', true); return false; }
            if (days < 1) { P.toast('Срок - не меньше одного рабочего дня', true); return false; }
            var okRows = rows.filter(function (r) { return r.name.trim(); }), ops = [], sel = f.exec.value;
            var kf = { 'Срок вида, раб. дн': days, 'Ответственный по виду': sel || 'не назначен', 'Логин ответственного': sel ? (ex[sel] || 'нет') : 'нет', 'Маршрут согласования': f.route.value, 'Пояснение для сотрудника': f.note.value, 'Вид действует': b1(f.active.checked), 'Передаётся в учёт': b1(f.exp.checked), 'Передаётся в подпись': b1(f.sign.checked) };
            if (isNew) { kf['Вид заявления'] = name; kf['Свой вид компании'] = 1; kf['Порядок вида'] = M.kinds.length + 1; ops.push({ op: 'new', id: 'Вид заявления', up: 1, fields: kf }); } else ops.push({ op: 'set', id: k.id, fields: kf });
            okRows.forEach(function (r, i) {
                var rf = { 'Тип поля': r.type, 'Обязательное поле': b1(r.required), 'Варианты поля': r.type === 'список' ? r.opt : '', 'Порядок поля': i + 1 };
                if (r.id) ops.push({ op: 'set', id: r.id, fields: rf }); else { rf['Поле вида заявления'] = r.name.trim(); rf['Вид заявления'] = name; ops.push({ op: 'new', id: 'Поле вида заявления', up: 1, fields: rf }); }
            });
            bt.disabled = true;
            P.batch(ops).then(function () { close(); P.toast(isNew ? 'Вид «' + name + '» добавлен в каталог' : 'Вид сохранён'); P.reload(rerender); }).catch(function (e) { bt.disabled = false; P.toast(e.message, true); });
            return false;
        } });
        P.modal(isNew ? 'Новый вид заявления' : k.name, body, buttons, true);
    }

    function ruleRow(M, k, r, rerender) {
        var W = P.canWrite('Правило отказа');
        var on = checkbox(r.on), lim = P.input('number', r.limit, { min: '0', step: '1' });
        on.disabled = !W; lim.disabled = !W || r.type === C.RULE.BALANCE;
        function save() { P.update(r.id, { 'Правило включено': b1(on.checked), 'Порог правила': lim.value || 0 }).then(function () { P.toast('Правило «' + r.name + '»: ' + (on.checked ? 'включено, порог ' + lim.value : 'выключено')); P.reload(rerender); }).catch(function (e) { P.toast(e.message, true); }); }
        on.addEventListener('change', save); lim.addEventListener('change', save);
        return { name: r.name, kind: k.name, cond: r.type, on: on, lim: lim, text: r.text };
    }

    function render(host, M) {
        host.innerHTML = '';
        var W = P.canWrite('Вид заявления'), rerender = function (M2) { render(host, M2); };
        P.head('Каталог заявлений', 'Виды заявлений компании: срок, исполнитель, маршрут согласования, поля и правила автоотказа. Свой вид добавляется настройкой, без разработки.').forEach(function (n) { host.appendChild(n); });
        host.appendChild(P.el('div', { 'class': 'sc-bar' }, [P.el('span', { 'class': 'sc-grow' }), W ? P.btn('Добавить вид заявления', function () { editKind(M, null, rerender); }, 'sc-primary') : P.el('span', { 'class': 'sc-muted', text: 'Каталог - только чтение; правит HR-директор.' })]));
        host.appendChild(P.table([
            { t: 'Вид', html: function (k) { return '<b>' + P.esc(k.name) + '</b>' + (k.own ? ' ' + P.badge('свой вид', 'violet') : '') + (k.active ? '' : ' ' + P.badge('выключен', 'muted')); } },
            { t: 'Срок', num: true, html: function (k) { return C.plural(k.days, 'раб. день', 'раб. дня', 'раб. дней'); } },
            { t: 'Исполнитель', html: function (k) { return k.exec ? P.esc(k.exec) : '<span class="sc-red">не назначен</span>'; } },
            { t: 'Маршрут', html: function (k) { var r = M.routeBy[k.route]; return P.esc(r ? r.text : k.route); } },
            { t: 'Поля', num: true, html: function (k) { return k.fields.length + ' (обяз. ' + k.fields.filter(function (f) { return f.required; }).length + ')'; } },
            { t: 'Правила отказа', num: true, html: function (k) { return k.rules.filter(function (r) { return r.on; }).length + ' из ' + k.rules.length; } },
            { t: 'Учёт / подпись', html: function (k) { return (k.exp ? 'строками' : '-') + ' / ' + (k.sign ? 'КЭДО' : '-'); } }
        ], M.kinds, { onrow: function (k) { editKind(M, k, rerender); } }));
        host.appendChild(P.el('h2', { text: 'Правила автоотказа' }));
        var auto = checkbox(M.rules.auto); auto.disabled = !P.canWrite('Параметр кабинета');
        auto.addEventListener('change', function () { var row = M.paramRows['Автоотказ по правилам']; if (!row) return; P.update(row._id, { 'Значение параметра': auto.checked ? 1 : 0 }).then(function () { P.toast(auto.checked ? 'Автоотказ включён' : 'Автоотказ выключен'); P.reload(rerender); }).catch(function (e) { P.toast(e.message, true); }); });
        host.appendChild(P.el('div', { 'class': 'sc-bar' }, [P.el('label', { 'class': 'sc-inline' }, [auto, ' применять правила при подаче заявления']), P.el('span', { 'class': 'sc-muted', text: 'Нарушение: заявление сразу получает отказ с объяснением, запись остаётся в журнале.' })]));
        var rr = [];
        M.kinds.forEach(function (k) { k.rules.forEach(function (r) { rr.push(ruleRow(M, k, r, rerender)); }); });
        host.appendChild(P.table([{ t: 'Правило', k: 'name' }, { t: 'Вид', k: 'kind' }, { t: 'Условие', k: 'cond' }, { t: 'Порог', node: function (r) { return r.lim; } }, { t: 'Включено', node: function (r) { return r.on; } }, { t: 'Текст отказа', k: 'text' }], rr));
        host.appendChild(P.el('p', { 'class': 'sc-muted sc-foot', text: 'Порог - число дней или заявлений. Порог по остатку отпуска считается по данным учёта. Новые типы правил (по подразделению, стажу, периоду) подключаются по запросу.' }));
    }
    P.need = ['Маршрут согласования', 'Вид заявления', 'Поле вида заявления', 'Правило отказа', 'Параметр кабинета'];
    P.mount(render);
})();
