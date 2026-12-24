// Live disk reclamation. BLACKICE measures what it stores and lets the user
// take back the space of things they no longer need: leftovers of interrupted
// saves, results nothing points at, and the artifacts of chats that were removed.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { effectLedgers, effectSidecars, effectOwnerResultBytes, reclaimEffectReceipts, reclaimOrphanSidecars, sidecarReferences } from './operational-effect-retention.mjs';
import { ConversationReclaimer, liveChatIds } from './conversation-reclaim.mjs';

const fail = (message, code = 'STORAGE_RECLAIM_INVALID') => Object.assign(new Error(message), { code, status: 400 });

const RECLAIM_SCOPES = Object.freeze([
  { id: 'unlinkedJobRecords', title: 'Direct action records not linked to a saved chat',
    detail: 'Idempotency records and captured payloads of actions taken through connected apps and chats that are no longer saved. Keeping them is what stops a repeated request from being treated as the same action.' },
  { id: 'orphanSidecars', title: 'Unreferenced tool results',
    detail: 'Captured tool results that no saved receipt points at any more. Nothing can read them.' },
  { id: 'deadChatArtifacts', title: 'Artifacts of removed chats',
    detail: 'Captured output, outcome records and task continuity belonging to chats that no longer exist on disk.' },
  { id: 'deadChatEffects', title: 'Operation receipts of removed chats',
    detail: 'The record of external actions taken for chats that no longer exist, together with the results they captured.' },
  { id: 'staleTemporaryFiles', title: 'Leftover temporary files',
    detail: 'Half-written files left behind when a save was interrupted. Nothing reads them.' },
  { id: 'retiredPlanningBrowser', title: 'Retired planning-browser data',
    detail: 'Saved requests, locks, and organization files left behind by the retired planning-browser feature. Active and pinned conversations stay intact.' }
]);

const RETIRED_PLANNING_TARGETS = Object.freeze([
  'planning-browser',
  'planning-organization.json',
  'planning-organization.json.bak',
]);

async function measureRetiredPlanningBrowser(dataDir, io = fs) {
  let bytes = 0, files = 0;
  const targets = [];
  for (const name of RETIRED_PLANNING_TARGETS) {
    const root = path.join(dataDir, name);
    let rootStat;
    try { rootStat = await io.lstat(root); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (rootStat.isSymbolicLink()) continue;
    targets.push(root);
    const stack = [root];
    while (stack.length) {
      const current = stack.pop();
      let stat;
      try { stat = await io.lstat(current); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      if (stat.isSymbolicLink()) continue;
      if (stat.isFile()) { bytes += stat.size; files++; }
      else if (stat.isDirectory()) {
        for (const child of await io.readdir(current)) stack.push(path.join(current, child));
      }
    }
  }
  return { targets, bytes, files };
}

// An interrupted save leaves its temporary file behind. Only its age says it is safe to remove.
const STALE_TEMPORARY_AGE_MS = 6 * 60 * 60 * 1000;

/** Temporary files in the profile root that no live save is writing. */
export async function staleTemporaryFiles(dataDir, io = fs, ageMs = STALE_TEMPORARY_AGE_MS) {
  let names = [];
  try { names = await io.readdir(dataDir); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const cutoff = Date.now() - ageMs;
  const stale = [];
  for (const name of names.sort()) {
    if (!name.endsWith('.tmp')) continue;
    const file = path.join(dataDir, name);
    let stat;
    try { stat = await io.stat(file); } catch { continue; }
    if (!stat.isFile() || stat.mtimeMs >= cutoff) continue;
    stale.push({ name, file, bytes: stat.size });
  }
  return stale;
}

/** Direct action records whose owner is not a live chat. */
async function unlinkedJobOwners(jobs, { live = [] } = {}) {
  const liveIds = new Set(live);
  const unlinked = [];
  for (const owner of await jobs.owners()) {
    if (liveIds.has(owner.owner)) continue;
    unlinked.push(owner);
  }
  return unlinked;
}

export class StorageReclaimer {
  constructor({ dataDir, io = fs, jobs = null, liveIds = [], store = null } = {}) {
    if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) throw new Error('An absolute data directory is required.');
    this.dataDir = path.resolve(dataDir);
    this.io = io;
    this.jobs = jobs;
    this.liveIds = Array.isArray(liveIds) ? liveIds.filter(value => typeof value === 'string' && value) : [];
    // The task-state store lets a reclaim take the same lock the operational
    // guard publishes its receipts under.
    this.store = store;
    this.reclaimer = new ConversationReclaimer({ dataDir: this.dataDir, io: this.io, store });
  }
  /** Chats that are still here: saved files, plus anything the caller knows is running. */
  async live() {
    return liveChatIds(this.dataDir, this.io, this.liveIds);
  }
  /** Chat artifacts whose chat no longer exists on disk. */
  async deadArtifacts() { return this.reclaimer.deadArtifacts({ live: await this.live() }); }
  /** Operation receipts whose chat no longer exists on disk. */
  async deadEffects() { return this.reclaimer.deadEffects({ live: await this.live() }); }
  /** What the profile holds, and what the user could take back right now. */
  async overview() {
    const live = await this.live();
    const buckets = [], problems = [];
    // Without the ledger lock a captured result can be reclaimed while its
    // receipt is still being written. That is reported, never hidden.
    if (!this.store || typeof this.store.enqueue !== 'function') problems.push({ scope: 'operationalLedgerLock', message: 'The operational ledger lock is not available. Captured results can be reclaimed while a receipt is still being written.' });
    const push = (id, title, detail, bytes, files, extra = {}) => {
      if (bytes <= 0 && files <= 0) return;
      buckets.push({ id, title, detail, bytes, files, ...extra });
    };
    if (this.jobs && typeof this.jobs.owners === 'function') {
      try {
        const owners = await unlinkedJobOwners(this.jobs, { live: [...live] });
        // Reading the captured bodies is slow, so the size of this bucket is
        // measured only for the owners that can actually be reclaimed.
        const measured = typeof this.jobs.payloadBytes === 'function'
          ? await this.jobs.payloadBytes(owners.map(owner => owner.owner)) : [];
        const byteOf = owner => measured.find(item => item.owner === owner)?.bytes || 0;
        const bytes = owners.reduce((sum, owner) => sum + byteOf(owner.owner), 0);
        const rows = owners.reduce((sum, owner) => sum + owner.rows, 0);
        push('unlinkedJobRecords', RECLAIM_SCOPES[0].title, RECLAIM_SCOPES[0].detail, bytes, rows, { reclaimable: bytes, owners: owners.length, scope: 'unlinkedJobRecords' });
      } catch (error) {
        problems.push({ scope: 'unlinkedJobRecords', message: String(error.message || error).slice(0, 300) });
      }
    }
    let orphanBytes = 0, orphanFiles = 0, sidecarBytes = 0, sidecarFiles = 0;
    for (const ledger of await effectLedgers(this.dataDir, this.io)) {
      try {
        const references = sidecarReferences(ledger.sqlite);
        for (const sidecar of await effectSidecars(ledger, this.io)) {
          sidecarBytes += sidecar.bytes; sidecarFiles++;
          if (!references.has(sidecar.sha256)) { orphanBytes += sidecar.bytes; orphanFiles++; }
        }
      } catch (error) {
        problems.push({ scope: 'orphanSidecars', message: String(error.message || error).slice(0, 300) });
      }
    }
    if (orphanFiles) push('orphanSidecars', RECLAIM_SCOPES[1].title, RECLAIM_SCOPES[1].detail, orphanBytes, orphanFiles, { reclaimable: orphanBytes, scope: 'orphanSidecars' });
    let deadBytes = 0, deadFiles = 0, deadChats = 0;
    try {
      const dead = await this.reclaimer.deadArtifacts({ live });
      deadBytes = dead.reduce((sum, item) => sum + item.bytes, 0);
      deadFiles = dead.reduce((sum, item) => sum + item.files, 0);
      deadChats = new Set(dead.map(item => item.id)).size;
    } catch (error) {
      problems.push({ scope: 'deadChatArtifacts', message: String(error.message || error).slice(0, 300) });
    }
    if (deadFiles) push('deadChatArtifacts', RECLAIM_SCOPES[2].title, RECLAIM_SCOPES[2].detail, deadBytes, deadFiles, { reclaimable: deadBytes, chats: deadChats, scope: 'deadChatArtifacts' });
    let effectBytes = 0, effectFiles = 0, effectReceipts = 0, effectChats = 0;
    try {
      const dead = await this.reclaimer.deadEffects({ live });
      effectChats = dead.length;
      effectReceipts = dead.reduce((sum, item) => sum + item.receipts, 0);
      for (const ledger of await effectLedgers(this.dataDir, this.io)) {
        const measured = await effectOwnerResultBytes(ledger.sqlite, dead.map(item => item.taskId));
        effectBytes += measured.bytes;
        effectFiles += measured.files;
      }
    } catch (error) {
      problems.push({ scope: 'deadChatEffects', message: String(error.message || error).slice(0, 300) });
    }
    if (effectReceipts) push('deadChatEffects', RECLAIM_SCOPES[3].title, RECLAIM_SCOPES[3].detail, effectBytes, effectFiles + effectReceipts, { reclaimable: effectBytes, receipts: effectReceipts, chats: effectChats, scope: 'deadChatEffects' });
    const stale = await staleTemporaryFiles(this.dataDir, this.io);
    if (stale.length) {
      const bytes = stale.reduce((sum, item) => sum + item.bytes, 0);
      push('staleTemporaryFiles', RECLAIM_SCOPES[4].title, RECLAIM_SCOPES[4].detail, bytes, stale.length, { reclaimable: bytes, scope: 'staleTemporaryFiles' });
    }
    try {
      const retired = await measureRetiredPlanningBrowser(this.dataDir, this.io);
      if (retired.files > 0 || retired.bytes > 0) {
        push('retiredPlanningBrowser', RECLAIM_SCOPES[5].title, RECLAIM_SCOPES[5].detail, retired.bytes, retired.files, { reclaimable: retired.bytes, scope: 'retiredPlanningBrowser' });
      }
    } catch (error) {
      problems.push({ scope: 'retiredPlanningBrowser', message: String(error.message || error).slice(0, 300) });
    }
    return { at: new Date().toISOString(), buckets, problems, sidecars: { bytes: sidecarBytes, files: sidecarFiles }, scopes: RECLAIM_SCOPES };
  }
  /** Take back the space of one scope. */
  async apply(scope) {
    if (!RECLAIM_SCOPES.some(item => item.id === scope)) throw fail('Choose a supported reclaim scope.');
    const live = await this.live();
    if (scope === 'unlinkedJobRecords') {
      if (!this.jobs || typeof this.jobs.reclaimOwners !== 'function') throw fail('Direct action records are not available for cleanup.', 503);
      const owners = (await unlinkedJobOwners(this.jobs, { live: [...live] })).map(owner => owner.owner);
      if (!owners.length) return { scope, bytes: 0, files: 0, removed: 0 };
      const result = await this.jobs.reclaimOwners(owners);
      return { scope, bytes: result.bytes, files: result.rows, removed: result.rows, owners: owners.length };
    }
    if (scope === 'orphanSidecars') {
      // The sweep runs under the ledger lock and re-reads the references
      // before every removal, so a result whose receipt is still being
      // published is never taken away from a live receipt.
      const result = await reclaimOrphanSidecars({ dataDir: this.dataDir, io: this.io, store: this.store });
      return { scope, bytes: result.bytes, files: result.sidecars, removed: result.sidecars, skipped: result.skipped, locked: result.locked };
    }
    if (scope === 'deadChatArtifacts') {
      const dead = await this.reclaimer.deadArtifacts({ live });
      let bytes = 0, files = 0;
      for (const item of dead) {
        bytes += item.bytes; files += item.files;
        await this.io.rm(item.target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      }
      return { scope, bytes, files, removed: files, chats: new Set(dead.map(item => item.id)).size };
    }
    if (scope === 'deadChatEffects') {
      const dead = await this.reclaimer.deadEffects({ live });
      if (!dead.length) return { scope, bytes: 0, files: 0, removed: 0 };
      const result = await reclaimEffectReceipts({ dataDir: this.dataDir, io: this.io, taskIds: dead.map(item => item.taskId), store: this.store });
      return { scope, bytes: result.bytes, files: result.sidecars, removed: result.receipts, receipts: result.receipts, locked: result.locked };
    }
    if (scope === 'staleTemporaryFiles') {
      const stale = await staleTemporaryFiles(this.dataDir, this.io);
      let bytes = 0, files = 0;
      for (const item of stale) {
        bytes += item.bytes; files++;
        await this.io.rm(item.file, { force: true });
      }
      return { scope, bytes, files, removed: files };
    }
    if (scope === 'retiredPlanningBrowser') {
      const retired = await measureRetiredPlanningBrowser(this.dataDir, this.io);
      for (const target of retired.targets) {
        await this.io.rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      }
      return { scope, bytes: retired.bytes, files: retired.files, removed: retired.files };
    }
    throw fail('Choose a supported reclaim scope.');
  }
}
