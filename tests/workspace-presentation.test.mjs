import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createWorkspaceToolHandler } from '../lib/workspace-tools.mjs';
import { inspectPresentationDocument, PRESENTATION_MIME } from '../lib/presentation-documents.mjs';
import { zip } from './fixtures/office-zip.mjs';

const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const paragraph = value => '<a:p><a:r><a:t>' + escape(value) + '</a:t></a:r></a:p>';
const shape = (value, { id = 2, type = '', hidden = false } = {}) =>
  '<p:sp><p:nvSpPr><p:cNvPr id="' + id + '" name="Shape ' + id + '"' + (hidden ? ' hidden="1"' : '') + '/><p:cNvSpPr/><p:nvPr>' +
  (type ? '<p:ph type="' + type + '"/>' : '') + '</p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>' +
  (Array.isArray(value) ? value : [value]).map(paragraph).join('') + '</p:txBody></p:sp>';
const table = '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>' +
  '<p:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></p:xfrm><a:graphic><a:graphicData uri="' + A + '/table"><a:tbl><a:tblPr/><a:tblGrid><a:gridCol w="50"/><a:gridCol w="50"/></a:tblGrid>' +
  '<a:tr h="20"><a:tc><a:txBody><a:bodyPr/><a:lstStyle/>' + paragraph('地域 東京') + '</a:txBody><a:tcPr/></a:tc>' +
  '<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>' + paragraph('950 & complete') + '</a:txBody><a:tcPr/></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>';
const story = (name, body, hidden = false) => '<p:' + name + ' xmlns:p="' + P + '" xmlns:a="' + A + '" xmlns:r="' + R + '"' +
  (hidden ? ' show="0"' : '') + '><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>' +
  body + '</p:spTree></p:cSld></p:' + name + '>';
const relations = rows => '<Relationships xmlns="' + PKG + '">' + rows.map(row =>
  '<Relationship Id="' + row.id + '" Type="' + (row.type || R + '/' + row.kind) + '" Target="' + escape(row.target) + '"' +
  (row.external ? ' TargetMode="External"' : '') + '/>').join('') + '</Relationships>';
function fixtureParts({ order = ['slide10.xml', 'slide2.xml'], body, notes = true } = {}) {
  const parts = {
    '[Content_Types].xml': '<Types xmlns="' + CT + '"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/ppt/presentation.xml" ContentType="' + PRESENTATION_MIME + '.main+xml"/>' +
      '<Override PartName="/ppt/slides/slide10.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>' +
      '<Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>' +
      '<Override PartName="/ppt/notesSlides/notesSlide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/></Types>',
    '_rels/.rels': relations([{ id: 'main', kind: 'officeDocument', target: 'ppt/presentation.xml' }]),
    'ppt/presentation.xml': '<p:presentation xmlns:p="' + P + '" xmlns:r="' + R + '"><p:sldIdLst>' +
      order.map((name, index) => '<p:sldId id="' + (256 + index) + '" r:id="rId' + (index + 1) + '"/>').join('') + '</p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': relations(order.map((name, index) => ({ id: 'rId' + (index + 1), kind: 'slide', target: 'slides/' + name }))),
    'ppt/slides/slide10.xml': story('sld', body ?? (shape('Launch 東京 😀', { type: 'title' }) + shape(['Visible revenue 950', 'Next decision'], { id: 3 }) + table)),
    'ppt/slides/slide2.xml': story('sld', shape('Second slide', { type: 'title' }) + shape('Hidden draft 850', { id: 3, hidden: true }) + shape('Public conclusion', { id: 4 }), true),
  };
  if (notes) {
    parts['ppt/slides/_rels/slide10.xml.rels'] = relations([{ id: 'notes', kind: 'notesSlide', target: '../notesSlides/notesSlide1.xml' }]);
    parts['ppt/notesSlides/notesSlide1.xml'] = story('notes', shape('Notes only 東京', { type: 'body' }) + shape('99', { id: 3, type: 'sldNum' }));
  }
  return parts;
}

const call = args => ({ name: 'relay_workspace', arguments: args });
const parsed = response => JSON.parse(response.contentItems[0].text);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
async function harness(t) {
  const parent = path.resolve('.build/pilot-20261202');
  await mkdir(parent, { recursive: true });
  const cwd = await mkdtemp(path.join(parent, 'doc-pptx-test-'));
  const bytes = zip(fixtureParts()), file = path.join(cwd, 'slides.pptx');
  await writeFile(file, bytes);
  t.after(() => rm(cwd, { recursive: true, force: true }));
  return { cwd, file, bytes, handler: createWorkspaceToolHandler({ cwd, rgCommand: '__pptx_missing_rg__' }) };
}

test('workspace reads real PPTX content with slide metadata and whole-line continuation', async t => {
  const { file, bytes, handler } = await harness(t), expected = inspectPresentationDocument(bytes);
  const initial = await handler(call({ action: 'read', path: file }));
  assert.equal(initial.success, true);
  const complete = parsed(initial);
  assert.equal(complete.format, 'pptx');
  assert.equal(complete.reader, 'presentationml-v1');
  assert.equal(complete.slideCount, 2);
  assert.deepEqual(complete.slides.map(slide => slide.title), ['Launch 東京 😀', 'Second slide']);
  assert.equal(complete.sha256, digest(bytes));
  assert.match(complete.coverage, /not rendered or OCRed/);
  const collected = []; let startLine = 1, calls = 0;
  do {
    const response = await handler(call({ action: 'read', path: file, startLine, lineCount: 2 }));
    assert.equal(response.success, true);
    const page = parsed(response);
    assert.equal(page.startLine, startLine);
    assert(page.slides.length > 0);
    assert(page.slides.every(slide => slide.startLine <= page.endLine && slide.endLine >= page.startLine));
    collected.push(...page.content.split('\n').map(line => line.replace(/^\d+: /, '')));
    assert.equal(page.truncated, page.nextStartLine !== null);
    startLine = page.nextStartLine; calls++;
    assert(calls < 100);
  } while (startLine !== null);
  assert.equal(collected.join('\n'), expected.text);
  assert.equal(digest(await readFile(file)), digest(bytes));
});

test('literal search names the slide, section, table cell and hidden state', async t => {
  const { file, handler } = await harness(t);
  const notesResponse = await handler(call({ action: 'search', path: file, query: 'notes ONLY' }));
  assert.equal(notesResponse.success, true);
  const notes = parsed(notesResponse);
  assert.equal(notes.matchMode, 'literal');
  assert.equal(notes.skippedFiles, 0);
  assert.equal(notes.truncated, false);
  assert.equal(notes.matches.length, 1);
  assert.equal(notes.matches[0].slide, 1);
  assert.equal(notes.matches[0].section, 'notes');
  assert.match(notes.matches[0].text, /Notes only 東京/);
  assert.match(notes.documentCoverage[0].coverage, /Selectable text/);
  const table = parsed(await handler(call({ action: 'search', path: file, query: '950 & complete' })));
  assert.deepEqual([table.matches[0].slide, table.matches[0].table, table.matches[0].row, table.matches[0].column], [1, 1, 1, 2]);
  const hidden = parsed(await handler(call({ action: 'search', path: file, query: 'Hidden draft' })));
  assert.equal(hidden.matches[0].hiddenSlide, true);
  assert.equal(hidden.matches[0].hiddenShape, true);
  assert.equal(hidden.matches[0].section, 'slide');
  const literal = parsed(await handler(call({ action: 'search', path: file, query: 'Launch|Second' })));
  assert.equal(literal.matches.length, 0);
});

test('folder search includes PowerPoint alongside text and exposes limited match coverage', async t => {
  const { cwd, handler } = await harness(t);
  await writeFile(path.join(cwd, 'context.txt'), '950 plain text');
  const all = parsed(await handler(call({ action: 'search', path: cwd, query: '950' })));
  assert.equal(all.skippedFiles, 0);
  assert.equal(all.matches.length, 3);
  assert(all.matches.some(hit => hit.path.endsWith('.pptx') && hit.slide === 1));
  assert(all.matches.some(hit => hit.path.endsWith('.txt') && hit.slide === undefined));
  assert.equal(all.documentCoverage.length, 1);
  const limited = parsed(await handler(call({ action: 'search', path: 'slides.pptx', query: '950', limit: 1 })));
  assert.equal(limited.matches.length, 1);
  assert.equal(limited.truncated, true);
});

test('PPTX failures remain typed, preserve files and do not ask for manual conversion', async t => {
  const { cwd, handler } = await harness(t);
  const invalid = path.join(cwd, 'invalid.pptx'), bytes = Buffer.from([80, 75, 0, 0]);
  await writeFile(invalid, bytes);
  for (const action of ['read', 'search']) {
    const response = await handler(call({ action, path: invalid, ...(action === 'search' ? { query: 'text' } : {}) }));
    assert.equal(response.success, false);
    assert.equal(parsed(response).code, 'OFFICE_DOCUMENT_INVALID');
    assert.doesNotMatch(parsed(response).error, /Export|PowerPoint.*PDF/);
  }
  assert.deepEqual(await readFile(invalid), bytes);
  const wrongOptions = await handler(call({ action: 'read', path: 'slides.pptx', startPage: 2 }));
  assert.equal(parsed(wrongOptions).code, 'WORKSPACE_READ_OPTIONS_INVALID');
  const large = path.join(cwd, 'too-large.pptx');
  await writeFile(large, Buffer.alloc(10 * 1024 * 1024 + 1));
  for (const action of ['read', 'search']) {
    const response = await handler(call({ action, path: large, ...(action === 'search' ? { query: 'text' } : {}) }));
    assert.equal(response.success, false);
    assert.equal(parsed(response).code, 'WORKSPACE_DOCUMENT_LIMIT');
  }
});

test('cancelled PowerPoint reads and searches do not emit successful extracted content', async t => {
  const { cwd, file } = await harness(t), controller = new AbortController();
  const handler = createWorkspaceToolHandler({ cwd, signal: controller.signal });
  controller.abort();
  for (const action of ['read', 'search']) {
    await assert.rejects(handler(call({ action, path: file, ...(action === 'search' ? { query: 'Launch' } : {}) })),
      error => error.name === 'AbortError' && error.code === 'ABORT_ERR');
  }
});

test('ripgrep-assisted folder discovery includes PPTX and retains extraction coverage', async t => {
  const { cwd, file } = await harness(t), script = path.join(cwd, 'doc-fake-rg.cjs');
  await writeFile(script, 'const args = process.argv.slice(2);' +
    'const types = args.filter((value, index) => args[index - 1] === "--type-add").map(value => value.replace(/\\[([a-z])[A-Z]\\]/g, "$1"));' +
    'if (args.includes("--files") && types.includes("blackicedoc:*.pptx")) process.stdout.write(' + JSON.stringify(file) + ' + "\\0"); else process.exitCode = 1;');
  const handler = createWorkspaceToolHandler({ cwd, rgCommand: [process.execPath, script] });
  const response = await handler(call({ action: 'search', path: cwd, query: 'Visible revenue' }));
  assert.equal(response.success, true);
  const result = parsed(response);
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].slide, 1);
  assert.match(result.matches[0].text, /Visible revenue 950/);
  assert.match(result.documentCoverage[0].coverage, /not rendered or OCRed/);
});
