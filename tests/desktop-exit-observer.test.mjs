import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startDesktopExitObserver } from '../lib/desktop-exit-observer.mjs';

const observer = new URL('../lib/desktop-exit-observer.mjs', import.meta.url).href;
const fixture = [
  "const { startDesktopExitObserver } = await import(process.argv[1]);",
  "const session = startDesktopExitObserver({ profileDir: process.argv[2], sessionId: process.argv[3], version: '2.40.126' });",
  "process.on('message', ({ clean, code }) => { if (clean && !session.markClean()) process.exit(9); process.exit(code); });",
].join('\n');

async function waitFor(read) {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    try { const result = await read(); if (result) return result; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await delay(35);
  }
  throw new Error('Timed out waiting for ' + read.toString());
}

const json = async file => JSON.parse(await readFile(file, 'utf8'));

async function profile(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'blackice-exit-observer-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 50 }));
  return dir;
}

async function primary(t, dir) {
  const id = randomUUID();
  const crashes = path.join(dir, 'crash-logs');
  const sessions = path.join(crashes, 'desktop-sessions');
  const child = spawn(process.execPath, ['--input-type=module', '-e', fixture, observer, dir, id], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const stopped = once(child, 'exit');
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await stopped; });
  const name = await waitFor(async () => (await readdir(sessions)).find(entry => entry.endsWith(id)));
  const directory = path.join(sessions, name);
  const ready = await waitFor(() => json(path.join(directory, 'watching.json')));
  assert.equal(ready.pid, child.pid);
  const report = path.join(crashes, 'main-exit-' + id + '.json');
  async function exit(clean, code) {
    child.send({ clean, code });
    await stopped;
    return waitFor(() => json(path.join(directory, 'exit.json')));
  }
  return { id, child, directory, report, exit };
}

test('disabled platforms and unavailable storage yield a safe handle', async t => {
  const dir = await profile(t);
  const errors = [];
  assert.equal(startDesktopExitObserver({ profileDir: dir, platform: 'linux', onError: error => errors.push(error) }).markClean(), false);
  await writeFile(path.join(dir, 'crash-logs'), 'directory unavailable');
  assert.equal(startDesktopExitObserver({ profileDir: dir, platform: 'win32', onError: error => errors.push(error) }).markClean(), false);
  assert.equal(errors.length, 1);
});

const windows = { skip: process.platform !== 'win32' };

test('detached observer records the exact Windows DWORD and replaces a provisional report', windows, async t => {
  const run = await primary(t, await profile(t));
  await writeFile(run.report, JSON.stringify({ status: 'unconfirmed' }));
  const observed = await run.exit(false, -1073741819);
  assert.equal(observed.exitCode, 3221225477);
  assert.equal(observed.exitCodeHex, '0xC0000005');
  assert.equal(observed.sessionId, run.id);
  assert.equal(observed.pid, run.child.pid);
  assert.equal(observed.status, 'observed');
  assert.equal(observed.cleanShutdownCompleted, false);
  assert.ok(Date.parse(observed.processStartedAt) <= Date.parse(observed.exitedAt));
  const published = await waitFor(async () => { const value = await json(run.report); return value.status === 'observed' && value; });
  assert.deepEqual(published, observed);
});

test('normal completed shutdown leaves no crash report; zero without completion is recorded', windows, async t => {
  const dir = await profile(t);
  const clean = await primary(t, dir);
  const normal = await clean.exit(true, 0);
  assert.equal(normal.cleanShutdownCompleted, true);
  assert.equal(normal.exitCode, 0);
  await assert.rejects(readFile(clean.report), { code: 'ENOENT' });
  const abrupt = await primary(t, dir);
  await abrupt.exit(false, 0);
  const reported = await waitFor(() => json(abrupt.report));
  assert.equal(reported.exitCode, 0);
  assert.equal(reported.cleanShutdownCompleted, false);
});

test('a new primary handles a reused PID, a late clean marker and bounded retention', windows, async t => {
  const dir = await profile(t);
  const crashes = path.join(dir, 'crash-logs');
  const sessions = path.join(crashes, 'desktop-sessions');
  await mkdir(sessions, { recursive: true });
  const id = randomUUID();
  const timestamp = Date.now() - 2000;
  const unknown = path.join(sessions, timestamp + '-' + id);
  await mkdir(unknown);
  await writeFile(path.join(unknown, 'started.json'), JSON.stringify({ schema: 1, sessionId: id, pid: process.pid, version: '2.40.126', startedAt: new Date(timestamp).toISOString() }));
  for (let i = 0; i < 34; i++) {
    await mkdir(path.join(sessions, (timestamp - 5000 - i) + '-' + randomUUID()));
    await writeFile(path.join(crashes, 'main-exit-' + randomUUID() + '.json'), '{}');
  }
  const unrelated = path.join(crashes, 'other-diagnostics.json');
  await writeFile(unrelated, '{}');
  const current = await primary(t, dir);
  const gap = await waitFor(() => json(path.join(crashes, 'main-exit-' + id + '.json')));
  assert.equal(gap.status, 'unconfirmed');
  assert.equal(gap.exitCode, null);
  assert.equal(gap.exitedAt, undefined);
  await waitFor(async () => (await readdir(sessions)).length === 16 && (await readdir(crashes)).filter(name => name.startsWith('main-exit-')).length === 31);
  assert.deepEqual(await json(unrelated), {});
  await current.exit(true, 0);
  await writeFile(path.join(unknown, 'clean.json'), JSON.stringify({ at: new Date().toISOString() }));
  const next = await primary(t, dir);
  await waitFor(async () => !(await readdir(crashes)).includes('main-exit-' + id + '.json'));
  await next.exit(true, 0);
});

test('an unavailable native target records the failure and still permits clean completion', windows, async t => {
  const dir = await profile(t);
  const sessionId = randomUUID();
  const warnings = [];
  const session = startDesktopExitObserver({ profileDir: dir, sessionId, pid: 2147483647,
    onError: error => warnings.push(error) });
  await waitFor(() => warnings.length);
  const sessions = path.join(dir, 'crash-logs', 'desktop-sessions');
  const directory = path.join(sessions, (await readdir(sessions))[0]);
  assert.equal((await json(path.join(directory, 'observer-error.json'))).reason, 'observer_failed');
  assert.equal(session.markClean(), true);
  assert.equal(session.markClean(), true);
  assert.ok(Date.parse((await json(path.join(directory, 'clean.json'))).at));
});

test('the witness survives forced termination of the disposable desktop process', windows, async t => {
  const run = await primary(t, await profile(t));
  assert.equal(run.child.kill(), true);
  const report = await waitFor(() => json(run.report));
  assert.equal(report.pid, run.child.pid);
  assert.equal(report.status, 'observed');
  assert.equal(report.cleanShutdownCompleted, false);
  assert.equal(typeof report.exitCode, 'number');
  assert.match(report.exitCodeHex, /^0x[0-9A-F]{8}$/);
});
