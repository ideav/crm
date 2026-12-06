// backlogram#1056: скриншоты рабочих мест демо-баз для обзорных секций info.html.
// Вход гостем: без --token (роль guest), либо админом: cookie idb_<база>=<токен> через CDP.
//   node docs/scripts/solutions-1056-shots.cjs --db tracker --out t.png --wait 11000 [--token <tok>]
//   node docs/scripts/solutions-1056-shots.cjs --db tracker --shots shots.json  # [{url,out,wait,full}]
// Зависимость: npm i ws (в репо зависимостей нет — ставить локально рядом с запуском).
// Скриншоты в репозиторий не кладутся: download/<база>/img/ на сервере (выкладка руками).
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
let WebSocket; try { WebSocket = require('ws'); } catch (e) { console.error('нужен пакет ws: npm i ws'); process.exit(1); }

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
// --port: свой порт отладки на каждый параллельный запуск (backlogram#1058)
const PORT = +(process.argv.includes('--port') ? process.argv[process.argv.indexOf('--port') + 1] : 9223);

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  return i > 0 ? process.argv[i + 1] : def;
}
const has = n => process.argv.includes('--' + n);

function httpJson(url) {
  return new Promise((res, rej) => {
    http.get(url, r => {
      let s = '';
      r.on('data', c => s += c);
      r.on('end', () => { try { res(JSON.parse(s)); } catch (e) { rej(e); } });
    }).on('error', rej);
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); }
  static async connect() {
    const list = await httpJson(`http://127.0.0.1:${PORT}/json/list`);
    const page = list.find(t => t.type === 'page');
    if (!page) throw new Error('no page target');
    const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false });
    await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
    const c = new Cdp(ws);
    ws.on('message', d => {
      const m = JSON.parse(d);
      if (m.id && c.pending.has(m.id)) { const { res, rej } = c.pending.get(m.id); c.pending.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); }
    });
    return c;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error('cdp timeout ' + method)); } }, 60000);
    });
  }
}

async function main() {
  const db = arg('db');
  const token = arg('token');
  let shots;
  if (arg('shots')) shots = JSON.parse(fs.readFileSync(arg('shots'), 'utf8'));
  else shots = [{ url: arg('url', '/'), out: arg('out'), wait: +(arg('wait', 9000)), full: has('full') }];

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shot1056-'));
  const child = execFile(CHROME, [
    '--headless=new', `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`, '--window-size=1680,1050',
    '--disable-gpu', '--no-first-run', '--disable-extensions',
    '--hide-scrollbars', '--force-device-scale-factor=1',
    'about:blank',
  ]);
  child.on('error', e => { console.error('chrome spawn fail', e.message); process.exit(1); });

  let cdp;
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    try { await httpJson(`http://127.0.0.1:${PORT}/json/list`); break; } catch (e) { /* retry */ }
  }
  try { cdp = await Cdp.connect(); } catch (e) { console.error('cdp connect fail:', e.message); process.exit(1); }

  await cdp.send('Page.enable');
  await cdp.send('Network.enable');
  if (token) {
    // idb_<db> = API-токен: SPA считает сессию живой; заодно XSRF
    const xsrf = await (await fetch(`https://ideav.ru/${db}/xsrf?JSON=1`, { headers: { 'X-Authorization': token } })).json();
    await cdp.send('Network.setCookie', { name: 'idb_' + db, value: token, domain: 'ideav.ru', path: '/', secure: true, httpOnly: false });
    await cdp.send('Network.setCookie', { name: 'idb_' + db + '_xsrf', value: xsrf._xsrf || '', domain: 'ideav.ru', path: '/', secure: true, httpOnly: false });
  }
  // тёмная тема у части баз: приводим к светлой для единых скриншотов
  await cdp.send('Network.setCookie', { name: 'theme', value: 'light', domain: 'ideav.ru', path: '/', secure: true });
  // баннер куки прячем: он по localStorage cookie_consent — ставим до скриптов страницы
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: "try{localStorage.setItem('cookie_consent','1')}catch(e){}" });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1680, height: +(arg('height', 1050)), deviceScaleFactor: 1, mobile: false });

  for (const s of shots) {
    const url = s.url.startsWith('http') ? s.url : `https://ideav.ru/${db}${s.url}`;
    process.stderr.write(`-> ${url}\n`);
    await cdp.send('Page.navigate', { url });
    await sleep(s.wait || 9000);
    const st = await cdp.send('Runtime.evaluate', { expression: 'document.cookie + " || " + location.href' }).catch(() => null);
    process.stderr.write('   state: ' + (st && st.result ? st.result.value : '?') + '\n');
    if (s.selector) {
      // ждём появления селектора (SPA дорисовывает)
      for (let i = 0; i < 20; i++) {
        const r = await cdp.send('Runtime.evaluate', { expression: `!!document.querySelector(${JSON.stringify(s.selector)})` }).catch(() => ({ result: { value: false } }));
        if (r.result && r.result.value) break;
        await sleep(500);
      }
    }
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!s.full });
    fs.mkdirSync(path.dirname(s.out), { recursive: true });
    fs.writeFileSync(s.out, Buffer.from(shot.data, 'base64'));
    process.stderr.write(`   saved ${s.out}\n`);
  }

  try { cdp.ws.close(); } catch (e) { /* noop */ }
  try { child.kill(); } catch (e) { /* noop */ }
  await sleep(1500);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* Chrome держит профиль — не смертельно */ }
}

main().catch(e => { console.error(e); process.exit(1); });
