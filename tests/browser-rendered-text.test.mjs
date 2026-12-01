import test from 'node:test';
import assert from 'node:assert/strict';
import { renderedTextObservation } from '../desktop/browser-rendered-text.mjs';
import { validateBrowserActionArguments } from '../lib/browser-action-contract.mjs';

test('rendered-text search treats punctuation literally and excludes non-rendered roots', () => {
  const root = { getClientRects: () => [{}], innerText: 'Unrelated entry followed by A[1].+ End' };
  const snapshot = renderedTextObservation(root, 'a[1].+', 0);
  assert.equal(snapshot.match.offset, root.innerText.indexOf('A[1]'));
  assert.equal(snapshot.text, 'A[1].+');
  assert.equal(renderedTextObservation(root, 'a[1].+', 0, true).text, root.innerText);
  assert.equal(renderedTextObservation(root, 'a.*End', 0), null);
  const hidden = { getClientRects: () => [], get innerText() { assert.fail('Hidden innerText falls back to raw textContent.'); } };
  assert.equal(renderedTextObservation(hidden, 'secret', 0), null);
  assert.equal(renderedTextObservation(hidden, '', 0), null);
});

test('main-document pages preserve supplementary characters across default 22000-unit boundaries', () => {
  const text = 'a'.repeat(21999) + '😀footer';
  const root = { getClientRects: () => [{}], innerText: text };
  const first = renderedTextObservation(root, '', 0);
  assert.equal(first.textPage.nextAfter, 21999);
  const last = renderedTextObservation(root, '', first.textPage.nextAfter);
  assert.equal(first.text + last.text, text);
  assert.equal(last.textPage.nextAfter, null);
  assert.equal(renderedTextObservation(root, '', text.length + 1).text, '');
});

test('read accepts only nonnegative integer cursors on unfiltered text', () => {
  const read = {action:'read', browser:'relay', tabId:'tab'};
  for (const after of [-1, 0.5, '0', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => validateBrowserActionArguments({...read, after}), {validationField:'after'});
  }
  assert.throws(() => validateBrowserActionArguments({...read, after:1, query:'heading'}), {validationField:'after'});
  assert.doesNotThrow(() => validateBrowserActionArguments({...read, after:0}));
});
