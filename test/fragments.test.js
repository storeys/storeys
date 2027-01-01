import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { Fragments } from '../storeys/fragments.js';
import { MemoryClient } from '../vendor/dataset.js/src/index.js';

test('Fragments.start invalidates the changed source and leaves parent rules to the app', () => {
  const source = readFileSync(new URL('../storeys/fragments.js', import.meta.url), 'utf8');
  assert.equal(source.includes('receipt'), false);
  assert.equal(source.includes('/api/receipts/'), false);
  assert.match(source, /this\.invalidate\(dataset\.urlFor\(pk\), event\)/);
});

test('a child resource can invalidate its parent on add and remove', async () => {
  const page = installPage(`<article data-source="books/1/" data-template="book.html" data-occurrence="book" data-depends="notes/1/">spice</article>`);
  const client = new MemoryClient({
    seed: {
      'books/': [{ id: 1, title: 'Dune' }],
      'notes/': [{ id: 1, book: 1, title: 'spice' }],
    },
  });
  const books = client.create_dataset('books/');
  const notes = client.create_dataset('notes/');
  await books.browse();
  await notes.browse();

  const fragments = new Fragments({
    root: page.document,
    engine: {
      async render(_name, context) {
        const depends = context.notes.map((note) => notes.urlFor(note.id)).join(' ');
        const titles = context.notes.map((note) => note.title).join(', ');
        return `<article data-source="books/1/" data-template="book.html" data-occurrence="book" data-depends="${depends}">${titles}</article>`;
      },
    },
    datasets: [books, notes],
    contextFor: async () => ({
      notes: notes.cached().filter((note) => note.book === 1),
    }),
  }).start();

  fragments.hold(notes.bind('added', (pk, record, event) => {
    if (record?.book != null) fragments.invalidate(books.urlFor(record.book), event);
  }));
  fragments.hold(notes.bind('removed', (pk, record, event) => {
    const book = record?.book ?? event?.previous?.book;
    if (book != null) fragments.invalidate(books.urlFor(book), event);
  }));

  const created = await notes.create({ book: 1, title: 'worm' });
  await fragments.flush();
  assert.equal(page.text(), 'spice, worm');
  assert.match(page.node().getAttribute('data-depends'), new RegExp(`notes/${created.id}/`));

  await notes.remove(created.id);
  await fragments.flush();
  assert.equal(page.text(), 'spice');
  assert.equal(page.node().getAttribute('data-depends').includes(`notes/${created.id}/`), false);

  fragments.stop();
  page.restore();
});

function installPage(html) {
  const previous = globalThis.DOMParser;
  const document = {
    nodeType: 9,
    defaultView: null,
    activeElement: null,
    nodes: [],
    querySelectorAll(selector) {
      if (selector === '[data-source][data-template]') {
        return this.nodes.filter((node) => node.getAttribute('data-source') && node.getAttribute('data-template'));
      }
      if (selector === '[data-occurrence]') {
        return this.nodes.filter((node) => node.getAttribute('data-occurrence'));
      }
      return [];
    },
    querySelector() { return null; },
  };
  document.nodes = [element(html, document)];
  globalThis.DOMParser = class {
    parseFromString(source) {
      return { body: { firstElementChild: element(String(source).trim(), document) } };
    }
  };
  return {
    document,
    node: () => document.nodes[0],
    text: () => document.nodes[0].textContent,
    restore() { globalThis.DOMParser = previous; },
  };
}

function element(html, document) {
  const attrs = {};
  for (const match of html.matchAll(/([:\w-]+)="([^"]*)"/g)) attrs[match[1]] = match[2];
  const textContent = html.replace(/^<[^>]*>/, '').replace(/<\/[^>]*>$/, '');
  const node = {
    nodeType: 1,
    isConnected: true,
    textContent,
    ownerDocument: document,
    getAttribute(name) { return Object.hasOwn(attrs, name) ? attrs[name] : null; },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    contains() { return false; },
    closest() { return node; },
    replaceWith(next) {
      const index = document.nodes.indexOf(node);
      node.isConnected = false;
      next.isConnected = true;
      next.ownerDocument = document;
      if (index >= 0) document.nodes[index] = next;
    },
  };
  return node;
}
