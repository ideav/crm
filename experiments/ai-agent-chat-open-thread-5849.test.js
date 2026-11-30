/*
 * crm#5849: чат задачи в демо-трекере — страница открывает панель ИИ-агента на
 * детерминированной нити md5("task:477:<id>"). Точка входа страницы —
 * IntegramAiAgentChat.openThread(id):
 *   A) вошедшему — панель открыта, нить выставлена, её лента запрошена у сервера,
 *      нить запомнена как текущая (тот же ключ, что у «Чатов»);
 *   B) переключение между нитями — лента предыдущей нити не остаётся текущей;
 *   C) кривой/чужой id — false, панель не открыта, запросов нет;
 *   D) guest (и любой не вошедший) — false, панель не открыта и НИ ОДНОГО запроса
 *      к ai/agent — зеркало aiAgentRequireUser и поведения init;
 *   E) без панели (страница без разметки чата) — false и без запросов.
 *
 * Харнесс без jsdom — как ai-agent-chat-735.test.js: фейковые document/window.
 */
'use strict';

var test = require('node:test');
var assert = require('node:assert');
var path = require.resolve('../js/ai-agent-chat.js');

function FE(tag){
    this.tag = tag; this.children = []; this.attrs = {}; this._classes = {};
    this.style = {}; this.parentNode = null; this.hidden = false; this.value = '';
    this.listeners = {}; this.scrollTop = 0; this.scrollHeight = 100;
    var self = this;
    this.classList = {
        add: function(c){ self._classes[c] = true; },
        remove: function(c){ delete self._classes[c]; },
        contains: function(c){ return !!self._classes[c]; }
    };
}
FE.prototype.appendChild = function(c){ c.parentNode = this; this.children.push(c); return c; };
FE.prototype.setAttribute = function(k, v){ this.attrs[k] = String(v); };
FE.prototype.removeAttribute = function(k){ delete this.attrs[k]; };
FE.prototype.getAttribute = function(k){ return this.attrs.hasOwnProperty(k) ? this.attrs[k] : null; };
FE.prototype.addEventListener = function(ev, fn){ (this.listeners[ev] = this.listeners[ev] || []).push(fn); };
FE.prototype.dispatch = function(ev, e){
    e = e || {}; e.type = ev; e.target = e.target || this;
    e.preventDefault = function(){ e.defaultPrevented = true; };
    (this.listeners[ev] || []).forEach(function(fn){ fn(e); });
    return e;
};
FE.prototype.contains = function(node){
    for(var n = node; n; n = n.parentNode) if(n === this) return true;
    return false;
};
FE.prototype.focus = function(){ global.document.activeElement = this; };
FE.prototype.click = function(){};
FE.prototype.querySelector = function(){ return null; };
Object.defineProperty(FE.prototype, 'className', {
    get: function(){ return Object.keys(this._classes).join(' '); },
    set: function(v){ var s = this; s._classes = {}; String(v).split(/\s+/).forEach(function(c){ if(c) s._classes[c] = true; }); }
});
Object.defineProperty(FE.prototype, 'textContent', {
    get: function(){ return this._text || ''; }, set: function(v){ this._text = String(v); }
});
Object.defineProperty(FE.prototype, 'innerHTML', {
    get: function(){ return ''; }, set: function(){ this.children = []; }
});

var IDS = ['ai-chat-toggle', 'ai-agent-panel', 'ai-agent-backdrop', 'ai-agent-close', 'ai-agent-input',
    'ai-agent-send', 'ai-agent-attach', 'ai-agent-files', 'ai-agent-messages', 'ai-agent-attachments', 'ai-agent-status'];

// store — общий «localStorage» между загрузками страницы (как у браузера).
function load(store, user){
    var els = {};
    IDS.forEach(function(id){ els[id] = new FE('div'); });
    var panel = els['ai-agent-panel'];
    ['ai-agent-close', 'ai-agent-input', 'ai-agent-send', 'ai-agent-attach', 'ai-agent-status'].forEach(function(id){
        panel.appendChild(els[id]);
    });
    var body = new FE('div');
    body.appendChild(els['ai-agent-messages']);
    panel.appendChild(body);
    els['ai-agent-backdrop'].hidden = true;   // старая разметка: <div id="ai-agent-backdrop" hidden>

    var doc = new FE('document');
    doc.readyState = 'complete';
    doc.body = new FE('body');
    doc.activeElement = doc.body;
    doc.getElementById = function(id){ return els[id] || null; };
    doc.createElement = function(tag){ return new FE(tag); };
    doc.addEventListener = function(ev, fn){ (doc.listeners[ev] = doc.listeners[ev] || []).push(fn); };
    doc.querySelector = function(){ return null; };
    global.document = doc;
    global.window = {
        db: 'acme', user: user || 'acme', location: { pathname: '/acme/main' }, innerWidth: 1400,
        localStorage: {
            getItem: function(k){ return store.hasOwnProperty(k) ? store[k] : null; },
            setItem: function(k, v){ store[k] = String(v); },
            removeItem: function(k){ delete store[k]; }
        }
    };
    global.setInterval = function(){ return {}; };
    global.clearInterval = function(){};
    global.fetch = function(){ return Promise.resolve({ ok: true, status: 200, json: function(){ return Promise.resolve({ job: null }); } }); };

    delete require.cache[path];
    var agent = require(path);
    return { agent: agent, els: els, panel: panel, doc: doc };
}

// Лог запросов к ai/agent после загрузки страницы (fetch подменяется на пишущий).
function watchFetch(){
    var urls = [];
    global.fetch = function(url){
        urls.push(String(url));
        return Promise.resolve({ ok: true, status: 200, json: function(){ return Promise.resolve({}); } });
    };
    return urls;
}

var ID_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', ID_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
var convUrl = function(id){ return '/acme/ai/agent?JSON=1&conversation=' + id; };

test('A: openThread открывает панель на заданной нити, лента нити запрошена', function(){
    var store = {};
    var env = load(store);
    var urls = watchFetch();
    assert.strictEqual(env.agent.openThread(ID_A), true, 'вошедшему — true');
    assert.ok(env.agent.isOpen(), 'панель открыта');
    assert.strictEqual(env.agent.conversationId, ID_A, 'нить выставлена');
    assert.ok(urls.indexOf(convUrl(ID_A)) >= 0, 'лента нити запрошена у сервера: ' + urls.join(' '));
    assert.strictEqual(store['integram.aiAgent.conversation.acme.acme'], ID_A, 'нить запомнена как текущая');
});

test('B: переключение нитей — текущей становится новая, прежняя не остаётся', function(){
    var store = {};
    var env = load(store);
    watchFetch();
    env.agent.openThread(ID_A);
    env.agent.openThread(ID_B);
    assert.strictEqual(env.agent.conversationId, ID_B, 'после второй нити текущая — новая');
    assert.strictEqual(store['integram.aiAgent.conversation.acme.acme'], ID_B);
    env.agent.openThread(ID_A);
    assert.strictEqual(env.agent.conversationId, ID_A, 'возврат на первую нить работает');
});

test('C: кривой или чужой id — false, панель не открыта, запросов нет', function(){
    var env = load({});
    var urls = watchFetch();
    assert.strictEqual(env.agent.openThread('не-идентификатор'), false);
    assert.strictEqual(env.agent.openThread('abc'), false, 'короче 8 hex — не id нити');
    assert.strictEqual(env.agent.openThread(undefined), false);
    assert.strictEqual(env.agent.openThread('ABCDEF0123456789ABCDEF0123456789'), false, 'заглавные hex — не id нити');
    assert.ok(!env.agent.isOpen(), 'панель не открыта');
    assert.deepStrictEqual(urls, [], 'ни одного запроса');
});

test('D: guest — false, панель не открыта и ни одного запроса к ai/agent', function(){
    var store = {};
    var env = load(store, 'guest');
    var urls = watchFetch();
    assert.strictEqual(env.agent.openThread(ID_A), false);
    assert.ok(!env.agent.isOpen(), 'панель не открыта');
    assert.deepStrictEqual(urls.filter(function(u){ return u.indexOf('/ai/agent') >= 0; }), [], 'зеркало aiAgentRequireUser: запросов нет');
});

test('E: без панели чата — false и без запросов', function(){
    var env = load({});
    env.agent.panel = null;
    var urls = watchFetch();
    assert.strictEqual(env.agent.openThread(ID_A), false);
    assert.deepStrictEqual(urls, [], 'ни одного запроса');
});
