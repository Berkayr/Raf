// Local development only. An unpacked copy may hold an untracked dev-reload.json ({"token": "..."}).
// When its token changes, the extension reloads itself from disk. Packaged builds never ship the
// file, so the check reports 'absent' and nothing is scheduled.
export async function devReloadCheck(api, fetchFn = globalThis.fetch) {
  let token = '';
  try {
    const response = await fetchFn(api.runtime.getURL('dev-reload.json'), {cache: 'no-store'});
    if (!response.ok) return 'absent';
    token = String((await response.json()).token || '');
  } catch {
    return 'absent';
  }
  if (!token) return 'absent';
  const {devReloadToken} = await api.storage.local.get('devReloadToken');
  if (devReloadToken === token) return 'same';
  await api.storage.local.set({devReloadToken: token});
  if (devReloadToken === undefined) return 'recorded';
  api.runtime.reload();
  return 'reloading';
}
