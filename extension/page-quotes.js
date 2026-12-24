// Selected page text becomes the note of that page's row in one "Page quotes" group.
import {appendTabs, editTabs} from './add-to-group.js';

// The group may since have been deleted, archived or linked to a window; quotes then start a new one.
async function openGroup(id, call) {
  if (!id) return null;
  const doc = await call({op: 'read', id}).catch(() => null);
  return doc && !doc.fields.archived && doc.fields.live_window == null ? doc : null;
}

export async function saveQuote({id, name, tab, text, system}, call) {
  const quote = text.replace(/\s+/g, ' ').trim();
  // Notes are stored on one line, so quotes are joined with a dot.
  const doc = await openGroup(id, call);
  if (!doc) {
    const saved = await call({op: 'create', name, system, tabs: [{...tab, note: quote}]});
    return {id: saved.id, name};
  }
  const known = doc.tabs.findIndex(({url}) => url === tab.url);
  if (known < 0) await appendTabs(doc, [{...tab, note: quote}], call);
  else await editTabs(doc, doc.tabs.map((row, index) => index === known
    ? {...row, note: [row.note, quote].filter(Boolean).join(' · ')} : row), call);
  return {id: doc.fields.id, name: doc.fields.name};
}
