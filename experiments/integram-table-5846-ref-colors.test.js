// Unit-тесты для ideav/crm#5846 — цветные метки значений справочника в integram-table.
//
// Конвенция: если таблица-справочник, на которую ссылается REF-колонка, имеет колонку «Цвет»
// (hex #RGB/#RRGGBB/#RRGGBBAA), metadata этой REF-колонки несёт "colors": {id записи: "#hex"}.
// Компонент integram-table обязан:
//   1. провести colors из metadata req в объект колонки (buildColumnFromMetadataReq);
//   2. в ячейке REF-колонки с известным id значения рисовать бейдж (фон = цвет,
//      цвет текста по контрасту WCAG: тёмный на светлом, белый на тёмном);
//   3. экранировать значение (значения пользовательские — XSS недопустим);
//   4. молча не рисовать бейдж: нет colors, нет id, id не в colors, значение не hex;
//   5. при отсутствии colors рендер без бейджа — как раньше (ссылка на запись остаётся).
//
// Run with: node experiments/integram-table-5846-ref-colors.test.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

let passed = 0, total = 0;
function assert(cond, name) {
    total++;
    console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name);
    if (cond) { passed++; } else { process.exitCode = 1; }
}
function assertEqual(actual, expected, name) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    total++;
    console.log((ok ? 'PASS' : 'FAIL') + ' — ' + name);
    if (ok) { passed++; }
    else { console.log('  expected:', JSON.stringify(expected)); console.log('  actual:  ', JSON.stringify(actual)); process.exitCode = 1; }
}

// ── Загрузка бандла в песочницу ──────────────────────────────────────────────
const SRC_PATH = path.join(__dirname, '..', 'js', 'integram-table.js');
const source = fs.readFileSync(SRC_PATH, 'utf8');
const sandbox = {
    console, URLSearchParams,
    location: { pathname: '/solutions/table/300', search: '' },
    document: { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null,
                addEventListener: () => {}, readyState: 'complete' },
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
const { IntegramTable } = vm.runInContext(
    source + '\n;({ IntegramTable });', sandbox, { filename: 'integram-table.js' }
);

// ── Фейковый сервер: таблица «Задачи» (300) с REF на справочник «Класс обслуживания» (200) ──
const TYPE_ID = '300';
const COLORS = { '61': '#ff0000', '62': '#0f0', '64': '#12345678' };

function makeServer(withColors) {
    const req = { num: 1, id: '301', val: 'Класс', attrs: '', type: '3', ref_id: '90', orig: '200' };
    if (withColors) req.colors = COLORS;
    const server = {
        metadata: { id: TYPE_ID, type: '3', val: 'Задачи', granted: 'WRITE', reqs: [req] },
        rows: () => [
            { i: '1001', u: '1', o: '0', r: ['задача-1', '61:Expedite'] },
            { i: '1002', u: '1', o: '0', r: ['задача-2', '62:Standard'] },
            { i: '1003', u: '1', o: '0', r: ['задача-3', '99:Fixed'] },        // id нет в colors
            { i: '1004', u: '1', o: '0', r: ['задача-4', ''] },                // пустое значение
            { i: '1005', u: '1', o: '0', r: ['задача-5', '61:<img src=x onerror=alert(1)>Expedite'] },
        ],
    };
    return server;
}

function makeTable(server) {
    const noop = IntegramTable.prototype.init;
    IntegramTable.prototype.init = () => {};
    const t = new IntegramTable('tbl', Object.assign({
        dataSource: 'table', tableTypeId: TYPE_ID, instanceName: 'tbl', pageSize: 20,
        apiUrl: '/solutions/object/300/?JSON_OBJ',
    }, {}));
    IntegramTable.prototype.init = noop;
    t.getApiBase = () => '/solutions';
    t.getPageUrlParams = () => new URLSearchParams();
    t.render = () => {};
    t.checkAndLoadMore = () => {};
    t.saveColumnState = () => {};
    t.fetchJson = async () => server.rows();
    sandbox.fetch = async (url) => {
        const href = String(url);
        if (href.includes('/metadata/')) {
            const json = server.metadata;
            return { ok: true, json: async () => json, text: async () => JSON.stringify(json) };
        }
        throw new Error(`unexpected fetch: ${ href }`);
    };
    return t;
}

(async () => {
    const server = makeServer(true);
    const t = makeTable(server);
    await t.loadData(false);

    const refCol = t.columns.find(c => c.id === '301');

    // ── 1. colors проходит из metadata req в колонку ─────────────────────────
    assertEqual(refCol && refCol.colors, COLORS, '#5846-1: buildColumnFromMetadataReq несёт colors из metadata');

    const cellHtml = (value) => t.renderCell(refCol, value, 0, 1);
    const badgeOf = (html) => (html.match(/<span class="ref-color-badge" style="([^"]*)">((?:(?!<\/span>).)*)<\/span>/) || []);

    // ── 2. Бейдж: фон = цвет, текст по контрасту ─────────────────────────────
    const dark = cellHtml('61:Expedite');
    const m1 = badgeOf(dark);
    assert(m1.length > 0, '#5846-2: для значения с цветом рисуется бейдж .ref-color-badge');
    assertEqual(m1.length ? m1[1] : undefined, 'background:#ff0000;color:#ffffff',
        '#5846-2: #ff0000 — фон красный, текст белый (тёмный фон)');
    assert((m1[2] || '').indexOf('Expedite') !== -1 && (m1[2] || '').indexOf('61:') === -1,
        '#5846-2: внутри бейджа — значение без префикса id');

    const light = cellHtml('62:Standard');
    const m2 = badgeOf(light);
    assert(m2.length > 0, '#5846-2: трёхзначный hex рисует бейдж');
    assertEqual(m2[1], 'background:#0f0;color:#1f2933',
        '#5846-2: #0f0 — фон зелёный, текст тёмный (светлый фон)');

    const alpha = cellHtml('64:Fixed');
    const m4 = badgeOf(alpha);
    assertEqual(m4.length > 0 ? m4[1] : '', 'background:#12345678;color:#ffffff',
        '#5846-2: восьмизначный hex допустим (альфа отбрасывается в расчёте контраста)');

    // ── 3. Ссылка на запись сохраняется (бейдж внутри ссылки) ────────────────
    assert(dark.includes('class="ref-value-link"') && dark.includes('href="/solutions/table/200?F_I=61"'),
        '#5846-3: бейдж не ломает ссылку на запись справочника');

    // ── 4. Экранирование значения (XSS) ──────────────────────────────────────
    const xss = cellHtml('61:<img src=x onerror=alert(1)>Expedite');
    const xssBadge = badgeOf(xss);
    assert(xssBadge.length > 0, '#5846-4: бейдж нарисован и для значения с разметкой');
    assert((xssBadge[2] || '').indexOf('<img') === -1 && (xssBadge[2] || '').indexOf('&lt;img src=x onerror=alert(1)&gt;') !== -1,
        '#5846-4: внутри бейджа значение экранировано, живого тега нет');
    assert(xss.indexOf('&lt;img src=x onerror=alert(1)&gt;') !== -1,
        '#5846-4: значение внутри бейджа экранировано');

    // ── 5. Молчаливые отказы: id нет в colors, пустое значение ───────────────
    assert(badgeOf(cellHtml('99:Fixed')).length === 0,
        '#5846-5: id значения нет в colors — бейджа нет');
    assert(badgeOf(cellHtml('')).length === 0,
        '#5846-5: пустое значение — бейджа нет');

    // ── 6. Некорректный hex в colors не рисуется (клиентская страховка) ──────
    t.columns.find(c => c.id === '301').colors = { '61': 'javascript:alert(1)' };
    assert(badgeOf(cellHtml('61:Expedite')).length === 0,
        '#5846-6: значение colors не-hex — бейджа нет (валидация клиента)');
    refCol.colors = COLORS;

    // ── 7. Без colors рендер без бейджа, как раньше ──────────────────────────
    const t2 = makeTable(makeServer(false));
    await t2.loadData(false);
    const plain = t2.renderCell(t2.columns.find(c => c.id === '301'), '61:Expedite', 0, 1);
    assert(plain.indexOf('ref-color-badge') === -1,
        '#5846-7: колонка без colors — бейджа нет');
    assert(plain.includes('class="ref-value-link"') && plain.includes('Expedite'),
        '#5846-7: без colors рендер прежний (ссылка и значение на месте)');

    // ── 8. Цвет текста по контрасту: прямой вызов расчёта ────────────────────
    assertEqual(typeof t.refBadgeTextColor, 'function', '#5846-8: расчёт цвета текста доступен');
    if (typeof t.refBadgeTextColor === 'function') {
        assertEqual(t.refBadgeTextColor('#ff0000'), '#ffffff', '#5846-8: красный — белый текст');
        assertEqual(t.refBadgeTextColor('#0f0'), '#1f2933', '#5846-8: зелёный — тёмный текст');
        assertEqual(t.refBadgeTextColor('#ffffff'), '#1f2933', '#5846-8: белый — тёмный текст');
        assertEqual(t.refBadgeTextColor('#12345678'), '#ffffff', '#5846-8: альфа отбрасывается, тёмный — белый текст');
        assertEqual(t.refBadgeTextColor('not-a-color'), '', '#5846-8: мусор — пусто');
    }

    console.log(`\n${ passed }/${ total } tests passed`);
})().catch(e => { console.error(e); process.exit(1); });
