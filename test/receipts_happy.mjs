// Headless Chrome happy path for storeys#7 criteria 1 and the success half of 2.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const artifacts = '/opt/cursor/artifacts';
mkdirSync(artifacts, { recursive: true });
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const profile = mkdtempSync(join(tmpdir(), 'storeys-receipts-'));
let server;
let chrome;

try {
  const port = await serve(root);
  const devtools = await launchChrome();
  const result = await runDemo(devtools, port);
  writeFileSync(join(artifacts, 'receipts-happy.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  const ok = result.ok;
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
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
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

async function runDemo(devtoolsPort, pagePort) {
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
      const details = message.params.exceptionDetails;
      logs.push(`exception: ${details.exception?.description || details.text}`);
    }
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    pending.set(++id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result?.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result?.result?.value;
  };
  const screenshot = async (name) => {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(artifacts, name), Buffer.from(shot.data, 'base64'));
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${pagePort}/example/index.html` });
  await waitFor(evaluate, `document.querySelector('#main h1')?.textContent === 'Welcome'`);
  await evaluate(`document.querySelector('#main a[href="/receipts/"], nav a[href="/receipts/"]').click()`);
  await waitFor(evaluate, `document.querySelector('[data-occurrence="register"][data-source="/api/receipts/1/"]')`);
  await screenshot('receipts-before.png');
  const historyBefore = await evaluate('history.length');
  const hrefBefore = await evaluate('location.href');

  await evaluate(`document.querySelector('[data-occurrence="register"][data-source="/api/receipts/1/"] a[href="/receipts/1/splits/"]').click()`);
  await waitFor(evaluate, `document.querySelector('[data-occurrence="register"] form[data-dataset] input[name="payee"]')`);
  await evaluate(`
    const form = document.querySelector('[data-occurrence="register"] form[data-dataset]');
    form.querySelector('input[name="payee"]').value = '  Juniper   Foods ';
    const splits = [...form.querySelectorAll('fieldset[data-source^="/api/lines/"]')];
    splits[1].querySelector('input[name="account"]').value = '89';
  `);
  await screenshot('receipts-editing.png');
  await evaluate(`document.querySelector('[data-occurrence="register"] form[data-dataset]').requestSubmit()`);
  await waitFor(evaluate, `
    [...document.querySelectorAll('[data-source="/api/receipts/1/"] .payee')]
      .every((node) => node.textContent.includes('Juniper Foods'))
  `);
  await evaluate(`
    const search = document.getElementById('payee-search');
    search.value = 'Juniper';
    search.dispatchEvent(new Event('input', { bubbles: true }));
  `);
  await screenshot('receipts-after-save.png');

  const snapshot = await evaluate(`({
    href: location.href,
    history: history.length,
    payees: [...document.querySelectorAll('[data-source="/api/receipts/1/"] .payee')].map((n) => n.textContent),
    splits: [...document.querySelectorAll('[data-source="/api/receipts/1/"] .splits')].map((n) => n.textContent),
    search: document.getElementById('search-hit')?.textContent || '',
    editors: document.querySelectorAll('form[data-dataset]').length,
    payload: window.__storeysLastBatch || null,
    log: (window.__receiptsTransport?.log || []).filter((row) => row.method === 'POST'),
    line11: window.__receiptsTransport?.state.lines.get('11'),
    line12: window.__receiptsTransport?.state.lines.get('12'),
    receipt: window.__receiptsTransport?.state.receipts.get('1'),
  })`);

  const payload = snapshot.payload || snapshot.log.find((row) => row.path.endsWith('/batch/'))?.body || null;
  const ok = snapshot.payees.length === 2
    && snapshot.payees.every((payee) => payee === 'Juniper Foods')
    && snapshot.splits.length === 2
    && snapshot.splits.every((text) => text.includes('89') && text.includes('45'))
    && snapshot.receipt?.payee === 'Juniper Foods'
    && snapshot.line12?.account === 89
    && snapshot.line11?.account === 45
    && Array.isArray(payload)
    && payload.length === 2
    && payload.every((op) => op.method === 'PATCH')
    && payload.some((op) => String(op.url).includes('/receipts/1/') && op.data.payee)
    && payload.some((op) => String(op.url).includes('/lines/12/') && Number(op.data.account) === 89)
    && !payload.some((op) => String(op.url).includes('/lines/11/'))
    && snapshot.search.includes('Juniper Foods')
    && snapshot.editors === 0
    && snapshot.href === hrefBefore
    && snapshot.history === historyBefore;

  ws.close();
  return { ok, hrefBefore, historyBefore, payload, snapshot, logs };
}

async function waitFor(evaluate, expression, timeout = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await evaluate(`!!(${expression})`)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const html = await evaluate('document.body?.innerText || ""');
  throw new Error(`timed out waiting for ${expression}\n${html}`);
}
