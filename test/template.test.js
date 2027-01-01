import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TemplateEngine } from '../storeys/template/engine.js';
import { precompile } from '../storeys/template/precompile.js';

test('autoescape is on, and None / is none follow Jinja2 for real nulls', async () => {
  const engine = new TemplateEngine({
    loader: {
      getCompiled() { return null; },
      async getSource(name) {
        if (name === 'escape.html') return '{{ name }}';
        if (name === 'none.html') return '{{ None }}|{% if value is none %}yes{% else %}no{% endif %}|{% if missing is none %}missing{% else %}kept{% endif %}';
        return null;
      },
    },
  });
  assert.equal(await engine.render('escape.html', { name: '<script>' }), '&lt;script&gt;');
  assert.equal(await engine.render('none.html', { value: null }), '|yes|kept');
});

test('a precompiled template renders without reading source', async () => {
  const compiled = precompile('hello.html', 'Hello {{ name }}');
  let reads = 0;
  const engine = new TemplateEngine({
    loader: {
      getCompiled: (name) => (name === 'hello.html' ? compiled : null),
      async getSource() {
        reads += 1;
        return null;
      },
    },
  });
  assert.equal(await engine.render('hello.html', { name: 'Ada' }), 'Hello Ada');
  assert.equal(reads, 0);
});

test('template names cannot climb out of the app directory', async () => {
  const engine = new TemplateEngine({
    apps: ['app'],
    appRoot: '/tmp/',
    readSource: async () => 'x',
  });
  await assert.rejects(() => engine.render('../secret.html', {}), /Unsafe template name/);
});

test('an absent optional include renders nothing, and a required miss fails', async () => {
  const engine = new TemplateEngine({
    loader: {
      getCompiled() { return null; },
      async getSource(name) {
        if (name === 'optional.html') return 'A{% include "absent.html" ignore missing %}B';
        if (name === 'required.html') return '{% include "absent.html" %}';
        if (name === 'present.html') return 'A{% include "part.html" ignore missing %}B';
        if (name === 'part.html') return 'part';
        if (name === 'broken-parent.html') return '{% include "broken.html" ignore missing %}';
        if (name === 'broken.html') return '{{ boom() }}';
        return null;
      },
    },
  });
  engine.addGlobal('boom', () => {
    throw new Error('broken include');
  });
  assert.equal(await engine.render('optional.html'), 'AB');
  assert.equal(await engine.render('present.html'), 'ApartB');
  await assert.rejects(() => engine.render('required.html'), /absent\.html/);
  await assert.rejects(() => engine.render('broken-parent.html'), /broken include/);
});

test('csrf_input escapes the token', async () => {
  const engine = new TemplateEngine({
    loader: {
      getCompiled() { return null; },
      async getSource() { return '{{ csrf_input() }}'; },
    },
    csrfToken: () => 'a"b<c',
  });
  const html = await engine.render('form.html', {});
  assert.match(html, /value="a&quot;b&lt;c"/);
  assert.doesNotMatch(html, /value="a"b/);
});
