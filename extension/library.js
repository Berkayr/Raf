import {LEGACY_AUTO_NAME,migrateUiPrefs,visibleFolderIds,hasAiHistory} from './settings-migration.js';
import {openMode, restoreTabs, restoreGroups, reminderTime, dueReminders, reminderRepeat, localDateTime, reconcileGroupCards,
  computeStatistics, timeBuckets, openingPlan, matchesColorAndTag, sortGroups,
  requireOpenTabs, toggleGroupList, cleanUrl, hasTabs, siteTotals, normalizeNumericSettings, isAutoNamed, automaticGroupLabel} from './core.js';
import {startupWithGroups} from './group-pages.js';
import {createLibraryTab,opensInBackground,openTargetWindow,keepFocus,focusFirstOpened} from './tab-opening.js';
import {savedPlace} from './window-place.js';
import {initI18n,applyI18n,t,tp,has,backupReasonLabel,bcp47,direction,LOCALES,NATIVE_NAMES,storedLanguage} from './i18n.js';
import {api as chrome,supports,initPanelClose} from './platform.js';
import {ACCENTS,THEME_PRESETS,applyAppearance,loadAppearance,saveAppearance,imageToDataUrl} from './appearance.js';
import {savedUrl,typedUrl,consumeErrorQuery} from './saved-url.js';
import {DEFAULT_ALLOWLIST} from './cleanup.js';
import {aiModeChange,parseSiteList,appendDonation,settingsTabs,showDialog,saveAutoCloseSetting} from './settings-dialog.js';
import {autoCloseSetting} from './auto-close-journal.js';
import {idleSleepSetting,IDLE_SLEEP_HOURS} from './idle-sleep.js';
import {agentBridgeSetting} from './agent-bridge.js';
import {createSavedAddresses,skipSavedSetting} from './saved-addresses.js';
import {findSavedTabs,helperTimeMatches,searchedTabs,searchHelperFolders,hasOperators,nameMatcher,splitSiteTerm,tabMatcher} from './search-matching.js';
import {syncMirror,mirrorHandle,backupHandle} from './folder-mirror.js';
import {runFolderBackup,configureFolderBackup,disableFolderBackup,backupStale,exportDocument,STATE_KEY as BACKUP_KEY} from './folder-backup.js';
import {groupExportFormats,prepareImport} from './import-export.js';
import {withoutBookmarkIcons} from './link-files.js';
import {appendTabs} from './add-to-group.js';
import {libraryShortcut} from './library-shortcuts.js';
import {commandPalette} from './command-palette.js';
import {droppedLinks, savedTabDrop, showDropTargets, transferSavedTab} from './saved-tab-drop.js';
import {filterOpenTabs,agentTabs,updateOpenTabCount,DEFAULT_OPEN_TABS_WARNING_THRESHOLD} from './open-tabs.js';
import {readBrowserImport,withBrowserImport} from './browser-import.js';
import {openTabsReview} from './open-tabs-review.js';
import {MAX_TEXT_LENGTH} from './plan.js';
import {sortPlan} from './tab-sort.js';
import {rangeSelect} from './range-select.js';
import {putBack} from './saved-tab-restore.js';
import {branch,moveRow,openerPairs,tabTree,visibleRows,withoutRows} from './tab-tree.js';
import {createChangeTracker} from './refresh-changes.js';
import {createReceipt,receiptText,runGroups,stillSaved,trashOpened} from './open-receipt.js';

await initI18n(chrome);
applyI18n(document);
await initPanelClose(document.getElementById('closePanel'), chrome, window);
// Use the UI locale for dates and numbers.
const LOCALE=bcp47();

const $ = id => document.getElementById(id);
let storageState = {storageMode:'helper',permitted:false};
let settingsNav;
let refreshFailed = false;
const state = {
  groups: [],
  docs: new Map(),
  folders: [],
  settings: {},
  selected: new Set(),
  selectedTabs: new Map(),
  colorFilter: null,
  tagFilter: null,
  siteFilter: null,
  siteSubdomains: false,
  view: 'all',
  layout: 'folder',
  query: new URLSearchParams(location.search).get('q') || '',
  searchIds: null,
  searchLimited: false
};
let visibleLimit=30;
const expandedGroups=new Set();
const collapsedGroups=new Set();
const collapsedBranches=new Set();
let pageObserver;
const pendingDocuments=new Map();
// Counts refreshes that dropped a cached document, so an older read in flight is not cached again.
const documentAges=new Map();
function forgetDocument(id){documentAges.set(id,(documentAges.get(id)||0)+1);state.docs.delete(id);}
let documentBatchScheduled=false;
function scheduleDocumentBatch(){
  if(documentBatchScheduled)return;
  documentBatchScheduled=true;
  queueMicrotask(async()=>{
    documentBatchScheduled=false;
    const batch=[...pendingDocuments].slice(0,30);
    for(const [id] of batch)pendingDocuments.delete(id);
    const ages=new Map(batch.map(([id])=>[id,documentAges.get(id)]));
    const read=async entries=>{
      const response=await ask({op:'read_many',ids:entries.map(([id])=>id)});
      for(const [id,callbacks] of entries){
        const value=response.documents[id];
        if(ages.get(id)===documentAges.get(id)){
          state.docs.set(id,value);
          if(state.docs.size>90)state.docs.delete(state.docs.keys().next().value);
        }
        for(const callback of callbacks)callback.resolve(value);
      }
    };
    const fail=(callbacks,error)=>{for(const callback of callbacks)callback.reject(error);};
    try{await read(batch);}
    catch(error){
      // One missing or oversized group must not blank every card in the batch.
      if(batch.length===1)fail(batch[0][1],error);
      else for(const entry of batch)await read([entry]).catch(error=>fail(entry[1],error));
    }
    if(pendingDocuments.size)scheduleDocumentBatch();
  });
}
function loadDocument(group){
  if(state.docs.has(group.id))return Promise.resolve(state.docs.get(group.id));
  return new Promise((resolve,reject)=>{
    const waiters=pendingDocuments.get(group.id)||[];
    waiters.push({resolve,reject});pendingDocuments.set(group.id,waiters);
    scheduleDocumentBatch();
  });
}
const openingError=consumeErrorQuery(location,history);
let pendingNotice=openingError ? t('noticeSaveFailed',openingError) : '';
const takePendingNotice=()=>{const value=pendingNotice;pendingNotice='';return value;};
const message = async (type, fields={}) => {
  const response = await chrome.runtime.sendMessage({type,...fields});
  if (!response?.ok) throw Error(response?.error || t('errHelper'));
  return response.result;
};
const ask = payload => message('native',{modeAtRequest:storageState.storageMode,payload:{...payload,_locale:LOCALE}});
const clearDialogError = dialog => {
  const box = dialog?.querySelector('#settingsError, #importError, .dialog-error');
  if (box) box.textContent = '';
};
const report = error => {
  const msg = error?.message || String(error);
  const openDialog = document.querySelector('dialog[open]');
  const dialogTarget = openDialog?.querySelector('#settingsError, #importError, .dialog-error');
  const target = dialogTarget || ($('onboardingError') && !$('onboarding').hidden ? $('onboardingError') : $('alert'));
  const notice = (target === $('alert') || target === $('onboardingError')) ? takePendingNotice() : '';
  target.textContent = notice ? `${notice} ${msg}` : msg;
};
const guarded = fn => async (...args) => {
  try { await fn(...args); } catch (error) { report(error); }
};
const button = (label, fn) => {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = label;
  element.addEventListener('click', async event => {
    event.stopPropagation();
    try { await fn(event); } catch(error) { report(error); }
  });
  return element;
};
const text = (tag, value, className) => {
  const element = document.createElement(tag);
  element.textContent = value ?? '';
  if (className) element.className = className;
  return element;
};
const colors=['grey','blue','red','yellow','green','pink','purple','cyan','orange'];
const colorNames=Object.fromEntries(colors.map(color=>[color,t('color_'+color)]));
const colorOptions=[['',t('none')],...colors.map(color=>[color,colorNames[color]])];
const statusOptions=[['',t('none')],['to_read',t('statusToRead')],['in_progress',t('statusInProgress')],['done',t('statusDone')]];
const reasonLabel=code=>has('reason_'+code)?t('reason_'+code):code||t('reason_other');
const tagText=value=>(value||[]).join(', ');
const parseTags=value=>[...new Set(value.split(',').map(x=>x.trim().toLocaleLowerCase(LOCALE))
  .filter(Boolean))];
const colorDot=(color,meaning='')=>{
  const dot=text('span','',`color-dot color-${color||'none'}`);
  dot.title=meaning||colorNames[color]||t('noColor');
  return dot;
};
function createLanguageSelect(id){
  const select=document.createElement('select');
  select.id=id;
  for(const [value,label] of [['auto',t('languageAuto')],...LOCALES.map(code=>[code,NATIVE_NAMES[code]])]){
    const option=text('option',label);option.value=value;select.append(option);
  }
  storedLanguage(chrome).then(value=>{select.value=value;});
  select.addEventListener('change',guarded(async()=>{
    await chrome.storage.local.set({uiLanguage:select.value});
    chrome.runtime.sendMessage({type:'settings-changed'}).catch(()=>{});
    location.reload();
  }));
  return select;
}
async function editTags(groups){
  const all=[...new Set(state.groups.flatMap(g=>g.tags||[]))].sort();
  const current=groups.length===1?tagText(groups[0].tags):'';
  const answer=await editFields(t('tags'),[{label:t('tagsHint',all.join(', ')),
    value:current,suggestions:all}]);
  if(!answer||(groups.length===1&&answer[0]===current))return;
  const labels=parseTags(answer[0]);
  for(const group of groups)await change(group,{tags:labels});
}
async function editColor(groups){
  const current=groups.length===1?groups[0].color||'':'';
  const answer=await editFields(t('color'),[{label:t('colorHint'),value:current,options:colorOptions}]);
  if(!answer||(groups.length===1&&answer[0]===current))return;
  for(const group of groups)await change(group,{color:answer[0]||null});
}
async function editImportance(group){
  const options=[['',t('none')],...[1,2,3,4,5].map(n=>[String(n),String(n)])];
  const current=String(group.priority||'');
  const answer=await editFields(t('importance'),[{label:t('importanceHint'),value:current,options}]);
  if(answer&&answer[0]!==current)await change(group,{priority:answer[0]?Number(answer[0]):null});
}
async function splitGroup(group){
  const current=await doc(group);
  if(current.tabs.length<2)throw Error(t('errSplitNeedsTwo'));
  const answer=await editFields(t('splitGroup'),[
    {label:t('topic'),value:group.topic||group.name},
    {label:t('splitSize'),value:'12',type:'number'},
    {label:t('splitPicked'),value:''}]);
  if(!answer)return;
  const size=Math.max(1,Number(answer[1])||12);
  const tabs=current.tabs;
  let parts=[];
  if(answer[2].trim()){
    const indices=new Set(answer[2].split(',').map(x=>Number(x.trim())-1));
    const picked=tabs.filter((_,i)=>indices.has(i));
    if(!picked.length||picked.length===tabs.length)throw Error(t('errSplitPick'));
    parts=[tabs.filter((_,i)=>!indices.has(i)),picked];
  }else{
    for(let i=0;i<tabs.length;i+=size)parts.push(tabs.slice(i,i+size));
  }
  if(parts.length<2)throw Error(t('errSplitNoSecond'));
  const topic=answer[0].trim()||group.name;
  const clusters=parts.map((part,i)=>({existing:i===0,name:group.name,
    part:{order:i+1,total:parts.length},tabs:part.map(t=>t.id)}));
  const result=await ask({op:'organize',author:'user',plan:{ops:[
    {op:'split_group',group:group.id,expected_revision:current.fields.revision,
      topic:topic,clusters}]}});
  await refresh();
  const failed=result?.ops?.find(item=>item.status==='rejected');
  if(failed)throw Error(failed.error);
}
const SORT_LABELS={title:'sortTabsByTitle',address:'sortTabsByAddress',added:'sortTabsByAdded'};
let sortUndo;
function showSortNotice(message,undo){
  sortUndo=undo;
  $('sortNoticeText').textContent=message;
  $('sortUndo').hidden=!undo;
  $('sortNotice').hidden=false;
}
// Sorting is one organize step, so a single undo restores the previous order (helper: journal, browser: old order).
async function sortGroupTabs(group,key){
  const current=await doc(group);
  const plan=sortPlan({id:group.id,revision:current.fields.revision},current.tabs,key,LOCALE);
  if(!plan){showSortNotice(t('tabsAlreadySorted'));return;}
  const before=current.tabs.map(tab=>tab.id);
  const viaHelper=storageState.storageMode==='helper';
  const result=await ask({op:'organize',author:'user',plan});
  const failed=result.ops?.find(item=>item.status==='rejected');
  if(failed)throw Error(failed.error);
  await refresh();
  showSortNotice(t('tabsSorted',group.name),async()=>{
    // Browser storage also returns a journal name, but only the helper can replay it.
    if(viaHelper&&result.journal)await ask({op:'undo_organize',journal:result.journal});
    else{
      const latest=await ask({op:'read',id:group.id});
      await ask({op:'organize',author:'user',plan:{ops:[{op:'sort_tabs',group:group.id,
        expected_revision:latest.fields.revision,order:before}]}});
    }
    await refresh();
    $('sortNotice').hidden=true;
  });
}
function editFields(title, fields, confirmLabel=t('save'), save) {
  return new Promise(resolve => {
    const dialog = $('editDialog');
    const body = $('editFields');
    clearDialogError(dialog);
    $('editTitle').textContent = title;
    body.replaceChildren();
    const controls = fields.map(field => {
      const label = text('label', field.label);
      const tag = field.options ? 'select' : field.multiline ? 'textarea' : 'input';
      const control = document.createElement(tag);
      if (field.options) {
        for (const [value, name] of field.options) {
          const option = text('option', name);
          option.value = value;
          control.append(option);
        }
      } else if (!field.multiline) control.type = field.type || 'text';
      if(field.pattern){control.required=true;control.pattern=field.pattern;}
      if(field.maxLength!==undefined)control.maxLength=field.maxLength;
      control.value = field.value ?? '';
      label.append(control);
      if(field.suggestions?.length && control.tagName==='INPUT'){
        const choices=document.createElement('datalist');
        choices.id=`tag-suggestions-${Math.random().toString(36).slice(2)}`;
        control.setAttribute('list',choices.id);
        const update=()=>{
          choices.replaceChildren();
          const parts=control.value.split(',');
          const prefix=parts.slice(0,-1).map(x=>x.trim()).filter(Boolean);
          const tail=parts.at(-1).trim().toLocaleLowerCase(LOCALE);
          for(const suggestion of field.suggestions.filter(x=>x.includes(tail)&&!prefix.includes(x))){
            const option=document.createElement('option');
            option.value=[...prefix,suggestion].join(', ');choices.append(option);
          }
        };
        control.addEventListener('input',update);update();body.append(choices);
      }
      body.append(label);
      return control;
    });
    const initialValues = controls.map(control => control.value);
    const confirmButton = $('confirmEdit');
    const cancelButton = $('cancelEdit');
    const done = async accepted => {
      if(confirmButton.disabled)return;
      if(accepted)controls.forEach((control,index)=>{
        if(fields[index].trim)control.value=control.value.trim();
      });
      if(accepted && !controls.every(control=>control.reportValidity()))return;
      const values = accepted ? controls.map(control => control.value) : null;
      if(accepted && save){
        const inputs = [...controls, confirmButton, cancelButton];
        const focused = document.activeElement;
        inputs.forEach(control=>{control.disabled=true;});
        clearDialogError(dialog);
        try {
          await save(values,initialValues);
        } catch(error) {
          dialog.querySelector('.dialog-error').textContent=error?.message||String(error);
          return;
        } finally {
          inputs.forEach(control=>{control.disabled=false;});
          if(inputs.includes(focused))focused.focus();
        }
      }
      dialog.close();
      resolve(values);
    };
    confirmButton.textContent=confirmLabel;
    confirmButton.onclick = () => done(true);
    cancelButton.onclick = () => done(false);
    dialog.oncancel = event => {event.preventDefault();done(false);};
    showDialog(dialog);
    controls[0]?.focus();
  });
}
const folderName = id => state.folders.find(f=>f.id===id)?.name || id || t('noFolder');
const relativeDate = value => {
  if(!value)return '';
  const minutes=Math.max(0,Math.floor((Date.now()-new Date(value).getTime())/60000));
  if(minutes<1)return t('justNow');
  const format=new Intl.RelativeTimeFormat(LOCALE,{numeric:'auto'});
  if(minutes<60)return format.format(-minutes,'minute');
  const hours=Math.floor(minutes/60);
  if(hours<24)return format.format(-hours,'hour');
  const days=Math.floor(hours/24);
  if(days<30)return format.format(-days,'day');
  const months=Math.floor(days/30);
  return months<12?format.format(-months,'month'):format.format(-Math.floor(months/12),'year');
};
// Display relative and full timestamps together.
const dateTimeFormat=new Intl.DateTimeFormat(LOCALE,{dateStyle:'short',timeStyle:'short'});
const dateFormat=new Intl.DateTimeFormat(LOCALE,{dateStyle:'short'});
const fullDate = value => {
  const d=new Date(value);
  return Number.isNaN(d.getTime())?'':dateTimeFormat.format(d);
};
const shortDate = value => {
  const d=new Date(value);
  return Number.isNaN(d.getTime())?'':dateFormat.format(d);
};
const dateLabel = (value, className='datelabel') => {
  const el=text('span','',className);
  if(!value)return el;
  el.append(text('span',relativeDate(value),'rel'),text('span',' · '+fullDate(value),'abs'));
  el.title=value;
  return el;
};
const ICON_SHAPES={
    '★':'M12 2l3 6 6.5 1-4.7 4.6 1.1 6.5L12 17l-5.9 3.1 1.1-6.5L2.5 9 9 8z',
    '☆':'M12 2l3 6 6.5 1-4.7 4.6 1.1 6.5L12 17l-5.9 3.1 1.1-6.5L2.5 9 9 8z',
    '🔒':'M5 10V7a7 7 0 0114 0v3 M4 10h16v12H4z',
    '🔓':'M5 10V7a7 7 0 0113-3 M4 10h16v12H4z',
    '🗑':'M4 6h16 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7',
    'AI🔒':'M3 7h13v10H3z M5 11h2 M12 11h2 M6 15h7 M9 7V4 M18 13v-2a2 2 0 014 0v2 M17 13h6v8h-6z',
    '⋯':'M5 12h.1 M12 12h.1 M19 12h.1',
    '✎':'M4 20h4L19 9l-4-4L4 16z M13.5 6.5l4 4',
    '↳':'M5 4v7a4 4 0 004 4h10 M15 11l4 4-4 4',
    '📝':'M5 3h10l4 4v14H5z M14 3v5h5 M8 13h8 M8 17h5',
    '⏰':'M12 21a8 8 0 100-16 8 8 0 000 16z M12 9v4l2.5 2 M4 4l3-2 M20 4l-3-2',
    '✕':'M6 6l12 12 M18 6L6 18',
    '⚙':'M12 15a3 3 0 100-6 3 3 0 000 6z M19.4 13.5l1.6 1.2-2 3.4-1.9-.7a7 7 0 01-2.1 1.2L14.7 21h-4l-.3-2.4a7 7 0 01-2.1-1.2l-1.9.7-2-3.4 1.6-1.2a7 7 0 010-2.4L4.4 9.9l2-3.4 1.9.7a7 7 0 012.1-1.2L10.7 3h4l.3 2.4a7 7 0 012.1 1.2l1.9-.7 2 3.4-1.6 1.2a7 7 0 010 2.4z',
    '↶':'M9 14L4 9l5-5 M4 9h10.5a5.5 5.5 0 010 11H11'
};
function iconSvg(glyph){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
  const path=document.createElementNS('http://www.w3.org/2000/svg','path');
  path.setAttribute('d',ICON_SHAPES[glyph]);svg.append(path);
  return svg;
}
const iconButton = (glyph, label, fn, active=false) => {
  const b=button('',fn);
  b.className='icon'+(active?' on':'')+(glyph==='★'?' filled':'');
  b.title=label;
  b.setAttribute('aria-label',label);
  if(ICON_SHAPES[glyph])b.append(iconSvg(glyph));else b.textContent=glyph;
  return b;
};
function closeMenus(restoreFocus=false){
  let invoker=null;
  for(const menu of document.querySelectorAll('.menu.open')){
    menu.classList.remove('open');
    const toggle=menu.parentElement?.querySelector('[aria-haspopup="menu"]');
    if(toggle){
      toggle.setAttribute('aria-expanded','false');
      invoker||=toggle;
    }
  }
  if(restoreFocus&&invoker)invoker.focus();
}
const menuItems = menu => [...menu.querySelectorAll('.menuitem:not([hidden]):not(:disabled)')];
function openMenu(menu,toggle){
  menu.classList.add('open');
  toggle.setAttribute('aria-expanded','true');
  menuItems(menu)[0]?.focus();
}
document.addEventListener('click',()=>closeMenus(false));
document.addEventListener('focusin',event=>{
  const menu=document.querySelector('.menu.open');
  if(menu&&!menu.parentElement.contains(event.target))closeMenus(false);
});
const menuButton = items => {
  const wrap=text('div','', 'menuwrap');
  const menu=text('div','', 'menu');
  menu.setAttribute('role','menu');
  for(const [label,fn,opts] of items){
    const item=button(label,async e=>{closeMenus(true);await fn(e);});
    item.className='menuitem';
    item.setAttribute('role','menuitem');
    if(opts?.ai)aiTool(item);
    if(opts?.disabled)item.disabled=true;
    menu.append(item);
  }
  const toggle=iconButton('⋯',t('moreOptions'),()=>{
    const wasOpen=menu.classList.contains('open');
    closeMenus(false);
    if(!wasOpen)openMenu(menu,toggle);
  });
  toggle.setAttribute('aria-haspopup','menu');
  toggle.setAttribute('aria-expanded','false');
  wrap.append(toggle,menu);
  return wrap;
};
// Use the local Chromium favicon cache; Firefox has no equivalent.
const faviconUrl = address => {
  const u=new URL(chrome.runtime.getURL('/_favicon/'));
  u.searchParams.set('pageUrl',address);
  u.searchParams.set('size','32');
  return u.toString();
};
const setFavicon=(img,address)=>{
  if(supports.favicon&&savedUrl(address))img.src=faviconUrl(address);
  else img.hidden=true;
};
function savedLink(tab){
  const url=savedUrl(tab.url,true);
  const label=text(url?'a':'span',tab.title||tab.blocked_url||tab.url,'saved-tab-title');
  if(url)label.href=url;
  return label;
}
// Collapse a row or card that is about to be removed, so the content below slides up instead of jumping.
// Returns a function that restores the node if the action fails.
function foldAway(node){
  if(!node?.isConnected)return ()=>{};
  node.style.pointerEvents='none';
  const animation=matchMedia('(prefers-reduced-motion: reduce)').matches?null:node.animate(
    [{height:node.offsetHeight+'px',opacity:1,overflow:'hidden'},
      {height:'0px',opacity:0,paddingBlock:'0px',marginBlock:'0px',borderWidth:'0px',overflow:'hidden'}],
    {duration:180,easing:'ease-in',fill:'forwards'});
  return ()=>{animation?.cancel();node.style.pointerEvents='';};
}
let followHeld=null;
// A removed card pulls the list up by its height. Until it is gone, keep scrolling so that the next visible
// heading stays where it is on screen; near the top there is no room for that and the list slides up instead.
function foldCard(card){
  const cards=[...document.querySelectorAll('#groups [data-group-id]')];
  const gone=card.id,next=cards[cards.indexOf(card)+1]?.id;
  const topOf=id=>$(id)?.getBoundingClientRect().top;
  let top=topOf(next)??Infinity,at=window.scrollY;
  const hold=top<innerHeight&&at>=top-topOf(gone);
  const restore=foldAway(card);
  if(!hold)return restore;
  const root=document.documentElement;
  // The browser's own scroll anchoring would correct the same movement a second time.
  root.style.overflowAnchor='none';
  const follow=()=>{
    const now=topOf(next),y=window.scrollY;
    if(now===undefined)return;
    // Any other scroll is the user's, except when the shorter page cut the position off at its end.
    if(y>at||(y<at&&y<root.scrollHeight-innerHeight-1))top-=y-at;
    if(now!==top)window.scrollBy(0,now-top);
    at=window.scrollY;
  };
  const release=()=>{if(followHeld===follow){followHeld=null;root.style.overflowAnchor='';}};
  let goneAt=0;
  const frame=time=>{
    if(followHeld!==follow)return;
    follow();
    // The progress line above the list disappears just after the card.
    if(!$(gone))goneAt||=time;
    if(goneAt&&time-goneAt>300)release();else requestAnimationFrame(frame);
  };
  followHeld=follow;
  requestAnimationFrame(frame);
  return ()=>{restore();follow();release();};
}
const removesOnOpen=(group,event)=>{const mode=openMode(event,group.locked);return !mode.keep&&!mode.archive;};
async function openSavedRow(link,group,tab,event){
  const restore=removesOnOpen(group,event)?foldAway(link.closest('li')):()=>{};
  try{await open(group,tab,event);}
  catch(error){restore();throw error;}
}
function handleSavedLink(link,group,tab){
  if(!link.hasAttribute('href'))return;
  link.addEventListener('click',guarded(event=>{event.preventDefault();return openSavedRow(link,group,tab,event);}));
  link.addEventListener('auxclick',guarded(event=>{
    if(event.button===1){event.preventDefault();return open(group,tab,event);}
  }));
}
const addressLabel = address => {
  const mode = state.settings.address_display || 'full';
  if (mode === 'none') return '';
  try {
    const url = new URL(address);
    if (mode === 'domain') return url.hostname;
    if (mode === 'short') return url.hostname + url.pathname.slice(0, 32);
  } catch {}
  return address;
};

let refreshSequence=0;
const refreshChanges=createChangeTracker();
async function refresh() {
  if(!(storageState.permitted||storageState.revoked) ||
    (storageState.storageMode==='helper'&&!storageState.helperPermission))return;
  const sequence=++refreshSequence;
  const alertBefore=$('alert').firstChild;
  const previous = new Map(state.groups.map(group => [group.id, group]));
  const oldSettings = JSON.stringify(state.settings);
  const oldFolders = JSON.stringify(state.folders);
  let initial;
  try {
    initial = await startupWithGroups(ask);
    refreshFailed = false;
  } catch (error) {
    if(sequence!==refreshSequence)return;
    refreshFailed = true;
    if ($('status').textContent === t('loading')) $('status').textContent = t('errHelper');
    throw error;
  }
  const {groups:groups,settings:settings,folders:folders}=initial;
  const conflicts={files:storageState.storageMode==='helper'?initial.conflicts:[]};
  const liveSession=(await chrome.storage.session?.get('rafLiveSession'))?.rafLiveSession;
  if(sequence!==refreshSequence)return;
  // A message shown while this refresh was loading is newer than it, so it stays until the next refresh.
  const newerAlert=$('alert').firstChild&&$('alert').firstChild!==alertBefore;
  if(!newerAlert)$('alert').textContent = [
    takePendingNotice(),
    initial.invalid_settings ? t('invalidSettingsNotice') : '',
    initial.daily_backup_too_large ? t('dailyBackupTooLarge') : '',
    conflicts.files.length ? tp('syncConflicts',conflicts.files.length) : ''
  ].filter(Boolean).join(' ');
  if(!newerAlert)for(const path of conflicts.files) $('alert').append(button(path,()=>showConflict(path)));
  const changed = refreshChanges.changed(previous, groups);
  for (const id of previous.keys()) if (!groups.some(group => group.id === id)) forgetDocument(id);
  for (const id of changed) forgetDocument(id);
  state.groups = groups;
  state.liveSession = liveSession;
  if(uiPrefs.showAiTools===undefined){
    state.aiToolsInferred ||= hasAiHistory(groups);
    if(storageState.storageMode==='helper'&&!state.aiHistoryChecked){
      state.aiHistoryChecked=true;
      try{
        const [suggestions,journals]=await Promise.all([ask({op:'list_suggestions'}),ask({op:'organize_journals'})]);
        state.aiToolsInferred ||= hasAiHistory(groups,suggestions.suggestions,journals.journals);
      }catch{state.aiHistoryChecked=false;}
    }
  }
  syncAiTools();
  state.settings = settings;
  state.folders = folders;
  state.dashboardMeta=initial;
  state.statsPromise=ask({op:'statistics'});
  $('status').textContent = tp('nGroups',groups.length);
  updateViewCounts();
  state.selected=new Set([...state.selected].filter(id=>state.groups.some(g=>g.id===id)));
  for(const id of [...state.selectedTabs.keys()])if(!state.groups.some(g=>g.id===id))state.selectedTabs.delete(id);
  const oldSearch = state.searchIds && [...state.searchIds].sort().join(',');
  await searchNow(false);
  if(sequence!==refreshSequence)return;
  syncSearchLimit();
  syncExportReminder();
  const newSearch = state.searchIds && [...state.searchIds].sort().join(',');
  const stableControls = oldSettings === JSON.stringify(settings) && oldFolders === JSON.stringify(folders) && oldSearch === newSearch;
  if (!stableControls || changed.size || previous.size !== groups.length || !previous.size) {
    // Load the tabs of changed on-screen cards first: a card redrawn without them paints short and the list jumps.
    await Promise.all([...changed].filter(id=>$(id)).map(id=>loadDocument({id}).catch(()=>{})));
    if(sequence!==refreshSequence)return;
    const card=document.activeElement?.closest?.('[data-group-id]');
    state.pendingFocus=card && (!stableControls || changed.has(card.dataset.groupId))?{id:card.dataset.groupId,
      index:[...card.querySelectorAll('button,input,a,h2[tabindex]')].indexOf(document.activeElement)}:null;
    const openMenus=[...document.querySelectorAll('.group:has(.menu.open)')].map(node=>node.dataset.groupId);
    const scroll=window.scrollY;
    render(stableControls && previous.size > 0, changed);
    refreshChanges.rendered();
    for(const id of openMenus){
      const wrap=$('groups').querySelector(`[data-group-id="${id}"] .menuwrap`);
      if(wrap)openMenu(wrap.querySelector('.menu'),wrap.querySelector('[aria-haspopup="menu"]'));
    }
    if(window.scrollY!==scroll)window.scrollTo(0,scroll);
    followHeld?.();
  }
  renderDashboard().catch(report);
}

function searchPayload(){
  return {op:'search',query:state.query,starred:$('filterStar').checked,with_notes:$('filterNote').checked,
    task:$('filterTask').checked,archived:$('filterArchive').checked,named:$('filterNamed').checked,
    case_sensitive:$('filterCase').checked,whole_word:$('filterWord').checked,
    startup:$('filterFrom').value,end:$('filterTo').value};
}
const hasSearchCriteria=payload=>Object.entries(payload).some(([key,value])=>
  key!=='op'&&key!=='folder'&&!!value);
// Older helpers look for the operators as literal text, and for several words as one phrase.
function checkOperators(query,result){
  if(hasOperators(query)&&!result.operators)throw Error(t('searchOperatorsHelperUpdate'));
}
let searchSequence=0;
async function searchNow(redraw=true){
  const sequence=++searchSequence;
  if(state.layout==='time'){
    state.searchIds=null;
    state.searchLimited=false;
    if(redraw)render();
    return;
  }
  const payload=searchPayload();
  const result=hasSearchCriteria(payload)?
    await (storageState.storageMode==='helper'?searchHelperFolders(ask,payload,state.folders):ask(payload)):null;
  if(sequence!==searchSequence||state.layout!=='folder')return;
  if(result)checkOperators(payload.query,result);
  state.searchIds=result?new Set(result.ids):null;
  state.searchLimited=!!result?.limited;
  if(redraw){
    const heading=document.activeElement.closest('#groups .toggle-title');
    const focusedGroup=heading?.closest('.group').id;
    render();
    if(focusedGroup)$(focusedGroup)?.querySelector('.toggle-title')?.focus({preventScroll:true});
  }
}

function syncSearchLimit(){
  $('searchLimit').hidden=state.layout!=='folder'||!state.searchLimited;
}

async function doc(group) {
  return loadDocument(group);
}

async function change(group, fields = {}, tabs = undefined, allowedRemoval = 0, snapshot) {
  // Use the snapshot the replacement tab list was built from, even after a refresh.
  const current = snapshot ?? await doc(group);
  await writeGroup(group,fields,tabs,allowedRemoval,current);
  await refresh();
}

function writeGroup(group, fields, tabs, allowedRemoval, current) {
  const payload = {op:'edit',id:group.id,expected_revision:current.fields.revision,expected_summary:current.summary,fields:fields};
  if (tabs !== undefined) payload.tabs = tabs;
  if(allowedRemoval)payload.allowed_decrease=allowedRemoval;
  return ask(payload);
}

async function readSavedGroup(group) {
  try {
    const {documents}=await ask({op:'read_many',ids:[group.id]});
    if(documents?.[group.id])return documents[group.id];
  } catch(error) {
    // Older helpers return only the ID for a missing group.
    if(error.message!==group.id && error.message!==`Group not found: ${group.id}`)throw error;
  }
  throw Error(t('errSavedGroupMissing'));
}

function savedTabReference(current, tab) {
  if(tab.id && current.tabs.filter(item=>item.id===tab.id).length===1)return {id:tab.id};
  return {id:tab.id,tab_position:current.tabs.indexOf(tab),group_summary:current.summary};
}

function savedTabIndex(current, selected, initial) {
  const sameId=tab=>tab.id===selected.id;
  if(selected.tab_position===undefined){
    const index=current.tabs.findIndex(sameId);
    return selected.id && index===current.tabs.findLastIndex(sameId)?index:-1;
  }
  const position=selected.tab_position;
  if(current.summary===selected.group_summary && current.tabs[position] && sameId(current.tabs[position]))return position;
  if(!initial)return -1;
  // A legacy ID is ambiguous once the matching rows themselves change.
  const before=initial.tabs.filter(sameId);
  const after=current.tabs.filter(sameId);
  if(JSON.stringify(before)!==JSON.stringify(after))return -1;
  return current.tabs.indexOf(after[before.indexOf(initial.tabs[position])]);
}

async function editSavedFields(group, title, fields, selected) {
  const initial=await readSavedGroup(group);
  const index=selected?savedTabIndex(initial,selected):-1;
  if(selected && index<0){
    await refresh();
    throw Error(t('errTabMissing'));
  }
  const item=selected?initial.tabs[index]:initial.fields;
  const controls=fields.map(field=>{
    const value=item[field.key];
    return {...field,value:String((field.format?field.format(value):value)??'')};
  });
  const saved=await editFields(title,controls,t('save'),
    async (values,initialValues)=>{
      const edits=fields.flatMap((field,i)=>values[i]===initialValues[i]?[]:[{...field,value:values[i]}]);
      if(!edits.length)return;
      const patch=Object.fromEntries(edits.map(({key,parse,value})=>[key,parse?parse(value):value]));
      const write=(current,target)=>selected
        ? writeGroup(group,{},current.tabs.map((tab,i)=>i===target?{...tab,...patch}:tab),0,current)
        : writeGroup(group,patch,undefined,0,current);
      try {
        await write(initial,index);
      } catch(error) {
        const latest=await readSavedGroup(group);
        if(latest.summary===initial.summary)throw error;
        const target=selected?savedTabIndex(latest,selected,initial):-1;
        if(selected && target<0)throw Error(t('errSavedTabChanged'));
        const updated=selected?latest.tabs[target]:latest.fields;
        if(edits.some(({key})=>JSON.stringify(updated[key]??'')!==JSON.stringify(item[key]??'')))
          throw Error(t('errSavedEditConflict'));
        await write(latest,target);
      }
    });
  if(saved)await refresh();
}

let containersMissing=0;
async function createTab(tab, mode, windowId, options={}) {
  return createLibraryTab(chrome,tab,mode,windowId,{...options,matchExisting:storageState.permitted,
    onContainerMissing:()=>{containersMissing++;}},state.settings);
}
function showMissingContainers(count=containersMissing){
  if(count)$('alert').append(' ',t('containerMissing',tp('nTabs',count)));
  containersMissing=0;
}

// A saved target this browser does not offer shows as "This window", which is what opening does with it.
function setOpenTarget(select, target){
  select.value=target;
  if(!select.value)select.value='current';
}

function confirmBulkOpen(count, defaults, missing){
  return new Promise(resolve=>{
    const dialog=$('openDialog');
    clearDialogError(dialog);
    $('openCount').textContent=tp('willOpenTabs',count);
    $('openMissing').hidden=!missing;
    $('openMissing').textContent=missing?t('openMissing',missing):'';
    setOpenTarget($('openTarget'),defaults.target);
    $('discard').checked=defaults.discard;
    $('openBatch').value=defaults.batch;
    const done=accepted=>{
      const result=accepted?{target:$('openTarget').value,discard:$('discard').checked,
        batch:Math.max(1,Number($('openBatch').value)||5),delay:Math.max(0,Number($('openDelay').value)||0)}:null;
      dialog.close();resolve(result);
    };
    $('confirmOpen').onclick=()=>done(true);
    $('cancelOpen').onclick=()=>done(false);
    dialog.oncancel=event=>{event.preventDefault();done(false);};
    showDialog(dialog);
  });
}

const matchesSelection=(tab,selected)=>tab.id===selected.id||(!tab.id&&tab.raw===selected.raw);
async function open(group, selected, event = {}, card = null) {
  return openItems([{group,tabs:selected?[selected]:null}],event,!!selected,card);
}

// Open multiple groups or tabs with one confirmation and one target window.
// Tabs open sequentially, in the background by default, keeping focus on Raf.
async function openItems(items, event = {}, single = false, card = null) {
  const prepared=[], skipped=[];
  let blockedAddress='', missing=0;
  for(const item of items){
    // A bulk selection can be older than the library, so it is checked against a fresh read.
    const current=single?await doc(item.group):await readSavedGroup(item.group);
    const tabs=item.tabs?current.tabs.filter(t=>item.tabs.some(s=>matchesSelection(t,s))):current.tabs;
    if(item.tabs){
      const gone=item.tabs.filter(s=>!current.tabs.some(tab=>matchesSelection(tab,s)));
      missing+=gone.length;
      for(const {id} of gone)state.selectedTabs.get(item.group.id)?.delete(id);
      if(!tabs.length)continue;
    }
    // Opening an empty group must not move it to trash.
    requireOpenTabs(tabs);
    const safe=tabs.filter(tab=>savedUrl(tab.url,true));
    for(const tab of tabs)if(!safe.includes(tab))skipped.push({group:item.group,tab});
    if(!blockedAddress){
      const bad=tabs.find(tab=>!savedUrl(tab.url,true));
      if(bad)blockedAddress=String(bad.blocked_url||bad.url||'').slice(0,200);
    }
    if(safe.length)prepared.push({group:item.group,current,tabs:safe});
  }
  if(missing&&!prepared.length&&!skipped.length){
    await refresh();
    updateSelectionBar();
    throw Error(t('errTabMissing'));
  }
  if(!prepared.length)throw Error(t('errUnopenable',blockedAddress));
  const total=prepared.reduce((n,item)=>n+item.tabs.length,0);
  const plan=openingPlan(total,single,state.settings);
  let options=plan;
  if(plan.confirm||missing){
    options=await confirmBulkOpen(total,options,missing);
    if(!options)return [];
  }
  const eventMode=openMode(event);
  // Opening a whole group empties it and moves it to trash: fold its card away once the user has confirmed.
  const restoreCard=card&&removesOnOpen(prepared[0].group,event)&&prepared[0].tabs.length===prepared[0].current.tabs.length?
    foldCard(card):()=>{};
  const background=opensInBackground(state.settings,eventMode);
  const self=storageState.permitted ? await Promise.resolve(chrome.tabs.getCurrent?.()).catch(()=>null) : null;
  let windowId;
  const target = eventMode.newWindow?'new':options.target;
  if(target==='new'){
    // A group opened whole goes back to where its window stood.
    const place=items.length===1&&!items[0].tabs ? await savedPlace(chrome.storage.local,items[0].group.id).catch(()=>{}) : undefined;
    windowId=(await openTargetWindow(chrome,background,place)).id;
  }
  let count=0, launched=0;
  const all=[];
  const showProgress=total>1;
  // Creation (and the batch delay) runs one at a time in source order; only discard waits overlap.
  let chain=Promise.resolve();
  const serial=fn=>{const step=chain.then(async()=>{
    const position=launched++;
    if(position && position%options.batch===0 && options.delay)await new Promise(resolve=>setTimeout(resolve,options.delay));
    return fn();
  });chain=step.catch(()=>{});return step;};
  const receipt=createReceipt();
  for(const {group,tab} of skipped)receipt.add(group.id,tab,'skipped');
  try {
    all.push(...await runGroups(prepared,{single,
      openGroup:async({group,current,tabs},attempts)=>{
        const mode = openMode(event, current.fields.locked);
        const created = new Array(tabs.length);
        const opened = await restoreTabs(tabs, async (tab,index) => {
          const attempt=attempts[index]={};
          const result = await createTab(tab, mode, windowId,{...options,target,single,serial,
            onExisting:()=>{attempt.reused=true;}});
          attempt.result=result;
          created[index]={tab,result,reused:attempt.reused};
          return result;
        }, async()=>{}, {...mode, keep:true}, current.fields.locked, {
          concurrency:single?1:3,
          onProgress:()=>{
            count++;
            if(showProgress)$('alert').textContent=tp('openingProgress',count,total);
          }
        });
        if (target === 'group' || target === 'collapsed') {
          await restoreGroups(created,chrome,current.fields.name||group.name,target==='collapsed',current.fields.color||'grey');
        }
        const pairs=openerPairs(current.tabs,created);
        // The tabs are open; without the relation they still have to leave the list.
        if(pairs.length)await message('link-openers',{pairs}).catch(error=>console.warn('Raf tab openers:',error));
        return opened;
      },
      record:({group,current},opened)=>recordOpened(group,current,opened,openMode(event, current.fields.locked)),
    },receipt));
  } catch(error) {
    restoreCard();
    // Some tabs may already have opened and left the saved group.
    await refresh().catch(()=>{});
    throw error;
  } finally {
    if(showProgress)$('alert').textContent='';
  }
  const result=receipt.result();
  if(result.exception)restoreCard();
  if(windowId&&background)await keepFocus(chrome,self);
  if(!single)await focusFirstOpened(chrome,all,background);
  await refresh();
  if(result.exception)showOpenReceipt(result);
  showMissingContainers();
  return all;
}

// Shown only when something did not open as asked; "Show in Raf" selects the rows that are still saved.
function showOpenReceipt(result){
  $('alert').textContent=receiptText(result);
  if(result.kept)$('alert').append(' ',button(t('moveToTrash'),async()=>{
    await trashOpened(result.kept.id,result.kept.summary,ask);
    $('alert').textContent='';
    await refresh();
  }));
  if(!result.left.size)return;
  $('alert').append(' ',button(t('showInRaf'),async()=>{
    const docs=new Map();
    for(const groupId of result.left.keys()){
      const group=state.groups.find(current=>current.id===groupId);
      if(group)docs.set(groupId,await doc(group).catch(()=>null));
    }
    const found=stillSaved(result.left,docs);
    if(!found.size){$('alert').textContent=t('openReceiptGone');return;}
    state.selected.clear();state.selectedTabs.clear();
    for(const [groupId,ids] of found)state.selectedTabs.set(groupId,ids);
    revealSavedGroup(state.groups.find(group=>group.id===found.keys().next().value));
    updateSelectionBar();
  }));
}

async function recordOpened(group,current,opened,mode){
  const time = new Date().toISOString();
  const fields = {reopen_history:[...(current.fields.reopen_history || []),
    {date:time, tab_count:opened.length, keep:mode.keep || current.fields.locked || mode.archive}]};
  if (mode.archive) fields.archived=true;
  const keep = mode.keep || current.fields.locked || mode.archive;
  const updated = current.tabs.map(tab => opened.includes(tab) ?
    {...tab, last_opened:time, open_count:Number(tab.open_count || 0)+1} : tab);
  const remaining = keep ? updated : withoutRows(updated,updated.filter((tab,index) => opened.includes(current.tabs[index])));
  const changed = await ask({op:'edit',id:group.id,expected_revision:current.fields.revision,
    expected_summary:current.summary,fields:fields,tabs:remaining.length ? remaining : updated,
    allowed_decrease:Math.max(0,current.tabs.length-remaining.length)});
  if (!remaining.length) await trashOpened(group.id,changed.summary,ask);
}

function selectedTabCount(){
  let n=0;for(const ids of state.selectedTabs.values())n+=ids.size;return n;
}
function tabSelector(group,tab){
  const box=text('input','', 'tabselect');box.type='checkbox';
  box.checked=!!state.selectedTabs.get(group.id)?.has(tab.id);
  box.setAttribute('aria-label',t('selectItem',tab.title||tab.url));
  box.disabled=!tab.id;
  box.dataset.selectKey=`${group.id}/${tab.id}`;
  box.addEventListener('change',()=>{
    const ids=state.selectedTabs.get(group.id)||new Set();
    if(box.checked)ids.add(tab.id);else ids.delete(tab.id);
    if(ids.size)state.selectedTabs.set(group.id,ids);else state.selectedTabs.delete(group.id);
    updateSelectionBar();
  });
  return box;
}
async function openSelected(event){
  const items=[];
  for(const group of state.groups){
    if(state.selected.has(group.id))items.push({group,tabs:null});
    else if(state.selectedTabs.get(group.id)?.size)
      items.push({group,tabs:[...state.selectedTabs.get(group.id)].map(id=>({id}))});
  }
  if(!items.length)return;
  await openItems(items,event,false);
  state.selected.clear();state.selectedTabs.clear();render();
}

function addLink(group){
  return editFields(t('addLink'),[{label:t('address')},{label:t('title')}],t('addLink'),async([address,title])=>{
    const url=typedUrl(address);
    if(!url)throw Error(t('errUnopenable',address.slice(0,200)));
    await addLinks(group,[{url,title:title.trim()}]);
  });
}
const takesLinks=group=>!!group&&!isLive(group)&&group.special!=='cleanup';
async function addLinks(group, links){
  const tabs=links.map(({url,title})=>{
    const tab=cleanUrl(url,state.settings.clean_tracking);
    return {title:title||tab.url,...tab};
  });
  await appendTabs(await readSavedGroup(group),tabs,ask);
  await refresh();
}

async function moveSelectedTabs(){
  const sources=state.groups.filter(group=>state.selectedTabs.get(group.id)?.size);
  if(sources.some(group=>group.locked))throw Error(t('errLockedMove'));
  // A live group mirrors its window; the next sync would bring a moved row back and drop one that is not open there.
  if(sources.some(isLive))throw Error(t('errAddToLive'));
  const targets=state.groups.filter(group=>!group.archived&&!isLive(group)&&group.special!=='cleanup'&&
    !(sources.length===1&&sources[0]===group)).sort((a,b)=>a.name.localeCompare(b.name,LOCALE));
  const answer=await editFields(t('moveTabsToGroup'),[
    {label:t('targetGroup'),value:'',options:[['',t('newGroup')],...targets.map(({id,name})=>[id,name])]},
    {label:t('newGroupName'),value:t('newGroup'),trim:true}],t('moveTabsToGroup'));
  if(!answer)return;
  const target=targets.find(group=>group.id===answer[0])||await ask({op:'create',name:answer[1]||t('newGroup'),tabs:[]});
  try{
    for(const source of sources){
      const ids=state.selectedTabs.get(source.id);
      for(const id of [...ids||[]]){
        if(source.id!==target.id)await transferSavedTab(source,target,id,false,{read:readSavedGroup,write:writeGroup,session:chrome.storage.session});
        ids.delete(id);
      }
      state.selectedTabs.delete(source.id);
    }
  }finally{
    // Tabs that did not move stay selected; the moved ones need their reminders under the new group.
    await scheduleReminders(target).catch(report);
    await refresh().catch(report);
  }
}

const REPEAT_LABELS={daily:'repeatDaily',weekly:'repeatWeekly',monthly:'repeatMonthly'};
const repeatUnit=item=>String(item.snooze_repeat||'').split('-')[0];
async function snooze(group, tab=null){
  const reminderOf=current=>tab?current.tabs.find(item=>item.id===tab.id):current.fields;
  const current=reminderOf(await doc(group))||{};
  const set=Number.isFinite(Date.parse(current.snooze_until));
  const date=set?localDateTime(Date.parse(current.snooze_until)):'';
  // Reminder option values are stable identifiers; labels are translated.
  const answer=await editFields(t('snooze'),[
    {label:t('time'),value:set?'custom':'tomorrow_09',options:[['one_hour',t('snoozeHour')],
      ['tomorrow_09',t('snoozeTomorrow')],['monday_09',t('snoozeMonday')],
      ['custom',t('snoozeCustom')],...(set?[['none',t('snoozeRemove')]]:[])]},
    {label:t('snoozeCustomDate'),value:date,type:'datetime-local'},
    {label:t('snoozeRepeat'),value:REPEAT_LABELS[repeatUnit(current)]?repeatUnit(current):'',
      options:[['',t('repeatNever')],...Object.entries(REPEAT_LABELS).map(([value,label])=>[value,t(label)])]}]);
  if(!answer)return;
  let when=null;
  if(answer[0]!=='none'){
    // A date typed in without switching the first field to "Custom date" is still the date that was meant.
    when=reminderTime(answer[0]==='custom'||answer[1]!==date?answer[1]:answer[0]);
    if(when<=Date.now())throw Error(t('errFutureDate'));
  }
  const reminder={snooze_until:when&&new Date(when).toISOString(),snooze_repeat:when&&reminderRepeat(answer[2],when)};
  const d=await doc(group);
  if(tab)await change(group,{},d.tabs.map(item=>item.id===tab.id?{...item,...reminder}:item),0,d);
  else await change(group,reminder);
  if(when)await scheduleReminder(group.id,tab?.id,when);
}
async function scheduleReminder(groupId,tabId,when){
  const result=await chrome.runtime.sendMessage({type:'schedule-reminder',groupId,tabId,when});
  if(!result?.ok)throw Error(result?.error||t('errSnooze'));
}
function reminderBadge(group,tab=null){
  const {snooze_until:when,...item}=tab||group;
  if(!Number.isFinite(Date.parse(when)))return [];
  const repeat=REPEAT_LABELS[repeatUnit(item)];
  const badge=button(['⏰ '+fullDate(when),...(repeat?[t(repeat)]:[])].join(' · '),()=>snooze(group,tab));
  badge.classList.add('reminder-badge');badge.title=t('snooze');
  return [badge];
}
// Alarms name the group and the tab, so a restored, moved or merged tab needs a new one.
async function scheduleReminders(group){
  if(!group?.id)return;
  for(const {tabId,when} of dueReminders(await ask({op:'read',id:group.id})))await scheduleReminder(group.id,tabId,when);
}
// A link ends with the browser session; the group file still names the old window.
const isLive=group=>group.live_window!=null&&
  (!chrome.storage.session||group.live_session===state.liveSession);
async function toggleLive(group){
  let windowId=null;
  if(!isLive(group)){
    if(!storageState.permitted)return showOnboarding();
    const normal=(await chrome.windows.getAll()).filter(w=>!w.incognito);
    const windows=await Promise.all(normal.map(async w=>({...w,tabs:(await chrome.tabs.query({windowId:w.id}))
      .filter(tab=>!tab.incognito)})));
    const answer=await editFields(t('liveWindow'),[{label:t('window'),
      value:String(windows[0]?.id||''),options:windows.map(w=>[
        String(w.id),`${w.id}: ${tp('nTabs',(w.tabs||[]).length)}`])}]);
    if(!answer)return;
    windowId=Number(answer[0]);
    if(!windows.some(w=>w.id===windowId))throw Error(t('errWindowNotFound'));
  }
  const result=await chrome.runtime.sendMessage({type:'bind-live',groupId:group.id,windowId});
  if(!result?.ok)throw Error(result?.error||t('errLive'));
  await refresh();
}

// Private windows are never switched (the background refuses them too).
const privateWindow=()=>!!chrome.extension?.inIncognitoContext;
async function switchWindowTo(group){
  if(!storageState.permitted)return showOnboarding();
  const current=await chrome.windows.getCurrent();
  const result=await chrome.runtime.sendMessage({type:'switch-window',groupId:group.id,windowId:current.id});
  if(!result?.ok)throw Error(result?.error||t('errLive'));
  $('alert').textContent=t(result.result?.shown?'switchShown':'switchDone',group.name);
  await refresh();
  showMissingContainers(result.result?.containersMissing);
}

const escapeHtml = value => String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function groupHtml(group,d){
  const links=d.tabs.map(t=>{
    const title=escapeHtml(t.title||t.blocked_url||t.url);
    const url=savedUrl(t.url,true);
    const label=url ? `<a href="${escapeHtml(url)}">${title}</a>` : title;
    return `<li>${label}</li>`;
  }).join('');
  return `<section><h2>${escapeHtml(group.name)}</h2><ul>${links}</ul></section>`;
}
function standaloneHtml(body){
  return `<!doctype html><html lang="${LOCALE}" dir="${direction()}"><meta charset="utf-8">`+
    `<title>${escapeHtml(t('shareTitle'))}</title><style>body{font:16px system-ui;`+
    `max-width:60rem;margin:2rem auto;padding:1rem;line-height:1.5}`+
    `a{color:#1264a3}section{margin:2rem 0}</style><h1>Raf</h1>${body}</html>`;
}
function download(name,content,type){
  const url=URL.createObjectURL(new Blob([content],{type}));
  const a=document.createElement('a');a.href=url;a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
async function copyGroup(group){
  const d=await doc(group);
  const answer=await editFields(t('copyLinks'),[{label:t('format'),
    value:'markdown',options:[['markdown','Markdown'],['plain',t('plainList')],['rich',t('richText')],['ai',t('aiContext')]]}]);
  if(!answer)return;
  const format=answer[0];
  const plain=d.tabs.map(t=>`${t.url} | ${t.title||t.url}`).join('\n');
  if(format==='markdown')await navigator.clipboard.writeText(groupExportFormats.markdown.content(d.tabs,group.name));
  else if(format==='plain')await navigator.clipboard.writeText(plain);
  else if(format==='rich')await navigator.clipboard.write([new ClipboardItem({
    'text/html':new Blob([groupHtml(group,d)],{type:'text/html'}),
    'text/plain':new Blob([plain],{type:'text/plain'})})]);
  else if(format==='ai')await navigator.clipboard.writeText(groupExportFormats.ai.content(d.tabs,group.name,state.settings.hide_from_ai?.split(',')));
  else throw Error(t('errFormat'));
}

const linkFormats=()=>[['markdown',t('formatMarkdown')],['csv',t('formatCsv')],['text',t('formatPlainText')]];
async function copyOpenTabs(tabs, name){
  const answer=await editFields(t('copyLinks'),[{label:t('format'),value:'markdown',options:linkFormats()}],t('copyExport'));
  if(answer)await navigator.clipboard.writeText(groupExportFormats[answer[0]].content(tabs,name));
}

async function exportGroup(group, action){
  const {tabs}=await doc(group);
  const copying=action==='copy';
  const answer=await editFields(t(copying?'copyAs':'downloadAs'),[{label:t('format'),value:'markdown',
    options:[...linkFormats(),
      ...(copying?[['ai',t('aiContext')]]:[])]}],
    t(copying?'copyExport':'downloadExport'));
  if(!answer)return;
  const {extension,type,content}=groupExportFormats[answer[0]];
  if(copying)await navigator.clipboard.writeText(content(tabs,group.name,state.settings.hide_from_ai?.split(',')));
  else download(`raf-${group.id}.${extension}`,content(tabs),type);
}

function renderFolders() {
  const box = $('folders'); box.replaceChildren();
  const rootTarget=document.querySelector('aside [data-view="all"]');
  if(rootTarget&&!rootTarget.dataset.groupDropBound){enableGroupDrop(rootTarget,null);rootTarget.dataset.groupDropBound='1';}
  box.append(button('＋ '+t('folder'),async()=>{
    const result=await editFields(t('newFolder'),[{label:t('folderName'),value:''}]);
    const name=result?.[0];if(!name?.trim())return;
    const parent=state.view.startsWith('folder:') ? state.view.slice(7) : null;
    await ask({op:'create_folder',name:name.trim(),parent:state.folders.some(f=>f.id===parent)?parent:null,
      order:state.folders.length}); await refresh();
  }));
  const folderSearch=text('input');folderSearch.type='search';folderSearch.placeholder=t('searchFolders');
  folderSearch.setAttribute('aria-label',t('searchFolders'));folderSearch.value=uiPrefs.folderQuery||'';
  folderSearch.addEventListener('input',()=>{const value=folderSearch.value,start=folderSearch.selectionStart,end=folderSearch.selectionEnd;
    uiPrefs.folderQuery=value;savePrefs();renderFolders();const replacement=$('folders').querySelector('input[type="search"]');
    replacement.focus();replacement.setSelectionRange(start,end);});
  box.append(folderSearch);
  const children = new Map();
  for(const f of state.folders){const parent=f.parent||'';if(!children.has(parent))children.set(parent,[]);children.get(parent).push(f);}
  const seen=new Set();
  const query=folderSearch.value.trim(), visibleFolders=visibleFolderIds(state.folders,query);
  const draw=(parent,depth)=>{
    for(const f of (children.get(parent)||[]).sort((a,b)=>Number(b.pinned)-Number(a.pinned)||a.order-b.order||a.name.localeCompare(b.name,LOCALE))){
      if(seen.has(f.id))continue; seen.add(f.id);
      if(visibleFolders&&!visibleFolders.has(f.id))continue;
      const row=text('div','', 'folderrow'); row.style.paddingInlineStart=`${depth*8}px`;
      enableGroupDrop(row,f.id);
      const descendants=children.get(f.id)||[], count=state.groups.filter(g=>g.folder===f.id).length;
      const open=!uiPrefs.folderCollapsed?.[f.id];
      if(descendants.length){const toggle=button(open?'▾':'▸',()=>{
        uiPrefs.folderCollapsed={...(uiPrefs.folderCollapsed||{}),[f.id]:!uiPrefs.folderCollapsed?.[f.id]};savePrefs();renderFolders();
      });toggle.className='folder-expand';toggle.setAttribute('aria-label',t('toggleFolder'));toggle.setAttribute('aria-expanded',String(open));row.append(toggle);}
      else row.append(text('span','','folder-expand-placeholder'));
      const folderButton=button(f.name,()=>{state.view='folder:'+f.id;render();});
      folderButton.classList.add('folder-name');folderButton.dataset.open=String(open);
      folderButton.dataset.folderView='folder:'+f.id;
      folderButton.title=f.name;row.append(folderButton);
      row.append(text('span',String(count),'folder-count'));
      const folderMore=button('⋯',async()=>{
        const result=await editFields(t('folderAction'),[{label:t('action'),value:'name',options:[['name',t('name')],['order',t('order')],['pin',t('pin')],['delete',t('delete')]]}]);
        const action=result?.[0];if(!action)return;
        if(action==='delete'){
          if(confirm(t('confirmDeleteFolder',f.name)))await ask({op:'delete_folder',id:f.id});
        }else if(action==='pin')await ask({op:'edit_folder',id:f.id,pinned:!f.pinned});
        else if(action==='order'){
          const result=await editFields(t('folderOrder'),[{label:t('order'),value:String(f.order),type:'number'}]);
          const order=result?.[0];if(order===undefined)return;
          await ask({op:'edit_folder',id:f.id,order:Number(order)});
        }else if(action==='name'){
          const result=await editFields(t('folderName'),[{label:t('name'),value:f.name}]);
          const name=result?.[0];if(name===undefined)return;
          await ask({op:'edit_folder',id:f.id,name:name.trim()||f.name});
        }else throw Error(t('errAction'));
        await refresh();
      });
      folderMore.title=t('folderAction');
      folderMore.setAttribute('aria-label',`${f.name}: ${t('folderAction')}`);
      row.append(folderMore);
      box.append(row);if(open||query)draw(f.id,depth+1);
    }
  };
  draw('',0);
  const legacy=[...new Set(state.groups.map(g=>g.folder).filter(v=>v&&!state.folders.some(f=>f.id===v)))].sort();
  for(const folder of legacy) {
    const item=button(folder,()=>{state.view='folder:'+folder;render();});
    item.className='legacy-folder';item.dataset.folderView='folder:'+folder;item.title=folder;box.append(item);
  }
  syncSidebarState();
}

function syncSidebarState(){
  for(const item of document.querySelectorAll('aside [data-view]')){
    const active=item.dataset.view===state.view;
    item.classList.toggle('active',active);
    if(active)item.setAttribute('aria-current','page');
    else item.removeAttribute('aria-current');
  }
  for(const item of document.querySelectorAll('#folders [data-folder-view]')){
    const active=item.dataset.folderView===state.view;
    item.classList.toggle('active',active);
    if(active)item.setAttribute('aria-current','page');
    else item.removeAttribute('aria-current');
  }
  for(const item of document.querySelectorAll('.sidebar-colors button')){
    const active=state.colorFilter===item.dataset.color;
    item.classList.toggle('active',active);
    item.setAttribute('aria-pressed',String(active));
  }
}

function enableGroupDrop(target,folder){
  for(const type of ['dragenter','dragover'])target.addEventListener(type,event=>{
    if(event.dataTransfer.types.includes('application/x-raf-group')){event.preventDefault();target.classList.add('drop-target');}
  });
  target.addEventListener('dragleave',()=>target.classList.remove('drop-target'));
  target.addEventListener('drop',guarded(async event=>{
    if(!event.dataTransfer.types.includes('application/x-raf-group'))return;
    event.preventDefault();target.classList.remove('drop-target');
    const moved=JSON.parse(event.dataTransfer.getData('application/x-raf-group')||'null');
    const group=state.groups.find(item=>item.id===moved?.group);
    if(!group||group.locked)throw Error(t('errLockedMove'));
    await change(group,{folder:folder||null});
  }));
}

function visible(group, skipSearch = false) {
  if(!hasTabs(group))return false;
  if(!matchesColorAndTag(group,state.colorFilter,state.tagFilter))return false;
  if(state.view==='cleanup'&&group.special!=='cleanup')return false;
  if(state.view==='ai_locked'&&!group.ai_locked)return false;
  if(state.view==='topics'&&!group.topic)return false;
  if (state.view === 'quick' && !group.quick_list) return false;
  if (state.view === 'star' && !group.starred) return false;
  if (state.view === 'tasks' && !group.task) return false;
  if (state.view === 'archive' && !group.archived) return false;
  if (state.view.startsWith('folder:') && group.folder !== state.view.slice(7)) {
    let parent=group.folder, matched=false;
    while(parent && state.folders.some(f=>f.id===parent)){
      const folder=state.folders.find(f=>f.id===parent);
      if(folder.parent===state.view.slice(7)){matched=true;break;}
      parent=folder.parent;
    }
    if(!matched)return false;
  }
  if (state.view === 'all' && group.archived && !$('filterArchive').checked) return false;
  const q=state.query.toLocaleLowerCase(LOCALE);
  // Array.filter passes the index as the second argument; only an explicit true skips the search.
  if(skipSearch===true)return true;
  const folderName=group.folder && state.folders.find(folder=>folder.id===group.folder)?.name;
  return state.searchIds ? state.searchIds.has(group.id) : (!q || [group.name,group.note,group.folder,folderName].some(v => String(v||'').toLocaleLowerCase(LOCALE).includes(q)));
}

function emptyViewMessage(){
  if(state.query || state.searchIds || state.colorFilter || state.tagFilter || state.siteFilter)return t('emptySearch');
  if(state.view==='star')return t('emptyStarred');
  if(state.view==='archive')return t('emptyArchive');
  if(state.view==='cleanup')return t('nothingToClean');
  if(state.view==='topics')return t('emptyTopics');
  if(state.view.startsWith('folder:'))return t('emptyFolder');
  return t('emptyView');
}

let openWindows;
const readSavedAddresses=createSavedAddresses(ask);
let savedAddresses;
let savedAddressSequence=0;
async function syncSavedAddresses(){
  const sequence=++savedAddressSequence;
  // Closing a tab in a live window also removes it from its group, so that group is no lasting copy.
  const found=await readSavedAddresses(state.groups.filter(group=>group.special!=='cleanup'&&!isLive(group)));
  if(sequence!==savedAddressSequence)return;
  const previous=savedAddresses;
  savedAddresses=found;
  if(openTabsActive()&&(!previous||previous.size!==found.size||[...found].some(([address,id])=>previous.get(address)!==id)))
    drawOpenTabs();
}
let loadingOpenTabs=false;
const openTabsActive=()=>state.view==='open-tabs'&&!$('libraryShell').hidden;
const activeSearch=()=>$(state.view==='open-tabs'?'openTabsSearch':'search');
const tabReview=openTabsReview({message,report,
  refresh:()=>Promise.all([loadOpenTabs(),...(agentPlan?[syncAgentPlan()]:[])])});

function drawOpenTabs(){
  drawOpenTabCount();
  const root=$('openTabsList');
  const focused=root.contains(document.activeElement)?document.activeElement:undefined;
  root.replaceChildren();
  if(openWindows===null || !storageState.permitted){
    root.append(button(t('reviewConsent'),showOnboarding));
    return;
  }
  if(!openWindows){root.append(text('p',t('loading'),'meta'));return;}
  const query=$('openTabsSearch').value;
  const withNotesOnly=$('openTabsWithNotes').checked;
  const agentOnly=$('openTabsAgentOnly').checked;
  const unsavedOnly=$('openTabsUnsavedOnly').checked;
  if(unsavedOnly&&!savedAddresses){root.append(text('p',t('loading'),'meta'));return;}
  const agents=agentTabs(openWindows,state.settings.agent_tab_groups?.split(',')||['Claude','Codex','Gemini','Agent'])
    .flatMap(window=>window.tabs.map(tab=>({...tab,windowId:window.id})));
  const agentIds=new Set(agents.map(tab=>tab.id));
  const windows=filterOpenTabs(openWindows,query,{withNotesOnly,onlyIds:agentOnly?agentIds:undefined,
    hidden:unsavedOnly?tab=>!savedUrl(tab.url,true)||savedAddresses.has(tab.url):undefined});
  for(const window of windows)for(const tab of window.tabs)tab.agent=agentIds.has(tab.id);
  if(agents.length)root.append(button(t('closeAgentTabs',agents.length),async()=>{
    const saved=agents.filter(tab=>tab.url&&tab.url!=='about:blank').length;
    const blank=agents.length-saved;
    if(!await editFields(t('agentCloseConfirm',saved,blank),[],t('closeAgentTabs',agents.length)))return;
    await message('close-agent-tabs',{tabIds:agents.map(tab=>tab.id)});
    await loadOpenTabs();
  }));
  if(!windows.length)root.append(text('p',t(query.trim()||withNotesOnly||agentOnly||unsavedOnly?'emptySearch':'emptyOpenTabs'),'meta'));
  for(const {id,number,tabs} of windows){
    const card=text('article','','group open-window');
    const head=text('div','','grouphead');
    const save=button(t('saveWindow'),()=>saveFromLibrary('save-window',id));
    save.id='save-open-window-'+id;
    const copy=button(t('copyAiContext'),()=>tabReview.copyWindow(id,new Set(tabs.map(tab=>tab.id)),
      groupExportFormats.ai.content));
    const links=tabs.filter(tab=>savedUrl(tab.url,true));
    const copyLinks=button(t('copyLinks')+'…',()=>copyOpenTabs(links,t('openWindowNumber',number)));
    copyLinks.id='copy-open-window-'+id;copyLinks.disabled=!links.length;
    head.append(text('h2',t('openWindowNumber',number)),save,copyLinks,copy);
    const list=text('ul','','tabs');
    for(const tab of tabs)list.append(openTabRow(tab));
    card.append(head,list);
    root.append(card);
  }
  if(focused)($(focused.id)||activeSearch()).focus({preventScroll:true});
}

function openTabsThreshold(){
  const value=state.settings.open_tabs_warning_threshold;
  return Number.isSafeInteger(value)&&value>=0?value:DEFAULT_OPEN_TABS_WARNING_THRESHOLD;
}

function drawOpenTabCount(){
  updateOpenTabCount($('openTabsTotal'),storageState.permitted ? openWindows : null,
    openTabsThreshold());
}

function openTabRow(tab){
  const row=text('li');
  const icon=document.createElement('img');icon.className='favicon';icon.alt='';
  if(tab.favicon)icon.src=tab.favicon;
  else setFavicon(icon,tab.url);
  const title=tab.title||tab.url||t('untitledOpenTab');
  const activate=button('',()=>message('focus-open-tab',{tabId:tab.id}));
  activate.id='focus-open-tab-'+tab.id;
  activate.className='open-tab-link';
  activate.append(text('span',title),text('span',tab.url,'address'));
  const info=text('div','','tabinfo');
  info.append(activate);
  if(tab.note){
    const note=text('span','','meta open-tab-note');
    note.append(text('strong',t('tabNote')),' ',tab.note);
    info.append(note);
  }
  const close=iconButton('✕',t('closeOpenTab',title),async()=>{
    await message('close-open-tab',{tabId:tab.id,url:tab.url,pendingUrl:tab.pendingUrl});
    await loadOpenTabs();
  });
  close.id='close-open-tab-'+tab.id;
  row.append(icon,info);
  if(tab.duplicate)row.append(text('span',t('duplicateOpenTab'),'group-badge'));
  if(tab.agent)row.append(text('span',t('agentBadge'),'group-badge'));
  const savedIn=state.groups.find(group=>group.id===savedAddresses?.get(tab.url));
  if(savedIn){
    const badge=button(t('savedInGroup',savedIn.name),()=>
      revealSavedGroup(state.groups.find(group=>group.id===savedIn.id)));
    badge.id='saved-open-tab-'+tab.id;badge.className='group-badge saved-badge';badge.title=badge.textContent;
    row.append(badge);
  }
  if(savedUrl(tab.url,true)){
    const edit=iconButton('✎',t('editNote'),async()=>{
      const answer=await editFields(t('editNote'),[{label:t('tabNote'),value:tab.note,
        multiline:true,trim:true,maxLength:MAX_TEXT_LENGTH}]);
      if(!answer)return;
      await message('edit-open-tab-note',{tabId:tab.id,url:tab.url,text:answer[0]});
      await loadOpenTabs();
    });
    edit.id='edit-open-tab-note-'+tab.id;
    row.append(edit);
  }
  row.append(close);
  return row;
}

async function loadOpenTabs(){
  if(!openTabsActive()||!storageState.permitted||loadingOpenTabs)return;
  loadingOpenTabs=true;
  try{
    const [windows,journal]=await Promise.all([message('list-open-tabs'),message('auto-close-status').catch(() => null)]);
    tabReview.showAutoClose(journal);
    if(openTabsActive()&&storageState.permitted&&JSON.stringify(windows)!==JSON.stringify(openWindows)){
      openWindows=windows;
      drawOpenTabs();
    }
  }finally{loadingOpenTabs=false;}
}

// A plan from a local agent waits in this notice until the user applies or rejects it.
let agentPlan=null;
async function syncAgentPlan(){
  agentPlan=await message('agent-plan-status');
  $('agentPlanNotice').hidden=!agentPlan;
  $('agentPlanText').textContent=agentPlan?t('agentPlanArrived',agentPlan.source):'';
}
$('agentPlanReview').addEventListener('click',guarded(async()=>{
  const {id}=agentPlan;
  if(state.view!=='open-tabs'){state.view='open-tabs';render();}
  if(!await tabReview.reviewAgentPlan(id,$('agentPlanReview')))await syncAgentPlan();
}));
$('agentPlanReject').addEventListener('click',guarded(async()=>{
  await message('agent-plan-reject',{id:agentPlan.id});
  await syncAgentPlan();
}));

function syncOpenTabsView(){
  const active=state.view==='open-tabs';
  const panel=$('openTabs');
  const changed=panel.hidden===active;
  panel.hidden=!active;
  tabReview.setAvailable(active&&storageState.permitted);
  panel.parentElement.classList.toggle('open-tabs-view',active);
  if(active){
    if(changed || !storageState.permitted){
      openWindows=undefined;
      drawOpenTabs();
    }else drawOpenTabCount();
    $('exportHtml').disabled=true;
    loadOpenTabs().catch(report);
    syncSavedAddresses().catch(report);
  }else if(changed){
    openWindows=undefined;
    drawOpenTabCount();
    $('openTabsList').replaceChildren();
  }
  return active;
}

// The groups of the current list in the order they are shown.
function displayedGroups(){
  const list=sortGroups(state.groups.filter(visible),$('sort').value);
  if(state.view==='topics')list.sort((a,b)=>String(a.topic).localeCompare(String(b.topic),LOCALE)||
    Number(a.part?.order||0)-Number(b.part?.order||0));
  if(state.view==='cleanup')list.sort((a,b)=>a.name.localeCompare(b.name,LOCALE));
  return list;
}

function render(incremental = false, changed = new Set(), revealGroupId = null) {
  renderGeneration++;
  syncSearchLimit();
  syncExportReminder();
  document.body.classList.toggle('density-compact',isCompact());
  for(const view of ['quick','tasks']){
    const item=document.querySelector(`aside [data-view="${view}"]`);
    if(item)item.hidden=!state.settings.show_legacy_marks;
  }
  $('filterTask').closest('label').hidden=!state.settings.show_legacy_marks;
  if(!state.settings.show_legacy_marks)$('filterTask').checked=false;
  $('sort').hidden=state.layout==='time';$('timeSort').hidden=state.layout!=='time';
  $('duplicateAddressFilter').hidden=state.view!=='all'||state.layout!=='time';
  if($('siteBadge')){$('siteBadge').hidden=!state.siteFilter;
    $('siteBadge').textContent=state.siteFilter?`site:${state.siteFilter} ✕`:'';}
  if($('siteScope')){$('siteScope').hidden=!state.siteFilter;
    $('siteScope').textContent=state.siteSubdomains?t('siteWithSubdomains'):t('siteExactOnly');}
  if(state.layout==='time')incremental=false;
  const displayKey=JSON.stringify([state.layout,state.view,state.query,state.colorFilter,state.tagFilter,
    state.searchIds&&[...state.searchIds].sort(),$('sort').value,$('filterCase').checked,$('filterWord').checked]);
  if(state.displayKey!==displayKey){state.displayKey=displayKey;visibleLimit=30;incremental=false;}
  if(['timeline','trash','stats','backups','journals','suggestions','topics','cleanup','empty','sites'].includes(state.view))incremental=false;
  const folderKey=JSON.stringify(state.groups.map(group=>group.folder||'').sort());
  if (!incremental || state.folderKey!==folderKey) renderFolders();
  else syncSidebarState();
  state.folderKey=folderKey;
  if(syncOpenTabsView())return;
  const tagBox=$('tagFilters');
  if(tagBox){
    tagBox.replaceChildren();
    const counts=new Map();
    for(const group of state.groups.filter(hasTabs))for(const label of group.tags||[])
      counts.set(label,(counts.get(label)||0)+1);
    const ordered=[...counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],LOCALE));
    const tagSearch=text('input');tagSearch.type='search';tagSearch.placeholder=t('searchTags');tagSearch.setAttribute('aria-label',t('searchTags'));
    tagSearch.value=uiPrefs.tagQuery||'';tagSearch.addEventListener('input',guarded(async()=>{const start=tagSearch.selectionStart,end=tagSearch.selectionEnd;uiPrefs.tagQuery=tagSearch.value;savePrefs();render();
      const replacement=$('tagFilters')?.querySelector('input[type="search"]');replacement?.focus();replacement?.setSelectionRange(start,end);}));tagBox.append(tagSearch);
    const matchesTag=nameMatcher(tagSearch.value);
    const filtered=ordered.filter(([label])=>matchesTag(label));
    const shown=uiPrefs.showAllTags||tagSearch.value?filtered:filtered.slice(0,12);
    for(const [label,count] of shown){
      const active=state.tagFilter===label;
      const item=button('',()=>{
        state.tagFilter=state.tagFilter===label?null:label;render();
      });item.title=label;item.append(text('span',label,'tag-name'),text('span',String(count),'folder-count'));
      item.classList.toggle('active',active);item.setAttribute('aria-pressed',String(active));tagBox.append(item);
    }
    if(filtered.length>12&&!tagSearch.value)tagBox.append(button(uiPrefs.showAllTags?t('showLess'):t('showAll'),()=>{uiPrefs.showAllTags=!uiPrefs.showAllTags;savePrefs();render();}));
  }
  const clearFiltersBtn=$('clearSidebarFilters');
  if(clearFiltersBtn)clearFiltersBtn.disabled=!state.colorFilter&&!state.tagFilter;
  const root = $('groups');
  if (!incremental){pageObserver?.disconnect();root.replaceChildren();}
  updateSelectionBar();
  const hasAnySavedTabs = state.groups.some(hasTabs);
  const unfilteredAll = state.view==='all' && !state.query && !state.searchIds && !state.colorFilter && !state.tagFilter && !state.siteFilter;
  if(!hasAnySavedTabs && unfilteredAll){
    $('count').textContent='';
    $('exportHtml').disabled=true;
    const empty=text('div','', 'library-empty');
    empty.append(text('p',t('emptyLibrary')),button(t('saveThisWindow'),()=>saveFromLibrary('save-window')),
      button(t('importData'),openImport));
    root.replaceChildren(empty);
    return;
  }
  if (state.view === 'timeline') {$('exportHtml').disabled=!state.groups.filter(visible).length;renderTimeline(root).catch(report);return;}
  if (state.view === 'trash') {$('exportHtml').disabled=!state.groups.filter(visible).length;renderTrash(root).catch(report);return;}
  if (state.view === 'empty') {$('exportHtml').disabled=!state.groups.filter(visible).length;renderEmpty(root);return;}
  if (state.view === 'stats') {$('exportHtml').disabled=!state.groups.filter(visible).length;renderStats(root).catch(report);return;}
  if (state.view === 'sites' && !state.siteFilter) {$('exportHtml').disabled=!state.groups.filter(visible).length;renderSites(root).catch(report);return;}
  if (state.view === 'backups') {$('exportHtml').disabled=!state.groups.filter(visible).length;renderBackups(root).catch(report);return;}
  if (state.view === 'journals') {$('exportHtml').disabled=!state.groups.filter(visible).length;renderJournals(root).catch(report);return;}
  if (state.view === 'suggestions') {$('exportHtml').disabled=!state.groups.filter(visible).length;renderSuggestions(root).catch(report);return;}
  if(state.layout==='time'){
    $('exportHtml').disabled=duplicatesOnly()||!state.groups.filter(visible).length;
    renderTime(root).catch(report);
    return;
  }
  const list=displayedGroups();
  $('exportHtml').disabled=!list.length;
  if(revealGroupId)visibleLimit=Math.max(visibleLimit,list.findIndex(group=>group.id===revealGroupId)+1);
  $('count').textContent = state.view === 'all' ? '' : tp('nGroups',list.length);
  if(!list.length){
    pageObserver?.disconnect();
    const empty=text('div','', 'library-empty');
    empty.append(text('p',emptyViewMessage()));
    root.replaceChildren(empty);
    return;
  }
  root.querySelector('.library-empty')?.remove();
  const matchesTab=state.query?tabMatcher(state.query,searchPayload()):null;
  reconcileGroupCards(root,list.slice(0,visibleLimit),changed,group => {
    const card=text('article','', 'group');
    card.id=group.id;
    card.dataset.groupId=group.id;
    if(group.color)card.style.borderInlineStart=`5px solid var(--color-${group.color})`;
    const selector=text('input'); selector.type='checkbox';selector.checked=state.selected.has(group.id);
    selector.setAttribute('aria-label',t('selectItem',group.name));
    selector.dataset.selectKey=group.id;
    selector.addEventListener('change',()=>{if(selector.checked)state.selected.add(group.id);else state.selected.delete(group.id);updateSelectionBar();});
    card.append(selector);
    // dragenter too: a release right after the pointer reached another part of the card sends no dragover, and is lost.
    for(const type of ['dragenter','dragover'])card.addEventListener(type,e=>e.preventDefault());
    card.addEventListener('drop',guarded(async e=>{
      e.preventDefault();
      const links=droppedLinks(e.dataTransfer);
      if(!links.length)return;
      if(isLive(group))throw Error(t('errAddToLive'));
      if(takesLinks(group))await addLinks(group,links);
    }));
    card.addEventListener('drop',guarded(e=>savedTabDrop(e,group.id,null,async (moved,copy)=>{
      const source=state.groups.find(g=>g.id===moved.group);
      if(!source || source.locked)throw Error(t('errLockedMove'));
      if(isLive(group)||(!copy&&isLive(source)))throw Error(t('errAddToLive'));
      try{
        await transferSavedTab(source,group,moved.tab,copy,{read:readSavedGroup,write:writeGroup,session:chrome.storage.session});
        await scheduleReminders(group);
      }finally{
        await refresh().catch(report);
      }
    })));
    const head=text('div','', 'grouphead');
    const titleBox=text('div','', 'titlebox');
    titleBox.draggable=!group.locked;
    titleBox.addEventListener('dragstart',event=>{
      if(group.locked){event.preventDefault();return;}
      event.dataTransfer.setData('application/x-raf-group',JSON.stringify({group:group.id}));
      event.dataTransfer.effectAllowed='move';
    });
    const title=text('h2',group.name+(group.part?` · ${group.part.order}/${group.part.total}`:'')+' · '+tp('nTabs',group.tab_count));
    title.title=group.name+' · '+t('titleToggleHint');
    title.tabIndex=0;
    title.setAttribute('role','button');
    title.classList.add('toggle-title');
    // Title clicks collapse the list without opening or removing tabs.
    title.addEventListener('click',()=>{
      toggleGroupList(group.id,ul,title,collapsedGroups,expandedGroups,false);
    });
    const taskLabel={pending:t('taskPending'),done:t('taskDone')}[group.task]||group.task;
    const flags=[group.locked?'🔒 '+t('locked'):'',state.settings.show_legacy_marks&&group.task?'☑ '+taskLabel:'',state.settings.show_legacy_marks&&group.quick_list?'⚡ '+t('quick'):'',group.archived?t('archive'):''].filter(Boolean);
    const summary=text('div',[tp('nTabs',group.tab_count),folderName(group.folder),...flags].join(' · '),'meta');
    const titleLine=text('div','', 'titleline');
    if(group.color)titleLine.append(colorDot(group.color,state.settings.color_meanings?.[group.color]));
    titleLine.append(title);
    if(group.priority){
      const prioLabel=`${t('importance')}: ${group.priority}`;
      const prioBtn=button('▮'.repeat(group.priority),()=>editImportance(group));
      prioBtn.title=prioLabel;prioBtn.setAttribute('aria-label',prioLabel);
      titleLine.append(prioBtn);
    }
    if(group.name_source==='ai'||group.ai){
      const badge=aiTool(text('span','AI','ai-badge'));
      badge.title=[group.ai?.model,group.ai?.time,group.ai?.confidence,group.ai?.rationale].filter(Boolean).join(' · ');
      titleLine.append(badge);
    }
    if(group.ai_note){const note=aiTool(text('span','✎','ai-badge'));note.title=group.ai_note;titleLine.append(note);}
    titleBox.append(titleLine,summary);
    if(group.description)titleBox.append(text('p',group.description,'group-summary'));
    const badges=text('div','', 'tag-list');
    for(const label of group.tags||[])badges.append(button(label,()=>{
      state.tagFilter=label;render();
    }));
    badges.append(...reminderBadge(group));
    titleBox.append(badges);
    const side=text('div','', 'groupside');
    side.append(dateLabel(group.created));
    const actions=text('div','', 'actions');
    const openAll=button('↗ '+t('openAll'),e=>open(group,null,e,card));
    openAll.classList.add('group-open');
    actions.append(
      openAll,
      iconButton(group.starred?'★':'☆',group.starred?t('unstar'):t('star'),()=>change(group,{starred:!group.starred}),group.starred),
      iconButton(group.locked?'🔒':'🔓',group.locked?t('unlock'):t('lock'),()=>change(group,{locked:!group.locked}),group.locked),
      aiTool(iconButton('AI🔒',t('aiLockHint'),()=>change(group,{ai_locked:!group.ai_locked}),group.ai_locked)),
      iconButton('🗑',t('moveToTrash'),async()=>{if(confirm(t('confirmTrashGroup')))await trashGroup(group);}),
      menuButton([
        [t('openInNewWindow'),()=>open(group,null,{shiftKey:true})],
        [t('rename'),async()=>{const result=await editFields(t('groupName'),[{label:t('name'),value:group.name}]);
          if(result?.[0]?.trim())return change(group,{name:result[0].trim()});}],
        [t('addLink')+'…',()=>addLink(group),{disabled:!takesLinks(group)}],
        [t('editNote'),()=>editSavedFields(group,t('groupNote'),[
          {key:'note',label:t('note'),multiline:true}])],
        [t('color')+'…',()=>editColor([group])],
        [t('importance')+'…',()=>editImportance(group)],
        [t('tags')+'…',()=>editTags([group])],
        [t('details')+'…',()=>editSavedFields(group,t('groupDetails'),[
          {key:'summary',label:t('summary')},
          {key:'status',label:t('status'),options:statusOptions,parse:value=>value||null},
          {key:'due_date',label:t('dueDate'),type:'date',parse:value=>value||null}])],
        [t('noteForAi')+'…',async()=>{
          const answer=await editFields(t('noteForAi'),[{label:t('aiInstruction'),value:group.ai_note||'',multiline:true}]);
          if(answer)await change(group,{ai_note:answer[0]});
        },{ai:true}],
        [t('topicAndPart')+'…',async()=>{
          const answer=await editFields(t('topicAndPart'),[
            {label:t('topic'),value:group.topic||''},{label:t('partNumber'),value:group.part?.order||'',type:'number'},
            {label:t('partTotal'),value:group.part?.total||'',type:'number'}]);
          if(answer)await change(group,{topic:answer[0]||null,
            part:answer[1]&&answer[2]?{order:Number(answer[1]),total:Number(answer[2])}:null});
        }],
        [t('split')+'…',()=>splitGroup(group)],
        ...Object.entries(SORT_LABELS).map(([key,label])=>[t(label),()=>sortGroupTabs(group,key),{disabled:group.locked}]),
        [t('moveToFolder'),async()=>{const result=await editFields(t('moveToFolder'),[{label:t('folder'),
          value:group.folder||'',options:[['',t('root')],...state.folders.map(f=>[f.id,f.name])]}]);
          if(result)return change(group,{folder:result[0]||null});}],
        ...(state.settings.show_legacy_marks?[[group.quick_list?t('removeFromQuick'):t('addToQuick'),()=>change(group,{quick_list:!group.quick_list})],
        [group.task==='pending'?t('taskMarkDone'):
          group.task==='done'?t('taskRemove'):t('taskMake'),
          ()=>change(group,{task:group.task==='pending'?'done':
            group.task==='done'?null:'pending'})]]:[]),
        [group.archived?t('unarchive'):t('archiveAction'),()=>change(group,{archived:!group.archived})],
        ...(supports.notifications?[[t('snooze')+'…',()=>snooze(group)]]:[]),
        [isLive(group)?t('liveUnbind'):t('liveBind'),()=>toggleLive(group)],
        [t('switchWindow'),()=>switchWindowTo(group),{disabled:privateWindow()||!hasTabs(group)}],
        [t('copyLinks'),()=>copyGroup(group)],
        [t('copyAs'),()=>exportGroup(group,'copy')],
        [t('downloadHtml'),async()=>download('raf-'+group.id+'.html',standaloneHtml(groupHtml(group,await doc(group))),'text/html')],
        [t('downloadAs'),()=>exportGroup(group,'download')],
      ]));
    if(group.special==='cleanup')actions.append(button(t('trashAll'),async()=>{
      if(confirm(tp('confirmTrashTabs',group.tab_count)))await trashGroup(group,{bulk:true});
    }));
    side.append(actions);
    head.append(titleBox,side); card.append(head);
    const ul=text('ul','', 'tabs'); ul.hidden=!matchesTab&&collapsedGroups.has(group.id);
    title.dataset.collapsed=ul.hidden?'1':'';
    title.setAttribute('aria-expanded',String(!ul.hidden));
    card.append(ul);
    const fill=d=>{
      const label=automaticGroupLabel(group,d.tabs);
      if(label){
        title.textContent=`${label} · ${tp('nTabs',group.tab_count)}`;title.classList.add('unnamed');
        title.title=t('unnamedGroup',group.name);
      }
      let shown=group.special==='cleanup' ? [...d.tabs].sort((a,b)=>
        String(a.cleanup_reason).localeCompare(String(b.cleanup_reason))) : d.tabs;
      if(matchesTab)shown=searchedTabs(shown,matchesTab,{...group,folderName:group.folder&&folderName(group.folder)});
      const newest=d.tabs.filter(tab=>Number.isInteger(tab.source_order)&&
        String(tab.source_order_source||'').startsWith('onetab'))
        .reduce((best,tab)=>!best||tab.source_order<best.source_order?tab:best,null);
      if(newest)titleLine.append(text('span',t('newestOneTab',newest.source_order),'source-order'));
      let lastReason='';
      // The cleanup list is grouped by reason and mixes tabs of many groups.
      const rows=group.special==='cleanup'?shown.map(tab=>({tab,depth:0,size:0})):tabTree(shown);
      const branchKey=tab=>`${group.id}/${tab.id}`;
      const folded=tab=>!matchesTab&&collapsedBranches.has(branchKey(tab));
      const visible=visibleRows(rows,folded);
      const displayed=expandedGroups.has(group.id)?visible:visible.slice(0,50);
      ul.classList.toggle('tree',rows.some(row=>row.depth));
      for(const [tabIndex,row] of displayed.entries()){
        const {tab,depth,size}=row;
        if(group.special==='cleanup'&&tab.cleanup_reason!==lastReason){
          lastReason=tab.cleanup_reason;
          ul.append(text('li',reasonLabel(lastReason),'reason-heading'));
        }
        const li=text('li'); const a=savedLink(tab);
        li.dataset.tabId=tab.id||'';
        if(depth){
          li.style.setProperty('--depth',depth);
          li.ariaLevel=depth+1;
        }
        if(size)li.className='opener';
        li.draggable=true;
        li.addEventListener('dragstart',e=>e.dataTransfer.setData('application/x-raf-tab',JSON.stringify({group:group.id,tab:tab.id})));
        li.addEventListener('drop',guarded(e=>savedTabDrop(e,group.id,tab.id??'',async moved=>{
          const latest=await doc(group);
          const reordered=moveRow(latest.tabs,moved.tab,tab.id);
          if(reordered)await change(group,{},reordered,0,latest);
        })));
        a.title=`${tab.title||tab.blocked_url||tab.url}\n${tab.blocked_url||tab.url}\n`+
          tp('lastOpenedTooltip',tab.open_count||0,tab.last_opened?fullDate(tab.last_opened):t('never'));
        handleSavedLink(a,group,tab);
        const icon=document.createElement('img');
        icon.className='favicon'; icon.alt=''; icon.loading='lazy';
        setFavicon(icon,tab.url);
        const number=text('span',String(tabIndex+1),'tabnumber');
        const info=text('div','', 'tabinfo');
        info.append(a);
        const sub=text('div','', 'tabsub');
        if(addressLabel(tab.blocked_url||tab.url))sub.append(text('span',addressLabel(tab.blocked_url||tab.url),'address'));
        if(state.settings.show_tab_date!==false){
          if(tab.added)sub.append(dateLabel(tab.added,'tabdate'));
          else sub.append(text('span',tab.imported?t('noDateImported',fullDate(tab.imported)):t('noDate'),'tabdate'));
        }
        if(tab.note)sub.append(text('span','📝 '+tab.note,'tabnote'));
        if(tab.color)sub.append(colorDot(tab.color,state.settings.color_meanings?.[tab.color]));
        for(const label of tab.tags||[])sub.append(button(label,()=>{
          state.tagFilter=label;render();
        }));
        sub.append(...reminderBadge(group,tab));
        if(tab.cleanup_reason)sub.append(text('span',reasonLabel(tab.cleanup_reason),'meta'));
        info.append(sub);
        const tools=text('div','', 'tabtools');
        const selected=()=>savedTabReference(d,tab);
        const toggles=[];
        if(size&&!matchesTab){
          const label=t('openedFromTab',tp('nTabs',size));
          const toggle=button('',()=>{
            if(!collapsedBranches.delete(branchKey(tab)))collapsedBranches.add(branchKey(tab));
            render(true,new Set([group.id]));
            $(group.id)?.querySelector(`li[data-tab-id="${tab.id}"] .branch-toggle`)?.focus({preventScroll:true});
          });
          toggle.className='branch-toggle';
          toggle.title=label;
          toggle.setAttribute('aria-label',label);
          toggle.setAttribute('aria-expanded',String(!folded(tab)));
          toggles.push(toggle);
          if(folded(tab))sub.prepend(text('span','+'+size));
        }
        if(size)tools.append(iconButton('↳',t('openBranch',tp('nTabs',size+1)),
          e=>openItems([{group,tabs:branch(rows,rows.indexOf(row)).map(({tab})=>tab)}],e)));
        tools.append(
          iconButton('⚙',t('tabFields'),async()=>{
            const includeAi=showAiTools();
            const fields=[
              {key:'tags',label:t('tagsComma'),format:tagText,parse:parseTags,
                suggestions:[...new Set(state.groups.flatMap(g=>g.tags||[]))]},
              {key:'color',label:t('color'),options:colorOptions,parse:value=>value||null},
              {key:'priority',label:t('importance'),parse:value=>value?Number(value):null,options:[['',t('none')],
                ...[1,2,3,4,5].map(n=>[String(n),String(n)])]},
              {key:'kind',label:t('kind'),parse:value=>value||null,options:[['',t('none')],
                ...['video','article','document','tool','shopping','social','other']
                  .map(value=>[value,t('kind_'+value)])]},
              {key:'duration',label:t('durationMinutes'),type:'number',parse:value=>value?Number(value):null},
              {key:'status',label:t('status'),options:statusOptions,parse:value=>value||null}];
            if(includeAi)fields.push({key:'ai_note',label:t('aiNote')});
            await editSavedFields(group,t('tabFields'),fields,selected());
          }),
          iconButton('✎',t('editTitleAddress'),()=>editSavedTabTitle(group,selected())),
          iconButton('📝',t('note'),()=>editSavedTabNote(group,selected())),
          ...(supports.notifications?[iconButton('⏰',t('snooze'),()=>snooze(group,tab))]:[]),
          iconButton(group.special==='cleanup'?t('toTrash'):'✕',
            group.special==='cleanup'?t('moveToTrash'):t('removeFromList'),()=>removeSavedTab(group,selected())));
        li.append(tabSelector(group,tab),number,...toggles,icon,info,tools);
        if(group.special==='cleanup'){
          tools.append(button(t('keep'),async()=>{
            await ask({op:'keep_cleanup',group:group.id,tab:tab.id});await refresh();
          }));
        }
        ul.append(li);
      }
      if(visible.length>50 && !expandedGroups.has(group.id)){
        const more=button(tp('showMoreTabs',visible.length-50),()=>{
          expandedGroups.add(group.id);
          render(true,new Set([group.id]));
        });
        ul.append(more);
      }
      if(state.pendingFocus?.id===group.id){
        const {index}=state.pendingFocus;state.pendingFocus=null;
        // A cached card is filled before it is attached; focus works only once it is in the page.
        queueMicrotask(()=>card.querySelectorAll('button,input,a,h2[tabindex]')[index]?.focus({preventScroll:true}));
      }
    };
    const failed=error=>{
      // The group was emptied and moved to trash after this card was drawn; the next refresh removes the card.
      if(error.message===`Group not found: ${group.id}`||error.message===group.id)return;
      report(error);
    };
    // Fill a cached card now: drawn empty, it is short when refresh() restores the scroll position,
    // and the browser's scroll anchoring then pushes the list down once the tabs arrive.
    if(state.docs.has(group.id)){try{fill(state.docs.get(group.id));}catch(error){failed(error);}}
    else doc(group).then(fill).catch(failed);
    return card;
  });
  if(pageObserver)pageObserver.disconnect();
  root.querySelector('.page-sentinel')?.remove();
  if(list.length>visibleLimit){
    const sentinel=text('div','', 'page-sentinel');root.append(sentinel);
    pageObserver=new IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting)){
        pageObserver.disconnect();visibleLimit+=30;render(true);
      }
    },{rootMargin:'600px'});
    pageObserver.observe(sentinel);
  }
  if(state.view==='topics'){
    let previous='';
    for(const group of list){
      if(group.topic!==previous){
        previous=group.topic;
        const card=root.querySelector(`[data-group-id="${group.id}"]`);
        if(card)root.insertBefore(text('h3',group.topic,'topic-heading'),card);
      }
    }
  }
}

let renderGeneration=0;
const duplicatesOnly=()=>state.view==='all'&&state.layout==='time'&&$('filterDuplicateAddresses').checked;
function timeFilters(){
  const groups=state.groups.filter(group=>visible(group,true)).filter(group=>
    (!$('filterStar').checked||group.starred)&&(!$('filterTask').checked||group.task)&&
    (!$('filterArchive').checked||group.archived)&&
    (!$('filterNamed').checked||!isAutoNamed(group))&&
    (!$('filterFrom').value||(group.created||'').slice(0,10)>=$('filterFrom').value)&&
    (!$('filterTo').value||(group.created||'').slice(0,10)<=$('filterTo').value));
  return {groups:groups.map(group=>group.id),query:state.query,
    site:state.siteFilter,subdomains:state.siteSubdomains,
    with_notes:$('filterNote').checked,case_sensitive:$('filterCase').checked,
    whole_word:$('filterWord').checked,duplicates_only:duplicatesOnly()};
}
function timeSection(row){
  if(!row.added){
    const source=String(row.source_order_source||'').startsWith('onetab')?t('oneTabImport'):t('importSection');
    return row.imported?`${source} · ${shortDate(row.imported)}`:t('noDateHeading');
  }
  const d=new Date(row.added),today=new Date();
  const weekStart=new Date(today);weekStart.setHours(0,0,0,0);
  weekStart.setDate(weekStart.getDate()-(weekStart.getDay()+6)%7);
  if(d>=weekStart&&d<=today)return t('thisWeek');
  const month=new Intl.DateTimeFormat(LOCALE,{month:'long',year:'numeric'}).format(d);
  return month.charAt(0).toLocaleUpperCase(LOCALE)+month.slice(1);
}
function revealSavedGroup(group){
  if(!group||!hasTabs(group))return;
  clearTimeout(searchTimer);
  searchSequence++;
  state.layout='folder';$('layout').value='folder';
  state.view=group.folder?'folder:'+group.folder:group.archived?'archive':'all';
  state.query='';$('search').value='';state.searchIds=null;state.searchLimited=false;
  state.colorFilter=null;state.tagFilter=null;state.siteFilter=null;state.siteSubdomains=false;
  for(const input of document.querySelectorAll('.advanced input')){
    if(input.type==='checkbox')input.checked=false;
    else input.value='';
  }
  render(false,new Set(),group.id);
  $(group.id)?.querySelector('.toggle-title')?.focus();
}
function editSavedTabTitle(group, selected){
  return editSavedFields(group,t('editTab'),[
    {key:'title',label:t('title')},{key:'url',label:t('address')}],selected);
}
function editSavedTabNote(group, selected){
  return editSavedFields(group,t('tabNote'),[{key:'note',label:t('note'),multiline:true}],selected);
}
async function removeSavedTab(group, selected){
  if(group.locked)throw Error(t('errLockedDelete'));
  const current=await readSavedGroup(group);
  if(current.fields.locked)throw Error(t('errLockedDelete'));
  const index=savedTabIndex(current,selected);
  if(index<0){
    await refresh();
    throw Error(t('errTabMissing'));
  }
  const removal=await removeTabs(group,current,[current.tabs[index]]);
  await refresh().catch(report);
  showRemoved([removal]);
}
async function trashGroup(group, options={}){
  const {file}=await ask({op:'move_to_trash',id:group.id,expected_summary:group.summary,...options});
  await refresh().catch(report);
  showRemoved([{removed:[],file}],1);
}
// Removes tabs from a saved group; a group that would end up empty goes to the trash whole.
async function removeTabs(group, current, removed){
  if(removed.length===current.tabs.length){
    const {file}=await ask({op:'move_to_trash',id:group.id,expected_summary:current.summary});
    state.selectedTabs.delete(group.id);
    return {group,removed,file};
  }
  await writeGroup(group,{},withoutRows(current.tabs,removed),removed.length,current);
  const ids=state.selectedTabs.get(group.id);
  for(const {id} of removed)ids?.delete(id);
  if(!ids?.size)state.selectedTabs.delete(group.id);
  return {group,removed,before:current.tabs};
}
async function undoRemoval({group,removed,before,file}){
  if(file)return ask({op:'restore_trash',file});
  const current=await readSavedGroup(group);
  await writeGroup(group,{},putBack(before,removed,current.tabs),0,current);
  return group;
}
let removedTimer,removedUndo;
function hideRemoved(){
  clearTimeout(removedTimer);
  $('removedNotice').hidden=true;
}
// At the bottom of the window, because the removed row can be far below the alert line.
function showRemoved(removals, groups=0){
  const tabs=removals.reduce((sum,{removed})=>sum+removed.length,0);
  const notice=$('removedNotice');
  const undo=button(t('undo'),async()=>{
    undo.disabled=true;
    clearTimeout(removedTimer);
    try{
      // What was put back leaves the list; a group that fails, such as a deleted one, does not hold up the others.
      let failure;
      for(const removal of [...removals]){
        try{
          const group=await undoRemoval(removal);
          removals.splice(removals.indexOf(removal),1);
          await scheduleReminders(group);
        }catch(error){failure??=error;}
      }
      if(failure)throw failure;
      // Another removal meanwhile has its own notice.
      if(removedUndo===undo)hideRemoved();
    }finally{
      undo.disabled=false;
      if(removedUndo===undo&&!notice.hidden)hideLater();
      await refresh();
    }
  });
  removedUndo=undo;
  notice.replaceChildren(text('span',t('movedToTrash',
    [groups?tp('nGroups',groups):'',tabs?tp('nTabs',tabs):''].filter(Boolean).join(', '))),
    undo,iconButton('✕',t('close'),hideRemoved));
  notice.hidden=false;
  const hideLater=()=>{
    clearTimeout(removedTimer);
    removedTimer=setTimeout(()=>notice.matches(':hover, :focus-within')?hideLater():hideRemoved(),15000);
  };
  hideLater();
}
function timeRow(row){
  const group=state.groups.find(item=>item.id===row.group);
  if(!group)return text('div','');
  const li=text('article','', 'time-row');li.dataset.tabId=row.id||'';
  const icon=document.createElement('img');icon.className='favicon';icon.alt='';
  icon.loading='lazy';setFavicon(icon,row.url);
  const info=text('div','', 'time-info');
  const link=savedLink(row);
  link.title=`${row.title||row.url}\n${row.url}`;
  handleSavedLink(link,group,row);
  const sub=text('div','', 'tabsub');sub.append(text('span',row.url,'address'));
  if(row.added)sub.append(text('span',fullDate(row.added),'tabdate'));
  else sub.append(text('span',[t('noDate'),row.imported?t('importedOn',shortDate(row.imported)):'',
    Number.isInteger(row.source_order)?t(String(row.source_order_source||'').startsWith('onetab')?
      'oneTabOrder':'sourceOrder',row.source_order):''].filter(Boolean).join(' · '),'tabdate'));
  const badge=button(group.name,()=>{
    uiPrefs.layout='folder';savePrefs();
    revealSavedGroup(group);
  });badge.className='group-badge';
  if(group.color)badge.prepend(colorDot(group.color));
  sub.append(badge,text('span',folderName(group.folder),'folder-muted'));
  info.append(link,sub);
  const actions=text('div','', 'tabtools');
  actions.append(
    iconButton('✎',t('editTitleAddress'),()=>editSavedTabTitle(group,row)),
    iconButton('📝',t('note'),()=>editSavedTabNote(group,row)),
    ...(supports.notifications?[iconButton('⏰',t('snooze'),()=>snooze(group,row))]:[]),
    iconButton('✕',t('removeFromList'),()=>removeSavedTab(group,row)));
  li.append(tabSelector(group,row),icon,info,actions);return li;
}
async function renderTime(root){
  const generation=renderGeneration;
  const current=()=>generation===renderGeneration&&state.layout==='time';
  const request={op:'time_list',sort:$('timeSort').value,filter:timeFilters()};
  const askTime=async payload=>{
    const data=await ask(payload);
    // Older helpers ignore the filter and return every matching tab.
    if(current()&&request.filter.duplicates_only&&!data.duplicates_only)throw Error(t('duplicateFilterHelperUpdate'));
    if(current())checkOperators(request.filter.query,data);
    return data;
  };
  const rows=storageState.storageMode==='helper'?
    await helperTimeMatches(askTime,request,state.groups,state.folders,current):null;
  let page=0,lastSection='';
  const load=async()=>{
    if(!current())return;
    const data=rows?{rows:rows.slice(page*200,(page+1)*200),total:rows.length,
      next_page:(page+1)*200<rows.length?page+1:null}:await askTime({...request,page});
    if(!current())return;
    $('count').textContent=tp('nTabs',data.total);
    if(page===0&&!data.rows.length){
      const empty=text('div','', 'library-empty');
      empty.append(text('p',request.filter.duplicates_only?t('emptySearch'):emptyViewMessage()));
      root.append(empty);
      return;
    }
    for(const row of data.rows){
      const section=timeSection(row);
      if(section!==lastSection){root.append(text('h3',section,'time-heading'));lastSection=section;}
      root.append(timeRow(row));
    }
    pageObserver?.disconnect();
    if(data.next_page!=null){
      page=data.next_page;
      const sentinel=text('div','', 'page-sentinel');root.append(sentinel);
      pageObserver=new IntersectionObserver(entries=>{
        if(entries.some(entry=>entry.isIntersecting)){
          pageObserver.disconnect();sentinel.remove();load().catch(report);
        }
      },{rootMargin:'600px'});
      pageObserver.observe(sentinel);
    }
  };
  await load();
}

async function renderTimeline(root) {
  const result=await ask({op:'list_snapshots'});
  if(state.view!=='timeline')return;
  root.append(text('h2',t('viewTimeline'),'view-title'));
  if(!result.records.length){
    const empty=text('div','', 'library-empty');
    const off=!storageState.snapshots||!(Number(state.settings.autosave_minutes)>0);
    empty.append(text('p',t(off?'emptySnapshotsOff':'emptySnapshots')));
    if(off)empty.append(button(t('settingsPrivacy'),()=>openSettings('privacy')));
    root.append(empty);
    return;
  }
  for(const entry of result.records){
    const row=text('article','', 'group'); row.append(text('h2',entry.name));
    row.append(text('p',tp('nTabs',entry.tab_count), 'meta'));
    row.append(button(t('convertToGroup'),async()=>{
      const d=await ask({op:'read_snapshot',file:entry.file});
      await ask({op:'create',name:entry.name,tabs:d.tabs});await refresh();
    }));
    row.append(button(t('open'),async()=>{
      const d=await ask({op:'read_snapshot',file:entry.file});
      if(d.tabs.length>Number(state.settings.open_limit||100))throw Error(t('errOpenLimit'));
      if(d.tabs.length>30&&!confirm(tp('confirmOpenTabs',d.tabs.length)))return;
      for(const tab of d.tabs.filter(tab=>savedUrl(tab.url,true)))await createTab(tab,{},null,{single:d.tabs.length===1});
      showMissingContainers();
    }));
    root.append(row);
  }
}

async function renderTrash(root) {
  if(state.view!=='trash')return;
  const search=document.createElement('input');search.type='search';search.placeholder=t('trashSearch');
  search.setAttribute('aria-label',t('trashSearch'));
  root.append(search);
  const entries=text('div');root.append(entries);
  let totalTrash=state.dashboardMeta?.trash_total||0;
  const empty=button(t('emptyTrash'),async()=>{
    if(confirm(t('confirmEmptyTrash'))){
      await ask({op:'empty_trash'});
      if(state.dashboardMeta)state.dashboardMeta.trash_total=0;
      updateViewCounts(0);
      render();
    }
  });
  empty.disabled=!totalTrash;
  root.append(empty);
  let generation=0;
  const load=async(page=0)=>{const mine=++generation;
    if(page===0)entries.replaceChildren();
    const q=search.value.trim();
    const result=await ask({op:'list_trash',page:page,query:q});
    if(state.view!=='trash'||mine!==generation)return;
    if(!q){totalTrash=result.total;empty.disabled=!totalTrash;updateViewCounts(totalTrash);}
    if(page===0&&!result.groups.length){
      entries.append(text('p',t(q?'emptySearch':'emptyTrashState'),'muted'));
      return;
    }
    const reads=await Promise.allSettled(result.groups.map(async entry=>({entry,
      doc:await ask({op:'read_trash',file:entry.file})})));
    if(mine!==generation)return;
    // One unreadable record must not hide the others or the next page.
    const details=reads.filter(read=>read.status==='fulfilled').map(read=>read.value);
    const failed=reads.find(read=>read.status==='rejected');
    if(failed)report(failed.reason);
    for(const {entry,doc} of details){
      const row=text('article','', 'group');
      const heading=button(`▸ ${entry.name} · ${tp('nTabs',entry.tab_count)}`,()=>{
        list.hidden=!list.hidden;
        heading.setAttribute('aria-expanded',String(!list.hidden));
        heading.textContent=`${list.hidden?'▸':'▾'} ${entry.name} · ${tp('nTabs',entry.tab_count)}`;});
      heading.setAttribute('aria-expanded','false');
      row.append(heading,text('p',`${entry.trashed_at?fullDate(entry.trashed_at):''} · ${entry.file}`,'meta'));
      row.append(button(t('restore'),async()=>{await scheduleReminders(await ask({op:'restore_trash',file:entry.file}));await refresh();}));
      const list=text('ul','', 'tabs');list.hidden=true;
      for(const tab of doc.tabs){const item=text('li','', 'trash-tab');
        const icon=document.createElement('img');icon.className='favicon';icon.alt='';setFavicon(icon,tab.url);
        item.append(icon,text('span',`${tab.title||tab.url} · ${tab.url}`),
          button(t('restoreTab'),async()=>{await scheduleReminders(await ask({op:'restore_trash_tab',
            file:entry.file,tab:tab.id}));await refresh();}));list.append(item);}
      row.append(list);entries.append(row);
    }
    if(result.next_page!=null)entries.append(button(t('more'),event=>{
      // Kept until the next page arrives, so a failed read can be retried.
      const more=event.currentTarget;more.disabled=true;
      load(result.next_page).then(()=>more.remove(),error=>{more.disabled=false;report(error);});}));
  };
  let searchTimer;search.addEventListener('input',()=>{clearTimeout(searchTimer);
    searchTimer=setTimeout(()=>load().catch(report),250);});
  await load();
}
function renderEmpty(root){
  const count=state.groups.filter(g=>!g.tab_count).length;
  root.append(text('h2',t('emptyGroupsCount',count)));
  const del=button(t('deleteAll'),async()=>{
    if(!confirm(tp('confirmDeleteEmpty',count)))return;
    const result=await ask({op:'delete_empty_groups'});await refresh();
    $('alert').textContent=tp('deletedEmpty',result.deleted);
  });
  del.disabled=!count;
  root.append(del);
  if(!count)root.append(text('p',t('noEmptyGroups'),'muted'));
}

function updateSelectionBar(){
  const tabs=selectedTabCount();
  const groupCount=state.selected.size;
  $('selectionBar').hidden=groupCount===0&&tabs===0;
  $('selectedCount').textContent=tabs?t('selectedGroupsTabs',tp('nGroups',groupCount),tp('nTabs',tabs)):
    t('selectedGroups',tp('nGroups',groupCount));
  $('merge').disabled=groupCount<2;
  $('moveSelectedTabs').hidden=tabs===0;
  for(const id of ['selectAll','selectInvert','selectAbove','selectBelow'])$(id).hidden=duplicatesOnly();
  for(const btn of $('selectionBar').querySelectorAll('[data-group-bulk]'))btn.disabled=groupCount===0;
}
function updateViewCounts(trashCount){
  const nonempty=state.groups.filter(hasTabs);
  const counts={all:nonempty.length,quick:nonempty.filter(g=>g.quick_list).length,
    star:nonempty.filter(g=>g.starred).length,tasks:nonempty.filter(g=>g.task).length,
    archive:nonempty.filter(g=>g.archived).length,cleanup:nonempty.filter(g=>g.special==='cleanup').length,
    empty:state.groups.length-nonempty.length};
  if(trashCount!=null)counts.trash=trashCount;
  for(const button of document.querySelectorAll('aside [data-view]')){
    button.dataset.label ||= button.textContent;
    const count=counts[button.dataset.view];
    if(count!=null)button.textContent=`${button.dataset.label} ${count}`;
  }
}

const svgNode=(name,attrs={})=>{
  const node=document.createElementNS('http://www.w3.org/2000/svg',name);
  for(const [key,value] of Object.entries(attrs))node.setAttribute(key,String(value));
  return node;
};
function chart(rows, fields=['saved'], compact=false){
  if(!rows.length)return text('p',t('noData'),'muted');
  const width=compact?260:680, height=compact?95:205;
  const svg=svgNode('svg',{viewBox:`0 0 ${width} ${height}`,role:'img','aria-label':t('timeChart')});
  const max=Math.max(1,...rows.flatMap(row=>fields.map(field=>Number(row[field]||0))));
  const span=(width-28)/Math.max(1,rows.length);
  const plotBottom=height-(compact?18:25);
  const plotHeight=height-(compact?38:50);
  const maximum=svgNode('text',{x:3,y:12,fill:'var(--muted)','font-size':10});
  maximum.textContent=String(max);svg.append(maximum);
  rows.forEach((row,i)=>fields.forEach((field,j)=>{
    const value=Number(row[field]||0), barWidth=Math.max(2,Math.min(compact?14:22,span*0.7/fields.length));
    const barHeight=value/max*plotHeight;
    const bar=svgNode('rect',{x:15+i*span+j*span/fields.length,y:plotBottom-barHeight,
      width:barWidth,height:barHeight,fill:j?'var(--muted)':'var(--accent)',rx:1});
    bar.append(svgNode('title'));
    const [,month,day]=row.label.split('-');
    bar.firstChild.textContent=`${day?`${day}.${month}`:row.label.slice(5)}: `+
      (field==='opened'?t('chartLastOpened',tp('nTabs',value)):tp('nTabs',value));
    svg.append(bar);
  }));
  for(const i of [...new Set([0,Math.floor(rows.length/4),Math.floor(rows.length/2),
    Math.floor(rows.length*3/4),rows.length-1])]){
    const label=svgNode('text',{x:15+i*span,y:height-3,fill:'var(--muted)','font-size':9});
    const [year,month,day]=rows[i].label.split('-');
    label.textContent=day?`${day}.${month}`:`${month}.${year.slice(2)}`;svg.append(label);
  }
  return svg;
}
const uiPrefs={siteLimit:10,siteExpanded:false,dashRange:'30d',statsRange:'30d',layout:'folder',
  density:'comfortable',sidebarWidth:290,foldersOpen:true,tagsOpen:false,folderCollapsed:{},
  statsSiteLimit:10,statsSiteExpanded:false};
try{chrome.storage.local.get('uiPrefs').then(({uiPrefs:saved})=>{Object.assign(uiPrefs,migrateUiPrefs(saved||{}));
  if(saved&&Object.hasOwn(saved,'compact'))savePrefs();
  document.documentElement.style.setProperty('--sidebar-width',`${Math.max(240,Math.min(600,Number(uiPrefs.sidebarWidth)||290))}px`);
  $('densitySelect').value=uiPrefs.density;
  if($('aiToolsToggle'))$('aiToolsToggle').checked=showAiTools();
  for(const [id,key] of [['folderSection','foldersOpen'],['tagSection','tagsOpen']])$(id).open=!!uiPrefs[key];
  state.layout=uiPrefs.layout==='time'?'time':'folder';$('layout').value=state.layout;
  $('sort').hidden=state.layout==='time';$('timeSort').hidden=state.layout!=='time';
  if(state.groups.length)render();
  if(state.dashboardMeta){state.dashboardFingerprint=null;renderDashboard().catch(report);}}).catch(()=>{});}catch{}
// Large views start collapsed for this visit only; the saved preference stays as the user set it.
function isCompact(){return uiPrefs.density==='compact';}
function savePrefs(){try{chrome.storage.local.set({uiPrefs});}catch{}}
const rangeLabels=[['7d',t('range7d')],['30d',t('range30d')],['12m',t('range12m')],['all',t('all')]];
function rangePicker(key,onChange,ranges=rangeLabels){
  const select=document.createElement('select');select.className='mini';select.title=t('timeRange');
  select.setAttribute('aria-label',t('timeRange'));
  for(const [value,label] of ranges){
    const option=document.createElement('option');option.value=value;option.textContent=label;select.append(option);
  }
  if(!ranges.some(([value])=>value===uiPrefs[key]))uiPrefs[key]=ranges[1][0];
  select.value=uiPrefs[key];
  select.addEventListener('change',()=>{uiPrefs[key]=select.value;savePrefs();onChange();});
  return select;
}
// Keep row limits and expansion controls above the list.
function topList(box,titleFor,rows,limitKey,expandKey,onSelect=null){
  const head=text('div','', 'panelhead');const title=text('h3','');
  const controls=text('div','', 'panelcontrols');
  const select=document.createElement('select');select.className='mini';select.title=t('rowsShown');
  select.setAttribute('aria-label',t('rowsShown'));
  for(const n of [3,5,10,20]){const o=document.createElement('option');o.value=n;o.textContent=n;select.append(o);}
  select.value=String(uiPrefs[limitKey]);
  const more=button(t('more'),()=>{uiPrefs[expandKey]=!uiPrefs[expandKey];savePrefs();draw();});
  more.classList.add('mini');
  const list=text('div');
  const draw=()=>{
    const expanded=uiPrefs[expandKey], limit=Number(uiPrefs[limitKey]);
    const shown=expanded?rows.length:Math.min(limit,rows.length);
    title.textContent=titleFor(shown);
    more.hidden=rows.length<=limit;
    more.textContent=expanded?t('less'):t('moreCount',rows.length);
    list.replaceChildren();distribution(list,rows,shown,onSelect);
  };
  select.addEventListener('change',()=>{uiPrefs[limitKey]=Number(select.value);savePrefs();draw();});
  controls.append(select,more);head.append(title,controls);box.append(head,list);draw();
}
function panel(title){const box=text('article','', 'statpanel');box.append(text('h3',title));return box;}
function distribution(box,rows,limit=10,onSelect=null){
  if(!rows.length){box.append(text('p',t('noData'),'muted'));return;}
  const max=rows[0][1]||1;
  const action = typeof onSelect === 'function' ? onSelect : onSelect ? label => {
    state.view='all';state.query=label;$('search').value=label;return searchNow();
  } : null;
  for(const [label,value] of rows.slice(0,limit)){
    const row=action?button('',()=>action(label)):text('div','');
    row.classList.add('statbar');
    row.title=`${label}: ${value}`;
    row.append(text('span',label));
    const bar=text('span','', 'bar');bar.style.width=`${Math.max(2,Math.round(value/max*55))}%`;
    row.append(bar,text('strong',String(value)));
    box.append(row);
  }
}
async function statistics(){return state.statsPromise||ask({op:'statistics'});}
async function renderDashboard(){
  const root=$('insights');if(!root)return;
  const data=await statistics();
  const trash={total:state.dashboardMeta?.trash_total||0};
  const backup={last_backup:state.dashboardMeta?.last_backup,counter:state.dashboardMeta?.counter||[]};
  updateViewCounts(trash.total);
  const fingerprint=JSON.stringify([data,trash.total,backup]);
  if(fingerprint===state.dashboardFingerprint)return;
  state.dashboardFingerprint=fingerprint;
  root.replaceChildren();
  const overview=text('article');overview.append(text('h3',t('librarySummary')));
  overview.append(text('div',`${tp('nGroups',data.groups)} · ${tp('nTabs',data.tabs)}`,'metric'));
  overview.append(text('p',t('savedThisWeek',data.thisWeek)));
  overview.append(text('p',t('inTrash',trash.total)));
  overview.append(text('p',t('lastBackup',backup.last_backup?fullDate(backup.last_backup):t('none'))));
  const cleanup=state.groups.find(g=>g.special==='cleanup');
  overview.append(text('p',t('pendingCleanup',cleanup?.tab_count||0)));
  if(cleanup){
    const dates=(await doc(cleanup)).tabs.map(t=>t.cleanup_date).filter(Boolean).sort();
    overview.append(text('p',t('oldestPending',dates.length?fullDate(dates[0]):t('noDate'))));
  }
  overview.append(text('p',t('upcomingReminders',data.reminders)));
  for(const item of data.upcoming)overview.append(text('p',`${item.title} · ${fullDate(item.when)}`));
  root.append(overview);
  const sites=text('article');
  topList(sites,n=>t('topSavedSitesN',n),data.sites,'siteLimit','siteExpanded',true);root.append(sites);
  const recent=text('article');recent.append(text('h3',t('recentlyOpened')));
  if(!data.recentOpened.length)recent.append(text('p',t('noData'),'muted'));
  for(const tab of data.recentOpened)recent.append(text('p',`${tab.title||tab.url} · ${fullDate(tab.last_opened)}`));
  root.append(recent);
  const timeline=text('article');const tHead=text('div','', 'panelhead');const tTitle=text('h3','');
  const tPlot=text('div');const cTitle=text('h3','');const cPlot=text('div');
  const dashRanges=rangeLabels.slice(0,3);
  const drawTime=()=>{const label=dashRanges.find(([v])=>v===uiPrefs.dashRange)[1];
    tTitle.textContent=t('savedLast',label);cTitle.textContent=t('totalTabsLast',label);
    tPlot.replaceChildren(chart(timeBuckets(data,uiPrefs.dashRange),['saved'],true));
    cPlot.replaceChildren(countChart(backup.counter,uiPrefs.dashRange));};
  tHead.append(tTitle,rangePicker('dashRange',drawTime,dashRanges));
  timeline.append(tHead,tPlot);root.append(timeline);
  const counts=text('article');counts.append(cTitle,cPlot);root.append(counts);drawTime();
}
function countChart(entries,range='30d'){
  // Use the final recorded count for each day or month.
  const monthly=range==='12m'||range==='all';
  const keyOf=value=>monthly?value.slice(0,7):value.slice(0,10);
  const byKey=new Map(entries.map(item=>[keyOf(item.date),item.tab]));
  const steps=monthly?12:({'7d':7,'30d':30}[range]||30);
  const rows=[];
  for(let offset=steps-1;offset>=0;offset--){
    const date=new Date();
    if(monthly){date.setDate(1);date.setMonth(date.getMonth()-offset);}else date.setDate(date.getDate()-offset);
    const iso=`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-`+
      `${String(date.getDate()).padStart(2,'0')}`;
    rows.push({label:keyOf(iso),saved:byKey.get(keyOf(iso))||0});
  }
  return chart(rows,['saved'],true);
}
// Every saved site with its tab count; choosing one lists all of its tabs across groups.
async function renderSites(root){
  const rows=siteTotals((await statistics()).sites);
  if(state.view!=='sites'||state.siteFilter)return;
  const query=state.query.toLowerCase();
  const shown=query?rows.filter(([site])=>site.includes(query)):rows;
  root.append(text('h2',t('viewSites'),'view-title'));
  $('count').textContent=tp('nSites',shown.length);
  const list=text('div','', 'site-list');
  const max=shown[0]?.[1]||1;
  for(const [site,count] of shown){
    const row=button('',()=>{
      state.siteFilter=site;state.siteSubdomains=true;state.query='';$('search').value='';state.searchIds=null;
      state.layout='time';$('layout').value='time';render();
    });row.className='site-row';
    const icon=document.createElement('img');icon.className='favicon';icon.alt='';icon.loading='lazy';
    setFavicon(icon,`https://${site}/`);
    const bar=text('span','', 'site-bar');bar.style.setProperty('--share',`${Math.max(2,count/max*100)}%`);
    row.append(icon,text('span',site,'site-name'),bar,text('span',String(count),'site-count'));
    list.append(row);
  }
  if(!shown.length)list.append(text('p',t(query?'emptySearch':'noData'),'muted'));
  root.append(list);
}
async function renderStats(root){
  const generation=renderGeneration;
  const current=()=>generation===renderGeneration&&state.view==='stats';
  const data=await statistics();
  if(!current())return;
  root.append(text('h2',t('statistics')));
  const grid=text('div','', 'statgrid');
  for(const [label,value] of [[t('statGroups'),data.groups],[t('statTabs'),data.tabs],[t('statSites'),data.siteCount],
    [t('statDuplicates'),data.duplicateAddresses],[t('statNeverOpened'),data.neverOpened],[t('statStale90'),data.stale90]]){
    const box=text('article','', 'statpanel');box.append(text('strong',String(value)),text('span',label));grid.append(box);
  }
  root.append(grid);
  const cleanup=state.groups.find(g=>g.special==='cleanup');
  const pending=cleanup?(await doc(cleanup)).tabs:[];
  if(!current())return;
  const oldest=pending.map(tab=>tab.cleanup_date).filter(Boolean).sort()[0];
  root.append(text('p',`${t('pendingCleanup',pending.length)} · ${t('oldest',oldest?fullDate(oldest):t('none'))}`));
  const layout=text('div','', 'statlayout');root.append(layout);
  const sites=text('article','', 'statpanel');
  topList(sites,n=>t('topSavedSitesFirst',n),data.sites,'statsSiteLimit','statsSiteExpanded',site=>{
    state.siteFilter=site;state.siteSubdomains=false;
    state.query='';$('search').value='';state.searchIds=null;
    state.layout='time';$('layout').value='time';uiPrefs.layout='time';savePrefs();
    state.view='all';render();
  });
  layout.append(sites);
  const opened=panel(t('mostOpenedSites'));distribution(opened,data.openedSites.filter(([,n])=>n>0),10);layout.append(opened);
  const tabs=panel(t('mostOpenedTabs'));
  if(!data.mostOpened.length)tabs.append(text('p',t('noData'),'muted'));
  for(const tab of data.mostOpened)tabs.append(text('p',`${tab.title||tab.url} · ${tp('nTimes',tab.open_count)} · ${tab.last_opened?fullDate(tab.last_opened):t('noDate')}`));
  tabs.append(text('small',t('openCountNote')));layout.append(tabs);
  const folders=panel(t('byFolder'));
  distribution(folders,data.folders,15,label=>{
    const id=data.folderIds?.[label];
    state.view=id?'folder:'+id:'all';state.layout='folder';$('layout').value='folder';render();
  });
  layout.append(folders);
  const ratios=panel(t('groupMarks'));distribution(ratios,[[t('starred'),data.starred],
    ...(state.settings.show_legacy_marks?[[t('task'),data.tasks]]:[]),[t('archive'),data.archived]],3);layout.append(ratios);
  const time=text('article','', 'statpanel');const head=text('div','', 'panelhead');
  const plot=text('div');
  const update=()=>{plot.replaceChildren(chart(timeBuckets(data,uiPrefs.statsRange),['saved','opened']));
    plot.append(text('small',t('chartLegend',data.undated)));};
  head.append(text('h3',t('timeChart')),rangePicker('statsRange',update));
  time.append(head,plot);update();layout.append(time);
}

async function renderBackups(root){
  root.append(text('h2',t('backups')));
  const data=await ask({op:'list_backups'});
  root.append(text('p',t('totalSize',(data.total_size/1024).toFixed(1))));
  root.append(button(t('backupNow'),async()=>{
    await ask({op:'backup',reason:'manual'});render();
  }));
  if(!data.backups.length){
    root.append(text('p',t('noData'),'muted'));
    return;
  }
  for(const item of data.backups){
    const row=text('article','', 'group');
    row.append(text('h3',`${item.date?fullDate(item.date):t('none')} · ${backupReasonLabel(item.reason)}`));
    if(item.broken)row.append(text('p',t('backupBroken',item.error)));
    row.append(text('p',`${tp('nGroups',item.group_count)} · ${tp('nTabs',item.tab_count)} · ${(item.size/1024).toFixed(1)} KB`));
    const restore=button(t('restoreBackup'),async()=>{
      if(!confirm(t('confirmRestoreBackup')))return;
      await ask({op:'restore_backup',file:item.file});await refresh();
    });
    restore.disabled=!!item.broken;
    row.append(restore);
    root.append(row);
  }
}
async function renderJournals(root){
  root.append(text('h2',t('aiEdits')));
  const data=await ask({op:'organize_journals'});
  if(!data.journals.length){
    root.append(text('p',t('noData'),'muted'));
    return;
  }
  for(const item of data.journals){
    const row=text('article','', 'group');
    row.append(text('h3',`${item.file.split('/').at(-1)} · ${item.author}`));
    row.append(text('p',tp('opsApplied',item.ops.filter(x=>x.status==='applied').length)));
    if(item.undone)row.append(text('p',t('undoneAt',fullDate(item.undone))));
    else row.append(button(t('undo'),async()=>{
      if(!confirm(t('confirmUndoEdit')))return;
      await ask({op:'undo_organize',journal:item.file});await refresh();
    }));root.append(row);
  }
}
async function renderSuggestions(root){
  root.append(text('h2',t('aiSuggestions')));
  const data=await ask({op:'list_suggestions'});
  if(!data.suggestions.length){
    root.append(text('p',t('noData'),'muted'));
    return;
  }
  for(const item of data.suggestions){
    const row=text('article','', 'group');
    row.append(text('h3',`${item.author} · ${tp('nOps',item.plan.ops.length)}`));
    const diff=text('pre',JSON.stringify(item.plan.ops,null,2));
    diff.className='proposal';row.append(diff);
    row.append(button(t('accept'),async()=>{
      await ask({op:'accept_suggestion',file:item.file});await refresh();
    }),button(t('reject'),async()=>{
      await ask({op:'reject_suggestion',file:item.file});render();
    }));root.append(row);
  }
}
function setupExtraUi(){
  const aside=document.querySelector('aside');
  const first=aside.querySelector('hr');
  for(const [view,label] of [['topics',t('topics')],['ai_locked',t('aiLocked')],
    ['journals',t('aiEdits')],['suggestions',t('aiSuggestions')]]){
    const item=button(label,()=>{state.view=view;render();});
    item.dataset.view=view;aside.insertBefore(item,first);
    if(['ai_locked','journals','suggestions'].includes(view))aiTool(item,view!=='ai_locked');
  }
  const viewsBox=text('div','','sidebar-views');
  for(const viewBtn of [...aside.querySelectorAll(':scope > button[data-view]')])viewsBox.append(viewBtn);
  aside.prepend(viewsBox);
  const tags=text('div','', 'sidebar-tags');tags.id='tagFilters';
  const tagSection=document.createElement('details');tagSection.id='tagSection';
  tagSection.append(text('summary',t('tags')),tags);
  const palette=text('div','', 'sidebar-colors');
  for(const color of colors){
    const item=button('',()=>{state.colorFilter=state.colorFilter===color?null:color;render();});
    item.append(colorDot(color));
    item.title=colorNames[color];
    item.setAttribute('aria-label',`${t('color')}: ${colorNames[color]}`);
    item.setAttribute('aria-pressed','false');
    item.dataset.color=color;
    palette.append(item);
  }
  const colorsBox=text('div','', 'sidebar-color-row');colorsBox.append(text('span',t('colors')),palette);
  const clearBtn=button(t('clearFilters'),()=>{
    state.colorFilter=null;state.tagFilter=null;render();
  });
  clearBtn.id='clearSidebarFilters';
  const folderSection=document.createElement('details');folderSection.id='folderSection';
  folderSection.open=true;folderSection.append(text('summary',t('folders')),$('folders'));
  const sidebarFilters=document.createElement('details');
  sidebarFilters.id='sidebarFilters';
  sidebarFilters.append(text('summary',t('sidebarFilters'),'sidebar-filters-summary'),
    colorsBox,folderSection,tagSection,clearBtn);
  aside.insertBefore(sidebarFilters,$('sidebarResize'));
  const narrowMedia=window.matchMedia?.('(max-width: 760px)');
  const syncSidebarDrawer=()=>{sidebarFilters.open=!narrowMedia?.matches;};
  syncSidebarDrawer();
  narrowMedia?.addEventListener?.('change',syncSidebarDrawer);
  for(const [id,key] of [['folderSection','foldersOpen'],['tagSection','tagsOpen']])
    $(id).addEventListener('toggle',()=>{uiPrefs[key]=$(id).open;savePrefs();});
  for(const [value,label] of [['tab_count',t('sortTabCount')],['newest_tab',t('sortNewestTab')],
    ['last_opened',t('sortLastOpened')],['folder',t('folder')],['importance',t('importance')],['color',t('color')],
    ['topic',t('sortTopicTag')],['due',t('dueDate')]]){
    const option=text('option',label);option.value=value;$('sort').append(option);
  }
  for(const id of ['selectAbove','selectBelow','bulkFolder'])$(id).dataset.groupBulk='1';
  const bulkColor=button(t('color'),()=>editColor(state.groups.filter(g=>state.selected.has(g.id))));
  const bulkTag=button(t('tag'),()=>editTags(state.groups.filter(g=>state.selected.has(g.id))));
  const bulkAiLock=aiTool(button(t('aiLock'),async()=>{
    const groups=state.groups.filter(g=>state.selected.has(g.id));
    const locked=!groups.every(g=>g.ai_locked);
    for(const group of groups)await change(group,{ai_locked:locked});
  }));
  for(const btn of [bulkColor,bulkTag,bulkAiLock])btn.dataset.groupBulk='1';
  $('selectionBar').append(bulkColor,bulkTag,bulkAiLock);
  const cleanup=button(t('cleanup'),async()=>{
    closeMenus(true);
    const data=await ask({op:'preview_cleanup'});
    if(!data.candidates.length){$('alert').textContent=t('nothingToClean');return;}
    if(!confirm(t('confirmCleanup',data.blank_page,data.duplicates)))return;
    await ask({op:'cleanup_by_rules'});await refresh();
  });cleanup.className='menuitem';cleanup.setAttribute('role','menuitem');$('moreMenu').append(cleanup);
  const settings=$('settingsDialog');
  const target=settings.querySelector('.dialogActions');

  // Language is a browser-local preference and applies immediately.
  const language=text('label',t('language')+' ');
  const languageSelect=createLanguageSelect('settingLanguage');
  language.append(languageSelect);settings.insertBefore(language,settings.querySelector('h2').nextSibling);
  for(const [id,label] of [['settingLegacy',t('settingLegacy')],
    ['settingOpenAfterSave',t('settingOpenAfterSave')]]){
    const line=text('label');const input=document.createElement('input');input.type='checkbox';input.id=id;
    line.append(input,document.createTextNode(' '+label));settings.insertBefore(line,target);
  }
  const mode=text('label',t('aiMode'));
  const select=document.createElement('select');select.id='settingAiMode';
  for(const [value,label] of [['free',t('aiModeFree')],['approval',t('aiModeApproval')]]){
    const option=text('option',label);option.value=value;select.append(option);
  }
  mode.id='aiModeRow';mode.append(select);settings.insertBefore(mode,target);
  const meanings=text('label',t('settingColorMeanings'));
  const area=document.createElement('textarea');area.id='settingColorMeanings';meanings.append(area);
  settings.insertBefore(meanings,target);
  const rules=text('label',t('settingCleanupRules'));
  const ruleArea=document.createElement('textarea');ruleArea.id='settingCleanupRules';rules.append(ruleArea);
  settings.insertBefore(rules,target);

  const cleanEmpty=button(t('cleanEmptyGroups'),async()=>{
    const count=state.groups.filter(group=>!group.tab_count).length;
    if(!count){$('alert').textContent=t('noEmptyGroups');return;}
    if(!confirm(tp('confirmDeleteEmpty',count)))return;
    const result=await ask({op:'delete_empty_groups'});
    $('settingsDialog').close();await refresh();
    $('alert').textContent=tp('deletedEmpty',result.deleted);
  });cleanEmpty.id='cleanEmptySetting';settings.insertBefore(cleanEmpty,target);
}
setupExtraUi();
const helperPermission={permissions:['nativeMessaging']};
const youtubePerm={permissions:['scripting'],origins:['https://www.youtube.com/*']};
const exportInterval=14*86400000;
let exportReminderDismissed=false;

function syncExportReminder(){
  const due=state.groups.length>0&&!(Date.now()-Date.parse(storageState.lastExport)<exportInterval);
  $('exportReminder').hidden=!due;
  $('libraryExportReminder').hidden=!due||exportReminderDismissed||storageState.storageMode!=='browser';
}
let persistenceRequest;
const helperBrowsers={
  'chrome':'Google Chrome', 'chromium':'Chromium', 'brave':'Brave', 'brave-origin':'Brave Origin',
  'edge':'Microsoft Edge', 'vivaldi':'Vivaldi', 'firefox':'Firefox', 'librewolf':'LibreWolf'
};

function helperCommand(os,browser){
  if(os!=='windows')return `bash install-linux.sh --browser ${browser}`;
  const target=['firefox','librewolf'].includes(browser)?browser:'chromium';
  return `./install-windows.ps1 -Browser ${target}`;
}

async function syncYoutubePermission(){
  const granted=Boolean(await chrome.permissions?.contains?.(youtubePerm).catch(()=>false));
  const grantBtn=$('youtubePermission');
  const revokeBtn=$('youtubeRevoke');
  grantBtn.textContent=t(granted?'youtubeGranted':'youtubePermission');
  grantBtn.disabled=granted;
  if(revokeBtn)revokeBtn.hidden=!granted;
}

async function persistBrowserData(){
  if(storageState.storageMode!=='browser')return;
  persistenceRequest ??= (async()=>{
    try{
      if(await navigator.storage?.persisted?.())return true;
      // The manifest already grants unlimitedStorage for the local library.
      if(await chrome.permissions.contains({permissions:['unlimitedStorage']}))return true;
      return Boolean(await navigator.storage?.persist?.());
    }catch{return false;}
  })();
  const persisted=await persistenceRequest;
  $('persistenceStatus').textContent=t(persisted?'persistenceGranted':'persistenceUnavailable');
}

// The consent listener must not open the library before the first save reports its result.
let firstSaving=false;
function showOnboarding(){
  const root=$('onboarding');
  const title=text('h1',t('consentTitle'));title.id='consentTitle';title.tabIndex=-1;
  root.setAttribute('role','main');root.setAttribute('aria-labelledby',title.id);
  const error=text('div',takePendingNotice());error.id='onboardingError';error.setAttribute('role','alert');
  const firstSave=storageState.storageMode==='browser'&&!storageState.revoked;
  const agree=button(t(firstSave?'saveOpenTabs':'agreeAndStart'),async()=>{
    agree.disabled=true;
    try{
      if(!firstSave)return await message('set-consent',{snapshots:false});
      firstSaving=true;
      try{await saveFromLibrary('first-save');}
      catch(error){
        // Consent is stored before saving, so show the library with the error on it.
        if((await message('storage-state')).permitted)await initializeLibrary().catch(()=>{});
        throw error;
      }
    }finally{firstSaving=false;agree.disabled=false;}
  });
  agree.className='primary';
  const details=storageState.storageMode==='browser'?'consentBrowserLocation':'consentHelperLocation';
  const logo=document.createElement('img');logo.src='icons/icon.svg';logo.alt='';logo.className='onboarding-logo';
  const facts=text('ul');
  for(const key of ['consentSavedTabs','consentClosesTabs',details,'consentLocalOnly'])facts.append(text('li',t(key)));
  root.replaceChildren(logo,title,facts,agree,error);
  if(storageState.revoked)root.append(button(t('backToLibrary'),()=>{
    const url=new URL(location.href);url.searchParams.delete('onboarding');history.replaceState(null,'',url);
    root.hidden=true;$('libraryShell').hidden=false;$('save').focus();
  }));
  $('libraryShell').hidden=true;root.hidden=false;title.focus();
}

async function saveFromLibrary(type,windowId){
  refreshFailed=false;
  storageState=await message('storage-state');
  if(!storageState.permitted&&type!=='first-save')return showOnboarding();
  if(type==='save-window'&&windowId===undefined)windowId=(await chrome.windows.getCurrent()).id;
  const result=await message(type,{windowId,modeAtRequest:storageState.storageMode});
  if(type==='first-save'&&!$('onboarding').hidden)await initializeLibrary();
  else await refresh();
  if(type==='save-window')await loadOpenTabs();
  if(!result.groups.length)$('alert').append(text('div',t('noTabsSaved')));
}

async function reconnectHelper(){
  const granted=await chrome.permissions?.request(helperPermission);
  if(!granted)throw Error(t('permissionDenied'));
  refreshFailed=false;
  storageState=await message('storage-state');
  syncStorageSettings();
  await testHelper();
  await message('settings-changed');
  await refresh();
}
async function testHelper(){
  try{
    const status=await ask({op:'status'});
    refreshFailed=false;
    $('helperStatus').textContent=t('helperConnected');
    $('helperRoot').textContent=status.data_root||'';
    $('helperNotice').hidden=true;
  }catch(error){
    $('helperStatus').textContent=error.message;
    throw error;
  }
}
async function initializeLibrary(){
  storageState=await message('storage-state');
  syncStorageSettings();
  syncYoutubePermission().catch(()=>{});
  if(!storageState.permitted&&(!storageState.revoked || new URLSearchParams(location.search).has('onboarding'))){
    if(storageState.revoked){
      const url=new URL(location.href);url.searchParams.delete('onboarding');history.replaceState(null,'',url);
    }
    return showOnboarding();
  }
  $('onboarding').hidden=true;$('libraryShell').hidden=false;
  if(storageState.storageMode==='browser')await persistBrowserData();
  if(storageState.storageMode==='helper'&&!storageState.helperPermission){
    $('alert').textContent=takePendingNotice();
    $('status').textContent=t('errHelperPermission');
    return;
  }
  await refresh();
  const targetId=location.hash.slice(1);
  if(/^[0-9A-HJKMNP-TV-Z]{26}$/.test(targetId))revealSavedGroup(state.groups.find(group=>group.id===targetId));
  if(mirrorAllowed())runMirror(false).catch(report);
  runLibraryBackup(false).catch(()=>{});
}

async function exportData(){
  const {files}=await ask({op:'export_library'});
  const date=new Date().toISOString().slice(0,10);
  download(`raf-export-${date}.json`,exportDocument(files),'application/json');
  await message('export-complete');
  storageState.lastExport=new Date().toISOString();
  syncStorageSettings();
}
let pendingMassDelete, mirrorRunning=false;
const mirrorAllowed=()=>storageState.permitted&&storageState.storageMode==='browser';
const mirrorError=error=>({manifestCorrupt:t('mirrorCorrupt'),invalidPath:t('errInvalidRequest'),emptyGuard:t('mirrorEmpty'),mirrorChanged:t('mirrorChanged')})[error?.code]??(error?.message||String(error));
async function syncMirrorSettings(){
  const box=$('folderMirror');
  if(!box)return;
  box.hidden=!mirrorAllowed();
  if(box.hidden)return;
  const supported=typeof window.showDirectoryPicker==='function';
  const dir=supported?await mirrorHandle.get():null;
  const granted=dir&&await dir.queryPermission({mode:'readwrite'})==='granted';
  $('mirrorChoose').hidden=!supported||!!dir;
  $('mirrorSync').hidden=!granted;
  $('mirrorAllowDeletes').hidden=!granted||!pendingMassDelete;
  $('mirrorReconnect').hidden=!dir||granted;
  $('mirrorStop').hidden=!dir;
  if(!supported)$('mirrorStatus').textContent=t('mirrorUnsupported');
  else if(!dir)$('mirrorStatus').textContent='';
  else if(!granted)$('mirrorStatus').textContent=t('mirrorNeedsPermission',dir.name);
  else if(!$('mirrorStatus').textContent)$('mirrorStatus').textContent=t('mirrorFolder',dir.name);
}
async function runMirror(allowDeletes=false){
  if(mirrorRunning||!mirrorAllowed()||allowDeletes&&!pendingMassDelete||
    typeof window.showDirectoryPicker!=='function')return;
  mirrorRunning=true;
  try{
    const dir=await mirrorHandle.get();
    if(!dir||await dir.queryPermission({mode:'readwrite'})!=='granted')return;
    const approvedDeletes=allowDeletes?pendingMassDelete:undefined;
    pendingMassDelete=undefined;
    $('mirrorAllowDeletes').hidden=true;
    const result=await syncMirror({dir,library:await mirrorHandle.library(),allowDeletes,approvedDeletes,
      active:()=>mirrorActive(dir),files:async()=>(await ask({op:'export_library'})).files,
      apply:changes=>ask({op:'apply_folder_changes',...changes})});
    const lines=[t('mirrorSynced',dir.name,new Date().toLocaleTimeString(LOCALE)),
      t('mirrorIncomingTrashed',result.imported+result.updated,result.trashed),
      result.conflicts.length?t('mirrorConflicts',result.conflicts.length,result.conflicts.slice(0,10).join(', ')):
        t('mirrorConflictCount',0)];
    if(result.skipped.length)lines.push(t('mirrorSkipped',result.skipped.length,result.skipped.slice(0,10).join(', ')));
    $('mirrorStatus').textContent=lines.join(' ');
    if(result.imported||result.updated||result.trashed||result.conflicts.length)await refresh();
  }catch(error){
    if(error?.code==='massDelete'){
      pendingMassDelete=error.deletePaths;
      $('mirrorStatus').textContent=t('mirrorMassDelete',error.count);
      $('mirrorAllowDeletes').hidden=false;
    }else if(error?.code!=='stopped')$('mirrorStatus').textContent=mirrorError(error);
  }finally{mirrorRunning=false;}
}
async function mirrorActive(dir){
  const now=await message('storage-state'),stored=await mirrorHandle.get();
  return now.permitted&&now.storageMode==='browser'&&!!stored&&
    await stored.isSameEntry(dir)&&await dir.queryPermission({mode:'readwrite'})==='granted';
}
let mirrorTimer;
function scheduleMirror(){
  if(!mirrorAllowed())return;
  clearTimeout(mirrorTimer);
  mirrorTimer=setTimeout(()=>runMirror(false).catch(report),5000);
}
async function stopMirror(){
  clearTimeout(mirrorTimer);
  pendingMassDelete=undefined;
  await mirrorHandle.clear();
  $('mirrorStatus').textContent='';
  await syncMirrorSettings();
}
function createMirrorSettings(){
  const box=text('section','','settings-section');box.id='folderMirror';
  const actions=text('div','','settings-inline-actions');
  const add=(id,label,run)=>{const item=button(t(label),run);item.id=id;item.hidden=true;actions.append(item);};
  const connected=async dir=>{
    if(await dir.requestPermission({mode:'readwrite'})!=='granted')throw Error(t('permissionDenied'));
    await mirrorHandle.set(dir);
    $('mirrorStatus').textContent='';
    await syncMirrorSettings();
    await runMirror(false);
  };
  add('mirrorChoose','mirrorChoose',async()=>{
    let dir;
    try{dir=await window.showDirectoryPicker({id:'raf-mirror',mode:'readwrite'});}
    catch(error){if(error?.name==='AbortError')return;throw error;}
    await connected(dir);
  });
  add('mirrorSync','mirrorSync',()=>runMirror(false));
  add('mirrorAllowDeletes','mirrorAllowDeletes',()=>runMirror(true));
  add('mirrorReconnect','mirrorReconnect',async()=>{const dir=await mirrorHandle.get();if(dir)await connected(dir);});
  add('mirrorStop','mirrorStop',stopMirror);
  const status=text('p');status.id='mirrorStatus';status.setAttribute('role','status');
  box.append(text('h3',t('mirrorTitle')),text('p',t('mirrorHelp'),'meta'),actions,status);
  return box;
}
// Independent daily backup (see folder-backup.js): a folder in Chromium, Downloads/Raf in Firefox.
const downloadsPerm={permissions:['downloads']};
const folderBackupKind=()=>typeof window.showDirectoryPicker==='function'?'folder':'downloads';
const backupAllowed=()=>(supports.downloads||folderBackupKind()==='folder')&&storageState.permitted&&storageState.storageMode==='browser';
const readBackupState=async()=>(await chrome.storage.local.get(BACKUP_KEY))[BACKUP_KEY]||null;
async function runLibraryBackup(force=false){
  if(!backupAllowed())return;
  try{
    await runFolderBackup({storage:chrome.storage.local,getDir:()=>backupHandle.get(),force,
      getDownloads:async()=>await chrome.permissions.contains(downloadsPerm)?chrome.downloads:null,
      exportFiles:async()=>(await ask({op:'export_library'})).files});
  }finally{await syncFolderBackup();}
}
async function syncFolderBackup(){
  const box=$('folderBackup');
  if(!box)return;
  box.hidden=!backupAllowed();
  const state=await readBackupState();
  const enabled=Boolean(state?.enabled);
  const dir=enabled&&state.kind==='folder'?await backupHandle.get().catch(()=>null):null;
  const granted=Boolean(dir&&await dir.queryPermission({mode:'readwrite'})==='granted');
  const kind=enabled?state.kind:folderBackupKind();
  $('folderBackupHelp').textContent=t(kind==='folder'?'folderBackupHelp':'folderBackupHelpDownloads',t('importData'))+
    ' '+t('exportScopePageNotes');
  $('folderBackupChoose').hidden=enabled||kind!=='folder';
  $('folderBackupAllow').hidden=enabled||kind!=='downloads';
  $('folderBackupReconnect').hidden=!(enabled&&kind==='folder'&&dir&&!granted);
  $('folderBackupNow').hidden=!enabled;
  $('folderBackupStop').hidden=!enabled;
  const lines=[];
  if(enabled&&kind==='folder'&&dir)lines.push(t('folderBackupFolder',dir.name));
  if(enabled)lines.push(state.last?t('folderBackupLast',new Date(state.last).toLocaleString(LOCALE)):t('folderBackupNever'));
  if(enabled&&state.error)lines.push(state.error==='backupPermission'?t('permissionDenied'):t('folderBackupFailed',state.error));
  const stale=backupAllowed()&&backupStale(state);
  if(stale)lines.push(t('folderBackupStale',t('folderBackupNow')));
  $('folderBackupStatus').textContent=lines.join(' ');
  $('backupNoticeText').textContent=stale?t('folderBackupStale',t('folderBackupNow')):'';
  $('backupNotice').hidden=!stale||backupNoticeDismissed;
}
let backupNoticeDismissed=false;
async function enableFolderBackup(kind,setDir){
  await configureFolderBackup({storage:chrome.storage.local,kind,setDir});
  await runLibraryBackup(false);
}
async function stopFolderBackup(){
  await disableFolderBackup({storage:chrome.storage.local,clearDir:()=>backupHandle.clear()});
  await syncFolderBackup();
}
function createFolderBackupSettings(){
  const box=text('section','','settings-section');box.id='folderBackup';
  const actions=text('div','','settings-inline-actions');
  const add=(id,label,run)=>{const item=button(t(label),run);item.id=id;item.hidden=true;actions.append(item);};
  add('folderBackupChoose','folderBackupChoose',async()=>{
    let dir;
    try{dir=await window.showDirectoryPicker({id:'raf-backup',mode:'readwrite'});}
    catch(error){if(error?.name==='AbortError')return;throw error;}
    if(await dir.requestPermission({mode:'readwrite'})!=='granted')throw Error(t('permissionDenied'));
    await enableFolderBackup('folder',()=>backupHandle.set(dir));
  });
  add('folderBackupAllow','folderBackupAllow',async()=>{
    // The permission request must be the first awaited call so it stays inside the click gesture.
    if(!await chrome.permissions.request(downloadsPerm))throw Error(t('permissionDenied'));
    await enableFolderBackup('downloads');
  });
  add('folderBackupReconnect','mirrorReconnect',async()=>{
    const dir=await backupHandle.get();
    if(dir&&await dir.requestPermission({mode:'readwrite'})==='granted')await runLibraryBackup(true);
    await syncFolderBackup();
  });
  add('folderBackupNow','folderBackupNow',()=>runLibraryBackup(true));
  add('folderBackupStop','folderBackupStop',stopFolderBackup);
  const help=text('p','','meta');help.id='folderBackupHelp';
  const status=text('p');status.id='folderBackupStatus';status.setAttribute('role','status');
  box.append(text('h3',t('folderBackupTitle')),help,actions,status);
  return box;
}
function openImport(){
  clearDialogError($('importDialog'));
  showDialog($('importDialog'));
}
async function deleteBrowserData(){
  const result=await editFields(t('deleteAllData'),[{label:t('typeDelete'),pattern:'DELETE'}],t('deleteAllData'));
  if(result?.[0]!=='DELETE')return;
  await stopMirror();
  await stopFolderBackup();
  await mirrorHandle.reset();
  await ask({op:'delete_all_data',confirmation:result[0]});
  $('settingsDialog').close();
  await refresh();
}
function selectControl(id,options){
  const select=document.createElement('select');select.id=id;
  for(const [value,label] of options){
    const option=text('option',label);option.value=value;select.append(option);
  }
  return select;
}
function labeledControl(id,label,control){
  const line=text('label',label);line.id=id;line.append(control);return line;
}
function moveSettings(panel, ids){
  for(const id of ids){
    const control=$(id);
    panel.append(control.closest('label')||control);
  }
}
function setupStorageSettings(){
  const dialog=$('settingsDialog');
  settingsNav=settingsTabs(dialog,$('settingsTitle'),{
    appearance:'appearance',general:'settingsGeneral',opening:'settingsOpening',storage:'settingsStorage',
    ai:'settingsAi',backups:'backups',privacy:'settingsPrivacy',advanced:'settingsAdvanced'
  },t);
  const panels=settingsNav.panels;
  moveSettings(panels.general,['settingLanguage','settingLegacy','settingOpenAfterSave','settingTabDate','settingIncludePinned',
    'settingAddress','settingDuplicate','settingTitle','settingColorMeanings']);
  const agentNames=text('input');agentNames.id='agentTabGroups';agentNames.type='text';
  panels.general.append(labeledControl('agentTabGroupsRow',t('agentTabGroups'),agentNames));
  agentNames.value='Claude, Codex, Gemini, Agent';
  const tabThreshold=text('input');
  tabThreshold.id='settingOpenTabsWarningThreshold';tabThreshold.type='number';tabThreshold.min='0';
  tabThreshold.max=String(Number.MAX_SAFE_INTEGER);tabThreshold.required=true;
  panels.general.append(labeledControl('openTabsWarningThresholdRow',t('openTabsWarningThreshold'),tabThreshold));
  if(supports.tabDiscard){
    const hours=new Intl.NumberFormat(bcp47(),{style:'unit',unit:'hour',unitDisplay:'long'});
    const idleSleep=selectControl('settingIdleSleep',[['0',t('idleSleepOff')],...IDLE_SLEEP_HOURS.map(value=>[String(value),hours.format(value)])]);
    idleSleep.setAttribute('aria-describedby','idleSleepHelp');
    const idleSleepHelp=text('p',t('idleSleepHelp'),'meta');idleSleepHelp.id='idleSleepHelp';
    panels.general.append(labeledControl('idleSleepRow',t('idleSleep'),idleSleep),idleSleepHelp);
    idleSleep.addEventListener('change',guarded(()=>message('set-idle-sleep',{hours:Number(idleSleep.value)})));
  }
  panels.general.append(text('p',t('libraryKeyboardShortcuts'),'meta'));
  appendDonation(panels.general,t);
  moveSettings(panels.opening,['settingConfirmOpen','settingOpenThreshold','settingOpenTarget',
    'settingBackground','settingDiscard','settingBatch','settingLimit']);
  moveSettings(panels.ai,['settingAiMode']);
  const autoClose=text('input');autoClose.type='checkbox';autoClose.id='settingAutoCloseJunk';
  autoClose.setAttribute('aria-describedby','autoCloseHelp');
  const autoCloseHelp=text('p',t('autoCloseHelp'),'meta');autoCloseHelp.id='autoCloseHelp';
  panels.ai.append(labeledControl('autoCloseJunkRow',t('autoCloseJunk'),autoClose),autoCloseHelp);
  autoClose.addEventListener('change',async()=>{
    autoClose.disabled=true;
    const enabled=autoClose.checked;
    try { await saveAutoCloseSetting(chrome,enabled); }
    catch(error) { autoClose.checked=!enabled;report(error); }
    finally { autoClose.disabled=false; }
  });
  const agentBridge=text('input');agentBridge.type='checkbox';agentBridge.id='settingAgentBridge';
  agentBridge.setAttribute('aria-describedby','agentBridgeHelp');
  const agentBridgeHelp=text('p',t('agentBridgeHelp'),'meta');agentBridgeHelp.id='agentBridgeHelp';
  panels.ai.append(labeledControl('agentBridgeRow',t('agentBridge'),agentBridge),agentBridgeHelp);
  agentBridge.addEventListener('change',async()=>{
    agentBridge.disabled=true;
    const enabled=agentBridge.checked;
    try { await message('set-agent-bridge',{enabled}); }
    catch(error) { agentBridge.checked=!enabled;report(error); }
    finally { agentBridge.disabled=false; }
  });
  for(const [panel,key] of [[panels.general,'neverCloseSites'],[panels.ai,'hideFromAi']]){
    const field=text('input');field.type='text';field.id=key;field.spellcheck=false;
    panel.append(labeledControl(key+'Row',t(key),field));
  }
  moveSettings(panels.backups,['settingTrashRetention','settingMinutes','settingCount','settingDays']);
  moveSettings(panels.privacy,['settingTracking','settingExcluded','youtubePermission']);
  moveSettings(panels.advanced,['settingRules','folderIds','settingCleanupRules','cleanEmptySetting']);

  const youtubeRow=text('div','','settings-inline-actions');
  const youtubeBtn=$('youtubePermission');
  youtubeBtn.type='button';
  const youtubeRevoke=button(t('youtubeRevoke'),async()=>{
    await chrome.permissions.remove(youtubePerm);
    await syncYoutubePermission();
  });
  youtubeRevoke.id='youtubeRevoke';
  youtubeRevoke.hidden=true;
  youtubeBtn.replaceWith(youtubeRow);
  youtubeRow.append(youtubeBtn,youtubeRevoke);

  const mode=selectControl('storageMode',[['browser',t('browserStorage')],['helper',t('helperStorage')]]);
  mode.addEventListener('change',async()=>{
    mode.disabled=true;
    const next=mode.value;
    try{
      await message('set-storage-mode',{mode:next});
    }catch(error){mode.disabled=false;mode.value=storageState.storageMode;report(error);}
  });
  const persistence=text('p');persistence.id='persistenceStatus';persistence.setAttribute('role','status');
  const reminder=text('p',t('exportReminder'),'meta');reminder.id='exportReminder';
  const browserData=text('div');browserData.id='browserDataSettings';
  browserData.append(persistence,text('p',t('browserUninstall')),button(t('deleteAllData'),deleteBrowserData));
  const dataActions=text('div','', 'settings-inline-actions');
  const exportButton=button(t('exportData'),exportData);exportButton.id='exportData';
  dataActions.append(exportButton,button(t('importData'),openImport));
  if(supports.helper)panels.storage.append(labeledControl('modeSetting',t('storageMode'),mode),text('p',t('storageModeHelp')));
  panels.storage.append(dataActions,text('p',t('exportScope'),'meta'),text('p',t('exportScopePageNotes'),'meta'),reminder,createMirrorSettings(),browserData);

  const backups=button(t('backups'),()=>{dialog.close();state.view='backups';render();});
  panels.backups.append(backups,createFolderBackupSettings());
  const check=document.createElement('input');check.type='checkbox';check.setAttribute('role','switch');check.id='automaticSnapshots';
  check.addEventListener('change',()=>message('set-consent',{snapshots:check.checked}).catch(error=>{
    check.checked=!check.checked;report(error);
  }));
  const revoke=button(t('withdrawConsent'),async()=>{await message('set-consent',{snapshots:null});await stopMirror();});revoke.id='withdrawConsent';
  const grant=button(t('reviewConsent'),()=>{dialog.close();showOnboarding();});grant.id='reviewConsent';
  const snapshotSetting=text('div');snapshotSetting.id='snapshotConsent';
  const snapshotLabel=text('label',t('automaticSnapshots'));snapshotLabel.append(check);
  const snapshotHelp=text('p',t('consentSnapshots'),'meta');snapshotHelp.id='snapshotHelp';
  check.setAttribute('aria-describedby',snapshotHelp.id);
  snapshotSetting.append(snapshotLabel,snapshotHelp);
  panels.privacy.prepend(snapshotSetting,revoke,grant);

  const helper=text('section','','settings-section');helper.id='helperSettings';
  const os=selectControl('helperOs',[['linux','Linux'],['mac','macOS'],['windows','Windows']]);
  const platform=navigator.userAgentData?.platform || navigator.platform;
  os.value=/win/i.test(platform)?'windows':/mac/i.test(platform)?'mac':'linux';
  const browser=selectControl('helperBrowser',Object.entries(helperBrowsers));
  const command=text('code');command.id='helperCommand';
  const updateCommand=()=>{
    browser.querySelector('[value="brave-origin"]').disabled=os.value!=='linux';
    if(browser.selectedOptions[0].disabled)browser.value='brave';
    command.textContent=helperCommand(os.value,browser.value);
  };
  browser.value=supports.favicon?'chrome':'firefox';
  const userAgent=navigator.userAgent;
  if(/Edg\//.test(userAgent))browser.value='edge';
  if(/Vivaldi\//.test(userAgent))browser.value='vivaldi';
  navigator.brave?.isBrave().then(isBrave=>{
    if(isBrave && browser.value==='chrome'){browser.value='brave';updateCommand();}
  }).catch(()=>{});
  os.addEventListener('change',updateCommand);
  browser.addEventListener('change',updateCommand);
  updateCommand();
  const status=text('p');status.id='helperStatus';status.setAttribute('role','status');
  const root=text('p');root.id='helperRoot';root.className='meta';
  const reconnect=button(t('reconnectHelper'),reconnectHelper);reconnect.id='helperReconnectSetting';
  const test=button(t('testConnection'),testHelper);test.id='helperTest';
  helper.append(text('h3',t('helperStorage')),labeledControl('helperOsRow',t('operatingSystem'),os),
    labeledControl('helperBrowserRow',t('helperBrowser'),browser),text('p',t('helperInstallWhere')),command,button(t('copyCommand'),()=>navigator.clipboard.writeText(command.textContent)),
    reconnect,test,status,root);
  panels.storage.append(helper);

  $('helperNotice').append(text('span',t('errHelperPermission')),button(t('reconnectHelper'),reconnectHelper),
    button(t('settingsStorage'),()=>openSettings('storage')));
  $('privacyNotice').append(text('span',t('existingConsentNotice')),button(t('close'),async()=>{
    await message('dismiss-consent-notice');
    storageState.consentNotice=false;
    syncStorageSettings();
  }));
}

function syncStorageSettings(){
  const browser=storageState.storageMode==='browser';
  if(supports.helper)$('storageMode').value=storageState.storageMode;
  $('browserDataSettings').hidden=!browser;
  $('helperSettings').hidden=browser;
  $('helperNotice').hidden=browser||storageState.helperPermission;
  $('helperReconnectSetting').hidden=storageState.helperPermission;
  $('helperTest').disabled=!storageState.helperPermission;
  $('privacyNotice').hidden=!storageState.consentNotice;
  $('automaticSnapshots').checked=!!storageState.snapshots;
  $('snapshotConsent').hidden=!storageState.permitted;
  $('withdrawConsent').hidden=!storageState.permitted;
  $('reviewConsent').hidden=storageState.permitted;
  syncExportReminder();
  $('saveSettings').disabled=!browser&&!storageState.helperPermission;
  const helperAiToggle=$('aiToolsToggle');
  if(helperAiToggle)helperAiToggle.closest('label').hidden=browser;
  $('agentBridgeRow').hidden=$('agentBridgeHelp').hidden=browser;
  syncAgentPlan().catch(report);
  syncMirrorSettings().catch(report);
  syncFolderBackup().catch(report);
  if(browser&&['ai_locked','journals','suggestions'].includes(state.view))state.view='all';
  syncAiTools();
}

function setupAppearance(){
  let prefs;const root=document.documentElement;
  const box=text('div','', 'settings-section appearance');box.append(text('h3',t('appearance')));
  const row=(label,...items)=>{const line=text('div','', 'row');line.append(text('span',label),...items);box.append(line);return line;};
  const segmented=(key,options)=>{
    const group=text('div','', 'segmented');group.setAttribute('role','group');
    for(const [value,label] of options){
      const item=button(label,()=>update({[key]:value}));item.type='button';item.dataset.value=value;group.append(item);
    }
    group.dataset.key=key;return group;
  };
  const accentRow=text('div','', 'swatches');
  for(const [name,hex] of Object.entries(ACCENTS)){
    const swatch=button('',()=>update({accent:hex}));swatch.type='button';swatch.className='swatch';
    swatch.style.setProperty('--swatch',hex);swatch.dataset.value=hex;swatch.title=name;swatch.setAttribute('aria-label',name);
    accentRow.append(swatch);
  }
  const accentPicker=document.createElement('input');accentPicker.type='color';accentPicker.title=t('customColor');
  accentPicker.setAttribute('aria-label',t('customColor'));
  accentPicker.addEventListener('input',()=>update({accent:accentPicker.value}));accentRow.append(accentPicker);
  const bgPicker=document.createElement('input');bgPicker.type='color';bgPicker.setAttribute('aria-label',t('backgroundColor'));
  bgPicker.addEventListener('input',()=>update({background:'color',backgroundColor:bgPicker.value}));
  const file=document.createElement('input');file.type='file';file.accept='image/*';file.hidden=true;
  file.addEventListener('change',guarded(async()=>{
    if(!file.files[0])return;
    try{await update({background:'image',image:await imageToDataUrl(file.files[0])});}
    finally{file.value='';}
  }));
  const choose=button(t('chooseImage'),()=>file.click());choose.type='button';
  const dim=document.createElement('input');dim.type='range';dim.min='0';dim.max='90';dim.setAttribute('aria-label',t('imageDim'));
  dim.addEventListener('change',()=>update({dim:Number(dim.value)}));
  row(t('theme'),segmented('theme',[['system',t('themeAuto')],['light',t('themeLight')],['dark',t('themeDark')]]));
  const presets=text('div','','settings-inline-actions');
  for(const [key,change] of Object.entries(THEME_PRESETS)){
    const item=button(t(key),()=>update(change));item.type='button';presets.append(item);
  }
  row(t('appearancePresets'),presets);
  const density=document.createElement('select');density.id='densitySelect';density.setAttribute('aria-label',t('density'));
  for(const [value,key] of [['comfortable','comfortable'],['compact','compact']]){const option=text('option',t(key));option.value=value;density.append(option);}
  density.value=uiPrefs.density;density.addEventListener('change',()=>{uiPrefs.density=density.value;savePrefs();render();});
  row(t('density'),density);
  const aiLine=text('label','');const aiToggle=document.createElement('input');aiToggle.type='checkbox';aiToggle.id='aiToolsToggle';aiToggle.checked=showAiTools();
  aiToggle.addEventListener('change',()=>{uiPrefs.showAiTools=aiToggle.checked;savePrefs();syncAiTools();});
  aiLine.append(aiToggle,document.createTextNode(' '+t('aiAgentTools')));
  row(t('accentColor'),accentRow);
  row(t('background'),segmented('background',[['none',t('none')],['tint',t('backgroundTint')],['color',t('backgroundColor')],['image',t('backgroundImage')]]),bgPicker,choose,file);
  const dimRow=row(t('imageDim'),dim);
  settingsNav.panels.ai.prepend(aiLine);
  settingsNav.panels.appearance.append(box);
  function sync(){
    for(const group of box.querySelectorAll('.segmented'))
      for(const item of group.children)item.setAttribute('aria-pressed',String(item.dataset.value===prefs[group.dataset.key]));
    Object.values(THEME_PRESETS).forEach((change,index)=>{
      const matches=Object.entries(change).every(([key,value])=>prefs[key]===value);
      presets.children[index].setAttribute('aria-pressed',String(matches));
    });
    for(const swatch of accentRow.querySelectorAll('.swatch'))swatch.setAttribute('aria-pressed',String(swatch.dataset.value===prefs.accent));
    accentPicker.value=prefs.accent;bgPicker.value=prefs.backgroundColor;dim.value=String(prefs.dim);
    dimRow.hidden=prefs.background!=='image';
  }
  async function update(change){
    // Picking "image" without a stored image opens the file chooser instead.
    if(change.background==='image'&&!change.image&&!prefs.image){file.click();return;}
    try{prefs=await saveAppearance(chrome,root,{...prefs,...change});sync();}
    catch(e){report(e);}
  }
  window.matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change',()=>{
    if(prefs?.theme==='system')applyAppearance(root,prefs);
  });
  loadAppearance(chrome,root).then(value=>{prefs=value;sync();});
}
function showAiTools(){return storageState.storageMode==='helper' && (uiPrefs.showAiTools ?? !!state.aiToolsInferred);}
function aiTool(element, helperOnly=false){
  element.dataset.aiTool=helperOnly?'helper':'true';
  element.hidden=!showAiTools()||(helperOnly&&storageState.storageMode!=='helper');
  return element;
}
function syncAiTools(){
  if($('aiToolsToggle'))$('aiToolsToggle').checked=Boolean(uiPrefs.showAiTools ?? state.aiToolsInferred);
  for(const item of document.querySelectorAll('[data-ai-tool]'))aiTool(item,item.dataset.aiTool==='helper');
  if($('aiModeRow'))$('aiModeRow').hidden=!showAiTools()||storageState.storageMode!=='helper';
}

const layoutLabel=text('label',t('view')+' ','view-toggle');
// One icon button toggles every group open or closed, keeping the search box wide.
let allCollapsed=false;
const collapseAll=button('',()=>{
  allCollapsed=!allCollapsed;
  if(allCollapsed)for(const group of state.groups)collapsedGroups.add(group.id);else collapsedGroups.clear();
  expandedGroups.clear();syncFoldAll();render();
});
collapseAll.className='fold-all';$('count').before(collapseAll);
function syncFoldAll(){
  const label=t(allCollapsed?'expandAll':'collapseAll');
  collapseAll.title=label;collapseAll.setAttribute('aria-label',label);collapseAll.dataset.state=allCollapsed?'collapsed':'expanded';
}
syncFoldAll();
const layoutSelect=document.createElement('select');layoutSelect.id='layout';
for(const [value,label] of [['folder',t('layoutFolders')],['time',t('layoutTime')]]){
  const option=text('option',label);option.value=value;layoutSelect.append(option);
}
layoutLabel.append(layoutSelect);
collapseAll.before(layoutLabel);
layoutSelect.addEventListener('change',()=>{
  state.layout=layoutSelect.value;uiPrefs.layout=state.layout;savePrefs();
  searchNow().catch(report);
});
const timeSelect=document.createElement('select');timeSelect.id='timeSort';timeSelect.hidden=true;
timeSelect.setAttribute('aria-label',t('sortOrder'));
for(const [value,label] of [['newest',t('newestFirst')],['oldest',t('oldestFirst')]]){
  const option=text('option',label);option.value=value;timeSelect.append(option);
}
$('sort').after(timeSelect);timeSelect.addEventListener('change',()=>render());
let resizing=false;
$('sidebarResize').addEventListener('pointerdown',event=>{resizing=true;event.target.setPointerCapture(event.pointerId);});
$('sidebarResize').addEventListener('pointermove',event=>{if(!resizing)return;
  // Measure sidebar width from the right edge in right-to-left layouts.
  const edge=direction()==='rtl'?window.innerWidth-event.clientX:event.clientX;
  uiPrefs.sidebarWidth=Math.max(240,Math.min(600,edge));
  document.documentElement.style.setProperty('--sidebar-width',`${uiPrefs.sidebarWidth}px`);});
$('sidebarResize').addEventListener('pointerup',()=>{resizing=false;savePrefs();});
const siteBadge=button('',()=>{state.siteFilter=null;state.siteSubdomains=false;state.query='';
  if(state.view==='sites'){state.layout=uiPrefs.layout==='time'?'time':'folder';$('layout').value=state.layout;}
  $('search').value='';return searchNow();});siteBadge.id='siteBadge';siteBadge.hidden=true;
const siteScope=button('',()=>{state.siteSubdomains=!state.siteSubdomains;render();});
siteScope.id='siteScope';siteScope.hidden=true;
document.querySelector('.filters').append(siteBadge,siteScope);

$('search').value=state.query;
$('openTabsSearch').addEventListener('input',drawOpenTabs);
$('openTabsWithNotes').addEventListener('change',drawOpenTabs);
$('openTabsAgentOnly').addEventListener('change',drawOpenTabs);
$('openTabsUnsavedOnly').addEventListener('change',drawOpenTabs);
let searchTimer;
$('search').addEventListener('input',e=>{
  const {site,query}=splitSiteTerm(e.target.value);
  state.siteFilter=site;
  state.siteSubdomains=!!state.siteFilter;
  if(state.siteFilter){state.layout='time';$('layout').value='time';uiPrefs.layout='time';savePrefs();}
  state.query=query.trim();state.searchIds=null;
  searchSequence++;state.searchLimited=false;
  clearTimeout(searchTimer);
  if(state.layout==='time')searchTimer=setTimeout(()=>render(),250);
  else {
    render();
    if(hasSearchCriteria(searchPayload()))searchTimer=setTimeout(()=>searchNow().catch(report),250);
  }
});
for(const input of document.querySelectorAll('.advanced input'))input.addEventListener('change',()=>searchNow().catch(report));
$('selectAll').addEventListener('click',()=>{for(const g of state.groups.filter(visible))state.selected.add(g.id);render();});
$('selectInvert').addEventListener('click',()=>{
  for(const g of state.groups.filter(visible)){
    if(state.selected.has(g.id))state.selected.delete(g.id);
    else state.selected.add(g.id);
  }
  render();
});
for(const [id,above] of [['selectAbove',true],['selectBelow',false]]) $(id).addEventListener('click',()=>{
  const list=displayedGroups();const anchor=list.findIndex(g=>state.selected.has(g.id));
  if(anchor<0)return;
  list.forEach((g,i)=>{if(above?i<anchor:i>anchor)state.selected.add(g.id);});render();
});
$('merge').addEventListener('click',guarded(async()=>{
  if(state.selected.size<2)throw Error(t('errSelectTwo'));
  const result=await editFields(t('mergeGroups'),[{label:t('mergedName'),
    value:state.groups.find(g=>state.selected.has(g.id))?.name||t('mergedDefault')}]);
  if(!result)return;
  await scheduleReminders(await ask({op:'merge',ids:[...state.selected],name:result[0].trim()}));state.selected.clear();await refresh();
}));
$('clearSelection').addEventListener('click',()=>{state.selected.clear();state.selectedTabs.clear();render();});
showDropTargets($('groups'),(id,link)=>{
  const group=state.groups.find(item=>item.id===id);
  return link?takesLinks(group):!!group&&!isLive(group);
});
rangeSelect($('groups'),'.tabselect');
rangeSelect($('groups'),'.group > input[type="checkbox"]');
$('openSelected').addEventListener('click',guarded(openSelected));
$('moveSelectedTabs').addEventListener('click',guarded(moveSelectedTabs));
$('bulkTrash').addEventListener('click',guarded(async()=>{
  // The versions the user confirmed: a group changed during the backup is refused, not trashed.
  const confirmed=state.groups.filter(item=>state.selected.has(item.id));
  const sources=state.groups.filter(group=>!state.selected.has(group.id)&&state.selectedTabs.get(group.id)?.size);
  if(sources.some(group=>group.locked))throw Error(t('errLockedDelete'));
  const tabs=sources.reduce((sum,group)=>sum+state.selectedTabs.get(group.id).size,0);
  const questions=[confirmed.length?tp('confirmTrashGroups',confirmed.length):'',tabs?tp('confirmTrashTabs',tabs):''].filter(Boolean);
  if(!questions.length||!confirm(questions.join('\n')))return;
  await ask({op:'backup',reason:'bulk-trash-move'});
  const removals=[];let trashed=0;
  try{
    for(const {id,summary} of confirmed){
      const {file}=await ask({op:'move_to_trash',id,expected_summary:summary});
      removals.push({removed:[],file});trashed++;
      state.selected.delete(id);state.selectedTabs.delete(id);
    }
    for(const group of sources){
      const ids=state.selectedTabs.get(group.id);
      const current=await readSavedGroup(group);
      if(current.fields.locked)throw Error(t('errLockedDelete'));
      const removed=current.tabs.filter(tab=>ids?.has(tab.id));
      if(removed.length)removals.push(await removeTabs(group,current,removed));
      else state.selectedTabs.delete(group.id);
    }
  }finally{
    // Tabs that could not be moved stay selected; the ones that were can still be put back.
    await refresh().catch(report);
    if(removals.length)showRemoved(removals,trashed);
  }
}));
$('bulkFolder').addEventListener('click',guarded(async()=>{
  if(!state.selected.size)return;
  const result=await editFields(t('moveSelectedToFolder'),[{label:t('folder'),value:'',
    options:[['',t('root')],...state.folders.map(folder=>[folder.id,folder.name])]}]);
  if(!result)return;
  const folder=result[0]||null;
  for(const id of state.selected){const group=state.groups.find(item=>item.id===id);
    if(group)await change(group,{folder:folder});}
  state.selected.clear();await refresh();
}));
$('undo').addEventListener('click',guarded(async()=>{
  const response=await chrome.runtime.sendMessage({type:'undo-save'});
  if(!response?.ok)throw Error(response?.error||t('errHelper'));
  await refresh();
}));
function openSettings(category){
  const s=state.settings;
  const autoClose=$('settingAutoCloseJunk');
  autoClose.disabled=true;
  chrome.storage.local.get([autoCloseSetting,agentBridgeSetting,idleSleepSetting,skipSavedSetting]).then(data=>{
    autoClose.checked=data[autoCloseSetting]===true;
    $('settingAgentBridge').checked=data[agentBridgeSetting]===true;
    if(supports.tabDiscard)$('settingIdleSleep').value=String(data[idleSleepSetting]||0);
    if(data[skipSavedSetting]===true)$('settingDuplicate').value='skip';
  }).catch(report).finally(()=>{autoClose.disabled=false;});
  $('settingTracking').checked=!!s.clean_tracking;
  $('settingIncludePinned').checked=s.include_pinned===true;
  $('agentTabGroups').value=s.agent_tab_groups??'Claude, Codex, Gemini, Agent';
  const tabThreshold=$('settingOpenTabsWarningThreshold');
  tabThreshold.value=tabThreshold.defaultValue=String(openTabsThreshold());
  $('neverCloseSites').value=s.never_close_sites??DEFAULT_ALLOWLIST.join(', ');
  $('hideFromAi').value=s.hide_from_ai??'';
  $('settingLegacy').checked=!!s.show_legacy_marks;
  $('settingOpenAfterSave').checked=!!s.open_library_after_save;
  $('settingTabDate').checked=s.show_tab_date!==false;
  $('settingConfirmOpen').checked=s.confirm_open!==false;
  $('settingOpenThreshold').value=s.open_confirmation_threshold??8;
  setOpenTarget($('settingOpenTarget'),s.open_target||'current');
  $('settingDiscard').checked=s.discard_tabs!==false;
  $('settingBackground').checked=s.open_in_background!==false;
  $('settingBatch').value=s.open_batch_size??5;
  $('settingTrashRetention').value=s.trash_retention||'30';
  $('settingDuplicate').value=s.duplicates||'allow';$('settingTitle').value=s.duplicate_title||'keep';
  $('settingAddress').value=s.address_display||'full';
  $('settingMinutes').value=s.autosave_minutes??15;$('settingCount').value=s.autosave_count??50;
  $('settingDays').value=s.autosave_days??14;$('settingLimit').value=s.open_limit??100;
  $('settingExcluded').value=(s.excluded_domains||[]).join('\n');
  $('settingRules').value=(s.rules||[]).map(r=>`${r.domain} | ${r.folder}`).join('\n');
  const aiMode=$('settingAiMode');
  aiMode.value=s.ai_mode||'free';
  aiMode.dataset.originalValue=aiMode.value;
  $('settingColorMeanings').value=Object.entries(s.color_meanings||{})
    .map(([color,meaning])=>`${color}: ${meaning}`).join('\n');
  $('settingCleanupRules').value=(s.cleanup_rules||[]).join('\n');
  $('folderIds').textContent=state.folders.map(f=>`${f.name}: ${f.id}`).join(' · ');
  $('cleanEmptySetting').disabled=!state.groups.some(g=>!g.tab_count);
  clearDialogError($('settingsDialog'));
  syncStorageSettings();
  syncYoutubePermission().catch(report);
  settingsNav.open(category);
}
$('settingsButton').addEventListener('click',()=>openSettings());
$('exportHtml').addEventListener('click',guarded(async()=>{
  closeMenus(true);
  const groups=state.groups.filter(visible);
  if(!groups.length)return;
  const chunks=await Promise.all(groups.map(async g=>groupHtml(g,await doc(g))));
  download('raf-export.html',standaloneHtml(chunks.join('\n')),'text/html');
}));
$('cancelSettings').addEventListener('click',()=>$('settingsDialog').close());
$('youtubePermission').addEventListener('click',guarded(async()=>{
  const allowed=await chrome.permissions.request(youtubePerm);
  if(!allowed){$('youtubePermission').textContent=t('permissionDenied');return;}
  await syncYoutubePermission();
}));
async function saveSettings(){
  const tabThreshold=$('settingOpenTabsWarningThreshold');
  const thresholdChanged=tabThreshold.value!==tabThreshold.defaultValue;
  if(thresholdChanged&&!tabThreshold.validity.valid){
    settingsNav.select('general',false);
    tabThreshold.reportValidity();
    return;
  }
  const threshold=tabThreshold.valueAsNumber;
  const rules=$('settingRules').value.split('\n').filter(Boolean).map(line=>{
    const [domain,folder]=line.split(' | ');if(!domain?.trim()||!folder?.trim())throw Error(t('errRuleFormat'));
    return {domain:domain.trim(),folder:folder.trim()};
  });
  const skipSaved=$('settingDuplicate').value==='skip';
  const numeric=normalizeNumericSettings({
    open_confirmation_threshold:$('settingOpenThreshold').value,
    open_batch_size:$('settingBatch').value,
    autosave_minutes:$('settingMinutes').value,
    autosave_count:$('settingCount').value,
    autosave_days:$('settingDays').value,
    open_limit:$('settingLimit').value
  });
  const {ai_mode, ...currentSettings}=state.settings;
  const modeChange=aiModeChange($('settingAiMode'),storageState.storageMode);
  const settings={...currentSettings,clean_tracking:$('settingTracking').checked,
    include_pinned:$('settingIncludePinned').checked,
    show_legacy_marks:$('settingLegacy').checked,
    open_library_after_save:$('settingOpenAfterSave').checked,
    show_tab_date:$('settingTabDate').checked,
    ...(thresholdChanged?{open_tabs_warning_threshold:threshold}:{}),
    agent_tab_groups:$('agentTabGroups').value,
    never_close_sites:parseSiteList($('neverCloseSites').value),
    hide_from_ai:parseSiteList($('hideFromAi').value),
    confirm_open:$('settingConfirmOpen').checked,
    open_confirmation_threshold:numeric.open_confirmation_threshold,
    open_target:$('settingOpenTarget').value,
    discard_tabs:$('settingDiscard').checked,
    open_in_background:$('settingBackground').checked,
    open_batch_size:numeric.open_batch_size,
    trash_retention:$('settingTrashRetention').value,
    duplicates:skipSaved?'allow':$('settingDuplicate').value,duplicate_title:$('settingTitle').value,
    address_display:$('settingAddress').value,
    autosave_minutes:numeric.autosave_minutes,autosave_count:numeric.autosave_count,
    autosave_days:numeric.autosave_days,open_limit:numeric.open_limit,
    excluded_domains:$('settingExcluded').value.split('\n').map(x=>x.trim()).filter(Boolean),
    rules:rules,...modeChange,
    cleanup_rules:$('settingCleanupRules').value.split('\n').map(x=>x.trim()).filter(Boolean),
    color_meanings:Object.fromEntries($('settingColorMeanings').value.split('\n').filter(Boolean)
      .map(line=>{const [color,...rest]=line.split(':');return [color.trim(),rest.join(':').trim()];}))};
  state.settings=await ask({op:'write_settings',settings, ...(modeChange.ai_mode ? {change_ai_mode:true} : {})});
  await chrome.storage.local.set({[skipSavedSetting]:skipSaved});
  if(!settings.show_legacy_marks&&['quick','tasks'].includes(state.view))state.view='all';
  chrome.runtime.sendMessage({type:'settings-changed'}).catch(()=>{});
  if(modeChange.ai_mode==='free'&&state.settings.ai_mode==='approval')throw Error(t('errSettingsFreeBlocked'));
  $('settingsDialog').close();
  render();
}
$('saveSettings').addEventListener('click',guarded(saveSettings));
$('sort').addEventListener('change',()=>render());
$('save').addEventListener('click',guarded(()=>saveFromLibrary('save-all')));
for(const b of document.querySelectorAll('aside [data-view]'))b.addEventListener('click',()=>{
  const layout=state.layout;
  // Entering or leaving the sites view drops its site filter and restores the chosen layout.
  if(b.dataset.view==='sites'||state.view==='sites'){
    state.siteFilter=null;state.siteSubdomains=false;state.layout=uiPrefs.layout==='time'?'time':'folder';$('layout').value=state.layout;
  }
  state.view=b.dataset.view;
  if(layout!==state.layout)searchNow().catch(report);
  else render();
});
for(const [id,glyph] of [['undo','↶'],['moreButton','⋯'],['settingsButton','⚙']])$(id).append(iconSvg(glyph));
$('moreButton').addEventListener('click',event=>{
  event.stopPropagation();const open=!$('moreMenu').classList.contains('open');closeMenus(false);
  if(open)openMenu($('moreMenu'),$('moreButton'));
});
setupStorageSettings();
setupAppearance();
$('import').addEventListener('click',()=>{closeMenus(true);openImport();});
$('exportJsonMenu').addEventListener('click',guarded(()=>{
  closeMenus(true);
  $('exportData').click();
}));
$('backupNoticeNow').addEventListener('click',guarded(()=>runLibraryBackup(true)));
$('dismissBackupNotice').addEventListener('click',()=>{backupNoticeDismissed=true;$('backupNotice').hidden=true;});
$('sortUndo').addEventListener('click',guarded(()=>sortUndo?.()));
$('dismissSortNotice').addEventListener('click',()=>{$('sortNotice').hidden=true;});
$('dismissExportReminder').addEventListener('click',()=>{
  exportReminderDismissed=true;
  syncExportReminder();
  $('moreButton').focus();
});
$('cancelImport').addEventListener('click',()=>$('importDialog').close());
let importChange=0;
$('importFile').addEventListener('change',guarded(async event=>{
  const file=event.target.files[0];
  if(!file)return;
  // The preview of the previous draft must not be importable while this file loads.
  importPreview=null;$('confirmImport').disabled=true;$('preview').textContent='';
  if(file.size>150*1024*1024)throw Error(t('errImportTooLarge'));
  const change=++importChange,content=withoutBookmarkIcons(await file.text());
  if(change!==importChange)return; // Newer input replaced this file while it was being read.
  $('importText').value=content;
  $('importText').dispatchEvent(new Event('input'));
}));
let importPreview=null;
window.addEventListener('hashchange',()=>{
  const id=location.hash.slice(1);
  if(/^[0-9A-HJKMNP-TV-Z]{26}$/.test(id))refresh().then(()=>revealSavedGroup(state.groups.find(group=>group.id===id))).catch(report);
});
$('importText').addEventListener('input',()=>{
  importChange++;
  importPreview=null;
  $('confirmImport').disabled=true;
  $('preview').textContent='';
  $('importError').textContent='';
});
$('previewButton').addEventListener('click',guarded(async()=>{
  const value=$('importText').value;
  const prepared=prepareImport(value);
  const {group_count,tab_count,skipped,...request}=prepared;
  let summary;
  if(request.op==='import_library'){
    summary=t('rafExportReady');
  }else if(request.op==='import_external'){
    summary=[tp('nGroups',group_count),tp('nTabs',tab_count)].join(', ')+(skipped?'. '+skipped:'');
  }else{
    const result=await ask({op:'preview_onetab',text:value});
    if($('importText').value!==value)return;
    if(result.tab_count<=result.invalid.length)throw Error(t('errNothingToImport'));
    summary=[tp('nGroups',result.group_count),tp('nTabs',result.tab_count),
      tp('nInvalid',result.invalid.length)].join(', ');
  }
  $('importError').textContent='';
  $('preview').textContent=summary;
  importPreview={value,request};
  $('confirmImport').disabled=false;
}));
$('confirmImport').addEventListener('click',guarded(async()=>{
  const preview=importPreview;
  if(!preview||preview.value!==$('importText').value)return;
  $('confirmImport').disabled=true;
  $('previewButton').disabled=true;
  try{await ask(preview.request);}
  catch(error){
    if(importPreview===preview)$('confirmImport').disabled=false;
    throw error;
  }finally{$('previewButton').disabled=false;}
  // A draft typed or picked while this import was being written stays in the dialog.
  if(importPreview===preview){
    $('importText').value='';$('importFile').value='';$('importText').dispatchEvent(new Event('input'));
    $('importDialog').close();
  }
  await refresh();
}));
async function importBrowserLinks(kind){
  const tabs=await readBrowserImport(chrome,kind);
  if(!tabs)return;
  if(!tabs.length)throw Error(t('errNothingToImport'));
  const title=kind==='bookmarks'?t('bookmarks'):t('readingList');
  if(!confirm(t('confirmImportLinks',tabs.length,title)))return;
  await ask({op:'backup',reason:kind+'-imports'});
  const importedAt=new Date().toISOString();
  const created=[];
  try{
    for(let i=0;i<tabs.length;i+=100)created.push(await ask({op:'create',
      name:`${title} ${Math.floor(i/100)+1}`,tabs:tabs.slice(i,i+100),
      source:kind,source_order_start:i,imported:importedAt}));
  }catch(error){
    for(const group of created)await ask({op:'move_to_trash',id:group.id,expected_summary:group.summary});
    throw error;
  }
  $('importDialog').close();await refresh();
}
function importBrowser(kind){
  return guarded(()=>withBrowserImport(chrome,window,async()=>{
    $('importBookmarks').disabled=$('importReading').disabled=true;
    try{await importBrowserLinks(kind);}
    finally{$('importBookmarks').disabled=$('importReading').disabled=false;}
  }));
}
$('importBookmarks').addEventListener('click',importBrowser('bookmarks'));
$('importReading').addEventListener('click',importBrowser('readingList'));
$('importReading').hidden=!supports.readingList;
$('importBookmarks').hidden=!supports.bookmarks;
for(const id of ['openTarget','settingOpenTarget']){
  const remove=value=>$(id).querySelector(`option[value="${value}"]`).remove();
  if(!supports.newWindow)remove('new');
  if(!supports.tabGroupChoices){remove('group');remove('collapsed');}
}
for(const id of ['discard','settingDiscard'])$(id).closest('label').hidden=!supports.tabDiscard;
function paletteCommands(){
  const actions=[[t('search'),()=>activeSearch().focus()],
    [t('settings'),()=>{$('settingsButton').focus();$('settingsButton').click();}],
    [t('viewOpenTabs'),()=>document.querySelector('aside [data-view="open-tabs"]').click()],
    [t('statistics'),()=>document.querySelector('aside [data-view="stats"]').click()],
    [t('viewSites'),()=>document.querySelector('aside [data-view="sites"]').click()]];
  if(!$('exportHtml').disabled)actions.push([t('exportHtml'),()=>$('exportHtml').click()]);
  for(const group of state.groups.filter(hasTabs)){
    const location=group.folder?folderName(group.folder):t(group.archived?'viewArchive':'viewAll');
    actions.push([`${t('paletteGroup',group.name)} · ${location}`,()=>
      revealSavedGroup(state.groups.find(current=>current.id===group.id))]);
    if(!privateWindow())actions.push([`${t('paletteSwitch',group.name)} · ${location}`,()=>
      switchWindowTo(state.groups.find(current=>current.id===group.id))]);
  }
  return actions;
}
const siteName=address=>{try{return new URL(address).hostname||address;}catch{return address;}};
// Opens a saved tab as a click in the library would, including its group's usual open mode.
function openFoundTab(row,event){
  const group=state.groups.find(item=>item.id===row.group);
  if(!group)throw Error(t('errSavedGroupMissing'));
  return open(group,row,event);
}
async function paletteTabs(query){
  const matches=tabMatcher(query,{});
  const [windows,saved]=await Promise.all([
    message('list-open-tabs').catch(error=>{report(error);return null;}),
    findSavedTabs(ask,query,20).catch(error=>{report(error);return [];})]);
  const own=chrome.runtime.getURL('');
  const open=(windows??[]).flatMap(({tabs})=>tabs)
    .filter(tab=>!tab.url.startsWith(own)&&matches(tab));
  const openUrls=new Set(open.map(tab=>tab.url));
  return [...open.slice(0,10).map(tab=>[`${t('paletteOpenTab',tab.title||tab.url)} · ${siteName(tab.url)}`,
    guarded(()=>message('focus-open-tab',{tabId:tab.id}))]),
  ...saved.filter(row=>!openUrls.has(row.url)).slice(0,10).map(row=>
    [`${t('paletteSavedTab',row.title||row.url)} · ${row.group_name}`,
      guarded(event=>openFoundTab(row,event))])];
}
const openPalette=commandPalette({dialog:$('palette'),query:$('paletteQuery'),results:$('paletteResults'),
  empty:$('paletteEmpty'),close:$('closePalette'),launcher:$('commandsMenu'),commands:paletteCommands,findTabs:paletteTabs,
  button,closeMenu:()=>closeMenus(true)});
document.addEventListener('keydown',e=>{
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){
    if(!$('libraryShell').hidden&&!document.querySelector('dialog[open]')){
      e.preventDefault();openPalette();
    }
    return;
  }
  const openMenu=document.querySelector('.menu.open');
  if(openMenu){
    if(e.key==='Escape'){e.preventDefault();closeMenus(true);return;}
    if(e.key==='Tab'){closeMenus(true);return;}
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      const items=menuItems(openMenu);
      if(items.length){
        e.preventDefault();
        const idx=items.indexOf(document.activeElement);
        const next=e.key==='ArrowDown'?(idx+1)%items.length:(idx-1+items.length)%items.length;
        items[next].focus();
        return;
      }
    }
    return;
  }
  if(document.querySelector('dialog[open]')||$('onboarding').hidden===false)return;
  libraryShortcut(e,$(state.view==='open-tabs'?'openTabsList':'groups'),activeSearch());
  // Delete only trashes a group when its group heading is focused, never from a tab link.
  if(e.key==='Delete'&&document.activeElement.matches('#groups .group h2[tabindex]')){
    const card=document.activeElement.closest('.group');
    const group=state.groups.find(g=>g.id===card.dataset.groupId);
    if(group&&confirm(t('confirmTrashNamed',group.name)))trashGroup(group).catch(report);
  }
});
initializeLibrary().catch(error=>{
  $('libraryShell').hidden=false;report(error);
});
chrome.storage.onChanged?.addListener((changes,area)=>{
  if(area!=='local')return;
  if(changes.storageMode){location.reload();return;}
  if(changes[BACKUP_KEY]){syncFolderBackup().catch(()=>{});}
  if(changes.lastExport){
    storageState.lastExport=changes.lastExport.newValue;
    syncExportReminder();
  }
  if(changes.consent){
    if(changes.consent.newValue===null){
      storageState.permitted=false;
      if(openTabsActive())syncOpenTabsView();
    }
    message('storage-state').then(next=>{
      storageState=next;
      syncStorageSettings();
      if(openTabsActive())syncOpenTabsView();
      if(next.permitted && !firstSaving && !$('onboarding').hidden)return initializeLibrary();
    }).catch(report);
  }
});
chrome.permissions.onAdded?.addListener(()=>{refreshFailed=false;initializeLibrary().catch(report);});
chrome.permissions.onRemoved?.addListener(()=>{refreshFailed=false;initializeLibrary().catch(report);});
setInterval(()=>{if(document.visibilityState==='visible'&&!refreshFailed)refresh().catch(report);}, 30000);
setInterval(()=>{if(document.visibilityState==='visible')loadOpenTabs().catch(report);}, 2000);
setInterval(()=>{if(document.visibilityState==='visible'&&mirrorAllowed())runMirror(false).catch(report);}, 60000);
chrome.runtime.onMessage.addListener(msg=>{
  if(msg.type==='agent-plan')syncAgentPlan().catch(report);
  if(msg.type==='changed'){
    refreshFailed=false;refresh().catch(report);
    if(msg.op!=='apply_folder_changes')scheduleMirror();
  }
});

let activeConflict;
async function showConflict(path) {
  const data=await ask({op:'read_conflict',file:path});
  activeConflict={path,...data};
  clearDialogError($('conflictDialog'));
  $('conflictName').textContent=path;
  $('conflictLeft').value=data.left;
  $('conflictRight').value=data.right;
  for(const action of $('conflictDialog').querySelectorAll('[data-choice]')) {
    action.hidden=data.read_only===true;
  }
  showDialog($('conflictDialog'));
}
for(const b of document.querySelectorAll('[data-choice]')) b.addEventListener('click',guarded(async()=>{
  if(!activeConflict||activeConflict.read_only)return;
  if(!confirm(t('confirmConflict',b.textContent)))return;
  await ask({op:'resolve_conflict',file:activeConflict.path,choice:b.dataset.choice,
    left_summary:activeConflict.left_summary,right_summary:activeConflict.right_summary});
  $('conflictDialog').close();await refresh();
}));
$('cancelConflict').addEventListener('click',()=>$('conflictDialog').close());
