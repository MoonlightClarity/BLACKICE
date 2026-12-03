const { contextBridge, ipcRenderer } = require('electron');
// Chrome controls for this one main-process-bound conversation. No caller
// supplied owner identity, arbitrary IPC, filesystem or OS automation.
contextBridge.exposeInMainWorld('conversationBrowser', Object.freeze({
  request: value => ipcRenderer.invoke('relay:conversation-browser', value),
  onShortcut: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, action) => {
      if (['address', 'new-tab', 'close-tab', 'reload', 'back', 'forward', 'next-tab', 'previous-tab'].includes(action)) callback(action);
    };
    ipcRenderer.on('relay:conversation-browser-shortcut', listener);
    return () => ipcRenderer.removeListener('relay:conversation-browser-shortcut', listener);
  },
  onChanged: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = () => callback();
    ipcRenderer.on('relay:conversation-browser-updated', listener);
    return () => ipcRenderer.removeListener('relay:conversation-browser-updated', listener);
  },
}));
