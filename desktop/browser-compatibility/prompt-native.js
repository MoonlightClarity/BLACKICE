// Chromium's isolated world retains the native prompt and window.close that Electron
// replaces in unsandboxed page scripts (where window.close targets the host
// BrowserWindow). Only a same-document detached DOM node crosses the two worlds.
(() => {
  const nativePrompt = window.prompt.bind(window);
  const nativeClose = window.close.bind(window);
  document.addEventListener('blackice-connect-prompt', event => {
    const port = event.relatedTarget;
    if (!(port instanceof HTMLSpanElement) || port.ownerDocument !== document) return;
    port.addEventListener('prompt', request => {
      const fields = request.relatedTarget;
      if (!(fields instanceof HTMLSpanElement) || fields.ownerDocument !== document) return;
      const answer = nativePrompt(fields.getAttribute('message'), fields.getAttribute('initial'));
      if (answer !== null) fields.setAttribute('answer', answer);
      request.preventDefault();
    });
    port.addEventListener('close', request => {
      request.preventDefault();
      nativeClose();
    });
    event.preventDefault();
  }, { once: true });
})();
