// The install event publishes its write before other handlers resume from storage reads.
// `helper` is false in browsers that cannot start the native helper: the library then always stays in the browser.
export function storagePolicy(storage, {helper = true} = {}) {
  let installation;
  let generation = 0;
  const keys = ['storageMode', 'consent', 'legacyConsent', 'consentNotice', 'lastExport', 'openLibraryAfterSaveDefault'];
  async function read() {
    const started = generation;
    await installation;
    const saved = await storage.get(keys);
    if (started !== generation) return read();
    const storageMode = !helper || saved.storageMode === 'browser' ? 'browser' : 'helper';
    const consent = saved.consent?.version === 1 && typeof saved.consent.at === 'string' &&
      typeof saved.consent.snapshots === 'boolean' ? saved.consent : null;
    const legacy = saved.consent === undefined && saved.legacyConsent === true;
    return {...saved, storageMode, consent, permitted: Boolean(consent || legacy),
      revoked: saved.consent === null, snapshots: consent?.snapshots ?? legacy};
  }
  function install(reason) {
    if (!['install', 'update'].includes(reason)) return Promise.resolve();
    generation++;
    installation = (async () => {
      const saved = await storage.get(keys);
      const patch = {};
      if (!Object.hasOwn(saved, 'storageMode')) {
        patch.storageMode = !helper || reason === 'install' ? 'browser' : 'helper';
        if (reason === 'install') patch.openLibraryAfterSaveDefault = true;
      }
      if (helper && reason === 'update' && !Object.hasOwn(saved, 'consent') &&
          !Object.hasOwn(saved, 'legacyConsent') && saved.storageMode !== 'browser') {
        Object.assign(patch, {legacyConsent: true, consentNotice: true});
      }
      if (Object.keys(patch).length) await storage.set(patch);
    })().finally(() => { installation = undefined; generation++; });
    return installation;
  }
  return {read, install};
}

export function trustedSender(runtime, sender) {
  const root = runtime.getURL('');
  return sender?.id === runtime.id && typeof sender.url === 'string' &&
    sender.url.startsWith(root.endsWith('/') ? root : root + '/') && !sender.tab?.incognito;
}

// Reject arbitrary locale tags before they reach the native protocol.
export function validLocale(locale, supported) {
  return locale === undefined || (typeof locale === 'string' &&
    supported.some(code => locale === code || locale === code.replace('_', '-')));
}
