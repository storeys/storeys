// Headless Chrome smoke test of example/index.html. Starts its own static
// server, so it does not need `npm run serve`.
//
//   node test/browser_check.mjs
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
};

const profile = mkdtempSync(join(tmpdir(), 'storeys-chrome-'));
let server;
let chrome;

try {
  const port = await serve(root);
  const devtools = await launchChrome();
  const text = await runPage(devtools, port);
  console.log(text || '(self-test did not finish)');
  const ok = text.includes('detail /receipts/1/ h1=Coffee')
    && text.includes('hash #note/1/ note=Note for Coffee')
    && text.includes('back-note /receipts/1/ note=')
    && text.includes('forward #note/1/ note=Note for Coffee')
    && text.includes('back /receipts/ items=2');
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
      const details = message.params.exceptionDetails;
      logs.push(`exception: ${details.exception?.description || details.text}`);
    }
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    pending.set(++id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${pagePort}/example/index.html?selftest=1` });
  let text = '';
  for (let i = 0; i < 50 && !text.includes('back /receipts/'); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    const result = await send('Runtime.evaluate', {
      expression: "document.getElementById('selftest')?.textContent || ''",
    });
    text = result?.result?.value || '';
  }
  if (logs.length) console.log(logs.join('\n'));
  ws.close();
  return text;
}
