/* СвойСтиль · модуль «Стилист» — движок подбора (ТЗ v1.0, разделы 8–10, 14).
   Без DOM: работает в браузере (window.SSE) и в node (module.exports) для проверки.
   Правила берутся из таблицы «Правило» по коду: вес, активность и статус правит методолог. */
(function (root) {
  'use strict';
  var AX = ['Т', 'К', 'С', 'З', 'О', 'И'];
  var SLOT = { 'Платье': 'dress', 'Брюки': 'bottom', 'Юбка': 'bottom', 'Блуза': 'top', 'Топ': 'top', 'Жакет': 'layer', 'Кардиган': 'layer', 'Пальто': 'outer' };
  var DEF_W = { W_FIT: 25, W_GOALS: 15, W_MESSAGE: 15, W_OCCASION: 15, W_COLOR: 10, W_PREF: 10, W_TECH: 10, P_MESSAGE_CONFLICT: 10, P_OPEN_OVER: 10, P_COMPLEX: 5, P_BATCH_SPLIT: 5, C_VERSATILE: 3 };

  function rule(kb, code) {
    var r = kb.rules && kb.rules[code];
    if (!r) return { code: code, on: true, w: DEF_W[code] || 0, level: '', status: '', text: code, expl: '' };
    return r;
  }
  function on(kb, code) { var r = rule(kb, code); return r.on !== false && r.status !== 'Отброшено'; }
  function w(kb, code) { return on(kb, code) ? (+rule(kb, code).w || 0) : 0; }
  function has(arr, x) { return (arr || []).indexOf(x) >= 0; }
  function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
  function words(s) { return String(s || '').toLowerCase().split(/[,;\s]+/).filter(function (x) { return x.length > 3; }); }

  /* месяцы носки: месяц выдачи и два следующих */
  function wearMonths(cap) { var m = cap.month || 0; if (!m) return []; return [m, m % 12 + 1, (m + 1) % 12 + 1]; }
  function climateOk(model, kb, cap) {
    var cl = (kb.climate || {})[cap.cityId] || []; var ms = wearMonths(cap); if (!cl.length || !ms.length) return { ok: true, unknown: true };
    if (model.tmin === '' || model.tmax === '' || model.tmin == null || model.tmax == null) return { ok: true, unknown: true };
    /* вещь пересекается с погодой периода носки; верхний слой (жакет, кардиган, пальто) ещё и подходит месяцу выдачи —
       базовые вещи в холодный месяц носят под ним */
    var lo = Infinity, hi = -Infinity, d = null;
    cl.forEach(function (c) { if (has(ms, c.m)) { lo = Math.min(lo, c.tmin); hi = Math.max(hi, c.tmax); } if (c.m === ms[0]) d = c; });
    if (lo === Infinity) return { ok: true, unknown: true };
    var okPeriod = +model.tmax >= lo && +model.tmin <= hi, outerish = SLOT[model.kind] === 'layer' || SLOT[model.kind] === 'outer', okDay = !d || !outerish || (+model.tmax >= d.tmin && +model.tmin <= d.tmax);
    return { ok: okPeriod && okDay, lo: d && !okDay ? d.tmin : lo, hi: d && !okDay ? d.tmax : hi, day: !okDay };
  }

  /* 10.2 жёсткие ограничения уровня капсулы (для всех клиенток) */
  function hardCapsule(model, kb, cap) {
    var out = [];
    if (on(kb, 'H_CLIMATE')) { var c = climateOk(model, kb, cap); if (!c.ok) out.push({ code: 'H_CLIMATE', text: 'Не по погоде: вещь рассчитана на ' + model.tmin + '…' + model.tmax + ' °C, в городе ' + (c.day ? 'в месяц выдачи ' : 'в период носки ') + c.lo + '…' + c.hi + ' °C' }); }
    if (on(kb, 'H_TECH') && cap.ateliers && cap.ateliers.length && !(model.ateliers || []).some(function (a) { return has(cap.ateliers, a); }))
      out.push({ code: 'H_TECH', text: 'Ни одно ателье капсулы не шьёт эту модель' });
    if (on(kb, 'H_MOTIF') && model.motif) {
      var mo = (kb.motifs || {})[model.motif] || {};
      if (!mo.allowed || mo.sacral) out.push({ code: 'H_MOTIF', text: 'Мотив «' + (mo.name || '') + '»: статус «' + (mo.status || 'нет') + '»' + (mo.sacral ? ', сакральный' : '') + ' — шить нельзя' });
    }
    if (on(kb, 'H_PRICE') && model.price && ((cap.priceMin && +model.price < cap.priceMin) || (cap.priceMax && +model.price > cap.priceMax)))
      out.push({ code: 'H_PRICE', text: 'Цена ' + model.price + ' ₽ вне коридора ' + (cap.priceMin || 0) + '–' + (cap.priceMax || '∞') + ' ₽' });
    return out;
  }
  /* ограничения по клиентке: «не трогать», нелюбимое, особые условия */
  function hardClient(model, kb, cl) {
    var out = [];
    if (on(kb, 'H_DONTTOUCH')) {
      var dt = words(cl.dontTouch);
      (model.impacts || []).forEach(function (im) {
        if (im.goal === 'Акцентировать' && dt.some(function (x) { return String(im.zone).toLowerCase().indexOf(x) >= 0; }))
          out.push({ code: 'H_DONTTOUCH', text: 'Подчёркивает зону «' + im.zone + '», которую клиентка просила не трогать' });
      });
      var dis = words(cl.dislike), mw = words(model.name + ' ' + model.silhouette + ' ' + model.construction);
      if (dis.some(function (x) { return mw.some(function (y) { return y.indexOf(x.slice(0, 5)) === 0; }); }))
        out.push({ code: 'H_DONTTOUCH', text: 'Похоже на то, что клиентка не любит: «' + cl.dislike + '»' });
    }
    return out;
  }
  function needsStylist(kb, cl) { return on(kb, 'H_SPECIAL') && (cl.special || []).length > 0 && !cl.checked; }

  /* вариант модели под клиентку: особое условие → форма низа → тип фигуры → общий */
  function pickVariant(model, cl) {
    var vs = model.variants || [], sp = cl.special || [];
    var bySp = vs.filter(function (v) { return v.special && has(sp, v.special); });
    if (bySp.length) return { v: bySp[0], how: 'special' };
    var byForm = vs.filter(function (v) { return v.form && v.form === cl.form; });
    if (byForm.length) return { v: byForm[0], how: 'form' };
    var byFig = vs.filter(function (v) { return v.fig && v.fig === cl.fig; });
    if (byFig.length) return { v: byFig[0], how: 'fig' };
    var gen = vs.filter(function (v) { return !v.special && !v.form && !v.fig; });
    if (gen.length) return { v: gen[0], how: 'generic' };
    var any = vs.filter(function (v) { return !v.special; });
    return any.length ? { v: any[0], how: 'other' } : { v: null, how: 'none' };
  }
  function msgDistance(a, b) { var d = 0; for (var i = 0; i < 6; i++) d += Math.abs((+a[i] || 0) - (+b[i] || 0)); return d; }

  /* 10.3: оценка = Σ веса·критерий (0..1) − штрафы; веса из правил, сумма весов → 1 */
  function scoreItem(model, cl, sc, kb, cap) {
    var occ = (kb.occById || {})[sc.occ] || {}, parts = {}, pen = [], why = [];
    var pv = pickVariant(model, cl);
    parts.W_FIT = pv.how === 'special' || pv.how === 'form' ? 1 : pv.how === 'fig' ? 0.85 : pv.how === 'generic' ? 0.6 : pv.how === 'other' ? 0.35 : 0;
    if (pv.how === 'form') why.push({ code: 'W_FIT', text: 'Вариант «' + pv.v.name + '» скроен под форму низа «' + cl.form + '»' });
    else if (pv.how === 'special') why.push({ code: 'W_FIT', text: 'Есть вариант «' + pv.v.name + '» под особое условие' });
    else if (pv.how === 'fig') why.push({ code: 'W_FIT', text: 'Лекало варианта «' + pv.v.name + '» под тип фигуры' });
    var goals = cl.goals || [], gm = 0, gn = 0;
    goals.forEach(function (g) {
      if (g.goal === 'Не трогать') return; gn++;
      var hit = (model.impacts || []).filter(function (im) { return im.zone === g.zone && im.goal === g.goal; })[0];
      if (hit) { gm++; why.push({ code: 'W_GOALS', level: hit.level, text: (g.goal === 'Акцентировать' ? 'Акцент' : g.goal === 'Смягчить' ? 'Смягчает' : 'Уравновешивает') + ': ' + g.zone.toLowerCase() }); }
    });
    parts.W_GOALS = gn ? gm / gn : 0.5;
    var target = sc.v || ((kb.msgById || {})[sc.msg] || {}).v || [0, 0, 0, 0, 0, 0];
    var mv = model.v || [0, 0, 0, 0, 0, 0], dist = msgDistance(mv, target);
    parts.W_MESSAGE = clamp01(1 - dist / 24);
    if (parts.W_MESSAGE >= 0.75) why.push({ code: 'W_MESSAGE', text: 'Передаёт посыл «' + (((kb.msgById || {})[sc.msg] || {}).name || '') + '»' });
    for (var i = 0; i < 6; i++) if (Math.abs((+mv[i] || 0) - (+target[i] || 0)) >= 3 && w(kb, 'P_MESSAGE_CONFLICT')) {
      pen.push({ code: 'P_MESSAGE_CONFLICT', v: w(kb, 'P_MESSAGE_CONFLICT') / 100, text: 'Противоречит посылу по оси «' + AX[i] + '»' }); break; }
    var inOcc = has(model.occasions, sc.occ), f = +model.formality || 0;
    var fOk = !occ.fmin || (f >= occ.fmin - 1 && f <= (occ.fmax || occ.fmin) + 1);
    parts.W_OCCASION = inOcc ? (fOk ? 1 : 0.4) : 0;
    if (inOcc) why.push({ code: 'W_OCCASION', text: 'Уместна для повода «' + (occ.name || '') + '»' });
    /* вещь без цвета красится по выбору клиентки при заказе — цвет в оценке не участвует */
    var tone = +cl.tone || 0, mt = +model.tone || 0;
    parts.W_COLOR = model.color ? clamp01(1 - Math.abs(tone - mt) / 4) : null;
    if (parts.W_COLOR >= 0.75) why.push({ code: 'W_COLOR', text: 'Цвет «' + (model.color || '') + '» в вашей гамме' });
    var lk = words(cl.like), mw = words(model.name + ' ' + model.color + ' ' + model.silhouette);
    var likeHit = lk.some(function (x) { return mw.some(function (y) { return y.indexOf(x.slice(0, 5)) === 0; }); });
    parts.W_PREF = (likeHit ? 0.6 : 0.2) + (!cl.budget || !model.price || +model.price <= +cl.budget ? 0.4 : 0);
    if (likeHit) why.push({ code: 'W_PREF', text: 'Совпадает с тем, что вы любите' });
    var cx = +model.complexity || 3; parts.W_TECH = clamp01(1 - (cx - 1) / 4);
    var opens = (model.zones || []).filter(function (z) { return z.open; }).length;
    if (occ.budget != null && occ.budget !== '' && opens > +occ.budget && w(kb, 'P_OPEN_OVER')) pen.push({ code: 'P_OPEN_OVER', v: w(kb, 'P_OPEN_OVER') / 100, text: 'Открывает ' + opens + ' зон при бюджете повода ' + occ.budget });
    if (cx >= 5 && w(kb, 'P_COMPLEX')) pen.push({ code: 'P_COMPLEX', v: w(kb, 'P_COMPLEX') / 100, text: 'Сложность пошива 5' });
    var fitVars = (model.variants || []).filter(function (v) { return v.changes; }).length;
    if (cap.threshold && model.minBatch && fitVars * model.minBatch > cap.threshold && w(kb, 'P_BATCH_SPLIT'))
      pen.push({ code: 'P_BATCH_SPLIT', v: w(kb, 'P_BATCH_SPLIT') / 100, text: fitVars + ' варианта посадки дробят партию' });
    var keys = ['W_FIT', 'W_GOALS', 'W_MESSAGE', 'W_OCCASION', 'W_COLOR', 'W_PREF', 'W_TECH'], sw = 0, s = 0;
    keys.forEach(function (k) { if (parts[k] == null) return; var ww = w(kb, k); sw += ww; s += ww * parts[k]; });
    var score = (sw ? s / sw : 0) - pen.reduce(function (a, p) { return a + p.v; }, 0);
    return { score: Math.round(clamp01(score) * 100) / 100, parts: parts, pen: pen, why: why, variant: pv.v, inOcc: inOcc };
  }
  /* цвет по выбору: что предложить клиентке при заказе бесцветной вещи */
  function colorAdvice(cl) {
    var colors = String(cl.faceColors || '').split(/[,;]/).map(function (x) { return x.trim(); }).filter(Boolean), t = +cl.tone || 0;
    return { colors: colors, note: (t > 0 ? 'тёплый подтон' : t < 0 ? 'холодный подтон' : 'нейтральный подтон') + (colors.length ? '' : ': цвета у лица не заданы, подбирать драпировкой') };
  }
  /* матрица оценок: модель × клиентка × сценарий */
  function matrix(models, clients, cap, kb) {
    var mx = {};
    models.forEach(function (m) {
      mx[m.id] = {};
      clients.forEach(function (c) {
        var hc = hardClient(m, kb, c); mx[m.id][c.id] = {};
        (cap.scenarios || []).forEach(function (sc, si) {
          var r = scoreItem(m, c, sc, kb, cap); if (hc.length) { r.score = 0; r.blocked = hc; }
          mx[m.id][c.id][si] = r;
        });
      });
    });
    return mx;
  }
  function bigPrint(m) { return m.print === 'крупный'; }
  /* образы набора для сценария: платье [+ слой] или верх + низ [+ слой]; верхняя одежда — если холодно */
  function looksFor(set, si, sc, kb, cap, mx, clients) {
    var occ = (kb.occById || {})[sc.occ] || {}, by = { dress: [], top: [], bottom: [], layer: [], outer: [] };
    set.forEach(function (m) { if (has(m.occasions, sc.occ) || SLOT[m.kind] === 'outer') (by[SLOT[m.kind]] || []).push(m); });
    var bases = [];
    by.dress.forEach(function (d) { bases.push([d]); });
    by.top.forEach(function (t) { by.bottom.forEach(function (b) { bases.push([t, b]); }); });
    var combos = [];
    bases.forEach(function (b) { combos.push(b); by.layer.forEach(function (l) { combos.push(b.concat([l])); }); });
    var cl = climateOk({ tmin: 0, tmax: 0 }, kb, cap), cold = cl.lo != null && cl.lo < 8;
    var out = [];
    combos.forEach(function (items) {
      var bad = [];
      var fs = items.map(function (m) { return +m.formality || 0; });
      if (on(kb, 'C_FORMALITY') && Math.max.apply(null, fs) - Math.min.apply(null, fs) > 1) bad.push('формальность');
      if (on(kb, 'C_ONE_PRINT') && items.filter(bigPrint).length > 1) bad.push('два крупных принта');
      var layer = items.filter(function (m) { return SLOT[m.kind] === 'layer'; })[0], opened = {};
      items.forEach(function (m) { if (m === layer) return; (m.zones || []).forEach(function (z) { if (z.open) opened[z.zone] = 1; }); });
      if (layer) (layer.zones || []).forEach(function (z) { if (!z.open) delete opened[z.zone]; });
      var nOpen = Object.keys(opened).length;
      if (on(kb, 'C_ONE_OPEN_ZONE') && occ.budget !== '' && occ.budget != null && nOpen > Math.max(1, +occ.budget)) bad.push('открыто зон: ' + nOpen);
      if (bad.length) return;
      var warn = [];
      var closesNeck = items.some(function (m) { return (m.zones || []).some(function (z) { return !z.open && /Шея/.test(z.zone); }); });
      if (on(kb, 'C_SIGNAL_CONFLICT') && closesNeck && opened['Спина']) warn.push('закрытый ворот и открытая спина');
      if (cold && by.outer.length) items = items.concat([by.outer[0]]);
      var per = {}, sum = 0, n = 0;
      clients.forEach(function (c) {
        var v = items.filter(function (m) { return SLOT[m.kind] !== 'outer'; }).map(function (m) { return mx[m.id][c.id][si].score; });
        per[c.id] = v.length ? v.reduce(function (a, x) { return a + x; }, 0) / v.length : 0; sum += per[c.id]; n++;
      });
      out.push({ si: si, sc: sc, items: items, per: per, avg: n ? sum / n : 0, open: Object.keys(opened), warn: warn });
    });
    out.sort(function (a, b) { return b.avg - a.avg; });
    return out.slice(0, 6);
  }
  function allLooks(set, kb, cap, mx, clients) {
    var res = []; (cap.scenarios || []).forEach(function (sc, si) { res = res.concat(looksFor(set, si, sc, kb, cap, mx, clients)); }); return res;
  }
  var THETA = 0.55;
  function objective(set, kb, cap, mx, clients, base) {
    if (!set.length) return 0;
    var looks = allLooks(set, kb, cap, mx, clients), nsc = (cap.scenarios || []).length || 1, N = cap.looksPerClient || 3, V = w(kb, 'C_VERSATILE') || 3;
    var covered = {}; looks.forEach(function (l) { covered[l.si] = 1; });
    var cover = Object.keys(covered).length / nsc, pc = 0;
    clients.forEach(function (c) { var k = looks.filter(function (l) { return l.per[c.id] >= THETA; }).length; pc += Math.min(k, N) / N; });
    pc = clients.length ? pc / clients.length : 0;
    var vers = set.reduce(function (a, m) { var k = looks.filter(function (l) { return has(l.items, m); }).length; return a + Math.min(k, V) / V; }, 0) / set.length;
    var bv = set.reduce(function (a, m) { return a + (base[m.id] || 0); }, 0) / set.length;
    var colors = {}; set.forEach(function (m) { if (m.color && SLOT[m.kind] !== 'outer') colors[m.color] = 1; });
    var tones = set.filter(function (m) { return m.color; }).map(function (m) { return +m.tone || 0; }), mixed = tones.some(function (t) { return t > 0; }) && tones.some(function (t) { return t < 0; });
    var pal = (on(kb, 'C_PALETTE') && Object.keys(colors).length > 4 ? 0.5 : 0) + (on(kb, 'C_PALETTE') && mixed ? 0.3 : 0);
    var variety = Math.min(looks.length / (nsc * 4), 1); /* разнообразие: до 4 образов на сценарий */
    return 3 * cover + 3 * pc + vers + bv + 0.8 * variety - pal;
  }
  /* 10.4: жадный выбор по убывающей отдаче + локальные замены (Hsiao, Grauman 2018) */
  function assemble(models, clients, cap, kb, opt) {
    opt = opt || {};
    var t0 = Date.now(), K = cap.K || 8, excluded = [], rejected = [];
    var auto = clients.filter(function (c) { if (needsStylist(kb, c)) { excluded.push(c); return false; } return true; });
    var cand = models.filter(function (m) { var h = hardCapsule(m, kb, cap); if (h.length) { rejected.push({ model: m, why: h }); return false; } return true; });
    var mx = matrix(cand, auto, cap, kb), base = {};
    cand.forEach(function (m) {
      var s = 0, n = 0;
      auto.forEach(function (c) { (cap.scenarios || []).forEach(function (sc, si) { var r = mx[m.id][c.id][si]; if (r.inOcc) { s += r.score; n++; } }); });
      base[m.id] = n ? s / n : 0;
    });
    var fixed = (opt.keep || []).map(function (id) { return cand.filter(function (m) { return m.id === id; })[0]; }).filter(Boolean);
    var set = fixed.slice(), F = objective(set, kb, cap, mx, auto, base);
    /* шаг — одна вещь или пара «верх + низ» (образ комплектен только парой); отдача пары делится на 2 */
    while (set.length < K) {
      var best = null, bestG = 1e-9;
      cand.forEach(function (m) {
        if (has(set, m)) return;
        var g = objective(set.concat([m]), kb, cap, mx, auto, base) - F;
        if (g > bestG || (best && best.length === 1 && Math.abs(g - bestG) < 1e-9 && base[m.id] > base[best[0].id])) { best = [m]; bestG = g; }
      });
      if (set.length + 2 <= K) cand.forEach(function (a) {
        if (has(set, a) || SLOT[a.kind] !== 'top') return;
        cand.forEach(function (b) {
          if (has(set, b) || SLOT[b.kind] !== 'bottom') return;
          var g = (objective(set.concat([a, b]), kb, cap, mx, auto, base) - F) / 2;
          if (g > bestG) { best = [a, b]; bestG = g; }
        });
      });
      if (!best) break; set = set.concat(best); F = objective(set, kb, cap, mx, auto, base);
    }
    for (var pass = 0; pass < 2; pass++) {
      var improved = false;
      set.forEach(function (m, i) {
        if (has(fixed, m)) return;
        cand.forEach(function (x) {
          if (has(set, x)) return;
          var t = set.slice(); t[i] = x; var f = objective(t, kb, cap, mx, auto, base);
          if (f > F + 1e-6) { set = t; F = f; improved = true; m = x; }
        });
      });
      if (!improved) break;
    }
    var looks = allLooks(set, kb, cap, mx, auto);
    var items = set.map(function (m) {
      var reasons = explainModel(m, auto, cap, mx, kb);
      return { model: m, score: Math.round((base[m.id] || 0) * 100) / 100, looks: looks.filter(function (l) { return has(l.items, m); }).length, reasons: reasons };
    });
    return { items: items, looks: looks, F: F, excluded: excluded, rejected: rejected, mx: mx, ms: Date.now() - t0 };
  }
  /* 10.6: «Вам подойдёт X, потому что 1) 2) 3)» — не более трёх причин, на языке клиентки */
  function explainModel(m, clients, cap, mx, kb) {
    var cnt = {}, lvl = {};
    clients.forEach(function (c) { (cap.scenarios || []).forEach(function (sc, si) {
      var r = mx[m.id] && mx[m.id][c.id] && mx[m.id][c.id][si]; if (!r || !r.inOcc) return;
      r.why.forEach(function (y) { cnt[y.text] = (cnt[y.text] || 0) + 1; lvl[y.text] = { code: y.code, level: y.level || rule(kb, y.code).level }; });
    }); });
    return Object.keys(cnt).sort(function (a, b) { return cnt[b] - cnt[a]; }).slice(0, 3).map(function (t) { return { text: t, code: lvl[t].code, level: lvl[t].level, n: cnt[t] }; });
  }
  function explainText(modelName, reasons) {
    if (!reasons.length) return 'Вам подойдёт ' + modelName + '.';
    return 'Вам подойдёт ' + modelName + ', потому что ' + reasons.map(function (r, i) { return (i + 1) + ') ' + r.text.charAt(0).toLowerCase() + r.text.slice(1); }).join(' ') + '.';
  }
  /* язык: словарь запретных слов (раздел 13) */
  function badWords(text, dict) {
    var t = ' ' + String(text || '').toLowerCase() + ' ';
    return (dict || []).filter(function (d) { return d.word && t.indexOf(String(d.word).toLowerCase()) >= 0; });
  }
  /* оценка произвольного набора (после ручной правки): образы, охват, проверки */
  function evaluate(set, clients, cap, kb, extra) {
    extra = extra || {};
    var auto = clients.filter(function (c) { return !needsStylist(kb, c); });
    var mx = matrix(set, clients, cap, kb), looks = allLooks(set, kb, cap, mx, clients);
    return { looks: looks, mx: mx, checks: checks(set, clients, auto, cap, kb, mx, looks, extra) };
  }
  function chk(code, title) { return { code: code, title: title, level: 'ok', items: [] }; }
  function lift(c, level, text) { c.items.push({ level: level, text: text }); if (level === 'block' || (level === 'warn' && c.level === 'ok')) c.level = level; }
  /* 10.4 проверки; критические (технология, запреты, особые условия, мотивы) блокируют утверждение */
  function checks(set, clients, auto, cap, kb, mx, looks, extra) {
    var out = [], N = cap.looksPerClient || 3;
    var c1 = chk('C_PALETTE', 'Сочетаемость'), colors = {};
    set.forEach(function (m) { if (m.color && SLOT[m.kind] !== 'outer') colors[m.color] = 1; });
    if (on(kb, 'C_PALETTE') && Object.keys(colors).length > 4) lift(c1, 'warn', 'Основных цветов ' + Object.keys(colors).length + ' (> 4): ' + Object.keys(colors).join(', '));
    var tones = set.filter(function (m) { return m.color; }).map(function (m) { return +m.tone || 0; });
    if (on(kb, 'C_PALETTE') && tones.some(function (t) { return t > 0; }) && tones.some(function (t) { return t < 0; })) lift(c1, 'warn', 'Смешаны тёплый и холодный подтоны');
    looks.forEach(function (l) { l.warn.forEach(function (x) { lift(c1, 'warn', 'Образ «' + l.items.map(function (m) { return m.name; }).join(' + ') + '»: ' + x); }); });
    out.push(c1);
    var c2 = chk('COVER', 'Охват сценариев'), cov = {};
    looks.forEach(function (l) { cov[l.si] = (cov[l.si] || 0) + 1; });
    (cap.scenarios || []).forEach(function (sc, si) { var n = cov[si] || 0; var nm = (((kb.occById || {})[sc.occ] || {}).name || '?') + ' · ' + (((kb.msgById || {})[sc.msg] || {}).name || '?');
      if (!n) lift(c2, 'warn', 'Не закрыт: ' + nm); else c2.items.push({ level: 'ok', text: nm + ': образов ' + n }); });
    out.push(c2);
    var c3 = chk('C_FIGURE_COVER', 'Охват фигур');
    clients.forEach(function (c) {
      var fits = set.filter(function (m) { var sl = SLOT[m.kind]; return sl === 'bottom' || sl === 'dress'; }).map(function (m) { return pickVariant(m, c).how; });
      if (fits.length && !fits.some(function (h) { return h === 'form' || h === 'special' || h === 'fig' || h === 'generic'; })) lift(c3, 'warn', c.name + ': нет варианта низа под форму «' + (c.form || '—') + '»');
      (c.special || []).forEach(function (sp) { if (!set.some(function (m) { return (m.variants || []).some(function (v) { return v.special === sp; }); })) lift(c3, 'warn', c.name + ': нет варианта под «' + sp + '»'); });
      if (!needsStylist(kb, c)) { var k = looks.filter(function (l) { return l.per[c.id] >= THETA; }).length; if (k < N) lift(c3, 'warn', c.name + ': образов выше порога ' + k + ' из ' + N); }
    });
    out.push(c3);
    var c4 = chk('H_TECH', 'Технологичность'), hours = 0;
    set.forEach(function (m) { hardCapsule(m, kb, cap).forEach(function (h) { if (h.code === 'H_TECH') lift(c4, 'block', m.name + ': ' + h.text); }); hours += (+m.hours || 0) * (cap.threshold || 30); });
    if (hours) c4.items.push({ level: 'ok', text: 'Норма времени на партию по порогу: ' + Math.round(hours) + ' ч' });
    out.push(c4);
    var c5 = chk('H_CLIMATE', 'Климат');
    set.forEach(function (m) { var r = climateOk(m, kb, cap); if (!r.ok) lift(c5, 'warn', m.name + ': ' + m.tmin + '…' + m.tmax + ' °C при ' + r.lo + '…' + r.hi + ' °C в период носки'); });
    if (!wearMonths(cap).length) lift(c5, 'warn', 'Не задана дата выдачи — сезон не проверен');
    out.push(c5);
    var c6 = chk('ECON', 'Экономика'), cost = 0, price = 0;
    set.forEach(function (m) { cost += +m.cost || 0; price += +m.price || 0;
      if (on(kb, 'H_PRICE') && m.price && ((cap.priceMin && +m.price < cap.priceMin) || (cap.priceMax && +m.price > cap.priceMax))) lift(c6, 'warn', m.name + ': цена вне коридора');
      var fv = (m.variants || []).filter(function (v) { return v.changes; }).length;
      if (cap.threshold && m.minBatch && fv * m.minBatch > cap.threshold) lift(c6, 'warn', m.name + ': ' + fv + ' варианта посадки × партия ' + m.minBatch + ' > порога ' + cap.threshold); });
    c6.items.unshift({ level: 'ok', text: 'Себестоимость ' + cost + ' ₽ · цена ' + price + ' ₽ · маржа ' + (price ? Math.round((price - cost) / price * 100) : 0) + '%' });
    out.push(c6);
    var c7 = chk('H_MOTIF', 'Мотивы');
    set.forEach(function (m) { if (!m.motif) return; var mo = (kb.motifs || {})[m.motif] || {};
      if (!mo.allowed || mo.sacral) lift(c7, 'block', m.name + ': мотив «' + (mo.name || '') + '» — ' + (mo.status || 'нет статуса')); else c7.items.push({ level: 'ok', text: m.name + ': «' + mo.name + '» разрешён' }); });
    out.push(c7);
    var c8 = chk('C_ONE_OPEN_ZONE', 'Открытость');
    (cap.scenarios || []).forEach(function (sc, si) { var occ = (kb.occById || {})[sc.occ] || {};
      set.forEach(function (m) { if (!has(m.occasions, sc.occ)) return; var n = (m.zones || []).filter(function (z) { return z.open; }).length;
        if (occ.budget !== '' && occ.budget != null && n > Math.max(1, +occ.budget)) lift(c8, 'warn', m.name + ': открывает ' + n + ' зон, бюджет повода «' + occ.name + '» — ' + occ.budget); }); });
    out.push(c8);
    var c9 = chk('H_SPECIAL', 'Особые условия');
    clients.forEach(function (c) { if (needsStylist(kb, c)) lift(c9, 'block', c.name + ': ' + c.special.join(', ') + ' — профиль не проверен стилистом'); });
    out.push(c9);
    var c10 = chk('L_WORDS', 'Язык пояснений');
    (extra.texts || []).forEach(function (t) { badWords(t.text, kb.badWords).forEach(function (b) { lift(c10, 'warn', t.where + ': «' + b.word + '» → «' + (b.repl || '—') + '»'); }); });
    out.push(c10);
    return out;
  }
  function blocked(cs) { return cs.some(function (c) { return c.level === 'block'; }); }
  /* 10.5 симулятор порога: rows [{model, variant, changes, qty}]; mode 'model' | 'variant' */
  function simulate(rows, opt) {
    var th = +opt.threshold || 30, mode = opt.mode || 'model', el = Math.max(1, +opt.daysElapsed || 1), tot = Math.max(el, +opt.daysTotal || el);
    var by = {};
    rows.forEach(function (r) {
      var m = by[r.model] = by[r.model] || { model: r.model, total: 0, vars: {} };
      var key = r.changes ? r.variant : '(без изменения посадки)';
      m.vars[key] = (m.vars[key] || 0) + (+r.qty || 1); m.total += (+r.qty || 1);
    });
    return Object.keys(by).map(function (k) {
      var m = by[k], forecast = Math.round(m.total / el * tot), sug = [], vs = Object.keys(m.vars).map(function (v) { return { v: v, n: m.vars[v] }; }).sort(function (a, b) { return b.n - a.n; });
      var reached = mode === 'model' ? m.total >= th : vs.every(function (x) { return x.n >= th; });
      if (reached) sug.push('Порог достигнут — запускать партию');
      else {
        if (mode === 'variant' && m.total >= th) {
          var small = vs.filter(function (x) { return x.n < th; }).map(function (x) { return x.v; });
          sug.push('Объединить близкие варианты в одну партию: ' + small.join(', ') + ' → ' + vs[0].v);
        }
        if (forecast >= th && tot > el) sug.push('Продлить сбор: прогноз ' + forecast + ' шт к концу срока');
        else if (opt.daysLeft != null && +opt.daysLeft > 0) sug.push('Продлить сбор на ' + Math.ceil((th - m.total) / Math.max(m.total / el, 0.1)) + ' дн. при текущем темпе');
        sug.push('Заменить вариант или предложить клиенткам альтернативу из моделей с набранным порогом');
        sug.push('Если порог не набран к сроку — вернуть предоплату (ст. 23.1 ЗоЗПП: срок передачи в договоре, неустойка 0,5% в день)');
      }
      return { model: m.model, total: m.total, threshold: th, reached: reached, forecast: forecast, variants: vs, suggestions: sug };
    });
  }
  /* 5.1: производные индексы и подсказка формы низа по замерам (подтверждает стилист) */
  function indices(z) {
    var g = +z['Обхват груди'] || 0, t = +z['Обхват талии'] || 0, b = +z['Обхват бёдер'] || 0, sh = +z['Ширина плеч'] || 0;
    var r = {};
    if (g && t) r['Грудь – талия'] = g - t;
    if (b && t) r['Бёдра – талия'] = b - t;
    if (b && g) r['Бёдра – грудь'] = b - g;
    if (sh && b) r['Плечи / бёдра'] = Math.round(sh * 2 / b * 100) / 100;
    return r;
  }
  function suggestLowerForm(z) {
    var back = +z['Выступ ягодиц'] || 0, wid = +z['Ширина бёдер'] || 0, hip = +z['Обхват бёдер'] || 0, f = [];
    if (back >= 6) f.push('Выступающая назад');
    if (wid && hip && wid / hip > 0.37) f.push('Выступающая в стороны');
    if (back && back <= 3 && !f.length) f.push('Плоская');
    if (!f.length) return { form: '', confidence: 0, note: 'Мало данных: снимите выступ ягодиц и ширину бёдер (5.1а)' };
    return { form: f.length > 1 ? 'Смешанная' : f[0], confidence: f.length > 1 ? 60 : 75, note: f.join(' + ') };
  }
  var API = { AX: AX, SLOT: SLOT, rule: rule, on: on, w: w, has: has, clamp01: clamp01, words: words, climateOk: climateOk, hardCapsule: hardCapsule, wearMonths: wearMonths, hardClient: hardClient, needsStylist: needsStylist, pickVariant: pickVariant, scoreItem: scoreItem, matrix: matrix, looksFor: looksFor, allLooks: allLooks, objective: objective, THETA: THETA, assemble: assemble, explainModel: explainModel, explainText: explainText, badWords: badWords, evaluate: evaluate, checks: checks, blocked: blocked, simulate: simulate, indices: indices, suggestLowerForm: suggestLowerForm, colorAdvice: colorAdvice };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.SSE = API;
})(typeof window !== 'undefined' ? window : globalThis);
