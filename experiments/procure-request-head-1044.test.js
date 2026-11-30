// PROCURE: шапка новой заявки не несёт «Статус заявки» — у роли «Руководитель подразделения»
// реквизит только на чтение (статус ставит директор), начальный статус даёт default реквизита.
// rules: none (defect #1044)
const test = require('node:test');
const assert = require('node:assert');
const C = require('../download/procure/js/procure-core.js');

test('шапка новой заявки: имя и поля формы, без статуса', () => {
    const fields = { 'Подразделение заявки': '1015', 'Заявитель': 'olga.k', 'Сумма заявки': 159180 };
    const h = C.newRequestHead('З-110', fields);
    assert.deepStrictEqual(h, { 'Заявка подразделения': 'З-110', 'Подразделение заявки': '1015', 'Заявитель': 'olga.k', 'Сумма заявки': 159180 });
    assert.ok(!('Статус заявки' in h));
});

test('шапка новой заявки: статус из формы отбрасывается, исходный объект не меняется', () => {
    const fields = { 'Заявитель': 'olga.k', 'Статус заявки': 'Согласована' };
    const h = C.newRequestHead('З-111', fields);
    assert.ok(!('Статус заявки' in h));
    assert.strictEqual(fields['Статус заявки'], 'Согласована');
});
