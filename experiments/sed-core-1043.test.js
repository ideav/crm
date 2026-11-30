// SED (демо-копия, ideav/crm#5833): чистые функции — автономер, согласования, просрочки, поиск по смыслу.
// rules: none (defect #5833)
const test = require('node:test');
const assert = require('node:assert');
const C = require('../download/sed/js/sed-core.js');

const TODAY = '2026-11-30';

/* документы-миниатюра боевых данных базы sed */
const DOCS = [
    { id: 1, name: 'Договор поставки станков с ЧПУ', number: 'Д-2026/038', kind: 'Договор',
      partner: 'АО «Пример»', date: '2026-11-12', status: 'На согласовании',
      summary: 'Поставка двух обрабатывающих центров с АО Пример для цеха №2. Аванс 30 процентов, остаток после пусконаладки.' },
    { id: 2, name: 'Приказ о графике работы в декабре', number: 'Пр-2026/045', kind: 'Приказ',
      partner: '', date: '2026-11-24', status: 'На согласовании',
      summary: 'Сокращённый день 31 декабря, график дежурств в праздничные дни.' },
    { id: 3, name: 'Акт сверки за III квартал', number: 'Вх-2026/052', kind: 'Входящий',
      partner: 'ООО «КанцОпт»', date: '2026-10-15', status: 'В деле',
      summary: 'Акт сверки расчётов с поставщиком канцелярии, расхождений нет.' },
    { id: 4, name: 'Служебная записка о ремонте кровли цеха', number: 'СЗ-2026/007', kind: 'Служебная записка',
      partner: '', date: '2026-11-27', status: 'Черновик',
      summary: 'Течь кровли склада после снегопада 26 ноября, оценка работ 150 000 рублей.' }
];

test('поиск по смыслу находит договор по описанию, а не по имени файла', () => {
    // в имени «скан_0041.pdf» нет ни «Пример», ни «оборудование» — ключевой сценарий боли
    const res = C.semanticSearch(DOCS.concat([
        { id: 0, name: 'scan_0041.pdf', number: 'Вх-2026/999', kind: '', partner: '', summary: '' }
    ]), 'где договор с АО Пример на оборудование', { minScore: 2 });
    assert.strictEqual(res[0].id, 1);
    assert.ok(res[0].score >= 6, 'вес: контрагент+название+содержание');
    // файл-скан не находит ни по одному слову
    assert.strictEqual(res.filter(r => r.id === 0).length, 0);
});

test('синонимы: «контракт на станки» и «соглашение про технику» ведут к тому же документу', () => {
    const a = C.semanticSearch(DOCS, 'контракт на станки', { minScore: 2 });
    const b = C.semanticSearch(DOCS, 'соглашение про технику для цеха', { minScore: 2 });
    assert.strictEqual(a[0].id, 1);
    assert.strictEqual(b[0].id, 1);
});

test('нерелевантный запрос не даёт мусорных совпадений', () => {
    const res = C.semanticSearch(DOCS, 'отпуск бухгалтерии', { minScore: 2 });
    assert.strictEqual(res.length, 0);
});

test('автономер: максимум по виду и году, отдельный счётчик по подразделению', () => {
    const docs = [{ number: 'Д-2026/036' }, { number: 'Д-2026/038' }, { number: 'Д-2025/112' }, { number: 'Пр-2026/045' }];
    assert.strictEqual(C.nextDocNumber(docs, 'Д', 2026, ''), 'Д-2026/039');
    assert.strictEqual(C.nextDocNumber(docs, 'Пр', 2026, ''), 'Пр-2026/046');
    assert.strictEqual(C.nextDocNumber(docs, 'Д', 2026, 'SNAB'), 'Д-SNAB-2026/001');
    assert.strictEqual(C.nextDocNumber([], 'Вх', 2026, ''), 'Вх-2026/001');
    assert.deepStrictEqual(C.parseDocNumber('Д-SNAB-2026/012'), { abbrev: 'Д', dept: 'SNAB', year: 2026, seq: 12 });
    assert.strictEqual(C.parseDocNumber('мусор'), null);
});

test('итог согласования: отклонение сильнее, неполный маршрут — на согласовании', () => {
    assert.strictEqual(C.approvalStatus([]), 'Черновик');
    assert.strictEqual(C.approvalStatus([{ status: 'Согласовано' }, { status: 'Согласовано' }]), 'Согласован');
    assert.strictEqual(C.approvalStatus([{ status: 'Согласовано' }, { status: 'Ожидает' }]), 'На согласовании');
    assert.strictEqual(C.approvalStatus([{ status: 'Согласовано' }, { status: 'Отклонено' }]), 'Отклонён');
});

test('просрочки на 30.11.2026: сортировка по тяжести, дни считаются от срока', () => {
    const rows = [
        { who: 'Орлова', status: 'Ожидает', deadline: '2026-11-20' },
        { who: 'Гусева', status: 'Ожидает', deadline: '2026-11-25' },
        { who: 'Волков', status: 'Ожидает', deadline: '2026-12-02' },
        { who: 'Соколова', status: 'Ожидает', deadline: '2026-11-28' }
    ];
    const od = C.overdueSteps(rows, TODAY);
    assert.deepStrictEqual(od.map(r => r.who), ['Орлова', 'Гусева', 'Соколова']);
    assert.strictEqual(od[0].daysLate, 10);
    assert.strictEqual(od[1].daysLate, 5);
    assert.strictEqual(od[2].daysLate, 2);
    assert.ok(!od.some(r => r.who === 'Волков'), 'несрочная ступень не в просрочках');
    assert.strictEqual(C.summaryLine(rows, TODAY), '0 из 4 ступени согласовано, 3 просрочены');
});

test('спорные правила: обязательные поля зависят от роли и переключателя', () => {
    const clerkOnly = { clerkOnly: true };
    const all = { clerkOnly: false };
    const base = C.requiredFields('Рядовой пользователь', clerkOnly);
    assert.ok(base.includes('Вид') && base.includes('Краткое содержание'));
    assert.ok(!base.includes('Папка'), 'у рядового без полного набора');
    assert.ok(C.requiredFields('Делопроизводитель', clerkOnly).includes('Папка'));
    assert.ok(C.requiredFields('Рядовой пользователь', all).includes('Контрагент'));
    const miss = C.missingRequired({ 'Вид': 'Договор', 'Название': '', 'Дата документа': '2026-11-30', 'Краткое содержание': 'x' }, 'Рядовой пользователь', clerkOnly);
    assert.deepStrictEqual(miss, ['Название']);
});

test('автономер по подразделениям и уведомления — чтение переключателей', () => {
    assert.ok(C.autoNumberEnabled({ autoByDept: true }));
    assert.ok(!C.autoNumberEnabled({}));
    assert.ok(C.messengerEnabled({}));
    assert.ok(!C.messengerEnabled({ messenger: false }));
    assert.ok(C.crossDeptNote({ crossDept: true }).includes('пересборке масок'));
});

test('русские даты и плюрализация', () => {
    assert.strictEqual(C.toDmy('2026-11-30'), '30.11.2026');
    assert.strictEqual(C.fromDmy('30.11.2026'), '2026-11-30');
    assert.strictEqual(C.fromDmy(''), '');
    assert.strictEqual(C.plural(1, 'день', 'дня', 'дней'), 'день');
    assert.strictEqual(C.plural(2, 'день', 'дня', 'дней'), 'дня');
    assert.strictEqual(C.plural(10, 'день', 'дня', 'дней'), 'дней');
    assert.strictEqual(C.plural(22, 'день', 'дня', 'дней'), 'дня');
});

test('нормализация и стем: формы слова сходятся', () => {
    assert.strictEqual(C.stemRu('оборудования'), C.stemRu('оборудование'));
    assert.strictEqual(C.stemRu('договоры'), C.stemRu('договор'));
    assert.notStrictEqual(C.stemRu('договор'), C.stemRu('приказ'));
    assert.ok(C.expandTokens('Договоры с контрагентом').some(t => t.startsWith('договор')));
});
