import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { browserControlRole } from '../desktop/browser-control-identity.mjs';

test('only text targets with a handler or a local pointer affordance gain a click reference', () => {
  const shown = { cursor:'pointer', pointerEvents:'auto' }, plain = { cursor:'auto' };
  function paragraph(changes = {}) {
    return { tagName:'P', textContent:'Close', getAttribute:() => '', closest:() => null, childElementCount:0,
      ownerDocument:{ defaultView:{ getComputedStyle:el => el.style } }, style:plain, parentElement:{ style:plain }, ...changes };
  }
  assert.equal(browserControlRole(paragraph()), '');
  assert.equal(browserControlRole(paragraph({ onclick:() => {} })), 'clickable');
  assert.equal(browserControlRole(paragraph({ style:shown })), 'clickable');
  assert.equal(browserControlRole(paragraph({ style:shown, parentElement:{style:shown} })), '');
  assert.equal(browserControlRole(paragraph({ style:shown, closest:() => ({tagName:'BUTTON'}) })), '');
  assert.equal(browserControlRole(paragraph({ style:{cursor:'pointer', pointerEvents:'none'} })), '');
  assert.equal(browserControlRole(paragraph({ tagName:'DIV', childElementCount:12, onclick:() => {} })), '');
});

test('native snapshot and read expose a delegated modal action that dismisses on a guarded click',
  { skip:process.env.RELAY_LIVE_BROWSER_QA !== '1', timeout:45000 }, async t => {
    const directory = await mkdtemp(path.join(tmpdir(), 'blackice-clickable-paragraph-'));
    t.after(() => rm(directory, { recursive:true, force:true, maxRetries:6, retryDelay:100 }));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const exe = process.env.BLACKICE_QA_ELECTRON || createRequire(import.meta.url)('electron');
    const entry = fileURLToPath(new URL('./fixtures/browser-clickable-paragraph-native.mjs', import.meta.url));
    const child = spawn(exe, [entry, '--fixture-data=' + directory], { env, windowsHide:true, stdio:'ignore' });
    const timer = setTimeout(() => child.kill(), 35000);
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); })
      .finally(() => clearTimeout(timer));
    const result = JSON.parse(await readFile(path.join(directory, 'result.json'), 'utf8'));
    assert.equal(code, 0, JSON.stringify(result));
    assert.equal(result.ok, true);
  });
