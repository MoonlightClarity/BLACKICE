import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const moduleFile = fileURLToPath(import.meta.url);
const script = fileURLToPath(new URL('./desktop-exit-observer.ps1', import.meta.url));
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const runName = new RegExp('^\\d{13}-(' + uuid + ')$');
const reportName = new RegExp('^main-exit-' + uuid + '\\.json$');
const sessionLimit = 16;
const reportLimit = 32;

function writeMarker(file, value) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx', flush: true });
    renameSync(temporary, file);
  } finally { rmSync(temporary, { force: true }); }
}

async function readOptional(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function writeReport(file, data, exclusive) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx', flush: true });
    if (!exclusive) { await fs.rename(temp, file); return; }
    // A delayed Windows observer always takes precedence over a missing-evidence report.
    try { await fs.link(temp, file); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  } finally { await fs.rm(temp, { force: true }); }
}

async function applyExit(report, exit) {
  if (exit.cleanShutdownCompleted && exit.exitCode === 0) {
    await fs.rm(report, { force: true });
  } else {
    const published = await readOptional(report);
    if (published?.status !== 'observed') await writeReport(report, exit, false);
  }
}

async function reconcileRun(crashes, directory, sessionId) {
  const report = path.join(crashes, 'main-exit-' + sessionId + '.json');
  const exitFile = path.join(directory, 'exit.json');
  const exit = await readOptional(exitFile);
  if (exit) { await applyExit(report, exit); return; }
  const started = await readOptional(path.join(directory, 'started.json'));
  if (!started || started.sessionId !== sessionId || !Number.isSafeInteger(started.pid) || started.pid <= 0) return;
  const cleanFile = path.join(directory, 'clean.json');
  if (await readOptional(cleanFile)) {
    if ((await readOptional(report))?.status === 'unconfirmed') {
      await fs.rm(report, { force: true });
      const lateExit = await readOptional(exitFile);
      if (lateExit) await applyExit(report, lateExit);
    }
    return;
  }
  // Owning the primary lock establishes a new run even when Windows has reused the PID.
  await writeReport(report, {
    ...started, kind: 'desktop_main_exit', status: 'unconfirmed', detectedAt: new Date().toISOString(),
    reason: 'missing_exit_evidence', exitCode: null, exitCodeHex: null,
  }, true);
  // The old process may have exited milliseconds before the replacement starts.
  const lateExit = await readOptional(exitFile);
  if (lateExit) await applyExit(report, lateExit);
}

async function reconcile(crashes, current, onError) {
  const sessions = path.join(crashes, 'desktop-sessions');
  const names = (await fs.readdir(sessions, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && runName.test(entry.name) && entry.name !== current)
    .map(entry => entry.name).sort().reverse();
  for (const [index, name] of names.entries()) {
    const directory = path.join(sessions, name);
    try {
      if (index < sessionLimit - 1) await reconcileRun(crashes, directory, runName.exec(name)[1]);
      else await fs.rm(directory, { recursive: true, force: true });
    } catch (error) { onError(error); }
  }
  const reports = (await fs.readdir(crashes, { withFileTypes: true })).filter(entry => entry.isFile() && reportName.test(entry.name));
  if (reports.length < reportLimit) return;
  const ordered = await Promise.all(reports.map(async entry => {
    const file = path.join(crashes, entry.name);
    return { file, time: (await fs.stat(file)).mtimeMs };
  }));
  ordered.sort((a, b) => b.time - a.time);
  // Reserve one slot for the current primary's observer, which can outlive this process.
  for (const { file } of ordered.slice(reportLimit - 1)) await fs.rm(file, { force: true });
}

/** Call after acquiring the primary lock; markClean only after shutdown has completed. */
export function startDesktopExitObserver({ profileDir, version, sessionId = randomUUID(), pid = process.pid,
  platform = process.platform, onError = error => console.warn('Desktop exit observer:', error.message) }) {
  const inactive = { sessionId, markClean: () => false };
  if (platform !== 'win32') return inactive;
  try {
    if (!path.isAbsolute(profileDir) || !new RegExp('^' + uuid + '$').test(sessionId) || !Number.isSafeInteger(pid) || pid < 1)
      throw new Error('Invalid desktop exit observer identity.');
    const crashes = path.join(profileDir, 'crash-logs');
    const started = new Date();
    const name = String(started.getTime()) + '-' + sessionId;
    const directory = path.join(crashes, 'desktop-sessions', name);
    mkdirSync(path.dirname(directory), { recursive: true, mode: 0o700 });
    mkdirSync(directory, { mode: 0o700 });
    const marker = { schema: 1, sessionId, pid, version: /^\d+\.\d+\.\d+$/.test(version) ? version : 'unknown', startedAt: started.toISOString() };
    writeMarker(path.join(directory, 'started.json'), marker);
    const markClean = () => {
      try {
        const file = path.join(directory, 'clean.json');
        if (!existsSync(file)) writeMarker(file, { at: new Date().toISOString() });
        return true;
      } catch (error) { onError(error); return false; }
    };
    const observerError = error => {
      const file = path.join(directory, 'observer-error.json');
      try {
        if (!existsSync(file)) writeMarker(file, { at: new Date().toISOString(), reason: 'observer_unavailable' });
      } catch (storageError) { onError(storageError); }
      onError(error);
    };
    void reconcile(crashes, name, onError).catch(onError);
    try {
      // Windows PowerShell silently exits without a console when launched directly with DETACHED_PROCESS.
      // The detached node-mode bootstrap gives it a hidden console and survives the primary's Windows job.
      const child = spawn(process.execPath, [moduleFile, '--watch-primary', directory], {
        detached: true, windowsHide: true, stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      });
      child.once('error', observerError);
      child.once('exit', () => {
        if (!existsSync(path.join(directory, 'exit.json')))
          observerError(new Error('Windows desktop exit observation stopped before an exit was recorded.'));
      });
      child.unref();
    } catch (error) { observerError(error); }
    return { sessionId, markClean };
  } catch (error) { onError(error); return inactive; }
}

if (process.platform === 'win32' && process.argv[1] && path.resolve(process.argv[1]) === moduleFile && process.argv[2] === '--watch-primary') {
  const exe = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    script, '-SessionDirectory', process.argv[3]], { windowsHide: true, stdio: 'ignore' });
  process.exitCode = result.status ?? 1;
}
