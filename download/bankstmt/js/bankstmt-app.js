/* Разнесение банковских выписок: общий слой рабочих мест (данные, запись, модель, дата демо). Расчёты - в bankstmt-core.js и bankstmt-calc.js. */
(function () {
    'use strict';
    var C = window.BankCore, K = window.BankCalc;
    var P = window.Bk = { core: C, calc: K };
    var host = document.getElementById('bankstmt-app');
    var ds = host ? host.dataset : {};
    P.ctx = { db: ds.db || location.pathname.split('/')[1], xsrf: ds.xsrf || '', user: ds.user || '', role: ds.role || '', screen: ds.screen || '' };
    /* Дата демо: данные собраны на четверг 03.12.2026, сроки и «дней на согласовании» считаются от неё. */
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
    /* Страницами по 250 строк, до 4 запросов параллельно: время ответа NAMED растёт быстрее числа строк. Сбой страницы - ошибка экрана. */
    P.rows = function (name) {
        if (!P.canRead(name)) return Promise.resolve([]);
        var out = [], base = 'object/' + P.tid(name) + '/?JSON_OBJ&NAMED&LIMIT=';
        function wave(from) {
            var jobs = [0, 1, 2, 3].map(function (i) { return P.get(base + (from + i * 250) + ',250'); });
            return Promise.all(jobs).then(function (pages) {
                var full = true; pages.forEach(function (pg) { var a = Array.isArray(pg) ? pg : []; out = out.concat(a.map(norm)); if (a.length < 250) full = false; });
                return full ? wave(from + 1000) : out;
            });
        }
        /* закрытая роли таблица (BARRED) отвечает 403: для экрана это пустой список */
        return wave(0).catch(function (e) { if (/HTTP 403/.test(e.message)) return []; throw e; });
    };
    P.mapBy = function (rows, key) { var m = {}; (rows || []).forEach(function (r) { m[r[key]] = r; }); return m; };
    P.d = function (d) { return C.fmtD(d); };

    /* ---------- модель ---------- */
    var modelP = null;
    var NAMES = ['Расчётный счёт', 'Статья ДДС', 'Контрагент', 'Договор', 'Ступень согласования', 'Согласование договора', 'Правило разнесения', 'Выписка', 'Параметр разнесения', 'Строка выписки'];
    P.model = function () {
        if (modelP) return modelP;
        modelP = Promise.all(NAMES.map(function (n) { return P.rows(n); })).then(function (r) {
            var M = { today: P.today() }, num = C.num;
            M.accounts = r[0].map(function (x) { return { id: x._id, num: x['Расчётный счёт'], bank: x['Банк'], ent: x['Юрлицо'] }; });
            M.dds = r[1].map(function (x) { return { id: x._id, name: x['Статья ДДС'], group: x['Группа ДДС'], need: x['Нужен договор'] === '1', dir: x['Направление статьи'] }; });
            M.ddsBy = P.mapBy(M.dds, 'name');
            M.cps = r[2].map(function (x) { return { id: x._id, name: x['Контрагент'], inn: x['ИНН'], kpp: x['КПП'], kind: x['Вид контрагента'] }; });
            M.cpBy = P.mapBy(M.cps, 'name');
            M.contracts = r[3].map(function (x) {
                return { id: x._id, num: x['Договор'], cp: x['Контрагент'], subject: x['Предмет договора'], sum: num(x['Сумма договора']), date: C.parseD(x['Дата договора']), status: x['Статус договора'] || 'Черновик', dir: x['Направление договора'],
                    resp: x['Ответственный'], login: x['Логин ответственного'], sent: C.parseD(x['Отправлен на согласование']), approved: C.parseD(x['Дата согласования']), route: x['Маршрут согласования'] || '', cur: num(x['Ступень в работе']) };
            });
            M.contractBy = P.mapBy(M.contracts, 'num');
            M.stages = r[4].map(function (x) { return { id: x._id, name: x['Ступень согласования'], order: num(x['Порядок ступени']), who: x['Согласующий'], login: x['Логин согласующего'], from: num(x['Применять от суммы']), on: x['Включено'] === '1' }; }).sort(function (a, b) { return a.order - b.order; });
            M.journal = r[5].map(function (x) { return { id: x._id, name: x['Согласование договора'], contract: x['Договор'], stage: x['Ступень согласования'], order: num(x['Порядок согласования']), decision: x['Решение'] || 'Ждёт', date: C.parseD(x['Дата решения']), who: x['Согласующий'], login: x['Логин согласующего'], comment: x['Комментарий согласования'] }; });
            M.rules = r[6].map(function (x) {
                return { id: x['Правило разнесения'], rowId: x._id, name: x['Правило разнесения'], prio: num(x['Приоритет']), inn: x['ИНН в правиле'], words: String(x['Слова в назначении'] || '').split('|').filter(Boolean), dir: x['Направление правила'] || 'любое', kind: x['Тип правила'] || 'Обычное',
                    cp: x['Контрагент'] || '', contract: x['Договор'] || '', fromText: x['Договор из назначения'] === '1', dds: x['Статья ДДС'] || '', conf: x['Уверенность правила'] || 'Высокая', on: x['Включено'] === '1', source: x['Источник правила'], created: C.parseD(x['Создано']) };
            });
            M.statements = r[7].map(function (x) { return { id: x._id, name: x['Выписка'], acc: x['Расчётный счёт'], loaded: C.parseD(x['Дата загрузки']), from: C.parseD(x['Период с']), to: C.parseD(x['Период по']), file: x['Файл выписки'], month: x['Месяц выписки'] }; }).sort(function (a, b) { return b.to - a.to || b.loaded - a.loaded; });
            M.stBy = P.mapBy(M.statements, 'id');
            var pv = {}; M.paramRows = {}; r[8].forEach(function (x) { pv[x['Параметр разнесения']] = num(x['Значение параметра']); M.paramRows[x['Параметр разнесения']] = x; });
            M.params = { threshold: pv['Порог уверенности авторазнесения, %'] || 80, block: pv['Блокировать платёж по несогласованному договору'] === 0 ? 0 : 1, person: pv['Физлица: не создавать контрагента'] === 0 ? 0 : 1, minutes: pv['Минут на ручное разнесение строки'] || 5, warn: pv['Подсвечивать согласование дольше, дн'] || 5 };
            M.rows = r[9].map(function (x) {
                return { id: x._id, stId: x._ref['Выписка'] || '', name: x['Строка выписки'], date: C.parseD(x['Дата платежа']), dir: x['Направление платежа'], sum: num(x['Сумма платежа']), num: x['Номер документа'], cpName: x['Контрагент в выписке'], inn: x['ИНН в выписке'], kpp: x['КПП в выписке'],
                    purpose: x['Назначение платежа'], status: x['Статус разнесения'], cp: x['Контрагент'] || '', contract: x['Договор'] || '', dds: x['Статья ДДС'] || '', ruleId: x['Правило разнесения'] || '', conf: num(x['Уверенность, %']), hint: x['Подсказка разнесения'],
                    reason: x['Причина очереди'], month: x['Месяц строки'], login: x['Логин ответственного'], exported: C.parseD(x['Выгружено в 1С']) };
            });
            /* Договор согласован после блокировки: платёж остаётся в очереди и подтверждается обычным путём. */
            M.rows.forEach(function (r) { var c = r.status === 'Заблокировано' && M.contractBy[r.contract]; if (c && C.OK_STATUS[c.status]) { r.status = 'Проверить'; r.reason = 'Договор согласован'; r.hint = 'Договор ' + c.num + ' согласован: платёж можно подтвердить'; } });
            M.rows.sort(function (a, b) { return b.date - a.date || b.sum - a.sum; });
            M.byId = P.mapBy(M.rows, 'id');
            M.useCount = K.ruleUse(M.rules.map(function (x) { return x; }), M.rows);
            P.cur = M;
            return M;
        });
        return modelP;
    };
    P.resetModel = function () { modelP = null; };
    P.reload = function (fn) { P.resetModel(); return P.model().then(fn); };
    /* Контекст разнесения из модели: правила, справочники, история разнесённого. */
    P.classifyCtx = function (M, extraRules) {
        return { rules: (extraRules || M.rules).filter(function (x) { return true; }), cps: M.cps, contracts: M.contracts, ddsBy: M.ddsBy, params: M.params,
            history: M.rows.filter(function (r) { return r.status === 'Разнесено автоматом' || r.status === 'Разнесено вручную'; }) };
    };
    P.docOf = function (r) { return { num: r.num, date: r.date, sum: r.sum, dir: r.dir, cpName: r.cpName, cpInn: r.inn, cpKpp: r.kpp, purpose: r.purpose }; };
    P.update = function (id, fields) { return P.post('_m_set/' + id + '?JSON', { fields: fields }); };
    P.batch = function (ops) { return P.post('_m_batch?JSON', { ops: ops }); };
    P.myName = function () { return P.ctx.user; };
    P.can = function (name) { return P.canWrite(name); };
})();
