// Print the example pages as JSON for test/jinja_parity.py.
import { readFile } from 'node:fs/promises';
import { HttpRequest } from '../storeys/http.js';
import { Storeys } from '../storeys/index.js';
import settings from '../example/settings.js';

const app = await new Storeys(
  { ...settings, fetchUser: async () => ({ isAuthenticated: true }) },
  {
    appRoot: new URL('../example/', import.meta.url).pathname,
    readSource: (file) => readFile(file, 'utf8'),
    csrfToken: () => 'tok123',
  },
).start();

const out = {};
for (const path of ['/', '/receipts/', '/receipts/1/']) {
  out[path] = (await app.handle(new HttpRequest({ path }))).content;
}
process.stdout.write(JSON.stringify(out));
