// Общий модуль помощников рабочих мест atex — download/atex/js/atex-common.js (issue #5800, пакет 1).
//
// Проверяет:
//   1. поведение каждого помощника (числа, строки, даты, таблица по имени, el, xsrf, запросы);
//   2. подключение: каждый шаблон, который грузит рабочее место на общем модуле (тегом или через
//      сторож планшета `data-pad-app`), грузит atex-common.js РАНЬШЕ — иначе рабочее место падает
//      на старте `C is undefined`;
//   3. одна копия: в перешедших на модуль файлах нет своей копии помощника.
//
// Run with: node experiments/atex-common-5800.test.js

var fs = require('fs');
var path = require('path');
var vm = require('vm');

var passed = 0, total = 0;
function check(cond, name, extra) {
    total++;
    console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (cond || extra === undefined ? '' : '\n  ' + extra));
    if (cond) passed++; else process.exitCode = 1;
}
function eq(actual, expected, name) {
    var ok = JSON.stringify(actual) === JSON.stringify(expected);
    check(ok, name, 'получено ' + JSON.stringify(actual) + ', ждали ' + JSON.stringify(expected));
}

var ROOT = path.resolve(__dirname, '..');
var JS = path.join(ROOT, 'download', 'atex', 'js');
var C = require(path.join(JS, 'atex-common.js'));

// ── 1. Значения ───────────────────────────────────────────────────────────
eq([C.str(null), C.str(undefined), C.str(0), C.str('a')], ['', '', '0', 'a'], 'str: null/undefined → пусто, 0 → «0»');
eq([C.trimValue('  x '), C.trimValue(null)], ['x', ''], 'trimValue');
eq([C.toNumber('1 234,5'), C.toNumber(' 7 '), C.toNumber(''), C.toNumber('abc'), C.toNumber(null),
    C.toNumber(Infinity), C.toNumber(NaN), C.toNumber(12.5)], [1234.5, 7, 0, 0, 0, 0, 0, 12.5],
    'toNumber: пробелы и запятая, мусор → 0');
eq([C.pad2(0), C.pad2(7), C.pad2(10), C.pad2(123)], ['00', '07', '10', '123'], 'pad2');
eq(C.escapeHtml('<a href="x">\'&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;', 'escapeHtml');
eq(C.escapeHtml(null), '', 'escapeHtml(null) → пусто');

// ── Даты (московское время сервера, #5800) ──────────────────────────────
// 05.01.2026 09:07 МСК = 06:07 UTC.
var d = new Date(Date.UTC(2026, 0, 5, 6, 7, 0));
eq(C.formatDateTimeMinute(d), '05.01.2026 09:07', 'formatDateTimeMinute');
eq(C.localDateMs(2026, 1, 5, 9, 7), d.getTime(), 'localDateMs');
eq(C.localDateMs(2026, 2, 31), null, 'localDateMs: 31 февраля → null');
eq(C.localIsoDateFromMs(d.getTime()), '2026-01-05', 'localIsoDateFromMs');
eq(C.startOfLocalDayMs(d.getTime()), Date.UTC(2026, 0, 4, 21, 0, 0), 'startOfLocalDayMs: московская полночь');
eq(C.addLocalDaysMs(d.getTime(), -5), Date.UTC(2025, 11, 30, 21, 0, 0), 'addLocalDaysMs: через границу года');
eq(C.localDayKey(Date.UTC(2026, 0, 4, 22, 0, 0)), 20260105, 'localDayKey: 22:00 UTC — уже следующий московский день');
eq(C.localDow(Date.UTC(2026, 0, 4, 22, 0, 0)), 1, 'localDow: понедельник по Москве');

// ── Таблица по имени ─────────────────────────────────────────────────────
var meta = [
    { id: 1, val: 'Заказ' },
    { id: 2, val: 'Производственная резка', attrs: '{"alias":"Задание в производство"}' },
    { id: 3, val: 'Вид сырья', alias: 'Материал' },
    { id: 4, val: 'Склад', attrs: { alias: 'Остатки' } },
    { id: 5, val: 'Битый', attrs: '{не json' }
];
eq(C.tableByName(meta, ' заказ ').id, 1, 'tableByName: без учёта регистра и пробелов');
eq(C.tableByName(meta, 'Задание в производство').id, 2, 'tableByName: псевдоним из attrs-строки');
eq(C.tableByName(meta, 'материал').id, 3, 'tableByName: псевдоним alias');
eq(C.tableByName(meta, 'Остатки').id, 4, 'tableByName: attrs-объект');
eq(C.tableByName(meta, ['Нет такой', 'Вид сырья']).id, 3, 'tableByName: список синонимов');
eq(C.tableByName(meta, ''), null, 'tableByName: пустое имя → null');
eq(C.tableByName(null, 'Заказ'), null, 'tableByName: нет списка → null');
eq(C.tableByName(meta[0], 'Заказ').id, 1, 'tableByName: одиночная запись вместо списка');
eq(C.aliasOf(meta[4]), '', 'aliasOf: attrs не JSON → пусто');

// ── el на заглушке document ──────────────────────────────────────────────
function StubDoc() {
    function Node(tag) { this.tagName = tag; this.attrs = {}; this.children = []; this.dataset = {}; this.className = ''; this.textContent = ''; this.innerHTML = ''; }
    Node.prototype.setAttribute = function(k, v) { this.attrs[k] = String(v); };
    Node.prototype.appendChild = function(c) { this.children.push(c); return c; };
    return {
        createElement: function(tag) { return new Node(tag); },
        createTextNode: function(t) { return { text: t }; }
    };
}
global.document = StubDoc();
var node = C.el('button', { class: 'b', text: 'Ок', title: 'подсказка', disabled: undefined, hidden: null,
    dataset: { id: '7' } }, ['слово', null, C.el('i')]);
eq([node.className, node.textContent, node.attrs, node.dataset.id], ['b', 'Ок', { title: 'подсказка' }, '7'],
    'el: class/text/dataset; null/undefined-атрибут не ставится (#3553)');
eq([node.children.length, node.children[0].text, node.children[1].tagName], [2, 'слово', 'i'], 'el: строка → текстовый узел, null пропущен');
eq(C.el('div', { html: '<b>x</b>' }).innerHTML, '<b>x</b>', 'el: html');
delete global.document;

// ── xsrf и запросы ───────────────────────────────────────────────────────
global.window = { xsrf: 'w-token' };
eq(C.getXsrf(), 'w-token', 'getXsrf: из window.xsrf');
global.window = {};
global.xsrf = 'g-token';
eq(C.getXsrf(), 'g-token', 'getXsrf: из глобального xsrf шаблона');
delete global.xsrf;
eq(C.getXsrf(), '', 'getXsrf: нет нигде → пусто');
delete global.window;

function fakeFetch(status, text) {
    var calls = [];
    global.fetch = function(url, opts) {
        calls.push({ url: url, opts: opts });
        return Promise.resolve({ ok: status >= 200 && status < 300, status: status, text: function() { return Promise.resolve(text); } });
    };
    return calls;
}
function outcome(p) { return p.then(function(v) { return { ok: v }; }, function(e) { return { err: e.message }; }); }

var pending = [];
var calls1 = fakeFetch(200, '{"a":1}');
pending.push(outcome(C.fetchJson('/x')).then(function(r) {
    eq(r, { ok: { a: 1 } }, 'fetchJson: JSON разобран');
    eq(calls1[0].opts, { credentials: 'same-origin' }, 'fetchJson: по умолчанию same-origin');
}).then(function() {
    fakeFetch(200, '<html>');
    return outcome(C.fetchJson('/x')).then(function(r) { eq(r, { err: 'Сервер вернул ответ не в формате JSON' }, 'fetchJson: не JSON → ошибка'); });
}).then(function() {
    fakeFetch(500, '{}');
    return outcome(C.fetchJson('/x')).then(function(r) { eq(r, { err: 'HTTP 500' }, 'fetchJson: HTTP 500 → ошибка'); });
}).then(function() {
    fakeFetch(200, '{"error":"нет прав"}');
    return outcome(C.fetchJson('/x')).then(function(r) { eq(r, { err: 'нет прав' }, 'fetchJson: {error} → ошибка с текстом'); });
}).then(function() {
    fakeFetch(200, '');
    return outcome(C.fetchJson('/x')).then(function(r) { eq(r, { ok: null }, 'fetchJson: пустой ответ → null'); });
}).then(function() {
    var calls = fakeFetch(200, '{"id":5}');
    return outcome(C.postForm('/db/_m_new/1?JSON', 'a=1')).then(function(r) {
        eq(r, { ok: { id: 5 } }, 'postForm: ответ разобран');
        eq([calls[0].opts.method, calls[0].opts.headers['Content-Type'], calls[0].opts.body, calls[0].opts.credentials],
            ['POST', 'application/x-www-form-urlencoded', 'a=1', 'same-origin'], 'postForm: POST формой same-origin');
    });
}).then(function() { delete global.fetch; }));

// ── 2. Подключение в шаблонах ────────────────────────────────────────────
// Рабочие места на общем модуле. Признак — фабрика/IIFE берёт `AtexCommon`.
var users = fs.readdirSync(JS).filter(function(f) {
    return /\.js$/.test(f) && f !== 'atex-common.js' && /\bAtexCommon\b/.test(fs.readFileSync(path.join(JS, f), 'utf8'));
});
check(users.length >= 13, 'на общем модуле не меньше 13 рабочих мест', users.join(', '));

var TPL = path.join(ROOT, 'templates');
function walk(dir, out) {
    fs.readdirSync(dir, { withFileTypes: true }).forEach(function(e) {
        var p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p, out); else if (/\.html$/.test(e.name)) out.push(p);
    });
    return out;
}
var templates = walk(TPL, []);
users.forEach(function(file) {
    var re = new RegExp('/download/\\{_global_\\.z\\}/js/' + file.replace(/\./g, '\\.') + '\\?');
    var using = templates.filter(function(t) { return re.test(fs.readFileSync(t, 'utf8')); });
    check(using.length > 0, file + ': подключён хотя бы в одном шаблоне');
    using.forEach(function(t) {
        var html = fs.readFileSync(t, 'utf8');
        var common = html.search(/<script src="\/download\/\{_global_\.z\}\/js\/atex-common\.js\?[^"]+" defer><\/script>/);
        var own = html.search(re);
        check(common >= 0 && common < own, path.relative(ROOT, t).replace(/\\/g, '/') + ': atex-common.js (с версией, defer) раньше ' + file);
    });
});

// Рабочее место действительно стартует на модуле из window: исполняем оба файла в одной
// песочнице в порядке шаблона — модуль не должен упасть на чтении помощников.
users.forEach(function(file) {
    var doc = { readyState: 'loading', addEventListener: function() {}, getElementById: function() { return null; } };
    var sb = { document: doc, console: console, URL: URL, URLSearchParams: URLSearchParams, setTimeout: setTimeout, clearTimeout: clearTimeout };
    sb.window = sb;
    sb.globalThis = sb;
    var err = null;
    try {
        vm.runInNewContext(fs.readFileSync(path.join(JS, 'atex-common.js'), 'utf8'), sb);
        vm.runInNewContext(fs.readFileSync(path.join(JS, 'atex-schema.js'), 'utf8'), sb);   // словарь схемы (пакет 2) — следующим тегом
        if (file === 'packer.js') vm.runInNewContext(fs.readFileSync(path.join(JS, 'packaging-size.js'), 'utf8'), sb);
        vm.runInNewContext(fs.readFileSync(path.join(JS, file), 'utf8'), sb, { filename: file });
    } catch (e) { err = e; }
    check(!err, file + ': грузится в браузерном порядке (сначала atex-common.js)', err && err.message);
});

// ── 3. Одна копия ────────────────────────────────────────────────────────
// TEXT-ASSERT-OK: «копии нет» — свойство исходника, поведением его не выразить.
var SHARED = ['el', 'toNumber', 'pad2', 'escapeHtml', 'trimValue', 'getXsrf', 'fetchJson', 'postForm',
    'tableByName', 'matchesName', 'aliasOf', 'formatDateTimeMinute', 'localDateMs', 'localIsoDateFromMs', 'startOfLocalDayMs',
    'unixToMs', 'mskParts', 'mskWallToMs', 'serverNowMs', 'noteServerDate', 'noteResponseDate'];
// Своя версия под тем же именем, с другим поведением, — только здесь (см. шапку atex-common.js).
var OWN_VARIANT = { 'dashboards.js': ['toNumber'], 'export.js': ['matchesName', 'aliasOf'] };
users.forEach(function(file) {
    var src = fs.readFileSync(path.join(JS, file), 'utf8');
    var own = SHARED.filter(function(n) {
        return (OWN_VARIANT[file] || []).indexOf(n) < 0 && new RegExp('^    function ' + n + '\\s*\\(', 'm').test(src);
    });
    check(own.length === 0, file + ': помощник взят из atex-common.js и не определён заново', own.join(', '));
});

Promise.all(pending).then(function() {
    console.log('\n' + passed + '/' + total + ' passed');
});
