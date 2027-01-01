// Django's app-directories loader: "receipts/list.html" is
// <app>/templates/receipts/list.html, apps tried in INSTALLED_APPS order.
// `compiled` is an optional map of name → precompiled template object
// (see template/precompile.js). A hit skips reading source and skips
// `new Function`, which is what a strict CSP needs.

export class AppDirsLoader {
  constructor({ apps = [], appRoot = '', readSource = null, compiled = null } = {}) {
    if (!readSource && !compiled) {
      throw new Error('AppDirsLoader needs readSource or a compiled template map');
    }
    this.apps = [...apps];
    this.appRoot = appRoot === '' || appRoot.endsWith('/') ? appRoot : `${appRoot}/`;
    this.readSource = readSource;
    this.compiled = compiled;
  }

  getCompiled(name) {
    return this.compiled?.[name] ?? null;
  }

  async getSource(name) {
    checkTemplateName(name);
    if (!this.readSource) return null;
    for (const app of this.apps) {
      const file = `${this.appRoot}${app}/templates/${name}`;
      try {
        const src = await this.readSource(file);
        if (typeof src === 'string') return src;
      } catch {
        // A missing file is how the search moves on to the next app.
      }
    }
    return null;
  }
}

export function checkTemplateName(name) {
  if (typeof name !== 'string' || name === '' || name.includes('..') || name.startsWith('/') || name.includes('\\')) {
    throw new Error(`Unsafe template name "${name}"`);
  }
}
