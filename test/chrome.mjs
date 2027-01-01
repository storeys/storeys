import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function launchChrome(profile, { timeout = 20000 } = {}) {
  return launchOnce(profile, timeout).catch(() => launchOnce(profile, timeout));
}

function launchOnce(profile, timeout) {
  const chrome = spawn('google-chrome', [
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
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      if (err) {
        chrome.kill('SIGKILL');
        reject(err);
      } else {
        resolve({ chrome, port: value });
      }
    };
    const timer = setTimeout(() => finish(new Error('Chrome did not open a DevTools port')), timeout);
    const poll = setInterval(() => {
      const port = readPort(profile);
      if (port) finish(null, port);
    }, 50);
    chrome.stderr.on('data', (buf) => {
      const match = String(buf).match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
      if (match) finish(null, match[1]);
    });
    chrome.on('exit', (code) => finish(new Error(`Chrome exited before DevTools was ready (${code})`)));
  });
}

function readPort(profile) {
  try {
    const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim();
    return /^\d+$/.test(port) ? port : null;
  } catch {
    return null;
  }
}
