import { include, path } from '../storeys/conf/urls.js';
import { TemplateView } from '../storeys/views/generic.js';

export default [
  path('', TemplateView.asView({ templateName: 'app/index.html' }), 'home'),
  path('receipts/', include(() => import('./receipts/urls.js'), 'receipts')),
];
