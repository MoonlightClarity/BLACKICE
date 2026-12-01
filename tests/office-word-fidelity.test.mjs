import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectWordDocument, WORD_MIME } from '../lib/office-documents.mjs';
import { zip } from './fixtures/office-zip.mjs';

const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const wrap = (tag, inner) => '<w:' + tag + ' xmlns:w="' + ns + '">' + inner + '</w:' + tag + '>';
const text = value => '<w:r><w:t>' + value + '</w:t></w:r>';
const para = inner => '<w:p>' + inner + '</w:p>';
const item = (num, content, level = 0) => para('<w:pPr><w:numPr><w:ilvl w:val="' + level + '"/><w:numId w:val="' + num + '"/></w:numPr></w:pPr>' + text(content));
const data = (body, extras = {}) => zip({'[Content_Types].xml': '<Types><Override ContentType="' + WORD_MIME + '.main+xml"/></Types>',
  'word/document.xml': wrap('document', '<w:body>' + body + '</w:body>'), ...extras});
const ref = (kind, id) => '<w:r><w:' + kind + 'Reference w:id="' + id + '"/></w:r>';
const note = (kind, id, value) => '<w:' + kind + ' w:id="' + id + '">' + para('<w:r><w:' + kind + 'Ref/></w:r>' + text(value)) + '</w:' + kind + '>';
const numbering = wrap('numbering', '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="7"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2)"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="4"/></w:lvlOverride></w:num>');

test('Word source matches the audit fixture: correct note IDs, visible amount and numbered decisions', () => {
  const bytes = data(para(text('Net revenue') + ref('footnote', 1)) + para(text('Gross revenue') + ref('footnote', 2)) +
    para(text('Visible amount ') + '<w:r><w:rPr><w:vanish/></w:rPr><w:t>HIDDEN_DRAFT_850 </w:t></w:r>' + text('950')) +
    item(1, 'Review request') + item(1, 'Notify requester'), {
    'word/footnotes.xml': wrap('footnotes', note('footnote', 2, 'Includes returns') + note('footnote', 1, 'Excludes returns')),
    'word/numbering.xml': numbering,
  });
  assert.equal(inspectWordDocument(bytes).text,
    'Net revenue[footnote 1]\nGross revenue[footnote 2]\nVisible amount 950\n7. Review request\n8. Notify requester\n\n[word/footnotes.xml]\n[footnote 2] Includes returns\n[footnote 1] Excludes returns');
});

test('visibility is scoped to current run properties and note kind survives identical IDs', () => {
  const body = para('<w:r><w:rPr><w:vanish w:val="on"/></w:rPr><w:t>invisible</w:t><w:tab/><w:footnoteReference w:id="99"/></w:r>' +
    '<w:r><w:rPr><w:vanish w:val="false"/></w:rPr><w:t>Visible</w:t></w:r>' +
    '<w:r><w:rPr><w:rPrChange><w:rPr><w:vanish/></w:rPr></w:rPrChange></w:rPr><w:t> current</w:t></w:r>' +
    ref('footnote', 1) + ref('endnote', 1));
  const separator = '<w:footnote w:type="separator" w:id="-1">' + para(text('separator')) + '</w:footnote>';
  const parsed = inspectWordDocument(data(body, {
    'word/footnotes.xml': wrap('footnotes', separator + note('footnote', 1, 'Foot definition')),
    'word/endnotes.xml': wrap('endnotes', note('endnote', 1, 'End definition')),
  })).text;
  assert.match(parsed,/^Visible current\[footnote 1\]\[endnote 1\]/);
  assert.match(parsed,/\[footnote 1\] Foot definition/);
  assert.match(parsed,/\[endnote 1\] End definition/);
  assert.doesNotMatch(parsed,/invisible|separator|99/);
});

test('concrete list instances continue independently, honor starts, and restart subordinate levels', () => {
  const body = item(1,'First') + item(1,'Sub',1) + item(2,'Other') + item(1,'Second') + item(1,'Sub again',1) +
    item(2,'Other continued') + item(0,'Unnumbered');
  assert.equal(inspectWordDocument(data(body,{'word/numbering.xml':numbering})).text,
    '7. First\n7.1) Sub\n4. Other\n8. Second\n8.1) Sub again\n5. Other continued\nUnnumbered');
});

test('alternate Word prefixes preserve labels and unrelated markup stays outside the source text', () => {
  const paragraph = para(text('Kept') + '<drawing:t xmlns:drawing="urn:drawing">Sketch</drawing:t>' + ref('endnote', 3));
  const doc = wrap('document', '<w:body>' + paragraph + item(8, 'Missing numbering metadata') + '</w:body>')
    .replaceAll('w:', 'word:').replace('xmlns:w=', 'xmlns:word=');
  const bytes = data('', {
    'word/document.xml': doc,
    'word/endnotes.xml': wrap('endnotes', note('endnote', 3, 'Exact definition')),
  });
  assert.equal(inspectWordDocument(bytes).text,
    'Kept[endnote 3]\n[list item] Missing numbering metadata\n\n[word/endnotes.xml]\n[endnote 3] Exact definition');
});

test('source output accounts for repeated list labels inside a table', () => {
  const longLabel = 'A'.repeat(80000);
  const definitions = numbering.replace('w:val="%1."', 'w:val="' + longLabel + '"');
  const cell = '<w:tc>' + item(1, 'Value').repeat(4) + '</w:tc>';
  const bytes = data('<w:tbl><w:tr>' + cell + '</w:tr></w:tbl>', {'word/numbering.xml':definitions});
  assert.throws(() => inspectWordDocument(bytes), /exceeds the bounded readiness source budget/);
});
