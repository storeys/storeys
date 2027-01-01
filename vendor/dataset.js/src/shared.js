import { Dataset } from './dataset.js';
import { BatchError } from './errors.js';

export function rememberDataset(client, resource, options) {
  const key = slashResource(resource);
  if (!client._datasets.has(key)) {
    client._datasets.set(key, new Dataset(client, key, { pkField: options.pkField || client.pkField }));
  }
  return client._datasets.get(key);
}

export function normalizeOperations(operations) {
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new TypeError('batch needs a non-empty array of operations');
  }
  return operations.map((op, index) => {
    const method = String(op.method || '').toUpperCase();
    if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) {
      throw new TypeError(`batch operation ${index} needs POST, PATCH, PUT, or DELETE`);
    }
    if (!op.url) throw new TypeError(`batch operation ${index} needs a url`);
    return { method, url: String(op.url), data: op.data ?? null };
  });
}

export function commitBatch(client, ops, results) {
  const batch = { id: ++client._batchSeq, operations: ops, results };
  const pending = [];
  for (const result of results) {
    const dataset = datasetForUrl(client, result.url);
    if (!dataset) continue;
    if (result.method === 'POST') {
      const pk = dataset._pkOf(result.data);
      dataset._records.set(String(pk), clone(result.data));
      pending.push(() => dataset._emit('added', pk, clone(result.data), {
        batch,
        type: 'added',
        previous: null,
      }));
    } else if (result.method === 'DELETE') {
      const pk = result.data?.[dataset.pkField] ?? pkFromUrl(result.url);
      const previous = dataset.peek(pk);
      dataset._records.delete(String(pk));
      pending.push(() => dataset._emit('removed', pk, previous, {
        batch,
        type: 'removed',
        previous,
      }));
    } else {
      if (!isRecord(result.data, dataset.pkField)) {
        throw new TypeError(`batch ${result.method} ${result.url} needs a confirmed record`);
      }
      const pk = result.data[dataset.pkField];
      const previous = dataset.peek(pk);
      dataset._records.set(String(pk), clone(result.data));
      pending.push(() => dataset._emit('updated', pk, clone(result.data), {
        batch,
        type: 'updated',
        previous,
      }));
    }
  }
  for (const notify of pending) notify();
  return { batch: batch.id, results };
}

export function notifyError(client, ops, error) {
  const seen = new Set();
  for (const op of ops) {
    const dataset = datasetForUrl(client, op.url);
    if (!dataset || seen.has(dataset)) continue;
    seen.add(dataset);
    dataset._emitError(error);
  }
}

export function asBatchError(err, ops, results) {
  if (err instanceof BatchError) return err;
  return new BatchError(err?.message || 'Batch rejected', {
    status: err?.status ?? null,
    url: err?.url ?? null,
    method: err?.method ?? 'POST',
    body: err?.body ?? null,
    fields: err?.fields ?? null,
    form: err?.form ?? null,
    operations: ops,
    results,
  });
}

export function slashResource(resource) {
  const value = String(resource || '');
  if (!value) return '/';
  return value.endsWith('/') ? value : `${value}/`;
}

export function clone(value) {
  return value == null ? value : structuredClone(value);
}

export function isRecord(value, pkField = 'id') {
  return Boolean(
    value
    && typeof value === 'object'
    && !Array.isArray(value)
    && value[pkField] != null,
  );
}

export function writePayload(result, pkField = 'id') {
  if (isRecord(result?.data, pkField)) return result.data;
  if (isRecord(result, pkField) && !isWriteEnvelope(result)) return result;
  return null;
}

function isWriteEnvelope(result) {
  return result.method != null || result.index != null || (result.status != null && result.url != null);
}

export function coercePk(pk) {
  const numeric = Number(pk);
  return Number.isFinite(numeric) && String(numeric) === String(pk) ? numeric : pk;
}

function datasetForUrl(client, url) {
  const path = stripBase(url, client.baseURL);
  let best = null;
  for (const dataset of client._datasets.values()) {
    const resource = stripBase(dataset.resource, client.baseURL);
    if (path === resource || path.startsWith(resource)) {
      if (!best || resource.length > stripBase(best.resource, client.baseURL).length) best = dataset;
    }
  }
  if (best) return best;
  const resource = collectionFromUrl(path);
  return client.create_dataset(resource);
}

function stripBase(url, baseURL) {
  let path = String(url || '');
  if (/^https?:\/\//i.test(path)) path = new URL(path).pathname;
  if (baseURL && path.startsWith(baseURL)) path = path.slice(baseURL.length);
  return slashResource(path.replace(/^\//, ''));
}

function collectionFromUrl(path) {
  const parts = slashResource(path).split('/').filter(Boolean);
  if (parts.length === 0) return '/';
  if (parts.length === 1) return `${parts[0]}/`;
  return `${parts.slice(0, -1).join('/')}/`;
}

function pkFromUrl(url) {
  const parts = String(url).split('/').filter(Boolean);
  return coercePk(parts[parts.length - 1]);
}
