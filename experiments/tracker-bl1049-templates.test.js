// Мерка к ideav/backlogram#1049: стартовый набор шаблонов процессов для демо-базы tracker.
// Данные (docs/scripts/tracker-bl1049-data-*.json) проверяются как данные: уникальность имён
// шагов/реквизитов/кодов, целостность ссылок (регламент → шаги, задачи → шаги и реквизиты),
// варианты меток/справочников и пересчёт формульных значений (RICE, средний балл, TTV).
// rules: none (defect #1049)
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const d1 = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'scripts', 'tracker-bl1049-data-1.json'), 'utf8'));
const d2 = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'scripts', 'tracker-bl1049-data-2.json'), 'utf8'));
const templates = d1.templates.concat(d2.templates);
assert.strictEqual(templates.length, 6, 'шесть шаблонов');

// шаги «Согласования заявки» — живой процесс демо, имена шагов уникальны в базе
const EXISTING_STEPS = ['Получена', 'Проверена', 'На доработке', 'Юридическая экспертиза', 'Согласована', 'В закупке', 'Исполнена', 'Закрыта', 'Отклонена'];
const seenSteps = new Set(EXISTING_STEPS);
const seenFields = new Set();
const seenCodes = new Set();
const seenProc = new Set();

const num = v => Number(String(v).replace(',', '.'));
const days = (a, b) => Math.round((new Date(b.split('.').reverse().join('-')) - new Date(a.split('.').reverse().join('-'))) / 864e5);

for (const t of templates) {
  assert.ok(t.name && !seenProc.has(t.name), 'уникальное имя процесса: ' + t.name);
  seenProc.add(t.name);
  assert.ok(t.steps.some(s => s.start), 'есть стартовый шаг: ' + t.name);
  assert.ok(t.steps.some(s => s.kind === 'Конечное'), 'есть конечный шаг: ' + t.name);
  assert.ok(t.rules.length >= 1, 'есть регламент: ' + t.name);
  assert.ok(t.tasks.length >= 3, 'минимум 3 демо-задачи: ' + t.name);

  for (const s of t.steps) {
    assert.ok(!seenSteps.has(s.n), 'дубль шага в базе: ' + s.n);
    seenSteps.add(s.n);
  }
  for (const f of t.fields) {
    assert.ok(!seenFields.has(f.n), 'дубль реквизита в базе: ' + f.n);
    seenFields.add(f.n);
  }
  for (const r of t.rules) {
    assert.ok(t.steps.some(s => s.n === r.step) && t.steps.some(s => s.n === r.next), 'регламент ведёт на шаги шаблона: ' + r.n);
    assert.ok(r.text && r.text.length > 30, 'текст пункта содержательный: ' + r.n);
  }
  for (const tk of t.tasks) {
    assert.ok(!seenCodes.has(tk.code), 'уникальный код заявки: ' + tk.code);
    seenCodes.add(tk.code);
    assert.ok(t.steps.some(s => s.n === tk.step), 'шаг задачи из своего шаблона: ' + tk.code);
    for (const fn of Object.keys(tk.values || {})) assert.ok(t.fields.some(f => f.n === fn), 'значение по реквизиту шаблона: ' + tk.code + '/' + fn);
    for (const ch of tk.children || []) assert.ok(ch.n, 'мера с названием: ' + tk.code);

    // формульные значения пересчитываются
    const v = tk.values || {};
    if ('Балл RICE' in v) assert.ok(Math.abs(num(v['Балл RICE']) - num(v['Охват']) * num(v['Влияние']) * num(v['Уверенность']) / num(v['Трудозатраты'])) < 0.01, 'балл RICE сходится: ' + tk.code);
    if ('Средний балл' in v) assert.ok(Math.abs(num(v['Средний балл']) - (num(v['Оценка: опыт']) + num(v['Оценка: навыки']) + num(v['Оценка: культура'])) / 3) < 0.01, 'средний балл сходится: ' + tk.code);
    if ('TTV, дней' in v) assert.strictEqual(days(v['Дата старта'], v['Дата первого результата']), num(v['TTV, дней']), 'TTV сходится: ' + tk.code);

    // значения меток и справочников — из «Вариантов значений»
    for (const [fn, fv] of Object.entries(v)) {
      const f = t.fields.find(x => x.n === fn);
      if (f && (f.type === 'метка' || f.type === 'справочник')) {
        const opts = String(f.values || '').split('\n').map(s => s.split(' = ')[0].trim());
        assert.ok(opts.includes(fv), 'значение из вариантов «' + fn + '»: ' + fv);
      }
    }
  }
}

console.log('tracker-bl1049-templates: ok');
