// ideav/crm#5883 — Фаза 2 atex: расход мастер-рулона с пульта высечки и один расчёт дефицита МР.
//
//   C1. Съём на пульте высечки пишет в «Движение мастер-рулона» запись «расход»: рулон, задание,
//       −метры съёмов, остаток после — до записи остатка рулона. По этому журналу план высечки
//       считает «нужно = метраж − вырублено».
//   C2. Нет вида «расход» в справочнике — съём не пишется вовсе (ни пробега, ни остатка).
//   C3. «Раскрой джамбо» показывает дефицит тем же расчётом, что вкладка «Дефицит форматов»
//       плана высечки: рулон за заданием (поле «Мастер-рулон» задания) не считается свободным.
//
// Run with: node experiments/atex-p2-5883-mr-consume-cover.test.js

process.env.TZ = 'UTC';
var passed = 0, total = 0;
function assert(cond, name, extra) {
    total++;
    console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  ' + extra : ''));
    if (cond) passed++; else process.exitCode = 1;
}

var LPC = require('../download/atex/js/label-production.js').core;
var DC = require('../download/atex-p2/js/die-cutter.js');
var JM = require('../download/atex-p2/js/jumbo-cut-map.js');
var MRA = require('../download/atex-p2/js/master-rolls-core.js');
var DP = require('../download/atex-p2/js/die-planning-core.js').core;
var JCW = require('../download/atex-p2/js/jumbo-cutting.js');

function cutter(kinds) {
    var log = [];
    var dc = Object.create(DC.AtexDieCutter.prototype);
    dc.progressUi = { open: function() { return { step: function() {}, tick: function() {}, close: function() {} }; } };
    dc.run = function(fn) {
        var pg = { step: function() {}, tick: function() {}, close: function() {} };
        return Promise.resolve().then(function() { return fn(pg); }).catch(function(e) { log.push({ error: e.message }); });
    };
    dc.userId = 'U7';
    dc.state = {
        tables: {
            dieRun: { id: '10', reqs: { revs: '11', job: '12' } }, finishedBatch: { id: '20', reqs: {} }, dieJob: { reqs: {} },
            masterRoll: { id: '30', reqs: { rest: '31', status: '32' } }
        },
        rollMove: { id: '40', reqs: { roll: '41', kind: '42', delta: '43', rest: '44', task: '45', basis: '46', operator: '47' } },
        moveKinds: kinds,
        jobs: [], runs: [], gps: [], events: [], runKinds: [{ id: 'K', val: LPC.RUN_KIND.CUT }]
    };
    dc.message = function(t, k) { log.push({ message: t, kind: k }); };
    dc.client = {
        serverNow: function() { return Promise.resolve(1700000000); },
        create: function(tid) { log.push({ create: String(tid) }); return Promise.resolve({ id: '1' }); },
        post: function(path, p) { log.push({ post: path, p: p }); return Promise.resolve({}); }
    };
    dc.reload = function() { return Promise.resolve(); };
    return { dc: dc, log: log };
}

var JOB = { id: 'J1', dieId: 'D1', repeatMm: 300, status: 'Запланировано', pullsPlan: 10, pullsFact: 0, rollId: 'R1', rollRest: '1500' };

(async function() {
    // ── C1 ──────────────────────────────────────────────────────────────────
    var a = cutter([{ id: 'KI', val: 'приход' }, { id: 'KO', val: 'расход' }]);
    await a.dc.writePulls(JOB, 3, 200);
    var move = a.log.filter(function(x) { return x.post && x.post.indexOf('_m_new/40') === 0; })[0];
    var setRoll = a.log.filter(function(x) { return x.post && x.post.indexOf('_m_set/R1') === 0; })[0];
    assert(!!move, 'C1 съём пишет запись в «Движение мастер-рулона»', JSON.stringify(a.log.filter(function(x) { return x.error; })));
    if (move) {
        var p = move.p;
        assert(p.t41 === 'R1' && p.t45 === 'J1', 'C1 расход — по рулону R1 и заданию J1', JSON.stringify(p));
        assert(p.t42 === 'KO', 'C1 вид движения — «расход»', p.t42);
        assert(p.t43 === '-600' && p.t44 === '900', 'C1 изменение −600 м (3 × 200), остаток 900 м', p.t43 + ' / ' + p.t44);
        assert(p.t47 === 'U7', 'C1 оператор — пользователь пульта', p.t47);
        assert(a.log.indexOf(move) < a.log.indexOf(setRoll), 'C1 расход пишется до остатка рулона');
    }
    assert(setRoll && setRoll.p.t31 === '900', 'C1 остаток рулона по-прежнему пишется', setRoll && setRoll.p.t31);

    // ── C2 ──────────────────────────────────────────────────────────────────
    var b = cutter([{ id: 'KI', val: 'приход' }]);
    await b.dc.writePulls(JOB, 3, 200);
    var err = b.log.filter(function(x) { return x.error; })[0];
    assert(err && /расход/.test(err.error), 'C2 нет вида «расход» — ошибка с причиной', err && err.error);
    assert(!b.log.some(function(x) { return x.create || x.post; }), 'C2 и ничего не записано');

    // C2b. Нет прав на справочник видов (чтение отказано) — тоже ошибка с причиной, ничего не записано.
    var b2 = cutter([]);
    b2.dc.state.moveKindsDenied = true;
    await b2.dc.writePulls(JOB, 1, 200);
    var err2 = b2.log.filter(function(x) { return x.error; })[0];
    assert(err2 && /нет доступа/.test(err2.error), 'C2b нет прав на «Вид движения мастер-рулона» — ошибка с причиной', err2 && err2.error);
    assert(!b2.log.some(function(x) { return x.create || x.post; }), 'C2b и ничего не записано');

    // ── C3 ──────────────────────────────────────────────────────────────────
    // R1 330 мм, 2000 м — в поле «Мастер-рулон» задания J1 (2000 м). J2 того же сырья и формата — 1000 м без рулона.
    var planRows = [
        { job_id: '1', job_status: 'Запланировано', footage: 2000, min_format: 330, opt_format: 330, material_id: 'M', material: 'Бумага', master_roll_id: 'R1', due: '10.12.2026' },
        { job_id: '2', job_status: 'Запланировано', footage: 1000, min_format: 330, opt_format: 330, material_id: 'M', material: 'Бумага', master_roll_id: '', due: '11.12.2026' }
    ];
    var rolls = [{ id: 'R1', no: 'МР-0001', format: 330, length: 2000, materialId: 'M', material: 'Бумага', rest: 2000, status: 'на складе', reserveTaskId: '' }];
    var tasks = MRA.core.buildTasks(planRows.map(function(r) { return Object.assign({ job_start: 0 }, r); }), 15);
    var plan = DP.coverGroups(DP.buildJobs(planRows).filter(DP.isMovable), rolls, [], 15, { tasks: tasks, moves: [] });
    var planDeficit = plan.reduce(function(s, g) { return s + g.deficit; }, 0);
    assert(planDeficit === 1000, 'C3 план высечки: дефицит 1000 м (R1 за заданием 1)', String(planDeficit));

    var origJM = JM.loadState, origMR = MRA.loadState;
    JM.loadState = function() {
        return Promise.resolve({ settings: { tolerance: 15, rollLength: 2000, errors: [] }, missing: [], openJobs: [], batchesToCut: [],
            rolls: rolls, dieRows: planRows.map(function(r) { return Object.assign({ job_start: 0 }, r); }) });
    };
    MRA.loadState = function() { return Promise.resolve({ rolls: rolls, tasks: tasks, moves: [], missing: [] }); };
    var app = Object.create(JCW.AtexJumboCutting.prototype);
    app.client = { getJson: function(path) { return Promise.resolve(/die_planning/.test(path) ? planRows : []); } };
    app.render = function() {};
    var msg = null;
    app.message = function(t, k) { msg = { t: t, k: k }; };
    await app.reload();
    JM.loadState = origJM; MRA.loadState = origMR;
    var cutDeficit = (app.groups || []).reduce(function(s, g) { return s + g.deficit; }, 0);
    assert(cutDeficit === planDeficit, 'C3 «Раскрой джамбо»: дефицит тот же, что в плане (' + planDeficit + ' м)', String(cutDeficit) + (msg && msg.k === 'error' ? ' ' + msg.t : ''));
    var g = (app.groups || [])[0] || {};
    assert(g.meters === 3000 && g.stock === 2000, 'C3 нужно 3000 м, склад 2000 м (свой рулон задания 1)', g.meters + ' / ' + g.stock);

    console.log('\n' + passed + '/' + total + ' passed');
})();
