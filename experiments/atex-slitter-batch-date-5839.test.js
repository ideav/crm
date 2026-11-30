// ideav/crm#5839 — строка партии на пульте: «Приход» — дата по Москве, а не сырой unix-штамп.
// После #5839 дата прихода берётся из главного значения партии (штамп), и её надо форматировать
// так же, как «Партия:» (formatBatchLabel, #5075).
//
// rules: none (defect #5839)
// Run with: node experiments/atex-slitter-batch-date-5839.test.js

// Планшет нарочно не в московском поясе: дата партии обязана выводиться по Москве.
process.env.TZ = 'Asia/Novosibirsk';

function StubNode(tag) {
    this.tagName = String(tag || '').toUpperCase();
    this.childNodes = [];
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this._className = '';
    this._text = '';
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
StubNode.prototype.appendChild = function(node) { this.childNodes.push(node); node.parentNode = this; return node; };
StubNode.prototype.setAttribute = function(k, v) { this.attributes[k] = String(v); };
StubNode.prototype.getAttribute = function(k) { return this.attributes[k] == null ? null : this.attributes[k]; };
StubNode.prototype.addEventListener = function() {};
StubNode.prototype._all = function(acc) { this.childNodes.forEach(function(c) { if (c instanceof StubNode) { acc.push(c); c._all(acc); } }); return acc; };
StubNode.prototype.querySelectorAll = function(sel) { var cls = sel.replace(/^\./, ''); return this._all([]).filter(function(n) { return n.classList.contains(cls); }); };

global.document = {
    createElement: function(tag) { return new StubNode(tag); },
    createTextNode: function(text) { var n = new StubNode('#text'); n._text = String(text == null ? '' : text); return n; },
    body: new StubNode('body'), readyState: 'loading',
    getElementById: function() { return null; }, addEventListener: function() {},
    querySelector: function() { return null; }
};
global.window = { db: 'ateh' };

var api = require('../download/atex/js/slitter.js');
var core = api.core, Controller = api.Controller;

var passed = 0, total = 0;
function eq(actual, expected, name) {
    total++;
    var ok = JSON.stringify(actual) === JSON.stringify(expected);
    console.log((ok ? 'PASS' : 'FAIL') + ' - ' + name + (ok ? '' : '  actual=' + JSON.stringify(actual) + ' expected=' + JSON.stringify(expected)));
    if (ok) passed++; else process.exitCode = 1;
}

function lineCells(batch) {
    var inst = Object.create(Controller.prototype);
    inst.selectedBatchIds = [batch.id];
    inst.currentCut = { id: '90', batchId: batch.id, runLength: '400', plannedRuns: '4' };
    inst.findBatch = function(id) { return String(id) === batch.id ? batch : null; };
    return inst.renderBatchLine().querySelectorAll('.atex-sl-batch-cell').map(function(n) { return n.textContent; });
}

var parsed = core.rowsToActiveBatches([{ batch_id: '74929', batch_no: '1781038800', batch_remainder_m: '900' }]);
eq(lineCells(parsed[0])[1], 'Приход: 10.06.2026 00:00', 'приход из штампа главного значения — дата по Москве');
eq(lineCells({ id: '5', label: 'A-100', date: '', remainderM: 1 })[1], 'Приход: —', 'без даты — прочерк');
eq(lineCells({ id: '6', label: 'A-101', date: '03.01.2026', remainderM: 1 })[1], 'Приход: 03.01.2026', 'дата строкой — как есть');

console.log('\n' + passed + ' проверок прошли из ' + total);
