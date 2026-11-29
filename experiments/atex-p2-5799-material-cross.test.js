// ideav/crm#5799 — сырьё позиции этикетки — кросс марок («0043/0060»), как «Вид сырья» MR377/MWR265 у резки.
// Оракул — файл заказчика «Сырье.xlsx» (Лист1 «правильное сырье», Лист2 — кроссы видов сырья):
// experiments/atex-p2-5799-material-cross.fixture.json, [наименование, код | '' = нет сырья].
// Run with: node experiments/atex-p2-5799-material-cross.test.js
var passed = 0, total = 0;
function assert(cond, name) { total++; console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name); if (cond) passed++; else process.exitCode = 1; }
var LP = require('../download/atex/js/label-production.js').core;
var rows = require('./atex-p2-5799-material-cross.fixture.json');

// Клей не указан, а в файле сырьё есть — правило таких не отличает от «П/Гл» / «ЭКО» без сырья: предупреждение.
var OPEN = ['П/Гл (Топ Продукт этикетка на втулку по ТУ) (П)', 'П/Гл намотка внутрь', 'ЭКО с прозрачным скотчем (П)'];
var bad = rows.filter(function(r) {
    if (OPEN.indexOf(r[0]) >= 0) return false;
    return LP.labelMaterialCode('80 х 100 4000 шт. ' + r[0] + ' вт 76 (П)').code !== r[1];
});
assert(rows.length === 161 && bad.length === 0, 'номенклатура файла заказчика → сырьё из файла (' + (rows.length - OPEN.length - bad.length) + ' из ' + (rows.length - OPEN.length) + ')' + (bad.length ? ': ' + JSON.stringify(bad.slice(0, 5)) : ''));
assert(OPEN.every(function(n) { return LP.labelMaterialCode('80 х 100 4000 шт. ' + n + ' вт 76').code === ''; }), 'без клея — сырья нет, а не догадка');
assert(LP.labelMaterialCode('80 х 100 4000 шт. Образец П/Гл каучук вт 76').code === '', 'образец — сырья нет');

assert(JSON.stringify(LP.materialMarks('0043/0060')) === '["0043","0060"]', 'кросс → его марки');
assert(JSON.stringify(LP.materialMarks('0043 SG/HM/YG')) === '["0043"]', 'марка с составом → одна марка');
assert(LP.materialMarks('ПП белый каучук').length === 0, 'без номера — марок нет');

var cross = { id: 'c1', name: '0043/0060' }, m43 = { id: '1', name: '0043 SG/HM/YG' }, m60 = { id: '9', name: '0060 SG/HM/YG' }, m44 = { id: '2', name: '0044 TE/HM/YG' };
assert(LP.sameMaterial(cross, m43) && LP.sameMaterial(m60, cross), 'рулон 0043 и 0060 подходят позиции с кроссом 0043/0060');
assert(!LP.sameMaterial(cross, m44), 'рулон 0044 кроссу 0043/0060 не подходит');
assert(!LP.sameMaterial(m43, m60), 'марка позиции 0043 — рулон 0060 не подходит (кросса нет)');
assert(LP.sameMaterial({ id: '7', name: 'ПП белый каучук' }, { id: '7', name: '' }), 'та же запись без номера — подходит');
// Склад: рулон марки 0060 резервируется под задание позиции с кроссом 0043/0060, марки 0044 — нет.
var MR = require('../download/atex-p2/js/master-rolls-core.js').core;
var task = { id: 't1', open: true, status: '', materialId: 'c1', material: '0043/0060', minFormat: 300, maxFormat: 315 };
var roll = function(id, mid, mname) { return { id: id, no: id, materialId: mid, material: mname, format: 306, rest: 2000, length: 2000, status: 'на складе' }; };
assert(MR.reserveCheck(roll('r60', '9', '0060 SG/HM/YG'), task, 15, [], [task]).ok, 'резерв: рулон 0060 под кросс 0043/0060');
var r44 = MR.reserveCheck(roll('r44', '2', '0044 TE/HM/YG'), task, 15, [], [task]);
assert(!r44.ok && /сыр/.test(r44.error), 'резерв: рулон 0044 под кросс 0043/0060 — отказ «другое сырьё»');

// Дефицит мастер-рулонов: склад марки 0043 покрывает группу кросса.
var JC = require('../download/atex-p2/js/jumbo-cut-map.js').core;
var cov = JC.coverDemand([{ key: 'g', materialId: 'c1', material: '0043/0060', min: 300, max: 315, meters: 1000 }],
    JC.stockSupply([{ id: 's', materialId: '11', material: '0043 SG/HM/YG', format: 306, rest: 1500, status: 'на складе' }]), []);
assert(cov[0].stock === 1000, 'покрытие: склад 0043 закрывает потребность кросса 0043/0060');

// Пульт: в списке рулонов — обе марки кросса; у задания с рулоном сырьё — марка рулона.
var DC = require('../download/atex-p2/js/die-cutter.js').core;
var job = { id: 'j1', material: '0043/0060' };
var cand = DC.rollCandidates(job, [roll('r60', '9', '0060 SG/HM/YG'), roll('r43', '11', '0043 SG/HM/YG'), roll('r44', '2', '0044 TE/HM/YG')], null);
assert(cand.map(function(r) { return r.id; }).sort().join() === 'r43,r60', 'пульт: рулоны 0043 и 0060, без 0044');
var withRoll = DC.applyReservedRolls([{ id: 'j1', material: '0043/0060', rollId: 'r60' }], [roll('r60', '9', '0060 SG/HM/YG')]);
assert(withRoll[0].rollMaterial === '0060 SG/HM/YG', 'пульт: сырьё задания — марка его мастер-рулона');
// Заказы этикетки: подсветка «сырьё отличается от 1С» — по правилу заказчика.
var LO = require('../download/atex-p2/js/label-orders.js').core;
var nom = '80 х 100 4000 шт. П/Гл каучук вт 76 (П)';
assert(LO.orderMaterialInfo({ orderNomenclature: nom, material: '0043/0060' }).differs === false, 'заказы: кросс по правилу — без подсветки');
assert(LO.orderMaterialInfo({ orderNomenclature: nom, material: '0044/0061' }).differs === true, 'заказы: другой кросс — подсветка');
assert(LO.orderMaterialInfo({ orderNomenclature: nom, material: '0060 SG/HM/YG' }).differs === false, 'заказы: марка из кросса правила — без подсветки');
assert(LP.labelMaterialCode('15 х 15 20000 шт. П/П акрил подложка ПЭТ вт 40 (П)').code === '0075', 'подложка «ПЭТ» кириллицей — как PET');
console.log(passed + '/' + total);
