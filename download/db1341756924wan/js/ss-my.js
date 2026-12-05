/* СвойСтиль — Мой кабинет клиентки: профиль, замеры, тип фигуры, предзаказы, фит-чеки */
(function () {
  var T = window.SS_T, R = window.SS_R, esc = SS.esc;
  var root = document.getElementById('ss-my');
  var me = null, figs = [], camps = [], prog = {};
  var canOrder = SS.canWrite(T.order), canMeas = SS.canWrite(T.meas), canFit = SS.canWrite(T.fit);

  function load() {
    return Promise.all([SS.rows(T.client), SS.rowsCached(T.fig), SS.rows(T.campaign), SS.get('report/' + R.progress + '?JSON_KV').catch(function () { return []; })]).then(function (res) {
      var mine = res[0].filter(function (c) { return !SS.cfg.userId || c.ref['Аккаунт'] === String(SS.cfg.userId); });
      me = mine[0] || null; figs = res[1]; camps = res[2]; prog = {}; (res[3] || []).forEach(function (p) { prog[p.id] = p; });
      if (!me) { root.innerHTML = '<div class="ss-card"><h3>Профиль клиентки не найден</h3><div class="ss-muted">Обратитесь в хаб «СвойСтиль» — администратор привяжет вашу анкету к этому входу.</div></div>'; return; }
      return Promise.all([SS.rows(T.meas, { parent: me.id }), SS.rows(T.order)]).then(function (r2) {
        draw(r2[0], r2[1]);
        var qc = new URLSearchParams(location.search).get('camp');
        if (qc && canOrder && !load.done) { load.done = 1; newOrder(qc); }
      });
    }).catch(function (e) { SS.fail(root, e); });
  }
  function figInfo(name) { return figs.filter(function (f) { return f.name === name; })[0]; }
  function draw(meas, orders) {
    meas.sort(function (a, b) { return SS.dateKey(b.name).localeCompare(SS.dateKey(a.name)); });
    var last = meas[0], figName = (last && last.f['Тип фигуры']) || me.f['Тип фигуры'], fi = figInfo(figName);
    var h = '<div class="ss-grid ss-grid-2">' +
      '<div class="ss-card"><div class="ss-figure"><div class="ss-fig-badge">' + (SS.FIG_ICON[figName] || '?') + '</div><div><div class="ss-muted ss-small">Ваш тип фигуры</div><h3 style="margin:2px 0">' + esc(figName || 'ещё не определён') + '</h3>' +
      '<div class="ss-small">' + esc(fi ? fi.f['Рекомендации по крою'] : 'Добавьте замер — подберём тип фигуры и капсулы под него.') + '</div></div></div></div>' +
      '<div class="ss-card"><h3>' + esc(me.name) + '</h3><div class="ss-small">' + esc(me.f['Телефон']) + ' · ' + esc(me.f['Email']) + '</div>' +
      '<div class="ss-small ss-muted">Хаб выдачи: ' + esc(me.f['Хаб']) + ' · ' + esc(me.f['Город']) + '</div>' +
      '<div style="margin-top:10px"><button class="ss-btn ss-btn-sm" id="ss-edit-me">Изменить контакты</button></div></div></div>';
    h += '<div class="ss-section-title"><h2>Мои предзаказы</h2></div><div id="ss-my-orders"></div>';
    h += '<div class="ss-section-title"><h2>Мои замеры</h2></div><div id="ss-my-meas"></div>';
    h += '<div class="ss-section-title"><h2>Капсулы под мою фигуру</h2><a class="ss-btn ss-btn-sm" href="/' + SS.db + '/showcase">Вся витрина</a></div><div class="ss-grid ss-grid-cards" id="ss-my-caps"></div>';
    root.innerHTML = h;
    SS.table(document.getElementById('ss-my-orders'), { rows: orders, empty: 'Предзаказов пока нет — выберите капсулу на витрине', onRowClick: openOrder, columns: [
      { label: '№', render: function (o) { return '<b>' + esc(o.name) + '</b>'; } }, { label: 'Дата', key: 'Дата предзаказа' }, { label: 'Кампания', key: 'Кампания' },
      { label: 'Статус', render: function (o) { return SS.chip(o.f['Статус предзаказа'] || 'Новый'); } },
      { label: 'Сумма', num: 1, render: function (o) { return SS.money(o.f['Сумма']); } }, { label: 'Оплачено', num: 1, render: function (o) { return SS.money(o.f['Предоплата']); } }] });
    SS.table(document.getElementById('ss-my-meas'), { rows: meas, empty: 'Замеров пока нет', onRowClick: function (r) { measForm(r); }, columns: [
      { label: 'Дата', render: function (r) { return esc(r.name); } }, { label: 'Кто снимал', key: 'Кто снимал' }, { label: 'Рост', key: 'Рост', num: 1 },
      { label: 'Грудь', key: 'Обхват груди', num: 1 }, { label: 'Талия', key: 'Обхват талии', num: 1 }, { label: 'Бёдра', key: 'Обхват бёдер', num: 1 },
      { label: 'Тип фигуры', key: 'Тип фигуры' }] });
    var capsBox = document.getElementById('ss-my-caps');
    SS.rows(T.capsule).then(function (caps) {
      var mineCaps = caps.filter(function (c) { return !figName || c.f['Тип фигуры'] === figName; });
      if (!mineCaps.length) mineCaps = caps;
      capsBox.innerHTML = mineCaps.map(function (c) {
        var camp = camps.filter(function (k) { return k.ref['Капсула'] === c.id && ['Сбор предзаказов', 'Закрытый показ'].indexOf(k.f['Статус кампании']) >= 0; })[0];
        return '<div class="ss-card"><div class="ss-cover">' + esc(c.name) + '</div><div class="ss-small ss-muted">' + esc(c.f['Город']) + ' · ' + esc(c.f['Сезон']) + '</div>' +
          '<div class="ss-small" style="margin:6px 0">' + esc(c.f['Культурный код']) + '</div><b>' + SS.money(c.f['Цена капсулы']) + '</b>' +
          (camp && canOrder ? '<div style="margin-top:8px"><button class="ss-btn ss-btn-sm ss-btn-primary" data-camp="' + camp.id + '">Оформить предзаказ</button></div>' : '<div class="ss-muted ss-small" style="margin-top:8px">Сбор предзаказов сейчас закрыт</div>') + '</div>';
      }).join('');
    });
    var e1 = document.getElementById('ss-edit-me');
    e1.addEventListener('click', function () { SS.form({ tableId: T.client, record: me, title: 'Мои контакты', only: ['Телефон', 'Email', 'Хаб', 'Сообщество'], hide: ['__name'], allowDelete: false, onSaved: load }); });
    myOrders = orders;
    capsBox.addEventListener('click', function (e) { var b = e.target.closest('[data-camp]'); if (b) newOrder(b.getAttribute('data-camp')); });
  }
  function newOrder(campId) {
    var open = camps.filter(function (k) { return ['Сбор предзаказов', 'Закрытый показ'].indexOf(k.f['Статус кампании']) >= 0; });
    var pick = campId ? Promise.resolve(campId) : SS.pickParent('Оформить предзаказ', 'Кампания (капсула)', open.map(function (k) { return { id: k.id, label: k.name + ' — ' + SS.money(k.f['Цена предзаказа']) }; }));
    pick.then(function (cid) {
      if (!cid) return;
      var k = camps.filter(function (x) { return x.id === cid; })[0];
      SS.form({ tableId: T.order, title: 'Предзаказ: ' + k.name, only: ['Хаб выдачи', 'Комментарий'], hide: ['__name'],
        defaults: { 'Хаб выдачи': me.ref['Хаб'] },
        beforeSave: function (vals, f, m) {
          f['t' + SS.reqId(m, 'Клиентка')] = me.id; f['t' + SS.reqId(m, 'Кампания')] = cid;
          f['t' + SS.reqId(m, 'Дата предзаказа')] = SS.today(); f['t' + SS.reqId(m, 'Аккаунт')] = SS.cfg.userId;
        },
        extra: function (wrap) { wrap.insertBefore(SS.el('<div class="ss-f-wide ss-small">Капсула: <b>' + esc(k.f['Капсула']) + '</b> · цена ' + SS.money(k.f['Цена предзаказа']) + '. Предоплату внесите в хабе или по ссылке, которую пришлёт администратор. Пошив начнётся, когда наберётся ' + esc(k.f['Порог, шт']) + ' предзаказов.</div>'), wrap.firstChild); },
        onSaved: function () { SS.toast('Предзаказ оформлен! Мы сообщим о старте пошива.', 'ok'); load(); } });
    });
  }
  function measForm(rec) {
    SS.form({ tableId: T.meas, record: rec, parent: me.id, title: rec ? 'Замер ' + rec.name : 'Новый замер', hide: ['Аккаунт', 'Тип фигуры'],
      defaults: { __name: SS.today(), 'Кто снимал': 'Самостоятельно' },
      extra: function (wrap) {
        var hint = SS.el('<div class="ss-f-wide ss-card" style="padding:10px 12px"><div class="ss-figure"><div class="ss-fig-badge">?</div><div><b>Подбор типа фигуры</b><div class="ss-muted ss-small">Достаточно 3 обхватов: груди, талии и бёдер (в см).</div></div></div></div>');
        wrap.insertBefore(hint, wrap.firstChild);
        wrap.addEventListener('input', function () {
          var v = {}; ['Обхват груди', 'Обхват талии', 'Обхват бёдер'].forEach(function (n) { var i = wrap.querySelector('[data-name="' + n + '"] input'); v[n] = i ? i.value : ''; });
          var r = SS.classify(v); if (!r) return;
          hint.querySelector('.ss-fig-badge').textContent = SS.FIG_ICON[r.type] || '?';
          hint.querySelector('b').textContent = r.type + ' · уверенность ' + r.confidence + '%';
          var f = figInfo(r.type); hint.querySelector('.ss-small').textContent = f ? f.f['Рекомендации по крою'] : '';
        });
      },
      beforeSave: function (vals, f, m) {
        var r = SS.classify(vals), fi = r && figInfo(r.type);
        if (fi) f['t' + SS.reqId(m, 'Тип фигуры')] = fi.id;
        if (!rec) f['t' + SS.reqId(m, 'Аккаунт')] = SS.cfg.userId;
      },
      onSaved: load, onDeleted: load });
  }
  function openOrder(o) {
    SS.form({ tableId: T.order, record: o, title: 'Предзаказ №' + o.name, only: ['Дата предзаказа', 'Кампания', 'Статус предзаказа', 'Сумма', 'Предоплата', 'Хаб выдачи', 'Комментарий'], hide: ['__name'], allowDelete: false,
      extra: function (wrap) {
        var issued = ['Выдан', 'Готов к выдаче'].indexOf(o.f['Статус предзаказа']) >= 0;
        var sec = SS.el('<div class="ss-f-wide"><div class="ss-section-title" style="margin:6px 0"><h2 style="font-size:15px">Фит-чек — как села одежда?</h2>' +
          (canFit && issued ? '<button class="ss-btn ss-btn-sm" data-create="' + T.fit + '">+ Добавить фит-чек</button>' : '') + '</div><div class="ss-f-in"></div></div>');
        wrap.appendChild(sec);
        var inn = sec.querySelector('.ss-f-in');
        function d() {
          SS.rows(T.fit, { parent: o.id }).then(function (rows) {
            SS.table(inn, { rows: rows, empty: issued ? 'Расскажите, как села капсула — это улучшит подбор' : 'Фит-чек можно оставить после выдачи заказа',
              onRowClick: function (r) { SS.form({ tableId: T.fit, record: r, hide: ['Аккаунт'], title: 'Фит-чек ' + r.name, onSaved: d, onDeleted: d }); },
              columns: [{ label: 'Дата', render: function (r) { return esc(r.name); } }, { label: 'Оценка', render: function (r) { return '★'.repeat(+r.f['Оценка посадки'] || 0); } }, { label: 'Что поправить', key: 'Что поправить' }] });
          });
        }
        d();
        var add = sec.querySelector('[data-create]');
        if (add) add.addEventListener('click', function (e) {
          e.preventDefault();
          SS.form({ tableId: T.fit, parent: o.id, title: 'Фит-чек по заказу №' + o.name, hide: ['Аккаунт'], defaults: { __name: SS.today(), 'Оценка посадки': 5, 'Купила бы снова': '1' },
            beforeSave: function (v, f, m) { f['t' + SS.reqId(m, 'Аккаунт')] = SS.cfg.userId; }, onSaved: d });
        });
      }, onSaved: load });
  }
  var myOrders = [];
  var bo = document.getElementById('ss-new-order'), bm = document.getElementById('ss-new-meas'), bf = document.getElementById('ss-new-fit');
  bo.hidden = !canOrder; bm.hidden = !canMeas; bf.hidden = !canFit;
  bo.addEventListener('click', function () { if (me) newOrder(); });
  bm.addEventListener('click', function () { if (me) measForm(null); });
  bf.addEventListener('click', function () {
    var issued = myOrders.filter(function (o) { return ['Выдан', 'Готов к выдаче'].indexOf(o.f['Статус предзаказа']) >= 0; });
    if (!issued.length) { SS.toast('Фит-чек можно оставить после выдачи заказа', 'err'); return; }
    SS.pickParent('Фит-чек — как села одежда?', 'Выданный заказ', issued.map(function (o) { return { id: o.id, label: '№' + o.name + ' · ' + o.f['Кампания'] }; })).then(function (id) {
      if (!id) return;
      var o = issued.filter(function (x) { return x.id === id; })[0];
      SS.form({ tableId: T.fit, parent: o.id, title: 'Фит-чек по заказу №' + o.name, hide: ['Аккаунт'], defaults: { __name: SS.today(), 'Оценка посадки': 5, 'Купила бы снова': '1' },
        beforeSave: function (v, f, m) { f['t' + SS.reqId(m, 'Аккаунт')] = SS.cfg.userId; }, onSaved: function () { SS.toast('Спасибо! Отзыв поможет улучшить посадку', 'ok'); } });
    });
  });
  load();
})();
