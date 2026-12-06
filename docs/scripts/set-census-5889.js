#!/usr/bin/env node
// Перепись SET- и EXECUTE-запросов по базам (issue #5889, шаг 0a плана).
//
// Только чтение: на сервере выполняются одни SELECT, последовательно, одним ssh-сеансом,
// с паузой, пока load average выше порога. Определения запросов (выражения SET, имена)
// остаются в памяти процесса: на выход идут только признаки классов, id запросов и имена баз.
//
// Запуск (повторяемый):
//   node docs/scripts/set-census-5889.js --ssh root@92.242.60.37 --label ideav.ru --json out-ideav.json
//   node docs/scripts/set-census-5889.js --ssh root@83.166.245.173 --label integram.io --json out-io.json
//   node docs/scripts/set-census-5889.js --md docs/set-census-5889.md out-ideav.json out-io.json
// Корпус регрессионного прогона (issue #5902) — базы, id запросов и признаки классов, без текстов:
//   node docs/scripts/set-census-5889.js --ssh root@92.242.60.37 --label ideav.ru --emit-corpus corpus-ideav.json
//   node docs/scripts/set-census-5889.js --emit-corpus corpus.json out-ideav.json out-io.json
// Корпус клиентский (имена баз и id запросов) — держать вне репозитория.
// Для сервера с входом по паролю — SSH_ASKPASS в окружении (ssh наследует окружение).
// mysql на сервере вызывается без пароля (root через сокет); иначе --mysql "mysql -u … ".
//
// Классификатор (classifyReport) — чистая функция; тест: experiments/set-census-5889.test.js.

'use strict';

const REPORT = 22, REP_COLS = 28, REP_JOIN = 44, REP_COL_SET = 132, REP_COL_FORMULA = 101;
const ROLE = 42, LEVEL = 47, ROLE_OBJECT = 116, USER = 18;

// ── Классификатор ─────────────────────────────────────────────────────────────

// Вид значения SET: id | this | text | expr | empty
function setValueKind(v) {
    const s = String(v == null ? '' : v).trim();
    if (s === '') return 'empty';
    if (/^'?-?\d+'?$/.test(s)) return 'id';
    if (/^\[THIS\]$/i.test(s)) return 'this';
    // Значение SET встаёт в SELECT как SQL (index.php:5546): текст — только строковая константа,
    // голое слово — это колонка или псевдоним
    if (/^'[^']*'$/.test(s) || /^"[^"]*"$/.test(s)) return 'text';
    return 'expr';
}

// Схема базы: таблицы (up=0) и реквизиты таблиц
// objects: { id: {up:0, t, emptyVal} }, reqs: { id: {up, t, ord} }
function buildSchema(objects, reqs) {
    const reqsByTable = {};
    for (const id of Object.keys(reqs)) {
        const r = reqs[id];
        (reqsByTable[r.up] = reqsByTable[r.up] || []).push(Object.assign({ id: +id }, r));
    }
    const hasFirstReq = {};
    for (const id of Object.keys(reqs)) if (+reqs[id].ord === 1) hasFirstReq[reqs[id].up] = true;
    const arrays = {};      // arrays[X][C] — C подчинённая таблица X (index.php:5065, 5269)
    const references = {};  // references[X][T] = [id реквизитов] — X ссылается на T (index.php:5064, 5242)
    for (const tbl of Object.keys(reqsByTable))
        for (const r of reqsByTable[tbl]) {
            const ty = objects[r.t];
            if (!ty || +r.t === +tbl) continue;
            if (ty.emptyVal && +ty.t !== +r.t) {
                ((references[tbl] = references[tbl] || {})[ty.t] = references[tbl][ty.t] || []).push(r.id);
            } else if (hasFirstReq[r.t]) {
                (arrays[tbl] = arrays[tbl] || {})[r.t] = true;
            }
        }
    return { objects, reqs, reqsByTable, arrays, references };
}

// Колонка запроса → {table, isMain, isRef}
function colInfo(schema, colDef) {
    const d = +colDef;
    if (!d) return null;
    if (schema.objects[d] && !schema.reqs[d]) return { table: d, isMain: true, isRef: false };
    const r = schema.reqs[d];
    if (!r) return null;
    const ty = schema.objects[r.t];
    const isRef = !!(ty && ty.emptyVal && +ty.t !== +r.t);
    return { table: +r.up, isMain: false, isRef, refTarget: isRef ? +ty.t : null };
}

// Связь таблицы P с главной M: main | sub | sub_indirect | src_to_linked | linked_to_src | indirect
function relation(schema, M, P, tablesInReport) {
    if (P === M) return 'main';
    if (schema.arrays[M] && schema.arrays[M][P]) return 'sub';
    const refMP = schema.references[M] && schema.references[M][P];
    const refPM = schema.references[P] && schema.references[P][M];
    if (refMP) return 'src_to_linked';
    if (refPM) return 'linked_to_src';
    for (const X of tablesInReport)
        if (X !== P && schema.arrays[X] && schema.arrays[X][P]) return 'sub_indirect';
    return 'indirect';
}

const STR_RE = /'(?:[^'\\]|\\.|'')*'|"(?:[^"\\]|\\.)*"/g;  // строковые константы SQL
const BUILTINS = ['TODAY', 'NOW', 'YESTERDAY', 'TOMORROW', 'MONTH_AGO', 'WEEK_AGO', 'MONTH_PLUS', 'USER', 'USER_ID',
    'ROLE', 'ROLE_ID', 'TSHIFT', 'REMOTE_ADDR', 'REMOTE_HOST', 'HTTP_USER_AGENT', 'HTTP_REFERER', 'HTTP_HOST', 'REQUEST_URI'];  // BuiltIn, index.php:4306
const SQL_WORDS = new Set(('AND OR NOT XOR IS NULL IN LIKE REGEXP RLIKE CASE WHEN THEN ELSE END TRUE FALSE DIV MOD BETWEEN '
    + 'INTERVAL DAY MONTH YEAR HOUR MINUTE SECOND WEEK QUARTER MICROSECOND AS DISTINCT SEPARATOR UNSIGNED SIGNED CHAR '
    + 'DECIMAL DATE DATETIME TIME BINARY USING UTF8 UTF8MB4 COLLATE ASC DESC').split(' '));

// Ссылки выражения SET на колонки строки выборки: [THIS], [Имя колонки] (не встроенное значение),
// псевдонимы колонок и полей a123.val — голые идентификаторы вне кавычек, кроме слов SQL и функций.
// Такое значение — NULL, когда записи, из которой берётся колонка, нет (LEFT JOIN или пустая выборка).
function exprColumnRefs(v) {
    let s = String(v == null ? '' : v);
    const refs = [];
    s = s.replace(STR_RE, ' ');  // строковые константы, в т.ч. '_request_.X'
    s = s.replace(/\[([^\[\]]+)\]/g, (m, name) => {
        if (BUILTINS.indexOf(name.toUpperCase()) < 0) refs.push('[' + name + ']');
        return ' ';
    });
    const re = /[A-Za-zА-Яа-яЁё_][\wА-Яа-яЁё]*(?:\.[\wА-Яа-яЁё]+)?/g;
    let m;
    while ((m = re.exec(s))) {
        const w = m[0];
        if (/^\d/.test(w) || SQL_WORDS.has(w.toUpperCase())) continue;
        if (/^\s*\(/.test(s.slice(re.lastIndex))) continue;  // функция
        refs.push(w);
    }
    return refs;
}

// NULL как значение (не проверка IS [NOT] NULL) или NULLIF
function exprNullLiteral(v) {
    const s = String(v == null ? '' : v).replace(STR_RE, ' ');
    return /\bNULLIF\s*\(/i.test(s) || /(^|[^\w])NULL\b/i.test(s.replace(/\bIS\s+(NOT\s+)?NULL\b/gi, ' '));
}

// def: { id, name, columns:[{rowId, ord, colDef}], set:{rowId: value}, formula:{rowId: value},
//        joins: n, execute: bool }
// ctx: { schema, guestGrants: {obj: level}, triggerRefs: [строка: имя или id] }
function classifyReport(def, ctx) {
    const schema = ctx.schema;
    const cols = def.columns.slice().sort((a, b) => a.ord - b.ord);
    let master = null;
    const tables = [];
    for (const c of cols) {
        const ci = colInfo(schema, c.colDef);
        c.info = ci;
        if (!ci) continue;
        if (master === null) master = ci.table;
        if (tables.indexOf(ci.table) < 0) tables.push(ci.table);
    }
    const setCols = [];
    for (const c of cols) {
        if (!(c.rowId in def.set)) continue;
        const v = def.set[c.rowId];
        if (String(v).trim() === '') continue;
        const ci = c.info;
        const rel = ci && master !== null ? relation(schema, master, ci.table, tables) : 'calc';
        const kind = setValueKind(v);
        const refs = kind === 'text' ? [] : exprColumnRefs(v);
        setCols.push({
            rel, isMain: !!(ci && ci.isMain), isRef: !!(ci && ci.isRef), kind,
            nullLiteral: exprNullLiteral(v),
            refsColumns: refs.length > 0,
            table: ci ? ci.table : null,
        });
    }
    const cls = {
        has_set: setCols.length > 0,
        execute: !!def.execute,
        set_main_master: setCols.some(s => s.rel === 'main' && s.isMain),
        set_req_master_only: setCols.length > 0 && setCols.every(s => s.rel === 'main' && !s.isMain),
        set_main_linked: setCols.some(s => s.isMain && (s.rel === 'src_to_linked' || s.rel === 'linked_to_src' || s.rel === 'indirect')),
        set_main_linked_src_to_linked: setCols.some(s => s.isMain && s.rel === 'src_to_linked'),
        set_main_linked_linked_to_src: setCols.some(s => s.isMain && s.rel === 'linked_to_src'),
        set_main_linked_indirect: setCols.some(s => s.isMain && s.rel === 'indirect'),
        set_main_sub: setCols.some(s => s.isMain && (s.rel === 'sub' || s.rel === 'sub_indirect')),
        set_req_linked: setCols.some(s => !s.isMain && s.rel !== 'main' && s.rel !== 'calc'),
        set_ref_text: setCols.some(s => s.isRef && s.kind === 'text'),
        set_ref_expr: setCols.some(s => s.isRef && s.kind === 'expr'),
        set_null_literal: setCols.some(s => s.nullLiteral),
        // NULL в выражении: литерал NULL либо ссылка на колонку, когда в запросе есть не главные таблицы
        set_null_expr: setCols.some(s => s.nullLiteral || (s.refsColumns && tables.length > 1)),
        set_on_calc: setCols.some(s => s.rel === 'calc'),
        rep_join: def.joins > 0,
        ambiguous_link: false,
        guest: false,
        trigger: false,
    };
    // Несколько ссылок между главной и связанной таблицей (#5058) — направление неоднозначно
    for (const s of setCols) {
        if (!s.isMain || s.table === null || s.rel === 'main') continue;
        const a = (schema.references[master] && schema.references[master][s.table]) || [];
        const b = (schema.references[s.table] && schema.references[s.table][master]) || [];
        if (a.length + b.length > 1) cls.ambiguous_link = true;
    }
    // Пустая выборка: значение главной колонки зависит от колонок строки → при нуле строк будет NULL
    cls.empty_value_from_row = setCols.some(s => s.rel === 'main' && s.isMain && s.refsColumns);
    // Гостевой грант: тот же порядок, что Check_Grant($id,0,"READ") — index.php:3356
    const g = ctx.guestGrants || {};
    const lvl = (def.id in g) ? g[def.id] : (REPORT in g) ? g[REPORT] : (1 in g) ? g[1] : null;
    cls.guest = lvl !== null && /^(READ|WRITE)$/i.test(String(lvl));
    const name = String(def.name || '').trim().toLowerCase();
    cls.trigger = (ctx.triggerRefs || []).some(q => {
        const s = String(q).trim().toLowerCase();
        return s !== '' && (s === String(def.id) || s === name);
    });
    cls.execute_guest = cls.execute && cls.guest;
    // «Затронет фича»: пустая выборка создаст запись в главной; связанная получит запись со ссылкой
    cls.affected_empty = cls.set_main_master;
    cls.affected_linked = cls.set_main_linked;
    cls.affected = cls.affected_empty || cls.affected_linked;
    cls.linked_tables = setCols.filter(s => s.isMain && /linked|indirect/.test(s.rel)).map(s => s.table);
    return cls;
}

// Ссылки на запросы из действий колонок-кнопок (attrs.action.query, docs/kb/button-columns.md)
function triggerQueryRefs(attrsText) {
    const out = [];
    const re = /"query"\s*:\s*("((?:[^"\\]|\\.)*)"|\d+)/g;
    let m;
    while ((m = re.exec(String(attrsText)))) {
        let q = m[2] !== undefined ? m[2] : m[1];
        try { if (m[2] !== undefined) q = JSON.parse('"' + m[2] + '"'); } catch (e) { /* как есть */ }
        if (String(q).trim() !== '') out.push(String(q));
    }
    return out;
}

// ── Сбор с сервера ────────────────────────────────────────────────────────────

const SYS = "'mysql','information_schema','performance_schema','sys','phpmyadmin','roundcube'";

function remoteScript(mysql, loadMax) {
    // Одна bash-программа на сервер: обход схем → кандидаты → подробности по кандидатам.
    // Все строки вывода — TSV с тегом в первой колонке.
    return String.raw`set -u
M="${mysql} -N -B --force"
waitload(){ while :; do l=$(cut -d' ' -f1 /proc/loadavg); awk -v l="$l" -v m=${loadMax} 'BEGIN{exit !(l<m)}' && return; echo "W	$l"; sleep 30; done; }
q(){ waitload; $M -e "$1"; }
LIST=$(q "SELECT 'T', table_schema, table_name FROM information_schema.columns WHERE column_name IN ('id','up','t','val','ord') AND table_schema NOT IN (${SYS}) GROUP BY table_schema, table_name HAVING COUNT(*)=5" | grep '^T')
echo "$LIST"
for S in $(echo "$LIST" | cut -f2 | sort -u); do
  SQL=""
  for T in $(echo "$LIST" | awk -F'\t' -v s="$S" '$2==s{print $3}'); do
    SQL="$SQL SELECT 'C','$S','$T',(SELECT COUNT(*) FROM \`$S\`.\`$T\` WHERE t=${REPORT} AND up!=0),(SELECT COUNT(*) FROM (SELECT 1 FROM \`$S\`.\`$T\` WHERE t=${REP_COL_SET} AND val!='' LIMIT 1) a),(SELECT COUNT(*) FROM (SELECT 1 FROM \`$S\`.\`$T\` WHERE up=0 AND val='EXECUTE' LIMIT 1) b);"
  done
  waitload; printf '%s\n' "$SQL" | $M 2>&1 | sed 's/^ERROR/E\tERROR/'
done
`;
}

function detailSql(S, T) {
    const z = '`' + S + '`.`' + T + '`';
    const interest = `SELECT col.up FROM ${z} s JOIN ${z} col ON col.id=s.up AND col.t=${REP_COLS} WHERE s.t=${REP_COL_SET} AND s.val!=''`
        + ` UNION SELECT p.up FROM ${z} x JOIN ${z} rd ON rd.t=x.id JOIN ${z} p ON p.t=rd.id WHERE x.up=0 AND x.val='EXECUTE'`;
    const tag = `'${S}','${T}'`;
    return [
        // Строки запроса: колонки, FROM, параметры (значение — только у колонок, FROM и EXECUTE)
        `SELECT 'R',${tag},rep.up,rep.id,rep.t,rep.ord,IF(rep.t IN (${REP_COLS},${REP_JOIN}) OR rdo.val='EXECUTE',rep.val,''),COALESCE(rdo.val,'')`
        + ` FROM ${z} rep JOIN ${z} rpt ON rpt.id=rep.up AND rpt.t=${REPORT}`
        + ` LEFT JOIN ${z} rd ON rd.id=rep.t AND rep.t!=${REP_COLS} LEFT JOIN ${z} rdo ON rdo.id=rd.t`
        + ` WHERE rep.up IN (SELECT up FROM (${interest}) i);`,
        `SELECT 'N',${tag},rpt.id,rpt.val FROM ${z} rpt WHERE rpt.t=${REPORT} AND rpt.id IN (SELECT up FROM (${interest}) i);`,
        // Атрибуты колонок: SET и формула (ключ — как index.php:4904)
        `SELECT 'A',${tag},col.up,a.up,CASE WHEN ct.id IS NOT NULL THEN ct.t ELSE a.t END k,a.val`
        + ` FROM ${z} a JOIN ${z} col ON col.id=a.up AND col.t=${REP_COLS} LEFT JOIN ${z} ct ON ct.id=a.t AND ct.up!=${REP_COLS}`
        + ` WHERE col.up IN (SELECT up FROM (${interest}) i) HAVING k IN (${REP_COL_SET},${REP_COL_FORMULA});`,
        `SELECT 'S',${tag},id,t,val='' FROM ${z} WHERE up=0;`,
        `SELECT 'Q',${tag},r.id,r.up,r.t,r.ord,IF(r.val LIKE '%"query"%',r.val,'') FROM ${z} r JOIN ${z} tb ON tb.id=r.up AND tb.up=0;`,
        `SELECT 'G',${tag},gr.val,COALESCE(def.val,'') FROM ${z} u JOIN ${z} r ON r.up=u.id JOIN ${z} rd ON rd.id=r.t AND rd.t=${ROLE}`
        + ` JOIN ${z} gr ON gr.up=rd.id AND gr.t=${ROLE_OBJECT}`
        + ` LEFT JOIN (${z} lev CROSS JOIN ${z} def) ON lev.up=gr.id AND def.id=lev.t AND def.t=${LEVEL}`
        + ` WHERE u.t=${USER} AND u.val='guest' AND LOWER(rd.val)='guest';`,
    ].join('\n');
}

function orphanSql(S, T, table) {
    const z = '`' + S + '`.`' + T + '`';
    // Записи таблицы на верхнем уровне (up=1) без единой входящей ссылки и их общее число
    return `SELECT 'O','${S}','${T}',${+table},COUNT(*),SUM(NOT EXISTS (SELECT 1 FROM ${z} r WHERE r.t=x.id AND r.up>1)) FROM ${z} x WHERE x.t=${+table} AND x.up=1;`;
}

function unesc(s) {
    return String(s).replace(/\\(.)/g, (m, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c === '0' ? '\0' : c));
}

function runRemote(sshTarget, script) {
    const { spawnSync } = require('child_process');
    const r = spawnSync('ssh', ['-o', 'ConnectTimeout=15', sshTarget, 'bash -s'], {
        input: script, encoding: 'utf8', maxBuffer: 1 << 30,
    });
    if (r.error) throw r.error;
    if (r.status !== 0 && !r.stdout) throw new Error('ssh: ' + r.stderr);
    return r.stdout.split('\n').filter(Boolean).map(l => l.split('\t').map(unesc));
}

function waitWrap(mysql, loadMax, body) {
    return String.raw`set -u
M="${mysql} -N -B --force"
waitload(){ while :; do l=$(cut -d' ' -f1 /proc/loadavg); awk -v l="$l" -v m=${loadMax} 'BEGIN{exit !(l<m)}' && return; echo "W	$l"; sleep 30; done; }
` + body;
}

function collect(opts) {
    const log = (s) => process.stderr.write(s + '\n');
    const phase1 = runRemote(opts.ssh, remoteScript(opts.mysql, opts.loadMax));
    const bases = [], errors = [];
    for (const f of phase1) {
        if (f[0] === 'C') bases.push({ schema: f[1], base: f[2], reports: +f[3], hasSet: +f[4] > 0, hasExec: +f[5] > 0 });
        else if (f[0] === 'E') errors.push(f.slice(1).join(' '));
    }
    const cand = bases.filter(b => b.hasSet || b.hasExec);
    log(`${opts.label}: баз ${bases.length}, кандидатов ${cand.length}`);
    // Подробности — по одной базе на вызов mysql, последовательно
    let body = '';
    for (const b of cand) body += `waitload; $M <<'SQL' 2>&1 | sed 's/^ERROR/E\\tERROR/'\n${detailSql(b.schema, b.base)}\nSQL\n`;
    const rows = cand.length ? runRemote(opts.ssh, waitWrap(opts.mysql, opts.loadMax, body)) : [];
    const per = {};
    const key = (s, t) => s + '.' + t;
    for (const b of cand) per[key(b.schema, b.base)] = { b, R: [], N: {}, A: [], S: {}, Q: {}, trig: [], G: {} };
    for (const f of rows) {
        if (f[0] === 'E') { errors.push(f.slice(1).join(' ')); continue; }
        const p = per[key(f[1], f[2])];
        if (!p) continue;
        const v = f.slice(3);
        switch (f[0]) {
            case 'R': p.R.push({ rep: +v[0], id: +v[1], t: +v[2], ord: +v[3], val: v[4], param: v[5] }); break;
            case 'N': p.N[+v[0]] = v[1]; break;
            case 'A': p.A.push({ rep: +v[0], col: +v[1], k: +v[2], val: v[3] }); break;
            case 'S': p.S[+v[0]] = { up: 0, t: +v[1], emptyVal: v[2] === '1' }; break;
            case 'Q': p.Q[+v[0]] = { up: +v[1], t: +v[2], ord: +v[3] }; if (v[4]) p.trig.push(...triggerQueryRefs(v[4])); break;
            case 'G': if (v[1] !== '') p.G[v[0]] = v[1]; break;
        }
    }
    const results = [];
    const orphanTargets = [];
    for (const k of Object.keys(per)) {
        const p = per[k];
        const schema = buildSchema(p.S, p.Q);
        const defs = {};
        for (const r of p.R) {
            const d = defs[r.rep] = defs[r.rep] || { id: r.rep, name: p.N[r.rep] || '', columns: [], set: {}, formula: {}, joins: 0, execute: false };
            if (r.t === REP_COLS) d.columns.push({ rowId: r.id, ord: r.ord, colDef: r.val });
            else if (r.t === REP_JOIN) d.joins++;
            else if (r.param === 'EXECUTE' && r.val !== '-1') d.execute = true;
        }
        for (const a of p.A) {
            const d = defs[a.rep];
            if (!d) continue;
            if (a.k === REP_COL_SET) d.set[a.col] = (d.set[a.col] || '') + a.val;
            else d.formula[a.col] = a.val;
        }
        for (const id of Object.keys(defs)) {
            const cls = classifyReport(defs[id], { schema, guestGrants: p.G, triggerRefs: p.trig });
            results.push(Object.assign({ server: opts.label, schema: p.b.schema, base: p.b.base, report: +id }, cls));
            if (cls.affected_linked) for (const t of cls.linked_tables) orphanTargets.push([p.b.schema, p.b.base, t]);
        }
    }
    // Сироты в связанных таблицах — следы сегодняшнего создания без ссылки
    const orphans = [];
    const seen = {};
    let ob = '';
    for (const [s, b, t] of orphanTargets) {
        if (t === null || seen[s + b + t]) continue;
        seen[s + b + t] = 1;
        ob += `waitload; $M -e "${orphanSql(s, b, t).replace(/`/g, '\\`').replace(/"/g, '\\"')}"\n`;
    }
    if (ob) for (const f of runRemote(opts.ssh, waitWrap(opts.mysql, opts.loadMax, ob)))
        if (f[0] === 'O') orphans.push({ schema: f[1], base: f[2], table: +f[3], top: +f[4], orphans: +f[5] || 0 });
    return {
        server: opts.label, collected: new Date().toISOString(),
        bases: bases.length, basesWithReports: bases.filter(b => b.reports > 0).length,
        reportsTotal: bases.reduce((s, b) => s + b.reports, 0),
        schemas: [...new Set(bases.map(b => b.schema))],
        candidates: cand.length, results, orphans, errors,
    };
}

// ── Отчёт ─────────────────────────────────────────────────────────────────────

const CLASSES = [
    ['has_set', 'есть SET'],
    ['execute', 'EXECUTE'],
    ['set_main_master', 'SET на главной колонке главной таблицы'],
    ['set_req_master_only', 'SET только на реквизитах главной таблицы'],
    ['set_main_sub', 'SET на главной колонке подчинённой таблицы (создание уже работает)'],
    ['set_main_linked', 'SET на главной колонке связанной таблицы (JOIN по ссылке)'],
    ['set_main_linked_src_to_linked', '— главная ссылается на связанную'],
    ['set_main_linked_linked_to_src', '— связанная ссылается на главную'],
    ['set_main_linked_indirect', '— связь через другую таблицу'],
    ['ambiguous_link', 'несколько ссылок между главной и связанной (#5058)'],
    ['set_req_linked', 'SET на реквизите связанной/подчинённой таблицы'],
    ['set_ref_text', 'SET текстом на колонку-ссылку (поиск/создание по значению)'],
    ['set_ref_expr', 'SET выражением на колонку-ссылку'],
    ['set_null_literal', 'NULL-литерал в выражении SET'],
    ['set_null_expr', 'NULL в выражении SET (литерал или колонка строки при нескольких таблицах)'],
    ['empty_value_from_row', 'значение главной колонки берётся из строки выборки'],
    ['set_on_calc', 'SET на вычисляемой колонке'],
    ['rep_join', 'FROM задан вручную (REP_JOIN)'],
    ['guest', 'гость имеет грант на запрос'],
    ['execute_guest', 'EXECUTE + гостевой грант'],
    ['trigger', 'вызывается действием колонки-кнопки'],
    ['affected_empty', 'ЗАТРОНЕТ: пустая выборка создаст запись'],
    ['affected_linked', 'ЗАТРОНЕТ: создание в связанной таблице'],
    ['affected', 'ЗАТРОНЕТ фича (любое из двух)'],
];

function renderMd(datasets) {
    const L = [];
    L.push('# Перепись SET- и EXECUTE-запросов по базам (issue #5889)', '');
    L.push('Скрипт: `docs/scripts/set-census-5889.js` (только SELECT, один ssh-сеанс, последовательно, пауза при load average ≥ 4).');
    L.push('Тексты определений запросов в отчёт не выводятся — только признаки классов, база и id запроса.', '');
    L.push('## Охват', '');
    L.push('| Сервер | Снято | Схемы | Баз (таблиц EAV) | Баз с запросами | Запросов всего | Баз с SET/EXECUTE-запросами | SET/EXECUTE-запросов | Ошибок чтения |');
    L.push('|---|---|---|---|---|---|---|---|---|');
    for (const d of datasets)
        L.push(`| ${d.server} | ${d.collected.slice(0, 16).replace('T', ' ')} UTC | ${d.schemas.join(', ')} | ${d.bases} | ${d.basesWithReports} | ${d.reportsTotal} | ${new Set(d.results.map(r => r.schema + '.' + r.base)).size} | ${d.results.length} | ${d.errors.length} |`);
    L.push('', '## Агрегаты по классам', '');
    L.push('Число запросов (число баз). Один запрос попадает в несколько классов.', '');
    L.push('| Класс | ' + datasets.map(d => d.server).join(' | ') + ' | Всего |');
    L.push('|---|' + datasets.map(() => '---|').join('') + '---|');
    for (const [k, title] of CLASSES) {
        let tq = 0; const tb = new Set();
        const cells = datasets.map(d => {
            const rs = d.results.filter(r => r[k]);
            const bs = new Set(rs.map(r => r.schema + '.' + r.base));
            tq += rs.length; bs.forEach(b => tb.add(d.server + b));
            return `${rs.length} (${bs.size})`;
        });
        L.push(`| ${title} | ${cells.join(' | ')} | ${tq} (${tb.size}) |`);
    }
    L.push('', '## Затронет фича', '');
    L.push('Признаки: **П** — пустая выборка создаст запись в главной таблице; **С** — создание в связанной таблице;');
    L.push('**E** — EXECUTE; **Т** — вызывается колонкой-кнопкой; **N** — NULL в выражении;');
    L.push('**R** — значение главной колонки из строки выборки (при пустой выборке будет NULL); **Ссыл** — SET текстом на колонку-ссылку; **J** — REP_JOIN; **2** — неоднозначная ссылка.', '');
    for (const d of datasets) {
        const aff = d.results.filter(r => r.affected);
        L.push(`### ${d.server} — ${aff.length} запросов`, '');
        if (!aff.length) { L.push('Нет.', ''); continue; }
        L.push('| База | id запроса | Признаки |', '|---|---|---|');
        aff.sort((a, b) => (a.schema + a.base).localeCompare(b.schema + b.base) || a.report - b.report);
        for (const r of aff) {
            const f = [];
            if (r.affected_empty) f.push('П');
            if (r.affected_linked) f.push('С');
            if (r.execute) f.push('E');
            if (r.trigger) f.push('Т');
            if (r.set_null_expr) f.push('N');
            if (r.empty_value_from_row) f.push('R');
            if (r.set_ref_text) f.push('Ссыл');
            if (r.rep_join) f.push('J');
            if (r.ambiguous_link) f.push('2');
            const base = d.schemas.length > 1 ? `${r.schema}.${r.base}` : r.base;
            L.push(`| ${base} | ${r.report} | ${f.join(' ')} |`);
        }
        L.push('');
    }
    L.push('## Метод', '');
    L.push('- База — таблица с колонками `id, up, t, val, ord` в схеме MySQL сервера. Запрос — запись `t=22`; колонка — строка `t=28` под ним (`val` — id колонки схемы); SET — атрибут колонки `t=132` с непустым значением; EXECUTE — параметр запроса, тип которого называется `EXECUTE` (как `rep_params` в `index.php:4903`), значение не `-1`.');
    L.push('- Главная таблица — таблица первой колонки по `ord` (`index.php:5155`). Связь таблицы колонки с главной: подчинённая — реквизит главной с типом-таблицей; «главная → связанная» и «связанная → главная» — реквизит-ссылка (тип с пустым `val`, `t` = таблица) в одну или другую сторону; иначе — связь через третью таблицу.');
    L.push('- «Затронет: пустая выборка» — SET на главной колонке главной таблицы: при нуле строк фича создаст запись. «Затронет: связанная» — SET на главной колонке связанной (не подчинённой) таблицы: сегодня создаётся одна запись `up=1` без ссылки, после фичи — запись на каждую исходную со ссылкой.');
    L.push('- NULL в выражении и ссылки на колонки строки — эвристика по тексту SET: литерал `NULL` (не `IS NULL`) или `NULLIF`; ссылка на колонку — `[Имя]` кроме встроенных (`BuiltIn`, `index.php:4306`), голый идентификатор вне кавычек, не слово SQL и не функция.');
    L.push('- Гость — пользователь `guest` с ролью `guest`; грант на запрос — по порядку `Check_Grant(id,0,"READ")`: на сам запрос, иначе на тип 22, иначе глобальный (1); маски не учитываются.');
    L.push('- Колонка-кнопка — `"query"` в модификаторе реквизита (`attrs.action.query`, docs/kb/button-columns.md), сравнение по id или имени запроса.');
    L.push('- Не видны: вызовы запросов из шаблонов и JS рабочих мест (кнопки PRESS в браузере, `report/…?confirmed` из своих страниц), значения по умолчанию и маски, ссылающиеся на запрос.', '');
    L.push('## Записи без входящих ссылок в связанных таблицах', '');
    L.push('Таблицы, куда пишут SET на главной колонке связанной таблицы: записи верхнего уровня (`up=1`) без входящих ссылок — то, что оставляет сегодняшнее создание «одна запись без ссылки». Сирота здесь — не обязательно след запроса: такие записи создают и руками.', '');
    const allO = [];
    for (const d of datasets) for (const o of d.orphans) allO.push(Object.assign({ server: d.server, multi: d.schemas.length > 1 }, o));
    if (!allO.length) L.push('Нет таких таблиц.', '');
    else {
        L.push('| Сервер | База | Таблица (id) | Записей up=1 | Из них без входящих ссылок |', '|---|---|---|---|---|');
        for (const o of allO) L.push(`| ${o.server} | ${o.multi ? o.schema + '.' : ''}${o.base} | ${o.table} | ${o.top} | ${o.orphans} |`);
        L.push('');
    }
    return L.join('\n');
}

// Корпус регрессионного прогона SET (issue #5902): по наборам переписи — список баз
// (сервер, схема, таблица) и запросов с признаками классов. Текстов определений в наборах нет.
function buildCorpus(datasets) {
    const bases = [], seen = {}, queries = [];
    for (const d of datasets)
        for (const r of d.results) {
            const k = r.server + '|' + r.schema + '|' + r.base;
            if (!seen[k]) { seen[k] = 1; bases.push({ server: r.server, schema: r.schema, base: r.base }); }
            const cls = {};
            for (const [c] of CLASSES) if (r[c]) cls[c] = true;
            queries.push({ server: r.server, schema: r.schema, base: r.base, report: r.report, classes: Object.keys(cls) });
        }
    return { kind: 'set-corpus-5902', built: new Date().toISOString(), servers: datasets.map(d => d.server), bases, queries };
}

function main(argv) {
    const fs = require('fs');
    const opts = { mysql: 'mysql', loadMax: 4, label: '', files: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--ssh') opts.ssh = argv[++i];
        else if (a === '--label') opts.label = argv[++i];
        else if (a === '--mysql') opts.mysql = argv[++i];
        else if (a === '--load-max') opts.loadMax = +argv[++i];
        else if (a === '--json') opts.json = argv[++i];
        else if (a === '--md') opts.md = argv[++i];
        else if (a === '--guest-list') opts.guestList = true;
        else if (a === '--emit-corpus') opts.corpus = argv[++i];
        else opts.files.push(a);
    }
    if (opts.ssh) {
        const data = collect(Object.assign({ label: opts.label || opts.ssh }, opts));
        const out = JSON.stringify(data, null, 1);
        if (opts.json) fs.writeFileSync(opts.json, out); else if (!opts.corpus) process.stdout.write(out + '\n');
        if (opts.corpus) fs.writeFileSync(opts.corpus, JSON.stringify(buildCorpus([data]), null, 1));
    } else if (opts.corpus) {
        fs.writeFileSync(opts.corpus, JSON.stringify(buildCorpus(opts.files.map(f => JSON.parse(fs.readFileSync(f, 'utf8')))), null, 1));
    } else if (opts.guestList) {
        for (const f of opts.files) for (const r of JSON.parse(fs.readFileSync(f, 'utf8')).results)
            if (r.guest && r.has_set) process.stdout.write([r.server, r.schema + '.' + r.base, r.report, r.execute ? 'EXECUTE' : '', r.affected ? 'affected' : ''].join('\t') + '\n');
    } else if (opts.md) {
        fs.writeFileSync(opts.md, renderMd(opts.files.map(f => JSON.parse(fs.readFileSync(f, 'utf8')))) + '\n');
    } else {
        process.stderr.write('usage: --ssh host [--label L] [--json out.json] [--emit-corpus corpus.json] | --md out.md in1.json … | --emit-corpus corpus.json in1.json …\n');
        process.exitCode = 2;
    }
}

module.exports = { classifyReport, buildSchema, colInfo, relation, setValueKind, exprColumnRefs, exprNullLiteral, triggerQueryRefs, detailSql, renderMd, buildCorpus };

if (require.main === module) main(process.argv.slice(2));
