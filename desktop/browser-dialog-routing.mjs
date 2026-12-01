// Electron's default -run-dialog listener opens an OS message box even on a hidden
// window. Chromium also reports the same dialog through the Page debugger domain.
export function routeContainedDialogs(contents, humanHasFocus, pageDomainEnabled) {
  const nativeListeners = contents.rawListeners('-run-dialog');
  for (const listener of nativeListeners) contents.removeListener('-run-dialog', listener);
  let current;
  // Electron's foreground handler silently cancels prompts. The BLACKICE form
  // answers those through Chromium; alert and confirm keep native foreground UI.
  const route = type => current ??= {human:type !== 'prompt' && humanHasFocus()};
  contents.on('-run-dialog', (event, reply) => {
    const dialog = route(event.dialogType);
    if (dialog.human && nativeListeners.length) {
      for (const listener of nativeListeners) listener.call(contents, event, (...args) => {
        if (current === dialog) current = undefined;
        reply(...args);
      });
    } else if (contents.debugger.isAttached() && (dialog.observed || pageDomainEnabled())) {
      // Keep the callback alive while Page.handleJavaScriptDialog owns the decision.
      dialog.reply = reply;
    } else {
      current = undefined;
      reply(false, '');
    }
  });
  contents.debugger.on('detach', () => {
    const pending = current;
    current = undefined;
    if (!contents.isDestroyed()) pending?.reply?.(false, '');
  });
  return {
    opensInForeground(type) {
      const dialog = route(type);
      dialog.observed = true;
      return dialog.human;
    },
    closed() {
      const human = current?.human;
      current = undefined;
      return human;
    },
  };
}
