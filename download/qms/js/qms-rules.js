/* QMS: экран «Правила». Классы несоответствий и сроки, форма расследования, автоблокировка, пороги; опции по запросу. */
(function () {
    'use strict';
    var Q = window.Qms, C = Q.core;
    var OPTS = [['Внутренние аудиты', 'План, чек-листы и несоответствия аудита, 8-12 ч'], ['Обмен с «Меркурием» и «Честным знаком»', 'Партии и погашение, 24-40 ч'], ['Изменения документов и версии', 'Версия документа и запуск CAPA, 8-12 ч'], ['Обучение и допуски', '6-8 ч'],
        ['Рейтинг поставщиков по претензиям', 'Претензия поставщику с партией и протоколом'], ['KPI качества сверх дашборда', 'Свои показатели и цели'], ['Обратный обмен с 1С', 'Блокировка партии возвращается в учёт, 16-24 ч'], ['Доступ аудитора по ссылке и «папка аудитора»', 'Только чтение, журнал изменений'], ['Вход по QR на таре и фото дефекта', 'Для цеха и склада']];
    function render(host, M) {
        host.innerHTML = '';
        var can = Q.canWrite('Параметр качества') && Q.canWrite('Класс несоответствия');
        host.appendChild(Q.el('h1', { text: 'Правила качества' }));
        host.appendChild(Q.el('p', { 'class': 'q-sub', text: 'Классы и сроки, форма расследования и блокировка настраиваются здесь, без программиста. У каждой компании свои классы и ступени: пищевое производство, фарма и машиностроение отличаются.' }));
        host.appendChild(Q.el('h2', { text: 'Классы несоответствий и сроки' }));
        var inputs = {};
        host.appendChild(Q.table([
            { t: 'Класс', html: function (c) { return Q.clsBadge(c.name); } },
            { t: 'Срок на закрытие, дней', node: function (c) { var i = Q.input('number', c.days, { min: 1, max: 365 }); i.disabled = !can; (inputs[c.id] = inputs[c.id] || {}).days = i; return i; } },
            { t: 'Нужна комиссия', node: function (c) { var s = Q.pickList(['да', 'нет'], c.commission ? 'да' : 'нет', false); s.disabled = !can; (inputs[c.id] = inputs[c.id] || {}).com = s; return s; } },
            { t: 'Блокировать связанные партии', node: function (c) { var s = Q.pickList(['да', 'нет'], c.block ? 'да' : 'нет', false); s.disabled = !can; (inputs[c.id] = inputs[c.id] || {}).blk = s; return s; } }
        ], M.classes, {}));
        var p = M.paramRows, pin = {};
        function row(name, ctl) { return Q.field(name, ctl, p[name] ? p[name]['Пояснение параметра'] : ''); }
        var form = Q.pickList(['5 почему', '8D'], M.rules.form, false), auto = Q.pickList(['нет', 'да'], M.rules.autoblock ? 'да' : 'нет', false);
        pin['Форма расследования'] = form; pin['Блокировать связанные партии сразу'] = auto;
        [['Предупреждать за, дн', M.rules.warn], ['Эскалация просрочки, дн', M.rules.esc], ['Проверка эффективности через, дн', M.rules.checkDays], ['Порог повтора причины, шт за 180 дн', M.rules.threshold]].forEach(function (x) { pin[x[0]] = Q.input('number', x[1], { min: 0, max: 365 }); });
        host.appendChild(Q.el('h2', { text: 'Параметры' }));
        Object.keys(pin).forEach(function (k) { pin[k].disabled = !can; });
        host.appendChild(Q.el('div', { 'class': 'q-fields' }, Object.keys(pin).map(function (k) { return row(k, pin[k]); })));
        var steps = M.steps.filter(function (s) { return s.form === form.value; }).sort(function (a, b) { return a.n - b.n; });
        var prev = Q.el('div', { 'class': 'q-card' });
        function showSteps() { var ss = M.steps.filter(function (s) { return s.form === form.value; }).sort(function (a, b) { return a.n - b.n; }); prev.innerHTML = '<b>Ступени формы «' + Q.esc(form.value) + '» в карточке несоответствия</b><ol>' + ss.map(function (s) { return '<li><b>' + Q.esc(s.name) + '</b> <span class="q-muted">' + Q.esc(s.hint) + '</span></li>'; }).join('') + '</ol>'; }
        form.onchange = showSteps; showSteps(); host.appendChild(prev);
        host.appendChild(Q.el('div', { 'class': 'q-bar' }, [can ? Q.btn('Сохранить правила', function () {
            var ops = [], bad = null;
            M.classes.forEach(function (c) { var i = inputs[c.id], d = +i.days.value; if (!(d >= 1)) bad = 'Срок класса «' + c.name + '» - число от 1.'; if (d !== c.days || i.com.value !== (c.commission ? 'да' : 'нет') || i.blk.value !== (c.block ? 'да' : 'нет')) ops.push({ op: 'set', id: c.id, fields: { 'Срок на закрытие, дн': d, 'Комиссия': i.com.value, 'Блокировать связанные партии': i.blk.value } }); });
            Object.keys(pin).forEach(function (k) { var v = String(pin[k].value); if (v === '' ) bad = 'Заполните параметр «' + k + '».'; if (p[k] && p[k]['Значение параметра'] !== v) ops.push({ op: 'set', id: p[k]._id, fields: { 'Значение параметра': v } }); });
            if (bad) return Q.toast(bad, true);
            if (!ops.length) return Q.toast('Изменений нет');
            if (Q.canWrite('Журнал качества')) ops.push(Q.logOp(M, 'Правила', 'Изменены правила качества (' + (ops.length) + ' зап.)'));
            Q.batch(ops).then(function () { Q.toast('Правила сохранены: действуют для новых несоответствий; срок уже заведённых не пересчитывается'); Q.reload(function (M2) { render(host, M2); }); }).catch(function (e) { Q.toast(e.message, true); });
        }, 'q-primary') : Q.el('span', { 'class': 'q-muted', text: 'Правила меняет директор по качеству.' })]));
        host.appendChild(Q.el('h2', { text: 'Опции по запросу' }));
        host.appendChild(Q.el('p', { 'class': 'q-sub', text: 'Не входят в базовую коробку. Подключим в день обращения и в нужном вам виде. Производственные задания и операции - модуль MES (backlogram#990), оборудование и ремонты - ТОиР (#1007), документы и согласования - СЭД.' }));
        host.appendChild(Q.el('div', { 'class': 'q-opt' }, OPTS.map(function (o) { return Q.el('div', { html: '<b>' + Q.esc(o[0]) + '</b>' + Q.esc(o[1]) }); })));
    }
    Q.mount(render);
})();
