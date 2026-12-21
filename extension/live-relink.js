// Live window links across a browser restart or an extension update.
// Window ids change with every browser session, so a link comes back only when a window holds exactly the group's
// tabs, in order, and no other window or group matches. Relinking then writes nothing new into the group.

import {eligible} from './core.js';

const LINKS = 'rafLiveRelink';
const UNTIL = 'rafLiveRelinkUntil';

export function matchLinks(groups, windows) {
  const byAddresses = new Map();
  const add = (side, id, urls) => {
    if (!urls.length) return;
    const key = JSON.stringify(urls);
    if (!byAddresses.has(key)) byAddresses.set(key, {groups: [], windows: []});
    byAddresses.get(key)[side].push(id);
  };
  for (const {id, tabs} of groups) add('groups', id, tabs.map(tab => tab.url));
  for (const {id, tabs} of windows) add('windows', id, tabs.filter(tab => eligible(tab)).map(tab => tab.url));
  return [...byAddresses.values()]
    .filter(match => match.groups.length === 1 && match.windows.length === 1)
    .map(match => [match.groups[0], match.windows[0]]);
}

// deps: storage, mode() -> storage mode, read(groupId), listWindows(), bindings (Map groupId -> windowId),
// link(groupId, windowId), exclusive(run)
export function createLiveRelink({storage, mode, read, listWindows, bindings, link, exclusive,
  settle = 2000, period = 120_000, quit = 10_000, now = Date.now}) {
  let timer, active = false;
  const warn = error => console.warn('Raf live link:', error);
  const load = async () => {
    const all = (await storage.local.get(LINKS))?.[LINKS] ?? {};
    const key = await mode();
    return {all, key, ids: all[key] ?? []};
  };
  const save = ({all, key}, ids) => storage.local.set({[LINKS]: {...all, [key]: ids}});
  async function change(update) {
    try {
      const links = await load();
      const ids = update(links.ids);
      if (JSON.stringify(ids) !== JSON.stringify(links.ids)) await save(links, ids);
    } catch (error) { warn(error); }
  }
  const forget = id => change(ids => ids.filter(entry => entry !== id));
  const keepBound = () => change(ids => ids.filter(id => bindings.has(id)));
  // Tabs come back one by one; compare only after they stop changing.
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => exclusive(attempt).catch(warn), settle);
  }
  async function attempt() {
    if (!active) return;
    const {ids} = await load();
    const waiting = ids.filter(id => !bindings.has(id));
    const until = (await storage.session.get(UNTIL))[UNTIL];
    if (!waiting.length || !(now() < until)) return finish();
    const groups = (await Promise.all(waiting.map(id =>
      read(id).then(({tabs}) => ({id, tabs}), () => null)))).filter(Boolean);
    const taken = new Set(bindings.values());
    const windows = (await listWindows()).filter(window => !taken.has(window.id));
    for (const [groupId, windowId] of matchLinks(groups, windows)) await link(groupId, windowId).catch(warn);
  }
  async function finish() {
    active = false;
    await storage.session.set({[UNTIL]: 0});
    await keepBound();
  }
  return {
    // Runs on every worker start; only the first one of a browser session opens the relinking period.
    async begin() {
      if (!storage.session) return;
      const stored = (await storage.session.get(UNTIL))[UNTIL];
      const until = stored ?? now() + period;
      if (stored === undefined) await storage.session.set({[UNTIL]: until});
      active = now() < until;
      if (active) schedule();
      else if (until) await finish();
    },
    changed() { if (active) schedule(); },
    remember: id => change(ids => ids.includes(id) ? ids : [...ids, id]),
    forget,
    // Quitting closes the windows first. A browser still open afterwards means the user closed just that window.
    closed(ids) {
      if (!ids.length) return;
      setTimeout(() => exclusive(async () => {
        if (!(await listWindows()).length) return;
        for (const id of ids) if (!bindings.has(id)) await forget(id);
      }).catch(warn), quit);
    },
    clear: () => change(() => []),
    stop() { active = false; clearTimeout(timer); }
  };
}
