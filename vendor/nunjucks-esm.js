// nunjucks 3.2.4 ships a browser UMD build and a CommonJS build, not an ES
// module. Load the UMD script first, then point an import map at this file
// so `import nunjucks from 'nunjucks'` resolves in the page.
export default window.nunjucks;
