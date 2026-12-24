// Optional: unload tabs nobody has looked at for a chosen time. Tabs are never closed.
import {protectedReason} from './cleanup.js';
import {savedUrl} from './saved-url.js';

export const idleSleepSetting = 'idleSleepHours';
export const IDLE_SLEEP_ALARM = 'idle-sleep';
export const IDLE_SLEEP_HOURS = [1, 3, 12, 24, 72];
const HOUR = 60 * 60 * 1000;

export function sleepsWhenIdle(tab, hours, now, settings, context) {
  return !tab.discarded && tab.autoDiscardable !== false && tab.status !== 'loading' && !tab.pendingUrl &&
    Boolean(savedUrl(tab.url)) && !protectedReason(tab, settings, context) &&
    tab.lastAccessed > 0 && now - tab.lastAccessed >= hours * HOUR;
}

export function createIdleSleep({api, listWindows, permitted, getSettings, ownUrl, now = Date.now}) {
  const hours = async () => {
    const value = (await api.storage.local.get(idleSleepSetting))[idleSleepSetting];
    return IDLE_SLEEP_HOURS.includes(value) ? value : 0;
  };
  async function schedule() {
    if (!await hours()) await api.alarms.clear(IDLE_SLEEP_ALARM);
    // Runs on every worker start; creating the alarm again would restart its ten minutes each time.
    else if (!await api.alarms.get(IDLE_SLEEP_ALARM)) await api.alarms.create(IDLE_SLEEP_ALARM, {periodInMinutes: 10});
  }
  return {
    schedule,
    async set(value) {
      if (value) await api.storage.local.set({[idleSleepSetting]: value});
      else await api.storage.local.remove(idleSleepSetting);
      await schedule();
    },
    async run() {
      const limit = await hours();
      if (!limit || !await permitted()) return 0;
      const {never_close_sites: sites} = await getSettings();
      const settings = {allowlist: typeof sites === 'string' ? sites.split(',') : undefined};
      const idle = tab => sleepsWhenIdle(tab, limit, now(), settings, {ownUrl});
      let asleep = 0;
      for (const {tabs} of await listWindows()) {
        for (const {id} of tabs.filter(idle)) {
          // The tab may have been opened or started playing since the list was read.
          const tab = await api.tabs.get(id).catch(() => null);
          if (tab && idle(tab) && await api.tabs.discard(id).then(() => true, () => false)) asleep++;
        }
      }
      return asleep;
    }
  };
}
