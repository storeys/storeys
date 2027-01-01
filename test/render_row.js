import { readFile } from 'node:fs/promises';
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

const receipt = {
  id: 1,
  title: 'Coffee',
  payee: 'Blue Bottle',
  amount: '4.50',
  month: '2026-11',
  lines: [
    { id: 11, account: 45, amount: '4.00' },
    { id: 12, account: 67, amount: '0.50' },
  ],
};

const html = await app.render('receipts/row.html', {
  receipt,
  occurrence: 'register',
  editing: false,
  splitsOpen: false,
  draft: { payee: 'Blue Bottle' },
  formId: 'receipt-1-register',
  csrf_token: 'tok123',
  request: {},
});
process.stdout.write(JSON.stringify(html));
