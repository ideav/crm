/* Разнесение банковских выписок: чистые функции (разбор файла 1CClientBankExchange, правила с приоритетом, подсказки по похожим платежам, платёж без договора). Без DOM и сети: работает и в браузере, и в Node. */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.BankCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    var OK_STATUS = { 'Согласован': 1, 'Подписан': 1 };
    var CONF = { 'Высокая': 95, 'Средняя': 70 };

    function num(v) { var n = parseFloat(String(v === undefined || v === null ? '' : v).replace(',', '.').replace(/\s/g, '')); return isNaN(n) ? 0 : n; }
    function pad(n) { return ('0' + n).slice(-2); }
    /* Дата - номер дня от 1970-01-01 (UTC). */
    function fromIso(s) { var p = s.split('-'); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000); }
    function parseD(s) {
        if (s === undefined || s === null || s === '') return null;
        s = String(s).trim(); var m;
        if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(s))) return fromIso(m[3] + '-' + m[2] + '-' + m[1]);
        if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s))) return fromIso(m[1] + '-' + m[2] + '-' + m[3]);
        if ((m = /^(\d{4})(\d{2})(\d{2})$/.exec(s))) return fromIso(m[1] + '-' + m[2] + '-' + m[3]);
        return null;
    }
    function isoOf(d) { var x = new Date(d * 86400000); return x.getUTCFullYear() + '-' + pad(x.getUTCMonth() + 1) + '-' + pad(x.getUTCDate()); }
    function fmtD(d) { if (d === null || d === undefined) return ''; var x = new Date(d * 86400000); return pad(x.getUTCDate()) + '.' + pad(x.getUTCMonth() + 1) + '.' + x.getUTCFullYear(); }
    function fmtDM(d) { return d === null || d === undefined ? '' : fmtD(d).slice(0, 5); }
    function monthOf(d) { return isoOf(d).slice(0, 7); }
    var MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
    function monthName(ym) { var p = ym.split('-'); return MONTHS[+p[1] - 1] + ' ' + p[0]; }
    function plural(n, a, b, c) { var m = Math.abs(n) % 100, k = m % 10; return n + ' ' + (m > 10 && m < 20 ? c : k === 1 ? a : k >= 2 && k <= 4 ? b : c); }
    function money(n) { var s = Math.round(num(n) * 100) / 100, neg = s < 0; s = Math.abs(s); var p = s.toFixed(2).split('.'); var i = p[0].replace(/\B(?=(\d{3})+(?!\d))/g, ' '); return (neg ? '-' : '') + i + (p[1] === '00' ? '' : ',' + p[1]); }
    function normName(s) { return String(s || '').toLowerCase().replace(/[«»"'.,]/g, ' ').replace(/(^|[^а-яёa-z0-9])(ооо|ао|зао|пао|ип)(?=[^а-яёa-z0-9]|$)/g, ' ').replace(/[^a-zа-яё0-9]+/g, ''); }

    /* ---------- разбор файла 1CClientBankExchange ---------- */
    /* Возвращает {account, docs[], errors[]}. Направление - по расчётному счёту из заголовка: наш счёт получатель = поступление. */
    function parseClientBank(text) {
        var res = { account: '', docs: [], errors: [] };
        var lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/), cur = null, head = {};
        if (!/^1CClientBankExchange/i.test((lines[0] || '').trim())) { res.errors.push('Файл не похож на обмен с клиент-банком: первая строка должна быть 1CClientBankExchange'); return res; }
        lines.forEach(function (ln, i) {
            var p = ln.indexOf('='), k = (p < 0 ? ln : ln.slice(0, p)).trim(), v = p < 0 ? '' : ln.slice(p + 1).trim();
            if (k === 'СекцияДокумент') { cur = { _line: i + 1 }; return; }
            if (k === 'КонецДокумента') { if (cur) { res.docs.push(cur); } cur = null; return; }
            if (cur) cur[k] = v; else if (k) head[k] = v;
        });
        res.account = head['РасчСчет'] || '';
        res.docs = res.docs.map(function (d, i) {
            var incoming = res.account && d['ПолучательСчет'] === res.account || (!res.account && !!d['ДатаПоступило']);
            var date = parseD(d['ДатаПоступило'] || d['ДатаСписано'] || d['Дата']);
            var o = { num: d['Номер'] || '', date: date, sum: num(d['Сумма']), dir: incoming ? 'Поступление' : 'Списание',
                cpName: (incoming ? d['Плательщик1'] || d['Плательщик'] : d['Получатель1'] || d['Получатель']) || '', cpInn: (incoming ? d['ПлательщикИНН'] : d['ПолучательИНН']) || '',
                cpKpp: (incoming ? d['ПлательщикКПП'] : d['ПолучательКПП']) || '', cpAcc: (incoming ? d['ПлательщикСчет'] : d['ПолучательСчет']) || '', purpose: d['НазначениеПлатежа'] || '' };
            if (!date || !(o.sum > 0)) res.errors.push('Документ ' + (i + 1) + ' (строка ' + d._line + '): нет даты или суммы');
            return o;
        }).filter(function (o) { return o.date && o.sum > 0; });
        return res;
    }
    /* Обратная операция: документы -> текст файла (для демо-файла и проверок). */
    function buildClientBank(account, docs) {
        var out = ['1CClientBankExchange', 'ВерсияФормата=1.03', 'Кодировка=Windows', 'Отправитель=Банк-клиент', 'РасчСчет=' + account];
        docs.forEach(function (d) {
            var inc = d.dir === 'Поступление', me = 'ООО Восток-Опт', other = d.cpName;
            out.push('СекцияДокумент=Платежное поручение', 'Номер=' + d.num, 'Дата=' + fmtD(d.date), 'Сумма=' + d.sum.toFixed(2),
                'ПлательщикСчет=' + (inc ? d.cpAcc : account), 'Плательщик=' + (inc ? other : me), 'ПлательщикИНН=' + (inc ? d.cpInn : d.myInn || '5003004417'), 'ПлательщикКПП=' + (inc ? d.cpKpp : '500301001'),
                'ПолучательСчет=' + (inc ? account : d.cpAcc), 'Получатель=' + (inc ? me : other), 'ПолучательИНН=' + (inc ? d.myInn || '5003004417' : d.cpInn), 'ПолучательКПП=' + (inc ? '500301001' : d.cpKpp),
                (inc ? 'ДатаПоступило=' : 'ДатаСписано=') + fmtD(d.date), 'НазначениеПлатежа=' + d.purpose, 'КонецДокумента');
        });
        out.push('КонецФайла'); return out.join('\r\n');
    }

    /* ---------- признаки платежа ---------- */
    var CNO = /[А-ЯA-Z]{1,3}-\d{2,4}(?:[-\/]\d{1,4})*/g;
    /* Номер договора из назначения платежа: «по договору Д-2026-041», «дог. К-2026-031 от…». */
    function extractContractNo(text) {
        var t = String(text || ''), m = /(?:договор[а-яё]*|дог\.?)\s*(?:№|N|no)?\s*([А-ЯA-Z]{1,3}-\d{2,4}(?:[-\/]\d{1,4})*)/i.exec(t);
        if (m) return m[1].toUpperCase();
        var all = t.match(CNO); return all && all.length === 1 ? all[0].toUpperCase() : '';
    }
    /* Номера счетов списком: «по счетам №2231, 2236 и 2240» -> три номера. */
    function extractInvoices(text) {
        var m = /сч[её]т[а-яё]*\s*(?:№|N)?\s*(\d[\d,\sи]*)/i.exec(String(text || '')); if (!m) return [];
        return (m[1].match(/\d{2,}/g) || []);
    }
    /* Физлицо: ИНН из 12 цифр без «ИП» в имени. */
    function isPerson(cpName, cpInn) { return String(cpInn || '').length === 12 && !/(^|\s)(ип|индивидуальный)(\s|$)/i.test(cpName || ''); }
    var STOP = { 'опл': 1, 'дог': 1, 'счё': 1, 'пре': 1, 'вре': 1, 'нал': 1 };
    function words(s) { return String(s || '').toLowerCase().replace(/[^а-яa-z0-9]+/g, ' ').split(' ').filter(function (w) { return w.length > 3 && !STOP[w.slice(0, 3)]; }).map(function (w) { return w.slice(0, 3); }); }
    /* Похожий платёж из истории: пересечение слов назначения, не меньше 0,34 от меньшего набора. */
    function similar(doc, history) {
        var w = words(doc.purpose), best = null, bs = 0; if (!w.length) return null;
        (history || []).forEach(function (h) {
            if (!h.dds || h.dir !== doc.dir) return;
            var hw = words(h.purpose), common = 0; w.forEach(function (x) { if (hw.indexOf(x) >= 0) common++; });
            var sc = common / Math.min(w.length, hw.length || 1);
            if (common >= 2 && sc > bs) { bs = sc; best = h; }
        });
        return bs >= 0.34 ? { row: best, score: bs } : null;
    }

    /* ---------- правила ---------- */
    /* Правило: {id, name, prio, inn, words[], dir, kind, cp, contract, fromText, dds, conf, on}. Условия - все заданные сразу. */
    function ruleMatches(r, doc) {
        if (!r.on) return false;
        if (r.dir && r.dir !== 'любое' && r.dir !== doc.dir) return false;
        if (r.inn && r.inn !== String(doc.cpInn || '')) return false;
        if (r.words && r.words.length) { var t = String(doc.purpose || '').toLowerCase(); if (!r.words.some(function (w) { return t.indexOf(w) >= 0; })) return false; }
        return !!(r.inn || (r.words && r.words.length));
    }
    function sortedRules(rules) { return (rules || []).slice().sort(function (a, b) { return a.prio - b.prio || String(a.id).localeCompare(String(b.id)); }); }
    function firstRule(rules, doc) { var s = sortedRules(rules); for (var i = 0; i < s.length; i++) if (ruleMatches(s[i], doc)) return s[i]; return null; }
    /* Приоритет нового правила: чем больше условий, тем раньше проверяется. */
    function newRulePrio(r) { var c = (r.inn ? 1 : 0) + (r.words && r.words.length ? 1 : 0); return c >= 2 ? 30 : r.inn ? 40 : 60; }

    /* ---------- разнесение строки ---------- */
    /* ctx: {rules, cps[{name,inn,kpp}], contracts[{num,cp,status}], ddsBy{имя:{need}}, history[{purpose,dir,dds,cp,contract,date}], params{threshold, block}}. */
    function classify(doc, ctx) {
        var P = ctx.params || {}, thr = P.threshold === undefined ? 80 : P.threshold, block = P.block === undefined ? 1 : P.block;
        var cpByInn = {}; (ctx.cps || []).forEach(function (c) { if (!cpByInn[c.inn]) cpByInn[c.inn] = c; });
        var cpByNorm = {}; (ctx.cps || []).forEach(function (c) { cpByNorm[normName(c.name)] = c; });
        var res = { status: 'Не найдено', cp: '', contract: '', dds: '', ruleId: '', conf: 0, hint: '', reason: '', block: '', person: isPerson(doc.cpName, doc.cpInn) };
        var rule = firstRule(ctx.rules, doc), cp = cpByInn[doc.cpInn] || null, sim = similar(doc, ctx.history);
        if (rule && rule.kind === 'Внутренний') { res.status = 'Исключено'; res.ruleId = rule.id; res.hint = 'Внутренний перевод между своими счетами: в разнесение не идёт'; res.conf = 100; return res; }
        if (rule && rule.kind === 'Физлица') {
            res.status = 'Разнесено автоматом'; res.ruleId = rule.id; res.dds = rule.dds; res.conf = CONF[rule.conf] || 95;
            res.hint = 'Платёж физлица: контрагент в справочнике не создаётся'; return res;
        }
        var contracts = ctx.contracts || [];
        if (rule) {
            res.ruleId = rule.id; res.dds = rule.dds; res.conf = CONF[rule.conf] || 70; res.cp = rule.cp || (cp && cp.name) || '';
            if (rule.contract) res.contract = rule.contract;
            else if (rule.fromText) {
                var no = extractContractNo(doc.purpose), cc = contracts.filter(function (c) { return c.num === no && (!res.cp || c.cp === res.cp); })[0];
                if (cc) res.contract = cc.num;
                else { res.conf = Math.min(res.conf, 60); res.reason = 'Договор не найден в назначении'; res.hint = no ? 'Договор ' + no + ' из назначения не найден в реестре' : 'В назначении нет номера договора'; }
            }
            var inv = extractInvoices(doc.purpose); if (inv.length > 1) { res.conf = Math.min(res.conf, 65); res.reason = 'Несколько счетов в одном платеже'; res.hint = 'Платёж на несколько счетов (' + inv.join(', ') + '): разбивка по счетам - по запросу'; }
        } else {
            res.conf = 0;
            if (cp) {
                res.cp = cp.name; res.conf += 30; res.hint = 'Контрагент найден по ИНН'; res.reason = 'Нет правила для контрагента';
                var twin = (ctx.cps || []).filter(function (c) { return c !== cp && normName(c.name) === normName(cp.name); })[0];
                if (twin) { res.reason = 'Дубль контрагента'; res.conf -= 10; res.hint += '. В справочнике есть «' + twin.name + '» (ИНН ' + twin.inn + '): возможный дубль контрагента'; }
            }
            else if (cpByNorm[normName(doc.cpName)]) { var nc = cpByNorm[normName(doc.cpName)]; res.cp = nc.name; res.reason = 'Дубль контрагента'; res.conf += 20; res.hint = 'ИНН ' + (doc.cpInn || 'не указан') + ' отличается от справочника (' + nc.inn + '): возможный дубль контрагента'; }
            if (res.cp) {
                var no2 = extractContractNo(doc.purpose), mine = contracts.filter(function (c) { return c.cp === res.cp; }), pick = mine.filter(function (c) { return c.num === no2; })[0];
                if (!pick) { var live = mine.filter(function (c) { return OK_STATUS[c.status]; }); if (live.length === 1) pick = live[0]; }
                if (pick) { res.contract = pick.num; res.conf += 25; }
                var hist = (ctx.history || []).filter(function (h) { return h.cp === res.cp && h.dds; }), cnt = {}, top = '';
                hist.forEach(function (h) { cnt[h.dds] = (cnt[h.dds] || 0) + 1; if (!top || cnt[h.dds] > cnt[top]) top = h.dds; });
                if (top) { res.dds = top; res.conf += 25; res.hint += (res.hint ? '. ' : '') + 'Статья «' + top + '» по ' + plural(hist.length, 'прошлому платежу', 'прошлым платежам', 'прошлым платежам'); }
            }
            if (!res.cp) res.reason = 'Контрагента нет в справочнике';
            if (!res.cp && sim) { res.dds = sim.row.dds; res.cp = ''; res.conf = 20; res.hint = 'Похожий платёж ' + fmtDM(sim.row.date) + ': ' + (sim.row.cp || 'без контрагента') + ', «' + sim.row.dds + '». Контрагента с таким ИНН нет в справочнике'; }
            if (!res.cp && !sim) res.hint = 'Контрагента с таким ИНН нет в справочнике, похожих платежей нет';
            res.status = res.cp ? 'Проверить' : 'Не найдено';
            if (res.person) { res.status = 'Не найдено'; res.reason = 'Платёж физлица без правила'; res.hint = 'Платёж физлица без правила: решите, создавать ли контрагента'; }
        }
        var d = ctx.ddsBy && ctx.ddsBy[res.dds], need = d ? d.need : false;
        if (rule) { res.status = res.conf >= thr ? 'Разнесено автоматом' : 'Проверить'; if (res.status === 'Проверить' && !res.reason) res.reason = 'Низкая уверенность правила'; }
        if (need && !res.contract && res.status !== 'Не найдено') {
            res.status = 'Проверить'; res.block = 'Платёж без договора'; res.reason = 'Платёж без договора'; res.hint = (res.hint ? res.hint + '. ' : '') + 'Нужен договор: статья «' + res.dds + '» требует основания';
        }
        if (res.contract && block && doc.dir === 'Списание') {
            var c2 = contracts.filter(function (c) { return c.num === res.contract; })[0];
            if (c2 && !OK_STATUS[c2.status]) { res.status = 'Заблокировано'; res.reason = 'Договор не согласован'; res.block = 'Договор ' + c2.num + ' - «' + c2.status + '»'; res.hint = 'Платёж по договору, который не согласован: оплата остановлена до согласования'; }
        }
        return res;
    }
    return { OK_STATUS: OK_STATUS, num: num, parseD: parseD, fmtD: fmtD, fmtDM: fmtDM, isoOf: isoOf, fromIso: fromIso, monthOf: monthOf, monthName: monthName, plural: plural, money: money, normName: normName,
        parseClientBank: parseClientBank, buildClientBank: buildClientBank, extractContractNo: extractContractNo, extractInvoices: extractInvoices, isPerson: isPerson, similar: similar,
        ruleMatches: ruleMatches, sortedRules: sortedRules, firstRule: firstRule, newRulePrio: newRulePrio, classify: classify };
});
