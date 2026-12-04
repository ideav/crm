/* СвойСтиль — Клиентки и замеры (с подбором типа фигуры) */
(function () {
  var T = window.SS_T, esc = SS.esc;
  var box = document.getElementById('ss-clients'), mBox = document.getElementById('ss-meas');
  var q = document.getElementById('ss-q'), fFig = document.getElementById('ss-f-fig'), fCity = document.getElementById('ss-f-city');
  var canC = SS.canWrite(T.client), canM = SS.canWrite(T.meas);
  document.getElementById('ss-add-client').hidden = !canC;
  document.getElementById('ss-add-meas').hidden = !canM;
  SS.tabs(document.getElementById('ss-root'));
  var clients = [], figs = [], subIdx = -1, picked = null;

  function load() {
    return Promise.all([SS.rows(T.client), SS.rowsCached(T.fig), SS.meta(T.client)]).then(function (res) {
      clients = res[0].sort(function (a, b) { return a.name.localeCompare(b.name, 'ru'); }); figs = res[1];
      res[2].reqs.forEach(function (r, i) { if (r.arr_id) subIdx = i + 1; });
      if (fFig.options.length <= 1) figs.forEach(function (f) { fFig.add(new Option(f.name, f.name)); });
      var cities = {}; clients.forEach(function (c) { cities[c.f['Город']] = 1; });
      if (fCity.options.length <= 1) Object.keys(cities).sort().forEach(function (c) { fCity.add(new Option(c, c)); });
      render(); renderPicker();
    }).catch(function (e) { SS.fail(box, e); });
  }
  function render() {
    var s = q.value.toLowerCase();
    var list = clients.filter(function (c) {
      return (!fFig.value || c.f['Тип фигуры'] === fFig.value) && (!fCity.value || c.f['Город'] === fCity.value) &&
        (!s || (c.name + ' ' + c.f['Телефон'] + ' ' + c.f['Email']).toLowerCase().indexOf(s) >= 0);
    });
    document.getElementById('ss-cl-sum').textContent = 'Найдено: ' + list.length;
    SS.table(box, { rows: list, onRowClick: openClient, empty: 'Клиенток не найдено', columns: [
      { label: 'Клиентка', render: function (c) { return '<b>' + esc(c.name) + '</b>'; } },
      { label: 'Телефон', key: 'Телефон' }, { label: 'Город', key: 'Город' },
      { label: 'Тип фигуры', render: function (c) { return c.f['Тип фигуры'] ? '<span class="ss-chip c-red">' + (SS.FIG_ICON[c.f['Тип фигуры']] || '') + ' ' + esc(c.f['Тип фигуры']) + '</span>' : ''; } },
      { label: 'Сообщество', key: 'Сообщество' }, { label: 'Регистрация', key: 'Дата регистрации' },
      { label: 'Замеров', num: 1, render: function (c) { return esc(c.raw[subIdx] || 0); } }] });
  }
  function figId(name) { var f = figs.filter(function (x) { return x.name === name; })[0]; return f ? f.id : ''; }
  /* форма замера: живой подбор типа фигуры */
  function measForm(client, rec, after) {
    SS.form({ tableId: T.meas, record: rec, parent: client.id, title: rec ? 'Замер ' + rec.name : 'Новый замер — ' + client.name, hide: ['Аккаунт'],
      defaults: { __name: SS.today(), 'Кто снимал': 'Консультант в хабе', 'Аккаунт': client.ref['Аккаунт'] || '' },
      extra: function (wrap) {
        var hint = SS.el('<div class="ss-f-wide ss-card" style="padding:10px 12px"><div class="ss-figure"><div class="ss-fig-badge">?</div><div><b>AI-подбор типа фигуры</b><div class="ss-muted ss-small">Введите обхваты груди, талии и бёдер — тип определится автоматически.</div></div></div></div>');
        wrap.insertBefore(hint, wrap.firstChild);
        function upd() {
          var v = {}; ['Обхват груди', 'Обхват талии', 'Обхват бёдер', 'Ширина плеч'].forEach(function (n) { var i = wrap.querySelector('[data-name="' + n + '"] input'); v[n] = i ? i.value : ''; });
          var r = SS.classify(v);
          if (!r) return;
          hint.querySelector('.ss-fig-badge').textContent = SS.FIG_ICON[r.type] || '?';
          hint.querySelector('b').textContent = r.type + ' · уверенность ' + r.confidence + '%';
          var f = figs.filter(function (x) { return x.name === r.type; })[0];
          hint.querySelector('.ss-small').textContent = f ? f.f['Рекомендации по крою'] : '';
        }
        wrap.addEventListener('input', upd); upd();
      },
      beforeSave: function (vals, f, m) {
        var r = SS.classify(vals);
        if (r) f['t' + SS.reqId(m, 'Тип фигуры')] = figId(r.type);
      },
      onSaved: function () { after && after(); }
    });
  }
  function measSection(c, wrap) {
    var sec = SS.el('<div class="ss-f-wide"><div class="ss-section-title" style="margin:6px 0"><h2 style="font-size:15px">Замеры</h2>' +
      (canM ? '<button class="ss-btn ss-btn-sm" data-create="' + T.meas + '">+ Добавить замер</button>' : '') + '</div><div class="ss-m-in"></div></div>');
    wrap.appendChild(sec);
    var inn = sec.querySelector('.ss-m-in');
    function draw() {
      SS.rows(T.meas, { parent: c.id }).then(function (rows) {
        SS.table(inn, { rows: rows, empty: 'Замеров нет', onRowClick: function (r) { measForm(c, r, draw); }, columns: [
          { label: 'Дата', render: function (r) { return esc(r.name); } }, { label: 'Кто снимал', key: 'Кто снимал' },
          { label: 'Рост', key: 'Рост', num: 1 }, { label: 'Грудь', key: 'Обхват груди', num: 1 }, { label: 'Талия', key: 'Обхват талии', num: 1 },
          { label: 'Бёдра', key: 'Обхват бёдер', num: 1 }, { label: 'Тип фигуры', render: function (r) { return esc(r.f['Тип фигуры']); } }] });
      });
    }
    draw();
    var add = sec.querySelector('[data-create]');
    if (add) add.addEventListener('click', function (e) { e.preventDefault(); measForm(c, null, function () { draw(); syncFigure(c); }); });
  }
  /* тип фигуры клиентки = тип по последнему замеру */
  function syncFigure(c) {
    if (!canC) return;
    SS.rows(T.meas, { parent: c.id }).then(function (rows) {
      rows.sort(function (a, b) { return SS.dateKey(b.name).localeCompare(SS.dateKey(a.name)); });
      var last = rows[0]; if (!last || !last.ref['Тип фигуры'] || last.ref['Тип фигуры'] === c.ref['Тип фигуры']) return;
      SS.update(T.client, c.id, { 'Тип фигуры': last.ref['Тип фигуры'] }).then(function () { SS.toast('Тип фигуры клиентки обновлён: ' + last.f['Тип фигуры'], 'ok'); load(); });
    });
  }
  function openClient(c) {
    SS.form({ tableId: T.client, record: c, title: c.name, hide: ['Аккаунт'], extra: function (wrap) { measSection(c, wrap); }, onSaved: load, onDeleted: load });
  }
  function renderPicker() {
    var host = document.getElementById('ss-meas-pick');
    host.innerHTML = '';
    var cb = SS.combo(clients.map(function (c) { return { id: c.id, label: c.name + ' · ' + (c.f['Город'] || '') }; }), picked ? picked.id : '', 'Найдите клиентку…');
    host.appendChild(cb);
    cb.addEventListener('change', function () {
      picked = clients.filter(function (c) { return c.id === cb.getValue(); })[0] || null;
      drawPicked();
    });
    drawPicked();
  }
  function drawPicked() {
    mBox.innerHTML = '';
    if (!picked) { mBox.innerHTML = '<div class="ss-empty">Выберите клиентку, чтобы увидеть и добавить её замеры</div>'; return; }
    var w = document.createElement('div'); mBox.appendChild(w); measSection(picked, w);
  }
  document.getElementById('ss-add-client').addEventListener('click', function () {
    SS.form({ tableId: T.client, title: 'Новая клиентка', nameLabel: 'ФИО', hide: ['Аккаунт'], defaults: { 'Дата регистрации': SS.today() }, onSaved: load });
  });
  document.getElementById('ss-add-meas').addEventListener('click', function () {
    var go = function (c) { measForm(c, null, function () { syncFigure(c); picked = c; drawPicked(); }); };
    if (picked) go(picked);
    else SS.pickParent('Новый замер', 'Клиентка', clients.map(function (c) { return { id: c.id, label: c.name }; })).then(function (id) {
      if (id) go(clients.filter(function (c) { return c.id === id; })[0]);
    });
  });
  [q, fFig, fCity].forEach(function (x) { x.addEventListener('input', render); x.addEventListener('change', render); });
  load();
})();
