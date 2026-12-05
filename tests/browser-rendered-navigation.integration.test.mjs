import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('navigation returns late-rendered evidence on the same document and bounds the empty-page wait', {
  skip: process.env.RELAY_LIVE_BROWSER_QA !== '1' && 'Set RELAY_LIVE_BROWSER_QA=1 for the native browser fixture.',
  timeout: 35000,
}, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'blackice-rendered-navigation-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const fixture = fileURLToPath(new URL('./fixtures/browser-rendered-navigation.mjs', import.meta.url));
  const child = spawn(createRequire(import.meta.url)('electron'), [fixture, '--fixture-data=' + directory], {
    env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let diagnostic = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { diagnostic = (diagnostic + data).slice(-3000); });
  const timer = setTimeout(() => child.kill(), 25000);
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', resolve);
  }).finally(() => clearTimeout(timer));
  const result = JSON.parse(await readFile(path.join(directory, 'result.json'), 'utf8').catch(error => { throw Error(diagnostic || error.message); }));
  assert.equal(code, 0, result.error);
  assert.match(result.fast, /Ready now/);
  assert.equal(result.captures['/fast'].length, 1);
  assert.equal(result.captures['/delayed'][0].observation, 'no-content-observed');
  assert.match(result.late, /Verified station record/);
  assert.equal(result.sameDocument, true);
  assert.match(result.delayed, /Verified station record/, JSON.stringify(result));
  assert.equal(result.requests['/delayed'], 1);
  assert.equal(result.requests['/payload'], 1);
  assert.equal(result.requests['/empty'], 1);
  assert.deepEqual(result.changed, { unsettled: true, frameCount: 0 });
  assert.equal(result.requests['/redirect'], 1);
  assert.equal(result.requests['/replacement'], 1);
  assert.equal(result.empty.observation, 'no-content-observed');
  assert.match(result.empty.hint, /same tab/);
  assert.ok(result.emptyMs < 6000, JSON.stringify(result));
});
