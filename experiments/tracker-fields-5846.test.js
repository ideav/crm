// crm#5846: реквизиты задачи в демо-трекере (база tracker) — цветные метки и формульный итог.
// Реквизиты процесса — строки «Реквизит задачи» (3906), значения — «Значение реквизита» (3907).
// labelColor — цвет метки по «Варианты значений» («SEV-1 = красный»); evalFormula — итог по «Формула расчёта»;
// reqFields — реквизиты процесса заявки со значениями, цветом меток и пересчитанными формулами.
const test = require('node:test');
const assert = require('node:assert');
const C = require('../download/tracker/js/tracker-core.js');

const RICE = 'RICE-приоритизация бэклога';
const def = (name, order, type, o) => Object.assign({ name, process: RICE, order, type, variants: '', formula: '', why: '' }, o || {});
const DEFS = [
    def('Охват', 10, 'число'), def('Влияние', 20, 'число'), def('Уверенность', 30, 'число'), def('Трудозатраты', 40, 'число'),
    def('Балл RICE', 50, 'формула', { formula: 'Охват × Влияние × Уверенность / Трудозатраты' }),
    def('Класс обслуживания', 60, 'метка', { variants: 'Expedite = красный\nFixed date = оранжевый\nStandard = синий\nIntangible = серый' }),
    def('Серьёзность', 10, 'метка', { process: 'Инциденты', variants: 'SEV-1 = красный\nSEV-2 = жёлтый' }),
    def('Дата старта', 10, 'дата', { process: 'Внедрение' }), def('Дата первого результата', 20, 'дата', { process: 'Внедрение' }),
    def('TTV, дней', 30, 'формула', { process: 'Внедрение', formula: 'Дата первого результата − Дата старта, в днях' })
];
const val = (req, field, value) => ({ req, field, value });

test('labelColor: цвет по слову или #hex из вариантов, неизвестное — пусто', () => {
    const v = 'SEV-1 = красный\nSEV-2 = жёлтый\nSEV-3 = Зелёный\nсвой = #12ab3f\nкривой = url(x)';
    assert.match(C.labelColor(v, 'SEV-1'), /^#[0-9a-f]{6}$/);
    assert.notStrictEqual(C.labelColor(v, 'SEV-1'), C.labelColor(v, 'SEV-2'), 'разные цвета');
    assert.strictEqual(C.labelColor(v, 'SEV-3'), C.labelColor('a = зеленый', 'a'), 'регистр и ё не важны');
    assert.strictEqual(C.labelColor(v, 'свой'), '#12ab3f');
    assert.strictEqual(C.labelColor(v, 'кривой'), '', 'не цвет — без цвета (в style не попадает)');
    assert.strictEqual(C.labelColor(v, 'нет такого'), '');
    assert.strictEqual(C.labelColor('', 'SEV-1'), '');
});

test('labelText: цвет текста метки контрастен фону', () => {
    assert.strictEqual(C.labelText('#ffffff'), '#1f2933');
    assert.strictEqual(C.labelText('#000000'), '#ffffff');
    assert.strictEqual(C.labelText(C.labelColor('a = жёлтый', 'a')), '#1f2933', 'на жёлтом — тёмный текст');
});

test('evalFormula: RICE, среднее, разность дат в днях; пустое/деление на 0/мусор — null', () => {
    const f = 'Охват × Влияние × Уверенность / Трудозатраты';
    assert.strictEqual(C.evalFormula(f, { 'Охват': '800', 'Влияние': '2', 'Уверенность': '1', 'Трудозатраты': '5' }), 320);
    assert.strictEqual(C.evalFormula(f, { 'Охват': '400', 'Влияние': '3', 'Уверенность': '0,8', 'Трудозатраты': '4' }), 240);
    assert.strictEqual(C.evalFormula('(Оценка: опыт + Оценка: навыки + Оценка: культура) / 3', { 'Оценка: опыт': '4', 'Оценка: навыки': '5', 'Оценка: культура': '3' }), 4);
    assert.strictEqual(C.evalFormula('Дата первого результата − Дата старта, в днях', { 'Дата старта': '01.11.2026', 'Дата первого результата': '15.11.2026' }, { 'Дата старта': 'дата', 'Дата первого результата': 'дата' }), 14);
    assert.strictEqual(C.evalFormula('2 - -3 * 2', {}), 8, 'унарный минус и приоритет');
    assert.strictEqual(C.evalFormula(f, { 'Охват': '800', 'Влияние': '2', 'Уверенность': '1', 'Трудозатраты': '' }), null, 'пустой аргумент');
    assert.strictEqual(C.evalFormula(f, { 'Охват': '800', 'Влияние': '2', 'Уверенность': '1', 'Трудозатраты': '0' }), null, 'деление на 0');
    assert.strictEqual(C.evalFormula('Охват; alert(1)', { 'Охват': '1' }), null, 'посторонние символы');
    assert.strictEqual(C.evalFormula('Охват * Неизвестное', { 'Охват': '1' }), null, 'неизвестное имя');
    assert.strictEqual(C.evalFormula('10 / 3', {}), 3.33, 'округление до сотых');
});

test('reqFields: реквизиты процесса заявки по порядку, формула пересчитана, метка с цветом', () => {
    const vals = [val('RICE-1', 'Охват', '800'), val('RICE-1', 'Влияние', '2'), val('RICE-1', 'Уверенность', '1'), val('RICE-1', 'Трудозатраты', '5'),
        val('RICE-1', 'Балл RICE', '999'), val('RICE-1', 'Класс обслуживания', 'Expedite'), val('ИНЦ-1', 'Серьёзность', 'SEV-1')];
    const f = C.reqFields(DEFS, vals, 'RICE-1');
    assert.deepStrictEqual(f.map((x) => x.name), ['Охват', 'Влияние', 'Уверенность', 'Трудозатраты', 'Балл RICE', 'Класс обслуживания'], 'только процесс заявки, по «Порядку»');
    assert.strictEqual(f[4].value, '320', 'формула считается по значениям, сохранённое 999 не показывается');
    assert.strictEqual(f[4].computed, true);
    assert.strictEqual(f[5].color, C.labelColor(DEFS[5].variants, 'Expedite'));
    assert.strictEqual(f[0].valueId, undefined);
    assert.deepStrictEqual(C.reqFields(DEFS, vals, 'НЕТ-1'), [], 'у заявки без значений реквизитов процесса нет');
    const g = C.reqFields(DEFS, [val('RICE-2', 'Охват', '800')], 'RICE-2');
    assert.strictEqual(g.length, 6, 'незаполненные реквизиты процесса тоже показываются');
    assert.strictEqual(g[4].value, '', 'итог не считается, пока аргументы пусты');
    const t = C.reqFields(DEFS, [val('ВНД-1', 'Дата старта', '01.11.2026'), val('ВНД-1', 'Дата первого результата', '15.11.2026')], 'ВНД-1');
    assert.strictEqual(t[2].value, '14', 'TTV в днях');
});

test('reqFields: правка в карточке — переопределения пересчитывают итог', () => {
    const vals = [val('RICE-1', 'Охват', '800'), val('RICE-1', 'Влияние', '2'), val('RICE-1', 'Уверенность', '1'), val('RICE-1', 'Трудозатраты', '5')];
    const f = C.reqFields(DEFS, vals, 'RICE-1', { 'Трудозатраты': '4' });
    assert.strictEqual(f.filter((x) => x.name === 'Балл RICE')[0].value, '400');
    assert.strictEqual(f.filter((x) => x.name === 'Трудозатраты')[0].value, '4');
});
