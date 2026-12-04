/* СвойСтиль · рабочее место стилиста (модуль «Стилист», ТЗ v1.0 раздел 11) */
(function () {
  'use strict';
  var T = window.SS_T, S = window.SS_S, E = window.SSE, KB = window.SSKB, esc = SS.esc, $ = function (id) { return document.getElementById(id); };
  SS.tabs($('ss-root'));
  var st = { caps: [], rec: null, kids: {}, kb: null, cap: null, clients: [], set: [], src: {}, notes: {}, proposed: [], ev: null, auto: null, dirty: false };
  var LVL = { 'Ф': 'c-green', 'И': 'c-blue', 'П': 'c-sand', 'Ф/П': 'c-sand', 'И/П': 'c-blue' };
  var ROLES = ['Ядро', 'Акцент', 'Связующая', 'Верхняя одежда', 'Аксессуар'];
  function lvl(l) { return l ? '<span class="ss-chip ' + (LVL[l] || '') + '" title="уровень доказательности">[' + esc(l) + ']</span>' : ''; }
  function canEdit() { return SS.canWrite(S.capItem); }
  function canApprove() { var r = String(SS.cfg.role || '').toLowerCase(); return SS.isAdmin() || r === 'координатор' || r === 'руководитель'; }
  function dirty(v) { st.dirty = v; $('ss-dirty').textContent = v ? 'Есть несохранённые правки' : ''; }
  /* цвет Lab → CSS (для образцов на доске и в паспорте) */
  function labCss(lab) {
    if (!lab || lab[0] === '' || lab[0] == null) return '#ddd';
    var L = +lab[0], a = +lab[1] || 0, b = +lab[2] || 0, y = (L + 16) / 116, x = a / 500 + y, z = y - b / 200;
    function f(t) { return t > 0.206893 ? t * t * t : (t - 16 / 116) / 7.787; }
    x = 0.95047 * f(x); y = f(y); z = 1.08883 * f(z);
    var r = x * 3.2406 + y * -1.5372 + z * -0.4986, g = x * -0.9689 + y * 1.8758 + z * 0.0415, bl = x * 0.0557 + y * -0.2040 + z * 1.0570;
    function c(v) { v = v > 0.0031308 ? 1.055 * Math.pow(v, 1 / 2.4) - 0.055 : 12.92 * v; return Math.max(0, Math.min(255, Math.round(v * 255))); }
    return 'rgb(' + c(r) + ',' + c(g) + ',' + c(bl) + ')';
  }
  function journal(action, details) {
    if (!SS.canWrite(S.journal)) return Promise.resolve();
    var d = new Date(), when = SS.today() + ' ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    return SS.create(S.journal, { __name: action + ' · ' + (st.rec ? st.rec.name : ''), 'Когда': when, 'Кто': SS.cfg.user, 'Действие': action, 'Объект': st.rec ? 'Капсула ' + st.rec.id : '', 'Подробности': details || '' }).catch(function () {});
  }

  /* ---------- загрузка ---------- */
  function loadCaps() {
    return SS.rows(T.capsule).then(function (list) {
      st.caps = list; var host = $('ss-cap-pick'); host.innerHTML = '';
      var want = (/[?&]cap=(\d+)/.exec(location.search) || [])[1] || localStorage.getItem('ss-st-cap') || '';
      if (!list.some(function (c) { return c.id === want; })) want = list.length ? list[list.length - 1].id : '';
      var cb = SS.combo(list.map(function (c) { return { id: c.id, label: c.name + (c.f['Статус капсулы'] ? ' · ' + c.f['Статус капсулы'] : '') }; }), want, 'Выберите капсулу');
      cb.addEventListener('change', function () { var v = cb.getValue(); if (v) openCap(v); });
      host.appendChild(cb);
      if (want) return openCap(want);
      $('ss-board').innerHTML = '<div class="ss-empty">Капсул пока нет — создайте капсулу</div>';
    });
  }
  function kidsOf(capId) {
    var keys = ['capScenario', 'capClient', 'capItem', 'look', 'capVersion', 'reaction'];
    return Promise.all(keys.map(function (k) { return SS.rows(S[k], { parent: capId }); })).then(function (res) { var o = {}; keys.forEach(function (k, i) { o[k] = res[i]; }); return o; });
  }
  function openCap(id) {
    if (st.dirty && st.rec && st.rec.id !== id) SS.toast('Несохранённые правки прежней капсулы сброшены', 'err');
    localStorage.setItem('ss-st-cap', id);
    $('ss-board').innerHTML = '<div class="ss-empty">Загрузка…</div>';
    st.rec = st.caps.filter(function (c) { return c.id === id; })[0];
    return Promise.all([KB.load(SS.rows, S), kidsOf(id)]).then(function (res) {
      st.kb = res[0]; st.kids = res[1];
      st.cap = KB.capsule(st.rec, st.kids, st.kb);
      return KB.clients(SS.rows, S, T, st.cap.clientIds);
    }).then(function (cl) {
      st.clients = cl;
      var byId = {}; st.kb.models.forEach(function (m) { byId[m.id] = m; });
      st.set = []; st.src = {}; st.notes = {}; st.proposed = [];
      st.kids.capItem.forEach(function (it) { var m = byId[it.ref['Модель']]; if (!m || st.set.indexOf(m) >= 0) return; st.set.push(m);
        st.src[m.id] = it.f['Источник'] || 'стилист'; st.notes[m.id] = it.f['Заметка стилиста'] || ''; if (st.src[m.id] === 'авто') st.proposed.push(m.id); });
      dirty(false); recalc();
    }).catch(function (e) { SS.fail($('ss-board'), e); });
  }

  /* ---------- пересчёт после любой правки (ТЗ 15: до 2 с) ---------- */
  function texts() {
    var out = [];
    st.set.forEach(function (m) { if (st.notes[m.id]) out.push({ where: 'Заметка «' + m.name + '»', text: st.notes[m.id] }); });
    (st.auto ? st.auto.items : []).forEach(function (i) { out.push({ where: 'Пояснение «' + i.model.name + '»', text: E.explainText(i.model.name, i.reasons) }); });
    return out;
  }
  function recalc() {
    st.ev = E.evaluate(st.set, st.clients, st.cap, st.kb, { texts: texts() });
    renderBar(); renderBoard(); renderMatrix(); renderWhy(); renderChecks(); renderGroup(); renderShow(); renderVersions();
  }
  function renderBar() {
    var c = st.cap, f = st.rec.f;
    $('ss-cap-bar').innerHTML = '<div class="ss-card ss-st-barc">' + SS.chip(c.status || 'Черновик') + ' <b>' + esc(st.rec.name) + '</b> · версия ' + c.version +
      ' · ' + esc(f['Город'] || '—') + ' · выдача ' + (c.date ? esc(c.date) : '<span class="ss-st-warn">не задана</span>') +
      ' · коридор ' + SS.money(c.priceMin) + '–' + SS.money(c.priceMax) + ' · вещей до ' + c.K + ' · клиенток ' + st.clients.length + ' · порог партии ' + c.threshold +
      ' · ателье: ' + esc(f['Ателье капсулы'] ? f['Ателье капсулы'].split(',').join(', ').replace(/&comma;/g, ',') : '—') +
      ' <button class="ss-btn ss-btn-sm" id="ss-edit-cap">Параметры</button></div>';
    $('ss-edit-cap').addEventListener('click', function () { SS.form({ tableId: T.capsule, record: st.rec, title: 'Капсула «' + st.rec.name + '»', onSaved: function () { loadCaps(); } }); });
    var ed = canEdit(), locked = c.status === 'Утверждена' || c.status === 'Паспорт передан';
    ['ss-auto', 'ss-save', 'ss-review'].forEach(function (b) { $(b).disabled = !ed || locked; });
    $('ss-approve').disabled = !canApprove() || locked;
    $('ss-approve').title = canApprove() ? '' : 'Утверждает координатор города';
    var b = $('ss-chk-badge'), bl = E.blocked(st.ev.checks), wn = st.ev.checks.filter(function (x) { return x.level === 'warn'; }).length;
    b.innerHTML = bl ? '<span class="ss-chip c-red">блок</span>' : wn ? '<span class="ss-chip c-orange">' + wn + '</span>' : '<span class="ss-chip c-green">ок</span>';
  }
  function itemCard(m) {
    var a = st.auto && st.auto.items.filter(function (i) { return i.model === m; })[0];
    var looks = st.ev.looks.filter(function (l) { return l.items.indexOf(m) >= 0; }).length;
    var src = st.src[m.id] || 'стилист';
    return '<div class="ss-card ss-st-item" data-id="' + m.id + '"><div class="ss-st-sw" style="background:' + (m.color ? labCss(m.lab) : 'repeating-linear-gradient(45deg,#eee 0 4px,#fff 4px 8px)') + '" title="' + (m.color ? '' : CHOICE) + '"></div>' +
      '<div class="ss-st-ib"><b>' + esc(m.name) + '</b><div class="ss-small ss-muted">' + esc(m.kind) + ' · ' + esc(m.color || CHOICE) + ' · ' + esc(m.material || '') + ' · ' + SS.money(m.price) + '</div>' +
      '<div class="ss-small">образов: <b>' + looks + '</b>' + (a ? ' · оценка ' + Math.round(a.score * 100) : '') + ' · <span class="ss-chip ' + (src === 'авто' ? 'c-blue' : 'c-sand') + '">' + esc(src) + '</span>' +
      (m.motif ? ' · мотив' : '') + '</div>' + (st.notes[m.id] ? '<div class="ss-small ss-st-note">' + esc(st.notes[m.id]) + '</div>' : '') + '</div>' +
      (canEdit() ? '<div class="ss-st-ia"><button class="ss-btn ss-btn-sm" data-act="note" title="Личная заметка клиенткам">✎</button><button class="ss-btn ss-btn-sm" data-act="swap" title="Заменить">⇄</button><button class="ss-btn ss-btn-sm ss-btn-danger" data-act="del" title="Убрать из капсулы">×</button></div>' : '') + '</div>';
  }
  function renderBoard() {
    var h = '', byRole = {};
    st.set.forEach(function (m) { (byRole[m.role || 'Связующая'] = byRole[m.role || 'Связующая'] || []).push(m); });
    if (st.auto && st.auto.excluded.length) h += '<div class="ss-card ss-st-alert">Без автоподбора (особые условия, профиль не проверен стилистом): ' + st.auto.excluded.map(function (c) { return '<a href="/' + SS.db + '/profile?id=' + c.id + '">' + esc(c.name) + '</a>'; }).join(', ') + '</div>';
    h += '<div class="ss-st-slots">' + ROLES.map(function (r) {
      return '<div class="ss-st-slot"><div class="ss-section-title"><h2 style="font-size:15px">' + esc(r) + '</h2><span class="ss-muted ss-small">' + ((byRole[r] || []).length) + '</span></div>' +
        ((byRole[r] || []).map(itemCard).join('') || '<div class="ss-empty ss-small">Пусто</div>') + '</div>';
    }).join('') + '</div>';
    if (canEdit()) h += '<div class="ss-toolbar"><span id="ss-add-host" style="min-width:320px;display:inline-block"></span><button class="ss-btn" id="ss-add-item">+ Добавить вещь</button></div>';
    if (st.auto && st.auto.rejected.length) h += '<details class="ss-card"><summary>Отсеяно жёсткими ограничениями: ' + st.auto.rejected.length + '</summary><ul class="ss-small">' +
      st.auto.rejected.map(function (x) { return '<li><b>' + esc(x.model.name) + '</b> — ' + x.why.map(function (w) { return esc(w.text); }).join('; ') + '</li>'; }).join('') + '</ul></details>';
    $('ss-board').innerHTML = h;
    if (canEdit()) {
      var opts = st.kb.models.filter(function (m) { return st.set.indexOf(m) < 0; }).map(function (m) { return { id: m.id, label: m.name + ' · ' + m.kind }; });
      var cb = SS.combo(opts, '', 'Вещь из каталога'); $('ss-add-host').appendChild(cb);
      $('ss-add-item').addEventListener('click', function () { var id = cb.getValue(); if (!id) return; addModel(id); });
    }
  }
  /* ---------- правка доски: человек в контуре — нарушение показываем, но не запрещаем ---------- */
  function model(id) { return st.kb.models.filter(function (m) { return m.id === String(id); })[0]; }
  function addModel(id, replaceIdx) {
    var m = model(id); if (!m) return;
    var hard = E.hardCapsule(m, st.kb, st.cap);
    var doAdd = function () {
      if (replaceIdx != null) st.set.splice(replaceIdx, 1, m); else st.set.push(m);
      st.src[m.id] = 'стилист'; dirty(true); recalc();
    };
    if (!hard.length) return doAdd();
    SS.confirmBox('«' + m.name + '» нарушает ограничения: ' + hard.map(function (h) { return h.text; }).join('; ') + '. Добавить всё равно? Критические нарушения заблокируют утверждение.', 'Добавить').then(function (ok) { if (ok) doAdd(); });
  }
  $('ss-board').addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]'); if (!b) return;
    var id = b.closest('[data-id]').getAttribute('data-id'), m = model(id), idx = st.set.indexOf(m);
    if (b.getAttribute('data-act') === 'del') { st.set.splice(idx, 1); dirty(true); recalc(); return; }
    if (b.getAttribute('data-act') === 'note') {
      var box = SS.el('<div class="ss-field ss-f-wide"><label>Личная заметка: как носить «' + esc(m.name) + '»</label><textarea class="ss-textarea"></textarea></div>');
      var ta = box.querySelector('textarea'); ta.value = st.notes[m.id] || '';
      SS.modal('Заметка стилиста', box, [{ label: 'Отменить', onClick: function (c) { c(); } }, { label: 'Готово', cls: 'ss-btn-primary', onClick: function (c) {
        var bad = E.badWords(ta.value, st.kb.badWords);
        if (bad.length) SS.toast('Оценочные слова: ' + bad.map(function (x) { return x.word + ' → ' + (x.repl || '—'); }).join(', '), 'err');
        st.notes[m.id] = ta.value; dirty(true); c(); recalc(); } }]);
      return;
    }
    /* замена: кандидаты того же вида, отсортированные по оценке для группы */
    var r = E.assemble(st.kb.models.filter(function (x) { return x.kind === m.kind && st.set.indexOf(x) < 0; }).concat([m]), st.clients, Object.assign({}, st.cap, { K: 99 }), st.kb);
    var list = r.items.filter(function (i) { return i.model !== m; }).sort(function (a, b2) { return b2.score - a.score; });
    if (!list.length) { SS.toast('Замены того же вида нет в каталоге', 'err'); return; }
    var host = SS.el('<div class="ss-f-wide"></div>');
    host.innerHTML = list.map(function (i) { return '<div class="ss-card ss-click ss-st-alt" data-alt="' + i.model.id + '"><b>' + esc(i.model.name) + '</b> · оценка ' + Math.round(i.score * 100) + '<div class="ss-small ss-muted">' + esc(E.explainText(i.model.name, i.reasons)) + '</div></div>'; }).join('');
    var md = SS.modal('Заменить «' + m.name + '»', host, [{ label: 'Отменить', onClick: function (c) { c(); } }]);
    host.addEventListener('click', function (ev) { var a = ev.target.closest('[data-alt]'); if (!a) return; md.close(); addModel(a.getAttribute('data-alt'), idx); });
  });
  $('ss-auto').addEventListener('click', function () {
    var doAuto = function () {
      st.auto = E.assemble(st.kb.models, st.clients, st.cap, st.kb);
      st.set = st.auto.items.map(function (i) { return i.model; }); st.src = {}; st.set.forEach(function (m) { st.src[m.id] = 'авто'; });
      st.proposed = st.set.map(function (m) { return m.id; }); dirty(true); recalc();
      SS.toast('Собрано за ' + st.auto.ms + ' мс: ' + st.set.length + ' вещей, ' + st.ev.looks.length + ' образов', 'ok');
      journal('Автосборка', st.set.map(function (m) { return m.name; }).join('; '));
    };
    if (st.set.length) SS.confirmBox('Автосборка заменит текущий набор вещей на доске. Продолжить?', 'Собрать').then(function (ok) { if (ok) doAuto(); }); else doAuto();
  });

  /* ---------- матрица «образы × вещи» ---------- */
  function scLabel(sc) { return ((st.kb.occById[sc.occ] || {}).name || '—') + ' · ' + ((st.kb.msgById[sc.msg] || {}).name || '—'); }
  function renderMatrix() {
    var L = st.ev.looks;
    if (!st.set.length) { $('ss-matrix').innerHTML = '<div class="ss-empty">Нет вещей</div>'; return; }
    var h = '<div class="ss-table-wrap"><table class="ss-table ss-st-mx"><thead><tr><th>Вещь</th>' + L.map(function (l, i) { return '<th title="' + esc(scLabel(l.sc)) + '">О' + (i + 1) + '</th>'; }).join('') + '<th class="ss-num">Образов</th></tr></thead><tbody>';
    st.set.forEach(function (m) {
      var n = 0; h += '<tr><td>' + esc(m.name) + '</td>' + L.map(function (l) { var on = l.items.indexOf(m) >= 0; if (on) n++; return '<td class="ss-st-c">' + (on ? '●' : '') + '</td>'; }).join('') + '<td class="ss-num"><b>' + n + '</b>' + (n < 3 ? ' <span class="ss-chip c-orange" title="универсальность: не менее 3 образов">мало</span>' : '') + '</td></tr>';
    });
    h += '</tbody></table></div><h2 style="font-size:15px;margin-top:14px">Образы</h2>' + (L.length ? '' : '<div class="ss-empty">Ни одного образа: добавьте верх и низ или платье под поводы капсулы</div>');
    L.forEach(function (l, i) { h += '<div class="ss-card ss-small"><b>О' + (i + 1) + '</b> · ' + esc(scLabel(l.sc)) + ' · средняя оценка ' + Math.round(l.avg * 100) + ' · ' + l.items.map(function (m) { return esc(m.name); }).join(' + ') + (l.open.length ? ' · открыто: ' + esc(l.open.join(', ')) : '') + (l.warn.length ? ' · <span class="ss-st-warn">' + esc(l.warn.join('; ')) + '</span>' : '') + '</div>'; });
    $('ss-matrix').innerHTML = h;
  }
  /* ---------- «почему»: клиентке — текст без уровней; стилисту — правила с уровнями ---------- */
  function renderWhy() {
    var sel = $('ss-why-client'), cur = sel.value;
    sel.innerHTML = '<option value="">Вся группа</option>' + st.clients.map(function (c) { return '<option value="' + c.id + '">' + esc(c.name) + '</option>'; }).join('');
    sel.value = cur; var cid = sel.value, h = '';
    var group = cid ? st.clients.filter(function (c) { return c.id === cid; }) : st.clients.filter(function (c) { return !E.needsStylist(st.kb, c); });
    if (cid && E.needsStylist(st.kb, group[0])) h += '<div class="ss-card ss-st-alert">Особые условия: автоматических рекомендаций нет, пока стилист не проверит профиль.</div>';
    st.set.forEach(function (m) {
      var why = {}, pen = {}, best = null;
      group.forEach(function (c) { (st.cap.scenarios || []).forEach(function (sc, si) {
        var r = st.ev.mx[m.id] && st.ev.mx[m.id][c.id] && st.ev.mx[m.id][c.id][si]; if (!r) return;
        if (r.inOcc && (!best || r.score > best.score)) best = r;
        r.why.forEach(function (y) { why[y.text] = y; }); r.pen.forEach(function (p) { pen[p.text] = p; }); (r.blocked || []).forEach(function (b) { pen[b.text] = b; }); }); });
      var reasons = E.explainModel(m, group, st.cap, st.ev.mx, st.kb);
      h += '<div class="ss-card"><b>' + esc(m.name) + '</b>' + (best ? ' · лучшая оценка ' + Math.round(best.score * 100) : ' · <span class="ss-st-warn">не подходит поводам капсулы</span>') +
        '<div class="ss-st-client">' + esc(E.explainText(m.name, reasons)) + (st.notes[m.id] ? ' ' + esc(st.notes[m.id]) : '') + '</div><ul class="ss-small">' +
        Object.keys(why).map(function (k) { var y = why[k], r = E.rule(st.kb, y.code); return '<li>' + esc(k) + ' ' + lvl(y.level || r.level) + ' <span class="ss-muted">правило ' + esc(y.code) + (r.status ? ' · ' + esc(r.status) : '') + '</span></li>'; }).join('') +
        Object.keys(pen).map(function (k) { var p = pen[k], r = E.rule(st.kb, p.code); return '<li class="ss-st-warn">− ' + esc(k) + ' ' + lvl(r.level) + ' <span class="ss-muted">правило ' + esc(p.code) + '</span></li>'; }).join('') + '</ul></div>';
    });
    $('ss-why').innerHTML = h || '<div class="ss-empty">Нет вещей</div>';
  }
  $('ss-why-client').addEventListener('change', renderWhy);
  /* ---------- проверки 10.4 ---------- */
  function renderChecks() {
    var cs = st.ev.checks, bl = E.blocked(cs), cls = { ok: 'c-green', warn: 'c-orange', block: 'c-red' }, word = { ok: 'ок', warn: 'внимание', block: 'блокирует' };
    $('ss-checks').innerHTML = (bl ? '<div class="ss-card ss-st-alert"><b>Утверждение заблокировано.</b> Критические нарушения: технология, мотивы, особые условия.</div>' : '<div class="ss-card">Критических нарушений нет — капсулу можно отправить на утверждение. Предупреждения не блокируют работу.</div>') +
      cs.map(function (c) { return '<div class="ss-card"><div class="ss-section-title"><h2 style="font-size:15px">' + esc(c.title) + '</h2><span class="ss-chip ' + cls[c.level] + '">' + word[c.level] + '</span></div>' +
        (c.items.length ? '<ul class="ss-small">' + c.items.map(function (x) { return '<li' + (x.level !== 'ok' ? ' class="ss-st-' + x.level + '"' : '') + '>' + esc(x.text) + '</li>'; }).join('') + '</ul>' : '<div class="ss-small ss-muted">Замечаний нет</div>') + '</div>'; }).join('');
  }
  /* ---------- клиентки группы ---------- */
  function renderGroup() {
    var N = st.cap.looksPerClient;
    SS.table($('ss-group'), { rows: st.clients, empty: 'В капсуле нет клиенток — добавьте их в параметрах капсулы (подчинённая таблица «Клиентка капсулы»)',
      onRowClick: function (c) { location.href = '/' + SS.db + '/profile?id=' + c.id; },
      columns: [{ label: 'Клиентка', render: function (c) { return '<b>' + esc(c.name) + '</b>'; } },
        { label: 'Тип фигуры', render: function (c) { return esc(c.fig || '—'); } }, { label: 'Форма низа', render: function (c) { return esc(c.form || '—'); } },
        { label: 'Сценарии', render: function (c) { return c.scenarios.length ? c.scenarios.map(function (s) { return esc(scLabel(s)); }).join('<br>') : '—'; } },
        { label: 'Цели', render: function (c) { return c.goals.map(function (g) { return esc(g.zone + ': ' + String(g.goal).toLowerCase()); }).join('<br>') || '—'; } },
        { label: 'Особые условия', render: function (c) { return c.special.length ? '<span class="ss-chip c-orange">' + esc(c.special.join(', ')) + '</span>' + (c.checked ? ' <span class="ss-chip c-green">проверен</span>' : ' <span class="ss-chip c-red">не проверен</span>') : '—'; } },
        { label: 'Образов ≥ порога', num: 1, render: function (c) { if (E.needsStylist(st.kb, c)) return '<span class="ss-muted">вручную</span>'; var k = st.ev.looks.filter(function (l) { return l.per[c.id] >= E.THETA; }).length; return '<b' + (k < N ? ' class="ss-st-warn"' : '') + '>' + k + '</b> / ' + N; } }] });
  }
  /* ---------- показ, реакции, предзаказы и симулятор порога 10.5 ---------- */
  function renderShow() {
    var box = $('ss-show');
    box.innerHTML = '<div class="ss-grid ss-grid-2"><div class="ss-card"><h2 style="font-size:15px">Симулятор порога</h2><div class="ss-toolbar ss-small">' +
      'Порог <input class="ss-input ss-st-n" id="ss-sim-th" type="number" value="' + st.cap.threshold + '"> ' +
      '<select class="ss-input ss-st-sel" id="ss-sim-mode"><option value="model">на модель</option><option value="variant">на вариант лекала</option></select> ' +
      'прошло дней <input class="ss-input ss-st-n" id="ss-sim-el" type="number" value="10"> из <input class="ss-input ss-st-n" id="ss-sim-tot" type="number" value="21"></div>' +
      '<div class="ss-small ss-muted">Количество — из предзаказов (поля «Модель» и «Вариант»); можно поправить для прогноза.</div><div id="ss-sim-in"></div><button class="ss-btn ss-btn-primary" id="ss-sim-run">Посчитать</button><div id="ss-sim-out"></div></div>' +
      '<div class="ss-card"><div class="ss-section-title"><h2 style="font-size:15px">Реакции на показах</h2>' + (SS.canWrite(S.reaction) ? '<button class="ss-btn ss-btn-sm" id="ss-react-add">+ Реакция</button>' : '') + '</div><div id="ss-react"></div></div></div>';
    SS.rows(T.order).then(function (orders) {
      var ids = st.set.map(function (m) { return m.id; }), cnt = {};
      orders.forEach(function (o) { var mid = o.ref['Модель']; if (ids.indexOf(mid) < 0) return; var k = mid + '|' + (o.ref['Вариант'] || ''); cnt[k] = (cnt[k] || 0) + 1; });
      var h = '<table class="ss-table"><thead><tr><th>Модель · вариант</th><th>Меняет посадку</th><th class="ss-num">Шт</th></tr></thead><tbody>';
      st.set.forEach(function (m) { (m.variants.length ? m.variants : [{ id: '', name: '—', changes: false }]).forEach(function (v) {
        h += '<tr><td>' + esc(m.name) + ' · ' + esc(v.name) + '</td><td>' + (v.changes ? 'да' : 'нет') + '</td><td class="ss-num"><input class="ss-input ss-st-n" type="number" min="0" data-m="' + esc(m.name) + '" data-v="' + esc(v.name) + '" data-c="' + (v.changes ? 1 : 0) + '" value="' + (cnt[m.id + '|' + v.id] || 0) + '"></td></tr>'; }); });
      $('ss-sim-in').innerHTML = h + '</tbody></table>';
    });
    $('ss-sim-run').addEventListener('click', function () {
      var rowsIn = [].slice.call(box.querySelectorAll('#ss-sim-in input')).map(function (i) { return { model: i.getAttribute('data-m'), variant: i.getAttribute('data-v'), changes: i.getAttribute('data-c') === '1', qty: +i.value || 0 }; }).filter(function (r) { return r.qty > 0; });
      var res = E.simulate(rowsIn, { threshold: +$('ss-sim-th').value, mode: $('ss-sim-mode').value, daysElapsed: +$('ss-sim-el').value, daysTotal: +$('ss-sim-tot').value, daysLeft: (+$('ss-sim-tot').value) - (+$('ss-sim-el').value) });
      $('ss-sim-out').innerHTML = res.length ? res.map(function (r) { return '<div class="ss-card ss-small"><b>' + esc(r.model) + '</b>: ' + r.total + ' из ' + r.threshold + ' · прогноз ' + r.forecast + ' ' + (r.reached ? SS.chip('Порог достигнут') : '<span class="ss-chip c-orange">не дотягивает</span>') +
        '<div class="ss-muted">' + r.variants.map(function (v) { return esc(v.v) + ': ' + v.n; }).join(' · ') + '</div><ul>' + r.suggestions.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ul></div>'; }).join('') : '<div class="ss-empty">Нет предзаказов</div>';
    });
    var rs = st.kids.reaction || [];
    SS.table($('ss-react'), { rows: rs, empty: 'Реакций пока нет', columns: [{ label: 'Вещь', key: 'Модель' }, { label: 'Показ', key: 'Где показывали' }, { label: 'Оценка', num: 1, key: 'Реакция 1–5' }, { label: 'Комментарий', key: 'Комментарий' }],
      onRowClick: function (r) { SS.form({ tableId: S.reaction, record: r, onSaved: reloadKids, onDeleted: reloadKids }); } });
    var ra = $('ss-react-add'); if (ra) ra.addEventListener('click', function () { SS.form({ tableId: S.reaction, parent: st.rec.id, title: 'Реакция на показе', defaults: { __name: SS.today() }, onSaved: reloadKids }); });
  }
  function reloadKids() { return kidsOf(st.rec.id).then(function (k) { st.kids = k; renderShow(); renderVersions(); }); }
  /* ---------- версии: снимок при каждом сохранении, сравнение двух рядом ---------- */
  function renderVersions() {
    var vs = (st.kids.capVersion || []).slice().sort(function (a, b) { return (+b.name) - (+a.name); });
    var opts = vs.map(function (v) { return '<option value="' + v.id + '">v' + esc(v.name) + ' · ' + esc(v.f['Дата']) + ' · ' + esc(v.f['Статус версии']) + '</option>'; }).join('');
    $('ss-ver').innerHTML = (vs.length ? '<div class="ss-toolbar">Сравнить <select class="ss-input ss-st-sel" id="ss-v1">' + opts + '</select> и <select class="ss-input ss-st-sel" id="ss-v2"><option value="cur">текущий набор</option>' + opts + '</select></div><div id="ss-vcmp"></div>' : '<div class="ss-empty">Версий пока нет: «Сохранить версию» фиксирует набор, образы и проверки</div>') +
      '<div id="ss-vlist"></div>';
    SS.table($('ss-vlist'), { rows: vs, columns: [{ label: 'Версия', render: function (v) { return 'v' + esc(v.name); } }, { label: 'Дата', key: 'Дата' }, { label: 'Автор', key: 'Автор' }, { label: 'Статус', render: function (v) { return SS.chip(v.f['Статус версии']); } },
      { label: 'Вещей', num: 1, render: function (v) { return (KB.snapshot(v).items || []).length; } }, { label: 'Принято без правок', num: 1, render: function (v) { var s = KB.snapshot(v); return s.proposed && s.proposed.length ? Math.round(s.kept.length / s.proposed.length * 100) + '%' : '—'; } }, { label: 'Комментарий', key: 'Комментарий' }] });
    if (!vs.length) return;
    function cmp() {
      var a = KB.snapshot(vs.filter(function (v) { return v.id === $('ss-v1').value; })[0]), bId = $('ss-v2').value;
      var b = bId === 'cur' ? { items: st.set.map(function (m) { return { id: m.id, name: m.name }; }), looks: st.ev.looks.length } : KB.snapshot(vs.filter(function (v) { return v.id === bId; })[0]);
      var an = (a.items || []).map(function (x) { return x.name; }), bn = (b.items || []).map(function (x) { return x.name; });
      function col(list, other, title, n) { return '<div class="ss-card"><h2 style="font-size:15px">' + title + '</h2><div class="ss-small ss-muted">образов: ' + (typeof n === 'number' ? n : (n || []).length) + '</div><ul>' + list.map(function (x) { return '<li' + (other.indexOf(x) < 0 ? ' class="ss-st-warn"' : '') + '>' + esc(x) + '</li>'; }).join('') + '</ul></div>'; }
      $('ss-vcmp').innerHTML = '<div class="ss-grid ss-grid-2">' + col(an, bn, 'Слева', a.looks) + col(bn, an, 'Справа', b.looks) + '</div>';
    }
    $('ss-v1').addEventListener('change', cmp); $('ss-v2').addEventListener('change', cmp); cmp();
  }
  /* ---------- сохранение: вещи и образы капсулы + версия со снимком ---------- */
  function seq(list, fn) { return list.reduce(function (p, x) { return p.then(function () { return fn(x); }); }, Promise.resolve()); }
  function capStatusId(name) { return SS.rowsCached(S.capStatus).then(function (l) { var r = l.filter(function (x) { return x.name === name; })[0]; return r ? r.id : ''; }); }
  function saveVersion(status, comment) {
    var v = (st.cap.version || 0) + 1, kept = st.proposed.filter(function (id) { return st.set.some(function (m) { return m.id === id; }); });
    /* координатор без права на вещи капсулы утверждает сохранённый набор как есть */
    if (!canEdit() && st.dirty) return Promise.reject(new Error('есть несохранённые правки, а права на вещи капсулы нет'));
    var rewrite = canEdit() ? SS.rowsCached(S.role) : Promise.resolve(null);
    return rewrite.then(function (roles) {
      if (!roles) return;
      var roleId = {}; roles.forEach(function (r) { roleId[r.name] = r.id; });
      return seq((st.kids.capItem || []).concat(st.kids.look || []), function (r) { return SS.remove(r.id); }).then(function () {
        return seq(st.set, function (m) {
          var a = st.auto && st.auto.items.filter(function (i) { return i.model === m; })[0];
          var reasons = a ? a.reasons : E.explainModel(m, st.clients.filter(function (c) { return !E.needsStylist(st.kb, c); }), st.cap, st.ev.mx, st.kb);
          return SS.create(S.capItem, { __name: m.name, 'Модель': m.id, 'Роль': roleId[m.role] || '', 'Оценка': a ? Math.round(a.score * 100) : '', 'Источник': st.src[m.id] || 'стилист',
            'Принята без правок': st.src[m.id] === 'авто' ? '1' : '-1', 'Почему': E.explainText(m.name, reasons), 'Заметка стилиста': st.notes[m.id] || '' }, st.rec.id);
        });
      }).then(function () {
        return seq(st.ev.looks, function (l) { return SS.create(S.look, { __name: 'О' + (st.ev.looks.indexOf(l) + 1) + ' · ' + scLabel(l.sc), 'Повод': l.sc.occ, 'Посыл': l.sc.msg, 'Вещи': l.items.map(function (m) { return m.id; }).join(','), 'Оценка': Math.round(l.avg * 100) }, st.rec.id); });
      });
    }).then(function () {
      var shot = { items: st.set.map(function (m) { return { id: m.id, name: m.name, src: st.src[m.id] }; }), looks: st.ev.looks.length, proposed: st.proposed, kept: kept,
        checks: st.ev.checks.map(function (c) { return { code: c.code, level: c.level }; }), cap: { date: st.cap.date, K: st.cap.K, threshold: st.cap.threshold } };
      return SS.create(S.capVersion, { __name: String(v), 'Дата': SS.today(), 'Автор': SS.cfg.user, 'Статус версии': status, 'Снимок': JSON.stringify(shot), 'Комментарий': comment || '' }, st.rec.id);
    }).then(function () { return capStatusId(status === 'Утверждена' ? 'Утверждена' : status === 'На проверке' ? 'На проверке' : 'Черновик'); })
      .then(function (sid) { var f = { 'Версия': v }; if (sid) f['Статус капсулы'] = sid; if (status === 'Утверждена') { f['Дата утверждения'] = SS.today(); f['Координатор'] = SS.cfg.userId; } return SS.update(T.capsule, st.rec.id, f); })
      .then(function () { dirty(false); journal(status === 'Черновик' ? 'Сохранена версия ' + v : status + ' · версия ' + v, comment || ''); SS.toast('Версия ' + v + ' сохранена', 'ok'); return loadCaps(); });
  }
  function askComment(title, cb) {
    var box = SS.el('<div class="ss-field ss-f-wide"><label>Комментарий к версии</label><textarea class="ss-textarea"></textarea></div>');
    SS.modal(title, box, [{ label: 'Отменить', onClick: function (c) { c(); } }, { label: 'Сохранить', cls: 'ss-btn-primary', onClick: function (c, b) { b.disabled = true; cb(box.querySelector('textarea').value).then(c, function (e) { b.disabled = false; SS.toast('Ошибка: ' + e.message, 'err'); }); } }]);
  }
  $('ss-save').addEventListener('click', function () { askComment('Сохранить версию', function (t) { return saveVersion('Черновик', t); }); });
  $('ss-review').addEventListener('click', function () { askComment('Отправить координатору на утверждение', function (t) { return saveVersion('На проверке', t); }); });
  $('ss-approve').addEventListener('click', function () {
    if (E.blocked(st.ev.checks)) { SS.toast('Утверждение заблокировано: см. вкладку «Проверки»', 'err'); return; }
    if (!st.cap.date) { SS.toast('Задайте дату выдачи: она обязательна в паспорте и договоре (ст. 23.1 ЗоЗПП)', 'err'); return; }
    askComment('Утвердить и заморозить версию', function (t) { return saveVersion('Утверждена', t); });
  });
  /* ---------- паспорт капсулы для ателье и карточки показа ---------- */
  var PRINT_CSS = 'body{font:13px/1.45 system-ui,sans-serif;color:#1d1b1a;margin:24px}h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:18px 0 6px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:4px 6px;text-align:left;vertical-align:top}.m{color:#6f6a66}.w{color:#b26a00}.sw{display:inline-block;width:14px;height:14px;border:1px solid #999;vertical-align:middle;margin-right:4px}.card{display:inline-block;width:260px;border:1px solid #ccc;border-radius:10px;padding:12px;margin:6px;vertical-align:top;page-break-inside:avoid}.big{height:90px;border-radius:8px;margin-bottom:8px}@media print{button{display:none}}';
  var CHOICE = 'цвет по выбору клиентки';
  function colorCell(m) { return m.color ? '<span class="sw" style="background:' + labCss(m.lab) + '"></span>' + esc(m.color) + '<div class="m">Lab ' + m.lab.join(' / ') + ' · допуск ΔE 2</div>' : '<span class="m">' + CHOICE + ' (колонка «Цвет» предзаказа)</span>'; }
  function printWin(title, body) {
    var w = window.open('', '_blank'); if (!w) { SS.toast('Разрешите всплывающие окна для печати', 'err'); return; }
    w.document.write('<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><title>' + esc(title) + '</title><style>' + PRINT_CSS + '</style></head><body><button onclick="print()">Печать</button>' + body + '</body></html>');
    w.document.close();
  }
  function passportHtml() {
    var c = st.cap, f = st.rec.f, ok = c.status === 'Утверждена' || c.status === 'Паспорт передан';
    var spec = {}; (st.kb.raw.special || []).forEach(function (r) { spec[r.name.replace(/&comma;/g, ',')] = r.f['Пометка для ателье'] || r.f['Что меняется']; });
    var h = '<h1>Паспорт капсулы «' + esc(st.rec.name) + '»</h1><div class="m">Версия ' + c.version + ' · ' + esc(c.status || 'Черновик') + (ok ? '' : ' · <b class="w">не утверждена — только для предварительного просмотра</b>') + '</div>' +
      '<table><tr><th>Город</th><td>' + esc(f['Город']) + '</td><th>Дата выдачи</th><td>' + (c.date ? esc(c.date) : '<b class="w">не задана</b>') + '</td></tr><tr><th>Ателье</th><td>' + esc((f['Ателье капсулы'] || '').split(',').join(', ').replace(/&comma;/g, ',')) + '</td><th>Порог партии</th><td>' + c.threshold + ' шт</td></tr>' +
      '<tr><th>Культурный код</th><td colspan="3">' + esc(f['Культурный код'] || '') + '</td></tr></table><h2>Изделия</h2><table><tr><th>Модель</th><th>Ткань и цвет</th><th>Крой</th><th>Варианты лекал и клиентки</th><th>Технология</th><th>Мотив</th></tr>';
    st.set.forEach(function (m) {
      var byV = {};
      st.clients.forEach(function (cl) { var pv = E.pickVariant(m, cl); var k = pv.v ? pv.v.name + (pv.v.pattern ? ' (' + pv.v.pattern + ')' : '') : 'вариант не подобран'; byV[k] = (byV[k] || 0) + 1; });
      var mo = m.motif ? st.kb.motifs[m.motif] || {} : null;
      h += '<tr><td><b>' + esc(m.name) + '</b><div class="m">' + esc(m.kind) + ' · ' + esc(m.role) + '</div></td><td>' + esc(m.material || '') + '<br>' + colorCell(m) + '</td>' +
        '<td>' + esc(m.silhouette) + ', ' + esc(m.fit || '') + '<div class="m">' + esc(m.construction) + '</div></td><td>' + Object.keys(byV).map(function (k) { return esc(k) + ': ' + byV[k]; }).join('<br>') +
        '</td>' +
        '<td>сложность ' + m.complexity + ' · ' + m.hours + ' ч · мин. партия ' + (m.minBatch || '—') + '<div class="m">себестоимость ' + SS.money(m.cost) + '</div></td><td>' + (mo ? esc(mo.name) + '<div class="m">' + esc(mo.status || '') + '</div>' : '—') + '</td></tr>';
    });
    var sp = {}; st.clients.forEach(function (cl) { cl.special.forEach(function (s) { (sp[s] = sp[s] || []).push(cl.name); }); });
    if (Object.keys(sp).length) h += '</table><h2>Особые условия клиенток</h2><table><tr><th>Условие</th><th>Клиентки</th><th>Что учитывает ателье</th></tr>' + Object.keys(sp).map(function (s) {
      return '<tr><td><b>' + esc(s) + '</b></td><td>' + esc(sp[s].join(', ')) + '</td><td>' + esc(spec[s] || '—') + '</td></tr>'; }).join('');
    h += '</table><h2>Цвета клиенток</h2><table><tr><th>Клиентка</th><th>Подтон</th><th>Цвета у лица — предложить при заказе</th></tr>' + st.clients.map(function (cl) {
      var a = E.colorAdvice(cl); return '<tr><td>' + esc(cl.name) + '</td><td>' + esc(a.note.split(':')[0]) + '</td><td>' + (a.colors.length ? esc(a.colors.join(', ')) : '<span class="w">не заданы — подобрать драпировкой</span>') + '</td></tr>'; }).join('');
    return h + '</table><h2>Подписи</h2><p>Координатор: ____________ &nbsp; Технолог ателье (технологичность, вариант лекала): ____________</p>';
  }
  $('ss-passport').addEventListener('click', function () {
    printWin('Паспорт · ' + st.rec.name, passportHtml());
    if (st.cap.status === 'Утверждена' && canApprove()) SS.confirmBox('Отметить, что паспорт передан ателье?', 'Отметить').then(function (ok) {
      if (!ok) return; capStatusId('Паспорт передан').then(function (sid) { return SS.update(T.capsule, st.rec.id, { 'Статус капсулы': sid }); }).then(function () { journal('Паспорт передан ателье'); loadCaps(); });
    });
  });
  function cardsHtml() {
    var auto = st.clients.filter(function (c) { return !E.needsStylist(st.kb, c); });
    return '<h1>' + esc(st.rec.name) + '</h1><div class="m">Карточки для показа · ' + SS.today() + '</div>' + st.set.map(function (m) {
      var why = E.explainText(m.name, E.explainModel(m, auto, st.cap, st.ev.mx, st.kb));
      return '<div class="card"><div class="big" style="background:' + (m.photo ? 'url(' + esc(SS.fileUrl(m.photo)) + ') center/cover' : m.color ? labCss(m.lab) : '#eee') + '"></div><b>' + esc(m.name) + '</b><div class="m">' + esc(m.color || CHOICE) + ' · ' + esc(m.material || '') + '</div><div><b>' + SS.money(m.price) + '</b></div><p>' + esc(why) + '</p>' + (st.notes[m.id] ? '<p><i>' + esc(st.notes[m.id]) + '</i></p>' : '') + '</div>';
    }).join('');
  }
  $('ss-cards').addEventListener('click', function () {
    var key = 'ss-cards-' + (st.rec ? st.rec.id : ''), html = '';
    try { html = cardsHtml(); localStorage.setItem(key, html); } catch (e) { html = localStorage.getItem(key) || ''; }
    if (!html) { SS.toast('Нет карточек', 'err'); return; }
    printWin('Карточки · ' + (st.rec ? st.rec.name : ''), html);
  });
  /* офлайн: при запуске без сети открываем последние карточки из кэша */
  window.addEventListener('offline', function () { SS.toast('Нет сети — карточки показа доступны из кэша', 'ok'); });
  $('ss-new-cap').hidden = !SS.canWrite(T.capsule);
  $('ss-new-cap').addEventListener('click', function () { SS.form({ tableId: T.capsule, title: 'Новая капсула', onSaved: function (r, id) { if (id) localStorage.setItem('ss-st-cap', id); loadCaps(); } }); });
  window.addEventListener('beforeunload', function (e) { if (st.dirty) { e.preventDefault(); e.returnValue = ''; } });
  loadCaps().catch(function (e) { SS.fail($('ss-board'), e); });
})();
