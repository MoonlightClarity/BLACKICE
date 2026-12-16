// Live disk reclamation. BLACKICE measures what it stores and lets the user
// take back the space of things they no longer need: retired integrations,
// unreadable leftovers, and the artifacts of chats that were removed.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { effectLedgers, effectSidecars, reclaimEffectReceipts, sidecarReferences } from './operational-effect-retention.mjs';
import { ConversationReclaimer, liveChatIds } from './conversation-reclaim.mjs';

const fail = (message, code = 'STORAGE_RECLAIM_INVALID') => Object.assign(new Error(message), { code, status: 400 });

export const RECLAIM_SCOPES = Object.freeze([
  { id: 'retiredJobRecords', title: 'Direct action records of retired connections',
    detail: 'Idempotency records and captured payloads of connections BLACKICE no longer offers. Removing them only means those old requests are no longer recognized.' },
  { id: 'orphanSidecars', title: 'Unreferenced tool results',
    detail: 'Captured tool results that no saved receipt points at any more. Nothing can read them.' },
  { id: 'deadChatArtifacts', title: 'Artifacts of removed chats',
    detail: 'Captured output, outcome reviews, modular records and task continuity belonging to chats that no longer exist on disk.' },
  { id: 'removedChatJobRecords', title: 'Direct action records of removed chats',
    detail: 'Idempotency records and captured payloads of chats that no longer exist on disk.' },
  { id: 'staleTemporaryFiles', title: 'Leftover temporary files',
    detail: 'Half-written files left behind when a save was interrupted. Nothing reads them.' },
  { id: 'deadChatEffects', title: 'Operation receipts of removed chats',
    detail: 'The record of external actions taken for chats that no longer exist, together with the results they captured.' }
]);

// The ChatGPT connector is retired. Its records can never be matched again.
const RETIRED_OWNER = /^chatgpt_/;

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

/** Which direct action records are no longer tied to saved work. */
export async function reclaimableJobOwners(jobs, { live = [] } = {}) {
  const liveIds = new Set(live);
  const retired = [], removed = [];
  for (const owner of await jobs.owners()) {
    if (liveIds.has(owner.owner)) continue;
    if (RETIRED_OWNER.test(owner.owner)) retired.push(owner);
    else removed.push(owner);
  }
  return { retired, removed };
}

export class StorageReclaimer {
  constructor({ dataDir, io = fs, jobs = null } = {}) {
    if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) throw new Error('An absolute data directory is required.');
    this.dataDir = path.resolve(dataDir);
    this.io = io;
    this.jobs = jobs;
    this.reclaimer = new ConversationReclaimer({ dataDir: this.dataDir, io: this.io });
  }
  /** What the profile holds, and what the user could take back right now. */
  async overview() {
    const live = await liveChatIds(this.dataDir, this.io);
    const buckets = [];
    const push = (id, title, detail, bytes, files, extra = {}) => {
      if (bytes <= 0 && files <= 0) return;
      buckets.push({ id, title, detail, bytes, files, ...extra });
    };
    if (this.jobs && typeof this.jobs.owners === 'function') {
      const owners = await reclaimableJobOwners(this.jobs, { live: [...live] });
      const measured = await this.jobBytes([...owners.retired, ...owners.removed].map(owner => owner.owner));
      const byteOf = owner => measured.find(item => item.owner === owner)?.bytes || 0;
      if (owners.retired.length) {
        const rows = owners.retired.reduce((sum, owner) => sum + owner.rows, 0);
        const bytes = owners.retired.reduce((sum, owner) => sum + byteOf(owner.owner), 0);
        push('retiredJobRecords', RECLAIM_SCOPES[0].title, RECLAIM_SCOPES[0].detail, bytes, rows, { reclaimable: bytes, owners: owners.retired.length, scope: 'retiredJobRecords' });
      }
      if (owners.removed.length) {
        const rows = owners.removed.reduce((sum, owner) => sum + owner.rows, 0);
        const bytes = owners.removed.reduce((sum, owner) => sum + byteOf(owner.owner), 0);
        push('removedChatJobRecords', 'Direct action records of removed chats', 'Records of external actions taken for chats that no longer exist on disk.', bytes, rows, { reclaimable: bytes, owners: owners.removed.length, scope: 'removedChatJobRecords' });
      }
    }
    let orphanBytes = 0, orphanFiles = 0, sidecarBytes = 0, sidecarFiles = 0;
    for (const ledger of await effectLedgers(this.dataDir, this.io)) {
      const references = sidecarReferences(ledger.sqlite);
      for (const sidecar of await effectSidecars(ledger, this.io)) {
        sidecarBytes += sidecar.bytes; sidecarFiles++;
        if (!references.has(sidecar.sha256)) { orphanBytes += sidecar.bytes; orphanFiles++; }
      }
    }
    if (orphanFiles) push('orphanSidecars', RECLAIM_SCOPES[1].title, RECLAIM_SCOPES[1].detail, orphanBytes, orphanFiles, { reclaimable: orphanBytes, scope: 'orphanSidecars' });
    const dead = await this.reclaimer.deadArtifacts({ live });
    if (dead.length) {
      const bytes = dead.reduce((sum, item) => sum + item.bytes, 0);
      const files = dead.reduce((sum, item) => sum + item.files, 0);
      push('deadChatArtifacts', RECLAIM_SCOPES[2].title, RECLAIM_SCOPES[2].detail, bytes, files, { reclaimable: bytes, chats: dead.length, scope: 'deadChatArtifacts' });
    }
    const stale = await staleTemporaryFiles(this.dataDir, this.io);
    if (stale.length) {
      const bytes = stale.reduce((sum, item) => sum + item.bytes, 0);
      push('staleTemporaryFiles', RECLAIM_SCOPES.find(item => item.id === 'staleTemporaryFiles').title, RECLAIM_SCOPES.find(item => item.id === 'staleTemporaryFiles').detail, bytes, stale.length, { reclaimable: bytes, scope: 'staleTemporaryFiles' });
    }
    const deadEffects = await this.reclaimer.deadEffects({ live });
    if (deadEffects.length) {
      const receipts = deadEffects.reduce((sum, item) => sum + item.receipts, 0);
      push('deadChatEffects', RECLAIM_SCOPES[3].title, RECLAIM_SCOPES[3].detail, 0, receipts, { reclaimable: 0, receipts, chats: deadEffects.length, scope: 'deadChatEffects' });
    }
    return { at: new Date().toISOString(), buckets, sidecars: { bytes: sidecarBytes, files: sidecarFiles }, scopes: RECLAIM_SCOPES };
  }
  /** Payload bytes of the named owners. Reading captured bodies is slow. */
  async jobBytes(owners) {
    if (!this.jobs || typeof this.jobs.payloadBytes !== 'function' || !owners.length) return [];
    try { return await this.jobs.payloadBytes(owners); } catch { return []; }
  }
  /** Take back the space of one scope. */
  async apply(scope) {
    if (!RECLAIM_SCOPES.some(item => item.id === scope)) throw fail('Choose a supported reclaim scope.');
    if (scope === 'retiredJobRecords') {
      if (!this.jobs || typeof this.jobs.reclaimOwners !== 'function') throw fail('Direct action records are not available for cleanup.', 503);
      const live = [...await liveChatIds(this.dataDir, this.io)];
      const owners = (await reclaimableJobOwners(this.jobs, { live })).retired.map(owner => owner.owner);
      if (!owners.length) return { scope, bytes: 0, files: 0, removed: 0 };
      const result = await this.jobs.reclaimOwners(owners);
      return { scope, bytes: result.bytes, files: result.rows, removed: result.rows, owners: owners.length };
    }
    if (scope === 'removedChatJobRecords') {
      if (!this.jobs || typeof this.jobs.reclaimOwners !== 'function') throw fail('Direct action records are not available for cleanup.', 503);
      const live = [...await liveChatIds(this.dataDir, this.io)];
      const owners = (await reclaimableJobOwners(this.jobs, { live })).removed.map(owner => owner.owner);
      if (!owners.length) return { scope, bytes: 0, files: 0, removed: 0 };
      const result = await this.jobs.reclaimOwners(owners);
      return { scope, bytes: result.bytes, files: result.rows, removed: result.rows, owners: owners.length };
    }
    if (scope === 'orphanSidecars') {
      let bytes = 0, files = 0;
      for (const ledger of await effectLedgers(this.dataDir, this.io)) {
        const references = sidecarReferences(ledger.sqlite);
        for (const sidecar of await effectSidecars(ledger, this.io)) {
          if (references.has(sidecar.sha256)) continue;
          bytes += sidecar.bytes; files++;
          await this.io.rm(sidecar.file, { force: true });
        }
      }
      return { scope, bytes, files, removed: files };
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
    if (scope === 'deadChatArtifacts') {
      const live = await liveChatIds(this.dataDir, this.io);
      const dead = await this.reclaimer.deadArtifacts({ live });
      let bytes = 0, files = 0;
      for (const item of dead) {
        bytes += item.bytes; files += item.files;
        await this.io.rm(item.target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      }
      return { scope, bytes, files, removed: files, chats: dead.length };
    }
    if (scope === 'deadChatEffects') {
      const live = await liveChatIds(this.dataDir, this.io);
      const dead = await this.reclaimer.deadEffects({ live });
      const result = await reclaimEffectReceipts({ dataDir: this.dataDir, io: this.io, taskIds: dead.map(item => item.taskId) });
      return { scope, bytes: result.bytes, files: result.sidecars, removed: result.receipts, receipts: result.receipts };
    }
    throw fail('Choose a supported reclaim scope.');
  }
}
