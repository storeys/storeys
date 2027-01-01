// REST client. Pass fetchImpl to stand in for the host. batchURL defaults to
// batch/ under baseURL. A batch is one POST, not a series of independent writes.

import { BatchError, DatasetError } from './errors.js';
import {
  asBatchError,
  commitBatch,
  normalizeOperations,
  notifyError,
  rememberDataset,
  slashResource,
} from './shared.js';

export class RESTfulClient {
  constructor({
    baseURL = '/',
    batchURL = null,
    pkField = 'id',
    fetchImpl = globalThis.fetch,
    headers = {},
    credentials = 'same-origin',
  } = {}) {
    this.baseURL = baseURL;
    this.batchURL = batchURL;
    this.pkField = pkField;
    this.fetchImpl = fetchImpl;
    this.headers = headers;
    this.credentials = credentials;
    this._datasets = new Map();
    this._batchSeq = 0;
  }

  create_dataset(resource, options = {}) {
    return rememberDataset(this, resource, options);
  }

  async batch(operations) {
    const ops = normalizeOperations(operations);
    const url = this._batchUrl();
    let payload;
    try {
      payload = await this._send('POST', url, ops);
    } catch (err) {
      const error = asBatchError(err, ops, err.results || []);
      notifyError(this, ops, error);
      throw error;
    }
    const results = Array.isArray(payload?.results) ? payload.results : payload;
    if (!Array.isArray(results) || results.length !== ops.length) {
      const error = new BatchError('Batch response did not list every operation', {
        url,
        method: 'POST',
        operations: ops,
        body: payload,
      });
      notifyError(this, ops, error);
      throw error;
    }
    const normalized = results.map((result, index) => ({
      index,
      method: ops[index].method,
      url: ops[index].url,
      data: result.data ?? result,
      status: result.status ?? 200,
    }));
    return commitBatch(this, ops, normalized);
  }

  async _browse(dataset, filters) {
    const url = withQuery(dataset.urlFor(), filters);
    const payload = await this._send('GET', url);
    return listFromPayload(payload);
  }

  async _read(dataset, pk) {
    return this._send('GET', dataset.urlFor(pk));
  }

  async _create(dataset, data) {
    return this._send('POST', dataset.urlFor(), data);
  }

  async _update(dataset, pk, data) {
    return this._send('PATCH', dataset.urlFor(pk), data);
  }

  async _remove(dataset, pk) {
    await this._send('DELETE', dataset.urlFor(pk));
  }

  _urlFor(resource, pk) {
    const base = joinUrl(this.baseURL, slashResource(resource));
    return pk == null ? base : `${base}${pk}/`;
  }

  _batchUrl() {
    if (this.batchURL) return joinUrl(this.baseURL, this.batchURL);
    return joinUrl(this.baseURL, 'batch/');
  }

  async _send(method, url, body = null) {
    const headers = new Headers(this.headers);
    const init = { method, credentials: this.credentials, headers };
    if (body != null && method !== 'GET' && method !== 'HEAD') {
      if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
      init.body = JSON.stringify(body);
    }
    const response = await this.fetchImpl.call(globalThis, url, init);
    const payload = await readPayload(response);
    if (!response.ok) {
      throw new DatasetError(`HTTP ${response.status} for ${url}`, {
        status: response.status,
        url,
        method,
        body: payload,
        fields: payload?.fields ?? payload,
        form: payload?.form ?? payload?.non_field_errors ?? null,
        results: payload?.results,
        operations: payload?.operations,
      });
    }
    if (response.status === 204) return null;
    return payload;
  }
}

function listFromPayload(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.results)) return payload.results;
  if (Array.isArray(payload?.items)) return payload.items;
  throw new DatasetError('Browse response was not a list', { body: payload });
}

async function readPayload(response) {
  if (response.status === 204) return null;
  const type = response.headers.get('content-type') || '';
  if (type.includes('json')) return response.json();
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function withQuery(url, filters) {
  if (!filters || typeof filters !== 'object' || typeof filters === 'function') return url;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (key === 'urlsearch') return `${url}?${value}`;
    params.set(key, value);
  }
  const query = params.toString();
  return query ? `${url}?${query}` : url;
}

function joinUrl(base, path) {
  if (/^https?:\/\//i.test(path)) return path;
  const left = String(base || '/');
  const right = String(path || '');
  if (right.startsWith('/')) {
    if (/^https?:\/\//i.test(left)) return new URL(right, left).href;
    return right;
  }
  return `${left.replace(/\/?$/, '/')}${right.replace(/^\//, '')}`;
}
