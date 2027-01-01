import { TemplateEngine } from '../storeys/template/engine.js';

const sources = {
  'optional.html': 'A{% include "absent.html" ignore missing %}B',
  'required.html': '{% include "absent.html" %}',
  'present.html': 'A{% include "part.html" ignore missing %}B',
  'part.html': 'part',
  'broken-parent.html': '{% include "broken.html" ignore missing %}',
  'broken.html': '{{ boom() }}',
};

const engine = new TemplateEngine({
  loader: {
    getCompiled() { return null; },
    async getSource(name) {
      return sources[name] ?? null;
    },
  },
});
engine.addGlobal('boom', () => {
  throw new Error('broken include');
});

const out = {};
for (const name of ['optional.html', 'present.html', 'required.html', 'broken-parent.html']) {
  try {
    out[name] = await engine.render(name);
  } catch {
    out[name] = 'error';
  }
}
process.stdout.write(JSON.stringify(out));
