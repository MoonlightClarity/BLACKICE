import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import { BROWSER_TOOL } from '../lib/browser.mjs';
import { browserVisuallyHiddenCheckable } from '../desktop/browser-checkable-label.mjs';
import { selectAccessibilityCandidates } from '../desktop/browser-ax-tree.mjs';
import { selectLocatorMatch } from '../desktop/browser-locators.mjs';

const validateBrowserSchema = new Ajv({ strict: false, allErrors: true }).compile(BROWSER_TOOL.inputSchema);

test('browserVisuallyHiddenCheckable detects 0x0, 1x1 sr-only, and clipped checkable inputs', () => {
  const make = ({ width, height, clip = 'auto', clipPath = 'none', opacity = '1' }) => ({
    isConnected: true,
    tagName: 'INPUT',
    type: 'checkbox',
    getBoundingClientRect: () => ({ width, height }),
    ownerDocument: { defaultView: { getComputedStyle: () => ({ clip, clipPath, opacity }) } },
  });
  assert.equal(browserVisuallyHiddenCheckable(make({ width: 0, height: 0 })), true);
  assert.equal(browserVisuallyHiddenCheckable(make({ width: 1, height: 1 })), true);
  assert.equal(browserVisuallyHiddenCheckable(make({ width: 4, height: 4, clip: 'rect(0px, 0px, 0px, 0px)' })), true);
  assert.equal(browserVisuallyHiddenCheckable(make({ width: 16, height: 16 })), false);
});

test('selectAccessibilityCandidates prioritizes modals, focus, and editors over feed clutter', () => {
  const nodes = [
    { nodeId: '1', ignored: false, role: { value: 'RootWebArea' }, childIds: ['2', '3', '4'] },
    { nodeId: '2', ignored: false, parentId: '1', role: { value: 'button' }, name: { value: 'Nav home' }, backendDOMNodeId: 10 },
    { nodeId: '3', ignored: false, parentId: '1', role: { value: 'dialog' }, properties: [{ name: 'modal', value: { value: true } }], backendDOMNodeId: 11, childIds: ['5'] },
    { nodeId: '5', ignored: false, parentId: '3', role: { value: 'textbox' }, name: { value: 'Post body' }, properties: [{ name: 'focused', value: { value: true } }], backendDOMNodeId: 12 },
    { nodeId: '4', ignored: false, parentId: '1', role: { value: 'generic' }, backendDOMNodeId: 13 },
  ];
  const dialogOnly = selectAccessibilityCandidates(nodes, { scope: 'dialog' });
  assert.equal(dialogOnly[0].name, 'Post body');
  assert.ok(dialogOnly.every(item => item.withinDialog));
  assert.equal(selectAccessibilityCandidates(nodes).some(item => item.role === 'generic'), false);
});

test('selectLocatorMatch handles unique, nth, exact-tiebreak, missing, and ambiguous cases cleanly', () => {
  assert.equal(selectLocatorMatch([], {}).error.code, 'BROWSER_LOCATOR_NOT_FOUND');
  const candidates = [
    { ref: 'r1', name: 'Apply now quick', disabled: false, exactMatch: false },
    { ref: 'r2', name: 'Apply now', disabled: false, exactMatch: true },
  ];
  assert.equal(selectLocatorMatch(candidates, {}).match.ref, 'r2');
  const ambiguous = [
    { ref: 'r1', role: 'button', name: 'Apply', disabled: false, exactMatch: true },
    { ref: 'r2', role: 'button', name: 'Apply', disabled: false, exactMatch: true },
  ];
  assert.equal(selectLocatorMatch(ambiguous, {}).error.code, 'BROWSER_LOCATOR_AMBIGUOUS');
  assert.equal(selectLocatorMatch(ambiguous, { nth: 1 }).match.ref, 'r2');
});

test('browser tool schema validates view:ax, scope, locator, and Set-of-Marks screenshot/click branches', () => {
  assert.equal(validateBrowserSchema({ action: 'snapshot', tabId: 't1', view: 'ax', scope: 'dialog' }), true);
  assert.equal(validateBrowserSchema({ action: 'snapshot', tabId: 't1', locator: { role: 'textbox', within: 'dialog' } }), true);
  assert.equal(validateBrowserSchema({ action: 'click', tabId: 't1', observationMode: 'initial', locator: { role: 'button', name: 'Start a post', within: 'main' } }), true);
  assert.equal(validateBrowserSchema({ action: 'fill', tabId: 't1', observationMode: 'initial', locator: { placeholder: 'Search' }, text: 'hi' }), true);
  assert.equal(validateBrowserSchema({ action: 'screenshot', tabId: 't1', marks: true, scope: 'viewport' }), true);
  assert.equal(validateBrowserSchema({ action: 'click', tabId: 't1', observationMode: 'initial', mark: 3, expectedDocumentId: 't1:1', expectedUrl: 'https://example.test/' }), true);
  assert.equal(validateBrowserSchema({ action: 'click', tabId: 't1', observationMode: 'initial', ref: 'r1', mark: 3, expectedDocumentId: 't1:1', expectedUrl: 'https://example.test/' }), false);
});

test('contained Electron handles 1x1 sr-only checkboxes, >18k-node LinkedIn composer, AX tree, locator fill, and Set-of-Marks', {
  skip: process.platform !== 'win32' && process.env.RELAY_LIVE_BROWSER_QA !== '1' && 'Set RELAY_LIVE_BROWSER_QA=1 to run the native fixture outside Windows.',
  timeout: 90000,
}, async t => {
  const out = await mkdtemp(path.join(tmpdir(), 'blackice-spa-nav-'));
  t.after(() => rm(out, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const program = fileURLToPath(new URL('./browser-spa-navigation-native.cjs', import.meta.url));
  const child = spawn(createRequire(import.meta.url)('electron'), [program, out], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log = (log + chunk).slice(-5000); });
  const timer = setTimeout(() => child.kill(), 80000);
  const code = await new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); }).finally(() => clearTimeout(timer));
  const result = JSON.parse(await readFile(path.join(out, 'result.json'), 'utf8').catch(e => { throw new Error(e.message + '\n' + log); }));
  assert.equal(code, 0, result.error || log);
  assert.equal(result.checks.length, 6);
  t.diagnostic(JSON.stringify(result));
});
