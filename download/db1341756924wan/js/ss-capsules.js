/* СвойСтиль — Капсулы и изделия капсул (дизайнер) */
(function () {
  var T = window.SS_T, esc = SS.esc;
  var grid = document.getElementById('ss-caps'), itemsBox = document.getElementById('ss-items');
  var canCap = SS.canWrite(T.capsule), canItem = SS.canWrite(T.item);
  document.getElementById('ss-add-cap').hidden = !canCap;
  document.getElementById('ss-add-item').hidden = !canItem;
  SS.tabs(document.getElementById('ss-root'));
  var caps = [];

  function load() {
    return SS.rows(T.capsule).then(function (rows) {
      caps = rows;
      return Promise.all(caps.map(function (c) { return SS.rows(T.item, { parent: c.id }).then(function (it) { c.items = it; }); }));
    }).then(function () { render(); renderItems(); }).catch(function (e) { SS.fail(grid, e); });
  }
  function render() {
    if (!caps.length) { grid.innerHTML = '<div class="ss-empty">Капсул пока нет</div>'; return; }
    grid.innerHTML = caps.map(function (c) {
      var cost = (c.items || []).reduce(function (s, i) { return s + (+i.f['Себестоимость пошива'] || 0); }, 0);
      var price = +c.f['Цена капсулы'] || 0, margin = price ? Math.round((price - cost) / price * 100) : 0;
      return '<div class="ss-card ss-click" data-id="' + c.id + '"><div class="ss-cover"' + (c.f['Фото'] ? ' style="background-image:url(' + esc(SS.fileUrl(c.f['Фото'])) + ')"' : '') + '>' + esc(c.name) + '</div>' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px"><span class="ss-chip c-red">' + (SS.FIG_ICON[c.f['Тип фигуры']] || '') + ' ' + esc(c.f['Тип фигуры']) + '</span><span class="ss-chip c-sand">' + esc(c.f['Город']) + '</span><span class="ss-chip">' + esc(c.f['Сезон']) + '</span></div>' +
        '<div class="ss-small ss-muted">Дизайнер: ' + esc(c.f['Дизайнер']) + '</div>' +
        '<div class="ss-small" style="margin-top:6px">' + esc(c.f['Культурный код']) + '</div>' +
        '<ul class="ss-list-inline ss-small">' + (c.items || []).map(function (i) { return '<li>' + esc(i.name) + ' <span class="ss-muted">· ' + esc(i.f['Лекало'].split(' ')[0]) + '</span></li>'; }).join('') + '</ul>' +
        '<div style="margin-top:8px"><b>' + SS.money(price) + '</b> <span class="ss-muted ss-small">· себестоимость пошива ' + SS.money(cost) + ' · маржа ' + margin + '%</span></div></div>';
    }).join('');
  }
  grid.addEventListener('click', function (e) {
    var card = e.target.closest('[data-id]'); if (!card) return;
    var c = caps.filter(function (x) { return x.id === card.getAttribute('data-id'); })[0];
    SS.form({ tableId: T.capsule, record: c, title: 'Капсула «' + c.name + '»', extra: function (wrap) { itemsSection(c, wrap); }, onSaved: load, onDeleted: load });
  });
  function itemsSection(c, wrap) {
    var sec = SS.el('<div class="ss-f-wide"><div class="ss-section-title" style="margin:6px 0"><h2 style="font-size:15px">Изделия капсулы</h2>' +
      (canItem ? '<button class="ss-btn ss-btn-sm" data-create="' + T.item + '">+ Добавить изделие</button>' : '') + '</div><div class="ss-i-in"></div></div>');
    wrap.appendChild(sec);
    var inn = sec.querySelector('.ss-i-in');
    function draw() {
      SS.rows(T.item, { parent: c.id }).then(function (rows) {
        SS.table(inn, { rows: rows, empty: 'Изделий нет', onRowClick: function (r) { SS.form({ tableId: T.item, record: r, title: r.name, onSaved: function () { draw(); load(); }, onDeleted: function () { draw(); load(); } }); },
          columns: [{ label: 'Изделие', render: function (r) { return esc(r.name); } }, { label: 'Вид', key: 'Вид изделия' }, { label: 'Лекало', key: 'Лекало' },
            { label: 'Ткань', key: 'Ткань' }, { label: 'Себестоимость', num: 1, render: function (r) { return SS.money(r.f['Себестоимость пошива']); } }] });
      });
    }
    draw();
    var add = sec.querySelector('[data-create]');
    if (add) add.addEventListener('click', function (e) { e.preventDefault(); SS.form({ tableId: T.item, parent: c.id, title: 'Новое изделие капсулы «' + c.name + '»', onSaved: function () { draw(); load(); } }); });
  }
  function renderItems() {
    var rows = [];
    caps.forEach(function (c) { (c.items || []).forEach(function (i) { i.cap = c; rows.push(i); }); });
    SS.table(itemsBox, { rows: rows, empty: 'Изделий пока нет', onRowClick: function (r) { SS.form({ tableId: T.item, record: r, title: r.name, onSaved: load, onDeleted: load }); },
      columns: [{ label: 'Капсула', render: function (r) { return esc(r.cap.name); } }, { label: 'Изделие', render: function (r) { return '<b>' + esc(r.name) + '</b>'; } },
        { label: 'Вид', key: 'Вид изделия' }, { label: 'Лекало', key: 'Лекало' }, { label: 'Ткань', key: 'Ткань' },
        { label: 'Себестоимость', num: 1, render: function (r) { return SS.money(r.f['Себестоимость пошива']); } }] });
  }
  document.getElementById('ss-add-cap').addEventListener('click', function () { SS.form({ tableId: T.capsule, title: 'Новая капсула', onSaved: load }); });
  document.getElementById('ss-add-item').addEventListener('click', function () {
    SS.pickParent('Новое изделие', 'Капсула', caps.map(function (c) { return { id: c.id, label: c.name }; })).then(function (pid) {
      if (pid) SS.form({ tableId: T.item, parent: pid, title: 'Новое изделие капсулы', onSaved: load });
    });
  });
  load();
})();
