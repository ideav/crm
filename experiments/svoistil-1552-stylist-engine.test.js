// СвойСтиль, модуль «Стилист» (ideav/python2node#1552): движок подбора капсулы.
// Фикстура — снимок справочников, каталога и демо-капсулы базы db1341756924wan (имена клиенток обезличены).
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const E = require('../download/db1341756924wan/js/ss-engine.js');
const FX = require('./svoistil-1552-stylist.fixture.json');

function fresh() { return JSON.parse(JSON.stringify(FX)); }
function names(list) { return list.map(function (x) { return (x.model || x).name; }); }

test('14.3/15: автосборка для 10 клиенток и до 9 вещей — не больше K вещей и быстрее 10 секунд', () => {
  const fx = fresh(); fx.cap.K = 9;
  const r = E.assemble(fx.models, fx.clients, fx.cap, fx.kb);
  assert.ok(r.items.length > 0 && r.items.length <= 9, 'вещей: ' + r.items.length);
  assert.ok(r.ms < 10000, 'мс: ' + r.ms);
});

test('10.4: собранная капсула закрывает все сценарии капсулы образами', () => {
  const fx = fresh();
  const r = E.assemble(fx.models, fx.clients, fx.cap, fx.kb);
  const ev = E.evaluate(r.items.map((i) => i.model), fx.clients, fx.cap, fx.kb);
  const cover = ev.checks.find((c) => c.code === 'COVER');
  assert.strictEqual(cover.level, 'ok', JSON.stringify(cover.items));
  fx.cap.scenarios.forEach((sc, si) => assert.ok(ev.looks.some((l) => l.si === si), 'сценарий ' + si + ' без образа'));
});

test('10.2: вещь, нарушающая жёсткое ограничение капсулы, в автосборку не попадает', () => {
  const fx = fresh();
  const r = E.assemble(fx.models, fx.clients, fx.cap, fx.kb);
  const rej = names(r.rejected);
  rej.forEach((n) => assert.ok(!names(r.items).includes(n), n + ' отсеяна, но выбрана'));
  const motifModel = fx.models.find((m) => m.motif && !fx.kb.motifs[m.motif].allowed);
  assert.ok(motifModel, 'в фикстуре есть модель с неразрешённым мотивом');
  assert.ok(E.hardCapsule(motifModel, fx.kb, fx.cap).some((h) => h.code === 'H_MOTIF'));
});

test('9.5: методолог выключает правило без разработчика — «Активно» снимает ограничение', () => {
  const fx = fresh();
  const m = fx.models.find((x) => x.motif && !fx.kb.motifs[x.motif].allowed);
  fx.kb.rules.H_MOTIF.on = false;
  assert.ok(!E.hardCapsule(m, fx.kb, fx.cap).some((h) => h.code === 'H_MOTIF'));
  fx.kb.rules.H_MOTIF.on = true; fx.kb.rules.H_MOTIF.status = 'Отброшено';
  assert.ok(!E.hardCapsule(m, fx.kb, fx.cap).some((h) => h.code === 'H_MOTIF'), 'отброшенное правило не действует');
});

test('10.2: климат — вещь на 20…32 °C не проходит в апрельскую выдачу во Владивостоке и проходит в июльскую', () => {
  const fx = fresh();
  const summer = Object.assign({}, fx.models.find((m) => m.kind === 'Блуза'), { id: 'x', tmin: 20, tmax: 32 });
  fx.cap.month = 4;
  assert.ok(E.hardCapsule(summer, fx.kb, fx.cap).some((h) => h.code === 'H_CLIMATE'));
  fx.cap.month = 7;
  assert.ok(!E.hardCapsule(summer, fx.kb, fx.cap).some((h) => h.code === 'H_CLIMATE'));
  const coat = Object.assign({}, fx.models.find((m) => m.kind === 'Жакет'), { id: 'y', tmin: 12, tmax: 26 });
  fx.cap.month = 4;
  assert.ok(E.hardCapsule(coat, fx.kb, fx.cap).some((h) => h.code === 'H_CLIMATE'), 'верхний слой проверяется по месяцу выдачи');
});

test('14.3: профиль с особыми условиями без проверки стилистом не получает автоподбор и блокирует утверждение', () => {
  const fx = fresh();
  const sp = fx.clients.filter((c) => c.special.length);
  assert.ok(sp.length > 0);
  sp.forEach((c) => { c.checked = false; });
  const r = E.assemble(fx.models, fx.clients, fx.cap, fx.kb);
  assert.deepStrictEqual(r.excluded.map((c) => c.id).sort(), sp.map((c) => c.id).sort());
  sp.forEach((c) => assert.ok(!r.looks.some((l) => c.id in l.per), 'образы посчитаны для ' + c.name));
  const ev = E.evaluate(r.items.map((i) => i.model), fx.clients, fx.cap, fx.kb);
  assert.ok(E.blocked(ev.checks));
  sp.forEach((c) => { c.checked = true; });
  const ev2 = E.evaluate(r.items.map((i) => i.model), fx.clients, fx.cap, fx.kb);
  assert.strictEqual(ev2.checks.find((c) => c.code === 'H_SPECIAL').level, 'ok');
});

test('10.4: неразрешённый мотив в наборе блокирует утверждение, предупреждения — нет', () => {
  const fx = fresh();
  fx.clients.forEach((c) => { c.checked = true; });
  const ok = fx.models.filter((m) => !E.hardCapsule(m, fx.kb, fx.cap).length).slice(0, 4);
  assert.ok(!E.blocked(E.evaluate(ok, fx.clients, fx.cap, fx.kb).checks), 'без критических нарушений утверждение доступно');
  const bad = fx.models.find((m) => m.motif && !fx.kb.motifs[m.motif].allowed);
  assert.ok(E.blocked(E.evaluate(ok.concat([bad]), fx.clients, fx.cap, fx.kb).checks));
});

test('10.4: больше четырёх основных цветов — предупреждение сочетаемости', () => {
  const fx = fresh();
  const seen = {}; const five = fx.models.filter((m) => m.kind !== 'Пальто' && !seen[m.color] && (seen[m.color] = 1)).slice(0, 5);
  const c = E.evaluate(five, fx.clients, fx.cap, fx.kb).checks.find((x) => x.code === 'C_PALETTE');
  assert.strictEqual(c.level, 'warn');
});

test('10.3: вес правила из справочника меняет оценку вещи', () => {
  const fx = fresh();
  const m = fx.models[0], c = fx.clients[0], sc = fx.cap.scenarios[0];
  const a = E.scoreItem(m, c, sc, fx.kb, fx.cap).score;
  fx.kb.rules.W_FIT.w = 0; fx.kb.rules.W_COLOR.w = 60;
  const b = E.scoreItem(m, c, sc, fx.kb, fx.cap).score;
  assert.notStrictEqual(a, b);
});

test('10.6/13: пояснение — не больше трёх причин; словарь запретных слов ловит оценочные слова', () => {
  const fx = fresh();
  const r = E.assemble(fx.models, fx.clients, fx.cap, fx.kb);
  r.items.forEach((i) => {
    assert.ok(i.reasons.length <= 3);
    const t = E.explainText(i.model.name, i.reasons);
    assert.ok(/^Вам подойдёт /.test(t));
    assert.deepStrictEqual(E.badWords(t, fx.kb.badWords), [], t);
  });
  assert.strictEqual(E.badWords('Этот жакет стройнит и скроет недостатки', fx.kb.badWords).length >= 2, true);
});

test('10.5: симулятор порога — по модели, по варианту с объединением и недобор с возвратом', () => {
  const rows = [];
  for (let i = 0; i < 18; i++) rows.push({ model: 'Брюки', variant: 'плоская', changes: true, qty: 1 });
  for (let i = 0; i < 14; i++) rows.push({ model: 'Брюки', variant: 'выступающая назад', changes: true, qty: 1 });
  for (let i = 0; i < 9; i++) rows.push({ model: 'Жакет', variant: 'базовый', changes: false, qty: 1 });
  const byModel = E.simulate(rows, { threshold: 30, mode: 'model', daysElapsed: 10, daysTotal: 20 });
  assert.strictEqual(byModel.find((x) => x.model === 'Брюки').reached, true);
  const jk = byModel.find((x) => x.model === 'Жакет');
  assert.strictEqual(jk.reached, false);
  assert.ok(jk.suggestions.some((s) => /вернуть предоплату/i.test(s)));
  const byVar = E.simulate(rows, { threshold: 30, mode: 'variant', daysElapsed: 10, daysTotal: 10 });
  const br = byVar.find((x) => x.model === 'Брюки');
  assert.strictEqual(br.reached, false);
  assert.ok(br.suggestions.some((s) => /Объединить/.test(s)));
});

test('9.3: форма низа по замерам — подсказка с уверенностью, при нехватке мерок — просьба доснять', () => {
  assert.strictEqual(E.suggestLowerForm({ 'Выступ ягодиц': 7, 'Обхват бёдер': 100, 'Ширина бёдер': 34 }).form, 'Выступающая назад');
  assert.strictEqual(E.suggestLowerForm({ 'Выступ ягодиц': 7, 'Обхват бёдер': 100, 'Ширина бёдер': 40 }).form, 'Смешанная');
  assert.strictEqual(E.suggestLowerForm({ 'Выступ ягодиц': 2, 'Обхват бёдер': 100, 'Ширина бёдер': 33 }).form, 'Плоская');
  assert.strictEqual(E.suggestLowerForm({}).form, '');
});

// Решение владельца (python2node#1552, 04.12.2026): «изначально всё бесцветное, красится по выбору».
function colourless(fx) { fx.models.forEach((m) => { m.color = ''; m.lab = ['', '', '']; m.tone = 0; }); return fx; }

test('цвет по выбору: оценка бесцветной вещи не зависит от подтона клиентки', () => {
  const fx = colourless(fresh());
  const m = fx.models.find((x) => x.kind !== 'Пальто'), sc = fx.cap.scenarios[0];
  const warm = Object.assign({}, fx.clients[0], { tone: 0 }), cold = Object.assign({}, fx.clients[0], { tone: 2 });
  const a = E.scoreItem(m, warm, sc, fx.cap, fx.kb), b = E.scoreItem(m, cold, sc, fx.cap, fx.kb);
  assert.strictEqual(a.score, b.score);
  assert.ok(!a.why.some((x) => x.code === 'W_COLOR'), 'причина про цвет у бесцветной вещи');
});

test('цвет по выбору: капсула из бесцветных вещей не получает замечаний палитры', () => {
  const fx = colourless(fresh());
  const five = fx.models.filter((m) => m.kind !== 'Пальто').slice(0, 6);
  const c = E.evaluate(five, fx.clients, fx.cap, fx.kb).checks.find((x) => x.code === 'C_PALETTE');
  assert.ok(!c.items.some((x) => /цвет|подтон/i.test(x)), c.items.join('; '));
});

test('цвет по выбору: клиентке предлагаются цвета из её гаммы у лица', () => {
  const adv = E.colorAdvice({ faceColors: 'Молочный, графит; винный', tone: 1 });
  assert.deepStrictEqual(adv.colors, ['Молочный', 'графит', 'винный']);
  assert.strictEqual(E.colorAdvice({ faceColors: '', tone: -1 }).colors.length, 0);
  assert.match(E.colorAdvice({ faceColors: '', tone: -1 }).note, /холодн/);
});
