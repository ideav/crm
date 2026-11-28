/* Личный кабинет сотрудника: общий слой рабочих мест (данные, запись, модель, дата демо). Расчёты - в staffcab-core.js. */
(function () {
    'use strict';
    var C = window.StaffCore;
    var P = window.Staff = { core: C };
    var host = document.getElementById('staffcab-app');
    var ds = host ? host.dataset : {};
    P.ctx = { db: ds.db || location.pathname.split('/')[1], xsrf: ds.xsrf || '', user: ds.user || '', role: ds.role || '', screen: ds.screen || '' };
    /* Дата демо: данные собраны на четверг 03.12.2026, сроки и просрочка считаются от неё. */
    P.DEMO_TODAY = '2026-12-03';
    P.today = function () { return C.fromIso(P.DEMO_TODAY); };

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
    P.canWrite = function (name) { return !!(P.metaBy[name] && P.metaBy[name].granted === 'WRITE'); };
    P.canRead = function (name) { return !!P.metaBy[name]; };
    P.tid = function (name) { return P.metaBy[name] && P.metaBy[name].id; };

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
    /* Чтение страницами по 250 строк (первая - одна, дальше по 5 параллельно); сбой страницы - ошибка экрана, а не конец таблицы. */
    P.rows = function (name) {
        if (!P.canRead(name)) return Promise.resolve([]);
        var id = P.tid(name), out = [], page = 250;
        function one(from) { return P.get('object/' + id + '/?JSON_OBJ&NAMED&LIMIT=' + from + ',' + page).then(function (j) { return Array.isArray(j) ? j.map(norm) : []; }).catch(function (e) { return /HTTP 403/.test(e.message) ? [] : Promise.reject(e); }); }
        function go(from, n) {
            var starts = []; for (var i = 0; i < n; i++) starts.push(from + i * page);
            return Promise.all(starts.map(one)).then(function (parts) {
                var last = false; parts.forEach(function (p) { out = out.concat(p); if (p.length < page) last = true; });
                return last ? out : go(from + n * page, 5);
            });
        }
        return go(0, 1);
    };
    P.mapBy = function (rows, key) { var m = {}; (rows || []).forEach(function (r) { m[r[key]] = r; }); return m; };
    /* DATETIME приходит секундами UTC, а пишется московским временем: показываем московское. */
    P.dt = function (v) {
        if (v === undefined || v === null || v === '') return '';
        var s = String(v);
        if (/^\d{9,11}$/.test(s)) { var d = new Date((+s + 3 * 3600) * 1000).toISOString(); return d.slice(8, 10) + '.' + d.slice(5, 7) + '.' + d.slice(0, 4) + ' ' + d.slice(11, 16); }
        return s;
    };
    P.dtSort = function (v) { var s = String(v || ''); return /^\d{9,11}$/.test(s) ? +s : 0; };
    P.when = function () { var d = new Date(Date.now() + 3 * 3600000).toISOString(); return P.DEMO_TODAY + ' ' + d.slice(11, 19); };

    /* ---------- модель ---------- */
    var modelP = null;
    var NAMES = ['Подразделение', 'Маршрут согласования', 'Вид заявления', 'Поле вида заявления', 'Правило отказа', 'Параметр кабинета', 'Сотрудник', 'Расчётный листок', 'Заявление', 'Значение поля заявления', 'Ход заявления', 'Партия выгрузки', 'Строка выгрузки'];
    P.need = null;
    /* Экран грузит только нужные таблицы: P.need - список имён; остальные считаются пустыми. */
    P.model = function () {
        if (modelP) return modelP;
        modelP = Promise.all(NAMES.map(function (n) { return !P.need || P.need.indexOf(n) >= 0 ? P.rows(n) : Promise.resolve([]); })).then(function (r) {
            var M = { today: P.today() }, num = C.num;
            M.depts = r[0].map(function (x) { return { id: x._id, name: x['Подразделение'], head: x['Руководитель подразделения'], headLogin: x['Логин руководителя'], ord: num(x['Порядок подразделения']) }; }).sort(function (a, b) { return a.ord - b.ord; });
            M.routes = r[1].map(function (x) { return { id: x._id, name: x['Маршрут согласования'], mgr: x['Согласует руководитель'] === '1', dir: x['Согласует директор'] === '1', text: x['Состав маршрута'] }; });
            M.routeBy = P.mapBy(M.routes, 'name');
            M.kinds = r[2].map(function (x) {
                return { id: x._id, name: x['Вид заявления'], days: num(x['Срок вида, раб. дн']), exec: x['Ответственный по виду'] === 'не назначен' ? '' : x['Ответственный по виду'], execLogin: x['Логин ответственного'] === 'нет' ? '' : x['Логин ответственного'],
                    route: x['Маршрут согласования'], note: x['Пояснение для сотрудника'], active: x['Вид действует'] === '1', own: x['Свой вид компании'] === '1', ord: num(x['Порядок вида']), exp: x['Передаётся в учёт'] === '1', sign: x['Передаётся в подпись'] === '1', fields: [], rules: [] };
            }).sort(function (a, b) { return a.ord - b.ord; });
            M.kindBy = P.mapBy(M.kinds, 'name');
            r[3].forEach(function (x) { var k = M.kindBy[x['Вид заявления']]; if (k) k.fields.push({ id: x._id, name: x['Поле вида заявления'], type: x['Тип поля'] || 'текст', required: x['Обязательное поле'] === '1', opt: x['Варианты поля'], order: num(x['Порядок поля']) }); });
            r[4].forEach(function (x) { var k = M.kindBy[x['Вид заявления']]; if (k) k.rules.push({ id: x._id, name: x['Правило отказа'], type: x['Тип правила'], limit: num(x['Порог правила']), on: x['Правило включено'] === '1', text: x['Текст отказа'] }); });
            M.kinds.forEach(function (k) { k.fields.sort(function (a, b) { return a.order - b.order; }); });
            var pv = {}; M.paramRows = {}; r[5].forEach(function (x) { pv[x['Параметр кабинета']] = num(x['Значение параметра']); M.paramRows[x['Параметр кабинета']] = x; });
            M.rules = { warn: pv['Предупреждать за, раб. дн'] === undefined ? 1 : pv['Предупреждать за, раб. дн'], stale: pv['Порог зависания на согласовании, раб. дн'] || 3, auto: pv['Автоотказ по правилам'] !== 0 };
            M.staff = r[6].map(function (x) {
                return { id: x._id, name: x['Сотрудник'], tab: x['Табельный номер'], pos: x['Должность сотрудника'], dept: x['Подразделение'], login: x['Логин сотрудника'], manager: x['Руководитель сотрудника'], managerLogin: x['Логин руководителя'],
                    hire: C.parseD(x['Дата приёма']), bal: num(x['Остаток отпуска, дн']), vac: x['Ближайший отпуск'], phone: x['Телефон сотрудника'], mail: x['Рабочая почта'] };
            });
            M.staffBy = P.mapBy(M.staff, 'name'); M.staffByLogin = P.mapBy(M.staff, 'login');
            M.slips = r[7].map(function (x) { return { id: x._id, emp: x['Работник листка'], period: x['Период листка'], acc: num(x['Начислено']), ded: num(x['Удержано']), pay: num(x['К выплате']), comp: x['Состав листка'], login: x['Логин сотрудника'] }; })
                .sort(function (a, b) { return a.period < b.period ? 1 : -1; });
            var vals = {}, evs = {};
            r[9].forEach(function (x) { (vals[x._ref['К заявлению']] = vals[x._ref['К заявлению']] || []).push({ name: x['Название поля'], value: x['Введённое значение'], order: C.num(x['Порядок поля']) }); });
            r[10].forEach(function (x) { (evs[x._ref['К заявлению']] = evs[x._ref['К заявлению']] || []).push({ when: P.dt(x['Когда']), sort: P.dtSort(x['Когда']), who: x['Автор события'], text: x['Текст события'] }); });
            M.reqs = r[8].map(function (x) {
                var emp = M.staffBy[x['Заявитель']] || null, k = M.kindBy[x['Вид заявления']] || null;
                var q = { id: x._id, no: x['Заявление'], kind: x['Вид заявления'], k: k, emp: x['Заявитель'], empId: x._ref['Заявитель'], e: emp, submitted: C.parseD(x['Подано']), due: C.parseD(x['Срок до']), status: x['Статус заявления'],
                    exec: x['Исполнитель заявления'] === 'не назначен' ? '' : x['Исполнитель заявления'], execLogin: x['Логин исполнителя'] === 'нет' ? '' : x['Логин исполнителя'], empLogin: x['Логин заявителя'], managerLogin: x['Логин руководителя'],
                    manager: emp ? emp.manager : '', answered: C.parseD(x['Дата ответа']), answer: x['Ответ сотруднику'], reason: x['Причина отказа'], expAt: P.dt(x['Передано в учёт']), batch: x['Номер партии'],
                    vals: (vals[x._id] || []).sort(function (a, b) { return a.order - b.order; }), events: (evs[x._id] || []).sort(function (a, b) { return a.sort - b.sort; }) };
                q.state = C.reqState(q, M.today, M.rules.warn); q.holder = C.holder(q, emp);
                return q;
            }).sort(function (a, b) { return b.submitted - a.submitted || (a.no < b.no ? 1 : -1); });
            M.reqBy = P.mapBy(M.reqs, 'id');
            M.batches = r[11].map(function (x) { return { id: x._id, name: x['Партия выгрузки'], when: P.dt(x['Когда выгружено']), sort: P.dtSort(x['Когда выгружено']), n: num(x['Строк в партии']), who: x['Выгрузил'], system: x['Система учёта'], answer: x['Ответ учёта'] }; }).sort(function (a, b) { return b.sort - a.sort; });
            M.lines = r[12].map(function (x) { return { id: x._id, no: x._ref['К заявлению'] ? (x['К заявлению']) : '', batch: x['Номер партии'], tab: x['Табельный номер'], ind: x['Показатель'], val: x['Передаваемое значение'], st: x['Статус строки учёта'], when: P.dt(x['Когда выгружено']) }; });
            M.me = M.staffByLogin[P.ctx.user] || null;
            P.cur = M;
            return M;
        });
        return modelP;
    };
    P.resetModel = function () { modelP = null; };
    P.reload = function (fn) { P.resetModel(); return P.model().then(fn); };
    P.update = function (id, fields) { return P.post('_m_set/' + id + '?JSON', { fields: fields }); };
    P.batch = function (ops) { return P.post('_m_batch?JSON', { ops: ops }); };
    P.myName = function (M) { return M.me ? M.me.name : (P.ctx.user === 'hrdir' ? 'Зайцева Елена Борисовна' : P.ctx.user); };
    /* Событие хода заявления (операция пакета). */
    P.evOp = function (req, who, text) { return { op: 'new', id: 'Ход заявления', up: 1, fields: { 'Ход заявления': text.slice(0, 60), 'К заявлению': req.no, 'Когда': P.when(), 'Автор события': who, 'Текст события': text, 'Логин заявителя': req.empLogin, 'Логин руководителя': req.managerLogin } }; };
    /* Номер уникален на всю базу, а сотрудник видит только свои заявления: номер собирается из даты и времени подачи, а не из максимума видимых. */
    P.nextNo = function () { var t = new Date(Date.now() + 3 * 3600000).toISOString(); return 'З-' + P.DEMO_TODAY.slice(2).replace(/-/g, '') + '-' + t.slice(11, 19).replace(/:/g, ''); };
    /* Правила и маршрут вида применяются к новой заявке; возвращает операции записи и итог для экрана. */
    P.submit = function (M, k, emp, vals) {
        var hist = M.reqs.filter(function (q) { return q.empLogin === emp.login && q.kind === k.name; }).map(function (q) { return { submitted: q.submitted, status: q.status }; });
        var bad = M.rules.auto ? C.checkRules(k.rules, { today: M.today, vals: vals, balance: emp.bal, history: hist }) : [];
        var no = P.nextNo(), route = M.routeBy[k.route], rej = bad.length > 0;
        var status = rej ? C.ST.REJ : C.firstStatus(route), due = C.dueDate(M.today, k.days);
        var f = { 'Заявление': no, 'Вид заявления': k.name, 'Заявитель': emp.name, 'Подано': C.isoOf(M.today), 'Срок до': C.isoOf(due), 'Статус заявления': status, 'Исполнитель заявления': k.exec || 'не назначен', 'Логин исполнителя': k.execLogin || 'нет',
            'Логин заявителя': emp.login, 'Логин руководителя': emp.managerLogin };
        if (rej) { f['Дата ответа'] = C.isoOf(M.today); f['Причина отказа'] = bad[0].text; f['Ответ сотруднику'] = bad[0].text; }
        var ops = [{ op: 'new', id: 'Заявление', up: 1, fields: f }], req = { no: no, empLogin: emp.login, managerLogin: emp.managerLogin };
        vals.forEach(function (v, i) { ops.push({ op: 'new', id: 'Значение поля заявления', up: 1, fields: { 'Значение поля заявления': no + ': ' + v.name, 'К заявлению': no, 'Название поля': v.name, 'Введённое значение': v.value || '-', 'Порядок поля': i + 1, 'Логин заявителя': emp.login, 'Логин руководителя': emp.managerLogin } }); });
        ops.push(P.evOp(req, emp.name, 'Заявление подано'));
        if (rej) ops.push(P.evOp(req, 'Правило автоотказа', 'Отклонено: ' + bad[0].text));
        return P.batch(ops).then(function () { return { no: no, rejected: rej, reasons: bad, status: status, due: due }; });
    };
})();
