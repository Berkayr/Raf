import {cleanUrl} from './core.js';

// Which saved group holds an address, for the Open tabs list.
// Group summaries change with their content, so only changed groups are read again.
// key(tab, address) tells copies of one address apart.
export function createSavedAddresses(ask, key = (tab, address) => address) {
  const known = new Map();

  async function read(groups) {
    const {documents} = await ask({op: 'read_many', ids: groups.map(group => group.id)});
    for (const {id, summary} of groups) {
      const addresses = new Set();
      // Tracking cleanup and blocked addresses keep the page's own address in another field.
      for (const tab of documents[id].tabs)
        for (const address of [tab.url, tab.original_url, tab.blocked_url, tab.blocked_original_url])
          if (address) addresses.add(key(tab, address));
      known.set(id, {summary, addresses});
    }
  }

  return async groups => {
    const listed = new Set(groups.map(group => group.id));
    for (const id of known.keys()) if (!listed.has(id)) known.delete(id);
    const changed = groups.filter(group => known.get(group.id)?.summary !== group.summary);
    for (let start = 0; start < changed.length; start += 30) {
      const batch = changed.slice(start, start + 30);
      try { await read(batch); }
      catch {
        // One missing or oversized group must not hide the others.
        for (const group of batch) await read([group]).catch(() => known.delete(group.id));
      }
    }
    const found = new Map();
    for (const {id} of groups)
      for (const address of known.get(id)?.addresses ?? []) if (!found.has(address)) found.set(address, id);
    return found;
  };
}

export const skipSavedSetting = 'skipSavedTabs';

// For one save: tells whether a tab's address is already kept, in the library or by an earlier tab of the same save.
export function savedCheck(addresses, cleanTracking, key = (tab, address) => address) {
  const kept = new Set(addresses);
  return tab => {
    const address = key(tab, cleanUrl(tab.url, cleanTracking).url);
    if (kept.has(key(tab, tab.url)) || kept.has(address)) return true;
    kept.add(address);
    return false;
  };
}
