// Органайзер знакомств (ideav/gram-mobile#23): разбор надиктованного, сроки, порядок списков долгов.
// rules: none (defect #23)
const test = require('node:test');
const assert = require('node:assert');
const C = require('../download/contacts/js/contacts-core.js');

const opts = { today: '2026-11-29', spheres: ['ИТ', 'Финансы', 'Маркетинг', 'Продажи'] };

test('сроки: относительные слова, дни недели, даты числом и словом', () => {
    const due = s => (C.findDue(s, '2026-11-29') || {}).due; // 29.11.2026 — воскресенье
    assert.strictEqual(due('сделать завтра'), '2026-11-30');
    assert.strictEqual(due('послезавтра'), '2026-12-01');
    assert.strictEqual(due('через неделю'), '2026-12-06');
    assert.strictEqual(due('через три дня'), '2026-12-02');
    assert.strictEqual(due('до пятницы'), '2026-12-04');
    assert.strictEqual(due('в понедельник'), '2026-11-30');
    assert.strictEqual(due('к 5 декабря'), '2026-12-05');
    assert.strictEqual(due('до 3 марта'), '2027-03-03', 'март, а не май');
    assert.strictEqual(due('до 12.12'), '2026-12-12');
    assert.strictEqual(due('до 1.11'), '2027-11-01', 'прошедшая дата без года — следующий год');
    assert.strictEqual(C.findDue('просто текст', '2026-11-29'), null);
});

test('карточка и два обещания разных направлений из одной фразы', () => {
    const r = C.parseDictation('Познакомился с Иваном Петровым из компании Ромашка на конференции ЦИПР, телефон +7 916 123-45-67. ' +
        'Я обещал прислать презентацию до пятницы, а он обещал познакомить с финдиректором через неделю', opts);
    assert.strictEqual(r.name, 'Иван Петров');
    assert.strictEqual(r.contact, '+7 916 123-45-67');
    assert.strictEqual(r.org, 'Ромашка');
    assert.strictEqual(r.event, 'Конференция ЦИПР');
    assert.deepStrictEqual(r.promises, [
        { text: 'Прислать презентацию', dir: 'me', due: '2026-12-04' },
        { text: 'Познакомить с финдиректором', dir: 'them', due: '2026-12-06' }]);
});

test('имя в начале, сфера из справочника, e-mail голосом, дата числом не рвётся точкой', () => {
    const r = C.parseDictation('Анна Смирнова, маркетинг, из Сбера. anna собака mail точка ru. Мне надо позвонить завтра. Она пришлет кейсы 12.12', opts);
    assert.strictEqual(r.name, 'Анна Смирнова');
    assert.strictEqual(r.contact, 'anna@mail.ru');
    assert.strictEqual(r.sphere, 'Маркетинг');
    assert.deepStrictEqual(r.promises, [
        { text: 'Позвонить', dir: 'me', due: '2026-11-30' },
        { text: 'Пришлет кейсы', dir: 'them', due: '2026-12-12' }]);
});

test('речь без знаков препинания: карточка отдельно, обещания отдельно', () => {
    const r = C.parseDictation('зовут Ольга Мельникова из компании Вектор она пришлет отчет завтра а я обещал позвонить в пятницу', opts);
    assert.strictEqual(r.name, 'Ольга Мельникова');
    assert.strictEqual(r.org, 'Вектор');
    assert.deepStrictEqual(r.promises, [
        { text: 'Пришлет отчет', dir: 'them', due: '2026-11-30' },
        { text: 'Позвонить', dir: 'me', due: '2026-12-04' }]);
});

test('творительный падеж после «с» приводится к именительному', () => {
    assert.strictEqual(C.nominative('иваном'), 'иван');
    assert.strictEqual(C.nominative('сергеем'), 'сергей');
    assert.strictEqual(C.nominative('марией'), 'мария');
    assert.strictEqual(C.nominative('петровой'), 'петрова');
    assert.strictEqual(C.nominative('анной'), 'анна');
    assert.strictEqual(C.nominative('юрием'), 'юрий');
});

test('мероприятие — в именительном падеже, как в справочнике', () => {
    const ev = s => C.parseDictation('Познакомился с Олегом ' + s, opts).event;
    assert.strictEqual(ev('на форуме Транспорт 2026'), 'Форум Транспорт 2026');
    assert.strictEqual(ev('на выставке Иннопром'), 'Выставка Иннопром');
    assert.strictEqual(ev('на встрече выпускников'), 'Встреча выпускников');
    assert.strictEqual(ev('на мероприятии Сбера'), 'Мероприятие Сбера');
    assert.strictEqual(ev('на митапе'), 'Митап');
});

test('без обещаний и без текста — пустые списки, без исключений', () => {
    assert.deepStrictEqual(C.parseDictation('', opts).promises, []);
    const r = C.parseDictation('зовут Олег, @oleg_dev', opts);
    assert.strictEqual(r.name, 'Олег');
    assert.strictEqual(r.contact, '@oleg_dev');
    assert.deepStrictEqual(r.promises, []);
});

test('напоминание за день до срока, но не в прошлом', () => {
    assert.strictEqual(C.remindDate('2026-12-05', '2026-11-29'), '2026-12-04');
    assert.strictEqual(C.remindDate('2026-11-29', '2026-11-29'), '2026-11-29');
    assert.strictEqual(C.remindDate('', '2026-11-29'), '');
});

test('список долгов: просроченное сверху, затем по сроку, без срока в конце', () => {
    const l = [{ id: 1, due: '' }, { id: 2, due: '2026-12-10' }, { id: 3, due: '2026-11-01' }, { id: 4, due: '2026-12-01' }];
    assert.deepStrictEqual(C.sortPromises(l, '2026-11-29').map(x => x.id), [3, 4, 2, 1]);
});

test('даты туда и обратно, ключи записей уникальны', () => {
    assert.strictEqual(C.toIso('01.12.2026'), '2026-12-01');
    assert.strictEqual(C.toDmy('2026-12-01'), '01.12.2026');
    const k = new Set(Array.from({ length: 200 }, C.newKey));
    assert.strictEqual(k.size, 200);
});
