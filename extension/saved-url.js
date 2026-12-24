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

// An address typed by hand: "example.com/page" and "localhost:3000" get https, other schemes are refused.
export function typedUrl(value) {
  const typed = value.trim();
  const address = savedUrl(/^[a-z][a-z\d+.-]*:(?!\d)/i.test(typed) ? typed : 'https://' + typed, true);
  return address && new URL(address).href;
}

export function errorQuery(search) {
  return (new URLSearchParams(search).get('error') || '').slice(0, 500);
}

export function consumeErrorQuery(locationObj, historyObj) {
  const error = errorQuery(locationObj?.search || '');
  if (error && locationObj?.href) {
    const url = new URL(locationObj.href);
    url.searchParams.delete('error');
    historyObj?.replaceState?.(null, '', url);
  }
  return error;
}
