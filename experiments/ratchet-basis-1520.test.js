// python2node#1520 + crm#5854: храповик scripts/check-test-ratchet.py на временных git-репозиториях.
// Сеть не нужна: тело issue/комментария подставляется фикстурой RATCHET_FIXTURES.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PY_SCRIPT = path.join(ROOT, 'scripts', 'check-test-ratchet.py');
const SH_SCRIPT = path.join(ROOT, 'scripts', 'check-test-ratchet.sh');
const PY = spawnSync('python3', ['-V']).status === 0 ? 'python3' : 'python';

const BASE = [
  "const assert = require('node:assert');",
  "test('a', () => {",
  '  assert.strictEqual(f(1), 2);',
  '  assert.deepStrictEqual(',
  '    g(1, 2),',
  '    { a: 1 }',
  '  );',
  '});',
  ''
].join('\n');

// Временный репозиторий: main с двумя тест-файлами, затем ветка feat.
function repo(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ratchet1520-'));
  const git = (...a) => {
    const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false',
      '-c', 'core.autocrlf=false', ...a], { cwd: dir, encoding: 'utf8' });
    assert.strictEqual(r.status, 0, 'git ' + a.join(' ') + ': ' + r.stderr);
    return r.stdout;
  };
  const put = (p, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), text);
  };
  const commit = (msg) => { git('add', '-A'); git('commit', '-q', '-m', msg || 'c'); };
  try {
    git('init', '-q', '-b', 'main');
    put('experiments/a.test.js', BASE);
    put('experiments/b.test.js', Array.from({ length: 30 }, (_, i) => 'assert.ok(x' + i + ');').join('\n') + '\n');
    commit('base');
    git('checkout', '-q', '-b', 'feat');
    const gate = (decl, env) => {
      const r = spawnSync(PY, ['-I', PY_SCRIPT, 'main', 'HEAD'], {
        cwd: dir, encoding: 'utf8',
        env: Object.assign({}, process.env, { RATCHET_DECLARATION: decl || '', PYTHONIOENCODING: 'utf-8' }, env || {})
      });
      return { code: r.status, out: r.stdout + r.stderr };
    };
    return fn({ dir, git, put, commit, gate });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const A = 'experiments/a.test.js';
const weaken = (t) => { t.put(A, BASE.replace('f(1), 2', 'f(1), 3')); t.commit('weaken'); };

test('удаление утверждения краснеет', () => repo((t) => {
  t.put(A, BASE.replace('  assert.strictEqual(f(1), 2);\n', ''));
  t.commit('drop');
  assert.strictEqual(t.gate().code, 1);
}));

test('изменение утверждения краснеет', () => repo((t) => {
  weaken(t);
  const r = t.gate();
  assert.strictEqual(r.code, 1, r.out);
  assert.ok(r.out.includes(A));
}));

test('правка внутри многострочного утверждения краснеет', () => repo((t) => {
  t.put(A, BASE.replace('g(1, 2),', 'g(1, 3),'));
  t.commit('multiline');
  const r = t.gate();
  assert.strictEqual(r.code, 1, r.out);
  assert.ok(r.out.includes('многострочное'));
}));

test('удаление тест-файла краснеет', () => repo((t) => {
  t.git('rm', '-q', A);
  t.commit('rm');
  assert.strictEqual(t.gate().code, 1);
}));

test('новый тест-файл и добавленное утверждение — норма', () => repo((t) => {
  t.put('experiments/new.test.js', 'assert.strictEqual(1, 1);\n');
  t.put(A, BASE.replace('});\n', '  assert.ok(true);\n});\n'));
  t.commit('add');
  assert.strictEqual(t.gate().code, 0);
}));

test('не тест-файл (experiments/helper.js, вне experiments) не проверяется', () => repo((t) => {
  t.put('experiments/helper.js', 'assert(1);\n');
  t.put('docs/x.test.js', 'assert(1);\n');
  t.git('checkout', '-q', 'main');
  t.git('merge', '-q', '--ff-only', 'feat');
  t.git('checkout', '-q', '-b', 'feat2');
  t.commit('helper');
  t.put('experiments/helper.js', 'assert(2);\n');
  t.put('docs/x.test.js', 'assert(2);\n');
  t.commit('edit helper');
  assert.strictEqual(t.gate().code, 0);
}));

test('crm#5854: переименование с изменённым assert краснеет', () => repo((t) => {
  t.git('mv', 'experiments/b.test.js', 'experiments/b-renamed.test.js');
  const p = path.join(t.dir, 'experiments', 'b-renamed.test.js');
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('assert.ok(x5);', 'assert.ok(!x5);'));
  t.commit('rename+edit');
  const r = t.gate();
  assert.strictEqual(r.code, 1, r.out);
  assert.ok(r.out.includes('b-renamed.test.js'));
}));

test('crm#5854: чистое переименование (R100) проходит', () => repo((t) => {
  t.git('mv', 'experiments/b.test.js', 'experiments/b-renamed.test.js');
  t.commit('rename');
  assert.strictEqual(t.gate().code, 0);
}));

test('основание: строка без «| основание:» не засчитывается', () => repo((t) => {
  weaken(t);
  const r = t.gate('RATCHET-OK: правило изменено заказчиком');
  assert.strictEqual(r.code, 1, r.out);
  assert.ok(r.out.includes('основание'));
}));

test('основание: «тест проверял текст исходника» засчитывается без цитаты', () => repo((t) => {
  weaken(t);
  const r = t.gate('RATCHET-OK: тест a ловил текст | основание: тест проверял текст исходника');
  assert.strictEqual(r.code, 0, r.out);
}));

test('основание: чат с цитатой — формат проверен; без цитаты — нет', () => repo((t) => {
  weaken(t);
  assert.strictEqual(t.gate('RATCHET-OK: правка | основание: чат 01.12.2026 «да, меняем на 3»').code, 0);
  assert.strictEqual(t.gate('RATCHET-OK: правка | основание: чат 01.12.2026').code, 1);
  assert.strictEqual(t.gate('RATCHET-OK: правка | основание: где-то «да»').code, 1);
}));

test('основание: ссылка на комментарий GitHub — цитата сверяется с телом', () => repo((t) => {
  weaken(t);
  const fx = path.join(os.tmpdir(), 'fx-' + path.basename(t.dir) + '.json');
  fs.writeFileSync(fx, JSON.stringify({
    'ideav/crm#comment-111': 'Решение: ожидание  «ДЕРЖИТ день» устарело, меняем на 3.',
    'ideav/crm#5854': 'Тело issue про переименование'
  }));
  try {
    const env = { RATCHET_FIXTURES: fx, GITHUB_REPOSITORY: 'ideav/crm' };
    const url = 'https://github.com/ideav/crm/issues/5854#issuecomment-111';
    const ok = t.gate('RATCHET-OK: a | основание: ' + url + ' «держит день устарело»', env);
    assert.strictEqual(ok.code, 0, ok.out);
    const bad = t.gate('RATCHET-OK: a | основание: ' + url + ' «этого в комментарии нет»', env);
    assert.strictEqual(bad.code, 1, bad.out);
    assert.ok(bad.out.includes('не найдена'));
    const miss = t.gate('RATCHET-OK: a | основание: https://github.com/ideav/crm/issues/9#issuecomment-9 «x»', env);
    assert.strictEqual(miss.code, 1, miss.out);
    assert.ok(miss.out.includes('не загружен'));
    assert.strictEqual(t.gate('RATCHET-OK: a | основание: #5854 «про переименование»', env).code, 0);
    assert.strictEqual(t.gate('RATCHET-OK: a | основание: #5854 «про переименование»', { RATCHET_FIXTURES: fx, GITHUB_REPOSITORY: '' }).code, 1);
  } finally {
    fs.rmSync(fx, { force: true });
  }
}));

test('RATCHET_BASIS_MODE=warn: не засчитанное основание не роняет, но печатается', () => repo((t) => {
  weaken(t);
  const r = t.gate('RATCHET-OK: просто так', { RATCHET_BASIS_MODE: 'warn' });
  assert.strictEqual(r.code, 0, r.out);
  assert.ok(r.out.includes('ПРЕДУПРЕЖДЕНИЕ'));
  assert.strictEqual(t.gate('', { RATCHET_BASIS_MODE: 'warn' }).code, 1);
}));

test('RATCHET-OK в сообщении коммита учитывается; отчёт пишется в RATCHET_REPORT', () => repo((t) => {
  t.put(A, BASE.replace('f(1), 2', 'f(1), 3'));
  t.commit('weaken\n\nRATCHET-OK: a | основание: тест проверял текст исходника');
  const report = path.join(os.tmpdir(), 'rep-' + path.basename(t.dir) + '.md');
  try {
    const r = t.gate('', { RATCHET_REPORT: report });
    assert.strictEqual(r.code, 0, r.out);
    const md = fs.readFileSync(report, 'utf8');
    assert.ok(md.includes('было → стало') && md.includes('тест проверял текст исходника'));
  } finally {
    fs.rmSync(report, { force: true });
  }
}));

test('bash-обёртка scripts/check-test-ratchet.sh запускает python-гейт', () => repo((t) => {
  fs.mkdirSync(path.join(t.dir, 'scripts'), { recursive: true });
  fs.copyFileSync(SH_SCRIPT, path.join(t.dir, 'scripts', 'check-test-ratchet.sh'));
  fs.copyFileSync(PY_SCRIPT, path.join(t.dir, 'scripts', 'check-test-ratchet.py'));
  weaken(t);
  const run = (decl) => spawnSync('bash', ['scripts/check-test-ratchet.sh', 'main'], {
    cwd: t.dir, encoding: 'utf8', env: Object.assign({}, process.env, { RATCHET_DECLARATION: decl })
  });
  assert.strictEqual(run('').status, 1);
  assert.strictEqual(run('RATCHET-OK: a | основание: тест проверял текст исходника').status, 0);
}));
