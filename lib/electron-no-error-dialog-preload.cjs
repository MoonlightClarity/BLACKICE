'use strict';
// Prevent Electron main processes spawned by non-interactive workspace commands
// from opening a blocking native "A JavaScript error occurred in the main process"
// dialog on uncaught exceptions. No-op in ordinary Node.js or renderer processes.
if (process.versions && process.versions.electron && process.type === 'browser') {
  const isElectronDefaultDialogListener = fn => {
    try {
      const src = Function.prototype.toString.call(fn);
      return src.includes('showErrorBox') && src.includes('A JavaScript error occurred in the main process');
    } catch {
      return false;
    }
  };
  const onUncaught = error => {
    if (process.listeners('uncaughtException').some(fn => fn !== onUncaught && !isElectronDefaultDialogListener(fn))) return;
    const message = error && typeof error.stack === 'string' ? error.stack : String(error);
    try { process.stderr.write(`Uncaught Exception:\n${message}\n`); } catch {}
    process.exit(1);
  };
  process.on('uncaughtException', onUncaught);
}
