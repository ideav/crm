/* QMS: общий слой рабочих мест (чтение таблиц, запись, модель, дата демо). Расчёты - в qms-core.js. */
(function () {
    'use strict';
    var C = window.QmsCore;
    var Q = window.Qms = { core: C };
    var host = document.getElementById('qms-app');
    var ds = host ? host.dataset : {};
    Q.ctx = { db: ds.db || location.pathname.split('/')[1], xsrf: ds.xsrf || '', user: ds.user || '', role: ds.role || '', screen: ds.screen || '' };
    /* Дата демо: данные собраны на четверг 03.12.2026, сроки и светофор считаются от неё. */
    Q.DEMO_TODAY = '2026-12-03';
    Q.today = function () { return C.fromIso(Q.DEMO_TODAY); };

    Q.dec = function (s) { return typeof s === 'string' ? s.replace(/&comma;/g, ',') : s; };
    Q.esc = function (s) { return String(s === undefined || s === null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
    Q.url = function (p) { return '/' + Q.ctx.db + '/' + p; };
    /* Чтения идут через очередь: не больше 4 запросов одновременно, один повтор при временном сбое сервера. */
    var active = 0, queue = [];
    function pump() { while (active < 4 && queue.length) { var j = queue.shift(); active++; j(); } }
    function once(p) {
        return fetch(Q.url(p), { credentials: 'same-origin', cache: 'no-store' }).then(function (r) {
            if (r.status >= 500) { var e = new Error('HTTP ' + r.status + ' ' + p); e.retry = true; throw e; }
            if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + p);
            return r.text().then(function (t) { try { return JSON.parse(t); } catch (x) { var e = new Error('Ответ не JSON: ' + p); e.retry = /connect/i.test(t); throw e; } });
        });
    }
    Q.get = function (p) {
        return new Promise(function (ok, bad) {
            queue.push(function () {
                once(p).catch(function (e) { if (!e.retry) throw e; return new Promise(function (w) { setTimeout(w, 1200); }).then(function () { return once(p); }); })
                    .then(ok, bad).then(function () { active--; pump(); });
            });
            pump();
        });
    };
    Q.post = function (p, fields) {
        var fd = new FormData();
        fd.append('_xsrf', Q.ctx.xsrf);
        Object.keys(fields || {}).forEach(function (k) { var v = fields[k]; fd.append(k, typeof v === 'object' ? JSON.stringify(v) : v); });
        return fetch(Q.url(p), { method: 'POST', body: fd, credentials: 'same-origin' }).then(function (r) { return r.json().catch(function () { return { error: 'Нет прав на это действие' }; }); })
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
    Q.meta = function () { return metaP || (metaP = Q.get('metadata?JSON=1').then(function (m) { var by = {}; m.forEach(function (t) { by[t.val] = t; }); Q.metaBy = by; return by; })); };
    Q.tid = function (name) { return Q.metaBy[name] && Q.metaBy[name].id; };
    Q.canWrite = function (name) { return !!(Q.metaBy[name] && Q.metaBy[name].granted === 'WRITE'); };
    Q.canRead = function (name) { return !!Q.metaBy[name]; };
    Q.isAdmin = function () { return Q.ctx.role === 'admin' || Q.ctx.user === Q.ctx.db; };
    Q.roleIs = function (re) { return re.test(Q.ctx.role); };

    function norm(o) {
        var r = { _id: String(o.id), _ref: {} };
        Object.keys(o).forEach(function (k) {
            if (k === 'id' || k === 'up' || k === 'ord') return;
            var v = o[k];
            if (v && typeof v === 'object') { if (v.id !== undefined) { r[k] = Q.dec(v.val); r._ref[k] = String(v.id); } return; }
            r[k] = v === null ? '' : Q.dec(v);
        });
        return r;
    }
    /* Таблица страницами по 250 строк: первая страница одним запросом, остальные - тройками параллельно; сбой страницы - ошибка экрана, а не «конец таблицы». */
    Q.rows = function (name) {
        if (!Q.canRead(name)) return Promise.resolve([]);
        var base = 'object/' + Q.tid(name) + '/?JSON_OBJ&NAMED&LIMIT=', all = [];
        function more(from) {
            return Promise.all([0, 1, 2].map(function (i) { return Q.get(base + (from + i * 250) + ',250'); })).then(function (pages) {
                var full = true;
                pages.forEach(function (j) { var a = Array.isArray(j) ? j : []; all = all.concat(a); if (a.length < 250) full = false; });
                return full ? more(from + 750) : all;
            });
        }
        /* 403: таблица закрыта ролью (видна в metadata, но не читается) - для роли она пуста */
        return Q.get(base + '0,250').then(function (j) { all = Array.isArray(j) ? j : []; return all.length < 250 ? all : more(250); }).then(function (a) { return a.map(norm); }, function (e) { if (/HTTP 403/.test(e.message)) return []; throw e; });
    };
    Q.mapBy = function (rows, key) { var m = {}; (rows || []).forEach(function (r) { m[r[key]] = r; }); return m; };
    Q.d = function (d) { return C.fmtD(d); };

    /* ---------- модель ---------- */
    var modelP = null;
    var NAMES = ['Класс несоответствия', 'Причина', 'Статус несоответствия', 'Сотрудник', 'Параметр качества', 'Партия сырья', 'Партия продукции', 'Связь партий', 'Отгрузка', 'Несоответствие', 'Рекламация', 'Корректирующее действие', 'Протокол входного контроля', 'Материал', 'Поставщик', 'Участок', 'Журнал качества', 'Ступень расследования', 'Покупатель', 'Продукт'];
    Q.model = function () {
        if (modelP) return modelP;
        modelP = Promise.all(NAMES.map(function (n) { return Q.rows(n); })).then(function (r) {
            var M = { today: Q.today() }, num = C.num, D = C.parseD;
            M.classes = r[0].map(function (x) { return { id: x._id, name: x['Класс несоответствия'], days: num(x['Срок на закрытие, дн']), commission: x['Комиссия'] === 'да', block: x['Блокировать связанные партии'] === 'да', ord: num(x['Порядок класса']) }; }).sort(function (a, b) { return a.ord - b.ord; });
            M.causes = r[1].map(function (x) { return { id: x._id, name: x['Причина'], group: x['Группа причин'] }; });
            M.statuses = r[2].map(function (x) { return { id: x._id, name: x['Статус несоответствия'], ord: num(x['Порядок статуса']) }; }).sort(function (a, b) { return a.ord - b.ord; });
            M.staff = r[3].map(function (x) { return { id: x._id, name: x['Сотрудник'], login: x['Логин сотрудника'], pos: x['Должность сотрудника'] }; });
            M.staffByLogin = Q.mapBy(M.staff, 'login');
            M.paramRows = {}; var pv = {}; r[4].forEach(function (x) { pv[x['Параметр качества']] = x['Значение параметра']; M.paramRows[x['Параметр качества']] = x; });
            M.rules = { warn: pv['Предупреждать за, дн'] === undefined ? 2 : num(pv['Предупреждать за, дн']), esc: pv['Эскалация просрочки, дн'] === undefined ? 3 : num(pv['Эскалация просрочки, дн']), form: pv['Форма расследования'] || '5 почему',
                autoblock: pv['Блокировать связанные партии сразу'] === 'да', checkDays: num(pv['Проверка эффективности через, дн']) || 30, threshold: num(pv['Порог повтора причины, шт за 180 дн']) || 3 };
            M.raws = r[5].map(function (x) { return { id: x._id, no: x['Партия сырья'], mat: x['Материал'], sup: x['Поставщик'], date: D(x['Дата приёмки']), kg: num(x['Количество, кг']), state: x['Состояние партии'], blockDate: D(x['Дата блокировки']), blockWhy: x['Основание блокировки'], inv: x['Накладная'] }; });
            M.prods = r[6].map(function (x) { return { id: x._id, no: x['Партия продукции'], name: x['Продукт'], date: D(x['Дата выпуска']), line: x['Участок'], qty: num(x['Количество, шт']), state: x['Состояние партии'], blockDate: D(x['Дата блокировки']), blockWhy: x['Основание блокировки'] }; });
            M.links = r[7].map(function (x) { return { id: x._id, prodNo: x['Партия продукции'], rawNo: x['Партия сырья'], kg: num(x['Расход, кг']) }; });
            M.ships = r[8].map(function (x) { return { id: x._id, no: x['Отгрузка'], prodNo: x['Партия продукции'], cust: x['Покупатель'], date: D(x['Дата отгрузки']), qty: num(x['Количество отгрузки, шт']) }; });
            M.ncrs = r[9].map(function (x) {
                return { id: x._id, no: x['Несоответствие'], text: x['Описание несоответствия'], cls: x['Класс несоответствия'], status: x['Статус несоответствия'], owner: x['Ответственный'], ownerLogin: x['Логин владельца'], found: D(x['Дата выявления']), due: D(x['Срок устранения']), closedDay: D(x['Дата закрытия']),
                    src: x['Источник'], rawNo: x['Партия сырья'], prodNo: x['Партия продукции'], sup: x['Поставщик'], cause: x['Причина'], line: x['Участок'], decision: x['Решение по партии'], regLogin: x['Логин регистратора'] };
            });
            M.ncrBy = Q.mapBy(M.ncrs, 'no');
            M.claims = r[10].map(function (x) {
                return { id: x._id, no: x['Рекламация'], cust: x['Покупатель'], got: D(x['Дата получения']), prodName: x['Продукт'], prodNo: x['Партия продукции'], text: x['Описание претензии'], status: x['Статус рекламации'], owner: x['Ответственный'], due: D(x['Срок ответа']), answer: D(x['Дата ответа']), hours: num(x['Время расследования, ч']), ncrNo: x['Несоответствие'], ownerLogin: x['Логин владельца'] };
            });
            M.capas = r[11].map(function (x) {
                return { id: x._id, no: x['Корректирующее действие'], ncrNo: x['Несоответствие'], kind: x['Вид действия'], text: x['Описание действия'], exec: x['Исполнитель'], due: D(x['Срок действия']), done: D(x['Дата выполнения']), check: x['Проверка эффективности'], checkDue: D(x['Срок проверки']), checkDate: D(x['Дата проверки']), execLogin: x['Логин исполнителя'] };
            });
            M.protocols = r[12].map(function (x) { return { id: x._id, no: x['Протокол входного контроля'], rawNo: x['Партия сырья'], date: D(x['Дата контроля']), who: x['Контролёр'], org: x['Органолептика'], hum: x['Влажность факт, %'], doc: x['Документы поставки'], result: x['Результат контроля'], ncrNo: x['Несоответствие'] }; });
            M.mats = r[13].map(function (x) { return { id: x._id, name: x['Материал'], kind: x['Вид материала'], sup: x['Основной поставщик'], humMax: num(x['Допустимая влажность, %']) }; });
            M.matBy = Q.mapBy(M.mats, 'name');
            M.sups = r[14].map(function (x) { return { id: x._id, name: x['Поставщик'], cat: x['Категория поставщика'], city: x['Город'] }; });
            M.lines = r[15].map(function (x) { return x['Участок']; });
            M.log = r[16].map(function (x) { return { id: x._id, when: x['Когда'], who: x['Автор события'], theme: x['Тема записи'], text: x['Текст события'] }; }).sort(function (a, b) { return String(b.when).localeCompare(String(a.when)); });
            M.steps = r[17].map(function (x) { return { id: x._id, name: x['Ступень расследования'], form: x['Форма расследования'], n: num(x['Номер ступени']), hint: x['Подсказка ступени'] }; });
            M.custs = r[18].map(function (x) { return x['Покупатель']; });
            M.products = r[19].map(function (x) { return x['Продукт']; });
            M.ncrs.forEach(function (n) { n.closed = n.status === 'Закрыто'; });
            M.I = C.index(M);
            M.reg = C.sortRegistry(C.registry(M.ncrs, M.claims, M.today, M.rules.warn));
            M.me = M.staffByLogin[Q.ctx.user] || null;
            Q.cur = M;
            return M;
        });
        return modelP;
    };
    Q.resetModel = function () { modelP = null; };
    Q.reload = function (fn) { Q.resetModel(); return Q.model().then(fn); };
    Q.update = function (id, fields) { return Q.post('_m_set/' + id + '?JSON', { fields: fields }); };
    Q.batch = function (ops) { return Q.post('_m_batch?JSON', { ops: ops }); };
    Q.when = function () { var d = new Date(Date.now() + 3 * 3600000).toISOString(); return Q.DEMO_TODAY + ' ' + d.slice(11, 19); };
    Q.myName = function (M) { return M.me ? M.me.name : Q.ctx.user; };
    /* Запись журнала качества (операция пакета). */
    Q.logOp = function (M, theme, text) { var w = Q.when(); return { op: 'new', id: 'Журнал качества', up: 1, fields: { 'Журнал качества': 'ЖК-' + w.replace(/\D/g, '').slice(2) + '-' + Math.floor(Math.random() * 900 + 100), 'Когда': w, 'Автор события': Q.myName(M), 'Текст события': text, 'Тема записи': theme } }; };
    Q.answers = function (ncrId) {
        return Q.get('object/' + Q.tid('Ответ по ступени') + '/?JSON_OBJ&NAMED&F_U=' + ncrId).then(function (j) { return (Array.isArray(j) ? j : []).map(norm); }).catch(function () { return []; });
    };
})();
