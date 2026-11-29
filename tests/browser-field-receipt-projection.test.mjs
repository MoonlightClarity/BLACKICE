import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BrowserWorkspace, createBrowserToolHandler } from '../lib/browser.mjs';
import { TaskExternalContextStore } from '../lib/task-external-context.mjs';

const owner = { taskId: 'field-projection-task', runId: 'field-projection-run', nodeId: 'agent' };
const parsed = result => JSON.parse(result.contentItems[0].text);
const call = (tabId, action, extra = {}) => ({
  name: 'relay_browser',
  arguments: { browser: 'relay', tabId, action, ...extra },
});

async function fixture(t, action) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'blackice-field-projection-'));
  const calls = [];
  const url = tabId => 'https://example.test/' + tabId;
  const driver = {
    status: () => ({
      available: true, contained: true, activeTab: 'one',
      tabs: ['one', 'two'].map(tabId => ({ tabId, url: url(tabId), contained: true, owner })),
    }),
    perform: async args => {
      calls.push(args);
      const field = {
        ref: 'field', name: 'Observed field', role: action === 'fill' ? 'textbox' : 'combobox',
        tag: action === 'fill' ? 'input' : 'select', value: args.text ?? args.value ?? '',
      };
      return {
        tabId: args.tabId, url: url(args.tabId), documentId: args.tabId + ':1',
        ...(args.action === 'fill' ? { receipt: { filled: true, characters: args.text.length, input: 'browser' } } :
          args.action === 'select' ? { receipt: { selected: args.value, input: 'browser' } } : {}),
        frames: [{ frame: 'main', observation: 'content-observed', elements: [field], text: 'Other observed page content. '.repeat(250) }],
      };
    },
  };
  const browser = new BrowserWorkspace({ driver });
  t.after(async () => {
    await browser.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  return {
    calls, archive: new TaskExternalContextStore({ dataDir, taskId: owner.taskId, compactFieldEdits: true }),
    handler: createBrowserToolHandler({ browser, owner }),
  };
}

async function edit(f, action) {
  const before = parsed(await f.handler(call('one', 'snapshot')));
  const request = call('one', action, {
    ref: 'field', expectedUrl: before.url, expectedDocumentId: before.documentId,
    observationReceipt: before.observationReceipt,
    ...(action === 'fill' ? { text: 'First answer' } : { value: 'first-option' }),
  });
  const original = await f.handler(request);
  assert.equal(original.success, true);
  const compact = parsed(await f.archive.archiveResult(request, original));
  assert.equal(compact.externalContext, true, 'The actual field result must take the compact archive branch.');
  return { before, original, compact };
}

for (const action of ['fill', 'select']) {
  test('archived ' + action + ' result authorizes the next same-tab action without another observation', async t => {
    const f = await fixture(t, action);
    const { original, compact } = await edit(f, action);
    const next = await f.handler(call(compact.tabId, 'click', {
      ref: compact.frames[0].elements[0].ref,
      expectedUrl: compact.url, expectedDocumentId: compact.documentId,
      observationReceipt: compact.observationReceipt,
    }));
    assert.equal(next.success, true, 'The compact result must carry the current admission token: ' + JSON.stringify(next));
    assert.equal(compact.observationReceipt, parsed(original).observationReceipt);
    assert.deepEqual(f.calls.map(args => args.action), ['snapshot', action, 'click']);
    assert.equal(f.calls.at(-1).observationReceipt, undefined, 'Admission tokens do not reach physical input.');
    assert.equal(await readFile(f.archive.file(compact.reference, '.txt'), 'utf8'), original.contentItems[0].text);
  });

  test('archived ' + action + ' receipt rejects unobserved refs and old, foreign-tab or repeated tokens', async t => {
    const f = await fixture(t, action);
    // An initial read can return refs before any mutation generation exists.
    // Establish a real observation token on each tab before testing stale/foreign tokens.
    for (const tabId of ['one','two']) {
      const response=await f.handler(call(tabId,'navigate',{url:'https://example.test/'+tabId,observationMode:'initial'}));
      assert.equal(response.success,true);
    }
    const { before, compact } = await edit(f, action);
    const other = parsed(await f.handler(call('two', 'snapshot')));
    assert.match(before.observationReceipt,/^obs-/);
    assert.match(other.observationReceipt,/^obs-/);
    assert.notEqual(before.observationReceipt,compact.observationReceipt);
    const target = {
      ref: compact.frames[0].elements[0].ref,
      expectedUrl: compact.url, expectedDocumentId: compact.documentId,
    };
    for (const fields of [{...target,ref:'unobserved'}, {...target,observationReceipt:before.observationReceipt},
      {...target,observationReceipt:other.observationReceipt}]) {
      const denied = await f.handler(call('one', 'click', fields));
      assert.equal(denied.code, 'BROWSER_REOBSERVE_REQUIRED', JSON.stringify({fields,success:denied.success,code:denied.code,calls:f.calls.map(row=>row.action)}));
      assert.equal(denied.actionDispatched, false);
      assert.equal(denied.inputDispatched, false);
    }
    assert.deepEqual(f.calls.map(args => [args.tabId, args.action]), [['one','navigate'], ['two','navigate'], ['one', 'snapshot'], ['one', action], ['two', 'snapshot']]);
    const accepted = await f.handler(call('one', 'click', { ...target, observationReceipt: compact.observationReceipt }));
    assert.equal(accepted.success, true);
    const repeated = await f.handler(call('one', 'click', { ...target, observationReceipt: compact.observationReceipt }));
    assert.equal(repeated.code, 'BROWSER_REOBSERVE_REQUIRED');
    assert.equal(f.calls.filter(args => args.action === 'click').length, 1);
    // A fresh observed control can be used without an extra single-use token.
    const byRef = await f.handler(call('one', 'click', target));
    assert.equal(byRef.success,true);
    assert.equal(f.calls.filter(args => args.action === 'click').length, 2);
  });
}
