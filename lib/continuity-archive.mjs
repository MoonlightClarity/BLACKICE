import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const hash = value => createHash('sha256').update(value).digest('hex');
const digestName = /^[a-f0-9]{64}\.txt$/;
const manifestName = /^[a-f0-9]{64}\.manifest\.json$/;
const format = 'blackice-continuity-v1';
const partChars = 65536;
const invalid = reason => Object.assign(new Error('Invalid saved continuity archive: ' + reason), {code:'CONTEXT_ARCHIVE_INVALID'});

export function archiveManifestParts(manifest, filename) {
  const name = path.basename(filename);
  if (!manifestName.test(name) || manifest?.format !== format || manifest.sha256 !== name.slice(0,64) ||
      !Number.isSafeInteger(manifest.bytes) || manifest.bytes <= 0 || !Array.isArray(manifest.parts) ||
      !manifest.parts.length || manifest.parts.length > 1000000) throw invalid('invalid index');
  let bytes = 0;
  const names = manifest.parts.map(part => {
    if (!digestName.test(part?.file) || !Number.isSafeInteger(part.bytes) || part.bytes <= 0 || part.bytes > 4*partChars)
      throw invalid('invalid text part');
    bytes += part.bytes;
    return part.file;
  });
  if (bytes !== manifest.bytes) throw invalid('incorrect total length');
  return names;
}

export function continuityArchivePath(directory, text, share) {
  return path.join(directory, hash(text) + (share && text.length >= 256*1024 ? '.manifest.json' : '.txt'));
}

function checkedPath(directory, file) {
  const resolved = path.resolve(file);
  if (path.dirname(resolved) !== path.resolve(directory) ||
      !(digestName.test(path.basename(resolved)) || manifestName.test(path.basename(resolved)))) throw invalid('path');
  return resolved;
}

async function readRegular(file) {
  const st = await fs.lstat(file);
  if (!st.isFile()) throw invalid('expected a regular file');
  return fs.readFile(file);
}

export async function readContinuityArchive(directory, file) {
  const selected = checkedPath(directory, file), data = await readRegular(selected);
  const name = path.basename(selected);
  if (digestName.test(name)) {
    if (hash(data) !== name.slice(0,64)) throw invalid('transcript changed');
    return data.toString('utf8');
  }
  let manifest;
  try { manifest = JSON.parse(data); } catch { throw invalid('unreadable index'); }
  const names = archiveManifestParts(manifest, name), digest = createHash('sha256'), text = [];
  for (let i=0; i<names.length; i++) {
    const part = await readRegular(path.join(directory,names[i]));
    if (part.length !== manifest.parts[i].bytes || hash(part) !== names[i].slice(0,64)) throw invalid('text part changed');
    digest.update(part); text.push(part.toString('utf8'));
  }
  if (digest.digest('hex') !== manifest.sha256) throw invalid('transcript changed');
  return text.join('');
}

// Start the next part at a stable turn boundary when possible. Pool small
// turns so thousands of short messages do not each cost a file and index row.
function* textParts(text) {
  const turns = /(?=\n\nTURN [A-Za-z0-9_-]{1,100} \(task [A-Za-z0-9_-]{1,100}\))/g;
  const minimum = partChars / 4;
  let pending = '';
  for (const turn of text.split(turns)) {
    if (pending.length >= minimum && (turn.length >= minimum || pending.length >= partChars / 2 ||
        hash(turn.slice(0,128)).startsWith('0'))) {
      yield pending;
      pending = '';
    }
    const combined = pending + turn;
    let start = 0;
    while (combined.length - start > partChars) {
      let end = start + partChars;
      if (/[\uD800-\uDBFF]/.test(combined[end-1])) end--;
      yield combined.slice(start,end);
      start = end;
    }
    pending = combined.slice(start);
  }
  if (pending) yield pending;
}

const verified = new Map();
const pending = new Map();
function signature(st) { return [st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join(':'); }
async function saveExact(file, bytes) {
  const existing = pending.get(file);
  if (existing) return existing;
  const write = publishVerified(file,bytes);
  pending.set(file,write);
  try { await write; } finally { pending.delete(file); }
}

async function publishVerified(file, bytes) {
  // All destinations are content-addressed. A re-created or changed entry must
  // verify again; the bounded cache skips repeatedly reading immutable parts.
  try {
    const st = await fs.lstat(file,{bigint:true});
    if (!st.isFile()) throw invalid('expected a regular file');
    const stamp = signature(st);
    if (verified.get(file) === stamp) return;
    if (!(await fs.readFile(file)).equals(bytes)) throw invalid('existing content differs');
    verified.set(file,stamp);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const tmp = file+'.'+randomUUID()+'.tmp';
    try {
      const f = await fs.open(tmp,'wx',0o600);
      try { await f.writeFile(bytes); await f.sync(); } finally { await f.close(); }
      await fs.rename(tmp,file);
      verified.set(file,signature(await fs.lstat(file,{bigint:true})));
    } finally { await fs.rm(tmp,{force:true}); }
  }
  if (verified.size>4096) verified.delete(verified.keys().next().value);
}

export async function writeContinuityArchive(directory, file, text) {
  const selected = checkedPath(directory,file);
  const sha256 = hash(text);
  if (path.basename(selected).slice(0,64) !== sha256) throw invalid('source digest differs');
  await fs.mkdir(directory,{recursive:true});
  if (digestName.test(path.basename(selected))) return saveExact(selected,Buffer.from(text));
  let previous;
  try { previous = await readRegular(selected); } catch(error) { if(error.code!=='ENOENT') throw error; }
  if (previous) {
    // An earlier writer may have used different boundaries for exactly the same
    // transcript. Honor its immutable index and repair any removed text parts.
    let manifest;
    try { manifest=JSON.parse(previous); } catch { throw invalid('unreadable index'); }
    const names=archiveManifestParts(manifest,selected), source=Buffer.from(text);
    if (manifest.bytes!==source.length) throw invalid('source length differs');
    let start=0;
    for (let i=0; i<names.length; i++) {
      const end=start+manifest.parts[i].bytes, part=source.subarray(start,end);
      if (hash(part)!==names[i].slice(0,64)) throw invalid('source part differs');
      await saveExact(path.join(directory,names[i]),part);
      start=end;
    }
    return;
  }
  const parts = [], saved = new Set();
  for (const part of textParts(text)) {
    const bytes = Buffer.from(part), name = hash(bytes)+'.txt';
    parts.push({file:name,bytes:bytes.length});
    if (!saved.has(name)) { await saveExact(path.join(directory,name),bytes); saved.add(name); }
  }
  const manifest = {format,sha256,bytes:Buffer.byteLength(text),
    read:'Read the sibling UTF-8 text files in parts order. Concatenate their contents without separators to recover the original transcript.',parts};
  archiveManifestParts(manifest, path.basename(selected));
  // Publish the index only after its complete text has been committed.
  await saveExact(selected,Buffer.from(JSON.stringify(manifest,null,2)+'\n'));
}
