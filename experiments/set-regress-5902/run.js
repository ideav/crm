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
//        [--hashes f.txt]   — только запросы с этими хэшами (по одному в строке)
//   node run.js report --corpus c.json --out results.jsonl [--md agg.md]   # агрегаты (только числа)
// Окружение: SET5902_DB (контейнер БД, set5902-db), SET5902_DB_PASS, SET5902_DB_CLI (mysql | mariadb).
'use strict';
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DB_CONTAINER = process.env.SET5902_DB || 'set5902-db';
const DB_PASS = process.env.SET5902_DB_PASS || 'set5902pass';
const DB_CLI = process.env.SET5902_DB_CLI || 'mysql';   // клиент в контейнере БД: mysql (MySQL 8) | mariadb
// Ожидание ответа ядра: тяжёлый EXECUTE пишет десятки тысяч строк дольше лимита PHP (лимит считает
// процессорное время, ожидание БД в него не входит); ответ ждём до конца, а не обрываем.
const HTTP_TIMEOUT_MS = +(process.env.SET5902_HTTP_TIMEOUT || 1800) * 1000;
const TOKEN = 'tok5902admin';
const USER = 18, ROLE = 42, TOKEN_T = 125;

// ── база ─────────────────────────────────────────────────────────────────────────────────────
function sql(db, text) {
    return execFileSync('docker', ['exec', '-e', `MYSQL_PWD=${DB_PASS}`, '-i', DB_CONTAINER, DB_CLI, '-uroot',
        '--default-character-set=utf8mb4', '-N', '-B', '-r', db], { input: text, encoding: 'utf8', maxBuffer: 1 << 30 });
}
const rows = (out) => out.split('\n').filter((l) => l !== '').map((l) => l.split('\t'));
// Строковый литерал SQL. \r, \n, \0, \x1a — escape-последовательностями: клиент mysql, читая SQL
// со stdin, теряет \r в «\r\n» внутри литерала, и откат возвращал значение без него.
const SQL_ESC = { '\\': '\\\\', "'": "''", '\r': '\\r', '\n': '\\n', '\0': '\\0', '\x1a': '\\Z' };
const q = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/[\\'\r\n\0\x1a]/g, (c) => SQL_ESC[c])}'`);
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
    // Тело триггера — BEGIN … END с «;» внутри: клиенту нужен другой разделитель (DELIMITER)
    const tr = (ev, op, o, n) => `DROP TRIGGER IF EXISTS \`_j5902_${t}_${op}\`$$\n`
        + `CREATE TRIGGER \`_j5902_${t}_${op}\` AFTER ${ev} ON \`${t}\` FOR EACH ROW `
        + `BEGIN INSERT INTO _j5902 (tbl, op, o, n) VALUES ('${t}', '${op}', ${o}, ${n}); END$$\n`;
    return 'CREATE TABLE IF NOT EXISTS _j5902 (seq BIGINT AUTO_INCREMENT PRIMARY KEY, tbl VARCHAR(64) NOT NULL, op CHAR(1) NOT NULL, o LONGTEXT NULL, n LONGTEXT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;\n'
        + 'DELIMITER $$\n' + tr('INSERT', 'I', 'NULL', obj('NEW')) + tr('UPDATE', 'U', obj('OLD'), obj('NEW')) + tr('DELETE', 'D', obj('OLD'), 'NULL') + 'DELIMITER ;\n';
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
        uid = +rows(sql(db, `INSERT INTO \`${t}\` (up, ord, t, val) VALUES (1, 0, ${USER}, 'admin'); SELECT LAST_INSERT_ID();`))[0][0];
        out.push('создан пользователь admin');
    }
    const hasRole = rows(sql(db, `SELECT COUNT(*) FROM \`${t}\` r JOIN \`${t}\` rd ON rd.id=r.t AND rd.t=${ROLE} WHERE r.up=${uid};`))[0][0] !== '0';
    if (!hasRole) {
        let role = rows(sql(db, `SELECT id FROM \`${t}\` WHERE t=${ROLE} ORDER BY LOWER(val)='admin' DESC, id LIMIT 1;`));
        let rid = role.length ? +role[0][0] : +rows(sql(db, `INSERT INTO \`${t}\` (up, ord, t, val) VALUES (1, 0, ${ROLE}, 'admin'); SELECT LAST_INSERT_ID();`))[0][0];
        sql(db, `INSERT INTO \`${t}\` (up, ord, t, val) VALUES (${uid}, 0, ${rid}, '');`);
        out.push('выдана роль');
    }
    sql(db, `DELETE FROM \`${t}\` WHERE up=${uid} AND t=${TOKEN_T} AND val=${q(TOKEN)}; INSERT INTO \`${t}\` (up, ord, t, val) VALUES (${uid}, 0, ${TOKEN_T}, ${q(TOKEN)});`);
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
// Журнал — на всю схему: вызов базы пишет и в другие таблицы-базы той же схемы (счётчик базы
// в центральной `my`), поэтому откатываются записи всех таблиц схемы, а сравниваются — отдельно
// таблица запроса и «прочие таблицы». st.peers — {таблица → состояние} всех баз схемы.
const peerOf = (st, tbl) => (!tbl || tbl === st.t ? st : (st.peers && st.peers[tbl]));
function journal(st) {
    return rows(sql(st.db, 'SELECT seq, tbl, op, COALESCE(o,\'null\'), COALESCE(n,\'null\') FROM _j5902 ORDER BY seq;'))
        .map(([seq, tbl, op, a, b]) => ({ seq: +seq, tbl, op, o: JSON.parse(a), n: JSON.parse(b) }));
}
// Откат: обратный порядок, затем AUTO_INCREMENT и сумма. Триггеры пишут журнал и на откате:
// строки отката удаляются вместе с обработанными в той же транзакции. Выключать журнал
// переменной сеанса (@var в теле триггера) нельзя: MySQL 8 в триггере из кеша таблиц читал её
// не у того сеанса, и часть записей ядра в журнал не попадала (проверено на стенде).
function rollback(st, j, full) {
    const L = ['START TRANSACTION;'];
    for (const e of j.slice().reverse()) {
        const p = peerOf(st, e.tbl);
        if (!p) throw new Error(`журнал: таблица ${e.tbl} не из корпуса`);
        const T = '`' + p.t + '`';
        if (e.op === 'I') L.push(`DELETE FROM ${T} WHERE id=${+e.n.id};`);
        else if (e.op === 'D') L.push(`INSERT INTO ${T} (${p.cols.map((c) => '`' + c + '`').join(',')}) VALUES (${p.cols.map((c) => q(e.o[c])).join(',')});`);
        else L.push(`UPDATE ${T} SET ${p.cols.map((c) => `\`${c}\`=${q(e.o[c])}`).join(',')} WHERE id=${+e.n.id};`);
    }
    // Журнал очищается целиком: обработанные строки и строки самого отката. Ядра в это время не
    // пишут — откат идёт после settle(), когда у ядер нет соединений с БД.
    L.push('DELETE FROM _j5902;', 'COMMIT;');
    const touched = [...new Set(j.map((e) => peerOf(st, e.tbl)))];
    if (!touched.includes(st)) touched.push(st);
    for (const p of touched) if (j.some((e) => peerOf(st, e.tbl) === p && e.op === 'I')) L.push(`ALTER TABLE \`${p.t}\` AUTO_INCREMENT=${p.ai};`);
    L.push(`SELECT table_name, AUTO_INCREMENT FROM information_schema.tables WHERE table_schema='${st.db}' AND table_name IN (${touched.map((p) => q(p.t)).join(',')});`);
    if (full) L.push(`CHECKSUM TABLE \`${st.t}\` EXTENDED;`);
    const r = rows(sql(st.db, L.join('\n')));
    const aiOk = touched.every((p) => r.some((x) => x[0] === p.t && +x[1] === p.ai));
    const sum = full ? r[r.length - 1][1] : st.sum;
    return { ok: aiOk && sum === st.sum, sum };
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
// Журнал → план изменений: без служебных строк сеанса нашего админа, новые id — #n.
// writes — записи в таблицу запроса; записи в другие таблицы схемы входят в план строками «[таблица]».
function plan(st, j, now) {
    // служебные строки сеанса нашего админа: xsrf (40), активность (124), токен (125); прочее под ним — запись запроса
    const own = (p, r) => r && +r.up === p.admin && [40, 124, 125].includes(+r.t);
    const ev = j.map((e) => Object.assign({ p: peerOf(st, e.tbl) || st }, e)).filter((e) => !own(e.p, e.o) && !own(e.p, e.n));
    const ids = [...new Set(ev.filter((e) => e.op === 'I' && e.p === st).map((e) => String(e.n.id)))].sort((a, b) => a - b);
    const map = new Map(ids.map((id, i) => [id, `#${i + 1}`]));
    const show = (p, r) => (r ? p.cols.map((c) => `${c}=${r[c]}`).join(' ') : '');
    // Счётчик использования базы — ord записи базы (t=271, обычно в центральной my): ядро прибавляет
    // к нему стоимость вызова, она зависит от времени исполнения. Значение — метка <CNT>.
    const cnt = (e, r) => (r && +r.t === 271 ? Object.assign({}, r, { ord: '<CNT>' }) : r);
    const counter = (e) => e.op === 'U' && +e.o.t === 271 && e.p.cols.every((c) => c === 'ord' || String(e.o[c]) === String(e.n[c]));
    const lines = ev.map((e) => (e.p === st ? '' : `[${e.p.t}] `) + labelIds(stamp(`${e.op} ${show(e.p, cnt(e, e.o))} => ${show(e.p, cnt(e, e.n))}`, now), map)).sort();
    return { lines, map, writes: ev.filter((e) => e.p === st && !counter(e)).length };
}
function normResponse(r, map, xsrf, now) {
    let s = r.text;
    if (xsrf) s = s.split(xsrf).join('<XSRF>');
    s = s.replace(/\b[0-9a-f]{22}\b/g, '<HEX22>');
    // Номер строки исходника в ошибке ядра: у разных SHA разный, у таймаута — место, где оборвалось
    s = s.replace(/"line":\d+/g, '"line":"<L>"').replace(/( on line | line )\d+/g, '$1<L>');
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
// node:http, а не fetch: у fetch (undici) свой предел ожидания заголовков — 5 минут — и keep-alive,
// который рвётся на шлюзе. Здесь — новое соединение на вызов и один общий предел HTTP_TIMEOUT_MS.
function http(url, st, p, form) {
    const u = new URL(`${url}/${st.t}/${p}`);
    const body = form ? new URLSearchParams(form).toString() : null;
    const headers = { 'X-Authorization': TOKEN, 'X-Set5902-Db': st.db, Connection: 'close' };
    if (body !== null) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; headers['Content-Length'] = Buffer.byteLength(body); }
    return new Promise((resolve) => {
        const req = require('node:http').request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: body === null ? 'GET' : 'POST', headers, agent: false }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
            res.on('error', (e) => resolve({ status: 0, text: 'http: ' + e.message, timeout: true }));
        });
        req.setTimeout(HTTP_TIMEOUT_MS, () => req.destroy(new Error('timeout')));
        req.on('error', (e) => resolve({ status: 0, text: 'http: ' + e.message, timeout: true }));
        if (body !== null) req.write(body);
        req.end();
    });
}

// Соединения ядер с БД (по TCP из контейнеров; обвязка ходит через сокет) — ждать, пока закроются
async function settle(st, limitMs = HTTP_TIMEOUT_MS) {
    const t0 = Date.now();
    // тишина — три опроса подряд без соединений ядер
    for (let quiet = 0; ;) {
        const n = +rows(sql(st.db, "SELECT COUNT(*) FROM information_schema.processlist WHERE host NOT LIKE 'localhost%' AND user<>'event_scheduler';"))[0][0];
        quiet = n === 0 ? quiet + 1 : 0;
        if (quiet >= 3) return Date.now() - t0;
        if (Date.now() - t0 > limitMs) return -1;
        await new Promise((r) => setTimeout(r, 300));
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
    // Ответ пришёл, а ядро может ещё работать: при превышении времени ядро отдаёт 504 и продолжает
    // писать. Ждём, пока у ядер не останется соединений с БД, и только тогда читаем журнал.
    const late = await settle(st);
    const j = journal(st);
    const p = plan(st, j, now);
    let rb = rollback(st, j, p.writes > 0), lateWrites = 0;
    // Запись после чтения журнала (соединение не закрылось за отведённое время) — откат ещё раз
    for (let k = 0; k < 5; k++) {
        await settle(st);
        const more = journal(st);
        if (!more.length) break;
        rb = rollback(st, more, true);
        lateWrites += more.length;
    }
    const norm = normResponse(res, p.map, xsrf, now);
    return {
        status: res.status, err: isError(res), rows: rowsOf(res), writes: p.writes, restored: rb.ok, settleMs: late, lateWrites,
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
    const byDb = {};
    for (const st of Object.values(state)) if (!st.missing) (byDb[st.db] = byDb[st.db] || {})[st.t] = st;
    for (const st of Object.values(state)) if (!st.missing) Object.defineProperty(st, 'peers', { value: byDb[st.db], enumerable: false });
    // Журнал схем пуст перед прогоном: остаток прошлого прогона откатывать нечем
    for (const db of Object.keys(byDb)) sql(db, 'DELETE FROM _j5902;');
    const expected = loadExpected(o.expected);
    const done = new Set();
    if (o.resume && fs.existsSync(o.out)) {
        for (const l of fs.readFileSync(o.out, 'utf8').split('\n')) if (l) done.add(JSON.parse(l).hash);
    } else fs.writeFileSync(o.out, '');
    let n = 0;
    const only = o.hashes ? new Set(fs.readFileSync(o.hashes, "utf8").split(/\s+/).filter(Boolean)) : null;
    const qs = corpus.queries.filter((x) => (!o.only || x.base === o.only) && (!only || only.has(qhash(x)))).slice(0, o.limit || Infinity);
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

module.exports = { stamp, labelIds, plan, normResponse, classify, aggregate, triggersSql, qhash, journal, rollback, checksum, once, ensureAdmin, columns, autoInc, sql, q };
if (require.main === module) main(process.argv.slice(2));
