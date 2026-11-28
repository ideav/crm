/* Бюро пропусков: общий слой рабочих мест (данные, запись, модель, часы демо). Расчёты - в visitors-core.js. */
(function () {
    'use strict';
    var C = window.VisitorsCore;
    var P = window.Vis = { core: C };
    var host = document.getElementById('visitors-app');
    var ds = host ? host.dataset : {};
    P.ctx = { db: ds.db || location.pathname.split('/')[1], xsrf: ds.xsrf || '', user: ds.user || '', role: ds.role || '', screen: ds.screen || '' };
    /* Часы демо: четверг 03.12.2026, 11:40; дальше идут по реальному времени от первого открытия вкладки. */
    P.DEMO_NOW = '2026-12-03 11:40';
    P.now = function () {
        var t0 = Date.now();
        try { t0 = +sessionStorage.getItem('vis-clock0') || t0; sessionStorage.setItem('vis-clock0', String(t0)); } catch (e) { /* без хранилища часы идут от загрузки страницы */ }
        return C.parseDT(P.DEMO_NOW) + Math.floor((Date.now() - t0) / 60000);
    };
    P.today = function () { return Math.floor(P.now() / 1440); };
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
    P.canRead = function (name) { return !!P.metaBy[name]; };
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
    P.rows = function (name) {
        if (!P.canRead(name)) return Promise.resolve([]);
        return P.get('object/' + P.tid(name) + '/?JSON_OBJ&NAMED&LIMIT=0,5000').then(function (j) { return Array.isArray(j) ? j.map(norm) : []; });
    };
    P.mapBy = function (rows, key) { var m = {}; (rows || []).forEach(function (r) { m[r[key]] = r; }); return m; };

    /* ---------- модель ---------- */
    var modelP = null;
    var NAMES = ['Подразделение', 'Сотрудник', 'Организация', 'Пост', 'Ступень согласования', 'Параметр режима', 'Заявка на пропуск', 'Гость заявки', 'Согласование', 'Проход', 'Запись чёрного списка'];
    var PARAM = { lead: 'Подача заявки не позднее, ч до визита', urgent: 'Срочный въезд в день визита (1 - разрешён)', escalate: 'Эскалация застрявшей заявки через, ч', autopost: 'Передавать на КПП сразу после согласования (1 - да)', overstay: 'Выход не отмечен, ч' };
    P.PARAM = PARAM;
    P.model = function () {
        if (modelP) return modelP;
        modelP = Promise.all(NAMES.map(function (n) { return P.rows(n); })).then(function (r) {
            var M = { now: P.now(), today: P.today() }, num = C.num;
            M.depts = r[0].map(function (x) { return { id: x._id, name: x['Подразделение'], head: x['Руководитель подразделения'], login: x['Логин руководителя подразделения'] }; });
            M.staff = r[1].map(function (x) { return { id: x._id, name: x['Сотрудник'], login: x['Логин сотрудника'], dept: x['Подразделение'], pos: x['Должность'], phone: x['Телефон'] }; });
            M.staffBy = P.mapBy(M.staff, 'name'); M.staffByLogin = P.mapBy(M.staff, 'login'); M.deptBy = P.mapBy(M.depts, 'name');
            M.orgs = r[2].map(function (x) { return { id: x._id, name: x['Организация'], inn: x['ИНН'], kind: x['Вид организации'], till: C.parseD(x['Договор до']) }; });
            M.orgBy = P.mapBy(M.orgs, 'name');
            M.posts = r[3].map(function (x) { return { id: x._id, name: x['Пост'], descr: x['Описание поста'] }; });
            M.steps = r[4].map(function (x) { return { id: x._id, name: x['Ступень согласования'], order: num(x['Порядок ступени']), role: x['Роль согласующего'], forWhom: x['Для заявок'], enabled: x['Ступень включена'], login: x['Логин ступени'] === 'нет' ? '' : x['Логин ступени'] }; })
                .sort(function (a, b) { return a.order - b.order; });
            M.paramRows = {}; var pv = {};
            r[5].forEach(function (x) { pv[x['Параметр режима']] = num(x['Значение параметра']); M.paramRows[x['Параметр режима']] = x; });
            M.params = {}; Object.keys(PARAM).forEach(function (k) { M.params[k] = pv[PARAM[k]] === undefined ? 0 : pv[PARAM[k]]; });
            M.black = r[10].map(function (x) { return { id: x._id, key: x['Запись чёрного списка'], kind: x['Вид записи'], reason: x['Причина запрета'], date: C.parseD(x['Внесён']), who: x['Кто внёс'] }; });
            M.guests = r[7].map(function (x) {
                return { id: x._id, reqId: x._ref['Заявка на пропуск'], name: x['Гость заявки'], doc: x['Документ'], phone: x['Телефон гостя'], plate: x['Автомобиль гостя'], consent: x['Согласие ПДн'], in: C.parseDT(x['Вошёл']), out: C.parseDT(x['Вышел']),
                    org: x['Организация гостя'], time: x['Время визита гостя'], host: x['Принимающий гостя'], post: x['Пост гостя'], onPost: x['На посту'] === 'да' };
            });
            M.approvals = r[8].map(function (x) {
                return { id: x._id, reqId: x._ref['Заявка на пропуск'], step: x['Ступень согласования'], order: num(x['Порядок ступени']), approver: x['Согласующий'], login: x['Логин согласующего'], decision: x['Решение'] || 'Ожидает', at: C.parseDT(x['Решено']), comment: x['Комментарий решения'] };
            });
            var gOf = {}, aOf = {};
            M.guests.forEach(function (g) { (gOf[g.reqId] = gOf[g.reqId] || []).push(g); });
            M.approvals.forEach(function (a) { (aOf[a.reqId] = aOf[a.reqId] || []).push(a); });
            M.reqs = r[6].map(function (x) {
                var o = M.orgBy[x['Организация']] || {};
                return { id: x._id, no: x['Заявка на пропуск'], host: x['Принимающий'], hostLogin: x['Логин принимающего'], headLogin: x['Логин руководителя заявки'], org: x['Организация'], orgKind: o.kind || '', kind: x['Вид визита'], type: x['Тип пропуска'] || 'Разовый',
                    visitDay: C.parseD(x['Дата визита']), endDay: C.parseD(x['Дата окончания']), time: x['Время визита'], post: x['Пост'], purpose: x['Цель визита'], plate: x['Номер автомобиля'], cargo: x['Груз'], submitted: C.parseDT(x['Подана']),
                    state: x['Состояние заявки'], step: x['Ступень сейчас'], waiting: x['Ждёт согласующего'], stepSince: C.parseDT(x['На ступени с']), approvedAt: C.parseDT(x['Согласована']), onPost: x['На посту'] === 'да', postedAt: C.parseDT(x['Передана на пост']),
                    reason: x['Причина отказа'], escal: x['Эскалация'], route: x['Маршрут согласования'], guests: gOf[x._id] || [], approvals: (aOf[x._id] || []).sort(function (a, b) { return a.order - b.order; }) };
            });
            M.reqBy = {}; M.reqs.forEach(function (q) { M.reqBy[q.id] = q; });
            M.guests.forEach(function (g) { var q = M.reqBy[g.reqId]; g.req = q || null; g.reqNo = q ? q.no : ''; g.state = q ? q.state : ''; g.kind = q ? q.kind : ''; g.type = q ? q.type : ''; if (q && !g.time) g.time = q.time; });
            M.passes = r[9].map(function (x) { return { id: x._id, no: x['Заявка на пропуск'], guest: x['Гость заявки'], dir: x['Направление'], at: C.parseDT(x['Когда проход']), post: x['Пост'], guard: x['Охранник'] }; })
                .sort(function (a, b) { return b.at - a.at; });
            M.me = M.staffByLogin[P.ctx.user] || null;
            P.cur = M; return M;
        });
        return modelP;
    };
    P.reload = function (fn) { modelP = null; return P.model().then(fn); };
    P.batch = function (ops) { return P.post('_m_batch?JSON', { ops: ops }); };
    P.setOp = function (id, fields) { return { op: 'set', id: id, fields: fields }; };
    P.myName = function (M) { return M.me ? M.me.name : P.ctx.user; };
    P.isHead = function () { return P.ctx.role === 'Начальник режима' || P.ctx.role === 'admin'; };

    /* Номер новой заявки: минуты демо-часов и случайная цифра. Принимающий видит только свои заявки, поэтому «следующий после наибольшего» дал бы чужой номер; в боевой базе номер выдаёт счётчик. */
    P.nextNo = function () { var n = (P.now() % 10000) * 10 + Math.floor(Math.random() * 10); return 'ЗП-26-' + ('00000' + n).slice(-5); };
    function ref(v) { return v || ''; }
    /* Отправка заявки одним пакетом: заявка, посетители, строки согласования по включённым ступеням. */
    P.submitRequest = function (M, f) {
        var no = P.nextNo(), now = P.now(), host = M.staffBy[f.host] || { login: 'нет', dept: '' }, dept = M.deptBy[host.dept] || {};
        var orgKind = (M.orgBy[f.org] || {}).kind || '';
        var plan = C.planApprovals({ kind: f.kind, orgKind: orgKind, plate: f.plate, cargo: f.cargo }, M.steps, { headName: dept.head || '', headLogin: dept.login || 'нет', nameByLogin: Object.keys(M.staffByLogin).reduce(function (o, l) { o[l] = M.staffByLogin[l].name; return o; }, {}) });
        if (!plan.length) return Promise.reject(new Error('Нет включённых ступеней согласования - включите их в настройках режима'));
        var common = { 'Логин принимающего': host.login || 'нет', 'Логин руководителя заявки': dept.login || 'нет' };
        var ops = [{ op: 'new', id: 'Заявка на пропуск', up: 1, fields: Object.assign({ 'Заявка на пропуск': no, 'Принимающий': f.host, 'Организация': f.org, 'Вид визита': f.kind, 'Тип пропуска': f.type, 'Дата визита': C.isoOf(f.visitDay), 'Время визита': f.visitTime, 'Пост': f.post, 'Цель визита': f.purpose,
            'Подана': C.isoDT(now), 'Ступень сейчас': plan[0].step, 'Ждёт согласующего': plan[0].approver, 'На ступени с': C.isoDT(now), 'Маршрут согласования': C.routeText(plan) }, f.endDay !== null && f.endDay !== undefined ? { 'Дата окончания': C.isoOf(f.endDay) } : {}, f.plate ? { 'Номер автомобиля': C.normPlate(f.plate) } : {}, f.cargo ? { 'Груз': f.cargo } : {}, common) }];
        f.guests.filter(function (g) { return g.name && g.name.trim(); }).forEach(function (g) {
            ops.push({ op: 'new', id: 'Гость заявки', up: 1, fields: Object.assign({ 'Гость заявки': g.name.trim(), 'Заявка на пропуск': no, 'Документ': g.doc || '', 'Телефон гостя': g.phone || '', 'Автомобиль гостя': g.plate ? C.normPlate(g.plate) : '', 'Согласие ПДн': g.consent === false ? 'нет' : 'да',
                'Организация гостя': f.org, 'Дата визита гостя': C.isoOf(f.visitDay), 'Время визита гостя': f.visitTime, 'Принимающий гостя': f.host, 'Пост гостя': f.post }, common) });
        });
        plan.forEach(function (a) {
            ops.push({ op: 'new', id: 'Согласование', up: 1, fields: Object.assign({ 'Согласование': no + ' / ' + a.step.replace(/^\d+\. /, ''), 'Заявка на пропуск': no, 'Ступень согласования': a.step, 'Порядок ступени': a.order, 'Согласующий': a.approver, 'Логин согласующего': a.login }, common) });
        });
        return P.batch(ops).then(function () { return { no: no, plan: plan }; });
    };
    /* Решение согласующего: строка согласования, заявка и - при автопередаче - посетители. */
    P.decide = function (M, q, decision, comment) {
        var res = C.decide(q, q.approvals, P.ctx.user, decision, comment, M.params, P.now(), P.isHead());
        if (res.error) return Promise.reject(new Error(res.error));
        var ops = [P.setOp(res.approval.id, res.approval.fields), P.setOp(res.request.id, res.request.fields)];
        if (res.delivered) q.guests.forEach(function (g) { ops.push(P.setOp(g.id, { 'На посту': 'да' })); });
        return P.batch(ops).then(function () { return res; });
    };
    /* Передать заявку на пост (бюро): заявка и все её посетители. */
    P.deliver = function (q) {
        var ops = [P.setOp(q.id, { 'На посту': 'да', 'Передана на пост': C.isoDT(P.now()), 'Состояние заявки': 'Допущена на КПП' })];
        q.guests.forEach(function (g) { ops.push(P.setOp(g.id, { 'На посту': 'да' })); });
        return P.batch(ops);
    };
    /* Отметка прохода: посетитель и строка журнала. */
    P.mark = function (g, dir, post, guardName, kind) {
        var f = {}, now = C.isoDT(P.now());
        if (dir === 'Вход') f['Вошёл'] = now; else if (dir === 'Выход') f['Вышел'] = now;
        var ops = [];
        if (dir !== 'Отказ') ops.push(P.setOp(g.id, f));
        ops.push({ op: 'new', id: 'Проход', up: 1, fields: { 'Проход': g.reqNo + ' ' + dir + ' ' + g.name.split(' ')[0], 'Гость заявки': g.id, 'Заявка на пропуск': g.reqNo, 'Направление': dir, 'Когда проход': now, 'Пост': ref(post), 'Охранник': guardName, 'Логин охранника': P.ctx.user || 'нет' } });
        return P.batch(ops);
    };
})();
