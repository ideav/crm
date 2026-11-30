// Общие помощники рабочих мест atex (ideav/crm#5800, пакет 1).
//
// Раньше каждый файл рабочего места носил свою копию `el`, `toNumber`, `escapeHtml`,
// `fetchJson` и т. д.: одна и та же функция жила в 4–13 файлах, правка одной копии не
// доходила до остальных. Здесь — ОДНА копия каждой, рабочие места берут её отсюда.
//
// Подключение:
//   • в шаблоне — обычным тегом ДО скрипта рабочего места (оба с `defer`, порядок
//     исполнения = порядок тегов), модуль кладёт себя в `window.AtexCommon`;
//   • в Node (тесты) — `require('./atex-common.js')`; UMD-обёртки рабочих мест делают
//     это сами, тестам с vm-песочницей нужно сначала исполнить этот файл в той же
//     песочнице.
// У рабочего места, которое подключает сторож планшета (pad-guard, `data-pad-app`),
// тег этого модуля стоит перед тегом сторожа: к старту рабочего места модуль уже на месте.
//
// Сюда попадает только то, что было ОДИНАКОВЫМ (или отличалось лишь защитой от пустых
// значений) в нескольких файлах. Функции с другим поведением под тем же именем остаются
// у себя: `toNumber` дашбордов (вырезает всё, кроме цифр), `matchesName` выгрузки (export.js),
// `el` сторожа планшета и поиска по справочнику. `toNumber` подбора упаковки (packaging-size.js)
// совпадает с здешним, но модуль подключает и упаковщик этикеток atex-p2
// (templates/atex-p2/label-packer.html), где этого файла нет, — поэтому своя копия.
//
// Время пультов — только серверное: московские части момента (`mskParts`) и «сейчас»
// сервера (`serverNowMs`, сдвиг по заголовку `Date` ответов). Пояс и часы планшета
// не используются нигде.
//
// Правило: правишь этот файл — поднимай версию во ВСЕХ шаблонах, где он подключён, иначе
// у планшетов окажется смесь старого и нового кода. Сторож — experiments/asset-version-bump.test.js
// (сверка с main: правка внутри ветки, уже поднявшей версию, ему не видна — поднимай на каждую).

(function(root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.AtexCommon = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function() {
    'use strict';

    // ─────────────────────────── Значения ───────────────────────────

    function str(value) { return value == null ? '' : String(value); }

    function trimValue(value) { return str(value).trim(); }

    // Число из ячейки: пробелы (в т.ч. разделители тысяч) убираются, запятая — десятичная.
    // Не число → 0.
    function toNumber(value) {
        if (typeof value === 'number') return isFinite(value) ? value : 0;
        var text = str(value).replace(/\s+/g, '').replace(',', '.');
        var n = parseFloat(text);
        return isFinite(n) ? n : 0;
    }

    function pad2(n) { var s = String(n); return s.length < 2 ? '0' + s : s; }

    function escapeHtml(value) {
        return str(value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    // ─────────────────────────── Даты (время сервера — Москва) ───────────────────────────
    // «Местное» время atex — московское время сервера, не пояс браузера (#5800).

    // dd.mm.yyyy hh:mm московского времени момента (Date или мс).
    function formatDateTimeMinute(date) {
        var p = mskParts(date instanceof Date ? date.getTime() : date);
        return pad2(p.d) + '.' + pad2(p.mo) + '.' + p.y + ' ' + pad2(p.h) + ':' + pad2(p.mi);
    }

    // Московская дата-время → мс; несуществующая дата (31.02) → null.
    function localDateMs(year, month, day, hour, minute, second) {
        var y = Number(year), mo = Number(month), d = Number(day);
        var ms = mskWallToMs(y, mo, d, Number(hour) || 0, Number(minute) || 0, Number(second) || 0);
        if (!isFinite(ms)) return null;
        var p = mskParts(ms);
        if (p.y !== y || p.mo !== mo || p.d !== d) return null;
        return ms;
    }

    // мс → yyyy-mm-dd по Москве
    function localIsoDateFromMs(ms) {
        var p = mskParts(ms);
        return p.y + '-' + pad2(p.mo) + '-' + pad2(p.d);
    }

    // Московская полночь дня момента ms.
    function startOfLocalDayMs(ms) {
        var p = mskParts(ms);
        return mskWallToMs(p.y, p.mo, p.d);
    }

    // Московская полночь дня момента ms, сдвинутого на n календарных дней (n может быть < 0).
    function addLocalDaysMs(ms, n) {
        var p = mskParts(ms);
        return mskWallToMs(p.y, p.mo, p.d + (Number(n) || 0));
    }

    // Ключ московского дня ГГГГММДД.
    function localDayKey(ms) {
        var p = mskParts(ms);
        return p.y * 10000 + p.mo * 100 + p.d;
    }

    // День недели московского дня (0 = Вс … 6 = Сб).
    function localDow(ms) {
        return new Date(Number(ms) + MSK_OFFSET_MS).getUTCDay();
    }

    // ─────────────────────────── Серверное время (Москва) ───────────────────────────
    // Пульты пишут и показывают время сервера, не планшета (#5339 D12, #5800): пояс
    // сервера — Москва, UTC+3 круглый год, поэтому дата и время считаются фиксированным
    // сдвигом от UTC. «Сейчас» — часы устройства плюс сдвиг, измеренный по заголовку
    // `Date` ответов сервера: часы планшетов врут на минуты и часы.

    var MSK_OFFSET_MS = 3 * 3600 * 1000;
    var serverClockOffsetMs = 0;

    function serverNowMs() { return Date.now() + serverClockOffsetMs; }

    // «Сегодня» по умолчанию (фильтр даты) считается при старте, до первого ответа сервера, —
    // по часам устройства. Подписчики узнают, когда часы сервера стали известны, и пересчитывают.
    var serverClockKnown = false;
    var serverClockWaiters = [];
    function onServerClock(cb) {
        if (typeof cb !== 'function') return;
        if (serverClockKnown) { cb(); return; }
        serverClockWaiters.push(cb);
    }

    // Заголовок Date ответа → сдвиг часов устройства. Нет/негодный — сдвиг прежний.
    function noteServerDate(headerValue, deviceMs) {
        var server = Date.parse(str(headerValue));
        if (!isFinite(server)) return false;
        serverClockOffsetMs = server - (deviceMs != null ? deviceMs : Date.now());
        if (!serverClockKnown) {
            serverClockKnown = true;
            var waiters = serverClockWaiters;
            serverClockWaiters = [];
            waiters.forEach(function(cb) {
                try { cb(); } catch (e) { if (typeof console !== 'undefined') console.error(e); }
            });
        }
        return true;
    }

    // Заголовок Date из ответа fetch (если есть) → сдвиг часов.
    function noteResponseDate(response) {
        var h = response && response.headers && typeof response.headers.get === 'function'
            ? response.headers.get('Date') : null;
        return h ? noteServerDate(h, Date.now()) : false;
    }

    // Unix (сек или мс) → мс; 0/мусор → 0.
    function unixToMs(value) {
        var n = toNumber(value);
        if (!n) return 0;
        return n >= 1e12 ? n : n * 1000;
    }

    // Московские «стеночные» части момента ms.
    function mskParts(ms) {
        var d = new Date(Number(ms) + MSK_OFFSET_MS);
        return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(),
            h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds() };
    }

    // Московское «стеночное» время → момент (мс).
    function mskWallToMs(y, mo, d, h, mi, sec) {
        return Date.UTC(y, mo - 1, d, h || 0, mi || 0, sec || 0) - MSK_OFFSET_MS;
    }

    // ─────────────────────────── Метаданные: таблица по имени ───────────────────────────

    // Псевдоним таблицы/колонки из записи метаданных (`alias` или `attrs.alias`).
    function aliasOf(entry) {
        if (!entry) return '';
        if (entry.alias != null && entry.alias !== '') return String(entry.alias);
        if (entry.attrs) {
            try {
                var attrs = typeof entry.attrs === 'string' ? JSON.parse(entry.attrs) : entry.attrs;
                if (attrs && attrs.alias != null) return String(attrs.alias);
            } catch (e) { /* attrs не JSON — псевдонима нет */ }
        }
        return '';
    }

    // Запись совпадает с именем по значению или псевдониму, без учёта регистра и пробелов по краям.
    function matchesName(entry, name) {
        if (!entry) return false;
        var target = str(name).trim().toLowerCase();
        if (target === '') return false;
        if (str(entry.val).trim().toLowerCase() === target) return true;
        return aliasOf(entry).trim().toLowerCase() === target;
    }

    // Первая запись списка с одним из имён (`name` — строка или массив синонимов).
    function tableByName(list, name) {
        var arr = Array.isArray(list) ? list : (list == null ? [] : [list]);
        var names = Array.isArray(name) ? name : [name];
        for (var i = 0; i < arr.length; i++) {
            for (var j = 0; j < names.length; j++) {
                if (matchesName(arr[i], names[j])) return arr[i];
            }
        }
        return null;
    }

    // ─────────────────────────── Браузер: DOM и запросы ───────────────────────────
    // `document`, `fetch`, `window` берутся в момент вызова: в Node модуль грузится без них.

    // el('div', { class: 'x', text: '…', html: '…', dataset: {…}, title: '…' }, [детей])
    // Атрибут со значением null/undefined не ставится: setAttribute('disabled', undefined)
    // дал бы disabled="undefined" и заблокировал элемент (#3553).
    function el(tag, attrs, children) {
        var node = document.createElement(tag);
        if (attrs) Object.keys(attrs).forEach(function(k) {
            if (attrs[k] == null) return;
            if (k === 'class') node.className = attrs[k];
            else if (k === 'text') node.textContent = attrs[k];
            else if (k === 'html') node.innerHTML = attrs[k];
            else if (k === 'dataset') Object.keys(attrs[k]).forEach(function(d) { node.dataset[d] = attrs[k][d]; });
            else node.setAttribute(k, attrs[k]);
        });
        (children || []).forEach(function(c) {
            if (c == null) return;
            node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
        });
        return node;
    }

    // Токен xsrf страницы: window.xsrf, иначе глобальный xsrf из шаблона, иначе ''.
    function getXsrf() {
        return typeof window !== 'undefined' && window.xsrf
            ? window.xsrf
            : (typeof xsrf !== 'undefined' ? xsrf : '');
    }

    // GET/POST с разбором JSON: не JSON → ошибка; HTTP не 2xx → «HTTP <код>»;
    // { error } / { err } в ответе → ошибка с этим текстом.
    function fetchJson(url, options) {
        return fetch(url, options || { credentials: 'same-origin' }).then(function(response) {
            noteResponseDate(response);
            return response.text().then(function(text) {
                var data = null;
                if (text) {
                    try {
                        data = JSON.parse(text);
                    } catch (err) {
                        throw new Error('Сервер вернул ответ не в формате JSON');
                    }
                }
                if (!response.ok) {
                    throw new Error('HTTP ' + response.status);
                }
                if (data && typeof data === 'object' && (data.error || data.err)) {
                    throw new Error(String(data.error || data.err));
                }
                return data;
            });
        });
    }

    function postForm(url, body) {
        return fetchJson(url, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body
        });
    }

    return {
        str: str,
        trimValue: trimValue,
        toNumber: toNumber,
        pad2: pad2,
        escapeHtml: escapeHtml,
        formatDateTimeMinute: formatDateTimeMinute,
        localDateMs: localDateMs,
        localIsoDateFromMs: localIsoDateFromMs,
        startOfLocalDayMs: startOfLocalDayMs,
        addLocalDaysMs: addLocalDaysMs,
        localDayKey: localDayKey,
        localDow: localDow,
        MSK_OFFSET_MS: MSK_OFFSET_MS,
        serverNowMs: serverNowMs,
        noteServerDate: noteServerDate,
        onServerClock: onServerClock,
        noteResponseDate: noteResponseDate,
        unixToMs: unixToMs,
        mskParts: mskParts,
        mskWallToMs: mskWallToMs,
        aliasOf: aliasOf,
        matchesName: matchesName,
        tableByName: tableByName,
        el: el,
        getXsrf: getXsrf,
        fetchJson: fetchJson,
        postForm: postForm
    };
});
