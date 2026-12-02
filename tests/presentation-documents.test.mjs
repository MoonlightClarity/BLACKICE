import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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

test('presentation order, Unicode title/body/table, hidden slides and related notes preserve meaning', () => {
  const bytes = zip(fixtureParts()), before = createHash('sha256').update(bytes).digest('hex');
  const result = inspectPresentationDocument(bytes);
  assert.equal(result.format, 'pptx');
  assert.equal(result.reader, 'presentationml-v1');
  assert.equal(result.slideCount, 2);
  assert.deepEqual(result.slides.map(slide => slide.title), ['Launch 東京 😀', 'Second slide']);
  assert.equal(result.slides[1].hidden, true);
  assert.match(result.text, /^\[Slide 1\]\nLaunch 東京 😀\nVisible revenue 950\nNext decision/);
  assert.match(result.text, /\[Table 1, row 1, cell 1\] 地域 東京/);
  assert.match(result.text, /\[Table 1, row 1, cell 2\] 950 & complete/);
  assert.match(result.text, /\[Speaker notes — slide 1\]\nNotes only 東京/);
  assert.match(result.text, /\[Slide 2 — hidden\]\nSecond slide\n\[Hidden shape\] Hidden draft 850/);
  assert.doesNotMatch(result.text, /(^|\n)99($|\n)/);
  assert.equal(result.lines.find(line => line.text === 'Notes only 東京').section, 'notes');
  assert.equal(result.lines.find(line => line.text.includes('Hidden draft')).hiddenShape, true);
  assert.match(result.coverage, /Images, charts, SmartArt/);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), before);
});

test('relationship IDs determine order independently of XML filenames and archive order', () => {
  const parts = fixtureParts({ order: ['slide2.xml', 'slide10.xml'] });
  const entries = Object.entries(parts).reverse();
  const result = inspectPresentationDocument(zip(Object.fromEntries(entries)));
  assert.deepEqual(result.slides.map(slide => slide.title), ['Second slide', 'Launch 東京 😀']);
  assert.equal(result.lines.find(line => line.text === 'Notes only 東京').slide, 2);
});

test('namespace aliases, strict OOXML namespaces, line breaks and foreign text stay distinct', () => {
  const body = shape('Title', { type: 'title' }) +
    '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>' +
    '<a:p><a:r><a:t>A &amp; B</a:t></a:r><a:br/><a:r><a:t>&#x6771;&#20140;</a:t></a:r><x:t xmlns:x="urn:unrelated">ignore me</x:t></a:p></p:txBody></p:sp>';
  const parts = fixtureParts({ body, notes: false });
  for (const name of Object.keys(parts)) parts[name] = parts[name]
    .replaceAll(P, 'http://purl.oclc.org/ooxml/presentationml/main')
    .replaceAll(A, 'http://purl.oclc.org/ooxml/drawingml/main')
    .replaceAll(R, 'http://purl.oclc.org/ooxml/officeDocument/relationships')
    .replace(/(<\/?)p:/g, '$1presentation:').replaceAll('xmlns:p=', 'xmlns:presentation=');
  const result = inspectPresentationDocument(zip(parts));
  assert.match(result.text, /A & B\n東京/);
  assert.doesNotMatch(result.text, /ignore me/);
});

test('markup compatibility selects one supported branch and avoids duplicate fallback text', () => {
  const body = '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">' +
    '<mc:Choice Requires="a">' + shape('Chosen') + '</mc:Choice><mc:Fallback>' + shape('Not duplicated') + '</mc:Fallback></mc:AlternateContent>' +
    '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:future="urn:future">' +
    '<mc:Choice Requires="future">' + shape('Unsupported choice') + '</mc:Choice><mc:Fallback>' + shape('Fallback content', { id: 3 }) + '</mc:Fallback></mc:AlternateContent>';
  const result = inspectPresentationDocument(zip(fixtureParts({ body, notes: false })));
  assert.match(result.text, /Chosen\nFallback content/);
  assert.doesNotMatch(result.text, /Not duplicated|Unsupported choice/);
});

test('damaged, absent, mismatched and external required parts fail visibly', async t => {
  const cases = [
    ['missing main relation', parts => { delete parts['_rels/.rels']; }],
    ['missing slide relation', parts => { parts['ppt/_rels/presentation.xml.rels'] = relations([]); }],
    ['missing slide part', parts => { delete parts['ppt/slides/slide10.xml']; }],
    ['wrong relation type', parts => { parts['ppt/_rels/presentation.xml.rels'] = relations([{ id: 'rId1', kind: 'image', target: 'slides/slide10.xml' }]); }],
    ['external slide', parts => { parts['ppt/_rels/presentation.xml.rels'] = relations([{ id: 'rId1', kind: 'slide', target: 'https://example.invalid/slide.xml', external: true }]); }],
    ['external notes', parts => { parts['ppt/slides/_rels/slide10.xml.rels'] = relations([{ id: 'notes', kind: 'notesSlide', target: 'https://example.invalid/notes.xml', external: true }]); }],
    ['escaped traversal', parts => { parts['ppt/_rels/presentation.xml.rels'] = relations([{ id: 'rId1', kind: 'slide', target: '%2e%2e/%2e%2e/slide.xml' }]); }],
    ['unclosed XML', parts => { parts['ppt/slides/slide10.xml'] = parts['ppt/slides/slide10.xml'].replace('</p:sld>', ''); }],
    ['unbound namespace', parts => { parts['ppt/slides/slide10.xml'] = parts['ppt/slides/slide10.xml'].replace('xmlns:a=', 'xmlns:other='); }],
    ['wrong part root', parts => { parts['ppt/slides/slide10.xml'] = '<p:notes xmlns:p="' + P + '"/>'; }],
    ['entity declaration', parts => { parts['ppt/slides/slide10.xml'] = '<!DOCTYPE slide>' + parts['ppt/slides/slide10.xml']; }],
  ];
  for (const [name, mutate] of cases) await t.test(name, () => {
    const parts = fixtureParts(); mutate(parts);
    assert.throws(() => inspectPresentationDocument(zip(parts)), error => error.code === 'OFFICE_DOCUMENT_INVALID');
  });
});

test('ZIP checksum and encrypted entries fail instead of yielding partial slide text', () => {
  const bytes = zip(fixtureParts());
  const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  const damaged = Buffer.from(bytes);
  damaged.writeUInt32LE((damaged.readUInt32LE(central + 16) ^ 1) >>> 0, central + 16);
  assert.throws(() => inspectPresentationDocument(damaged), /checksum/);
  const encrypted = Buffer.from(bytes);
  encrypted.writeUInt16LE(encrypted.readUInt16LE(central + 8) | 1, central + 8);
  assert.throws(() => inspectPresentationDocument(encrypted), /Encrypted/);
  assert.equal(inspectPresentationDocument(Buffer.from([80, 75, 0, 0])), null);
});

test('input/output bounds and cancellation propagate without a success-shaped result', () => {
  assert.throws(() => inspectPresentationDocument(Buffer.alloc(10 * 1024 * 1024 + 1)), error => error.code === 'WORKSPACE_DOCUMENT_LIMIT');
  assert.throws(() => inspectPresentationDocument(zip(fixtureParts({ body: shape('x'.repeat(290001)), notes: false }))), /extraction bound/);
  const controller = new AbortController(); controller.abort();
  assert.throws(() => inspectPresentationDocument(zip(fixtureParts()), { signal: controller.signal }), error => error.name === 'AbortError');
});

test('a valid empty presentation reports zero slides explicitly', () => {
  const result = inspectPresentationDocument(zip(fixtureParts({ order: [], notes: false })));
  assert.equal(result.slideCount, 0);
  assert.equal(result.text, '');
  assert.deepEqual(result.slides, []);
});
