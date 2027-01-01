import { configure } from '../storeys/conf/settings.js';
import { sessionUser } from '../storeys/contrib/auth.js';
import { MemoryData } from '../storeys/data/client.js';
import hashes from './hashes.js';
import urlpatterns from './urls.js';

const RECEIPTS = [
  { id: 1, title: 'Coffee', amount: '4.50', month: '2026-11' },
  { id: 2, title: 'Paper', amount: '12.00', month: '2026-10' },
];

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
});
