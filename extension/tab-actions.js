import {t} from './i18n.js';
import {eligible} from './core.js';
import {sha256} from './local-store.js';
import {savedUrl} from './saved-url.js';
import {groupTabs, isBlank, planClose, protectedReason, recheck, sameTabAddress} from './cleanup.js';
import {isHiddenTab, MAX_TEXT_LENGTH, redactOpaqueTitle, redactUrl, resolveOrderMove, resolvePlan, snapshot,
  validatePlan, wholeGroupId} from './plan.js';
import {SAFE_NEW_TAB_URL, safeCloseReason} from './auto-close.js';
import {autoCloseSetting, canReopenAutomaticallyClosed} from './auto-close-journal.js';

const stateKey = 'rafTabReviews';
const pageNotesKey = 'rafOpenPageNotes';
const validId = id => Number.isSafeInteger(id) && id >= 0;
const splitSites = sites => typeof sites === 'string' ? sites.split(',') : undefined;
const sameTab = (before, tab) => sameTabAddress(before, tab) && before.windowId === tab.windowId;

function stablePageAddress(tab) {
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

function reviewAddress(url) {
  if (!url || /^(?:(?:https?|file|chrome|chrome-extension|moz-extension|safari-web-extension|edge|brave):\/\/|about:\w+$)/i.test(url)) {
    return url;
  }
  return redactUrl(url);
}

function reviewTab(tab) {
  const {url, pendingUrl, title} = tab;
  const label = title === url || title === pendingUrl ? reviewAddress(title) : redactOpaqueTitle(title ?? '', url, pendingUrl);
  return {...tab, url: reviewAddress(url), pendingUrl: reviewAddress(pendingUrl), title: label};
}

function reviewAction(action) {
  return action.tab ? {...action, tab: reviewTab(action.tab)} : action;
}

function cleanupReview(tabIds, listed, fresh, settings, context, quick) {
  const byId = new Map(listed.map(tab => [tab.id, tab]));
  const {close, skipped, missingIds} = planClose(tabIds, listed, settings, context);
  const checked = recheck({close, skipped}, fresh, settings, context);
  const rejected = [...checked.skipped, ...missingIds.map(() => ({reason: 'gone'}))];
  const keepers = new Map();
  if (quick) {
    const selected = new Set(tabIds);
    for (const tab of fresh) {
      if (!selected.has(tab.id) && stablePageAddress(tab)) keepers.set(tab.url, tab);
    }
  }
  const approved = [];
  for (const tab of checked.close) {
    let reason = tab.windowId !== byId.get(tab.id).windowId
      ? 'changed' : closeReason(tab, settings, context);
    const keeper = keepers.get(tab.url);
    if (!reason && quick && !isBlank(tab) && !keeper) reason = 'no-copy';
    if (reason) rejected.push({tab, reason});
    else approved.push({tab, keeper});
  }
  return {close: approved, rejected};
}

function resolveCopiedPlan(plan, copied, fresh, settings, context) {
  const byId = new Map(copied.map(tab => [tab.id, tab]));
  const current = new Map(fresh.map(tab => [tab.id, tab]));
  const verified = fresh.filter(tab => byId.has(tab.id) && sameTab(byId.get(tab.id), tab));
  const resolved = resolvePlan(plan, verified, settings, context);
  resolved.rejected = resolved.rejected.map(item => {
    const id = item.tabId ?? item.action?.tabId;
    const tab = byId.get(id);
    return {...item, tab, reason: item.reason === 'gone' && tab && current.has(id) ? 'changed' : item.reason};
  });
  return resolved;
}

function aiReview(plan, copied, fresh, settings, context, api) {
  const resolved = resolveCopiedPlan(plan, copied, fresh, settings, context);
  resolved.close = resolved.close.filter(item => {
    const reason = closeReason(item.tab, settings, context);
    if (reason) resolved.rejected.push({tab: item.tab, reason});
    return !reason;
  });
  resolved.note = resolved.note.filter(item => {
    if (stablePageAddress(item.tab)) return true;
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

export function createTabActions({api, libraryUrl, listWindows, getGroupTitles, getSettings, save,
  autoClose, isPristineBlank, isLiveWindow}) {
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
    if (forgetNotes) await local.remove(pageNotesKey);
  }
  async function readNotes() {
    return (await local.get(pageNotesKey))[pageNotesKey] ?? {};
  }
  // The background's exclusive queue covers both note edits and review approval.
  async function writeNotes(updates) {
    if (!updates.size) return;
    const notes = await readNotes();
    for (const [hash, note] of updates) {
      if (note) notes[hash] = note;
      else delete notes[hash];
    }
    await local.set({[pageNotesKey]: notes});
  }
  async function notesFor(tabs) {
    const notes = await readNotes();
    if (!Object.keys(notes).length) return new Map();
    const matched = await Promise.all(tabs.map(async tab => {
      const address = stablePageAddress(tab);
      return [tab.id, address ? notes[await sha256(address)] : undefined];
    }));
    return new Map(matched.filter(([, note]) => note !== undefined));
  }
  async function applyNotes(actions, visible) {
    const current = new Map((await listTabs()).map(tab => [tab.id, tab]));
    const updates = new Map();
    let skipped = 0;
    for (const {tab, text} of actions) {
      const fresh = current.get(tab.id);
      const address = fresh && stablePageAddress(fresh);
      if (!address || !sameTab(tab, fresh) || !visible(fresh)) {
        skipped++;
        continue;
      }
      updates.set(await sha256(address), text);
    }
    await writeNotes(updates);
    return {noted: updates.size, skipped};
  }
  async function editNote({tabId, url, text}) {
    if (!validId(tabId) || !savedUrl(url, true) ||
        typeof text !== 'string' || text.length > MAX_TEXT_LENGTH)
      throw Error(t('errInvalidRequest'));
    const tab = await api.tabs.get(tabId).catch(() => null);
    const window = tab && !tab.incognito && await api.windows.get(tab.windowId).catch(() => null);
    if (!window || window.incognito || (window.type && window.type !== 'normal'))
      throw Error(t('errTabNotFound'));
    if (stablePageAddress(tab) !== url) throw Error(t('cleanupProtectedChanged'));
    await writeNotes(new Map([[await sha256(url), text.trim()]]));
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
  async function autoClosePlan(plan, copied, settings, context) {
    if ((await local.get(autoCloseSetting))[autoCloseSetting] !== true) return new Set();
    const windows = await listWindows();
    const fresh = windows.flatMap(window => window.tabs);
    const {close} = resolveCopiedPlan(plan, copied, fresh, settings, context);
    const closingIds = new Set(close.map(({tab}) => tab.id));
    // Keep tabs referenced by other preview actions available for approval.
    const referenced = new Set(plan.actions.filter(action => action.type !== 'close')
      .flatMap(action => action.tabs?.map(tab => tab.tabId) ?? [action.tabId]));
    const safeCandidates = close.map(({tab}) => tab).filter(tab =>
      !referenced.has(tab.id) && !isLiveWindow(tab.windowId) && canReopenAutomaticallyClosed(tab.url));
    if (!safeCandidates.length) return new Set();

    async function knownGroups() {
      const groups = await api.tabGroups?.query?.({}).catch(() => []);
      return new Map((groups ?? []).map(group => [group.id, group]));
    }

    async function check(previous, windows, groups, sessions) {
      const pristineBlank = (previous.url === 'about:blank' || SAFE_NEW_TAB_URL.test(previous.url))
        && await isPristineBlank(previous.id);
      const tabs = windows.flatMap(window => window.tabs)
        .filter(tab => (!(tab.groupId >= 0) || groups.has(tab.groupId))
          && (tab.id === previous.id || !closingIds.has(tab.id)));
      const tab = tabs.find(tab => tab.id === previous.id);
      if (!sameTab(previous, tab)) return false;
      return Boolean(safeCloseReason(tab, tabs, groups, Date.now(), settings, context, {pristineBlank, sessions}));
    }

    const groups = await knownGroups();
    const sessions = await autoClose.hasSessions();
    const candidates = [];
    for (const tab of safeCandidates) {
      if (await check(tab, windows, groups, sessions)) candidates.push(tab);
    }
    return autoClose.close(candidates, async entry => {
      if ((await local.get(autoCloseSetting))[autoCloseSetting] !== true || isLiveWindow(entry.windowId)) return false;
      const groups = await knownGroups();
      const sessions = await autoClose.hasSessions();
      return check(entry, await listWindows(), groups, sessions);
    });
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
    for (const {tab, keeper} of review.close) {
      const fresh = await liveTab(tab);
      if (applicable(fresh) && (!keeper || await liveTab(keeper))) approved.set(tab.id, {fresh, keeper});
    }
    const close = async ids => {
      const removed = [];
      for (const id of ids) {
        const {fresh, keeper} = approved.get(id);
        const tab = await liveTab(fresh);
        if (!applicable(tab) || (keeper && !await liveTab(keeper))) continue;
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
    const tabs = [...approved.values()].map(({fresh}) => fresh);
    const blank = tabs.filter(isBlank);
    const addressed = tabs.filter(tab => !isBlank(tab));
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
          await api.tabGroups.update(groupId, {title: action.title, color: action.color,
            ...('collapsed' in action ? {collapsed: action.collapsed} : {})});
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

  // The masked list a local agent reads, with the tabs it was made from.
  async function agentTabs() {
    const {settings, context} = await contextFor({});
    const tabs = await listTabs();
    const data = snapshot(tabs, await getGroupTitles([{tabs}]), settings, context);
    const shared = new Set(data.tabs.map(tab => tab.tabId));
    return {snapshot: data, tabs: tabs.filter(tab => shared.has(tab.id))};
  }

  async function run(request, sender, agentCopy) {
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
        const {blank, domains, duplicates} = groupTabs(tabs.map(tab => ({...tab,
          protectionReason: closeReason(tab, settings, context)})), settings, context);
        return {listId, groups: {
          blank: blank.map(reviewTab),
          domains: domains.map(({domain, tabs}) => ({domain, tabs: tabs.map(reviewTab)})),
          duplicates: duplicates.map(({key, keep, extras}) => ({
            key: reviewAddress(key), keep: reviewTab(keep), extras: extras.map(reviewTab)
          }))
        }};
      }
      case 'cleanup-preview': {
        if (!state.listing || request.listId !== state.listing.listId || !Array.isArray(request.tabIds) ||
            !request.tabIds.every(validId)) throw Error(t('errInvalidRequest'));
        const review = cleanupReview(request.tabIds, state.listing.tabs, await listTabs(), settings, context, request.quick === true);
        const previewId = crypto.randomUUID();
        await writeState(owner, {...state, review: {close: review.close, rejectedCount: review.rejected.length, previewId}});
        return {close: review.close.map(({keeper, ...action}) => reviewAction(action)), rejected: review.rejected.map(reviewAction), previewId};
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
        const copied = agentCopy ?? state.copied;
        if (!copied) return {snapshotRequired: true};
        // Nobody chose an agent's plan yet, so its tabs never close before approval.
        const closed = agentCopy ? new Set() : await autoClosePlan(parsed.plan, copied, settings, context);
        // Keep action indices stable for the group review.
        const remaining = closed.size ? {...parsed.plan, actions: parsed.plan.actions.map(action =>
          action.type === 'close' && closed.has(action.tabId) ? null : action)} : parsed.plan;
        const review = aiReview(remaining, copied, await listTabs(), settings, context, api);
        const previewId = crypto.randomUUID();
        // Only explicit note actions need their text after approval.
        const close = review.close.map(({tab}) => ({tab}));
        const keep = review.keep.map(({tab}) => ({tab}));
        const note = review.note.map(({tab, note, reason}) => ({tab, text: note?.trim() || reason.trim()}));
        const group = review.group.map(({title, color, tabs, actionIndex, collapsed}) => ({
          title, color, tabs: tabs.map(({tab}) => ({tab})), originalSize: parsed.plan.actions[actionIndex].tabs.length,
          ...(collapsed !== undefined ? {collapsed} : {})
        }));
        const order = review.order.map(({tabs}) => ({tabs: tabs.map(({tabId, tab}) => ({tabId, tab}))}));
        await writeState(owner, {...state, review: {close, keep, group, order, note, rejectedCount: review.rejected.length, previewId, ai: true}});
        const reviewGroup = action => ({...action, tabs: action.tabs.map(reviewAction)});
        return {...review, previewId, close: review.close.map(reviewAction), keep: review.keep.map(reviewAction),
          note: review.note.map(reviewAction), rejected: review.rejected.map(reviewAction),
          group: review.group.map(reviewGroup), order: review.order.map(reviewGroup),
          ...(closed.size ? {automaticallyClosed: closed.size, journal: await autoClose.status()} : {})};
      }
      case 'apply-tab-preview': {
        if (!state.review || request.previewId !== state.review.previewId) throw Error(t('errInvalidRequest'));
        await writeState(owner, {...state, review: undefined});
        return apply(state.review, {settings, context});
      }
    }
  }
  return {run, clear, notesFor, editNote, agentTabs};
}
