// #5913: планируем на несколько дней вперёд, сырьё перемещается позже. Задание, у «Вида сырья»
// которого сейчас нет активной «Партии сырья» с остатком, ставится в план и ЖДЁТ сырья:
//   - генерация раскладку не пропускает — задание создаётся без партии (generationBatchForLayout);
//   - лечение партии (#4452) помечает такое задание «ждёт сырья» (awaiting), а не ошибкой данных;
//   - страж CUT_BATCH ждущее сырья задание нарушением не считает; партия подставится FIFO, когда
//     её заведут и включат «В работе».
// Задание без «Вида сырья» — по-прежнему нарушение CUT_BATCH (партию выводить не из чего).
//
// Run with: node experiments/atex-pp-5913-plan-without-batch.test.js
//
// rules: CUT_BATCH

process.env.TZ = 'UTC';
global.window = { db: 'testdb', xsrf: 'x' };
var planning = require('../download/atex/js/production-planning.js').planning;

var passed = 0, total = 0;
function assert(cond, name, extra) {
    total++;
    console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  ' + extra : ''));
    if (cond) passed++; else process.exitCode = 1;
}

var batches = [
    { id: '10', materialId: 'M1', active: '1', dateKey: 20261201, remainder: 500, remainderLinear: 400 },
    { id: '20', materialId: 'M2', active: '-1', dateKey: 20261201, remainder: 500, remainderLinear: 400 }   // не в работе
];

// ── 1. Генерация: раскладка без партии не пропускается ─────────────────────────────────────
var gen = planning.generationBatchForLayout;
assert(typeof gen === 'function', 'generationBatchForLayout экспортирован');
if (typeof gen === 'function') {
    var g1 = gen(batches, 'M1', 100, { '10': 400 });
    assert(g1.batchId === '10' && g1.awaiting === false, 'есть партия в работе — берём её (FIFO)', JSON.stringify(g1));
    var g2 = gen(batches, 'M2', 100, {});
    assert(g2.batchId === '' && g2.awaiting === true, 'партия вида не в работе — задание создаётся без партии, ждёт сырья', JSON.stringify(g2));
    var g3 = gen(batches, 'M3', 100, {});
    assert(g3.batchId === '' && g3.awaiting === true, 'партий вида нет вовсе — задание создаётся без партии, ждёт сырья', JSON.stringify(g3));
    var rem = { '10': 400 };
    gen(batches, 'M1', 400, rem);
    var g4 = gen(batches, 'M1', 100, rem);
    assert(g4.batchId === '' && g4.awaiting === true, 'остаток партии выбран прежними раскладками — следующая ждёт сырья, а не пропадает', JSON.stringify(g4));
}

// ── 2. Лечение партии: «ждёт сырья» отличается от ошибки данных ────────────────────────────
(function() {
    var cuts = [
        { id: '1', materialId: 'M3', batchId: '' },   // вид есть, партии нет — ждёт сырья
        { id: '2', materialId: '', batchId: '' },     // вида нет — ошибка данных
        { id: '3', materialId: 'M1', batchId: '' }    // партия в работе есть — FIFO
    ];
    var r = planning.healCutBatches(cuts, { genBatches: batches });
    var byId = {};
    r.unresolved.forEach(function(u) { byId[u.cutId] = u; });
    assert(byId['1'] && byId['1'].awaiting === true, 'задание с «Видом сырья» без партии — ждёт сырья', JSON.stringify(byId['1']));
    assert(byId['2'] && !byId['2'].awaiting, 'задание без «Вида сырья» — ошибка данных, не ожидание', JSON.stringify(byId['2']));
    assert(cuts[2].batchId === '10' && cuts[2].batchHealedFrom === 'fifo', 'партию завели — она подставляется FIFO', cuts[2].batchId);
})();

// ── 3. Страж CUT_BATCH ────────────────────────────────────────────────────────────────────
var RES = {
    '1': { batchId: '', source: '', awaiting: true, reason: 'ждёт «Партию сырья»' },
    '2': { batchId: '', source: '', reason: 'у задания нет «Вида сырья»' }
};
var ctx = { resolveBatchForCut: function(id) { return RES[String(id)] || { batchId: '', source: '', reason: '?' }; } };
function ops() { return { updates: [], creates: [] }; }
(function() {
    var o = ops();
    o.updates.push({ cutId: '1', planStartTs: Date.UTC(2026, 11, 8, 8) });
    o.creates.push({ parentCutId: '1', planStartTs: Date.UTC(2026, 11, 9, 8) });
    var v = planning.checkPlanInvariants(o, ctx, 'auto').filter(function(x) { return x.rule === 'CUT_BATCH'; });
    assert(v.length === 0, 'задание, ждущее сырья, — не нарушение CUT_BATCH', '(' + v.length + ')');
})();
(function() {
    var o = ops();
    o.updates.push({ cutId: '2', planStartTs: Date.UTC(2026, 11, 8, 8) });
    var v = planning.checkPlanInvariants(o, ctx, 'auto').filter(function(x) { return x.rule === 'CUT_BATCH'; });
    assert(v.length === 1 && v[0].cutId === '2', 'КОНТРОЛЬ: задание без «Вида сырья» — нарушение CUT_BATCH', '(' + v.length + ')');
})();

console.log('\n' + passed + '/' + total + ' passed');
