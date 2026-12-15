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

// `startup` with every group summary, fetching them page by page when the library is too
// large for one message.
export async function startupWithGroups(run) {
  const result = await run({op: 'startup'});
  if (!result?.groups_paged) return result;
  const groups = [];
  for await (const group of listedGroups(run)) groups.push(group);
  return {...result, groups};
}
