// Collect a submitted form into record groups, compare those groups with the
// originals captured for the edited records, and map a structured batch error
// back onto the same controls. Nested forms are not used. Controls associated
// with form= are included. The dataset client stays unaware of HTML.

export function collectForm(form, submitter = null) {
  const groups = [];
  const bySource = new Map();
  for (const control of formControls(form)) {
    if (!isSuccessful(control, submitter)) continue;
    const source = nearestSource(control);
    const key = source || '';
    if (!bySource.has(key)) {
      const group = { source: source || null, fields: {}, controls: {} };
      bySource.set(key, group);
      groups.push(group);
    }
    const group = bySource.get(key);
    const name = control.getAttribute('name');
    const value = controlValue(control);
    group.fields[name] = value;
    group.controls[name] = control;
  }
  if (submitter && submitter.getAttribute?.('name') && isSuccessful(submitter, submitter)) {
    const source = nearestSource(submitter) || '';
    if (!bySource.has(source)) {
      const group = { source: source || null, fields: {}, controls: {} };
      bySource.set(source, group);
      groups.push(group);
    }
    bySource.get(source).fields[submitter.getAttribute('name')] = submitter.getAttribute('value') ?? '';
  }
  return groups;
}

export function changedOperations(groups, originals, { collectionUrl = defaultCollectionUrl } = {}) {
  const operations = [];
  for (const group of groups) {
    if (!group.source) continue;
    const original = originals[group.source] || {};
    const data = {};
    for (const [name, value] of Object.entries(group.fields)) {
      if (name === 'csrfmiddlewaretoken') continue;
      if (!sameValue(original[name], value)) data[name] = coerce(value, original[name]);
    }
    const pk = pkFromSource(group.source);
    if (pk == null) {
      operations.push({ method: 'POST', url: collectionUrl(group.source), data: group.fields });
    } else if (Object.keys(data).length) {
      operations.push({ method: 'PATCH', url: group.source, data });
    }
  }
  return operations;
}

export function originalsFromGroups(groups, read) {
  const originals = {};
  for (const group of groups) {
    if (!group.source) continue;
    originals[group.source] = read(group.source) || {};
  }
  return originals;
}

export function applyErrors(form, error) {
  clearErrors(form);
  const results = error?.body?.results || error?.results || [];
  let focused = null;
  for (const result of results) {
    if (!result || result.status < 400 || !result.data) continue;
    const group = form.querySelector(`[data-source="${cssEscape(result.url)}"]`)
      || [...form.querySelectorAll('[data-source]')].find((node) => sameUrl(node.getAttribute('data-source'), result.url));
    const root = group || form;
    for (const [field, messages] of Object.entries(result.data)) {
      if (field === 'form' || field === 'non_field_errors') continue;
      const input = root.querySelector?.(`[name="${cssEscape(field)}"]`)
        || form.querySelector(`[name="${cssEscape(field)}"]`);
      const text = Array.isArray(messages) ? messages.join(' ') : String(messages);
      if (input) {
        input.setAttribute('aria-invalid', 'true');
        const note = errorNode(input, text);
        input.insertAdjacentElement('afterend', note);
        if (!focused) focused = input;
      }
    }
  }
  const formMessages = error?.form || error?.body?.form;
  if (formMessages) {
    const box = form.querySelector('[data-form-errors]') || form;
    const note = document.createElement('p');
    note.className = 'form-error';
    note.setAttribute('data-form-errors', '');
    note.textContent = Array.isArray(formMessages) ? formMessages.join(' ') : String(formMessages);
    box.prepend(note);
  }
  focused?.focus?.();
  return focused;
}

export function clearErrors(form) {
  for (const node of form.querySelectorAll('[aria-invalid="true"]')) node.removeAttribute('aria-invalid');
  for (const node of form.querySelectorAll('.field-error, [data-form-errors]')) node.remove();
}

export function pkFromSource(source) {
  const parts = String(source || '').split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const last = parts[parts.length - 1];
  if (/^\d+$/.test(last)) return Number(last);
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(last)) return last;
  return null;
}

function formControls(form) {
  if (form.elements) return [...form.elements];
  const root = form.ownerDocument || document;
  const id = form.getAttribute('id');
  const nested = [...(form.querySelectorAll?.('input, select, textarea, button') || [])];
  if (!id) return nested;
  const associated = [...root.querySelectorAll(`[form="${cssEscape(id)}"]`)];
  return [...new Set([...nested, ...associated])];
}

function isSuccessful(control, submitter) {
  if (!control || control.disabled) return false;
  const name = control.getAttribute?.('name');
  if (!name) return false;
  const type = String(control.getAttribute?.('type') || control.type || '').toLowerCase();
  if ((type === 'submit' || type === 'image' || type === 'button') && control !== submitter) return false;
  if ((type === 'checkbox' || type === 'radio') && !control.checked) return false;
  return true;
}

function controlValue(control) {
  const type = String(control.getAttribute?.('type') || control.type || '').toLowerCase();
  if (type === 'checkbox' || type === 'radio') return control.value ?? 'on';
  return control.value ?? control.getAttribute?.('value') ?? '';
}

function nearestSource(control) {
  const node = control.closest?.('[data-source]');
  return node?.getAttribute('data-source') || null;
}

function sameValue(original, value) {
  if (original == null && (value === '' || value == null)) return true;
  return String(original) === String(value);
}

function coerce(value, original) {
  if (typeof original === 'number' && value !== '' && Number.isFinite(Number(value))) return Number(value);
  return value;
}

function defaultCollectionUrl(source) {
  const value = String(source || '');
  if (pkFromSource(value) == null) return value.endsWith('/') ? value : `${value}/`;
  return value.replace(/[^/]+\/$/, '');
}

function errorNode(input, text) {
  const note = (input.ownerDocument || document).createElement('span');
  note.className = 'field-error';
  note.textContent = text;
  return note;
}

function sameUrl(left, right) {
  return String(left || '').replace(/\/?$/, '/') === String(right || '').replace(/\/?$/, '/');
}

function cssEscape(value) {
  if (globalThis.CSS?.escape) return CSS.escape(String(value));
  return String(value).replace(/"/g, '\\"');
}
