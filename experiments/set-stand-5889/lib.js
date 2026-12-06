'use strict';
// Общие средства стенда характеризации SET (issue #5889). Тест ходит в ядро по HTTP как клиент
// и сверяет таблицу базы до и после вызова — о тексте index.php тесты ничего не утверждают.
// Окружение задаёт stand.sh: STAND_CORE (main | io), STAND_URL, STAND_DB_CONTAINER, STAND_DB_PASS.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const CORE = process.env.STAND_CORE || '';
const URL_BASE = process.env.STAND_URL || '';
const DB_CONTAINER = process.env.STAND_DB_CONTAINER || 'set5889-db';
const DB_PASS = process.env.STAND_DB_PASS || '';
const DB = 'setlab';
const ADMIN = 'tok5889admin';
const OPER = 'tok5889oper';
// Без стенда (обычный `node --test`, гейт) тесты пропускаются: им нужны контейнеры.
const ENABLED = Boolean(CORE && URL_BASE);
const SEED = fs.readFileSync(path.join(__dirname, 'seed.sql'), 'utf8');

function sqlRun(text) {
  return execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'mariadb', '-uideav', `-p${DB_PASS}`,
    '--default-character-set=utf8mb4', '-N', '-B', '-r', 'ideav'], { input: text, encoding: 'utf8', maxBuffer: 64 << 20 });
}
const q = (v) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;

// ── объявление запроса строками базы ─────────────────────────────────────────────────────────
// report({id, name, params: {EXECUTE: 1, LIMIT: '2', …}, cols: [{f, name, set, from, to, hide,
//   func, formula, alias, sort, ord}]}) → SQL. Колонка № i получает ord = i (или cols[i].ord):
// ord колонки — это и есть «номер колонки», которым ядро ключует состояние SET.
const PARAM = { HREFS: 95, IF_NULL: 113, URL: 97, WHERE: 262, LIMIT: 134, EXECUTE: 228, InTransaction: 291, CreateIfEmpty: 293, LinkCreated: 295 };
const FUNC = { abn_ID: 85, SUM: 86, COUNT: 87, abn_ORD: 88 };
const COL_REQ = { name: 100, formula: 101, from: 102, to: 103, hide: 107, sort: 109, set: 132, alias: 58 };
function report(def) {
  const rows = [[def.id, 1, def.ord || 1, 22, def.name]];
  let n = 0;
  for (const [k, v] of Object.entries(def.params || {})) {
    if (!(k in PARAM)) throw new Error(`неизвестный параметр запроса ${k}`);
    rows.push([def.id + 900 + n, def.id, 100 + n, PARAM[k], v]); n++;
  }
  def.cols.forEach((c, i) => {
    const colId = def.id + (i + 1) * 10;
    rows.push([colId, def.id, c.ord || i + 1, 28, c.f]);
    let k = 1;
    for (const [key, req] of Object.entries(COL_REQ))
      if (c[key] !== undefined) rows.push([colId + k++, colId, k, req, c[key] === true ? 1 : c[key]]);
    if (c.func !== undefined) {
      if (!(c.func in FUNC)) throw new Error(`неизвестная функция колонки ${c.func}`);
      rows.push([colId + k++, colId, k, FUNC[c.func], 104]);
    }
  });
  return `INSERT INTO ${DB} (id, up, ord, t, val) VALUES ${rows.map((r) => `(${r[0]},${r[1]},${r[2]},${r[3]},${q(r[4])})`).join(',')};\n`;
}

// Сид + запросы теста + произвольный SQL одной загрузкой
function reset(...extra) {
  sqlRun(SEED + extra.map((e) => (typeof e === 'string' ? e : report(e))).join('\n'));
}

// ── снимок таблицы и разница ─────────────────────────────────────────────────────────────────
// Служебные строки пользователя (xsrf, активность, токены, счётчик попыток) меняет любой запрос.
const VOLATILE_T = new Set([40, 124, 125, 300, 301]);
function snapshot() {
  const out = sqlRun(`SELECT COALESCE(JSON_ARRAYAGG(JSON_ARRAY(id, up, ord, t, val) ORDER BY id), '[]') FROM ${DB};`);
  const rows = new Map();
  for (const [id, up, ord, t, val] of JSON.parse(out)) if (!VOLATILE_T.has(t)) rows.set(id, { id, up, ord, t, val });
  return rows;
}
const show = (r) => `${r.id}: up=${r.up} ord=${r.ord} t=${r.t} val=${r.val}`;
// Разница снимков — три отсортированных списка строк вида «id: up=… ord=… t=… val=…»
function diff(before, after) {
  const res = { added: [], removed: [], changed: [] };
  for (const [id, r] of after) {
    const b = before.get(id);
    if (!b) res.added.push(show(r));
    else if (show(b) !== show(r)) res.changed.push(`${show(b)} => ${show(r)}`);
  }
  for (const [id, r] of before) if (!after.has(id)) res.removed.push(show(r));
  return res;
}
const NOTHING = { added: [], removed: [], changed: [] };
// Записи, созданные вызовом (id от 9001), получают имена #1, #2, … по возрастанию id — во всех
// полях. Так эталон не зависит от того, сколько служебных строк ядро вставило до них.
function normalize(d) {
  const ids = [...new Set(d.added.map((s) => Number(s.split(':')[0])))].filter((id) => id >= 9001).sort((a, b) => a - b);
  const map = new Map(ids.map((id, i) => [String(id), `#${i + 1}`]));
  const fix = (s) => s.replace(/\b9\d{3}\b/g, (m) => map.get(m) || m);
  return { added: d.added.map(fix), removed: d.removed.map(fix), changed: d.changed.map(fix) };
}
// Вызов fn и разница таблицы вокруг него
async function changes(fn) {
  const before = snapshot();
  const res = await fn();
  return { res, diff: normalize(diff(before, snapshot())) };
}
// Сценарий: сид + запросы теста, один HTTP-вызов, разница таблицы.
//   run([запрос, sql, …], 'report/7000?JSON_KV', {token, form, cookie})
async function run(defs, pathAndQuery = 'report/7000?JSON_KV', opts = {}) {
  reset(...defs);
  return changes(() => call(pathAndQuery, opts));
}
// Разница, в которой перечислено только непустое: {changed: [...]} вместо трёх списков
const only = (d) => Object.assign({ added: [], removed: [], changed: [] }, d);

// ── HTTP ─────────────────────────────────────────────────────────────────────────────────────
// call('report/7000?JSON_KV', {token, form: {...}, cookie: true})
//   token  — ключ пользователя в заголовке X-Authorization (API) или куке (cookie: true, страницы);
//   form   — тело POST (application/x-www-form-urlencoded); без него GET.
async function call(pathAndQuery, opts = {}) {
  const headers = {};
  const token = opts.token === undefined ? ADMIN : opts.token;
  if (token && opts.cookie) headers.Cookie = `idb_${DB}=${token}; ${DB}=${token}`;  // main: idb_<база>, io: <база>
  else if (token) headers['X-Authorization'] = token;
  const init = { method: 'GET', headers, redirect: 'manual' };
  if (opts.form) {
    init.method = 'POST';
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    init.body = new URLSearchParams(opts.form).toString();
  }
  const r = await fetch(`${URL_BASE}/${DB}/${pathAndQuery}`, init);
  const text = await r.text();
  let json;
  try { json = JSON.parse(text); } catch (e) { json = undefined; }
  return { status: r.status, text, json };
}
async function xsrf(token = ADMIN) {
  const r = await call('xsrf?JSON', { token });
  if (!r.json || !r.json._xsrf) throw new Error(`xsrf не получен: ${r.status} ${r.text.slice(0, 200)}`);
  return r.json._xsrf;
}
// Значения одной колонки ответа JSON_KV
const column = (res, name) => (Array.isArray(res.json) ? res.json.map((row) => row[name]) : res.text.slice(0, 300));
// Ожидание по ядру: у ядер разное поколение блока SET, расхождение — отдельным эталоном
const byCore = (expect) => (CORE in expect ? expect[CORE] : expect.main);
// test() стенда: без поднятого стенда — пропуск с подсказкой, как поднять
const { test } = require('node:test');
const stand = (name, fn) => test(name, { skip: ENABLED ? false : 'нужен стенд: bash experiments/set-stand-5889/stand.sh' }, fn);
const EXECUTE = { EXECUTE: 1 };

module.exports = { CORE, ENABLED, DB, ADMIN, OPER, NOTHING, report, reset, snapshot, diff, normalize, changes, run, only, call, xsrf, column, byCore, stand, EXECUTE, sqlRun, q };
