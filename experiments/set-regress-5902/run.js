#!/usr/bin/env node
// Регрессионный прогон SET/EXECUTE-запросов (issue #5902): каждый запрос корпуса исполняется
// старым ядром, ещё раз старым и новым на локальной копии базы; сравниваются нормализованный
// ответ и журнал записи. Запускает regress.sh — он поднимает контейнеры и передаёт адреса.
//
// Запись ловится триггерами MariaDB на таблице-базе (журнал _j5902), после каждого вызова —
// откат по журналу в обратном порядке, возврат AUTO_INCREMENT, сверка CHECKSUM TABLE.
// Ядро не меняется и о стенде не знает.
//
//   node run.js prepare --corpus c.json --data DIR            # пользователь-админ, журнал, эталон суммы
//   node run.js run --corpus c.json --data DIR --old URL --new URL --out results.jsonl [--expected f.tsv]
//   node run.js report --corpus c.json --out results.jsonl [--md agg.md]   # агрегаты (только числа)
// Окружение: SET5902_DB (контейнер MariaDB, set5902-db), SET5902_DB_PASS.
'use strict';
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DB_CONTAINER = process.env.SET5902_DB || 'set5902-db';
const DB_PASS = process.env.SET5902_DB_PASS || 'set5902pass';
const TOKEN = 'tok5902admin';
const USER = 18, ROLE = 42, TOKEN_T = 125;

// ── база ─────────────────────────────────────────────────────────────────────────────────────
function sql(db, text) {
    return execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'mariadb', '-uroot', `-p${DB_PASS}`,
        '--default-character-set=utf8mb4', '-N', '-B', '-r', db], { input: text, encoding: 'utf8', maxBuffer: 1 << 30 });
}
const rows = (out) => out.split('\n').filter((l) => l !== '').map((l) => l.split('\t'));
const q = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "''")}'`);
const tagOf = (server) => (/integram\.io|83\.166/.test(server) ? 'io' : 'ideav');
const localDb = (b) => `${tagOf(b.server)}__${b.schema}`;
const keyOf = (x) => `${x.server}|${x.schema}|${x.base}`;
const qhash = (x) => crypto.createHash('sha1').update(`${x.server}|${x.schema}|${x.base}|${x.report}`).digest('hex').slice(0, 12);

// ── подготовка: админ с токеном, журнал, эталон ─────────────────────────────────────────────
function columns(db, t) {
    return rows(sql(db, `SELECT column_name FROM information_schema.columns WHERE table_schema='${db}' AND table_name='${t}' ORDER BY ordinal_position;`)).map((r) => r[0]);
}
function triggersSql(t, cols) {
    const obj = (p) => `JSON_OBJECT(${cols.map((c) => `'${c}',${p}.\`${c}\``).join(',')})`;
    const tr = (ev, op, o, n) => `DROP TRIGGER IF EXISTS \`_j5902_${t}_${op}\`;\n`
        + `CREATE TRIGGER \`_j5902_${t}_${op}\` AFTER ${ev} ON \`${t}\` FOR EACH ROW `
        + `IF @j5902_off IS NULL THEN INSERT INTO _j5902 (tbl, op, o, n) VALUES ('${t}', '${op}', ${o}, ${n}); END IF;\n`;
    return 'CREATE TABLE IF NOT EXISTS _j5902 (seq BIGINT AUTO_INCREMENT PRIMARY KEY, tbl VARCHAR(64) NOT NULL, op CHAR(1) NOT NULL, o LONGTEXT NULL, n LONGTEXT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;\n'
        + tr('INSERT', 'I', 'NULL', obj('NEW')) + tr('UPDATE', 'U', obj('OLD'), obj('NEW')) + tr('DELETE', 'D', obj('OLD'), 'NULL');
}
function autoInc(db, t) {
    return +rows(sql(db, `SELECT AUTO_INCREMENT FROM information_schema.tables WHERE table_schema='${db}' AND table_name='${t}';`))[0][0];
}
function checksum(db, t) {
    return rows(sql(db, `CHECKSUM TABLE \`${t}\` EXTENDED;`))[0][1];
}
// Пользователь `admin` (ядро даёт ему все права по имени), роль — любая существующая, токен TOKEN
function ensureAdmin(db, t) {
    const u = rows(sql(db, `SELECT id FROM \`${t}\` WHERE t=${USER} AND up=1 AND LOWER(val)='admin' ORDER BY id LIMIT 1;`));
    let uid = u.length ? +u[0][0] : 0;
    const out = [];
    if (!uid) {
        uid = +rows(sql(db, `SET @j5902_off=1; INSERT INTO \`${t}\` (up, ord, t, val) VALUES (1, 0, ${USER}, 'admin'); SELECT LAST_INSERT_ID();`))[0][0];
        out.push('создан пользователь admin');
    }
    const hasRole = rows(sql(db, `SELECT COUNT(*) FROM \`${t}\` r JOIN \`${t}\` rd ON rd.id=r.t AND rd.t=${ROLE} WHERE r.up=${uid};`))[0][0] !== '0';
    if (!hasRole) {
        let role = rows(sql(db, `SELECT id FROM \`${t}\` WHERE t=${ROLE} ORDER BY LOWER(val)='admin' DESC, id LIMIT 1;`));
        let rid = role.length ? +role[0][0] : +rows(sql(db, `SET @j5902_off=1; INSERT INTO \`${t}\` (up, ord, t, val) VALUES (1, 0, ${ROLE}, 'admin'); SELECT LAST_INSERT_ID();`))[0][0];
        sql(db, `SET @j5902_off=1; INSERT INTO \`${t}\` (up, ord, t, val) VALUES (${uid}, 0, ${rid}, '');`);
        out.push('выдана роль');
    }
    sql(db, `SET @j5902_off=1; DELETE FROM \`${t}\` WHERE up=${uid} AND t=${TOKEN_T} AND val=${q(TOKEN)}; INSERT INTO \`${t}\` (up, ord, t, val) VALUES (${uid}, 0, ${TOKEN_T}, ${q(TOKEN)});`);
    return { uid, notes: out };
}

function prepare(o, corpus) {
    const state = {};
    const statePath = path.join(o.data, 'state.json');
    for (const b of corpus.bases) {
        const db = localDb(b), t = b.base;
        const exists = rows(sql('mysql', `SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='${db}' AND table_name='${t}';`))[0][0] === '1';
        if (!exists) { state[keyOf(b)] = { db, t, missing: true }; continue; }
        const cols = columns(db, t);
        const adm = ensureAdmin(db, t);
        sql(db, triggersSql(t, cols));
        sql(db, `DELETE FROM _j5902 WHERE tbl='${t}';`);
        state[keyOf(b)] = { db, t, cols, admin: adm.uid, notes: adm.notes, ai: autoInc(db, t), sum: checksum(db, t) };
        process.stdout.write(`${db}.${t}: admin ${adm.uid} ${adm.notes.join(', ')}\n`);
    }
    fs.writeFileSync(statePath, JSON.stringify(state, null, 1));
}

// ── журнал и откат ───────────────────────────────────────────────────────────────────────────
function journal(st) {
    return rows(sql(st.db, `SELECT seq, op, COALESCE(o,'null'), COALESCE(n,'null') FROM _j5902 WHERE tbl='${st.t}' ORDER BY seq;`))
        .map(([seq, op, a, b]) => ({ seq: +seq, op, o: JSON.parse(a), n: JSON.parse(b) }));
}
// Откат: обратный порядок, триггеры выключены переменной сеанса; затем AUTO_INCREMENT и сумма
function rollback(st, j, full) {
    const T = '`' + st.t + '`';
    const L = ['SET @j5902_off=1;', 'START TRANSACTION;'];
    for (const e of j.slice().reverse()) {
        if (e.op === 'I') L.push(`DELETE FROM ${T} WHERE id=${+e.n.id};`);
        else if (e.op === 'D') L.push(`INSERT INTO ${T} (${st.cols.map((c) => '`' + c + '`').join(',')}) VALUES (${st.cols.map((c) => q(e.o[c])).join(',')});`);
        else L.push(`UPDATE ${T} SET ${st.cols.map((c) => `\`${c}\`=${q(e.o[c])}`).join(',')} WHERE id=${+e.n.id};`);
    }
    L.push(`DELETE FROM _j5902 WHERE tbl='${st.t}';`, 'COMMIT;');
    if (j.some((e) => e.op === 'I')) L.push(`ALTER TABLE ${T} AUTO_INCREMENT=${st.ai};`);
    L.push(`SELECT AUTO_INCREMENT FROM information_schema.tables WHERE table_schema='${st.db}' AND table_name='${st.t}';`);
    if (full) L.push(`CHECKSUM TABLE ${T} EXTENDED;`);
    const r = rows(sql(st.db, L.join('\n')));
    const ai = +r[0][0];
    const sum = full ? r[1][1] : st.sum;
    return { ok: ai === st.ai && sum === st.sum, ai, sum };
}

// ── нормализация ─────────────────────────────────────────────────────────────────────────────
const TIME_RES = [
    /\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d(\.\d+)?)?/g,          // 2026-12-03 10:00:00
    /\d\d\.\d\d\.\d{4}( \d\d:\d\d(:\d\d)?)?/g,                 // 03.12.2026 10:00
    /\b1[789]\d{8}(\.\d+)?\b/g,                                // unix-время
];
function stamp(s, now) {
    // Дата и время — метка, если рядом с моментом вызова (±2 суток): так не трогаются даты данных
    return s.replace(TIME_RES[0], (m) => (Math.abs(Date.parse(m.replace(' ', 'T') + 'Z') - now) < 2 * 864e5 ? '<NOW>' : m))
        .replace(TIME_RES[1], (m) => { const [d, mo, y] = m.slice(0, 10).split('.'); return Math.abs(Date.UTC(+y, +mo - 1, +d) - now) < 2 * 864e5 ? '<NOW>' : m; })
        .replace(TIME_RES[2], (m) => (Math.abs(+m * 1000 - now) < 2 * 864e5 ? '<NOW>' : m));
}
function labelIds(s, map) {
    if (!map.size) return s;
    return s.replace(/\b\d+\b/g, (m) => (map.has(m) ? map.get(m) : m));
}
// Журнал → план изменений: без служебных строк нашего админа (xsrf, активность, токен), новые id — #n
function plan(st, j, now) {
    const own = (r) => r && (+r.id === st.admin || +r.up === st.admin);
    const ev = j.filter((e) => !own(e.o) && !own(e.n));
    const ids = [...new Set(ev.filter((e) => e.op === 'I').map((e) => String(e.n.id)))].sort((a, b) => a - b);
    const map = new Map(ids.map((id, i) => [id, `#${i + 1}`]));
    const show = (r) => (r ? st.cols.map((c) => `${c}=${r[c]}`).join(' ') : '');
    const lines = ev.map((e) => labelIds(stamp(`${e.op} ${show(e.o)} => ${show(e.n)}`, now), map)).sort();
    return { lines, map, writes: ev.length };
}
function normResponse(r, map, xsrf, now) {
    let s = r.text;
    if (xsrf) s = s.split(xsrf).join('<XSRF>');
    s = s.replace(/\b[0-9a-f]{22}\b/g, '<HEX22>');
    s = labelIds(stamp(s, now), map);
    return `${r.status}\n${s}`;
}
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
function isError(r) {
    return r.status >= 400 || /Fatal error|Uncaught|Parse error|Warning<\/b>:|^\s*\[\{"error"/.test(r.text) || r.timeout === true;
}
function rowsOf(r) {
    try { const j = JSON.parse(r.text); return Array.isArray(j) ? j.length : 0; } catch (e) { return 0; }
}

// ── HTTP ─────────────────────────────────────────────────────────────────────────────────────
async function http(url, st, p, form) {
    const headers = { 'X-Authorization': TOKEN, 'X-Set5902-Db': st.db };
    const init = { method: 'GET', headers, redirect: 'manual', signal: AbortSignal.timeout(120000) };
    if (form) { init.method = 'POST'; headers['Content-Type'] = 'application/x-www-form-urlencoded'; init.body = new URLSearchParams(form).toString(); }
    try {
        const r = await fetch(`${url}/${st.t}/${p}`, init);
        return { status: r.status, text: await r.text() };
    } catch (e) {
        return { status: 0, text: 'fetch: ' + e.message, timeout: true };
    }
}

// Один вызов на одном ядре: вызов, журнал, откат
async function once(url, st, rep, mode) {
    let xsrf = null;
    const now = Date.now();
    let res;
    if (mode === 'apply') {
        const x = await http(url, st, 'xsrf?JSON');
        try { xsrf = JSON.parse(x.text)._xsrf; } catch (e) { xsrf = null; }
        res = await http(url, st, `report/${rep}?JSON_KV&confirmed=1`, { _xsrf: xsrf || '' });
    } else res = await http(url, st, `report/${rep}?JSON_KV`);
    const j = journal(st);
    const p = plan(st, j, now);
    const rb = rollback(st, j, p.writes > 0);
    const norm = normResponse(res, p.map, xsrf, now);
    return {
        status: res.status, err: isError(res), rows: rowsOf(res), writes: p.writes, restored: rb.ok,
        sig: sha(norm + '\n--\n' + p.lines.join('\n')), resp: sha(norm), plan: sha(p.lines.join('\n')),
        sample: norm.slice(0, 400), planLines: p.lines.slice(0, 50),
    };
}

function loadExpected(f) {
    const m = new Map();
    if (f && fs.existsSync(f)) for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
        const [h, ...why] = line.split('\t');
        if (/^[0-9a-f]{12}$/.test(h.trim())) m.set(h.trim(), why.join('\t').trim());
    }
    return m;
}

function classify(variants, expected, h) {
    const vs = Object.values(variants);
    if (vs.some((v) => v.old.sig !== v.old2.sig)) return 'nondet';
    if (vs.every((v) => v.old.sig === v.new.sig)) return vs.some((v) => v.old.err) ? 'error_same' : 'same';
    return expected.has(h) ? 'expected' : 'unexpected';
}

async function run(o, corpus) {
    const state = JSON.parse(fs.readFileSync(path.join(o.data, 'state.json'), 'utf8'));
    const expected = loadExpected(o.expected);
    const done = new Set();
    if (o.resume && fs.existsSync(o.out)) {
        for (const l of fs.readFileSync(o.out, 'utf8').split('\n')) if (l) done.add(JSON.parse(l).hash);
    } else fs.writeFileSync(o.out, '');
    let n = 0;
    const qs = corpus.queries.filter((x) => !o.only || x.base === o.only).slice(0, o.limit || Infinity);
    for (const x of qs) {
        n++;
        const h = qhash(x);
        if (done.has(h)) continue;
        const st = state[keyOf(x)];
        const rec = { hash: h, server: x.server, schema: x.schema, base: x.base, report: x.report, classes: x.classes, variants: {} };
        if (!st || st.missing) { rec.cls = 'missing'; fs.appendFileSync(o.out, JSON.stringify(rec) + '\n'); continue; }
        const exec = x.classes.includes('execute');
        const modes = exec ? ['execute'] : ['preview', 'apply'];
        for (const m of modes) {
            const mode = m === 'apply' ? 'apply' : 'get';
            rec.variants[m] = {
                old: await once(o.old, st, x.report, mode),
                old2: await once(o.old, st, x.report, mode),
                new: await once(o.new, st, x.report, mode),
            };
        }
        rec.cls = classify(rec.variants, expected, h);
        rec.restored = Object.values(rec.variants).every((v) => v.old.restored && v.old2.restored && v.new.restored);
        if (!rec.restored) {
            // Откат по журналу не вернул сумму: отметка и полная сверка суммы
            const sum = checksum(st.db, st.t);
            rec.sumAfter = sum === st.sum;
        }
        fs.appendFileSync(o.out, JSON.stringify(rec) + '\n');
        process.stdout.write(`[${n}/${qs.length}] ${h} ${rec.cls}${rec.restored ? '' : ' (!откат)'}\n`);
    }
    // Итоговая сверка сумм всех баз
    let bad = 0;
    for (const st of Object.values(state)) if (!st.missing && checksum(st.db, st.t) !== st.sum) { bad++; process.stdout.write(`СУММА НЕ СОШЛАСЬ: ${st.db}.${st.t}\n`); }
    process.stdout.write(`сверка сумм: расходится ${bad}\n`);
}

// ── агрегаты ─────────────────────────────────────────────────────────────────────────────────
function aggregate(recs) {
    const a = { total: recs.length, same: 0, error_same: 0, nondet: 0, expected: 0, unexpected: 0, missing: 0,
        cov_rows: 0, cov_writes: 0, not_restored: 0, byServer: {} };
    for (const r of recs) {
        a[r.cls] = (a[r.cls] || 0) + 1;
        const s = a.byServer[r.server] = a.byServer[r.server] || { total: 0, same: 0, error_same: 0, nondet: 0, expected: 0, unexpected: 0, missing: 0, cov_rows: 0, cov_writes: 0 };
        s.total++; s[r.cls]++;
        const vs = Object.values(r.variants || {});
        if (vs.some((v) => v.old.rows > 0)) { a.cov_rows++; s.cov_rows++; }
        if (vs.some((v) => v.old.writes > 0)) { a.cov_writes++; s.cov_writes++; }
        if (r.restored === false) a.not_restored++;
    }
    return a;
}

function main(argv) {
    const o = { cmd: argv[0] };
    for (let i = 1; i < argv.length; i++) {
        const k = argv[i].replace(/^--/, '');
        if (k === 'resume') o.resume = true; else o[k] = argv[++i];
    }
    if (o.limit) o.limit = +o.limit;
    const corpus = JSON.parse(fs.readFileSync(o.corpus, 'utf8'));
    if (o.cmd === 'prepare') return prepare(o, corpus);
    if (o.cmd === 'run') return run(o, corpus).catch((e) => { console.error(e); process.exit(1); });
    if (o.cmd === 'report') {
        const recs = fs.readFileSync(o.out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
        const a = aggregate(recs);
        process.stdout.write(JSON.stringify(a, null, 1) + '\n');
        if (a.unexpected > 0) process.exitCode = 1;
        return;
    }
    process.stderr.write('usage: run.js prepare|run|report …\n');
    process.exit(2);
}

module.exports = { stamp, labelIds, plan, normResponse, classify, aggregate, triggersSql, qhash };
if (require.main === module) main(process.argv.slice(2));
