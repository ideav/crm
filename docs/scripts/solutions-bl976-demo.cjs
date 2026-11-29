#!/usr/bin/env node
// backlogram#976: на карточках портала «Решения» — блок «Демо»: кнопка «Открыть демо» на демо-базу
// и 1–2 демо-учётки. Данные — solutions-bl976-demo.json рядом: логины и роли, БЕЗ ПАРОЛЕЙ
// (репозиторий публичный). Пароли подставляются на этапе применения из локальных файлов
// <pw-dir>/<база>.txt (строки вида «логин / пароль — роль»); файлы паролей в репозиторий не класть.
// Идемпотентно: колонка «Демо учётки» создаётся, если её нет; поля пишутся, только если отличаются.
// Без --apply печатает БЫЛО/СТАЛО и ничего не пишет.
//
//   SOL_TOKEN=<токен> node docs/scripts/solutions-bl976-demo.cjs [--apply]
//     [--pw-dir C:/Users/Al/demo-accounts] [--proxy http://127.0.0.1:8899]
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const BASE = 'https://ideav.ru/solutions';
const TOKEN = process.env.SOL_TOKEN || '';
const APPLY = process.argv.includes('--apply');
const pi = process.argv.indexOf('--pw-dir');
const PW_DIR = pi > 0 ? process.argv[pi + 1] : path.join(os.homedir(), 'demo-accounts');
const px = process.argv.indexOf('--proxy');
const PROXY = px > 0 ? process.argv[px + 1] : '';
const TABLE = 472; // «Решение»
const ACC_COL = 'Демо учётки'; // MEMO, создаётся при отсутствии; «Демо ссылка» уже есть в базе

function curl(args) {
  const base = ['-s', '--retry', '4', '--retry-all-errors', '-H', 'X-Authorization: ' + TOKEN];
  if (PROXY) base.push('-x', PROXY);
  const out = execFileSync('curl', base.concat(args), { encoding: 'utf8', maxBuffer: 1 << 26 });
  try { return JSON.parse(out); } catch (e) { throw new Error('не JSON: ' + out.slice(0, 300)); }
}
const get = p => curl([BASE + '/' + p]);
let XSRF = '';
function post(p, form) {
  // значения — через файлы (-F k=<файл>): curl на Windows перекодирует кириллицу аргументов в ANSI
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'sl976-'));
  const args = ['-X', 'POST', '--form-string', '_xsrf=' + XSRF];
  Object.entries(form).forEach(([k, v], i) => {
    const f = path.join(dir, 'v' + i);
    fs.writeFileSync(f, String(v), 'utf8');
    args.push('-F', k + '=<' + f);
  });
  let r;
  try { r = curl(args.concat([BASE + '/' + p + (p.indexOf('?') < 0 ? '?JSON=1' : '&JSON=1')])); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
  if (Array.isArray(r) && r[0] && r[0].error) throw new Error(p + ': ' + r[0].error);
  return r;
}

// «логин / пароль — роль (Фамилия И. О.)» → {логин: пароль}; у mdc разделитель « | »
function readPasswords(dir, db) {
  const f = path.join(dir, db + '.txt');
  let txt;
  try { txt = fs.readFileSync(f, 'utf8'); }
  catch (e) { throw new Error('нет файла паролей ' + f); }
  const map = {};
  for (const raw of txt.split(/\r?\n/)) {
    const l = raw.trim();
    if (!l || l[0] === '#') continue;
    const sep = l.includes(' / ') ? ' / ' : (l.includes(' | ') ? ' | ' : '');
    if (!sep) continue;
    const i = l.indexOf(sep);
    const login = l.slice(0, i).trim();
    const pass = l.slice(i + sep.length).trim().split(/\s+(?:—|-|\||\()/)[0].split(/\s+/)[0].trim();
    if (login && pass) map[login] = pass;
  }
  return map;
}

function main() {
  if (!TOKEN) throw new Error('нужен SOL_TOKEN');
  const cards = JSON.parse(fs.readFileSync(path.join(__dirname, 'solutions-bl976-demo.json'), 'utf8'));
  XSRF = get('xsrf?JSON=1')._xsrf;

  // 1. колонка учёток
  const meta = get('metadata/' + TABLE + '?JSON=1');
  const colId = {};
  for (const r of meta.reqs) colId[r.val] = r.id;
  if (!colId[ACC_COL]) {
    console.log((APPLY ? 'создаю' : 'создам') + ' колонку: ' + ACC_COL + ' тип 12');
    if (APPLY) colId[ACC_COL] = post('_d_req/' + TABLE, { t: post('_d_new', { t: 12, val: ACC_COL }).obj }).id;
  }

  // 2. учётки с паролями из локальных файлов — все проверить ДО первой записи
  const pw = {};
  const missing = [];
  for (const c of cards) {
    if (!c.accounts.length) continue;
    if (!pw[c.db]) pw[c.db] = readPasswords(PW_DIR, c.db);
    for (const a of c.accounts) {
      if (!pw[c.db][a.login]) missing.push(c.slug + ': ' + a.login + ' (файл ' + c.db + '.txt)');
    }
  }
  if (missing.length) throw new Error('в файлах паролей нет логинов:\n  ' + missing.join('\n  '));

  // 3. записи по адресу карточки
  const rows = get('object/' + TABLE + '/?JSON_OBJ&NAMED&LIMIT=0,500');
  const bySlug = new Map(rows.map(r => [String(r['Адрес'] || ''), r]));
  let changed = 0;
  for (const c of cards) {
    const row = bySlug.get(c.slug);
    if (!row) { console.log(c.slug + ': записи с адресом «' + c.slug + '» нет — пропуск'); continue; }
    const lines = c.accounts.map(a => a.login + ' / ' + pw[c.db][a.login] + ' — ' + a.role);
    const want = { 'Демо ссылка': c.url, 'Демо учётки': lines.join('\n') };
    // демо-база готова — флаг «Демо скоро» снять, иначе шапка покажет «Демо скоро», а блок «Демо» скроется
    if (colId['Демо скоро']) want['Демо скоро'] = '';
    const set = {};
    for (const [k, v] of Object.entries(want)) {
      const was = row[k] == null ? '' : String(row[k]);
      if (was === v) continue;
      if (!colId[k]) {
        if (APPLY) throw new Error('в базе нет колонки «' + k + '»');
        console.log('[' + c.slug + '] ' + k + ': (колонка будет создана при --apply)');
        continue;
      }
      set['t' + colId[k]] = v;
      console.log('[' + c.slug + ' #' + row.id + '] ' + k + '\n  БЫЛО: ' + JSON.stringify(was) + '\n  СТАЛО: ' + JSON.stringify(v) +
        (k === ACC_COL ? '\n    ' + v.split('\n').join('\n    ') : ''));
    }
    if (!Object.keys(set).length) continue;
    changed++;
    if (APPLY) post('_m_set/' + row.id, set);
  }
  console.log('\n' + (APPLY ? 'записано' : 'к записи') + ': ' + changed + ' решений');
}
module.exports = { readPasswords };
if (require.main === module) main();
