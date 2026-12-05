// Issue #5909: сбой сервиса капчи не закрывает вход — клиентская часть, регистрация.
//
// Если скрипт SmartCaptcha не загрузился или виджет не отрисовался, форма регистрации
// уходит без smart-token (как вход по #564), а решение принимает сервер: при доступном
// сервисе пустой токен — отказ, при недоступном — пропуск (index.php, verifyCaptcha).
// Отрисованная, но не решённая капча по-прежнему держит форму.
//
// Запуск: node experiments/captcha-fail-open-5909-register.test.js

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
        this.id = id;
        this.value = '';
        this.textContent = '';
        this.className = '';
        this.dataset = {};
        this.style = {};
        this.children = [];
        this.options = [];
        this.listeners = {};
        this.required = false;
        this.classList = {
            add() {},
            remove() {}
        };
    }

    set innerHTML(value) {
        this._innerHTML = value;
        this.children = [];
        this.options = [];
    }

    get innerHTML() {
        return this._innerHTML || '';
    }

    appendChild(child) {
        this.children.push(child);
        return child;
    }

    addEventListener(type, listener) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(listener);
    }

    async dispatch(type, event = {}) {
        const listeners = this.listeners[type] || [];
        for (const listener of listeners) {
            await listener(event);
        }
    }

    focus() {}

    setAttribute(name, value) {
        this[name] = value === '' ? true : value;
    }

    removeAttribute(name) {
        delete this[name];
    }

    querySelector() {
        return null;
    }

    querySelectorAll() {
        return [];
    }

    matches(selector) {
        if (selector.startsWith('.'))
            return String(this.className || '').split(/\s+/).indexOf(selector.slice(1)) !== -1;
        if (selector.startsWith('#')) return this.id === selector.slice(1);
        return false;
    }

    closest(selector) {
        let node = this;
        while (node) {
            if (node.matches(selector)) return node;
            node = node.parentElement || null;
        }
        return null;
    }
}

function createFakeDocument() {
    const elements = new Map();
    const requiredIds = [
        'login-form',
        'login-email',
        'login-password',
        'auth-db-select',
        'auth-db-custom',
        'auth-db-custom-group',
        'auth-db-back',
        'login-captcha-container',
        'auth-panel',
        'welcome-section',
        'login-section',
        'register-section',
        'tab-login',
        'tab-register',
        'auth-message',
        'login-btn',
        'db-btn-wrapper',
        'db-btn',
        'db-dropdown-toggle',
        'db-dropdown',
        'register-form',
        'reg-email',
        'reg-password',
        'reg-confirm-password',
        'reg-agree',
        'register-captcha-container'
    ];

    for (const id of requiredIds) {
        elements.set(id, new FakeElement(id));
    }

    for (const [childId, groupId] of [['login-email', ''], ['login-password', 'login-password-group'], ['auth-db-select', 'auth-db-group']]) {
        const group = new FakeElement(groupId);
        group.className = 'database-field-group';
        elements.get(childId).parentElement = group;
        if (groupId) elements.set(groupId, group);
    }

    return {
        cookie: '',
        documentElement: new FakeElement('documentElement'),
        body: new FakeElement('body'),
        createElement(tagName) {
            const el = new FakeElement('');
            el.tagName = tagName.toUpperCase();
            return el;
        },
        getElementById(id) {
            return elements.get(id) || null;
        },
        querySelectorAll() {
            return [];
        },
        addEventListener() {},
        _elements: elements
    };
}

// captcha: 'absent' — скрипт не загрузился; 'unsolved' — виджет не решён; 'solved' — решён.
async function runRegisterScenario(captcha) {
    const document = createFakeDocument();
    const location = { origin: 'https://ideav.ru', hostname: 'ideav.ru', search: '', href: 'https://ideav.ru/start.html' };
    const smartCaptcha =
        captcha === 'absent' ? null :
        captcha === 'unsolved' ? { getResponse: () => '' } :
        { getResponse: () => 'tok' };
    const context = {
        console, URLSearchParams, Date, setTimeout, document,
        window: { location, smartCaptcha },
        localStorage: { getItem() { return null; }, setItem() {} }
    };
    context.globalThis = context;
    vm.runInNewContext(appSource + '\nglobalThis.__App = App;', context);
    if (captcha !== 'absent') document.getElementById('register-captcha-container').dataset.widgetId = '0';
    const app = new context.__App();
    await app.init();
    app._ensureCaptchaBypass = async () => false;
    const calls = [];
    app.auth.register = async (email, password, confirm, agree, captchaToken) => {
        calls.push(captchaToken);
        return { success: true, message: 'ok' };
    };
    document.getElementById('reg-email').value = 'new@example.com';
    document.getElementById('reg-password').value = 'secret1';
    document.getElementById('reg-confirm-password').value = 'secret1';
    document.getElementById('reg-agree').checked = true;
    await document.getElementById('register-form').dispatch('submit', { preventDefault() {} });
    return calls;
}

async function run() {
    {
        const calls = await runRegisterScenario('absent');
        check(calls.length === 1 && !calls[0], 'капча не отрисовалась — регистрация уходит без токена, решает сервер');
    }
    {
        const calls = await runRegisterScenario('unsolved');
        check(calls.length === 0, 'виджет на экране без токена — регистрация не уходит (как было)');
    }
    {
        const calls = await runRegisterScenario('solved');
        check(calls.length === 1 && calls[0] === 'tok', 'решённая капча передаёт токен (как было)');
    }
    console.log('\n' + (failures === 0 ? 'ALL TESTS PASSED' : failures + ' CHECK(S) FAILED'));
    process.exit(failures === 0 ? 0 : 1);
}

run();
