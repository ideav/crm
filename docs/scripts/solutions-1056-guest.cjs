#!/usr/bin/env node
// backlogram#1056: гостевая учётка демо-базы — роль guest (READ на всё: таблицы, файлы,
// структура; клон меню роли 145, у netclub/wfm сервисные пункты добирались из ролей
// «Организатор»/«HR-директор» отдельным прогоном) + пользователь guest: вход без пароля —
// штатный Guest_session ядра (index.php:3707: пользователь guest + роль с именем guest).
// Идемпотентно: роль/гранты/пункты меню/пользователь создаются, только если их нет.
// Токен админа базы — из MySQL: SELECT val FROM <база> WHERE up=<id claude> AND t=125.
//   node guest.mjs --db tracker --token <tok> [--apply] [--proxy http://127.0.0.1:8899]
// Без --apply печатает план и ничего не пишет.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function arg(name, def) { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : def; }
const APPLY = process.argv.includes('--apply');
const BASE = 'https://ideav.ru/' + arg('db');
const TOKEN = arg('token');
const px = process.argv.indexOf('--proxy');
const PROXY = px > 0 ? process.argv[px + 1] : '';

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g1056-'));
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

async function main() {
  XSRF = get('xsrf?JSON=1')._xsrf;
  const db = arg('db');
  const plan = [];

  // 1. реквизит «Роль» таблицы пользователей (id свой у каждой базы)
  const meta18 = get('metadata/18?JSON=1');
  const roleReq = (meta18.reqs || []).find(r => r.val === 'Роль');
  if (!roleReq) throw new Error('в таблице Пользователь нет реквизита «Роль»');
  plan.push('реквизит Роль: id=' + roleReq.id + ' (ref ' + roleReq.ref_id + ')');

  // 2. роль guest + гранты одним вызовом схемы (термин находится по имени, идемпотентно)
  const schema = { roles: [{ name: 'guest', description: 'Гостевой демо-доступ: просмотр всех рабочих мест и таблиц, без правки (backlogram#1056)', grants: [
    { object: 'all', level: 'READ' },
    { object: 'files', level: 'READ' },
    { object: 'types', level: 'READ' },
  ] }] };
  const existingRoles = get('object/42/?JSON_OBJ&NAMED&LIMIT=0,500');
  const hadRole = existingRoles.some(r => String(r[meta18.val ? (existingRoles.__main || '') : ''] || '') === 'guest' || r.__name === 'guest' || (r.Name === 'guest') || (r['Роль'] === 'guest') || Object.values(r).includes('guest'));
  plan.push('роль guest: ' + (hadRole ? 'уже есть (гранты _d_schema обновит)' : 'создастся с грантами READ all/files/types'));
  let roleId;
  if (hadRole) {
    roleId = existingRoles.find(r => Object.values(r).includes('guest')).id;
  }
  if (APPLY) {
    const res = post('_d_schema', { json: JSON.stringify(schema) });
    if (res && res.error) throw new Error('_d_schema: ' + JSON.stringify(res.error));
    const after = get('object/42/?JSON_OBJ&NAMED&LIMIT=0,500');
    const row = after.find(r => Object.values(r).includes('guest'));
    if (!row) throw new Error('роль guest не найдена после _d_schema');
    roleId = row.id;
  }
  plan.push('roleId=' + (roleId || '(создастся при --apply)'));

  // 3. меню: клонировать пункты роли админа (145) под роль guest
  const kv = x => Array.isArray(x)
    ? (x.length ? Object.keys(x[0]).reduce((a, k) => (a[k] = x.map(r => r[k]), a), {}) : { name: [] })
    : x;
  const adminMenu = kv(get('report/MyRoleMenu?JSON_KV&FR_RoleID=145'));
  // меню роли гостя честнее смотреть гостевой сессией: под админом FR_RoleID теряет вложенные пункты
  let guestMenu = { name: [] };
  if (roleId) {
    try {
      const gs = curl([BASE + '/xsrf?JSON=1']);
      if (gs && gs.user === 'guest' && gs.token) {
        const gTok = gs.token;
        guestMenu = kv(curl(['-H', 'X-Authorization: ' + gTok, BASE + '/report/MyRoleMenu?JSON_KV']));
      } else {
        guestMenu = kv(get('report/MyRoleMenu?JSON_KV&FR_RoleID=' + roleId));
      }
    } catch (e) { guestMenu = kv(get('report/MyRoleMenu?JSON_KV&FR_RoleID=' + roleId)); }
  }
  const have = new Set((guestMenu.name || []).map(n => n));
  const names = adminMenu.name || [];
  plan.push('меню админа: ' + names.length + ' п., у гостя сейчас: ' + have.size);
  const created = {}; // имя -> id пункта у гостя (новый или существующий)
  (guestMenu.name || []).forEach((n, i) => { created[n] = (guestMenu.menu_id || [])[i]; });
  if (APPLY) {
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      const href = (adminMenu.href || [])[i] || '';
      const icon = (adminMenu.icon || [])[i] || '';
      const menuUp = (adminMenu.menu_up || [])[i];
      const adminIds = adminMenu.menu_id || [];
      // группа (href пуст) или пункт верхнего уровня (up=145): up = guestRole; вложенный — up = созданная группа
      const isNested = menuUp !== '145';
      const parentId = isNested ? created[adminMenu.name[adminIds.indexOf(String(menuUp))]] : roleId;
      if (have.has(name)) continue;
      if (!parentId) { console.error('нет родителя для «' + name + '» — пропуск'); continue; }
      const r = post('_m_new/151', { up: parentId, t151: name, t153: href, t391: icon });
      created[name] = r && r.obj ? r.obj : (r && r.id);
    }
  } else {
    for (let i = 0; i < names.length; i++) {
      const href = (adminMenu.href || [])[i] || '';
      plan.push('  пункт: ' + names[i] + ' -> ' + (href || '(группа)') + (have.has(names[i]) ? ' [уже есть]' : ''));
    }
  }

  // 4. пользователь guest с ролью guest
  const users = get('object/18/?JSON_OBJ&NAMED&LIMIT=0,500');
  const guestUser = users.find(r => Object.values(r).includes('guest'));
  if (guestUser) {
    plan.push('пользователь guest: уже есть (id=' + guestUser.id + ')');
  } else {
    plan.push('пользователь guest: создастся с ролью guest');
    if (APPLY) post('_m_new/18', { up: 1, t18: 'guest', ['t' + roleReq.id]: roleId });
  }

  console.log('== ' + db + ' ' + (APPLY ? 'APPLY' : 'DRY-RUN') + ' ==');
  console.log(plan.join('\n'));
}

main().catch(e => { console.error(e.message); process.exit(1); });
