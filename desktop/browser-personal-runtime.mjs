import path from 'node:path';
import { PersonalBrowserStore } from '../lib/browser-personal-store.mjs';
import { BrowserAddons } from './browser-addons.mjs';
import { createBrowserPersonalController } from './browser-personal.mjs';

/** Connect installed add-ons to the existing native tabs. No browsing history is collected. */
export async function createBrowserPersonalRuntime({ driver, router, dataDir, getHostWindow, shell, dialog }) {
  const store = new PersonalBrowserStore({ filePath: path.join(dataDir, 'browser-personal.json') });
  let storeError = null, disposed = false, ready = false, selectedContents = null, registrationError = null;
  try { await store.init(); } catch (cause) { storeError = cause; }
  const hostReady = async () => {
    const deadline = Date.now() + 10000;
    while (!disposed && !driver.closed) {
      const host = getHostWindow();
      if (host && !host.isDestroyed()) return host;
      if (Date.now() >= deadline) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('Open the BLACKICE browser window before the add-on opens a tab.');
  };
  const tabFor = contents => [...driver.tabs.values()].find(tab => tab.window?.webContents === contents);
  const select = contents => {
    const tab = tabFor(contents);
    if (!tab || contents.isDestroyed()) throw new Error('The add-on selected a browser tab that has closed.');
    driver.activeTab = tab.id; router.activeTab = tab.id; driver.persist(); driver.emit('changed');
    const host = getHostWindow();
    if (host && !host.isDestroyed()) host.webContents.send('relay:browser-tab-selected', tab.id);
  };
  const addons = new BrowserAddons({
    session: driver.session, extensionsPath: path.join(dataDir, 'browser-addons'), getHostWindow,
    createTab: async details => {
      const host = await hostReady();
      const url = typeof details?.url === 'string' && details.url ? details.url : 'about:blank';
      const tab = driver.newTab(url, { humanCreated: true });
      await driver.activate(tab, undefined, { forHumanSurface: true });
      const contents = tab.window.webContents;
      addons.registerTab(contents, host);
      if (details?.active !== false) select(contents);
      await driver.savedStatus();
      return [contents, host];
    },
    selectTab: contents => select(contents),
    removeTab: contents => {
      // The shim also calls this synchronous callback after native destruction.
      if (disposed || driver.closed || contents.isDestroyed()) return;
      const tab = tabFor(contents);
      if (!tab) throw new Error('The add-on selected a browser tab that has closed.');
      if (tab.closing) return;
      driver.closeTab(tab);
    },
  });
  const synchronize = () => {
    if (!ready || disposed || driver.closed) return;
    const host = getHostWindow();
    if (!host || host.isDestroyed()) return;
    try {
      for (const tab of driver.liveTabs()) {
        if (tab.purpose === 'chat-mode' || tab.providerKeyProtected) continue;
        const contents = tab.window.webContents;
        // Registering a new native tab changes the shim's own active tab.
        // Resend the host selection once after the whole batch is registered.
        if (addons.registeredTabs.get(contents.id)?.host !== host) selectedContents = null;
        addons.registerTab(contents, host);
      }
      const tab = driver.surface?.current || driver.tabs.get(driver.activeTab);
      const contents = tab?.window?.webContents;
      if (contents && !contents.isDestroyed() && tab.purpose !== 'chat-mode' && !tab.providerKeyProtected && selectedContents !== contents) {
        addons.selectTab(contents); selectedContents = contents;
      }
      registrationError = null;
    } catch (cause) { registrationError = 'Add-on tab access is unavailable: ' + cause.message; }
  };
  driver.on('changed', synchronize);
  driver.on('tab-materialized', synchronize);
  const announce = () => driver.emit('changed');
  addons.on('changed', announce);
  const addonsReady = addons.init().then(() => { ready = true; synchronize(); });
  // A failed add-on subsystem remains visible in the manager and does not stop ordinary browsing.
  addonsReady.catch(() => announce());
  const controller = createBrowserPersonalController({ driver, store, addons, shell, dialog, getHostWindow, addonsReady });
  return {
    addons, addonsReady, synchronize,
    async perform(request) {
      if (disposed) throw new Error('The personal browser controls have closed.');
      if (storeError) throw new Error('Browser settings could not be read: ' + storeError.message);
      const result = await controller.perform(request);
      if (registrationError && request?.action === 'state') result.extensionError = registrationError;
      return result;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      driver.off('changed', synchronize); driver.off('tab-materialized', synchronize);
      addons.off('changed', announce); controller.dispose(); addons.dispose();
    },
  };
}
