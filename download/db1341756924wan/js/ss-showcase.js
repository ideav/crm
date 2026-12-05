/* СвойСтиль — Витрина: капсулы и сбор предзаказов, подбор по фигуре */
(function () {
  var T = window.SS_T, R = window.SS_R, esc = SS.esc;
  var grid = document.getElementById('ss-shop'), fCity = document.getElementById('ss-f-city'), fFig = document.getElementById('ss-f-fig');
  var camps = [], caps = {}, prog = {}, figs = [], myFig = '';
  var isGuest = SS.cfg.role === 'guest' || SS.cfg.user === 'guest';
  var isClient = SS.canWrite(T.order) && SS.cfg.role === 'клиентка';

  Promise.all([SS.rows(T.campaign), SS.rows(T.capsule), SS.get('report/' + R.progress + '?JSON_KV').catch(function () { return []; }), SS.rowsCached(T.fig)]).then(function (res) {
    camps = res[0].filter(function (c) { return c.f['Статус кампании'] !== 'Завершена'; });
    res[1].forEach(function (c) { caps[c.id] = c; });
    (res[2] || []).forEach(function (p) { prog[p.id] = p; });
    figs = res[3];
    figs.forEach(function (f) { fFig.add(new Option(f.name, f.name)); });
    var cities = {}; camps.forEach(function (c) { cities[c.f['Город']] = 1; });
    Object.keys(cities).sort().forEach(function (c) { fCity.add(new Option(c, c)); });
    return Promise.all(Object.keys(caps).map(function (id) { return SS.rows(T.item, { parent: id }).then(function (it) { caps[id].items = it; }).catch(function () { caps[id].items = []; }); }));
  }).then(render).catch(function (e) { SS.fail(grid, e); });

  function render() {
    var list = camps.filter(function (c) {
      var cap = caps[c.ref['Капсула']] || { f: {} };
      return (!fCity.value || c.f['Город'] === fCity.value) && (!fFig.value || cap.f['Тип фигуры'] === fFig.value);
    });
    list.sort(function (a, b) { var A = caps[a.ref['Капсула']], B = caps[b.ref['Капсула']]; return ((B && B.f['Тип фигуры'] === myFig) ? 1 : 0) - ((A && A.f['Тип фигуры'] === myFig) ? 1 : 0); });
    if (!list.length) { grid.innerHTML = '<div class="ss-empty">Под выбранные условия капсул пока нет — загляните позже, коллекции обновляются каждые 3 месяца.</div>'; return; }
    grid.innerHTML = list.map(function (c) {
      var cap = caps[c.ref['Капсула']] || { f: {}, items: [] }, p = prog[c.id] || {};
      var act = +p.active || 0, th = +c.f['Порог, шт'] || 30, pct = Math.min(100, Math.round(act / th * 100));
      var match = myFig && cap.f['Тип фигуры'] === myFig;
      var open = ['Сбор предзаказов', 'Закрытый показ'].indexOf(c.f['Статус кампании']) >= 0;
      var btn = '';
      if (open && isClient) btn = '<a class="ss-btn ss-btn-primary" data-create="' + T.order + '" href="/' + SS.db + '/my?camp=' + c.id + '">Оформить предзаказ</a>';
      else if (open && isGuest) btn = '<a class="ss-btn ss-btn-primary" href="/start.html?db=' + SS.db + '">Войти и оформить предзаказ</a>';
      return '<div class="ss-card"' + (match ? ' style="border-color:var(--ss-accent)"' : '') + '><div class="ss-cover"' + (cap.f['Фото'] ? ' style="background-image:url(' + esc(SS.fileUrl(cap.f['Фото'])) + ')"' : '') + '>' + esc(cap.name || c.f['Капсула']) + '</div>' +
        (match ? '<div class="ss-chip c-red" style="margin-bottom:6px">Подходит вашей фигуре</div>' : '') +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px"><span class="ss-chip c-sand">' + esc(c.f['Город']) + '</span><span class="ss-chip">' + (SS.FIG_ICON[cap.f['Тип фигуры']] || '') + ' ' + esc(cap.f['Тип фигуры']) + '</span>' + SS.chip(c.f['Статус кампании']) + '</div>' +
        '<div class="ss-small">' + esc(cap.f['Культурный код']) + '</div>' +
        '<ul class="ss-list-inline ss-small">' + (cap.items || []).map(function (i) { return '<li>' + esc(i.name) + ' <span class="ss-muted">· ' + esc(i.f['Ткань']) + '</span></li>'; }).join('') + '</ul>' +
        '<div class="ss-progress ' + (act >= th ? 'ok' : '') + '"><i style="width:' + pct + '%"></i></div>' +
        '<div class="ss-small">Собрано <b>' + act + '</b> из ' + th + ' предзаказов · до ' + esc(c.f['Окончание сбора']) + '</div>' +
        '<div style="display:flex;align-items:center;justify-content:space-between;margin-top:10px;gap:8px"><b style="font-size:18px">' + SS.money(c.f['Цена предзаказа']) + '</b>' + btn + '</div></div>';
    }).join('');
  }
  fCity.addEventListener('change', render); fFig.addEventListener('change', render);
  document.getElementById('ss-quiz-go').addEventListener('click', function () {
    var v = { 'Обхват груди': document.getElementById('ss-qg').value, 'Обхват талии': document.getElementById('ss-qt').value, 'Обхват бёдер': document.getElementById('ss-qb').value };
    var r = SS.classify(v), out = document.getElementById('ss-quiz-out');
    if (!r) { out.innerHTML = '<span class="ss-muted">Введите все три обхвата в сантиметрах.</span>'; return; }
    myFig = r.type;
    var f = figs.filter(function (x) { return x.name === r.type; })[0];
    out.innerHTML = '<div class="ss-figure"><div class="ss-fig-badge">' + (SS.FIG_ICON[r.type] || '?') + '</div><div><b>' + esc(r.type) + '</b> <span class="ss-muted ss-small">уверенность ' + r.confidence + '%</span><div class="ss-small">' + esc(f ? f.f['Рекомендации по крою'] : '') + '</div></div></div>';
    render();
  });
})();
