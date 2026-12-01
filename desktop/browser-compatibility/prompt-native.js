// Chromium's isolated world retains the native prompt that Electron replaces in
// page scripts. Only a same-document detached DOM node crosses the two worlds.
(() => {
  const nativePrompt = window.prompt.bind(window);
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
    event.preventDefault();
  }, { once: true });
})();
