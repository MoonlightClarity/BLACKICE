import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PRELOAD_PATH = fileURLToPath(new URL('./electron-no-error-dialog-preload.cjs', import.meta.url));
let preloadAvailable;

function formatRequireFlag(preloadPath) {
  const normalized = String(preloadPath || '');
  if (!normalized) return '';
  if (/[\s"]/.test(normalized)) {
    return `--require="${normalized.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return `--require=${normalized}`;
}

export function applyElectronNoDialogEnv(env, { preloadPath = PRELOAD_PATH, checkExists = true } = {}) {
  if (!env || typeof env !== 'object') return env;
  if (checkExists) {
    if (preloadPath === PRELOAD_PATH) {
      if (preloadAvailable === undefined) preloadAvailable = existsSync(PRELOAD_PATH);
      if (!preloadAvailable) return env;
    } else if (!existsSync(preloadPath)) {
      return env;
    }
  }
  const flag = formatRequireFlag(preloadPath);
  if (!flag) return env;
  const existingKey = Object.keys(env).find(key => key.toUpperCase() === 'NODE_OPTIONS');
  const targetKey = existingKey || 'NODE_OPTIONS';
  const current = typeof env[targetKey] === 'string' ? env[targetKey].trim() : '';
  if (current.includes('electron-no-error-dialog-preload.cjs')) return env;
  env[targetKey] = current ? `${current} ${flag}` : flag;
  return env;
}

export { PRELOAD_PATH as ELECTRON_NO_DIALOG_PRELOAD_PATH };
