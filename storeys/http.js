// Request and response objects shaped like Django's, so a view reads the same
// way it would on the server. Nothing here grants permission: `request.user`
// is whoever the project says the user is, and the server still has to enforce it.

export class HttpRequest {
  constructor({ method = 'GET', path = '/', query = '', hash = '', body = null, headers = {} } = {}) {
    this.method = method.toUpperCase();
    this.path = path;
    this.hash = String(hash || '').replace(/^#/, '');
    this.GET = new URLSearchParams(query);
    this.POST = _asParams(body);
    this.headers = new Headers(headers);
    this.user = null;
    this.resolverMatch = null;
    this.occurrence = null;
    this.groups = null;
    this.submitter = null;
  }

  get isFragment() {
    return this.headers.has('X-Storeys-Target');
  }
}

export class HttpResponse {
  constructor(content = '', { status = 200, headers = {}, target = null } = {}) {
    this.content = content;
    this.status = status;
    this.headers = new Headers(headers);
    this.target = target;
    // True when no URL pattern matched. The browser layer may then leave the
    // URL to the server. A view that raises Http404 does not set this.
    this.unresolved = false;
  }
}

export class HttpResponseRedirect extends HttpResponse {
  constructor(location, status = 302) {
    super('', { status, headers: { Location: location } });
  }

  get location() {
    return this.headers.get('Location');
  }
}

export class Http404 extends Error {
  constructor(message = 'Not found') {
    super(message);
    this.name = 'Http404';
  }
}

export class PermissionDenied extends Error {
  constructor(message = 'Forbidden') {
    super(message);
    this.name = 'PermissionDenied';
  }
}

export function redirect(location, status = 302) {
  return new HttpResponseRedirect(location, status);
}

function _asParams(body) {
  if (body instanceof URLSearchParams || (typeof FormData !== 'undefined' && body instanceof FormData)) {
    return body;
  }
  return new URLSearchParams(body || '');
}
