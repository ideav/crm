/* СвойСтиль — Предзаказы, выдача и фит-чеки */
(function () {
  var T = window.SS_T, esc = SS.esc;
  var box = document.getElementById('ss-orders'), fitBox = document.getElementById('ss-fits');
  var q = document.getElementById('ss-q'), fCamp = document.getElementById('ss-f-camp'), fSt = document.getElementById('ss-f-st');
  var canOrder = SS.canWrite(T.order), canFit = SS.canWrite(T.fit);
  document.getElementById('ss-add-order').hidden = !canOrder;
  document.getElementById('ss-add-fit').hidden = !canFit;
  SS.tabs(document.getElementById('ss-root'));
  var orders = [], stMeta = null;
  var subIdx = -1;

  function label(o) { return '№' + o.name + ' · ' + o.f['Клиентка'] + ' · ' + (o.f['Кампания'] || '').split(' · ')[1]; }
  function load() {
    return Promise.all([SS.rows(T.order), SS.meta(T.order), SS.rowsCached(T.campaign)]).then(function (res) {
      campsList = res[2];
      orders = res[0].sort(function (a, b) { return (+b.name) - (+a.name); });
      stMeta = res[1];
      stMeta.reqs.forEach(function (r, i) { if (r.arr_id) subIdx = i + 1; });
      var camps = {}; orders.forEach(function (o) { camps[o.ref['Кампания']] = o.f['Кампания']; });
      if (fCamp.options.length <= 1) Object.keys(camps).forEach(function (id) { fCamp.add(new Option(camps[id], id)); });
      render(); renderFits();
    }).catch(function (e) { SS.fail(box, e); });
  }
  var stCol = function () { return stMeta && stMeta.reqs.filter(function (r) { return r.name === 'Статус предзаказа'; })[0]; };
  function canStatus() { var c = stCol(); return canOrder && c && (SS.isAdmin() || !SS.grants[String(c.id)] || SS.grants[String(c.id)] === 'WRITE'); }
  function render() {
    var s = q.value.toLowerCase();
    var list = orders.filter(function (o) {
      if (fCamp.value && o.ref['Кампания'] !== fCamp.value) return false;
      if (fSt.value && o.f['Статус предзаказа'] !== fSt.value) return false;
      return !s || (o.name + ' ' + o.f['Клиентка'] + ' ' + o.f['Комментарий']).toLowerCase().indexOf(s) >= 0;
    });
    var sum = list.reduce(function (a, o) { return a + (o.f['Статус предзаказа'] === 'Отменён' ? 0 : (+o.f['Сумма'] || priceOf(o))); }, 0);
    var paid = list.reduce(function (a, o) { return a + (+o.f['Предоплата'] || 0); }, 0);
    document.getElementById('ss-orders-sum').textContent = list.length + ' предзаказов · на сумму ' + SS.money(sum) + ' · оплачено ' + SS.money(paid);
    var cs = canStatus();
    SS.table(box, { rows: list, empty: 'Предзаказов не найдено', onRowClick: openOrder, columns: [
      { label: '№', render: function (o) { return '<b>' + esc(o.name) + '</b>'; } },
      { label: 'Дата', key: 'Дата предзаказа' }, { label: 'Клиентка', key: 'Клиентка' },
      { label: 'Кампания', render: function (o) { return esc(o.f['Кампания']); } },
      { label: 'Статус', render: function (o) { return SS.chip(o.f['Статус предзаказа'] || 'Новый', cs ? ' data-st="' + o.id + '" data-stop="1" style="cursor:pointer" title="Сменить статус"' : ''); } },
      { label: 'Сумма', num: 1, render: function (o) { return o.f['Сумма'] ? SS.money(o.f['Сумма']) : '<span class="ss-muted" title="Сумма будет взята из цены кампании при смене статуса">' + SS.money(priceOf(o)) + '</span>'; } },
      { label: 'Оплачено', num: 1, render: function (o) { return SS.money(o.f['Предоплата']); } },
      { label: 'Хаб выдачи', key: 'Хаб выдачи' },
      { label: '', render: function (o) { return cs && o.f['Статус предзаказа'] === 'Готов к выдаче' ? '<button class="ss-btn ss-btn-sm ss-btn-primary" data-give="' + o.id + '" data-stop="1">Выдать</button>' : ' '; } }
    ] });
  }
  box.addEventListener('click', function (e) {
    var g = e.target.closest('[data-give]');
    if (g) {
      var o = byId(g.getAttribute('data-give'));
      SS.update(T.order, o.id, { 'Статус предзаказа': statusId('Выдан'), 'Предоплата': o.f['Сумма'] }).then(function () { SS.toast('Заказ №' + o.name + ' выдан', 'ok'); load(); })
        .catch(function (er) { SS.toast(er.message, 'err'); });
      return;
    }
    var st = e.target.closest('[data-st]');
    if (st) {
      var o2 = byId(st.getAttribute('data-st'));
      SS.pickStatus('Статус предзаказа №' + o2.name, T.stOrder, o2.f['Статус предзаказа']).then(function (r) {
        if (!r) return;
        var upd = { 'Статус предзаказа': r.id };
        if (!o2.f['Сумма'] && priceOf(o2)) upd['Сумма'] = priceOf(o2);
        SS.update(T.order, o2.id, upd).then(function () { SS.toast('Статус изменён', 'ok'); load(); }).catch(function (er) { SS.toast(er.message, 'err'); });
      });
    }
  });
  var stDict = [], clientsList = [], campsList = [];
  if (canOrder) { SS.rowsCached(T.client).then(function (l) { clientsList = l; }); }
  SS.rowsCached(T.stOrder).then(function (l) { stDict = l; });
  function statusId(n) { var r = stDict.filter(function (x) { return x.name === n; })[0]; return r ? r.id : ''; }
  function priceOf(o) { var c = campsList.filter(function (k) { return k.id === o.ref['Кампания']; })[0]; return c ? +c.f['Цена предзаказа'] || 0 : 0; }
  function byId(id) { return orders.filter(function (o) { return o.id === id; })[0]; }
  function fitsSection(o, wrap) {
    var sec = SS.el('<div class="ss-f-wide"><div class="ss-section-title" style="margin:6px 0"><h2 style="font-size:15px">Фит-чеки — отзывы о посадке</h2>' +
      (canFit ? '<button class="ss-btn ss-btn-sm" data-create="' + T.fit + '">+ Добавить фит-чек</button>' : '') + '</div><div class="ss-fit-in"></div></div>');
    wrap.appendChild(sec);
    var inn = sec.querySelector('.ss-fit-in');
    function draw() {
      SS.rows(T.fit, { parent: o.id }).then(function (rows) {
        SS.table(inn, { rows: rows, empty: 'Отзывов пока нет', columns: [
          { label: 'Дата', render: function (r) { return esc(r.name); } },
          { label: 'Посадка', render: function (r) { var n = +r.f['Оценка посадки'] || 0; return '<span style="color:var(--ss-accent)">' + '★★★★★'.slice(0, n) + '</span><span class="ss-muted">' + '★★★★★'.slice(0, 5 - n) + '</span>'; } },
          { label: 'Что поправить', key: 'Что поправить' }, { label: 'Купила бы снова', render: function (r) { var v = r.f['Купила бы снова']; return v && v !== '0' ? 'Да' : 'Нет'; } }],
          onRowClick: function (r) { SS.form({ tableId: T.fit, record: r, title: 'Фит-чек ' + r.name, hide: ['Аккаунт'], onSaved: draw, onDeleted: draw }); } });
      });
    }
    draw();
    var add = sec.querySelector('[data-create]');
    if (add) add.addEventListener('click', function (e) { e.preventDefault(); newFit(o, draw); });
  }
  function newFit(o, after) {
    SS.form({ tableId: T.fit, parent: o.id, title: 'Фит-чек по заказу №' + o.name, hide: ['Аккаунт'],
      defaults: { __name: SS.today(), 'Оценка посадки': 5, 'Аккаунт': o.ref['Аккаунт'] || '' }, onSaved: function () { after && after(); load(); } });
  }
  function openOrder(o) {
    SS.form({ tableId: T.order, record: o, title: 'Предзаказ №' + o.name, hide: ['Аккаунт'], extra: function (wrap) { fitsSection(o, wrap); }, onSaved: load, onDeleted: load });
  }
  function renderFits() {
    var list = orders.filter(function (o) { return ['Выдан', 'Готов к выдаче'].indexOf(o.f['Статус предзаказа']) >= 0; });
    SS.table(fitBox, { rows: list, empty: 'Выданных заказов пока нет', onRowClick: function (o) {
      var w = document.createElement('div'); w.style.display = 'contents'; fitsSection(o, w);
      SS.modal('Фит-чеки по заказу №' + o.name + ' — ' + o.f['Клиентка'], w, [{ label: 'Закрыть', onClick: function (c) { c(); load(); } }]);
    }, columns: [
      { label: '№', render: function (o) { return '<b>' + esc(o.name) + '</b>'; } }, { label: 'Клиентка', key: 'Клиентка' },
      { label: 'Кампания', key: 'Кампания' }, { label: 'Статус', render: function (o) { return SS.chip(o.f['Статус предзаказа']); } },
      { label: 'Фит-чеков', num: 1, render: function (o) { return esc(o.raw[subIdx] || 0); } }] });
  }
  document.getElementById('ss-add-order').addEventListener('click', function () {
    SS.form({ tableId: T.order, title: 'Новый предзаказ', hide: ['Аккаунт'], defaults: { 'Дата предзаказа': SS.today(), 'Статус предзаказа': statusId('Новый'), 'Предоплата': 0 },
      beforeSave: function (vals, f, m) {
        if (!vals['Клиентка'] || !vals['Кампания']) { SS.toast('Выберите клиентку и кампанию', 'err'); return false; }
        var cl = clientsList.filter(function (c) { return c.id === vals['Клиентка']; })[0];
        if (cl && cl.ref['Аккаунт']) f['t' + SS.reqId(m, 'Аккаунт')] = cl.ref['Аккаунт'];
        if (cl && !vals['Хаб выдачи'] && cl.ref['Хаб']) f['t' + SS.reqId(m, 'Хаб выдачи')] = cl.ref['Хаб'];
        var cp = campsList.filter(function (c) { return c.id === vals['Кампания']; })[0];
        if (cp && !vals['Сумма']) f['t' + SS.reqId(m, 'Сумма')] = cp.f['Цена предзаказа'];
      }, onSaved: load });
  });
  document.getElementById('ss-add-fit').addEventListener('click', function () {
    var list = orders.filter(function (o) { return ['Выдан', 'Готов к выдаче'].indexOf(o.f['Статус предзаказа']) >= 0; });
    SS.pickParent('Новый фит-чек', 'Выданный заказ', list.map(function (o) { return { id: o.id, label: label(o) }; })).then(function (id) { if (id) newFit(byId(id)); });
  });
  [q, fCamp, fSt].forEach(function (x) { x.addEventListener('input', render); x.addEventListener('change', render); });
  load();
})();
