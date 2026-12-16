#!/usr/bin/env node
// Reclaim an oversized operational-effects journal.
//
// Older builds stored every native tool result inline in the receipt row. A
// single browser observation carries a full page snapshot, so the journal grew
// to hundreds of megabytes and every write blocked the main process. This
// script moves oversized inline results into the same content-addressed
// sidecars the runtime uses and then vacuums the journal. Receipts, evidence
// and state are preserved; only the payload location changes.
//
// This is an offline maintenance operation. It refuses to run while BLACKICE
// is running, and it holds the journal's own ownership lock for the whole
// operation so no receipt can be written while it works.
//
// Usage:
//   node scripts/compact-operational-effects.mjs [profile-dir] [--prune]
//
// --prune additionally removes sidecar files that no receipt references.
import { DatabaseSync } from 'node:sqlite';
import { promises as fs } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

const args = process.argv.slice(2);
const prune = args.includes('--prune');
const profile = args.find(arg => !arg.startsWith('--')) || process.env.BLACKICE_PROFILE
  || path.join(process.env.APPDATA || '', 'Relay');
const taskState = path.join(profile, 'data', 'task-state');
const threshold = Number(process.env.BLACKICE_EFFECT_INLINE_LIMIT || 65536);

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const alive = pid => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
};

// A legacy patch refusal is settled by reading its retained result. Those
// rows keep their inline payload so the recovery path still works.
const legacyPatchRow = row => row.adapter === 'relay_workspace' && row.action === 'patch'
  && row.effect === 'interact' && row.deliveryState === 'returned';

async function assertAppStopped() {
  let runtime;
  try { runtime = JSON.parse(await fs.readFile(path.join(profile, 'desktop-runtime.json'), 'utf8')); }
  catch { runtime = null; }
  if (runtime && alive(runtime.pid))
    throw new Error('BLACKICE is running (pid ' + runtime.pid + '). Stop it before compacting.');
}

// Take the journal's own ownership lock. BLACKICE creates and releases this
// lock around each write, so holding it keeps the app out of the journal.
async function claimOwnership(file) {
  const lockFile = file.replace(/\.effects$/, '') + '.lock';
  const token = randomUUID();
  let handle;
  try {
    handle = await fs.open(lockFile, 'wx');
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let holder;
    try { holder = JSON.parse(await fs.readFile(lockFile, 'utf8')); } catch { holder = null; }
    if (holder && alive(holder.pid))
      throw new Error('Another BLACKICE process owns this journal (pid ' + holder.pid + ').');
    handle = await fs.open(lockFile, 'w');
  }
  try {
    await handle.writeFile(JSON.stringify({ pid: process.pid, token, at: new Date().toISOString() }));
    await handle.sync();
  } finally {
    await handle.close();
  }
  return async () => { await fs.rm(lockFile, { force: true }).catch(() => {}); };
}

// Publish the sidecar only when its bytes verify. A pre-existing file at the
// same content address is rewritten when it does not match.
async function publish(file, value) {
  const bytes = Buffer.from(JSON.stringify(value), 'utf8');
  const sha256 = digest(bytes);
  const directory = file + '.results';
  const target = path.join(directory, sha256 + '.json');
  try {
    const info = await fs.stat(target);
    if (info.size === bytes.length) {
      const existing = await fs.readFile(target);
      if (digest(existing) === sha256) return { sha256, bytes: bytes.length };
    }
  } catch {}
  await fs.mkdir(directory, { recursive: true });
  const temporary = target + '.' + process.pid + '.tmp';
  let handle;
  try {
    handle = await fs.open(temporary, 'w', 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.rename(temporary, target);
    try {
      const directoryHandle = await fs.open(directory, 'r');
      try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
    } catch { /* Directory fsync is not available on every platform. */ }
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
  return { sha256, bytes: bytes.length };
}

async function compact(file) {
  const database = file + '.sqlite';
  let stat;
  try { stat = await fs.stat(database); } catch { return null; }
  const release = await claimOwnership(file);
  const db = new DatabaseSync(database);
  const moved = { receipts: 0, bytes: 0 };
  let readable = true;
  try {
    db.exec('PRAGMA busy_timeout=5000;');
    const rows = db.prepare('SELECT seq,payload FROM receipts ORDER BY seq').iterate();
    // Compare-and-swap on the observed payload: a receipt that changed under
    // this script is never overwritten with a stale copy.
    const update = db.prepare('UPDATE receipts SET payload=? WHERE seq=? AND payload=?');
    let pending = [];
    const flush = () => {
      if (!pending.length) return;
      db.exec('BEGIN IMMEDIATE');
      for (const [payload, seq, previous] of pending) {
        if (update.run(payload, seq, previous).changes !== 1)
          throw new Error('Receipt ' + seq + ' changed during compaction. Stop BLACKICE and retry.');
      }
      db.exec('COMMIT');
      pending = [];
    };
    for (const row of rows) {
      let value;
      try { value = JSON.parse(row.payload); }
      catch {
        // An unreadable receipt is preserved, but its sidecars are not pruned.
        readable = false;
        continue;
      }
      if (Buffer.byteLength(row.payload, 'utf8') <= threshold) continue;
      if (!value || value.result === undefined) continue;
      if (legacyPatchRow(value)) continue;
      const size = await publish(file, value.result);
      delete value.result;
      delete value.packedResult;
      value.resultRef = { sha256: size.sha256, bytes: size.bytes };
      pending.push([JSON.stringify(value), row.seq, row.payload]);
      moved.receipts++;
      moved.bytes += size.bytes;
      if (pending.length >= 100) flush();
    }
    flush();
    db.exec('VACUUM');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    db.close();
    await release();
    throw error;
  }
  const result = { database, beforeMB: +(stat.size / 1048576).toFixed(1), afterMB: +((await fs.stat(database)).size / 1048576).toFixed(1), ...moved };
  if (prune) {
    if (!readable) {
      result.pruned = false;
      result.pruneReason = 'A receipt payload was unreadable; its sidecars were preserved.';
    } else {
      // Re-read every receipt inside the journal lock so no reference is
      // missing from the set of digests that must survive.
      const referenced = new Set();
      for (const row of db.prepare('SELECT payload FROM receipts').all()) {
        let value;
        try { value = JSON.parse(row.payload); } catch { referenced.add(null); continue; }
        if (value?.resultRef?.sha256) referenced.add(value.resultRef.sha256);
      }
      const directory = file + '.results';
      let removed = 0, reclaimed = 0;
      const names = await fs.readdir(directory).catch(() => []);
      for (const name of names) {
        if (!name.endsWith('.json')) continue;
        const digestName = name.slice(0, -'.json'.length);
        if (referenced.has(digestName)) continue;
        const target = path.join(directory, name);
        const size = (await fs.stat(target).catch(() => null))?.size || 0;
        if (await fs.rm(target, { force: true }).then(() => true).catch(() => false)) { removed++; reclaimed += size; }
      }
      result.removedSidecars = removed;
      result.reclaimedMB = +(reclaimed / 1048576).toFixed(1);
    }
  }
  db.close();
  await release();
  return result;
}

await assertAppStopped();
const files = (await fs.readdir(taskState).catch(() => []))
  .filter(name => name.startsWith('native-effects-') && name.endsWith('.effects.sqlite'))
  .map(name => path.join(taskState, name.slice(0, -'.sqlite'.length)));
if (!files.length) {
  console.log('No operational-effects journal found in ' + taskState);
  process.exit(0);
}
for (const file of files) {
  const result = await compact(file);
  if (result) console.log(JSON.stringify(result));
}
