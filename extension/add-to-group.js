// Groups offered by "Add to a saved group" and the rows it wrote, so Undo removes exactly those.
const LIMIT = 10, TITLE_LENGTH = 50;

// Browsers read "&" as a keyboard hint and "%s" as the selected text.
const menuTitle = name => (name.length > TITLE_LENGTH ? name.slice(0, TITLE_LENGTH - 1).trimEnd() + '…' : name)
  .replaceAll('&', '&&').replaceAll('%s', '%\u2060s');

// A live group mirrors its window; the next sync would drop a row that is not open there.
export function addTargets(groups) {
  return groups.filter(group => !group.archived && group.live_window == null && group.special !== 'cleanup')
    .sort((a, b) => Boolean(b.starred) - Boolean(a.starred) || (Date.parse(b.updated) || 0) - (Date.parse(a.updated) || 0))
    .slice(0, LIMIT).map(({id, name}) => ({id, title: menuTitle(name || id)}));
}

export const editTabs = (doc, tabs, call) => call({op: 'edit', id: doc.fields.id, expected_revision: doc.fields.revision,
  expected_summary: doc.summary, fields: {}, tabs, allowed_decrease: Math.max(0, doc.tabs.length - tabs.length)});

export async function appendTabs(doc, tabs, call, at = new Date().toISOString()) {
  const {id} = doc.fields;
  const known = new Set(doc.tabs.map(tab => tab.id));
  await editTabs(doc, [...doc.tabs, ...tabs.map(tab => ({...tab, id: tab.id ?? null, added: at}))], call);
  const saved = await call({op: 'read', id});
  return {id, summary: saved.summary,
    rows: saved.tabs.filter(tab => !known.has(tab.id)).map(tab => JSON.stringify(tab))};
}

// A row edited or opened since then is the user's; it stays.
export async function removeAppended({id, rows}, call) {
  const doc = await call({op: 'read', id});
  const kept = doc.tabs.filter(tab => !rows.includes(JSON.stringify(tab)));
  if (kept.length < doc.tabs.length) await editTabs(doc, kept, call);
}
