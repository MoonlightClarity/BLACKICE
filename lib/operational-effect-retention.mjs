// Reclaim retained operation receipts and the content-addressed sidecars they reference.
// A receipt records that an external action happened. Its sidecar holds the captured
// result. Both are per-chat state: when the user removes a chat for good, its
// receipts and results go with it, exactly like the saved conversation.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const fail = (message, code = 'EFFECT_RETENTION_UNAVAILABLE') => Object.assign(new Error(message), { code, status: 409 });
const EFFECT_LEDGER = /^native-effects-[0-9a-f]{32}\.json\.effects\.sqlite$/;
const SIDECAR_NAME = /^([a-f0-9]{64})\.json$/;

/** Every operational effect ledger stored in this profile. */
export async function effectLedgers(dataDir, io = fs) {
  const directory = path.join(dataDir, 'task-state');
  let names = [];
  try { names = await io.readdir(directory); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const ledgers = [];
  for (const name of names.sort()) {
    if (!EFFECT_LEDGER.test(name)) continue;
    const sqlite = path.join(directory, name);
    // The legacy journal may already be gone; the ledger database is authoritative.
    const journal = sqlite.replace(/\.sqlite$/, '');
    ledgers.push({ name: journal.slice(directory.length + 1), journal, sqlite, results: journal + '.results' });
  }
  return ledgers;
}

async function exists(file, io) {
  try { const stat = await io.stat(file); return stat.isFile() ? stat : null; } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

/** Sidecar digests still referenced by a receipt in this ledger. */
export function sidecarReferences(sqliteFile) {
  let db;
  try { db = new DatabaseSync(sqliteFile, { readOnly: true }); } catch { return new Set(); }
  try {
    const rows = db.prepare("SELECT payload FROM receipts WHERE payload LIKE '%resultRef%'").all();
    const references = new Set();
    for (const row of rows) {
      try {
        const value = JSON.parse(row.payload);
        const digest = value?.resultRef?.sha256;
        if (typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest)) references.add(digest);
      } catch { /* A damaged receipt cannot reference a sidecar. */ }
    }
    return references;
  } finally { db.close(); }
}

/** Result sidecars stored beside this ledger. */
export async function effectSidecars(ledger, io = fs) {
  let names = [];
  try { names = await io.readdir(ledger.results); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const sidecars = [];
  for (const name of names.sort()) {
    const match = SIDECAR_NAME.exec(name);
    if (!match) continue;
    const file = path.join(ledger.results, name);
    const stat = await exists(file, io);
    if (!stat) continue;
    sidecars.push({ sha256: match[1], name, file, bytes: stat.size });
  }
  return sidecars;
}

/** Receipts grouped by the chat that owns them. */
export function effectReceiptOwners(sqliteFile) {
  let db;
  try { db = new DatabaseSync(sqliteFile, { readOnly: true }); } catch { return []; }
  try {
    return db.prepare('SELECT task_id, COUNT(*) AS receipts FROM receipts GROUP BY task_id ORDER BY receipts DESC').all();
  } finally { db.close(); }
}

/**
 * Delete the receipts of the given chats and every sidecar nothing references any more.
 * Returns what was removed. Nothing else is touched: a receipt of a live chat stays.
 */
export async function reclaimEffectReceipts({ dataDir, taskIds = [], io = fs, dryRun = false }) {
  const ids = [...new Set(taskIds.filter(value => typeof value === 'string' && value.length > 0))];
  const summary = { ledgers: 0, receipts: 0, sidecars: 0, bytes: 0, owners: ids.length, dryRun: dryRun === true };
  for (const ledger of await effectLedgers(dataDir, io)) {
    const stat = await exists(ledger.sqlite, io);
    if (!stat) continue;
    summary.ledgers++;
    let db;
    try { db = new DatabaseSync(ledger.sqlite); } catch { continue; }
    try {
      db.exec('PRAGMA busy_timeout=5000');
      const targeted = ids.length
        ? db.prepare(`SELECT operation_id FROM receipts WHERE task_id IN (${ids.map(() => '?').join(',')})`).all(...ids)
        : db.prepare('SELECT operation_id FROM receipts').all();
      if (targeted.length) {
        summary.receipts += targeted.length;
        if (!dryRun) {
          db.exec('BEGIN IMMEDIATE');
          try {
            const dropResource = db.prepare('DELETE FROM resources WHERE operation_id=?');
            const dropReceipt = db.prepare('DELETE FROM receipts WHERE operation_id=?');
            for (const row of targeted) { dropResource.run(row.operation_id); dropReceipt.run(row.operation_id); }
            db.exec('COMMIT');
          } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
          try { db.exec('VACUUM'); } catch { /* Another reader may hold the file; freed pages are reclaimed later. */ }
        }
      }
    } finally { db.close(); }
    // Only now are the removed receipts unable to reference their sidecars.
    const references = sidecarReferences(ledger.sqlite);
    for (const sidecar of await effectSidecars(ledger, io)) {
      if (references.has(sidecar.sha256)) continue;
      summary.sidecars++;
      summary.bytes += sidecar.bytes;
      if (!dryRun) await io.rm(sidecar.file, { force: true });
    }
  }
  return summary;
}

/** Sidecar bytes and receipt counts per ledger, for the storage report. */
export async function effectRetentionOverview({ dataDir, io = fs } = {}) {
  const ledgers = [];
  let journalBytes = 0, sidecarBytes = 0, sidecarFiles = 0, receipts = 0, orphanBytes = 0, orphanFiles = 0;
  for (const ledger of await effectLedgers(dataDir, io)) {
    const stat = await exists(ledger.sqlite, io);
    if (!stat) continue;
    const owners = effectReceiptOwners(ledger.sqlite);
    const count = owners.reduce((sum, row) => sum + row.receipts, 0);
    const references = sidecarReferences(ledger.sqlite);
    const sidecars = await effectSidecars(ledger, io);
    let bytes = 0;
    for (const sidecar of sidecars) {
      bytes += sidecar.bytes;
      if (!references.has(sidecar.sha256)) { orphanBytes += sidecar.bytes; orphanFiles++; }
    }
    journalBytes += stat.size;
    sidecarBytes += bytes;
    sidecarFiles += sidecars.length;
    receipts += count;
    ledgers.push({ name: ledger.name, journalBytes: stat.size, receipts: count, chats: owners.length, sidecarBytes: bytes, sidecarFiles: sidecars.length, orphanBytes, orphanFiles });
  }
  return { ledgers, journalBytes, sidecarBytes, sidecarFiles, receipts, orphanBytes, orphanFiles };
}
