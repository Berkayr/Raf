import {helperGroup, importFiles, portableGroup} from './local-store.js';

async function readPages(run, request, view, expectedSummary) {
  let offset = 0;
  const chunks = [];
  do {
    const page = await run({...request, offset, expected_summary: expectedSummary});
    if (page.next_offset === undefined) return page; // Older helpers return the whole document.
    chunks.push(page.chunk);
    expectedSummary = page.summary;
    offset = page.next_offset;
  } while (offset !== null);
  const content = chunks.join('');
  return view === 'markdown' ? {text: content, summary: expectedSummary} : JSON.parse(content);
}

export const readHelperGroup = (run, id, view = 'document', expectedSummary) =>
  readPages(run, {op: 'read', id, view}, view, expectedSummary);

export const readHelperRecord = run => readPages(run, {op: 'read_last_save', paged: true});

export async function readHelperGroups(run, ids) {
  const {documents, remaining = []} = await run({op: 'read_many', ids, paged: true});
  for (const id of remaining) documents[id] = await readHelperGroup(run, id);
  return {documents};
}

// Every group summary, page by page. Resumes by `offset` so a page trimmed to fit the
// message limit does not skip groups; helpers that predate `offset` fall back to `page`.
export async function* listedGroups(run, size = 100) {
  let page = 0, offset = 0;
  while (true) {
    const result = await run({op: 'list', page, offset, size});
    yield* result.groups;
    if (result.next_offset !== undefined) {
      if (result.next_offset === null) return;
      offset = result.next_offset;
    } else {
      if (result.next_page == null) return;
      page = result.next_page;
    }
  }
}

export async function exportHelper(run) {
  const [{folders}, settings] = await Promise.all([
    run({op: 'list_folders'}), run({op: 'read_settings'})
  ]);
  const files = Object.fromEntries(folders.map(folder =>
    ['folders/' + folder.id + '.json', JSON.stringify(folder)]));
  files['settings.json'] = JSON.stringify(settings);
  for await (const group of listedGroups(run)) {
    const doc = await readHelperGroup(run, group.id, 'markdown');
    files[group.file] = await portableGroup(doc,
      () => readHelperGroup(run, group.id, 'full', doc.summary));
  }
  return {files};
}

export async function importHelper(run, files) {
  const {groups, folders, preferences} = importFiles(files);
  // Validate the complete tree before creating anything in the helper.
  const ordered = [];
  const visiting = new Set();
  const visited = new Set();
  function visit(id) {
    if (visited.has(id)) return;
    if (visiting.has(id) || !folders.has(id)) throw Error('Invalid imported folder tree');
    visiting.add(id);
    const folder = folders.get(id);
    if (folder.parent) visit(folder.parent);
    visiting.delete(id);
    visited.add(id);
    ordered.push(folder);
  }
  for (const id of folders.keys()) visit(id);
  for (const doc of groups.values()) {
    if (doc.fields.folder && !folders.has(doc.fields.folder)) throw Error('Invalid imported group folder');
  }

  if (groups.size || folders.size || preferences) await run({op: 'backup', reason: 'import_library'});
  const mapped = new Map();
  const created = new Map();
  try {
    for (const {id, parent, name, order, pinned} of ordered) {
      const folder = await run({op: 'create_folder', name, order, parent: mapped.get(parent) ?? null});
      mapped.set(id, folder.id);
      if (pinned) await run({op: 'edit_folder', id: folder.id, pinned});
    }
    for (const doc of groups.values()) {
      const {fields, tabs, extraBody} = helperGroup(doc);
      const saved=await run({op: 'create', name: fields.name, tabs, skip_duplicates: true,
        fields: {...fields, folder: mapped.get(fields.folder) ?? null, live_window: null, live_session: null},
        extra_body: extraBody});
      created.set(fields.id,saved);
    }
    const remapGroup = id => created.get(id)?.id ?? id;
    for (const [id, doc] of groups) {
      const {fields, tabs} = helperGroup(doc);
      const saved = created.get(id);
      const merged = fields.merged_from?.map(remapGroup);
      const mappedTabs = tabs.map(tab => tab.cleanup_source && remapGroup(tab.cleanup_source)!==tab.cleanup_source
        ? {...tab,cleanup_source:remapGroup(tab.cleanup_source)} : tab);
      const changedFields = merged?.some((value,index)=>value!==fields.merged_from[index]);
      const changedTabs = mappedTabs.some((tab,index)=>tab!==tabs[index]);
      if (!changedFields && !changedTabs) continue;
      created.set(id,await run({op:'edit',id:saved.id,expected_revision:saved.revision,expected_summary:saved.summary,
        fields:changedFields?{merged_from:merged}:{},...(changedTabs?{tabs:mappedTabs}:{})}));
    }
    if (preferences) {
      const {ai_mode, ...settings} = preferences;
      if (settings.rules) settings.rules = settings.rules.map(rule => ({...rule,folder:mapped.get(rule.folder) ?? rule.folder}));
      await run({op:'write_settings',settings});
    }
  } catch (error) {
    const failures = [];
    for (const group of created.values()) {
      try { await run({op: 'move_to_trash', id: group.id, expected_summary: group.summary}); }
      catch (failure) { failures.push(failure.message); }
    }
    for (const id of [...mapped.values()].reverse()) {
      try { await run({op: 'delete_folder', id}); }
      catch (failure) { failures.push(failure.message); }
    }
    if (failures.length) throw new AggregateError(failures, [error.message, ...failures].join('\n'));
    throw error;
  }
  return {group_count: groups.size, folder_count: folders.size, tab_count: [...created.values()].reduce((n, group) => n + group.tab_count, 0)};
}
