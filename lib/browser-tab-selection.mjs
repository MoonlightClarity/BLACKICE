import {sameBrowserOwner,conversationBrowserNode} from './browser-conversations.mjs';
const fail=(message,code)=>Object.assign(new Error(message),{code});
export const browserOwnerKey=owner=>owner?`${owner.taskId}\u0000${owner.nodeId}`:null;
export const ownsTab=(tab,owner)=>!owner||(tab?.owner?sameBrowserOwner(tab.owner,owner):owner.allowUserTabs===true);
const unverifiedTabs = () => Object.assign(fail('Current browser tab ownership is unavailable. Inspect the contained browser before acting.', 'BROWSER_TAB_STATE_UNAVAILABLE'), { status: 409, actionDispatched: false });
export const containedTab = tab => (!tab?.browser || tab.browser === 'relay') && typeof tab?.tabId === 'string' && !tab.tabId.startsWith('firefox:');
export function agentTabs(status) {
  if (!Array.isArray(status?.tabs)) throw unverifiedTabs();
  return status.tabs.filter(containedTab);
}
export function agentActiveTab(status, tabs, owner) {
  if (owner) {
    const sharedKey = browserOwnerKey({ ...owner, nodeId: conversationBrowserNode });
    const selection = status?.ownerActiveTabs?.[browserOwnerKey(owner)] ?? status?.browsers?.relay?.ownerActiveTabs?.[browserOwnerKey(owner)]
      ?? status?.ownerActiveTabs?.[sharedKey] ?? status?.browsers?.relay?.ownerActiveTabs?.[sharedKey];
    return tabs.find(tab => tab.tabId === selection && ownsTab(tab, owner)) || null;
  }
  const relay = status?.browsers?.relay;
  // The router's global selection may be a manually selected external tab.
  // Use the contained driver's verified selection, never the first visible tab.
  const id = relay && Object.hasOwn(relay, 'activeTab') ? relay.activeTab : status?.activeTab;
  return tabs.find(tab => tab.tabId === id) || null;
}
