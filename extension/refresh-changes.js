// Tracks which saved groups changed between library refreshes.
// A refresh that is superseded after storing the new group list never redraws, so the
// groups it saw change are carried into the next refresh instead of being lost.
export function createChangeTracker() {
  const unrendered = new Set();
  return {
    changed(previous, groups) {
      const changed = new Set(groups.filter(group => {
        const old = previous.get(group.id);
        return !old || old.summary !== group.summary || old.updated !== group.updated;
      }).map(group => group.id));
      for (const id of unrendered) if (groups.some(group => group.id === id)) changed.add(id);
      for (const id of changed) unrendered.add(id);
      return changed;
    },
    rendered() {
      unrendered.clear();
    },
  };
}
