// Fragment routes. These match location.hash (without the '#'), not the path.
// `path('note/<int:pk>/')` is the URL `#note/1/`. The view sets `target` so the
// swap stays in that element. data-target on an ordinary link is separate.
import { path } from '../storeys/conf/urls.js';
import { note } from './receipts/views.js';

export default [
  path('note/<int:pk>/', note, 'note'),
];
