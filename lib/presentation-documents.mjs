/**
 * Bounded, read-only PresentationML text extraction. Slides follow package
 * relationships and presentation order; notes and hidden content stay labeled.
 * This does not render charts, images, layouts, masters or animation states.
 */
import path from 'node:path';
import { zipIndex, xmlText, decoded } from './office-documents.mjs';

export const PRESENTATION_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
export const PRESENTATION_TEXT_COVERAGE = 'Selectable text from slide shapes, tables and speaker notes. Images, charts, SmartArt, masters, layouts and animation states are not rendered or OCRed. Hidden slides and hidden shapes are labeled.';
const MAIN_TYPE = PRESENTATION_MIME + '.main+xml';
const LIMIT = Object.freeze({ inputBytes: 10 * 1024 * 1024, decodedBytes: 32 * 1024 * 1024, parts: 1600, slides: 500, textChars: 290000 });
const NS = Object.freeze({
  presentation: new Set(['http://schemas.openxmlformats.org/presentationml/2006/main', 'http://purl.oclc.org/ooxml/presentationml/main']),
  drawing: new Set(['http://schemas.openxmlformats.org/drawingml/2006/main', 'http://purl.oclc.org/ooxml/drawingml/main']),
  relationship: new Set(['http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'http://purl.oclc.org/ooxml/officeDocument/relationships']),
  package: new Set(['http://schemas.openxmlformats.org/package/2006/relationships']),
  content: new Set(['http://schemas.openxmlformats.org/package/2006/content-types']),
});
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const relationshipType = (type, name) => [...NS.relationship].some(ns => type === ns + '/' + name);
const is = (element, group, name) => !!element && NS[group].has(element.ns) && element.name === name;
const attr = (element, name, namespace = '') => element?.attrs[namespace + '|' + name];
const relationshipId = element => [...NS.relationship].map(ns => attr(element, 'id', ns)).find(value => value !== undefined);
const invalid = message => { throw Object.assign(new Error(message), { code: 'OFFICE_DOCUMENT_INVALID' }); };
const check = signal => signal?.throwIfAborted();
const truthy = value => value === '1' || value === 'true' || value === 'on';

/** Namespace-aware streaming XML events; no external resolution or entity expansion. */
function* events(xml, signal) {
  const stack = [], bindings = new Map([['xml', 'http://www.w3.org/XML/1998/namespace']]);
  let cursor = 0, count = 0, roots = 0;
  const restore = element => {
    for (const [prefix, previous] of element.rebound) {
      if (previous === undefined) bindings.delete(prefix);
      else bindings.set(prefix, previous);
    }
  };
  const qualified = (name, attribute = false) => {
    const colon = name.indexOf(':'), prefix = colon < 0 ? '' : name.slice(0, colon);
    if (colon >= 0 && !bindings.has(prefix)) invalid('Presentation XML uses an unbound namespace prefix.');
    return { name: colon < 0 ? name : name.slice(colon + 1), ns: colon < 0 && attribute ? '' : bindings.get(prefix) || '' };
  };
  while (cursor < xml.length) {
    if (++count > 1000000) invalid('Presentation XML has too many elements.');
    if ((count & 255) === 0) check(signal);
    const next = xml.indexOf('<', cursor), stop = next < 0 ? xml.length : next;
    const text = xml.slice(cursor, stop), parent = stack.at(-1);
    if (!parent && text.trim()) invalid('Presentation XML has text outside its root element.');
    if (text && parent) yield { kind: 'text', element: parent, value: text };
    if (next < 0) { cursor = xml.length; break; }
    if (xml.startsWith('<!--', next)) {
      const end = xml.indexOf('-->', next + 4);
      if (end < 0) invalid('Presentation XML comment is unclosed.');
      cursor = end + 3; continue;
    }
    let end = next + 1, quote = '';
    for (; end < xml.length; end++) {
      const character = xml[end];
      if (quote) { if (character === quote) quote = ''; }
      else if (character === '"' || character === "'") quote = character;
      else if (character === '>') break;
    }
    if (end === xml.length) invalid('Presentation XML tag is unclosed.');
    const raw = xml.slice(next + 1, end); cursor = end + 1;
    if (/^\?[A-Za-z_][\w.:-]*(?:\s[\s\S]*)?\?$/.test(raw)) continue;
    const match = /^\/?([A-Za-z_][\w.:-]*)(?=\s|\/|$)/.exec(raw);
    if (!match) invalid('Presentation XML contains unsupported markup.');
    const qname = match[1];
    if (raw[0] === '/') {
      if (!/^\s*$/.test(raw.slice(match[0].length))) invalid('Presentation XML closing tag is invalid.');
      const element = stack.pop();
      if (!element || element.qname !== qname) invalid('Presentation XML elements are not properly nested.');
      yield { kind: 'close', element }; restore(element); continue;
    }
    const attributes = [], rebound = [], names = new Set();
    const pattern = /\s+([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gy;
    let position = match[0].length; pattern.lastIndex = position;
    for (let entry; (entry = pattern.exec(raw));) {
      if (names.has(entry[1])) invalid('Presentation XML has a duplicate attribute.');
      names.add(entry[1]); attributes.push([entry[1], decoded(entry[2] ?? entry[3])]);
      position = pattern.lastIndex;
    }
    if (!/^\s*\/?$/.test(raw.slice(position))) invalid('Presentation XML has an invalid attribute.');
    for (const [key, value] of attributes) {
      if (key !== 'xmlns' && !key.startsWith('xmlns:')) continue;
      const prefix = key === 'xmlns' ? '' : key.slice(6);
      rebound.push([prefix, bindings.get(prefix)]); bindings.set(prefix, value);
    }
    const attrs = Object.create(null);
    for (const [key, value] of attributes) {
      if (key === 'xmlns' || key.startsWith('xmlns:')) continue;
      const name = qualified(key, true), id = name.ns + '|' + name.name;
      if (Object.hasOwn(attrs, id)) invalid('Presentation XML has duplicate expanded attributes.');
      attrs[id] = value;
    }
    const element = { qname, ...qualified(qname), attrs, parent: stack.at(-1), rebound };
    if (!stack.length && ++roots > 1) invalid('Presentation XML contains multiple root elements.');
    if (stack.length >= 256) invalid('Presentation XML nesting exceeds its bound.');
    if (element.ns === MC && element.name === 'Choice')
      element.supportedChoice = (attr(element, 'Requires') || '').split(/\s+/).filter(Boolean)
        .every(prefix => NS.presentation.has(bindings.get(prefix)) || NS.drawing.has(bindings.get(prefix)));
    yield { kind: 'open', element };
    if (raw.endsWith('/')) { yield { kind: 'close', element }; restore(element); }
    else stack.push(element);
  }
  if (stack.length || roots !== 1) invalid('Presentation XML document is incomplete.');
  check(signal);
}

function partPath(source, target) {
  if (typeof target !== 'string' || !target || /[\\\0?#]/.test(target) || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(target) || target.startsWith('//'))
    invalid('Presentation relationship does not identify an internal package part.');
  let decodedTarget;
  try { decodedTarget = decodeURIComponent(target); }
  catch { invalid('Presentation relationship has invalid URI escaping.'); }
  if (/[\\\0?#]/.test(decodedTarget) || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(decodedTarget) || decodedTarget.startsWith('//'))
    invalid('Presentation relationship does not identify an internal package part.');
  const resolved = path.posix.normalize(decodedTarget.startsWith('/') ? decodedTarget.slice(1) : path.posix.join(path.posix.dirname(source), decodedTarget));
  if (!resolved || resolved === '.' || resolved === '..' || resolved.startsWith('../') || resolved.startsWith('/'))
    invalid('Presentation relationship leaves the package.');
  return resolved;
}
const relationshipsPath = part => part ? path.posix.join(path.posix.dirname(part), '_rels', path.posix.basename(part) + '.rels') : '_rels/.rels';

function relationships(xml, signal) {
  const result = new Map(); let root;
  for (const event of events(xml, signal)) {
    if (event.kind !== 'open') continue;
    const e = event.element;
    if (!e.parent) { if (!is(e, 'package', 'Relationships')) invalid('Presentation relationship root is invalid.'); root = e; }
    if (!is(e, 'package', 'Relationship') || e.parent !== root) continue;
    const id = attr(e, 'Id'), type = attr(e, 'Type'), target = attr(e, 'Target'), mode = attr(e, 'TargetMode');
    if (!id || !type || !target || result.has(id) || mode !== undefined && !['Internal', 'External'].includes(mode))
      invalid('Presentation relationship is missing, duplicated or invalid.');
    result.set(id, { id, type, target, external: mode === 'External' });
  }
  return result;
}
function referencedPart(source, relation, kind) {
  if (!relation || !relationshipType(relation.type, kind) || relation.external)
    invalid('Presentation ' + kind + ' relationship is missing, external or has the wrong type.');
  return partPath(source, relation.target);
}

function extractSlide(xml, notes, signal) {
  const paragraphs = [], shapes = [], tables = [], branches = [];
  let root, hidden = false, paragraph = null, tableCount = 0, suppressed = 0, textChars = 0;
  const shapeNames = new Set(['sp', 'graphicFrame', 'pic', 'cxnSp', 'grpSp']);
  const ignoredNotes = new Set(['sldNum', 'sldImg', 'hdr', 'ftr', 'dt']);
  const append = value => {
    if (!paragraph) return;
    paragraph.text += value; textChars += value.length;
    if (textChars > LIMIT.textChars) invalid('Presentation text exceeds its extraction bound.');
  };
  for (const event of events(xml, signal)) {
    const e = event.element;
    if (event.kind === 'open') {
      if (!e.parent) {
        if (!is(e, 'presentation', notes ? 'notes' : 'sld')) invalid('Presentation slide or notes root is invalid.');
        root = e; hidden = !notes && ['0', 'false', 'off'].includes(attr(e, 'show'));
      }
      if (e.ns === MC && e.name === 'AlternateContent') branches.push({ element: e, chosen: false });
      if (e.ns === MC && ['Choice', 'Fallback'].includes(e.name)) {
        const branch = branches.at(-1), usable = branch && !branch.chosen && (e.name === 'Fallback' || e.supportedChoice);
        e.suppressedBranch = !usable;
        if (usable) branch.chosen = true;
        if (e.suppressedBranch) suppressed++;
      }
      if (suppressed) continue;
      if (NS.presentation.has(e.ns) && shapeNames.has(e.name)) shapes.push({ element: e, hidden: false, title: false, placeholder: '' });
      if (is(e, 'presentation', 'cNvPr') && truthy(attr(e, 'hidden')) && shapes.length) shapes.at(-1).hidden = true;
      if (is(e, 'presentation', 'ph') && shapes.length) {
        const shape = shapes.at(-1); shape.placeholder = attr(e, 'type') || '';
        shape.title = ['title', 'ctrTitle'].includes(shape.placeholder);
      }
      if (is(e, 'drawing', 'tbl')) tables.push({ element: e, table: ++tableCount, row: 0, column: 0 });
      if (is(e, 'drawing', 'tr') && tables.length) { tables.at(-1).row++; tables.at(-1).column = 0; }
      if (is(e, 'drawing', 'tc') && tables.length) tables.at(-1).column++;
      if (is(e, 'drawing', 'p')) {
        if (paragraph) invalid('Presentation paragraphs are improperly nested.');
        paragraph = { element: e, text: '', title: shapes.at(-1)?.title === true, hiddenShape: shapes.some(shape => shape.hidden),
          skip: notes && shapes.some(shape => ignoredNotes.has(shape.placeholder)),
          ...(tables.length ? { table: tables.at(-1).table, row: tables.at(-1).row, column: tables.at(-1).column } : {}) };
      }
      if (is(e, 'drawing', 'br')) append('\n');
      if (is(e, 'drawing', 'tab')) append('\t');
    } else if (event.kind === 'text') {
      if (!suppressed && is(e, 'drawing', 't')) append(decoded(event.value).replace(/\r\n?/g, '\n'));
    } else {
      if (!suppressed) {
        if (is(e, 'drawing', 'p') && paragraph?.element === e) {
          if (!paragraph.skip) {
            const { element, skip, ...record } = paragraph;
            for (const line of record.text.split('\n')) if (line.trim()) paragraphs.push({ ...record, text: line });
          }
          paragraph = null;
        }
        if (tables.at(-1)?.element === e) tables.pop();
        if (shapes.at(-1)?.element === e) shapes.pop();
      }
      if (e.suppressedBranch) suppressed--;
      if (branches.at(-1)?.element === e) branches.pop();
    }
  }
  return { hidden, paragraphs, title: paragraphs.filter(p => p.title && !p.hiddenShape).map(p => p.text).join(' ') || null };
}

export function inspectPresentationDocument(bytes, { signal } = {}) {
  check(signal);
  if (Buffer.isBuffer(bytes) && bytes.length > LIMIT.inputBytes)
    throw Object.assign(new Error('Presentation reads support files up to 10 MiB.'), { code: 'WORKSPACE_DOCUMENT_LIMIT' });
  const zip = zipIndex(bytes);
  if (!zip || !zip.entries.has('[Content_Types].xml')) return null;
  const cache = new Map(); let decodedBytes = 0;
  const readPart = name => {
    check(signal);
    if (cache.has(name)) return cache.get(name);
    if (cache.size >= LIMIT.parts) invalid('Presentation has too many XML parts.');
    const part = zip.read(name); decodedBytes += part.length;
    if (decodedBytes > LIMIT.decodedBytes) invalid('Presentation XML exceeds its decompression bound.');
    const text = xmlText(part); cache.set(name, text); check(signal); return text;
  };
  const contentTypes = new Map(); let contentRoot;
  for (const event of events(readPart('[Content_Types].xml'), signal)) {
    if (event.kind !== 'open') continue;
    const e = event.element;
    if (!e.parent) { if (!is(e, 'content', 'Types')) invalid('Presentation content types root is invalid.'); contentRoot = e; }
    if (!is(e, 'content', 'Override') || e.parent !== contentRoot) continue;
    const name = attr(e, 'PartName'), type = attr(e, 'ContentType');
    if (!name || !name.startsWith('/') || !type) invalid('Presentation content type is invalid.');
    const part = partPath('', name);
    if (contentTypes.has(part)) invalid('Presentation has duplicate content types.');
    contentTypes.set(part, type);
  }
  if (![...contentTypes.values()].includes(MAIN_TYPE)) return null;
  const packageRelations = relationships(readPart('_rels/.rels'), signal);
  const mainRelations = [...packageRelations.values()].filter(rel => relationshipType(rel.type, 'officeDocument'));
  if (mainRelations.length !== 1) invalid('Presentation main document relationship is missing or ambiguous.');
  const mainPart = referencedPart('', mainRelations[0], 'officeDocument');
  if (contentTypes.get(mainPart) !== MAIN_TYPE) invalid('Presentation main document has the wrong content type.');
  const slideIds = []; let mainRoot;
  for (const event of events(readPart(mainPart), signal)) {
    if (event.kind !== 'open') continue;
    const e = event.element;
    if (!e.parent) { if (!is(e, 'presentation', 'presentation')) invalid('Presentation main document root is invalid.'); mainRoot = e; }
    if (!is(e, 'presentation', 'sldId') || !is(e.parent, 'presentation', 'sldIdLst') || e.parent.parent !== mainRoot) continue;
    const id = relationshipId(e);
    if (!id || slideIds.includes(id)) invalid('Presentation slide identity is missing or duplicated.');
    if (slideIds.length >= LIMIT.slides) invalid('Presentation has too many slides.');
    slideIds.push(id);
  }
  const mainRelationshipsPart = relationshipsPath(mainPart);
  const mainRelationships = zip.entries.has(mainRelationshipsPart) ? relationships(readPart(mainRelationshipsPart), signal) : new Map();
  const lines = [], slides = [], visited = new Set(); let totalText = 0;
  const push = entry => {
    totalText += entry.text.length + 1;
    if (totalText > LIMIT.textChars) invalid('Presentation text exceeds its extraction bound.');
    lines.push(entry);
  };
  for (let index = 0; index < slideIds.length; index++) {
    const slide = index + 1, part = referencedPart(mainPart, mainRelationships.get(slideIds[index]), 'slide');
    if (visited.has(part)) invalid('Presentation references the same slide part more than once.');
    visited.add(part);
    const parsed = extractSlide(readPart(part), false, signal), startLine = lines.length + 1;
    const append = (records, section) => {
      for (const record of records) {
        const { title, ...entry } = record;
        const tableLabel = record.table ? '[Table ' + record.table + ', row ' + record.row + ', cell ' + record.column + '] ' : '';
        push({ ...entry, slide, section, hiddenSlide: parsed.hidden,
          text: (record.hiddenShape ? '[Hidden shape] ' : '') + tableLabel + record.text });
      }
    };
    push({ slide, section: 'slide', hiddenSlide: parsed.hidden, text: '[Slide ' + slide + (parsed.hidden ? ' — hidden' : '') + ']' });
    append(parsed.paragraphs, 'slide');
    const slideRelationshipsPart = relationshipsPath(part);
    const relations = zip.entries.has(slideRelationshipsPart) ? relationships(readPart(slideRelationshipsPart), signal) : new Map();
    const notesRelations = [...relations.values()].filter(rel => relationshipType(rel.type, 'notesSlide'));
    if (notesRelations.length > 1) invalid('Presentation slide has ambiguous speaker notes.');
    let notesStartLine = null;
    if (notesRelations.length) {
      const notesPart = referencedPart(part, notesRelations[0], 'notesSlide'), notes = extractSlide(readPart(notesPart), true, signal);
      notesStartLine = lines.length + 1;
      push({ slide, section: 'notes', hiddenSlide: parsed.hidden, text: '[Speaker notes — slide ' + slide + ']' });
      append(notes.paragraphs, 'notes');
    }
    slides.push({ slide, title: parsed.title, hidden: parsed.hidden, startLine, endLine: lines.length, notesStartLine });
  }
  check(signal);
  return { format: 'pptx', reader: 'presentationml-v1', text: lines.map(line => line.text).join('\n'), lines, slides,
    slideCount: slides.length, coverage: PRESENTATION_TEXT_COVERAGE };
}
