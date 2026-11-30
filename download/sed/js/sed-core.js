/* SED: чистые функции расчётов и проверок (номера, согласования, просрочки, поиск по смыслу).
   Без DOM и сети: работает и в браузере, и в Node. */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.SedCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    var DAY = 86400000;

    /* --- даты --- */
    function utc(s) { var p = s.split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
    function iso(d) { return d.toISOString().slice(0, 10); }
    function addDays(s, n) { return iso(new Date(utc(s) + n * DAY)); }
    function diffDays(a, b) { return Math.round((utc(b) - utc(a)) / DAY); }
    function todayIso() { return iso(new Date()); }
    function toDmy(s) { if (!s) return ''; var p = s.split('-'); return p[2] + '.' + p[1] + '.' + p[0]; }
    function fromDmy(s) {
        if (!s) return '';
        var m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(s);
        return m ? m[3] + '-' + m[2] + '-' + m[1] : s;
    }
    function plural(n, one, few, many) {
        var m10 = n % 10, m100 = n % 100;
        if (m10 === 1 && m100 !== 11) return one;
        if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
        return many;
    }

    /* --- автономер --- */
    function padSeq(n) { return (n < 10 ? '00' : n < 100 ? '0' : '') + n; }
    function docNumber(abbrev, seq, year, deptCode) {
        return abbrev + (deptCode ? '-' + deptCode : '') + '-' + year + '/' + padSeq(seq);
    }
    /* docs: [{number: 'Д-2026/038'}] — номера видимых роли записей; максимум по виду+году.
       Грабля desk #5735: номер по видимым строкам может занижаться, у демо-объёма это не проблема. */
    function nextDocNumber(docs, abbrev, year, deptCode) {
        var max = 0;
        (docs || []).forEach(function (d) {
            var p = parseDocNumber(d.number);
            if (p && p.abbrev === abbrev && p.year === year && (p.dept || '') === (deptCode || '') && p.seq > max) max = p.seq;
        });
        return docNumber(abbrev, max + 1, year, deptCode);
    }
    function parseDocNumber(n) {
        var m = /^([А-ЯЁA-Zа-яёa-z]+)(?:-([А-ЯЁA-Zа-яёa-z]+))?-(\d{4})\/(\d+)$/.exec(n || '');
        return m ? { abbrev: m[1], dept: m[2] || '', year: +m[3], seq: +m[4] } : null;
    }

    /* --- согласования --- */
    /* rows: [{status}] по всем ступеням документа */
    function approvalStatus(rows) {
        if (!rows || !rows.length) return 'Черновик';
        var any = rows.some(function (r) { return r.status === 'Отклонено'; });
        if (any) return 'Отклонён';
        var all = rows.every(function (r) { return r.status === 'Согласовано'; });
        return all ? 'Согласован' : 'На согласовании';
    }
    function overdueSteps(rows, today) {
        var out = (rows || []).filter(function (r) {
            return r.status === 'Ожидает' && r.deadline && diffDays(r.deadline, today) > 0;
        }).map(function (r) {
            return Object.assign({}, r, { daysLate: diffDays(r.deadline, today) });
        });
        out.sort(function (a, b) { return b.daysLate - a.daysLate; });
        return out;
    }
    function summaryLine(rows, today) {
        var done = (rows || []).filter(function (r) { return r.status === 'Согласовано'; }).length;
        var late = overdueSteps(rows, today).length;
        var s = done + ' из ' + rows.length + ' ' + plural(rows.length, 'ступень', 'ступени', 'ступеней') + ' согласовано';
        if (late) s += ', ' + late + ' ' + plural(late, 'просрочена', 'просрочены', 'просрочены');
        return s;
    }

    /* --- поиск по смыслу --- */
    function normRu(s) {
        return (s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
    }
    /* грубое отсечение флексий: «оборудования» и «оборудование» → «оборудован» */
    function stemRu(w) {
        if (w.length <= 4) return w;
        return w.replace(/(иями|ями|ами|иях|ьях|иях|ия|ию|ах|ях|ов|ев|ей|ий|ый|ой|ая|яя|ое|ее|ые|ие|ем|ом|ам|им|ых|их|ую|юю|ью|у|ю|а|я|о|е|ы|и|ь)$/, '');
    }
    var SYNONYMS = {
        'договор': ['договора', 'договоры', 'договоров', 'контракт', 'соглашение'],
        'контракт': ['договор', 'соглашение'],
        'поставка': ['закуп', 'приход'],
        'станок': ['станка', 'станки', 'станков', 'оборудование', 'чпу', 'центр'],
        'оборудование': ['оборудования', 'станок', 'техника', 'машин'],
        'счет': ['счета', 'инвойс', 'платеж'],
        'акт': ['акта', 'акты', 'сверка'],
        'приказ': ['распоряжение'],
        'письмо': ['письма', 'почта', 'сообщение'],
        'архив': ['дело', 'хранение'],
        'просрочка': ['просрочен', 'задержка']
    };
    var STOPWORDS = { 'и': 1, 'в': 1, 'на': 1, 'с': 1, 'по': 1, 'где': 1, 'про': 1, 'для': 1, 'как': 1, 'что': 1, 'у': 1, 'из': 1, 'от': 1, 'до': 1, 'за': 1, 'к': 1, 'или': 1, 'это': 1, 'мой': 1, 'наш': 1 };
    function expandTokens(q) {
        var toks = normRu(q).split(' ').filter(Boolean);
        var out = {};
        var byStem = {};
        Object.keys(SYNONYMS).forEach(function (k) {
            byStem[stemRu(k)] = k;
            SYNONYMS[k].forEach(function (x) { if (!byStem[stemRu(x)]) byStem[stemRu(x)] = k; });
        });
        toks.forEach(function (t) {
            if (STOPWORDS[t]) return;
            var st = stemRu(t);
            if (STOPWORDS[st]) return;
            out[st] = 1;
            (SYNONYMS[t] || SYNONYMS[byStem[st]] || []).forEach(function (s) { out[stemRu(s)] = 1; });
        });
        return Object.keys(out).filter(Boolean);
    }
    /* doc: {name, number, summary, partner, kind}; веса: контрагент 4, название 3, вид 2, содержание 1 */
    function scoreDoc(doc, tokens) {
        var hay = {
            name: normRu(doc.name),
            summary: normRu(doc.summary),
            partner: normRu(doc.partner),
            kind: normRu(doc.kind)
        };
        var num = (doc.number || '').toLowerCase();
        var score = 0, hit = [];
        tokens.forEach(function (t) {
            var w = 0;
            if (hay.partner.indexOf(t) >= 0) w += 4;
            if (hay.name.indexOf(t) >= 0) w += 3;
            if (hay.kind.indexOf(t) >= 0) w += 2;
            if (hay.summary.indexOf(t) >= 0) w += 1;
            if (num.indexOf(t) >= 0) w += 1;
            if (w) { score += w; hit.push(t); }
        });
        return { score: score, hit: hit };
    }
    function semanticSearch(docs, query, opts) {
        opts = opts || {};
        var tokens = expandTokens(query);
        if (!tokens.length) return [];
        var min = opts.minScore || 2;
        var out = (docs || []).map(function (d) {
            var s = scoreDoc(d, tokens);
            return Object.assign({}, d, { score: s.score, hit: s.hit });
        }).filter(function (d) { return d.score >= min; });
        out.sort(function (a, b) { return b.score - a.score || String(b.date || '').localeCompare(String(a.date || '')); });
        if (opts.limit) out = out.slice(0, opts.limit);
        return out;
    }

    /* --- спорные правила (переключатели) --- */
    /* settings: {clerkOnly: bool, autoByDept: bool, crossDept: bool, messenger: bool} */
    function requiredFields(role, settings) {
        var base = ['Вид', 'Название', 'Дата документа', 'Краткое содержание'];
        if (!settings || !settings.clerkOnly || role === 'Делопроизводитель') {
            base = base.concat(['Контрагент', 'Папка', 'Дело', 'Ответственный']);
        }
        return base;
    }
    function missingRequired(values, role, settings) {
        var miss = [];
        requiredFields(role, settings).forEach(function (f) {
            var v = values[f];
            if (v === undefined || v === null || v === '') miss.push(f);
        });
        return miss;
    }
    function autoNumberEnabled(settings) { return !!(settings && settings.autoByDept); }
    function messengerEnabled(settings) { return !settings || settings.messenger !== false; }
    /* роль видит настройки с объяснением: crossDept требует пересборки масок роли */
    function crossDeptNote(settings) {
        return settings && settings.crossDept
            ? 'Видимость между отделами включена: применяется при пересборке масок роли (подключаем за день).'
            : 'Видимость между отделами выключена: каждый отдел видит только свои документы.';
    }

    /* --- журнал --- */
    function logEntry(doc, user, action) {
        return { action: action || 'Просмотр', docId: doc.id, docName: doc.name, who: user.name, login: user.login, when: new Date().toISOString() };
    }

    return {
        utc: utc, iso: iso, addDays: addDays, diffDays: diffDays, todayIso: todayIso, toDmy: toDmy, fromDmy: fromDmy,
        plural: plural, padSeq: padSeq, docNumber: docNumber, nextDocNumber: nextDocNumber, parseDocNumber: parseDocNumber,
        approvalStatus: approvalStatus, overdueSteps: overdueSteps, summaryLine: summaryLine,
        normRu: normRu, stemRu: stemRu, expandTokens: expandTokens, scoreDoc: scoreDoc, semanticSearch: semanticSearch,
        requiredFields: requiredFields, missingRequired: missingRequired,
        autoNumberEnabled: autoNumberEnabled, messengerEnabled: messengerEnabled, crossDeptNote: crossDeptNote,
        logEntry: logEntry, SYNONYMS: SYNONYMS
    };
});
