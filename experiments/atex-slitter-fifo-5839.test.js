// ideav/crm#5839 — пульт слиттера выбирает по FIFO ту же партию сырья, что планировщик.
//
// Дата прихода партии — главное значение «Партии сырья» (DATETIME, unix-штамп в секундах),
// в отчёте material_batches — поле batch_no; отдельной колонки «Дата прихода» нет
// (docs/atex_data_schema.md, «Партии сырья»). Вход: id партий идут не по порядку прихода
// (партия заведена задним числом) — пульт и планировщик обязаны выбрать раньше пришедшую.
//
// rules: none (defect #5839)
// Run with: node experiments/atex-slitter-fifo-5839.test.js

var path = require('path');

var passed = 0, total = 0;
function eq(actual, expected, name) {
    total++;
    var ok = JSON.stringify(actual) === JSON.stringify(expected);
    console.log((ok ? 'PASS' : 'FAIL') + ' - ' + name + (ok ? '' : '  actual=' + JSON.stringify(actual) + ' expected=' + JSON.stringify(expected)));
    if (ok) passed++; else process.exitCode = 1;
}

var JS = path.join(__dirname, '..', 'download', 'atex', 'js');
var C = require(path.join(JS, 'atex-common.js'));
var PP = require(path.join(JS, 'production-planning.js')).planning;
var Sl = require(path.join(JS, 'slitter.js')).core;

function mskSec(y, mo, d, h) { return String(Math.floor(C.mskWallToMs(y, mo, d, h, 0, 0) / 1000)); }

// id 400 заведена позже, но пришла 05.01; id 500 пришла 03.01; id 600 — 04.01.
var ROWS = [
    { batch_id: '400', batch_no: mskSec(2026, 1, 5, 10), batch_material: 'ПЭТ 12', batch_material_id: '7', batch_remainder_m2: '100' },
    { batch_id: '500', batch_no: mskSec(2026, 1, 3, 10), batch_material: 'ПЭТ 12', batch_material_id: '7', batch_remainder_m2: '100' },
    { batch_id: '600', batch_no: mskSec(2026, 1, 4, 10), batch_material: 'ПЭТ 12', batch_material_id: '7', batch_remainder_m2: '100' }
];
var WANT = ['500', '600', '400'];

var parsed = Sl.rowsToActiveBatches(ROWS);
eq(Sl.sortFifo(parsed).map(function(b) { return b.id; }), WANT, 'пульт: FIFO отчёта по дате прихода из batch_no, а не по id');
var pick = Sl.pickFifoBatch(parsed);
eq(pick && pick.id, '500', 'пульт: партия по умолчанию — раньше пришедшая');

var ppBatches = ROWS.map(function(r) {
    return { id: r.batch_id, materialId: r.batch_material_id, remainder: Number(r.batch_remainder_m2),
             dateKey: PP.batchDateKey(r.batch_no), active: '' };
});
eq(PP.pickBatchFIFO(ppBatches, '7'), pick && pick.id, 'пульт = планировщик на одном наборе партий');

// Явная колонка даты, если отчёт её отдаёт, по-прежнему главнее главного значения.
var explicit = Sl.rowsToActiveBatches([
    { batch_id: '1', batch_no: mskSec(2026, 1, 9, 10), batch_date: '2026-01-02', batch_remainder_m2: '5' },
    { batch_id: '2', batch_no: mskSec(2026, 1, 1, 10), batch_date: '2026-01-03', batch_remainder_m2: '5' }
]);
eq(Sl.sortFifo(explicit).map(function(b) { return b.id; }), ['1', '2'], 'явная дата прихода в отчёте главнее batch_no');

// Главное значение не дата (номер/штрих-код на чужой сборке) — датой не считается:
// партия без даты, как раньше; порядок — по id.
eq(Sl.batchArrivalDate('', 'A-100'), '', 'номер партии «A-100» — не дата');
eq(Sl.batchArrivalDate('', '5'), '', 'короткое число «5» — не дата (Date.parse понял бы как 1 мая 2001)');
eq(Sl.batchArrivalDate('', '4600123456789'), '', 'штрих-код EAN-13 — не дата');
eq(Sl.batchArrivalDate('', mskSec(2026, 1, 3, 10)), mskSec(2026, 1, 3, 10), 'unix-штамп главного значения — дата');
eq(Sl.batchArrivalDate('', '03.01.2026 10:00'), '03.01.2026 10:00', 'отформатированная дата главного значения — дата');
eq(Sl.batchArrivalDate('2026-01-02', mskSec(2026, 1, 3, 10)), '2026-01-02', 'явная дата главнее главного значения');

console.log('\n' + passed + ' проверок прошли из ' + total);
