import {t,tp,bcp47} from './i18n.js';
import {cleanupChoices,quickCleanupIds} from './open-tabs.js';
import {TAB_GROUP_COLORS} from './plan.js';
import {showDialog} from './settings-dialog.js';

const $ = id => document.getElementById(id);

function element(tag, value, className) {
  const node = document.createElement(tag);
  if (value) node.textContent = value;
  if (className) node.className = className;
  return node;
}

const reasonKeys = {
  own:'cleanupProtectedOwn', incognito:'cleanupProtectedIncognito', pinned:'cleanupProtectedPinned',
  audible:'cleanupProtectedAudible', active:'cleanupProtectedActive', allowlist:'cleanupProtectedAllowlist',
  gone:'cleanupProtectedGone', changed:'cleanupProtectedChanged', hidden:'cleanupProtectedHidden',
  unavailable:'cleanupProtectedUnavailable', unsupported:'cleanupProtectedUnsupported',
  'no-copy':'cleanupNoCopy'
};
const reasonLabel = reason => t(reasonKeys[reason] || 'cleanupActionSkipped');

function tabLabel(tab, fallback = '') {
  const url = tab?.pendingUrl || tab?.url || fallback;
  const node = element('span', '', 'review-tab');
  node.append(element('span', tab?.title || url || t('untitledOpenTab')));
  if (tab?.title && url) node.append(element('span', url, 'address'));
  return node;
}

function listSection(root, title, entries, row) {
  if (!entries.length) return;
  const list = element('ul','', 'review-list');
  for (const entry of entries) list.append(row(entry));
  root.append(element('h3',title),list);
}

function annotations(action) {
  return [...new Set([action.reason,action.note,action.why].filter(Boolean))];
}

function reviewRow(action, label) {
  const row = element('li');
  if (label) row.append(element('strong',label));
  if (action.tab || action.url) row.append(tabLabel(action.tab,action.url));
  if (action.tabs) {
    const tabs = element(action.ordered ? 'ol' : 'ul');
    for (const item of action.tabs) {
      const member = element('li');
      member.append(tabLabel(item.tab,item.url));
      tabs.append(member);
    }
    row.append(tabs);
  }
  for (const note of annotations(action)) row.append(element('p',note,'meta'));
  return row;
}

function rejectedRow(entry) {
  const action = entry.action || {};
  return reviewRow({...action, tab: entry.tab},reasonLabel(entry.reason));
}

function drawPreview(root, preview, ai) {
  root.replaceChildren();
  if (preview.summary) root.append(element('p',preview.summary));
  for (const note of annotations({note:preview.planNote,why:preview.planWhy}))
    root.append(element('p',note,'meta'));
  listSection(root,t('cleanupClose'),preview.close,item => reviewRow(item));
  if (ai) {
    listSection(root,t('cleanupByGroup'),preview.group,item =>
      reviewRow(item,t('aiPlanGroup',item.title,t('color_'+item.color))));
    listSection(root,t('aiPlanOrder'),preview.order,item => reviewRow({...item,ordered:true}));
    listSection(root,t('aiPlanKeep'),preview.keep,item => reviewRow(item));
    if (preview.note.length) root.append(element('p',t('aiPlanNoteStorage'),'meta'));
    listSection(root,t('aiPlanNote'),preview.note,item => reviewRow(item));
  }
  listSection(root,t('cleanupSkipped'),preview.rejected,rejectedRow);
}

export function openTabsReview({message,report,refresh}) {
  const scope = crypto.randomUUID();
  const ask = (type,fields) => message(type,{...fields,scope});
  const toggle = $('openTabsCleanup');
  const search = $('openTabsSearch');
  const listFilters = $('openTabsListFilters');
  const cleanupPanel = $('openTabsCleanupPanel');
  const cleanupList = $('openTabsCleanupList');
  const cleanupReview = $('openTabsCleanupReview');
  const cleanupReload = $('openTabsCleanupReload');
  const quickReview = $('openTabsQuickReview');
  const resultLine = $('openTabsResult');
  const autoCloseStrip = $('openTabsAutoClose');
  const autoCloseStatus = $('openTabsAutoCloseStatus');
  const undoAutoClose = $('openTabsUndoAutoClose');
  const dismissAutoClose = $('openTabsDismissAutoClose');
  const dialog = $('openTabsReviewDialog');
  const paste = $('openTabsAiText');
  const inspect = $('openTabsInspectPlan');
  const cancel = $('openTabsReviewCancel');
  const apply = $('openTabsReviewApply');
  const body = $('openTabsReviewBody');
  const dialogError = dialog.querySelector('.dialog-error');
  const selected = new Set();
  let listing;
  let quickIds = [];
  let previewId;
  let aiPreview;
  let agentPlan;
  let busy = false;
  let available = false;
  let revision = 0;
  let autoCloseBatch;

  function showAutoClose(batch) {
    autoCloseBatch = available ? batch : null;
    autoCloseStrip.hidden = !autoCloseBatch;
    const status = !autoCloseBatch ? '' : autoCloseBatch.unverified
      ? t('autoCloseUnverified',autoCloseBatch.count) : t('autoCloseCount',autoCloseBatch.count);
    if (autoCloseStatus.textContent !== status) autoCloseStatus.textContent = status;
    undoAutoClose.disabled = dismissAutoClose.disabled = busy || !autoCloseBatch;
  }

  function updateChoices() {
    const checkboxes = cleanupList.querySelectorAll('input');
    for (const checkbox of checkboxes) {
      const ids = checkbox.tabIds;
      const count = ids.filter(id => selected.has(id)).length;
      checkbox.checked = count === ids.length;
      checkbox.indeterminate = Boolean(count && count < ids.length);
    }
    cleanupReview.textContent = tp('cleanupReview',selected.size);
    cleanupReview.disabled = !selected.size || busy;
    quickReview.disabled = !quickIds.length || busy;
  }

  function choice(label, tabs) {
    const row = element('label','', 'cleanup-choice');
    const box = element('input');
    box.type = 'checkbox';
    box.tabIds = tabs.map(tab => tab.id);
    box.addEventListener('change',() => {
      for (const id of box.tabIds) {
        if (box.checked) selected.add(id);
        else selected.delete(id);
      }
      updateChoices();
    });
    row.append(box,label);
    return row;
  }

  function cleanupGroup(label, tabs, keep) {
    const card = element('article','', 'group cleanup-group');
    const heading = element('h3');
    heading.append(choice(element('span',label),tabs));
    const rows = element('ul','', 'tabs');
    if (keep) {
      const row = element('li');
      row.append(tabLabel(keep),element('span',t('aiPlanKeep'),'group-badge'));
      rows.append(row);
    }
    for (const tab of tabs) {
      const row = element('li');
      const item = choice(tabLabel(tab),[tab]);
      if (tab.protectionReason) item.append(element('span',reasonLabel(tab.protectionReason),'group-badge'));
      row.append(item);
      rows.append(row);
    }
    card.append(heading,rows);
    return card;
  }

  function drawCleanup() {
    if (!listing || !toggle.checked) return;
    const query = search.value;
    const {domains,duplicates,blank} = cleanupChoices(listing.groups,query,bcp47());
    const rows = [];
    if (duplicates.length) {
      rows.push(element('h2',t('cleanupDuplicates'),'view-title'));
      for (const {key,tabs,keep} of duplicates) rows.push(cleanupGroup(key,tabs,keep));
    }
    if (blank.length) rows.push(cleanupGroup(t('cleanupBlank'),blank));
    if (domains.length) {
      rows.push(element('h2',t('cleanupByDomain'),'view-title'));
      for (const {domain,tabs} of domains) rows.push(cleanupGroup(domain || t('cleanupBrowserPages'),tabs));
    }
    if (!rows.length) rows.push(element('p',t(query.trim() ? 'emptySearch' : 'emptyOpenTabs'),'meta'));
    cleanupList.replaceChildren(...rows);
    updateChoices();
  }

  function resetListing() {
    listing = undefined;
    quickIds = [];
    selected.clear();
    cleanupList.replaceChildren();
    updateChoices();
  }

  async function loadCleanup() {
    if (!available || !toggle.checked) return;
    const current = ++revision;
    resetListing();
    cleanupList.append(element('p',t('loading'),'meta'));
    try {
      const next = await ask('cleanup-list');
      if (current !== revision) return;
      listing = next;
      quickIds = quickCleanupIds(next.groups);
      drawCleanup();
    } catch (error) {
      if (current !== revision) return;
      cleanupList.replaceChildren();
      report(error);
    }
  }

  function setMode() {
    cleanupPanel.hidden = !toggle.checked;
    $('openTabsList').hidden = toggle.checked;
    listFilters.hidden = !available || toggle.checked;
    search.placeholder = t(toggle.checked ? 'searchOpenTabs' : 'searchOpenTabsWithNotes');
    search.setAttribute('aria-label',search.placeholder);
    if (toggle.checked) return loadCleanup();
    revision++;
    resetListing();
  }

  function showPreview(preview, ai, invoker) {
    aiPreview = ai;
    previewId = preview.previewId;
    $('openTabsReviewTitle').textContent = t(ai ? 'aiPlanReview' : 'cleanupReviewTitle');
    paste.hidden = true;
    inspect.hidden = true;
    apply.hidden = false;
    const actionable = preview.close.length ||
      (ai && (preview.group.length || preview.order.length || preview.keep.length || preview.note.length));
    apply.disabled = !actionable;
    apply.textContent = t(ai ? 'aiPlanApply' : 'cleanupConfirm');
    const help = $('openTabsReviewHelp');
    help.textContent = !actionable ? t(ai ? 'aiPlanEmpty' : 'cleanupNothingSelected')
      : preview.close.length ? t('cleanupPreviewHelp') : '';
    if (preview.automaticallyClosed) {
      help.textContent = [t('autoCloseCount',preview.automaticallyClosed), actionable ? help.textContent : '']
        .filter(Boolean).join(' · ');
    }
    drawPreview(body,preview,ai);
    cancel.disabled = false;
    showDialog(dialog, invoker);
    cancel.focus();
  }

  function openPaste() {
    if (busy || !available) return;
    previewId = undefined;
    agentPlan = undefined;
    $('openTabsReviewTitle').textContent = t('pasteAiPlan');
    $('openTabsReviewHelp').textContent = '';
    dialogError.textContent = '';
    body.replaceChildren();
    paste.value = '';
    paste.hidden = false;
    inspect.hidden = false;
    apply.hidden = true;
    showDialog(dialog);
    paste.focus();
  }

  async function run(work) {
    if (busy || !available) return;
    busy = true;
    dialogError.textContent = '';
    cleanupReview.disabled = quickReview.disabled = inspect.disabled = cancel.disabled = true;
    undoAutoClose.disabled = dismissAutoClose.disabled = true;
    try {
      await work();
    } catch (error) {
      report(error);
    } finally {
      busy = false;
      inspect.disabled = cancel.disabled = false;
      undoAutoClose.disabled = dismissAutoClose.disabled = !autoCloseBatch;
      updateChoices();
    }
  }

  function previewCopy(value) {
    if (!available) return;
    const manual = $('openTabsManualCopy');
    manual.value = value;
    showDialog($('openTabsCopyDialog'));
    manual.focus();
    manual.select();
  }

  $('openTabsCopyConfirm').addEventListener('click',async () => {
    const manual = $('openTabsManualCopy');
    try {
      await navigator.clipboard.writeText(manual.value);
      if (available) {
        $('openTabsCopyDialog').close();
        resultLine.textContent = t('aiTabListCopied');
      }
    } catch {
      manual.focus();
      manual.select();
    }
  });

  toggle.addEventListener('change',setMode);
  search.addEventListener('input',drawCleanup);
  cleanupReload.addEventListener('click',loadCleanup);
  const reviewCleanup = (tabIds, quick = false) => run(async () => {
    if (!listing || !tabIds.length) return;
    const current = revision;
    const preview = await ask('cleanup-preview',{listId:listing.listId,tabIds,quick});
    agentPlan = undefined;
    if (available && toggle.checked && current === revision)
      showPreview(preview,false,quick ? quickReview : cleanupReview);
  });
  cleanupReview.addEventListener('click',() => reviewCleanup([...selected]));
  quickReview.addEventListener('click',() => reviewCleanup(quickIds,true));
  $('openTabsCopyAi').addEventListener('click',() => run(async () => {
    const tabList = await ask('ai-tab-snapshot');
    const prompt = t('aiTabListPrompt',TAB_GROUP_COLORS.join(', ')) + ' ' + t('aiTabListNotePrompt');
    previewCopy(prompt + '\n\n' + JSON.stringify(tabList,null,2));
  }));
  $('openTabsPasteAi').addEventListener('click',openPaste);
  inspect.addEventListener('click',() => run(async () => {
    const text = paste.value;
    const preview = await ask('ai-plan-preview',{text});
    if (preview.automaticallyClosed) showAutoClose(preview.journal);
    // A plan edited while it was being inspected stays editable.
    if (!available || !dialog.open || paste.value !== text) {
      if (preview.automaticallyClosed) await refresh();
      return;
    }
    if (preview.invalid || preview.snapshotRequired) {
      dialogError.textContent = t(preview.invalid ? 'aiPlanInvalid' : 'aiPlanSnapshotRequired');
      paste.focus();
    } else showPreview(preview,true);
    if (preview.automaticallyClosed) await refresh();
  }));
  undoAutoClose.addEventListener('click',() => run(async () => {
    if (!autoCloseBatch) return;
    const {alreadyOpen,failed,journal} = await ask('undo-auto-close',{id:autoCloseBatch.id});
    showAutoClose(journal);
    resultLine.textContent = [
      alreadyOpen ? t('autoCloseUndoAlreadyOpen',alreadyOpen) : '',
      failed ? t('autoCloseUndoFailed',failed) : ''
    ].filter(Boolean).join(' · ');
    if (!journal) $('openTabsPasteAi').focus();
    if (toggle.checked) await loadCleanup();
    await refresh();
  }));
  dismissAutoClose.addEventListener('click',() => run(async () => {
    if (!autoCloseBatch) return;
    showAutoClose(await ask('dismiss-auto-close',{id:autoCloseBatch.id}));
    if (available) $('openTabsPasteAi').focus();
  }));
  cancel.addEventListener('click',() => dialog.close());
  dialog.addEventListener('cancel',event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close',() => { paste.value = ''; });
  $('openTabsCopyClose').addEventListener('click',() => $('openTabsCopyDialog').close());
  $('openTabsCopyDialog').addEventListener('close',() => { $('openTabsManualCopy').value = ''; });
  apply.addEventListener('click',() => run(async () => {
    if (!previewId || apply.disabled) return;
    apply.disabled = true;
    const title = $('openTabsReviewTitle');
    title.focus();
    let outcome;
    try {
      outcome = await ask('apply-tab-preview',{previewId,agentPlan});
    } catch (error) {
      cancel.disabled = false;
      cancel.focus();
      throw error;
    }
    dialog.close();
    if (!available) return;
    const {closed,skipped,grouped,ordered,kept,noted} = outcome;
    resultLine.textContent = aiPreview ? t('aiPlanResult',closed,grouped,ordered,kept,skipped)
      : t('cleanupResult',closed,skipped);
    if (noted) resultLine.textContent += ' · ' + t('aiPlanNotesSaved',noted);
    if (toggle.checked) {
      if (!aiPreview && (document.activeElement === cleanupReview || document.activeElement === quickReview ||
        document.activeElement === document.body || dialog.contains(document.activeElement)))
        cleanupReload.focus();
      await loadCleanup();
    }
    await refresh();
  }));

  return {
    showAutoClose,
    // Resolves to false when the plan is no longer waiting.
    async reviewAgentPlan(id, invoker) {
      let found = true;
      await run(async () => {
        const preview = await ask('agent-plan-preview',{id});
        found = Boolean(preview);
        if (!found || !available) return;
        agentPlan = id;
        showPreview(preview,true,invoker);
      });
      return found;
    },
    setAvailable(value) {
      if (available === value) return;
      available = value;
      $('openTabsTools').hidden = !value;
      if (!value) toggle.checked = false;
      setMode();
      if (value) return;
      showAutoClose(null);
      resultLine.textContent = '';
      dialog.close();
      $('openTabsCopyDialog').close();
    },
    async copyWindow(windowId, ids, format) {
      await run(async () => {
        const {tabs} = await ask('ai-tab-snapshot',{contextOnly:true});
        previewCopy(format(tabs.filter(tab => tab.windowId === windowId && ids.has(tab.tabId))));
      });
    }
  };
}
