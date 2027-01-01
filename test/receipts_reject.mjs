// Headless Chrome: reject the second split, keep the draft, retry, and keep a second editor.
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
  '.css': 'text/css; charset=utf-8',
};

const profile = mkdtempSync(join(tmpdir(), 'storeys-reject-'));
let server;
let chrome;

try {
  const port = await serve(root);
  const devtools = await launchChrome();
  const result = await runDemo(devtools, port);
  writeFileSync(join(artifacts, 'receipts-reject.json'), JSON.stringify(result, null, 2));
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
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--disable-extensions', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank',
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
  const screenshot = async (name) => {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(artifacts, name), Buffer.from(shot.data, 'base64'));
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${pagePort}/example/index.html?reject=1` });
  await waitFor(evaluate, `document.querySelector('#main h1')?.textContent === 'Welcome'`);
  await evaluate(`document.querySelector('nav a[href="/receipts/"]').click()`);
  await waitFor(evaluate, `document.querySelector('[data-occurrence="register"][data-source="/api/receipts/1/"]')`);

  await evaluate(`document.querySelector('[data-occurrence="november"] a[href="/receipts/1/splits/"]').click()`);
  await waitFor(evaluate, `document.querySelector('[data-occurrence="november"] input[name="payee"]')`);
  await evaluate(`document.querySelector('[data-occurrence="november"] input[name="payee"]').value = 'November draft'`);

  await evaluate(`document.querySelector('[data-occurrence="register"] a[href="/receipts/1/splits/"]').click()`);
  await waitFor(evaluate, `document.querySelector('[data-occurrence="register"] input[name="payee"]')`);
  await evaluate(`
    (() => {
      const form = document.querySelector('[data-occurrence="register"] form[data-dataset]');
      form.querySelector('input[name="payee"]').value = '  Juniper   Foods ';
      const splits = [...form.querySelectorAll('fieldset[data-source^="/api/lines/"]')];
      splits[1].querySelector('input[name="account"]').value = '0';
      form.requestSubmit();
    })()
  `);
  await waitFor(evaluate, `document.querySelector('[data-occurrence="register"] [aria-invalid="true"]')`);
  await screenshot('receipts-rejected.png');

  const rejected = await evaluate(`({
    payeeDraft: document.querySelector('[data-occurrence="register"] input[name="payee"]')?.value,
    badAccount: document.querySelector('[data-occurrence="register"] fieldset[data-source="/api/lines/12/"] input[name="account"]')?.value,
    invalid: document.querySelector('[data-occurrence="register"] fieldset[data-source="/api/lines/12/"] input[name="account"]')?.getAttribute('aria-invalid'),
    error: document.querySelector('[data-occurrence="register"] .field-error')?.textContent || '',
    novemberDraft: document.querySelector('[data-occurrence="november"] input[name="payee"]')?.value,
    cleanPayee: document.querySelector('[data-occurrence="november"] .payee')?.textContent,
    cachedPayee: window.__receiptsTransport.state.receipts.get('1').payee,
    cachedLine: window.__receiptsTransport.state.lines.get('12').account,
    focused: document.activeElement?.name || '',
  })`);

  await evaluate(`window.__receiptsTransport.setReject(null)`);
  await evaluate(`
    (() => {
      const form = document.querySelector('[data-occurrence="register"] form[data-dataset]');
      form.querySelector('fieldset[data-source="/api/lines/12/"] input[name="account"]').value = '89';
      form.requestSubmit();
    })()
  `);
  await waitFor(evaluate, `
    document.querySelector('[data-occurrence="register"] .payee')?.textContent === 'Juniper Foods'
    && !document.querySelector('[data-occurrence="register"] form[data-dataset]')
  `);
  await screenshot('receipts-retry.png');

  const retried = await evaluate(`({
    registerPayee: document.querySelector('[data-occurrence="register"] .payee')?.textContent,
    novemberDraft: document.querySelector('[data-occurrence="november"] input[name="payee"]')?.value,
    novemberForm: !!document.querySelector('[data-occurrence="november"] form[data-dataset]'),
    cachedPayee: window.__receiptsTransport.state.receipts.get('1').payee,
    cachedLine: window.__receiptsTransport.state.lines.get('12').account,
    posts: window.__receiptsTransport.log.filter((row) => row.method === 'POST' && row.path.endsWith('/batch/')).length,
  })`);

  await evaluate(`document.querySelector('[data-occurrence="november"] [data-cancel]').click()`);
  await waitFor(evaluate, `!document.querySelector('[data-occurrence="november"] form[data-dataset]')`);
  const cancelled = await evaluate(`({
    novemberPayee: document.querySelector('[data-occurrence="november"] .payee')?.textContent,
  })`);

  const ok = rejected.payeeDraft.includes('Juniper')
    && rejected.badAccount === '0'
    && rejected.invalid === 'true'
    && /Unknown account/.test(rejected.error)
    && rejected.novemberDraft === 'November draft'
    && rejected.cachedPayee === 'Blue Bottle'
    && rejected.cachedLine === 67
    && retried.registerPayee === 'Juniper Foods'
    && retried.novemberDraft === 'November draft'
    && retried.novemberForm === true
    && retried.cachedPayee === 'Juniper Foods'
    && retried.cachedLine === 89
    && retried.posts === 2
    && cancelled.novemberPayee === 'Juniper Foods';

  ws.close();
  return { ok, rejected, retried, cancelled };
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
