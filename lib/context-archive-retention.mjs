import { promises as fs, lstatSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { archiveFilename } from './context-archive-references.mjs';
import { windowsArchiveAllocations } from './context-archive-allocation.mjs';
import { withContinuityArchiveAccess, withExclusiveContinuityArchiveAccess } from './continuity-archive-access.mjs';
import { archiveManifestParts } from './continuity-archive.mjs';

const invalid = (message, status = 400) => Object.assign(new Error(message), {status, code: 'CONTEXT_RETENTION_INVALID'});
const stale = () => invalid('Saved context changed after review. Preview this date again.', 409);
const day = 86400000;
const batchSize = 32;
const identity = stat => [stat.dev, stat.ino].join(':');
const signature = stat => [identity(stat), stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
const contentIdentity = stat => [identity(stat),stat.size,stat.mtimeNs].join(':');
function matches(item, current, removedLinks) {
  return current && (current.signature === item.signature || removedLinks > 0 &&
    current.contentIdentity === item.contentIdentity && current.links === item.links - removedLinks);
}
const isManifest = name => name.endsWith('.manifest.json');
const sumKnown = values => values.includes(null) ? null : values.reduce((a, b) => a + b, 0);

function cutoff(input, now) {
  if (!input || typeof input !== 'object' || Object.keys(input).some(key=>!['beforeDate','timezoneOffsetMinutes'].includes(key)))
    throw invalid('Choose a date for the configured saved context directory.');
  const {beforeDate, timezoneOffsetMinutes} = input;
  if (typeof beforeDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(beforeDate) ||
      !Number.isInteger(timezoneOffsetMinutes) || Math.abs(timezoneOffsetMinutes) > 840)
    throw invalid('Choose a valid local date.');
  const wall = Date.parse(beforeDate+'T00:00:00Z');
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0,10) !== beforeDate) throw invalid('Choose a valid local date.');
  const offset = timezoneOffsetMinutes * 60000;
  const localToday = Math.floor((now - offset) / day) * day;
  if (wall > localToday + day) throw invalid('Choose today, tomorrow, or an earlier date.');
  return {beforeDate, cutoffAt: new Date(wall+offset).toISOString(), fence: Math.min(now, wall+offset)};
}

async function directoryIdentity(data, directory) {
  const root = await fs.lstat(data,{bigint:true});
  if (!root.isDirectory() || root.isSymbolicLink()) throw invalid('The configured data directory changed or is linked.',409);
  let stat;
  try { stat = await fs.lstat(directory,{bigint:true}); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(directory) !== path.join(await fs.realpath(data),'context-archives'))
    throw invalid('Saved context must be an ordinary directory inside the configured data directory.',409);
  return identity(root)+'/'+identity(stat);
}

async function manifestParts(file, entry) {
  if (entry.size > 128*1024*1024) throw invalid('A saved context manifest is too large to validate.',409);
  const handle = await fs.open(file,'r');
  try {
    if (signature(await handle.stat({bigint:true})) !== entry.signature) throw stale();
    const manifest = JSON.parse(await handle.readFile('utf8'));
    return archiveManifestParts(manifest,entry.name);
  } catch (cause) {
    throw Object.assign(invalid('A saved context manifest could not be verified. No additional files were selected.',409), {cause});
  } finally { await handle.close(); }
}

export class ContextArchiveRetention {
  constructor({dataDir, getProtectedNames, now = Date.now, allocations = windowsArchiveAllocations}) {
    this.data = path.resolve(dataDir);
    this.directory = path.join(this.data,'context-archives');
    this.getProtectedNames = getProtectedNames;
    this.now = now;
    this.allocations = allocations;
    this.previews = new Map();
  }

  async inventory() {
    const root = await directoryIdentity(this.data,this.directory);
    const files = new Map();
    if (!root) return {root,files};
    const entries = await fs.readdir(this.directory,{withFileTypes:true});
    const names = entries.filter(e => e.isFile() && archiveFilename.test(e.name)).map(e => e.name).sort();
    for (let i=0;i<names.length;i+=batchSize) {
      await Promise.all(names.slice(i,i+batchSize).map(async name => {
        const filename=path.join(this.directory,name);
        let stat;
        try {stat=await fs.lstat(filename,{bigint:true});} catch(error) {if(error.code==='ENOENT') throw stale(); throw error;}
        if (!stat.isFile() || stat.isSymbolicLink()) return;
        const item={name,signature:signature(stat),identity:identity(stat),contentIdentity:contentIdentity(stat),size:Number(stat.size),links:Number(stat.nlink),
          modified:Number(stat.mtimeNs)/1e6,allocated:typeof stat.blocks==='bigint' && process.platform!=='win32' ? Number(stat.blocks)*512 : null};
        files.set(name,item);
      }));
    }
    // Validate one manifest at a time. Repeated chunk references share the
    // names already stored in the file inventory.
    for (const item of files.values()) {
      if (isManifest(item.name)) {
        const parts = await manifestParts(path.join(this.directory,item.name),item);
        item.parts = parts.map(name => files.get(name)?.name || name);
      }
    }
    if (await directoryIdentity(this.data,this.directory) !== root) throw stale();
    return {root,files};
  }

  retainedParts(files, fence, allowed) {
    const parts = new Set();
    for (const item of files.values()) {
      if (item.parts && (item.modified >= fence || (allowed && !allowed.has(item.name))))
        for (const name of item.parts) parts.add(name);
    }
    return parts;
  }

  protected(files, retainedParts) {
    const pinned = new Set(this.getProtectedNames());
    for (const name of pinned)
      for (const part of files.get(name)?.parts || []) pinned.add(part);
    for (const part of retainedParts) pinned.add(part);
    return pinned;
  }

  async preview(input) {
    const date=cutoff(input,this.now());
    return withContinuityArchiveAccess(this.directory,async () => {
      const {root,files}=await this.inventory();
      const pinned=this.protected(files,this.retainedParts(files,date.fence));
      const items=new Map(), inodes=new Map();
      const allocated=root ? await this.allocations(this.directory) : null;
      let eligibleBytes=0, protectedCount=0;
      for (const file of files.values()) {
        if (file.modified >= date.fence) continue;
        if (pinned.has(file.name)) { protectedCount++; continue; }
        if (allocated?.has(file.name)) file.allocated=allocated.get(file.name);
        const {parts, ...reviewed} = file;
        items.set(file.name,reviewed); eligibleBytes+=file.size;
        const group=inodes.get(file.identity) || {links:file.links,count:0,allocated:file.allocated};
        group.count++;inodes.set(file.identity,group);
      }
      const recoverableBytes=sumKnown([...inodes.values()].map(g=>g.count===g.links?g.allocated:0));
      const previewId=randomUUID();
      const summary={previewId,beforeDate:date.beforeDate,cutoffAt:date.cutoffAt,eligibleCount:items.size,eligibleBytes,recoverableBytes,protectedCount};
      this.previews.set(previewId,{summary,root,fence:date.fence,items,deleted:new Map(),removedLinks:new Map()});
      while(this.previews.size>8) this.previews.delete(this.previews.keys().next().value);
      return summary;
    });
  }

  async apply(input = {}) {
    if (!input || typeof input !== 'object' || Object.keys(input).some(key=>key!=='previewId')) throw invalid('Use a saved context preview.');
    const {previewId} = input;
    return withExclusiveContinuityArchiveAccess(this.directory,async () => {
      const plan=this.previews.get(previewId);
      if(!plan) throw invalid('Preview the saved context again before deleting it.',409);
      if(plan.result) return plan.result;
      const {root,files}=await this.inventory();
      if(root!==plan.root) throw stale();
      const retained=this.retainedParts(files,plan.fence,plan.items);
      const pinned=this.protected(files,retained);
      const remaining=[...plan.items.values()].filter(file=>!plan.deleted.has(file.name));
      for(const item of remaining) {
        if(pinned.has(item.name) || !matches(item,files.get(item.name),plan.removedLinks.get(item.identity))) throw stale();
      }
      // Unlink manifests first. A partial operation can leave extra chunks,
      // while any manifest left in place still has all of its original parts.
      remaining.sort((a,b)=>Number(isManifest(b.name))-Number(isManifest(a.name)));
      for(let i=0;i<remaining.length;i+=batchSize) {
        if(await directoryIdentity(this.data,this.directory)!==root)throw stale();
        const current=this.protected(files,retained);
        for(const item of remaining.slice(i,i+batchSize)) {
          const file=path.join(this.directory,item.name);
          const stat=lstatSync(file,{bigint:true});
          const removed=plan.removedLinks.get(item.identity)||0;
          if(current.has(item.name) || !stat.isFile() || !matches(item,{signature:signature(stat),contentIdentity:contentIdentity(stat),links:Number(stat.nlink)},removed))throw stale();
          try { unlinkSync(file); }
          catch(error) { throw Object.assign(invalid('Cleanup stopped after '+plan.deleted.size+' deletions. Retry this preview to finish.',409),{cause:error}); }
          plan.removedLinks.set(item.identity,removed+1);
          plan.deleted.set(item.name,stat.nlink===1n?item.allocated:0);
          files.delete(item.name);
        }
        await yieldTurn();
      }
      const {eligibleBytes,protectedCount}=plan.summary;
      plan.result={deletedCount:plan.deleted.size,deletedBytes:eligibleBytes,recoveredBytes:sumKnown([...plan.deleted.values()]),protectedCount};
      return plan.result;
    });
  }
}
