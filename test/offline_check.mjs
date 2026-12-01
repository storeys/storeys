// Headless Chrome: precache the shell and templates, go offline, open a cached
// receipt, queue a memo, come back online, and see the memo reach the server.
//
//   node test/offline_check.mjs
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const RECEIPTS = [
  { id: 1, title: 'Coffee', amount: '4.50', month: '2026-11', memo: '' },
  { id: 2, title: 'Paper', amount: '12.00', month: '2026-10', memo: '' },
];
const posts = [];
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const identityMatrix = `(async () => {
  const { IndexedDbStore } = await import('/storeys/offline/store.js');
  const { OfflineData } = await import('/storeys/offline/data.js');
  const { WriteQueue } = await import('/storeys/offline/queue.js');
  const { Connectivity } = await import('/storeys/offline/connectivity.js');
  const { identityKey } = await import('/storeys/offline/identity.js');
  const store = new IndexedDbStore({ name: 'storeys-identity-matrix' });
  await store.clear();
  const calls = [];
  const wire = {
    online: true,
    get(path) { return this.request(path, { method: 'GET' }); },
    post(path, body) { return this.request(path, { method: 'POST', body }); },
    async request(path, { method = 'GET', body = null } = {}) {
      calls.push({ method, body });
      if (!this.online) {
        const err = new Error('network down');
        err.name = 'NetworkError';
        throw err;
      }
      if (method === 'GET') return [{ id: 1, title: 'Ada', memo: '' }];
      return { ok: true };
    },
  };
  const connectivity = new Connectivity({ target: new EventTarget() }).start();
  const data = new OfflineData({ identity: 'ada', transport: wire, store, connectivity }).start();
  await data.get('/api/receipts/');
  connectivity.setOnline(false);
  wire.online = false;
  await data.post('/api/receipts/1/', { memo: 'from-ada' });
  await data.rotate('grace');
  let missed = false;
  try { await data.get('/api/receipts/'); } catch (err) { missed = err.name === 'Http404'; }
  if (!missed) throw new Error('grace saw ada cache');
  if ((await data.queue.list()).length !== 0) throw new Error('grace has ada queue');
  wire.online = true;
  connectivity.setOnline(true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  if (calls.some((call) => call.method === 'POST')) throw new Error('ada write replayed as grace');
  const adaQueue = await new WriteQueue(store, { key: 'storeys:outbox:' + identityKey('ada') }).list();
  if (adaQueue.length !== 1 || adaQueue[0].body.memo !== 'from-ada') throw new Error('ada queue missing');
  const keys = await store.keys('');
  if (!keys.some((key) => String(key).startsWith('storeys:cache:ada:'))) throw new Error('ada key missing ' + keys.join(','));
  if (keys.some((key) => String(key).startsWith('storeys:cache:grace:'))) throw new Error('grace key leaked');
  await store.clear();
  return 'idb isolated';
})()`;

const profile = mkdtempSync(join(tmpdir(), 'storeys-chrome-offline-'));
let server;
let chrome;

try {
  const port = await serve(root);
  const devtools = await launchChrome();
  const text = await runPage(devtools, port);
  console.log(text || '(offline test did not finish)');
  const synced = posts.some((body) => body.memo === 'latte');
  const lines = text.split('\n');
  const ok = text.includes('ready')
    && text.includes('shell ada')
    && text.includes('idb isolated')
    && text.includes('detail Coffee')
    && text.includes('queued')
    && text.includes('synced')
    && text.includes('shell cleared')
    && lines.includes('restart offline')
    && lines.includes('restart clear')
    && synced;
  if (!synced) console.error('server posts:', JSON.stringify(posts));
  process.exitCode = ok ? 0 : 1;
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  chrome?.kill('SIGKILL');
  if (server) await new Promise((resolve) => server.close(resolve));
  rmSync(profile, { recursive: true, force: true });
}

function serve(directory) {
  server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/receipts/' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(RECEIPTS));
      return;
    }
    if (url.pathname === '/api/receipts/1/' && req.method === 'POST') {
      readBody(req).then((body) => {
        posts.push(body);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      });
      return;
    }
    try {
      let pathname = decodeURIComponent(url.pathname);
      if (pathname.endsWith('/')) pathname += 'index.html';
      const file = normalize(join(directory, pathname));
      if (!file.startsWith(directory)) {
        res.writeHead(403);
        res.end();
        return;
      }
      const body = readFileSync(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}'));
      } catch (err) {
        reject(err);
      }
    });
  });
}

function launchChrome() {
  chrome = spawn('google-chrome', [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--disable-extensions',
    `--user-data-dir=${profile}`,
    '--remote-debugging-port=0',
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome did not open a DevTools port')), 15000);
    chrome.stderr.on('data', (buf) => {
      const match = String(buf).match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
      if (!match) return;
      clearTimeout(timer);
      resolve(match[1]);
    });
    chrome.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited before DevTools was ready (${code})`));
    });
  });
}

async function runPage(devtoolsPort, pagePort) {
  const pages = await fetch(`http://127.0.0.1:${devtoolsPort}/json`).then((res) => res.json());
  const page = pages.find((entry) => entry.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', () => reject(new Error('DevTools socket failed')));
  });
  let id = 0;
  const pending = new Map();
  const logs = [];
  ws.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.id && pending.has(message.id)) pending.get(message.id)(message.result);
    if (message.method === 'Runtime.consoleAPICalled') {
      logs.push(message.params.args.map((arg) => arg.value ?? arg.description).join(' '));
    }
    if (message.method === 'Runtime.exceptionThrown') {
      logs.push(`exception: ${message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text}`);
    }
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    pending.set(++id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result?.value;
  };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${pagePort}/example/offline.html` });

  let text = '';
  for (let i = 0; i < 80 && !text.includes('ready'); i += 1) {
    await sleep(250);
    text = await evaluate("document.getElementById('selftest')?.textContent || ''") || '';
  }
  if (!text.includes('ready')) return `${text}\n${logs.join('\n')}`;

  const shellNames = await evaluate('caches.keys()');
  if (!shellNames.includes('storeys-shell-v1:ada')) {
    return `${text}\nshell caches ${JSON.stringify(shellNames)}\n${logs.join('\n')}`;
  }
  const idb = await evaluate(identityMatrix);

  await send('Network.emulateNetworkConditions', {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  });
  await sleep(200);
  const detail = await evaluate(`(async () => {
    await window.__storeys.go('/receipts/1/');
    const title = document.querySelector('#main h1')?.textContent || '';
    const queued = await window.__storeys.post('/api/receipts/1/', { memo: 'latte' });
    const rows = await window.__storeys.get('/api/receipts/');
    const memo = rows.find((row) => row.id === 1)?.memo;
    const waiting = (await window.__storeys.queue()).length;
    document.getElementById('selftest').textContent += '\\ndetail ' + title + '\\nqueued ' + waiting + ' ' + memo + ' ' + queued.queued;
    return document.getElementById('selftest').textContent;
  })()`);
  text = detail || text;

  await send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  for (let i = 0; i < 40 && !posts.some((body) => body.memo === 'latte'); i += 1) {
    await sleep(200);
  }
  const synced = await evaluate(`(async () => {
    const { createShell } = await import('/storeys/offline/shell.js');
    const waiting = (await window.__storeys.queue()).length;
    const line = 'synced ' + waiting + ' online=' + window.__storeys.online();
    const meta = await caches.open('storeys-shell-meta');
    const persistedHit = await meta.match('https://storeys.local/active-identity');
    const persistedId = persistedHit ? await persistedHit.text() : '';
    let fetches = 0;
    const restarted = createShell({
      caches,
      fetchImpl: async () => {
        fetches += 1;
        throw new Error('offline');
      },
    });
    await restarted.start();
    const page = new URL('/example/offline.html', location.href).href;
    let restartOffline = 'restart offline failed';
    try {
      const hit = await restarted.handleFetch(new Request(page));
      if (persistedId === 'ada' && restarted.current() === 'ada' && hit.ok && fetches === 0) {
        restartOffline = 'restart offline';
      } else {
        restartOffline = 'restart offline failed ' + persistedId + ' ' + restarted.current() + ' ' + fetches + ' ' + hit.status;
      }
    } catch (err) {
      restartOffline = 'restart offline failed ' + err.message;
    }
    await window.__storeys.clear();
    const names = await caches.keys();
    const cleared = names.includes('storeys-shell-v1:ada') ? 'still-ada' : 'shell cleared';
    const after = createShell({
      caches,
      fetchImpl: async () => new Response('cleared-network', { status: 200 }),
    });
    await after.start();
    const afterBody = await (await after.handleFetch(new Request(page))).text();
    const restartClear = after.current() === '' && afterBody === 'cleared-network'
      ? 'restart clear'
      : 'restart clear failed ' + after.current() + ' ' + afterBody.slice(0, 40);
    document.getElementById('selftest').textContent += '\\n' + line + '\\n' + restartOffline + '\\n' + cleared + '\\n' + restartClear;
    return document.getElementById('selftest').textContent;
  })()`);
  if (logs.length) console.log(logs.join('\n'));
  ws.close();
  return `${synced || text}\nshell ada\n${idb}`;
}
