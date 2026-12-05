// crm#5892: форма загрузки (templates/upload.html) — галка «Всё или ничего» и поле «Строк в батче».
// Исполняются настоящие функции шаблона; jQuery, FormData и запросы — заглушки.
//  - с галкой весь файл уходит одним запросом с tx=1, без неё — порциями по chunkSize без tx;
//  - «Строк в батче» ограничено 1…10000, пустое поле размер не меняет;
//  - галка и размер сохраняются в настройку загрузки и восстанавливаются из неё;
//  - отказ запроса показывается; с галкой загрузка останавливается, без неё идёт дальше.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'templates', 'upload.html'), 'utf8');
function extractFunction(name) {
    const start = source.indexOf('function ' + name + '(');
    assert(start !== -1, name + ' must be defined in templates/upload.html');
    const bodyStart = source.indexOf('{', start);
    let depth = 0;
    for (let i = bodyStart; i < source.length; i++) {
        if (source[i] === '{') depth++;
        else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
    }
    throw new Error('Unable to extract ' + name);
}

function makeContext(ui) {
    const sent = [];
    const html = {};
    const shown = {};
    const $ = (sel) => ({
        val: (v) => (v === undefined ? (ui[sel] !== undefined ? ui[sel] : '') : (ui[sel] = v)),
        prop: (k, v) => (v === undefined ? !!ui[sel] : (ui[sel] = v)),
        attr: () => ui[sel + '@up-id'],
        html: (h) => { html[sel] = h; return { show: () => { shown[sel] = true; } }; },
        show: () => {},
    });
    class FormData { constructor() { this.f = {}; } append(k, v) { this.f[k] = v; } }
    class File { constructor(parts) { this.text = parts.join(''); } }
    const ctx = {
        $, FormData, File, sent, html, shown, ui, ajax: '', chunkSize: 2, autoParent: undefined, newType: undefined,
        chosenType: 300, origMap: { 300: 0, 301: 1 }, importReqNames: {}, importTotals: null,
        showNotification: (m) => { throw new Error('notification: ' + m); },
        getUpType: () => 400,
        intApi: (m, u, b, fd, index) => sent.push({ u, b, fields: fd.f, text: fd.f.bki_file.text, index }),
    };
    vm.runInNewContext(['serializeUploadCellValue', 'escapeSlashesNSemicolons', 'escape', 'doImport', 'importForm', 'importText',
        'importStatText', 'addImportTotals', 'showImportTotals', 'getChunkSize', 'setImportOptions', 'saveImportOptions',
        'importChunkDone'].map(extractFunction).join('\n'), ctx);
    return ctx;
}
const rows = [undefined, ['Иванов', 'T1'], ['Петров', 'T2'], ['Козлов', 'T3']];

// 1. «Всё или ничего»: весь файл одним запросом с tx=1
let c = makeContext({ '#import-tx': true });
c.toImport = rows;
c.doImport();
assert.strictEqual(c.sent.length, 1, 'один запрос');
assert.strictEqual(c.sent[0].fields.tx, 1, 'tx=1');
assert.strictEqual(c.sent[0].text, 'DATA\r\nИванов;T1;\r\nПетров;T2;\r\nКозлов;T3;\r\n', 'все строки файла');
assert.strictEqual(c.sent[0].index, rows.length, 'следующей порции нет');

// 2. Без галки — порциями по chunkSize, без tx
c = makeContext({});
c.toImport = rows;
c.doImport();
c.doImport(c.sent[0].index);
assert.strictEqual(c.sent.length, 2, 'три строки при chunkSize=2 — две порции');
assert.strictEqual(c.sent[0].fields.tx, undefined);
assert.strictEqual(c.sent[1].text, 'DATA\r\nКозлов;T3;\r\n');

// 3. «Строк в батче»: 1…10000, пустое — прежний размер
for (const [v, want] of [['250', 250], ['50000', 10000], ['0', 1], ['-5', 1], ['', 2], ['abc', 2]]) {
    c = makeContext({ '#batchSize': v });
    assert.strictEqual(c.getChunkSize(), want, 'batchSize=' + JSON.stringify(v));
}

// 4. Настройка загрузки: сохранение и восстановление галки и размера
c = makeContext({ '#import-tx': true, '#batchSize': '5000' });
let set = {};
c.saveImportOptions(set);
assert.deepStrictEqual(set, { tx: 1, batchSize: 5000 }, 'галка и размер — в настройку');
c = makeContext({ '#batchSize': '' });
set = {};
c.saveImportOptions(set);
assert.deepStrictEqual(set, { batchSize: 2 }, 'без галки tx не пишется');

c = makeContext({ '#batchSize': '1000' });
c.setImportOptions({ tx: 1, batchSize: 300 });
assert.strictEqual(c.ui['#import-tx'], true, 'галка из настройки');
assert.strictEqual(c.ui['#batchSize'], 300, 'размер из настройки');
assert.strictEqual(c.chunkSize, 300, 'порции — по размеру из настройки');
c.setImportOptions({});
assert.strictEqual(c.ui['#import-tx'], false, 'настройка без tx снимает галку');
assert.strictEqual(c.chunkSize, 1000, 'настройка без размера — 1000');
c = makeContext({ '#batchSize': '700', '#import-tx': true });
c.setImportOptions(undefined);
assert.strictEqual(c.ui['#batchSize'], '700', 'без выбранной настройки поле не трогается');
assert.strictEqual(c.ui['#import-tx'], true);

// 5. Отказ запроса: с галкой — показ и останов, без неё — показ и следующая порция
c = makeContext({ '#import-tx': true });
c.toImport = rows;
c.importChunkDone([{ error: 'Строка 3: Вал вне диапазона. Файл не загружен' }], '', rows.length);
assert.strictEqual(c.html['#errors'], 'Строка 3: Вал вне диапазона. Файл не загружен');
assert.ok(c.shown['#errors'], 'ошибка показана');
assert.ok(/не загружен/.test(c.html['#progress']), 'итог — файл не загружен: ' + c.html['#progress']);
assert.strictEqual(c.sent.length, 0, 'дальше ничего не шлётся');

c = makeContext({});
c.toImport = rows;
c.importChunkDone([{ error: 'отказ' }], '', 3);
assert.ok(c.shown['#errors'], 'без галки ошибка порции показана');
assert.strictEqual(c.sent.length, 1, 'и загрузка идёт дальше');
assert.strictEqual(c.sent[0].text, 'DATA\r\nКозлов;T3;\r\n');

// 6. Отклонённые проверкой строки — в итоге загрузки с номером строки файла
c = makeContext({});
c.toImport = rows;
c.importChunkFrom = 3;
c.importChunkDone({ import: { created: 0, rejected: 1, rejects: [{ line: 2, error: 'Станок в отпуске' }] } }, '', rows.length);
c.showImportTotals();
assert.ok(/отклонено проверкой: <b>1<\/b>/.test(c.html['#progress']), c.html['#progress']);
assert.ok(/строка 4: Станок в отпуске/.test(c.html['#progress']), 'строка 2 порции с третьей записи — строка 4 файла: ' + c.html['#progress']);

console.log('PASS — upload-import-tx-5892');
