/* Органайзер знакомств (ideav/gram-mobile#23): мобильный экран базы contacts.
   Ввод знакомства в три поля, голосовой ввод с проверкой перед сохранением, обещания
   «я должен / мне должны», очередь без сети. Разбор речи — ContactsCore (contacts-core.js). */
(function () {
    'use strict';
    var C = window.ContactsCore;
    var root = document.getElementById('co-app');
    if (!root || !C) return;
    var DB = root.getAttribute('data-db');
    var xsrf = root.getAttribute('data-xsrf');
    var LS = 'co.' + DB + '.';

    /* ---------- хранилище на телефоне ---------- */
    function load(k, def) { try { var v = localStorage.getItem(LS + k); return v ? JSON.parse(v) : def; } catch (e) { return def; } }
    function save(k, v) { try { localStorage.setItem(LS + k, JSON.stringify(v)); } catch (e) { /* место кончилось — работаем из памяти */ } }

    /* ---------- API платформы (сессия — cookie, запись — с _xsrf) ---------- */
    function get(p) {
        return fetch('/' + DB + '/' + p, { credentials: 'same-origin' }).then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.json();
        });
    }
    function refreshXsrf() {
        return get('xsrf?JSON').then(function (j) { if (j && j._xsrf) xsrf = j._xsrf; });
    }
    function post(p, fields, retried) {
        var fd = new FormData();
        fd.append('_xsrf', xsrf);
        Object.keys(fields || {}).forEach(function (k) { if (fields[k] !== undefined && fields[k] !== null) fd.append(k, fields[k]); });
        return fetch('/' + DB + '/' + p + (p.indexOf('?') < 0 ? '?JSON=1' : '&JSON=1'), { method: 'POST', body: fd, credentials: 'same-origin' })
            .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
            .then(function (t) {
                var j; try { j = JSON.parse(t); } catch (e) { throw new Error(t.slice(0, 200) || 'пустой ответ'); }
                var err = Array.isArray(j) && j[0] && j[0].error;
                if (err && !retried && /xsrf|токен/i.test(err)) return refreshXsrf().then(function () { return post(p, fields, true); });
                if (err) throw new Error(err);
                return j;
            });
    }

    /* ---------- схема: id таблиц и полей по именам (кэш — для работы без сети) ---------- */
    var NAMES = {
        Знакомство: ['Контакт', 'Организация', 'Сфера', 'Мероприятие', 'Примечание', 'Надиктовано', 'Ключ записи'],
        Обещание: ['Направление', 'Срок', 'Напомнить', 'Сделано'],
        Мероприятие: ['Дата', 'Место'], Сфера: [], Направление: []
    };
    var S = load('schema', null);
    function loadSchema() {
        return get('metadata?JSON=1').then(function (list) {
            var s = { t: {}, f: {} };
            (Array.isArray(list) ? list : []).forEach(function (t) {
                if (!NAMES[t.val]) return;
                s.t[t.val] = t.id;
                s.f[t.val] = {};
                (t.reqs || []).forEach(function (r) { s.f[t.val][r.val] = r.id; });
            });
            Object.keys(NAMES).forEach(function (n) {
                if (!s.t[n]) throw new Error('В базе нет таблицы «' + n + '»');
                NAMES[n].forEach(function (f) { if (!s.f[n][f]) throw new Error('Нет поля «' + f + '» в «' + n + '»'); });
            });
            S = s; save('schema', s);
            return s;
        });
    }
    function fid(t, f) { return 't' + S.f[t][f]; }
    function tid(t) { return S.t[t]; }

    /* ---------- данные: справочники, люди, обещания (кэш для просмотра без сети) ---------- */
    var D = load('data', { spheres: [], dirs: {}, events: [], people: [], promises: [], at: '' });
    function rows(table, extra) { return get('object/' + tid(table) + '/?JSON_OBJ&NAMED&LIMIT=0,2000' + (extra || '')); }
    function v(x) { return x && typeof x === 'object' ? x.val : (x || ''); }
    function loadData() {
        return Promise.all([rows('Сфера'), rows('Направление'), rows('Мероприятие'), rows('Знакомство'), get('report/Обещания?JSON_KV')])
            .then(function (r) {
                D.spheres = r[0].map(function (x) { return { id: x.id, name: x['Сфера'] }; });
                D.dirs = {};
                r[1].forEach(function (x) { D.dirs[/^я/i.test(x['Направление']) ? 'me' : 'them'] = x.id; });
                D.events = r[2].map(function (x) { return { id: x.id, name: x['Мероприятие'], date: C.toIso(x['Дата']) }; });
                D.people = r[3].map(function (x) {
                    return { id: x.id, name: x['Знакомство'], contact: x['Контакт'], org: x['Организация'],
                        sphere: v(x['Сфера']), event: v(x['Мероприятие']), note: x['Примечание'], key: x['Ключ записи'] };
                });
                D.promises = (Array.isArray(r[4]) ? r[4] : []).map(function (x) {
                    return { id: x.pid, text: x['Обещание'], dir: /^я/i.test(x['Направление']) ? 'me' : 'them',
                        due: C.toIso(x['Срок']), remind: C.toIso(x['Напомнить']), done: x['Сделано'] === '1',
                        zid: x.zid, who: x['Знакомство'], contact: x['Контакт'], org: x['Организация'] };
                });
                D.at = new Date().toISOString();
                save('data', D);
            });
    }

    /* ---------- очередь: всё записанное сначала ложится сюда, потом уходит на сервер ---------- */
    var Q = load('queue', []);
    function enqueue(item) { Q.push(item); save('queue', Q); render(); flush(); }
    function sameName(a, b) { return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase(); }
    function lookupId(list, name, create) {
        if (!name) return Promise.resolve('');
        var hit = list.filter(function (x) { return sameName(x.name, name); })[0];
        if (hit) return Promise.resolve(hit.id);
        return create().then(function (j) { list.push({ id: j.obj, name: name }); return j.obj; });
    }
    function pushContact(it) {
        var step = Promise.resolve();
        if (!it.zid) step = rows('Знакомство', '&F_' + S.f['Знакомство']['Ключ записи'] + '=' + encodeURIComponent(it.key))
            .then(function (found) {
                if (found.length) { it.zid = found[0].id; return; }
                return Promise.all([
                    lookupId(D.spheres, it.sphere, function () {
                        var f = { up: 1 }; f['t' + tid('Сфера')] = it.sphere; return post('_m_new/' + tid('Сфера'), f);
                    }),
                    lookupId(D.events, it.event, function () {
                        var f = { up: 1 }; f['t' + tid('Мероприятие')] = it.event; f[fid('Мероприятие', 'Дата')] = C.toDmy(it.date);
                        return post('_m_new/' + tid('Мероприятие'), f);
                    })
                ]).then(function (ids) {
                    var f = { up: 1 };
                    f['t' + tid('Знакомство')] = it.name || it.contact || 'Без имени';
                    f[fid('Знакомство', 'Контакт')] = it.contact;
                    f[fid('Знакомство', 'Организация')] = it.org;
                    if (ids[0]) f[fid('Знакомство', 'Сфера')] = ids[0];
                    if (ids[1]) f[fid('Знакомство', 'Мероприятие')] = ids[1];
                    f[fid('Знакомство', 'Примечание')] = it.note;
                    f[fid('Знакомство', 'Надиктовано')] = it.dictation;
                    f[fid('Знакомство', 'Ключ записи')] = it.key;
                    return post('_m_new/' + tid('Знакомство'), f).then(function (j) { it.zid = j.obj; });
                });
            });
        return step.then(function () {
            save('queue', Q);
            return it.promises.reduce(function (p, pr) {
                return p.then(function () { return pr.sent ? null : pushPromise(it.zid, pr); });
            }, Promise.resolve());
        });
    }
    function pushPromise(zid, pr) {
        var f = { up: zid };
        f['t' + tid('Обещание')] = pr.text;
        f[fid('Обещание', 'Направление')] = D.dirs[pr.dir];
        if (pr.due) f[fid('Обещание', 'Срок')] = C.toDmy(pr.due);
        if (pr.remind) f[fid('Обещание', 'Напомнить')] = C.toDmy(pr.remind);
        f[fid('Обещание', 'Сделано')] = -1;
        return post('_m_new/' + tid('Обещание'), f).then(function () { pr.sent = true; save('queue', Q); });
    }
    function pushDone(it) {
        var f = {}; f[fid('Обещание', 'Сделано')] = it.val;
        return post('_m_set/' + it.pid, f);
    }
    var flushing = null, lastError = '';
    function flush() {
        if (flushing || !Q.length || !navigator.onLine) return flushing || Promise.resolve();
        flushing = (S ? Promise.resolve(S) : loadSchema()).then(function () {
            return D.dirs.me ? null : loadData();
        }).then(function () {
            return Q.slice().reduce(function (p, it) {
                return p.then(function () {
                    return (it.op === 'done' ? pushDone(it) : pushContact(it)).then(function () {
                        Q.splice(Q.indexOf(it), 1); save('queue', Q);
                    });
                });
            }, Promise.resolve());
        }).then(function () { lastError = ''; return loadData(); })
          .catch(function (e) { lastError = e.message || String(e); })
          .then(function () { flushing = null; render(); });
        render();
        return flushing;
    }

    /* ---------- интерфейс ---------- */
    function esc(s) { return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
    function $(sel, el) { return (el || root).querySelector(sel); }
    var tab = load('tab', 'new');
    var TABS = [['new', 'Новое'], ['me', 'Я должен'], ['them', 'Мне должны'], ['people', 'Люди']];
    root.innerHTML =
        '<header class="co-top"><b>Знакомства</b><span class="co-status" id="co-status"></span></header>' +
        '<main class="co-main" id="co-main"></main>' +
        '<nav class="co-tabs" id="co-tabs">' + TABS.map(function (t) {
            return '<button type="button" data-tab="' + t[0] + '">' + t[1] + '<i></i></button>';
        }).join('') + '</nav>';
    $('#co-tabs').addEventListener('click', function (e) {
        var b = e.target.closest('button[data-tab]');
        if (b) { tab = b.getAttribute('data-tab'); save('tab', tab); show(); }
    });
    function renderStatus() {
        var st = $('#co-status'), n = Q.length;
        var txt = !navigator.onLine ? 'нет сети' + (n ? ' · в очереди ' + n : '')
            : flushing ? 'отправляю ' + n : lastError ? 'ошибка: ' + lastError : n ? 'в очереди ' + n : '';
        st.textContent = txt;
        st.className = 'co-status' + (lastError ? ' co-err' : !navigator.onLine || n ? ' co-warn' : '');
        var today = C.todayIso();
        ['me', 'them'].forEach(function (d) {
            var due = openList(d).filter(function (p) { return (p.remind && p.remind <= today) || (p.due && p.due <= today); }).length;
            $('#co-tabs [data-tab="' + d + '"] i').textContent = due ? due : '';
        });
        Array.prototype.forEach.call(root.querySelectorAll('#co-tabs button'), function (b) {
            b.classList.toggle('on', b.getAttribute('data-tab') === tab);
        });
    }
    /* Обещания с сервера плюс ещё не отправленные из очереди — чтобы записанное без сети было видно сразу. */
    function openList(dir) {
        var list = D.promises.filter(function (p) { return p.dir === dir && !p.done; });
        var doneIds = Q.filter(function (it) { return it.op === 'done' && it.val === 1; }).map(function (it) { return String(it.pid); });
        list = list.filter(function (p) { return doneIds.indexOf(String(p.id)) < 0; });
        Q.forEach(function (it) {
            if (it.op !== 'contact') return;
            it.promises.forEach(function (p) {
                if (p.dir === dir && !p.sent)
                    list.push({ id: '', text: p.text, dir: p.dir, due: p.due, remind: p.remind, who: it.name, contact: it.contact, org: it.org, queued: true });
            });
        });
        return C.sortPromises(list, C.todayIso());
    }
    function contactLink(c) {
        if (!c) return '';
        var href = /@.+\./.test(c) ? 'mailto:' + c : /^@/.test(c) ? 'https://t.me/' + c.slice(1) : /\d{5,}/.test(c.replace(/\D/g, '')) ? 'tel:' + c.replace(/[^\d+]/g, '') : '';
        return href ? '<a class="co-link" href="' + esc(href) + '">' + esc(c) + '</a>' : esc(c);
    }
    function promiseCard(p) {
        var today = C.todayIso(), late = p.due && p.due < today;
        return '<div class="co-card' + (late ? ' co-late' : '') + '">' +
            (p.id ? '<label class="co-check"><input type="checkbox" data-done="' + esc(p.id) + '"><span></span></label>' : '<span class="co-q" title="ждёт отправки">⏳</span>') +
            '<div class="co-body"><div class="co-text">' + esc(p.text) + '</div>' +
            '<div class="co-meta">' + esc(p.who) + (p.org ? ' · ' + esc(p.org) : '') + (p.contact ? ' · ' + contactLink(p.contact) : '') + '</div></div>' +
            '<div class="co-due">' + (p.due ? (late ? 'просрочено<br>' : '') + esc(C.toDmy(p.due).slice(0, 5)) : '') + '</div></div>';
    }
    function renderList(dir) {
        var list = openList(dir);
        $('#co-main').innerHTML = '<h2>' + (dir === 'me' ? 'Кому я что должен' : 'Кто что должен мне') + '</h2>' +
            (list.length ? list.map(promiseCard).join('') : '<p class="co-empty">Пусто. Обещания появляются из карточки знакомства.</p>');
    }
    root.addEventListener('change', function (e) {
        var id = e.target.getAttribute && e.target.getAttribute('data-done');
        if (id) enqueue({ op: 'done', pid: id, val: 1 });
    });

    /* ---------- новое знакомство ---------- */
    function blank() {
        return { name: '', contact: '', org: '', sphere: '', event: load('event', ''), note: '', dictation: '', promises: [] };
    }
    var F = load('draft', null) || blank();
    function keepDraft() { save('draft', F); }
    function promiseRow(p, i) {
        return '<div class="co-prow" data-i="' + i + '">' +
            '<button type="button" class="co-dir" data-act="dir">' + (p.dir === 'me' ? 'Я обещал' : 'Мне обещали') + '</button>' +
            '<input data-p="text" value="' + esc(p.text) + '" placeholder="Что именно">' +
            '<input data-p="due" type="date" value="' + esc(p.due) + '">' +
            '<button type="button" class="co-x" data-act="del" aria-label="Убрать">×</button></div>';
    }
    function opts(list) { return list.map(function (x) { return '<option value="' + esc(x.name) + '">'; }).join(''); }
    function renderNew() {
        $('#co-main').innerHTML =
            '<div class="co-voice"><button type="button" class="co-mic" id="co-mic">🎤 Надиктовать</button>' +
            '<textarea id="co-dict" rows="3" placeholder="Кто, откуда, что обещали: «Познакомился с Иваном Петровым из Ромашки, телефон…, я обещал прислать КП до пятницы»">' + esc(F.dictation) + '</textarea>' +
            '<button type="button" class="co-btn2" id="co-parse">Разобрать в карточку</button><div class="co-hint" id="co-hint"></div></div>' +
            '<label>Имя<input data-f="name" value="' + esc(F.name) + '" autocomplete="off"></label>' +
            '<label>Контакт<input data-f="contact" value="' + esc(F.contact) + '" inputmode="email" placeholder="телефон, e-mail или @ник"></label>' +
            '<label>Организация / персоналии<input data-f="org" value="' + esc(F.org) + '"></label>' +
            '<details' + (F.sphere || F.note ? ' open' : '') + '><summary>Сфера, мероприятие, примечание</summary>' +
            '<label>Сфера<input data-f="sphere" list="co-spheres" value="' + esc(F.sphere) + '"></label>' +
            '<label>Мероприятие<input data-f="event" list="co-events" value="' + esc(F.event) + '" placeholder="запомнится для следующих"></label>' +
            '<label>Примечание<textarea data-f="note" rows="2">' + esc(F.note) + '</textarea></label></details>' +
            '<datalist id="co-spheres">' + opts(D.spheres) + '</datalist><datalist id="co-events">' + opts(D.events) + '</datalist>' +
            '<h3>Обещания</h3><div id="co-plist">' + F.promises.map(promiseRow).join('') + '</div>' +
            '<button type="button" class="co-btn2" id="co-padd">+ обещание</button>' +
            '<button type="button" class="co-save" id="co-save">Сохранить</button>';
        $('#co-mic').addEventListener('click', toggleVoice);
        $('#co-parse').addEventListener('click', parseInto);
        $('#co-padd').addEventListener('click', function () { F.promises.push({ text: '', dir: 'me', due: '' }); keepDraft(); renderNew(); });
        $('#co-save').addEventListener('click', submit);
        voiceUi();
    }
    root.addEventListener('input', function (e) {
        var t = e.target, f = t.getAttribute('data-f'), p = t.getAttribute('data-p');
        if (t.id === 'co-dict') F.dictation = t.value;
        else if (f) F[f] = t.value;
        else if (p) F.promises[+t.closest('.co-prow').getAttribute('data-i')][p] = t.value;
        else return;
        keepDraft();
    });
    root.addEventListener('click', function (e) {
        var b = e.target.closest && e.target.closest('[data-act]');
        if (!b) return;
        var i = +b.closest('.co-prow').getAttribute('data-i');
        if (b.getAttribute('data-act') === 'del') F.promises.splice(i, 1);
        else F.promises[i].dir = F.promises[i].dir === 'me' ? 'them' : 'me';
        keepDraft(); renderNew();
    });
    /* Надиктованное -> поля. Заполняем только пустые поля: набранное руками не затираем. */
    function parseInto() {
        var r = C.parseDictation(F.dictation, { today: C.todayIso(), spheres: D.spheres.map(function (x) { return x.name; }) });
        ['name', 'contact', 'org', 'sphere', 'event'].forEach(function (k) { if (r[k] && !F[k]) F[k] = r[k]; });
        r.promises.forEach(function (p) {
            if (!F.promises.some(function (x) { return x.text === p.text; })) F.promises.push(p);
        });
        keepDraft(); renderNew();
        hint(r.promises.length || r.name ? 'Проверьте карточку и сохраните' : 'Не понял, кто это: заполните поля вручную');
    }
    function hint(t) { var h = $('#co-hint'); if (h) h.textContent = t || ''; }
    function submit() {
        if (!F.name && !F.contact) { hint('Нужно имя или контакт'); return; }
        var today = C.todayIso();
        var it = { op: 'contact', key: C.newKey(), date: today, name: F.name.trim(), contact: F.contact.trim(), org: F.org.trim(),
            sphere: F.sphere.trim(), event: F.event.trim(), note: F.note, dictation: F.dictation,
            promises: F.promises.filter(function (p) { return p.text.trim(); }).map(function (p) {
                return { text: p.text.trim(), dir: p.dir, due: p.due, remind: C.remindDate(p.due, today) };
            }) };
        save('event', it.event);
        F = blank(); keepDraft();
        enqueue(it);
        renderNew();
        hint(navigator.onLine ? 'Сохранено' : 'Сохранено на телефоне — отправлю, когда появится сеть');
    }

    /* ---------- голос ----------
       1) в приложении gram-mobile — системное распознавание телефона через мост (работает и без сети,
          если у телефона скачан офлайн-пакет языка): страница шлёт {type:'speech.start'|'speech.stop'},
          приложение отвечает событием window 'gram-native' с detail {type:'speech.partial'|'speech.result'|'speech.end'|'speech.error'};
       2) в браузере — Web Speech API;
       3) иначе — микрофон на клавиатуре телефона прямо в поле «Надиктовано». */
    var Native = window.GramNative && window.ReactNativeWebView && (window.GramNative.caps || []).indexOf('speech') >= 0;
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    var listening = false, rec = null, base = '';
    function setDict(text) {
        F.dictation = text; keepDraft();
        var el = $('#co-dict'); if (el) el.value = text;
    }
    function voiceUi() {
        var b = $('#co-mic'); if (!b) return;
        b.textContent = listening ? '■ Стоп' : '🎤 Надиктовать';
        b.classList.toggle('on', listening);
        if (!Native && !SR) hint('Нажмите микрофон на клавиатуре и диктуйте в поле: распознавание телефона работает и без сети');
    }
    function toggleVoice() {
        if (!Native && !SR) { var el = $('#co-dict'); if (el) el.focus(); voiceUi(); return; }
        if (listening) { stopVoice(); return; }
        base = F.dictation ? F.dictation.replace(/\s*$/, ' ') : '';
        listening = true; voiceUi();
        if (Native) { window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'speech.start', lang: 'ru-RU' })); return; }
        rec = new SR();
        rec.lang = 'ru-RU'; rec.continuous = true; rec.interimResults = true;
        rec.onresult = function (e) {
            var fin = '', tmp = '';
            for (var i = 0; i < e.results.length; i++) (e.results[i].isFinal ? (fin += e.results[i][0].transcript + ' ') : (tmp += e.results[i][0].transcript));
            setDict(base + fin + tmp);
        };
        rec.onerror = function (e) { hint(e.error === 'network' ? 'Нет сети для распознавания — диктуйте с клавиатуры' : 'Микрофон: ' + e.error); };
        rec.onend = function () { listening = false; rec = null; voiceUi(); if (F.dictation) parseInto(); };
        try { rec.start(); } catch (e) { listening = false; voiceUi(); hint('Микрофон недоступен: ' + e.message); }
    }
    function stopVoice() {
        if (Native) window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'speech.stop' }));
        else if (rec) rec.stop();
    }
    window.addEventListener('gram-native', function (e) {
        var d = e.detail || {};
        if (d.type === 'speech.partial' || d.type === 'speech.result') setDict(base + (d.text || ''));
        if (d.type === 'speech.result') base = F.dictation.replace(/\s*$/, ' ');
        if (d.type === 'speech.error') hint('Распознавание: ' + (d.message || 'ошибка'));
        if (d.type === 'speech.end' || d.type === 'speech.error') {
            listening = false; voiceUi();
            if (d.type === 'speech.end' && F.dictation) parseInto();
        }
    });

    /* ---------- люди ---------- */
    var query = '';
    function renderPeople() {
        var q = query.toLowerCase();
        var list = D.people.filter(function (p) {
            return !q || [p.name, p.org, p.contact, p.event, p.sphere].join(' ').toLowerCase().indexOf(q) >= 0;
        });
        var queued = Q.filter(function (it) { return it.op === 'contact'; });
        $('#co-main').innerHTML = '<input class="co-search" id="co-q" type="search" placeholder="Поиск: имя, организация, мероприятие" value="' + esc(query) + '">' +
            queued.map(function (it) {
                return '<div class="co-card"><span class="co-q">⏳</span><div class="co-body"><div class="co-text">' + esc(it.name || it.contact) + '</div>' +
                    '<div class="co-meta">' + esc(it.org) + (it.event ? ' · ' + esc(it.event) : '') + '</div></div></div>';
            }).join('') +
            (list.length ? list.slice().reverse().map(function (p) {
                var pr = D.promises.filter(function (x) { return String(x.zid) === String(p.id) && !x.done; });
                return '<div class="co-card"><div class="co-body"><div class="co-text">' + esc(p.name) + '</div>' +
                    '<div class="co-meta">' + [esc(p.org), contactLink(p.contact), esc(p.sphere), esc(p.event)].filter(Boolean).join(' · ') + '</div>' +
                    (pr.length ? '<ul class="co-pl">' + pr.map(function (x) {
                        return '<li>' + (x.dir === 'me' ? 'я → ' : '← ') + esc(x.text) + (x.due ? ' <small>' + esc(C.toDmy(x.due).slice(0, 5)) + '</small>' : '') + '</li>';
                    }).join('') + '</ul>' : '') + '</div></div>';
            }).join('') : (queued.length ? '' : '<p class="co-empty">Пока никого. Первое знакомство — во вкладке «Новое».</p>'));
        var inp = $('#co-q');
        inp.addEventListener('input', function () { query = inp.value; var pos = inp.selectionStart; renderPeople(); var n = $('#co-q'); n.focus(); n.setSelectionRange(pos, pos); });
    }

    /* ---------- запуск ---------- */
    function show() {
        if (tab === 'new') renderNew();
        else if (tab === 'people') renderPeople();
        else renderList(tab);
        renderStatus();
    }
    /* Перерисовываем только списки: форма ввода не должна сбрасываться под пальцами. */
    function render() { renderStatus(); if (tab === 'me' || tab === 'them' || tab === 'people') show(); }
    window.addEventListener('online', function () { flush(); renderStatus(); });
    window.addEventListener('offline', renderStatus);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
    function refresh() {
        if (!navigator.onLine) { renderStatus(); return; }
        (S ? Promise.resolve() : loadSchema())
            .then(function () { return Q.length ? flush() : loadData().then(function () { lastError = ''; }); })
            .catch(function (e) { lastError = e.message || String(e); })
            .then(function () {
                if (tab !== 'new') { show(); return; }
                var s = $('#co-spheres'), ev = $('#co-events');
                if (s) s.innerHTML = opts(D.spheres);
                if (ev) ev.innerHTML = opts(D.events);
                renderStatus();
            });
    }
    show();
    refresh();
    setInterval(function () { if (Q.length) flush(); }, 30000);
})();
