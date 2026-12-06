// Issue #5939: «Нажимаю Войти и ничего не происходит».
// rules: none (defect #5939)
//
// Успешный вход уводит страницу редиректом, флаг «вход уже идёт» (loginInProgress) так и
// остаётся поднятым. Кнопка «Назад» возвращает start.html из bfcache вместе с JS-состоянием —
// и новый вход молча отбрасывается гардом от двойного нажатия, запроса на сервер нет.
// То же с кнопкой «Войти по коду»: после успеха она остаётся disabled.
//
// Запуск: node experiments/login-bfcache-5939.test.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const appSource = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');

let failures = 0;
function check(condition, name) {
    console.log((condition ? 'PASS' : 'FAIL') + ' — ' + name);
    if (!condition) failures++;
}

class FakeElement {
    constructor(id) {
        this.id = id; this.value = ''; this.textContent = ''; this.className = '';
        this.dataset = {}; this.style = {}; this.options = []; this.listeners = {};
        this.disabled = false;
        this.classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
    }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    async dispatch(type, event = {}) { for (const fn of this.listeners[type] || []) await fn(event); }
    focus() {}
    setAttribute(name, value) { this[name] = value; }
    removeAttribute(name) { delete this[name]; }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    appendChild(child) { return child; }
    closest() { return null; }
}

function makeContext() {
    const elements = new Map();
    const ids = ['login-form', 'login-email', 'login-password', 'auth-db-select', 'auth-db-custom',
        'login-captcha-container', 'auth-panel', 'login-section', 'register-section',
        'otp-code-input', 'otp-submit-btn', 'otp-message', 'otp-code-group'];
    for (const id of ids) elements.set(id, new FakeElement(id));
    const document = {
        cookie: '', documentElement: new FakeElement('html'), body: new FakeElement('body'),
        createElement(tag) { const el = new FakeElement(''); el.tagName = tag.toUpperCase(); return el; },
        getElementById(id) { return elements.get(id) || null; },
        querySelectorAll() { return []; },
        addEventListener() {}
    };
    const windowListeners = {};
    const window = {
        location: { origin: 'https://ideav.ru', hostname: 'ideav.ru', search: '?db=ateh',
            href: 'https://ideav.ru/start.html?db=ateh' },
        smartCaptcha: null,
        addEventListener(type, fn) { (windowListeners[type] = windowListeners[type] || []).push(fn); }
    };
    const requests = [];
    const context = {
        console, URLSearchParams, Date, setTimeout, document, window,
        localStorage: { getItem() { return null; }, setItem() {} },
        fetch: async (url) => {
            requests.push(String(url));
            const body = /checkcode/.test(url) ? { token: 't' } : { bypass: false };
            return { ok: true, text: async () => JSON.stringify(body), json: async () => body };
        }
    };
    context.globalThis = context;
    vm.runInNewContext(appSource + '\nglobalThis.__App = App;', context);
    // pageshow после «Назад»: страница достаётся из bfcache с прежним состоянием скриптов
    const restoreFromBfcache = () => (windowListeners.pageshow || []).forEach(fn => fn({ persisted: true }));
    return { context, document, requests, restoreFromBfcache };
}

async function run() {
    // 1) Пароль: вход → «Назад» → вход другим пользователем уходит на сервер.
    {
        const { context, document, restoreFromBfcache } = makeContext();
        const app = new context.__App();
        await app.init();
        const logins = [];
        app.auth.login = async (email) => { logins.push(email); return { success: true }; };
        app.postLoginRedirect = () => {};  // уход со страницы
        document.getElementById('auth-db-select').value = 'ateh';
        document.getElementById('login-email').value = 'Dispatcher';
        await document.getElementById('login-form').dispatch('submit', { preventDefault() {} });
        restoreFromBfcache();
        document.getElementById('login-email').value = 'Admin1';
        await document.getElementById('login-form').dispatch('submit', { preventDefault() {} });
        check(logins.length === 2 && logins[1] === 'Admin1',
            'после возврата из bfcache «Войти» снова отправляет вход (получено ' + JSON.stringify(logins) + ')');
    }

    // 2) Код на почту: после успешного входа и «Назад» кнопка «Войти по коду» снова доступна.
    {
        const { context, document, restoreFromBfcache } = makeContext();
        const app = new context.__App();
        await app.init();
        app.completeTokenLogin = () => {};  // уход со страницы
        document.getElementById('auth-db-select').value = 'ateh';
        document.getElementById('login-email').value = 'user@example.com';
        document.getElementById('otp-code-input').value = '123456';
        const btn = document.getElementById('otp-submit-btn');
        await btn.dispatch('click', {});
        restoreFromBfcache();
        check(btn.disabled === false, 'после возврата из bfcache «Войти по коду» не заблокирована');
    }

    console.log('\n' + (failures === 0 ? 'ALL TESTS PASSED' : failures + ' CHECK(S) FAILED'));
    process.exit(failures === 0 ? 0 : 1);
}

run().catch(e => { console.error(e); process.exit(1); });
