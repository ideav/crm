// #5912 — заказ закрывается («Выполнен») при загрузке планировщика, когда готовы все его задания.
//
// Решение владельца (чат 05.12.2026): «входит в «все задания»: резки, втулки, упаковка.
// закрывать автоматически при загрузке в планировщик, когда все три готовы».
//
// Условие по втулкам ВЫКЛЮЧЕНО по умолчанию — решение владельца (чат 05.12.2026): «давай на
// втулки пока не смотрим (но потом вернем!), нельзя отметить резку без готовых втулок - не на что
// мотать». Флаг `checkSleeves` его включает; проверки с флагом остаются здесь до возврата.
//
// Чистая часть — `ordersToClose` (00-core-data.js): по строкам отчётов orders_list, cut_planning,
// sleeve_tasks, gp_pack и cut_strips решает, какие заказы закрыть. Таблица «входы × ожидание».
//
// Возраст: закрывается заказ, чья последняя резка закончена больше месяца назад — решение
// владельца (чат 06.12.2026): «закрывать заказы надо только те, что старше месяца - иначе их не
// видно в истории планировщика. Историю ограничить одним месяцем».
//
// Run with: node experiments/atex-pp-5912-close-done-orders.test.js
//
// rules: ORDER-auto-close

process.env.TZ = 'UTC';

var planning = require('../download/atex/js/production-planning.js').planning;

var passed = 0, total = 0;
function assertEqual(actual, expected, name) {
    total++;
    var a = JSON.stringify(actual), e = JSON.stringify(expected);
    var ok = a === e;
    console.log((ok ? 'PASS' : 'FAIL') + ' — ' + name + (ok ? '' : ' (ожидалось ' + e + ', получено ' + a + ')'));
    if (ok) passed++; else process.exitCode = 1;
}

// Базовый мир: заказ 10 (№ 1010) — две позиции 101 и 102, резки 1001 (поз. 101) и 1002
// (поз. 102), задачи на втулки по позиции, по партии ГП на резку. Всё готово.
function world() {
    return {
        orders: [
            { order_id: '10', order_no: '1010', order_status: 'К выполнению', position_id: '101' },
            { order_id: '10', order_no: '1010', order_status: 'К выполнению', position_id: '102' }
        ],
        cuts: [
            { cut_id: '1001', supply_position_id: '101', order_id: '10', cut_end_date: '1764000000' },
            { cut_id: '1002', supply_position_id: '102', order_id: '10', cut_end_date: '1764000000' }
        ],
        sleeves: [
            { task_id: '5001', position_id: '101', finished: '1764000000', sleeve_ready: '' },
            { task_id: '5002', position_id: '102', finished: '1764000000', sleeve_ready: '' }
        ],
        gp: [
            { task_id: '1001', gp_id: '7001', gp_fact: '24', gp_packed: '24', gp_order_id: '10' },
            { task_id: '1002', gp_id: '7002', gp_fact: '12', gp_packed: '12', gp_order_id: '10' }
        ],
        strips: [
            { cut_id: '1001', gp_id: '7001' },
            { cut_id: '1002', gp_id: '7002' }
        ]
    };
}
function closedIds(input) {
    var res = planning.ordersToClose(input);
    return res.close.map(function(o) { return o.id; });
}

var fn = typeof planning.ordersToClose === 'function';
assertEqual(fn, true, 'ordersToClose экспортирована из planning');
if (!fn) {
    console.log('\n' + passed + '/' + total + ' проверок');
    process.exit(1);
}

// 1. Всё готово → закрыть.
var w = world();
var res = planning.ordersToClose(w);
assertEqual(res.close, [{ id: '10', no: '1010', cuts: 2, sleeves: 0, gps: 2 }], 'всё готово → заказ закрывается');
w = world(); w.checkSleeves = true;
assertEqual(planning.ordersToClose(w).close, [{ id: '10', no: '1010', cuts: 2, sleeves: 2, gps: 2 }],
    'checkSleeves:true — всё готово → закрыть, задачи на втулки посчитаны');

// 2. Резка не закончена.
w = world(); w.cuts[1].cut_end_date = '';
assertEqual(closedIds(w), [], 'резка без «Закончено» → заказ открыт');

// 3. Втулка не закончена: по умолчанию (флаг выключен) не мешает, с флагом — держит заказ.
w = world(); w.sleeves[0].finished = '';
assertEqual(closedIds(w), ['10'], 'флаг втулок выключен (по умолчанию): незаконченная задача на втулки не мешает');
w = world(); w.sleeves[0].finished = ''; w.checkSleeves = false;
assertEqual(closedIds(w), ['10'], 'checkSleeves:false — незаконченная задача на втулки не мешает');
w = world(); w.sleeves[0].finished = ''; w.checkSleeves = true;
assertEqual(closedIds(w), [], 'checkSleeves:true — задача на втулки без «Закончено» → заказ открыт');
w = world(); w.checkSleeves = true;
assertEqual(closedIds(w), ['10'], 'checkSleeves:true — все задачи на втулки закончены → закрыть');

// 4. Втулка с sleeve_ready не мешает (готовые втулки не режут, #3340).
w = world(); w.sleeves[0].finished = ''; w.sleeves[0].sleeve_ready = '1'; w.checkSleeves = true;
assertEqual(closedIds(w), ['10'], 'checkSleeves:true — незакрытая задача на готовые втулки (sleeve_ready) не держит заказ');

// 5. Партия недоупакована.
w = world(); w.gp[1].gp_packed = '11';
assertEqual(closedIds(w), [], '«Упаковано шт» < «Кол-во факт» → заказ открыт');
w = world(); w.gp[1].gp_packed = '';
assertEqual(closedIds(w), [], 'пустое «Упаковано шт» при факте 12 → заказ открыт');
w = world(); w.gp[1].gp_fact = '12,5'; w.gp[1].gp_packed = '12,5';
assertEqual(closedIds(w), ['10'], 'дробные числа с запятой: упаковано = факт → закрыть');

// 6. Партия другого заказа той же резки не мешает.
w = world();
w.gp.push({ task_id: '1001', gp_id: '7003', gp_fact: '30', gp_packed: '0', gp_order_id: '99' });
w.strips.push({ cut_id: '1001', gp_id: '7003' });
assertEqual(closedIds(w), ['10'], 'недоупакованная партия ДРУГОГО заказа на той же резке не держит заказ');

// 7. Позиция без резок → не закрывать.
w = world(); w.orders.push({ order_id: '10', order_no: '1010', order_status: 'К выполнению', position_id: '103' });
assertEqual(closedIds(w), [], 'позиция без единой резки → заказ открыт');
w = world(); w.cuts = [];
assertEqual(closedIds(w), [], 'у заказа нет резок → заказ открыт');

// 8. Уже «Выполнен»/«Отменён» → не трогать.
['Выполнен', 'Отменён'].forEach(function(st) {
    var x = world(); x.orders.forEach(function(r) { r.order_status = st; });
    assertEqual(closedIds(x), [], 'заказ «' + st + '» не трогаем');
});

// 9. Резка на два заказа: заказ 20 (поз. 201) делит резку 1001 с заказом 10.
function shared() {
    var x = world();
    x.orders.push({ order_id: '20', order_no: '2020', order_status: 'Согласован', position_id: '201' });
    // резка 1001 обслуживает обе позиции: строка cut_planning на обеспечение
    x.cuts.push({ cut_id: '1001', supply_position_id: '201', order_id: '20', cut_end_date: '1764000000' });
    x.gp.push({ task_id: '1001', gp_id: '7020', gp_fact: '8', gp_packed: '8', gp_order_id: '20' });
    x.strips.push({ cut_id: '1001', gp_id: '7020' });
    return x;
}
w = shared();
assertEqual(closedIds(w), ['10', '20'], 'резка на два заказа, всё готово → закрываются оба');
w = shared(); w.gp[0].gp_packed = '20';   // партия 7001 заказа 10 недоупакована
assertEqual(closedIds(w), ['20'], 'у заказа 10 недоупаковано → закрывается только 20 (его условия выполнены)');
w = shared(); w.gp[0].gp_packed = '20'; w.gp[2].gp_packed = '7';
assertEqual(closedIds(w), [], 'недоупаковано у обоих → не закрывается ни один');
w = shared(); w.cuts[0].cut_end_date = '';
assertEqual(closedIds(w), [], 'общая резка не закончена → держит открытыми оба заказа');

// 10. Связь резка→партия только через cut_strips (в gp_pack партия другой резки).
w = world(); w.gp[1].task_id = ''; w.gp[1].gp_packed = '3';
assertEqual(closedIds(w), [], 'партия, связанная с резкой только через cut_strips, тоже проверяется');

// 11. Позиция заказа без строки в cut_planning-обеспечении, но резка указана order_id — счёт по позициям.
w = world(); w.cuts[1].supply_position_id = '';
assertEqual(closedIds(w), [], 'резка без позиции не покрывает позицию 102 → заказ открыт');

// 12. Причины, почему заказы остаются открытыми, — счётчиком (для лога).
w = world(); w.sleeves[0].finished = ''; w.checkSleeves = true;
assertEqual(planning.ordersToClose(w).kept, { 'втулки не закончены': 1 }, 'причина «втулки не закончены» в kept');

// ── Контроллер: closeDoneOrders при загрузке ─────────────────────────────────
// Что пишет, когда молчит, что говорит при отказе записи. Сеть подменена: getJson отдаёт
// строки отчётов по имени, post копит записи.
var api = require('../download/atex/js/production-planning.js');
var S = require('../download/atex/js/atex-schema.js');
var ORDER_META = { id: '1075', val: 'Заказ', granted: 'WRITE',
    reqs: [{ id: '16316', val: 'Статус заказа', orig: '16314', type: '3', ref: '16314' }] };

function makeCtl(x, opts) {
    opts = opts || {};
    var c = Object.create(api.Controller.prototype);
    if (opts.checkSleeves !== undefined) c.closeOrdersCheckSleeves = opts.checkSleeves;
    c._metaAll = opts.meta || [ORDER_META];
    c.cutPlanningRows = x.cuts; c.sleeveTaskRows = x.sleeves; c.cutStripRows = x.strips;
    c.sleeveTasksError = '';
    c.writes = []; c.notes = []; c.gets = []; c.reloaded = 0;
    c.getJson = function(path) {
        c.gets.push(path);
        if (path.indexOf('report/orders_list') === 0) return Promise.resolve(x.orders);
        if (path.indexOf('report/gp_pack') === 0) return Promise.resolve(opts.gpRows || x.gp);
        if (path.indexOf('object/16314/') === 0) return Promise.resolve([
            { i: 16320, r: ['Новый'] }, { i: 16318, r: ['Выполнен'] }, { i: 16319, r: ['Отменён'] }]);
        return Promise.reject(new Error('неожиданный GET ' + path));
    };
    c.post = function(path, params) {
        c.writes.push([path, params]);
        if (opts.failOn && path.indexOf('/' + opts.failOn + '?') > 0) return Promise.reject(new Error('нет прав'));
        return Promise.resolve({ id: 1 });
    };
    c.notify = function(msg, kind) { c.notes.push([kind, msg]); };
    c.loadPositions = function() { c.reloaded++; return Promise.resolve(); };
    c.annotatePositionsCutWidth = function() {}; c.resolveCutMaterials = function() {}; c.render = function() {};
    return c;
}

var origWarn = console.warn, origErr = console.error;
function quiet() { console.warn = function() {}; console.error = function() {}; }
function loud() { console.warn = origWarn; console.error = origErr; }

(async function() {
    quiet();
    w = shared(); w.gp[0].gp_packed = '20';   // заказ 10 недоупакован
    var c = makeCtl(w);
    var closed = await c.closeDoneOrders();
    loud();
    assertEqual(c.writes, [['_m_set/20?JSON', { t16316: '16318' }]],
        'контроллер: «Статус заказа» = «Выполнен» (id из справочника) только у заказа 20');
    assertEqual(closed.map(function(o) { return o.id; }), ['20'], 'контроллер: вернул закрытые');
    assertEqual(c.reloaded, 1, 'контроллер: после закрытия позиции перечитаны');
    assertEqual(c.notes, [], 'контроллер: закрытие тихое — без сообщений в форме');

    quiet();
    w = world();
    w.cuts = w.cuts.concat(new Array(S.LIMITS.cutPlanning).fill({ cut_id: '9', cut_end_date: '1' }));
    c = makeCtl(w);
    await c.closeDoneOrders();
    loud();
    assertEqual([c.writes.length, c.gets.length], [0, 0], 'усечённый cut_planning → ничего не читаем и не закрываем');

    quiet();
    c = makeCtl(world(), { gpRows: world().gp.map(function(r) { return { task_id: r.task_id, gp_id: r.gp_id }; }) });
    await c.closeDoneOrders();
    loud();
    assertEqual(c.writes.length, 0, 'в gp_pack нет gp_fact/gp_packed/gp_order_id → не закрываем');

    quiet();
    c = makeCtl(world(), { meta: [] });
    await c.closeDoneOrders();
    loud();
    assertEqual([c.writes.length, c.gets.length], [0, 0], 'нет таблицы «Заказ» в метаданных роли → пропуск без запросов');

    quiet();
    c = makeCtl(shared(), { failOn: '10' });
    closed = await c.closeDoneOrders();
    loud();
    assertEqual(closed.map(function(o) { return o.id; }), ['20'], 'отказ записи одного заказа не останавливает остальные');
    assertEqual(c.notes.length === 1 && c.notes[0][0] === 'error' && /1010/.test(c.notes[0][1]), true,
        'отказ записи → сообщение об ошибке в форме с номером заказа');

    // Втулки в контроллере: по умолчанию выключены, переключатель включает проверку.
    quiet();
    w = world(); w.sleeves[1].finished = '';
    c = makeCtl(w);
    await c.closeDoneOrders();
    loud();
    assertEqual(c.writes.map(function(x) { return x[0]; }), ['_m_set/10?JSON'],
        'контроллер по умолчанию: незаконченная задача на втулки закрытию не мешает');
    quiet();
    w = world(); w.sleeves[1].finished = '';
    c = makeCtl(w, { checkSleeves: true });
    await c.closeDoneOrders();
    loud();
    assertEqual(c.writes.length, 0, 'контроллер с проверкой втулок: незаконченная задача на втулки держит заказ');
    quiet();
    w = world(); w.sleeves = null;
    c = makeCtl(w);
    await c.closeDoneOrders();
    loud();
    assertEqual(c.writes.length, 1, 'контроллер по умолчанию: sleeve_tasks не прочитан — закрытию не мешает');

    // ── возраст (#5912, 06.12.2026): последняя резка закончена больше 30 дней назад ──
    var DAY = 86400;
    var NOW = 1764000000 * 1000;   // «сейчас» = день окончания резок базового мира
    function aged(days1, days2) {
        var x = world();
        x.cuts[0].cut_end_date = String(1764000000 - days1 * DAY);
        x.cuts[1].cut_end_date = String(1764000000 - days2 * DAY);
        x.now = NOW;
        return x;
    }
    assertEqual(closedIds(aged(40, 31)), ['10'], 'возраст: обе резки закончены больше 30 дней назад — закрыть');
    var r = planning.ordersToClose(aged(40, 10));
    assertEqual([r.close.length, r.kept], [0, { 'закончен менее 30 дней назад': 1 }],
        'возраст: последняя резка закончена 10 дней назад — заказ открыт (виден в истории)');
    assertEqual(closedIds(aged(40, 30)), [], 'возраст: ровно 30 дней — ещё в истории, не закрываем');
    w = aged(40, 40); w.cuts[1].cut_end_date = 'вчера';
    r = planning.ordersToClose(w);
    assertEqual(r.kept, { 'день «Закончено» не читается': 1 }, 'возраст: «Закончено» не читается — не закрываем');
    w = aged(40, 10); w.minAgeDays = 5;
    assertEqual(closedIds(w), ['10'], 'возраст: minAgeDays меняет порог');
    w = aged(1, 1); delete w.now;
    assertEqual(closedIds(w), ['10'], 'возраст: без now условие не проверяется');

    // контроллер: orders_list только открытых заказов, возраст считается от «сейчас»
    quiet();
    w = world();
    c = makeCtl(w);
    await c.closeDoneOrders();
    loud();
    assertEqual(c.gets.filter(function(g) { return g.indexOf('report/orders_list') === 0; })
        .map(function(g) { return /[?&]FR_order_open=1(&|$)/.test(g); }), [true],
        'контроллер: orders_list читается с FR_order_open=1');
    quiet();
    w = world(); w.cuts.forEach(function(x) { x.cut_end_date = String(Math.floor(Date.now() / 1000) - 3 * DAY); });
    c = makeCtl(w);
    await c.closeDoneOrders();
    loud();
    assertEqual(c.writes.length, 0, 'контроллер: заказ, законченный 3 дня назад, не закрывается');

    // права: диспетчер ateh1 — «Заказ» READ, «Статус заказа» WRITE
    function meta(tableGrant, reqGrant) {
        var m = JSON.parse(JSON.stringify(ORDER_META));
        m.granted = tableGrant;
        if (reqGrant) m.reqs[0].granted = reqGrant;
        return [m];
    }
    quiet();
    c = makeCtl(world(), { meta: meta('READ', 'WRITE') });
    await c.closeDoneOrders();
    loud();
    assertEqual(c.writes.length, 1, 'права: «Заказ» READ + «Статус заказа» WRITE — закрывает');
    quiet();
    c = makeCtl(world(), { meta: meta('WRITE', 'READ') });
    await c.closeDoneOrders();
    loud();
    assertEqual(c.writes.length, 0, 'права: «Статус заказа» READ — пропуск, даже при WRITE на «Заказ»');
    quiet();
    c = makeCtl(world(), { meta: meta('READ') });
    await c.closeDoneOrders();
    loud();
    assertEqual(c.writes.length, 0, 'права: «Заказ» READ без гранта на статус — пропуск');

    // история — месяц
    assertEqual(planning.HISTORY_DAYS, 30, 'история: HISTORY_DAYS = 30');
    var minIso = planning.historyMinISO();
    assertEqual(planning.clampHistoryISO('2001-01-01'), minIso, 'история: дата раньше месяца → начало истории');
    assertEqual(planning.clampHistoryISO('2999-01-01'), '2999-01-01', 'история: будущее не трогаем');
    assertEqual(planning.clampHistoryISO(minIso), minIso, 'история: граница остаётся');
    assertEqual(planning.clampHistoryISO(''), '', 'история: пустая дата остаётся пустой');

    console.log('\n' + passed + '/' + total + ' проверок');
})();
