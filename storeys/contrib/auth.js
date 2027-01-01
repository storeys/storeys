// loginRequired is the client-side twin of django.contrib.auth.decorators.login_required.
// It only changes what the browser shows. The server still has to refuse the data:
// request.user is advisory, and a hidden link is not a permission.

import { HttpResponseRedirect } from '../http.js';

export function loginRequired(view) {
  return async function loginRequiredView(request, kwargs, ctx) {
    if (!request.user?.isAuthenticated) {
      const field = ctx.settings.REDIRECT_FIELD_NAME || 'next';
      const next = encodeURIComponent(_nextUrl(request));
      const login = ctx.settings.LOGIN_URL || '/accounts/login/';
      const joiner = login.includes('?') ? '&' : '?';
      return new HttpResponseRedirect(`${login}${joiner}${field}=${next}`);
    }
    if (typeof view === 'function') return view(request, kwargs, ctx);
    return view.dispatch(request, kwargs, ctx);
  };
}

// Asks settings.fetchUser who is signed in (a session cookie, typically) and
// stores the answer on the request. A missing user is anonymous. This is not
// an authorization check.
export function sessionUser(getResponse, ctx) {
  return async function sessionUserMiddleware(request) {
    const load = ctx.settings.fetchUser;
    const loaded = typeof load === 'function' ? await load(request) : null;
    request.user = loaded && typeof loaded === 'object' ? loaded : { isAuthenticated: false };
    if (request.user.isAuthenticated !== true) request.user.isAuthenticated = false;
    return getResponse(request);
  };
}

export function readCsrfCookie(name = 'csrftoken', cookieSource = globalThis.document) {
  const cookie = typeof cookieSource === 'string' ? cookieSource : cookieSource?.cookie || '';
  if (!cookie) return '';
  for (const part of cookie.split(';')) {
    const text = part.trim();
    const eq = text.indexOf('=');
    if (eq === -1) continue;
    if (text.slice(0, eq) === name) return decodeURIComponent(text.slice(eq + 1));
  }
  return '';
}

function _nextUrl(request) {
  const query = request.GET?.toString?.() || '';
  const path = query ? `${request.path}?${query}` : request.path;
  if (!request.hash) return path;
  return `${path}#${String(request.hash).replace(/^#/, '')}`;
}
