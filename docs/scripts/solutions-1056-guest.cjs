#!/usr/bin/env node
// backlogram#1056: гостевая учётка демо-базы — роль guest (READ на всё: таблицы, файлы,
// структура; клон меню роли 145, у netclub/wfm сервисные пункты добирались из ролей
// «Организатор»/«HR-директор» отдельным прогоном) + пользователь guest: вход без пароля —
// штатный Guest_session ядра (index.php:3707: пользователь guest + роль с именем guest).
// Идемпотентно: роль/гранты/пункты меню/пользователь создаются, только если их нет.
// Токен админа базы — из MySQL: SELECT val FROM <база> WHERE up=<id claude> AND t=125.
//   node guest.mjs --db tracker --token <tok> [--apply] [--proxy http://127.0.0.1:8899] [--roles 145,312]
// --roles: роли-источники меню (по умолчанию 145 — админ); если у админа меню только
// платформенное, добавить роли актёров — пункты сливаются, дубли по имени пропускаются.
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
  // ideav.ru под нагрузкой рвёт соединения («Couldn't connect») — повтор с паузой
  let out;
  for (let a = 0; a < 8; a++) {
    try {
      out = execFileSync('curl', base.concat(args), { encoding: 'utf8', maxBuffer: 1 << 26 });
      if (!/^Couldn.t connect/.test(out)) break;
    } catch (e) { if (a === 7) throw e; }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4000);
  }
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

// меню роли напрямую из таблицы 151 (пункты up=роль, вложенные up=группа) — запасной путь,
// когда отчёт MyRoleMenu возвращает null
function menuFromTable(up) {
  const m = { name: [], href: [], icon: [], menu_up: [], menu_id: [] };
  const walk = rows => Array.isArray(rows) && rows.forEach(r => {
    if (!r.r) return;
    m.name.push(r.r[0]); m.href.push(r.r[1] || ''); m.icon.push(r.r[4] || '');
    m.menu_up.push(String(r.u)); m.menu_id.push(String(r.i));
    if (!r.r[1]) walk(get('object/151/?JSON_OBJ&LIMIT=0,200&F_U=' + r.i));
  });
  walk(get('object/151/?JSON_OBJ&LIMIT=0,200&F_U=' + up));
  return m;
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
  const SRC = String(arg('roles', '145')).split(',').map(x => x.trim()).filter(Boolean);
  const adminMenu = { name: [], href: [], icon: [], menu_up: [], menu_id: [], src: [] };
  for (const rid of SRC) {
    let m = kv(get('report/MyRoleMenu?JSON_KV&FR_RoleID=' + rid));
    if (!m || !m.name) m = menuFromTable(rid); // на части баз (onboard, consol, bankstmt) отчёт через API отдаёт null
    (m.name || []).forEach((n, i) => {
      adminMenu.name.push(n); adminMenu.href.push((m.href || [])[i] || ''); adminMenu.icon.push((m.icon || [])[i] || '');
      adminMenu.menu_up.push(String((m.menu_up || [])[i])); adminMenu.menu_id.push(String((m.menu_id || [])[i])); adminMenu.src.push(rid);
    });
  }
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
  guestMenu = guestMenu || { name: [] };
  if (!(guestMenu.name || []).length && roleId) guestMenu = menuFromTable(roleId);
  // ключ = имя + адрес: сервисный пункт может называться как платформенный («Загрузка» load vs upload в psa)
  const key = (n, h) => n + '|' + (h || '');
  const have = new Set((guestMenu.name || []).map((n, i) => key(n, (guestMenu.href || [])[i])));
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
      const isNested = menuUp !== adminMenu.src[i];
      const parentId = isNested ? created[adminMenu.name[adminIds.indexOf(String(menuUp))]] : roleId;
      if (have.has(key(name, href))) continue;
      have.add(key(name, href));
      if (!parentId) { console.error('нет родителя для «' + name + '» — пропуск'); continue; }
      const r = post('_m_new/151', { up: parentId, t151: name, t153: href, t391: icon });
      created[name] = r && r.obj ? r.obj : (r && r.id);
    }
  } else {
    for (let i = 0; i < names.length; i++) {
      const href = (adminMenu.href || [])[i] || '';
      plan.push('  пункт: ' + names[i] + ' -> ' + (href || '(группа)') + (have.has(key(names[i], href)) ? ' [уже есть]' : ''));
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
