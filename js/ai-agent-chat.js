/*
 * Issue #3392: упрощённый ИИ-чат. Issue #3410: асинхронная работа агента.
 *
 * Новый чат связан только с нашим фиксированным ИИ-агентом текущей базы данных.
 * Доступ к агенту разрешён сервером (index.php, ветка /{db}/ai/agent) любому
 * вошедшему пользователю базы при действующей оплате; агент работает токеном
 * этого пользователя и с его правами. Все действия агента ограничены текущей базой.
 *
 * Issue #3410: задача агента может выполняться долго (до минуты и дольше) и
 * ставиться в очередь. Поэтому:
 *   • POST /{db}/ai/agent создаёт задачу (job) и возвращает её статус;
 *   • пока задача в работе — показываем «ИИ-агент думает», а при долгом ожидании
 *     сообщаем, что нужно ещё немного времени;
 *   • статус/результат опрашиваются GET /{db}/ai/agent?job=ID;
 *   • при открытии панели подхватываем последнюю задачу (GET ?latest), поэтому
 *     результат не теряется, если пользователь закрыл вкладку и вернулся — даже
 *     из другого браузера (состояние хранится на сервере, не в localStorage).
 *
 * crm#5203: у пользователя несколько диалогов. У каждого своя лента (хранится на
 * сервере, GET ?conversation=ID) и своя сессия агента (conversation_id). Кнопки в шапке:
 * «Новый чат» и список чатов (GET ?conversations=1) с удалением. Открытый диалог
 * запоминается в localStorage; без него открывается последний (conversation=latest).
 *
 * Старый расширенный ИИ-чат (js/ai-chat.js) скрыт из интерфейса, но оставлен в
 * репозитории как backend-история.
 */
(function () {
    'use strict';

    var IntegramAiAgentChat = {
        attachments: [],
        sending: false,

        // Issue #3410: состояние ожидания/опроса.
        pollIntervalMs: 2500,   // как часто опрашивать статус задачи
        thinkStart: 0,          // когда начали ждать ответ (мс)
        activeJobId: null,      // id задачи, которую ждём
        pollJobId: null,        // id задачи, по которой идёт опрос
        pollTimer: null,        // setInterval опроса статуса
        tickTimer: null,        // setInterval обновления текста ожидания
        currentBubble: null,    // «пузырь» агента с индикатором «думает»
        rendered: {},           // id задач, уже показанных в ленте
        answered: {},           // crm#5193: id задач, чей ответ/ошибка уже в ленте
        pollInFlight: null,     // crm#5193: id задачи, чей опрос ещё не вернулся
        localActivity: false,   // были ли отправки в этой сессии вкладки
        resumeChecked: false,   // восстановление выполняем один раз за загрузку
        progressText: '',       // python2node#849: последняя строка хода работы агента
        conversationId: '',     // crm#5203: открытый диалог
        greeting: [],           // приветствие из разметки — первая строка ленты любого диалога

        init: function () {
            this.rendered = {};
            this.answered = {};
            this.planButtons = {};
            this.toggle = document.getElementById('ai-chat-toggle');
            this.panel = document.getElementById('ai-agent-panel');
            this.closeBtn = document.getElementById('ai-agent-close');
            this.input = document.getElementById('ai-agent-input');
            this.sendBtn = document.getElementById('ai-agent-send');
            this.attachBtn = document.getElementById('ai-agent-attach');
            this.fileInput = document.getElementById('ai-agent-files');
            this.messages = document.getElementById('ai-agent-messages');
            this.attachmentsList = document.getElementById('ai-agent-attachments');
            this.statusEl = document.getElementById('ai-agent-status');
            // crm#5118: «Применить автоматически» — состояние только в этой странице, нигде не хранится.
            this.autoApply = document.getElementById('ai-agent-auto-apply');
            // crm#5654: «Страж данных» — виден, только если страж настроен у базы (loadGuard).
            this.guardBox = document.getElementById('ai-agent-guard');
            this.guardWrap = document.getElementById('ai-agent-guard-wrap');
            this.guardOn = false;
            this.guardLoaded = false;
            this.guardResolved = false;
            this.guardListening = false;

            // Без панели и кнопки вызова работать нечему — тихо выходим.
            if (!this.toggle || !this.panel) return false;

            // Не вошедшему пользователю (и guest) ИИ-агент недоступен — прячем кнопку
            // вызова и НЕ обращаемся к ai/agent?JSON (ни resume, ни send, ни опросы).
            if (!this.isAgentAllowed()) {
                this.toggle.style.display = 'none';
                return false;
            }

            var self = this;

            this.toggle.addEventListener('click', function () { self.togglePanel(); });
            if (this.closeBtn) this.closeBtn.addEventListener('click', function () { self.closePanel(); });

            // backlogram#735: из страницы в чат копируют данные — панель не модальная:
            // подложки нет, клик вне панели её не закрывает; Esc закрывает, только когда
            // фокус внутри панели (Esc на странице — для её собственных окон).
            document.addEventListener('keydown', function (e) {
                if (e.key === 'Escape' && self.isOpen() && self.panel.contains(document.activeElement)) self.closePanel();
            });

            this.initResizer();
            this.initConversations();

            if (this.sendBtn) this.sendBtn.addEventListener('click', function () { self.send(); });

            if (this.input) {
                this.input.addEventListener('keydown', function (e) {
                    if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        self.send();
                    }
                });
                this.restoreDraft();
                this.input.addEventListener('input', function () { self.saveDraft(); });
            }

            if (this.attachBtn && this.fileInput) {
                this.attachBtn.addEventListener('click', function () { self.fileInput.click(); });
                this.fileInput.addEventListener('change', function () {
                    self.addFiles(self.fileInput.files);
                    self.fileInput.value = '';
                });
            }

            // crm#5437: Ctrl+V скриншота в панели чата — сразу во вложения, без сохранения
            // файла и скрепки. Слушаем панель: вставка всплывает из поля ввода и кнопок.
            this.panel.addEventListener('paste', function (e) {
                var images = self.clipboardImages(e.clipboardData);
                if (!images.length) return;
                e.preventDefault();
                self.addFiles(images);
            });

            // Issue #3410: подхватываем незавершённую/последнюю задачу с сервера —
            // результат не теряется при перезагрузке или заходе с другого браузера.
            this.resume();

            return true;
        },

        isOpen: function () {
            return this.panel && this.panel.classList.contains('open');
        },

        togglePanel: function () {
            if (this.isOpen()) this.closePanel(); else this.openPanel();
        },

        openPanel: function () {
            if (!this.panel) return;
            this.panel.classList.add('open');
            this.panel.setAttribute('aria-hidden', 'false');
            this.panel.removeAttribute('inert');
            if (this.toggle) this.toggle.setAttribute('aria-expanded', 'true');
            if (this.input) this.input.focus();
            this.renderContext();
            this.loadGuard();
            this.resume();
            this.scrollToBottom();
        },

        closePanel: function () {
            if (!this.panel) return;
            this.panel.classList.remove('open');
            this.panel.setAttribute('aria-hidden', 'true');
            this.panel.setAttribute('inert', '');
            if (this.toggle) this.toggle.setAttribute('aria-expanded', 'false');
        },

        // --- backlogram#735: ширина панели перетаскиванием левого края ---

        minWidth: 320,          // уже — не помещаются сообщения и поле ввода
        defaultWidth: 460,      // как width в css/ai-chat.css
        pageGap: 120,           // слева всегда видна полоса страницы, чтобы копировать из неё
        widthStep: 40,          // шаг стрелками на ручке
        widthKey: 'integram.aiAgent.panelWidth',
        panelWidth: 0,          // 0 — ширина по умолчанию из CSS

        clampWidth: function (w) {
            var vw = (typeof window !== 'undefined' && window.innerWidth) || 0;
            var max = vw ? Math.max(this.minWidth, vw - this.pageGap) : w;
            w = Math.round(Math.min(Math.max(w, this.minWidth), max));
            return vw ? Math.min(w, vw) : w;
        },

        setWidth: function (w) {
            this.panelWidth = this.clampWidth(w);
            this.panel.style.width = this.panelWidth + 'px';
        },

        resetWidth: function () {
            this.panelWidth = 0;
            this.panel.style.width = '';
            this.storage('removeItem');
        },

        // localStorage недоступен в приватном режиме/при запрете — ширина просто не запомнится.
        // key — ключ записи, по умолчанию ширина панели.
        storage: function (method, value, key) {
            key = key || this.widthKey;
            try {
                var ls = window.localStorage;
                return method === 'setItem' ? ls.setItem(key, value) : ls[method](key);
            } catch (e) {
                return null;
            }
        },

        // --- crm#5171: черновик неотправленного сообщения ---
        //
        // Набранный, но не отправленный текст переживает переход на другую страницу и
        // перезагрузку: пишется в localStorage на каждый ввод, подставляется при загрузке
        // и стирается при отправке. Ключ — по базе и пользователю, чтобы черновик не
        // перетекал в чужую базу или к другому пользователю того же браузера.

        draftKey: function () {
            return 'integram.aiAgent.draft.' + this.getCurrentDbName() + '.' + this.getCurrentUserName();
        },

        saveDraft: function () {
            if (!this.input) return;
            if (this.input.value) this.storage('setItem', this.input.value, this.draftKey());
            else this.storage('removeItem', null, this.draftKey());
        },

        restoreDraft: function () {
            if (!this.input || this.input.value) return;
            var draft = this.storage('getItem', null, this.draftKey());
            if (draft) this.input.value = draft;
        },

        initResizer: function () {
            var self = this;
            var handle = document.createElement('div');
            handle.className = 'ai-agent-resizer';
            handle.setAttribute('role', 'separator');
            handle.setAttribute('aria-orientation', 'vertical');
            handle.setAttribute('aria-label', 'Ширина панели ИИ-агента');
            handle.setAttribute('tabindex', '0');
            handle.title = 'Потяните, чтобы изменить ширину. Двойной щелчок — ширина по умолчанию';
            this.panel.appendChild(handle);
            this.resizer = handle;

            var saved = parseInt(this.storage('getItem'), 10);
            if (saved > 0) this.setWidth(saved);

            var drag = null;
            handle.addEventListener('pointerdown', function (e) {
                if (e.button) return;
                e.preventDefault();
                drag = { x: e.clientX, w: self.panelWidth || self.panel.offsetWidth || self.defaultWidth };
                self.panel.classList.add('is-resizing');
                if (document.body) document.body.classList.add('ai-agent-resizing');
            });
            document.addEventListener('pointermove', function (e) {
                if (drag) self.setWidth(drag.w + (drag.x - e.clientX));
            });
            var stop = function () {
                if (!drag) return;
                drag = null;
                self.panel.classList.remove('is-resizing');
                if (document.body) document.body.classList.remove('ai-agent-resizing');
                if (self.panelWidth) self.storage('setItem', String(self.panelWidth));
            };
            document.addEventListener('pointerup', stop);
            document.addEventListener('pointercancel', stop);

            handle.addEventListener('keydown', function (e) {
                var dir = e.key === 'ArrowLeft' ? 1 : e.key === 'ArrowRight' ? -1 : 0;
                if (!dir) return;
                e.preventDefault();
                self.setWidth((self.panelWidth || self.panel.offsetWidth || self.defaultWidth) + dir * self.widthStep);
                self.storage('setItem', String(self.panelWidth));
            });
            handle.addEventListener('dblclick', function () { self.resetWidth(); });
        },

        getCurrentDbName: function () {
            if (typeof db !== 'undefined' && db) return String(db);
            if (typeof window !== 'undefined' && window.db) return String(window.db);
            var parts = window.location.pathname.split('/').filter(Boolean);
            return parts.length > 0 ? parts[0] : '';
        },

        // Имя текущего пользователя (глобаль `user` из main.html: '{_global_.user}').
        getCurrentUserName: function () {
            if (typeof user !== 'undefined' && user) return String(user);
            if (typeof window !== 'undefined' && window.user) return String(window.user);
            return '';
        },

        // python2node#839: ИИ-агент доступен любому вошедшему пользователю базы — он
        // работает токеном этого пользователя и с его правами. Зеркало серверного
        // aiAgentRequireUser (index.php): не вошедшему и guest сервер ответит 403, поэтому
        // для них не делаем НИ ОДНОГО запроса /{db}/ai/agent?JSON.
        isAgentAllowed: function () {
            var u = this.getCurrentUserName().toLowerCase();
            return u !== '' && u !== 'guest';
        },

        // --- python2node#847: контекст экрана ---
        //
        // Агенту уходит, где сейчас пользователь: карточка записи, список таблицы, отчёт,
        // рабочее место, плюс фильтры из адреса и выделенные строки integram-table. Тогда
        // «что тут не так?» и «добавь колонку в этот отчёт» понятны без уточнений. На главной
        // контекста нет — запрос прежний. Пользователь может снять контекст крестиком.

        contextDismissed: false,
        maxSelection: 50,

        // Глобаль страницы (main.html/шаблоны действия объявляют их через var).
        pageGlobal: function (name) {
            if (typeof window === 'undefined') return undefined;
            return window[name];
        },

        // Чистая функция: env = {action, id, pathname, search, typeId, typeName, title, selection}.
        buildScreenContext: function (env) {
            env = env || {};
            var action = String(env.action || '').toLowerCase();
            var id = parseInt(env.id, 10) > 0 ? parseInt(env.id, 10) : 0;
            var ctx = null;
            var title = String(env.title || '').replace(/\s+/g, ' ').trim();
            if (action === 'edit_obj' && id) {
                ctx = { page: 'object', object_id: id };
                var typeId = parseInt(env.typeId, 10);
                if (typeId > 0) ctx.table_id = typeId;
                ctx.label = (String(env.typeName || '').trim() || 'Запись') + ' №' + id;
            } else if ((action === 'object' || action === 'table') && id) {
                ctx = { page: 'table', table_id: id, label: 'Таблица ' + (title || id) };
            } else if (action === 'report' && id) {
                ctx = { page: 'report', report_id: id, label: 'Отчёт ' + (title || id) };
            } else if (action === 'dir_admin') {
                ctx = { page: 'dir_admin', label: 'Файлы базы' };
            } else if (action && /^[\w-]{1,64}$/.test(action)
                && ['main', 'edit_obj', 'object', 'table', 'report'].indexOf(action) < 0) {
                ctx = { page: 'workplace', workplace: action, label: 'Рабочее место ' + action };
            }
            if (!ctx) return null;

            var filters = {}, nFilters = 0;
            String(env.search || '').replace(/^\?/, '').split('&').forEach(function (pair) {
                if (!pair || nFilters >= 20) return;
                var eq = pair.indexOf('=');
                var key, val;
                try {
                    key = decodeURIComponent((eq < 0 ? pair : pair.slice(0, eq)).replace(/\+/g, ' '));
                    val = eq < 0 ? '' : decodeURIComponent(pair.slice(eq + 1).replace(/\+/g, ' '));
                } catch (e) { return; }
                if (!/^(F|FR|TO)_[\wА-Яа-яЁё]+$/.test(key) || val === '') return;
                if (key === 'F_I' && ctx.page === 'table' && parseInt(val, 10) > 0) {
                    ctx.object_id = parseInt(val, 10);
                }
                filters[key] = val.slice(0, 200);
                nFilters++;
            });
            if (nFilters) ctx.filters = filters;

            var sel = [];
            (env.selection || []).forEach(function (v) {
                var n = parseInt(v, 10);
                if (n > 0 && sel.indexOf(n) < 0 && sel.length < IntegramAiAgentChat.maxSelection) sel.push(n);
            });
            if (sel.length) {
                ctx.selection = sel;
                ctx.label += ' · выделено ' + sel.length;
            }
            if (env.pathname) ctx.url = String(env.pathname) + String(env.search || '');
            return ctx;
        },

        // id выделенных строк всех integram-table на странице.
        collectSelection: function () {
            var list = this.pageGlobal('_integramTableInstances') || [];
            var ids = [];
            for (var t = 0; t < list.length; t++) {
                var inst = list[t];
                if (!inst || !inst.selectedRows || !inst.selectedRows.size) continue;
                var rows = inst.rawObjectData || [];
                inst.selectedRows.forEach(function (idx) {
                    if (rows[idx] && rows[idx].i) ids.push(rows[idx].i);
                });
            }
            return ids;
        },

        // Название таблицы/отчёта со страницы — последний пункт «хлебных крошек».
        pageTitle: function () {
            if (typeof document === 'undefined' || !document.querySelector) return '';
            var el = document.querySelector('.breadcrumb-item.active');
            return el ? el.textContent : '';
        },

        // --- crm#5113: что на экране рабочего места ---
        //
        // Рабочее место (планирование, канбан, калькулятор…) рисует своё состояние само, и по
        // одному имени страницы агент не знает, какой станок и день открыты. Поэтому чат снимает
        // экран любого рабочего места сам: заголовок, значения полей и фильтров, активные
        // вкладки и видимый текст области <main class="app-content">. Делать на рабочем месте
        // ничего не нужно. Рабочее место может дополнить снимок тем, чего на экране нет (id
        // записей, служебные отметки): функция window.integramAgentContext() возвращает плоский
        // объект {label?, поле: значение | [значения]}, её поля перекрывают снятые с экрана.

        maxScreenFields: 20,
        maxScreenItems: 30,
        maxScreenText: 3000,
        maxScreenChars: 6000,

        screenLine: function (v, max) {
            return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
        },

        screenValue: function (v, max) {
            if (typeof v === 'boolean') return v;
            if (typeof v === 'number') return isFinite(v) ? v : null;
            if (typeof v !== 'string') return null;
            var s = this.screenLine(v, max);
            return s === '' ? null : s;
        },

        // Чистая функция: ctx + описание экрана → ctx с полем screen (и подписью из label).
        // Ключи — латиница в нижнем регистре; значения — строки (200 символов, text — до
        // maxScreenText), числа, логические, списки скаляров (до maxScreenItems). Целиком
        // screen не больше maxScreenChars: сначала ужимается text, потом хвосты списков.
        mergePageScreen: function (ctx, screen) {
            if (!ctx || !screen || typeof screen !== 'object' || Array.isArray(screen)) return ctx;
            var self = this;
            var out = {}, n = 0;
            Object.keys(screen).forEach(function (key) {
                if (key === 'label' || n >= self.maxScreenFields || !/^[a-z][a-z0-9_]{0,39}$/.test(key)) return;
                var max = key === 'text' ? self.maxScreenText : 200;
                var v = screen[key], clean;
                if (Array.isArray(v)) {
                    clean = [];
                    v.forEach(function (item) {
                        var c = self.screenValue(item, 200);
                        if (c !== null && clean.length < self.maxScreenItems) clean.push(c);
                    });
                    if (!clean.length) return;
                } else {
                    clean = self.screenValue(v, max);
                    if (clean === null) return;
                }
                out[key] = clean;
                n++;
            });
            var label = this.screenLine(screen.label, 120);
            if (label) ctx.label = label;
            if (!n) return ctx;
            var size = function () { return JSON.stringify(out).length; };
            if (size() > this.maxScreenChars && typeof out.text === 'string') {
                out.text = out.text.slice(0, Math.max(0, out.text.length - (size() - this.maxScreenChars)));
                if (!out.text) delete out.text;
            }
            while (size() > this.maxScreenChars) {
                var longest = null;
                Object.keys(out).forEach(function (k) {
                    if (Array.isArray(out[k]) && (!longest || out[k].length > out[longest].length)) longest = k;
                });
                if (!longest) break;
                out[longest].pop();
                if (!out[longest].length) delete out[longest];
            }
            ctx.screen = out;
            return ctx;
        },

        // Подпись поля формы: <label for>, aria-label, ближайший <label> у предков (обёртка
        // «подпись + поле»), title, placeholder, name.
        controlLabel: function (el) {
            var self = this;
            if (el.labels && el.labels.length && this.screenLine(el.labels[0].textContent, 60)) {
                return this.screenLine(el.labels[0].textContent, 60);
            }
            var aria = el.getAttribute && el.getAttribute('aria-label');
            if (aria) return this.screenLine(aria, 60);
            var p = el.parentNode;
            for (var depth = 0; p && depth < 3; depth++, p = p.parentNode) {
                var lab = p.querySelector ? p.querySelector('label') : null;
                if (lab && self.screenLine(lab.textContent, 60)) return self.screenLine(lab.textContent, 60);
            }
            var attrs = ['title', 'placeholder', 'name'];
            for (var i = 0; i < attrs.length; i++) {
                var a = el.getAttribute && el.getAttribute(attrs[i]);
                if (a) return this.screenLine(a, 60);
            }
            return '';
        },

        // Снимок экрана рабочего места из DOM: {title, fields, active, text}.
        collectPageScreen: function (root) {
            if (!root || !root.querySelectorAll) return null;
            var self = this;
            var seen = {};
            var push = function (list, s) {
                if (s && !seen[s] && list.length < self.maxScreenItems) { seen[s] = 1; list.push(s); }
            };
            var visible = function (el) {
                return !el.hidden && !(typeof el.getClientRects === 'function' && !el.getClientRects().length);
            };
            var fields = [];
            var controls = root.querySelectorAll('input, select, textarea');
            for (var i = 0; i < controls.length; i++) {
                var el = controls[i];
                var type = String(el.type || '').toLowerCase();
                if (!visible(el) || /^(hidden|password|file|submit|button|reset|image)$/.test(type)) continue;
                var value;
                if (String(el.tagName).toUpperCase() === 'SELECT') {
                    var opt = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
                    value = opt ? opt.textContent : '';
                } else if (type === 'checkbox' || type === 'radio') {
                    if (!el.checked) continue;
                    value = 'да';
                } else {
                    value = el.value;
                }
                value = this.screenLine(value, 120);
                if (value === '') continue;
                var label = this.controlLabel(el);
                push(fields, label ? label + ': ' + value : value);
            }
            var active = [];
            var tabs = root.querySelectorAll('[aria-selected="true"], [aria-current], .active, .is-active');
            for (var t = 0; t < tabs.length; t++) {
                if (visible(tabs[t])) push(active, this.screenLine(tabs[t].textContent, 60));
            }
            var heading = root.querySelector ? root.querySelector('h1, h2, h3') : null;
            var navbar = typeof document !== 'undefined' && document.querySelector
                ? document.querySelector('.navbar-workspace') : null;
            // В шапке до подмены скриптом стоит имя действия (production-planning) — не заголовок.
            var navTitle = this.screenLine(navbar && navbar.textContent, 120);
            if (navTitle === String(this.pageGlobal('action') || '')) navTitle = '';
            var title = navTitle || this.screenLine(heading && heading.textContent, 120);
            var screen = {};
            if (title) screen.title = title;
            if (fields.length) screen.fields = fields;
            if (active.length) screen.active = active;
            var text = String(root.innerText || '').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
            if (text) screen.text = text.slice(0, this.maxScreenText);
            return Object.keys(screen).length ? screen : null;
        },

        // Экран рабочего места: снимок DOM, поверх — поля хука страницы.
        pageScreen: function () {
            var screen = null;
            try {
                var root = typeof document !== 'undefined' && document.querySelector
                    ? document.querySelector('main.app-content') : null;
                screen = this.collectPageScreen(root);
            } catch (e) { screen = null; }
            var hook = this.pageGlobal('integramAgentContext');
            if (typeof hook === 'function') {
                var extra = null;
                try { extra = hook(); } catch (e) { extra = null; }
                if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
                    screen = screen || {};
                    Object.keys(extra).forEach(function (k) { screen[k] = extra[k]; });
                }
            }
            if (screen && !screen.label && screen.title) screen.label = screen.title;
            return screen;
        },

        getScreenContext: function () {
            if (this.contextDismissed) return null;
            var loc = (typeof window !== 'undefined' && window.location) || {};
            var ctx = this.buildScreenContext({
                action: typeof action !== 'undefined' ? action : this.pageGlobal('action'),
                id: typeof id !== 'undefined' ? id : this.pageGlobal('id'),
                typeId: this.pageGlobal('type'),
                typeName: this.pageGlobal('typeName'),
                title: this.pageTitle(),
                pathname: loc.pathname || '',
                search: loc.search || '',
                selection: this.collectSelection()
            });
            if (ctx && ctx.page === 'workplace') ctx = this.mergePageScreen(ctx, this.pageScreen());
            if (ctx) {
                var scripts = this.collectPageScripts(typeof document !== 'undefined' ? document : null, loc);
                if (scripts.length) ctx.scripts = scripts;
            }
            return ctx;
        },

        // python2node#1252: скрипты страницы из статики базы (/download/<база>/…js) — по ним агент
        // читает, как работают кнопки и расчёты рабочего места. Только свой хост, без ?версии, до 10.
        collectPageScripts: function (doc, loc) {
            var out = [];
            var list = doc && doc.scripts ? doc.scripts : [];
            var host = (loc && loc.host) || '';
            for (var i = 0; i < list.length && out.length < 10; i++) {
                var src = list[i] && list[i].src;
                if (!src || typeof src !== 'string') continue;
                var m = /^(?:https?:\/\/([^\/?#]+))?(\/download\/[A-Za-z0-9_]{1,64}\/[^?#]+\.js)(?:[?#]|$)/.exec(src);
                if (!m || (m[1] && host && m[1] !== host) || /\/\.\.?\//.test(m[2])) continue;
                if (out.indexOf(m[2]) < 0) out.push(m[2]);
            }
            return out;
        },

        // Строка «Контекст: Сделка №5231» над полем ввода; крестик снимает контекст.
        renderContext: function () {
            var ctx = this.getScreenContext();
            if (!this.contextEl) {
                var anchor = this.attachmentsList;
                var parent = anchor && anchor.parentNode;
                if (!ctx || !parent || !parent.insertBefore) return ctx;
                var self = this;
                var el = document.createElement('div');
                el.className = 'ai-agent-context';
                var label = document.createElement('span');
                label.className = 'ai-agent-context-label';
                el.appendChild(label);
                var remove = document.createElement('button');
                remove.type = 'button';
                remove.className = 'ai-agent-context-remove';
                remove.title = 'Не передавать контекст страницы';
                remove.setAttribute('aria-label', 'Не передавать контекст страницы');
                remove.innerHTML = '<i class="pi pi-times"></i>';
                remove.addEventListener('click', function () { self.dismissContext(); });
                el.appendChild(remove);
                parent.insertBefore(el, anchor);
                this.contextEl = el;
                this.contextLabel = label;
            }
            this.contextEl.hidden = !ctx;
            if (ctx) this.contextLabel.textContent = 'Контекст: ' + ctx.label;
            return ctx;
        },

        dismissContext: function () {
            this.contextDismissed = true;
            this.renderContext();
        },

        // --- crm#5654: страж чувствительных данных ---
        // Страж настраивается на сервисе агента. При первом открытии панели спрашиваем
        // GET /{db}/ai/agent/guard; переключатель показываем, только если страж у базы есть и
        // включается пользователем. По умолчанию выключен; выбор помнится в браузере для базы.
        guardPrefKey: function () {
            return 'aiAgentGuard:' + (this.getCurrentDbName() || 'my');
        },

        guardSaved: function () {
            try { return window.localStorage.getItem(this.guardPrefKey()) === '1'; } catch (e) { return false; }
        },

        // Слать ли guard=1. Пока ответ сервера не пришёл (или не удался), решает сохранённый
        // выбор: «включён» не должен теряться на первом вопросе. Лишний guard безвреден — у базы
        // без стража сервис агента его не применяет.
        guardWanted: function () {
            if (!this.guardBox) return false;
            if (!this.guardResolved) return this.guardSaved();
            return this.guardOn && this.guardBox.checked;
        },

        loadGuard: function () {
            if (this.guardLoaded || !this.guardBox || !this.guardWrap) return;
            this.guardLoaded = true;
            var self = this;
            if (!this.guardListening) {
                this.guardListening = true;
                this.guardBox.addEventListener('change', function () {
                    try { window.localStorage.setItem(self.guardPrefKey(), self.guardBox.checked ? '1' : '0'); } catch (e) { /* не запомнится */ }
                });
            }
            var dbName = this.getCurrentDbName() || 'my';
            fetch('/' + encodeURIComponent(dbName) + '/ai/agent/guard?JSON=1', {
                credentials: 'same-origin',
                headers: { 'X-Requested-With': 'XMLHttpRequest' }
            }).then(function (response) {
                return response.json();
            }).then(function (data) {
                self.guardResolved = true;
                self.guardOn = !!(data && data.available === true && data.toggle === true);
                self.guardWrap.style.display = self.guardOn ? '' : 'none';
                if (self.guardOn) self.guardBox.checked = self.guardSaved();
            }).catch(function () {
                // Сервер не ответил — переключатель скрыт, при следующем открытии панели спросим снова.
                self.guardLoaded = false;
                self.guardOn = false;
                self.guardWrap.style.display = 'none';
            });
        },

        getXsrfToken: function () {
            if (typeof xsrf !== 'undefined' && xsrf) return String(xsrf);
            if (typeof window !== 'undefined' && window.xsrf) return String(window.xsrf);
            var meta = document.querySelector ? document.querySelector('meta[name="_xsrf"]') : null;
            return meta ? meta.getAttribute('content') : '';
        },

        getAgentUrl: function () {
            var dbName = this.getCurrentDbName() || 'my';
            return '/' + encodeURIComponent(dbName) + '/ai/agent?JSON=1';
        },

        // GET-адрес статуса: по id задачи либо последней задачи (?latest).
        getStatusUrl: function (jobId) {
            var base = this.getAgentUrl();
            return jobId
                ? base + '&job=' + encodeURIComponent(jobId)
                : base + '&latest=1';
        },

        addFiles: function (fileList) {
            if (!fileList || !fileList.length) return;
            for (var i = 0; i < fileList.length; i++) {
                this.attachments.push(fileList[i]);
            }
            this.renderAttachments();
        },

        // crm#5437: картинки из буфера обмена. Если в буфере есть текст — это обычная
        // вставка текста (копия ячеек Excel/таблицы несёт и text/plain, и картинку-снимок),
        // ничего не прикрепляем. Имя у картинки из буфера — «image.png» у каждой, поэтому
        // даём своё: «вставка-ГГГГММДД-ЧЧММСС[-N].расширение».
        pastedSeq: 0,
        clipboardImages: function (data) {
            if (!data || !data.items) return [];
            var types = data.types ? Array.prototype.slice.call(data.types) : [];
            if (types.indexOf('text/plain') !== -1) return [];
            var out = [];
            for (var i = 0; i < data.items.length; i++) {
                var item = data.items[i];
                if (!item || item.kind !== 'file' || !/^image\//.test(item.type || '')) continue;
                var file = item.getAsFile && item.getAsFile();
                if (file) out.push(this.namePastedImage(file, item.type));
            }
            return out;
        },

        namePastedImage: function (file, type) {
            var ext = (String(type).split('/')[1] || 'png').replace(/\+.*$/, '').replace(/^jpeg$/, 'jpg');
            var d = new Date();
            var pad = function (n) { return (n < 10 ? '0' : '') + n; };
            var stamp = d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' +
                pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
            this.pastedSeq += 1;
            var name = 'вставка-' + stamp + (this.pastedSeq > 1 ? '-' + this.pastedSeq : '') + '.' + ext;
            if (typeof File === 'function') {
                try { return new File([file], name, { type: type }); } catch (e) { /* старый Edge — ниже */ }
            }
            try { file.name = name; } catch (e) { /* только чтение — FormData всё равно получит имя */ }
            if (file.name !== name) file.pastedName = name;
            return file;
        },

        removeAttachment: function (index) {
            this.attachments.splice(index, 1);
            this.renderAttachments();
        },

        renderAttachments: function () {
            if (!this.attachmentsList) return;
            var self = this;
            this.attachmentsList.innerHTML = '';
            this.attachments.forEach(function (file, index) {
                var li = document.createElement('li');
                li.className = 'ai-agent-attachment';

                var icon = document.createElement('i');
                icon.className = /^image\//.test(file.type || '') ? 'pi pi-image' : 'pi pi-file';
                li.appendChild(icon);

                var name = document.createElement('span');
                name.className = 'ai-agent-attachment-name';
                name.textContent = file.pastedName || file.name;
                li.appendChild(name);

                var remove = document.createElement('button');
                remove.type = 'button';
                remove.className = 'ai-agent-attachment-remove';
                remove.title = 'Убрать файл';
                remove.setAttribute('aria-label', 'Убрать файл');
                remove.innerHTML = '<i class="pi pi-times"></i>';
                remove.addEventListener('click', function () { self.removeAttachment(index); });
                li.appendChild(remove);

                self.attachmentsList.appendChild(li);
            });
        },

        setStatus: function (text) {
            if (this.statusEl) this.statusEl.textContent = text;
        },

        // --- Issue #3410: тексты ожидания (чистые функции, тестируются в node) ---

        // Сообщение в «пузыре» агента в зависимости от того, сколько уже ждём.
        waitMessage: function (elapsedMs) {
            elapsedMs = elapsedMs || 0;
            if (elapsedMs < 12000)
                return 'Думаю над ответом…';
            if (elapsedMs < 45000)
                return 'Думаю над ответом. Это может занять до минуты — подождите, пожалуйста…';
            return 'Задача поставлена в очередь, ответ придёт чуть позже. Можно закрыть окно — '
                + 'результат сохранится и откроется, когда вы вернётесь, даже из другого браузера.';
        },

        // Короткий текст в шапке панели.
        statusMessage: function (elapsedMs) {
            elapsedMs = elapsedMs || 0;
            if (elapsedMs < 12000)
                return 'ИИ-агент думает…';
            if (elapsedMs < 45000)
                return 'ИИ-агент думает, нужно ещё немного времени…';
            return 'Задача в очереди, ответ скоро будет…';
        },

        // python2node#849: preset — текст кнопки действия из ответа агента; поле ввода и
        // вложения при этом не трогаем.
        send: function (preset) {
            if (this.sending) return;
            var fromAction = typeof preset === 'string';
            var text = fromAction ? preset.trim() : (this.input ? this.input.value.trim() : '');
            if (!text && (fromAction || !this.attachments.length)) return;

            this.localActivity = true;
            this.addMessage('user', text || '(вложения)');

            var form = new FormData();
            form.append('_xsrf', this.getXsrfToken());
            form.append('message', text);
            var context = this.renderContext();
            if (context) form.append('context', JSON.stringify(context));
            if (this.autoApply && this.autoApply.checked) form.append('auto_apply', '1');
            if (this.guardWanted()) form.append('guard', '1');
            if (!this.conversationId) this.setConversation(this.newChatId());
            form.append('conversation', this.conversationId);
            if (!fromAction) {
                this.attachments.forEach(function (file) {
                    form.append('files[]', file, file.pastedName || file.name);
                });
                if (this.input) this.input.value = '';
                this.saveDraft();
                this.attachments = [];
                this.renderAttachments();
            }

            this.submit(form);
        },

        // --- python2node#846: план изменений агента ---
        //
        // Просьба изменить данные даёт план (result.plan): агент ничего не записал и ждёт
        // «Применить» или «Отменить». Выполненный план можно вернуть кнопкой «Отменить»
        // (plan.undo). Кнопка — не вопрос агенту, а действие: POST action + plan.

        planActions: {
            apply: { label: 'Применить', said: 'Применить план' },
            cancel: { label: 'Отменить', said: 'Отменить план' },
            undo: { label: 'Отменить', said: 'Отменить действие агента' }
        },
        planButtons: {},        // id плана -> его кнопки во всей ленте

        // Кнопки под ответом агента по состоянию плана. Прежние кнопки того же плана гаснут:
        // действует только последнее состояние.
        renderPlan: function (wrap, plan) {
            if (!wrap || !plan || !plan.id) return;
            this.disablePlan(plan.id);
            var actions = plan.status === 'pending' ? ['apply', 'cancel']
                : plan.undo ? ['undo'] : [];   // applied или partial (python2node#1027)
            if (!actions.length) return;
            var self = this;
            var bar = document.createElement('div');
            bar.className = 'ai-agent-plan-actions';
            actions.forEach(function (action) {
                var btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'ai-agent-plan-btn ai-agent-plan-' + action;
                btn.textContent = self.planActions[action].label;
                if (action === 'undo') btn.title = 'Вернуть записи как были до действия агента';
                btn.addEventListener('click', function () { self.sendPlanAction(action, plan.id); });
                bar.appendChild(btn);
                (self.planButtons[plan.id] = self.planButtons[plan.id] || []).push(btn);
            });
            wrap.appendChild(bar);
            this.scrollToBottom();
        },

        disablePlan: function (planId) {
            (this.planButtons[planId] || []).forEach(function (btn) { btn.disabled = true; });
        },

        sendPlanAction: function (action, planId) {
            if (this.sending || !this.planActions[action]) return;
            this.localActivity = true;
            this.disablePlan(planId);
            this.addMessage('user', this.planActions[action].said);
            var form = new FormData();
            form.append('_xsrf', this.getXsrfToken());
            form.append('action', action);
            form.append('plan', planId);
            if (this.conversationId) form.append('conversation', this.conversationId);
            this.submit(form);
        },

        submit: function (form) {
            // Показываем «думает» сразу — ещё до того, как сервер вернул job.
            this.beginWaiting(null);

            var self = this;
            // crm#5203: пока шёл запрос, пользователь открыл другой диалог — ответ туда не рисуем
            // (он сохранится в ленте своего диалога на сервере).
            var cid = this.conversationId;
            fetch(this.getAgentUrl(), {
                method: 'POST',
                body: form,
                credentials: 'same-origin',
                headers: { 'X-Requested-With': 'XMLHttpRequest' }
            }).then(function (response) {
                return response.json().catch(function () { return null; }).then(function (data) {
                    return { status: response.status, ok: response.ok, data: data };
                });
            }).then(function (result) {
                if (self.conversationId === cid) self.handleSubmitResponse(result);
            }).catch(function () {
                // Соединение оборвалось (например, таймаут сервера). Задача уже
                // создана на сервере — пробуем подхватить её опросом.
                if (self.conversationId === cid) self.recoverAfterSubmitFailure();
            });
        },

        handleSubmitResponse: function (result) {
            var data = result.data;

            // Оплата не подтверждена / истекла — index.php возвращает 402 + ссылку.
            if (result.status === 402 && data) {
                this.replaceThinking(this.getErrorText(data) || 'Доступ к ИИ-агенту не оплачен.', data.payUrl);
                this.endWaiting();
                return;
            }

            if (!result.ok && (!data || !data.job)) {
                this.replaceThinking(this.getErrorText(data) || 'ИИ-агент недоступен. Повторите попытку позже.');
                this.endWaiting();
                return;
            }

            this.routeJob(data && data.job ? data.job : null, false);
        },

        // Подхват задачи, если submit-запрос не дождался ответа (обрыв/таймаут).
        recoverAfterSubmitFailure: function () {
            var self = this;
            var url = this.getStatusUrl(null) + (this.conversationId ? '&conversation=' + encodeURIComponent(this.conversationId) : '');
            fetch(url, {
                credentials: 'same-origin',
                headers: { 'X-Requested-With': 'XMLHttpRequest' }
            }).then(function (response) {
                return response.json().catch(function () { return null; });
            }).then(function (data) {
                var job = data && data.job ? data.job : null;
                // crm#5193: последняя задача на сервере — уже показанная прошлая, значит
                // новое сообщение до сервера не дошло. Прошлый ответ за новый не выдаём.
                if (job && !(job.id && self.answered[job.id])) {
                    self.routeJob(job, false);
                } else {
                    self.replaceThinking('Не удалось связаться с ИИ-агентом. Повторите попытку позже.');
                    self.endWaiting();
                }
            }).catch(function () {
                self.replaceThinking('Не удалось связаться с ИИ-агентом. Повторите попытку позже.');
                self.endWaiting();
            });
        },

        // Маршрутизация задачи по статусу. fromPoll=true — вызвано опросом (тогда
        // временные сбои не считаем фатальными).
        routeJob: function (job, fromPoll) {
            if (!job) {
                if (!fromPoll) {
                    this.replaceThinking('ИИ-агент недоступен. Повторите попытку позже.');
                    this.endWaiting();
                }
                return;
            }
            // crm#5193: ответ этой задачи уже в ленте (опросы вернулись пачкой) или опрос
            // запоздал и относится к прошлой задаче — второй раз не рисуем.
            if (job.id && this.answered[job.id]) return;
            if (fromPoll && job.id !== this.pollJobId) return;
            this.activeJobId = job.id;

            if (job.status === 'done') {
                this.finalizeAnswer(job);
                this.endWaiting();
                return;
            }
            if (job.status === 'error') {
                if (job.id) this.answered[job.id] = true;
                this.replaceThinking(this.getErrorText(job.result) || job.error || 'ИИ-агент завершил работу с ошибкой.');
                this.endWaiting();
                return;
            }
            // queued / processing — ждём дальше и опрашиваем статус.
            if (!this.currentBubble) this.currentBubble = this.addThinkingBubble();
            if (!this.sending) this.beginWaiting(job.id);
            this.ensurePolling(job.id);
            this.setProgress(job.progress);
        },

        finalizeAnswer: function (job) {
            var content = this.getAssistantContent(job.result) || 'ИИ-агент не вернул ответ.';
            var wrap = this.replaceThinking(content, null, this.getAssistantBlocks(job.result));
            if (job.result && job.result.plan) this.renderPlan(wrap, job.result.plan);
            this.renderQuota(wrap, job.quota || (job.result && job.result.quota));
            if (job.id) this.rendered[job.id] = this.answered[job.id] = true;
        },

        // python2node#849: последняя строка хода работы агента вместо общего «думаю».
        setProgress: function (text) {
            if (typeof text !== 'string' || !text.trim()) return;
            this.progressText = text.trim().slice(0, 300);
            this.updateWaiting();
        },

        // --- ожидание и индикатор «думает» ---

        beginWaiting: function (jobId) {
            this.sending = true;
            if (this.sendBtn) this.sendBtn.disabled = true;
            if (this.attachBtn) this.attachBtn.disabled = true;
            this.thinkStart = this.now();
            this.progressText = '';
            if (!this.currentBubble) this.currentBubble = this.addThinkingBubble();
            this.activeJobId = jobId || this.activeJobId;
            this.updateWaiting();
            this.startTick();
        },

        endWaiting: function () {
            this.sending = false;
            if (this.sendBtn) this.sendBtn.disabled = false;
            if (this.attachBtn) this.attachBtn.disabled = false;
            this.stopTick();
            this.stopPolling();
            this.activeJobId = null;
            this.currentBubble = null;
            if (this.statusEl) this.statusEl.classList.remove('is-waiting');
            this.setStatus('Готов к работе');
        },

        startTick: function () {
            this.stopTick();
            var self = this;
            if (typeof setInterval === 'undefined') return;
            this.tickTimer = setInterval(function () { self.updateWaiting(); }, 1000);
        },

        stopTick: function () {
            if (this.tickTimer && typeof clearInterval !== 'undefined') clearInterval(this.tickTimer);
            this.tickTimer = null;
        },

        updateWaiting: function () {
            var elapsed = this.now() - this.thinkStart;
            if (this.statusEl) this.statusEl.classList.add('is-waiting');
            this.setStatus(this.statusMessage(elapsed));
            if (this.currentBubble && this.currentBubble.label)
                this.currentBubble.label.textContent = this.progressText || this.waitMessage(elapsed);
        },

        ensurePolling: function (jobId) {
            if (!jobId) return;
            this.activeJobId = jobId;
            if (this.pollTimer && this.pollJobId === jobId) return;
            this.stopPolling();
            this.pollJobId = jobId;
            var self = this;
            if (typeof setInterval === 'undefined') return;
            this.pollTimer = setInterval(function () { self.pollOnce(); }, this.pollIntervalMs);
        },

        stopPolling: function () {
            if (this.pollTimer && typeof clearInterval !== 'undefined') clearInterval(this.pollTimer);
            this.pollTimer = null;
            this.pollJobId = null;
        },

        pollOnce: function () {
            var jobId = this.pollJobId;
            if (!jobId) return;
            // crm#5193: при медленной сети тики не копят запросы — следующий опрос
            // уходит только после ответа на предыдущий.
            if (this.pollInFlight === jobId) return;
            this.pollInFlight = jobId;
            var self = this;
            var release = function () { if (self.pollInFlight === jobId) self.pollInFlight = null; };
            fetch(this.getStatusUrl(jobId), {
                credentials: 'same-origin',
                headers: { 'X-Requested-With': 'XMLHttpRequest' }
            }).then(function (response) {
                return response.json().catch(function () { return null; }).then(function (data) {
                    return response.status === 404 ? { gone: true } : data;
                });
            }).then(function (data) {
                release();
                // crm#5203: задачи больше нет (истёк срок хранения задач, а в истории диалога
                // ход остался «в работе») — ждать нечего.
                if (data && data.gone && jobId === self.pollJobId) {
                    self.answered[jobId] = true;
                    self.replaceThinking('Ответ на этот вопрос не сохранился. Повторите вопрос.');
                    self.endWaiting();
                    return;
                }
                // Нет данных — временный сбой/таймаут опроса, продолжаем ждать.
                if (!data || !data.job) return;
                self.routeJob(data.job, true);
            }).catch(function () {
                release();
                // Сетевой сбой опроса не фатален: задача жива на сервере.
            });
        },

        // --- восстановление при открытии (в т.ч. из другого браузера) ---

        // crm#5203: открывается запомненный диалог, а без него — последний по времени.
        resume: function () {
            if (this.resumeChecked) return;
            this.resumeChecked = true;
            if (this.localActivity) return;
            if (typeof fetch === 'undefined') return;
            var stored = this.storage('getItem', null, this.conversationKey());
            if (this.isChatId(stored)) this.conversationId = stored;
            this.loadConversation(this.conversationId || 'latest');
        },

        // --- crm#5203: диалоги ---

        conversationKey: function () {
            return 'integram.aiAgent.conversation.' + this.getCurrentDbName() + '.' + this.getCurrentUserName();
        },

        isChatId: function (id) {
            return typeof id === 'string' && /^[a-f0-9]{8,64}$/.test(id);
        },

        newChatId: function () {
            var hex = '';
            var c = typeof crypto !== 'undefined' && crypto.getRandomValues ? crypto : null;
            var bytes = c ? c.getRandomValues(new Uint8Array(16)) : null;
            for (var i = 0; i < 16; i++) {
                var b = bytes ? bytes[i] : Math.floor(Math.random() * 256);
                hex += (b < 16 ? '0' : '') + b.toString(16);
            }
            return hex;
        },

        setConversation: function (id) {
            this.conversationId = id;
            this.storage('setItem', id, this.conversationKey());
        },

        getConversationUrl: function (id) {
            return this.getAgentUrl() + '&conversation=' + encodeURIComponent(id);
        },

        getConversationsUrl: function () {
            return this.getAgentUrl() + '&conversations=1';
        },

        // Лента диалога с сервера. Диалога ещё нет (новый чат без вопросов или удалён) —
        // пустая лента с этим id; для 'latest' — новый диалог.
        loadConversation: function (id) {
            var self = this;
            fetch(this.getConversationUrl(id), {
                credentials: 'same-origin',
                headers: { 'X-Requested-With': 'XMLHttpRequest' }
            }).then(function (response) {
                return response.json().catch(function () { return null; });
            }).then(function (data) {
                // Ответ опоздал: пользователь уже пишет, начал новый чат или открыл другой.
                if (self.localActivity || (id === 'latest' ? !!self.conversationId : id !== self.conversationId)) return;
                var chat = data && data.conversation;
                if (chat && self.isChatId(chat.id)) {
                    self.setConversation(chat.id);
                    self.renderConversation(chat);
                    return;
                }
                if (!self.conversationId) self.setConversation(self.newChatId());
                // Сервер без диалогов отдаёт последнюю задачу, как раньше.
                if (data && data.job) self.restoreJob(data.job);
            }).catch(function () {
                if (!self.conversationId) self.setConversation(self.newChatId());
            });
        },

        // Лента с нуля: приветствие и ходы диалога. Незавершённый ход — «думает» и опрос.
        clearFeed: function () {
            this.stopPolling();
            this.endWaiting();
            this.rendered = {};
            this.answered = {};
            this.planButtons = {};
            if (!this.messages) return;
            this.messages.innerHTML = '';
            for (var i = 0; i < this.greeting.length; i++) this.messages.appendChild(this.greeting[i]);
        },

        renderConversation: function (chat) {
            this.clearFeed();
            var turns = chat && Array.isArray(chat.turns) ? chat.turns : [];
            for (var i = 0; i < turns.length; i++) this.restoreJob(turns[i]);
            this.scrollToBottom();
        },

        newConversation: function () {
            this.localActivity = false;
            this.clearFeed();
            this.setConversation(this.newChatId());
            this.closeChats();
            if (this.input) this.input.focus();
        },

        openConversation: function (id) {
            if (!this.isChatId(id)) return;
            this.closeChats();
            if (id === this.conversationId) return;
            this.localActivity = false;
            this.clearFeed();
            this.setConversation(id);
            this.loadConversation(id);
        },

        // crm#5849: открыть панель на конкретной нити по вызову со страницы — кнопки
        // «Обсудить с ИИ» (чат задачи) и «Дайджест» демо-трекера. id — готовый
        // conversation id (нижний hex, isChatId); лента нити загружается с сервера,
        // нить запоминается текущей (тот же ключ, что у «Чатов»). Не вошедшему (и
        // guest) — false и ни одного запроса, как в init (aiAgentRequireUser).
        openThread: function (id) {
            if (!this.isAgentAllowed() || !this.panel || !this.isChatId(id)) return false;
            this.openPanel();
            this.openConversation(id);
            return true;
        },

        // Кнопки «Новый чат» и «Чаты» — в шапке перед «Закрыть», список чатов — под шапкой.
        // Создаются здесь, а не в разметке: панель чата есть и в собственных шаблонах баз.
        initConversations: function () {
            this.greeting = this.messages && this.messages.children ? Array.prototype.slice.call(this.messages.children) : [];
            var header = this.closeBtn ? this.closeBtn.parentNode : null;
            if (!header || !header.insertBefore || !header.parentNode) return;
            var self = this;
            var bar = this.el('div', 'ai-agent-header-actions');
            var btn = function (icon, title, handler) {
                var b = self.el('button', 'ai-chat-icon-btn');
                b.type = 'button';
                b.title = title;
                b.setAttribute('aria-label', title);
                b.innerHTML = '<i class="pi ' + icon + '"></i>';
                b.addEventListener('click', handler);
                bar.appendChild(b);
                return b;
            };
            this.newChatBtn = btn('pi-plus', 'Новый чат', function () { self.newConversation(); });
            this.chatsBtn = btn('pi-history', 'Чаты', function () { self.toggleChats(); });
            this.chatsBtn.setAttribute('aria-expanded', 'false');
            this.settingsBtn = btn('pi-cog', 'Модель ИИ', function () { self.toggleSettings(); });
            this.settingsBtn.setAttribute('aria-expanded', 'false');
            header.insertBefore(bar, this.closeBtn);
            bar.appendChild(this.closeBtn);

            // crm#5498: окно выбора модели (js/ai-agent-settings.js грузится по первому нажатию).
            this.settingsEl = this.el('div', 'ai-agent-settings');
            this.settingsEl.hidden = true;
            header.parentNode.insertBefore(this.settingsEl, header.nextSibling);

            this.chatsEl = this.el('div', 'ai-agent-chats');
            this.chatsEl.hidden = true;
            this.chatsEl.setAttribute('role', 'list');
            this.chatsEl.setAttribute('aria-label', 'Чаты');
            header.parentNode.insertBefore(this.chatsEl, header.nextSibling);
        },

        toggleSettings: function () {
            var self = this;
            if (!this.settingsEl) return;
            var run = function () {
                var open = window.AiAgentSettings.toggle(self, self.settingsEl);
                self.settingsBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
            };
            if (window.AiAgentSettings) return run();
            var s = document.createElement('script');
            s.src = '/js/ai-agent-settings.js?v=1251';
            s.onload = run;
            document.head.appendChild(s);
        },

        closeChats: function () {
            if (!this.chatsEl) return;
            this.chatsEl.hidden = true;
            if (this.chatsBtn) this.chatsBtn.setAttribute('aria-expanded', 'false');
        },

        toggleChats: function () {
            if (!this.chatsEl) return;
            if (!this.chatsEl.hidden) { this.closeChats(); return; }
            this.chatsEl.hidden = false;
            if (this.chatsBtn) this.chatsBtn.setAttribute('aria-expanded', 'true');
            this.chatsEl.innerHTML = '';
            this.chatsEl.appendChild(this.el('div', 'ai-agent-chats-note', 'Загрузка…'));
            var self = this;
            fetch(this.getConversationsUrl(), {
                credentials: 'same-origin',
                headers: { 'X-Requested-With': 'XMLHttpRequest' }
            }).then(function (response) {
                return response.json().catch(function () { return null; });
            }).then(function (data) {
                self.renderChats(data && Array.isArray(data.conversations) ? data.conversations : []);
            }).catch(function () {
                self.renderChats(null);
            });
        },

        // Дата в списке: сегодня — время, иначе день и месяц (год — если не текущий).
        chatDate: function (sec, nowMs) {
            if (!(sec > 0)) return '';
            var d = new Date(sec * 1000), now = new Date(nowMs || this.now());
            var pad = function (n) { return (n < 10 ? '0' : '') + n; };
            if (d.toDateString() === now.toDateString()) return pad(d.getHours()) + ':' + pad(d.getMinutes());
            var s = pad(d.getDate()) + '.' + pad(d.getMonth() + 1);
            return d.getFullYear() === now.getFullYear() ? s : s + '.' + d.getFullYear();
        },

        renderChats: function (list) {
            if (!this.chatsEl) return;
            var self = this;
            this.chatsEl.innerHTML = '';
            if (!list) {
                this.chatsEl.appendChild(this.el('div', 'ai-agent-chats-note', 'Не удалось загрузить список чатов.'));
                return;
            }
            if (!list.length) {
                this.chatsEl.appendChild(this.el('div', 'ai-agent-chats-note', 'Пока нет сохранённых чатов.'));
                return;
            }
            list.forEach(function (chat) {
                if (!chat || !self.isChatId(chat.id)) return;
                var row = self.el('div', 'ai-agent-chat-item' + (chat.id === self.conversationId ? ' is-active' : ''));
                row.setAttribute('role', 'listitem');
                var open = self.el('button', 'ai-agent-chat-open');
                open.type = 'button';
                open.appendChild(self.el('span', 'ai-agent-chat-title', self.blockText(chat.title, 200) || 'Новый чат'));
                open.appendChild(self.el('span', 'ai-agent-chat-date', self.chatDate(chat.updatedAt)));
                open.addEventListener('click', function () { self.openConversation(chat.id); });
                row.appendChild(open);
                // Удаление в два нажатия: первое спрашивает, второе удаляет.
                var del = self.el('button', 'ai-agent-chat-delete');
                del.type = 'button';
                del.title = 'Удалить чат';
                del.setAttribute('aria-label', 'Удалить чат');
                del.innerHTML = '<i class="pi pi-trash"></i>';
                del.addEventListener('click', function () {
                    if (!del.classList.contains('is-confirm')) {
                        del.classList.add('is-confirm');
                        del.title = 'Нажмите ещё раз, чтобы удалить';
                        del.setAttribute('aria-label', del.title);
                        return;
                    }
                    self.deleteConversation(chat.id, row);
                });
                row.appendChild(del);
                self.chatsEl.appendChild(row);
            });
        },

        deleteConversation: function (id, row) {
            var self = this;
            var form = new FormData();
            form.append('_xsrf', this.getXsrfToken());
            form.append('action', 'delete_conversation');
            form.append('conversation', id);
            fetch(this.getAgentUrl(), {
                method: 'POST',
                body: form,
                credentials: 'same-origin',
                headers: { 'X-Requested-With': 'XMLHttpRequest' }
            }).then(function (response) {
                if (!response.ok) return;
                if (row && row.parentNode && row.parentNode.removeChild) row.parentNode.removeChild(row);
                if (id === self.conversationId) self.newConversation();
            }).catch(function () {});
        },

        restoreJob: function (job) {
            if (!job || !job.id || this.rendered[job.id]) return;
            this.addMessage('user', job.message || '(вложения)');
            this.rendered[job.id] = true;

            if (job.status === 'done') {
                this.answered[job.id] = true;
                var wrap = this.addMessage('assistant', this.getAssistantContent(job.result) || 'ИИ-агент не вернул ответ.',
                    null, this.getAssistantBlocks(job.result));
                if (job.result && job.result.plan) this.renderPlan(wrap, job.result.plan);
                this.renderQuota(wrap, job.quota || (job.result && job.result.quota));
                return;
            }
            if (job.status === 'error') {
                this.answered[job.id] = true;
                this.addMessage('assistant', this.getErrorText(job.result) || job.error || 'ИИ-агент завершил работу с ошибкой.');
                return;
            }
            // Задача ещё выполняется — показываем «думает» и продолжаем опрос.
            this.currentBubble = this.addThinkingBubble();
            this.beginWaiting(job.id);
            this.ensurePolling(job.id);
            this.setProgress(job.progress);
        },

        // --- сообщения ленты ---

        getAssistantContent: function (data) {
            if (!data) return '';
            if (data.assistant && typeof data.assistant.content === 'string') return data.assistant.content;
            if (typeof data.content === 'string') return data.content;
            if (typeof data.message === 'string') return data.message;
            return '';
        },

        getAssistantBlocks: function (data) {
            var blocks = data && data.assistant ? data.assistant.blocks : (data ? data.blocks : null);
            return Array.isArray(blocks) ? blocks : null;
        },

        getErrorText: function (data) {
            if (!data) return '';
            if (typeof data.error === 'string') return data.error;
            if (data.error && data.error.message) return data.error.message;
            return '';
        },

        // #5637: остаток включённого объёма / лимита вопросов из quota ответа агента (старый агент — без неё).
        quotaText: function (q) {
            if (!q || typeof q !== 'object') return '';
            var isNum = function (v) { return typeof v === 'number' && isFinite(v) && v >= 0; };
            if (isNum(q.included_left)) return 'ИИ: включено ещё ' + Math.floor(q.included_left) + ' ед.';
            if (isNum(q.rate_left) && isNum(q.rate_limit)) {
                var text = 'Осталось ' + Math.floor(q.rate_left) + ' из ' + Math.floor(q.rate_limit) + ' вопросов';
                var d = typeof q.rate_reset === 'string' ? new Date(q.rate_reset) : null;
                if (d && !isNaN(d.getTime())) {
                    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
                    text += ', обновится в ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
                }
                return text;
            }
            return '';
        },

        renderQuota: function (wrap, q) {
            var text = this.quotaText(q);
            if (!wrap || !text) return;
            var line = document.createElement('div');
            line.className = 'ai-agent-quota text-muted';
            line.textContent = text;
            wrap.appendChild(line);
        },

        addMessage: function (role, text, payUrl, blocks) {
            if (!this.messages) return null;
            var wrap = document.createElement('div');
            wrap.className = 'ai-chat-message ' + (role === 'user' ? 'ai-chat-message-user' : 'ai-chat-message-assistant');

            var author = document.createElement('div');
            author.className = 'ai-chat-message-author';
            author.textContent = role === 'user' ? 'Вы' : 'ИИ-агент';
            wrap.appendChild(author);

            var body = document.createElement('div');
            body.className = 'ai-chat-message-text';
            this.fillBody(body, text, blocks);
            wrap.appendChild(body);

            if (payUrl) this.appendPayLink(wrap, payUrl);

            this.messages.appendChild(wrap);
            this.scrollToBottom();
            return wrap;
        },

        appendPayLink: function (wrap, payUrl) {
            var link = document.createElement('a');
            link.className = 'ai-chat-message-pay';
            link.href = payUrl;
            link.target = '_blank';
            link.rel = 'noopener';
            link.textContent = 'Перейти к оплате';
            wrap.appendChild(link);
        },

        // «Пузырь» агента с анимированным индикатором набора и подписью ожидания.
        addThinkingBubble: function () {
            if (!this.messages) return null;
            var wrap = document.createElement('div');
            wrap.className = 'ai-chat-message ai-chat-message-assistant ai-chat-message-thinking';

            var author = document.createElement('div');
            author.className = 'ai-chat-message-author';
            author.textContent = 'ИИ-агент';
            wrap.appendChild(author);

            var body = document.createElement('div');
            body.className = 'ai-chat-message-text';

            var dots = document.createElement('span');
            dots.className = 'ai-agent-typing';
            dots.setAttribute('aria-hidden', 'true');
            dots.innerHTML = '<i></i><i></i><i></i>';
            body.appendChild(dots);

            var label = document.createElement('span');
            label.className = 'ai-agent-thinking-label';
            label.textContent = this.waitMessage(0);
            body.appendChild(label);

            wrap.appendChild(body);
            this.messages.appendChild(wrap);
            this.scrollToBottom();
            return { el: wrap, label: label };
        },

        // Заменяет «думает»-пузырь готовым ответом (или создаёт новое сообщение) и
        // возвращает элемент сообщения.
        replaceThinking: function (text, payUrl, blocks) {
            var bubble = this.currentBubble;
            var wrap = null;
            if (bubble && bubble.el) {
                wrap = bubble.el;
                bubble.el.className = 'ai-chat-message ai-chat-message-assistant';
                var body = bubble.el.querySelector('.ai-chat-message-text');
                if (body) {
                    body.innerHTML = '';
                    this.fillBody(body, text, blocks);
                }
                if (payUrl) this.appendPayLink(bubble.el, payUrl);
                this.scrollToBottom();
            } else {
                wrap = this.addMessage('assistant', text, payUrl, blocks);
            }
            this.currentBubble = null;
            return wrap;
        },

        // --- python2node#849: структурный ответ агента ---
        //
        // Блоки рисуются только известных типов (text, table, records, actions) и только через
        // textContent/setAttribute: строки агента в innerHTML не попадают никогда. Ссылки —
        // только пути внутри текущей базы (object|report|edit_obj/<id>…). Нет годных блоков —
        // показываем content, как раньше.

        maxBlocks: 20,
        maxTableRows: 50,
        dbPathRe: /^(?:object|report|edit_obj)\/[0-9]{1,12}\/?(?:\?[^\s"'<>#\\`]*)?$/,

        fillBody: function (body, text, blocks) {
            var nodes = this.renderBlocks(blocks);
            body.textContent = nodes.length ? '' : text;
            if (!nodes.length) return;
            body.classList.add('ai-chat-message-rich');
            for (var i = 0; i < nodes.length; i++) body.appendChild(nodes[i]);
        },

        dbHref: function (path) {
            path = typeof path === 'string' ? path.trim() : '';
            if (!this.dbPathRe.test(path)) return null;
            return '/' + encodeURIComponent(this.getCurrentDbName()) + '/' + path;
        },

        positiveId: function (v) {
            if (typeof v === 'number' && v > 0 && v < 1e12 && Math.floor(v) === v) return v;
            if (typeof v === 'string' && /^[0-9]{1,12}$/.test(v) && +v > 0) return +v;
            return 0;
        },

        blockText: function (v, limit) {
            if (v === null || v === undefined || typeof v === 'object') return '';
            return String(v).slice(0, limit || 500);
        },

        el: function (tag, className, text) {
            var node = document.createElement(tag);
            if (className) node.className = className;
            if (text !== undefined) node.textContent = text;
            return node;
        },

        link: function (href, text, className) {
            var a = this.el('a', className, text);
            a.setAttribute('href', href);
            a.setAttribute('target', '_blank');
            a.setAttribute('rel', 'noopener');
            return a;
        },

        renderBlocks: function (blocks) {
            var out = [];
            if (!Array.isArray(blocks)) return out;
            for (var i = 0; i < blocks.length && out.length < this.maxBlocks; i++) {
                var b = blocks[i], node = null;
                if (!b || typeof b !== 'object') continue;
                if (b.type === 'text') node = this.renderTextBlock(b);
                else if (b.type === 'table') node = this.renderTableBlock(b);
                else if (b.type === 'records') node = this.renderRecordsBlock(b);
                else if (b.type === 'actions') node = this.renderActionsBlock(b);
                if (node) out.push(node);
            }
            return out;
        },

        renderTextBlock: function (b) {
            var text = this.blockText(b.text, 4000);
            return text ? this.el('div', 'ai-chat-block ai-chat-block-text', text) : null;
        },

        renderTableBlock: function (b) {
            var self = this;
            var columns = Array.isArray(b.columns) ? b.columns.slice(0, 20).map(function (c) { return self.blockText(c, 100); }) : [];
            if (!columns.length) return null;
            var rows = Array.isArray(b.rows) ? b.rows.slice(0, this.maxTableRows) : [];
            var wrap = this.el('div', 'ai-chat-block ai-chat-block-table');
            var title = this.blockText(b.title, 200);
            if (title) wrap.appendChild(this.el('div', 'ai-chat-block-title', title));

            var scroller = this.el('div', 'ai-chat-table-scroll');
            var table = this.el('table', 'ai-chat-table');
            var head = this.el('thead'), headRow = this.el('tr');
            columns.forEach(function (c) { headRow.appendChild(self.el('th', '', c)); });
            head.appendChild(headRow);
            table.appendChild(head);
            var tbody = this.el('tbody');
            rows.forEach(function (r) {
                var cells = Array.isArray(r) ? r : [r];
                var tr = self.el('tr');
                for (var c = 0; c < columns.length; c++) tr.appendChild(self.el('td', '', self.blockText(cells[c])));
                tbody.appendChild(tr);
            });
            table.appendChild(tbody);
            scroller.appendChild(table);
            wrap.appendChild(scroller);

            var total = this.positiveId(b.total);
            var more = this.dbHref(b.more);
            if (more) {
                wrap.appendChild(this.link(more, 'Показать всё' + (total ? ' (' + total + ')' : ''), 'ai-chat-block-more'));
            } else if (total > rows.length) {
                wrap.appendChild(this.el('div', 'ai-chat-block-note', 'Показано ' + rows.length + ' из ' + total));
            }
            return wrap;
        },

        renderRecordsBlock: function (b) {
            var self = this;
            var list = this.el('ul', 'ai-chat-records');
            (Array.isArray(b.items) ? b.items.slice(0, 50) : []).forEach(function (it) {
                if (!it || typeof it !== 'object') return;
                var t = self.positiveId(it.t), id = self.positiveId(it.id);
                var href = t && id ? self.dbHref('object/' + t + '/?F_I=' + id) : null;
                if (!href) return;
                var li = self.el('li');
                li.appendChild(self.link(href, self.blockText(it.label, 200) || '#' + id));
                list.appendChild(li);
            });
            if (!list.children.length) return null;
            var wrap = this.el('div', 'ai-chat-block ai-chat-block-records');
            var title = this.blockText(b.title, 200);
            if (title) wrap.appendChild(this.el('div', 'ai-chat-block-title', title));
            wrap.appendChild(list);
            return wrap;
        },

        renderActionsBlock: function (b) {
            var self = this;
            var wrap = this.el('div', 'ai-chat-block ai-chat-block-actions');
            var buttons = [];
            (Array.isArray(b.items) ? b.items.slice(0, 6) : []).forEach(function (it) {
                if (!it || typeof it !== 'object') return;
                var label = self.blockText(it.label, 60);
                var message = self.blockText(it.message, 1000).trim();
                var href = self.dbHref(it.href);
                if (!label) return;
                if (message) {
                    var btn = self.el('button', 'ai-chat-action', label);
                    btn.setAttribute('type', 'button');
                    btn.addEventListener('click', function () {
                        if (self.sending) return;
                        buttons.forEach(function (x) { x.disabled = true; });
                        self.send(message);
                    });
                    buttons.push(btn);
                    wrap.appendChild(btn);
                } else if (href) {
                    wrap.appendChild(self.link(href, label, 'ai-chat-action'));
                }
            });
            return wrap.children.length ? wrap : null;
        },

        scrollToBottom: function () {
            var body = this.messages ? this.messages.parentNode : null;
            if (body && typeof body.scrollTop === 'number') body.scrollTop = body.scrollHeight;
        },

        now: function () {
            return (typeof Date !== 'undefined' && Date.now) ? Date.now() : 0;
        }
    };

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', function () { IntegramAiAgentChat.init(); });
        } else {
            IntegramAiAgentChat.init();
        }
    }

    if (typeof window !== 'undefined') window.IntegramAiAgentChat = IntegramAiAgentChat;
    if (typeof module !== 'undefined' && module.exports) module.exports = IntegramAiAgentChat;
})();
