/**
 * Bounded OOXML Word reader. It reads the source DOCX in memory, not a
 * converted/edited user file; only verified WordprocessingML parts are used.
 * No external ZIP command, platform Office automation or runtime npm package.
 */
import { inflateRawSync } from 'node:zlib';

export const WORD_DOCUMENT_FORMAT = 'docx';
export const WORD_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const LIMIT = Object.freeze({ entries: 4096, partBytes: 8 * 1024 * 1024, decodedBytes: 32 * 1024 * 1024, textChars: 290000, parts: 40 });
const MAGIC = Object.freeze({ central: 0x02014b50, end: 0x06054b50, local: 0x04034b50 });
const hashTable = Array.from({ length: 256 }, (_, i) => {
  let n = i; for (let j = 0; j < 8; j++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1;
  return n >>> 0;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const b of bytes) crc = hashTable[(crc ^ b) & 255] ^ crc >>> 8;
  return (crc ^ 0xffffffff) >>> 0;
}
function invalid(message, code = 'OFFICE_DOCUMENT_INVALID') {
  throw Object.assign(new Error(message), { code });
}
function bounded(condition, message) { if (!condition) invalid(message); }
export function zipIndex(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 22 || bytes.readUInt32LE(0) !== MAGIC.local) return null;
  let end = -1;
  for (let p = bytes.length - 22; p >= Math.max(0, bytes.length - 65557); p--) {
    if (bytes.readUInt32LE(p) === MAGIC.end && p + 22 + bytes.readUInt16LE(p + 20) === bytes.length) { end = p; break; }
  }
  if (end < 0) invalid('Office archive central directory is missing or damaged.');
  bounded(bytes.readUInt16LE(end + 4) === 0 && bytes.readUInt16LE(end + 6) === 0,
    'Multi-disk ZIP archives are not supported.');
  const count = bytes.readUInt16LE(end + 10), size = bytes.readUInt32LE(end + 12), offset = bytes.readUInt32LE(end + 16);
  bounded(count === bytes.readUInt16LE(end + 8) && count <= LIMIT.entries &&
    size !== 0xffffffff && offset !== 0xffffffff && offset + size === end,
    'Office archive directory is incomplete or exceeds the bound.');
  const entries = new Map();
  let cursor = offset;
  for (let i = 0; i < count; i++) {
    bounded(cursor + 46 <= end && bytes.readUInt32LE(cursor) === MAGIC.central, 'Invalid Office archive entry.');
    const flags = bytes.readUInt16LE(cursor + 8), method = bytes.readUInt16LE(cursor + 10);
    const sizeCompressed = bytes.readUInt32LE(cursor + 20), sizeRaw = bytes.readUInt32LE(cursor + 24);
    const filenameLength = bytes.readUInt16LE(cursor + 28), extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32), localOffset = bytes.readUInt32LE(cursor + 42);
    const next = cursor + 46 + filenameLength + extraLength + commentLength;
    bounded(next <= end && filenameLength > 0, 'Invalid Office archive entry length.');
    let name;
    try { name = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(cursor + 46, cursor + 46 + filenameLength)); }
    catch { invalid('Office archive uses an unsupported part name.'); }
    bounded(!name.startsWith('/') && !name.includes('\\') && !name.split('/').includes('..') && !name.includes('\0') &&
      !entries.has(name) && !(flags & 1) && [0, 8].includes(method) &&
      sizeRaw !== 0xffffffff && sizeCompressed !== 0xffffffff && localOffset !== 0xffffffff,
    'Encrypted, duplicated or invalid Office archive entry.');
    entries.set(name, { name, flags, method, sizeCompressed, sizeRaw, localOffset, crc: bytes.readUInt32LE(cursor + 16), filenameLength });
    cursor = next;
  }
  bounded(cursor === end, 'Office archive directory has unexpected trailing data.');
  const read = name => {
    const info = entries.get(name);
    if (!info) invalid('The Office package is missing ' + name + '.');
    bounded(info.sizeRaw <= LIMIT.partBytes && info.sizeCompressed <= bytes.length,
      'An Office XML part exceeds its decompression limit.');
    const start = info.localOffset;
    bounded(start + 30 <= bytes.length && bytes.readUInt32LE(start) === MAGIC.local &&
      bytes.readUInt16LE(start + 8) === info.method, 'Office archive local header is invalid.');
    const nameLength = bytes.readUInt16LE(start + 26), extraLength = bytes.readUInt16LE(start + 28);
    const dataStart = start + 30 + nameLength + extraLength;
    bounded(nameLength === info.filenameLength && dataStart + info.sizeCompressed <= offset &&
      bytes.subarray(start + 30, start + 30 + nameLength).equals(Buffer.from(name, 'utf8')),
    'Office archive part offset is invalid.');
    const compressed = bytes.subarray(dataStart, dataStart + info.sizeCompressed);
    let content;
    try {
      content = info.method === 8 ? inflateRawSync(compressed, { maxOutputLength: LIMIT.partBytes }) : compressed;
    } catch { invalid('Office archive contains a damaged or oversized compressed part.'); }
    bounded(content.length === info.sizeRaw && crc32(content) === info.crc,
      'Office archive part failed its size or checksum verification.');
    return content;
  };
  return { entries, read };
}
export function xmlText(bytes) {
  let value;
  try { value = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { invalid('Office XML is not valid UTF-8.'); }
  value = value.replace(/^\uFEFF/, '');
  if (/<!DOCTYPE|<!ENTITY|<!\[CDATA\[/i.test(value)) invalid('Office XML contains unsupported declarations.');
  return value;
}
export function decoded(value) {
  if (/&(?!(?:amp|lt|gt|quot|apos|#x[0-9a-f]+|#[0-9]+);)/i.test(value))
    invalid('Office XML contains an unsupported entity reference.');
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi, (entity, name) => {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[name.toLowerCase()];
    if (named !== undefined) return named;
    const point = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    if (!(point > 0 && point <= 0x10ffff) || point >= 0xd800 && point <= 0xdfff) invalid('Invalid Office XML character reference.');
    return String.fromCodePoint(point);
  });
}
const WORD_NAMESPACES = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);

/** Walk a bounded XML part without expanding it into a tree. */
function* wordEvents(xml) {
  const stack = [], bindings = new Map();
  const wordName = qname => {
    const colon = qname.indexOf(':');
    const prefix = colon < 0 ? '' : qname.slice(0, colon);
    return bindings.get(prefix) ? qname.slice(colon + 1) : null;
  };
  const close = element => {
    for (const [prefix, previous] of element.rebound) {
      if (previous === undefined) bindings.delete(prefix);
      else bindings.set(prefix, previous);
    }
  };
  let pos = 0, tags = 0;
  while (pos < xml.length) {
    if (++tags > 1000000) invalid('Office document has too many XML elements.');
    const next = xml.indexOf('<', pos);
    if (next < 0) { if (xml.slice(pos).trim()) invalid('Unexpected Office XML text.'); break; }
    const parent = stack.at(-1);
    if (next > pos && parent?.name === 't') yield { kind: 'text', value: xml.slice(pos, next) };
    if (xml.startsWith('<!--', next)) {
      const end = xml.indexOf('-->', next + 4);
      if (end < 0) invalid('Office XML comment is unclosed.');
      pos = end + 3; continue;
    }
    let end = next + 1, quote = '';
    for (; end < xml.length; end++) {
      const c = xml[end];
      if (quote) { if (c === quote) quote = ''; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
    }
    if (end === xml.length) invalid('Office XML tag is unclosed.');
    const raw = xml.slice(next + 1, end);
    pos = end + 1;
    if (/^\?xml\b/i.test(raw)) continue;
    const match = /^\/?([A-Za-z_][\w.:-]*)(?=\s|\/|$)/.exec(raw);
    if (!match) invalid('Unsupported Office XML markup.');
    const qname = match[1];
    if (raw[0] === '/') {
      const element = stack.pop();
      if (!element || element.qname !== qname) invalid('Office XML elements are not properly nested.');
      yield { kind: 'close', element };
      close(element);
      continue;
    }
    const attrs = Object.create(null), rebound = [];
    const attributes = [];
    const attribute = /\s+([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gy;
    let cursor = match[0].length;
    attribute.lastIndex = cursor;
    for (let entry; (entry = attribute.exec(raw));) {
      attributes.push(entry);
      cursor = attribute.lastIndex;
    }
    if (!/^\s*\/?$/.test(raw.slice(cursor))) invalid('Office XML has an invalid attribute.');
    for (const [, key, double, single] of attributes) {
      if (key !== 'xmlns' && !key.startsWith('xmlns:')) continue;
      const prefix = key.slice(6);
      rebound.push([prefix, bindings.get(prefix)]);
      bindings.set(prefix, WORD_NAMESPACES.has(double ?? single));
    }
    for (const [, key, double, single] of attributes) {
      const local = key.includes(':') && wordName(key);
      if (local) attrs[local] = decoded(double ?? single);
    }
    const element = { qname, name: wordName(qname), attrs, parent, rebound };
    yield { kind: 'open', element };
    if (raw.endsWith('/')) {
      yield { kind: 'close', element };
      close(element);
    } else stack.push(element);
  }
  if (stack.length) invalid('Office XML document is incomplete.');
}

function listLevel(value) {
  return /^[0-8]$/.test(value) ? Number(value) : null;
}

function readNumbering(xml) {
  const abstracts = new Map(), instances = new Map();
  for (const { kind, element } of wordEvents(xml)) {
    if (kind !== 'open') continue;
    const { name, attrs, parent } = element;
    if (name === 'abstractNum' && parent?.name === 'numbering') {
      element.levels = new Map();
      abstracts.set(attrs.abstractNumId, element.levels);
    }
    if (name === 'num' && parent?.name === 'numbering') {
      element.instance = { overrides: new Map() };
      instances.set(attrs.numId, element.instance);
    }
    if (name === 'abstractNumId' && parent?.instance) parent.instance.abstract = attrs.val;
    if (name === 'lvlOverride' && parent?.instance && listLevel(attrs.ilvl) !== null) {
      element.override = {};
      parent.instance.overrides.set(Number(attrs.ilvl), element.override);
    }
    if (name === 'startOverride' && parent?.override) parent.override.startOverride = attrs.val;
    if (name === 'lvl' && listLevel(attrs.ilvl) !== null) {
      element.level = {};
      if (parent?.levels) parent.levels.set(Number(attrs.ilvl), element.level);
      if (parent?.override) parent.override.level = element.level;
    }
    if (parent?.level && ['start', 'numFmt', 'lvlText', 'lvlRestart'].includes(name)) parent.level[name] = attrs.val;
    if (parent?.level && name === 'isLgl') parent.level.legal = !['false', '0', 'off'].includes(attrs.val);
  }
  return { abstracts, instances };
}

function listNumber(value, format) {
  if (format === 'decimal') return String(value);
  if (format === 'decimalZero') return String(value).padStart(2, '0');
  if (['lowerLetter', 'upperLetter'].includes(format) && value > 0 && value <= 26) {
    return String.fromCharCode((format === 'lowerLetter' ? 96 : 64) + value);
  }
  return null;
}

/** Each Word story has its own list counters, indexed by concrete numbering instance. */
function listLabels(numbering) {
  const counters = new Map();
  const definition = (instance, index) => {
    const base = numbering.abstracts.get(instance.abstract)?.get(index);
    const override = instance.overrides.get(index);
    if (!base && !override?.level) return null;
    const level = { ...base, ...override?.level };
    const start = Number(override?.startOverride ?? level.start ?? 0);
    return { ...level, start: Number.isSafeInteger(start) ? start : 0 };
  };
  return (id, index) => {
    if (id === null || id === '0') return '';
    const instance = numbering?.instances.get(id);
    const level = instance && definition(instance, index);
    if (!level) return '[list item]';
    if (!counters.has(id)) counters.set(id, []);
    const counts = counters.get(id);
    counts[index] = counts[index] === undefined ? level.start : counts[index] + 1;
    for (let lower = index + 1; lower < counts.length; lower++) {
      const child = definition(instance, lower);
      const restart = Number(child?.lvlRestart ?? lower);
      if (restart > 0 && index < restart) counts[lower] = undefined;
    }
    if (level.numFmt === 'none') return '';
    if (level.lvlText === undefined) return '[list item]';
    let supported = true;
    bounded(level.lvlText.length <= LIMIT.textChars, 'Word document list label exceeds the readiness source budget.');
    const label = level.lvlText.replace(/%([1-9])/g, (_, reference) => {
      const position = Number(reference) - 1, other = definition(instance, position);
      if (!other || position > index) { supported = false; return ''; }
      const format = level.legal ? 'decimal' : other.numFmt ?? 'decimal';
      const display = listNumber(counts[position] ?? other.start, format);
      if (display === null) supported = false;
      return display ?? '';
    });
    return supported ? label : '[list item]';
  };
}

function wordLines(xml, numbering) {
  const lines = [], tables = [], labelFor = listLabels(numbering);
  let paragraph = null, omitted = null, note = null, textChars = 0, paragraphChars = 0;
  const addLine = line => {
    textChars += line.length + 1;
    bounded(textChars <= LIMIT.textChars + 1, 'Word document text exceeds the bounded readiness source budget.');
    lines.push(line);
  };
  for (const { kind, element, value } of wordEvents(xml)) {
    if (omitted) {
      if (kind === 'close' && element === omitted) omitted = null;
      continue;
    }
    if (kind === 'text') {
      if (paragraph) paragraph.text += decoded(value);
      continue;
    }
    const { name, parent, attrs } = element;
    if (kind === 'open') {
      if (name === 'del' || name === 'moveFrom' ||
          (['footnote', 'endnote'].includes(name) && attrs.type && attrs.type !== 'normal')) {
        omitted = element;
        continue;
      }
      if (name === 'footnote' || name === 'endnote') {
        note = attrs.id === undefined ? null : '[' + name + ' ' + attrs.id + ']';
      }
      if (name === 'tbl') tables.push({ row: null, cell: null });
      if (name === 'tr' && tables.length) tables.at(-1).row = [];
      if (name === 'tc' && tables.length) tables.at(-1).cell = [];
      if (name === 'p') paragraph = { text: '', numId: null, level: 0 };
      if (name === 'vanish' && parent?.name === 'rPr' && parent.parent?.name === 'r' &&
          !['0', 'false', 'off'].includes(attrs.val)) {
        omitted = parent.parent;
        continue;
      }
      if (!paragraph) continue;
      if (parent?.name === 'numPr' && parent.parent?.name === 'pPr' && parent.parent.parent?.name === 'p') {
        if (name === 'numId') paragraph.numId = attrs.val ?? null;
        if (name === 'ilvl') paragraph.level = listLevel(attrs.val);
      }
      if (name === 'footnoteReference' || name === 'endnoteReference') {
        if (attrs.id !== undefined) paragraph.text += '[' + name.slice(0, -9) + ' ' + attrs.id + ']';
      }
      if (name === 'tab') paragraph.text += '\t';
      if (name === 'br' || name === 'cr') paragraph.text += '\n';
      if (name === 'noBreakHyphen') paragraph.text += '\u2011';
      continue;
    }
    if (name === 'p' && paragraph) {
      const label = labelFor(paragraph.numId, paragraph.level);
      const content = paragraph.text.replace(/\u0000/g, '').trim();
      if (content || label) {
        const line = [note, label, content].filter(Boolean).join(' ');
        note = null;
        paragraphChars += line.length;
        bounded(paragraphChars <= LIMIT.textChars, 'Word document text exceeds the bounded readiness source budget.');
        if (tables.at(-1)?.cell) tables.at(-1).cell.push(line);
        else addLine(line);
      }
      paragraph = null;
    }
    if (name === 'tc' && tables.length) {
      const table = tables.at(-1);
      table.row?.push((table.cell || []).join(' ; '));
      table.cell = null;
    }
    if (name === 'tr' && tables.length) {
      const table = tables.at(-1);
      if (table.row?.length) addLine('| ' + table.row.map(c => c.replace(/\|/g, '\\|')).join(' | ') + ' |');
      table.row = null;
    }
    if (name === 'tbl') tables.pop();
    if (name === 'footnote' || name === 'endnote') note = null;
  }
  return lines;
}
export function inspectWordDocument(bytes, { signal } = {}) {
  signal?.throwIfAborted();
  const zip = zipIndex(bytes);
  if (!zip || !zip.entries.has('word/document.xml') || !zip.entries.has('[Content_Types].xml')) return null;
  const types = xmlText(zip.read('[Content_Types].xml'));
  if (!types.includes(WORD_MIME + '.main+xml') && !types.includes('wordprocessingml.document.main+xml')) return null;
  const parts = ['word/document.xml', ...[...zip.entries.keys()].filter(name =>
    /^word\/(?:header|footer)\d+\.xml$/.test(name) || /^word\/(?:footnotes|endnotes)\.xml$/.test(name)).sort()];
  const numberingPart = 'word/numbering.xml';
  const hasNumbering = zip.entries.has(numberingPart);
  bounded(parts.length + Number(hasNumbering) <= LIMIT.parts, 'Office document has too many XML sections.');
  let totalXml = 0;
  const readPart = name => {
    signal?.throwIfAborted();
    const raw = zip.read(name);
    totalXml += raw.length;
    bounded(totalXml <= LIMIT.decodedBytes, 'Office document exceeds its decoded XML budget.');
    return xmlText(raw);
  };
  const numbering = hasNumbering ? readNumbering(readPart(numberingPart)) : null;
  const sections = [];
  for (const name of parts) {
    const lines = wordLines(readPart(name), numbering);
    if (lines.length) sections.push({ part: name, lines });
  }
  const body = sections.find(section => section.part === 'word/document.xml');
  if (!body?.lines.length) invalid('The Word document contains no readable text; embedded images may require visual review.', 'OFFICE_DOCUMENT_UNREADABLE');
  const text = sections.map(section => (section.part === 'word/document.xml' ? '' : '[' + section.part + ']\n') + section.lines.join('\n')).join('\n\n');
  bounded(text.length <= LIMIT.textChars, 'Word document text exceeds the bounded readiness source budget.');
  return {
    format: WORD_DOCUMENT_FORMAT, mime: WORD_MIME, extension: 'docx',
    text, lineCount: text.split('\n').length, characterCount: text.length,
    sectionCount: sections.length, reader: 'wordprocessingml-v1'
  };
}
