#!/usr/bin/env node
// backlogram#1057: карточки СЭД (bl#1043) и «Закупки и запасы» (bl#1044) портала «Решения».
// Записи 1481 и 1496 были созданы в базе без исходника в репо и без отраслей / «Надстройка над»,
// из-за чего фильтры каталога их не находили. Исходник теперь — solutions-bl1057-cards.json рядом.
// Скрипт сверяет запись с JSON и пишет только отличия (ссылки — id, мульти-ссылки — id через запятую).
// Без --apply печатает БЫЛО → СТАЛО и ничего не пишет; повторный запуск после --apply = 0.
//
//   SOL_TOKEN=<токен> node docs/scripts/solutions-bl1057.cjs [--apply]
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const BASE = 'https://ideav.ru/solutions';
const TOKEN = process.env.SOL_TOKEN || '';
const APPLY = process.argv.includes('--apply');
const TABLE = 472; // «Решение»

function curl(args) {
  const out = execFileSync('curl', ['-s', '--retry', '4', '--retry-all-errors', '-H', 'X-Authorization: ' + TOKEN].concat(args),
    { encoding: 'utf8', maxBuffer: 1 << 26 });
  try { return JSON.parse(out); } catch (e) { throw new Error('не JSON: ' + out.slice(0, 300)); }
}
const get = p => curl([BASE + '/' + p]);
function post(p, xsrf, form) {
  // значения — через файлы (-F k=<файл): curl на Windows перекодирует кириллицу аргументов в ANSI
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl1057-'));
  const args = ['-X', 'POST', '--form-string', '_xsrf=' + xsrf];
  Object.entries(form).forEach(([k, v], i) => {
    const f = path.join(dir, 'v' + i);
    fs.writeFileSync(f, String(v), 'utf8');
    args.push('-F', k + '=<' + f);
  });
  let r;
  try { r = curl(args.concat([BASE + '/' + p + '?JSON=1'])); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  if (Array.isArray(r) && r[0] && r[0].error) throw new Error(p + ': ' + r[0].error);
  return r;
}

const lines = a => (a || []).join('\n');
const numStr = v => (v === '' || v == null ? '' : String(Number(v)));
const ids = v => (Array.isArray(v) ? v : v ? [v] : []).map(x => Number(x.id)).sort((a, b) => a - b).join(',');
const norm = s => String(s == null ? '' : s).split('\n').map(x => x.trim()).filter(Boolean).join('\n');

function want(c) {
  return {
    'Решение': c.title, 'Кратко': c.short, 'Боль': c.pain, 'Что умеет': lines(c.features), 'Как переезжаем': lines(c.steps),
    'Категория': String(c.category_id), 'Отрасль': c.industry_ids.slice().sort((a, b) => a - b).join(','),
    'Надстройка над': c.platform_ids.slice().sort((a, b) => a - b).join(','),
    'Наборные блоки': lines(c.blocks), 'Идеи кастомизации': lines(c.ideas),
    'Цена от': numStr(c.price_from), 'Цена до': numStr(c.price_to), 'Срок': c.term,
    'Цены конкурентов': lines(c.competitors), 'Картинка': c.image, 'Источник изображения': c.credit
  };
}
const REF = new Set(['Категория', 'Отрасль', 'Надстройка над']);

function main() {
  if (!TOKEN) throw new Error('нужен SOL_TOKEN');
  const cards = JSON.parse(fs.readFileSync(path.join(__dirname, 'solutions-bl1057-cards.json'), 'utf8'));
  const xsrf = get('xsrf?JSON=1')._xsrf;
  const colId = {};
  for (const r of get('metadata/' + TABLE + '?JSON=1').reqs) colId[r.val] = r.id;
  // ссылочные колонки в метаданных названы именем справочника, поэтому их id заданы явно
  Object.assign(colId, { 'Решение': TABLE, 'Кратко': 477, 'Боль': 479, 'Что умеет': 481, 'Как переезжаем': 483,
    'Категория': 485, 'Отрасль': 487, 'Надстройка над': 489 });
  const rows = get('object/' + TABLE + '/?JSON_OBJ&NAMED&LIMIT=0,500');
  let changed = 0;
  for (const c of cards) {
    const row = rows.find(r => Number(r.id) === c.id);
    if (!row || row['Адрес'] !== c.slug) throw new Error('нет записи ' + c.id + ' с адресом ' + c.slug);
    const set = {};
    for (const [k, v] of Object.entries(want(c))) {
      if (!colId[k]) throw new Error('нет колонки «' + k + '»');
      const was = REF.has(k) ? ids(row[k]) : k.startsWith('Цена') ? numStr(row[k]) : norm(row[k]);
      if (was === (REF.has(k) ? v : norm(v))) continue;
      set['t' + colId[k]] = v;
      console.log('#' + c.issue + ' ' + c.slug + ' ' + k + ': ' + JSON.stringify(was).slice(0, 70) + ' → ' + JSON.stringify(v).slice(0, 70));
    }
    if (!Object.keys(set).length) continue;
    changed++;
    if (APPLY) post('_m_set/' + c.id, xsrf, set);
  }
  console.log((APPLY ? 'записано' : 'к записи') + ': ' + changed);
}
main();
