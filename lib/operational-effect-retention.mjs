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

/** The task-state store key that owns a ledger. */
export function ledgerStoreKey(ledger) {
  const name = path.basename(String(ledger?.sqlite || ledger?.name || ''));
  const match = /^native-effects-([0-9a-f]{32})\.json\.effects\.sqlite$/.exec(name);
  return match ? 'native-effects-' + match[1] : null;
}

/**
 * Run work under the lock the operational guard uses for this ledger.
 * The guard publishes a captured result and the receipt that references it
 * under the same lock, so holding it here means no receipt is half written.
 */
/** Whether the work for this ledger can be done under the guard's lock. */
export function ledgerLockAvailable(store, ledger) {
  return !!(store && typeof store.enqueue === 'function' && ledgerStoreKey(ledger));
}

export async function withLedgerLock(store, ledger, operation) {
  const key = ledgerStoreKey(ledger);
  if (!store || typeof store.enqueue !== 'function' || !key) return operation();
  return store.enqueue(key, operation);
}

async function exists(file, io) {
  try { const stat = await io.stat(file); return stat.isFile() ? stat : null; } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

/**
 * Sidecar digests still referenced by a receipt in this ledger.
 * A ledger that cannot be read is not a ledger with no references: the read
 * fails loudly so nothing is deleted on a guess.
 */
export function sidecarReferences(sqliteFile) {
  let db;
  try { db = new DatabaseSync(sqliteFile, { readOnly: true }); }
  catch (cause) { throw fail('The operation ledger could not be read. Nothing was removed.', 'EFFECT_LEDGER_UNREADABLE'); }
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
  } catch (cause) {
    throw fail('The operation ledger could not be read. Nothing was removed.', 'EFFECT_LEDGER_UNREADABLE');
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
    sidecars.push({ sha256: match[1], name, file, bytes: stat.size, mtimeMs: stat.mtimeMs });
  }
  return sidecars;
}

/** Receipts grouped by the chat that owns them. */
export function effectReceiptOwners(sqliteFile) {
  let db;
  try { db = new DatabaseSync(sqliteFile, { readOnly: true }); }
  catch (cause) { throw fail('The operation ledger could not be read.', 'EFFECT_LEDGER_UNREADABLE'); }
  try {
    return db.prepare('SELECT task_id, COUNT(*) AS receipts FROM receipts GROUP BY task_id ORDER BY receipts DESC').all();
  } finally { db.close(); }
}

/**
 * Delete the receipts of the given chats and the results only those receipts used.
 * Returns what was removed. Nothing else is touched: a receipt of a live chat stays,
 * a sidecar another receipt still points at stays, and a sidecar that was never
 * referenced by a removed receipt is left to the explicit orphan sweep.
 */
export async function reclaimEffectReceipts({ dataDir, taskIds = [], io = fs, dryRun = false, store = null, chunkSize = 100 }) {
  const ids = [...new Set(taskIds.filter(value => typeof value === 'string' && value.length > 0))];
  const summary = { ledgers: 0, receipts: 0, sidecars: 0, bytes: 0, owners: ids.length, dryRun: dryRun === true, locked: !!(store && typeof store.enqueue === 'function') };
  // An empty selection never means "every receipt in the profile".
  if (!ids.length) return summary;
  for (const ledger of await effectLedgers(dataDir, io)) {
    const stat = await exists(ledger.sqlite, io);
    if (!stat) continue;
    summary.ledgers++;
    if (!ledgerLockAvailable(store, ledger)) summary.locked = false;
    const released = new Set();
    let removedReceipts = false;
    // The receipts of this ledger are removed under the lock the operational
    // guard publishes its receipts under, so a result that a live receipt still
    // needs is never removed underneath it.
    await withLedgerLock(store, ledger, async () => {
      let db;
      try { db = new DatabaseSync(ledger.sqlite); } catch { return; }
      try {
        db.exec('PRAGMA busy_timeout=5000');
        const targeted = db.prepare(`SELECT operation_id,payload FROM receipts WHERE task_id IN (${ids.map(() => '?').join(',')})`).all(...ids);
        // This ledger holds none of these chats: another workspace's ledger stays untouched.
        if (!targeted.length) return;
        summary.receipts += targeted.length;
        for (const row of targeted) {
          try { const digest = JSON.parse(row.payload)?.resultRef?.sha256; if (typeof digest === 'string') released.add(digest); } catch {}
        }
        if (!dryRun) {
          db.exec('BEGIN IMMEDIATE');
          try {
            const dropResource = db.prepare('DELETE FROM resources WHERE operation_id=?');
            const dropReceipt = db.prepare('DELETE FROM receipts WHERE operation_id=?');
            for (const row of targeted) { dropResource.run(row.operation_id); dropReceipt.run(row.operation_id); }
            db.exec('COMMIT');
          } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
          removedReceipts = true;
        }
      } finally { db.close(); }
    });
    // Freed pages are compacted outside the lock: a live call is never made to
    // wait for a whole ledger to be rewritten.
    // Only a ledger that lost receipts is compacted, and never under the lock:
    // a live call is not made to wait for another workspace's ledger to be
    // rewritten.
    if (removedReceipts) try { const db = new DatabaseSync(ledger.sqlite); try { db.exec('VACUUM'); } finally { db.close(); } } catch { /* Another reader may hold the file; freed pages are reclaimed later. */ }
    if (!released.size) continue;
    // Only the results these receipts used, and only when no surviving receipt
    // needs them. The lock is taken again for every batch, so a live call is
    // not kept waiting while a large sweep removes thousands of results.
    const digests = [...released];
    for (let index = 0; index < digests.length; index += chunkSize) {
      const batch = new Set(digests.slice(index, index + chunkSize));
      await withLedgerLock(store, ledger, async () => {
        const references = sidecarReferences(ledger.sqlite);
        for (const sidecar of await effectSidecars(ledger, io)) {
          if (!batch.has(sidecar.sha256)) continue;
          if (references.has(sidecar.sha256)) continue;
          summary.sidecars++;
          summary.bytes += sidecar.bytes;
          if (!dryRun) await io.rm(sidecar.file, { force: true });
        }
      });
    }
  }
  return summary;
}

/**
 * Remove captured results that no receipt points at any more.
 * A result whose receipt has not been committed yet is never removed: the
 * sweep runs under the ledger lock and re-reads the references before every
 * removal, and it leaves a result written after the sweep began alone.
 */
export async function reclaimOrphanSidecars({ dataDir, io = fs, store = null, startedAt = Date.now(), chunkSize = 100 } = {}) {
  const summary = { ledgers: 0, sidecars: 0, bytes: 0, skipped: 0, locked: !!(store && typeof store.enqueue === 'function') };
  for (const ledger of await effectLedgers(dataDir, io)) {
    const stat = await exists(ledger.sqlite, io);
    if (!stat) continue;
    summary.ledgers++;
    if (!ledgerLockAvailable(store, ledger)) summary.locked = false;
    const candidates = [];
    await withLedgerLock(store, ledger, async () => {
      // A ledger that cannot be read is not a ledger with no references.
      let references;
      try { references = sidecarReferences(ledger.sqlite); } catch { return; }
      for (const sidecar of await effectSidecars(ledger, io)) if (!references.has(sidecar.sha256)) candidates.push(sidecar);
    });
    // The lock is taken again for every batch, so a live call is not kept
    // waiting while a large sweep removes thousands of results.
    for (let index = 0; index < candidates.length; index += chunkSize) {
      const batch = candidates.slice(index, index + chunkSize);
      await withLedgerLock(store, ledger, async () => {
        let references;
        try { references = sidecarReferences(ledger.sqlite); } catch { return; }
        for (const sidecar of batch) {
          if (references.has(sidecar.sha256)) continue;
          // A result written after the sweep began may belong to a receipt that
          // is still being published. Its references are read again before the
          // removal, and the result is left for a later sweep when it is still
          // unreferenced.
          if (sidecar.mtimeMs > startedAt) {
            let current;
            try { current = sidecarReferences(ledger.sqlite); } catch { summary.skipped++; continue; }
            if (current.has(sidecar.sha256)) continue;
            summary.skipped++;
            continue;
          }
          summary.sidecars++;
          summary.bytes += sidecar.bytes;
          await io.rm(sidecar.file, { force: true });
        }
      });
    }
  }
  return summary;
}

/** Bytes of the receipts and captured results a set of chats holds. */
export async function effectOwnerResultBytes(sqliteFile, taskIds) {
  const ids = [...new Set((taskIds || []).filter(value => typeof value === 'string' && value.length > 0))];
  if (!ids.length) return { bytes: 0, files: 0, receipts: 0 };
  const stat = await exists(sqliteFile, fs);
  if (!stat) return { bytes: 0, files: 0, receipts: 0 };
  let db;
  try { db = new DatabaseSync(sqliteFile, { readOnly: true }); }
  catch (cause) { throw fail('The operation ledger could not be read.', 'EFFECT_LEDGER_UNREADABLE'); }
  let rows = [];
  try {
    rows = db.prepare(`SELECT payload FROM receipts WHERE task_id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  } finally { db.close(); }
  const digests = new Set();
  let bytes = 0;
  for (const row of rows) {
    bytes += Buffer.byteLength(row.payload || '', 'utf8');
    try { const digest = JSON.parse(row.payload)?.resultRef?.sha256; if (typeof digest === 'string') digests.add(digest); } catch {}
  }
  let files = 0;
  const ledger = { results: sqliteFile.replace(/\.sqlite$/, '.results') };
  for (const sidecar of await effectSidecars(ledger, fs)) {
    if (!digests.has(sidecar.sha256)) continue;
    bytes += sidecar.bytes;
    files++;
  }
  return { bytes, files, receipts: rows.length };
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
