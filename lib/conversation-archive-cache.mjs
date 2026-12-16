/** Boot cache for the conversation archive.
 *
 * The cache stores what the boot scan derives from each saved turn, keyed by
 * that turn file's size and modification time. A turn whose bytes are
 * unchanged is adopted from the cache instead of being read and parsed again;
 * a changed, new, missing or damaged turn is read exactly as before. The
 * cache is advisory: a damaged or unreadable cache is ignored and the whole
 * archive is scanned again.
 */
import {promises as fs} from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';

const CACHE_VERSION=1;
// The cached records are derived from the saved turn: its title, its search
// document, its planning activity and its archive references. A change to that
// derivation must invalidate every cached record, so it carries its own version.
export const CACHE_DERIVATION_VERSION=1;
const MAX_CACHE_BYTES=512*1024*1024;

export function archiveCacheKey(size,mtimeMs){
  return Number.isSafeInteger(size)&&Number.isFinite(mtimeMs)?size+':'+Math.trunc(mtimeMs):'';
}

/** Read the cache. A damaged or oversized cache is ignored, never fatal. */
export async function readArchiveCache(file,{io=fs}={}){
  let text;
  try{
    const info=await io.stat(file);
    if(!info.isFile()||info.size>MAX_CACHE_BYTES)return new Map();
    text=await io.readFile(file,'utf8');
  }catch{return new Map();}
  try{
    const value=JSON.parse(text);
    if(!value||value.version!==CACHE_VERSION||!value.records||typeof value.records!=='object')return new Map();
    const records=new Map();
    for(const [id,record] of Object.entries(value.records)){
      if(!record||typeof record!=='object')continue;
      if(record.derivation!==CACHE_DERIVATION_VERSION)continue;
      const key=archiveCacheKey(record.size,record.mtimeMs);
      if(!key||key!==record.key||!record.value)continue;
      records.set(id,{key,size:record.size,mtimeMs:record.mtimeMs,value:record.value});
    }
    return records;
  }catch{return new Map();}
}

/** True when the cached records already describe the same saved turns. */
export function archiveCacheUnchanged(previous,next){
  if(!(previous instanceof Map)||!(next instanceof Map)||previous.size!==next.size)return false;
  for(const [id,record] of next){
    const old=previous.get(id);
    if(!old||old.key!==record.key)return false;
  }
  return true;
}

/** Write the cache atomically. The previous copy stays until the new one is complete. */
export async function writeArchiveCache(file,records,{io=fs}={}){
  const entries=(records instanceof Map?[...records]:Object.entries(records)).map(([id,record])=>[id,{...record,derivation:CACHE_DERIVATION_VERSION}]);
  const payload=JSON.stringify({version:CACHE_VERSION,records:Object.fromEntries(entries)});
  if(Buffer.byteLength(payload)>MAX_CACHE_BYTES)throw Error('The conversation boot cache is too large to save.');
  const temporary=file+'.'+randomUUID()+'.tmp';
  try{
    const handle=await io.open(temporary,'wx',0o600);
    try{await handle.writeFile(payload);await handle.sync();}finally{await handle.close();}
    await io.rename(temporary,file);
  }finally{await io.rm(temporary,{force:true}).catch(()=>{});}
}

export function archiveCacheFile(dataDir){return path.join(dataDir,'conversation-boot-cache-v1.json');}
