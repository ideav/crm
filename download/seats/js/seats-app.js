/* Бронирование мест: общий слой рабочих мест (данные, запись, модель, дата и время демо). Расчёты - в seats-core.js и seats-stats.js. */
(function () {
    'use strict';
    var C = window.SeatsCore;
    var P = window.Seats = { core: C };
    var host = document.getElementById('seats-app');
    var ds = host ? host.dataset : {};
    P.ctx = { db: ds.db || location.pathname.split('/')[1], xsrf: ds.xsrf || '', user: ds.user || '', role: ds.role || '', screen: ds.screen || '' };
    /* Дата демо: данные собраны на четверг 03.12.2026, правила и отчёты считаются от неё. */
    P.DEMO_TODAY = '2026-12-03';
    P.today = function () { return P.DEMO_TODAY; };
    /* Время демо (минуты от полуночи): по умолчанию 09:50, меняется на экране «Сегодня». */
    P.nowMin = function () { var v = null; try { v = window.sessionStorage.getItem('seats_clock'); } catch (e) { v = null; } return v ? +v : 590; };
    P.setNowMin = function (m) { try { window.sessionStorage.setItem('seats_clock', String(m)); } catch (e) { /* без хранилища время остаётся 09:50 */ } };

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
    /* Чтение таблицы страницами по 250 строк: первая страница одна, дальше до 6 страниц параллельно, пока страницы полные. */
    P.rows = function (name, filter) {
        if (!P.canRead(name)) return Promise.resolve([]);
        var base = 'object/' + P.tid(name) + '/?JSON_OBJ&NAMED' + (filter || ''), out = [];
        function page(from) { return P.get(base + '&LIMIT=' + from + ',250').then(function (j) { if (!Array.isArray(j)) throw new Error('Ошибка чтения таблицы ' + name); return j; }); }
        function next(from, width) {
            var starts = []; for (var i = 0; i < width; i++) starts.push(from + i * 250);
            return Promise.all(starts.map(page)).then(function (pages) {
                var done = false;
                pages.forEach(function (pg) { if (pg.length < 250) done = true; out = out.concat(pg); });
                return done ? out.map(norm) : next(from + width * 250, 6);
            });
        }
        return next(0, 1);
    };
    P.dayRows = function (day) {
        if (!P.canRead('Бронь')) return Promise.resolve([]);
        var fid = P.fieldId('Бронь', 'День брони');
        return P.rows('Бронь', '&F_' + fid + '=' + day);
    };
    var reqIds = {};
    P.fieldId = function (table, field) {
        var t = P.metaBy[table]; if (!t) return '';
        var k = table + '|' + field; if (reqIds[k]) return reqIds[k];
        (t.reqs || []).forEach(function (r) { reqIds[table + '|' + r.val] = r.id; });
        return reqIds[k] || '';
    };
    P.mapBy = function (rows, key) { var m = {}; (rows || []).forEach(function (r) { m[r[key]] = r; }); return m; };
    P.report = function (names) {
        var i = 0;
        function go() {
            if (i >= names.length) return Promise.resolve(null);
            var n = names[i++];
            return P.get('report/' + encodeURIComponent(n) + '?JSON_KV&LIMIT=0,5000').then(function (j) { return Array.isArray(j) && !(j[0] && j[0].error) ? { name: n, rows: j } : go(); }, go);
        }
        return go();
    };

    /* ---------- модель ---------- */
    var modelP = null;
    P.model = function () {
        if (modelP) return modelP;
        modelP = P.meta().then(function () {
            var NAMES = ['Отдел', 'Этаж', 'Зона', 'Тип ресурса', 'Ресурс', 'Сотрудник', 'Параметр офиса'];
            return Promise.all(NAMES.map(function (n) { return P.rows(n); }).concat([P.report(['Занятость с именами', 'Занятость мест'])]));
        }).then(function (r) {
            var M = { today: P.today() }, num = C.num;
            M.depts = r[0].map(function (x) { return { id: x._id, name: x['Отдел'], head: x['Руководитель отдела'], headLogin: x['Логин руководителя'], limit: num(x['Лимит дней отдела']), ord: num(x['Порядок отдела']), color: x['Цвет отдела'] || '#64748b', staff: num(x['Штат отдела']) }; }).sort(function (a, b) { return a.ord - b.ord; });
            M.deptBy = P.mapBy(M.depts, 'name');
            M.floors = r[1].map(function (x) { return { id: x._id, name: x['Этаж'], office: x['Офис этажа'], ord: num(x['Порядок этажа']), cols: num(x['Колонок сетки']), rows: num(x['Рядов сетки']) }; }).sort(function (a, b) { return a.ord - b.ord; });
            M.zones = r[2].map(function (x) { return { id: x._id, name: x['Зона'], floor: x['Этаж'], kind: x['Характер зоны'] }; });
            M.res = r[4].map(function (x) {
                return { id: x._id, name: x['Ресурс'], floor: x['Этаж'], zone: x['Зона'], type: x['Тип ресурса'], x: num(x['Колонка сетки']), y: num(x['Ряд сетки']), eq: x['Оснащение'] || '', cap: num(x['Вместимость']),
                    pinName: x['Закреплён за'] || '', pinDept: x['Закреплён за отделом'] || '', closed: x['Состояние места'] === 'Закрыто', closeReason: x['Причина закрытия'] || '', closedUntil: x['Закрыто до'] ? C.normDay(x['Закрыто до']) : '' };
            });
            M.resBy = P.mapBy(M.res, 'name');
            M.staff = r[5].map(function (x) { return { id: x._id, name: x['Сотрудник'], login: x['Логин сотрудника'], dept: x['Отдел'] || '', deptId: x._ref['Отдел'] || '', pos: x['Должность сотрудника'], car: x['Номер авто'] || '', hl: x['Логин руководителя'] || '' }; });
            M.staffByLogin = P.mapBy(M.staff, 'login');
            M.paramRows = r[6].map(function (x) { return { id: x._id, name: x['Параметр офиса'], value: x['Значение параметра'], unit: x['Единица параметра'], note: x['Пояснение параметра'] }; });
            M.p = C.params(M.paramRows);
            M.me = M.staffByLogin[P.ctx.user] || null;
            if (M.me) M.me.deptRow = M.deptBy[M.me.dept] || null;
            var rep = r[7]; M.names = !!(rep && rep.name === 'Занятость с именами');
            M.bookings = (rep ? rep.rows : []).map(function (x) {
                var rs = M.resBy[x['Ресурс']];
                return { id: '', code: x['Бронь'], res: x['Ресурс'], type: rs ? rs.type : '', day: C.normDay(x['День брони']), part: x['Часть дня'], status: x['Статус брони'], dept: P.dec(x['Отдел брони'] || ''), check: x['Отметка прихода'] || '', who: P.dec(x['Сотрудник'] || ''), guest: x['Гость'] || '' };
            });
            var byCode = P.mapBy(M.bookings, 'code');
            /* Руководитель и сотрудник читают таблицу «Бронь» по маске: свои брони с id и именем поверх обезличенного отчёта. */
            var own = M.names ? Promise.resolve([]) : P.rows('Бронь');
            return own.then(function (rows) {
                rows.forEach(function (x) {
                    var b = byCode[x['Бронь']]; if (!b) return;
                    b.id = x._id; b.who = x['Сотрудник'] || ''; b.mask = true;
                });
                M.maxCode = M.bookings.reduce(function (m, b) { var n = parseInt(String(b.code).replace(/\D/g, ''), 10); return n > m ? n : m; }, 0);
                M.ix = C.index(M.bookings);
                M.deskCount = M.res.filter(function (x) { return x.type === 'Рабочее место'; }).length;
                M.can = { book: !!M.me && P.canWrite('Бронь'), manage: P.canWrite('Ресурс'), rules: P.canWrite('Параметр офиса'), journal: P.canWrite('Журнал брони'), names: M.names };
                P.cur = M;
                return M;
            });
        });
        return modelP;
    };
    P.reindex = function (M) { M.ix = C.index(M.bookings); M._an = null; };
    P.resetModel = function () { modelP = null; };
    P.reload = function (fn) { P.resetModel(); return P.model().then(fn); };
    P.when = function () { return P.DEMO_TODAY + ' ' + C.fmtMin(P.nowMin()); };

    /* ---------- действия ---------- */
    /* Новая бронь: проверка по правилам, запись, обновление модели без перезагрузки. Возвращает {ok, text, booking}. */
    P.book = function (M, res, day, part, guest) {
        var chk = C.check({ me: M.me, res: res, day: day, part: part, today: M.today, p: M.p, ix: M.ix, bookings: M.bookings });
        if (!chk.ok) return Promise.resolve(chk);
        var code = 'Б-' + String(M.maxCode + 1).padStart(4, '0');
        var f = { 'Бронь': code, 'Ресурс': res.id, 'Сотрудник': M.me.id, 'День брони': day, 'Часть дня': part, 'Статус брони': 'Забронировано', 'Отдел брони': M.me.deptId, 'Логин сотрудника': M.me.login, 'Логин руководителя': M.me.hl || 'нет' };
        if (guest) f['Гость'] = guest;
        return P.post('_m_new/' + P.tid('Бронь') + '?JSON', { up: 1, fields: f }).then(function (j) {
            M.maxCode++;
            var b = { id: String(j.id || j.obj || ''), code: code, res: res.name, type: res.type, day: day, part: part, status: 'Забронировано', dept: M.me.dept, check: '', who: M.me.name, guest: guest || '' };
            M.bookings.push(b); P.reindex(M);
            return { ok: true, code: 'ok', text: 'Забронировано: ' + res.name + ', ' + C.fmtLong(day) + ', ' + C.partLabel(part), booking: b };
        });
    };
    P.setStatus = function (M, b, status, extra) {
        var f = { 'Статус брони': status }; Object.keys(extra || {}).forEach(function (k) { f[k] = extra[k]; });
        return P.post('_m_set/' + b.id + '?JSON', { fields: f }).then(function () {
            b.status = status; if (f['Отметка прихода'] !== undefined) b.check = f['Отметка прихода']; P.reindex(M); return b;
        });
    };
    P.journalOp = function (M, who, text) {
        return { op: 'new', id: 'Журнал брони', up: 1, fields: { 'Журнал брони': 'Ж-' + Date.now().toString(36), 'Время события': P.when(), 'Автор события': who, 'Событие брони': text } };
    };
    P.who = function (M) { return M.me ? M.me.name : (P.ctx.role || P.ctx.user); };
    /* Анализ загрузки по прошедшим дням (до даты демо): дни, статистика, пик явки, дни в офисе на человека по полным неделям. */
    P.analysis = function (M) {
        if (M._an) return M._an;
        var first = M.bookings.reduce(function (m, b) { return !m || b.day < m ? b.day : m; }, ''), yest = C.nextWorkday(M.today, -1);
        var days = C.workdays(first, yest), stats = C.dayStats(M.bookings, days, M.deskCount);
        var full = C.workdays(first, C.addDays(C.weekStart(M.today), -1));
        var peak = stats.reduce(function (m, s) { return s.peopleN > m ? s.peopleN : m; }, 0);
        var staff = M.depts.reduce(function (n, d) { return n + d.staff; }, 0) || M.staff.length;
        return (M._an = { days: days, stats: stats, peak: peak, staff: staff, personDays: C.personDays(M.bookings, full), avg: C.weekdayAvg(stats), noShow: C.noShowShare(stats) });
    };
    P.batch = function (ops) { return P.post('_m_batch?JSON', { ops: ops }); };
})();
