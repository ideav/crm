(function(){
  // ───────────────────────────── Чистое ядро ─────────────────────────────
  // F1: раскладка ножей («Полосы») для резки. Чистые функции (вход не мутируют,
  // детерминированы). DOM/сеть — в F3. ES5-only.

  // Общие помощники — atex-common.js (#5800): в браузере window.AtexCommon (тег в шаблоне
  // раньше этого), в Node — require.
  var C = (typeof module !== 'undefined' && module.exports) ? require('./atex-common.js') : window.AtexCommon;
  var toNumber = C.toNumber;

  // Округление до 3 знаков, чтобы убрать артефакты float-арифметики.
  function round3(v){ return Math.round(toNumber(v) * 1000) / 1000; }

  // sortStripsByWidthDesc: единый порядок полос резки — по УБЫВАНИЮ ширины (широкие
  // раньше узких). Заказные/складские/втулочные идут ОДНИМ рядом вперемешку по ширине,
  // чтобы минимизировать переналадку ножей слиттера и держать единый подход к
  // формированию раскроя во всех точках (генерация, «Партии ГП», knifeWidths, редактор).
  // Тай-брейк при равной ширине — назначение (Заказ→Склад→Отходы), поэтому порядок
  // детерминирован и не опирается на стабильность Array.sort. Полосы без положительной
  // ширины (пустые/новые строки редактора) уходят в конец. Мутирует и возвращает массив.
  function sortStripsByWidthDesc(strips){
    if (!strips || !strips.sort) return strips;
    function rank(p){ return p === 'Заказ' ? 0 : p === 'Склад' ? 1 : p === 'Отходы' ? 2 : 3; }
    return strips.sort(function(a, b){
      var wa = toNumber(a && a.width), wb = toNumber(b && b.width);
      var pa = wa > 0 ? wa : -Infinity, pb = wb > 0 ? wb : -Infinity;
      if (pa !== pb) return pb - pa;               // ширина по убыванию
      return rank(a && a.purpose) - rank(b && b.purpose);
    });
  }

  // dayDiff: |дни| между двумя ключами ГГГГММДД (нечисло/Infinity → Infinity).
  function dayDiff(a, b){
    if(!isFinite(a) || !isFinite(b)) return Infinity;
    function toDate(k){ k = Math.floor(k); var y = Math.floor(k/10000), m = Math.floor(k/100)%100, d = k%100; return Date.UTC(y, m-1, d); }
    return Math.round(Math.abs(toDate(a) - toDate(b)) / 86400000);
  }

  // dueWindowGroups: объединить позиции одного сырья в кластеры по «Сроку изготовления».
  // positions: [{id, width, qty, dueKey}]; dueKey — ГГГГММДД (пустой срок → Infinity).
  // Датированные сортируются по dueKey (затем по id); жадно набираем кластер, пока
  // dayDiff(pos.dueKey, cluster[0].dueKey) <= windowDays. Бездатные → отдельный
  // последний кластер. windowDays по умолчанию 3. Вход не мутирует, детерминировано.
  function dueWindowGroups(positions, windowDays){
    if (windowDays == null) windowDays = 3;
    var list = (positions || []).slice();
    var dated = [], undated = [];
    list.forEach(function(p){ if (isFinite(p.dueKey)) dated.push(p); else undated.push(p); });
    dated.sort(function(a, b){
      if (a.dueKey !== b.dueKey) return a.dueKey - b.dueKey;
      return String(a.id) < String(b.id) ? -1 : (String(a.id) > String(b.id) ? 1 : 0);
    });
    var groups = [];
    var cur = null;
    dated.forEach(function(p){
      if (cur && dayDiff(p.dueKey, cur[0].dueKey) <= windowDays) {
        cur.push(p);
      } else {
        cur = [p];
        groups.push(cur);
      }
    });
    if (undated.length) groups.push(undated);
    return groups;
  }

  // bestFill: DFS-добор остатка rem ширинами preferred (как bestFill в B).
  // preferred: [{width, popularity}] по убыванию популярности. tolerance — допустимый |отход|.
  // Возврат: {strips:[{width,qty}], leftover, popSum} с мин. leftover (затем макс. popSum).
  function bestFill(rem, preferred, tolerance){
    var tol = toNumber(tolerance);
    var cands = (preferred || []).map(function(c){ return { width: toNumber(c.width), popularity: toNumber(c.popularity) }; });
    cands = cands.filter(function(c){ return c.width > 0 && c.width <= rem + Math.abs(tol); });
    var best = { strips: [], leftover: round3(rem), popSum: 0 };
    var dfsCalls = 0;
    var DFS_LIMIT = 50000;
    (function dfs(i, left, acc, popSum){
      if (++dfsCalls > DFS_LIMIT) return;
      var leftR = round3(left);
      if (leftR < best.leftover || (leftR === best.leftover && popSum > best.popSum)) {
        best = { strips: acc.slice(), leftover: leftR, popSum: popSum };
      }
      if (leftR <= Math.abs(tol)) return;
      for (var k = i; k < cands.length; k++) {
        var c = cands[k];
        if (c.width > leftR) continue;
        var maxQ = Math.floor(leftR / c.width);
        if (maxQ > 20) maxQ = 20;
        for (var q = maxQ; q >= 1; q--) {
          acc.push({ width: c.width, qty: q });
          dfs(k + 1, round3(leftR - c.width * q), acc, popSum + c.popularity * q);
          acc.pop();
        }
      }
    })(0, rem, [], 0);
    if (dfsCalls > DFS_LIMIT) console.warn('[cut-layout] bestFill: DFS limit reached, rem=' + round3(rem) + ' cands=' + cands.length);
    return best;
  }

  // composeLayout: раскладка одного кластера в ширину джамбо.
  // demands: [{width, qty, positionId}]; preferred: [{width, popularity}]; tolerance — |отход|.
  // Возврат: {strips:[{width, qty, purpose:'Заказ'|'Склад', positionIds:[]}], used, remainder,
  //           withinTolerance, overflow:[demands]}. Вход не мутирует, детерминировано.
  function composeLayout(jumboWidth, demands, preferred, tolerance){
    var W = toNumber(jumboWidth), tol = toNumber(tolerance);
    // (a) агрегировать demands по ширине (Σ qty, собрать positionIds); ширины > джамбо → overflow.
    var byWidth = {}; var order = []; var overflow = [];
    (demands || []).forEach(function(dem){
      var w = toNumber(dem.width);
      // ширина вне (0, джамбо] не укладывается (в т.ч. вырожденная ≤0) → overflow
      if (w <= 0 || w > W) { overflow.push({ width: dem.width, qty: dem.qty, positionId: dem.positionId, stockable: dem.stockable }); return; }
      var key = String(w);
      if (!byWidth[key]) { byWidth[key] = { width: w, qty: 0, positionIds: [], stockable: true }; order.push(key); }
      byWidth[key].qty += toNumber(dem.qty);
      // ширина считается запасной только если ВСЕ её позиции запасные (есть в «Максимальном
      // запасе»); без флага — незапасная (режем под заказ, #3423).
      if (!dem.stockable) byWidth[key].stockable = false;
      if (dem.positionId != null && byWidth[key].positionIds.indexOf(dem.positionId) < 0) {
        byWidth[key].positionIds.push(dem.positionId);
      }
    });
    var widths = order.map(function(k){ return byWidth[k]; });
    // (b) базовая укладка: по 1 полосе на каждую ширину (по убыванию ширины). Что не влезло → overflow.
    widths.sort(function(a, b){ return b.width - a.width; });
    var strips = []; // [{width, qty, purpose, positionIds, demandQty}]
    var used = 0;
    widths.forEach(function(g){
      if (round3(used + g.width) <= W) {
        strips.push({ width: g.width, qty: 1, purpose: 'Заказ', positionIds: g.positionIds.slice(), demandQty: g.qty, stockable: g.stockable });
        used = round3(used + g.width);
      } else {
        overflow.push({ width: g.width, qty: g.qty, positionId: g.positionIds[0], stockable: g.stockable });
      }
    });
    // (c) дозаполнение по спросу. Поведение зависит от «Максимального запаса» (#3423):
    //   • есть НЕзапасная ширина (нет в таблице) → «резать под заказ». Число рулонов ширины
    //     = полосы × прогоны, прогоны у раскладки ОБЩИЕ (= худшая ширина: max ⌈спрос/полос⌉).
    //     Полный материал = ширина_джамбо × прогоны × длина, полезный выход (заказы)
    //     фиксирован → минимум отхода ≡ МИНИМУМ ПРОГОНОВ. Берём наименьшее R, при котором по
    //     ⌈спрос/R⌉ полос каждой ширины влезают в джамбо: каждая ширина даёт ≈ свой заказ
    //     (перепроизводство < R), без раздувания одной ширины другой (60 заказ → 60, не 210).
    //   • ВСЕ ширины запасные → прежняя жадная набивка джамбо по непокрытому спросу: излишек
    //     уходит в запас (для комбинаций из «Максимального запаса» это допустимо).
    // База (b) уже дала по 1 полосе на ширину.
    var orderStrips = strips.filter(function(s){ return s.purpose === 'Заказ'; });
    var anyNonStock = orderStrips.some(function(s){ return !s.stockable; });
    if (orderStrips.length && anyNonStock) {
      var maxDemand = 0;
      orderStrips.forEach(function(s){ if (s.demandQty > maxDemand) maxDemand = s.demandQty; });
      if (maxDemand < 1) maxDemand = 1;
      // R от 1 вверх: при R = maxDemand получаем по 1 полосе/ширину (= база, которая уже
      // влезла), поэтому цикл гарантированно находит решение.
      for (var R = 1; R <= maxDemand; R++) {
        var sumW = 0;
        orderStrips.forEach(function(s){ sumW = round3(sumW + Math.max(1, Math.ceil(s.demandQty / R)) * s.width); });
        if (sumW <= W) {
          orderStrips.forEach(function(s){ s.qty = Math.max(1, Math.ceil(s.demandQty / R)); });
          break;
        }
      }
      used = round3(strips.reduce(function(a, s){ return a + s.width * s.qty; }, 0));
    } else if (orderStrips.length) {
      // все ширины запасные: пока остаток вмещает любую заказанную ширину, добавлять полосу
      // ширины с макс. непокрытым спросом (при равенстве — бóльшая ширина, затем меньший id).
      var guard = 0;
      while (guard++ < 100000) {
        var rem = round3(W - used);
        var pick = null;
        strips.forEach(function(s){
          if (s.purpose !== 'Заказ') return;
          if (s.width > rem) return;
          if (s.demandQty - s.qty <= 0) return;
          if (pick === null) { pick = s; return; }
          var u = s.demandQty - s.qty, pu = pick.demandQty - pick.qty;
          if (u > pu) { pick = s; return; }
          if (u === pu) {
            if (s.width > pick.width) { pick = s; return; }
            if (s.width === pick.width) {
              var sid = String(s.positionIds[0]), pid = String(pick.positionIds[0]);
              if (sid < pid) pick = s;
            }
          }
        });
        if (!pick) break;
        pick.qty += 1;
        used = round3(used + pick.width);
      }
    }
    // (d) добор остатка ходовыми → полосы purpose:'Склад'.
    var rem2 = round3(W - used);
    var fill = bestFill(rem2, preferred, tol);
    fill.strips.forEach(function(s){
      strips.push({ width: s.width, qty: s.qty, purpose: 'Склад', positionIds: [], demandQty: 0 });
      used = round3(used + s.width * s.qty);
    });
    // объединить одинаковые ширины+purpose (positionIds объединяются)
    var merged = []; var idx = {};
    strips.forEach(function(s){
      var key = s.purpose + '|' + round3(s.width);
      if (idx[key] == null) {
        idx[key] = merged.length;
        merged.push({ width: s.width, qty: s.qty, purpose: s.purpose, positionIds: s.positionIds.slice() });
      } else {
        var m = merged[idx[key]];
        m.qty += s.qty;
        s.positionIds.forEach(function(pid){ if (m.positionIds.indexOf(pid) < 0) m.positionIds.push(pid); });
      }
    });
    // (e) единый ряд полос по убыванию ширины (заказ+склад вперемешку) + used / remainder
    sortStripsByWidthDesc(merged);
    var usedFinal = round3(merged.reduce(function(a, s){ return a + s.width * s.qty; }, 0));
    var remainderOut = round3(W - usedFinal);
    return {
      strips: merged,
      used: usedFinal,
      remainder: remainderOut,
      withinTolerance: Math.abs(remainderOut) <= Math.abs(tol),
      overflow: overflow
    };
  }

  // combinationSignature: канонический ключ комбинации (как в B) — сырьё + отсортированный
  // мультинабор ширина×кол-во. Детерминировано, не зависит от порядка полос.
  function combinationSignature(materialId, strips){
    var parts = (strips || []).map(function(s){ return round3(toNumber(s.width)) + 'x' + toNumber(s.qty); }).sort();
    return String(materialId == null ? '' : materialId) + '|' + parts.join('+');
  }

  // ───────────────────── #3472/#3706: цель раскроя ─────────────────────
  // Лексикографическая цель оптимизатора (по убыванию приоритета):
  //   1) ПРОГОНЫ — расход джамбо ≡ метраж сырья (110×8 + 89×10 раздельно = 18 прогонов
  //      выгоднее, чем 4+4 слитно = 20);
  //   2) СКРАП — перепроизводство НЕзапасных ширин (рулоны сверх заказа, которые некуда деть);
  //   3) ОТХОД — незанятая ширина джамбо × прогоны (#3706: при равных прогонах и скрапе
  //      берём раскладку с меньшим реальным отходом — «не должно быть отходов вне допуска»).

  // orderStripQty: полос назначения «Заказ» данной ширины (миррор
  // nonStockStripQtyForWidth в production-planning — добор «Склад» не считаем).
  function orderStripQty(strips, width){
    var key = round3(toNumber(width));
    return (strips || []).reduce(function(sum, s){
      if (s.purpose !== 'Заказ') return sum;
      return round3(toNumber(s.width)) === key ? sum + toNumber(s.qty) : sum;
    }, 0);
  }

  // layoutRuns: прогоны раскладки = max по заказанным ширинам ⌈спрос/полос⌉
  // (как plannedRunsForLayout). demandByWidth: { ключ_ширины: суммарный спрос }.
  function layoutRuns(strips, demandByWidth){
    var runs = 1;
    Object.keys(demandByWidth || {}).forEach(function(k){
      var out = orderStripQty(strips, Number(k));
      if (out > 0) runs = Math.max(runs, Math.ceil(demandByWidth[k] / out));
    });
    return runs;
  }

  // layoutScrap: скрап раскладки = Σ перепроизводство НЕзапасных ширин × ширина
  // (запасное перепроизводство уходит в «Склад» и отходом не считается).
  function layoutScrap(strips, runs, demandByWidth, stockableByWidth){
    var scrap = 0;
    Object.keys(demandByWidth || {}).forEach(function(k){
      if (stockableByWidth && stockableByWidth[k]) return;
      var out = orderStripQty(strips, Number(k));
      var over = out * runs - demandByWidth[k];
      if (over > 0) scrap = round3(scrap + over * Number(k));
    });
    return scrap;
  }

  // planLayouts: оркестратор раскладки (#3472/#3706). input = {jumboWidth, positions
  // (каждая {id, orderId, width, qty, dueKey, stockable}), preferred, options:{windowDays=3,
  // tolerance}}. Группирует позиции по окну срока; ВНУТРИ окна — менеджерская модель:
  // seed «1 заказ = 1 резка» по ключу (заказ, ширина) — одинаковая ширина одного заказа
  // консолидируется, разных заказов — нет (иначе #3684). Затем ограниченный перебор
  // слияний (B&B по парам): две раскладки сливаются в комбо ТОЛЬКО если это
  // лексикографически снижает цель (прогоны → скрап → отход) — заказ не дробится,
  // объединение лишь по выгоде. Комбо ограничено (#3472 п.3) ДВУМЯ НЕСВЯЗАННЫМИ проверками:
  // не более options.maxWidthsPerCut (5) ШИРИН и не более options.maxOrdersPerCut (3) ЗАКАЗОВ.
  // Позиции шире джамбо → skipped. Вход не мутирует.
  function planLayouts(input){
    input = input || {};
    var W = toNumber(input.jumboWidth);
    var preferred = (input.preferred || []).slice();
    var opts = input.options || {};
    var windowDays = (opts.windowDays == null) ? 3 : opts.windowDays;
    var tolerance = toNumber(opts.tolerance);
    // #3472 п.3: разумные ограничения комбо-резки — отсекают бессмысленные слияния и
    // держат резку дружелюбной к оператору/упаковщику.
    //
    // ЭТО ДВЕ НЕСВЯЗАННЫЕ ПРОВЕРКИ (решение заказчика 14.08.2026), и ни одна не подразумевает
    // другую:
    //   • «≤5 ШИРИН» — про раскрой: разношёрстный набор ножей хуже читается оператором;
    //   • «≤3 ЗАКАЗОВ» — про разборку: сколько заказов упаковщик разбирает с одной резки.
    // Раньше второй лимит считал ПОЗИЦИИ (`positionsCovered`), а seed менеджерской модели — это
    // «1 заказ = 1 резка по ключу (заказ, ШИРИНА)»: каждая ширина живёт своей позицией. Поэтому
    // «≤3 позиций» ограничивал и число ШИРИН — даже когда все они принадлежат ОДНОМУ заказу и
    // никакого смешения заказов нет, а `maxWidthsPerCut` до дела почти не доходил.
    // Позиция БЕЗ `orderId` (склад, происхождение неизвестно) считается СВОИМ заказом: лимит
    // остаётся таким же тугим, каким был, и входы без заказов поведения не меняют.
    // 0/Infinity → ограничение снято (toNumber делает не-конечное 0).
    var maxWidths = (opts.maxWidthsPerCut == null) ? 5 : toNumber(opts.maxWidthsPerCut);
    // `maxPositionsPerCut` — прежнее имя того же лимита: принимается, чтобы старые вызывающие и
    // тесты не сломались. Новое имя называет то, что считается на самом деле.
    var maxOrdersOpt = (opts.maxOrdersPerCut == null) ? opts.maxPositionsPerCut : opts.maxOrdersPerCut;
    var maxOrders = (maxOrdersOpt == null) ? 3 : toNumber(maxOrdersOpt);
    var positions = (input.positions || []).map(function(p){
      return { id: p.id, orderId: p.orderId, width: toNumber(p.width), qty: toNumber(p.qty),
               dueKey: isFinite(p.dueKey) ? p.dueKey : Infinity, stockable: !!p.stockable };
    });
    // Заказ позиции для лимита выше. Нет `orderId` → сама позиция и есть свой заказ.
    var orderOfPosition = {};
    positions.forEach(function(p){
      var o = (p.orderId == null || String(p.orderId) === '') ? ('#pos:' + p.id) : String(p.orderId);
      orderOfPosition[String(p.id)] = o;
    });
    function ordersInCombo(positionIds){
      var seen = {}, n = 0;
      (positionIds || []).forEach(function(pid){
        var o = orderOfPosition[String(pid)] || ('#pos:' + pid);
        if (!seen[o]) { seen[o] = 1; n++; }
      });
      return n;
    }

    var MERGE_BUILD_LIMIT = 20000;
    var buildCalls = 0;

    // buildGroup: уложить набор demands (одна/несколько ширин) в одну раскладку и
    // посчитать её цену (прогоны, скрап). demands: [{width, qty, positionId, stockable}].
    function buildGroup(demands){
      buildCalls++;
      var result = composeLayout(W, demands, preferred, tolerance);
      var demandByWidth = {}, stockableByWidth = {};
      demands.forEach(function(dm){
        var w = toNumber(dm.width);
        if (w <= 0 || w > W) return;                 // шире джамбо → в overflow, не в спрос
        var k = String(round3(w));
        demandByWidth[k] = round3((demandByWidth[k] || 0) + toNumber(dm.qty));
        if (stockableByWidth[k] == null) stockableByWidth[k] = true;
        if (!dm.stockable) stockableByWidth[k] = false;
      });
      var covered = [];
      result.strips.forEach(function(s){
        if (s.purpose !== 'Заказ') return;
        s.positionIds.forEach(function(pid){ if (covered.indexOf(pid) < 0) covered.push(pid); });
      });
      var runs = layoutRuns(result.strips, demandByWidth);
      return {
        demands: demands, result: result, demandByWidth: demandByWidth,
        stockableByWidth: stockableByWidth, positionsCovered: covered,
        runs: runs, scrap: layoutScrap(result.strips, runs, demandByWidth, stockableByWidth),
        // #3706: реальный отход раскладки — незанятая ширина джамбо × прогоны
        // (третичный критерий цели: при равных прогонах и скрапе берём меньший отход).
        waste: round3(toNumber(result.remainder) * runs),
        overflow: result.overflow
      };
    }

    var clusters = dueWindowGroups(positions, windowDays);
    var layouts = [];
    var skipped = [];

    clusters.forEach(function(cluster){
      var clusterDueKey = Infinity;
      cluster.forEach(function(p){ if (p.dueKey < clusterDueKey) clusterDueKey = p.dueKey; });

      // #4757 (ТЗ §7/§15, решение заказчика 14.08.2026): КОНФИГУРАЦИЮ ЗАДАЁТ ЗАКАЗ.
      // Seed — «1 заказ = 1 резка» по ключу ЗАКАЗА: если под заказом указаны позиции с разными
      // ширинами, эти ширины и берутся, ОДНОЙ резкой. Перебор выгоды конфигурацию заказа не
      // разбирает — он вправе только доливать к ней чужое (и то не больше maxOrders заказов).
      //
      // Раньше ключ был (ЗАКАЗ, ШИРИНА), и ширины заказа собирались обратно «по выгоде» в refine.
      // По выгоде почти никогда и не собирались: замер на 400 случайных заказах — конфигурация
      // сохранялась в 21% случаев при 2 позициях, 3% при 3 и 0% при 4–5. Правило ТЗ §7
      // («разбивает позиции по заказам») не выполнялось.
      //
      // ЦЕНА, ПРИНЯТАЯ ЗАКАЗЧИКОМ. Выделенная резка даёт за проход 4–6 рулонов ОДНОЙ ширины,
      // комбинированная — по одному каждой, поэтому «одна резка на заказ» стои́т прогонов
      // (+4.6 / +9.8 / +17.0 при 3 / 4 / 5 позициях; резок при этом меньше на 1.5 / 2.1 / 2.7).
      // Целостность заказа важнее — это осознанный размен, а не побочный эффект.
      //
      // РАЗНЫЕ ЗАКАЗЫ по-прежнему не склеиваются принудительно (#3684: перебор по ширине джамбо →
      // лишний прогон и почти пустая резка-сирота). Позиция без orderId — своей группой.
      //
      // ОТКАТ, ЧТОБЫ НЕ ТЕРЯТЬ РАБОТУ. Одноширинный seed ГАРАНТИРОВАЛ, что composeLayout ничего
      // не сбросит в `overflow`: одна ширина в джамбо влезает всегда. Многоширинный такой
      // гарантии не даёт, а `overflow` эмитится в `skipped` с причиной «шире джамбо» — значит
      // позиции, не влезшие ВМЕСТЕ, выпали бы из плана, да ещё с ложной причиной. Поэтому заказ,
      // который целиком не укладывается (или у которого ширин больше maxWidths, #4755),
      // РАЗБИВАЕТСЯ по ширинам — как было до этой правки. Настоящее «шире джамбо» при этом
      // сохраняется: такая ширина отвергается и в разбиении.
      var seedOrder = [], bySeed = {};
      cluster.forEach(function(p){
        var owner = (p.orderId != null && String(p.orderId) !== '') ? ('o' + p.orderId) : ('p' + p.id);
        if (!bySeed[owner]) { bySeed[owner] = []; seedOrder.push(owner); }
        bySeed[owner].push({ width: p.width, qty: p.qty, positionId: p.id, stockable: p.stockable });
      });
      var groups = [];
      seedOrder.forEach(function(k){
        var demands = bySeed[k];
        var whole = buildGroup(demands);
        var widthCount = Object.keys(whole.demandByWidth).length;
        var wholeFits = !whole.overflow.length && (maxWidths <= 0 || widthCount <= maxWidths);
        if (wholeFits) { groups.push(whole); return; }
        // Заказ целиком не встаёт — раскладываем его по ширинам (прежнее поведение).
        var byWidth = {}, widthOrder = [];
        demands.forEach(function(d){
          var wk = 'w' + round3(d.width);
          if (!byWidth[wk]) { byWidth[wk] = []; widthOrder.push(wk); }
          byWidth[wk].push(d);
        });
        widthOrder.forEach(function(wk){ groups.push(buildGroup(byWidth[wk])); });
      });

      // refine: пока есть лексикографически улучшающее слияние пары — сливаем (B&B по парам).
      var guard = 0;
      while (guard++ < 1000 && buildCalls < MERGE_BUILD_LIMIT) {
        var best = null;   // { i, j, group, dr, ds }
        for (var i = 0; i < groups.length; i++) {
          for (var j = i + 1; j < groups.length && buildCalls < MERGE_BUILD_LIMIT; j++) {
            var gi = groups[i], gj = groups[j];
            if (!gi.positionsCovered.length || !gj.positionsCovered.length) continue;
            var merged = buildGroup(gi.demands.concat(gj.demands));
            if (merged.overflow.length) continue;                 // не влезли вместе → не слить
            if (merged.positionsCovered.length < gi.positionsCovered.length + gj.positionsCovered.length) continue;
            // #3472 п.3: комбо-резка — не более maxWidths ШИРИН и maxOrders ЗАКАЗОВ. Проверки
            // независимы: набор ножей судится по ширинам, разборка упаковщиком — по заказам.
            if (maxWidths > 0 && Object.keys(merged.demandByWidth).length > maxWidths) continue;
            if (maxOrders > 0 && ordersInCombo(merged.positionsCovered) > maxOrders) continue;
            // #5223 (решение заказчика): совмещать заказы можно только с СОХРАНЕНИЕМ
            // КОЛИЧЕСТВА — слитая резка обязана производить для каждой заказанной ширины
            // обеих групп ровно столько, сколько та производила бы сама. Число проходов у
            // резки общее для всех ширин, поэтому «выгодное» по прогонам слияние раздувает
            // производство гостя (боевой случай #5223: 80мм было 11 полос × 10 проходов =
            // 110 шт., стало 1 полоса × 115 = 115 шт. при заказе 110). Меняет количество —
            // не слияние: заказы режутся раздельно.
            var qtyKept = true;
            [gi, gj].forEach(function(g){
              Object.keys(g.demandByWidth).forEach(function(k){
                var own = round3(orderStripQty(g.result.strips, Number(k)) * g.runs);
                var now = round3(orderStripQty(merged.result.strips, Number(k)) * merged.runs);
                if (own !== now) qtyKept = false;
              });
            });
            if (!qtyKept) continue;
            var dr = merged.runs - (gi.runs + gj.runs);
            var ds = round3(merged.scrap - (gi.scrap + gj.scrap));
            var dw = round3(merged.waste - (gi.waste + gj.waste));   // #3706: отход (трим)
            // строго лучше по лексикографической цели (прогоны → скрап → отход)
            var improves = dr < 0 || (dr === 0 && ds < 0) || (dr === 0 && ds === 0 && dw < 0);
            if (!improves) continue;
            if (!best || dr < best.dr || (dr === best.dr && ds < best.ds) ||
                (dr === best.dr && ds === best.ds && dw < best.dw)) {
              best = { i: i, j: j, group: merged, dr: dr, ds: ds, dw: dw };
            }
          }
        }
        if (!best) break;
        groups.splice(best.j, 1);
        groups.splice(best.i, 1, best.group);
      }

      // эмиссия раскладок + пропусков (ширина шире джамбо)
      groups.forEach(function(g){
        if (g.positionsCovered.length) {
          layouts.push({
            positionsCovered: g.positionsCovered,
            strips: g.result.strips,
            used: g.result.used,
            remainder: g.result.remainder,
            withinTolerance: g.result.withinTolerance,
            dueKey: clusterDueKey
          });
        }
        g.overflow.forEach(function(o){ skipped.push({ positionId: o.positionId, reason: 'шире джамбо' }); });
      });
    });

    return { layouts: layouts, skipped: skipped };
  }

  var layout = { toNumber: toNumber, round3: round3, dayDiff: dayDiff, dueWindowGroups: dueWindowGroups,
                 bestFill: bestFill, composeLayout: composeLayout, sortStripsByWidthDesc: sortStripsByWidthDesc,
                 orderStripQty: orderStripQty, layoutRuns: layoutRuns, layoutScrap: layoutScrap,
                 combinationSignature: combinationSignature, planLayouts: planLayouts };

  if (typeof module !== 'undefined' && module.exports) module.exports = { layout: layout };
  if (typeof window !== 'undefined') window.AtexCutLayout = { layout: layout };
})();
