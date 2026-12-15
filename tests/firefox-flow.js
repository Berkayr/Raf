// Loaded only in a temporary copy of the library by test_firefox_flow.py.
(async () => {
  async function waitFor(label, check) {
    for (let n = 0; n < 150; n++) {
      const value = await check();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw Error(label + ': ' + document.querySelector('#alert').textContent);
  }
  const fixture = RAF_FIXTURE_URL;
  const fixtureTabs = async () => (await browser.tabs.query({})).filter(tab => tab.url === fixture);
  const savedLink = () => [...document.querySelectorAll('#groups a.saved-tab-title')]
    .find(link => link.href === fixture);
  try {
    if (!location.search.includes('verify')) {
      const agree = await waitFor('onboarding', () => document.querySelector('#onboarding .primary'));
      agree.click();
      await waitFor('library', () => !document.querySelector('#libraryShell').hidden);
      await waitFor('fixture', async () => (await fixtureTabs()).length === 1);
      document.querySelector('#save').click();
      await waitFor('saved group', savedLink);
      await waitFor('source tab closed', async () => !(await fixtureTabs()).length);
      await browser.tabs.create({url: browser.runtime.getURL('library.html?verify')});
      return;
    }
    const link = await waitFor('persisted group', savedLink);
    const toggle = document.querySelector('#moreButton');
    toggle.click();
    const key = key => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true}));
    if (document.activeElement.id !== 'import') throw Error('menu initial focus');
    key('ArrowDown');
    if (document.activeElement.id !== 'exportJsonMenu') throw Error('menu item order');
    key('Escape');
    if (document.activeElement !== toggle) throw Error('menu return focus');
    link.click();
    await waitFor('restored tab', async () => (await fixtureTabs()).length === 1);
    await browser.tabs.create({url: new URL('/result?status=pass', fixture).href});
  } catch (error) {
    const result = new URL('/result', fixture);
    result.searchParams.set('status', 'failed: ' + error.message);
    await browser.tabs.create({url: result.href});
  }
})();
