/* Разнесение банковских выписок: экран «Настройки» - параметры разнесения, ступени согласования договоров (переключатели), опции по запросу. */
(function () {
    'use strict';
    var P = window.Bk, C = P.core;
    var OPTIONS = [['Прямая загрузка выписок по API банков, из почты или каталога', 'автозагрузка без файла'], ['Разбивка одного платежа на несколько счетов и заказов (по номерам, по ИНН, по FIFO)', 'сейчас такой платёж уходит в очередь с подсказкой'],
        ['Выделение комиссии и НДС из назначения платежа', 'отдельные строки разнесения'], ['ИИ-разбор свободных назначений и объяснение, почему правило не сработало', 'локальная или облачная модель'], ['Прямая запись документов «Поступление/Списание» в 1С через обмен', 'сейчас - файл по колонкам'],
        ['Сводка и задачи согласования в Telegram или MAX', 'сейчас - текст для копирования'], ['Повторное согласование договора после отказа и лист согласования для печати', 'сейчас - новая версия договора'], ['Агентские и комиссионные платежи, несколько юрлиц и банков в одной выписке', 'сейчас - по счёту']];
    var PARAM_HELP = {};

    function paramRow(M, host, name, canW) {
        var pr = M.paramRows[name], bool = /^(Блокировать|Физлица)/.test(name), val = C.num(pr['Значение параметра']);
        var ctl;
        if (bool) { ctl = P.el('input', { type: 'checkbox', 'aria-label': name }); ctl.checked = val === 1; ctl.disabled = !canW; ctl.onchange = function () { save(ctl.checked ? 1 : 0); }; }
        else { ctl = P.input('number', String(val), { min: 0, style: 'width:90px' }); ctl.disabled = !canW; ctl.onchange = function () { save(C.num(ctl.value)); }; }
        function save(v) { P.update(pr._id, { 'Значение параметра': v }).then(function () { P.toast('Сохранено: ' + name); P.reload(function (M2) { render(host, M2); }); }).catch(function (e) { P.toast(e.message, true); }); }
        return { name: name, ctl: ctl, help: pr['Описание параметра'] };
    }
    function render(host, M) {
        host.innerHTML = '';
        P.head('Настройки', 'Спорные правила - не в коде, а в настройках: порог уверенности, блокировка платежа без договора, ступени согласования по сумме. Переключатель меняет поведение сразу.').forEach(function (e) { host.appendChild(e); });
        var canP = P.canWrite('Параметр разнесения'), canS = P.canWrite('Ступень согласования');
        if (!canP) host.appendChild(P.el('div', { 'class': 'bk-note', text: 'Менять настройки может финансовый директор. Вам они доступны для чтения.' }));
        host.appendChild(P.el('h2', { text: 'Параметры разнесения' }));
        var prs = Object.keys(M.paramRows).map(function (n) { return paramRow(M, host, n, canP); });
        host.appendChild(P.table([{ t: 'Параметр', html: function (p) { return '<b>' + P.esc(p.name) + '</b><br><small class="bk-muted">' + P.esc(p.help) + '</small>'; } }, { t: 'Значение', node: function (p) { return p.ctl; } }], prs));
        host.appendChild(P.el('h2', { text: 'Ступени согласования договоров' }));
        host.appendChild(P.el('p', { 'class': 'bk-sub', text: 'Договор идёт по ступеням, включённым и подходящим по сумме: «Применять от суммы» - порог, с которого ступень обязательна. Отключите ступень, и новые договоры её не пройдут; идущие остаются на своём маршруте.' }));
        host.appendChild(P.table([{ t: 'Порядок', num: true, html: function (s) { return String(s.order); } }, { t: 'Ступень', html: function (s) { return '<b>' + P.esc(s.name) + '</b><br><small class="bk-muted">' + P.esc(s.who) + ' (' + P.esc(s.login) + ')</small>'; } },
            { t: 'Применять от суммы, ₽', node: function (s) { var i = P.input('number', String(s.from), { min: 0, step: 10000, style: 'width:130px', 'aria-label': 'Порог ступени ' + s.name }); i.disabled = !canS; i.onchange = function () { P.update(s.id, { 'Применять от суммы': C.num(i.value) }).then(function () { P.toast('Порог сохранён: ' + s.name); P.reload(function (M2) { render(host, M2); }); }).catch(function (e) { P.toast(e.message, true); }); }; return i; } },
            { t: 'Включена', node: function (s) { var cb = P.el('input', { type: 'checkbox', 'aria-label': 'Включена: ' + s.name }); cb.checked = s.on; cb.disabled = !canS; cb.onchange = function () { P.update(s.id, { 'Включено': cb.checked ? 1 : -1 }).then(function () { P.toast(cb.checked ? 'Ступень включена' : 'Ступень отключена'); P.reload(function (M2) { render(host, M2); }); }).catch(function (e) { cb.checked = !cb.checked; P.toast(e.message, true); }); }; return cb; } }], M.stages));
        host.appendChild(P.el('h2', { text: 'Опции по запросу' }));
        host.appendChild(P.el('p', { 'class': 'bk-sub', text: 'В базовой коробке их нет: подключим в день обращения под ваш процесс.' }));
        host.appendChild(P.el('ul', { 'class': 'bk-opts' }, OPTIONS.map(function (o) { return P.el('li', { html: '<b>' + P.esc(o[0]) + '</b><br><small class="bk-muted">' + P.esc(o[1]) + '</small>' }); })));
    }
    P.mount(render);
})();
