#!/usr/bin/env node
// backlogram#1049: стартовый набор шаблонов процессов (6 шт) в демо-базе tracker.
// Формат шаблона — данные: «Процесс» + «Шаг процесса» (+ WIP-лимит) + «Пункт регламента»
// (контрольные точки) + «Реквизит задачи» + «Значение реквизита» + демо-«Заявка»
// (+ меры профилактики — подчинённые записи). Данные — tracker-bl1049-data-*.json рядом.
// Идемпотентно: всё ищется по имени, создаётся только недостающее; повтор прогона — created: 0.
// Без --apply печатает план и ничего не пишет. Ссылки в формах — по id (плоские ключи t<id>).
//
//   TRACKER_TOKEN=<токен> node docs/scripts/tracker-bl1049.cjs [--apply]
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const BASE = 'https://ideav.ru/tracker';
const TOKEN = process.env.TRACKER_TOKEN || '';
const APPLY = process.argv.includes('--apply');
const TODAY = '01.12.2026';
const ACTOR = 'Орлова Ирина Николаевна';
const T = { // существующие таблицы (id стабильны в базе tracker)
  proc: 470, dept: 471, staff: 472, kind: 473, step: 474, task: 477, rule: 479
};

function die(msg) { console.error('ОШИБКА: ' + msg); process.exit(2); }

function curl(args) {
  const base = ['-s', '--retry', '4', '--retry-all-errors', '-H', 'X-Authorization: ' + TOKEN];
  const out = execFileSync('curl', base.concat(args), { encoding: 'utf8', maxBuffer: 1 << 26 });
  try { return JSON.parse(out); } catch (e) { throw new Error('не JSON: ' + out.slice(0, 300)); }
}
const get = p => curl([BASE + '/' + p]);
let XSRF = '';
function post(p, form) {
  // значения — через файлы: curl на Windows перекодирует кириллицу аргументов в ANSI
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tr1049-'));
  const args = ['-X', 'POST', '--form-string', '_xsrf=' + XSRF];
  Object.entries(form).forEach(([k, v], i) => {
    const f = path.join(dir, 'v' + i);
    fs.writeFileSync(f, String(v), 'utf8');
    args.push('-F', k + '=<' + f);
  });
  let r;
  try { r = curl(args.concat([BASE + '/' + p + (p.indexOf('?') < 0 ? '?JSON=1' : '&JSON=1')])); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
  if (r && r.error) throw new Error(p + ': ' + r.error);
  if (Array.isArray(r) && r[0] && r[0].error) throw new Error(p + ': ' + r[0].error);
  return r;
}
function newId(r) { // id созданной записи из ответа _m_new (форма ответа мягко варьируется)
  if (r == null) return 0;
  if (typeof r === 'number') return r;
  if (r.id != null) return Number(r.id);
  if (r.obj) { if (r.obj.id != null) return Number(r.obj.id); if (r.obj.i != null) return Number(r.obj.i); }
  return 0;
}
const refId = v => (v == null || v === '' ? 0 : Number(String(v).slice(0, String(v).indexOf(':'))));

let META = {}; // имя таблицы → {id, cols: {имя колонки → {id, idx в r-массиве}}}
function loadMeta() {
  META = {};
  for (const t of get('metadata?JSON')) {
    const cols = {};
    (t.reqs || []).forEach((r, i) => { cols[r.val] = { id: Number(r.id), idx: i + 1 }; });
    META[t.val] = { id: Number(t.id), cols };
  }
}
function rows(tableName) { return get('object/' + META[tableName].id + '/?JSON_OBJ&LIMIT=0,3000'); }
function indexByMain(tableName) {
  const m = new Map();
  if (!META[tableName]) return m; // таблицы ещё нет (dry-run до применения схемы)
  for (const r of rows(tableName)) m.set(String(r.r[0]), r);
  return m;
}
function create(tableName, fields, up) { // fields: {[имя колонки или 'main']: значение}; ref-значения — id
  if (!APPLY) return 0;
  const t = META[tableName], form = { up: up || 1 };
  for (const [k, v] of Object.entries(fields)) {
    if (v === '' || v == null) continue;
    form[k === 'main' ? 't' + t.id : 't' + t.cols[k].id] = v;
  }
  const id = newId(post('_m_new/' + t.id, form));
  if (!id) throw new Error(tableName + ': не получил id записи: ' + JSON.stringify(fields).slice(0, 120));
  return id;
}
function skip(label) { console.log('  = ' + label + ': уже есть'); }

function main() {
  if (!TOKEN) die('нужен TRACKER_TOKEN (X-Authorization базы tracker)');
  const dir = __dirname;
  const part1 = JSON.parse(fs.readFileSync(path.join(dir, 'tracker-bl1049-data-1.json'), 'utf8'));
  const part2 = JSON.parse(fs.readFileSync(path.join(dir, 'tracker-bl1049-data-2.json'), 'utf8'));
  const data = {
    kinds: part1.kinds.concat(part2.kinds),
    staff: part2.staff,
    templates: part1.templates.concat(part2.templates)
  };
  XSRF = get('xsrf?JSON=1')._xsrf;
  loadMeta();

  // ── 0. бэкап затрагиваемых таблиц перед применением
  if (APPLY) {
    const bak = {};
    for (const n of ['Процесс', 'Подразделение', 'Сотрудник', 'Вид заявки', 'Шаг процесса', 'Заявка', 'Пункт регламента'])
      bak[n] = rows(n);
    const f = path.join(require('os').homedir(), 'tracker-bak-bl1049-' + TODAY.replace(/\./g, '') + '.json');
    fs.writeFileSync(f, JSON.stringify(bak), 'utf8');
    console.log('бэкап: ' + f);
  }

  // ── 1. схема: две новые таблицы + колонка WIP-лимит + подчинённая «Мера профилактики»
  const schema = { tables: [
    { name: 'Реквизит задачи', type: 'CHARS', unique: true, fields: [
      { name: 'Процесс', ref: 'Процесс', required: true },
      { name: 'Порядок', type: 'SIGNED' },
      { name: 'Тип значения', type: 'CHARS' },
      { name: 'Варианты значений', type: 'MEMO' },
      { name: 'Формула расчёта', type: 'CHARS' },
      { name: 'Зачем', type: 'MEMO' } ] },
    { name: 'Значение реквизита', fields: [
      { name: 'Заявка', ref: 'Заявка', required: true },
      { name: 'Реквизит задачи', ref: 'Реквизит задачи', required: true } ] },
    { name: 'Шаг процесса', fields: [ { name: 'WIP-лимит', type: 'SIGNED' } ] },
    { name: 'Заявка', children: [
      { name: 'Мера профилактики', type: 'CHARS', fields: [ { name: 'Готово', type: 'BOOLEAN' } ] } ] }
  ] };
  console.log((APPLY ? 'применяю' : 'проверяю план') + ' схемы (_d_schema): Реквизит задачи, Значение реквизита, WIP-лимит, Мера профилактики');
  let sres = null;
  if (APPLY) {
    sres = post('_d_schema', { json: JSON.stringify(schema) });
    if (sres.ok === false) die('схема отклонена: ' + JSON.stringify(sres.errors || sres));
    console.log('  created: ' + sres.created + ', existing: ' + (sres.existing || 0) +
      (sres.errors && sres.errors.length ? ', errors: ' + JSON.stringify(sres.errors) : ''));
    loadMeta(); // обновить порядок колонок после появления WIP-лимита
  }
  const RT = META['Реквизит задачи'], VT = META['Значение реквизита'], MP = META['Мера профилактики'];
  if (APPLY && (!RT || !VT || !MP)) die('схема применена, но новых таблиц нет в metadata');
  const vRows = () => (VT ? get('object/' + VT.id + '/?JSON_OBJ&LIMIT=0,3000') : []);

  // ── 2. справочники: виды заявок и сотрудники
  const kinds = indexByMain('Вид заявки');
  for (const k of data.kinds) {
    if (kinds.has(k.n)) { skip('вид заявки «' + k.n + '»'); continue; }
    console.log('  + вид заявки «' + k.n + '»');
    const id = create('Вид заявки', { main: k.n, 'Описание': k.d });
    kinds.set(k.n, { i: id });
  }
  const staff = indexByMain('Сотрудник');
  const depts = indexByMain('Подразделение');
  const staffLogin = fio => { const r = staff.get(fio); return r && String(r.r[META['Сотрудник'].cols['Логин'].idx]); };
  for (const s of data.staff) {
    if (staff.has(s.n)) { skip('сотрудник ' + s.n); continue; }
    const dept = indexByMain('Подразделение').get(s.dept);
    if (!dept) die('нет подразделения «' + s.dept + '»');
    console.log('  + сотрудник ' + s.n + ' (' + s.login + ')');
    const id = create('Сотрудник', { main: s.n, 'Подразделение': dept.i, 'Должность': s.post, 'Логин': s.login });
    staff.set(s.n, { i: id, r: [s.n, String(dept.i) + ':' + s.dept, s.post, s.login] });
  }

  // ── 3. шаблоны
  const procs = indexByMain('Процесс');
  const steps = indexByMain('Шаг процесса');
  const rules = indexByMain('Пункт регламента');
  const reqs = indexByMain('Реквизит задачи');
  const tasks = indexByMain('Заявка');
  let made = { proc: 0, step: 0, rule: 0, req: 0, task: 0, val: 0, child: 0 };

  for (const tpl of data.templates) {
    console.log(tpl.name);
    const kind = kinds.get(tpl.kind); const dept = depts.get(tpl.dept);
    if (!kind || !dept) die(tpl.name + ': нет вида заявки или подразделения');

    let pid;
    if (procs.has(tpl.name)) { pid = procs.get(tpl.name).i; skip('процесс'); }
    else {
      pid = create('Процесс', { main: tpl.name, 'Владелец процесса': tpl.owner, 'Версия спеки': 1, 'Описание': tpl.description });
      procs.set(tpl.name, { i: pid, r: [tpl.name, tpl.owner, '1', tpl.description] });
      made.proc++; console.log('  + процесс' + (pid ? ' #' + pid : ''));
    }

    const stepIds = {};
    for (const st of tpl.steps) {
      if (steps.has(st.n)) {
        const owner = refId(steps.get(st.n).r[META['Шаг процесса'].cols['Процесс'].idx]);
        if (owner !== pid) die('шаг «' + st.n + '» уже занят другим процессом (#' + owner + ')');
        stepIds[st.n] = steps.get(st.n).i; skip('шаг «' + st.n + '»'); continue;
      }
      const id = create('Шаг процесса', { main: st.n, 'Процесс': pid, 'Вид шага': st.kind,
        'Порядок шага': st.ord, 'Стартовый шаг': st.start ? 1 : '', 'Подразделение': dept.i,
        'WIP-лимит': st.wip || '', 'Шаг введён': TODAY, 'Кто ввёл шаг': ACTOR });
      stepIds[st.n] = id; steps.set(st.n, { i: id, r: [st.n, '', String(pid) + ':' + tpl.name, st.kind, String(st.ord), st.start ? '1' : ''] });
      made.step++; console.log('  + шаг «' + st.n + '»' + (st.wip ? ' (WIP ' + st.wip + ')' : ''));
    }

    for (const ru of tpl.rules) {
      if (rules.has(ru.n)) { skip('регламент «' + ru.n + '»'); continue; }
      create('Пункт регламента', { main: ru.n, 'Шаг процесса': stepIds[ru.step], 'Рекомендуемый шаг': ru.next, 'Текст пункта': ru.text });
      made.rule++; console.log('  + регламент «' + ru.n + '»');
    }

    const reqIds = {};
    for (const fl of tpl.fields) {
      if (reqs.has(fl.n)) { reqIds[fl.n] = reqs.get(fl.n).i; skip('реквизит «' + fl.n + '»'); continue; }
      reqIds[fl.n] = create('Реквизит задачи', { main: fl.n, 'Процесс': pid, 'Порядок': fl.ord,
        'Тип значения': fl.type, 'Варианты значений': fl.values || '', 'Формула расчёта': fl.formula || '', 'Зачем': fl.why || '' });
      made.req++; console.log('  + реквизит «' + fl.n + '» (' + fl.type + ')');
    }

    const valIndex = new Map(); // taskId → Map(reqId → row)
    for (const v of vRows()) {
      const z = refId(v.r[VT.cols['Заявка'].idx]);
      if (!valIndex.has(z)) valIndex.set(z, new Map());
      valIndex.get(z).set(refId(v.r[VT.cols['Реквизит задачи'].idx]), v);
    }

    for (const tk of tpl.tasks) {
      let tid;
      if (tasks.has(tk.code)) { tid = tasks.get(tk.code).i; skip('заявка ' + tk.code); }
      else {
        const asg = staff.get(tk.assignee);
        if (!asg) die(tpl.name + ': нет сотрудника «' + tk.assignee + '»');
        tid = create('Заявка', { main: tk.code, 'Суть заявки': tk.title, 'Вид заявки': kind.i,
          'Подразделение': dept.i, 'Инициатор': tk.initiator, 'Шаг процесса': stepIds[tk.step],
          'Сотрудник': asg.i, 'Логин исполнителя': staffLogin(tk.assignee) || '',
          'Поступила': tk.received, 'Срок': tk.due, 'В шаге с': tk.inStep });
        tasks.set(tk.code, { i: tid, r: [tk.code] });
        made.task++; console.log('  + заявка ' + tk.code + ' «' + tk.title + '» → «' + tk.step + '»');
      }
      for (const [fn, fv] of Object.entries(tk.values || {})) {
        if (!fv) continue;
        const rid = reqIds[fn];
        if (!(fn in reqIds)) die(tpl.name + ': значение по неизвестному реквизиту «' + fn + '»');
        const ex = valIndex.get(tid) && valIndex.get(tid).get(rid);
        if (ex && String(ex.r[0]) === String(fv)) continue;
        if (ex) { if (APPLY) post('_m_set/' + ex.i, { ['t' + VT.id]: fv }); console.log('  ~ значение «' + fn + '»: ' + ex.r[0] + ' → ' + fv); }
        else { create('Значение реквизита', { main: fv, 'Заявка': tid, 'Реквизит задачи': rid }); console.log('  + значение «' + fn + '» = ' + fv); }
        made.val++;
      }
      const have = (valIndex.get(tid) || new Map()).size;
      if (!have && !APPLY) console.log('  ! у ' + tk.code + ' пока нет значений реквизитов');
      for (const ch of tk.children || []) {
        const kids = (APPLY && MP) ? get('object/' + MP.id + '/?JSON_OBJ&F_U=' + tid + '&LIMIT=0,100') : [];
        if (kids.some(k => String(k.r[0]) === ch.n)) { skip('мера «' + ch.n + '»'); continue; }
        create('Мера профилактики', { main: ch.n, 'Готово': ch.done ? 1 : '' }, tid);
        made.child++; console.log('  + мера «' + ch.n + '»');
      }
    }
  }

  console.log('\n' + (APPLY ? 'создано' : 'к созданию') + ': процессов ' + made.proc + ', шагов ' + made.step +
    ', пунктов регламента ' + made.rule + ', реквизитов ' + made.req + ', заявок ' + made.task +
    ', значений ' + made.val + ', мер ' + made.child);

  if (!APPLY) { console.log('dry-run: ничего не записано'); return; }

  // ── 4. проверка чтением: каждый шаг принадлежит своему процессу, у каждой заявки есть значения
  const steps2 = rows('Шаг процесса');
  const valCount = new Map(); // id заявки → число значений реквизитов
  for (const v of vRows()) {
    const z = refId(v.r[VT.cols['Заявка'].idx]);
    valCount.set(z, (valCount.get(z) || 0) + 1);
  }
  let bad = 0;
  for (const tpl of data.templates) {
    const pid = procs.get(tpl.name).i;
    const mine = new Set(tpl.steps.map(s => s.n));
    for (const s of steps2) {
      if (!mine.has(String(s.r[0]))) continue;
      if (refId(s.r[META['Шаг процесса'].cols['Процесс'].idx]) !== pid) { console.log('  ! шаг «' + s.r[0] + '» смотрит не на свой процесс'); bad++; }
    }
    for (const tk of tpl.tasks) {
      const t = tasks.get(tk.code);
      if (!valCount.get(t.i)) { console.log('  ! у заявки ' + tk.code + ' нет значений реквизитов'); bad++; }
    }
  }
  console.log(bad ? 'ПРОВЕРКА: ' + bad + ' расхождений' : 'ПРОВЕРКА: расхождений нет');
  if (bad) process.exit(3);
}
main();
