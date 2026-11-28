/* Экран «Рецепт»: шаги обработки как данные, правила обработки, словарь колонок, проверка правки на прошлых месяцах. */
(function () {
    'use strict';
    var P = window.Dp;
    if (!P || P.ctx.screen !== 'recipe') return;
    var C = P.core, work = null, dirty = false;

    P.model().then(render).catch(P.fail);

    function describe(s) {
        var p = s.params || {};
        if (s.type === 'Отфильтровать') return (p.rules || []).map(function (r) { return r.op === 'in-period' ? 'дата внутри периода' : r.op === '>' ? r.field + ' больше ' + r.value : r.field + ' не содержит «' + r.value + '»'; }).join('; ');
        if (s.type === 'Нормализовать справочники') return 'по справочникам: ' + (p.fields || []).join(', ');
        if (s.type === 'Убрать дубли') return 'ключ повтора: ' + (p.key || []).filter(function (k) { return k !== '_src'; }).join(', ') + ' в пределах источника';
        if (s.type === 'Сгруппировать') return 'группы: ' + (p.by || []).join(' × ') + '; суммы: ' + (p.sum || []).join(', ');
        if (s.type === 'Переименовать колонки') return 'по словарю колонок источника (ниже)';
        if (s.type === 'Привести типы') return 'даты, числа с запятой и пробелами тысяч, лишние пробелы';
        return 'источники в одну таблицу';
    }

    function render(M) {
        var recipe = M.recipes[0], canEdit = P.canWrite('Шаг рецепта');
        if (!work) work = M.steps.map(function (s) { return { id: s.id, name: s.name, order: s.order, type: s.type, params: JSON.parse(JSON.stringify(s.params)), enabled: s.enabled }; });
        var nodes = [].concat(P.head('Рецепт: ' + (recipe ? recipe.name : ''), (recipe ? recipe.descr + ' Версия ' + recipe.version + ', автор ' + recipe.author + ', правка ' + recipe.changed + '.' : '')));
        nodes.push(P.el('h2', { text: 'Шаги' }));
        var rows = work.map(function (s, i) { return { s: s, i: i }; });
        nodes.push(P.table([
            { t: '№', num: true, html: function (r) { return String(r.i + 1); } },
            { t: 'Вкл.', node: function (r) { var c = P.el('input', { type: 'checkbox', 'aria-label': 'Шаг включён', disabled: !canEdit }); c.checked = r.s.enabled; c.addEventListener('change', function () { r.s.enabled = c.checked; mark(); }); return c; } },
            { t: 'Шаг', node: function (r) { var inp = P.input('text', r.s.name, { disabled: !canEdit, 'aria-label': 'Название шага' }); inp.style.width = '100%'; inp.addEventListener('input', function () { r.s.name = inp.value; mark(); }); return P.el('div', {}, [P.el('b', { text: r.s.type }), inp]); } },
            { t: 'Что делает', node: function (r) { return P.el('span', { 'class': 'dp-muted', text: describe(r.s) }); } },
            { t: '', node: function (r) {
                if (!canEdit) return null;
                return P.el('div', { 'class': 'dp-acts' }, [P.btn('Выше', function () { move(M, r.i, -1); }, 'dp-small'), P.btn('Ниже', function () { move(M, r.i, 1); }, 'dp-small'), P.btn('Параметры', function () { editParams(M, r.s); }, 'dp-small'), P.btn('Убрать', function () { work.splice(r.i, 1); mark(); render(M); }, 'dp-small dp-danger')]);
            } }], rows));
        if (canEdit) nodes.push(P.el('div', { 'class': 'dp-bar' }, [P.btn('Добавить шаг', function () { addStep(M); }), P.el('div', { 'class': 'dp-grow' }), P.btn('Проверить на прошлых месяцах', function () { checkOld(M); }), P.btn('Сохранить как версию ' + ((recipe ? recipe.version : 0) + 1), function () { save(M); }, 'dp-primary')]));
        else nodes.push(P.el('p', { 'class': 'dp-muted', text: 'Рецепт правит аналитик; вам он доступен для чтения.' }));
        nodes.push(P.el('div', { id: 'dp-check' }));
        nodes.push(P.el('h2', { text: 'Правила обработки' }));
        nodes.push(P.el('p', { 'class': 'dp-sub', text: 'Спорные правила вынесены в настройки: у каждого подразделения они свои. Переключение действует на следующий прогон.' }));
        nodes.push(rules(M));
        nodes.push(P.el('h2', { text: 'Словарь колонок' }));
        nodes.push(P.el('p', { 'class': 'dp-sub', text: 'Как называется колонка в файле каждого источника. Формат выгрузки поменялся - добавьте строку, рецепт менять не нужно.' }));
        nodes.push(P.table([{ t: 'Источник', k: 'source' }, { t: 'Заголовок в файле (строчными)', k: 'name' }, { t: 'Колонка свода', k: 'canon' }], M.colSynRows.slice().sort(function (a, b) { return a.source < b.source ? -1 : a.source > b.source ? 1 : 0; })));
        if (P.canWrite('Синоним колонки')) {
            var ss = P.select(M.sources.map(function (s) { return [s.name, s.name]; }), M.sources[0] && M.sources[0].name), hh = P.input('text', '', { placeholder: 'например, колво' }), cc = P.select(C.CANON.map(function (c) { return [c, c]; }), 'Количество');
            nodes.push(P.el('div', { 'class': 'dp-bar' }, [P.field('Источник', ss), P.field('Заголовок в файле', hh), P.field('Колонка свода', cc), P.btn('Добавить', function () { if (!hh.value.trim()) return P.toast('Введите заголовок', true); P.addColumnSynonym(ss.value, hh.value.trim(), cc.value, '').then(function () { P.toast('Добавлено'); work = null; return P.reload(render); }).catch(function (e) { P.toast(e.message, true); }); }, 'dp-primary')]));
        }
        P.mount(nodes);
    }
    function mark() { dirty = true; }
    function move(M, i, d) { var j = i + d; if (j < 0 || j >= work.length) return; var t = work[i]; work[i] = work[j]; work[j] = t; mark(); render(M); }

    function rules(M) {
        var canSet = P.canWrite('Параметр обработки');
        var defs = [['Порог автосопоставления, %', ['75', '80', '85', '90', '95'], 'Выше порога система сопоставляет сама. Размер и номинал (32 и 40) она не путает ни при каком пороге.'],
            ['Кто подтверждает сопоставления', ['Аналитик', 'Руководитель'], 'Кому на экране «Справочники» доступна кнопка «Подтвердить».'],
            ['Повторы строк', ['Удалять', 'Отметить'], 'Удалять убирает повторы из свода; Отметить оставляет их и показывает в отчёте.'],
            ['Несопоставленные в своде', ['Включать', 'Исключать'], 'Включать показывает их строкой «(не сопоставлено)»; Исключать не пускает в свод до подтверждения.']];
        return P.el('div', { 'class': 'dp-grid2' }, defs.map(function (d) {
            var sel = P.select(d[1].map(function (v) { return [v, v]; }), M.params[d[0]]); sel.disabled = !canSet;
            sel.addEventListener('change', function () { P.setParam(d[0], sel.value).then(function () { return P.batch([P.actionOp('Правило «' + d[0] + '»: ' + sel.value, 'Правка рецепта', '')]).catch(function () {}); }).then(function () { P.toast('Правило сохранено'); return P.reload(function (m) { work = null; render(m); }); }).catch(function (e) { P.toast(e.message, true); }); });
            return P.field(d[0], sel, d[2]);
        }));
    }

    function editParams(M, s) {
        var ta = P.input('textarea', JSON.stringify(s.params, null, 1), { rows: 12, 'class': 'dp-mono' });
        P.modal('Параметры шага: ' + s.type, P.el('div', {}, [P.el('p', { 'class': 'dp-muted', text: 'Параметры хранятся в базе как данные. Для фильтра: rules с полями field, op (>, in-period, not-contains) и value.' }), ta]), [{ text: 'Отмена' }, { text: 'Применить', cls: 'dp-primary', fn: function () { try { s.params = JSON.parse(ta.value); } catch (e) { P.toast('Параметры не разобраны: ' + e.message, true); return false; } mark(); render(M); } }]);
    }
    function addStep(M) {
        var t = P.select(C.STEP_TYPES.map(function (x) { return [x, x]; }), 'Отфильтровать'), n = P.input('text', '', { placeholder: 'Название шага' });
        P.modal('Новый шаг', P.el('div', { 'class': 'dp-grid2' }, [P.field('Тип', t), P.field('Название', n)]), [{ text: 'Отмена' }, { text: 'Добавить', cls: 'dp-primary', fn: function () {
            var params = t.value === 'Отфильтровать' ? { rules: [{ field: 'Сумма', op: '>', value: 0 }] } : t.value === 'Нормализовать справочники' ? { fields: ['Номенклатура', 'Контрагент'] } : t.value === 'Убрать дубли' ? { key: ['Дата', 'Контрагент', 'Номенклатура', 'Количество', 'Сумма', '_src'] } : t.value === 'Сгруппировать' ? { by: ['Группа номенклатуры', 'Контрагент'], sum: ['Количество', 'Сумма'] } : {};
            work.push({ id: '', name: n.value.trim() || t.value, order: work.length + 1, type: t.value, params: params, enabled: true }); mark(); render(M);
        } }]);
    }

    /* Прогон правленого рецепта на закрытых месяцах: сравнение с сохранёнными прогонами. */
    function checkOld(M) {
        var box = document.getElementById('dp-check'); box.innerHTML = ''; box.appendChild(P.el('p', { 'class': 'dp-muted', text: 'Прогоняю правки на прошлых месяцах...' }));
        P.runsOf().then(function (runs) {
            var closed = M.periods.filter(function (p) { return p.status === 'Закрыт'; });
            return Promise.all(closed.map(function (p) { return P.sourcesFor(M, p.code).then(function (src) { return { p: p, src: src }; }); })).then(function (all) {
                var rows = all.map(function (a) {
                    var steps = work.map(function (s) { return { type: s.type, name: s.name, params: s.params, enabled: s.enabled }; });
                    var r = C.runRecipe(P.cfg(M, a.p.code, a.src, { steps: steps })), old = runs.filter(function (x) { return x.period === a.p.code; })[0];
                    var same = old && old.rout === r.rowsOut;
                    return { period: a.p.name, now: r.rowsOut, old: old ? old.rout : '-', dups: r.quality.dups, unm: r.quality.unmatchedSpellings, res: same ? 'как было' : 'отличается' };
                });
                box.innerHTML = '';
                box.appendChild(P.el('h3', { text: 'Проверка на прошлых месяцах' }));
                box.appendChild(P.table([{ t: 'Период', k: 'period' }, { t: 'Строк свода сейчас', num: true, k: 'now' }, { t: 'В сохранённом прогоне', num: true, k: 'old' }, { t: 'Повторов', num: true, k: 'dups' }, { t: 'Не сопоставлено', num: true, k: 'unm' }, { t: 'Итог', html: function (r) { return P.badge(r.res, r.res === 'как было' ? 'good' : 'warn'); } }], rows));
            });
        }).catch(function (e) { box.innerHTML = ''; P.toast(e.message, true); });
    }

    function save(M) {
        var recipe = M.recipes[0], ops = [], v = recipe.version + 1;
        work.forEach(function (s, i) {
            var f = { 'Шаг рецепта': s.name, 'Рецепт': recipe.name, 'Порядок шага': i + 1, 'Тип шага': s.type, 'Параметры шага': JSON.stringify(s.params), 'Шаг включён': s.enabled ? 1 : -1 };
            if (s.id) ops.push({ op: 'save', id: s.id, fields: f }); else ops.push({ op: 'new', id: 'Шаг рецепта', up: 1, fields: f });
        });
        M.steps.forEach(function (s) { if (!work.some(function (w) { return w.id === s.id; })) ops.push({ op: 'del', id: s.id }); });
        ops.push({ op: 'save', id: recipe.id, fields: { 'Рецепт': recipe.name, 'Версия рецепта': v, 'Автор рецепта': P.who(), 'Дата правки рецепта': P.DEMO_TODAY } });
        ops.push(P.actionOp('Правка рецепта: версия ' + v, 'Правка рецепта', ''));
        P.batchAll(ops).then(function () { P.toast('Рецепт сохранён: версия ' + v); dirty = false; work = null; return P.reload(render); }).catch(function (e) { P.toast(e.message, true); });
    }
})();
