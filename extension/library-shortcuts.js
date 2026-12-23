export function libraryShortcut(event, root, search) {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
      (event.shiftKey && event.key !== '/'))
    return;
  const active = root.ownerDocument.activeElement;
  const card = active.closest('.group');
  const heading = card?.querySelector('.toggle-title');
  const editing = active.isContentEditable ||
    active.matches('textarea, select, input:not([type="checkbox"]), [role="textbox"]');
  const {key} = event;
  if (key === 'Escape' && (active === search || (!editing && search.value))) {
    event.preventDefault();
    if (search.value) {
      search.value = '';
      search.dispatchEvent(new Event('input', {bubbles: true}));
    }
    search.blur();
  } else if (editing) {
    return;
  } else if (key === '/') {
    event.preventDefault();
    search.focus();
  } else if (['j', 'k', 'ArrowDown', 'ArrowUp'].includes(key)) {
    const forward = key === 'j' || key === 'ArrowDown';
    const titles = [...root.querySelectorAll('.group .toggle-title')];
    const current = titles.indexOf(heading);
    const next = current < 0 ? (forward ? titles[0] : titles.at(-1))
      : titles[Math.max(0, Math.min(titles.length - 1, current + (forward ? 1 : -1)))];
    if (next) {
      event.preventDefault();
      next.focus();
    } else if (key.startsWith('Arrow')) {
      const links = [...root.querySelectorAll('a')];
      const index = links.indexOf(active);
      if (index < 0) return;
      event.preventDefault();
      links[Math.max(0, Math.min(links.length - 1, index + (forward ? 1 : -1)))].focus();
    }
  } else if ((key === 'Enter' || key === ' ') && active.matches('h2[tabindex]') && root.contains(active)) {
    event.preventDefault();
    if (!event.repeat) active.click();
  } else if (key === 'o' && heading === active && root.contains(card)) {
    event.preventDefault();
    if (!event.repeat) card.querySelector('.group-open').click();
  }
}
