// Shift+click on a checkbox gives every checkbox of the same kind since the last click the same state.
export function rangeSelect(root, selector) {
  let last;
  const boxes = () => [...root.querySelectorAll(selector)].filter(box => !box.disabled && !box.closest('[hidden]'));
  // Without this, Shift+click also selects the page text in between.
  root.addEventListener('mousedown', event => {
    if (event.shiftKey && event.target.matches?.(selector)) event.preventDefault();
  });
  root.addEventListener('click', event => {
    const box = event.target;
    if (!box.matches?.(selector)) return;
    const all = boxes();
    const at = all.indexOf(box);
    // Redrawn cards have new checkboxes, so the last one is found again by its label key.
    const from = last && all.findIndex(item => item.dataset.selectKey === last);
    last = box.dataset.selectKey;
    if (!event.shiftKey || from === undefined || from < 0) return;
    for (const item of all.slice(Math.min(at, from), Math.max(at, from) + 1)) {
      if (item === box || item.checked === box.checked) continue;
      item.checked = box.checked;
      item.dispatchEvent(new Event('change', {bubbles: true}));
    }
  });
}
