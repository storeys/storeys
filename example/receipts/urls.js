import { path, re_path } from '../../storeys/conf/urls.js';
import { loginRequired } from '../../storeys/contrib/auth.js';
import * as views from './views.js';

export const appName = 'receipts';

export default [
  path('', views.list, 'list'),
  path('<int:pk>/', loginRequired(views.detail), 'detail'),
  re_path('^by-month/(?P<year>[0-9]{4})-(?P<month>[0-9]{2})/$', views.list, 'by-month'),
];
