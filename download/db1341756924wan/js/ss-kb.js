/* СвойСтиль · «Стилист»: записи базы → структуры движка ss-engine.js.
   rows(tableId, opt) — как SS.rows: [{id, up, name, f:{колонка: значение}, ref:{колонка: id}}]. */
(function (root) {
  'use strict';
  function yes(v) { return String(v) === '1'; }
  function numOrEmpty(v) { return v === '' || v == null ? '' : +v; }
  /* снимок версии капсулы (колонка «Снимок» — JSON) */
  function snapshot(rec) { try { return JSON.parse(rec.f['Снимок'] || '{}'); } catch (e) { return {}; } }
  function ids(v) { return String(v || '').split(',').filter(Boolean); }
  function names(v) { return String(v || '').split(',').filter(Boolean).map(function (x) { return x.replace(/&comma;/g, ','); }); }
  function month(d) { var m = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(d || ''); return m ? +m[2] : 0; }
  function byUp(list) { var o = {}; list.forEach(function (r) { (o[r.up] = o[r.up] || []).push(r); }); return o; }
  var AX = ['Т', 'К', 'С', 'З', 'О', 'И'];
  function axes(f) { return AX.map(function (a) { return +f[a] || 0; }); }

  function loadKb(rows, S) {
    var all = { 'F_U': '&F_U=0' };
    var keys = ['rule', 'occasion', 'occCity', 'message', 'motif', 'motifStatus', 'climate', 'badWord', 'model', 'variant', 'modelZone', 'impact', 'special'];
    return Promise.all(keys.map(function (k) { return rows(S[k], { extra: all.F_U, limit: 5000 }); })).then(function (res) {
      var d = {}; keys.forEach(function (k, i) { d[k] = res[i]; });
      var kb = { rules: {}, occById: {}, occCity: {}, msgById: {}, motifs: {}, climate: {}, badWords: [], raw: d };
      d.rule.forEach(function (r) {
        var c = r.f['Код правила']; if (!c) return;
        kb.rules[c] = { code: c, id: r.id, on: yes(r.f['Активно']), w: +r.f['Вес'] || 0, level: r.f['Уровень'], status: r.f['Статус правила'], text: r.name, expl: r.f['Объяснение для клиентки'], cat: r.f['Категория'], effect: r.f['Эффект'] };
      });
      d.occasion.forEach(function (r) { kb.occById[r.id] = { id: r.id, name: r.name, fmin: numOrEmpty(r.f['Формальность от']), fmax: numOrEmpty(r.f['Формальность до']), budget: numOrEmpty(r.f['Бюджет открытости']), order: +r.f['Порядок'] || 0 }; });
      d.occCity.forEach(function (r) { (kb.occCity[r.up] = kb.occCity[r.up] || {})[r.ref['Город']] = { f: numOrEmpty(r.f['Формальность']), budget: numOrEmpty(r.f['Бюджет открытости']), note: r.f['Примечание'] }; });
      d.message.forEach(function (r) { kb.msgById[r.id] = { id: r.id, name: r.name, v: axes(r.f) }; });
      var st = {}; d.motifStatus.forEach(function (r) { st[r.id] = yes(r.f['Разрешает пошив']); });
      d.motif.forEach(function (r) { kb.motifs[r.id] = { id: r.id, name: r.name, status: r.f['Статус мотива'], allowed: !!st[r.ref['Статус мотива']], sacral: yes(r.f['Сакральный']), city: r.ref['Город'] }; });
      d.climate.forEach(function (r) { (kb.climate[r.up] = kb.climate[r.up] || []).push({ m: +r.f['Месяц'], tmin: +r.f['Т мин, °C'], tmax: +r.f['Т макс, °C'], rain: +r.f['Осадки, мм'] || 0 }); });
      d.badWord.forEach(function (r) { kb.badWords.push({ word: r.name, repl: r.f['Замена'] }); });
      var vz = byUp(d.variant), zz = byUp(d.modelZone), iz = byUp(d.impact);
      kb.models = d.model.map(function (r) {
        var f = r.f;
        return { id: r.id, name: r.name, kind: f['Вид изделия'], role: f['Роль'], silhouette: f['Силуэт'] || '', fit: f['Облегание'], construction: f['Конструкция'] || '',
          material: f['Материал'], color: f['Цвет'] || '', lab: [numOrEmpty(f['L']), numOrEmpty(f['a']), numOrEmpty(f['b'])], tone: +f['Подтон цвета'] || 0, print: f['Принт'] || 'нет', posPrint: yes(f['Позиционный принт']),
          motif: r.ref['Мотив'] || '', occasions: ids(r.ref['Повода']), formality: +f['Формальность'] || 0, v: axes(f), complexity: +f['Сложность 1–5'] || 3, hours: +f['Норма времени, ч'] || 0,
          minBatch: +f['Мин. партия, шт'] || 0, ateliers: ids(r.ref['Ателье']), atelierNames: names(f['Ателье']), cost: +f['Себестоимость'] || 0, price: +f['Цена'] || 0,
          tmin: numOrEmpty(f['Т мин, °C']), tmax: numOrEmpty(f['Т макс, °C']), photo: f['Фото'], descr: f['Описание'],
          zones: (zz[r.id] || []).map(function (z) { return { zone: z.f['Зона открытости'] || z.name, open: yes(z.f['Открывает']) }; }),
          impacts: (iz[r.id] || []).map(function (z) { return { zone: z.f['Зона фигуры'], goal: z.f['Цель'], level: z.f['Уровень'] }; }),
          variants: (vz[r.id] || []).map(function (v) { return { id: v.id, name: v.name, pattern: v.f['Лекало'], fig: v.f['Тип фигуры'], form: v.f['Форма низа'], special: (v.f['Особое условие'] || '').replace(/&comma;/g, ','), changes: yes(v.f['Меняет посадку']) }; }) };
      });
      return kb;
    });
  }
  /* клиентки группы с подчинёнными сценариями и целями */
  function clients(rows, S, T, ids_) {
    return Promise.all([rows(T.client, { limit: 5000 }), rows(S.scenario, { extra: '&F_U=0', limit: 5000 }), rows(S.clientGoal, { extra: '&F_U=0', limit: 5000 })]).then(function (res) {
      var sc = byUp(res[1]), gl = byUp(res[2]);
      return res[0].filter(function (r) { return !ids_ || ids_.indexOf(r.id) >= 0; }).map(function (r) {
        var f = r.f;
        return { id: r.id, name: r.name, city: r.ref['Город'], fig: f['Тип фигуры'], form: f['Форма низа'], tone: +f['Подтон'] || 0, contrast: +f['Контраст'] || 0,
          like: f['Любимое'], dislike: f['Нелюбимое'], dontTouch: f['Не трогать'], budget: +f['Бюджет на вещь'] || 0, special: names(f['Особые условия']), checked: yes(f['Профиль проверен стилистом']), faceColors: f['Цвета у лица'] || '',
          scenarios: (sc[r.id] || []).map(function (s) { return { occ: s.ref['Повод'], msg: s.ref['Посыл'], share: +s.f['Доля недели, %'] || 0 }; }),
          goals: (gl[r.id] || []).map(function (g) { return { zone: g.f['Зона фигуры'], goal: g.f['Цель'] }; }), rec: r };
      });
    });
  }
  /* капсула: поля + подчинённые; повод берёт значения своего города (раздел 7) */
  function capsule(rec, kids, kb) {
    var f = rec.f, city = rec.ref['Город'];
    var cap = { id: rec.id, name: rec.name, cityId: city, city: f['Город'], month: month(f['Дата выдачи']), date: f['Дата выдачи'], priceMin: +f['Цена от'] || 0, priceMax: +f['Цена до'] || 0,
      K: +f['Вещей, не больше'] || 8, looksPerClient: +f['Образов на клиентку'] || 3, threshold: +f['Порог партии'] || 30, ateliers: ids(rec.ref['Ателье капсулы']), status: f['Статус капсулы'], version: +f['Версия'] || 1,
      scenarios: (kids.capScenario || []).map(function (s) { return { id: s.id, occ: s.ref['Повод'], msg: s.ref['Посыл'] }; }),
      clientIds: (kids.capClient || []).map(function (c) { return c.ref['Клиентка']; }).filter(Boolean) };
    Object.keys(kb.occCity || {}).forEach(function (oid) { var o = kb.occCity[oid][city]; if (o && kb.occById[oid]) {
      if (o.f !== '') { kb.occById[oid].fmin = o.f; kb.occById[oid].fmax = o.f; } if (o.budget !== '') kb.occById[oid].budget = o.budget; } });
    return cap;
  }
  var API = { load: loadKb, clients: clients, capsule: capsule, month: month, names: names, ids: ids, snapshot: snapshot };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.SSKB = API;
})(typeof window !== 'undefined' ? window : globalThis);
