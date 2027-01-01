// Receipts host stand-in. All-or-nothing batches, optional rejection of a later
// operation, and payee normalization. The real host still authorizes each write.

export function createReceiptsTransport({ receipts = [], lines = [], reject = null } = {}) {
  const state = {
    receipts: indexById(receipts),
    lines: indexById(lines),
    nextReceipt: maxId(receipts) + 1,
    nextLine: maxId(lines) + 1,
    reject,
    log: [],
  };

  async function fetchImpl(url, init = {}) {
    const method = String(init.method || 'GET').toUpperCase();
    const path = pathname(url);
    const body = parseBody(init.body);
    state.log.push({ method, path, body });
    try {
      if (method === 'GET') return json(200, read(state, path));
      if (method === 'POST' && path.endsWith('/batch/')) return json(200, applyBatch(state, body));
      if (method === 'POST') return json(201, create(state, path, body));
      if (method === 'PATCH' || method === 'PUT') return json(200, update(state, path, body));
      if (method === 'DELETE') {
        remove(state, path);
        return new Response(null, { status: 204 });
      }
      return json(405, { form: ['Method not allowed'] });
    } catch (err) {
      return json(err.status || 400, err.body || { form: [err.message] });
    }
  }

  fetchImpl.state = state;
  fetchImpl.log = state.log;
  fetchImpl.setReject = (next) => {
    state.reject = next;
  };
  return fetchImpl;
}

function applyBatch(state, operations) {
  if (!Array.isArray(operations)) {
    const error = new Error('Batch body must be an array');
    error.status = 400;
    throw error;
  }
  const snapshot = {
    receipts: cloneMap(state.receipts),
    lines: cloneMap(state.lines),
    nextReceipt: state.nextReceipt,
    nextLine: state.nextLine,
  };
  const results = [];
  try {
    operations.forEach((op, index) => {
      if (typeof state.reject === 'function') {
        const rejection = state.reject(op, index, operations);
        if (rejection) {
          const error = new Error('Batch rejected');
          error.status = 400;
          error.body = {
            form: rejection.form || null,
            results: operations.map((item, itemIndex) => ({
              index: itemIndex,
              method: item.method,
              url: item.url,
              status: itemIndex === index ? 400 : 200,
              data: itemIndex === index ? rejection : null,
            })),
          };
          throw error;
        }
      }
      results.push(applyOne(state, op, index));
    });
  } catch (err) {
    state.receipts = snapshot.receipts;
    state.lines = snapshot.lines;
    state.nextReceipt = snapshot.nextReceipt;
    state.nextLine = snapshot.nextLine;
    throw err;
  }
  return { results };
}

function applyOne(state, op, index) {
  const method = String(op.method || '').toUpperCase();
  const path = pathname(op.url);
  if (method === 'POST') return { index, method, url: op.url, status: 201, data: create(state, path, op.data) };
  if (method === 'PATCH' || method === 'PUT') {
    return { index, method, url: op.url, status: 200, data: update(state, path, op.data) };
  }
  if (method === 'DELETE') {
    const current = read(state, path);
    remove(state, path);
    return { index, method, url: op.url, status: 204, data: current };
  }
  const error = new Error(`Unsupported batch method ${method}`);
  error.status = 400;
  throw error;
}

function read(state, path) {
  const target = resolve(path);
  if (target.collection) return [...state[target.kind].values()].map(clone);
  const row = state[target.kind].get(String(target.pk));
  if (!row) {
    const error = new Error('Not found');
    error.status = 404;
    throw error;
  }
  return clone(row);
}

function create(state, path, body) {
  const target = resolve(path);
  const row = normalize(target.kind, { ...(body || {}) });
  if (row.id == null) row.id = target.kind === 'receipts' ? state.nextReceipt++ : state.nextLine++;
  state[target.kind].set(String(row.id), row);
  return clone(row);
}

function update(state, path, body) {
  const target = resolve(path);
  const current = state[target.kind].get(String(target.pk));
  if (!current) {
    const error = new Error('Not found');
    error.status = 404;
    throw error;
  }
  const row = normalize(target.kind, { ...current, ...(body || {}), id: current.id });
  state[target.kind].set(String(row.id), row);
  return clone(row);
}

function remove(state, path) {
  const target = resolve(path);
  if (!state[target.kind].delete(String(target.pk))) {
    const error = new Error('Not found');
    error.status = 404;
    throw error;
  }
}

function resolve(path) {
  const clean = pathname(path);
  const match = clean.match(/\/(receipts|lines)\/(?:(\d+)\/)?$/);
  if (!match) {
    const error = new Error(`Unknown path ${clean}`);
    error.status = 404;
    throw error;
  }
  return { kind: match[1], pk: match[2] || null, collection: !match[2] };
}

function normalize(kind, row) {
  const next = clone(row);
  if (kind === 'receipts' && typeof next.payee === 'string') {
    next.payee = next.payee.trim().replace(/\s+/g, ' ');
  }
  if (kind === 'lines' && next.account != null && next.account !== '') next.account = Number(next.account);
  return next;
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function parseBody(body) {
  if (body == null || body === '') return null;
  if (typeof body === 'string') return JSON.parse(body);
  return body;
}

function pathname(url) {
  const raw = String(url);
  const path = /^https?:\/\//i.test(raw) ? new URL(raw).pathname : raw.split('?')[0];
  return path.endsWith('/') ? path : `${path}/`;
}

function indexById(rows) {
  const map = new Map();
  for (const row of rows) map.set(String(row.id), clone(row));
  return map;
}

function cloneMap(map) {
  const next = new Map();
  for (const [key, value] of map.entries()) next.set(key, clone(value));
  return next;
}

function maxId(rows) {
  return rows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0);
}

function clone(value) {
  return value == null ? value : structuredClone(value);
}
