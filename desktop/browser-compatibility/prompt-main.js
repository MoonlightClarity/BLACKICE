// Keep the modal synchronous and window.close scoped to this WebContents using a
// private, detached event target. FocusEvent's relatedTarget refers to a DOM node
// in both worlds without sharing JS objects.
(() => {
  const port = document.createElement('span');
  const connect = new FocusEvent('blackice-connect-prompt', { relatedTarget: port, cancelable: true });
  if (document.dispatchEvent(connect)) return;

  const create = document.createElement.bind(document);
  const dispatch = EventTarget.prototype.dispatchEvent;
  const get = Element.prototype.getAttribute;
  const set = Element.prototype.setAttribute;
  const PromptEvent = FocusEvent;
  const CloseEvent = Event;
  window.prompt = function prompt(message = '', initial = '') {
    const fields = create('span');
    set.call(fields, 'message', `${message}`);
    set.call(fields, 'initial', `${initial}`);
    const request = new PromptEvent('prompt', { relatedTarget: fields, cancelable: true });
    if (dispatch.call(port, request)) throw new Error('The browser could not open this prompt.');
    return get.call(fields, 'answer');
  };
  // Electron's unsandboxed renderer replaces page-world window.close() with
  // BrowserWindow.close(), which closes the containing BLACKICE shell window
  // instead of the contained WebContentsView. Delegate to Chromium's native
  // isolated-world window.close() so only this tab closes.
  window.close = function close() {
    if (this !== undefined && this !== null && this !== window) return;
    dispatch.call(port, new CloseEvent('close', { cancelable: true }));
  };
})();
