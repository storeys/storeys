// Headless Chrome: add/remove a split, and a payee change that drops filter membership.
import { createServer } from 'node:http';
import { launchChrome as startChrome } from './chrome.mjs';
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
  '.css': 'text/css; charset=utf-8',
};

const profile = mkdtempSync(join(tmpdir(), 'storeys-collection-'));
let server;
let chrome;

try {
  const port = await serve(root);
  const devtools = await launchChrome();
  const result = await runDemo(devtools, port);
  writeFileSync(join(artifacts, 'receipts-collection.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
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

async function launchChrome() {
  const started = await startChrome(profile);
  chrome = started.chrome;
  return started.port;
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
  ws.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.id && pending.has(message.id)) pending.get(message.id)(message.result);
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

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${pagePort}/example/index.html` });
  await waitFor(evaluate, `document.querySelector('#main h1')?.textContent === 'Welcome'`);
  await evaluate(`document.querySelector('nav a[href="/receipts/"]').click()`);
  await waitFor(evaluate, `document.querySelector('[data-occurrence="register"][data-source="/api/receipts/1/"] a[href="/receipts/1/splits/"]')`);

  await evaluate(`document.querySelector('[data-occurrence="register"][data-source="/api/receipts/1/"] a[href="/receipts/1/splits/"]').click()`);
  await waitFor(evaluate, `document.querySelector('[data-occurrence="register"][data-source="/api/receipts/1/"] a[href="/receipts/1/lines/add/"]')`);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const stayedOpen = await evaluate(`!!document.querySelector('[data-occurrence="register"][data-source="/api/receipts/1/"] a[href="/receipts/1/lines/add/"]')`);
  if (!stayedOpen) throw new Error('the first Splits click did not keep the editor open');
  await evaluate(`document.querySelector('[data-occurrence="register"] a[href="/receipts/1/lines/add/"]').click()`);
  await waitFor(evaluate, `document.querySelector('[data-occurrence="register"]')?.getAttribute('data-depends')?.split(/\\s+/).filter(Boolean).length === 3 && document.querySelector('[data-occurrence="november"]')?.getAttribute('data-depends')?.split(/\\s+/).filter(Boolean).length === 3`);

  const added = await evaluate(`({
    depends: document.querySelector('[data-occurrence="register"]').getAttribute('data-depends'),
    novemberDepends: document.querySelector('[data-occurrence="november"]').getAttribute('data-depends'),
    registerSplits: document.querySelector('[data-occurrence="register"] .splits').textContent,
    novemberSplits: document.querySelector('[data-occurrence="november"] .splits').textContent,
    lineCount: window.__receiptsTransport.state.lines.size,
  })`);

  const newId = [...Array(added.lineCount).keys()].map((_, i) => i).length; // placeholder
  const newest = await evaluate(`Math.max(...[...window.__receiptsTransport.state.lines.keys()].map(Number))`);
  await evaluate(`document.querySelector('[data-occurrence="register"] a[href="/receipts/lines/${newest}/remove/"]').click()`);
  await waitFor(evaluate, `document.querySelector('[data-occurrence="register"]')?.getAttribute('data-depends')?.split(/\\s+/).filter(Boolean).length === 2 && document.querySelector('[data-occurrence="november"]')?.getAttribute('data-depends')?.split(/\\s+/).filter(Boolean).length === 2`);

  const removed = await evaluate(`({
    depends: document.querySelector('[data-occurrence="register"]').getAttribute('data-depends'),
    registerSplits: document.querySelector('[data-occurrence="register"] .splits').textContent,
    hasNew: window.__receiptsTransport.state.lines.has(String(${newest})),
  })`);

  await evaluate(`
    (() => {
      const form = document.querySelector('[data-occurrence="register"] form[data-dataset]');
      form.querySelector('input[name="payee"]').value = 'Juniper Foods';
      form.requestSubmit();
    })()
  `);
  await waitFor(evaluate, `!document.querySelector('[data-occurrence="payee"][data-source="/api/receipts/1/"]')`);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(artifacts, 'receipts-collection.png'), Buffer.from(shot.data, 'base64'));

  const moved = await evaluate(`({
    payeeFilter: [...document.querySelectorAll('[data-occurrence="payee"] .payee')].map((n) => n.textContent),
    novemberPayee: document.querySelector('[data-occurrence="november"] .payee')?.textContent,
    registerPayee: document.querySelector('[data-occurrence="register"][data-source="/api/receipts/1/"] .payee')?.textContent,
    novemberTotal: document.querySelector('[data-occurrence="november-list"] .total')?.textContent,
    registerTotal: document.querySelector('[data-occurrence="register-list"] .total')?.textContent,
  })`);

  const ok = added.depends.split(/\s+/).filter(Boolean).length === 3
    && added.novemberDepends.split(/\s+/).filter(Boolean).length === 3
    && added.registerSplits.split(',').length === 3
    && added.novemberSplits.split(',').length === 3
    && removed.depends.split(/\s+/).filter(Boolean).length === 2
    && removed.hasNew === false
    && moved.payeeFilter.length === 0
    && moved.novemberPayee === 'Juniper Foods'
    && moved.registerPayee === 'Juniper Foods'
    && /4\.50/.test(moved.novemberTotal || '')
    && /16\.50/.test(moved.registerTotal || '');

  ws.close();
  return { ok, added, removed, moved, newest };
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
