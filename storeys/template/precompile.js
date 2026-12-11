// Build-time helper. Node only: it evaluates nunjucks.precompileString so the
// browser can render the resulting object without `new Function`.
// Do not import this from a page. Pass the objects to TemplateEngine as `compiled`.

import { runInNewContext } from 'node:vm';
import nunjucks from 'nunjucks';

export function precompile(name, source) {
  const js = nunjucks.precompileString(source, { name });
  const sandbox = { window: {} };
  runInNewContext(js, sandbox);
  const compiled = sandbox.window.nunjucksPrecompiled?.[name];
  if (!compiled) throw new Error(`nunjucks did not precompile "${name}"`);
  return compiled;
}

export function precompileMap(templates) {
  const out = {};
  for (const [name, source] of Object.entries(templates)) out[name] = precompile(name, source);
  return out;
}
