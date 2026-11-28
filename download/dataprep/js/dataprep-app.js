/* Подготовка данных: общий слой рабочих мест (чтение и запись базы, модель, дата демо). Расчёты - в dataprep-core.js. */
(function () {
    'use strict';
    var C = window.DataPrepCore;
    var P = window.Dp = { core: C };
    var host = document.getElementById('dataprep-app');
    var ds = host ? host.dataset : {};
    P.ctx = { db: ds.db || location.pathname.split('/')[1], xsrf: ds.xsrf || '', user: ds.user || '', role: ds.role || '', screen: ds.screen || '' };
    /* Дата демо: данные собраны на четверг 03.12.2026, ноябрь - новый месяц; свод и сроки от неё не зависят от часов браузера. */
    P.DEMO_TODAY = '2026-12-03';
    P.NEW_PERIOD = '2026-11';
    var NAMES = { analyst: 'Орлова А.', head: 'Захарченко И.', dept: 'Мельников К.', dept2: 'Рогова Н.', it: 'Ткачёв Д.' };
    P.who = function () { return NAMES[P.ctx.user] || P.ctx.user; };

    P.dec = function (s) { return typeof s === 'string' ? s.replace(/&comma;/g, ',') : s; };
    P.esc = function (s) { return String(s === undefined || s === null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
    P.url = function (p) { return '/' + P.ctx.db + '/' + p; };
    P.get = function (p) {
        return fetch(P.url(p), { credentials: 'same-origin', cache: 'no-store' }).then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + p);
            return r.json();
        });
    };
    P.post = function (p, fields) {
        var fd = new FormData();
        fd.append('_xsrf', P.ctx.xsrf);
        Object.keys(fields || {}).forEach(function (k) { var v = fields[k]; fd.append(k, typeof v === 'object' ? JSON.stringify(v) : v); });
        return fetch(P.url(p), { method: 'POST', body: fd, credentials: 'same-origin' }).then(function (r) { return r.json().catch(function () { return { error: 'Нет прав на это действие' }; }); })
            .then(function (j) {
                var e = Array.isArray(j) ? j[0] : j; if (e && e.error) throw new Error(e.error);
                (j && j.results || []).forEach(function (x) {
                    if (x.ok === false || x.error) throw new Error(x.error || x.message || 'Операция не выполнена');
                    if (x.op === 'new' && /уже существует/.test(String(x.warnings || ''))) throw new Error('Запись уже существует - обновите страницу и повторите');
                });
                return j;
            });
    };
    var metaP = null;
    P.meta = function () { return metaP || (metaP = P.get('metadata?JSON=1').then(function (m) { var by = {}; m.forEach(function (t) { by[t.val] = t; }); P.metaBy = by; return by; })); };
    P.tid = function (name) { return P.metaBy[name] && P.metaBy[name].id; };
    P.canWrite = function (name) { return !!(P.metaBy[name] && P.metaBy[name].granted === 'WRITE'); };
    P.canRead = function (name) { var g = P.metaBy[name] && P.metaBy[name].granted; return g === 'READ' || g === 'WRITE'; };
    P.reqId = function (table, field) { var t = P.metaBy[table], r = ((t && t.reqs) || []).filter(function (x) { return x.val === field; })[0]; return r && r.id; };

    function norm(o) {
        var r = { _id: String(o.id), _ref: {} };
        Object.keys(o).forEach(function (k) {
            if (k === 'id' || k === 'up' || k === 'ord') return;
            var v = o[k];
            if (v && typeof v === 'object') { if (v.id !== undefined) { r[k] = P.dec(v.val); r._ref[k] = String(v.id); } return; }
            r[k] = v === null ? '' : P.dec(v);
        });
        return r;
    }
    /* Читаем страницами по 250 строк: так быстрее, чем одним большим запросом. filter - 'F_<id>=<значение>'. */
    P.rows = function (name, filter) {
        if (!P.canRead(name)) return Promise.resolve([]);
        var base = 'object/' + P.tid(name) + '/?JSON_OBJ&NAMED' + (filter ? '&' + filter : ''), out = [];
        function page(from) {
            return P.get(base + '&LIMIT=' + from + ',250').then(function (j) {
                var a = Array.isArray(j) ? j.map(norm) : [];
                out = out.concat(a);
                return a.length === 250 && from < 5000 ? page(from + 250) : out;
            });
        }
        return page(0);
    };
    P.dt = function (v) { if (!v) return ''; var n = Number(v); if (!isFinite(n) || n < 1e8) return String(v); var d = new Date((n + 3 * 3600) * 1000), p = function (x) { return (x < 10 ? '0' : '') + x; }; return p(d.getUTCDate()) + '.' + p(d.getUTCMonth() + 1) + '.' + d.getUTCFullYear() + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()); };
    P.dtSort = function (v) { return Number(v) || 0; };
    P.num = function (v) { var n = parseFloat(String(v).replace(',', '.')); return isNaN(n) ? 0 : n; };
    P.when = function () { var d = new Date(Date.now() + 3 * 3600000).toISOString(); return P.DEMO_TODAY + ' ' + d.slice(11, 19); };
    P.fmt = C.fmtNum;

    /* ---------- справочная модель (без строк выгрузок) ---------- */
    var modelP = null;
    var NAMES_LIST = ['Источник данных', 'Номенклатура', 'Контрагент', 'Рецепт', 'Шаг рецепта', 'Синоним колонки', 'Написание в файле', 'Период', 'Выгрузка', 'Параметр обработки'];
    P.model = function () {
        if (modelP) return modelP;
        modelP = P.meta().then(function () { return Promise.all(NAMES_LIST.map(function (n) { return P.rows(n); })); }).then(function (r) {
            var M = {};
            M.sources = r[0].map(function (x) { return { id: x._id, name: x['Источник данных'], system: x['Система источника'], kind: x['Тип файла'], delim: x['Разделитель'], required: (x['Обязательные колонки'] || '').split(/\s*,\s*/).filter(Boolean), footer: x['Контрольная строка'] || 'нет', descr: x['Описание источника'], channel: x['Канал продаж'] }; });
            M.sourceBy = P.mapBy(M.sources, 'name');
            M.items = r[1].map(function (x) { return { id: x._id, name: x['Номенклатура'], group: x['Группа номенклатуры'] }; }).filter(function (x) { return x.name.charAt(0) !== '('; });
            M.clients = r[2].map(function (x) { return { id: x._id, name: x['Контрагент'], region: x['Регион контрагента'] }; }).filter(function (x) { return x.name.charAt(0) !== '('; });
            M.recipes = r[3].map(function (x) { return { id: x._id, name: x['Рецепт'], descr: x['Описание рецепта'], version: P.num(x['Версия рецепта']), author: x['Автор рецепта'], changed: x['Дата правки рецепта'] }; });
            M.steps = r[4].map(function (x) { var p = {}; try { p = JSON.parse(x['Параметры шага'] || '{}'); } catch (e) { p = {}; } return { id: x._id, name: x['Шаг рецепта'], recipe: x['Рецепт'], order: P.num(x['Порядок шага']), type: x['Тип шага'], params: p, enabled: x['Шаг включён'] === '1' }; }).sort(function (a, b) { return a.order - b.order; });
            M.colSyn = {}; M.colSynRows = r[5].map(function (x) { var o = { id: x._id, name: x['Синоним колонки'], source: x['Источник данных'], canon: x['Колонка свода'] }; (M.colSyn[o.source] = M.colSyn[o.source] || {})[o.name.toLowerCase()] = o.canon; return o; });
            M.matches = r[6].map(function (x) { return { id: x._id, spelling: x['Написание в файле'], kind: x['Справочник соответствия'], target: x['Эталон'], status: x['Статус сопоставления'], score: P.num(x['Схожесть']), who: x['Кто подтвердил'], date: x['Дата подтверждения'] }; });
            M.periods = r[7].map(function (x) { return { id: x._id, code: x['Период'], name: x['Название периода'], status: x['Статус периода'] }; }).sort(function (a, b) { return a.code < b.code ? 1 : -1; });
            M.uploads = r[8].map(function (x) { return { id: x._id, file: x['Выгрузка'], source: x['Источник данных'], period: x['Период'], rows: P.num(x['Строк в файле']), header: x['Заголовок файла'], control: x['Контрольный итог'] === '' ? null : P.num(x['Контрольный итог']), status: x['Статус приёмки'], errors: x['Ошибки приёмки'], at: x['Загружено'], login: x['Логин загрузившего'], who: x['Загрузил'] }; });
            M.params = {}; M.paramRows = {}; r[9].forEach(function (x) { M.params[x['Параметр обработки']] = x['Значение параметра']; M.paramRows[x['Параметр обработки']] = x; });
            M.rules = { threshold: P.num(M.params['Порог автосопоставления, %'] || 85) / 100, suggestMin: 0.6, dupMode: M.params['Повторы строк'] || 'Удалять', unmatchedMode: M.params['Несопоставленные в своде'] || 'Включать', approver: M.params['Кто подтверждает сопоставления'] || 'Аналитик' };
            M.refs = { 'Номенклатура': C.indexRef(M.items.map(function (i) { return i.name; }), (function () { var g = {}; M.items.forEach(function (i) { g[i.name] = i.group; }); return g; })()), 'Контрагент': C.indexRef(M.clients.map(function (i) { return i.name; })) };
            M.syn = P.synMap(M.matches);
            P.cur = M;
            return M;
        });
        return modelP;
    };
    P.mapBy = function (rows, key) { var m = {}; (rows || []).forEach(function (r) { m[r[key]] = r; }); return m; };
    P.synMap = function (matches) { var s = { 'Номенклатура': {}, 'Контрагент': {} }; matches.forEach(function (m) { if (m.status === 'Подтверждено' && s[m.kind]) s[m.kind][C.key(m.spelling, m.kind)] = m.target; }); return s; };
    P.resetModel = function () { modelP = null; };
    P.reload = function (fn) { P.resetModel(); return P.model().then(fn); };

    /* Строки выгрузок периода -> источники для рецепта. */
    P.sourcesFor = function (M, period) {
        var ups = M.uploads.filter(function (u) { return u.period === period; });
        return Promise.all(M.sources.map(function (s) {
            var mine = ups.filter(function (x) { return x.source === s.name; }).sort(function (a, b) { return P.dtSort(b.at) - P.dtSort(a.at); });
            var u = mine.filter(function (x) { return x.status === 'Принято'; })[0] || mine[0];
            if (!u) return Promise.resolve({ name: s.name, upload: null, header: [], rows: [], control: null });
            return P.rows('Строка выгрузки', 'F_' + P.reqId('Строка выгрузки', 'Выгрузка') + '=' + encodeURIComponent(u.file)).then(function (rr) {
                var header = []; try { header = JSON.parse(u.header || '[]'); } catch (e) { header = []; }
                var objs = rr.map(function (x) { var o = {}; try { o = JSON.parse(x['Данные строки'] || '{}'); } catch (e) { o = {}; } var r = { _n: P.num(x['Номер строки']) }; Object.keys(o).forEach(function (k) { r[k] = C.clean(o[k]); }); return r; }).sort(function (a, b) { return a._n - b._n; });
                return { name: s.name, upload: u, header: header, rows: objs, control: u.control };
            });
        }));
    };
    /* Конфиг прогона: рецепт, словари и параметры из модели. */
    P.cfg = function (M, period, sources, over) {
        over = over || {};
        var steps = M.steps.filter(function (s) { return !M.recipes[0] || s.recipe === M.recipes[0].name; }).map(function (s) { return { type: s.type, name: s.name, params: s.params, enabled: s.enabled }; });
        var colSyn = over.colSyn || M.colSyn;
        return { steps: over.steps || steps, period: period, colSyn: colSyn, refs: M.refs, syn: over.syn || M.syn, params: { threshold: M.rules.threshold, suggestMin: M.rules.suggestMin, dupMode: M.rules.dupMode, unmatchedMode: M.rules.unmatchedMode },
            sources: sources.filter(function (s) { return s.upload; }).map(function (s) { return { name: s.name, header: s.header, rows: s.rows, control: s.control }; }) };
    };

    /* ---------- запись ---------- */
    P.batch = function (ops) { return P.post('_m_batch?JSON', { ops: ops }); };
    P.batchAll = function (ops) {
        var chunks = [], i; for (i = 0; i < ops.length; i += 80) chunks.push(ops.slice(i, i + 80));
        return chunks.reduce(function (p, ch) { return p.then(function () { return P.batch(ch); }); }, Promise.resolve());
    };
    P.actionOp = function (text, kind, period) { return { op: 'new', id: 'Действие', up: 1, fields: { 'Действие': text.slice(0, 120), 'Когда': P.when(), 'Автор действия': P.who(), 'Логин автора': P.ctx.user, 'Вид действия': kind, 'Период действия': period || '' } }; };
    P.confirmMatch = function (m) {
        return P.batch([{ op: 'new', id: 'Написание в файле', up: 1, fields: { 'Написание в файле': m.spelling, 'Справочник соответствия': m.kind, 'Эталон': m.target, 'Статус сопоставления': 'Подтверждено', 'Схожесть': Math.round((m.score || 0) * 100), 'Кто подтвердил': P.who(), 'Дата подтверждения': P.DEMO_TODAY } }, P.actionOp('Сопоставлено: ' + m.spelling + ' → ' + m.target, 'Подтверждение', m.period)]);
    };
    P.addColumnSynonym = function (source, header, canon, period) {
        return P.batch([{ op: 'new', id: 'Синоним колонки', up: 1, fields: { 'Синоним колонки': header.toLowerCase(), 'Источник данных': source, 'Колонка свода': canon } }, P.actionOp('Колонка «' + header + '» → «' + canon + '» (' + source + ')', 'Правка рецепта', period)]);
    };
    P.ctlText = function (q) { return !q.control.length ? 'Нет контрольной строки' : q.control.every(function (c) { return c.rawOk; }) ? 'Сходится' : q.control.every(function (c) { return c.ok; }) ? 'Сходится после удаления повторов' : 'Расхождение'; };
    /* Сохранить прогон: шапка, шаги журнала, строки свода, действие. */
    P.saveRun = function (M, period, res, recipeName, n) {
        var name = recipeName + ' / ' + period + ' / №' + n, q = res.quality, ops = [];
        ops.push({ op: 'new', id: 'Прогон', up: 1, fields: { 'Прогон': name, 'Рецепт': recipeName, 'Период': period, 'Версия в прогоне': M.recipes[0] ? M.recipes[0].version : 1, 'Запущен': P.when(), 'Запустил': P.who(), 'Строк на входе': res.rowsIn, 'Строк на выходе': res.rowsOut, 'Пустых значений': q.empty, 'Дублей убрано': q.dups, 'Не сопоставлено': q.unmatchedSpellings, 'Контроль итога': P.ctlText(q), 'Результат прогона': q.status } });
        res.log.forEach(function (l) { ops.push({ op: 'new', id: 'Шаг прогона', up: 1, fields: { 'Шаг прогона': l.name, 'Прогон': name, 'Порядок в прогоне': l.idx, 'Тип шага': l.type, 'Строк до': l.before, 'Строк после': l.after, 'Изменено строк': l.changed, 'Что сделано': l.note } }); });
        res.final.rows.forEach(function (g) { ops.push({ op: 'new', id: 'Строка свода', up: 1, fields: { 'Строка свода': g['Группа номенклатуры'] + ' | ' + g['Контрагент'], 'Прогон': name, 'Группа номенклатуры': g['Группа номенклатуры'], 'Контрагент': g['Контрагент'], 'Количество свода': g['Количество'], 'Сумма свода': g['Сумма'], 'Строк в группе': g['Строк'], 'Источники свода': g['Источники'] } }); });
        ops.push(P.actionOp('Прогон рецепта за ' + period + ' (' + res.rowsIn + ' → ' + res.rowsOut + ')', 'Прогон', period));
        return P.batchAll(ops).then(function () { return name; });
    };
    P.runsOf = function () {
        return P.rows('Прогон').then(function (r) { return r.map(function (x) { return { id: x._id, name: x['Прогон'], recipe: x['Рецепт'], period: x['Период'], version: P.num(x['Версия в прогоне']), at: x['Запущен'], who: x['Запустил'], rin: P.num(x['Строк на входе']), rout: P.num(x['Строк на выходе']), empty: P.num(x['Пустых значений']), dups: P.num(x['Дублей убрано']), unm: P.num(x['Не сопоставлено']), ctl: x['Контроль итога'], status: x['Результат прогона'] }; }).sort(function (a, b) { return P.dtSort(b.at) - P.dtSort(a.at); }); });
    };
    /* Приём файла: Выгрузка + её строки. rowsRaw - массив массивов, header - заголовки файла. */
    P.saveUpload = function (src, period, fname, header, rowsRaw, control, intake) {
        var ops = [], fn = fname;
        ops.push({ op: 'new', id: 'Выгрузка', up: 1, fields: { 'Выгрузка': fn, 'Источник данных': src.name, 'Период': period, 'Строк в файле': rowsRaw.length, 'Заголовок файла': JSON.stringify(header), 'Контрольный итог': control === null ? '' : control, 'Статус приёмки': intake.ok ? 'Принято' : 'Есть ошибки', 'Ошибки приёмки': intake.ok ? '' : intake.text, 'Загружено': P.when(), 'Логин загрузившего': P.ctx.user, 'Загрузил': P.who() } });
        rowsRaw.forEach(function (r, i) { var o = {}; header.forEach(function (h, j) { o[h] = r[j] === undefined ? '' : r[j]; }); ops.push({ op: 'new', id: 'Строка выгрузки', up: 1, fields: { 'Строка выгрузки': src.channel + ' ' + period + ' #' + (i + 1), 'Выгрузка': fn, 'Номер строки': i + 1, 'Данные строки': JSON.stringify(o), 'Логин загрузившего': P.ctx.user } }); });
        ops.push(P.actionOp('Загрузка ' + src.name + ': ' + fn + ' (' + rowsRaw.length + ' строк)', 'Загрузка', period));
        return P.batchAll(ops);
    };
    P.delUpload = function (u) {
        return P.rows('Строка выгрузки', 'F_' + P.reqId('Строка выгрузки', 'Выгрузка') + '=' + encodeURIComponent(u.file)).then(function (rr) {
            var ops = rr.map(function (x) { return { op: 'del', id: x._id }; }); ops.push({ op: 'del', id: u.id });
            return P.batchAll(ops);
        });
    };
    /* Новый эталон справочника: название берётся из написания в файле. */
    P.newReference = function (kind, name, extra, period) {
        var f = {}; f[kind] = name; f[kind === 'Номенклатура' ? 'Группа номенклатуры' : 'Регион контрагента'] = extra || '-';
        return P.batch([{ op: 'new', id: kind, up: 1, fields: f }, P.actionOp('Новый эталон (' + kind + '): ' + name, 'Подтверждение', period)]);
    };
    P.setParam = function (name, value) { var row = P.cur.paramRows[name]; return P.post('_m_set/' + row._id + '?JSON', { fields: { 'Значение параметра': value } }); };
})();
