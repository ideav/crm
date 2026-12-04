/* СвойСтиль · профиль клиентки для стилиста (модуль «Стилист», ТЗ раздел 5) */
(function () {
  'use strict';
  var T = window.SS_T, S = window.SS_S, E = window.SSE, esc = SS.esc, box = document.getElementById('ss-pf');
  var FIG_F = ['Размер', 'Ростовая группа', 'Полнотная группа', 'Осанка', 'Форма низа', 'Тип фигуры'];
  var COLOR_F = ['Подтон', 'Контраст', 'Хрома', 'Глубина', 'Сезон (подпись)', 'Цвета у лица', 'Цвета вдали от лица'];
  var LIFE_F = ['Дресс-код на работе', 'Климат и перемещения', 'Уход за одеждой', 'Тело и ощущения', 'Бюджет на вещь', 'Бюджет на капсулу', 'Любимое', 'Нелюбимое', 'Не трогать', 'Нормы закрытости'];
  var cur = null, clients = [];
  function kv(rec, fields) {
    return '<div class="ss-pf-kv">' + fields.map(function (k) { var v = rec.f[k]; if (k === 'Подтон' && v !== '' && v != null) v = (+v > 0 ? 'тёплый +' : +v < 0 ? 'холодный ' : 'нейтральный ') + (+v || '');
      return '<span>' + esc(k) + '</span><span>' + (v === '' || v == null ? '<span class="ss-muted">—</span>' : esc(String(v).replace(/&comma;/g, ','))) + '</span>'; }).join('') + '</div>';
  }
  function section(title, inner, btn) { return '<div class="ss-card"><div class="ss-section-title"><h2 style="font-size:15px">' + esc(title) + '</h2>' + (btn || '') + '</div>' + inner + '</div>'; }
  function edit(fields, title) { SS.form({ tableId: T.client, record: cur, title: title, only: fields, onSaved: function () { open(cur.id); } }); }
  function pick() {
    return SS.rows(T.client).then(function (list) {
      clients = list;
      var want = (/[?&]id=(\d+)/.exec(location.search) || [])[1] || (list[0] && list[0].id);
      var cb = SS.combo(list.map(function (c) { return { id: c.id, label: c.name + ' · ' + (c.f['Город'] || '') }; }), want, 'Клиентка');
      cb.addEventListener('change', function () { var v = cb.getValue(); if (v) { history.replaceState(null, '', '?id=' + v); open(v); } });
      document.getElementById('ss-pf-pick').appendChild(cb);
      if (want) open(want);
    });
  }
  function open(id) {
    box.innerHTML = '<div class="ss-empty">Загрузка…</div>';
    Promise.all([SS.rows(T.client, { extra: '&F_I=' + id }), SS.rows(T.meas, { parent: id }), SS.rows(S.scenario, { parent: id }), SS.rows(S.clientGoal, { parent: id }), SS.rows(S.consent, { parent: id })])
      .then(function (r) { cur = r[0][0]; if (!cur) { box.innerHTML = '<div class="ss-empty">Нет доступа к записи</div>'; return; } renderProfile(r[1], r[2], r[3], r[4]); })
      .catch(function (e) { SS.fail(box, e); });
  }
  function renderProfile(meas, scen, goals, cons) {
    var f = cur.f, w = SS.canWrite(T.client), special = String(f['Особые условия'] || '').split(',').filter(Boolean).map(function (x) { return x.replace(/&comma;/g, ','); });
    var checked = String(f['Профиль проверен стилистом']) === '1';
    meas.sort(function (a, b) { return SS.dateKey(b.name) < SS.dateKey(a.name) ? -1 : 1; });
    var z = meas[0], h = '';
    if (special.length) h += '<div class="ss-card ss-st-alert"><b>Особые условия:</b> ' + esc(special.join('; ')) + '. Автоматических рекомендаций нет, пока стилист не проверит профиль — ' +
      (checked ? '<span class="ss-chip c-green">проверен</span>' : '<span class="ss-chip c-red">не проверен</span>') + (w && !checked ? ' <button class="ss-btn ss-btn-sm ss-btn-primary" id="ss-pf-check">Профиль проверен</button>' : '') +
      (!cons.some(function (c) { return /здоров/i.test(c.name) && String(c.f['Отозвано']) !== '1'; }) ? '<div class="ss-pf-conf">Нет согласия на обработку данных о здоровье (152-ФЗ ст. 10) — данные об особых условиях обрабатывать нельзя.</div>' : '') + '</div>';
    var fig = '';
    if (z) {
      var cls = SS.classify(z.f), idx = E.indices(z.f), lf = E.suggestLowerForm(z.f), warn = [];
      if (cls && f['Тип фигуры'] && cls.type !== f['Тип фигуры']) warn.push('По замеру ' + esc(z.name) + ' класс «' + esc(cls.type) + '» (' + cls.confidence + '%), в профиле — «' + esc(f['Тип фигуры']) + '»');
      if (lf.form && f['Форма низа'] && lf.form !== f['Форма низа']) warn.push('По меркам низа форма «' + esc(lf.form) + '», в профиле — «' + esc(f['Форма низа']) + '»');
      fig += '<div class="ss-pf-src">Замер ' + esc(z.name) + ' · источник: ' + esc(z.f['Источник'] || z.f['Кто снимал'] || '—') + (z.f['Уверенность, %'] ? ' · уверенность ' + esc(z.f['Уверенность, %']) + '%' : '') + ' · замеров всего ' + meas.length + '</div>' +
        '<div class="ss-pf-kv">' + Object.keys(idx).map(function (k) { return '<span>' + esc(k) + '</span><span>' + idx[k] + '</span>'; }).join('') +
        '<span>Класс фигуры (подпись)</span><span>' + (cls ? esc(cls.type) + ' · ' + cls.confidence + '%' : '—') + '</span><span>Форма низа по меркам</span><span>' + (lf.form ? esc(lf.form) + ' · ' + lf.confidence + '%' : '<span class="ss-muted">' + esc(lf.note) + '</span>') + '</span></div>' +
        warn.map(function (x) { return '<div class="ss-pf-conf">⚠ ' + x + '</div>'; }).join('');
    } else fig += '<div class="ss-muted">Замеров нет</div>';
    fig += '<div style="margin-top:8px">' + kv(cur, FIG_F) + '</div><div class="ss-small ss-muted">Ярлык класса — подпись с уверенностью; стилист может переопределить. Измерения — основа кроя [Ф].</div>';
    h += '<div class="ss-pf-grid">' + section('Фигура', fig, (w ? '<button class="ss-btn ss-btn-sm" data-ed="fig">Править</button>' : '') + (SS.canWrite(T.meas) ? ' <button class="ss-btn ss-btn-sm" id="ss-pf-meas">+ Замер</button>' : '')) +
      section('Цвет', kv(cur, COLOR_F) + '<div class="ss-small ss-muted">Подтон определяется драпировкой при дневном свете; «сезон» — только подпись для клиентки [П].</div>', w ? '<button class="ss-btn ss-btn-sm" data-ed="color">Править</button>' : '') +
      section('Образ жизни и предпочтения', kv(cur, LIFE_F), w ? '<button class="ss-btn ss-btn-sm" data-ed="life">Править</button>' : '') + '</div>';
    h += '<div class="ss-pf-grid"><div id="ss-pf-sc"></div><div id="ss-pf-gl"></div><div id="ss-pf-cs"></div></div>';
    box.innerHTML = h;
    sub('ss-pf-sc', 'Повода и посыл', S.scenario, scen, [{ label: 'Повод', key: 'Повод' }, { label: 'Посыл', key: 'Посыл' }, { label: '% недели', num: 1, key: 'Доля недели, %' }, { label: 'Как хочу себя чувствовать', key: 'Как хочу себя чувствовать' }]);
    sub('ss-pf-gl', 'Цели по фигуре (выбирает клиентка)', S.clientGoal, goals, [{ label: 'Зона', key: 'Зона фигуры' }, { label: 'Цель', key: 'Цель' }, { label: 'Комментарий', key: 'Комментарий' }]);
    sub('ss-pf-cs', 'Согласия', S.consent, cons, [{ label: 'Согласие', render: function (r) { return '<b>' + esc(r.name) + '</b>'; } }, { label: 'Дата', key: 'Дата' }, { label: 'До', key: 'Действует до' },
      { label: 'Статус', render: function (r) { return String(r.f['Отозвано']) === '1' ? '<span class="ss-chip c-red">отозвано</span>' : '<span class="ss-chip c-green">действует</span>'; } }]);
    box.querySelectorAll('[data-ed]').forEach(function (b) { b.addEventListener('click', function () { var k = b.getAttribute('data-ed');
      edit(k === 'fig' ? FIG_F.concat(['Особые условия', 'Профиль актуален до']) : k === 'color' ? COLOR_F : LIFE_F, cur.name + ': ' + b.closest('.ss-card').querySelector('h2').textContent); }); });
    var mb = document.getElementById('ss-pf-meas'); if (mb) mb.addEventListener('click', function () { SS.form({ tableId: T.meas, parent: cur.id, title: 'Новый замер: ' + cur.name, defaults: { __name: SS.today() }, onSaved: function () { open(cur.id); } }); });
    var ck = document.getElementById('ss-pf-check'); if (ck) ck.addEventListener('click', function () {
      SS.update(T.client, cur.id, { 'Профиль проверен стилистом': '1' }).then(function () {
        if (SS.canWrite(S.journal)) SS.create(S.journal, { __name: 'Профиль проверен · ' + cur.name, 'Когда': SS.today(), 'Кто': SS.cfg.user, 'Действие': 'Профиль с особыми условиями проверен стилистом', 'Объект': 'Клиентка ' + cur.id }).catch(function () {});
        SS.toast('Отмечено: профиль проверен стилистом', 'ok'); open(cur.id); }).catch(function (e) { SS.toast('Ошибка: ' + e.message, 'err'); });
    });
  }
  function sub(hostId, title, tid, list, cols) {
    var host = document.getElementById(hostId), can = SS.canWrite(tid);
    host.innerHTML = section(title, '<div class="ss-pf-t"></div>', can ? '<button class="ss-btn ss-btn-sm">+ Добавить</button>' : '');
    SS.table(host.querySelector('.ss-pf-t'), { rows: list, empty: 'Пока пусто', columns: cols, onRowClick: function (r) { SS.form({ tableId: tid, record: r, onSaved: function () { open(cur.id); }, onDeleted: function () { open(cur.id); } }); } });
    var b = host.querySelector('.ss-section-title button');
    if (b) b.addEventListener('click', function () { SS.form({ tableId: tid, parent: cur.id, title: title + ': ' + cur.name, onSaved: function () { open(cur.id); } }); });
  }
  pick().catch(function (e) { SS.fail(box, e); });
})();
