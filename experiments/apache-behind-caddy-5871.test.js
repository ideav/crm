// #5871 — сторож deploy/caddy/apache-behind-caddy.sh держит Apache за Caddy после правок в ispmanager.
// Боевой случай 03.12.2026 00:12: смена режима PHP сайта в панели перегенерировала apache2.conf —
// появились `Listen 80` и `Listen 192.168.0.74:8443` рядом с уже переведёнными строками. Сторож
// превратил `Listen 80` в второй `Listen 127.0.0.1:8080`, configtest упал («Cannot define multiple
// Listeners on the same IP:port»), скрипт вышел, а Apache остался лежать — все сайты хоста отдавали 502.
// Правило: после сторожа в apache2.conf ровно две строки Listen (127.0.0.1:8080 и 127.0.0.1:8443 https),
// вхосты ispmanager на публичном IP переведены на 127.0.0.1, а упавший Apache при годном конфиге поднят.
//
// Run with: node --test experiments/apache-behind-caddy-5871.test.js
// rules: none (defect #5871)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const GUARD = path.join(__dirname, '..', 'deploy', 'caddy', 'apache-behind-caddy.sh');
const skip = spawnSync('sh', ['-c', 'true']).error ? 'нет sh' : false;

// Стенд: каталог apache (apache2.conf, vhosts, conf-*) и заглушки команд, которые пишут вызовы в журнал.
function stand({ listen, vhost, active = true }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abc5871-'));
    const ap = path.join(dir, 'apache2');
    fs.mkdirSync(path.join(ap, 'vhosts', 'www-root'), { recursive: true });
    fs.mkdirSync(path.join(ap, 'conf-available'), { recursive: true });
    fs.mkdirSync(path.join(ap, 'conf-enabled'), { recursive: true });
    fs.writeFileSync(path.join(ap, 'conf-enabled', 'remoteip-caddy.conf'), '# есть\n');
    fs.writeFileSync(path.join(ap, 'apache2.conf'),
        'Include ports.conf\nIncludeOptional sites-enabled/*.conf\n' + listen.join('\n') + '\nIncludeOptional vhosts/*/*.conf\n');
    fs.writeFileSync(path.join(ap, 'vhosts', 'www-root', 'a.test.conf'), vhost || '<VirtualHost 127.0.0.1:8080>\n\tServerName a.test\n</VirtualHost>\n');
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    const log = path.join(dir, 'calls.log');
    const stub = (name, body) => fs.writeFileSync(path.join(bin, name), '#!/bin/sh\necho "' + name + ' $*" >> "' + log.replace(/\\/g, '/') + '"\n' + (body || 'exit 0') + '\n', { mode: 0o755 });
    stub('apache2ctl');
    stub('caddy');
    stub('a2enmod');
    stub('a2enconf');
    stub('logger');
    stub('systemctl', 'case "$1" in is-active) exit ' + (active ? 0 : 3) + ';; esac\nexit 0');
    const caddy = path.join(dir, 'caddy');
    fs.mkdirSync(caddy);
    fs.writeFileSync(path.join(caddy, 'sites.caddy'), '');
    return { dir, ap, bin, log, caddy };
}

function run(s) {
    const fwd = p => p.split(path.sep).join('/'); // xargs в sh съедает обратные слэши путей Windows
    const env = { ...process.env, PATH: s.bin + path.delimiter + process.env.PATH, APACHE_DIR: fwd(s.ap),
        OUT: fwd(path.join(s.caddy, 'sites.caddy')), CERTS: fwd(path.join(s.caddy, 'certs')) };
    const r = spawnSync('sh', [GUARD, '--guard'], { env, encoding: 'utf8' });
    const calls = fs.existsSync(s.log) ? fs.readFileSync(s.log, 'utf8') : '';
    const conf = fs.readFileSync(path.join(s.ap, 'apache2.conf'), 'utf8');
    return { r, calls, conf, listen: conf.split('\n').filter(l => /^\s*Listen\s/.test(l)) };
}

const CLEAN = ['Listen 127.0.0.1:8080', 'Listen 127.0.0.1:8443 https'];

test('после панели: дубли и Listen на публичном IP убраны, остаются ровно две строки', { skip }, () => {
    const s = stand({ listen: ['Listen 127.0.0.1:8080', 'Listen 127.0.0.1:8443 https', 'Listen 80', 'Listen 192.168.0.74:8443'] });
    const { r, calls, conf, listen } = run(s);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(listen, CLEAN);
    assert.match(conf, /IncludeOptional sites-enabled\/\*\.conf\nListen 127\.0\.0\.1:8080\nListen 127\.0\.0\.1:8443 https\nIncludeOptional vhosts/, 'строки Listen на прежнем месте');
    assert.match(calls, /apache2ctl configtest/);
    assert.match(calls, /systemctl (reload|restart) apache2/);
});

test('Listen 80/443 от панели переводятся за Caddy без дублей', { skip }, () => {
    const s = stand({ listen: ['Listen 80', 'Listen 443'] });
    assert.deepEqual(run(s).listen, CLEAN);
});

test('вхост панели на публичном IP с портом 8443/80 переводится на 127.0.0.1', { skip }, () => {
    const vhost = '<VirtualHost 192.168.0.74:80>\n\tServerName a.test\n</VirtualHost>\n<VirtualHost 192.168.0.74:8443>\n\tServerName a.test\n</VirtualHost>\n';
    const s = stand({ listen: CLEAN, vhost });
    run(s);
    const v = fs.readFileSync(path.join(s.ap, 'vhosts', 'www-root', 'a.test.conf'), 'utf8');
    assert.doesNotMatch(v, /192\.168\.0\.74/);
    assert.match(v, /<VirtualHost 127\.0\.0\.1:8080>/);
    assert.match(v, /<VirtualHost 127\.0\.0\.1:8443>/);
});

test('Apache лежит при годном конфиге — сторож его поднимает', { skip }, () => {
    const s = stand({ listen: CLEAN, active: false });
    const { r, calls } = run(s);
    assert.equal(r.status, 0, r.stderr);
    assert.match(calls, /systemctl (restart|start) apache2/);
});

test('всё на месте и Apache работает — сторож молчит и ничего не перезагружает', { skip }, () => {
    const s = stand({ listen: CLEAN });
    run(s); // первый прогон собирает sites.caddy стенда
    fs.writeFileSync(s.log, '');
    const { r, calls } = run(s);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '');
    assert.doesNotMatch(calls, /systemctl (reload|restart|start)/);
});
