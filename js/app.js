// ============================================================
// Theme management
// ============================================================
class ThemeManager {
    constructor() {
        this.theme = localStorage.getItem('theme') || 'light';
        this.applyTheme();
    }

    applyTheme() {
        document.documentElement.setAttribute('data-theme', this.theme);
        this.updateThemeButton();
    }

    toggleTheme() {
        this.theme = this.theme === 'light' ? 'dark' : 'light';
        localStorage.setItem('theme', this.theme);
        this.applyTheme();
    }

    updateThemeButton() {
        const isDark = this.theme === 'dark';
        // Update cabinet user menu structure (theme-icon + theme-value spans)
        const themeIcon = document.getElementById('theme-icon');
        const themeValue = document.getElementById('theme-value');
        if (themeIcon) {
            themeIcon.textContent = isDark ? '☀️' : '🌙';
        }
        if (themeValue) {
            themeValue.textContent = isDark ? 'Светлая' : 'Темная';
        }
        // Fallback for index.html simple theme toggle button (no structured spans)
        if (!themeIcon && !themeValue) {
            const themeToggle = document.getElementById('theme-toggle');
            if (themeToggle) {
                themeToggle.innerHTML = (isDark ? '☀️ ' : '🌙 ') + '<span>' + (isDark ? 'Светлая' : 'Темная') + '</span>';
            }
        }
    }
}

// ============================================================
// Cookie utilities
// ============================================================
const CookieUtil = {
    get(name) {
        const match = document.cookie.match(new RegExp('(?:^|; )' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=([^;]*)'));
        return match ? decodeURIComponent(match[1]) : null;
    },
    set(name, value, days) {
        let expires = '';
        if (days) {
            const d = new Date();
            d.setTime(d.getTime() + days * 24 * 60 * 60 * 1000);
            expires = '; expires=' + d.toUTCString();
        }
        document.cookie = name + '=' + encodeURIComponent(value) + expires + '; path=/';
    },
    delete(name) {
        document.cookie = name + '=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/';
        // Метка idbs_<db> живёт парой с HttpOnly-кукой idb_<db> (python2node#1043)
        if (name.startsWith('idb_')) {
            document.cookie = 'idbs_' + name.slice(4) + '=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/';
        }
    },
    getAllIdb() {
        // Returns array of db names with a login: idb_* cookies are HttpOnly (python2node#1043),
        // so the page sees their idbs_* markers; a readable idb_* is a cookie set before that.
        const result = [];
        const cookies = document.cookie.split(';');
        for (const c of cookies) {
            const name = c.trim().split('=')[0].trim();
            const prefix = name.startsWith('idbs_') ? 5 : (name.startsWith('idb_') ? 4 : 0);
            const dbName = prefix ? name.slice(prefix) : '';
            if (dbName && !result.includes(dbName)) result.push(dbName);
        }
        return result;
    }
};

// ============================================================
// API Configuration
// ============================================================

// Scheme the front-end talks to the API over. Derived from how the page itself
// is served (window.location.protocol) rather than a hardcoded 'https://', so an
// on-prem install reached over plain HTTP — or over self-signed HTTPS the browser
// hasn't been told to trust — can still log in instead of failing with
// ERR_CERT_AUTHORITY_INVALID. The public service is served over HTTPS, so behavior
// there is unchanged. (#3962)
function apiScheme() {
    return window.location.protocol === 'http:' ? 'http://' : 'https://';
}

class ApiConfig {
    constructor() {
        this.host = localStorage.getItem('apiHost') || window.location.host;
        this.yandexClientId = '959da92b09364e42bf4c7704db0b992f';
    }

    getBaseUrl(db) {
        return apiScheme() + this.host + '/' + db;
    }

    hasYandexAuth() {
        return !!(this.yandexClientId && this.yandexClientId.length > 0);
    }
}

// ============================================================
// Token validation
// ============================================================
async function validateToken(host, dbName) {
    // GET https://{host}/{db}/xsrf?JSON
    // Returns { _xsrf, token, user, ... } on success; on failure logs and deletes cookie
    const url = apiScheme() + host + '/' + dbName + '/xsrf?JSON';
    try {
        const response = await fetch(url, { method: 'GET', credentials: 'include' });
        if (!response.ok) {
            console.log('[auth] xsrf check failed for ' + dbName + ': HTTP ' + response.status);
            CookieUtil.delete('idb_' + dbName);
            return null;
        }
        const data = await response.json();
        if (!data || !data._xsrf) {
            console.log('[auth] xsrf check: no valid token for ' + dbName, data);
            CookieUtil.delete('idb_' + dbName);
            return null;
        }
        return data;
    } catch (err) {
        console.log('[auth] xsrf check error for ' + dbName + ':', err);
        CookieUtil.delete('idb_' + dbName);
        return null;
    }
}

// Issue #2906: a returning visitor who already holds a valid auth token should not
// be bothered with the captcha. idb_* cookies are checked for validity one by one
// (GET xsrf); a valid response keeps the cookie, a failed one deletes it (see
// validateToken). Returns true if at least one non-guest token is valid.
//
// Issue #2930: don't keep iterating over ALL tokens once the answer is known. We
// only need to confirm that *some* valid non-guest token exists to bypass the
// captcha, so we short-circuit as soon as the first valid token is found instead
// of issuing a network request for every remaining cookie on every page load.
// (Stale cookies for the not-yet-checked dbs are cleaned up lazily when those dbs
// are actually validated.)
//
// backlogram#930: с probeDb решение сначала берётся у сервера (serverCaptchaBypass) —
// он видит HttpOnly-куки idb_*; перебор меток idbs_* ниже — только когда сервер не ответил.
async function hasValidAuthToken(host, probeDb) {
    if (probeDb) {
        const server = await serverCaptchaBypass(host, probeDb);
        if (server !== null) return server;
    }
    const dbNames = CookieUtil.getAllIdb();
    for (const db of dbNames) {
        const data = await validateToken(host, db);
        // Guest sessions are not real authentications and must not bypass the captcha.
        if (data && data.user && data.user !== 'guest') {
            return true;
        }
    }
    return false;
}

// ideav/backlogram#930: куки входа idb_* — HttpOnly, странице видны только метки idbs_*,
// а метки ставит не каждый путь входа и снимает validateToken при сбое. Сервер видит сами
// куки: GET /{db}/_captcha?JSON → { bypass }. true/false — ответ сервера; null — ответа нет
// (ядро без _captcha, сбой сети), тогда решает перебор меток hasValidAuthToken.
async function serverCaptchaBypass(host, db) {
    try {
        const response = await fetch(apiScheme() + host + '/' + encodeURIComponent(db) + '/_captcha?JSON',
            { method: 'GET', credentials: 'include' });
        if (!response.ok) return null;
        const data = await response.json();
        return data && typeof data.bypass === 'boolean' ? data.bypass : null;
    } catch (err) {
        return null;
    }
}

// ============================================================
// Password reset into a DB the user does not have (issue #691)
// ============================================================
// Имя базы, которую пользователь ввёл при сбросе пароля, но которой у него нет.
// Пароль тогда уходит от ЛК, а ЛК при входе предлагает создать эту базу (js/cabinet.js).
const WANTED_DB_KEY = 'integram_wanted_db';
const RESET_OK_MESSAGES = ['NEW_PWD', 'MAIL', 'SMS'];

// Базы нет вовсе (404 [{error}], dBNotExists, не-JSON «Invalid database») или
// пользователя нет в этой базе (WRONG_DB, WRONG_CONT).
function isNoSuchDbForUser(data) {
    if (data === null || data === undefined || Array.isArray(data)) return true;
    return ['dBNotExists', 'WRONG_DB', 'WRONG_CONT'].includes(data.message);
}

function rememberWantedDb(name) {
    try {
        if (name) localStorage.setItem(WANTED_DB_KEY, name);
        else localStorage.removeItem(WANTED_DB_KEY);
    } catch (e) { /* storage disabled — the cabinet just won't ask */ }
}

// ============================================================
// Notification utility
// ============================================================
function showToast(message, type = 'info') {
    const existing = document.querySelectorAll('.integram-toast');
    existing.forEach(t => t.remove());

    const toast = document.createElement('div');
    toast.className = `integram-toast integram-toast-${type}`;
    toast.textContent = message;
    toast.style.cssText = `
        position: fixed;
        top: 20px;
        right: 20px;
        padding: 12px 24px;
        border-radius: 4px;
        color: white;
        z-index: 10000;
        font-family: sans-serif;
        font-size: 14px;
        box-shadow: 0 2px 8px rgba(0,0,0,0.2);
        background-color: ${type === 'error' ? '#dc3545' : type === 'success' ? '#28a745' : '#17a2b8'};
        cursor: pointer;
    `;
    document.body.appendChild(toast);

    const remove = () => { if (toast.parentNode) toast.remove(); };
    setTimeout(remove, 5000);
    toast.addEventListener('click', remove);
}

// ============================================================
// Цели Метрики регистрации (ideav/courses#26)
// ============================================================
// Счётчик ideav.ru подключён в start.html. Регистрация принята (письмо подтверждения ушло) →
// цель reg_ok; пришёл с лендинга курсов (cookie ig_src ставит кнопка «Стать агентом» на
// ideav.ru/kurs/) → ещё и цель kurs_agent_reg. Метки ig_src и ig_utm (реклама, её читает ядро)
// одноразовые: после регистрации снимаются.
// Без Метрики на странице (on-prem) — ничего не делает.
const REG_METRIKA_ID = 108758829;
function reachRegistrationGoal() {
    const src = CookieUtil.get('ig_src');
    try {
        if (typeof window.ym === 'function') {
            window.ym(REG_METRIKA_ID, 'reachGoal', 'reg_ok', src ? { src: src } : undefined);
            if (src === 'kurs-agents') window.ym(REG_METRIKA_ID, 'reachGoal', 'kurs_agent_reg');
        }
    } catch (e) { /* цель не важнее регистрации */ }
    if (src) CookieUtil.delete('ig_src');
    if (CookieUtil.get('ig_utm') !== null) CookieUtil.delete('ig_utm');
}

// ============================================================
// Yandex SmartCaptcha helpers
// ============================================================
function getCaptchaToken(containerId) {
    const container = document.getElementById(containerId);
    if (!container) return '';
    if (window.smartCaptcha) {
        const widgetId = container.dataset.widgetId;
        if (widgetId !== undefined) {
            return window.smartCaptcha.getResponse(parseInt(widgetId, 10)) || null;
        }
    }
    // Fallback: hidden input rendered by the widget
    const input = container.querySelector('input[name="smart-token"]');
    return input ? (input.value || null) : null;
}

// Issue #564 (backlogram): отличаем «капча не решена» от «капча не появилась вовсе».
// Если скрипт капчи не загрузился (домен заблокирован, Яндекс недоступен), в контейнере
// нет ни виджета, ни его скрытого input — требовать токен бессмысленно, это запирает
// форму входа. Сервер (index.php, case "auth") проверяет капчу только тогда, когда
// smart-token реально прислан.
function isCaptchaRendered(containerId) {
    const container = document.getElementById(containerId);
    if (!container) return false;
    if (window.smartCaptcha && container.dataset.widgetId !== undefined) return true;
    if (!container.querySelector) return false;
    return !!container.querySelector('input[name="smart-token"]');
}

function resetCaptcha(containerId) {
    const container = document.getElementById(containerId);
    if (!container || !window.smartCaptcha) return;
    const widgetId = container.dataset.widgetId;
    if (widgetId !== undefined) {
        window.smartCaptcha.reset(parseInt(widgetId, 10));
    }
}

// Issue #5939: успешный вход уходит со страницы редиректом, и флаги «запрос уже идёт» остаются
// поднятыми. Кнопка «Назад» возвращает страницу из bfcache вместе с этим состоянием — форма
// молча не отвечает. fn снимает такие флаги при возврате страницы из bfcache.
function onBfcacheRestore(fn) {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    window.addEventListener('pageshow', (e) => { if (e && e.persisted) fn(); });
}

// ============================================================
// Yandex OAuth
// ============================================================
class YandexAuthManager {
    constructor(apiConfig) {
        this.apiConfig = apiConfig;
        // Use the current origin so the redirect_uri always matches the host the user is on.
        // This must exactly match what the backend sends in the token-exchange request
        // (index.php uses HTTP_HOST for the same reason).
        this.redirectUri = window.location.origin + '/auth.asp';
        this._inProgress = false;
    }

    isEnabled() {
        return this.apiConfig.hasYandexAuth();
    }

    initiateLogin(db) {
        if (!this.isEnabled()) {
            showToast('Yandex OAuth не настроен. Укажите Client ID в настройках.', 'error');
            return;
        }
        // Guard against double-click / rapid re-entry: once the browser is already
        // navigating to Yandex the flag stays set; it is never reset in this page
        // lifecycle because window.location.href causes a navigation away.
        if (this._inProgress) return;
        this._inProgress = true;
        // Encode the selected DB in state so the backend can redirect after auth.
        // Format: "yandex" or "yandex:<db>" — backend detects Yandex by the "yandex" prefix.
        var state = 'yandex';
        if (db && db !== 'my') {
            state = 'yandex:' + encodeURIComponent(db);
        }
        const params = new URLSearchParams({
            response_type: 'code',
            client_id: this.apiConfig.yandexClientId,
            redirect_uri: this.redirectUri,
            state: state
        });
        window.location.href = 'https://oauth.yandex.ru/authorize?' + params.toString();
    }
}

// ============================================================
// Вход по QR-коду (issue #4667)
// ------------------------------------------------------------
// Сервер выдаёт временный код и секрет: код уходит в QR, секрет остаётся здесь.
// Токен по опросу отдают только тому, кто знает оба, поэтому снятый с экрана
// QR чужой сессии не открывает.
//
// Опрос, а не веб-сокет: Apache+mod_php держит на каждое соединение отдельный
// воркер, а ждать нужно не дольше двух минут — 60 коротких запросов дешевле
// занятого воркера и не требуют отдельного ws-сервера.
// ============================================================
class QrLoginManager {
    constructor(onAuthorized) {
        this.onAuthorized = onAuthorized;
        this.pollTimer = null;
        this.tickTimer = null;
        this.db = '';
        this.session = null;
        this.expiresAt = 0;
    }

    isSupported() {
        return typeof window.qrcode === 'function';
    }

    _el(id) {
        return document.getElementById(id);
    }

    _setStatus(text, isError) {
        const status = this._el('qr-login-status');
        if (!status) return;
        status.textContent = text;
        status.classList.toggle('qr-login-error', !!isError);
    }

    async start(db) {
        this.stop();
        this.db = db;
        const codeBox = this._el('qr-login-code');
        const refreshBtn = this._el('qr-refresh-btn');
        if (refreshBtn) refreshBtn.style.display = 'none';
        if (codeBox) {
            codeBox.innerHTML = '';
            codeBox.classList.remove('qr-login-expired');
        }
        this._renderPair('');
        this._setStatus('Готовим код…', false);
        try {
            const response = await fetch(`${encodeURIComponent(db)}/qrnew?JSON`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: ''
            });
            const data = await response.json();
            if (!response.ok || !data || !data.code || !data.secret || !data.url) {
                this._fail((data && data.error) || 'Не удалось получить код');
                return;
            }
            this.session = data;
            this.expiresAt = Date.now() + (data.ttl || 120) * 1000;
            this._render(data.url);
            this._renderPair(data.pair);
            this._tick();
            this.tickTimer = setInterval(() => this._tick(), 1000);
            this.pollTimer = setInterval(() => this._poll(), 2000);
        } catch (err) {
            this._fail(err.message || 'Не удалось получить код');
        }
    }

    stop() {
        if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
        if (this.tickTimer) { clearInterval(this.tickTimer); this.tickTimer = null; }
        this.session = null;
    }

    // Проверочное число сервер выводит из кода сессии и печатает такое же на
    // странице подтверждения. Человек сверяет два числа — подсунутый чужой QR
    // покажет на телефоне не то, что нарисовано здесь (#4677).
    _renderPair(pair) {
        const box = this._el('qr-login-pair');
        const value = this._el('qr-login-pair-value');
        if (!box || !value) return;
        if (!pair) { box.style.display = 'none'; return; }
        value.textContent = pair;
        box.style.display = '';
    }

    _render(url) {
        const codeBox = this._el('qr-login-code');
        if (!codeBox) return;
        // Уровень коррекции M: ссылка короткая, а код читают с экрана вблизи.
        const qr = window.qrcode(0, 'M');
        qr.addData(url);
        qr.make();
        codeBox.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
    }

    _tick() {
        const left = Math.ceil((this.expiresAt - Date.now()) / 1000);
        if (left <= 0) {
            this._expire();
            return;
        }
        const mm = Math.floor(left / 60);
        const ss = left % 60;
        this._setStatus(`Код действует ещё ${mm}:${ss < 10 ? '0' : ''}${ss}`, false);
    }

    _expire() {
        this.stop();
        this._renderPair('');
        const codeBox = this._el('qr-login-code');
        if (codeBox) codeBox.classList.add('qr-login-expired');
        const refreshBtn = this._el('qr-refresh-btn');
        if (refreshBtn) refreshBtn.style.display = '';
        this._setStatus('Код устарел', true);
    }

    _fail(message) {
        this.stop();
        const refreshBtn = this._el('qr-refresh-btn');
        if (refreshBtn) refreshBtn.style.display = '';
        this._setStatus(message, true);
    }

    async _poll() {
        if (!this.session) return;
        const db = this.db;
        try {
            // Код и секрет уходят ТЕЛОМ POST: в строке запроса секрет осел бы в
            // access-логе сервера, в логе приложения и в истории браузера, а он
            // отпирает выдачу постоянного токена (#4677).
            const body = new URLSearchParams();
            body.set('c', this.session.code);
            body.set('s', this.session.secret);
            const response = await fetch(`${encodeURIComponent(db)}/qrpoll?JSON`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: body.toString()
            });
            const data = await response.json();
            if (!data) return;
            if (data.status === 'confirmed' && data.token) {
                this.stop();
                this._setStatus('Вход подтверждён', false);
                this.onAuthorized(db, data.token);
            } else if (data.status === 'expired' || data.status === 'denied') {
                this._expire();
            }
        } catch (err) {
            // Разрыв связи на одном опросе не повод гасить код — следующий повторит.
            console.log('[qr] poll error:', err);
        }
    }
}

// ============================================================
// Authentication & UI controller
// ============================================================
class AuthManager {
    constructor(apiConfig) {
        this.apiConfig = apiConfig;
        this.validDbs = []; // list of db names from idb_* cookies with valid tokens (excluding 'my')
        this.allIdbDbs = []; // all db names from idb_* cookies (including 'my')
        this.selectedDb = null;
    }

    init() {
        const dbNames = CookieUtil.getAllIdb();
        this.allIdbDbs = dbNames;

        if (dbNames.length === 0) {
            this.showLoginButton();
            return;
        }

        // Filter out 'my' for regular db list, sort alphabetically
        const otherDbs = dbNames.filter(d => d !== 'my').sort((a, b) => a.localeCompare(b));

        // Use cookie presence as proxy for db availability
        this.validDbs = otherDbs;

        // Always show db-btn-wrapper when any idb_* tokens exist (ЛК always shown)
        // Set selectedDb: prefer last used (from cookie), else first non-my db, else 'my'
        const lastUsed = CookieUtil.get('last_db');
        if (lastUsed && (lastUsed === 'my' || this.validDbs.includes(lastUsed))) {
            this.selectedDb = lastUsed;
        } else if (this.validDbs.length > 0) {
            this.selectedDb = this.validDbs[0];
        } else {
            this.selectedDb = 'my';
        }

        this.showDbButton();
    }

    getDbLabel(dbName) {
        if (dbName === 'my') return 'Личный кабинет';
        return dbName;
    }

    showLoginButton() {
        const loginBtn = document.getElementById('login-btn');
        if (loginBtn) {
            loginBtn.textContent = 'Войти';
            loginBtn.style.display = '';
        }
        const dbWrapper = document.getElementById('db-btn-wrapper');
        if (dbWrapper) dbWrapper.style.display = 'none';
    }

    showDbButton() {
        const loginBtn = document.getElementById('login-btn');
        if (loginBtn) loginBtn.style.display = 'none';

        const dbWrapper = document.getElementById('db-btn-wrapper');
        const dbBtn = document.getElementById('db-btn');
        const dropdownToggle = document.getElementById('db-dropdown-toggle');
        const dropdown = document.getElementById('db-dropdown');

        if (!dbWrapper || !dbBtn) return;

        dbBtn.textContent = this.getDbLabel(this.selectedDb);
        dbWrapper.style.display = '';

        // Build full list for dropdown: ЛК always first, then other valid dbs
        const dropdownDbs = ['my', ...this.validDbs];

        if (dropdownDbs.length > 1) {
            dropdownToggle.style.display = '';
            this.renderDropdown(dropdown, dropdownDbs);
        } else {
            dropdownToggle.style.display = 'none';
            dropdown.style.display = 'none';
        }
    }

    renderDropdown(dropdown, dropdownDbs) {
        dropdown.innerHTML = '';
        dropdownDbs.forEach(db => {
            const item = document.createElement('a');
            item.className = 'db-dropdown-item';
            item.textContent = this.getDbLabel(db);
            item.href = '#';
            item.target = db;
            if (db === this.selectedDb) item.classList.add('db-dropdown-item-active');
            item.addEventListener('click', async (e) => {
                e.preventDefault();
                e.stopPropagation();
                dropdown.style.display = 'none';
                this.selectedDb = db;
                CookieUtil.set('last_db', db, 365);
                this.showDbButton();
                await this.navigateToDb();
            });
            dropdown.appendChild(item);
        });
    }

    async navigateToDb() {
        if (!this.selectedDb) return;
        const host = this.apiConfig.host;
        const db = this.selectedDb;
        const data = await validateToken(host, db);
        if (!data) {
            if (db === 'my') {
                // No valid ЛК token — show auth panel with 'my' pre-selected
                window._app && window._app.showAuthPanel('my');
            } else {
                // Token invalid for a regular db — remove from list and refresh UI
                this.validDbs = this.validDbs.filter(d => d !== db);
                if (this.validDbs.length === 0 && !this.allIdbDbs.includes('my')) {
                    this.showLoginButton();
                } else {
                    // ЛК is always available, so still show db button
                    this.selectedDb = this.validDbs.length > 0 ? this.validDbs[0] : 'my';
                    this.showDbButton();
                }
            }
            return;
        }
        CookieUtil.set('last_db', db, 365);
        window.location.href = apiScheme() + host + '/' + db;
    }

    async login(email, password, db, captchaToken) {
        const host = this.apiConfig.host;
        const targetDb = db || 'my';
        const url = apiScheme() + host + '/' + targetDb + '/auth?JSON';
        try {
            const formData = new URLSearchParams();
            formData.append('db', targetDb);
            formData.append('login', email);
            formData.append('pwd', password);
            if (captchaToken) formData.append('smart-token', captchaToken);

            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: formData.toString(),
                credentials: 'include'
            });

            if (!response.ok) {
                if (response.status === 401) {
                    try {
                        const errData = await response.json();
                        if (errData.error) {
                            return { success: false, message: errData.error };
                        }
                    } catch (e) { /* ignore parse errors */ }
                    return { success: false, message: 'Неверное имя пользователя или пароль' };
                }
                // #1139: после неудач подряд (и для входа admin) сервер требует капчу — 403 с captcha: "required"
                if (response.status === 403) {
                    try {
                        const errData = await response.json();
                        if (errData.captcha === 'required') {
                            return { success: false, captchaRequired: true, message: errData.error || 'Пройдите проверку капчи' };
                        }
                    } catch (e) { /* ignore parse errors */ }
                }
                throw new Error('HTTP ' + response.status);
            }

            const data = await response.json();
            if (data.msg && data.msg !== '') {
                return { success: false, message: data.msg };
            }
            return { success: true, message: 'Вход выполнен успешно!' };
        } catch (err) {
            console.error('[auth] login error:', err);
            return { success: false, message: 'Ошибка входа: ' + err.message };
        }
    }

    async register(email, password, confirmPassword, agree, captchaToken) {
        const host = this.apiConfig.host;
        const url = apiScheme() + host + '/my/register?JSON';
        try {
            const formData = new URLSearchParams();
            formData.append('email', email);
            formData.append('regpwd', password);
            formData.append('regpwd1', confirmPassword);
            if (agree) {
                formData.append('agree', '1');
            }
            if (captchaToken) formData.append('smart-token', captchaToken);

            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: formData.toString(),
                credentials: 'include'
            });

            if (!response.ok) {
                throw new Error('HTTP ' + response.status);
            }

            const data = await response.json();
            if (data.message === 'toConfirm') {
                return { success: true, message: 'Регистрация прошла успешно. Проверьте вашу почту для подтверждения.' };
            }
            const errorMessage = Array.isArray(data) && data[0] && data[0].error
                ? data[0].error
                : (data.error || data.msg || data.message || 'Ошибка регистрации');
            return { success: false, message: String(errorMessage).replace(/ ?\[.+\]/, '') };
        } catch (err) {
            console.error('[auth] register error:', err);
            return { success: false, message: 'Ошибка регистрации: ' + err.message };
        }
    }

    // Build options for the DB selector in the auth form
    // Always includes ЛК ('my'), plus all DBs with idb_* cookies (valid tokens)
    buildAuthDbOptions(preselect) {
        const select = document.getElementById('auth-db-select');
        if (!select) return;

        select.innerHTML = '';

        // ЛК always first
        const myOpt = document.createElement('option');
        myOpt.value = 'my';
        myOpt.textContent = 'Личный кабинет';
        select.appendChild(myOpt);

        // Add other valid dbs
        this.validDbs.forEach(db => {
            const opt = document.createElement('option');
            opt.value = db;
            opt.textContent = db;
            select.appendChild(opt);
        });

        // Add "Другая" option at the end
        const otherOpt = document.createElement('option');
        otherOpt.value = '__other__';
        otherOpt.textContent = 'Другая';
        select.appendChild(otherOpt);

        // Determine default: preselect param > last_db cookie > 'my'
        const lastUsed = preselect || CookieUtil.get('last_db') || 'my';
        // Select matching option if it exists
        let found = false;
        for (let i = 0; i < select.options.length; i++) {
            if (select.options[i].value === lastUsed) {
                select.selectedIndex = i;
                found = true;
                break;
            }
        }
        if (!found) select.selectedIndex = 0;

        // Reset custom input visibility on each rebuild
        const customGroup = document.getElementById('auth-db-custom-group');
        const customInput = document.getElementById('auth-db-custom');
        if (customGroup && customInput) {
            customGroup.style.display = 'none';
            customInput.value = '';
        }
    }
}

// ============================================================
// App initialization
// ============================================================
class App {
    constructor() {
        this.theme = new ThemeManager();
        this.apiConfig = new ApiConfig();
        this.auth = new AuthManager(this.apiConfig);
        this.yandexAuth = new YandexAuthManager(this.apiConfig);
        this.qrLogin = new QrLoginManager((db, token) => this.completeTokenLogin(db, token));
        // Issue #2906: set to true when a valid auth token is found, so the captcha
        // is hidden and its client-side check is skipped for returning users.
        // Issue #2947: the token check is performed lazily (see _ensureCaptchaBypass),
        // so this flag stays false until the captcha decision is actually reached.
        this._captchaBypass = false;
        this._captchaBypassChecked = false;
        this._postLoginUri = '';
        this._postLoginDb = '';
        window._app = this;
    }

    navigateToDb() {
        this.auth.navigateToDb();
    }

    _getDbFromUri(uri) {
        if (!uri || typeof uri !== 'string') return '';
        try {
            const url = new URL(uri, window.location.origin);
            if (url.origin !== window.location.origin) return '';
            const firstSegment = url.pathname.split('/').filter(Boolean)[0] || '';
            return firstSegment ? decodeURIComponent(firstSegment) : '';
        } catch (e) {
            return '';
        }
    }

    _getPostLoginUriForDb(selectedDb) {
        if (!this._postLoginUri) return '';
        // ideav/courses#84: база со входом через кабинет (кука sso_back от сервера) — после входа в my назад в неё
        const ssoBack = selectedDb === 'my' && !!this._postLoginDb && CookieUtil.get('sso_back') === this._postLoginDb;
        if (!selectedDb || (this._postLoginDb !== selectedDb && !ssoBack)) return '';
        return this._postLoginUri;
    }

    // Куда уходим после успешного входа: на страницу, с которой нас развернули на
    // логин (?uri=...), иначе в саму базу. Issue #4667: этим путём телефон,
    // отсканировавший QR, возвращается на страницу подтверждения — а не в базу.
    postLoginRedirect(selectedDb) {
        const postLoginUri = this._getPostLoginUriForDb(selectedDb);
        window.location.href = window.location.origin + (postLoginUri || '/' + selectedDb);
    }

    // Вход, при котором токен пришёл ответом (код на почту, QR): сервер куку не
    // ставил, ставим её сами — как и раньше делал разбор ответа checkcode.
    completeTokenLogin(selectedDb, token) {
        CookieUtil.set('idb_' + selectedDb, token, 30);
        CookieUtil.set('last_db', selectedDb, 365);
        this.postLoginRedirect(selectedDb);
    }

    async init() {
        // Theme toggle — only bind on index.html (no theme-icon span present)
        // Cabinet page (main.html) binds its own handler in cabinet.js setupUserMenuDropdown()
        const themeToggle = document.getElementById('theme-toggle');
        if (themeToggle && !document.getElementById('theme-icon')) {
            themeToggle.addEventListener('click', () => {
                this.theme.toggleTheme();
            });
        }

        // Show/hide Yandex OAuth buttons
        if (this.yandexAuth.isEnabled()) {
            const yandexLoginBtn = document.getElementById('yandex-login-btn');
            const yandexRegisterBtn = document.getElementById('yandex-register-btn');
            const yandexDivider = document.getElementById('yandex-divider');
            const yandexRegDivider = document.getElementById('yandex-reg-divider');
            if (yandexLoginBtn) { yandexLoginBtn.style.display = ''; }
            if (yandexRegisterBtn) { yandexRegisterBtn.style.display = ''; }
            if (yandexDivider) { yandexDivider.style.display = ''; }
            if (yandexRegDivider) { yandexRegDivider.style.display = ''; }
        }

        // Yandex button handlers — pass the selected DB so the backend can redirect after auth
        const yandexLoginBtn = document.getElementById('yandex-login-btn');
        if (yandexLoginBtn) {
            yandexLoginBtn.addEventListener('click', () => {
                const dbSelect = document.getElementById('auth-db-select');
                const customInput = document.getElementById('auth-db-custom');
                var db = dbSelect ? dbSelect.value : 'my';
                if (db === '__other__') {
                    db = customInput ? customInput.value.trim() : '';
                }
                this.yandexAuth.initiateLogin(db || 'my');
            });
        }
        const yandexRegisterBtn = document.getElementById('yandex-register-btn');
        if (yandexRegisterBtn) {
            yandexRegisterBtn.addEventListener('click', () => {
                this.yandexAuth.initiateLogin('my');
            });
        }

        // Login button: show auth panel
        const loginBtn = document.getElementById('login-btn');
        if (loginBtn) {
            loginBtn.addEventListener('click', () => this.showAuthPanel());
        }

        // Close auth panel
        const closeAuth = document.getElementById('close-auth');
        if (closeAuth) {
            closeAuth.addEventListener('click', (e) => {
                e.preventDefault();
                this.hideAuthPanel();
            });
        }

        // Tab switching
        const tabLogin = document.getElementById('tab-login');
        const tabRegister = document.getElementById('tab-register');
        if (tabLogin) {
            tabLogin.addEventListener('click', () => this.switchTab('login'));
        }
        if (tabRegister) {
            tabRegister.addEventListener('click', () => this.switchTab('register'));
        }

        // "Другая" DB option: show/hide custom input on select change
        const authDbSelect = document.getElementById('auth-db-select');
        const authDbCustomGroup = document.getElementById('auth-db-custom-group');
        const authDbCustom = document.getElementById('auth-db-custom');
        const authDbBack = document.getElementById('auth-db-back');
        if (authDbSelect && authDbCustomGroup && authDbCustom) {
            authDbSelect.addEventListener('change', () => {
                if (authDbSelect.value === '__other__') {
                    authDbCustomGroup.style.display = '';
                    authDbCustom.focus();
                } else {
                    authDbCustomGroup.style.display = 'none';
                    authDbCustom.value = '';
                }
            });
        }
        if (authDbBack && authDbSelect && authDbCustomGroup && authDbCustom) {
            authDbBack.addEventListener('click', (e) => {
                e.preventDefault();
                authDbSelect.value = authDbSelect.options[0].value;
                authDbCustomGroup.style.display = 'none';
                authDbCustom.value = '';
            });
        }

        // Login form
        const loginForm = document.getElementById('login-form');
        if (loginForm) {
            let loginInProgress = false;
            onBfcacheRestore(() => { loginInProgress = false; });
            loginForm.addEventListener('submit', async (e) => {
                e.preventDefault();
                // Guard against double-submit while the async login request is in flight.
                if (loginInProgress) return;
                loginInProgress = true;
                const email = document.getElementById('login-email').value;
                const password = document.getElementById('login-password').value;
                const dbSelect = document.getElementById('auth-db-select');
                const customInput = document.getElementById('auth-db-custom');
                let selectedDb = dbSelect ? dbSelect.value : 'my';
                if (selectedDb === '__other__') {
                    selectedDb = customInput ? customInput.value.trim() : '';
                    if (!selectedDb) {
                        showToast('Введите имя базы данных', 'error');
                        loginInProgress = false;
                        return;
                    }
                }
                const captchaToken = getCaptchaToken('login-captcha-container');
                // Issue #2947: resolve the captcha bypass lazily, right before the check.
                await this._ensureCaptchaBypass();
                // Issue #564: блокируем только когда капча реально отрисована, но не решена;
                // негрузящаяся капча (заблокированный домен, сбой Яндекса) не должна запирать
                // вход — запрос уходит без токена, сервер его капчей не проверяет.
                if (this._loginBlockedByCaptcha(captchaToken)) {
                    showToast('Пожалуйста, пройдите проверку капчи', 'error');
                    loginInProgress = false;
                    return;
                }
                const result = await this.auth.login(email, password, selectedDb, captchaToken);
                if (result.success) {
                    CookieUtil.set('last_db', selectedDb, 365);
                    this.postLoginRedirect(selectedDb);
                } else {
                    showToast(result.message, 'error');
                    if (result.captchaRequired) this._forceCaptcha();
                    else resetCaptcha('login-captcha-container');
                    loginInProgress = false;
                }
            });
        }

        // Password reset toggle
        const resetLink = document.getElementById('reset-link');
        const backToLoginLink = document.getElementById('back-to-login-link');
        const resetSubmitBtn = document.getElementById('reset-submit-btn');
        const loginSubmitBtn = document.getElementById('login-submit-btn');
        const resetHint = document.getElementById('reset-hint');
        const loginPasswordGroup = document.getElementById('login-password-group');
        const loginEmailLabel = document.getElementById('login-email-label');
        const loginEmailInput = document.getElementById('login-email');
        const resetMessage = document.getElementById('reset-message');

        function enterResetMode() {
            if (loginSubmitBtn) loginSubmitBtn.style.display = 'none';
            if (resetSubmitBtn) resetSubmitBtn.style.display = '';
            if (resetHint) resetHint.style.display = '';
            if (loginPasswordGroup) loginPasswordGroup.style.display = 'none';
            if (resetLink) resetLink.style.display = 'none';
            if (backToLoginLink) backToLoginLink.style.display = '';
            if (loginEmailLabel) loginEmailLabel.textContent = 'Имя пользователя или Email';
            if (loginEmailInput) {
                loginEmailInput.type = 'text';
                loginEmailInput.placeholder = 'username или email';
                loginEmailInput.removeAttribute('required');
            }
            const loginPassword = document.getElementById('login-password');
            if (loginPassword) loginPassword.removeAttribute('required');
            if (resetMessage) resetMessage.style.display = 'none';
        }

        function exitResetMode() {
            if (loginSubmitBtn) loginSubmitBtn.style.display = '';
            if (resetSubmitBtn) resetSubmitBtn.style.display = 'none';
            if (resetHint) resetHint.style.display = 'none';
            if (loginPasswordGroup) loginPasswordGroup.style.display = '';
            if (resetLink) resetLink.style.display = '';
            if (backToLoginLink) backToLoginLink.style.display = 'none';
            if (loginEmailLabel) loginEmailLabel.textContent = 'Email / имя пользователя';
            if (loginEmailInput) {
                loginEmailInput.type = 'text';
                loginEmailInput.placeholder = 'your@email.com или имя пользователя';
                loginEmailInput.setAttribute('required', '');
            }
            const loginPassword = document.getElementById('login-password');
            if (loginPassword) loginPassword.setAttribute('required', '');
            if (resetMessage) resetMessage.style.display = 'none';
        }

        if (resetLink) {
            resetLink.addEventListener('click', (e) => {
                e.preventDefault();
                enterResetMode();
            });
        }

        if (backToLoginLink) {
            backToLoginLink.addEventListener('click', (e) => {
                e.preventDefault();
                exitResetMode();
                exitOtpCodeMode();
                exitQrMode();
            });
        }

        if (resetSubmitBtn) {
            resetSubmitBtn.addEventListener('click', async () => {
                const loginVal = loginEmailInput ? loginEmailInput.value.trim() : '';
                if (!loginVal) {
                    showToast('Введите имя пользователя или email', 'error');
                    return;
                }
                const dbSelect = document.getElementById('auth-db-select');
                const customInput = document.getElementById('auth-db-custom');
                let selectedDb = dbSelect ? dbSelect.value : 'my';
                if (selectedDb === '__other__') {
                    // #691: базу можно не указывать — тогда сбрасываем пароль от ЛК
                    selectedDb = (customInput ? customInput.value.trim() : '') || 'my';
                }
                resetSubmitBtn.disabled = true;
                try {
                    const requestReset = async (db) => {
                        const url = `${encodeURIComponent(db)}/auth?JSON&reset&db=${encodeURIComponent(db)}&login=${encodeURIComponent(loginVal)}`;
                        const response = await fetch(url);
                        const text = await response.text();
                        let data = null;
                        try { data = JSON.parse(text); } catch (e) { data = null; }
                        return { text, data };
                    };
                    let { text, data } = await requestReset(selectedDb);
                    // #691: такой базы у пользователя нет — шлём пароль от ЛК, а имя базы
                    // запоминаем: ЛК при входе предложит её создать (js/cabinet.js).
                    let wantedDb = '';
                    if (selectedDb !== 'my' && isNoSuchDbForUser(data)) {
                        const fromMy = await requestReset('my');
                        if (fromMy.data && !Array.isArray(fromMy.data) && RESET_OK_MESSAGES.includes(fromMy.data.message)) {
                            ({ text, data } = fromMy);
                            wantedDb = selectedDb;
                            rememberWantedDb(wantedDb);
                        }
                    }
                    if (resetMessage) {
                        resetMessage.style.display = '';
                        if (data === null) {
                            resetMessage.style.background = 'var(--bg-secondary)';
                            resetMessage.style.color = 'var(--text-primary)';
                            resetMessage.textContent = text;
                        } else if (Array.isArray(data)) {
                            resetMessage.style.background = 'var(--bg-secondary)';
                            resetMessage.style.color = 'var(--error-color, #ef4444)';
                            resetMessage.textContent = (data[0] && data[0].error) || text;
                        } else {
                            const msg = (data.message || '').toUpperCase();
                            const isError = msg.includes('WRONG') || msg.includes('ERROR');
                            if (!isError) {
                                resetMessage.className = 'success-message';
                                resetMessage.textContent = (wantedDb
                                    ? `Базы «${wantedDb}» у вас нет, поэтому прислали пароль от личного кабинета. Войдите в него — и мы предложим создать эту базу. `
                                    : '') + (data.details || data.message || text);
                                if (wantedDb && dbSelect) {
                                    dbSelect.value = 'my';
                                    dbSelect.dispatchEvent(new Event('change'));
                                }
                            } else {
                                resetMessage.style.background = 'var(--bg-secondary)';
                                resetMessage.style.color = 'var(--error-color, #ef4444)';
                                resetMessage.textContent = Object.entries(data).map(([k, v]) => `${k}: ${v}`).join(', ');
                            }
                        }
                    }
                } catch (err) {
                    if (resetMessage) {
                        resetMessage.style.display = '';
                        resetMessage.style.color = 'var(--error-color, #ef4444)';
                        resetMessage.textContent = err.message || 'Ошибка при сбросе пароля';
                    }
                } finally {
                    resetSubmitBtn.disabled = false;
                }
            });
        }

        // OTP (one-time password to email)
        const app = this;
        const otpBtn = document.getElementById('otp-btn');
        const otpMessage = document.getElementById('otp-message');
        const otpCodeGroup = document.getElementById('otp-code-group');
        const otpCodeInput = document.getElementById('otp-code-input');
        const otpSubmitBtn = document.getElementById('otp-submit-btn');
        const loginCaptchaContainer = document.getElementById('login-captcha-container');
        const loginPasswordInput = document.getElementById('login-password');

        function getSelectedDb() {
            const dbSelect = document.getElementById('auth-db-select');
            const customInput = document.getElementById('auth-db-custom');
            let db = dbSelect ? dbSelect.value : 'my';
            if (db === '__other__') {
                db = customInput ? customInput.value.trim() : '';
            }
            return db;
        }

        function showOtpMessage(text, isError) {
            if (!otpMessage) return;
            otpMessage.style.display = '';
            otpMessage.className = isError ? '' : 'success-message';
            if (isError) {
                otpMessage.style.background = 'var(--bg-secondary)';
                otpMessage.style.color = 'var(--error-color, #ef4444)';
            } else {
                otpMessage.style.background = '';
                otpMessage.style.color = '';
            }
            otpMessage.textContent = text;
        }

        function enterOtpCodeMode() {
            if (otpCodeGroup) otpCodeGroup.style.display = '';
            if (loginPasswordGroup) loginPasswordGroup.style.display = 'none';
            if (loginCaptchaContainer) loginCaptchaContainer.style.display = 'none';
            if (loginSubmitBtn) loginSubmitBtn.style.display = 'none';
            if (otpBtn) otpBtn.style.display = 'none';
            if (qrBtn) qrBtn.style.display = 'none';
            if (loginPasswordInput) loginPasswordInput.removeAttribute('required');
            if (otpCodeInput) otpCodeInput.focus();
        }

        function exitOtpCodeMode() {
            if (otpCodeGroup) otpCodeGroup.style.display = 'none';
            if (loginPasswordGroup) loginPasswordGroup.style.display = '';
            if (loginCaptchaContainer) loginCaptchaContainer.style.display = '';
            if (loginSubmitBtn) loginSubmitBtn.style.display = '';
            if (otpBtn) otpBtn.style.display = '';
            if (qrBtn) qrBtn.style.display = '';
            if (loginPasswordInput) loginPasswordInput.setAttribute('required', '');
            if (otpMessage) otpMessage.style.display = 'none';
        }

        // QR-вход (issue #4667): форма схлопывается до одного кода — пароль, капча и
        // почтовый код в этом режиме не нужны, а выбор базы остаётся: код выдаётся
        // именно для неё.
        const qrBtn = document.getElementById('qr-btn');
        const qrPanel = document.getElementById('qr-login-panel');
        const qrRefreshBtn = document.getElementById('qr-refresh-btn');
        const loginEmailGroup = loginEmailInput ? loginEmailInput.closest('.database-field-group') : null;
        let qrMode = false;

        function enterQrMode() {
            qrMode = true;
            if (qrPanel) qrPanel.style.display = '';
            if (loginEmailGroup) loginEmailGroup.style.display = 'none';
            if (loginPasswordGroup) loginPasswordGroup.style.display = 'none';
            if (loginCaptchaContainer) loginCaptchaContainer.style.display = 'none';
            if (loginSubmitBtn) loginSubmitBtn.style.display = 'none';
            if (otpBtn) otpBtn.style.display = 'none';
            if (qrBtn) qrBtn.style.display = 'none';
            if (resetLink) resetLink.style.display = 'none';
            if (backToLoginLink) backToLoginLink.style.display = '';
            if (loginPasswordInput) loginPasswordInput.removeAttribute('required');
            if (loginEmailInput) loginEmailInput.removeAttribute('required');
        }

        function exitQrMode() {
            if (!qrMode) return;
            qrMode = false;
            app.qrLogin.stop();
            if (qrPanel) qrPanel.style.display = 'none';
            if (loginEmailGroup) loginEmailGroup.style.display = '';
            if (loginPasswordGroup) loginPasswordGroup.style.display = '';
            if (loginCaptchaContainer) loginCaptchaContainer.style.display = '';
            if (loginSubmitBtn) loginSubmitBtn.style.display = '';
            if (otpBtn) otpBtn.style.display = '';
            if (qrBtn) qrBtn.style.display = '';
            if (loginPasswordInput) loginPasswordInput.setAttribute('required', '');
            if (loginEmailInput) loginEmailInput.setAttribute('required', '');
        }

        if (qrBtn) {
            if (!app.qrLogin.isSupported())
                qrBtn.style.display = 'none';
            qrBtn.addEventListener('click', () => {
                const selectedDb = getSelectedDb();
                if (!selectedDb) { showToast('Введите имя базы данных', 'error'); return; }
                enterQrMode();
                app.qrLogin.start(selectedDb);
            });
        }

        if (qrRefreshBtn) {
            qrRefreshBtn.addEventListener('click', () => {
                const selectedDb = getSelectedDb();
                if (!selectedDb) { showToast('Введите имя базы данных', 'error'); return; }
                app.qrLogin.start(selectedDb);
            });
        }

        // Код выдан для конкретной базы — сменили базу, выдаём новый.
        if (authDbSelect) {
            authDbSelect.addEventListener('change', () => {
                if (!qrMode) return;
                const selectedDb = getSelectedDb();
                if (selectedDb) app.qrLogin.start(selectedDb);
            });
        }

        // Step 1: send email → request OTP code
        if (otpBtn) {
            otpBtn.addEventListener('click', async () => {
                const emailVal = loginEmailInput ? loginEmailInput.value.trim() : '';
                if (!emailVal) { showToast('Введите email', 'error'); return; }
                const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
                if (!emailRe.test(emailVal)) { showToast('Введите корректный email', 'error'); return; }
                const selectedDb = getSelectedDb();
                if (!selectedDb) { showToast('Введите имя базы данных', 'error'); return; }
                otpBtn.disabled = true;
                try {
                    const formData = new URLSearchParams();
                    formData.append('u', emailVal);
                    const response = await fetch(`${encodeURIComponent(selectedDb)}/getcode?JSON`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                        credentials: 'include',
                        body: formData.toString()
                    });
                    const text = await response.text();
                    let data = null;
                    try { data = JSON.parse(text); } catch (e) { data = null; }
                    const isError = !response.ok || !data || !!data.error || data.msg !== 'ok';
                    const message = data && data.msg === 'ok'
                        ? 'Код отправлен на почту'
                        : (data && data.msg === 'new'
                            ? 'Пользователь с таким email не найден'
                            : ((data && (data.error || data.message || data.details || data.msg)) || text || 'Ошибка при отправке кода'));
                    showOtpMessage(message, isError);
                    if (!isError) enterOtpCodeMode();
                } catch (err) {
                    showOtpMessage(err.message || 'Ошибка при отправке кода', true);
                } finally {
                    otpBtn.disabled = false;
                }
            });
        }

        async function submitOtpCode() {
            const emailVal = loginEmailInput ? loginEmailInput.value.trim() : '';
            const codeVal = otpCodeInput ? otpCodeInput.value.trim() : '';
            if (!codeVal) { showToast('Введите код из письма', 'error'); return; }
            const selectedDb = getSelectedDb();
            if (!selectedDb) { showToast('Введите имя базы данных', 'error'); return; }
            if (otpSubmitBtn) otpSubmitBtn.disabled = true;
            try {
                const formData = new URLSearchParams();
                formData.append('u', emailVal);
                formData.append('c', codeVal);
                const response = await fetch(`${encodeURIComponent(selectedDb)}/checkcode?JSON`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    credentials: 'include',
                    body: formData.toString()
                });
                const text = await response.text();
                let data = null;
                try { data = JSON.parse(text); } catch (e) { data = null; }
                if (response.ok && data && data.token) {
                    app.completeTokenLogin(selectedDb, data.token);
                } else {
                    const errText = (data && (data.error || data.msg || data.message)) || text || 'Неверный код';
                    showOtpMessage(errText, true);
                    if (otpSubmitBtn) otpSubmitBtn.disabled = false;
                }
            } catch (err) {
                showOtpMessage(err.message || 'Ошибка при проверке кода', true);
                if (otpSubmitBtn) otpSubmitBtn.disabled = false;
            }
        }

        // Step 2: submit OTP code → login
        if (otpSubmitBtn) {
            otpSubmitBtn.addEventListener('click', submitOtpCode);
            onBfcacheRestore(() => { otpSubmitBtn.disabled = false; });
        }
        if (otpCodeInput) {
            otpCodeInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    return submitOtpCode();
                }
                return undefined;
            });
        }

        // Register form
        const registerForm = document.getElementById('register-form');
        if (registerForm) {
            let registerInProgress = false;
            onBfcacheRestore(() => { registerInProgress = false; });
            registerForm.addEventListener('submit', async (e) => {
                e.preventDefault();
                // Guard against double-submit while the async register request is in flight.
                if (registerInProgress) return;
                const email = document.getElementById('reg-email').value;
                const password = document.getElementById('reg-password').value;
                const confirmPassword = document.getElementById('reg-confirm-password').value;
                const agree = document.getElementById('reg-agree');

                if (password !== confirmPassword) {
                    showToast('Пароли не совпадают', 'error');
                    return;
                }
                if (password.length < 6) {
                    showToast('Пароль должен содержать минимум 6 символов', 'error');
                    return;
                }
                if (agree && !agree.checked) {
                    showToast('Подтвердите согласие с правилами использования', 'error');
                    return;
                }

                const captchaToken = getCaptchaToken('register-captcha-container');
                // Issue #2947: resolve the captcha bypass lazily, right before the check.
                await this._ensureCaptchaBypass();
                // #5909: как у входа (#564) — неотрисованная капча не запирает регистрацию,
                // запрос уходит без токена, решает сервер (при сбое сервиса капчи — пропуск).
                if (!this._captchaBypass && captchaToken === null && isCaptchaRendered('register-captcha-container')) {
                    showToast('Пожалуйста, пройдите проверку капчи', 'error');
                    return;
                }

                registerInProgress = true;
                const result = await this.auth.register(email, password, confirmPassword, !agree || agree.checked, captchaToken);
                showToast(result.message, result.success ? 'success' : 'error');
                if (result.success) {
                    reachRegistrationGoal();
                    this.hideAuthPanel();
                } else {
                    resetCaptcha('register-captcha-container');
                    registerInProgress = false;
                }
            });
        }

        // Dropdown toggle
        const dropdownToggle = document.getElementById('db-dropdown-toggle');
        const dropdown = document.getElementById('db-dropdown');
        if (dropdownToggle && dropdown) {
            dropdownToggle.addEventListener('click', (e) => {
                e.stopPropagation();
                const isVisible = dropdown.style.display !== 'none';
                dropdown.style.display = isVisible ? 'none' : '';
            });
            // Close dropdown when clicking outside
            document.addEventListener('click', () => {
                if (dropdown.style.display !== 'none') {
                    dropdown.style.display = 'none';
                }
            });
        }

        // Check auth state from cookies
        this.auth.init();

        // Issue #2906/#2947: the validity of existing token cookies decides whether
        // the captcha can be bypassed. This check is no longer performed eagerly here:
        // querying tokens on every init wastes requests for users who are already
        // authorized in a workspace and will never see the captcha. It now runs
        // lazily, right before the captcha decision, via _ensureCaptchaBypass().

        this.openAuthFromParams(new URLSearchParams(window.location.search));
        this.openAuthFromHash();
    }

    // Причины перенаправления с бэкенда (?r=) и ссылки входа (?db=, ?u=): форма входа и сообщение.
    openAuthFromParams(urlParams) {
        if (urlParams.get('r') === 'dBNotExists') {
            const dbParam = urlParams.get('db');
            const details = urlParams.get('d');
            const msg = details || (dbParam ? 'База ' + dbParam + ' не найдена' : 'База не найдена');

            if (dbParam && dbParam !== 'my' && !this.auth.validDbs.includes(dbParam)) {
                this.auth.validDbs.push(dbParam);
            }

            this.showAuthPanel(dbParam || undefined, msg);
            showToast(msg, 'error');
        } else if (urlParams.get('r') === 'InvalidToken') {
            const dbParam = urlParams.get('db');
            const uriParam = urlParams.get('uri');

            // If db param specified, ensure it's available in the auth DB selector
            if (dbParam && dbParam !== 'my' && !this.auth.validDbs.includes(dbParam)) {
                this.auth.validDbs.push(dbParam);
            }

            // Store uri for post-login redirect, but never redirect back to OAuth callbacks
            if (uriParam && !uriParam.toLowerCase().includes('auth.asp')) {
                this._postLoginUri = uriParam;
                this._postLoginDb = this._getDbFromUri(uriParam) || dbParam || '';
            }

            this.showAuthPanel(dbParam || undefined);
        } else if (urlParams.get('r') === 'oauthError') {
            // OAuth provider returned an error or token exchange failed
            const details = urlParams.get('d');
            const msg = details ? details : 'Ошибка авторизации';
            showToast(msg, 'error');
            this.showAuthPanel();
        } else if (urlParams.get('db') && !this.auth.allIdbDbs.includes(urlParams.get('db'))) {
            // ?db=<name> без входа в эту базу — форма входа в неё: кнопка «Войти» гостя, выход из базы.
            // Входы в другие базы форму не отменяют (#5457); гостевая кука idb_* — HttpOnly и без метки idbs_*.
            const dbParam = urlParams.get('db');
            const usernameParam = urlParams.get('u');
            if (dbParam !== 'my' && !this.auth.validDbs.includes(dbParam)) {
                this.auth.validDbs.push(dbParam);
            }
            this.showAuthPanel(dbParam || undefined);

            // Pre-fill username if ?u= param is present
            if (usernameParam) {
                const loginEmailInput = document.getElementById('login-email');
                const loginPasswordInput = document.getElementById('login-password');
                if (loginEmailInput) {
                    loginEmailInput.value = usernameParam;
                }
                if (loginPasswordInput) {
                    loginPasswordInput.focus();
                }
            }
        } else if (urlParams.get('u')) {
            // Handle login link with pre-filled username: ?db=tgroup&u=username
            const dbParam = urlParams.get('db');
            const usernameParam = urlParams.get('u');

            // If db param specified, ensure it's available in the auth DB selector
            if (dbParam && dbParam !== 'my' && !this.auth.validDbs.includes(dbParam)) {
                this.auth.validDbs.push(dbParam);
            }

            this.showAuthPanel(dbParam || undefined);

            // Pre-fill username and focus password field
            const loginEmailInput = document.getElementById('login-email');
            const loginPasswordInput = document.getElementById('login-password');
            if (loginEmailInput) {
                loginEmailInput.value = usernameParam;
            }
            if (loginPasswordInput) {
                loginPasswordInput.focus();
            }
        }
    }

    // start.html#reg (или #register) — форма сразу на вкладке «Регистрация».
    // На ссылки с #reg ведут инструкции и кнопка «Стать агентом» страниц курсов.
    openAuthFromHash() {
        const hash = (window.location.hash || '').toLowerCase();
        if (hash !== '#reg' && hash !== '#register') return;
        this.showAuthPanel();
        this.switchTab('register');
    }

    showAuthMessage(message, type = 'error') {
        const authMessage = document.getElementById('auth-message');
        if (!authMessage) return;
        authMessage.className = type === 'success' ? 'success-message' : 'error-message';
        authMessage.textContent = message;
        authMessage.style.display = message ? '' : 'none';
    }

    hideAuthMessage() {
        const authMessage = document.getElementById('auth-message');
        if (!authMessage) return;
        authMessage.textContent = '';
        authMessage.style.display = 'none';
    }

    showAuthPanel(preselect, message) {
        const authPanel = document.getElementById('auth-panel');
        if (authPanel) authPanel.style.display = '';
        const welcomeSection = document.getElementById('welcome-section');
        if (welcomeSection) welcomeSection.style.display = 'none';
        this.switchTab('login');
        // Build DB options with the preselected db
        this.auth.buildAuthDbOptions(preselect);
        if (message) {
            this.showAuthMessage(message, 'error');
        } else {
            this.hideAuthMessage();
        }
        this._initCaptchaWidgets();
    }

    // Issue #2947: query the token cookies lazily — only right before the captcha
    // decision (when the auth panel/captcha is about to be shown for a non-logged-in
    // user), never eagerly on every init. The result is memoized so repeated
    // decisions (render, login submit, register submit) reuse the same check.
    async _ensureCaptchaBypass() {
        if (this._captchaBypassChecked) return this._captchaBypass;
        this._captchaBypassChecked = true;
        this._captchaBypass = await hasValidAuthToken(this.apiConfig.host, this._captchaProbeDb());
        if (this._captchaBypass) this._hideCaptchaWidgets();
        return this._captchaBypass;
    }

    // backlogram#930: база, у которой сервер спрашивают про капчу: из ?db=, иначе last_db, иначе my.
    _captchaProbeDb() {
        const fromUrl = /[?&]db=([^&#]*)/.exec((window.location && window.location.search) || '');
        const lastDb = /(?:^|;\s*)last_db=([^;]*)/.exec((document && document.cookie) || '');
        const db = (fromUrl && decodeURIComponent(fromUrl[1])) || (lastDb && decodeURIComponent(lastDb[1])) || '';
        return db || 'my';
    }

    async _initCaptchaWidgets() {
        // Issue #2906/#2947: query tokens here, right before deciding whether to
        // render the captcha, and skip rendering entirely for returning users.
        await this._ensureCaptchaBypass();
        if (this._captchaBypass) return;
        if (!window.smartCaptcha) return;
        ['login-captcha-container', 'register-captcha-container'].forEach(id => {
            const el = document.getElementById(id);
            if (!el || el.dataset.widgetId !== undefined) return;
            const sitekey = el.dataset.sitekey;
            if (!sitekey || sitekey.includes('XXXX')) return;
            const robustness = el.dataset.robustness || 'strict';
            const widgetId = window.smartCaptcha.render(el, { sitekey, robustness });
            el.dataset.widgetId = widgetId;
        });
    }

    // Issue #564: вход блокируем только когда капча на экране, но не решена.
    // Если капча не отрисовалась вовсе (скрипт заблокирован/недоступен), запрос
    // уходит без токена — сервер такие запросы капчей не проверяет.
    _loginBlockedByCaptcha(captchaToken) {
        if (this._captchaBypass) return false;
        return captchaToken === null && isCaptchaRendered('login-captcha-container');
    }

    // #1139: сервер потребовал капчу — поблажка за валидную куку снимается, капча рисуется заново.
    _forceCaptcha() {
        this._captchaBypass = false;
        this._captchaBypassChecked = true;
        ['login-captcha-container', 'register-captcha-container'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.display = '';
        });
        if (document.getElementById('login-captcha-container')?.dataset.widgetId !== undefined) {
            resetCaptcha('login-captcha-container');
            return;
        }
        this._initCaptchaWidgets();
    }

    // Issue #2906: hide the captcha containers when a valid token bypasses the captcha.
    _hideCaptchaWidgets() {
        ['login-captcha-container', 'register-captcha-container'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.display = 'none';
        });
    }

    hideAuthPanel() {
        const authPanel = document.getElementById('auth-panel');
        if (authPanel) authPanel.style.display = 'none';
        const welcomeSection = document.getElementById('welcome-section');
        if (welcomeSection) welcomeSection.style.display = '';
    }

    switchTab(tab) {
        const loginSection = document.getElementById('login-section');
        const registerSection = document.getElementById('register-section');
        const tabLogin = document.getElementById('tab-login');
        const tabRegister = document.getElementById('tab-register');

        if (tab === 'login') {
            if (loginSection) loginSection.style.display = '';
            if (registerSection) registerSection.style.display = 'none';
            if (tabLogin) tabLogin.classList.add('auth-tab-active');
            if (tabRegister) tabRegister.classList.remove('auth-tab-active');
        } else {
            if (loginSection) loginSection.style.display = 'none';
            if (registerSection) registerSection.style.display = '';
            if (tabLogin) tabLogin.classList.remove('auth-tab-active');
            if (tabRegister) tabRegister.classList.add('auth-tab-active');
        }
    }
}

document.addEventListener('DOMContentLoaded', () => {
    const app = new App();
    app.init();
});
