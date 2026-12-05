import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { browserCheckableLabel } from '../desktop/browser-checkable-label.mjs';

function fixture(type = 'checkbox') {
  const root = {}, attributes = { pointerEvents: 'auto', visibility: 'visible', display: 'block' };
  const ownerDocument = { defaultView: { getComputedStyle: () => attributes } };
  const input = { tagName: 'INPUT', type, ownerDocument, isConnected: true, matches: () => false, closest: () => null, getRootNode: () => root };
  const label = { tagName: 'LABEL', control: input, isConnected: true, getRootNode: () => root, closest: () => null,
    checkVisibility: () => true, getBoundingClientRect: () => ({width: 200, height: 32}),
    contains: node => node === label || node.parentElement === label };
  input.labels = [label];
  return { input, label };
}

test('only one visible label associated with the exact checkbox or radio supplies its geometry', () => {
  const { input, label } = fixture('radio');
  assert.equal(browserCheckableLabel(input), label);
  input.labels.push({ ...label });
  assert.equal(browserCheckableLabel(input), null);
  input.labels.pop();
  label.control = { ...input };
  assert.equal(browserCheckableLabel(input), null);
});

test('hidden labels, disabled controls and non-checkable input types gain no label target', () => {
  const { input, label } = fixture();
  label.checkVisibility = () => false;
  assert.equal(browserCheckableLabel(input), null);
  label.checkVisibility = () => true;
  input.matches = () => true;
  assert.equal(browserCheckableLabel(input), null);
  input.matches = () => false;
  input.type = 'text';
  assert.equal(browserCheckableLabel(input), null);
});

test('nested links, independently focusable children and unrelated coverers cannot validate as a label hit', () => {
  const { input, label } = fixture();
  const text = { isConnected: true, parentElement: label, matches: () => false };
  assert.equal(browserCheckableLabel(input, text), label);
  assert.equal(browserCheckableLabel(input, { ...text, matches: selector => selector.includes('a, button') }), null);
  assert.equal(browserCheckableLabel(input, { ...text, matches: selector => selector.includes('[tabindex]') }), null);
  assert.equal(browserCheckableLabel(input, { ...text, parentElement: {} }), null);
});

test('contained Electron snapshot and trusted pointer activate only the exact label-backed checkable', {
  skip: process.platform !== 'win32' && process.env.RELAY_LIVE_BROWSER_QA !== '1' && 'Set RELAY_LIVE_BROWSER_QA=1 to run the native fixture outside Windows.',
  timeout: 90000,
}, async t => {
  const out = await mkdtemp(path.join(tmpdir(), 'blackice-checkable-'));
  t.after(() => rm(out, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const program = fileURLToPath(new URL('./browser-checkable-label-native.cjs', import.meta.url));
  const child = spawn(createRequire(import.meta.url)('electron'), [program, out], { env, windowsHide: true, stdio: ['ignore','pipe','pipe'] });
  let log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log = (log + chunk).slice(-5000); });
  const timer = setTimeout(() => child.kill(), 78000);
  const code = await new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); }).finally(() => clearTimeout(timer));
  const result = JSON.parse(await readFile(path.join(out, 'result.json'), 'utf8').catch(e => { throw new Error(e.message + '\n' + log); }));
  assert.equal(code, 0, result.error || log);
  assert.equal(result.checks.length, 5);
  t.diagnostic(JSON.stringify(result));
});
