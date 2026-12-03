// ideav/crm#5885 — пульт высечки: колонки «Типа ножа» скрыты от роли (нет гранта на таблицу).
//
// Без гранта сервер отдаёт записи «Типа ножа» без колонок: у ножей пропадают этикетки на
// раппорте и вал, длина ролика 0, рулоны партии ГП считаются по ручьям — молча.
//   H1. dieTypesHidden: записи есть, ни одного параметра ни у одной — скрыто;
//   H2. хотя бы один параметр у одной записи — не скрыто; записей нет — не скрыто (типов не завели);
//   H3. длина ролика задания: с параметрами типа — считается, со скрытыми — 0 (то, что видел оператор).
//
// Run with: node experiments/atex-p2-5885-die-type-hidden.test.js

var passed = 0, total = 0;
function assert(cond, name, extra) {
    total++;
    console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  ' + extra : ''));
    if (cond) passed++; else process.exitCode = 1;
}

var LP = require('../download/atex/js/label-production.js').core;
var DC = require('../download/atex-p2/js/die-cutter.js').core;

// Схема ateh1: «Тип ножа» 1024560, «Ручьев / (этикеток) на раппорте» 1024566, «Вал» 1024570; нож 1000014, ссылка на тип 1030055.
var t = {
    dieType: { id: '1024560', reqs: { labelsPerRepeat: '1024566', cylinder: '1024570', streams: '1024565' } },
    die: { id: '1000014', reqs: { type: '1030055' } }
};
var open = [{ id: '1024577', val: '10 х 10 (70)', reqs: { '1024566': '15', '1024570': '96', 'ref_1024570': '1000189', '1024565': '5' } }];
var hidden = [{ id: '1024577', val: '10 х 10 (70)', reqs: {} }, { id: '1024578', val: '58 х 40', reqs: {} }];

var fn = typeof DC.dieTypesHidden === 'function' ? DC.dieTypesHidden : function() { return undefined; };
assert(fn(hidden, t) === true, 'H1 записи типов без колонок → скрыто', String(fn(hidden, t)));
assert(fn(open, t) === false, 'H2 параметры видны → не скрыто', String(fn(open, t)));
assert(fn(hidden.concat(open), t) === false, 'H2 хоть одна запись с параметром → не скрыто');
assert(fn([], t) === false, 'H2 типов нет → не скрыто');

var die = { id: 'D1', reqs: { '1030055': '10 х 10 (70)', 'ref_1030055': '1024560:1024577' } };
LP.linkDieParams && LP.linkDieParams(t);
function rollLen(types) {
    var d = LP.withDieTypes([die], t, types)[0];
    var per = Number(d.reqs['1024566'] || 0);
    return DC.rollLengthM(10000, 304.8, per);
}
assert(rollLen(open) === 203.2, 'H3 параметры типа видны → длина ролика 203,2 м', String(rollLen(open)));
assert(rollLen(hidden) === 0, 'H3 колонки скрыты → длина ролика 0 (рулоны по ручьям)', String(rollLen(hidden)));

console.log('\n' + passed + '/' + total + ' passed');
