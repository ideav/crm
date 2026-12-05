// issue #5917: СПРАВОЧНИК ПОЗИЦИЙ ПЛАНИРОВЩИКА — С ЛИМИТОМ И ГРОМКИМ СИГНАЛОМ УСЕЧЕНИЯ.
//
// Отчёт positions_list растёт на 450–500 позиций в месяц (04.12.2026 на ateh — 2041 строка,
// ~0,9 МБ). До #5916 запрос шёл с LIMIT=0,2000, и лимит молча отрезал 41 позицию: они пропадали
// из дропдауна и из генерации резок. #5916 снял лимит совсем. Теперь отчёт сам отбрасывает
// закрытые заказы и отдаёт позиции от новых заказов к старым
// (docs/scripts/positions_list_open_orders_5917.py), а планировщик:
//   A — запрашивает отчёт с конечным лимитом;
//   B — при ответе РОВНО в лимит пишет console.error и показывает ошибку в форме (как packState,
//       #4371): часть позиций до планировщика не доехала;
//   C — ответ меньше лимита — без ошибки;
//   D — усечение считается по СЫРЫМ строкам отчёта, до отбора рулонных позиций (#5301): отбор
//       уменьшает число строк, и ответ «ровно в лимит» иначе прятался бы.
//
// Run with: node experiments/atex-pp-5917-positions-list-limit.test.js
//
// rules: none (defect #5917)

process.env.TZ = 'Europe/Moscow';
global.window = { db: 'ateh1', xsrf: 'x' };
var S = require('../download/atex/js/atex-schema.js');
var M = require('../download/atex/js/production-planning.js');
var Controller = M.Controller;

var passed = 0, total = 0;
function assert(cond, name, extra) {
    total++;
    console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  ' + extra : ''));
    if (cond) passed++; else process.exitCode = 1;
}

function rows(n, kind) {
    var out = [];
    for (var i = 0; i < n; i++) {
        out.push({ position_id: String(100000 + i), position_qty: '10', position_width: '60.00',
            position_material_id: '1253', order_no: String(7000 - i), order_id: String(900000 - i),
            position_length: '300.00', product_kind: kind ? kind(i) : '' });
    }
    return out;
}

function makeCtx(reply) {
    var ctx = Object.create(Controller.prototype);
    ctx.urls = [];
    ctx.notes = [];
    ctx.getJson = function(url) { ctx.urls.push(url); return Promise.resolve(reply); };
    ctx.notify = function(msg, type) { ctx.notes.push({ msg: String(msg), type: type }); };
    return ctx;
}

function run(reply) {
    var ctx = makeCtx(reply);
    var errors = [];
    var origError = console.error;
    console.error = function() { errors.push(Array.prototype.join.call(arguments, ' ')); };
    return Promise.resolve(Controller.prototype.loadPositions.call(ctx)).then(function() {
        console.error = origError;
        ctx.consoleErrors = errors;
        return ctx;
    }, function(err) {
        console.error = origError;
        throw err;
    });
}

var LIMIT = S.LIMITS.positionsList;

(async function() {
    // A — лимит задан и попадает в адрес запроса.
    assert(typeof LIMIT === 'number' && LIMIT > 0 && isFinite(LIMIT),
        'A: у positions_list конечный лимит строк', 'LIMITS.positionsList=' + LIMIT);
    var small = await run(rows(5));
    assert(small.urls.length === 1 && small.urls[0].indexOf('LIMIT=0,' + LIMIT) !== -1,
        'A: запрос positions_list идёт с LIMIT=0,' + LIMIT, small.urls[0]);

    // C — меньше лимита: без ошибки, позиции на месте.
    assert(small.positions.length === 5, 'C: 5 строк → 5 позиций', String(small.positions.length));
    assert(!small.notes.some(function(n) { return n.type === 'error'; }) && !small.positionsError,
        'C: ответ меньше лимита — ошибки нет', JSON.stringify(small.notes));

    if (!(LIMIT > 0 && isFinite(LIMIT))) { finish(); return; }

    // B — ответ ровно в лимит: ошибка в консоль и в форму.
    var full = await run(rows(LIMIT));
    assert(full.consoleErrors.some(function(e) { return /усеч/i.test(e) && e.indexOf(String(LIMIT)) !== -1; }),
        'B: ответ ровно в лимит → console.error об усечении', JSON.stringify(full.consoleErrors.slice(0, 2)));
    assert(full.notes.some(function(n) { return n.type === 'error' && /усеч/i.test(n.msg); }),
        'B: ответ ровно в лимит → ошибка в форме (notify error)', JSON.stringify(full.notes.slice(0, 2)));
    assert(/усеч/i.test(full.positionsError || ''), 'B: причина сохранена в positionsError',
        String(full.positionsError));
    assert(full.positions.length === LIMIT, 'B: доехавшие позиции всё равно загружены',
        String(full.positions.length));

    // D — лимит считается по сырым строкам, до отбора рулонных позиций.
    var mixed = await run(rows(LIMIT, function(i) { return i % 2 ? 'Этикетка' : 'Рулон'; }));
    assert(mixed.positions.length < LIMIT, 'D: отбор #5301 убрал нерулонные позиции',
        String(mixed.positions.length));
    assert(mixed.notes.some(function(n) { return n.type === 'error' && /усеч/i.test(n.msg); }),
        'D: усечение видно и после отбора рулонных позиций', JSON.stringify(mixed.notes.slice(0, 2)));

    finish();
})().catch(function(err) {
    console.log('FAIL — исключение: ' + (err && err.stack || err));
    process.exitCode = 1;
});

function finish() {
    console.log('\n' + passed + '/' + total + ' passed');
}
