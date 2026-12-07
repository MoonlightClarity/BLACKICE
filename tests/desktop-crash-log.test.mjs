import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { createDesktopCrashLog } from '../lib/desktop-crash-log.mjs';
import { DiagnosticsStore } from '../lib/diagnostics.mjs';
import { StorageManager } from '../lib/storage-management.mjs';
import { electronExitReceipt } from '../desktop/electron-exit-diagnostics.mjs';

const sessionId = '08deb96e-c739-4786-9178-142c2aad44c6';

function fixture(t) {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blackice-crash-log-'));
  t.after(() => fs.rmSync(profileDir, { recursive: true, force: true }));
  const directory = path.join(profileDir, 'crash-logs');
  const settings = { profileDir, version: '2.40.126', sessionId };
  const records = () => fs.readdirSync(directory).filter(name => name.startsWith('event-') && name.endsWith('.json'))
    .map(name => JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8')));
  return { profileDir, directory, settings, records, log: createDesktopCrashLog(settings) };
}

test('fatal JavaScript error and source frames survive immediate process exit; the support export omits them', async t => {
  const { settings, profileDir, records, directory } = fixture(t);
  const module = new URL('../lib/desktop-crash-log.mjs', import.meta.url);
  const script = [
    'import {createDesktopCrashLog} from ' + JSON.stringify(module.href),
    'const log = createDesktopCrashLog(' + JSON.stringify(settings) + ')',
    'const cause = Error("Cannot restore selected widget")',
    'cause.code = "WIDGET_FAILED"',
    'log.recordFatal("uncaught_exception", cause)',
    'process.exit(4)',
  ].join(';\n');
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.equal(child.status, 4, child.stderr);
  const [entry] = records();
  assert.equal(entry.pid, child.pid);
  assert.equal(entry.event, 'uncaught_exception');
  assert.equal(entry.processType, 'main');
  assert.equal(entry.sessionId, sessionId);
  assert.equal(entry.version, settings.version);
  assert.ok(Number.isFinite(Date.parse(entry.at)));
  assert.equal(entry.error.message, 'Cannot restore selected widget');
  assert.equal(entry.error.code, 'WIDGET_FAILED');
  assert.match(entry.error.stack, /at .*:\d+:\d+/);
  assert.equal(fs.readdirSync(directory).length, 1);
  const exported = await new DiagnosticsStore({ dataDir: profileDir, version: settings.version }).snapshot();
  assert.doesNotMatch(JSON.stringify(exported), /selected widget|WIDGET_FAILED/);
});

test('private records retain source locations and redact common credentials from the original message and stack', t => {
  const { log, records } = fixture(t);
  const cause = Error('Failed widget lookup; password="p ass" api_key=example-api-key Authorization: Bearer secret-token');
  cause.stack += '\n    at lookup (https://user:u-pw@example.org/widget.js?secret=an-arg:3:4)\nCookie: id=cookie-value\n    at start (desktop.mjs:22:7)';
  assert.equal(log.recordFatal('unhandled_rejection', cause), true);
  const [entry] = records();
  assert.match(entry.error.message, /Failed widget lookup/);
  assert.match(entry.error.stack, /desktop.mjs:22:7/);
  assert.doesNotMatch(JSON.stringify(entry), /p ass|example-api-key|secret-token|u-pw|an-arg|cookie-value/);
});

test('abnormal child loss stores structured native details while clean exits create no records', t => {
  const { log, records, directory } = fixture(t);
  assert.equal(log.recordProcessGone(electronExitReceipt('renderer', { reason: 'clean-exit', exitCode: 0 }, 5)), false);
  assert.equal(fs.existsSync(directory), false);
  assert.equal(log.recordProcessGone(electronExitReceipt('renderer', { reason: 'crashed', exitCode: -1073741819 }, 5)), true);
  assert.equal(log.recordProcessGone({ processType: 'GPU', reason: 'oom', exitCode: 9, name: 'private-child-description' }), true);
  const rows = records();
  assert.equal(rows.length, 2);
  const renderer = rows.find(row => row.processType === 'renderer');
  assert.equal(renderer.reason, 'crashed');
  assert.equal(renderer.exitCode, -1073741819);
  assert.equal(renderer.webContentsId, 5);
  assert.equal(renderer.event, 'process_gone');
  assert.equal(rows.find(row => row.processType === 'GPU').reason, 'oom');
  assert.doesNotMatch(JSON.stringify(rows), /private-child-description/);
});

test('thrown primitives, unusual objects and reentrant getters cannot recursively create crash records', t => {
  const { log, records } = fixture(t);
  assert.equal(log.recordFatal('start_failed', 'Cannot initialize profile'), true);
  assert.equal(log.recordFatal('shutdown_failed', null), true);
  const odd = { get message() { throw Error('getter failed'); }, get stack() { log.recordFatal('shutdown_failed', 'secondary getter error'); }, toString() { throw Error('cannot stringify'); } };
  assert.equal(log.recordFatal('shutdown_timeout', odd), true);
  assert.equal(log.recordFatal('unsupported_event', 'unused'), false);
  const rows = records();
  assert.equal(rows.length, 3);
  assert.equal(rows.find(row => row.event === 'start_failed').error.message, 'Cannot initialize profile');
  assert.equal(rows.find(row => row.event === 'shutdown_failed').error.message, 'null');
  assert.equal(rows.find(row => row.event === 'shutdown_timeout').error.message, 'Thrown value of type object');
});

test('retention caps crash files and error text without deleting observer records', t => {
  const { log, directory, records } = fixture(t);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'observer-session.json'), '{}');
  const oversized = { message: 'x'.repeat(35000), stack: 's'.repeat(60000) };
  for (let i = 0; i < 36; i++) assert.equal(log.recordFatal('unhandled_rejection', oversized), true);
  const rows = records();
  assert.equal(rows.length, 32);
  assert.equal(rows[0].error.message.length, 4096);
  assert.equal(rows[0].error.stack.length, 16384);
  assert.ok(fs.existsSync(path.join(directory, 'observer-session.json')));
  if (process.platform !== 'win32') {
    for (const name of fs.readdirSync(directory).filter(name => name.startsWith('event-')))
      assert.equal(fs.statSync(path.join(directory, name)).mode & 0o077, 0);
  }
});

test('an unavailable destination does not throw or prevent later writes after repair', t => {
  const { profileDir, log, records } = fixture(t);
  const obstacle = path.join(profileDir, 'crash-logs');
  fs.writeFileSync(obstacle, 'existing file');
  assert.equal(log.recordFatal('uncaught_exception', Error('first')), false);
  fs.unlinkSync(obstacle);
  assert.equal(log.recordFatal('uncaught_exception', Error('second')), true);
  assert.equal(records()[0].error.message, 'second');
});

test('startup temporary-data cleanup preserves the crash report', async t => {
  const { log, profileDir, records } = fixture(t);
  const manager = new StorageManager({ dataDir: path.join(profileDir, 'data') });
  const temporary = path.join(profileDir, 'diagnostics');
  fs.mkdirSync(temporary);
  fs.writeFileSync(path.join(temporary, 'temporary.txt'), 'fixture');
  assert.equal(log.recordFatal('uncaught_exception', Error('survived cleanup')), true);
  await manager.configurePolicy({ autoClearTemporaryOnStartup: true });
  const cleanup = await manager.applyAtStartup();
  assert.deepEqual(cleanup.categories, ['temporary']);
  assert.equal(fs.existsSync(temporary), false);
  assert.equal(records()[0].error.message, 'survived cleanup');
});

test('already published crash records remain successful when old files cannot be pruned', t => {
  const { log, directory, records } = fixture(t);
  const stalePartial = path.join(directory, 'event-1600000000000-08deb96e-c739-4786-9178-142c2aad44c6.json.partial');
  // A directory with the old partial file name causes nonrecursive pruning to fail on every platform.
  fs.mkdirSync(stalePartial, { recursive: true });
  assert.equal(log.recordFatal('uncaught_exception', Error('persisted')), true);
  assert.equal(records()[0].error.message, 'persisted');
  assert.equal(fs.statSync(stalePartial).isDirectory(), true);
});
