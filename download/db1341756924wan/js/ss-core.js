/* СвойСтиль — общее ядро рабочих мест: API, метаданные, формы, таблицы, тосты */
(function () {
  'use strict';
  var rootEl = document.getElementById('ss-root');
  var ds = rootEl ? rootEl.dataset : {};
  var CFG = { db: ds.db, xsrf: ds.xsrf, grants: ds.grants, user: ds.user, userId: ds.uid, role: ds.role };
  var DB = CFG.db;
  var grants = {};
  try { grants = JSON.parse(atob(CFG.grants || '') || '{}') || {}; } catch (e) { grants = {}; }
  var metaCache = {}, rowsCache = {};

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function el(html) { var d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstChild; }

  /* ---------- API ---------- */
  function apiGet(path) {
    return fetch('/' + DB + '/' + path, { credentials: 'same-origin' }).then(function (r) {
      return r.text().then(function (t) {
        var j; try { j = JSON.parse(t); } catch (e) { j = null; }
        if (!r.ok) {
          var msg = (j && j[0] && j[0].error) || ('HTTP ' + r.status);
          var err = new Error(msg); err.status = r.status; throw err;
        }
        return j;
      });
    });
  }
  function apiPost(path, fields) {
    var body = new URLSearchParams();
    body.set('_xsrf', CFG.xsrf);
    Object.keys(fields || {}).forEach(function (k) {
      var v = fields[k];
      if (v === undefined || v === null) return;
      body.set(k, v);
    });
    var url = '/' + DB + '/' + path + (path.indexOf('?') >= 0 ? '&' : '?') + 'JSON=1';
    return fetch(url, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString()
    }).then(function (r) {
      return r.text().then(function (t) {
        var j; try { j = JSON.parse(t); } catch (e) { j = { raw: t }; }
        var e1 = Array.isArray(j) && j[0] && j[0].error;
        if (!r.ok || e1 || (j && j.error)) throw new Error(e1 || (j && j.error) || ('HTTP ' + r.status));
        return j;
      });
    });
  }

  /* ---------- метаданные и записи ---------- */
  function meta(tableId) {
    if (metaCache[tableId]) return Promise.resolve(metaCache[tableId]);
    return apiGet('metadata/' + tableId + '?JSON=1').then(function (m) {
      if (Array.isArray(m)) m = m[0];
      m.reqs = (m.reqs || []).map(function (q) {
        var a = q.attrs || q.field_attrs || {};
        if (typeof a === 'string') { try { a = JSON.parse(a); } catch (e) { a = {}; } }
        q.name = (a && a.alias) || q.alias || q.val;
        return q;
      });
      metaCache[tableId] = m;
      return m;
    });
  }
  function parseRef(v) {
    if (v == null || v === '') return { id: '', val: '' };
    var s = String(v), i = s.indexOf(':');
    if (i > 0 && /^[\d,]+$/.test(s.slice(0, i))) return { id: s.slice(0, i), val: s.slice(i + 1) };
    return { id: '', val: s };
  }
  /* rows(tableId, {parent, limit}) -> [{id, up, name, f: {имя колонки: значение}, ref: {имя: id}}] */
  function rows(tableId, opt) {
    opt = opt || {};
    var q = 'object/' + tableId + '/?JSON_OBJ&LIMIT=0,' + (opt.limit || 2000) + (opt.parent ? '&F_U=' + opt.parent : '') + (opt.extra || '');
    return Promise.all([meta(tableId), apiGet(q)]).then(function (res) {
      var m = res[0], data = Array.isArray(res[1]) ? res[1] : [];
      return data.map(function (o) {
        var rec = { id: String(o.i), up: String(o.u), name: o.r[0], f: {}, ref: {}, raw: o.r };
        m.reqs.forEach(function (q, idx) {
          var v = o.r[idx + 1];
          if (q.ref) { var p = parseRef(v); rec.f[q.name] = p.val; rec.ref[q.name] = p.id; }
          else rec.f[q.name] = v == null ? '' : v;
        });
        return rec;
      });
    });
  }
  function rowsCached(tableId) {
    if (!rowsCache[tableId]) rowsCache[tableId] = rows(tableId).catch(function () { return []; });
    return rowsCache[tableId];
  }
  function reqId(m, name) { var q = reqByName(m, name); return q ? q.id : null; }
  function reqByName(m, name) {
    for (var i = 0; i < m.reqs.length; i++) if (m.reqs[i].name === name) return m.reqs[i];
    return null;
  }
  /* fields по именам колонок -> t{reqId} */
  function toT(m, fields) {
    var out = {};
    Object.keys(fields).forEach(function (k) {
      if (k === '__name') { out['t' + m.id] = fields[k]; return; }
      var q = reqByName(m, k);
      if (!q) { console.warn('СвойСтиль: нет колонки', k, 'в', m.val); return; }
      out['t' + q.id] = fields[k];
    });
    return out;
  }
  function create(tableId, fields, up) {
    return meta(tableId).then(function (m) {
      var f = toT(m, fields); f.up = up || 1;
      rowsCache[tableId] = null;
      return apiPost('_m_new/' + tableId, f);
    });
  }
  function update(tableId, id, fields) {
    return meta(tableId).then(function (m) {
      rowsCache[tableId] = null;
      return apiPost('_m_set/' + id, toT(m, fields));
    });
  }
  function remove(id) { return apiPost('_m_del/' + id, {}); }

  /* ---------- права ---------- */
  function isAdmin() { return CFG.role === 'admin' || grants['1'] === 'WRITE'; }
  function canWrite(tableId) { return isAdmin() || grants[String(tableId)] === 'WRITE'; }
  function canRead(tableId) { return isAdmin() || grants['1'] || !!grants[String(tableId)]; }
  function colWritable(tableId, q) {
    if (isAdmin()) return true;
    if (grants[String(q.id)]) return grants[String(q.id)] === 'WRITE';
    return canWrite(tableId);
  }

  /* ---------- формат ---------- */
  function money(v) { var n = Number(v || 0); return n.toLocaleString('ru-RU') + ' ₽'; }
  function num(v) { var n = Number(v || 0); return n.toLocaleString('ru-RU'); }
  function dateToInput(v) { var m = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(v || ''); return m ? m[3] + '-' + m[2] + '-' + m[1] : (v || ''); }
  function inputToDate(v) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v || ''); return m ? m[3] + '.' + m[2] + '.' + m[1] : (v || ''); }
  function dateKey(v) { var m = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(v || ''); return m ? m[3] + m[2] + m[1] : ''; }
  function today() { var d = new Date(); return ('0' + d.getDate()).slice(-2) + '.' + ('0' + (d.getMonth() + 1)).slice(-2) + '.' + d.getFullYear(); }
  var CHIP = {
    'Новый': 'c-blue', 'Оплачен': 'c-sand', 'В пошиве': 'c-orange', 'Готов к выдаче': 'c-green', 'Выдан': '', 'Отменён': 'c-red',
    'Образцы': 'c-sand', 'Закрытый показ': 'c-blue', 'Сбор предзаказов': 'c-orange', 'Порог достигнут': 'c-green', 'В производстве': 'c-orange', 'Завершена': '',
    'Назначена': 'c-blue', 'Раскрой': 'c-sand', 'Пошив': 'c-orange', 'ОТК': 'c-orange', 'Готова': 'c-green', 'Передана в хаб': '',
    'Отбор': 'c-blue', 'Договор': 'c-sand', 'Активный партнёр': 'c-green', 'Пауза': 'c-red'
  };
  function chip(v, extraAttr) { return v ? '<span class="ss-chip ' + (CHIP[v] || '') + '"' + (extraAttr || '') + '>' + esc(v) + '</span>' : '<span class="ss-muted">—</span>'; }

  /* ---------- тосты и модалки ---------- */
  function toast(msg, type) {
    var t = el('<div class="ss-toast ' + (type || '') + '">' + esc(msg) + '</div>');
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, type === 'err' ? 6000 : 3000);
  }
  function modal(title, bodyNode, buttons) {
    var ov = el('<div class="ss-overlay"><div class="ss-modal" role="dialog" aria-modal="true"><div class="ss-modal-h"><h3></h3><button class="ss-modal-x" aria-label="Закрыть">×</button></div><div class="ss-modal-b"></div><div class="ss-modal-f"></div></div></div>');
    ov.querySelector('h3').textContent = title;
    ov.querySelector('.ss-modal-b').appendChild(bodyNode);
    var foot = ov.querySelector('.ss-modal-f');
    function close() { ov.remove(); document.removeEventListener('keydown', onKey); }
    function onKey(e) { if (e.key === 'Escape') close(); }
    (buttons || []).forEach(function (b) {
      var btn = el('<button class="ss-btn ' + (b.cls || '') + '">' + esc(b.label) + '</button>');
      btn.addEventListener('click', function () { b.onClick(close, btn); });
      foot.appendChild(btn);
    });
    ov.querySelector('.ss-modal-x').addEventListener('click', close);
    ov.addEventListener('mousedown', function (e) { if (e.target === ov) close(); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(ov);
    return { close: close, root: ov };
  }
  function confirmBox(text, okLabel) {
    return new Promise(function (resolve) {
      var b = el('<div class="ss-f-wide"></div>'); b.textContent = text;
      modal('Подтвердите действие', b, [
        { label: 'Отменить', onClick: function (c) { c(); resolve(false); } },
        { label: okLabel || 'Удалить', cls: 'ss-btn-primary', onClick: function (c) { c(); resolve(true); } }
      ]);
    });
  }

  /* ---------- комбобокс с поиском ---------- */
  function combo(options, value, placeholder) {
    var w = el('<div class="ss-combo"><input class="ss-input" role="combobox" autocomplete="off" aria-expanded="false"><input type="hidden"><div class="ss-combo-list" role="listbox"></div></div>');
    var vis = w.querySelector('input[role=combobox]'), hid = w.querySelector('input[type=hidden]'), list = w.querySelector('.ss-combo-list');
    vis.placeholder = placeholder || 'Начните вводить…';
    function setVal(id) {
      hid.value = id || '';
      var o = options.filter(function (x) { return String(x.id) === String(id); })[0];
      vis.value = o ? o.label : '';
    }
    function render() {
      var q = vis.value.toLowerCase();
      var items = options.filter(function (o) { return !q || o.label.toLowerCase().indexOf(q) >= 0; }).slice(0, 80);
      list.innerHTML = '<div data-id="">— не выбрано —</div>' + items.map(function (o) { return '<div data-id="' + esc(o.id) + '">' + esc(o.label) + '</div>'; }).join('');
      list.style.display = 'block'; vis.setAttribute('aria-expanded', 'true');
    }
    vis.addEventListener('focus', function () { vis.select(); render(); });
    vis.addEventListener('input', render);
    vis.addEventListener('blur', function () {
      setTimeout(function () { list.style.display = 'none'; vis.setAttribute('aria-expanded', 'false'); setVal(hid.value); }, 180);
    });
    list.addEventListener('mousedown', function (e) {
      var d = e.target.closest('div[data-id]'); if (!d) return;
      e.preventDefault(); setVal(d.getAttribute('data-id')); list.style.display = 'none';
      w.dispatchEvent(new Event('change'));
    });
    setVal(value);
    w.getValue = function () { return hid.value; };
    w.setValue = setVal;
    return w;
  }

  /* ---------- универсальная форма записи по метаданным ----------
     opt: {tableId, record, parent, title, only:[имена], hide:[имена], defaults:{имя:знач}, labels:{},
           nameLabel, onSaved(rec,id), onDeleted, extra(bodyNode, record), readOnly} */
  function form(opt) {
    return meta(opt.tableId).then(function (m) {
      var rec = opt.record || null;
      var tableFull = canWrite(opt.tableId) && !opt.readOnly;
      var tableWrite = (tableFull || (rec && !opt.readOnly && m.reqs.some(function (q) { return grants[String(q.id)] === 'WRITE'; })));
      var body = document.createDocumentFragment();
      var getters = [];
      var autoNum = String(m.type) === '13' && !rec;
      function addField(key, label, type, q, cur, curRef) {
        var wide = type === '12' || opt.wide && opt.wide.indexOf(label) >= 0;
        var box = el('<div class="ss-field' + (wide ? ' ss-f-wide' : '') + '"><label></label></div>');
        box.setAttribute('data-name', q ? q.name : '__name');
        box.querySelector('label').textContent = label;
        var writable = tableWrite && (q ? colWritable(opt.tableId, q) : tableFull);
        var input, get;
        if (!writable) {
          var ro = el('<div class="ss-ro"></div>');
          ro.textContent = (type === '11') ? (cur && cur !== '0' ? 'Да' : 'Нет') : (cur || '—');
          box.appendChild(ro); body.appendChild(box); return;
        }
        if (q && q.ref) {
          input = combo([], curRef, 'Выберите…');
          rowsCached(q.ref).then(function (list) {
            var opts = list.map(function (r) { return { id: r.id, label: String(r.name) }; });
            input.parentNode && input.parentNode.replaceChild((input = (function (n) { return n; })(combo(opts, input.getValue() || curRef, 'Выберите…'))), box.querySelector('.ss-combo'));
          });
          get = function () { return box.querySelector('.ss-combo').getValue(); };
        } else if (type === '12') {
          input = el('<textarea class="ss-textarea"></textarea>'); input.value = cur || ''; get = function () { return input.value; };
        } else if (type === '9') {
          input = el('<input type="date" class="ss-input">'); input.value = dateToInput(cur); get = function () { return inputToDate(input.value); };
        } else if (type === '13' || type === '14') {
          input = el('<input type="number" class="ss-input"' + (type === '14' ? ' step="any"' : '') + '>'); input.value = cur || ''; get = function () { return input.value; };
        } else if (type === '11') {
          input = el('<input type="checkbox">'); input.checked = !!cur && cur !== '0'; get = function () { return input.checked ? '1' : '0'; };
        } else if (type === '10') {
          var link = cur ? '<a href="' + esc(fileUrl(cur)) + '" target="_blank">' + esc(String(cur).split('/').pop()) + '</a>' : '<span class="ss-muted">файл не загружен</span>';
          box.appendChild(el('<div class="ss-ro">' + link + ' <span class="ss-muted ss-small">(загрузка файла — в карточке таблицы)</span></div>'));
          body.appendChild(box); return;
        } else {
          input = el('<input type="text" class="ss-input">'); input.value = cur || ''; get = function () { return input.value; };
        }
        box.appendChild(input); body.appendChild(box);
        getters.push({ key: key, name: q ? q.name : '__name', get: get, cur: q && q.ref ? (curRef || '') : (cur || '') });
      }
      if (!(opt.hide && opt.hide.indexOf('__name') >= 0) && !autoNum) {
        var nm = rec ? rec.name : (opt.defaults && opt.defaults.__name) || '';
        var ft = String(m.type);
        addField('t' + m.id, opt.nameLabel || m.val, ft, null, ft === '9' ? nm : nm, '');
      }
      m.reqs.forEach(function (q) {
        if (q.arr_id) return;
        if (opt.only && opt.only.indexOf(q.name) < 0) return;
        if (opt.hide && opt.hide.indexOf(q.name) >= 0) return;
        var cur = rec ? rec.f[q.name] : (opt.defaults && opt.defaults[q.name]);
        var curRef = rec ? rec.ref[q.name] : (opt.defaults && opt.defaults[q.name]);
        addField('t' + q.id, (opt.labels && opt.labels[q.name]) || q.name, String(q.type), q, q.ref ? '' : cur, q.ref ? curRef : '');
        if (q.ref && !(tableWrite && colWritable(opt.tableId, q))) {
          var last = body.lastChild; if (last) last.querySelector('.ss-ro').textContent = (rec ? rec.f[q.name] : '') || '—';
        }
      });
      var wrap = document.createElement('div'); wrap.style.display = 'contents'; wrap.appendChild(body);
      if (opt.extra) opt.extra(wrap, rec);
      var buttons = [];
      if (rec && tableFull && opt.allowDelete !== false) buttons.push({
        label: 'Удалить', cls: 'ss-btn-danger ss-left', onClick: function (close) {
          confirmBox('Удалить запись «' + rec.name + '»? Действие нельзя отменить.').then(function (ok) {
            if (!ok) return;
            remove(rec.id).then(function () { close(); toast('Запись удалена', 'ok'); rowsCache[opt.tableId] = null; opt.onDeleted && opt.onDeleted(rec); })
              .catch(function (e) { toast('Не удалось удалить: ' + e.message, 'err'); });
          });
        }
      });
      buttons.push({ label: tableWrite ? 'Отменить' : 'Закрыть', onClick: function (close) { close(); } });
      if (tableWrite) buttons.push({
        label: rec ? 'Сохранить' : 'Добавить', cls: 'ss-btn-primary', onClick: function (close, btn) {
          var f = {};
          getters.forEach(function (g) { var v = g.get(); if (!rec || String(v) !== String(g.cur)) f[g.key] = v; });
          if (opt.defaults) {
            m.reqs.forEach(function (q) {
              if (!rec && opt.hide && opt.hide.indexOf(q.name) >= 0 && opt.defaults[q.name] != null) f['t' + q.id] = opt.defaults[q.name];
            });
            if (!rec && opt.hide && opt.hide.indexOf('__name') >= 0 && opt.defaults.__name != null) f['t' + m.id] = opt.defaults.__name;
          }
          if (!rec && !autoNum && !f['t' + m.id] && !(opt.hide && opt.hide.indexOf('__name') >= 0)) { toast('Заполните поле «' + (opt.nameLabel || m.val) + '»', 'err'); return; }
          if (opt.beforeSave) {
            var vals = {}; getters.forEach(function (g) { vals[g.name] = g.get(); });
            var stop = opt.beforeSave(vals, f, m);
            if (stop === false) return;
          }
          if (rec && !Object.keys(f).length) { close(); return; }
          btn.disabled = true;
          if (!rec) f.up = opt.parent || 1;
          var p = rec ? apiPost('_m_set/' + rec.id, f) : apiPost('_m_new/' + opt.tableId, f);
          p.then(function (res) {
            rowsCache[opt.tableId] = null; close();
            toast(rec ? 'Изменения сохранены' : 'Запись добавлена', 'ok');
            opt.onSaved && opt.onSaved(res, rec ? rec.id : (res && (res.obj || res.id)));
          }).catch(function (e) { btn.disabled = false; toast('Ошибка: ' + e.message, 'err'); });
        }
      });
      return modal(opt.title || ((rec ? '' : 'Новая запись: ') + m.val), wrap, buttons);
    });
  }
  function fileUrl(v) { var s = String(v || ''); if (/^https?:|^\//.test(s)) return s; return '/download/' + DB + '/' + s; }

  /* ---------- простая таблица ---------- */
  function table(container, cfg) {
    var rowsArr = cfg.rows || [];
    var h = '<div class="ss-table-wrap"><table class="ss-table"><thead><tr>' +
      cfg.columns.map(function (c) { return '<th' + (c.num ? ' class="ss-num"' : '') + '>' + esc(c.label) + '</th>'; }).join('') + '</tr></thead><tbody>';
    if (!rowsArr.length) h += '<tr><td colspan="' + cfg.columns.length + '"><div class="ss-empty">' + esc(cfg.empty || 'Записей пока нет') + '</div></td></tr>';
    rowsArr.forEach(function (r, i) {
      h += '<tr data-i="' + i + '"' + (cfg.onRowClick ? ' class="ss-row-click"' : '') + '>' + cfg.columns.map(function (c) {
        var raw = r.f ? r.f[c.key] : r[c.key];
        /* подпись ссылки приходит из API с запятыми, экранированными как «&comma;» */
        var v = c.render ? c.render(r) : esc(raw == null ? raw : String(raw).replace(/&comma;/g, ','));
        return '<td' + (c.num ? ' class="ss-num"' : '') + '>' + (v == null || v === '' ? '<span class="ss-muted">—</span>' : v) + '</td>';
      }).join('') + '</tr>';
    });
    h += '</tbody></table></div>';
    container.innerHTML = h;
    if (cfg.onRowClick) container.querySelector('tbody').addEventListener('click', function (e) {
      if (e.target.closest('[data-stop]')) return;
      var tr = e.target.closest('tr[data-i]'); if (tr) cfg.onRowClick(rowsArr[+tr.getAttribute('data-i')], e);
    });
  }
  function tabs(root) {
    var btns = root.querySelectorAll('.ss-tab');
    btns.forEach(function (b) {
      b.addEventListener('click', function () {
        btns.forEach(function (x) { x.classList.toggle('active', x === b); });
        root.querySelectorAll('.ss-pane').forEach(function (p) { p.classList.toggle('active', p.id === b.getAttribute('data-pane')); });
      });
    });
  }
  function fail(container, e) {
    console.error('СвойСтиль:', e);
    container.innerHTML = '<div class="ss-card"><b>Не удалось загрузить данные.</b><div class="ss-muted">' + esc(e && e.message) + '</div></div>';
  }

  /* ---------- «AI-классификатор» типа фигуры (правила по 4 базовым замерам) ---------- */
  function classify(z) {
    var g = +z['Обхват груди'] || 0, t = +z['Обхват талии'] || 0, b = +z['Обхват бёдер'] || 0, sh = +z['Ширина плеч'] || 0;
    if (!g || !t || !b) return null;
    var whr = t / b, gb = g - b, res, conf;
    if (whr >= 0.85 && t >= g * 0.85) { res = 'Яблоко'; conf = 70 + Math.min(25, (whr - 0.85) * 200); }
    else if (Math.abs(gb) <= 5) {
      if (b - t >= 23 || g - t >= 23) { res = 'Песочные часы'; conf = 75 + Math.min(20, (b - t - 23)); }
      else { res = 'Прямоугольник'; conf = 70 + Math.min(25, (23 - (b - t)) * 2); }
    } else if (gb < -5) { res = 'Груша'; conf = 70 + Math.min(25, (-gb - 5) * 3); }
    else { res = 'Перевёрнутый треугольник'; conf = 70 + Math.min(25, (gb - 5) * 3); }
    if (sh && res === 'Груша' && sh * 2.4 > g) conf -= 5;
    return { type: res, confidence: Math.round(Math.max(55, Math.min(97, conf))) };
  }
  var FIG_ICON = { 'Песочные часы': '⧗', 'Прямоугольник': '▯', 'Груша': '△', 'Яблоко': '◯', 'Перевёрнутый треугольник': '▽' };

  window.SS = {
    cfg: CFG, db: DB, grants: grants, esc: esc, el: el, get: apiGet, post: apiPost, meta: meta, rows: rows, rowsCached: rowsCached,
    create: create, update: update, remove: remove, parseRef: parseRef, canWrite: canWrite, canRead: canRead, isAdmin: isAdmin,
    money: money, num: num, dateKey: dateKey, today: today, chip: chip, toast: toast, modal: modal, confirmBox: confirmBox,
    combo: combo, form: form, reqId: reqId, table: table, tabs: tabs, fail: fail, classify: classify, FIG_ICON: FIG_ICON, fileUrl: fileUrl
  };
})();
/* выбор родительской записи для подчинённой таблицы */
SS.pickParent = function (title, label, options) {
  return new Promise(function (resolve) {
    var box = SS.el('<div class="ss-field ss-f-wide"><label></label></div>');
    box.querySelector('label').textContent = label;
    var cb = SS.combo(options, '', 'Начните вводить…'); box.appendChild(cb);
    SS.modal(title, box, [
      { label: 'Отменить', onClick: function (c) { c(); resolve(null); } },
      { label: 'Далее', cls: 'ss-btn-primary', onClick: function (c) { var v = cb.getValue(); if (!v) { SS.toast('Выберите значение', 'err'); return; } c(); resolve(v); } }
    ]);
  });
};
/* смена статуса по клику на статус */
SS.pickStatus = function (title, dictTable, current) {
  return SS.rowsCached(dictTable).then(function (list) {
    return new Promise(function (resolve) {
      var box = SS.el('<div class="ss-f-wide" style="display:flex;flex-wrap:wrap;gap:8px"></div>');
      list.sort(function (a, b) { return (+a.f['Порядок'] || 0) - (+b.f['Порядок'] || 0); }).forEach(function (r) {
        var b = SS.el('<button class="ss-chip ss-chip-btn" style="padding:8px 14px;font-size:14px">' + SS.esc(r.name) + '</button>');
        if (r.name === current) b.style.outline = '2px solid var(--ss-accent)';
        b.innerHTML = SS.chip(r.name);
        b.addEventListener('click', function () { m.close(); resolve(r); });
        box.appendChild(b);
      });
      var m = SS.modal(title, box, [{ label: 'Отменить', onClick: function (c) { c(); resolve(null); } }]);
    });
  });
};
