#!/usr/bin/env node
// Выгрузка копий баз для регрессионного прогона SET (issue #5902).
//
// Только чтение: на сервере — SELECT по information_schema и mysqldump --single-transaction
// по таблицам-базам корпуса, последовательно (по умолчанию один поток, не больше 4),
// с паузой, пока load average ≥ --load-max. Дамп идёт потоком через ssh в локальный файл:
// на сервер ничего не пишется.
//
//   node fetch.js --corpus <corpus.json> --out <каталог> sizes        # размеры, без выгрузки
//   node fetch.js --corpus <corpus.json> --out <каталог> dump [--threads N] [--max-gb 20]
//   node fetch.js --corpus <corpus.json> --out <каталог> subset --to <часть.json> [--servers ideav,io] [--max-table-gb N]
//        — часть корпуса: только серверы из списка (метки ideav | io) и базы не больше N ГБ по sizes.json.
//        dump выгружает только базы корпуса, переданного в --corpus.
//
// Корпус — `docs/scripts/set-census-5889.js --emit-corpus`. Каталог — вне репозитория:
// дампы клиентские. Сервер корпуса → ssh-адрес: по IP в начале метки сервера.
'use strict';
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function args(argv) {
    const o = { threads: 1, maxGb: 20, loadMax: 4, cmd: '' };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--corpus') o.corpus = argv[++i];
        else if (a === '--out') o.out = argv[++i];
        else if (a === '--threads') o.threads = Math.min(4, Math.max(1, +argv[++i]));
        else if (a === '--max-gb') o.maxGb = +argv[++i];
        else if (a === '--load-max') o.loadMax = +argv[++i];
        else if (a === '--to') o.to = argv[++i];
        else if (a === '--servers') o.servers = argv[++i].split(',');
        else if (a === '--max-table-gb') o.maxTableGb = +argv[++i];
        else o.cmd = a;
    }
    if (!o.corpus || !o.out || !/^(sizes|dump|subset)$/.test(o.cmd)) {
        process.stderr.write('usage: fetch.js --corpus c.json --out DIR sizes|dump|subset [--threads N] [--max-gb 20] [--to f --servers ideav --max-table-gb N]\n');
        process.exit(2);
    }
    return o;
}

const sshOf = (server) => 'root@' + String(server).split(' ')[0];
// Короткая метка сервера для имён локальных схем: ideav | io
const tagOf = (server) => (/integram\.io|83\.166/.test(server) ? 'io' : 'ideav');
const ident = (s) => { if (!/^[A-Za-z0-9_]+$/.test(s)) throw new Error('имя вне [A-Za-z0-9_]: ' + s); return s; };
const WAIT = (loadMax) => `while :; do l=$(cut -d' ' -f1 /proc/loadavg); awk -v l="$l" -v m=${loadMax} 'BEGIN{exit !(l<m)}' && break; echo "load $l, жду" >&2; sleep 30; done`;

function sizes(o, corpus) {
    const byServer = {};
    for (const b of corpus.bases) (byServer[b.server] = byServer[b.server] || []).push(b);
    const out = { taken: new Date().toISOString(), servers: {} };
    for (const [server, bases] of Object.entries(byServer)) {
        const list = bases.map((b) => `('${ident(b.schema)}','${ident(b.base)}')`).join(',');
        const sql = `SELECT table_schema, table_name, engine, COALESCE(data_length,0)+COALESCE(index_length,0), COALESCE(table_rows,0) FROM information_schema.tables WHERE (table_schema, table_name) IN (${list});`
            + ` SELECT 'V', VERSION(), @@sql_mode, @@character_set_server, @@collation_server;`;
        const r = spawnSync('ssh', ['-o', 'ConnectTimeout=15', sshOf(server), `${WAIT(o.loadMax)}; mysql -N -B`], { input: sql, encoding: 'utf8', maxBuffer: 1 << 28 });
        if (r.status !== 0) throw new Error(`ssh ${server}: ${r.stderr}`);
        const s = { tables: [], bytes: 0 };
        for (const line of r.stdout.split('\n').filter(Boolean)) {
            const f = line.split('\t');
            if (f[0] === 'V') { s.version = f[1]; s.sqlMode = f[2]; s.charset = f[3]; s.collation = f[4]; continue; }
            s.tables.push({ schema: f[0], base: f[1], engine: f[2], bytes: +f[3], rows: +f[4] });
            s.bytes += +f[3];
        }
        s.missing = bases.filter((b) => !s.tables.some((t) => t.schema === b.schema && t.base === b.base)).length;
        out.servers[server] = s;
    }
    out.bytes = Object.values(out.servers).reduce((a, s) => a + s.bytes, 0);
    fs.writeFileSync(path.join(o.out, 'sizes.json'), JSON.stringify(out, null, 1));
    for (const [server, s] of Object.entries(out.servers))
        process.stdout.write(`${server}: таблиц ${s.tables.length} (нет ${s.missing}), ${(s.bytes / 2 ** 30).toFixed(2)} ГБ, ${s.version}, sql_mode=${s.sqlMode}\n`);
    process.stdout.write(`всего ${(out.bytes / 2 ** 30).toFixed(2)} ГБ\n`);
    return out;
}

function dumpOne(o, server, t) {
    const dir = path.join(o.out, 'dump', tagOf(server));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${t.schema}.${t.base}.sql.gz`);
    if (fs.existsSync(file) && fs.statSync(file).size > 0) return Promise.resolve('есть');
    const cmd = `${WAIT(o.loadMax)}; set -o pipefail; G=; mysqldump --help 2>/dev/null | grep -q set-gtid-purged && G=--set-gtid-purged=OFF; mysqldump $G --single-transaction --quick --skip-triggers --no-tablespaces --skip-add-locks --default-character-set=utf8mb4 ${ident(t.schema)} ${ident(t.base)} | gzip -c`;
    return new Promise((resolve, reject) => {
        const tmp = file + '.part';
        const ws = fs.createWriteStream(tmp);
        const p = spawn('ssh', ['-o', 'ConnectTimeout=15', sshOf(server), cmd], { stdio: ['ignore', 'pipe', 'inherit'] });
        p.stdout.pipe(ws);
        // Конец — когда закрылись и ssh, и файл (в любом порядке)
        const code = new Promise((r) => p.on('close', r));
        const written = new Promise((r) => ws.on('close', r));
        Promise.all([code, written]).then(([c]) => {
            if (c !== 0) { fs.rmSync(tmp, { force: true }); reject(new Error(`дамп ${t.schema}.${t.base}: код ${c}`)); }
            else { fs.renameSync(tmp, file); resolve(fs.statSync(file).size); }
        });
    });
}

const inCorpus = (corpus) => { const k = new Set(corpus.bases.map((b) => `${b.server}|${b.schema}|${b.base}`)); return (server, t) => k.has(`${server}|${t.schema}|${t.base}`); };

async function dump(o, corpus) {
    const sz = fs.existsSync(path.join(o.out, 'sizes.json')) ? JSON.parse(fs.readFileSync(path.join(o.out, 'sizes.json'), 'utf8')) : sizes(o, corpus);
    const want = inCorpus(corpus);
    const jobs = [];
    for (const [server, s] of Object.entries(sz.servers)) for (const t of s.tables) if (want(server, t)) jobs.push([server, t]);
    const bytes = jobs.reduce((a, [, t]) => a + t.bytes, 0);
    process.stdout.write(`к выгрузке: баз ${jobs.length}, ${(bytes / 2 ** 30).toFixed(2)} ГБ\n`);
    if (bytes > o.maxGb * 2 ** 30) {
        process.stderr.write(`суммарно ${(bytes / 2 ** 30).toFixed(2)} ГБ > ${o.maxGb} ГБ — выгрузка не начата\n`);
        process.exit(3);
    }
    let i = 0, done = 0, fail = 0;
    async function worker() {
        while (i < jobs.length) {
            const [server, t] = jobs[i++];
            try { const r = await dumpOne(o, server, t); done++; process.stdout.write(`[${done + fail}/${jobs.length}] ${tagOf(server)} ${t.schema}.${t.base}: ${r}\n`); }
            catch (e) { fail++; process.stderr.write(e.message + '\n'); }
        }
    }
    await Promise.all(Array.from({ length: o.threads }, worker));
    process.stdout.write(`выгружено ${done}, ошибок ${fail}\n`);
    if (fail) process.exitCode = 1;
}

// Часть корпуса по серверам и размеру баз
function subset(o, corpus) {
    const sz = JSON.parse(fs.readFileSync(path.join(o.out, 'sizes.json'), 'utf8'));
    const size = {};
    for (const [server, s] of Object.entries(sz.servers)) for (const t of s.tables) size[`${server}|${t.schema}|${t.base}`] = t.bytes;
    const ok = (x) => (!o.servers || o.servers.includes(tagOf(x.server)))
        && (o.maxTableGb === undefined || (size[`${x.server}|${x.schema}|${x.base}`] || 0) <= o.maxTableGb * 2 ** 30);
    const out = Object.assign({}, corpus, { bases: corpus.bases.filter(ok), queries: corpus.queries.filter(ok),
        subset: { servers: o.servers || null, maxTableGb: o.maxTableGb === undefined ? null : o.maxTableGb, from: corpus.queries.length } });
    out.servers = [...new Set(out.bases.map((b) => b.server))];
    fs.writeFileSync(o.to, JSON.stringify(out, null, 1));
    const gb = out.bases.reduce((a, b) => a + (size[`${b.server}|${b.schema}|${b.base}`] || 0), 0) / 2 ** 30;
    process.stdout.write(`часть корпуса: баз ${out.bases.length}, запросов ${out.queries.length} из ${corpus.queries.length}, ${gb.toFixed(2)} ГБ
`);
}

if (require.main === module) {
    const o = args(process.argv.slice(2));
    fs.mkdirSync(o.out, { recursive: true });
    const corpus = JSON.parse(fs.readFileSync(o.corpus, 'utf8'));
    if (o.cmd === 'sizes') sizes(o, corpus); else if (o.cmd === 'subset') subset(o, corpus); else dump(o, corpus).catch((e) => { console.error(e); process.exit(1); });
}
module.exports = { tagOf, sshOf };
