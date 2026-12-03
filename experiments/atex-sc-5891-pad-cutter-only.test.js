// #5891 — оператор не выбирает втулкорез на пульте: втулкорез задаёт администратор или
// диспетчер в таблице «Планшет» (правило владельца, чат 03.12.2026). Пульт берёт его
// только из записи планшета; кнопки и окна выбора нет, память браузера не используется;
// планшет без втулкореза — сообщение, куда идти.
//
// Run with: node experiments/atex-sc-5891-pad-cutter-only.test.js

process.env.TZ = 'Europe/Moscow';

// ── Минимальный DOM-стаб (как в atex-slitter-4783.test.js) ────────────────────────────────────
function StubNode(tag) {
    this.tagName = String(tag || '').toUpperCase();
    this.childNodes = [];
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this._className = '';
    this._text = '';
    this._listeners = {};
    this.value = '';
    this.disabled = false;
    var self = this;
    this.classList = {
        add: function(c) { if (self._classes().indexOf(c) === -1) self._className = (self._className + ' ' + c).trim(); },
        remove: function(c) { self._className = self._classes().filter(function(x) { return x !== c; }).join(' '); },
        contains: function(c) { return self._classes().indexOf(c) !== -1; }
    };
}
StubNode.prototype._classes = function() { return this._className.split(/\s+/).filter(Boolean); };
Object.defineProperty(StubNode.prototype, 'className', {
    get: function() { return this._className; }, set: function(v) { this._className = String(v || ''); }
});
Object.defineProperty(StubNode.prototype, 'textContent', {
    get: function() { if (this.childNodes.length) return this.childNodes.map(function(c) { return c.textContent; }).join(''); return this._text; },
    set: function(v) { this._text = String(v == null ? '' : v); this.childNodes = []; }
});
Object.defineProperty(StubNode.prototype, 'innerHTML', {
    get: function() { return ''; }, set: function() { this.childNodes = []; this._text = ''; }
});
StubNode.prototype.appendChild = function(node) { this.childNodes.push(node); node.parentNode = this; return node; };
StubNode.prototype.removeChild = function(node) {
    this.childNodes = this.childNodes.filter(function(c) { return c !== node; });
    node.parentNode = null; return node;
};
StubNode.prototype.setAttribute = function(k, v) { this.attributes[k] = String(v); };
StubNode.prototype.getAttribute = function(k) { return this.attributes[k] == null ? null : this.attributes[k]; };
StubNode.prototype.addEventListener = function(ev, fn) { (this._listeners[ev] = this._listeners[ev] || []).push(fn); };
StubNode.prototype.dispatch = function(ev, e) { (this._listeners[ev] || []).forEach(function(fn) { fn(e || {}); }); };
StubNode.prototype.click = function() { this.dispatch('click', { target: this }); };
StubNode.prototype._all = function(acc) { this.childNodes.forEach(function(c) { if (c instanceof StubNode) { acc.push(c); c._all(acc); } }); return acc; };
StubNode.prototype.querySelectorAll = function(sel) { var cls = sel.replace(/^\./, ''); return this._all([]).filter(function(n) { return n.classList.contains(cls); }); };
StubNode.prototype.querySelector = function(sel) { return this.querySelectorAll(sel)[0] || null; };

var navbarSlot = new StubNode('div');
navbarSlot.classList.add('navbar-workspace');
global.document = {
    createElement: function(tag) { return new StubNode(tag); },
    createTextNode: function(text) { var n = new StubNode('#text'); n._text = String(text == null ? '' : text); return n; },
    body: new StubNode('body'), readyState: 'loading',
    getElementById: function() { return null; }, addEventListener: function() {},
    querySelector: function(sel) { return sel === '.navbar-workspace' ? navbarSlot : null; }
};
var store = {};
var setObjectCalls = [];
global.window = {
    db: 'ateh',
    localStorage: {
        getItem: function(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
        setItem: function(k, v) { store[k] = String(v); }
    },
    // Сторож сводит запись планшета со справочником по id или по названию.
    AtexPadGuard: { matchPadObject: function(list, obj) {
        var hit = list.filter(function(c) { return (obj.id && String(c.id) === String(obj.id)) || c.label === obj.label; })[0];
        return hit ? String(hit.id) : '';
    } }
};

var mod = require('../download/atex/js/sleeve-cutter.js');
var Controller = mod.Controller;

var passed = 0, total = 0;
function assert(cond, name) {
    total++;
    console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name);
    if (cond) passed++; else process.exitCode = 1;
}

function setPad(cutter) {
    window.atexPad = { id: '7', name: 'Планшет №7', config: { cutter: cutter },
        setObject: function(k, v) { setObjectCalls.push([k, v]); return Promise.resolve({ saved: true }); } };
}
function makeController(cutterId) {
    var inst = Object.create(Controller.prototype);
    inst.root = new StubNode('div');
    inst.db = 'ateh';
    inst.cutters = [{ id: '10', label: 'Втулкорез 1' }, { id: '20', label: 'Втулкорез 2' }];
    inst.selectedCutterId = cutterId || null;
    inst.selectedDate = '2026-08-20';
    inst.showDone = false;
    inst.missingCols = [];
    inst.tasks = [];
    inst.tasksEl = new StubNode('section');
    inst.root.appendChild(inst.tasksEl);
    inst.toastHost = inst.root;
    return inst;
}
function allNodes(node) { return node._all([]); }

// 1. Планшет настроен на «Втулкорез 2» — пульт открывается на нём, даже если в браузере
//    запомнен другой.
(function() {
    store = { 'atex-sc-cutter': '10' };
    setPad({ id: '', label: 'Втулкорез 2' });
    var inst = makeController();
    inst.restoreCutter();
    assert(inst.selectedCutterId === '20', 'втулкорез берётся из записи планшета');
})();

// 2. Планшет без втулкореза: запомненный в браузере выбор не подхватывается.
(function() {
    store = { 'atex-sc-cutter': '10' };
    setPad(null);
    var inst = makeController();
    inst.restoreCutter();
    assert(!inst.selectedCutterId, 'планшет без втулкореза — выбор из памяти браузера не берётся');
    inst.renderTasks();
    var shown = inst.tasksEl.textContent;
    assert(shown.indexOf('«Планшет»') !== -1 && /администратор|диспетчер/i.test(shown),
        'планшет без втулкореза — сообщение: втулкорез задаёт администратор или диспетчер в «Планшете»');
    assert(shown.indexOf('Выберите втулкорез') === -1, 'оператору не предлагают выбрать втулкорез');
})();

// 3. Шапка: втулкорез — подпись, не кнопка; щелчок по шапке окна выбора не открывает.
(function() {
    store = {};
    setPad({ id: '10', label: 'Втулкорез 1' });
    var inst = makeController('10');
    navbarSlot.childNodes = [];
    inst.render();
    assert(navbarSlot.textContent.indexOf('Втулкорез 1') !== -1, 'шапка называет втулкорез планшета');
    var buttons = allNodes(navbarSlot).filter(function(n) { return n.tagName === 'BUTTON'; });
    assert(buttons.length === 0, 'в шапке нет кнопки выбора втулкореза');
    allNodes(navbarSlot).forEach(function(n) { n.click(); });
    var dialogs = allNodes(inst.root).filter(function(n) {
        return n.classList.contains('atex-sc-confirm-overlay') || n.classList.contains('atex-sc-cutter-list');
    });
    assert(dialogs.length === 0, 'щелчок по шапке не открывает выбор втулкореза');
    assert(setObjectCalls.length === 0, 'пульт не пишет втулкорез в запись планшета');
    assert(!Object.prototype.hasOwnProperty.call(store, 'atex-sc-cutter'), 'пульт не запоминает втулкорез в браузере');
})();

console.log('\n' + passed + '/' + total + ' passed');
