// Reclaim the disk a permanently deleted chat leaves behind.
// Chat artifacts are keyed by the conversation they belong to, so removing a chat
// can remove its captured output, its outcome records, its modular completion
// records, its task continuity, and its operation receipts.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { effectLedgers, effectReceiptOwners, reclaimEffectReceipts } from './operational-effect-retention.mjs';

export const CHAT_ARTIFACT_DIRECTORIES = Object.freeze([
  { id: 'externalContext', directory: 'task-external-context', title: 'Captured tool output' },
  { id: 'outcomeReviews', directory: 'outcome-reviews', title: 'Outcome reviews' },
  { id: 'modularOutcomes', directory: 'modular-outcomes', title: 'Modular completion records' }
]);

// The same shape of identifier the conversation archive accepts.
const CHAT_ID = /^[a-zA-Z0-9_-]{1,100}$/;

async function measure(io, target) {
  let bytes = 0, files = 0, directories = 0;
  const stack = [target];
  while (stack.length) {
    const item = stack.pop();
    let stat;
    try { stat = await io.stat(item); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (stat.isDirectory()) {
      directories++;
      for (const child of await io.readdir(item)) stack.push(path.join(item, child));
    } else { files++; bytes += stat.size; }
  }
  return { bytes, files, directories };
}

/** Chat ids that still have saved files on disk, plus any live ids the caller knows. */
export async function liveChatIds(dataDir, io = fs, extra = []) {
  const ids = new Set();
  let names = [];
  // A profile with no saved conversations still has live work: the ids the
  // caller knows about are added whether the directory exists or not.
  try { names = await io.readdir(path.join(dataDir, 'conversations')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  for (const name of names) if (name.endsWith('.json')) ids.add(name.slice(0, -5));
  for (const id of extra || []) if (typeof id === 'string' && id) ids.add(id);
  return ids;
}

export class ConversationReclaimer {
  constructor({ dataDir, io = fs, store = null } = {}) {
    if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) throw new Error('An absolute data directory is required.');
    this.dataDir = path.resolve(dataDir);
    this.io = io;
    // The task-state store lets a purge take the same lock the operational
    // guard publishes its receipts under.
    this.store = store;
  }
  /** Every saved artifact that belongs to one chat. */
  targets(rootId) {
    if (typeof rootId !== 'string' || !CHAT_ID.test(rootId)) throw new Error('A valid chat identifier is required.');
    const targets = [];
    for (const item of CHAT_ARTIFACT_DIRECTORIES)
      targets.push({ kind: item.id, title: item.title, target: path.join(this.dataDir, item.directory, rootId), directory: true });
    targets.push({ kind: 'taskState', title: 'Task continuity', target: path.join(this.dataDir, 'task-state', rootId + '.json'), directory: false });
    targets.push({ kind: 'taskState', title: 'Task continuity backup', target: path.join(this.dataDir, 'task-state', rootId + '.json.bak'), directory: false });
    targets.push({ kind: 'executionState', title: 'Task execution journal', target: path.join(this.dataDir, 'task-state', rootId + '.execution.json'), directory: false });
    targets.push({ kind: 'taskStateArchives', title: 'Task continuity archives', target: path.join(this.dataDir, 'task-state-archives', rootId), directory: true });
    return targets;
  }
  /** What one chat still occupies, and what removing it would free. */
  async plan(rootIds) {
    const roots = [...new Set((rootIds || []).filter(value => typeof value === 'string' && CHAT_ID.test(value)))];
    const details = [];
    let bytes = 0, files = 0;
    for (const rootId of roots) {
      const items = [];
      for (const target of this.targets(rootId)) {
        let measured;
        try { measured = await measure(this.io, target.target); } catch { continue; }
        if (!measured.files && !measured.directories) continue;
        bytes += measured.bytes;
        files += measured.files;
        items.push({ kind: target.kind, title: target.title, bytes: measured.bytes, files: measured.files });
      }
      details.push({ rootId, bytes, files, items });
    }
    return { roots, bytes, files, details };
  }
  /**
   * Remove the saved artifacts of these chats. The conversation files themselves are
   * removed by the conversation store; this frees everything that hangs off them.
   * A target that cannot be read or removed is reported, never thrown: the chat
   * itself is already gone, and the leftovers can be reclaimed later.
   */
  async purge(rootIds, { effects = true } = {}) {
    const planned = await this.plan(rootIds);
    const removed = [], errors = [];
    for (const detail of planned.details) {
      for (const target of this.targets(detail.rootId)) {
        let measured;
        try { measured = await measure(this.io, target.target); } catch (error) { errors.push({ rootId: detail.rootId, kind: target.kind, message: String(error.message || error).slice(0, 200) }); continue; }
        if (!measured.files && !measured.directories) continue;
        try {
          await this.io.rm(target.target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
          removed.push({ rootId: detail.rootId, kind: target.kind, bytes: measured.bytes, files: measured.files });
        } catch (error) {
          errors.push({ rootId: detail.rootId, kind: target.kind, message: String(error.message || error).slice(0, 200) });
        }
      }
    }
    let receiptSummary = { receipts: 0, sidecars: 0, bytes: 0 };
    if (effects && planned.roots.length) {
      try { receiptSummary = await reclaimEffectReceipts({ dataDir: this.dataDir, io: this.io, taskIds: planned.roots, store: this.store }); }
      catch (error) { errors.push({ kind: 'operationReceipts', message: String(error.message || error).slice(0, 200) }); }
    }
    const bytes = removed.reduce((sum, item) => sum + item.bytes, 0) + receiptSummary.bytes;
    const files = removed.reduce((sum, item) => sum + item.files, 0) + receiptSummary.sidecars;
    return { roots: planned.roots, bytes, files, removed, errors, receipts: receiptSummary.receipts, sidecars: receiptSummary.sidecars };
  }
  /** Chat artifacts whose chat no longer exists on disk. */
  async deadArtifacts({ live } = {}) {
    const liveIds = live || await liveChatIds(this.dataDir, this.io);
    const dead = [];
    for (const item of CHAT_ARTIFACT_DIRECTORIES) {
      const directory = path.join(this.dataDir, item.directory);
      let names = [];
      try { names = await this.io.readdir(directory); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      for (const name of names.sort()) {
        if (liveIds.has(name)) continue;
        let measured;
        try { measured = await measure(this.io, path.join(directory, name)); } catch { continue; }
        if (!measured.files && !measured.directories) continue;
        dead.push({ kind: item.id, title: item.title, id: name, bytes: measured.bytes, files: measured.files, target: path.join(directory, name) });
      }
    }
    // Task continuity of a removed chat is a file per chat, not a folder.
    const stateDirectory = path.join(this.dataDir, 'task-state');
    let stateNames = [];
    try { stateNames = await this.io.readdir(stateDirectory); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    for (const name of stateNames.sort()) {
      const match = /^(.+?)(?:\.execution\.json|\.json\.bak|\.json)$/.exec(name);
      if (!match || !CHAT_ID.test(match[1]) || liveIds.has(match[1])) continue;
      const target = path.join(stateDirectory, name);
      let stat;
      try { stat = await this.io.stat(target); } catch { continue; }
      if (!stat.isFile()) continue;
      dead.push({ kind: 'taskState', title: 'Task continuity', id: match[1], bytes: stat.size, files: 1, target });
    }
    const archiveDirectory = path.join(this.dataDir, 'task-state-archives');
    let archiveNames = [];
    try { archiveNames = await this.io.readdir(archiveDirectory); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    for (const name of archiveNames.sort()) {
      if (!CHAT_ID.test(name) || liveIds.has(name)) continue;
      let measured;
      try { measured = await measure(this.io, path.join(archiveDirectory, name)); } catch { continue; }
      if (!measured.files && !measured.directories) continue;
      dead.push({ kind: 'taskStateArchives', title: 'Task continuity archives', id: name, bytes: measured.bytes, files: measured.files, target: path.join(archiveDirectory, name) });
    }
    return dead;
  }
  /** Operation receipts whose chat no longer exists on disk. */
  async deadEffects({ live } = {}) {
    const liveIds = live || await liveChatIds(this.dataDir, this.io);
    const owners = [];
    for (const ledger of await effectLedgers(this.dataDir, this.io)) {
      for (const row of effectReceiptOwners(ledger.sqlite)) {
        if (liveIds.has(row.task_id)) continue;
        owners.push({ taskId: row.task_id, receipts: row.receipts, ledger: ledger.name });
      }
    }
    return owners;
  }
}
