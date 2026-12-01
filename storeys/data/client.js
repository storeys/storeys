// A small fetch wrapper for views. Swap it for MemoryData when there is no API,
// or pass it as OfflineData's transport when reads and writes must survive
// offline. A 403 or 404 from the server becomes PermissionDenied or Http404. The client
// does not decide that the call was allowed; it only reports what the server said.

import { Http404, PermissionDenied } from '../http.js';

export class RequestError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'RequestError';
  }
}

export class NetworkError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'NetworkError';
  }
}

export function isRequestError(err) {
  return err instanceof RequestError || err?.name === 'RequestError';
}

export function isNetworkFailure(err) {
  return err instanceof NetworkError || err?.name === 'NetworkError';
}

export class DataClient {
  constructor({
    fetchImpl = globalThis.fetch,
    baseUrl = '',
    csrfToken = () => '',
    csrfHeader = 'X-CSRFToken',
    credentials = 'same-origin',
    headers = {},
  } = {}) {
    this.fetchImpl = fetchImpl;
    this.baseUrl = baseUrl;
    this.csrfToken = csrfToken;
    this.csrfHeader = csrfHeader;
    this.credentials = credentials;
    this.headers = headers;
  }

  get(path, options) {
    return this.request(path, { ...options, method: 'GET' });
  }

  post(path, body, options) {
    return this.request(path, { ...options, method: 'POST', body });
  }

  build(path, { method = 'GET', body = null, headers = {}, signal } = {}) {
    try {
      const upper = String(method || 'GET').toUpperCase();
      const url = this._url(path);
      const headerList = this._headers(upper, headers);
      let payload;
      if (body != null && upper !== 'GET' && upper !== 'HEAD') {
        payload = this._body(body, headerList);
      }
      const init = { method: upper, credentials: this.credentials, headers: headerList };
      if (payload != null) init.body = payload;
      if (signal) init.signal = signal;
      return { url, init };
    } catch (err) {
      throw new RequestError(err?.message || 'Could not build the request', { cause: err });
    }
  }

  async request(path, options = {}) {
    const { url, init } = this.build(path, options);
    let response;
    try {
      response = await this.fetchImpl.call(globalThis, url, init);
    } catch (err) {
      if (_isAbort(err)) throw err;
      throw new NetworkError(err?.message || 'Network request failed', { cause: err });
    }
    if (response.status === 404) throw new Http404(path);
    if (response.status === 403) throw new PermissionDenied(path);
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status} for ${path}`);
      error.status = response.status;
      throw error;
    }
    if (response.status === 204) return null;
    const type = response.headers.get('content-type') || '';
    if (type.includes('json')) return response.json();
    return response.text();
  }

  _url(path) {
    if (/^https?:\/\//i.test(path)) return new URL(path).href;
    if (!this.baseUrl) return path;
    return `${this.baseUrl.replace(/\/$/, '')}/${String(path).replace(/^\//, '')}`;
  }

  _headers(method, extra) {
    const headers = new Headers(this.headers);
    for (const [key, value] of new Headers(extra).entries()) headers.set(key, value);
    const unsafe = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
    if (unsafe && !headers.has(this.csrfHeader)) {
      const token = this.csrfToken() || '';
      if (token) headers.set(this.csrfHeader, token);
    }
    return headers;
  }

  _body(body, headers) {
    if (typeof body === 'string' || body instanceof URLSearchParams) return body;
    if (typeof FormData !== 'undefined' && body instanceof FormData) return body;
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    return JSON.stringify(body);
  }
}

// In-memory stand-in for the example and for tests. Reads clone the stored
// value. Writes throw: a write has to go to the server, which is the authority.
export class MemoryData {
  constructor(resources = {}) {
    this.resources = resources;
  }

  get(path) {
    return this.request(path, { method: 'GET' });
  }

  post(path, body) {
    return this.request(path, { method: 'POST', body });
  }

  async request(path, { method = 'GET' } = {}) {
    const upper = method.toUpperCase();
    if (upper !== 'GET' && upper !== 'HEAD') {
      throw new Error('MemoryData serves reads only; send writes to the server');
    }
    if (!Object.prototype.hasOwnProperty.call(this.resources, path)) throw new Http404(path);
    const value = this.resources[path];
    const result = typeof value === 'function' ? await value(path) : value;
    return structuredClone(result);
  }
}

function _isAbort(err) {
  return err?.name === 'AbortError' || err?.name === 'TimeoutError';
}
