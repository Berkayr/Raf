export function settingsTabs(dialog, heading, categories, label) {
  const nav = document.createElement('div');
  nav.className = 'settings-tabs';
  nav.setAttribute('role', 'tablist');
  nav.setAttribute('aria-labelledby', heading.id);
  const content = document.createElement('div');
  content.className = 'settings-content';
  const panels = {}, tabs = {};
  const keys = Object.keys(categories);
  let invoker;
  let active = keys[0];

  function select(key, focus = true) {
    active = key;
    for (const name of keys) {
      const chosen = name === key;
      tabs[name].setAttribute('aria-selected', String(chosen));
      tabs[name].tabIndex = chosen ? 0 : -1;
      panels[name].hidden = !chosen;
    }
    if (focus) tabs[key].focus();
  }

  for (const [key, title] of Object.entries(categories)) {
    const tab = document.createElement('button');
    tab.id = 'settings-tab-' + key;
    tab.textContent = label(title);
    tab.setAttribute('role', 'tab');
    const panel = document.createElement('section');
    panel.id = 'settings-panel-' + key;
    panel.tabIndex = 0;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    tab.setAttribute('aria-controls', panel.id);
    tab.addEventListener('click', () => select(key));
    tabs[key] = tab;
    panels[key] = panel;
    nav.append(tab);
    content.append(panel);
  }
  nav.addEventListener('keydown', event => {
    const rtl = getComputedStyle(nav).direction === 'rtl';
    const offset = {ArrowLeft: rtl ? 1 : -1, ArrowRight: rtl ? -1 : 1, ArrowUp: -1, ArrowDown: 1}[event.key];
    const position = keys.indexOf(active);
    if (offset === undefined && !['Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? keys.length - 1 :
      (position + offset + keys.length) % keys.length;
    select(keys[next]);
  });
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    const focusable = [...dialog.querySelectorAll('button,input,select,textarea,[tabindex],summary,a[href]')]
      .filter(item => item.tabIndex >= 0 && !item.disabled && item.getClientRects().length);
    const first = focusable[0], last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
  dialog.addEventListener('close', () => invoker?.focus());
  const body = document.createElement('div');
  body.className = 'settings-body';
  body.append(nav, content);
  heading.after(body);
  select(active, false);
  return {
    panels,
    open(key) {
      invoker = document.activeElement;
      dialog.showModal();
      select(key ?? keys[0]);
    }
  };
}
