import { configure } from '../storeys/conf/settings.js';
import { sessionUser } from '../storeys/contrib/auth.js';
import { MemoryData } from '../storeys/data/client.js';
import { MemoryClient, RESTfulClient } from '../vendor/dataset.js/src/index.js';
import hashes from './hashes.js';
import { createReceiptsTransport } from './receipts/transport.js';
import { bindFragments, cancelDraft, fragmentContext } from './receipts/views.js';
import urlpatterns from './urls.js';

export const RECEIPTS = [
  { id: 1, title: 'Coffee', payee: 'Blue Bottle', amount: '4.50', month: '2026-11' },
  { id: 2, title: 'Paper', payee: 'Office Depot', amount: '12.00', month: '2026-10' },
];

export const LINES = [
  { id: 11, receipt: 1, account: 45, amount: '4.00' },
  { id: 12, receipt: 1, account: 67, amount: '0.50' },
  { id: 21, receipt: 2, account: 20, amount: '12.00' },
];

export const transport = createReceiptsTransport({ receipts: RECEIPTS, lines: LINES });

export default configure({
  INSTALLED_APPS: ['app', 'receipts'],
  ROOT_URLCONF: urlpatterns,
  ROOT_HASHCONF: hashes,
  MIDDLEWARE: [sessionUser],
  LOGIN_URL: '/accounts/login/',
  STATIC_URL: '/static/',
  data: new MemoryData({
    '/api/receipts/': RECEIPTS,
  }),
  client: new RESTfulClient({
    baseURL: '/api/',
    batchURL: 'batch/',
    fetchImpl: transport,
  }),
  editors: new MemoryClient(),
  fragmentDatasets: ['receipts/', 'lines/'],
  fragmentContext,
  bindFragments,
  cancelDraft,
  transport,
});
