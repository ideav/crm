/* СвойСтиль · метрики модуля «Стилист» (ТЗ 14.1) поверх отзывов, считывания посыла, версий капсул и правил */
(function () {
  'use strict';
  var T = window.SS_T, S = window.SS_S, esc = SS.esc, host = document.getElementById('ss-fb-kpi');
  function pct(a, b) { return b ? Math.round(a / b * 100) + '%' : '—'; }
  function avg(list) { var v = list.filter(function (x) { return x !== '' && x != null && !isNaN(+x); }).map(Number); return v.length ? Math.round(v.reduce(function (a, x) { return a + x; }, 0) / v.length * 10) / 10 : '—'; }
  function dnum(d) { var m = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(d || ''); return m ? Date.UTC(+m[3], +m[2] - 1, +m[1]) / 864e5 : null; }
  Promise.all([SS.rows(S.capVersion, { extra: '&F_U=0', limit: 5000 }), SS.rows(S.feedback, { limit: 5000 }), SS.rows(S.readout, { limit: 5000 }), SS.rows(S.rule, { limit: 5000 }), SS.rows(T.order, { limit: 5000 })])
    .then(function (r) {
      var vers = r[0], fb = r[1], ro = r[2], rules = r[3], orders = r[4];
      /* принятие автосборки и время сборки — по версиям капсул */
      var byCap = {}; vers.forEach(function (v) { (byCap[v.up] = byCap[v.up] || []).push(v); });
      var prop = 0, kept = 0, days = [], covered = 0, capsN = 0;
      Object.keys(byCap).forEach(function (c) {
        var list = byCap[c].sort(function (a, b) { return (+a.name) - (+b.name); }), last = SSKB.snapshot(list[list.length - 1]);
        if (last.proposed && last.proposed.length) { prop += last.proposed.length; kept += (last.kept || []).length; }
        var appr = list.filter(function (v) { return v.f['Статус версии'] === 'Утверждена'; })[0];
        if (appr && dnum(list[0].f['Дата']) != null) days.push(dnum(appr.f['Дата']) - dnum(list[0].f['Дата']));
        capsN++; if ((last.checks || []).some(function (x) { return x.code === 'COVER' && x.level === 'ok'; })) covered++;
      });
      var ret = fb.filter(function (x) { return String(x.f['Возврат']) === '1'; }), reasons = {};
      ret.forEach(function (x) { var k = x.f['Причина возврата'] || 'не указана'; reasons[k] = (reasons[k] || 0) + 1; });
      var perClient = {}; orders.forEach(function (o) { var c = o.ref['Клиентка']; if (!c) return; (perClient[c] = perClient[c] || {})[o.ref['Кампания'] || o.id] = 1; });
      var cl = Object.keys(perClient), rep = cl.filter(function (c) { return Object.keys(perClient[c]).length > 1; }).length;
      var K = [['Принятие автосборки', pct(kept, prop), kept + ' из ' + prop + ' предложенных вещей оставлены без правок'],
        ['Время сборки', days.length ? avg(days) + ' дн.' : '—', 'от первой версии до утверждения, капсул: ' + days.length],
        ['Охват сценариев', pct(covered, capsN), 'капсул, где все повод + посыл закрыты образами'],
        ['Оценка посадки', avg(fb.map(function (x) { return x.f['Оценка посадки 1–5']; })), 'шкала 1–5, отзывов ' + fb.length],
        ['Возвраты', pct(ret.length, fb.length), Object.keys(reasons).map(function (k) { return k + ': ' + reasons[k]; }).join(' · ') || 'возвратов нет'],
        ['Повторные заказы', pct(rep, cl.length), 'клиенток с предзаказами в двух кампаниях и больше']];
      var h = '<div class="ss-grid ss-grid-kpi" style="margin-bottom:18px">' + K.map(function (k) { return '<div class="ss-kpi"><div class="ss-kpi-l">' + esc(k[0]) + '</div><div class="ss-kpi-v">' + esc(k[1]) + '</div><div class="ss-kpi-d">' + esc(k[2]) + '</div></div>'; }).join('') + '</div>';
      /* считывание посыла: средние по шкалам для каждого посыла */
      var byMsg = {}; ro.forEach(function (x) { (byMsg[x.f['Посыл'] || '—'] = byMsg[x.f['Посыл'] || '—'] || []).push(x); });
      var sc = ['Тёплый', 'Серьёзный', 'Дорогой', 'Заметный', 'Привлекательный'];
      h += '<div class="ss-grid ss-grid-2"><div class="ss-card"><h2 style="font-size:15px">Считывание посыла (1–5)</h2>' + (Object.keys(byMsg).length ? '<table class="ss-table"><thead><tr><th>Посыл</th>' + sc.map(function (s) { return '<th class="ss-num">' + s + '</th>'; }).join('') + '<th class="ss-num">Оценок</th></tr></thead><tbody>' +
        Object.keys(byMsg).map(function (m) { return '<tr><td>' + esc(m) + '</td>' + sc.map(function (s) { return '<td class="ss-num">' + avg(byMsg[m].map(function (x) { return x.f[s]; })) + '</td>'; }).join('') + '<td class="ss-num">' + byMsg[m].length + '</td></tr>'; }).join('') + '</tbody></table>' : '<div class="ss-empty">Опросов пока нет</div>') + '</div>';
      /* правила: статусы и уровни — что ещё проверять в пилоте */
      var st = {}; rules.forEach(function (x) { var k = (x.f['Уровень'] || '—') + ' · ' + (x.f['Статус правила'] || '—'); st[k] = (st[k] || 0) + 1; });
      var hyp = rules.filter(function (x) { return x.f['Статус правила'] === 'Гипотеза'; });
      h += '<div class="ss-card"><h2 style="font-size:15px">Правила: уровень · статус</h2><ul class="ss-small">' + Object.keys(st).sort().map(function (k) { return '<li>' + esc(k) + ': <b>' + st[k] + '</b></li>'; }).join('') + '</ul>' +
        '<div class="ss-small ss-muted">Гипотез к проверке в пилоте: ' + hyp.length + '. Статус меняет методолог по итогам опросов и возвратов — автоматически правила не меняются.</div></div></div>';
      host.innerHTML = h;
    }).catch(function (e) { SS.fail(host, e); });
})();
