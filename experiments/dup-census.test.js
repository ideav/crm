// Сторож дублирования функций (issue #5827): копипаст утилит копится незаметно.
//
// ЗАЧЕМ. Каждый PR решает один issue, и автор имеет контекст своего файла, а не папки:
// нужный хелпер проще написать локально, чем найти общий. Так в atex накопилось `el` в 13
// файлах, `toNumber` в 9, `tableByName` в 4 (разбор #5800). Поведенческие тесты копию не
// видят: пока она ведёт себя корректно, она зелёная. Цена проявляется позже — правка
// правила превращается в правку в N местах, N нигде не видно, и пропуск места становится
// тихим дефектом рабочего места (два несовместимых прочтения BOOLEAN и три нормализатора
// FIFO-даты из сверки #5800 — ровно этот класс).
//
// КАК. Считаем, в скольких файлах определено каждое имя, по областям `js/` и
// `download/<база>/js/`, и сверяем с реестром `scripts/dup-census-baseline.txt`
// (храповик, как rule-trace-baseline.txt: числа только уменьшаются):
//   • больше реестра или новое имя с ≥2 файлами — КРАСНЫЙ: сведите копии в общий
//     модуль либо поднимите реестр строкой с причиной (заявленное исключение);
//   • меньше реестра (в том числе одна копия, ноль или нет области) — тоже КРАСНЫЙ:
//     опустите число или удалите строку тем же PR, иначе запас позволит вернуть копию;
//   • ноль просмотренных файлов — КРАСНЫЙ (переехала папка, а не «дублей нет»).
//
// СБОРКИ И ВЕНДОР исключены: `integram-table.js` (генерируется build.sh), `*.min.js`,
// `production-planning.js` (бандл build-production-planning.sh). Появится новая сборка —
// добавьте её сюда, иначе бандл посчитается дублем своих исходников и реестр поедет.
//
// Считаются декларации `function NAME(` и `const|let|var NAME = function|стрелка`.
// Вхождения в строках и комментариях тоже считаются: для ценсуса это приемлемо —
// базовая линия фиксирует текущий уровень, а вырасти против него может только новый код.
//
// Реестр: `область<TAB>имя<TAB>число файлов<TAB>почему`. Пересборка по текущему состоянию:
//   node experiments/dup-census.test.js --rebuild
//
// Run with: node experiments/dup-census.test.js

var fs = require('fs');
var os = require('os');
var path = require('path');

var passed = 0, total = 0;
function assert(cond, name, extra) {
    total++;
    console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '\n  ' + extra : ''));
    if (cond) passed++; else process.exitCode = 1;
}

var ROOT = path.resolve(__dirname, '..');
var BASELINE = path.join(ROOT, 'scripts', 'dup-census-baseline.txt');

var DECL_RES = [
    /\bfunction\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g,
    /\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][A-Za-z0-9_$]*\s*=>)/g
];

var EXCLUDE_FILE = [
    /(^|[\/\\])integram-table\.js$/,       // генерируется build.sh из js/integram-table/*.js
    /(^|[\/\\])production-planning\.js$/,  // собранный бандл atex (build-production-planning.sh)
    /\.min\.js$/
];

var filesScanned = 0;

// Определения в одном файле: { имя: 1 } — нас интересует РАСПРОСТРАНЕНИЕ по файлам,
// поэтому файл вносит в имя ровно один вклад, сколько бы раз в нём ни определялось.
// Прототип без свойств: имя `constructor` в чьём-то исходнике не должно читать
// наследованное свойство и ломать подсчёт.
function fileDefs(text) {
    var out = Object.create(null);
    DECL_RES.forEach(function (re) {
        var m;
        while ((m = re.exec(text)) !== null) out[m[1]] = 1;
    });
    return out;
}

// Область dir → { имя: { count: файлов с определением, files: [относительные пути] } }
function scanScope(dir) {
    var out = Object.create(null);
    if (!fs.existsSync(dir)) return out;
    (function walk(d) {
        fs.readdirSync(d, { withFileTypes: true }).forEach(function (e) {
            var p = path.join(d, e.name);
            if (e.isDirectory()) return walk(p);
            if (!/\.js$/.test(e.name)) return;
            var rel = path.relative(dir, p).split(path.sep).join('/');
            if (EXCLUDE_FILE.some(function (x) { return x.test(rel); })) return;
            filesScanned++;
            var defs = fileDefs(fs.readFileSync(p, 'utf8'));
            Object.keys(defs).forEach(function (name) {
                if (!out[name]) out[name] = { count: 0, files: [] };
                out[name].count++;
                out[name].files.push(rel);
            });
        });
    })(dir);
    return out;
}

// Реестр: scope<TAB>имя<TAB>число<TAB>[почему]; строки с # — комментарии.
function loadBaseline(file) {
    var out = {};
    if (!fs.existsSync(file)) return out;
    fs.readFileSync(file, 'utf8').split('\n').forEach(function (line, i) {
        line = line.replace(/\r$/, '');
        if (!line || line.charAt(0) === '#') return;
        var parts = line.split('\t');
        if (parts.length < 3 || !parseInt(parts[2], 10)) {
            throw new Error('реестр ' + path.basename(file) + ', строка ' + (i + 1) +
                ': ожидается область<TAB>имя<TAB>число<TAB>[почему], прочитано: ' + line.slice(0, 80));
        }
        out[parts[0] + '\u0000' + parts[1]] = { scope: parts[0], name: parts[1], count: parseInt(parts[2], 10), why: parts[3] || '' };
    });
    return out;
}

// Сравнение с реестром. problems — всё красное: рост, новый дубль, неопущенный реестр;
// lowered — строки реестра, которые надо опустить (подсказка к тем же problems).
function compare(scopes, baseline) {
    var problems = [], lowered = [];
    Object.keys(scopes).sort().forEach(function (scope) {
        Object.keys(scopes[scope]).sort().forEach(function (name) {
            var entry = scopes[scope][name];
            if (entry.count < 2) return;                    // одиночное определение — норма
            var base = baseline[scope + '\u0000' + name];
            if (!base) {
                problems.push(scope + ': ' + name + ' — определён в ' + entry.count + ' файлах, в реестре записи нет (' +
                    entry.files.slice(0, 4).join(', ') + (entry.files.length > 4 ? ', …' : '') + ')');
            } else if (entry.count > base.count) {
                problems.push(scope + ': ' + name + ' — ' + entry.count + ' файлов с определением, реестр: ' + base.count +
                    (base.why ? ' (' + base.why + ')' : ''));
            }
        });
    });
    // Обход по РЕЕСТРУ: снижение, в том числе до одной копии, до нуля или вместе с областью, —
    // тоже красный. Оставленное старое число — запас, под который копия вернётся молча.
    Object.keys(baseline).sort().forEach(function (key) {
        var base = baseline[key];
        var sep = key.indexOf('\u0000');
        var scope = key.slice(0, sep), name = key.slice(sep + 1);
        var entry = scopes[scope] && scopes[scope][name];
        var count = entry ? entry.count : 0;
        if (count < base.count) {
            problems.push(scope + ': ' + name + ' — ' + count + ' файлов с определением, реестр: ' + base.count +
                ' — опустите реестр в этом PR' + (count < 2 ? ' (дубля больше нет — удалите строку)' : ''));
            lowered.push(scope + '\t' + name + '\t' + base.count + ' → ' + count);
        }
    });
    return { problems: problems, lowered: lowered };
}

function repoScopes(root) {
    var out = { 'js': path.join(root, 'js') };
    var dl = path.join(root, 'download');
    if (fs.existsSync(dl)) {
        fs.readdirSync(dl, { withFileTypes: true }).forEach(function (e) {
            if (e.isDirectory()) out['download/' + e.name] = path.join(dl, e.name, 'js');
        });
    }
    return out;
}

// ── Самопроверка на tmp-каталоге ──────────────────────────────────────────────────────────
(function selfTest() {
    var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-census-'));
    function put(rel, text) {
        var p = path.join(tmp, rel);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, text);
    }
    try {
        put('dl/a.js', 'function el(s){return s;}\nfunction inner(s){return s;}\n');
        put('dl/sub/b.js', 'var el = function (s) { return s; };\nconst pad2 = (n) => String(n);\n');
        put('dl/sub/c.js', 'const pad2 = function (n) { return String(n); };\n');
        put('dl/vendor.min.js', 'function el(s){return s}\nfunction onlyInMin(){return 1}\n');

        var counts = scanScope(path.join(tmp, 'dl'));
        assert(counts.el && counts.el.files.length === 2,
            'два файла с определением el считаются, вложенная папка обходится',
            JSON.stringify(counts.el ? counts.el.files : null));
        assert(counts.inner && counts.inner.files.length === 1,
            'два определения в одном файле дают один вклад — ценсус про распространение по файлам');
        assert(counts.pad2 && counts.pad2.files.length === 2,
            'const-function и стрелка считаются определениями pad2');
        assert(!counts.onlyInMin,
            '*.min.js исключён из ценсуса (иначе вендор поедет в реестр)');

        var r1 = compare({ dl: counts }, { 'dl\u0000el': { count: 1 }, 'dl\u0000pad2': { count: 2 } });
        assert(r1.problems.length === 1 && r1.problems[0].indexOf('el') !== -1 && r1.problems[0].indexOf('реестр: 1') !== -1,
            'рост против реестра — красный', r1.problems.join('; '));
        var r2 = compare({ dl: counts }, { 'dl\u0000pad2': { count: 2 } });
        assert(r2.problems.length === 1 && /в реестре записи нет/.test(r2.problems[0]),
            'новый дубль без записи в реестре — красный', r2.problems.join('; '));
        var r3 = compare({ dl: counts }, { 'dl\u0000el': { count: 2 }, 'dl\u0000pad2': { count: 2 } });
        assert(r3.problems.length === 0 && r3.lowered.length === 0, 'реестр совпадает — зелёный без подсказок');
        var r4 = compare({ dl: counts }, { 'dl\u0000el': { count: 3 }, 'dl\u0000pad2': { count: 2 } });
        assert(r4.problems.length === 1 && /el — 2 файлов с определением, реестр: 3/.test(r4.problems[0]),
            'снижение без правки реестра — красный: иначе запас «3» позволит вернуть копию', r4.problems.join('; '));
        var r5 = compare({ dl: counts }, { 'dl\u0000el': { count: 2 }, 'dl\u0000pad2': { count: 2 }, 'dl\u0000inner': { count: 2 },
            'dl\u0000gone': { count: 3 }, 'nodir\u0000x': { count: 2 } });
        assert(r5.problems.length === 3 &&
            r5.problems.some(function (p) { return /dl: inner — 1 файлов/.test(p); }) &&
            r5.problems.some(function (p) { return /dl: gone — 0 файлов/.test(p); }) &&
            r5.problems.some(function (p) { return /nodir: x — 0 файлов/.test(p); }),
            'копия сведена до одной/имя исчезло/области нет, а строка в реестре осталась — красный', r5.problems.join('; '));
    } finally {
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
    }
})();

// ── Ценсус репозитория против реестра ─────────────────────────────────────────────────────
var REBUILD = process.argv.indexOf('--rebuild') !== -1;

var scopes = {};
var scopeDirs = repoScopes(ROOT);
Object.keys(scopeDirs).sort().forEach(function (scope) {
    var counts = scanScope(scopeDirs[scope]);
    if (Object.keys(counts).length) scopes[scope] = counts;
});

if (REBUILD) {
    var lines = [
        '# Реестр дублирования функций (issue #5827), читает experiments/dup-census.test.js.',
        '# Числа только уменьшаются: сведите копии в общий модуль и опустите число тем же PR.',
        '# Легальная копия — строкой с причиной в 4-й колонке.',
        '# Область<TAB>имя<TAB>число файлов с определением<TAB>почему',
        ''
    ];
    Object.keys(scopes).sort().forEach(function (scope) {
        var names = Object.keys(scopes[scope]).filter(function (n) { return scopes[scope][n].count >= 2; }).sort();
        if (!names.length) return;
        names.forEach(function (n) { lines.push(scope + '\t' + n + '\t' + scopes[scope][n].count); });
        lines.push('');
    });
    fs.writeFileSync(BASELINE, lines.join('\n'));
    var entries = lines.filter(function (l) { return l.charAt(0) !== '#' && l.trim(); }).length;
    console.log('реестр пересобран: ' + BASELINE + ' (' + entries + ' записей, файлов просмотрено: ' + filesScanned + ')');
} else {
    var baseline;
    try {
        baseline = loadBaseline(BASELINE);
    } catch (e) {
        assert(false, 'реестр читается', String(e.message));
        baseline = {};
    }
    var res = compare(scopes, baseline);
    var dupNames = Object.keys(scopes).reduce(function (acc, scope) {
        return acc + Object.keys(scopes[scope]).filter(function (n) { return scopes[scope][n].count >= 2; }).length;
    }, 0);
    assert(res.problems.length === 0,
        'дублирование функций совпадает с реестром: не выросло и не осталось неопущенным (#5827)',
        res.problems.length ? res.problems.join('\n  ') +
            '\n  Сведите копии в общий модуль; легальный случай — поднимите/добавьте строку реестра с причиной.' : '');
    assert(filesScanned > 0, 'ценсус что-то просмотрел (пустой скан — переехали js/ или download/, а не «дублей нет»)',
        filesScanned ? '' : 'файлов просмотрено: 0');
    if (res.lowered.length) {
        console.log('сведения — опустите реестр в этом же PR (или node experiments/dup-census.test.js --rebuild):');
        res.lowered.forEach(function (l) { console.log('  ' + l); });
    }
    console.log('  (файлов просмотрено: ' + filesScanned + ', имён с ≥2 определениями: ' + dupNames +
        ', записей в реестре: ' + Object.keys(baseline).length + ')');
}

console.log('\n' + passed + ' проверок прошли из ' + total);
