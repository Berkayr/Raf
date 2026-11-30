import {t} from './i18n.js';

const inProgress = Symbol.for('raf.browserImportInProgress');

export async function withBrowserImport(api, view, operation) {
  if (view[inProgress] || api.extension?.getViews?.().some(other => other[inProgress])) return;
  view[inProgress] = true;
  try {
    return await operation();
  } finally {
    delete view[inProgress];
  }
}

export async function readBrowserImport(api, kind) {
  const permission = {permissions: [kind]};
  // Start both calls in the click handler so the request retains user activation.
  const existing = api.permissions.contains(permission);
  const request = api.permissions.request(permission);
  const [preexisting, granted] = await Promise.all([existing, request]);
  if (!granted) return null;

  try {
    if (kind === 'readingList') {
      return (await api.readingList.query({})).map(({url, title}) => ({url, title: title || url}));
    }
    const tabs = [];
    const walk = nodes => {
      for (const node of nodes) {
        if (node.url && /^(https?:|file:)/i.test(node.url))
          tabs.push({url: node.url, title: node.title || node.url});
        if (node.children) walk(node.children);
      }
    };
    walk(await api.bookmarks.getTree());
    return tabs;
  } finally {
    if (!preexisting && !(await api.permissions.remove(permission)) && await api.permissions.contains(permission))
      throw Error(t('errReleaseImportPermission'));
  }
}
