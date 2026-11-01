import {openMode, restoreTabs, restoreGroups, reminderTime, reconcileGroupCards,
  computeStatistics, timeBuckets, openingPlan, matchesColorAndTag, sortGroups,
  requireOpenTabs, toggleGroupList, hasTabs} from './core.js';
import {createLibraryTab} from './tab-opening.js';

const $ = id => document.getElementById(id);
const state = {
  groups: [],
  docs: new Map(),
  folders: [],
  settings: {},
  selected: new Set(),
  colorFilter: null,
  tagFilter: null,
  siteFilter: null,
  siteSubdomains: false,
  view: 'all',
  layout: 'folder',
  query: new URLSearchParams(location.search).get('q') || '',
  searchIds: null
};
let visibleLimit=30;
const expandedGroups=new Set();
const collapsedGroups=new Set();
let pageObserver;
const pendingDocuments=new Map();
let documentBatchScheduled=false;
function scheduleDocumentBatch(){
  if(documentBatchScheduled)return;
  documentBatchScheduled=true;
  queueMicrotask(async()=>{
    documentBatchScheduled=false;
    const batch=[...pendingDocuments].slice(0,30);
    for(const [id] of batch)pendingDocuments.delete(id);
    try{
      const response=await ask({islem:'oku_coklu',idler:batch.map(([id])=>id)});
      for(const [id,callbacks] of batch){
        const value=response.belgeler[id];state.docs.set(id,value);
        if(state.docs.size>90)state.docs.delete(state.docs.keys().next().value);
        for(const callback of callbacks)callback.resolve(value);
      }
    }catch(error){for(const [,callbacks] of batch)for(const callback of callbacks)callback.reject(error);}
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
const initialParams=new URLSearchParams(location.search);
const openingNotice=initialParams.get('error') ?
  `Kaydetme başarısız: ${initialParams.get('error')}. Yardımcı programa ulaşılamıyorsa KURULUM.md dosyasındaki doktor adımını çalıştırın.` :
  initialParams.has('welcome') ? 'Raf’a hoş geldiniz. Araç çubuğu düğmesi açık sekmeleri kaydeder; kütüphaneyi simgeye sağ tıklayarak veya Alt+Shift+K ile açabilirsiniz.' : '';
const ask = payload => new Promise((resolve, reject) => {
  chrome.runtime.sendMessage({type: 'native', payload}, response => {
    if (chrome.runtime.lastError) reject(Error(chrome.runtime.lastError.message));
    else if (!response?.ok) reject(Error(response?.error || 'Yardımcı hatası'));
    else resolve(response.result);
  });
});
const report = error => {
  const message = error?.message || String(error);
  $('alert').textContent = openingNotice ? `${openingNotice} ${message}` : message;
};
const button = (label, fn) => {
  const element = document.createElement('button');
  element.textContent = label;
  element.addEventListener('click', event => {
    event.stopPropagation();
    Promise.resolve(fn(event)).catch(report);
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
const colorNames={grey:'Gri',blue:'Mavi',red:'Kırmızı',yellow:'Sarı',green:'Yeşil',
  pink:'Pembe',purple:'Mor',cyan:'Camgöbeği',orange:'Turuncu'};
const colorOptions=[['','Yok'],...colors.map(color=>[color,colorNames[color]])];
const tagText=value=>(value||[]).join(', ');
const parseTags=value=>[...new Set(value.split(',').map(x=>x.trim().toLocaleLowerCase('tr'))
  .filter(Boolean))];
const colorDot=(color,meaning='')=>{
  const dot=text('span','',`color-dot color-${color||'none'}`);
  dot.title=meaning||colorNames[color]||'Renk yok';
  return dot;
};
async function editTags(groups){
  const all=[...new Set(state.groups.flatMap(g=>g.etiketler||[]))].sort();
  const current=groups.length===1?tagText(groups[0].etiketler):'';
  const answer=await editFields('Etiketler',[{label:`Virgülle ayırın. Mevcut: ${all.join(', ')}`,
    value:current,suggestions:all}]);
  if(!answer)return;
  const labels=parseTags(answer[0]);
  for(const group of groups)await change(group,{etiketler:labels});
}
async function editColor(groups){
  const answer=await editFields('Renk',[{label:'Chrome sekme grubu rengi',
    value:groups.length===1?groups[0].renk||'':'',options:colorOptions}]);
  if(!answer)return;
  for(const group of groups)await change(group,{renk:answer[0]||null});
}
async function editImportance(group){
  const options=[['','Yok'],...[1,2,3,4,5].map(n=>[String(n),String(n)])];
  const answer=await editFields('Önem',[{label:'1–5 (5 en önemli)',
    value:String(group.onem||''),options}]);
  if(answer)await change(group,{onem:answer[0]?Number(answer[0]):null});
}
async function splitGroup(group){
  const current=await doc(group);
  if(current.sekmeler.length<2)throw Error('Bölmek için en az iki sekme gerekli.');
  const answer=await editFields('Grubu böl',[
    {label:'Konu',value:group.konu||group.ad},
    {label:'Kaçar sekme? (varsayılan 12)',value:'12',type:'number'},
    {label:'Yalnız seçili sıra numaraları (virgülle; boşsa N’erli)',value:''}]);
  if(!answer)return;
  const size=Math.max(1,Number(answer[1])||12);
  const tabs=current.sekmeler;
  let parts=[];
  if(answer[2].trim()){
    const indices=new Set(answer[2].split(',').map(x=>Number(x.trim())-1));
    const picked=tabs.filter((_,i)=>indices.has(i));
    if(!picked.length||picked.length===tabs.length)throw Error('Yeni gruba taşınacak sekmeleri seçin.');
    parts=[tabs.filter((_,i)=>!indices.has(i)),picked];
  }else{
    for(let i=0;i<tabs.length;i+=size)parts.push(tabs.slice(i,i+size));
  }
  if(parts.length<2)throw Error('Bölme için ikinci bir bölüm yok.');
  const topic=answer[0].trim()||group.ad;
  const kumeler=parts.map((part,i)=>({mevcut:i===0,ad:group.ad,
    bolum:{sira:i+1,toplam:parts.length},sekmeler:part.map(t=>t.id)}));
  await ask({islem:'duzen',yazar:'kullanici',plan:{islemler:[
    {islem:'grup_bol',grup:group.id,beklenen_revizyon:current.alanlar.revizyon,
      konu:topic,kumeler}]}});
  await refresh();
}
function editFields(title, fields) {
  return new Promise(resolve => {
    const dialog = $('editDialog');
    const body = $('editFields');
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
          const tail=parts.at(-1).trim().toLocaleLowerCase('tr');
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
    const done = accepted => {
      const values = accepted ? controls.map(control => control.value) : null;
      dialog.close();
      resolve(values);
    };
    $('confirmEdit').onclick = () => done(true);
    $('cancelEdit').onclick = () => done(false);
    dialog.oncancel = event => {event.preventDefault();done(false);};
    dialog.showModal();
    controls[0]?.focus();
  });
}
const folderName = id => state.folders.find(f=>f.id===id)?.ad || id || 'Klasörsüz';
const relativeDate = value => {
  if(!value)return '';
  const minutes=Math.max(0,Math.floor((Date.now()-new Date(value).getTime())/60000));
  if(minutes<1)return 'az önce';
  if(minutes<60)return `${minutes} dk önce`;
  const hours=Math.floor(minutes/60);
  if(hours<24)return `${hours} saat önce`;
  const days=Math.floor(hours/24);
  if(days===1)return 'dün';
  if(days<30)return `${days} gün önce`;
  const months=Math.floor(days/30);
  return months<12?`${months} ay önce`:`${Math.floor(months/12)} yıl önce`;
};
// "3 gün önce · 27.09.2026 14:05" (Berkay: göreli ve tam tarih birlikte)
const fullDate = value => {
  const d=new Date(value);
  if(Number.isNaN(d.getTime()))return '';
  const p=n=>String(n).padStart(2,'0');
  return `${p(d.getDate())}.${p(d.getMonth()+1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const dateLabel = (value, className='datelabel') => {
  const el=text('span','',className);
  if(!value)return el;
  el.append(text('span',relativeDate(value),'rel'),text('span',' · '+fullDate(value),'abs'));
  el.title=value;
  return el;
};
const iconButton = (glyph, label, fn, active=false) => {
  const b=button('',fn);
  b.className='icon'+(active?' on':'');
  b.title=label;
  b.setAttribute('aria-label',label);
  const shapes={
    '★':'M12 2l3 6 6.5 1-4.7 4.6 1.1 6.5L12 17l-5.9 3.1 1.1-6.5L2.5 9 9 8z',
    '☆':'M12 2l3 6 6.5 1-4.7 4.6 1.1 6.5L12 17l-5.9 3.1 1.1-6.5L2.5 9 9 8z',
    '🔒':'M5 10V7a7 7 0 0114 0v3 M4 10h16v12H4z',
    '🔓':'M5 10V7a7 7 0 0113-3 M4 10h16v12H4z',
    '🗑':'M4 6h16 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7',
    'AI🔒':'M3 7h13v10H3z M5 11h2 M12 11h2 M6 15h7 M9 7V4 M18 13v-2a2 2 0 014 0v2 M17 13h6v8h-6z',
    '⋯':'M5 12h.1 M12 12h.1 M19 12h.1'
  };
  if(shapes[glyph]){
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');
    const path=document.createElementNS('http://www.w3.org/2000/svg','path');
    path.setAttribute('d',shapes[glyph]);
    svg.append(path);
    b.append(svg);
  }else b.textContent=glyph;
  return b;
};
function closeMenus(){
  document.querySelectorAll('.menu.open').forEach(menu => menu.classList.remove('open'));
}
document.addEventListener('click',closeMenus);
const menuButton = items => {
  const wrap=text('div','', 'menuwrap');
  const menu=text('div','', 'menu');
  for(const [label,fn] of items){
    const item=button(label,async e=>{closeMenus();await fn(e);});
    item.className='menuitem';
    menu.append(item);
  }
  const toggle=iconButton('⋯','Diğer seçenekler',()=>{
    const wasOpen=menu.classList.contains('open');
    closeMenus();
    if(!wasOpen)menu.classList.add('open');
  });
  wrap.append(toggle,menu);
  return wrap;
};
// Brave/Chrome'un yerel favicon önbelleği ("favicon" izni); ağa çıkmaz.
const faviconUrl = address => {
  const u=new URL(chrome.runtime.getURL('/_favicon/'));
  u.searchParams.set('pageUrl',address);
  u.searchParams.set('size','32');
  return u.toString();
};
const addressLabel = address => {
  const mode = state.settings.adres_gorunumu || 'full';
  if (mode === 'none') return '';
  try {
    const url = new URL(address);
    if (mode === 'domain') return url.hostname;
    if (mode === 'short') return url.hostname + url.pathname.slice(0, 32);
  } catch {}
  return address;
};

let refreshSequence=0;
async function refresh() {
  const sequence=++refreshSequence;
  const previous = new Map(state.groups.map(group => [group.id, group]));
  const oldSettings = JSON.stringify(state.settings);
  const oldFolders = JSON.stringify(state.folders);
  const initial=await ask({islem:'baslangic'});
  const {gruplar:groups,ayarlar:settings,klasorler:folders}=initial;
  const conflicts={dosyalar:initial.cakismalar};
  if(sequence!==refreshSequence)return;
  $('alert').textContent = openingNotice;
  if (conflicts.dosyalar.length) {
    $('alert').textContent = `${conflicts.dosyalar.length} Syncthing çakışması var. `;
    for(const path of conflicts.dosyalar) $('alert').append(button(path,()=>showConflict(path)));
  }
  const changed = new Set(groups.filter(group => {
    const old = previous.get(group.id);
    return !old || old.ozet !== group.ozet || old.guncelleme !== group.guncelleme;
  }).map(group => group.id));
  for (const id of previous.keys()) if (!groups.some(group => group.id === id)) state.docs.delete(id);
  for (const id of changed) state.docs.delete(id);
  state.groups = groups;
  state.settings = settings;
  state.folders = folders;
  state.dashboardMeta=initial;
  state.statsPromise=ask({islem:'istatistik'});
  $('status').textContent = `${groups.length} grup`;
  updateViewCounts();
  state.selected=new Set([...state.selected].filter(id=>state.groups.some(g=>g.id===id)));
  const oldSearch = state.searchIds && [...state.searchIds].sort().join(',');
  await searchNow(false);
  if(sequence!==refreshSequence)return;
  const newSearch = state.searchIds && [...state.searchIds].sort().join(',');
  const stableControls = oldSettings === JSON.stringify(settings) && oldFolders === JSON.stringify(folders) && oldSearch === newSearch;
  if (!stableControls || changed.size || previous.size !== groups.length || !previous.size) {
    const card=document.activeElement?.closest?.('[data-group-id]');
    state.pendingFocus=card && (!stableControls || changed.has(card.dataset.groupId))?{id:card.dataset.groupId,
      index:[...card.querySelectorAll('button,input,a,h2[tabindex]')].indexOf(document.activeElement)}:null;
    const openMenus=[...document.querySelectorAll('.group:has(.menu.open)')].map(node=>node.dataset.groupId);
    const scroll=window.scrollY;
    render(stableControls && previous.size > 0, changed);
    for(const id of openMenus)$('groups').querySelector(`[data-group-id="${id}"] .menu`)?.classList.add('open');
    if(window.scrollY!==scroll)window.scrollTo(0,scroll);
  }
  renderDashboard().catch(report);
}

function searchPayload(){
  return {islem:'ara',sorgu:state.query,yildiz:$('filterStar').checked,notlu:$('filterNote').checked,
    gorev:$('filterTask').checked,arsiv:$('filterArchive').checked,adli:$('filterNamed').checked,
    buyuk_kucuk:$('filterCase').checked,tam_kelime:$('filterWord').checked,
    baslangic:$('filterFrom').value,bitis:$('filterTo').value};
}
async function searchNow(redraw=true){
  if(state.layout==='time'){
    state.searchIds=null;
    if(redraw)render();
    return;
  }
  const payload=searchPayload();
  state.searchIds=(state.query || Object.entries(payload).some(([k,v])=>!['islem','sorgu','klasor'].includes(k)&&!!v))?
    new Set((await ask(payload)).kimlikler):null;
  if(redraw)render();
}

async function doc(group) {
  return loadDocument(group);
}

async function change(group, fields = {}, tabs = undefined, allowedRemoval = 0) {
  const current = await doc(group);
  const payload = {islem:'degistir',id:group.id,beklenen_revizyon:current.alanlar.revizyon,beklenen_ozet:current.ozet,alanlar:fields};
  if (tabs !== undefined) payload.sekmeler = tabs;
  if(allowedRemoval)payload.izinli_azalma=allowedRemoval;
  await ask(payload);
  await refresh();
}

async function createTab(tab, mode, windowId, options={}) {
  return createLibraryTab(chrome,tab,mode,windowId,options,state.settings,navigator.clipboard);
}

function confirmBulkOpen(count, defaults){
  return new Promise(resolve=>{
    const dialog=$('openDialog');
    $('openCount').textContent=`${count} sekme açılacak.`;
    $('openTarget').value=defaults.target;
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
    dialog.showModal();
  });
}

async function open(group, selected, event = {}) {
  const current = await doc(group);
  const mode = openMode(event, current.alanlar.kilit);
  const tabs = selected ? current.sekmeler.filter(t => t.id === selected.id || (!t.id && t.raw === selected.raw)) : current.sekmeler;
  // Boş grup "açılınca" çöpe gidiyordu; açılacak sekme yoksa hiçbir şey yapma.
  requireOpenTabs(tabs,!!selected);
  const plan=openingPlan(tabs.length,!!selected,state.settings);
  let options=plan;
  if(plan.confirm){
    options=await confirmBulkOpen(tabs.length,options);
    if(!options)return;
  }
  let windowId;
  const target = mode.newWindow?'new':options.target;
  if (mode.newWindow || target === 'new' || target === 'incognito') {
    const win = await chrome.windows.create({url:'about:blank', incognito: target === 'incognito'});
    windowId = win.id;
  }
  const created = [];
  let count=0;
  const opened = await restoreTabs(tabs, async tab => {
    if(count && count%options.batch===0 && options.delay)await new Promise(resolve=>setTimeout(resolve,options.delay));
    const result = await createTab(tab, mode, windowId,{...options,target,single:!!selected});
    created.push({tab, result});
    count++;
    return result;
  }, async()=>{}, {...mode, keep:true}, current.alanlar.kilit);
  if (target === 'group' || target === 'collapsed') {
    await restoreGroups(created,chrome,group.ad,target==='collapsed',group.renk||'grey');
  }
  const time = new Date().toISOString();
  const fields = {geri_acma_gecmisi:[...(current.alanlar.geri_acma_gecmisi || []),
    {tarih:time, sekme_sayisi:opened.length, tut:mode.keep || current.alanlar.kilit || mode.archive}]};
  if (mode.archive) fields.arsiv=true;
  const keep = mode.keep || current.alanlar.kilit || mode.archive;
  const updated = current.sekmeler.map(tab => opened.includes(tab) ?
    {...tab, son_acilis:time, acilma_sayisi:Number(tab.acilma_sayisi || 0)+1} : tab);
  const remaining = keep ? updated : updated.filter((tab,index) => !opened.includes(current.sekmeler[index]));
  const changed = await ask({islem:'degistir',id:group.id,beklenen_revizyon:current.alanlar.revizyon,
    beklenen_ozet:current.ozet,alanlar:fields,sekmeler:remaining.length ? remaining : updated,
    izinli_azalma:Math.max(0,current.sekmeler.length-remaining.length)});
  if (!remaining.length) await ask({islem:'cope_tasi',id:group.id,beklenen_ozet:changed.ozet});
  await refresh();
  return opened;
}

async function snooze(group, tab=null){
  const answer=await editFields('Ertele',[
    {label:'Zaman',value:'yarın 09:00',options:[['1 saat','1 saat'],
      ['yarın 09:00','Yarın 09:00'],['pazartesi 09:00','Pazartesi 09:00'],
      ['özel','Özel ISO tarih']]},
    {label:'Özel tarih (gerekiyorsa)',value:''}]);
  if(!answer)return;
  const choice=answer[0]==='özel'?answer[1]:answer[0];
  const when=reminderTime(choice);
  if(when<=Date.now())throw Error('Gelecek bir tarih seçin.');
  const d=await doc(group);
  const iso=new Date(when).toISOString();
  if(tab)await change(group,{},d.sekmeler.map(t=>t.id===tab.id?{...t,erteleme:iso}:t));
  else await change(group,{erteleme:iso});
  const result=await chrome.runtime.sendMessage({type:'schedule-reminder',groupId:group.id,tabId:tab?.id,when});
  if(!result?.ok)throw Error(result?.error||'Erteleme kurulamadı');
}
async function toggleLive(group){
  let windowId=null;
  if(group.canli_pencere==null){
    const windows=await chrome.windows.getAll({populate:true});
    const answer=await editFields('Canlı pencere',[{label:'Pencere',
      value:String(windows[0]?.id||''),options:windows.map(w=>[
        String(w.id),`${w.id}: ${(w.tabs||[]).length} sekme`])}]);
    if(!answer)return;
    windowId=Number(answer[0]);
    if(!windows.some(w=>w.id===windowId))throw Error('Pencere bulunamadı');
  }
  const result=await chrome.runtime.sendMessage({type:'bind-live',groupId:group.id,windowId});
  if(!result?.ok)throw Error(result?.error||'Canlı bağlantı kurulamadı');
  await refresh();
}

const escapeHtml = value => String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function groupHtml(group,d){
  const links=d.sekmeler.map(t=>{
    const title=escapeHtml(t.baslik||t.adres);
    const label=/^(https?:|file:)/i.test(t.adres) ?
      `<a href="${escapeHtml(t.adres)}">${title}</a>` : title;
    return `<li>${label}</li>`;
  }).join('');
  return `<section><h2>${escapeHtml(group.ad)}</h2><ul>${links}</ul></section>`;
}
function standaloneHtml(body){
  return `<!doctype html><html lang="tr"><meta charset="utf-8">`+
    `<title>Raf paylaşımı</title><style>body{font:16px system-ui;`+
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
  const answer=await editFields('Bağlantıları kopyala',[{label:'Biçim',
    value:'markdown',options:[['markdown','Markdown'],['liste','Düz liste'],['zengin','Zengin metin']]}]);
  if(!answer)return;
  const format=answer[0];
  const markdown=`# ${group.ad}\n\n${d.sekmeler.map(t=>`- [${t.baslik||t.adres}](<${t.adres}>)`).join('\n')}`;
  const plain=d.sekmeler.map(t=>`${t.adres} | ${t.baslik||t.adres}`).join('\n');
  if(format==='markdown')await navigator.clipboard.writeText(markdown);
  else if(format==='liste')await navigator.clipboard.writeText(plain);
  else if(format==='zengin')await navigator.clipboard.write([new ClipboardItem({
    'text/html':new Blob([groupHtml(group,d)],{type:'text/html'}),
    'text/plain':new Blob([plain],{type:'text/plain'})})]);
  else throw Error('Biçim tanınmadı');
}

function renderFolders() {
  const box = $('folders'); box.replaceChildren();
  box.append(button('＋ Klasör',async()=>{
    const result=await editFields('Yeni klasör',[{label:'Klasör adı',value:''}]);
    const name=result?.[0];if(!name?.trim())return;
    const parent=state.view.startsWith('folder:') ? state.view.slice(7) : null;
    await ask({islem:'klasor_olustur',ad:name.trim(),ust:state.folders.some(f=>f.id===parent)?parent:null,
      sira:state.folders.length}); await refresh();
  }));
  const children = new Map();
  for(const f of state.folders){const parent=f.ust||'';if(!children.has(parent))children.set(parent,[]);children.get(parent).push(f);}
  const seen=new Set();
  const draw=(parent,depth)=>{
    for(const f of (children.get(parent)||[]).sort((a,b)=>Number(b.sabit)-Number(a.sabit)||a.sira-b.sira||a.ad.localeCompare(b.ad,'tr'))){
      if(seen.has(f.id))continue; seen.add(f.id);
      const row=text('div','', 'folderrow'); row.style.paddingInlineStart=`${depth*12}px`;
      const folderButton=button('📁 '+f.ad,()=>{state.view='folder:'+f.id;render();});
      folderButton.title=f.ad;row.append(folderButton);
      row.append(button('⋯',async()=>{
        const result=await editFields('Klasör işlemi',[{label:'İşlem',value:'ad',options:[['ad','Ad'],['sıra','Sıra'],['sabitle','Sabitle'],['sil','Sil']]}]);
        const action=result?.[0];if(!action)return;
        if(action==='sil'){
          if(confirm(`${f.ad} klasörü silinsin mi?`))await ask({islem:'klasor_sil',id:f.id});
        }else if(action==='sabitle')await ask({islem:'klasor_degistir',id:f.id,sabit:!f.sabit});
        else if(action==='sıra'){
          const result=await editFields('Klasör sırası',[{label:'Sıra',value:String(f.sira),type:'number'}]);
          const order=result?.[0];if(order===undefined)return;
          await ask({islem:'klasor_degistir',id:f.id,sira:Number(order)});
        }else if(action==='ad'){
          const result=await editFields('Klasör adı',[{label:'Ad',value:f.ad}]);
          const name=result?.[0];if(name===undefined)return;
          await ask({islem:'klasor_degistir',id:f.id,ad:name.trim()||f.ad});
        }else throw Error('İşlem tanınmadı');
        await refresh();
      }));
      box.append(row);draw(f.id,depth+1);
    }
  };
  draw('',0);
  const legacy=[...new Set(state.groups.map(g=>g.klasor).filter(v=>v&&!state.folders.some(f=>f.id===v)))].sort();
  for(const folder of legacy) box.append(button('📁 '+folder,()=>{state.view='folder:'+folder;render();}));
}

function visible(group, skipSearch = false) {
  if(!hasTabs(group))return false;
  if(!matchesColorAndTag(group,state.colorFilter,state.tagFilter))return false;
  if(state.view==='cleanup'&&group.ozel!=='ayiklama')return false;
  if(state.view==='ai_locked'&&!group.ai_kilit)return false;
  if(state.view==='topics'&&!group.konu)return false;
  if (state.view === 'quick' && !group.hizli_liste) return false;
  if (state.view === 'star' && !group.yildiz) return false;
  if (state.view === 'tasks' && !group.gorev) return false;
  if (state.view === 'archive' && !group.arsiv) return false;
  if (state.view.startsWith('folder:') && group.klasor !== state.view.slice(7)) {
    let parent=group.klasor, matched=false;
    while(parent && state.folders.some(f=>f.id===parent)){
      const folder=state.folders.find(f=>f.id===parent);
      if(folder.ust===state.view.slice(7)){matched=true;break;}
      parent=folder.ust;
    }
    if(!matched)return false;
  }
  if (state.view === 'all' && group.arsiv && !$('filterArchive').checked) return false;
  const q=state.query.toLocaleLowerCase('tr');
  if(skipSearch)return true;
  return state.searchIds ? state.searchIds.has(group.id) : (!q || [group.ad,group.not,group.klasor].some(v => String(v||'').toLocaleLowerCase('tr').includes(q)));
}

function render(incremental = false, changed = new Set()) {
  document.body.classList.toggle('compact',!!uiPrefs.compact);
  for(const view of ['quick','tasks']){
    const item=document.querySelector(`aside [data-view="${view}"]`);
    if(item)item.hidden=!state.settings.eski_isaretleri_goster;
  }
  $('filterTask').closest('label').hidden=!state.settings.eski_isaretleri_goster;
  if(!state.settings.eski_isaretleri_goster)$('filterTask').checked=false;
  $('sort').hidden=state.layout==='time';$('timeSort').hidden=state.layout!=='time';
  if($('siteBadge')){$('siteBadge').hidden=!state.siteFilter;
    $('siteBadge').textContent=state.siteFilter?`site:${state.siteFilter} ✕`:'';}
  if($('siteScope')){$('siteScope').hidden=!state.siteFilter;
    $('siteScope').textContent=state.siteSubdomains?'Alt alanlar dahil':'Yalnız tam alan adı';}
  if(state.layout==='time')incremental=false;
  const displayKey=JSON.stringify([state.layout,state.view,state.query,state.colorFilter,state.tagFilter,
    state.searchIds&&[...state.searchIds].sort(),$('sort').value]);
  if(state.displayKey!==displayKey){state.displayKey=displayKey;visibleLimit=30;incremental=false;}
  if(['timeline','trash','stats','backups','journals','suggestions','topics','cleanup','empty'].includes(state.view))incremental=false;
  if (!incremental) renderFolders();
  const tagBox=$('tagFilters');
  if(tagBox){
    tagBox.replaceChildren();
    const counts=new Map();
    for(const group of state.groups.filter(hasTabs))for(const label of group.etiketler||[])
      counts.set(label,(counts.get(label)||0)+1);
    for(const [label,count] of [...counts].sort((a,b)=>a[0].localeCompare(b[0],'tr'))){
      const item=button(`${label} ${count}`,()=>{
        state.tagFilter=state.tagFilter===label?null:label;render();
      });item.classList.toggle('active',state.tagFilter===label);tagBox.append(item);
    }
  }
  const root = $('groups');
  if (!incremental){pageObserver?.disconnect();root.replaceChildren();}
  if (state.view === 'timeline') {renderTimeline(root).catch(report);return;}
  if (state.view === 'trash') {renderTrash(root).catch(report);return;}
  if (state.view === 'empty') {renderEmpty(root);return;}
  if (state.view === 'stats') {renderStats(root).catch(report);return;}
  if (state.view === 'backups') {renderBackups(root).catch(report);return;}
  if (state.view === 'journals') {renderJournals(root).catch(report);return;}
  if (state.view === 'suggestions') {renderSuggestions(root).catch(report);return;}
  if(state.layout==='time'){
    renderTime(root).catch(report);
    return;
  }
  let list=state.groups.filter(visible);
  const sort=$('sort').value;
  list=sortGroups(list,sort);
  if(state.view==='topics')list.sort((a,b)=>String(a.konu).localeCompare(String(b.konu),'tr')||
    Number(a.bolum?.sira||0)-Number(b.bolum?.sira||0));
  if(state.view==='cleanup')list.sort((a,b)=>a.ad.localeCompare(b.ad,'tr'));
  $('count').textContent = state.view === 'all' ? '' : `${list.length} grup`;
  updateSelectionBar();
  reconcileGroupCards(root,list.slice(0,visibleLimit),changed,group => {
    const card=text('article','', 'group');
    card.dataset.groupId=group.id;
    if(group.renk)card.style.borderLeft=`5px solid var(--color-${group.renk})`;
    const selector=text('input'); selector.type='checkbox';selector.checked=state.selected.has(group.id);
    selector.setAttribute('aria-label',`${group.ad} seç`);
    selector.addEventListener('change',()=>{if(selector.checked)state.selected.add(group.id);else state.selected.delete(group.id);updateSelectionBar();});
    card.append(selector);
    card.addEventListener('dragover',e=>e.preventDefault());
    card.addEventListener('drop',async e=>{
      e.preventDefault();
      try {
        const moved=JSON.parse(e.dataTransfer.getData('application/x-raf-tab'));
        if(!moved || moved.group===group.id)return;
        const source=state.groups.find(g=>g.id===moved.group);
        if(!source || source.kilit)throw Error('Kilitli gruptan sekme taşınamaz.');
        const from=await doc(source),to=await doc(group);
        const tab=from.sekmeler.find(t=>t.id===moved.tab);
        if(!tab)throw Error('Sekme bulunamadı.');
        await change(group,{},[...to.sekmeler,tab]);
        if(!e.ctrlKey) {
          const current=await doc(source);
          await change(source,{},current.sekmeler.filter(t=>t.id!==moved.tab),1);
        }
      } catch(err){report(err);}
    });
    const head=text('div','', 'grouphead');
    const titleBox=text('div','', 'titlebox');
    const title=text('h2',group.ad+(group.bolum?` · ${group.bolum.sira}/${group.bolum.toplam}`:'')+` · ${group.sekme_sayisi} sekme`);
    title.title=group.ad+' · Sekmeleri göstermek/gizlemek için tıklayın. Açmak için "Tümünü aç".';
    title.tabIndex=0;
    title.classList.add('toggle-title');
    // Başlığa tıklamak artık sekmeleri açıp silmiyor; yalnız listeyi katlıyor.
    title.addEventListener('click',()=>{
      toggleGroupList(group.id,ul,title,collapsedGroups,expandedGroups,uiPrefs.compact);
    });
    const flags=[group.kilit?'🔒 Kilitli':'',state.settings.eski_isaretleri_goster&&group.gorev?'☑ '+group.gorev:'',state.settings.eski_isaretleri_goster&&group.hizli_liste?'⚡ Hızlı':'',group.arsiv?'Arşiv':''].filter(Boolean);
    const summary=text('div',[`${group.sekme_sayisi} sekme`,folderName(group.klasor),...flags].join(' · '),'meta');
    const titleLine=text('div','', 'titleline');
    if(group.renk)titleLine.append(colorDot(group.renk,state.settings.renk_anlamlari?.[group.renk]));
    titleLine.append(title);
    if(group.onem)titleLine.append(button('▮'.repeat(group.onem),()=>editImportance(group)));
    if(group.ad_kaynak==='ai'||group.ai){
      const badge=text('span','AI','ai-badge');
      badge.title=[group.ai?.model,group.ai?.zaman,group.ai?.guven,group.ai?.gerekce].filter(Boolean).join(' · ');
      titleLine.append(badge);
    }
    if(group.ai_notu){const note=text('span','✎','ai-badge');note.title=group.ai_notu;titleLine.append(note);}
    titleBox.append(titleLine,summary);
    if(group.aciklama)titleBox.append(text('p',group.aciklama,'group-summary'));
    const badges=text('div','', 'tag-list');
    for(const label of group.etiketler||[])badges.append(button(label,()=>{
      state.tagFilter=label;render();
    }));
    titleBox.append(badges);
    const side=text('div','', 'groupside');
    side.append(dateLabel(group.olusturma));
    const actions=text('div','', 'actions');
    actions.append(
      button('↗ Tümünü aç',e=>open(group,null,e)),
      iconButton(group.yildiz?'★':'☆',group.yildiz?'Yıldızı kaldır':'Yıldızla',()=>change(group,{yildiz:!group.yildiz}),group.yildiz),
      iconButton(group.kilit?'🔒':'🔓',group.kilit?'Kilidi aç':'Kilitle',()=>change(group,{kilit:!group.kilit}),group.kilit),
      iconButton('AI🔒','AI bu gruba dokunamaz',()=>change(group,{ai_kilit:!group.ai_kilit}),group.ai_kilit),
      iconButton('🗑','Çöpe taşı',async()=>{if(confirm('Grup çöpe taşınsın mı?')){await ask({islem:'cope_tasi',id:group.id,beklenen_ozet:group.ozet});await refresh();}}),
      menuButton([
        ['Yeni pencerede aç',()=>open(group,null,{shiftKey:true})],
        ['Yeniden adlandır',async()=>{const result=await editFields('Grup adı',[{label:'Ad',value:group.ad}]);
          if(result?.[0]?.trim())return change(group,{ad:result[0].trim()});}],
        ['Not ekle / düzenle',async()=>{const d=await doc(group);
          const result=await editFields('Grup notu',[{label:'Not',value:d.alanlar.not||'',multiline:true}]);
          if(result)return change(group,{not:result[0]});}],
        ['Renk…',()=>editColor([group])],
        ['Önem…',()=>editImportance(group)],
        ['Etiketler…',()=>editTags([group])],
        ['Ayrıntılar…',async()=>{
          const answer=await editFields('Grup ayrıntıları',[
            {label:'Özet',value:group.aciklama||''},
            {label:'Durum',value:group.durum||'',options:[['','Yok'],['okunacak','Okunacak'],
              ['devam','Devam'],['bitti','Bitti']]},
            {label:'Son tarih',value:group.son_tarih||'',type:'date'}]);
          if(answer)await change(group,{ozet:answer[0],durum:answer[1]||null,
            son_tarih:answer[2]||null});
        }],
        ['AI’ya not…',async()=>{
          const answer=await editFields('AI’ya not',[{label:'AI için talimat',value:group.ai_notu||'',multiline:true}]);
          if(answer)await change(group,{ai_notu:answer[0]});
        }],
        ['Konu ve bölüm…',async()=>{
          const answer=await editFields('Konu ve bölüm',[
            {label:'Konu',value:group.konu||''},{label:'Bölüm sırası',value:group.bolum?.sira||'',type:'number'},
            {label:'Bölüm toplamı',value:group.bolum?.toplam||'',type:'number'}]);
          if(answer)await change(group,{konu:answer[0]||null,
            bolum:answer[1]&&answer[2]?{sira:Number(answer[1]),toplam:Number(answer[2])}:null});
        }],
        ['Böl…',()=>splitGroup(group)],
        ['Klasöre taşı',async()=>{const result=await editFields('Klasöre taşı',[{label:'Klasör',
          value:group.klasor||'',options:[['','Kök'],...state.folders.map(f=>[f.id,f.ad])]}]);
          if(result)return change(group,{klasor:result[0]||null});}],
        ...(state.settings.eski_isaretleri_goster?[[group.hizli_liste?'Hızlı listeden çıkar':'Hızlı listeye ekle',()=>change(group,{hizli_liste:!group.hizli_liste})],
        [group.gorev==='bekliyor'?'Görevi bitti yap':
          group.gorev==='bitti'?'Görevi kaldır':'Görev yap',
          ()=>change(group,{gorev:group.gorev==='bekliyor'?'bitti':
            group.gorev==='bitti'?null:'bekliyor'})]]:[]),
        [group.arsiv?'Arşivden çıkar':'Arşivle',()=>change(group,{arsiv:!group.arsiv})],
        ['Ertele…',()=>snooze(group)],
        [group.canli_pencere==null?'Pencereye canlı bağla':'Canlı bağlantıyı kes',()=>toggleLive(group)],
        ['Bağlantıları kopyala',()=>copyGroup(group)],
        ['HTML olarak indir',async()=>download('raf-'+group.id+'.html',standaloneHtml(groupHtml(group,await doc(group))),'text/html')],
      ]));
    if(group.ozel==='ayiklama')actions.append(button('Tümünü çöpe taşı',async()=>{
      if(confirm(`${group.sekme_sayisi} sekme çöpe taşınsın mı?`)){
        await ask({islem:'cope_tasi',id:group.id,beklenen_ozet:group.ozet,toplu:true});
        await refresh();
      }
    }));
    side.append(actions);
    head.append(titleBox,side); card.append(head);
    const ul=text('ul','', 'tabs'); ul.hidden=collapsedGroups.has(group.id) || (uiPrefs.compact&&!expandedGroups.has(group.id));
    title.dataset.collapsed=ul.hidden?'1':''; card.append(ul);
    doc(group).then(d=>{
      if(/^Pencere\s+\d/.test(group.ad)){
        const names=[...new Set(d.sekmeler.map(tab=>{
          try{const site=new URL(tab.adres).hostname.replace(/^www\./,'').split('.')[0];
            return site.charAt(0).toLocaleUpperCase('tr')+site.slice(1);}catch{return '';}
        }).filter(Boolean))].slice(0,3);
        if(names.length){title.textContent=`${names.join(', ')} · ${group.sekme_sayisi} sekme`;title.classList.add('unnamed');
          title.title=`Adsız grup: ${group.ad}`;}
      }
      const shown=group.ozel==='ayiklama' ? [...d.sekmeler].sort((a,b)=>
        String(a.ayiklama_nedeni).localeCompare(String(b.ayiklama_nedeni))) : d.sekmeler;
      const newest=d.sekmeler.filter(tab=>Number.isInteger(tab.kaynak_sira)&&
        String(tab.kaynak_sira_kaynak||'').startsWith('onetab'))
        .reduce((best,tab)=>!best||tab.kaynak_sira<best.kaynak_sira?tab:best,null);
      if(newest)titleLine.append(text('span',`en yeni: OneTab #${newest.kaynak_sira}`,'source-order'));
      let lastReason='';
      const displayed=expandedGroups.has(group.id)?shown:shown.slice(0,50);
      for(const [tabIndex,tab] of displayed.entries()){
        if(group.ozel==='ayiklama'&&tab.ayiklama_nedeni!==lastReason){
          lastReason=tab.ayiklama_nedeni;
          ul.append(text('li',lastReason||'Diğer','reason-heading'));
        }
        const li=text('li'); const a=text('a',tab.baslik||tab.adres);
        li.dataset.tabId=tab.id||'';
        li.draggable=true;
        li.addEventListener('dragstart',e=>e.dataTransfer.setData('application/x-raf-tab',JSON.stringify({group:group.id,tab:tab.id})));
        li.addEventListener('dragover',e=>e.preventDefault());
        li.addEventListener('drop',async e=>{
          e.preventDefault();e.stopPropagation();
          const moved=JSON.parse(e.dataTransfer.getData('application/x-raf-tab')||'null');
          if(moved?.group!==group.id || moved.tab===tab.id)return;
          const latest=await doc(group);
          const from=latest.sekmeler.findIndex(t=>t.id===moved.tab);
          const to=latest.sekmeler.findIndex(t=>t.id===tab.id);
          if(from<0||to<0)return;
          const reordered=[...latest.sekmeler];
          const [picked]=reordered.splice(from,1);reordered.splice(to,0,picked);
          await change(group,{},reordered);
        });
        a.href=tab.adres; a.title=`${tab.baslik||tab.adres}\n${tab.adres}\nSon açılış: ${tab.son_acilis?fullDate(tab.son_acilis):'yok'} · ${tab.acilma_sayisi||0} açılış`;
        a.addEventListener('click',e=>{e.preventDefault();open(group,tab,e).catch(report);});
        a.addEventListener('auxclick',e=>{if(e.button===1){e.preventDefault();open(group,tab,e).catch(report);}});
        const icon=document.createElement('img');
        icon.className='favicon'; icon.alt=''; icon.loading='lazy';
        icon.src=faviconUrl(tab.adres);
        const number=text('span',String(tabIndex+1),'tabnumber');
        const info=text('div','', 'tabinfo');
        info.append(a);
        const sub=text('div','', 'tabsub');
        if(addressLabel(tab.adres))sub.append(text('span',addressLabel(tab.adres),'address'));
        if(state.settings.sekme_tarih_goster!==false){
          if(tab.eklendi)sub.append(dateLabel(tab.eklendi,'tabdate'));
          else sub.append(text('span',`tarih yok${tab.ice_aktarma?' (içe aktarıldı '+fullDate(tab.ice_aktarma)+')':''}`,'tabdate'));
        }
        if(tab.not)sub.append(text('span','📝 '+tab.not,'tabnote'));
        if(tab.renk)sub.append(colorDot(tab.renk,state.settings.renk_anlamlari?.[tab.renk]));
        for(const label of tab.etiketler||[])sub.append(button(label,()=>{
          state.tagFilter=label;render();
        }));
        if(tab.ayiklama_nedeni)sub.append(text('span',tab.ayiklama_nedeni,'meta'));
        info.append(sub);
        const tools=text('div','', 'tabtools');
        tools.append(
          iconButton('⚙','Sekme alanları',async()=>{
            const answer=await editFields('Sekme alanları',[
              {label:'Etiketler (virgülle)',value:tagText(tab.etiketler),
                suggestions:[...new Set(state.groups.flatMap(g=>g.etiketler||[]))]},
              {label:'Renk',value:tab.renk||'',options:colorOptions},
              {label:'Önem',value:String(tab.onem||''),options:[['','Yok'],
                ...[1,2,3,4,5].map(n=>[String(n),String(n)])]},
              {label:'Tür',value:tab.tur||'',options:[['','Yok'],
                ...['video','makale','dokuman','arac','alisveris','sosyal','diger']
                  .map(value=>[value,value])]},
              {label:'Süre (dakika)',value:tab.sure||'',type:'number'},
              {label:'Durum',value:tab.durum||'',options:[['','Yok'],
                ['okunacak','Okunacak'],['devam','Devam'],['bitti','Bitti']]},
              {label:'AI notu',value:tab.ai_not||''}]);
            if(!answer)return;
            const latest=await doc(group);
            const changed=latest.sekmeler.map(item=>item.id===tab.id?{...item,
              etiketler:parseTags(answer[0]),renk:answer[1]||null,
              onem:answer[2]?Number(answer[2]):null,tur:answer[3]||null,
              sure:answer[4]?Number(answer[4]):null,durum:answer[5]||null,
              ai_not:answer[6]}:item);
            await change(group,{},changed);
          }),
          iconButton('✎','Başlığı / adresi düzenle',async()=>{
            const latest=await doc(group);
            const result=await editFields('Sekmeyi düzenle',[{label:'Başlık',value:tab.baslik},
              {label:'Adres',value:tab.adres}]);if(!result)return;
            const tabs=latest.sekmeler.map(t=>t.id===tab.id?{...t,baslik:result[0],adres:result[1]}:t);
            await change(group,{},tabs);
          }),
          iconButton('📝','Not',async()=>{
            const result=await editFields('Sekme notu',[{label:'Not',value:tab.not||'',multiline:true}]);if(!result)return;
            const latest=await doc(group);
            await change(group,{},latest.sekmeler.map(t=>t.id===tab.id?{...t,not:result[0]}:t));
          }),
          iconButton('⏰','Ertele',()=>snooze(group,tab)),
          iconButton(group.ozel==='ayiklama'?'Çöpe':'✕',
            group.ozel==='ayiklama'?'Çöpe taşı':'Listeden sil',async()=>{
            if(group.kilit)throw Error('Kilitli gruptan sekme silinemez.');
            const latest=await doc(group);
            if(latest.sekmeler.length===1)await ask({islem:'cope_tasi',id:group.id,beklenen_ozet:latest.ozet}).then(refresh);
            else await change(group,{},latest.sekmeler.filter(t=>t.id!==tab.id),1);
          }));
        li.append(number,icon,info,tools);
        if(group.ozel==='ayiklama'){
          tools.append(button('Tut',async()=>{
            await ask({islem:'ayiklama_tut',grup:group.id,sekme:tab.id});await refresh();
          }));
        }
        ul.append(li);
      }
      if(shown.length>50 && !expandedGroups.has(group.id)){
        const more=button(`+${shown.length-50} sekme daha göster`,()=>{
          expandedGroups.add(group.id);
          render(true,new Set([group.id]));
        });
        ul.append(more);
      }
      if(state.pendingFocus?.id===group.id){
        const target=card.querySelectorAll('button,input,a,h2[tabindex]')[state.pendingFocus.index];
        target?.focus({preventScroll:true});state.pendingFocus=null;
      }
    }).catch(report);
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
      if(group.konu!==previous){
        previous=group.konu;
        const card=root.querySelector(`[data-group-id="${group.id}"]`);
        root.insertBefore(text('h3',group.konu,'topic-heading'),card);
      }
    }
  }
}

let timeGeneration=0;
function timeFilters(){
  const groups=state.groups.filter(group=>visible(group,true)).filter(group=>
    (!$('filterStar').checked||group.yildiz)&&(!$('filterTask').checked||group.gorev)&&
    (!$('filterArchive').checked||group.arsiv)&&
    (!$('filterNamed').checked||!/^Pencere |^Sekmeler /.test(group.ad||''))&&
    (!$('filterFrom').value||(group.olusturma||'').slice(0,10)>=$('filterFrom').value)&&
    (!$('filterTo').value||(group.olusturma||'').slice(0,10)<=$('filterTo').value));
  return {gruplar:groups.map(group=>group.id),sorgu:state.query,
    site:state.siteFilter,alt_alanlar:state.siteSubdomains,
    notlu:$('filterNote').checked,buyuk_kucuk:$('filterCase').checked,
    tam_kelime:$('filterWord').checked};
}
function timeSection(row){
  if(!row.eklendi){
    const source=String(row.kaynak_sira_kaynak||'').startsWith('onetab')?'OneTab içe aktarma':'İçe aktarma';
    return row.ice_aktarma?`${source} · ${fullDate(row.ice_aktarma).slice(0,10)}`:'Tarih yok';
  }
  const d=new Date(row.eklendi),today=new Date();
  const weekStart=new Date(today);weekStart.setHours(0,0,0,0);
  weekStart.setDate(weekStart.getDate()-(weekStart.getDay()+6)%7);
  if(d>=weekStart&&d<=today)return 'Bu hafta';
  const month=new Intl.DateTimeFormat('tr',{month:'long',year:'numeric'}).format(d);
  return month.charAt(0).toLocaleUpperCase('tr')+month.slice(1);
}
function timeRow(row){
  const group=state.groups.find(item=>item.id===row.grup);
  if(!group)return text('div','');
  const li=text('article','', 'time-row');li.dataset.tabId=row.id||'';
  const icon=document.createElement('img');icon.className='favicon';icon.alt='';
  icon.loading='lazy';icon.src=faviconUrl(row.adres);
  const info=text('div','', 'time-info');
  const link=text('a',row.baslik||row.adres);link.href=row.adres;
  link.title=`${row.baslik||row.adres}\n${row.adres}`;
  link.addEventListener('click',e=>{e.preventDefault();open(group,row,e).catch(report);});
  link.addEventListener('auxclick',e=>{if(e.button===1){e.preventDefault();open(group,row,e).catch(report);}});
  const sub=text('div','', 'tabsub');sub.append(text('span',row.adres,'address'));
  if(row.eklendi)sub.append(text('span',fullDate(row.eklendi),'tabdate'));
  else sub.append(text('span',`tarih yok${row.ice_aktarma?' · içe aktarma '+fullDate(row.ice_aktarma).slice(0,10):''}`+
    `${Number.isInteger(row.kaynak_sira)?' · '+
      (String(row.kaynak_sira_kaynak||'').startsWith('onetab')?'OneTab sırası ':'Kaynak sırası ')+
      row.kaynak_sira:''}`,'tabdate'));
  const badge=button(group.ad,()=>{
    state.layout='folder';uiPrefs.layout='folder';$('layout').value='folder';savePrefs();
    $('sort').hidden=false;$('timeSort').hidden=true;
    state.query='';$('search').value='';state.searchIds=null;
    state.colorFilter=null;state.tagFilter=null;
    state.view=group.klasor?'folder:'+group.klasor:'all';
    render();
    const index=sortGroups(state.groups.filter(visible),$('sort').value).findIndex(item=>item.id===group.id);
    if(index>=visibleLimit){visibleLimit=index+30;render(true);}
    requestAnimationFrame(()=>document.querySelector(`[data-group-id="${group.id}"]`)?.scrollIntoView());
  });badge.className='group-badge';
  if(group.renk)badge.prepend(colorDot(group.renk));
  sub.append(badge,text('span',folderName(group.klasor),'folder-muted'));
  info.append(link,sub);
  const actions=text('div','', 'tabtools');
  actions.append(
    iconButton('✎','Başlığı / adresi düzenle',async()=>{
      const current=await doc(group);
      const answer=await editFields('Sekmeyi düzenle',[
        {label:'Başlık',value:row.baslik},{label:'Adres',value:row.adres}]);
      if(answer)await change(group,{},current.sekmeler.map(tab=>tab.id===row.id?
        {...tab,baslik:answer[0],adres:answer[1]}:tab));
    }),
    iconButton('📝','Not',async()=>{
      const answer=await editFields('Sekme notu',[{label:'Not',value:row.not||'',multiline:true}]);
      if(!answer)return;
      const current=await doc(group);
      await change(group,{},current.sekmeler.map(tab=>tab.id===row.id?{...tab,not:answer[0]}:tab));
    }),
    iconButton('⏰','Ertele',()=>snooze(group,row)),
    iconButton('✕','Listeden sil',async()=>{
      if(group.kilit)throw Error('Kilitli gruptan sekme silinemez.');
      const current=await doc(group);
      if(current.sekmeler.length===1)await ask({islem:'cope_tasi',id:group.id,
        beklenen_ozet:current.ozet}).then(refresh);
      else await change(group,{},current.sekmeler.filter(tab=>tab.id!==row.id),1);
    }));
  li.append(icon,info,actions);return li;
}
async function renderTime(root){
  const generation=++timeGeneration;
  const filters=timeFilters();
  let page=0,lastSection='';
  const load=async()=>{
    const data=await ask({islem:'zaman_listesi',sirala:$('timeSort').value,
      suzgec:filters,sayfa:page});
    if(generation!==timeGeneration||state.layout!=='time')return;
    $('count').textContent=`${data.toplam} sekme`;
    for(const row of data.satirlar){
      const section=timeSection(row);
      if(section!==lastSection){root.append(text('h3',section,'time-heading'));lastSection=section;}
      root.append(timeRow(row));
    }
    pageObserver?.disconnect();
    if(data.sonraki_sayfa!=null){
      page=data.sonraki_sayfa;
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
  const result=await ask({islem:'anlik_listele'});
  if(state.view!=='timeline')return;
  for(const entry of result.kayitlar){
    const row=text('article','', 'group'); row.append(text('h2',entry.ad));
    row.append(text('p',`${entry.sekme_sayisi} sekme`, 'meta'));
    row.append(button('Gruba dönüştür',async()=>{
      const d=await ask({islem:'anlik_oku',dosya:entry.dosya});
      await ask({islem:'olustur',ad:entry.ad,sekmeler:d.sekmeler});await refresh();
    }));
    row.append(button('Aç',async()=>{
      const d=await ask({islem:'anlik_oku',dosya:entry.dosya});
      if(d.sekmeler.length>Number(state.settings.acma_ust_sinir||100))throw Error('Açma üst sınırı aşıldı.');
      if(d.sekmeler.length>30&&!confirm(`${d.sekmeler.length} sekme açılacak. Devam edilsin mi?`))return;
      for(const tab of d.sekmeler)await createTab(tab,{background:false});
    }));
    root.append(row);
  }
}

async function renderTrash(root) {
  if(state.view!=='trash')return;
  const search=document.createElement('input');search.type='search';search.placeholder='Çöpte başlık veya adres ara…';
  root.append(search);
  const entries=text('div');root.append(entries);
  const empty=button('Çöpü boşalt',async()=>{
    if(confirm('Çöpteki dosyalar kalıcı olarak silinsin mi?')){await ask({islem:'copu_bosalt'});render();}
  });root.append(empty);
  let generation=0;
  const load=async(page=0)=>{const mine=++generation;
    if(page===0)entries.replaceChildren();
    const result=await ask({islem:'copu_listele',sayfa:page,sorgu:search.value.trim()});
    if(state.view!=='trash'||mine!==generation)return;
    const details=await Promise.all(result.gruplar.map(async entry=>({entry,
      doc:await ask({islem:'copu_oku',dosya:entry.dosya})})));
    if(mine!==generation)return;
    for(const {entry,doc} of details){
      const row=text('article','', 'group');
      const heading=button(`▸ ${entry.ad} · ${entry.sekme_sayisi} sekme`,()=>{
        list.hidden=!list.hidden;heading.textContent=`${list.hidden?'▸':'▾'} ${entry.ad} · ${entry.sekme_sayisi} sekme`;});
      row.append(heading,text('p',`${entry.cope_atildi?fullDate(entry.cope_atildi):''} · ${entry.dosya}`,'meta'));
      row.append(button('Geri al',async()=>{await ask({islem:'copu_geri_al',dosya:entry.dosya});await refresh();}));
      const list=text('ul','', 'tabs');list.hidden=true;
      for(const tab of doc.sekmeler){const item=text('li','', 'trash-tab');
        const icon=document.createElement('img');icon.className='favicon';icon.alt='';icon.src=faviconUrl(tab.adres);
        item.append(icon,text('span',`${tab.baslik||tab.adres} · ${tab.adres}`),
          button('Sekmeyi geri al',async()=>{await ask({islem:'copten_sekme_geri_al',
            dosya:entry.dosya,sekme:tab.id});await refresh();}));list.append(item);}
      row.append(list);entries.append(row);
    }
    if(result.sonraki_sayfa!=null)entries.append(button('Daha fazla',event=>{
      event.currentTarget.remove();load(result.sonraki_sayfa).catch(report);}));
  };
  let searchTimer;search.addEventListener('input',()=>{clearTimeout(searchTimer);
    searchTimer=setTimeout(()=>load().catch(report),250);});
  await load();
}
function renderEmpty(root){
  const count=state.groups.filter(g=>!g.sekme_sayisi).length;
  root.append(text('h2',`Boş gruplar (${count})`));
  root.append(button('Hepsini sil',async()=>{
    if(!confirm(`${count} boş grup yedek alındıktan sonra kalıcı olarak silinsin mi?`))return;
    const result=await ask({islem:'bos_gruplari_temizle'});await refresh();
    $('alert').textContent=`${result.silinen} boş grup kalıcı olarak silindi.`;
  }));
}

function updateSelectionBar(){
  $('selectionBar').hidden=state.selected.size===0;
  $('selectedCount').textContent=`${state.selected.size} grup seçili`;
}
function updateViewCounts(trashCount){
  const nonempty=state.groups.filter(hasTabs);
  const counts={all:nonempty.length,quick:nonempty.filter(g=>g.hizli_liste).length,
    star:nonempty.filter(g=>g.yildiz).length,tasks:nonempty.filter(g=>g.gorev).length,
    archive:nonempty.filter(g=>g.arsiv).length,cleanup:nonempty.filter(g=>g.ozel==='ayiklama').length,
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
  if(!rows.length)return text('p','Henüz veri yok.','muted');
  const width=compact?260:680, height=compact?95:205;
  const svg=svgNode('svg',{viewBox:`0 0 ${width} ${height}`,role:'img','aria-label':'Zaman grafiği'});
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
      `${value} ${field==='opened'?'açılma':'sekme'}`;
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
  compact:false,sidebarWidth:290,foldersOpen:true,tagsOpen:false,
  statsSiteLimit:10,statsSiteExpanded:false};
try{chrome.storage.local.get('uiPrefs',({uiPrefs:saved})=>{Object.assign(uiPrefs,saved||{});
  document.documentElement.style.setProperty('--sidebar-width',`${Math.max(240,Math.min(600,Number(uiPrefs.sidebarWidth)||290))}px`);
  $('compactToggle').checked=!!uiPrefs.compact;
  for(const [id,key] of [['folderSection','foldersOpen'],['tagSection','tagsOpen']])$(id).open=!!uiPrefs[key];
  state.layout=uiPrefs.layout==='time'?'time':'folder';$('layout').value=state.layout;
  $('sort').hidden=state.layout==='time';$('timeSort').hidden=state.layout!=='time';
  if(state.groups.length)render();
  state.dashboardFingerprint=null;renderDashboard().catch(report);});}catch{}
function savePrefs(){try{chrome.storage.local.set({uiPrefs});}catch{}}
const rangeLabels=[['7d','7 gün'],['30d','30 gün'],['12m','12 ay'],['all','Tümü']];
function rangePicker(key,onChange,ranges=rangeLabels){
  const select=document.createElement('select');select.className='mini';select.title='Zaman aralığı';
  for(const [value,label] of ranges){
    const option=document.createElement('option');option.value=value;option.textContent=label;select.append(option);
  }
  if(!ranges.some(([value])=>value===uiPrefs[key]))uiPrefs[key]=ranges[1][0];
  select.value=uiPrefs[key];
  select.addEventListener('change',()=>{uiPrefs[key]=select.value;savePrefs();onChange();});
  return select;
}
// Ayarlar panelin üstünde: kaç satır (3/5/10/20) + Daha fazla/Daha az. Liste uzasa da düğme üstte kalır.
function topList(box,titleFor,rows,limitKey,expandKey,searchable=false){
  const head=text('div','', 'panelhead');const title=text('h3','');
  const controls=text('div','', 'panelcontrols');
  const select=document.createElement('select');select.className='mini';select.title='Kaç satır gösterilsin';
  for(const n of [3,5,10,20]){const o=document.createElement('option');o.value=n;o.textContent=n;select.append(o);}
  select.value=String(uiPrefs[limitKey]);
  const more=button('Daha fazla',()=>{uiPrefs[expandKey]=!uiPrefs[expandKey];savePrefs();draw();});
  more.classList.add('mini');
  const list=text('div');
  const draw=()=>{
    const expanded=uiPrefs[expandKey], limit=Number(uiPrefs[limitKey]);
    const shown=expanded?rows.length:Math.min(limit,rows.length);
    title.textContent=titleFor(shown);
    more.hidden=rows.length<=limit;
    more.textContent=expanded?'Daha az':`Daha fazla (${rows.length})`;
    list.replaceChildren();distribution(list,rows,shown,searchable);
  };
  select.addEventListener('change',()=>{uiPrefs[limitKey]=Number(select.value);savePrefs();draw();});
  controls.append(select,more);head.append(title,controls);box.append(head,list);draw();
}
function panel(title){const box=text('article','', 'statpanel');box.append(text('h3',title));return box;}
function distribution(box,rows,limit=10,searchable=false){
  if(!rows.length){box.append(text('p','Henüz veri yok.','muted'));return;}
  const max=rows[0][1]||1;
  for(const [label,value] of rows.slice(0,limit)){
    const row=text('div','', 'statbar');row.title=`${label}: ${value}`;
    row.append(text('span',label));
    const bar=text('span','', 'bar');bar.style.width=`${Math.max(2,Math.round(value/max*55))}%`;
    row.append(bar,text('strong',String(value)));
    if(searchable){row.tabIndex=0;row.addEventListener('click',()=>{
      state.view='all';state.query=label;$('search').value=label;searchNow().catch(report);
    });}
    box.append(row);
  }
}
async function statistics(){return state.statsPromise||ask({islem:'istatistik'});}
async function renderDashboard(){
  const root=$('insights');if(!root)return;
  const data=await statistics();
  const trash={toplam:state.dashboardMeta?.cop_toplam||0};
  const backup={son_yedek:state.dashboardMeta?.son_yedek,sayac:state.dashboardMeta?.sayac||[]};
  updateViewCounts(trash.toplam);
  const fingerprint=JSON.stringify([data,trash.toplam,backup]);
  if(fingerprint===state.dashboardFingerprint)return;
  state.dashboardFingerprint=fingerprint;
  root.replaceChildren();
  const overview=text('article');overview.append(text('h3','Kütüphane özeti'));
  overview.append(text('div',`${data.groups} grup · ${data.tabs} sekme`,'metric'));
  overview.append(text('p',`Bu hafta kaydedilen: ${data.thisWeek}`));
  overview.append(text('p',`Çöpte bekleyen: ${trash.toplam}`));
  overview.append(text('p',`Son yedek: ${backup.son_yedek?fullDate(backup.son_yedek):'yok'}`));
  const cleanup=state.groups.find(g=>g.ozel==='ayiklama');
  overview.append(text('p',`Ayıklamada bekleyen: ${cleanup?.sekme_sayisi||0}`));
  if(cleanup){
    const dates=(await doc(cleanup)).sekmeler.map(t=>t.ayiklama_tarihi).filter(Boolean).sort();
    overview.append(text('p',`En eski bekleyen: ${dates.length?fullDate(dates[0]):'tarih yok'}`));
  }
  overview.append(text('p',`Yaklaşan hatırlatma: ${data.reminders}`));
  for(const item of data.upcoming)overview.append(text('p',`${item.title} · ${fullDate(item.when)}`));
  root.append(overview);
  const sites=text('article');
  topList(sites,n=>`En çok kaydedilen ${n} site`,data.sites,'siteLimit','siteExpanded',true);root.append(sites);
  const recent=text('article');recent.append(text('h3','Son açılanlar'));
  if(!data.recentOpened.length)recent.append(text('p','Henüz veri yok.','muted'));
  for(const tab of data.recentOpened)recent.append(text('p',`${tab.baslik||tab.adres} · ${fullDate(tab.son_acilis)}`));
  root.append(recent);
  const timeline=text('article');const tHead=text('div','', 'panelhead');const tTitle=text('h3','');
  const tPlot=text('div');const cTitle=text('h3','');const cPlot=text('div');
  const dashRanges=rangeLabels.slice(0,3);
  const drawTime=()=>{const label=dashRanges.find(([v])=>v===uiPrefs.dashRange)[1];
    tTitle.textContent=`Kaydedilen · son ${label}`;cTitle.textContent=`Toplam sekme · son ${label}`;
    tPlot.replaceChildren(chart(timeBuckets(data,uiPrefs.dashRange),['saved'],true));
    cPlot.replaceChildren(countChart(backup.sayac,uiPrefs.dashRange));};
  tHead.append(tTitle,rangePicker('dashRange',drawTime,dashRanges));
  timeline.append(tHead,tPlot);root.append(timeline);
  const counts=text('article');counts.append(cTitle,cPlot);root.append(counts);drawTime();
}
function countChart(entries,range='30d'){
  // Günün (ya da 12 ayda ayın) son sayımı.
  const monthly=range==='12m'||range==='all';
  const keyOf=value=>monthly?value.slice(0,7):value.slice(0,10);
  const byKey=new Map(entries.map(item=>[keyOf(item.tarih),item.sekme]));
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
async function renderStats(root){
  const data=await statistics();
  if(state.view!=='stats')return;
  root.append(text('h2','İstatistik'));
  const grid=text('div','', 'statgrid');
  for(const [label,value] of [['Grup',data.groups],['Sekme',data.tabs],['Site',data.siteCount],
    ['Kopya adres',data.duplicateAddresses],['Hiç açılmamış',data.neverOpened],['90 gündür açılmayan',data.stale90]]){
    const box=text('article','', 'statpanel');box.append(text('strong',String(value)),text('span',label));grid.append(box);
  }
  root.append(grid);
  const cleanup=state.groups.find(g=>g.ozel==='ayiklama');
  const pending=cleanup?(await doc(cleanup)).sekmeler:[];
  const oldest=pending.map(tab=>tab.ayiklama_tarihi).filter(Boolean).sort()[0];
  root.append(text('p',`Ayıklamada bekleyen: ${pending.length} · En eski: ${oldest?fullDate(oldest):'yok'}`));
  const layout=text('div','', 'statlayout');root.append(layout);
  const sites=text('article','', 'statpanel');
  topList(sites,n=>`En çok kaydedilen siteler · ilk ${n}`,data.sites,'statsSiteLimit','statsSiteExpanded',false);
  sites.addEventListener('click',event=>{
    const row=event.target.closest('.statbar');if(!row)return;
      state.siteFilter=row.firstChild.textContent;state.siteSubdomains=false;
      state.query='';$('search').value='';state.searchIds=null;
      state.layout='time';$('layout').value='time';uiPrefs.layout='time';savePrefs();
      state.view='all';render();});
  layout.append(sites);
  const opened=panel('En çok açılan siteler');distribution(opened,data.openedSites.filter(([,n])=>n>0),10);layout.append(opened);
  const tabs=panel('En çok açılan sekmeler');
  if(!data.mostOpened.length)tabs.append(text('p','Henüz veri yok.','muted'));
  for(const tab of data.mostOpened)tabs.append(text('p',`${tab.baslik||tab.adres} · ${tab.acilma_sayisi} kez · ${tab.son_acilis?fullDate(tab.son_acilis):'tarih yok'}`));
  tabs.append(text('small','Açılma sayısı yalnız Raf üzerinden açılan sekmeler için tutulur.'));layout.append(tabs);
  const folders=panel('Klasöre göre dağılım');distribution(folders,data.folders,15);
  for(const row of folders.querySelectorAll('.statbar')){
    row.tabIndex=0;row.addEventListener('click',()=>{const id=data.folderIds?.[row.firstChild.textContent];
      state.view=id?'folder:'+id:'all';state.layout='folder';$('layout').value='folder';render();});
  }layout.append(folders);
  const ratios=panel('Grup işaretleri');distribution(ratios,[['Yıldızlı',data.starred],
    ...(state.settings.eski_isaretleri_goster?[['Görev',data.tasks]]:[]),['Arşiv',data.archived]],3);layout.append(ratios);
  const time=text('article','', 'statpanel');const head=text('div','', 'panelhead');
  const plot=text('div');
  const update=()=>{plot.replaceChildren(chart(timeBuckets(data,uiPrefs.statsRange),['saved','opened']));
    plot.append(text('small',`Kaydedilen · Açılan · Tarihsiz içe aktarılan: ${data.undated}`));};
  head.append(text('h3','Zaman grafiği'),rangePicker('statsRange',update));
  time.append(head,plot);update();layout.append(time);
}

async function renderBackups(root){
  root.append(text('h2','Yedekler'));
  const data=await ask({islem:'yedek_listele'});
  root.append(text('p',`Toplam boyut: ${(data.toplam_boyut/1024).toFixed(1)} KB`));
  root.append(button('Şimdi yedekle',async()=>{
    await ask({islem:'yedek',neden:'elle'});render();
  }));
  for(const item of data.yedekler){
    const row=text('article','', 'group');
    row.append(text('h3',`${fullDate(item.tarih)} · ${item.neden}`));
    row.append(text('p',`${item.grup_sayisi} grup · ${item.sekme_sayisi} sekme · ${(item.boyut/1024).toFixed(1)} KB`));
    row.append(button('Bu yedeğe dön',async()=>{
      if(!confirm('Mevcut hâl ayrıca yedeklenecek. Bu yedeğe dönülsün mü?'))return;
      await ask({islem:'yedekten_don',dosya:item.dosya});await refresh();
    }));
    root.append(row);
  }
}
async function renderJournals(root){
  root.append(text('h2','AI düzenlemeleri'));
  const data=await ask({islem:'duzen_gunlukleri'});
  for(const item of data.gunlukler){
    const row=text('article','', 'group');
    row.append(text('h3',`${item.dosya.split('/').at(-1)} · ${item.yazar}`));
    row.append(text('p',`${item.islemler.filter(x=>x.durum==='uygulandi').length} işlem uygulandı`));
    if(item.geri_alindi)row.append(text('p',`Geri alındı: ${fullDate(item.geri_alindi)}`));
    else row.append(button('Geri al',async()=>{
      if(!confirm('Bu düzenleme geri alınsın mı?'))return;
      await ask({islem:'duzen_geri_al',gunluk:item.dosya});await refresh();
    }));root.append(row);
  }
}
async function renderSuggestions(root){
  root.append(text('h2','AI önerileri'));
  const data=await ask({islem:'oneri_listele'});
  for(const item of data.oneriler){
    const row=text('article','', 'group');
    row.append(text('h3',`${item.yazar} · ${item.plan.islemler.length} işlem`));
    const diff=text('pre',JSON.stringify(item.plan.islemler,null,2));
    diff.className='proposal';row.append(diff);
    row.append(button('Kabul et',async()=>{
      await ask({islem:'oneri_kabul',dosya:item.dosya});await refresh();
    }),button('Reddet',async()=>{
      await ask({islem:'oneri_ret',dosya:item.dosya});render();
    }));root.append(row);
  }
}
function setupRev3Ui(){
  const aside=document.querySelector('aside');
  const first=aside.querySelector('hr');
  for(const [view,label] of [['topics','Konular'],['ai_locked','AI kilitli'],
    ['journals','AI düzenlemeleri'],['suggestions','AI önerileri']]){
    const item=button(label,()=>{state.view=view;render();});
    item.dataset.view=view;aside.insertBefore(item,first);
  }
  const tags=text('div','', 'sidebar-tags');tags.id='tagFilters';
  const tagSection=document.createElement('details');tagSection.id='tagSection';
  tagSection.append(text('summary','Etiketler'),tags);
  aside.append(tagSection);
  const palette=text('div','', 'sidebar-colors');
  for(const color of colors){
    const item=button('',()=>{state.colorFilter=state.colorFilter===color?null:color;render();});
    item.append(colorDot(color));item.title=colorNames[color];item.dataset.color=color;
    palette.append(item);
  }
  const colorsBox=text('div','', 'sidebar-color-row');colorsBox.append(text('span','Renkler'),palette);
  aside.insertBefore(colorsBox,first);
  aside.append(button('Süzgeçleri temizle',()=>{
    state.colorFilter=null;state.tagFilter=null;render();
  }));
  const folderSection=document.createElement('details');folderSection.id='folderSection';
  folderSection.open=true;folderSection.append(text('summary','Klasörler'));
  aside.insertBefore(folderSection,$('folders'));folderSection.append($('folders'));
  for(const [id,key] of [['folderSection','foldersOpen'],['tagSection','tagsOpen']])
    $(id).addEventListener('toggle',()=>{uiPrefs[key]=$(id).open;savePrefs();});
  for(const [value,label] of [['tab_count','Sekme sayısı (çok→az)'],['newest_tab','En yeni sekme'],
    ['last_opened','Son açılış'],['folder','Klasör'],['importance','Önem'],['color','Renk'],
    ['topic','Konu/etiket'],['due','Son tarih']]){
    const option=text('option',label);option.value=value;$('sort').append(option);
  }
  $('selectionBar').append(button('Renk',()=>editColor(state.groups.filter(g=>state.selected.has(g.id)))),
    button('Etiket',()=>editTags(state.groups.filter(g=>state.selected.has(g.id)))),
    button('AI kilidi',async()=>{
      const groups=state.groups.filter(g=>state.selected.has(g.id));
      const locked=!groups.every(g=>g.ai_kilit);
      for(const group of groups)await change(group,{ai_kilit:locked});
    }));
  const cleanup=button('Ayıkla',async()=>{
    const data=await ask({islem:'ayiklama_onizle'});
    if(!data.adaylar.length){$('alert').textContent='Ayıklanacak boş sayfa veya kopya yok.';return;}
    if(!confirm(`Ayıkla: ${data.bos_sayfa} boş sayfa, ${data.kopya} kopya. Uygulansın mı?`))return;
    await ask({islem:'kuralla_ayikla'});await refresh();
  });document.querySelector('.toolbar').append(cleanup);
  const settings=$('settingsDialog');
  const target=settings.querySelector('.dialogActions');
  const close=button('✕ Kapat',()=>settings.close());close.id='settingsClose';
  settings.prepend(close);
  for(const [id,label] of [['settingLegacy','Eski işaretleri göster (Hızlı liste, Görev)'],
    ['settingOpenAfterSave','Kaydedince kütüphaneyi aç']]){
    const line=text('label');const input=document.createElement('input');input.type='checkbox';input.id=id;
    line.append(input,document.createTextNode(' '+label));settings.insertBefore(line,target);
  }
  const mode=text('label','AI modu');
  const select=document.createElement('select');select.id='settingAiMode';
  for(const [value,label] of [['serbest','Serbest'],['onayli','Onaylı']]){
    const option=text('option',label);option.value=value;select.append(option);
  }
  mode.append(select);settings.insertBefore(mode,target);
  const meanings=text('label','Renk anlamları (renk: anlam, satır başına bir)');
  const area=document.createElement('textarea');area.id='settingColorMeanings';meanings.append(area);
  settings.insertBefore(meanings,target);
  const rules=text('label','Boş sayfa adresleri (alan adı/yol, satır başına bir)');
  const ruleArea=document.createElement('textarea');ruleArea.id='settingCleanupRules';rules.append(ruleArea);
  settings.insertBefore(rules,target);
  settings.insertBefore(button('Yedekler',()=>{$('settingsDialog').close();state.view='backups';render();}),target);
  settings.insertBefore(button('Boş grupları temizle',async()=>{
    const count=state.groups.filter(group=>!group.sekme_sayisi).length;
    if(!count){$('alert').textContent='Boş grup yok.';return;}
    if(!confirm(`${count} boş grup yedek alındıktan sonra kalıcı olarak silinsin mi?`))return;
    const result=await ask({islem:'bos_gruplari_temizle'});
    $('settingsDialog').close();await refresh();
    $('alert').textContent=`${result.silinen} boş grup kalıcı olarak silindi.`;
  }),target);
}
setupRev3Ui();

const layoutLabel=text('label','Görünüm ','view-toggle');
const compactLabel=text('label','Kompakt ','view-toggle');
const compactToggle=document.createElement('input');compactToggle.type='checkbox';compactToggle.id='compactToggle';
compactLabel.append(compactToggle);document.querySelector('.toolbar').prepend(compactLabel);
compactToggle.addEventListener('change',()=>{uiPrefs.compact=compactToggle.checked;savePrefs();render();});
const layoutSelect=document.createElement('select');layoutSelect.id='layout';
for(const [value,label] of [['folder','Klasörlü'],['time','Zaman sırası']]){
  const option=text('option',label);option.value=value;layoutSelect.append(option);
}
layoutLabel.append(layoutSelect);
document.querySelector('.toolbar').prepend(layoutLabel);
layoutSelect.addEventListener('change',()=>{
  state.layout=layoutSelect.value;uiPrefs.layout=state.layout;savePrefs();
  $('sort').hidden=state.layout==='time';$('timeSort').hidden=state.layout!=='time';render();
});
const timeSelect=document.createElement('select');timeSelect.id='timeSort';timeSelect.hidden=true;
for(const [value,label] of [['yeni','En yeni önce'],['eski','En eski önce']]){
  const option=text('option',label);option.value=value;timeSelect.append(option);
}
$('sort').after(timeSelect);timeSelect.addEventListener('change',()=>render());
let resizing=false;
$('sidebarResize').addEventListener('pointerdown',event=>{resizing=true;event.target.setPointerCapture(event.pointerId);});
$('sidebarResize').addEventListener('pointermove',event=>{if(!resizing)return;
  uiPrefs.sidebarWidth=Math.max(240,Math.min(600,event.clientX));
  document.documentElement.style.setProperty('--sidebar-width',`${uiPrefs.sidebarWidth}px`);});
$('sidebarResize').addEventListener('pointerup',()=>{resizing=false;savePrefs();});
const siteBadge=button('',()=>{state.siteFilter=null;state.siteSubdomains=false;state.query='';
  $('search').value='';render();});siteBadge.id='siteBadge';siteBadge.hidden=true;
const siteScope=button('',()=>{state.siteSubdomains=!state.siteSubdomains;render();});
siteScope.id='siteScope';siteScope.hidden=true;
document.querySelector('.filters').append(siteBadge,siteScope);

$('search').value=state.query;
let searchTimer;
$('search').addEventListener('input',e=>{
  const match=e.target.value.match(/(?:^|\s)site:([^\s]+)/i);
  state.siteFilter=match?.[1]?.toLowerCase()||null;
  state.siteSubdomains=!!state.siteFilter;
  if(state.siteFilter){state.layout='time';$('layout').value='time';uiPrefs.layout='time';savePrefs();}
  state.query=e.target.value.replace(/(?:^|\s)site:[^\s]+/ig,'').trim();state.searchIds=null;
  clearTimeout(searchTimer);
  if(state.layout==='time')searchTimer=setTimeout(()=>render(),250);
  else {render();searchTimer=setTimeout(()=>searchNow().catch(report),250);}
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
  const list=state.groups.filter(visible);const anchor=list.findIndex(g=>state.selected.has(g.id));
  if(anchor<0)return;
  list.forEach((g,i)=>{if(above?i<anchor:i>anchor)state.selected.add(g.id);});render();
});
$('merge').addEventListener('click',async()=>{
  if(state.selected.size<2)throw Error('En az iki grup seçin.');
  const result=await editFields('Grupları birleştir',[{label:'Birleşik grup adı',
    value:state.groups.find(g=>state.selected.has(g.id))?.ad||'Birleşik grup'}]);
  if(!result)return;
  await ask({islem:'birlestir',kimlikler:[...state.selected],ad:result[0].trim()});state.selected.clear();await refresh();
});
$('clearSelection').addEventListener('click',()=>{state.selected.clear();render();});
$('bulkTrash').addEventListener('click',async()=>{
  if(!confirm(`${state.selected.size} grup çöpe taşınsın mı?`))return;
  await ask({islem:'yedek',neden:'toplu-cope-tasi'});
  for(const id of state.selected){
    const group=state.groups.find(item=>item.id===id);
    if(group)await ask({islem:'cope_tasi',id,beklenen_ozet:group.ozet});
  }
  state.selected.clear();await refresh();
});
$('bulkFolder').addEventListener('click',async()=>{
  const result=await editFields('Seçili grupları klasöre taşı',[{label:'Klasör',value:'',
    options:[['','Kök'],...state.folders.map(folder=>[folder.id,folder.ad])]}]);
  if(!result)return;
  const folder=result[0]||null;
  for(const id of state.selected){const group=state.groups.find(item=>item.id===id);
    if(group)await change(group,{klasor:folder});}
  state.selected.clear();await refresh();
});
$('undo').addEventListener('click',()=>chrome.runtime.sendMessage({type:'undo-save'},response=>{
  if(!response?.ok)report(response?.error);else refresh().catch(report);
}));
$('settingsButton').addEventListener('click',()=>{
  const s=state.settings;
  $('settingTracking').checked=!!s.takip_temizle;
  $('settingLegacy').checked=!!s.eski_isaretleri_goster;
  $('settingOpenAfterSave').checked=!!s.kaydedince_kutuphane_ac;
  $('settingTabDate').checked=s.sekme_tarih_goster!==false;
  $('settingConfirmOpen').checked=s.acma_onayi!==false;
  $('settingOpenThreshold').value=s.acma_onay_esigi??8;
  $('settingOpenTarget').value=s.acma_hedefi||'current';
  $('settingDiscard').checked=s.uyuyan_ac!==false;
  $('settingBatch').value=s.acma_parti_boyutu??5;
  $('settingTrashRetention').value=s.cop_saklama||'30';
  $('settingDuplicate').value=s.kopya||'izin_ver';$('settingTitle').value=s.kopya_baslik||'koru';
  $('settingAddress').value=s.adres_gorunumu||'full';
  $('settingMinutes').value=s.anlik_dakika??15;$('settingCount').value=s.anlik_sayi??50;
  $('settingDays').value=s.anlik_gun??14;$('settingLimit').value=s.acma_ust_sinir??100;
  $('settingExcluded').value=(s.dislanan_alanlar||[]).join('\n');
  $('settingRules').value=(s.kurallar||[]).map(r=>`${r.alan} | ${r.klasor}`).join('\n');
  $('settingAiMode').value=s.ai_modu||'serbest';
  $('settingColorMeanings').value=Object.entries(s.renk_anlamlari||{})
    .map(([color,meaning])=>`${color}: ${meaning}`).join('\n');
  $('settingCleanupRules').value=(s.ayiklama_kurallari||[]).join('\n');
  $('folderIds').textContent=state.folders.map(f=>`${f.ad}: ${f.id}`).join(' · ');
  $('settingsDialog').showModal();
});
$('exportHtml').addEventListener('click',async()=>{
  const groups=state.groups.filter(visible);
  const chunks=await Promise.all(groups.map(async g=>groupHtml(g,await doc(g))));
  download('raf-paylasim.html',standaloneHtml(chunks.join('\n')),'text/html');
});
$('cancelSettings').addEventListener('click',()=>$('settingsDialog').close());
$('youtubePermission').addEventListener('click',async()=>{
  const allowed=await chrome.permissions.request({permissions:['scripting'],origins:['https://www.youtube.com/*']});
  $('youtubePermission').textContent=allowed?'YouTube izni verildi':'İzin verilmedi';
});
$('saveSettings').addEventListener('click',async()=>{
  const rules=$('settingRules').value.split('\n').filter(Boolean).map(line=>{
    const [alan,klasor]=line.split(' | ');if(!alan?.trim()||!klasor?.trim())throw Error('Kural biçimi: alan adı | klasör kimliği');
    return {alan:alan.trim(),klasor:klasor.trim()};
  });
  const settings={...state.settings,takip_temizle:$('settingTracking').checked,
    eski_isaretleri_goster:$('settingLegacy').checked,
    kaydedince_kutuphane_ac:$('settingOpenAfterSave').checked,
    sekme_tarih_goster:$('settingTabDate').checked,
    acma_onayi:$('settingConfirmOpen').checked,
    acma_onay_esigi:Math.max(1,Number($('settingOpenThreshold').value)||8),
    acma_hedefi:$('settingOpenTarget').value,
    uyuyan_ac:$('settingDiscard').checked,
    acma_parti_boyutu:Math.max(1,Number($('settingBatch').value)||5),
    cop_saklama:$('settingTrashRetention').value,
    kopya:$('settingDuplicate').value,kopya_baslik:$('settingTitle').value,
    adres_gorunumu:$('settingAddress').value,
    anlik_dakika:Number($('settingMinutes').value),anlik_sayi:Number($('settingCount').value),
    anlik_gun:Number($('settingDays').value),acma_ust_sinir:Number($('settingLimit').value),
    dislanan_alanlar:$('settingExcluded').value.split('\n').map(x=>x.trim()).filter(Boolean),
    kurallar:rules,ai_modu:$('settingAiMode').value,
    ayiklama_kurallari:$('settingCleanupRules').value.split('\n').map(x=>x.trim()).filter(Boolean),
    renk_anlamlari:Object.fromEntries($('settingColorMeanings').value.split('\n').filter(Boolean)
      .map(line=>{const [color,...rest]=line.split(':');return [color.trim(),rest.join(':').trim()];}))};
  state.settings=await ask({islem:'ayar_yaz',ayarlar:settings});
  if(!settings.eski_isaretleri_goster&&['quick','tasks'].includes(state.view))state.view='all';
  chrome.runtime.sendMessage({type:'settings-changed'});
  $('settingsDialog').close();
  render();
});
$('sort').addEventListener('change',render);
$('save').addEventListener('click',()=>chrome.runtime.sendMessage({type:'save-all'},response=>{if(!response?.ok)report(response?.error);else refresh().catch(report);}));
for(const b of document.querySelectorAll('aside [data-view]'))b.addEventListener('click',()=>{
  state.view=b.dataset.view;
  if(['archive','topics','cleanup'].includes(state.view)){uiPrefs.compact=true;$('compactToggle').checked=true;savePrefs();}
  document.querySelectorAll('aside [data-view]')
    .forEach(x=>x.classList.toggle('active',x===b));
  render();
});
$('theme').addEventListener('change',e=>{document.documentElement.dataset.theme=e.target.value;chrome.storage.local.set({theme:e.target.value});});
chrome.storage.local.get('theme',({theme})=>{$('theme').value=theme||'auto';document.documentElement.dataset.theme=theme||'auto';});
$('import').addEventListener('click',()=>$('importDialog').showModal());
$('cancelImport').addEventListener('click',()=>$('importDialog').close());
$('importFile').addEventListener('change',async e=>{$('importText').value=await e.target.files[0].text();});
$('previewButton').addEventListener('click',async()=>{
  try{
    const result=await ask({islem:'onetab_onizle',metin:$('importText').value});
    $('preview').textContent=`${result.grup_sayisi} grup, ${result.sekme_sayisi} sekme, `+
      `${result.gecersizler.length} geçersiz adres`;
    $('confirmImport').disabled=false;
  }catch(e){report(e);}
});
$('confirmImport').addEventListener('click',async()=>{
  try{
    await ask({islem:'onetab_aktar',metin:$('importText').value});
    $('importDialog').close();await refresh();
  }catch(e){report(e);}
});
async function importBrowser(kind){
  const permission=kind==='bookmarks'?'bookmarks':'readingList';
  if(!(await chrome.permissions.request({permissions:[permission]})))return;
  let tabs=[];
  if(kind==='bookmarks'){
    const walk=nodes=>{
      for(const node of nodes){
        if(node.url&&/^(https?:|file:)/i.test(node.url))
          tabs.push({adres:node.url,baslik:node.title||node.url});
        if(node.children)walk(node.children);
      }
    };
    walk(await chrome.bookmarks.getTree());
  }else tabs=(await chrome.readingList.query({})).map(item=>({adres:item.url,baslik:item.title||item.url}));
  if(!tabs.length)throw Error('İçe aktarılacak kayıt bulunamadı.');
  if(!confirm(`${tabs.length} bağlantı “${kind==='bookmarks'?'Yer imleri':'Okuma listesi'}” grubuna aktarılacak. Devam edilsin mi?`))return;
  await ask({islem:'yedek',neden:kind+'-ice-aktarma'});
  const title=kind==='bookmarks'?'Yer imleri':'Okuma listesi';
  const importedAt=new Date().toISOString();
  const created=[];
  try{
    for(let i=0;i<tabs.length;i+=100)created.push(await ask({islem:'olustur',
      ad:`${title} ${Math.floor(i/100)+1}`,sekmeler:tabs.slice(i,i+100),
      kaynak:kind,kaynak_sira_baslangic:i,ice_aktarma:importedAt}));
  }catch(error){
    for(const group of created)await ask({islem:'cope_tasi',id:group.id,beklenen_ozet:group.ozet});
    throw error;
  }
  $('importDialog').close();await refresh();
}
$('importBookmarks').addEventListener('click',()=>importBrowser('bookmarks').catch(report));
$('importReading').addEventListener('click',()=>importBrowser('readingList').catch(report));
function paletteResults(){
  const q=$('paletteQuery').value.toLocaleLowerCase('tr');
  const box=$('paletteResults');box.replaceChildren();
  const actions=[['Arama',()=>{$('palette').close();$('search').focus();}],
    ['Ayarlar',()=>{$('palette').close();$('settingsButton').click();}],
    ['İstatistik',()=>{$('palette').close();state.view='stats';render();}],
    ['HTML dışa aktar',()=>{$('palette').close();$('exportHtml').click();}]];
  for(const g of state.groups)actions.push([`Grup: ${g.ad}`,()=>{$('palette').close();document.querySelector(`[data-group-id="${g.id}"]`)?.scrollIntoView();}]);
  for(const [label,action] of actions.filter(([label])=>label.toLocaleLowerCase('tr').includes(q)).slice(0,20))box.append(button(label,action));
}
$('paletteQuery').addEventListener('input',paletteResults);
$('closePalette').addEventListener('click',()=>$('palette').close());
document.addEventListener('keydown',e=>{
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){
    e.preventDefault();paletteResults();$('palette').showModal();$('paletteQuery').focus();return;
  }
  if(e.key==='Escape'&&$('palette').open){$('palette').close();return;}
  if(e.key==='/'&&!['INPUT','TEXTAREA'].includes(document.activeElement.tagName)){
    e.preventDefault();$('search').focus();return;
  }
  const focusables=[...document.querySelectorAll('#groups h2[tabindex],#groups a')];
  if(['ArrowDown','ArrowUp'].includes(e.key)&&focusables.includes(document.activeElement)){
    e.preventDefault();const i=focusables.indexOf(document.activeElement);
    focusables[Math.max(0,Math.min(focusables.length-1,i+(e.key==='ArrowDown'?1:-1)))].focus();
  }
  if(e.key==='Enter'&&document.activeElement.matches('#groups h2[tabindex]')){
    e.preventDefault();document.activeElement.click();
  }
  if(e.key==='Delete'&&document.activeElement.closest('#groups .group')){
    const card=document.activeElement.closest('.group');
    const group=state.groups.find(g=>g.id===card.dataset.groupId);
    if(group&&confirm(`${group.ad} çöpe taşınsın mı?`))ask({islem:'cope_tasi',id:group.id,beklenen_ozet:group.ozet}).then(refresh).catch(report);
  }
});
refresh().catch(report);
setInterval(()=>{if(document.visibilityState==='visible')refresh().catch(report);}, 30000);
chrome.runtime.onMessage.addListener(message=>{
  if(message.type==='changed')refresh().catch(report);
});

let activeConflict;
async function showConflict(path) {
  const data=await ask({islem:'cakisma_oku',dosya:path});
  activeConflict={path,...data};
  $('conflictName').textContent=path;
  $('conflictLeft').value=data.sol;
  $('conflictRight').value=data.sag;
  $('conflictDialog').showModal();
}
for(const b of document.querySelectorAll('[data-choice]')) b.addEventListener('click',async()=>{
  if(!activeConflict)return;
  if(!confirm(`${b.textContent} seçimi uygulansın mı? Çakışma kopyası conflicts/ altında saklanır.`))return;
  try {await ask({islem:'cakisma_coz',dosya:activeConflict.path,secim:b.dataset.choice,
    sol_ozet:activeConflict.sol_ozet,sag_ozet:activeConflict.sag_ozet});
    $('conflictDialog').close();await refresh();}catch(e){report(e);}
});
$('cancelConflict').addEventListener('click',()=>$('conflictDialog').close());
