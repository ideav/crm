/* Бронирование мест: чистые функции (даты, состояние места, проверка брони по правилам офиса, снятие неявок). Без DOM и сети. */
(function (root) {
    'use strict';
    var C = root.SeatsCore = root.SeatsCore || {};
    var DOW = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
    var DOW_FULL = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];
    var PARTS = ['День', 'Утро', 'Вторая половина'];
    C.DOW = DOW; C.DOW_FULL = DOW_FULL; C.PARTS = PARTS;

    C.num = function (v) { var n = parseFloat(String(v === undefined || v === null ? '' : v).replace(',', '.')); return isNaN(n) ? 0 : n; };
    C.parseIso = function (s) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || ''); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null; };
    C.toIso = function (d) { return d.toISOString().slice(0, 10); };
    /* День в ответе ядра бывает 2026-12-03 или 03.12.2026: приводим к ISO. */
    C.normDay = function (s) {
        s = String(s || '');
        var m = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(s);
        return m ? m[3] + '-' + m[2] + '-' + m[1] : s.slice(0, 10);
    };
    C.addDays = function (iso, n) { return C.toIso(new Date(C.parseIso(iso).getTime() + n * 864e5)); };
    C.weekday = function (iso) { return (C.parseIso(iso).getUTCDay() + 6) % 7; };
    C.isWeekend = function (iso) { return C.weekday(iso) >= 5; };
    C.weekStart = function (iso) { return C.addDays(iso, -C.weekday(iso)); };
    C.fmtD = function (iso) { var p = String(iso).split('-'); return p[2] + '.' + p[1]; };
    C.fmtLong = function (iso) { return DOW[C.weekday(iso)] + ' ' + C.fmtD(iso); };
    C.nextWorkday = function (iso, step) { var d = C.addDays(iso, step); while (C.isWeekend(d)) d = C.addDays(d, step); return d; };
    C.workdays = function (from, to) { var out = [], d = from; while (d <= to) { if (!C.isWeekend(d)) out.push(d); d = C.addDays(d, 1); } return out; };
    C.plural = function (n, a, b, c) { var m = Math.abs(n) % 100, k = m % 10; return n + ' ' + (m > 10 && m < 20 ? c : k === 1 ? a : k > 1 && k < 5 ? b : c); };
    C.fmtMin = function (m) { return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
    C.parseHm = function (s) { var m = /^(\d{1,2}):(\d{2})/.exec(s || ''); return m ? +m[1] * 60 + +m[2] : null; };

    /* Параметры офиса: значения по умолчанию, если строки в базе нет. */
    C.params = function (rows) {
        var p = { horizon: 14, perWeek: 3, window: 30, autoRelease: true, parkNeedsDesk: true, buffer: 12, dayStart: 9, pmStart: 13, parkTotal: 12 };
        var map = { 'Горизонт брони, дн': 'horizon', 'Дней в офисе в неделю': 'perWeek', 'Окно прибытия, мин': 'window', 'Автоснятие неявок': 'autoRelease', 'Парковка только в дни брони места': 'parkNeedsDesk', 'Запас столов, %': 'buffer', 'Начало дня, час': 'dayStart', 'Начало второй половины, час': 'pmStart', 'Мест парковки по договору': 'parkTotal' };
        (rows || []).forEach(function (r) {
            var k = map[r.name]; if (!k) return;
            p[k] = (k === 'autoRelease' || k === 'parkNeedsDesk') ? C.num(r.value) === 1 : C.num(r.value);
        });
        return p;
    };
    /* Лимит дней в неделю: свой у отдела, иначе общий. */
    C.limitFor = function (dept, p) { return dept && dept.limit > 0 ? dept.limit : p.perWeek; };

    C.occupies = function (st) { return st === 'Забронировано' || st === 'В офисе'; };
    C.overlap = function (a, b) { return a === 'День' || b === 'День' || a === b; };
    C.partLabel = function (part) { return part === 'День' ? 'весь день' : part === 'Утро' ? 'утро' : 'вторая половина'; };

    /* Индекс броней: день|место -> список активных. */
    C.index = function (bookings) {
        var ix = {};
        bookings.forEach(function (b) { if (!C.occupies(b.status)) return; var k = b.day + '|' + b.res; (ix[k] = ix[k] || []).push(b); });
        return ix;
    };
    /* Состояние места на день. res: {name, type, pinName, pinDept, closed, closedUntil}. */
    C.resState = function (res, day, ix, meName, meDept) {
        if (res.closed && (!res.closedUntil || res.closedUntil >= day)) return { code: 'closed', text: 'Закрыто: ' + (res.closeReason || 'ремонт') + (res.closedUntil ? ' до ' + C.fmtD(res.closedUntil) : ''), bookings: [] };
        var list = ix[day + '|' + res.name] || [];
        var mine = list.filter(function (b) { return b.who === meName; })[0];
        if (mine) return { code: 'mine', text: 'Ваша бронь: ' + C.partLabel(mine.part), bookings: list, mine: mine };
        var full = list.some(function (b) { return b.part === 'День'; }) || (list.some(function (b) { return b.part === 'Утро'; }) && list.some(function (b) { return b.part === 'Вторая половина'; }));
        if (full) return { code: 'busy', text: 'Занято', bookings: list };
        if (list.length) return { code: 'half', text: 'Занята часть дня: ' + C.partLabel(list[0].part), bookings: list };
        if (res.pinName) return { code: res.pinName === meName ? 'mine' : 'pinned', text: res.pinName === meName ? 'Ваше закреплённое место' : 'Закреплено за ' + res.pinName, bookings: [] };
        if (res.pinDept) return { code: meDept === res.pinDept ? 'free' : 'pinned', text: meDept === res.pinDept ? 'Свободно (квота отдела ' + res.pinDept + ')' : 'Закреплено за отделом ' + res.pinDept, bookings: [] };
        return { code: 'free', text: 'Свободно', bookings: [] };
    };

    /* Сколько разных дней недели у человека уже занято местами (кроме указанного дня). */
    C.weekDaysUsed = function (bookings, who, day, resType) {
        var ws = C.weekStart(day), we = C.addDays(ws, 6), set = {};
        bookings.forEach(function (b) {
            if (b.who !== who || b.type !== resType || !C.occupies(b.status) || b.day < ws || b.day > we || b.day === day) return;
            set[b.day] = true;
        });
        return Object.keys(set).sort();
    };

    /* Проверка брони по правилам. ctx: {me:{name,dept,limit}, res, day, part, today, p, ix, bookings}. Возвращает {ok, code, text}. */
    C.check = function (ctx) {
        var p = ctx.p, res = ctx.res, day = ctx.day, part = ctx.part, me = ctx.me, st;
        var no = function (code, text) { return { ok: false, code: code, text: text }; };
        if (!me || !me.name) return no('nobody', 'Не найден сотрудник для вашего логина.');
        if (C.isWeekend(day)) return no('weekend', 'На выходные бронь не принимается.');
        if (day < ctx.today) return no('past', 'Прошедший день: бронь не создаётся.');
        var hz = C.addDays(ctx.today, p.horizon);
        if (day > hz) return no('horizon', 'Дальше ' + C.plural(p.horizon, 'дня', 'дней', 'дней') + ' вперёд бронировать нельзя (правило «горизонт брони»): последний день ' + C.fmtLong(hz) + '.');
        st = C.resState(res, day, ctx.ix, me.name, me.dept);
        if (st.code === 'closed') return no('closed', st.text + '.');
        if (st.code === 'pinned') return no('pinned', st.text + ': выберите другое место.');
        if (st.code === 'mine' && st.mine) return no('again', 'У вас уже есть бронь этого места на этот день.');
        var taken = (ctx.ix[day + '|' + res.name] || []).filter(function (b) { return C.overlap(b.part, part); });
        if (taken.length) return no('busy', 'Место на это время уже занято.');
        var own = ctx.bookings.filter(function (b) { return b.who === me.name && b.day === day && b.type === res.type && C.occupies(b.status) && C.overlap(b.part, part); });
        if (own.length) {
            if (res.type === 'Рабочее место') return no('twice', 'У вас уже есть место на этот день (' + own[0].res + '): одно место на слот.');
            if (res.type === 'Парковка') return no('twice', 'У вас уже есть парковка на этот день (' + own[0].res + ').');
            return no('twice', 'У вас в это время уже есть бронь переговорной (' + own[0].res + ').');
        }
        if (res.type === 'Рабочее место') {
            var used = C.weekDaysUsed(ctx.bookings, me.name, day, res.type), lim = ctx.limit !== undefined ? ctx.limit : C.limitFor(me.deptRow, p);
            if (used.length >= lim) {
                return no('limit', 'Лимит ' + C.plural(lim, 'день', 'дня', 'дней') + ' в неделю' + (me.deptRow && me.deptRow.limit > 0 ? ' для отдела ' + me.dept : ' по правилам офиса') + ' уже использован: ' + used.map(C.fmtLong).join(', ') + '. Освободите один из дней или выберите другую неделю.');
            }
        }
        if (res.type === 'Парковка') {
            if (p.parkNeedsDesk) {
                var hasDesk = ctx.bookings.some(function (b) { return b.who === me.name && b.day === day && b.type === 'Рабочее место' && C.occupies(b.status); });
                if (!hasDesk) return no('parkdesk', 'Парковка выдаётся в дни, когда есть бронь места в офисе (правило включено в настройках). Сначала забронируйте место на ' + C.fmtLong(day) + '.');
            }
            if (!me.car) return no('nocar', 'В профиле не указан номер автомобиля.');
        }
        return { ok: true, code: 'ok', text: 'Правила соблюдены.' };
    };

    /* Начало окна прибытия: минуты от полуночи. */
    C.startMin = function (part, p) { return (part === 'Вторая половина' ? p.pmStart : p.dayStart) * 60; };
    /* Брони без отметки, окно прибытия которых истекло к моменту now (минуты) в день today. */
    C.overdue = function (bookings, today, nowMin, p) {
        return bookings.filter(function (b) {
            return b.day === today && b.status === 'Забронировано' && b.type !== 'Переговорная' && nowMin > C.startMin(b.part, p) + p.window;
        });
    };
    /* Ожидаемая отметка для брони, ещё не вышедшей из окна. */
    C.windowLeft = function (b, nowMin, p) { return C.startMin(b.part, p) + p.window - nowMin; };
})(typeof window !== 'undefined' ? window : globalThis);
