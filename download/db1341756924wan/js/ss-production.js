/* СвойСтиль — Производство: партии пошива по статусам (ателье видит только свои) */
(function () {
  var T = window.SS_T, esc = SS.esc;
  var board = document.getElementById('ss-board'), fAt = document.getElementById('ss-f-at');
  var canB = SS.canWrite(T.batch);
  document.getElementById('ss-add-batch').hidden = !canB;
  var batches = [], statuses = [], stColWrite = false;

  function load() {
    return Promise.all([SS.rows(T.batch), SS.rowsCached(T.stBatch), SS.meta(T.batch)]).then(function (res) {
      batches = res[0]; statuses = res[1].sort(function (a, b) { return (+a.f['Порядок'] || 0) - (+b.f['Порядок'] || 0); });
      var col = res[2].reqs.filter(function (r) { return r.name === 'Статус партии'; })[0];
      stColWrite = SS.isAdmin() || canB || (col && SS.grants[String(col.id)] === 'WRITE');
      var ats = {}; batches.forEach(function (b) { ats[b.ref['Ателье']] = b.f['Ателье']; });
      if (fAt.options.length <= 1) Object.keys(ats).forEach(function (id) { fAt.add(new Option(ats[id], id)); });
      document.getElementById('ss-prod-sub').textContent = SS.cfg.role !== 'ателье' ? 'Партии всех ателье сети. Нажмите на статус, чтобы перевести партию дальше.' :
        'Здесь только партии вашего ателье. Нажмите на статус, чтобы отметить этап: раскрой → пошив → ОТК → готова.';
      render();
    }).catch(function (e) { SS.fail(board, e); });
  }
  function render() {
    var list = batches.filter(function (b) { return !fAt.value || b.ref['Ателье'] === fAt.value; });
    var qty = list.reduce(function (s, b) { return s + (+b.f['Количество, шт'] || 0); }, 0);
    var sum = list.reduce(function (s, b) { return s + (+b.f['Сумма ателье'] || 0); }, 0);
    document.getElementById('ss-prod-sum').textContent = list.length + ' партий · ' + SS.num(qty) + ' изделий · к оплате ателье ' + SS.money(sum);
    board.innerHTML = statuses.map(function (s) {
      var items = list.filter(function (b) { return b.f['Статус партии'] === s.name; });
      return '<div class="ss-col"><h4><span>' + esc(s.name) + '</span><span>' + items.length + '</span></h4>' + items.map(function (b) {
        return '<div class="ss-card ss-click" data-id="' + b.id + '"><b>Партия №' + esc(b.name) + '</b>' +
          '<div class="ss-small">' + esc(b.f['Кампания']) + '</div>' +
          '<div class="ss-small ss-muted">' + esc(b.f['Ателье']) + '</div>' +
          '<div class="ss-small" style="margin-top:6px">' + esc(b.f['Количество, шт']) + ' шт · срок ' + esc(b.f['Срок готовности']) + '</div>' +
          '<div style="margin-top:8px">' + SS.chip(b.f['Статус партии'], stColWrite ? ' data-st="' + b.id + '" style="cursor:pointer" title="Сменить статус"' : '') + '</div></div>';
      }).join('') + '</div>';
    }).join('');
  }
  board.addEventListener('click', function (e) {
    var st = e.target.closest('[data-st]'), card = e.target.closest('[data-id]');
    var id = st ? st.getAttribute('data-st') : (card ? card.getAttribute('data-id') : null);
    var b = batches.filter(function (x) { return x.id === id; })[0];
    if (!b) return;
    if (st) {
      SS.pickStatus('Статус партии №' + b.name, T.stBatch, b.f['Статус партии']).then(function (r) {
        if (!r) return;
        SS.update(T.batch, b.id, { 'Статус партии': r.id }).then(function () { SS.toast('Партия №' + b.name + ': ' + r.name, 'ok'); load(); }).catch(function (er) { SS.toast(er.message, 'err'); });
      });
      return;
    }
    SS.form({ tableId: T.batch, record: b, title: 'Партия пошива №' + b.name, onSaved: load, onDeleted: load });
  });
  document.getElementById('ss-add-batch').addEventListener('click', function () {
    SS.form({ tableId: T.batch, title: 'Новая партия пошива', defaults: { 'Дата передачи': SS.today() }, onSaved: load });
  });
  fAt.addEventListener('change', render);
  load();
})();
