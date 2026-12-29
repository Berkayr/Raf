// Firefox containers: a saved tab keeps the container it was in and opens there again.
import {isFirefox} from './platform.js';

// Firefox names the container of every tab but opens a tab in one only for an extension that may use cookies.
export const containerPermission = {permissions: ['cookies']};

// Other browsers can open a library that Firefox wrote; they leave the saved container alone.
const named = id => isFirefox && /^firefox-container-\d+$/.test(id) ? id : undefined;
const openIn = tab => named(tab.cookieStoreId);

export const containerField = tab => openIn(tab) ? {container: openIn(tab)} : {};

// The same address in another container is another sign-in, so it is not the same page.
export const addressInContainer = (tab, address) =>
  [openIn(tab) ?? named(tab.container), address].filter(Boolean).join(' ');

// The row of an open tab follows that tab.
export function followContainer(row, tab) {
  if (tab.cookieStoreId === undefined || openIn(tab) === named(row.container)) return row;
  const {container, ...rest} = row;
  return {...rest, ...containerField(tab)};
}

// Where a saved tab opens: a container, '' for outside containers, or undefined while Raf cannot choose.
export async function targetContainer(api, {container}) {
  if (!isFirefox || !await api.permissions.contains(containerPermission).catch(() => false)) return undefined;
  return named(container) ?? '';
}

export const inTarget = (tab, target) => target === undefined || (openIn(tab) ?? '') === target;

// create(place) opens the tab. Firefox refuses a container that was deleted; the page then opens outside containers.
export async function openInContainer(target, create, missing = () => {}) {
  if (!target) return create({});
  try {
    return await create({cookieStoreId: target});
  } catch {
    const tab = await create({});
    missing();
    return tab;
  }
}
