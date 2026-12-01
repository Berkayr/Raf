import {t} from './i18n.js';
import {eligible} from './core.js';
import {sha256} from './local-store.js';
import {savedUrl} from './saved-url.js';
import {groupTabs, isBlank, planClose, protectedReason, recheck, sameTabAddress} from './cleanup.js';
import {isHiddenTab, resolveOrderMove, resolvePlan, snapshot, validatePlan, wholeGroupId} from './plan.js';

const stateKey = 'rafTabReviews';
const sessionNotesKey = 'rafOpenTabNotes';
const pageNotesKey = 'rafOpenPageNotes';
const validId = id => Number.isSafeInteger(id) && id >= 0;
const splitSites = sites => typeof sites === 'string' ? sites.split(',') : undefined;
const sameTab = (before, tab) => sameTabAddress(before, tab) && before.windowId === tab.windowId;

function noteAddress(tab) {
  if ((tab.pendingUrl && tab.pendingUrl !== tab.url) || isBlank({url: tab.url})) return null;
  return tab.url;
}
const saveable = tab => eligible(tab) && savedUrl(tab.url, true) && (!tab.pendingUrl || tab.pendingUrl === tab.url);
const closeReason = (tab, settings, context) => protectedReason(tab, settings, context) ||
  (isBlank(tab) || saveable(tab) ? null : 'unavailable');

function tabDetails(tab, windowId) {
  const {id, url, pendingUrl, title, index, groupId, openerTabId, lastAccessed, active, audible, pinned} = tab;
  return {id, url, pendingUrl, title, index, groupId, openerTabId, lastAccessed, active, audible, pinned, windowId};
}

function cleanupReview(tabIds, listed, fresh, settings, context) {
  const byId = new Map(listed.map(tab => [tab.id, tab]));
  const {close, skipped, missingIds} = planClose(tabIds, listed, settings, context);
  const checked = recheck({close, skipped}, fresh, settings, context);
  const rejected = [...checked.skipped, ...missingIds.map(() => ({reason: 'gone'}))];
  const approved = checked.close.filter(tab => {
    const reason = tab.windowId !== byId.get(tab.id).windowId
      ? 'changed' : closeReason(tab, settings, context);
    if (reason) rejected.push({tab, reason});
    return !reason;
  });
  return {close: approved.map(tab => ({tab})), rejected};
}

function aiReview(plan, copied, fresh, settings, context, api) {
  const byId = new Map(copied.map(tab => [tab.id, tab]));
  const current = new Map(fresh.map(tab => [tab.id, tab]));
  const verified = fresh.filter(tab => byId.has(tab.id) && sameTab(byId.get(tab.id), tab));
  const resolved = resolvePlan(plan, verified, settings, context);
  resolved.rejected = resolved.rejected.map(item => {
    const id = item.tabId ?? item.action?.tabId;
    const tab = byId.get(id);
    return {...item, tab, reason: item.reason === 'gone' && tab && current.has(id) ? 'changed' : item.reason};
  });
  resolved.close = resolved.close.filter(item => {
    const reason = closeReason(item.tab, settings, context);
    if (reason) resolved.rejected.push({tab: item.tab, reason});
    return !reason;
  });
  resolved.note = resolved.note.filter(item => {
    if (noteAddress(item.tab)) return true;
    resolved.rejected.push({...item, reason: 'unavailable'});
    return false;
  });
  if (!api.tabs.group || !api.tabGroups?.update) {
    resolved.rejected.push(...resolved.group.map(() => ({reason: 'unsupported'})));
    resolved.group = [];
  }
  if (!api.tabs.move) {
    resolved.rejected.push(...resolved.order.map(() => ({reason: 'unsupported'})));
    resolved.order = [];
  }
  return {...resolved, summary: plan.summary, planReason: plan.reason, planNote: plan.note, planWhy: plan.why};
}

function byWindow(tabs) {
  const map = new Map();
  for (const tab of tabs) {
    if (!map.has(tab.windowId)) map.set(tab.windowId, []);
    map.get(tab.windowId).push(tab);
  }
  return map;
}

export function createTabActions({api, libraryUrl, listWindows, getGroupTitles, getSettings, save}) {
  let states = {};
  const storage = api.storage.session;
  const local = api.storage.local;
  async function readStates() {
    return storage ? (await storage.get(stateKey))[stateKey] ?? {} : states;
  }
  async function writeState(owner, state) {
    const next = await readStates();
    delete next[owner];
    next[owner] = state;
    const recent = Object.fromEntries(Object.entries(next).slice(-8));
    if (storage) await storage.set({[stateKey]: recent});
    else states = recent;
  }
  async function clear({forgetNotes = false} = {}) {
    states = {};
    await storage?.remove(stateKey);
    await storage?.remove(sessionNotesKey);
    if (forgetNotes) await local.remove(pageNotesKey);
  }
  async function readNotes() {
    return (await local.get(pageNotesKey))[pageNotesKey] ?? {};
  }
  async function notesFor(tabs) {
    const [notes, session] = await Promise.all([readNotes(), storage?.get(sessionNotesKey)]);
    const hasPageNotes = Object.keys(notes).length > 0;
    const matched = await Promise.all(tabs.map(async tab => {
      const address = noteAddress(tab);
      const note = hasPageNotes && address ? notes[await sha256(address)] : undefined;
      const legacy = session?.[sessionNotesKey]?.[tab.id];
      return [tab.id, note ?? (sameTabAddress(legacy, tab) ? legacy.text : undefined)];
    }));
    return new Map(matched.filter(([, note]) => note !== undefined));
  }
  async function applyNotes(actions, visible) {
    const current = new Map((await listTabs()).map(tab => [tab.id, tab]));
    const notes = await readNotes();
    const noted = new Set();
    let skipped = 0;
    for (const {tab, text} of actions) {
      const fresh = current.get(tab.id);
      const address = fresh && noteAddress(fresh);
      if (!address || !sameTab(tab, fresh) || !visible(fresh)) {
        skipped++;
        continue;
      }
      const key = await sha256(address);
      notes[key] = text;
      noted.add(key);
    }
    if (noted.size) await local.set({[pageNotesKey]: notes});
    return {noted: noted.size, skipped};
  }
  async function contextFor(sender) {
    const {never_close_sites, hide_from_ai} = await getSettings();
    return {
      settings: {allowlist: splitSites(never_close_sites), hiddenDomains: splitSites(hide_from_ai) ?? []},
      context: {ownUrl: libraryUrl, ownTabId: sender.tab?.id}
    };
  }
  async function listTabs() {
    return (await listWindows()).flatMap(window => window.tabs.filter(tab => validId(tab.id))
      .map(tab => tabDetails(tab, window.id)));
  }
  async function liveTab(previous) {
    const tab = await api.tabs.get(previous.id).catch(() => null);
    if (!tab || tab.incognito || !sameTab(previous, tab)) return null;
    const window = await api.windows.get(tab.windowId).catch(() => null);
    if (!window || window.incognito || (window.type && window.type !== 'normal')) return null;
    return tab;
  }
  async function apply(review, {settings, context}) {
    const result = {closed: 0, skipped: review.rejectedCount, groups: [], grouped: 0, ordered: 0, kept: 0, undoable: false};
    const visible = tab => !review.ai || !isHiddenTab(tab, settings);
    const applicable = tab => tab && visible(tab) && !closeReason(tab, settings, context);
    const approved = new Map();
    for (const {tab} of review.close) {
      const fresh = await liveTab(tab);
      if (applicable(fresh)) approved.set(tab.id, fresh);
    }
    const close = async ids => {
      const removed = [];
      for (const id of ids) {
        const tab = await liveTab(approved.get(id));
        if (!applicable(tab)) continue;
        try {
          await api.tabs.remove(id);
          if (!await api.tabs.get(id).catch(() => null)) removed.push(id);
        } catch (error) {
          console.warn('Raf tab cleanup:', error.message);
        }
      }
      result.closed += removed.length;
      return removed;
    };
    const blank = [...approved.values()].filter(isBlank);
    const addressed = [...approved.values()].filter(tab => !isBlank(tab));
    if (addressed.length) {
      const windows = [...byWindow(addressed)].map(([id, tabs]) => ({id, tabs: tabs.sort((a,b) => a.index-b.index)}));
      const saved = await save(windows, close);
      result.groups = saved.groups;
      result.undoable = saved.groups.length > 0;
    }
    await close(blank.map(tab => tab.id));
    result.skipped += review.close.length - result.closed;
    if (!review.ai) return result;

    for (const action of review.group) {
      const fresh = await listTabs();
      const byId = new Map(fresh.map(tab => [tab.id, tab]));
      const tabs = action.tabs.map(({tab}) => byId.get(tab.id));
      if (tabs.some((tab, index) => !sameTab(action.tabs[index].tab, tab) || !visible(tab) ||
        ['own', 'pinned', 'incognito'].includes(protectedReason(tab, settings, context)))) {
        result.skipped++;
        continue;
      }
      for (const [windowId, members] of byWindow(tabs)) {
        const tabIds = members.map(tab => tab.id);
        try {
          const existing = action.originalSize === tabIds.length
            ? wholeGroupId(action.tabs, action.tabs.map(item => item.tab), tabIds, fresh) : -1;
          const groupId = existing >= 0 ? existing : await api.tabs.group({tabIds, createProperties: {windowId}});
          await api.tabGroups.update(groupId, {title: action.title, color: action.color});
          result.grouped += members.length;
        } catch (error) {
          result.skipped++;
          console.warn('Raf tab group:', error);
        }
      }
    }
    for (const action of review.order) {
      const move = resolveOrderMove(action, await listTabs(), settings, context);
      try {
        if (move) {
          await api.tabs.move(move.tabIds, {index: move.index});
          result.ordered += move.tabIds.length;
        } else result.skipped++;
      } catch (error) {
        result.skipped++;
        console.warn('Raf tab order:', error);
      }
    }
    for (const {tab} of review.keep) {
      const fresh = await liveTab(tab);
      if (fresh && visible(fresh)) result.kept++;
      else result.skipped++;
    }
    if (review.note?.length) {
      try {
        const {noted, skipped} = await applyNotes(review.note, visible);
        result.noted = noted;
        result.skipped += skipped;
      } catch (error) {
        result.skipped += review.note.length;
        console.warn('Raf tab notes:', error);
      }
    }
    return result;
  }

  async function run(request, sender) {
    if (request.scope !== undefined && (typeof request.scope !== 'string' || !/^[\w-]{1,100}$/.test(request.scope)))
      throw Error(t('errInvalidRequest'));
    const owner = JSON.stringify([sender.documentId ?? sender.tab?.id ?? sender.url, sender.frameId, request.scope]);
    const {settings, context} = await contextFor(sender);
    const state = (await readStates())[owner] ?? {};
    switch (request.type) {
      case 'cleanup-list': {
        const tabs = await listTabs();
        const listId = crypto.randomUUID();
        await writeState(owner, {...state, listing: {listId, tabs}});
        return {listId, groups: groupTabs(tabs.map(tab => ({...tab,
          protectionReason: closeReason(tab, settings, context)})), settings, context)};
      }
      case 'cleanup-preview': {
        if (!state.listing || request.listId !== state.listing.listId || !Array.isArray(request.tabIds) ||
            !request.tabIds.every(validId)) throw Error(t('errInvalidRequest'));
        const review = cleanupReview(request.tabIds, state.listing.tabs, await listTabs(), settings, context);
        const previewId = crypto.randomUUID();
        await writeState(owner, {...state, review: {close: review.close, rejectedCount: review.rejected.length, previewId}});
        return {...review, previewId};
      }
      case 'ai-tab-snapshot': {
        const tabs = await listTabs();
        const data = snapshot(tabs, await getGroupTitles([{tabs}]), settings, context);
        if (!request.contextOnly) {
          const copied = new Set(data.tabs.map(tab => tab.tabId));
          await writeState(owner, {...state, copied: tabs.filter(tab => copied.has(tab.id)), review: undefined});
        }
        return data;
      }
      case 'ai-plan-preview': {
        if (typeof request.text !== 'string') return {invalid: true};
        const parsed = validatePlan(request.text);
        if (!parsed.ok) return {invalid: true};
        if (!state.copied) return {snapshotRequired: true};
        const review = aiReview(parsed.plan, state.copied, await listTabs(), settings, context, api);
        const previewId = crypto.randomUUID();
        // Only explicit note actions need their text after approval.
        const close = review.close.map(({tab}) => ({tab}));
        const keep = review.keep.map(({tab}) => ({tab}));
        const note = review.note.map(({tab, note, reason}) => ({tab, text: note?.trim() || reason.trim()}));
        const group = review.group.map(({title, color, tabs, actionIndex}) => ({
          title, color, tabs: tabs.map(({tab}) => ({tab})), originalSize: parsed.plan.actions[actionIndex].tabs.length
        }));
        const order = review.order.map(({tabs}) => ({tabs: tabs.map(({tabId, tab}) => ({tabId, tab}))}));
        await writeState(owner, {...state, review: {close, keep, group, order, note, rejectedCount: review.rejected.length, previewId, ai: true}});
        return {...review, previewId};
      }
      case 'apply-tab-preview': {
        if (!state.review || request.previewId !== state.review.previewId) throw Error(t('errInvalidRequest'));
        await writeState(owner, {...state, review: undefined});
        return apply(state.review, {settings, context});
      }
    }
  }
  return {run, clear, notesFor};
}
