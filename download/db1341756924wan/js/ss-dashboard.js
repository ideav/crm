/* СвойСтиль — Сводка: ключевые показатели пилота */
(function () {
  var T = window.SS_T, R = window.SS_R, esc = SS.esc;
  var root = document.getElementById('ss-dash');
  function bars(items, fmt, cls) {
    var max = Math.max.apply(null, items.map(function (x) { return x.v; }).concat([1]));
    return '<div class="ss-bars">' + items.map(function (x) {
      return '<div class="ss-bar"><span title="' + esc(x.k) + '">' + esc(x.k) + '</span><div class="ss-progress ' + (cls || '') + '"><i style="width:' + Math.round(x.v / max * 100) + '%"></i></div><b>' + (fmt ? fmt(x.v) : x.v) + '</b></div>';
    }).join('') + '</div>';
  }
  Promise.all([SS.get('report/' + R.progress + '?JSON_KV'), SS.rows(T.order), SS.rows(T.client), SS.rows(T.batch), SS.rows(T.atelier)])
    .then(function (res) {
      var camps = res[0] || [], orders = res[1], clients = res[2], batches = res[3], ateliers = res[4];
      var live = orders.filter(function (o) { return o.f['Статус предзаказа'] !== 'Отменён'; });
      var price = {}; camps.forEach(function (c) { price[c.id] = +c.price || 0; });
      var amt = function (o) { return +o.f['Сумма'] || price[o.ref['Кампания']] || 0; };
      var revenue = live.reduce(function (s, o) { return s + amt(o); }, 0);
      var paid = live.reduce(function (s, o) { return s + (+o.f['Предоплата'] || 0); }, 0);
      var openC = camps.filter(function (c) { return ['Сбор предзаказов', 'Закрытый показ', 'Образцы'].indexOf(c.status) >= 0; });
      var inWork = batches.filter(function (b) { return ['Передана в хаб', 'Готова'].indexOf(b.f['Статус партии']) < 0; });
      var byClient = {}; live.forEach(function (o) { byClient[o.ref['Клиентка']] = (byClient[o.ref['Клиентка']] || 0) + 1; });
      var repeat = Object.keys(byClient).filter(function (k) { return byClient[k] > 1; }).length;
      var activeAt = ateliers.filter(function (a) { return a.f['Статус партнёрства'] === 'Активный партнёр'; }).length;
      var kpi = [
        ['Открытые кампании', openC.length, 'идёт сбор предзаказов или показы'],
        ['Предзаказы', SS.num(live.length), 'без отменённых'],
        ['Выручка по предзаказам', SS.money(revenue), 'оплачено: ' + SS.money(paid)],
        ['Клиентки', SS.num(clients.length), 'повторные покупки: ' + repeat],
        ['Партии в пошиве', inWork.length, 'изделий: ' + SS.num(inWork.reduce(function (s, b) { return s + (+b.f['Количество, шт'] || 0); }, 0))],
        ['Ателье-партнёры', activeAt + ' из ' + ateliers.length, 'активные / все в сети']
      ];
      var h = '<div class="ss-grid ss-grid-kpi">' + kpi.map(function (k) {
        return '<div class="ss-card ss-kpi"><div class="ss-kpi-l">' + esc(k[0]) + '</div><div class="ss-kpi-v">' + esc(k[1]) + '</div><div class="ss-kpi-d">' + esc(k[2]) + '</div></div>';
      }).join('') + '</div>';
      h += '<div class="ss-section-title"><h2>Сбор предзаказов по кампаниям</h2><span class="ss-muted ss-small">пошив стартует при достижении порога</span></div><div class="ss-grid ss-grid-cards">';
      camps.forEach(function (c) {
        var act = +c.active || 0, th = +c.threshold || 30, pct = Math.min(100, Math.round(act / th * 100));
        h += '<div class="ss-card"><div style="display:flex;justify-content:space-between;gap:8px"><b>' + esc(c.capsule) + '</b>' + SS.chip(c.status) + '</div>' +
          '<div class="ss-muted ss-small">' + esc(c.city) + ' · ' + esc(c.start) + ' — ' + esc(c.finish) + '</div>' +
          '<div class="ss-progress ' + (act >= th ? 'ok' : '') + '"><i style="width:' + pct + '%"></i></div>' +
          '<div class="ss-small"><b>' + act + '</b> из ' + th + ' предзаказов · оплачено ' + SS.money(c.paid) + '</div></div>';
      });
      h += '</div>';
      var st = {}; orders.forEach(function (o) { var k = o.f['Статус предзаказа'] || 'Новый'; st[k] = (st[k] || 0) + 1; });
      var fig = {}; clients.forEach(function (c) { var k = c.f['Тип фигуры'] || 'Не определён'; fig[k] = (fig[k] || 0) + 1; });
      var load = {}; inWork.forEach(function (b) { var k = b.f['Ателье']; load[k] = (load[k] || 0) + (+b.f['Количество, шт'] || 0); });
      var city = {}; live.forEach(function (o) { var k = (o.f['Хаб выдачи'] || '').replace('Хаб ', '').split(' · ')[0] || '—'; city[k] = (city[k] || 0) + amt(o); });
      function toArr(o) { return Object.keys(o).map(function (k) { return { k: k, v: o[k] }; }).sort(function (a, b) { return b.v - a.v; }); }
      h += '<div class="ss-grid ss-grid-2" style="margin-top:14px">' +
        '<div class="ss-card"><h3>Предзаказы по статусам</h3>' + bars(toArr(st)) + '</div>' +
        '<div class="ss-card"><h3>Типы фигур клиенток</h3>' + bars(toArr(fig)) + '<div class="ss-muted ss-small">Под самые частые типы стоит проектировать следующие капсулы.</div></div>' +
        '<div class="ss-card"><h3>Загрузка ателье (изделий в работе)</h3>' + (inWork.length ? bars(toArr(load), null, 'ok') : '<div class="ss-empty">Нет партий в работе</div>') + '</div>' +
        '<div class="ss-card"><h3>Выручка по городам</h3>' + bars(toArr(city), SS.money) + '</div></div>';
      root.innerHTML = h;
    }).catch(function (e) { SS.fail(root, e); });
})();
