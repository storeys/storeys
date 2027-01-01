// Account scope for the offline cache and the write queue.
// A string, a number (including 0), or an object with id, userId, or pk.
// null, undefined, and '' are missing: callers must pass a real id, or an
// explicit logged-out id such as 'anonymous'. Logout is clear(), then rotate().

export function identityKey(identity) {
  const raw = _rawIdentity(identity);
  if (raw === undefined || raw === null || raw === '') {
    throw new TypeError(
      'An identity is required. Pass a user id, or an explicit logged-out id. Call clear() on logout and rotate() when the account changes.',
    );
  }
  return encodeURIComponent(String(raw));
}

function _rawIdentity(identity) {
  if (identity && typeof identity === 'object') {
    for (const field of ['id', 'userId', 'pk']) {
      if (field in identity && identity[field] != null && identity[field] !== '') return identity[field];
    }
    return '';
  }
  return identity;
}
