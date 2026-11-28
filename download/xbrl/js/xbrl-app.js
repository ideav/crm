/* Проверки форм отчётности (демо): общий слой рабочих мест - чтение таблиц, модель, запись, прогон проверок, журнал. Расчёты - в xbrl-core.js. */
(function () {
    'use strict';
    var C = window.XbrlCore;
    var P = window.Xb = { core: C };
    var host = document.getElementById('xbrl-app');
    var ds = host ? host.dataset : {};
    P.ctx = { db: ds.db || location.pathname.split('/')[1], xsrf: ds.xsrf || '', user: ds.user || '', role: ds.role || '', screen: ds.screen || '' };
    /* Дата демо: данные собраны на четверг 03.12.2026, сроки и дни до отправки считаются от неё. */
    P.DEMO_TODAY = '2026-12-03';
    P.today = function () { return C.fromIso(P.DEMO_TODAY); };
    P.STATES = ['Черновик', 'На согласовании', 'Согласован', 'Подписан', 'Отправлен', 'Принят', 'Возвращён'];

    P.dec = function (s) { return typeof s === 'string' ? s.replace(/&comma;/g, ',') : s; };
    P.esc = function (s) { return String(s === undefined || s === null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
    P.url = function (p) { return '/' + P.ctx.db + '/' + p; };
    P.get = function (p) {
        return fetch(P.url(p), { credentials: 'same-origin', cache: 'no-store' }).then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + p);
            return r.json();
        });
    };
    /* POST с XSRF; вложенные объекты уходят JSON-строкой. */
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
    P.canRead = function (name) { return !!P.metaBy[name]; };
    var ROLE = function () { return String(P.ctx.role || ''); };
    P.isAdmin = function () { return ROLE() === 'admin' || P.ctx.user === P.ctx.db; };
    P.is = function (re) { return P.isAdmin() || re.test(ROLE()); };
    P.isChief = function () { return P.is(/главный бухгалтер/i); };
    P.isSpec = function () { return P.is(/специалист/i); };
    P.isDir = function () { return P.is(/финансовый директор/i); };
    P.isBook = function () { return /^бухгалтер$/i.test(ROLE()); };
    P.isManager = function () { return P.isChief() || P.isSpec(); };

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
    /* Таблицы по 250 строк, до 6 запросов параллельно: NAMED на больших таблицах медленный. */
    P.rows = function (name) {
        if (!P.canRead(name)) return Promise.resolve([]);
        var id = P.tid(name), out = [], page = 250;
        function chunk(from) { return P.get('object/' + id + '/?JSON_OBJ&NAMED&LIMIT=' + from + ',' + page).then(function (j) { return Array.isArray(j) ? j.map(norm) : []; }); }
        return chunk(0).then(function (first) {
            out = first; if (first.length < page) return out;
            var starts = [], n; for (n = page; n < 2000; n += page) starts.push(n);
            return Promise.all(starts.map(chunk)).then(function (parts) { parts.forEach(function (p) { out = out.concat(p); }); return out; });
        });
    };
    P.mapBy = function (rows, key) { var m = {}; (rows || []).forEach(function (r) { m[r[key]] = r; }); return m; };
    P.code = function (key) { return String(key || '').split(' ')[0]; };

    /* ---------- модель ---------- */
    var modelP = null, num = C.num;
    var NAMES = ['Отчётный период', 'Форма отчётности', 'Показатель формы', 'Привязка счёта', 'Строка ОСВ', 'Ручная корректировка', 'Значение показателя', 'Правило контроля', 'Параметр проверки', 'Прогон проверки', 'Нарушение контроля', 'Версия пакета', 'Запись журнала'];
    P.model = function () {
        if (modelP) return modelP;
        modelP = Promise.all(NAMES.map(function (n) { return P.rows(n); })).then(function (r) {
            var M = { today: P.today() };
            M.periods = r[0].map(function (x) { return { id: x._id, name: x['Отчётный период'], date: C.parseD(x['Отчётная дата']), due: C.parseD(x['Срок отправки']), state: x['Состояние периода'] }; }).sort(function (a, b) { return a.date - b.date; });
            M.periodBy = P.mapBy(M.periods, 'name');
            M.periods.forEach(function (p, i) { p.prev = i ? M.periods[i - 1] : null; });
            M.forms = r[1].map(function (x) { return { id: x._id, name: x['Форма отчётности'], code: x['Код формы'], purpose: x['Назначение формы'], tax: x['Версия таксономии'], resp: x['Ответственный за форму'], ord: num(x['Порядок формы']) }; }).sort(function (a, b) { return a.ord - b.ord; });
            M.formBy = P.mapBy(M.forms, 'name');
            M.inds = r[2].map(function (x) { return { id: x._id, key: x['Показатель формы'], code: x['Код показателя'], name: String(x['Показатель формы']).replace(/^\S+\s/, ''), form: x['Форма отчётности'], section: x['Раздел формы'], ord: num(x['Порядок показателя']), formula: x['Формула итога'], login: x['Логин ответственного за показатель'], resp: x['Ответственный за показатель'], unit: x['Единица показателя'] }; }).sort(function (a, b) { return a.ord - b.ord; });
            M.indBy = P.mapBy(M.inds, 'code'); M.indByKey = P.mapBy(M.inds, 'key');
            M.maps = r[3].map(function (x) { return { id: x._id, code: P.code(x['Показатель формы']), acc: x['Номер счёта'], sign: num(x['Знак привязки']) || 1 }; });
            M.osv = r[4].map(function (x) { return { id: x._id, period: x['Отчётный период'], acc: x['Номер счёта'], name: x['Название счёта'], saldo: num(x['Сальдо или оборот, руб']), login: x['Логин бухгалтера счёта'] }; });
            M.corrs = r[5].map(function (x) { return { id: x._id, label: x['Ручная корректировка'], period: x['Отчётный период'], code: P.code(x['Показатель формы']), amount: num(x['Сумма корректировки, тыс. руб']), why: x['Обоснование корректировки'], author: x['Автор корректировки'], login: x['Логин автора корректировки'], state: x['Состояние корректировки'] }; });
            M.vals = r[6].map(function (x) { return { id: x._id, period: x['Отчётный период'], code: P.code(x['Показатель формы']), v: num(x['Значение в форме, тыс. руб']), src: x['Источник значения'], dated: C.parseD(x['Дата загрузки значения']) }; });
            M.valRow = {}; M.vals.forEach(function (v) { (M.valRow[v.period] = M.valRow[v.period] || {})[v.code] = v; });
            M.rules = r[7].map(function (x) { return { id: x._id, code: x['Правило контроля'], name: x['Название правила'], kind: x['Вид контроля'], left: x['Левая часть формулы'], op: x['Сравнение'], right: x['Правая часть формулы'], tol: x['Допуск, тыс. руб'], tolPct: x['Допуск динамики, %'], severity: x['Серьёзность'] || 'Ошибка', origin: x['Происхождение правила'], expl: x['Пояснение для бухгалтера'], active: x['Правило включено'] !== 'нет', resp: x['Ответственный по правилу'], login: x['Логин ответственного по правилу'], ord: num(x['Порядок правила']) }; }).sort(function (a, b) { return a.ord - b.ord; });
            M.ruleBy = P.mapBy(M.rules, 'code');
            M.parRow = P.mapBy(r[8].map(function (x) { return { id: x._id, name: x['Параметр проверки'], v: num(x['Величина параметра']), note: x['Пояснение параметра'] }; }), 'name');
            var pv = function (n, d) { return M.parRow[n] ? M.parRow[n].v : d; };
            M.par = { tol: pv('Допуск округления, тыс. руб.', 1), pct: pv('Порог динамики по умолчанию, %', 30), reconTol: pv('Допуск сверки с учётом, тыс. руб.', 1), blockGaps: pv('Блокировать подпись при расхождениях с учётом', 1) === 1, blockWarns: pv('Блокировать подпись при предупреждениях без обоснования', 0) === 1 };
            M.runs = r[9].map(function (x) { return { id: x._id, label: x['Прогон проверки'], period: x['Отчётный период'], when: x['Когда проверено'], who: x['Запустил прогон'], errors: num(x['Ошибок в прогоне']), warns: num(x['Предупреждений в прогоне']), gaps: num(x['Расхождений с учётом в прогоне']) }; }).sort(function (a, b) { return String(b.when).localeCompare(String(a.when)); });
            M.runBy = P.mapBy(M.runs, 'label');
            M.viol = r[10].map(function (x) {
                return { id: x._id, run: x['Прогон проверки'], ruleCode: x['Правило контроля'], left: num(x['Левое значение']), right: num(x['Правое значение']), diff: num(x['Расхождение']), text: x['Текст нарушения'], sev: x['Серьёзность'], who: x['Исполнитель нарушения'], login: x['Логин исполнителя нарушения'], state: x['Состояние нарушения'] || 'Новое', comment: x['Комментарий исполнителя'], why: x['Причина по учёту'] };
            });
            M.vers = r[11].map(function (x) { return { id: x._id, label: x['Версия пакета'], period: x['Отчётный период'], n: num(x['Номер версии']), state: x['Состояние пакета'], date: C.parseD(x['Дата версии']), by: x['Подготовил пакет'], signed: x['Подписал пакет'], reason: x['Причина возврата'], caught: x['Какое правило поймало бы'], note: x['Примечание к версии'], errs: num(x['Ошибок на момент версии']) }; })
                .sort(function (a, b) { return a.n - b.n; });
            M.log = r[12].map(function (x) { return { id: x._id, period: x['Отчётный период'], when: x['Когда записано'], who: x['Автор записи'], text: x['Текст записи'] }; }).sort(function (a, b) { return String(b.when).localeCompare(String(a.when)); });
            M.me = P.ctx.user;
            P.cur = M;
            return M;
        });
        return modelP;
    };
    P.resetModel = function () { modelP = null; };
    P.reload = function (fn) { P.resetModel(); return P.model().then(fn); };
    P.hash = function () { var o = {}; location.hash.replace(/^#/, '').split('&').forEach(function (p) { var a = p.split('='); if (a[0]) o[a[0]] = decodeURIComponent(a[1] || ''); }); return o; };
    /* Текущий период: из адреса, иначе последний не сданный, иначе последний. */
    P.period = function (M) {
        var h = P.hash().p; if (h && M.periodBy[h]) return M.periodBy[h];
        var open = M.periods.filter(function (p) { return p.state !== 'Сдан'; });
        return open.length ? open[open.length - 1] : M.periods[M.periods.length - 1];
    };
    P.vmap = function (M, period) { var m = {}, rows = M.valRow[period.name] || {}; Object.keys(rows).forEach(function (c) { m[c] = rows[c].v; }); return m; };
    P.ruleObjs = function (M) { return M.rules.map(function (r) { return { id: r.id, code: r.code, name: r.name, left: r.left, op: r.op, right: r.right, tol: r.tol, tolPct: r.tolPct, severity: r.severity, active: r.active, resp: r.resp, login: r.login, kind: r.kind }; }); };
    /* Полный разбор периода: проверки по значениям формы, учёт, сверка. */
    P.analyze = function (M, period) {
        var cur = P.vmap(M, period), prev = period.prev ? P.vmap(M, period.prev) : null;
        var run = C.runChecks(P.ruleObjs(M), cur, prev, M.par);
        var corrs = M.corrs.filter(function (c) { return c.period === period.name; }), osv = M.osv.filter(function (o) { return o.period === period.name; });
        var acct = C.accounting(M.maps, osv, corrs);
        var recon = C.reconcile(M.inds.map(function (i) { return { code: i.code, formula: i.formula }; }), cur, acct, M.par.reconTol);
        recon.forEach(function (x) { x.ind = M.indBy[x.code]; });
        var indBy = {}; M.inds.forEach(function (i) { indBy[i.code] = { code: i.code, formula: i.formula }; });
        run.fails.forEach(function (f) { f.why = C.explain(f, indBy, recon); });
        return { cur: cur, prev: prev, run: run, acct: acct, recon: recon, osv: osv, corrs: corrs, unmapped: C.unmapped(osv, M.maps) };
    };
    P.latestRun = function (M, period) { return M.runs.filter(function (r) { return r.period === period.name; })[0] || null; };
    P.violOf = function (M, run) { return run ? M.viol.filter(function (v) { return v.run === run.label; }) : []; };
    /* Прогон устарел, если живые нарушения не совпадают с сохранёнными (правило и числа). */
    P.stale = function (M, period, A) {
        var run = P.latestRun(M, period); if (!run) return true;
        var key = function (c, l, r) { return c + ':' + l + ':' + r; };
        var a = A.run.fails.map(function (f) { return key(f.rule.code, f.left, f.right); }).sort().join('|');
        var b = P.violOf(M, run).map(function (v) { return key(v.ruleCode, v.left, v.right); }).sort().join('|');
        return a !== b;
    };
    P.myName = function (M) { var u = M.me; return { tikhonova: 'Тихонова Е.Н.', belov: 'Белов К.П.', orlova: 'Орлова А.С.', kuznetsov: 'Кузнецов Д.В.', gromov: 'Громов С.В.', melnik: 'Мельник Р.А.' }[u] || u; };
    P.when = function () { var d = new Date(Date.now() + 3 * 3600000).toISOString(); return P.DEMO_TODAY + ' ' + d.slice(11, 19); };
    P.whenText = function (w) { var m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}:\d{2})/.exec(String(w)); return m ? m[3] + '.' + m[2] + '.' + m[1] + ' ' + m[4] : String(w || ''); };
    P.update = function (id, fields) { return P.post('_m_set/' + id + '?JSON', { fields: fields }); };
    P.batch = function (ops) { return P.post('_m_batch?JSON', { ops: ops }); };
    P.logOp = function (period, text) { return { op: 'new', id: 'Запись журнала', up: 1, fields: { 'Запись журнала': (period.name + ' ' + P.when()).slice(0, 60), 'Отчётный период': period.name, 'Когда записано': P.when(), 'Автор записи': P.myName(P.cur), 'Текст записи': text } }; };
    P.canLog = function () { return P.canWrite('Запись журнала'); };
    P.withLog = function (ops, period, text) { if (P.canLog()) ops.push(P.logOp(period, text)); return ops; };

    /* Прогон проверки: пишет прогон и его нарушения; статусы и обоснования разобранных нарушений переносятся. */
    P.saveRun = function (M, period, A) {
        var prevRun = P.latestRun(M, period), prevV = P.violOf(M, prevRun).map(function (v) { return { ruleCode: v.ruleCode, left: v.left, right: v.right, state: v.state, comment: v.comment }; });
        var carried = C.carryStatus(prevV, A.run.fails), label = 'Прогон ' + C.fmtD(M.today) + ' ' + P.when().slice(11, 19);
        var gaps = A.recon.filter(function (r) { return r.status === 'gap'; }).length;
        var ops = [{ op: 'new', id: 'Прогон проверки', up: 1, fields: { 'Прогон проверки': label, 'Отчётный период': period.name, 'Когда проверено': P.when(), 'Запустил прогон': P.myName(M), 'Ошибок в прогоне': A.run.summary.errors, 'Предупреждений в прогоне': A.run.summary.warnings, 'Расхождений с учётом в прогоне': gaps } }];
        carried.forEach(function (c) {
            var f = c.res, r = f.rule, f2 = { 'Нарушение контроля': (r.code + ' ' + period.name).slice(0, 60), 'Прогон проверки': label, 'Правило контроля': r.code, 'Левое значение': f.left, 'Правое значение': f.right, 'Расхождение': r.op === 'динамика' ? f.pct : f.diff, 'Текст нарушения': f.text, 'Серьёзность': r.severity, 'Состояние нарушения': c.state, 'Причина по учёту': C.explainText(f.why || []) };
            if (r.resp) f2['Исполнитель нарушения'] = r.resp; f2['Логин исполнителя нарушения'] = r.login || 'нет'; if (c.comment) f2['Комментарий исполнителя'] = c.comment;
            ops.push({ op: 'new', id: 'Нарушение контроля', up: 1, fields: f2 });
        });
        P.withLog(ops, period, 'Прогон проверки: ' + C.plural(A.run.summary.errors, 'ошибка', 'ошибки', 'ошибок') + ', ' + C.plural(A.run.summary.warnings, 'предупреждение', 'предупреждения', 'предупреждений') + ', расхождений с учётом ' + gaps);
        return P.batch(ops);
    };
    /* Принять значения из учёта и пересчитать итоги формы. rows - строки сверки с разрывом. */
    P.acceptFromBook = function (M, period, A, rows) {
        var vals = Object.assign({}, A.cur), ops = [], changed = [];
        rows.forEach(function (r) { vals[r.code] = r.book; });
        var after = C.derive(M.inds.map(function (i) { return { code: i.code, formula: i.formula }; }), vals), row = M.valRow[period.name] || {};
        Object.keys(after).forEach(function (code) {
            var old = A.cur[code], vr = row[code]; if (!vr || old === after[code]) return;
            var f = { 'Значение в форме, тыс. руб': after[code] }; if (!M.indBy[code].formula) { f['Источник значения'] = 'из учёта'; f['Дата загрузки значения'] = C.fmtD(M.today); }
            ops.push({ op: 'set', id: vr.id, fields: f }); changed.push(code + ' ' + C.fmtN(old) + ' > ' + C.fmtN(after[code]));
        });
        if (!ops.length) return Promise.resolve(null);
        P.withLog(ops, period, 'Значения приняты из учёта: ' + changed.join('; '));
        return P.batch(ops).then(function () { return changed; });
    };
    /* Пересчитать итоги формы по формулам, не трогая исходные показатели. */
    P.recalcTotals = function (M, period, A) { return P.acceptFromBook(M, period, A, []); };
})();
