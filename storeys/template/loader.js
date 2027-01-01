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

  getSource(name) {
    checkTemplateName(name);
    if (!this.readSource) return null;
    const readApp = (index) => {
      if (index >= this.apps.length) return null;
      const file = `${this.appRoot}${this.apps[index]}/templates/${name}`;
      let src;
      try {
        src = this.readSource(file);
      } catch {
        return readApp(index + 1);
      }
      if (src && typeof src.then === 'function') {
        return src.then(
          (value) => (typeof value === 'string' ? value : readApp(index + 1)),
          () => readApp(index + 1),
        );
      }
      return typeof src === 'string' ? src : readApp(index + 1);
    };
    return readApp(0);
  }
}

export function checkTemplateName(name) {
  if (typeof name !== 'string' || name === '' || name.includes('..') || name.startsWith('/') || name.includes('\\')) {
    throw new Error(`Unsafe template name "${name}"`);
  }
}
