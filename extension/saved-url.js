// Only URL values from saved tab records may opt in to opening a local file.
export function savedUrl(value, allowFile = false) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' || url.protocol === 'https:' ||
        (allowFile && url.protocol === 'file:')) return value;
  } catch {
    return null;
  }
  return null;
}

export function errorQuery(search) {
  return (new URLSearchParams(search).get('error') || '').slice(0, 500);
}
