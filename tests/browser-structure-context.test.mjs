import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TaskExternalContextStore, compactBrowserObservation } from '../lib/task-external-context.mjs';

const parsed = result => JSON.parse(result.contentItems[0].text);
const result = value => ({ success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }] });
const receipt = 'obs-11111111-1111-4111-8111-111111111111';
function pageFixture() {
  const elements = [], nodes = [{ id: 'root', parentId: null, kind: 'element', tag: 'form', attributes: { id: 'application' } }];
  for (let i = 0; i < 60; i++) {
    const name = 'Form field ' + i + ' ' + 'useful label '.repeat(4);
    elements.push({ ref: 'ref-' + i, role: i % 5 === 0 ? 'button' : 'textbox', tag: i % 5 === 0 ? 'button' : 'input', name, value: 'fixture value', disabled: false });
    nodes.push({ id: 'group-' + i, parentId: 'root', kind: 'element', tag: 'label', text: name });
    nodes.push({ id: 'control-' + i, parentId: 'group-' + i, kind: 'element', tag: elements.at(-1).tag, ref: 'ref-' + i, name });
  }
  return {
    view: 'structure', tabId: 'one', documentId: 'document-one', url: 'https://fixture.example/form', observationReceipt: receipt,
    frames: [{ frame: 'main', parentFrame: null, elements, text: 'Visible form description '.repeat(2000),
      structure: { nodes, truncated: false, limits: { maxNodes: 160, maxDepth: 20, maxBytes: 24000, byteUnit: 'UTF-8 bytes of JSON node records' } } }],
  };
}
function assertTree(frame) {
  assert.ok(frame.structure?.nodes.length, 'The model must receive parent/child structure, not just a flat control list.');
  const known = new Set(), refs = new Set(frame.elements.map(control => control.ref));
  for (const node of frame.structure.nodes) {
    assert.ok(node.parentId === null || known.has(node.parentId), 'Every delivered child retains its delivered ancestor.');
    if (node.ref) assert.ok(refs.has(node.ref), 'A structure ref must also be in this delivered control observation.');
    known.add(node.id);
  }
}
test('large model browser projection retains a bounded ancestor-complete structure with current refs', () => {
  const page = pageFixture(), projected = compactBrowserObservation(JSON.stringify(page));
  assert.equal(projected.observationReceipt, receipt);
  assert.equal(projected.frames[0].parentFrame, null);
  assertTree(projected.frames[0]);
  assert.equal(projected.frames[0].structure.truncated, true);
  assert.ok(projected.frames[0].structure.nodes.length < page.frames[0].structure.nodes.length);
  assert.ok(Buffer.byteLength(JSON.stringify(projected), 'utf8') <= 9000, 'The inline structure and controls remain a bounded continuation.');
});
test('paging preserves useful structure inline and retains the complete original tree in the existing archive', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'blackice-structure-context-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const store = new TaskExternalContextStore({ dataDir, taskId: 'structure-task' });
  const page = pageFixture(), original = JSON.stringify(page);
  const call = { name: 'relay_browser', callId: 'structure-snapshot', arguments: { action: 'snapshot', tabId: 'one', view: 'structure' } };
  const response = await store.archiveResult(call, result(page)), pointer = parsed(response);
  const inline = pointer.browserObservation || pointer;
  assertTree(inline.frames[0]);
  assert.equal(inline.observationReceipt, receipt);
  assert.ok(pointer.reference);
  assert.equal(JSON.stringify(page), original, 'Projection must not modify the native observation.');
  let offset = 0, recovered = '';
  for (let i = 0; i < 100; i++) {
    const chunk = parsed(await store.handle({ arguments: { action: 'read', reference: pointer.reference, offset, maxBytes: 4096 } }));
    recovered += chunk.text; offset = chunk.nextOffset;
    if (chunk.complete) break;
  }
  assert.deepEqual(JSON.parse(recovered).frames[0].structure, page.frames[0].structure);
});
test('a structural observation remains useful on a page without interactive controls', () => {
  const page = pageFixture();
  page.frames[0].elements = [];
  page.frames[0].structure.nodes = [
    { id: 'main', parentId: null, kind: 'element', tag: 'main' },
    { id: 'heading', parentId: 'main', kind: 'element', tag: 'h1', text: 'Research results' },
    { id: 'table', parentId: 'main', kind: 'element', tag: 'table', attributes: { 'aria-label': 'Results' } },
  ];
  const projected = compactBrowserObservation(JSON.stringify(page));
  assert.ok(projected);
  assertTree(projected.frames[0]);
  assert.ok(projected.frames[0].structure.nodes.some(node => node.tag === 'table'));
  assert.deepEqual(projected.frames[0].elements, []);
});
