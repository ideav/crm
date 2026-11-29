/* Органайзер знакомств (ideav/gram-mobile#23): разбор надиктованного и даты. Без DOM и сети —
   работает и в браузере (window.ContactsCore), и в Node (require). Разбор идёт на телефоне,
   поэтому без интернета карточка и обещания тоже заполняются. */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ContactsCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    var DAY = 86400000;
    function pad(n) { return ('0' + n).slice(-2); }
    function iso(d) { return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
    function fromIso(s) { var p = String(s).split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])); }
    function addDays(s, n) { return iso(new Date(fromIso(s).getTime() + n * DAY)); }
    /* 'ДД.ММ.ГГГГ' -> 'ГГГГ-ММ-ДД'; пусто -> '' */
    function toIso(v) {
        if (!v) return '';
        var m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(v);
        return m ? m[3] + '-' + pad(+m[2]) + '-' + pad(+m[1]) : String(v).slice(0, 10);
    }
    function toDmy(s) { if (!s) return ''; var p = s.split('-'); return p[2] + '.' + p[1] + '.' + p[0]; }
    function todayIso(now) {
        var d = now || new Date();
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    }
    var NUM = { 'один': 1, 'одну': 1, 'два': 2, 'две': 2, 'три': 3, 'четыре': 4, 'пять': 5, 'шесть': 6,
        'семь': 7, 'восемь': 8, 'девять': 9, 'десять': 10, 'пару': 2 };
    var WEEKDAY = { 'понедельник': 1, 'вторник': 2, 'сред': 3, 'четверг': 4, 'пятниц': 5, 'суббот': 6, 'воскресень': 0 };
    var MONTH = ['январ', 'феврал', 'март', 'апрел', 'ма', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'];
    function monthIndex(w) {
        for (var i = 0; i < MONTH.length; i++) if (w.indexOf(MONTH[i]) === 0) return i;
        return -1;
    }
    function num(w) { return /^\d+$/.test(w) ? +w : (NUM[w] || 0); }
    /* Срок из фразы относительно today ('ГГГГ-ММ-ДД'). Возвращает { due, match } или null. */
    function findDue(text, today) {
        var t = ' ' + String(text).toLowerCase().replace(/ё/g, 'е') + ' ', m;
        if ((m = /\s(послезавтра)\s/.exec(t))) return { due: addDays(today, 2), match: m[1] };
        if ((m = /\s(завтра)\s/.exec(t))) return { due: addDays(today, 1), match: m[1] };
        if ((m = /\s(сегодня)\s/.exec(t))) return { due: today, match: m[1] };
        if ((m = /\s(через\s+(?:(\d+|[а-я]+)\s+)?(день|дня|дней|неделю|недели|недель|месяц|месяца|месяцев))\s/.exec(t))) {
            var n = m[2] ? num(m[2]) : 1, u = m[3];
            if (n) {
                if (/^д/.test(u)) return { due: addDays(today, n), match: m[1] };
                if (/^н/.test(u)) return { due: addDays(today, 7 * n), match: m[1] };
                var d = fromIso(today); d.setUTCMonth(d.getUTCMonth() + n);
                return { due: iso(d), match: m[1] };
            }
        }
        if ((m = /\s((?:до|к|на)\s+)?(конца\s+недели)\s/.exec(t))) {
            var wd = fromIso(today).getUTCDay();
            return { due: addDays(today, (5 - wd + 7) % 7 || 7), match: m[0].trim() };
        }
        if ((m = /\s((?:до|к|в|во|на)\s+)?(понедельник|вторник|сред[аеуы]|четверг|пятниц[аеуы]|суббот[аеуы]|воскресень[еяю])\s/.exec(t))) {
            var key = Object.keys(WEEKDAY).filter(function (k) { return m[2].indexOf(k) === 0; })[0];
            var cur = fromIso(today).getUTCDay(), want = WEEKDAY[key];
            return { due: addDays(today, (want - cur + 7) % 7 || 7), match: m[0].trim() };
        }
        if ((m = /\s((?:до|к|на)\s+)?(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?\s/.exec(t))) {
            var y = m[4] ? +m[4] : +today.slice(0, 4), s = y + '-' + pad(+m[3]) + '-' + pad(+m[2]);
            if (!m[4] && s < today) s = (y + 1) + s.slice(4);
            return { due: s, match: m[0].trim() };
        }
        if ((m = /\s((?:до|к|на)\s+)?(\d{1,2})\s+([а-я]+)\s/.exec(t))) {
            var mi = monthIndex(m[3]);
            if (mi >= 0 && +m[2] >= 1 && +m[2] <= 31) {
                var yy = +today.slice(0, 4), ss = yy + '-' + pad(mi + 1) + '-' + pad(+m[2]);
                if (ss < today) ss = (yy + 1) + ss.slice(4);
                return { due: ss, match: m[0].trim() };
            }
        }
        return null;
    }
    var PHONE = /(?:\+7|8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}|\+\d[\d\s()-]{8,16}\d/;
    var EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
    var HANDLE = /(?:^|\s)(@[A-Za-z0-9_]{4,32})\b/;
    /* «собака» и «точка» из речи — в e-mail: «ivan собака mail точка ru» */
    function spokenEmail(t) {
        return t.replace(/([A-Za-z0-9._-]+)\s+(?:собака|at)\s+([A-Za-z0-9-]+)\s+(?:точка|dot)\s+([A-Za-z]{2,10})/gi, '$1@$2.$3');
    }
    function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
    function clean(s) { return String(s || '').replace(/\s+/g, ' ').replace(/^[\s,.;:—-]+|[\s,.;:—-]+$/g, ''); }
    /* Кто обещал: 'me' — я обещал, 'them' — мне обещали. */
    var ME = /(?:^|\s)(?:я\s+)?(?:по)?обеща(?:л|ла|ю)\s|(?:^|\s)я\s+(?:должен|должна|пришлю|отправлю|позвоню|наберу|напишу|познакомлю|скину|подготовлю|сделаю)\s|(?:^|\s)(?:мне\s+)?(?:надо|нужно)\s/;
    var THEM = /(?:^|\s)(?:он|она|они|мне)\s+(?:по)?обеща(?:л|ла|ли|ет)\s|(?:^|\s)(?:он|она|они)\s+(?:должен|должна|должны|пришлет|пришлют|отправит|позвонит|напишет|скинет|познакомит|подготовит|сделает)\s|(?:^|\s)(?:обещал|обещала|обещали)\s+мне\s|(?:^|\s)должен\s+мне\s/;
    /* Творительный падеж после «с»: «с Иваном Петровым» -> «Иван Петров». Грубо, но карточку
       человек всё равно смотрит перед сохранением. */
    function nominative(w) {
        var r;
        if ((r = /^(.+(?:ов|ев|ин|ын))ым$/.exec(w))) return r[1];
        if ((r = /^(.+(?:ов|ев|ин|ын))ой$/.exec(w))) return r[1] + 'а';
        if ((r = /^(.+)ием$/.exec(w))) return r[1] + 'ий';
        if ((r = /^(.+[ае])ем$/.exec(w))) return r[1] + 'й';
        if ((r = /^(.+)ом$/.exec(w))) return r[1];
        if ((r = /^(.+)ьей$/.exec(w))) return r[1] + 'ья';
        if ((r = /^(.+)ией$/.exec(w))) return r[1] + 'ия';
        if ((r = /^(.+)ей$/.exec(w))) return r[1] + 'я';
        if ((r = /^(.+)ой$/.exec(w))) return r[1] + 'а';
        return w;
    }
    var W = '[А-ЯЁA-Zа-яёa-z][а-яёa-z-]+';
    function findName(t) {
        var m = new RegExp('(?:зовут|имя|знакомство|это)\\s*:?\\s+(' + W + '(?:\\s+' + W + ')?)', 'i').exec(t);
        if (m) return cutName(m[1]).split(' ').map(cap).join(' ');
        m = new RegExp('познакоми(?:лся|лась|лись)\\s+с[о]?\\s+(' + W + '(?:\\s+' + W + ')?)', 'i').exec(t);
        if (m) return cutName(m[1]).split(' ').map(function (w) { return cap(nominative(w.toLowerCase())); }).join(' ');
        m = /^\s*([А-ЯЁA-Z][а-яёa-z-]+(?:\s+[А-ЯЁA-Z][а-яёa-z-]+)?)(?=\s*(?:,|$|\s+из\s|\s+работает\s))/.exec(t);
        return m ? m[1] : '';
    }
    var STOP = /^(?:из|в|во|на|с|со|он|она|и|а|который|которая|работает|компания|компании|сфера|телефон|почта)$/i;
    function cutName(s) { var p = s.split(/\s+/), r = []; for (var i = 0; i < p.length && !STOP.test(p[i]); i++) r.push(p[i]); return r.join(' '); }
    var ORGW = '[«"]?[A-ZА-ЯЁ0-9][\\wА-Яа-яЁё&.+-]*[»"]?';
    function findOrg(t) {
        var m = /(?:компани[яиюей]|организаци[яиюей]|фирм[аыуе]|банк[аеу]?|студи[яиюей]|агентств[оау])\s+[«"]?([^,.;«»"]+?)[»"]?(?=$|[,.;]|\s+(?:он|она|они|я|и|а|на|сфера|занимается|телефон|почта|обещал|обещала)\s)/i.exec(t);
        if (m) return cap(clean(m[1]));
        m = new RegExp('(?:\\sиз|\\sработает\\s+в)\\s+(' + ORGW + '(?:\\s+' + ORGW + ')*)').exec(' ' + t);
        return m ? clean(m[1].replace(/[«»"]/g, '')) : '';
    }
    function findSphere(t, spheres) {
        var low = ' ' + t.toLowerCase() + ' ';
        for (var i = 0; i < (spheres || []).length; i++) {
            var s = String(spheres[i]).toLowerCase();
            if (s && new RegExp('[\\s(«"]' + s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\\s,.;)»"]').test(low)) return spheres[i];
        }
        var m = /(?:сфера|занимается|из\s+сферы)\s+([^,.;]+)/i.exec(t);
        return m ? clean(m[1]) : '';
    }
    function findEvent(t) {
        var m = /\sна\s+((?:конференци|выставк|форум|митап|встреч|мероприяти|семинар|вебинар|завтрак|ужин|хакатон|выступлени)[а-яё]*(?:\s+[^,.;]+?)?)(?=$|[,.;]|\s+(?:я|он|она|познакомил|зовут|из)\s)/i.exec(' ' + t);
        if (!m) return '';
        var p = clean(m[1]).split(' ');
        p[0] = eventWord(p[0].toLowerCase());
        return cap(p.join(' '));
    }
    /* «на форуме» -> «форум», «на конференции» -> «конференция»: в справочник — именительный падеж. */
    function eventWord(w) {
        var r;
        if ((r = /^(.+)ии$/.exec(w))) return r[1] + (/^мероприят/.test(w) ? 'ие' : 'ия');
        if ((r = /^(выставк|встреч)е$/.exec(w))) return r[1] + 'а';
        if ((r = /^(.+)е$/.exec(w))) return r[1];
        return w;
    }
    /* Слова «кто обещал» в начале обещания убираются: «я обещал прислать КП» -> «Прислать КП». */
    var LEAD = /^(?:(?:а|и|ещё|еще|также)\s+)*(?:(?:я|он|она|они|мне)\s+)?(?:(?:по)?обеща(?:л|ла|ли|ю|ет)\s+)?(?:мне\s+)?(?:(?:надо|нужно)\s+)?/i;
    function promiseText(clause, dueMatch) {
        var s = ' ' + clause + ' ';
        if (dueMatch) s = s.replace(new RegExp('\\s' + dueMatch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=\\s)', 'i'), ' ');
        return cap(clean(clean(s).replace(LEAD, '')));
    }
    /* Разбор надиктованного. opts: { today: 'ГГГГ-ММ-ДД', spheres: [имена] }.
       Возвращает { name, contact, org, sphere, event, promises: [{ text, dir: 'me'|'them', due }] }. */
    function parseDictation(text, opts) {
        opts = opts || {};
        var today = opts.today || todayIso();
        var t = spokenEmail(String(text || '').replace(/ё/g, 'е').replace(/Ё/g, 'Е'));
        var contact = '', m;
        if ((m = PHONE.exec(t)) || (m = EMAIL.exec(t))) contact = m[0].trim();
        else if ((m = HANDLE.exec(t))) contact = m[1];
        if (contact) t = t.replace(contact, ' ');
        /* Речь из распознавания обычно без знаков препинания: режем ещё и перед началом обещания
           («…из Вектора она пришлёт отчёт» -> «…из Вектора» + «она пришлёт отчёт»). */
        var clauses = t.split(/[!?;\n]+|\.(?!\d)|\s+(?=(?:а\s+|и\s+)?(?:я|он|она|они|мне)\s+(?:по)?(?:обеща|должен|должна|должны|пришл|отправ|позвон|набер|напиш|познаком|скин|подготов|сдела|надо|нужно))|,\s*(?=(?:а\s+|и\s+)?(?:я|он|она|они|мне)\s)|\s+(?=(?:а|и)\s+(?:я|он|она|они)\s+(?:по)?обеща)/i);
        var promises = [], info = [];
        clauses.forEach(function (c) {
            c = clean(c);
            if (!c) return;
            var low = ' ' + c.toLowerCase() + ' ';
            var dir = THEM.test(low) ? 'them' : (ME.test(low) ? 'me' : '');
            if (!dir) { info.push(c); return; }
            var d = findDue(c, today);
            var txt = promiseText(c, d && d.match);
            if (txt) promises.push({ text: txt, dir: dir, due: d ? d.due : '' });
        });
        var rest = info.join('. ');
        return {
            name: findName(rest) || findName(t),
            contact: contact,
            org: findOrg(rest),
            sphere: findSphere(rest, opts.spheres),
            event: findEvent(rest),
            promises: promises
        };
    }
    /* Напоминание по умолчанию — за день до срока, но не раньше сегодняшнего дня. */
    function remindDate(due, today) {
        if (!due) return '';
        var r = addDays(due, -1);
        return r < today ? due : r;
    }
    /* Порядок списка долгов: просроченное сверху, потом по сроку, без срока — в конце. */
    function sortPromises(list, today) {
        return list.slice().sort(function (a, b) {
            var ao = a.due && a.due < today ? 0 : 1, bo = b.due && b.due < today ? 0 : 1;
            if (ao !== bo) return ao - bo;
            if (!a.due !== !b.due) return a.due ? -1 : 1;
            return a.due < b.due ? -1 : a.due > b.due ? 1 : 0;
        });
    }
    function newKey() {
        return 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    }
    return {
        toIso: toIso, toDmy: toDmy, todayIso: todayIso, addDays: addDays, findDue: findDue,
        parseDictation: parseDictation, nominative: nominative, remindDate: remindDate,
        sortPromises: sortPromises, newKey: newKey
    };
});
