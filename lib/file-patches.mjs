import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

const MAX_TEXT=1024*1024;
// Undoing an old change can overwrite newer work, so only recent changes can be undone.
const UNDO_WINDOW_MS=24*60*60*1000;
const hash=text=>createHash('sha256').update(text).digest('hex');
const fail=(message,status=409)=>Object.assign(new Error(message),{status,code:'PATCH_CONFLICT'});
const check=signal=>{if(signal?.aborted)throw Object.assign(new Error('Patch cancelled.'),{name:'AbortError',code:'ABORT_ERR'});};
// No destination promotion has been attempted. This does not claim that
// temporary or audit files were never created.
const preDispatch=error=>Object.assign(error,{actionDispatched:false});
async function beforePromotion(operation){try{return await operation();}catch(error){throw preDispatch(error);}}
const validId=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(id);

/** Replace exactly one literal span, preserving surrounding text and Windows line endings. */
export function patchText(text,oldText,newText){
  if(typeof text!=='string'||typeof oldText!=='string'||!oldText||typeof newText!=='string')throw fail('Supply non-empty oldText and string newText.',400);
  if(oldText.includes('\0')||newText.includes('\0'))throw fail('Patches accept UTF-8 text, not binary data.',400);
  const normalized=text.replace(/\r\n/g,'\n'),needle=oldText.replace(/\r\n/g,'\n'),first=normalized.indexOf(needle);
  if(first<0)throw fail('The old text no longer matches. Read the current content and retry.');
  if(normalized.indexOf(needle,first+1)>=0)throw fail('The old text matches more than once. Include more surrounding text.');
  const offset=index=>{let original=0,seen=0;while(seen<index){if(text[original]==='\r'&&text[original+1]==='\n')original++;original++;seen++;}return original;};
  const start=offset(first),end=offset(first+needle.length),span=text.slice(start,end);
  const crlf=span.includes('\r\n')||(!span.includes('\n')&&text.includes('\r\n')&&!text.replace(/\r\n/g,'').includes('\n'));
  const replacement=crlf?newText.replace(/\r\n/g,'\n').replace(/\n/g,'\r\n'):newText;
  const content=text.slice(0,start)+replacement+text.slice(end);
  if(Buffer.byteLength(content)>MAX_TEXT)throw fail('This patch exceeds the 1 MiB text-file limit.',413);
  if(content===text)throw fail('This patch would not change the file.',400);
  return content;
}

/** Which recorded change can be undone right now, and why the others cannot.
 * A file can only be restored one change at a time: the newest applied change
 * to that file is the one whose content the file still holds.
 */
export function patchUndoStates(records,{now=Date.now(),undoWindowMs=UNDO_WINDOW_MS}={}){
  const states=new Map(),byPath=new Map();
  for(const record of records){const list=byPath.get(record.path)||[];list.push(record);byPath.set(record.path,list);}
  for(const list of byPath.values()){
    list.sort((a,b)=>a.at.localeCompare(b.at)||a.id.localeCompare(b.id));
    const stack=[],undone=new Set();
    for(const record of list){
      if(record.action==='undo'){const index=stack.findIndex(item=>item.id===record.undoOf);if(index>=0){stack.splice(index,1);undone.add(record.undoOf);}continue;}
      if(record.status==='applied'||record.status==='prepared')stack.push(record);
    }
    const top=stack.at(-1);
    for(const record of list){
      if(record.action==='undo'){states.set(record.id,{undoable:false,undoBlockedReason:'This record is an undo of an earlier change.'});continue;}
      if(record.status!=='applied'&&record.status!=='prepared'){states.set(record.id,{undoable:false,undoBlockedReason:'This change was not applied to the file.'});continue;}
      const at=Date.parse(record.at);
      if(!Number.isFinite(at)){states.set(record.id,{undoable:false,undoBlockedReason:'This change has no usable date, so it cannot be undone.'});continue;}
      if(now-at>undoWindowMs){states.set(record.id,{undoable:false,undoBlockedReason:'Only changes from the past day can be undone.'});continue;}
      if(undone.has(record.id)){states.set(record.id,{undoable:false,undoBlockedReason:'This change was already undone.'});continue;}
      if(top&&top.id===record.id){states.set(record.id,{undoable:true,undoBlockedReason:''});continue;}
      states.set(record.id,{undoable:false,undoBlockedReason:'A newer change to this file must be undone first.'});
    }
  }
  return states;
}

/** Durable patch receipts live in the Relay profile, outside the user's project. */
export class FilePatchStore{
  constructor({dataDir,io=fs,undoWindowMs=UNDO_WINDOW_MS}={}){if(!dataDir)throw new Error('A patch history directory is required.');this.directory=path.join(path.resolve(dataDir),'file-patches');this.io=io;this.locks=new Map();this.pending=new Set();this.closed=false;this.undoWindowMs=Number.isFinite(undoWindowMs)&&undoWindowMs>0?undoWindowMs:UNDO_WINDOW_MS;}
  file(id){if(!validId(id))throw fail('Invalid patch ID.',400);return path.join(this.directory,id+'.json');}
  async save(record){await this.io.mkdir(this.directory,{recursive:true});const file=this.file(record.id),temp=file+'.'+randomUUID()+'.tmp';try{const handle=await this.io.open(temp,'wx',0o600);try{await handle.writeFile(JSON.stringify(record));await handle.sync();}finally{await handle.close();}await this.io.rename(temp,file);}finally{await this.io.rm(temp,{force:true}).catch(()=>{});}}
  async get(id,{signal}={}){check(signal);const file=this.file(id);let stat;try{stat=await this.io.stat(file);}catch(error){check(signal);if(error.code==='ENOENT')throw fail('Patch history entry not found.',404);throw error;}check(signal);if(stat.size>16*MAX_TEXT)throw fail('This patch receipt is too large to read.',413);const text=await this.io.readFile(file,{encoding:'utf8',...(signal?{signal}:{})});check(signal);const record=JSON.parse(text);if(record.version!==1||record.id!==id||!path.isAbsolute(record.path)||typeof record.before!=='string'||typeof record.after!=='string'||hash(record.before)!==record.beforeHash||hash(record.after)!==record.afterHash)throw fail('This patch receipt is damaged. Existing files were preserved.',500);return record;}
  async listingMetadata(id,{signal}={}){
    check(signal);const handle=await this.io.open(this.file(id),'r');
    try{
      const stat=await handle.stat();check(signal);
      if(stat.size>16*MAX_TEXT)throw fail('This patch receipt is too large to inspect.',413);
      const read=async(position,length)=>{check(signal);const bytes=Buffer.alloc(length);let filled=0;while(filled<length){check(signal);const result=await handle.read(bytes,filled,length-filled,position+filled);check(signal);if(result.bytesRead===0)break;filled+=result.bytesRead;}return bytes.subarray(0,filled).toString('utf8');};
      // save() writes metadata before the two text bodies and hashes/status after them.
      // Read only those bounded regions; full content integrity belongs to get()/undo().
      let prefix=await read(0,Math.min(stat.size,8192)),boundary=prefix.indexOf(',"before":');
      if(boundary<0&&stat.size>8192){prefix=await read(0,Math.min(stat.size,65536));boundary=prefix.indexOf(',"before":');}
      const suffix=await read(Math.max(0,stat.size-2048),Math.min(stat.size,2048)),footer=suffix.lastIndexOf(',"beforeHash":');
      if(boundary<0||footer<0)throw fail('Patch metadata is malformed or exceeds the bounded metadata region.',500);
      const record=JSON.parse(prefix.slice(0,boundary)+suffix.slice(footer));
      if(record.version!==1||record.id!==id||typeof record.path!=='string'||!path.isAbsolute(record.path)||typeof record.cwd!=='string'||!path.isAbsolute(record.cwd)||typeof record.at!=='string'||!Number.isFinite(Date.parse(record.at))||!['beforeHash','afterHash'].every(key=>typeof record[key]==='string'&&/^[a-f0-9]{64}$/.test(record[key]))||typeof record.status!=='string'||Object.hasOwn(record,'before')||Object.hasOwn(record,'after'))throw fail('Patch metadata is damaged.',500);
      return record;
    }finally{await handle.close();}
  }
  async list({cwd,runId,q,action,source,status,undoable,order='desc',limit=100,offset=0,signal}={}){
    check(signal);if(!Number.isSafeInteger(limit)||limit<1||limit>500||!Number.isSafeInteger(offset)||offset<0)throw fail('Use a valid history page.',400);
    const needle=String(q||'').trim().toLowerCase(),wantedAction=String(action||''),wantedSource=String(source||''),wantedStatus=String(status||''),onlyUndoable=undoable===true;
    let names;try{names=await this.io.readdir(this.directory);}catch(error){check(signal);if(error.code==='ENOENT')return{patches:[],total:0,hasMore:false,damaged:0,contentIntegrity:'not-checked',diagnostics:[]};throw error;}
    check(signal);names=names.filter(name=>/^[a-zA-Z0-9_-]+\.json$/.test(name));
    const entries=[],diagnostics=[];let damaged=0,index=0;
    const inspect=async()=>{while(index<names.length){check(signal);const id=names[index++].slice(0,-5);try{
      const record=await this.listingMetadata(id,{signal});if(cwd&&path.resolve(record.cwd)!==path.resolve(cwd)||runId&&record.runId!==runId)continue;entries.push(record);
    }catch(error){check(signal);if(error.name==='AbortError'||error.code==='ABORT_ERR')throw error;damaged++;if(diagnostics.length<10)diagnostics.push({patchId:id,code:error.code||'PATCH_METADATA_INVALID',message:String(error.message).slice(0,300)});}}};
    const scans=await Promise.allSettled(Array.from({length:Math.min(8,names.length)},inspect));const interrupted=scans.find(row=>row.status==='rejected');if(interrupted)throw interrupted.reason;check(signal);
    entries.sort((a,b)=>b.at.localeCompare(a.at)||b.id.localeCompare(b.id));
    const states=patchUndoStates(entries,{undoWindowMs:this.undoWindowMs});
    const filtered=entries.filter(record=>{
      if(needle&&!String(record.path||'').toLowerCase().includes(needle))return false;
      if(wantedAction&&record.action!==wantedAction)return false;
      if(wantedSource&&record.source!==wantedSource)return false;
      if(wantedStatus&&record.status!==wantedStatus)return false;
      if(onlyUndoable&&!states.get(record.id)?.undoable)return false;
      return true;
    });
    const ordered=order==='asc'?[...filtered].reverse():filtered;
    const page=ordered.slice(offset,offset+limit).map(record=>({...record,...states.get(record.id)}));
    return{patches:page,total:filtered.length,hasMore:offset+limit<filtered.length,damaged,contentIntegrity:'not-checked',diagnostics,...(damaged>diagnostics.length?{omittedDiagnostics:damaged-diagnostics.length}:{})};
  }
  async read(file){const stat=await this.io.stat(file);if(!stat.isFile()||stat.size>MAX_TEXT)throw fail('Choose a regular UTF-8 file no larger than 1 MiB.',413);const bytes=await this.io.readFile(file);if(bytes.includes(0))throw fail('Patches accept text files, not binary data.',400);let text;try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{throw fail('This file is not valid UTF-8 text.',400);}return{text,mode:stat.mode&0o777};}
  async serialized(file,operation){if(this.closed)throw fail('Patch history is shutting down.',503);const key=process.platform==='win32'?file.toLowerCase():file,previous=this.locks.get(key)||Promise.resolve();const next=previous.catch(()=>{}).then(operation);this.locks.set(key,next);this.pending.add(next);try{return await next;}finally{this.pending.delete(next);if(this.locks.get(key)===next)this.locks.delete(key);}}
  async replace(file,before,after,{cwd,source='agent',runId,nodeId,undoOf,signal}={}){
    check(signal);const id=randomUUID(),record={version:1,id,path:file,cwd:path.resolve(cwd||path.dirname(file)),at:new Date().toISOString(),action:undoOf?'undo':'patch',source,...(runId?{runId}:{}),...(nodeId?{nodeId}:{}),...(undoOf?{undoOf}:{}),before:before.text,after,beforeHash:hash(before.text),afterHash:hash(after),status:'prepared'};
    await beforePromotion(async()=>{await this.save(record);check(signal);});
    const temp=path.join(path.dirname(file),'.'+path.basename(file)+'.relay-patch-'+id+'.tmp');
    let promotionAttempted=false;
    try{
      await this.io.writeFile(temp,after,{encoding:'utf8',mode:before.mode,...(signal?{signal}:{})});
      check(signal);if(hash((await this.read(file)).text)!==record.beforeHash)throw fail('The file changed while this patch was being prepared. Read it and retry.');
      promotionAttempted=true;await this.io.rename(temp,file);promotionAttempted=false;
      record.status='applied';try{await this.save(record);}catch{return{...this.metadata(record),auditReceiptPending:true};}
      return this.metadata(record);
    }catch(error){
      if(promotionAttempted){
        let destinationHash=null;try{destinationHash=hash((await this.read(file)).text);}catch{}
        if(destinationHash===record.afterHash){record.status='applied';try{await this.save(record);}catch{return{...this.metadata(record),auditReceiptPending:true};}return this.metadata(record);}
        if(destinationHash!==record.beforeHash)throw error;
      }
      record.status=signal?.aborted?'cancelled':'not_applied';await this.save(record).catch(()=>{});
      // A failed preimage check or temporary write precedes promotion. A
      // rename with a lost acknowledgement is not a no-dispatch claim.
      throw promotionAttempted?error:preDispatch(error);
    }finally{await this.io.rm(temp,{force:true}).catch(()=>{});}
  }
  metadata(record){const{before,after,...metadata}=record;return metadata;}
  async patch({cwd,path:relative,oldText,newText,expectedHash,signal,runId,nodeId,source='agent'}){
    if(!path.isAbsolute(cwd||'')||typeof relative!=='string'||!relative||relative.includes('\0'))throw fail('Choose a working folder and file path.',400);
    const file=await this.io.realpath(path.resolve(cwd,relative));
    return this.serialized(file,async()=>{
      const {before,after}=await beforePromotion(async()=>{
        check(signal);const before=await this.read(file);
        if(expectedHash!==undefined&&expectedHash!==hash(before.text))throw fail('The file hash changed. Read the latest file before patching.');
        return {before,after:patchText(before.text,oldText,newText)};
      });
      return this.replace(file,before,after,{cwd,source,runId,nodeId,signal});
    });
  }
  async undo(id,{signal,source='user',runId,nodeId}={}){
    const record=await this.get(id);this.assertUndoWindow(record);
    const file=await this.io.realpath(record.path);
    if(record.status!=='applied'&&record.status!=='prepared')throw fail('This patch was not applied.');
    if(file!==record.path)throw fail('The patch destination moved. Existing files were preserved.');
    return this.serialized(file,async()=>{
      const before=await beforePromotion(async()=>{
        check(signal);const before=await this.read(file);
        if(hash(before.text)!==record.afterHash)throw fail('This file has newer changes. Undo the newer patch first, or edit the current file.');
        return before;
      });
      return this.replace(file,before,record.before,{cwd:record.cwd,source,runId,nodeId,undoOf:id,signal});
    });
  }
  /** A change can only be undone while it is recent enough to be safe to reverse. */
  assertUndoWindow(record){
    const at=Date.parse(record.at);
    if(!Number.isFinite(at))throw fail('This change has no usable date, so it cannot be undone.',409);
    if(Date.now()-at>this.undoWindowMs)throw fail('This change is older than a day. Only changes from the past day can be undone.',409);
  }
  async close(){this.closed=true;await Promise.allSettled([...this.pending]);}
}
