/* СвойСтиль — Кампании предзаказа и показы */
(function () {
  var T = window.SS_T, R = window.SS_R, esc = SS.esc;
  var grid = document.getElementById('ss-camp-grid'), showsBox = document.getElementById('ss-shows');
  var fCity = document.getElementById('ss-f-city'), fStatus = document.getElementById('ss-f-status');
  var canCamp = SS.canWrite(T.campaign), canShow = SS.canWrite(T.show), canBatch = SS.canWrite(T.batch);
  document.querySelectorAll('[data-create="' + T.campaign + '"]').forEach(function (b) { b.hidden = !canCamp; });
  document.querySelectorAll('[data-create="' + T.show + '"]').forEach(function (b) { b.hidden = !canShow; });
  SS.tabs(document.getElementById('ss-root'));
  var camps = [], prog = {}, caps = {};

  function load() {
    return Promise.all([SS.rows(T.campaign), SS.get('report/' + R.progress + '?JSON_KV').catch(function () { return []; }), SS.rows(T.capsule)]).then(function (res) {
      camps = res[0]; prog = {}; (res[1] || []).forEach(function (p) { prog[p.id] = p; });
      caps = {}; res[2].forEach(function (c) { caps[c.id] = c; });
      var cities = {}; camps.forEach(function (c) { cities[c.f['Город']] = 1; });
      if (fCity.options.length <= 1) Object.keys(cities).sort().forEach(function (c) { fCity.add(new Option(c, c)); });
      render(); loadShows();
    }).catch(function (e) { SS.fail(grid, e); });
  }
  function render() {
    var list = camps.filter(function (c) {
      return (!fCity.value || c.f['Город'] === fCity.value) && (!fStatus.value || (fStatus.value === 'open' ? ['Завершена'].indexOf(c.f['Статус кампании']) < 0 : c.f['Статус кампании'] === 'Завершена'));
    });
    if (!list.length) { grid.innerHTML = '<div class="ss-empty">Кампаний не найдено</div>'; return; }
    grid.innerHTML = list.map(function (c) {
      var p = prog[c.id] || {}, act = +p.active || 0, th = +c.f['Порог, шт'] || 30, pct = Math.min(100, Math.round(act / th * 100));
      var cap = caps[c.ref['Капсула']];
      return '<div class="ss-card ss-click" data-id="' + c.id + '">' +
        '<div class="ss-cover">' + esc(c.f['Капсула']) + '</div>' +
        '<div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><b>' + esc(c.name) + '</b></div>' +
        '<div style="margin:6px 0">' + SS.chip(c.f['Статус кампании'], canCamp ? ' data-status="' + c.id + '" data-stop="1" style="cursor:pointer" title="Сменить статус"' : '') + '</div>' +
        '<div class="ss-muted ss-small">' + esc(c.f['Старт сбора']) + ' — ' + esc(c.f['Окончание сбора']) + ' · ' + (cap ? esc(cap.f['Тип фигуры']) : '') + '</div>' +
        '<div class="ss-progress ' + (act >= th ? 'ok' : '') + '"><i style="width:' + pct + '%"></i></div>' +
        '<div class="ss-small"><b>' + act + '</b> из ' + th + ' предзаказов · ' + SS.money(c.f['Цена предзаказа']) + ' за капсулу</div>' +
        (canBatch && act >= th && ['Порог достигнут', 'Сбор предзаказов', 'В производстве'].indexOf(c.f['Статус кампании']) >= 0
          ? '<div style="margin-top:10px"><button class="ss-btn ss-btn-sm ss-btn-primary" data-batch="' + c.id + '" data-stop="1">Запустить пошив</button></div>' : '') +
        '</div>';
    }).join('');
  }
  grid.addEventListener('click', function (e) {
    var st = e.target.closest('[data-status]');
    if (st) {
      var c = camps.filter(function (x) { return x.id === st.getAttribute('data-status'); })[0];
      SS.pickStatus('Статус кампании', T.stCamp, c.f['Статус кампании']).then(function (r) {
        if (!r) return;
        SS.update(T.campaign, c.id, { 'Статус кампании': r.id }).then(function () { SS.toast('Статус изменён', 'ok'); load(); }).catch(function (er) { SS.toast(er.message, 'err'); });
      });
      return;
    }
    var bb = e.target.closest('[data-batch]');
    if (bb) { newBatch(bb.getAttribute('data-batch')); return; }
    var card = e.target.closest('[data-id]');
    if (card) openCamp(camps.filter(function (x) { return x.id === card.getAttribute('data-id'); })[0]);
  });
  function newBatch(campId) {
    var c = camps.filter(function (x) { return x.id === campId; })[0], p = prog[campId] || {};
    SS.form({ tableId: T.batch, title: 'Новая партия пошива', defaults: { 'Кампания': campId, 'Количество, шт': p.active || '', 'Дата передачи': SS.today() },
      onSaved: function () { SS.toast('Партия передана в производство', 'ok'); } });
  }
  function openCamp(c) {
    SS.form({
      tableId: T.campaign, record: c, title: c.name,
      extra: function (wrap) {
        var box = SS.el('<div class="ss-f-wide"><div class="ss-section-title" style="margin:6px 0"><h2 style="font-size:15px">Показы</h2>' +
          (canShow ? '<button class="ss-btn ss-btn-sm" data-create="' + T.show + '">+ Добавить показ</button>' : '') + '</div><div class="ss-shows-in"></div></div>');
        wrap.appendChild(box);
        var inn = box.querySelector('.ss-shows-in');
        function draw() {
          SS.rows(T.show, { parent: c.id }).then(function (rows) {
            SS.table(inn, { rows: rows, empty: 'Показов ещё не было', columns: [
              { label: 'Дата', render: function (r) { return esc(r.name); } }, { label: 'Тип', key: 'Тип показа' }, { label: 'Место', key: 'Место' },
              { label: 'Гостей', key: 'Гостей', num: 1 }, { label: 'Предзаказов', key: 'Предзаказов на показе', num: 1 }],
              onRowClick: function (r) { SS.form({ tableId: T.show, record: r, title: 'Показ ' + r.name, onSaved: draw, onDeleted: draw }); } });
          });
        }
        draw();
        var add = box.querySelector('[data-create]');
        if (add) add.addEventListener('click', function (e) { e.preventDefault(); SS.form({ tableId: T.show, parent: c.id, title: 'Новый показ', defaults: { __name: SS.today(), 'Тип показа': 'Закрытый' }, onSaved: function () { draw(); loadShows(); } }); });
      },
      onSaved: load, onDeleted: load
    });
  }
  function loadShows() {
    Promise.all(camps.map(function (c) { return SS.rows(T.show, { parent: c.id }).then(function (r) { r.forEach(function (x) { x.camp = c; }); return r; }); }))
      .then(function (all) {
        var rows = [].concat.apply([], all).sort(function (a, b) { return SS.dateKey(b.name).localeCompare(SS.dateKey(a.name)); });
        SS.table(showsBox, { rows: rows, empty: 'Показов пока нет', columns: [
          { label: 'Дата', render: function (r) { return esc(r.name); } }, { label: 'Кампания', render: function (r) { return esc(r.camp.name); } },
          { label: 'Тип', key: 'Тип показа' }, { label: 'Место', key: 'Место' }, { label: 'Сообщество', key: 'Сообщество' },
          { label: 'Гостей', key: 'Гостей', num: 1 }, { label: 'Предзаказов', key: 'Предзаказов на показе', num: 1 }],
          onRowClick: function (r) { SS.form({ tableId: T.show, record: r, title: 'Показ ' + r.name, onSaved: loadShows, onDeleted: loadShows }); } });
      });
  }
  document.getElementById('ss-add-camp').addEventListener('click', function () {
    SS.form({ tableId: T.campaign, title: 'Новая кампания предзаказа', defaults: { 'Порог, шт': 30, 'Старт сбора': SS.today() }, onSaved: load });
  });
  document.getElementById('ss-add-show').addEventListener('click', function () {
    SS.pickParent('Новый показ', 'Кампания', camps.map(function (c) { return { id: c.id, label: c.name }; })).then(function (pid) {
      if (pid) SS.form({ tableId: T.show, parent: pid, title: 'Новый показ', defaults: { __name: SS.today(), 'Тип показа': 'Закрытый' }, onSaved: loadShows });
    });
  });
  fCity.addEventListener('change', render); fStatus.addEventListener('change', render);
  load();
})();
