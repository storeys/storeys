import { readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';

export function fileFor(pathname, directory) {
  const original = decodeURIComponent(pathname);
  let path = original;
  if (path.endsWith('/')) path += 'index.html';
  const file = normalize(join(directory, path));
  if (!file.startsWith(directory)) return null;
  try {
    readFileSync(file);
    return file;
  } catch {
    if (extname(original) && !original.endsWith('/')) return null;
    return join(directory, 'example/index.html');
  }
}
