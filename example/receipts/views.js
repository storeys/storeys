// Views render. They do not decide who may see a receipt. The data client
// either returns the rows the server already allowed, or (in this example)
// a memory stand-in of that response.
import { Http404, HttpResponse } from '../../storeys/http.js';
import { TemplateView } from '../../storeys/views/generic.js';
import { applyErrors, changedOperations, originalsFromGroups, pkFromSource } from '../../storeys/forms.js';

class ReceiptList extends TemplateView {
  templateName = 'receipts/list.html';
  target = '#main';

  async getContextData(request, { year, month }, ctx) {
    const receipts = await loadReceipts(ctx);
    const shown = year ? receipts.filter((row) => row.month === `${year}-${month}`) : receipts;
    return {
      receipts: shown,
      monthView: Boolean(year),
      november: withOccurrence(receipts.filter((row) => row.month === '2026-11'), 'november'),
      blueBottle: withOccurrence(receipts.filter((row) => row.payee === 'Blue Bottle'), 'payee'),
    };
  }
}

class ReceiptDetail extends TemplateView {
  templateName = 'receipts/detail.html';
  target = '#main';

  async getContextData(request, { pk }, ctx) {
    const receipts = await ctx.data.get('/api/receipts/');
    const receipt = receipts.find((row) => row.id === pk);
    if (!receipt) throw new Http404();
    return { receipt };
  }
}

class ReceiptNote extends TemplateView {
  templateName = 'receipts/note.html';
  target = '#note';

  async getContextData(request, { pk }, ctx) {
    const receipts = await ctx.data.get('/api/receipts/');
    const receipt = receipts.find((row) => row.id === pk);
    if (!receipt) throw new Http404();
    return { receipt };
  }
}

export const list = ReceiptList.asView();
export const detail = ReceiptDetail.asView();
export const note = ReceiptNote.asView();

export async function edit(request, { pk }, ctx) {
  await openEditor(ctx, request, pk, { splits: false });
  return new HttpResponse('', { status: 204 });
}

export async function splits(request, { pk }, ctx) {
  await openEditor(ctx, request, pk, { splits: true });
  return new HttpResponse('', { status: 204 });
}

export async function addLine(request, { pk }, ctx) {
  const lines = ctx.client.create_dataset('lines/');
  await ctx.client.batch([
    { method: 'POST', url: lines.urlFor(), data: { receipt: pk, account: 0, amount: '0.00' } },
  ]);
  return new HttpResponse('', { status: 204 });
}

export async function removeLine(request, { pk }, ctx) {
  const lines = ctx.client.create_dataset('lines/');
  await ctx.client.batch([
    { method: 'DELETE', url: lines.urlFor(pk), data: null },
  ]);
  return new HttpResponse('', { status: 204 });
}

export async function save(request, kwargs, ctx) {
  const groups = request.groups || [];
  const receipts = ctx.client.create_dataset('receipts/');
  const lines = ctx.client.create_dataset('lines/');
  const originals = originalsFromGroups(groups, (source) => readOriginal(source, receipts, lines));
  const operations = changedOperations(groups, originals);
  const occurrence = occurrenceOf(request);
  let committed = false;
  try {
    if (operations.length) {
      const result = await ctx.client.batch(operations);
      if (typeof globalThis !== 'undefined') globalThis.__storeysLastBatch = operations;
      void result;
    }
    committed = true;
    await closeEditor(ctx, occurrence);
    if (ctx.fragments) {
      if (typeof globalThis !== 'undefined' && globalThis.__storeysFailRefresh) {
        throw new Error('Refresh failed after commit');
      }
      for (const op of operations) ctx.fragments.invalidate(op.url);
      if (occurrence?.source) ctx.fragments.invalidate(occurrence.source);
      await ctx.fragments.flush();
    }
    return new HttpResponse('', { status: 204 });
  } catch (err) {
    if (committed) {
      const note = document.createElement('p');
      note.className = 'refresh-error';
      note.textContent = 'Saved. The page could not refresh. Reload to see the confirmed values.';
      document.querySelector('#main')?.prepend(note);
      return new HttpResponse('', { status: 204 });
    }
    await keepDraft(ctx, occurrence, groups, err);
    if (ctx.fragments && occurrence?.node) {
      const next = await ctx.fragments.refresh(occurrence.node);
      applyErrors(next.querySelector('form') || next, err);
    }
    return new HttpResponse('', { status: 204 });
  }
}

// Lines are a second resource. Their URL is not on the receipt row until that
// row refreshes, so add and remove invalidate the parent receipt and the lists.
export function bindFragments(fragments, ctx) {
  const receipts = ctx.client.create_dataset('receipts/');
  const lines = ctx.client.create_dataset('lines/');
  const parentOf = (record, event) => record?.receipt ?? event?.previous?.receipt;
  for (const type of ['added', 'removed']) {
    fragments.hold(lines.bind(type, (pk, record, event) => {
      const receipt = parentOf(record, event);
      if (receipt != null) fragments.invalidate(receipts.urlFor(receipt), event);
      fragments.invalidate(receipts.urlFor(), event);
    }));
    fragments.hold(receipts.bind(type, (pk, record, event) => {
      fragments.invalidate(receipts.urlFor(), event);
    }));
  }
  fragments.hold(receipts.bind('updated', (pk, record, event) => {
    if (event?.previous && (event.previous.payee !== record?.payee || event.previous.month !== record?.month)) {
      fragments.invalidate(receipts.urlFor(), event);
    }
  }));
}

export async function fragmentContext(node, ctx) {
  const source = node.getAttribute('data-source');
  const occurrence = node.getAttribute('data-occurrence') || '';
  const pk = pkFromSource(source);
  const receipts = ctx.client.create_dataset('receipts/');
  const lines = ctx.client.create_dataset('lines/');
  await receipts.browse();
  await lines.browse();
  if (pk == null) {
    const rows = receipts.cached().map((receipt) => ({
      ...receipt,
      lines: lines.cached().filter((line) => line.receipt === receipt.id),
    }));
    const filter = node.getAttribute('data-filter') || '';
    const shown = filter === 'november'
      ? rows.filter((row) => row.month === '2026-11')
      : filter === 'blue-bottle'
        ? rows.filter((row) => row.payee === 'Blue Bottle')
        : rows;
    const total = shown.reduce((sum, row) => sum + Number(row.amount || 0), 0).toFixed(2);
    const rowOccurrence = filter === 'november' ? 'november' : filter === 'blue-bottle' ? 'payee' : 'register';
    return { receipts: withOccurrence(shown, rowOccurrence), occurrence, filter, total };
  }
  const receipt = receipts.peek(pk) || await receipts.read(pk);
  const receiptLines = lines.cached().filter((line) => line.receipt === receipt.id);
  const editor = editorFor(ctx, occurrence, receipt.id);
  const draft = editor?.draft || draftFrom(receipt, receiptLines);
  const shownLines = receiptLines.map((line) => ({
    ...line,
    account: draft[`account-${line.id}`] ?? line.account,
    amount: draft[`amount-${line.id}`] ?? line.amount,
  }));
  return {
    receipt: { ...receipt, lines: shownLines },
    lines: shownLines,
    occurrence,
    editing: !!editor,
    splitsOpen: !!editor?.splits,
    draft,
    formId: `receipt-${receipt.id}-${occurrence || 'view'}`,
    depends: receiptLines.map((line) => lines.urlFor(line.id)).join(' '),
  };
}

export async function cancelDraft(occurrence, ctx) {
  await closeEditor(ctx, occurrence);
}

async function loadReceipts(ctx) {
  const receipts = ctx.client.create_dataset('receipts/');
  const lines = ctx.client.create_dataset('lines/');
  const rows = await receipts.browse();
  const allLines = await lines.browse();
  return rows.map((receipt) => ({
    ...receipt,
    lines: allLines.filter((line) => line.receipt === receipt.id),
  }));
}

async function openEditor(ctx, request, pk, { splits }) {
  const occurrence = occurrenceOf(request);
  const editors = ctx.editors.create_dataset('editors/');
  const receipts = ctx.client.create_dataset('receipts/');
  const lines = ctx.client.create_dataset('lines/');
  await receipts.browse();
  await lines.browse();
  const receipt = receipts.peek(pk);
  const receiptLines = lines.cached().filter((line) => line.receipt === pk);
  const id = editorId(occurrence?.occurrence, pk);
  const current = editors.peek(id);
  const row = {
    id,
    receipt: pk,
    occurrence: occurrence?.occurrence || '',
    splits: splits || !!current?.splits,
    draft: current?.draft || draftFrom(receipt, receiptLines),
  };
  if (current) await editors.update(id, row);
  else await editors.create(row);
  if (ctx.fragments && occurrence?.node) await ctx.fragments.refresh(occurrence.node);
}

async function closeEditor(ctx, occurrence) {
  if (!occurrence) return;
  const editors = ctx.editors.create_dataset('editors/');
  const pk = pkFromSource(occurrence.source);
  const id = editorId(occurrence.occurrence, pk);
  if (editors.peek(id)) await editors.remove(id);
}

async function keepDraft(ctx, occurrence, groups, err) {
  if (!occurrence) return;
  const editors = ctx.editors.create_dataset('editors/');
  const pk = pkFromSource(occurrence.source);
  const id = editorId(occurrence.occurrence, pk);
  const draft = { ...(editors.peek(id)?.draft || {}) };
  for (const group of groups) {
    if (String(group.source || '').includes('/lines/')) {
      const linePk = pkFromSource(group.source);
      if (group.fields.account != null) draft[`account-${linePk}`] = group.fields.account;
      if (group.fields.amount != null) draft[`amount-${linePk}`] = group.fields.amount;
    } else {
      Object.assign(draft, group.fields);
    }
  }
  const current = editors.peek(id) || { id, receipt: pk, occurrence: occurrence.occurrence, splits: true };
  const row = { ...current, draft, error: err?.message || 'Save failed' };
  if (editors.peek(id)) await editors.update(id, row);
  else await editors.create(row);
}

function editorFor(ctx, occurrence, pk) {
  const editors = ctx.editors.create_dataset('editors/');
  return editors.peek(editorId(occurrence, pk));
}

function editorId(occurrence, pk) {
  return `${occurrence || 'view'}:${pk}`;
}

function occurrenceOf(request) {
  if (request.occurrence) return request.occurrence;
  const occurrence = request.headers.get('X-Storeys-Occurrence') || '';
  const source = request.headers.get('X-Storeys-Source') || '';
  if (!occurrence && !source) return null;
  return { occurrence, source, node: null };
}

function withOccurrence(rows, occurrence) {
  return rows.map((row) => ({ ...row, occurrence }));
}

function draftFrom(receipt, lines) {
  const draft = { payee: receipt.payee };
  for (const line of lines) {
    draft[`account-${line.id}`] = line.account;
    draft[`amount-${line.id}`] = line.amount;
  }
  return draft;
}

function readOriginal(source, receipts, lines) {
  const pk = pkFromSource(source);
  if (String(source).includes('/lines/')) return lines.peek(pk) || {};
  return receipts.peek(pk) || {};
}
