import test from 'node:test';
import assert from 'node:assert/strict';
import {BROWSER_TOOL} from '../lib/browser.mjs';
import {tmpdir} from 'node:os';
import {DirectExecutionAPI, validDirectArguments} from '../lib/direct-execution-api.mjs';
import {validateBrowserActionArguments} from '../lib/browser-action-contract.mjs';
import {CHROMIUM_PDF_VIEWER_URL, topLevelPdfViewer, readViewedPdf} from '../desktop/browser-pdf-observation.mjs';

test('PDF pagination belongs to read and requires the observed document and bounded page and character', () => {
  const cursor = {documentId:'tab:1', startPage:4, startChar:0};
  const request = {action:'read', browser:'relay', tabId:'tab', pdfCursor:cursor};
  assert.doesNotThrow(() => validateBrowserActionArguments(request));
  const direct = new DirectExecutionAPI({dataDir:tmpdir()}).tools().find(tool=>tool.name === 'blackice_browser_read').inputSchema;
  assert.equal(validDirectArguments(request, BROWSER_TOOL.inputSchema), true);
  assert.equal(validDirectArguments({...request, requestId:'pdf-read'}, direct), true);
  for (const action of ['snapshot','screenshot','downloads']) {
    assert.equal(validDirectArguments({...request, action}, BROWSER_TOOL.inputSchema), false);
    assert.equal(validDirectArguments({...request, action, requestId:'pdf-read'}, direct), false);
  }
  for (const invalid of [{...request, action:'click'}, {...request, after:2},
    {...request, pdfCursor:{...cursor, documentId:''}}, {...request, pdfCursor:{...cursor, startPage:0}},
    {...request, pdfCursor:{...cursor, startChar:-1}}])
    assert.throws(() => validateBrowserActionArguments(invalid), {code:'BROWSER_VALIDATION'});
});

test('PDF extraction uses only a unique built-in child viewer and reports unavailable original bytes', async () => {
  const real = {url:CHROMIUM_PDF_VIEWER_URL}, lookalike = {url:'https://example.test/pdf-viewer'};
  assert.equal(topLevelPdfViewer({frames:[lookalike]}), null);
  assert.equal(topLevelPdfViewer({frames:[real, {...real}]}), null);
  assert.equal(topLevelPdfViewer({frames:[lookalike, real]}), real);
  const base = {viewer:real, url:'https://example.test/paper', documentId:'tab:1', assertCurrent() {}};
  const missing = await readViewedPdf({...base, readFrame:async () => ({unavailable:'Original bytes unavailable.'})});
  assert.equal(missing.unavailable, true);
  assert.match(missing.message, /Original bytes unavailable/);
  assert.match(missing.hint, /screenshot/);
  await assert.rejects(readViewedPdf({...base, assertCurrent:()=>{throw Error('Document changed');},
    readFrame:()=>assert.fail('stale PDF must not be read')}), /Document changed/);
});
