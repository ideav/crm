// rules: none (defect #5785)
// Подготовка данных (демо-копия, ideav/backlogram#1012): разбор файла, типы, сопоставление со справочником, приёмка, исполнение рецепта, отчёт о качестве.
const test = require('node:test');
const assert = require('node:assert');
const C = require('../download/dataprep/js/dataprep-core.js');

const NAMES = ['Труба ПНД 32х3,0 SDR11 100м', 'Труба ПНД 40х3,7 SDR11 100м', 'Болт М8х40 оцинкованный', 'Автомат ВА 16А 1П'];
const GROUP = { 'Труба ПНД 32х3,0 SDR11 100м': 'Трубы', 'Труба ПНД 40х3,7 SDR11 100м': 'Трубы', 'Болт М8х40 оцинкованный': 'Крепёж', 'Автомат ВА 16А 1П': 'Электрика' };
const CLIENTS = ['Вектор-Трейд ООО', 'ИП Кравцов А.В.'];
const NB = ' ';

test('числа и даты: запятая, пробелы тысяч, неразрывный пробел, три формата даты', () => {
    assert.strictEqual(C.parseNumber('12' + NB + '450,50'), 12450.5);
    assert.strictEqual(C.parseNumber('1 234 567,00'), 1234567);
    assert.strictEqual(C.parseNumber('1,234.50'), 1234.5);
    assert.strictEqual(C.parseNumber('много'), null);
    assert.strictEqual(C.parseNumber(''), null);
    assert.strictEqual(C.parseDate('03.11.2026'), '2026-11-03');
    assert.strictEqual(C.parseDate('03.11.26'), '2026-11-03');
    assert.strictEqual(C.parseDate('2026-11-03'), '2026-11-03');
    assert.strictEqual(C.parseDate('31.13.26'), null);
    assert.strictEqual(C.parseDate('31.11.26'), null); // в ноябре 30 дней
});

test('CSV: разделитель определяется сам, кавычки с запятой внутри, итоговая строка отделяется и даёт контрольную сумму', () => {
    const p = C.parseCsv('Дата;Контрагент;Сумма\r\n01.11.2026;"ООО ""Ромашка"", Москва";1' + NB + '000,50\r\nИтого;;1' + NB + '000,50\r\n');
    assert.strictEqual(p.delimiter, ';');
    assert.deepStrictEqual(p.header, ['Дата', 'Контрагент', 'Сумма']);
    assert.strictEqual(p.rows[0][1], 'ООО "Ромашка", Москва');
    const sp = C.splitFooter(p.header, p.rows, 'Итого');
    assert.strictEqual(sp.rows.length, 1);
    assert.strictEqual(sp.control, 1000.5);
    assert.strictEqual(C.splitFooter(p.header, p.rows, 'нет').rows.length, 2);
    assert.strictEqual(C.parseCsv('a\tb\n1\t2').delimiter, '\t');
});

test('сопоставление: регистр, пробелы и латиница в названии - то же; другой размер - никогда', () => {
    const ref = C.indexRef(NAMES, GROUP);
    const m = (v) => C.matchValue(v, 'Номенклатура', ref, {}, {});
    assert.strictEqual(m('Труба ПНД 32х3,0 SDR11 100м').status, 'exact');
    assert.strictEqual(m('  ТРУБА  ПНД  32x3.0  SDR 11  100 М ').target, 'Труба ПНД 32х3,0 SDR11 100м');
    const other = m('Труба ПНД 40х3,7 SDR11 100м');
    assert.strictEqual(other.target, 'Труба ПНД 40х3,7 SDR11 100м');
    assert.ok(C.similarity('Труба ПНД 32х3,0 SDR11 100м', 'Труба ПНД 40х3,7 SDR11 100м') <= 0.5);
    const none = m('Заглушка ПНД 63');
    assert.strictEqual(none.status, 'none');
    assert.strictEqual(none.target, '');
});

test('сопоставление: подтверждённое соответствие побеждает, предложение ниже порога не применяется само', () => {
    const ref = C.indexRef(NAMES, GROUP);
    const syn = { [C.key('ПНД труба 32 SDR11 бухта', 'Номенклатура')]: 'Труба ПНД 32х3,0 SDR11 100м' };
    assert.strictEqual(C.matchValue('ПНД труба 32 SDR11 бухта', 'Номенклатура', ref, syn, {}).status, 'synonym');
    const s = C.matchValue('Болт М8х40 оцинк.', 'Номенклатура', ref, {}, { threshold: 0.95 });
    assert.strictEqual(s.status, 'suggest');
    assert.strictEqual(s.candidates[0].target, 'Болт М8х40 оцинкованный');
    assert.strictEqual(C.matchValue('Болт М8х40 оцинк.', 'Номенклатура', ref, {}, { threshold: 0.6 }).status, 'auto');
});

test('контрагент: форма собственности и порядок слов не мешают', () => {
    const ref = C.indexRef(CLIENTS);
    assert.strictEqual(C.matchValue('ООО «Вектор-Трейд»', 'Контрагент', ref, {}, {}).target, 'Вектор-Трейд ООО');
    assert.strictEqual(C.matchValue('ВЕКТОР ТРЕЙД', 'Контрагент', ref, {}, {}).target, 'Вектор-Трейд ООО');
});

test('приёмка: нет колонки - называет её; ошибки - номера строк; чистый файл - «принято»', () => {
    const colSyn = { 'кол-во': 'Количество' };
    const hdr = ['Дата', 'Контрагент', 'Номенклатура', 'Количество, шт', 'Сумма'];
    const a = C.intake(hdr, [['01.11.2026', 'a', 'b', '1', '10']], colSyn, C.CANON);
    assert.deepStrictEqual(a.missing, ['Количество']);
    assert.ok(/не хватает колонок: Количество/.test(a.text));
    const hdr2 = ['Дата', 'Контрагент', 'Номенклатура', 'Кол-во', 'Сумма'];
    const rows = [['01.11.2026', 'a', 'b', '1', '10'], ['31.13.2026', 'a', 'b', '1', '10'], ['02.11.2026', 'a', 'b', 'много', '10']];
    const b = C.intake(hdr2, rows, colSyn, C.CANON);
    assert.strictEqual(b.ok, false);
    assert.strictEqual(b.text, 'ошибки в строках 2, 3');
    assert.strictEqual(C.intake(hdr2, rows.slice(0, 1), colSyn, C.CANON).text, 'принято');
});

function cfg(over) {
    const h1 = ['Дата', 'Контрагент', 'Номенклатура', 'Кол-во', 'Сумма'];
    const r1 = [['01.11.2026', 'ООО «Вектор-Трейд»', 'ТРУБА ПНД 32x3.0 SDR 11 100м', '2', '9' + NB + '600,00'], ['02.11.2026', 'Вектор-Трейд ООО', 'Болт М8х40 оцинкованный', '100', '950,00'],
        ['02.11.2026', 'Вектор-Трейд ООО', 'Болт М8х40 оцинкованный', '100', '950,00'], ['05.10.2026', 'Вектор-Трейд ООО', 'Болт М8х40 оцинкованный', '10', '95,00'], ['04.11.2026', 'ИП Кравцов А.В.', 'Заглушка ПНД 63', '5', '700,00']];
    const h2 = ['order_date', 'customer', 'product', 'qty', 'amount_rub', 'status'];
    const r2 = [['2026-11-03', '', 'Автомат ВА 16А 1П', '10', '1850.00', 'Выполнен'], ['2026-11-03', 'ИП Кравцов А.В.', 'Автомат ВА 16А 1П', '5', '', 'Выполнен'], ['2026-11-04', 'ИП Кравцов А.В.', 'Автомат ВА 16А 1П', '3', '555.00', 'Отменён'], ['2026-11-04', 'ТЕСТ Иванов', 'Автомат ВА 16А 1П', '1', '185.00', 'Выполнен']];
    const toObj = (h, rows) => C.rowObjects(h, rows);
    const steps = [
        { type: 'Переименовать колонки' }, { type: 'Привести типы' },
        { type: 'Отфильтровать', params: { rules: [{ field: 'Сумма', op: '>', value: 0 }, { field: 'Дата', op: 'in-period' }, { field: 'status', op: 'not-contains', value: 'отмен' }, { field: 'Контрагент', op: 'not-contains', value: 'тест' }] } },
        { type: 'Нормализовать справочники' }, { type: 'Убрать дубли', params: { key: ['Дата', 'Контрагент', 'Номенклатура', 'Количество', 'Сумма', '_src'] } },
        { type: 'Склеить источники' }, { type: 'Сгруппировать' }];
    return Object.assign({ steps, period: '2026-11', refs: { 'Номенклатура': C.indexRef(NAMES, GROUP), 'Контрагент': C.indexRef(CLIENTS) }, syn: {}, params: {},
        colSyn: { '1С': { 'кол-во': 'Количество' }, 'CRM': { 'order_date': 'Дата', 'customer': 'Контрагент', 'product': 'Номенклатура', 'qty': 'Количество', 'amount_rub': 'Сумма' } },
        sources: [{ name: '1С', header: h1, rows: toObj(h1, r1), control: 9600 + 950 + 700 }, { name: 'CRM', header: h2, rows: toObj(h2, r2), control: null }] }, over || {});
}

test('рецепт: фильтры, повторы, справочники и склейка дают ожидаемый свод и журнал по шагам', () => {
    const r = C.runRecipe(cfg());
    assert.strictEqual(r.rowsIn, 9);
    assert.strictEqual(r.log.length, 7);
    assert.deepStrictEqual(r.log.map((l) => l.type), ['Переименовать колонки', 'Привести типы', 'Отфильтровать', 'Нормализовать справочники', 'Убрать дубли', 'Склеить источники', 'Сгруппировать']);
    assert.strictEqual(r.log[2].before - r.log[2].after, 4); // чужой месяц, нет суммы, отменён, тест
    assert.strictEqual(r.quality.dups, 1);
    assert.strictEqual(r.quality.outOfPeriod, 1);
    const g = {};
    r.final.rows.forEach((x) => { g[x['Группа номенклатуры'] + '|' + x['Контрагент']] = x; });
    assert.strictEqual(g['Трубы|Вектор-Трейд ООО']['Сумма'], 9600);
    assert.strictEqual(g['Крепёж|Вектор-Трейд ООО']['Количество'], 100);
    assert.strictEqual(g['Электрика|(не указан)']['Сумма'], 1850);
});

test('отчёт о качестве: пустые, несопоставленные, контрольный итог не сходится по сырым строкам и сходится после рецепта', () => {
    const q = C.runRecipe(cfg()).quality;
    assert.strictEqual(q.empty, 2); // пустой контрагент и пустая сумма
    assert.strictEqual(q.unmatchedSpellings, 1);
    assert.strictEqual(q.unmatchedSum, 700);
    assert.strictEqual(q.control.length, 1);
    assert.strictEqual(q.control[0].rawOk, false);
    assert.strictEqual(q.control[0].ok, true);
    assert.strictEqual(q.control[0].diff, 1045); // лишние: повтор 950 и строка октября 95
    assert.ok(q.flags.some((f) => /не сопоставлено: 1/.test(f)));
    assert.strictEqual(q.status, 'Готов с замечаниями');
});

test('повторы: режим «Отметить» оставляет их в своде, «Удалять» убирает', () => {
    const keep = C.runRecipe(cfg({ params: { dupMode: 'Отметить' } }));
    const del = C.runRecipe(cfg({ params: { dupMode: 'Удалять' } }));
    const bolt = (r) => r.final.rows.filter((x) => x['Группа номенклатуры'] === 'Крепёж')[0]['Количество'];
    assert.strictEqual(bolt(del), 100);
    assert.strictEqual(bolt(keep), 200);
});

test('несопоставленные: «Исключать» убирает их из свода, «Включать» показывает строкой «(не сопоставлено)»', () => {
    const inc = C.runRecipe(cfg({ params: { unmatchedMode: 'Включать' } }));
    const exc = C.runRecipe(cfg({ params: { unmatchedMode: 'Исключать' } }));
    assert.ok(inc.final.rows.some((x) => x['Группа номенклатуры'] === 'Не сопоставлено'));
    assert.ok(!exc.final.rows.some((x) => x['Группа номенклатуры'] === 'Не сопоставлено'));
});

test('подтверждение сопоставления снимает строку из очереди при следующем прогоне', () => {
    const before = C.runRecipe(cfg());
    assert.strictEqual(before.unmatched[0].spelling, 'Заглушка ПНД 63');
    const names = NAMES.concat(['Заглушка ПНД 63']);
    const after = C.runRecipe(cfg({ refs: { 'Номенклатура': C.indexRef(names, Object.assign({ 'Заглушка ПНД 63': 'Фитинги' }, GROUP)), 'Контрагент': C.indexRef(CLIENTS) } }));
    assert.strictEqual(after.quality.unmatchedSpellings, 0);
    assert.ok(after.final.rows.some((x) => x['Группа номенклатуры'] === 'Фитинги'));
});

test('отключённый шаг пропускается и не попадает в журнал', () => {
    const c = cfg(); c.steps[4].enabled = false;
    const r = C.runRecipe(c);
    assert.strictEqual(r.log.length, 6);
    assert.strictEqual(r.quality.dups, 0);
});

test('CSV свода: BOM для Excel, точка с запятой, десятичная запятая, кавычки', () => {
    const csv = C.toCsv([{ a: 'x;y', b: 12.5 }], ['a', 'b']);
    assert.strictEqual(csv.charCodeAt(0), 0xFEFF);
    assert.ok(csv.indexOf('"x;y";12,5') > 0);
});
