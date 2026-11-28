/* Подготовка данных: чистые функции (разбор файла, типы, сопоставление со справочником, исполнение рецепта, отчёт о качестве).
   Без обращения к DOM и сети: работает и в браузере (window.DataPrepCore), и в Node (тест). */
(function (root) {
    'use strict';
    var C = {};
    var CANON = ['Дата', 'Контрагент', 'Номенклатура', 'Количество', 'Сумма'];
    C.CANON = CANON;
    C.STEP_TYPES = ['Переименовать колонки', 'Привести типы', 'Нормализовать справочники', 'Убрать дубли', 'Склеить источники', 'Отфильтровать', 'Сгруппировать'];

    /* ---------- разбор файла ---------- */
    C.detectDelimiter = function (text) {
        var line = String(text).split(/\r?\n/).filter(function (l) { return l.trim(); })[0] || '';
        var best = ';', n = -1;
        [';', '\t', ',', '|'].forEach(function (d) { var c = line.split(d).length; if (c > n) { n = c; best = d; } });
        return best;
    };
    C.parseCsv = function (text, delim) {
        text = String(text).replace(/^﻿/, '');
        delim = delim || C.detectDelimiter(text);
        var rows = [], row = [], cell = '', q = false, i, ch;
        for (i = 0; i < text.length; i++) {
            ch = text[i];
            if (q) {
                if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
            } else if (ch === '"') q = true;
            else if (ch === delim) { row.push(cell); cell = ''; }
            else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(function (c) { return c !== ''; })) rows.push(row); row = []; }
            else cell += ch;
        }
        if (cell !== '' || row.length) { row.push(cell); if (row.some(function (c) { return c !== ''; })) rows.push(row); }
        return { delimiter: delim, header: (rows[0] || []).map(function (h) { return C.clean(h); }), rows: rows.slice(1) };
    };
    C.toCsv = function (rows, cols, delim) {
        delim = delim || ';';
        function q(v) { v = v === null || v === undefined ? '' : String(v); return (v.indexOf(delim) >= 0 || /["\r\n]/.test(v)) ?'"' + v.replace(/"/g, '""') + '"' : v; }
        return '﻿' + [cols.map(q).join(delim)].concat(rows.map(function (r) { return cols.map(function (c) { var v = r[c]; return q(typeof v === 'number' ? String(v).replace('.', ',') : v); }).join(delim); })).join('\r\n') + '\r\n';
    };
    /* Строка-итог выгрузки (1С): «Итого;;;1 234;56 789,00». Возвращает {rows без итога, control}. */
    C.splitFooter = function (header, rows, label) {
        if (!label || label === 'нет') return { rows: rows, control: null };
        var last = rows[rows.length - 1];
        if (last && String(last[0]).trim().toLowerCase().indexOf(label.toLowerCase()) === 0) {
            var nums = last.slice(1).map(C.parseNumber).filter(function (x) { return x !== null; });
            return { rows: rows.slice(0, -1), control: nums.length ? nums[nums.length - 1] : null };
        }
        return { rows: rows, control: null };
    };

    /* ---------- значения ---------- */
    C.clean = function (s) { return s === null || s === undefined ? '' : String(s).replace(/[   ]/g, ' ').replace(/\s+/g, ' ').trim(); };
    C.parseNumber = function (s) {
        if (typeof s === 'number') return isFinite(s) ? s : null;
        var t = C.clean(s).replace(/\s/g, '');
        if (t === '' || t === '-') return null;
        if (/^-?\d+(\.\d{3})*,\d+$/.test(t)) t = t.replace(/\./g, '').replace(',', '.');
        else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, '');
        else t = t.replace(',', '.');
        if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
        return Math.round(parseFloat(t) * 100) / 100;
    };
    C.parseDate = function (s) {
        var t = C.clean(s), m;
        if ((m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t))) return ok(+m[1], +m[2], +m[3]);
        if ((m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})/.exec(t))) return ok(+m[3], +m[2], +m[1]);
        if ((m = /^(\d{1,2})[./](\d{1,2})[./](\d{2})$/.exec(t))) return ok(2000 + +m[3], +m[2], +m[1]);
        return null;
        function ok(y, mo, d) { var dt = new Date(Date.UTC(y, mo - 1, d)); if (mo < 1 || mo > 12 || d < 1 || dt.getUTCMonth() !== mo - 1) return null; return y + '-' + (mo < 10 ? '0' : '') + mo + '-' + (d < 10 ? '0' : '') + d; }
    };
    C.fmtDate = function (iso) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); return m ? m[3] + '.' + m[2] + '.' + m[1] : (iso || ''); };
    C.fmtNum = function (n) { if (n === null || n === undefined || n === '') return ''; return Number(n).toLocaleString('ru-RU', { maximumFractionDigits: 2 }); };
    C.isEmpty = function (v) { return v === null || v === undefined || v === '' || (typeof v === 'number' && !isFinite(v)); };

    /* ---------- сопоставление со справочником ---------- */
    var LAT = { a: 'а', c: 'с', e: 'е', o: 'о', p: 'р', x: 'х', k: 'к', m: 'м', t: 'т', b: 'в', h: 'н', y: 'у' };
    var FORMS = /(^|\s)(ооо|ип|ао|зао|оао|пао|тд|торговый дом)(\s|$)/g;
    C.key = function (s, kind) {
        var t = C.clean(s).toLowerCase().replace(/ё/g, 'е').replace(/[a-z]/g, function (c) { return LAT[c] || c; });
        t = t.replace(/(\d)\.(\d)/g, '$1,$2').replace(/[«»"'()\[\]]/g, ' ');
        if (kind === 'Контрагент') t = (' ' + t.replace(/[-.,]/g, ' ') + ' ').replace(FORMS, ' ').replace(FORMS, ' ');
        else t = t.replace(/[-+.;:/\\]/g, ' ').replace(/\*/g, 'х');
        t = t.replace(/([а-я])\s+(\d)/g, '$1$2').replace(/(\d)\s+([а-я])/g, '$1$2').replace(/\s+/g, ' ').trim();
        return t;
    };
    function grams(k) { var s = ' ' + k + ' ', g = {}, i, n = 0; for (i = 0; i < s.length - 1; i++) { var b = s.substr(i, 2); g[b] = (g[b] || 0) + 1; n++; } return { g: g, n: n }; }
    function nums(k) { return (k.match(/\d+(?:,\d+)?/g) || []).sort().join('|'); }
    C.similarity = function (a, b, kind) {
        var ka = C.key(a, kind), kb = C.key(b, kind);
        if (!ka || !kb) return 0;
        if (ka === kb) return 1;
        var A = grams(ka), B = grams(kb), common = 0;
        Object.keys(A.g).forEach(function (k) { if (B.g[k]) common += Math.min(A.g[k], B.g[k]); });
        var s = 2 * common / (A.n + B.n);
        if (nums(ka) !== nums(kb)) s = Math.min(s, 0.5); /* другой размер или номинал - другая позиция */
        return Math.round(s * 100) / 100;
    };
    /* Справочник: ref = {names:[эталоны]}, syn = {ключ написания: эталон} (подтверждённые). */
    C.matchValue = function (value, kind, ref, syn, rules) {
        var v = C.clean(value), r = rules || {}, th = r.threshold === undefined ? 0.85 : r.threshold, mn = r.suggestMin === undefined ? 0.6 : r.suggestMin;
        if (!v) return { status: 'empty', target: '', score: 0 };
        var k = C.key(v, kind), i, best = null, sc, cand = [];
        if (ref.index && ref.index[v]) return { status: 'exact', target: v, score: 1 };
        if (syn && syn[k]) return { status: 'synonym', target: syn[k], score: 1 };
        for (i = 0; i < ref.names.length; i++) {
            sc = C.similarity(v, ref.names[i], kind);
            if (sc >= mn) cand.push({ target: ref.names[i], score: sc });
        }
        cand.sort(function (a, b) { return b.score - a.score; });
        best = cand[0];
        if (best && best.score >= th && !(cand[1] && cand[1].score === best.score)) return { status: best.score === 1 ? 'norm' : 'auto', target: best.target, score: best.score, candidates: cand.slice(0, 3) };
        if (best) return { status: 'suggest', target: '', score: best.score, candidates: cand.slice(0, 3) };
        return { status: 'none', target: '', score: 0, candidates: [] };
    };
    C.indexRef = function (names, groupOf) { var idx = {}; names.forEach(function (n) { idx[n] = 1; }); return { names: names, index: idx, groupOf: groupOf || {} }; };

    /* ---------- колонки и приёмка файла ---------- */
    /* colSyn: {заголовок в нижнем регистре: колонка свода} для одного источника. */
    C.mapHeader = function (header, colSyn) {
        var map = {}, unmapped = [];
        header.forEach(function (h) {
            var k = C.clean(h).toLowerCase();
            var canon = colSyn[k] || (CANON.indexOf(C.clean(h)) >= 0 ? C.clean(h) : '');
            if (canon) map[h] = canon; else unmapped.push(h);
        });
        return { map: map, unmapped: unmapped, missing: CANON.filter(function (c) { return !Object.keys(map).some(function (h) { return map[h] === c; }); }) };
    };
    C.rowObjects = function (header, rows) {
        return rows.map(function (r, i) { var o = { _n: i + 1 }; header.forEach(function (h, j) { o[h] = C.clean(r[j]); }); return o; });
    };
    /* Приёмка: «принято» или «ошибки в строках 5, 12». required - колонки свода, обязательные для источника. */
    C.intake = function (header, rows, colSyn, required) {
        var mh = C.mapHeader(header, colSyn), errs = [], inv = {};
        Object.keys(mh.map).forEach(function (h) { inv[mh.map[h]] = h; });
        var req = required && required.length ? required : CANON;
        var missing = req.filter(function (c) { return !inv[c]; });
        if (!missing.length) {
            rows.forEach(function (r, i) {
                var bad = [];
                if (inv['Дата'] && C.parseDate(r[header.indexOf(inv['Дата'])]) === null) bad.push('дата');
                ['Количество', 'Сумма'].forEach(function (f) { if (inv[f] && req.indexOf(f) >= 0 && C.parseNumber(r[header.indexOf(inv[f])]) === null) bad.push(f.toLowerCase()); });
                if (bad.length) errs.push({ row: i + 1, text: 'строка ' + (i + 1) + ': ' + bad.join(', ') + ' не разобрана' });
            });
        }
        var cols = missing.length ? missing.length + ' колонки не найдено' : '';
        return { ok: !missing.length && !errs.length, missing: missing, unmapped: mh.unmapped, map: mh.map, errors: errs,
            text: missing.length ? 'не хватает колонок: ' + missing.join(', ') : errs.length ? 'ошибки в строках ' + errs.slice(0, 8).map(function (e) { return e.row; }).join(', ') + (errs.length > 8 ? ' и ещё ' + (errs.length - 8) : '') : 'принято', cols: cols };
    };

    /* ---------- исполнение рецепта ---------- */
    function copyRow(r) { var o = {}; Object.keys(r).forEach(function (k) { o[k] = r[k]; }); return o; }
    function sumOf(rows) { var s = 0; rows.forEach(function (r) { if (typeof r['Сумма'] === 'number') s += r['Сумма']; }); return Math.round(s * 100) / 100; }
    function pick(r, keys) { var o = {}; keys.forEach(function (k) { o[k] = r[k]; }); return o; }
    var SHOW = ['Дата', 'Контрагент', 'Номенклатура', 'Количество', 'Сумма'];

    /* cfg: {steps, sources:[{name, header, rows(объекты строк), control}], colSyn:{источник:{...}}, refs:{Номенклатура,Контрагент}, syn:{Номенклатура,Контрагент}, params, period:'ГГГГ-ММ'} */
    C.runRecipe = function (cfg) {
        var P = cfg.params || {};
        var rules = { threshold: P.threshold === undefined ? 0.85 : P.threshold, suggestMin: P.suggestMin === undefined ? 0.6 : P.suggestMin };
        var ctx = { empties: {}, emptyRows: [], dups: {}, dupRows: 0, sums: {}, unmatched: {}, matched: { exact: 0, synonym: 0, auto: 0, norm: 0 }, autoPairs: {}, unmappedCols: {}, outOfPeriod: 0, filtered: 0, filterWhy: {} };
        var ds = cfg.sources.map(function (s) { return { name: s.name, control: s.control === undefined ? null : s.control, rows: s.rows.map(copyRow), header: s.header.slice() }; });
        var log = [], rowsIn = ds.reduce(function (a, d) { return a + d.rows.length; }, 0);
        var steps = (cfg.steps || []).filter(function (s) { return s.enabled !== false; });
        function total() { return ds.reduce(function (a, d) { return a + d.rows.length; }, 0); }
        steps.forEach(function (st, idx) {
            var before = total(), changed = 0, examples = [], note = '', p = st.params || {};
            var firstBefore = ds.map(function (d) { return d.rows.slice(0, 2).map(copyRow); });
            if (st.type === 'Переименовать колонки') {
                ds.forEach(function (d) {
                    var mh = C.mapHeader(d.header, (cfg.colSyn || {})[d.name] || {}), renamed = [];
                    d.rows = d.rows.map(function (r) {
                        var o = { _n: r._n, _src: d.name };
                        Object.keys(r).forEach(function (k) { if (k === '_n') return; o[mh.map[k] || k] = r[k]; });
                        return o;
                    });
                    Object.keys(mh.map).forEach(function (h) { if (mh.map[h] !== h) renamed.push(h + ' → ' + mh.map[h]); });
                    changed += renamed.length;
                    if (renamed.length) examples.push({ title: d.name, before: [{ 'Колонки файла': d.header.join(' | ') }], after: [{ 'Колонки свода': d.header.map(function (h) { return mh.map[h] || h; }).join(' | ') }], keys: null });
                    if (mh.unmapped.length) ctx.unmappedCols[d.name] = mh.unmapped;
                    d.header = d.header.map(function (h) { return mh.map[h] || h; });
                });
                note = changed ? 'переименовано колонок: ' + changed : 'названия колонок уже совпадают';
            } else if (st.type === 'Привести типы') {
                ds.forEach(function (d) {
                    var emp = {}, shown = 0;
                    d.rows = d.rows.map(function (r) {
                        var o = copyRow(r), diff = false, bad = [];
                        CANON.forEach(function (f) {
                            var v = r[f];
                            if (f === 'Дата') { var iso = C.parseDate(v); o[f] = iso; if (iso !== v) diff = true; }
                            else if (f === 'Количество' || f === 'Сумма') { var n = C.parseNumber(v); o[f] = n; if (String(n) !== String(v)) diff = true; }
                            else { o[f] = C.clean(v); if (o[f] !== v) diff = true; }
                            if (C.isEmpty(o[f])) { emp[f] = (emp[f] || 0) + 1; bad.push(f); }
                        });
                        if (bad.length) ctx.emptyRows.push({ source: d.name, n: r._n, fields: bad, row: pick(o, SHOW) });
                        if (diff) { changed++; if (shown < 3 && examples.length < 4) { shown++; examples.push({ title: d.name, before: [pick(r, SHOW)], after: [pick(o, SHOW)], keys: SHOW }); } }
                        return o;
                    });
                    ctx.empties[d.name] = emp;
                    ctx.sums[d.name] = { raw: sumOf(d.rows), rows: d.rows.length };
                });
                note = 'пробелы, десятичные запятые, форматы дат: изменено ' + changed + ' значений в строках';
            } else if (st.type === 'Нормализовать справочники') {
                var fields = p.fields || ['Номенклатура', 'Контрагент'];
                ds.forEach(function (d) {
                    d.rows = d.rows.map(function (r) {
                        var o = copyRow(r);
                        fields.forEach(function (f) {
                            if (C.isEmpty(r[f])) { if (f === 'Контрагент') o[f] = '(не указан)'; return; }
                            var m = C.matchValue(r[f], f, cfg.refs[f], (cfg.syn || {})[f], rules);
                            if (m.target) {
                                ctx.matched[m.status] = (ctx.matched[m.status] || 0) + 1;
                                o[f] = m.target;
                                if (m.status === 'auto') { var ak = f + '|' + r[f]; ctx.autoPairs[ak] = ctx.autoPairs[ak] || { kind: f, spelling: r[f], target: m.target, score: m.score, rows: 0 }; ctx.autoPairs[ak].rows++; }
                                if (m.status !== 'exact' && r[f] !== m.target) { changed++; if (examples.length < 5 && !examples.some(function (e) { return e.before[0][f] === r[f]; })) examples.push({ title: d.name, before: [pick(r, [f])], after: [pick(o, [f])], keys: [f], score: m.score }); }
                            } else {
                                var uk = f + '|' + r[f], u = ctx.unmatched[uk] = ctx.unmatched[uk] || { kind: f, spelling: r[f], rows: 0, sum: 0, candidates: m.candidates || [], status: m.status, source: d.name };
                                u.rows++; u.sum += typeof r['Сумма'] === 'number' ? r['Сумма'] : 0;
                                o[f + ' (как в файле)'] = r[f]; o[f] = '(не сопоставлено)';
                            }
                        });
                        o['Группа номенклатуры'] = cfg.refs['Номенклатура'].groupOf[o['Номенклатура']] || 'Не сопоставлено';
                        return o;
                    });
                });
                var un = Object.keys(ctx.unmatched).length;
                note = 'приведено к эталонам: ' + changed + '; не сопоставлено написаний: ' + un;
            } else if (st.type === 'Убрать дубли') {
                var key = p.key || SHOW, remove = (P.dupMode || 'Удалять') === 'Удалять';
                ds.forEach(function (d) {
                    var seen = {}, out = [], n = 0;
                    d.rows.forEach(function (r) {
                        var k = key.map(function (f) { return r[f]; }).join('\u0001');
                        if (seen[k]) { n++; ctx.dupRows++; if (examples.length < 3) examples.push({ title: d.name + ', строка ' + r._n + ' повторяет строку ' + seen[k], before: [pick(r, SHOW)], after: [{ 'Результат': remove ? 'удалена' : 'отмечена' }], keys: null }); if (!remove) out.push(r); }
                        else { seen[k] = r._n; out.push(r); }
                    });
                    ctx.dups[d.name] = n; changed += n;
                    d.rows = out;
                    if (ctx.sums[d.name]) ctx.sums[d.name].afterDedupe = sumOf(out);
                });
                note = remove ? 'удалено повторов: ' + changed : 'повторов отмечено, из свода не убраны: ' + changed;
            } else if (st.type === 'Склеить источники') {
                var perSrc = ds.map(function (d) { return { 'Источник': d.name, 'Строк': d.rows.length }; });
                var merged = { name: 'Все источники', rows: [], header: CANON.slice(), control: null };
                ds.forEach(function (d) { merged.rows = merged.rows.concat(d.rows); });
                ds = [merged];
                examples.push({ title: 'Строки по источникам', before: perSrc, after: [{ 'Источник': 'Единая таблица', 'Строк': merged.rows.length }], keys: ['Источник', 'Строк'] });
                note = 'источников склеено: ' + cfg.sources.length;
            } else if (st.type === 'Отфильтровать') {
                var fr = p.rules || [{ field: 'Сумма', op: '>', value: 0 }, { field: 'Дата', op: 'in-period' }];
                ds.forEach(function (d) {
                    d.rows = d.rows.filter(function (r) {
                        for (var i = 0; i < fr.length; i++) {
                            var f = fr[i], v = r[f.field], bad = false, why = '';
                            if (f.op === '>') { bad = !(typeof v === 'number' && v > +f.value); why = 'сумма пустая или не больше ' + f.value; }
                            else if (f.op === 'in-period') { bad = !!cfg.period && !(typeof v === 'string' && v.slice(0, 7) === cfg.period); why = 'дата вне периода ' + cfg.period; if (bad && v) ctx.outOfPeriod++; if (bad && !v) why = 'нет даты'; }
                            else if (f.op === 'not-contains') { bad = String(r[f.field] || '').toLowerCase().indexOf(String(f.value).toLowerCase()) >= 0; why = f.field + ' содержит «' + f.value + '»'; }
                            if (bad) { ctx.filterWhy[why] = (ctx.filterWhy[why] || 0) + 1; ctx.filtered++; if (examples.length < 4) examples.push({ title: why, before: [pick(r, SHOW)], after: [{ 'Результат': 'исключена' }], keys: null }); return false; }
                        }
                        return true;
                    });
                });
                note = 'исключено строк: ' + ctx.filtered + Object.keys(ctx.filterWhy).map(function (k) { return '; ' + k + ': ' + ctx.filterWhy[k]; }).join('');
                changed = ctx.filtered;
            } else if (st.type === 'Сгруппировать') {
                var by = p.by || ['Группа номенклатуры', 'Контрагент'], sums = p.sum || ['Количество', 'Сумма'], groups = {}, out2 = [];
                var includeUn = (P.unmatchedMode || 'Включать') === 'Включать';
                ds.forEach(function (d) {
                    d.rows.forEach(function (r) {
                        if (!includeUn && (r['Номенклатура'] === '(не сопоставлено)' || r['Контрагент'] === '(не сопоставлено)')) { ctx.filtered++; return; }
                        var k = by.map(function (f) { return r[f]; }).join('\u0001');
                        var g = groups[k];
                        if (!g) { g = groups[k] = { 'Строк': 0, 'Источники': {} }; by.forEach(function (f) { g[f] = r[f]; }); sums.forEach(function (f) { g[f] = 0; }); out2.push(g); }
                        g['Строк']++; g['Источники'][r._src] = 1;
                        sums.forEach(function (f) { g[f] += typeof r[f] === 'number' ? r[f] : 0; });
                    });
                    out2.forEach(function (g) { sums.forEach(function (f) { g[f] = Math.round(g[f] * 100) / 100; }); });
                });
                out2.forEach(function (g) { g['Источники'] = Object.keys(g['Источники']).sort().join(' + '); });
                out2.sort(function (a, b) { return String(a[by[0]]).localeCompare(String(b[by[0]]), 'ru') || b['Сумма'] - a['Сумма']; });
                ds = [{ name: 'Свод', rows: out2, header: by.concat(sums, ['Строк', 'Источники']), control: null, grouped: true }];
                changed = out2.length;
                note = 'групп в своде: ' + out2.length;
                examples.push({ title: 'Первые группы', before: [], after: out2.slice(0, 3), keys: by.concat(sums) });
            }
            log.push({ idx: idx + 1, type: st.type, name: st.name || st.type, before: before, after: total(), changed: changed, note: note, examples: examples });
        });
        var final = ds.length ? ds[0] : { rows: [], header: [] };
        var q = C.quality(cfg, ctx, rowsIn, final);
        return { log: log, final: final, rowsIn: rowsIn, rowsOut: final.rows.length, quality: q, ctx: ctx, unmatched: Object.keys(ctx.unmatched).map(function (k) { return ctx.unmatched[k]; }).sort(function (a, b) { return b.rows - a.rows; }),
            auto: Object.keys(ctx.autoPairs).map(function (k) { return ctx.autoPairs[k]; }).sort(function (a, b) { return a.score - b.score; }) };
    };

    /* Отчёт о качестве: пустые, дубли, несопоставленные, контрольный итог. */
    C.quality = function (cfg, ctx, rowsIn, final) {
        var q = { empty: 0, emptyByField: {}, emptyRows: ctx.emptyRows, dups: ctx.dupRows, unmatchedSpellings: Object.keys(ctx.unmatched).length, unmatchedRows: 0, unmatchedSum: 0, control: [], unmappedCols: ctx.unmappedCols, outOfPeriod: ctx.outOfPeriod, filtered: ctx.filtered, rowsIn: rowsIn, matched: ctx.matched };
        Object.keys(ctx.empties).forEach(function (s) { Object.keys(ctx.empties[s]).forEach(function (f) { q.empty += ctx.empties[s][f]; q.emptyByField[f] = (q.emptyByField[f] || 0) + ctx.empties[s][f]; }); });
        Object.keys(ctx.unmatched).forEach(function (k) { q.unmatchedRows += ctx.unmatched[k].rows; q.unmatchedSum += ctx.unmatched[k].sum; });
        q.unmatchedSum = Math.round(q.unmatchedSum * 100) / 100;
        cfg.sources.forEach(function (s) {
            if (s.control === null || s.control === undefined) return;
            var sm = ctx.sums[s.name] || {}, raw = sm.raw, after = sm.afterDedupe === undefined ? raw : sm.afterDedupe;
            q.control.push({ source: s.name, control: s.control, raw: raw, afterDedupe: after, rawOk: Math.abs(raw - s.control) < 0.01, ok: Math.abs(after - s.control) < 0.01, diff: Math.round((raw - s.control) * 100) / 100 });
        });
        q.emptyShare = rowsIn ? Math.round(1000 * ctx.emptyRows.length / rowsIn) / 10 : 0;
        q.flags = [];
        if (q.dups) q.flags.push('дублей: ' + q.dups);
        if (q.empty) q.flags.push('пустых значений: ' + q.empty);
        if (q.unmatchedSpellings) q.flags.push('не сопоставлено: ' + q.unmatchedSpellings);
        q.control.forEach(function (c) { if (!c.ok) q.flags.push('итог ' + c.source + ' не сходится'); });
        q.status = q.flags.length ? 'Готов с замечаниями' : 'Готов';
        return q;
    };

    /* Разбор строки Параметра: число или текст. */
    C.param = function (map, name, dflt) { var v = map[name]; if (v === undefined || v === '') return dflt; var n = parseFloat(String(v).replace(',', '.')); return isNaN(n) ? v : n; };
    C.periodName = function (p) { var m = /^(\d{4})-(\d{2})$/.exec(p || ''); var N = ['', 'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь']; return m ? N[+m[2]] + ' ' + m[1] : (p || ''); };

    if (typeof module !== 'undefined' && module.exports) module.exports = C; else root.DataPrepCore = C;
})(typeof window !== 'undefined' ? window : this);
