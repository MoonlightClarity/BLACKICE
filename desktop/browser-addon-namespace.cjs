'use strict';

const { contextBridge } = require('electron');

function alignExtensionNamespace() {
  const chrome = globalThis.chrome;
  if (!chrome?.runtime?.id || !globalThis.browser || globalThis.browser === chrome) return;
  // Chromium exposes a separate browser object. Use the same APIs the pinned
  // extension runtime has already installed on chrome, without emulating any.
  Object.defineProperty(globalThis, 'browser', { value: chrome, configurable: true, writable: true });
}

// Session preloads also run in ordinary web contexts; never change their globals.
if (process.type === 'service-worker' || globalThis.location?.protocol === 'chrome-extension:') {
  if (process.contextIsolated) contextBridge.executeInMainWorld({ func: alignExtensionNamespace });
  else alignExtensionNamespace();
}
