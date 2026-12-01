// crm#5847 (WIP-лимиты) + crm#5849 (нить чата задачи): чистые функции демо-трекера базы tracker.
// md5 — контракт нитей ИИ-чата (task:477:<id>, digest:<db>), эталон — node:crypto.
// wipOver — колонки живой доски, где заявок строго больше «Лимита, шт» шага (0/пусто = без лимита).
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const C = require('../download/tracker/js/tracker-core.js');

const T = '2026-11-26';
const step = (name, order, o) => Object.assign({ name, order, kind: 'Шаг', dept: 'Проектный офис', norm: 24, start: false }, o || {});
const req = (code, st) => ({ code, step: st });
const ref = (s) => crypto.createHash('md5').update(Buffer.from(s, 'utf8')).digest('hex');

test('md5: нижний hex 32, UTF-8, совпадает с эталоном на коротких, длинных и кириллице', () => {
    for (const s of ['', 'abc', 'digest:tracker', 'task:477:118', 'Заявка ЗС-2026-41 — кириллица ✓', 'x'.repeat(300), 'y'.repeat(55), 'z'.repeat(56)]) {
        assert.strictEqual(C.md5(s), ref(s), 'вектор: ' + s.slice(0, 40));
        assert.match(C.md5(s), /^[0-9a-f]{32}$/, 'нижний hex 32: ' + s.slice(0, 20));
    }
});

test('нить задачи: md5("task:477:<id>"), у каждой заявки своя нить, дайджест — отдельная', () => {
    assert.strictEqual(C.md5('task:477:118'), ref('task:477:118'));
    assert.notStrictEqual(C.md5('task:477:118'), C.md5('task:477:119'), 'разные заявки — разные нити');
    assert.notStrictEqual(C.md5('digest:tracker'), C.md5('task:477:118'), 'нить дайджеста не пересекается с задачей');
});

test('wipOver: колонка переполнена, когда заявок строго больше лимита', () => {
    const spec = C.buildSpec([step('Получена', 10, { start: true }), step('Проверена', 20, { wip: 2 }), step('Закрыта', 70, { kind: 'Конечное' })], [], [], T);
    const reqs = [req('З-1', 'Проверена'), req('З-2', 'Проверена'), req('З-3', 'Проверена'), req('З-4', 'Получена'), req('З-5', 'Закрыта'), req('З-6', 'Закрыта'), req('З-7', 'Закрыта')];
    assert.deepStrictEqual(C.wipOver(spec, reqs), [{ step: 'Проверена', count: 3, limit: 2 }], 'только переполненная колонка');
    assert.deepStrictEqual(C.wipOver(spec, [req('З-1', 'Проверена'), req('З-2', 'Проверена')]), [], 'ровно лимит — не переполнение');
    assert.deepStrictEqual(C.wipOver(C.buildSpec([step('Получена', 10, { start: true }), step('Закрыта', 70, { kind: 'Конечное' })], [], [], T), reqs), [], 'лимита нет (0/пусто) — колонку не красим');
});
