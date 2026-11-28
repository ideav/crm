/* Бюро пропусков: экран «Настройки режима». Ступени согласования, сроки и пороги, чёрный список. Правила режима - здесь, а не в коде. */
(function () {
    'use strict';
    var P = window.Vis, C = P.core;
    var FOR = ['Все', 'Бригады и подрядчики', 'С автомобилем или грузом'];
    function done(host, text) { P.reload(function (M2) { render(host, P.decorate(M2)); P.toast(text); }); }
    function fail(x) { P.toast(x.message, true); }
    function stepsBlock(host, M) {
        host.appendChild(P.el('h2', { text: 'Ступени согласования' }));
        host.appendChild(P.el('p', { 'class': 'vs-sub', text: 'Какие ступени проходит заявка и для кого. Руководитель принимающего подставляется автоматически, остальные закреплены за человеком. Изменение действует для новых заявок; идущие остаются со своим маршрутом.' }));
        var rows = M.steps.map(function (s) {
            var en = P.el('input', { type: 'checkbox' }); en.checked = String(s.enabled).toLowerCase() === 'да';
            var fw = P.select(FOR, s.forWhom);
            var who = s.role === 'Руководитель принимающего' ? null : P.select([['', 'не назначен']].concat(M.staff.map(function (x) { return [x.login, x.name]; })), s.login);
            return { s: s, en: en, fw: fw, who: who };
        });
        host.appendChild(P.table([{ t: 'Порядок', html: function (r) { return String(r.s.order); }, num: true }, { t: 'Ступень', html: function (r) { return '<b>' + P.esc(r.s.name.replace(/^\d+\. /, '')) + '</b>'; } }, { t: 'Включена', node: function (r) { return r.en; } },
            { t: 'Для каких заявок', node: function (r) { return r.fw; } }, { t: 'Согласующий', node: function (r) { return r.who || P.el('span', { 'class': 'vs-muted', text: 'руководитель принимающего' }); } }], rows));
        host.appendChild(P.el('div', { 'class': 'vs-bar' }, [P.btn('Сохранить ступени', function () {
            var ops = rows.map(function (r) { return P.setOp(r.s.id, { 'Ступень включена': r.en.checked ? 'да' : 'нет', 'Для заявок': r.fw.value, 'Логин ступени': r.who && r.who.value ? r.who.value : 'нет' }); });
            P.batch(ops).then(function () { done(host, 'Ступени сохранены'); }).catch(fail);
        }, 'vs-primary')]));
    }
    function paramsBlock(host, M) {
        host.appendChild(P.el('h2', { text: 'Сроки и пороги' }));
        var rows = Object.keys(P.PARAM).map(function (k) { var row = M.paramRows[P.PARAM[k]]; return { k: k, row: row, inp: P.input('number', M.params[k], { min: 0, step: 1 }) }; }).filter(function (r) { return r.row; });
        host.appendChild(P.table([{ t: 'Параметр', html: function (r) { return '<b>' + P.esc(r.row['Параметр режима']) + '</b><br><span class="vs-muted">' + P.esc(r.row['Пояснение параметра']) + '</span>'; } }, { t: 'Значение', node: function (r) { return r.inp; } }], rows));
        host.appendChild(P.el('div', { 'class': 'vs-bar' }, [P.btn('Сохранить параметры', function () {
            P.batch(rows.map(function (r) { return P.setOp(r.row._id, { 'Значение параметра': String(Math.max(0, +r.inp.value || 0)) }); })).then(function () { done(host, 'Параметры сохранены'); }).catch(fail);
        }, 'vs-primary')]));
    }
    function blackBlock(host, M) {
        host.appendChild(P.el('h2', { text: 'Чёрный список' }));
        host.appendChild(P.el('p', { 'class': 'vs-sub', text: 'Заявка с совпадением не уходит на согласование, охрана видит предупреждение. Номера автомобилей сравниваются в едином виде: латиница и кириллица, пробелы не важны.' }));
        host.appendChild(P.table([{ t: 'Кто или что', html: function (b) { return '<b>' + P.esc(b.key) + '</b>'; } }, { t: 'Вид', k: 'kind' }, { t: 'Причина', k: 'reason' }, { t: 'Внесён', html: function (b) { return C.fmtD(b.date); } }, { t: 'Кто внёс', k: 'who' },
            { t: '', node: function (b) { return P.btn('Убрать', function () { P.batch([{ op: 'del', id: b.id }]).then(function () { done(host, b.key + ' убран из списка'); }).catch(fail); }, 'vs-small'); } }], M.black, { empty: 'Список пуст' }));
        var key = P.input('text', '', { placeholder: 'Фамилия Имя Отчество или номер' }), kind = P.select(['Человек', 'Автомобиль'], 'Человек'), why = P.input('text', '', { placeholder: 'Причина запрета' });
        host.appendChild(P.el('div', { 'class': 'vs-bar' }, [P.field('Кого внести', key), P.field('Вид', kind), P.field('Причина', why), P.btn('Внести в список', function () {
            if (!key.value.trim() || !why.value.trim()) { P.toast('Укажите, кого вносим, и причину', true); return; }
            P.batch([{ op: 'new', id: 'Запись чёрного списка', up: 1, fields: { 'Запись чёрного списка': kind.value === 'Автомобиль' ? C.normPlate(key.value) : key.value.trim(), 'Вид записи': kind.value, 'Причина запрета': why.value.trim(), 'Внесён': C.isoOf(M.today), 'Кто внёс': P.myName(M) } }]).then(function () { done(host, 'Внесено в чёрный список'); }).catch(fail);
        }, 'vs-primary')]));
    }
    function optionsBlock(host) {
        host.appendChild(P.el('h2', { text: 'Опции по запросу' }));
        host.appendChild(P.el('div', { 'class': 'vs-note', html: 'Подключаем в день обращения, под регламент объекта: замещение согласующего при отпуске и эскалация по времени; ссылка-приглашение гостю с формой данных и согласием; QR-пропуск на телефон и сканер на КПП; материальный пропуск и перечень ТМЦ; допуски и инструктаж подрядчика как условие согласования; запись разрешений в СКУД (Sigur, PERCo-Web, Parsec, Болид); срок хранения и автоудаление персональных данных; режим поста без связи.' }));
    }
    function render(host, M) {
        host.innerHTML = '';
        host.appendChild(P.el('h1', { text: 'Настройки режима' }));
        host.appendChild(P.el('p', { 'class': 'vs-sub', text: 'Всё, что у каждого объекта своё: сколько ступеней согласования и для кого, за сколько часов подавать заявку, когда будить согласующего, кому закрыт въезд.' }));
        if (!P.canWrite('Ступень согласования')) { host.appendChild(P.el('div', { 'class': 'vs-warnbox vs-e', text: 'Настройки меняет начальник режима.' })); return; }
        stepsBlock(host, M); paramsBlock(host, M); blackBlock(host, M); optionsBlock(host);
    }
    P.mount(function (host, M) { render(host, P.decorate(M)); });
})();
