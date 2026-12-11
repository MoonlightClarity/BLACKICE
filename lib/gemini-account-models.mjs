import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Locate the Google Antigravity CLI executable on Windows or POSIX systems. */
export async function antigravityExecutable() {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const installed = path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe');
    try { await access(installed); return installed; } catch (cause) { if (cause.code !== 'ENOENT') throw cause; }
  }
  return process.platform === 'win32' ? 'agy.exe' : 'agy';
}

/** Parse tab-delimited `<id>\t<name>` lines emitted by `agy models`. */
export function parseAntigravityModels(stdout) {
  const rows = String(stdout || '').split(/\r?\n/).map(line => line.trimEnd()).filter(Boolean);
  const models = [];
  for (const row of rows) {
    if (!row.includes('\t')) {
      // `agy models` may emit a leading status line such as "Fetching available models...".
      if (/^(?:fetching|loading)\b/i.test(row.trim()) && !models.length) continue;
      throw Error('Unexpected Antigravity model list format.');
    }
    const [id, name, extra] = row.split('\t');
    if (!id?.trim() || !name?.trim() || extra !== undefined) {
      throw Error('Unexpected Antigravity model list format.');
    }
    models.push({ id: id.trim(), name: name.trim() });
  }
  if (!models.length) throw Error('Antigravity returned no model choices.');
  return models;
}

/** Discover available models from the local Google Antigravity (`agy`) CLI. */
export async function googleAccountCatalog({ exec = execFileAsync } = {}) {
  const candidates = process.platform === 'win32' && process.env.LOCALAPPDATA
    ? [path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe'), 'agy.exe']
    : ['agy'];
  const seen = new Set();
  for (const executable of candidates) {
    if (seen.has(executable)) continue;
    seen.add(executable);
    let stdout;
    try {
      ({ stdout } = await exec(executable, ['models'], {
        cwd: tmpdir(), timeout: 25_000, maxBuffer: 1024 * 1024, windowsHide: true,
      }));
    } catch (cause) {
      if (cause.code === 'ENOENT') continue;
      throw Object.assign(
        Error('Antigravity model lookup failed. Run `agy models` and check your Google sign-in.'),
        { code: 'PROVIDER_UNAVAILABLE' },
      );
    }
    const models = parseAntigravityModels(stdout);
    return { source: 'Google Antigravity', models };
  }
  throw Object.assign(
    Error('Install Google Antigravity CLI (agy) and sign in with Google to load account models.'),
    { code: 'PROVIDER_UNAVAILABLE' },
  );
}
