// Weak scope registry: guards own compact unsaved identities, not the process.
const processCalls = new Map();
const callScopeCleanup = new FinalizationRegistry(key => { if (!processCalls.get(key)?.deref()) processCalls.delete(key); });
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash, randomUUID } from 'node:crypto';
import { validNativeSubmissionObservation } from '../desktop/browser-submission-observation.mjs';
import { nativeReceiptOperationId, normalizeOperationalReceiptBinding } from './operational-receipts.mjs';
import { assertNoRetainedEffectConflict } from './legacy-operational-claims.mjs';
import { describeHostOperation } from './operation-descriptors.mjs';
import { workspaceRecoveryBinding } from './owner-recovery-workspace.mjs';
import { inspectWorkspaceFile, validateAppend, validateAppendLine, appendLineText } from './workspace-file-chunks.mjs';
import { createOperationalEffectLedger } from './operational-effect-ledger.mjs';

const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const digest = value => createHash('sha256').update(typeof value==='string'?value:JSON.stringify(canonical(value))).digest('hex');
const clone = value => structuredClone(value);
const now = () => new Date().toISOString();
const fail = (code,message) => Object.assign(new Error(message), {code,status:409,actionDispatched:false});
// Preserve expanded receipt journal capacity alongside compressed individual results.
const MAX_BYTES=64*1024*1024, COMPACT_AT_BYTES=8*1024*1024, MAX_RECORDS=10000;
const MAX_RESULT_BYTES=65536;
function packResult(row){
  if(!row.result||row.packedResult!==undefined)return row;
  const plain=Buffer.from(JSON.stringify(row.result));
  if(plain.length>MAX_RESULT_BYTES)return row;
  const packedResult={codec:'gzip-v1',bytes:plain.length,sha256:digest(plain.toString('utf8')),data:gzipSync(plain).toString('base64')};
  if(Buffer.byteLength(JSON.stringify(packedResult))+18>=plain.length)return row;
  const {result,...rest}=row;
  return {...rest,packedResult};
}
function unpackResult(row){
  if(!row||row.packedResult===undefined)return row;
  const {packedResult,...rest}=row;
  try{
    if(row.result!==undefined||packedResult?.codec!=='gzip-v1'||!Number.isSafeInteger(packedResult.bytes)||
      packedResult.bytes<1||packedResult.bytes>MAX_RESULT_BYTES||typeof packedResult.data!=='string'||packedResult.data.length>MAX_RESULT_BYTES*2)
      throw Error();
    const compressed=Buffer.from(packedResult.data,'base64');
    if(compressed.toString('base64')!==packedResult.data)throw Error();
    const plain=gunzipSync(compressed,{maxOutputLength:MAX_RESULT_BYTES});
    const text=plain.toString('utf8');
    if(plain.length!==packedResult.bytes||digest(text)!==packedResult.sha256)throw Error();
    const result=JSON.parse(text);
    if(!result||typeof result!=='object'||Array.isArray(result))throw Error();
    return {...rest,result};
  }catch{throw fail('OPERATIONAL_RESULT_UNAVAILABLE','The retained operation result cannot be decoded. Preserve its receipt; the operation was not repeated.');}
}
const parseArgs=call=>typeof call?.arguments==='string'?JSON.parse(call.arguments):call?.arguments||{};
const safeCall=call=>call&&!call.namespace&&['relay_browser','relay_workspace'].includes(call.name);
const reads=new Set(['tabs','diagnostics','snapshot','read','screenshot','downloads','wait','list','stat','search','find','patch_history']);
const relevant=(descriptor,call)=>descriptor?.effect==='commit'||descriptor?.effect==='opaque'&&call.name==='relay_browser'||call.name==='relay_workspace'&&['write','append','append_line','patch','undo_patch'].includes(parseArgs(call).action);
const bodyOf=result=>{for(const item of result?.contentItems||[])if(item?.type==='inputText')try{const value=JSON.parse(item.text);if(value&&typeof value==='object'&&!Array.isArray(value)&&!value.type?.startsWith('operational.'))return value;}catch{}return{};};
const descriptorKeys=descriptor=>[...new Set((descriptor.resources||[]).filter(item=>item.scopeOnly!==true&&item.access==='write').map(item=>item.key))].sort();
const conflict=(a,b)=>{
  if(a.state==='absent')return false;
  if(a.effectKey&&b.effectKey&&a.effectKey===b.effectKey)return true;
  if(a.state==='confirmed')return false;
  const common=a.resources.filter(key=>b.resources.includes(key));
  if(a.effect==='commit'||b.effect==='commit'||a.effect==='opaque'||b.effect==='opaque')return a.operationKey===b.operationKey||common.some(key=>key.startsWith('path:'))||common.some(key=>key.startsWith('form:'))&&(!a.resources.some(key=>key.startsWith('tab:'))||!b.resources.some(key=>key.startsWith('tab:'))||common.some(key=>key.startsWith('tab:')));
  return common.length>0;
};
const receipt=(value,success=true)=>({success,contentItems:[{type:'inputText',text:JSON.stringify(value)}]});
// Previous native patch handlers returned this exact stale-hash refusal
// before calling replace(), but omitted actionDispatched:false. Recover only
// the intact, host-authored refusal; never infer absence from a generic
// PATCH_CONFLICT, an interrupted call, or changed destination bytes.
function settleLegacyPatchPrecondition(row){
  if(row.state!=='unknown'||row.adapter!=='relay_workspace'||row.action!=='patch'||
     row.effect!=='interact'||row.deliveryState!=='returned'||row.effectKey||
     row.descriptor?.effect!=='interact'||row.resources?.length!==1||
     !row.resources[0].startsWith('path:')||
     !row.descriptor.resources?.some(resource=>resource.key===row.resources[0]&&resource.access==='write'&&!resource.scopeOnly))return false;
  let result,body,note;
  try{
    result=unpackResult(row).result;
    if(result?.success!==false||result.contentItems?.length!==2||
       result.contentItems.some(item=>item.type!=='inputText'))return false;
    body=JSON.parse(result.contentItems[0].text);
    note=JSON.parse(result.contentItems[1].text);
  }catch{return false;}
  const original={...result,contentItems:result.contentItems.slice(0,1)};
  if(digest(original)!==row.resultDigest||
     body?.code!=='PATCH_CONFLICT'||body.error!=='The file hash changed. Read the latest file before patching.'||
     Object.keys(body).length!==2||note?.type!=='operational.effect'||note.operationId!==row.operationId||
     note.effect!==row.effect||note.state!=='unknown'||note.source!=='generic')return false;
  const proof={kind:'observation',resourceKey:row.resources[0],digest:row.resultDigest,
    validation:{adapter:'relay_workspace',source:'legacy-native-patch-precondition',operationId:row.operationId,
      code:'PATCH_CONFLICT',reason:'expected-hash-mismatch-before-promotion'}};
  row.evidence||=[];
  row.evidence.push({...proof,id:'native-proof:'+digest(proof),at:now()});
  row.state='absent';row.settledAt=now();
  row.note='Recovered exact historical native stale-hash rejection; destination promotion was not attempted. Original returned result preserved.';
  return true;
}
const owned=(row,taskId,nodeId)=>row.taskId===taskId&&row.nodeId===nodeId;
const commitment=row=>({operationId:row.operationId,deliveryState:row.deliveryState||'interrupted',effectState:row.state,commit:row.descriptor?.commit,evidence:row.evidence||[]});
function matchingCorrelation(proof,row){
  const value=proof?.validation?.correlation,commit=row.descriptor?.commit;
  return proof?.kind==='observation'&&proof.validation?.source==='native-form-navigation'&&validNativeSubmissionObservation(value)
    &&commit&&value.operationId===row.operationId&&value.effectKey===commit.effectKey&&value.destinationKey===commit.destinationKey
    &&value.payloadDigest===commit.payloadDigest&&value.requestPayloadDigest===commit.requestPayloadDigest
    &&commit.documentKey==='document:'+value.sourceDocumentId&&proof.sourceVersion===value.documentId;
}
function acceptedBrowserProofs(observation,row){
  const evidence=Array.isArray(observation?.evidence)?observation.evidence:[];
  const correlations=evidence.filter(proof=>matchingCorrelation(proof,row));
  const confirmations=evidence.filter(proof=>proof?.kind==='external-confirmation'&&proof.confirmation?.effectKey===row.effectKey
    &&['confirmed','absent'].includes(proof.confirmation?.status)&&proof.confirmation.prior!==true
    &&proof.validation?.adapter==='relay_browser'&&proof.validation?.source==='host-correlated-native-form-text'
    &&proof.validation.operationId===row.operationId&&proof.validation.destinationKey===row.descriptor.commit.destinationKey
    &&correlations.some(item=>item.validation.correlation.requestId===proof.validation.requestId
      &&item.sourceVersion===proof.sourceVersion&&item.sourceVersion===proof.validation.documentId));
  // The mapping is authored by a caller. A correlated visible text is a fact,
  // but its claimed business meaning is not protocol-authenticated. In
  // particular, an error response cannot prove the server did nothing.
  const interpretations=confirmations.map(proof=>({provenance:'caller-mapped-native-text',
    interpretedState:proof.confirmation.status,observedText:proof.validation.receiptStatus,
    operationId:row.operationId,requestId:proof.validation.requestId,documentId:proof.validation.documentId,
    bindingDigest:proof.validation.bindingDigest,observationDigest:proof.digest,
    assurance:'Business acceptance and absence are not established by this mapping.'}));
  return {evidence:correlations,interpretations,state:'unknown'};
}
/** Host receipt plus independently checked file bytes; no plan/model pass. */
async function verifiedWorkspaceEffect(call,result,descriptor){
  if(result?.success!==true||call?.name!=='relay_workspace')return false;
  let args,body;
  try{
    args=typeof call.arguments==='string'?JSON.parse(call.arguments):call.arguments;
    body=JSON.parse(result.contentItems?.find(item=>item.type==='inputText')?.text||'null');
  }catch{return false;}
  if(!['write','append','append_line','patch','undo_patch'].includes(args?.action)||typeof body?.path!=='string'||!path.isAbsolute(body.path))return false;
  const canonicalPath=(await fs.realpath(body.path)).replace(/\\/g,'/');
  const resourceKey='path:'+(process.platform==='win32'?canonicalPath.toLowerCase():canonicalPath);
  if(!descriptor.resources.some(item=>item.key===resourceKey&&!item.scopeOnly))return false;
  const expected=args.action==='write'&&typeof args.text==='string'
    ?createHash('sha256').update(args.text).digest('hex')
    :typeof body.afterHash==='string'&&/^[a-f0-9]{64}$/.test(body.afterHash)?body.afterHash:null;
  if(!expected||args.action==='write'&&body.atomic!==true||args.action!=='write'&&body.status!=='applied')return false;
  let handle;
  try{
    handle=await fs.open(body.path,'r');const info=await handle.stat();
    if(!info.isFile())return false;
    const hash=createHash('sha256'),buffer=Buffer.allocUnsafe(65536);
    for(let offset=0;offset<info.size;){
      const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,info.size-offset),offset);
      if(!bytesRead)return false;
      hash.update(buffer.subarray(0,bytesRead));offset+=bytesRead;
    }
    return hash.digest('hex')===expected;
  }catch{return false;}finally{await handle?.close().catch(()=>{});}
}

/** Durable host operations. Planning intent and completion never authorize this journal. */
export function createOperationalEffectGuard({store,cwd,taskId,runId,nodeId,onEvent=()=>{},onConfirmedCommit=()=>{},ownerRecovery,signal}={}){
  if(!store||typeof store.enqueue!=='function'||typeof store.file!=='function'||!path.isAbsolute(cwd||'')||!taskId||!runId||!nodeId)throw new Error('Independent effects require durable storage and exact host workspace/worker identity.');
  const storeKey='native-effects-'+digest(process.platform==='win32'?path.resolve(cwd).toLowerCase():path.resolve(cwd)).slice(0,32),file=store.file(storeKey)+'.effects';
  const cacheKey=process.platform==='win32'?path.resolve(file).toLowerCase():path.resolve(file);
  let callCache=processCalls.get(cacheKey)?.deref();
  if(!callCache){callCache={calls:new Map(),results:new Map()};processCalls.set(cacheKey,new WeakRef(callCache));callScopeCleanup.register(callCache,cacheKey);}
  const pending=callCache.calls,handlers=new Map();
  const serialized=operation=>store.enqueue(storeKey,operation);
  // Results larger than the inline budget live beside the journal as
  // content-addressed sidecars. The receipt keeps only a digest-checked
  // reference, so an indexed write stays a cheap row update instead of
  // rewriting the whole payload into the journal on every native call.
  const resultDirectory=file+'.results';
  const resultPath=sha256=>path.join(resultDirectory,sha256+'.json');
  async function writeResultSidecar(value){
    const bytes=Buffer.from(JSON.stringify(value),'utf8');
    const sha256=createHash('sha256').update(bytes).digest('hex');
    const target=resultPath(sha256);
    // A file at this content address is only trusted when its bytes still
    // match. A truncated or altered sidecar is rewritten before it is
    // referenced, so a receipt never points at unusable bytes.
    try{
      const info=await fs.stat(target);
      if(info.size===bytes.length){
        const existing=await fs.readFile(target);
        if(createHash('sha256').update(existing).digest('hex')===sha256)
          return {sha256,bytes:bytes.length};
      }
    }catch{}
    await fs.mkdir(resultDirectory,{recursive:true});
    const temporary=target+'.'+randomUUID()+'.tmp';
    let handle;
    try{
      handle=await fs.open(temporary,'w',0o600);
      await handle.writeFile(bytes);
      // The sidecar must be durable before the receipt that references it.
      await handle.sync();
      await handle.close();
      handle=null;
      await fs.rename(temporary,target);
      // Publish the directory entry so the rename survives a power loss.
      try{
        const directory=await fs.open(resultDirectory,'r');
        try{await directory.sync();}finally{await directory.close();}
      }catch{/* Directory fsync is not available on every platform. */}
    }catch(error){
      if(handle)await handle.close().catch(()=>{});
      await fs.rm(temporary,{force:true}).catch(()=>{});
      throw error;
    }
    return {sha256,bytes:bytes.length};
  }
  // Full action results remain durable, but do not consume the bounded index.
  // A missing or altered sidecar fails closed; it is never authority to replay.
  async function storedResult(row){
    if(row.result!==undefined)return clone(row.result);
    if(row.packedResult!==undefined)return clone(unpackResult(row).result);
    if(!row.resultRef)return null;
    try{
      const bytes=await fs.readFile(resultPath(row.resultRef.sha256));
      if(bytes.length!==row.resultRef.bytes||createHash('sha256').update(bytes).digest('hex')!==row.resultRef.sha256)
        throw new Error('Retained result digest mismatch');
      return JSON.parse(bytes.toString('utf8'));
    }catch{
      throw fail('OPERATIONAL_RESULT_UNAVAILABLE','The retained result could not be verified. Do not replay the external action.');
    }
  }
  const ledger=createOperationalEffectLedger({file,cwd,assertOwner:async()=>{
    const token=store.lockOwners?.get(storeKey);
    const holder=JSON.parse(await fs.readFile(store.file(storeKey)+'.lock','utf8'));
    if(!token||holder.pid!==process.pid||holder.token!==token)
      throw fail('OPERATIONAL_RECEIPTS_UNAVAILABLE','The operational ledger lock changed.');
  }});
  const records=options=>ledger.list(options);

  async function saveOutcome(operationId,{state='unknown',deliveryState,evidence=[],interpretations=[],result,resultDigest,note}={}){
    let confirmedTransition=false;
    const saved=await serialized(async()=>{
      // Offload inside the lock: the captured result and the receipt that
      // references it are published together, so a reclaim sweep can never see
      // a result whose receipt is still being committed.
      let offloaded=null;
      if(result!==undefined&&Buffer.byteLength(JSON.stringify(result),'utf8')>MAX_RESULT_BYTES)
        offloaded=await writeResultSidecar(result);
      return ledger.transact(ops=>{
      const row=ops.get(operationId);
      if(!row||!owned(row,taskId,nodeId))throw fail('OPERATIONAL_RECEIPT_MISSING','The original operation receipt is missing. Do not replay it.');
      if(deliveryState)row.deliveryState=deliveryState;
      if(resultDigest)row.resultDigest=resultDigest;
      if(result!==undefined){
        delete row.packedResult;
        if(offloaded){delete row.result;row.resultRef=offloaded;}
        else{
          delete row.resultRef;
          row.result=clone(result);
          const compact=packResult(row);
          if(compact.packedResult){delete row.result;row.packedResult=compact.packedResult;}
        }
      }
      row.evidence||=[];
      for(const proof of evidence){const id='native-proof:'+digest(proof);if(!row.evidence.some(item=>item.id===id))row.evidence.push({...clone(proof),id,at:now()});}
      row.interpretations||=[];
      for(const value of interpretations){const id='interpretation:'+digest(value);if(!row.interpretations.some(item=>item.id===id))row.interpretations.push({...clone(value),id,at:now()});}
      if(row.state==='unknown'&&['absent','confirmed'].includes(state)){row.state=state;row.settledAt=now();confirmedTransition=state==='confirmed'&&row.effect==='commit'&&row.adapter==='relay_browser'&&evidence.length>0;}
      if(note)row.note=String(note).slice(0,500);
      ops.update(row);return row;
      });
    });
    if(confirmedTransition&&saved?.state==='confirmed')try{onConfirmedCommit({adapter:saved.adapter,effect:saved.effect,effectKey:saved.effectKey,operationId:saved.operationId});}catch{ /* Optional progress telemetry cannot change the receipt. */ }
    return saved;
  }
  async function desiredWorkspace(call,descriptor){
    if(call.name!=='relay_workspace')return null;
    const args=parseArgs(call),key=descriptor.resources.find(item=>!item.scopeOnly&&item.key.startsWith('path:'))?.key;
    if(!key)return null;
    if(args.action==='write'&&typeof args.text==='string')return{pathKey:key,sha256:digest(args.text)};
    if(args.action==='append')try{
      validateAppend(args);
      const identity=await inspectWorkspaceFile(key.slice(5),{signal,textOnly:true,appendBytes:Buffer.from(args.text,'utf8')});
      if(identity.sha256===args.expectedHash)return{pathKey:key,sha256:identity.afterHash};
    }catch{}
    if(args.action==='append_line')try{
      validateAppendLine(args);
      const identity=await inspectWorkspaceFile(key.slice(5),{signal,textOnly:true,appendBytes:Buffer.from(appendLineText(args.text),'utf8')});
      if(typeof args.expectedHash!=='string'||identity.sha256===args.expectedHash)return{pathKey:key,sha256:identity.afterHash};
    }catch{}
    return null;
  }
  async function reserve(call,descriptor,operationId,callDigest){
    const expectation=await desiredWorkspace(call,descriptor);
    return serialized(async()=>ledger.transact(ops=>{
      const candidate={operationId,callId:call.callId||null,callDigest,taskId,runId,nodeId,at:now(),adapter:call.name,action:parseArgs(call).action,
        effect:descriptor.effect,effectKey:descriptor.commit?.effectKey||null,operationKey:descriptor.operationKey,resources:descriptorKeys(descriptor),state:'unknown',deliveryState:'dispatched',descriptor:clone(descriptor),evidence:[],interpretations:[],application:false,...(expectation?{expectation}:{})};
      if(call.name==='relay_workspace'){
        // Reconcile only the exact original pre-dispatch stale-hash proof.
        // The SQLite transaction makes the proof and any new reservation atomic.
        for(const old of ops.conflicts(candidate)){
          if(old.operationId!==operationId&&conflict(old,candidate)&&settleLegacyPatchPrecondition(old))
            ops.update(old);
        }
      }
      const prior=ops.get(operationId)||(call.name!=='relay_browser'?ops.conflicts(candidate).find(item=>conflict(item,candidate)):null);
      if(prior)throw fail('OPERATIONAL_EFFECT_UNCERTAIN','The same native effect or resource is retained as '+prior.operationId+'. '+(owned(prior,taskId,nodeId)?'Inspect it with relay_effects read.':'Only its original task and worker can inspect or reconcile it; this worker cannot access that receipt.')+' No operation was dispatched; unrelated work remains available.');
      ops.insert(candidate);return candidate;
    }));
  }
  async function nativeObservation(raw,call,result,descriptor,rows,context){
    if(call.name!=='relay_browser'||typeof raw.normalizeOperationalResult!=='function')return null;
    const receiptBindings=[...new Map(rows.flatMap(row=>row.receiptBindings||[]).map(binding=>[digest(binding),binding])).values()];
    return raw.normalizeOperationalResult(result,{...context,call,descriptor,cwd,receiptBindings,commitments:rows.filter(row=>row.descriptor?.commit).map(commitment)});
  }
  async function observeRead(raw,call,result,context={}){
    if(result?.success!==true)return;
    if(raw.operationOwner&&(raw.operationOwner.taskId!==taskId||raw.operationOwner.nodeId!==nodeId))return;
    const rows=(await records({taskId,nodeId,unresolvedAdapter:call.name})).filter(row=>row.descriptor);
    const unresolved=rows;if(!unresolved.length)return;
    const descriptor=await raw.describeOperation(call,context);
    if(descriptor.effect!=='observe')return;
    if(call.name==='relay_browser'){
      const observed=await nativeObservation(raw,call,result,descriptor,rows,context);
      for(const row of unresolved){const proof=acceptedBrowserProofs(observed,row);if(proof.evidence.length)await saveOutcome(row.operationId,proof);}
    }else if(['read','stat'].includes(parseArgs(call).action)){
      const body=bodyOf(result);
      for(const row of unresolved){
        if(!row.expectation||body.sha256!==row.expectation.sha256||!descriptor.resources.some(item=>!item.scopeOnly&&item.key===row.expectation.pathKey))continue;
        // A native full-file hash plus current independently read bytes proves the desired content, not historical acceptance.
        if(await verifiedWorkspaceEffect({name:'relay_workspace',arguments:{action:'patch'}},receipt({path:body.path,status:'applied',afterHash:body.sha256}),row.descriptor))
          await saveOutcome(row.operationId,{state:'confirmed',evidence:[{kind:'observation',resourceKey:row.expectation.pathKey,digest:body.sha256,validation:{adapter:'relay_workspace',source:'native-file-readback',operationId:row.operationId}}]});
      }
    }
  }
  function wrap(raw){
    if(typeof raw!=='function')return raw;
    if(raw.operationAdapter)handlers.set(raw.operationAdapter,raw);
    const wrapped=async(call,context={})=>{
      call=clone(call);
      if(call?.name==='relay_find_files'){
        if(call.namespace)return receipt({code:'OPERATIONAL_NATIVE_NAMESPACE',error:'Native file search cannot be dispatched through a namespaced call.',actionDispatched:false},false);
        const result=await raw(call,context); // Handler validates the dedicated immutable schema.
        const observation={...call,name:'relay_workspace',arguments:{...parseArgs(call),action:'find'}};
        try{await observeRead(raw,observation,result,context);}catch(error){onEvent({type:'operation.receipt.warning',code:'OPERATIONAL_RECEIPT_UNCERTAIN',message:String(error.message).slice(0,500)});}
        return result;
      }
      if(call?.namespace&&['relay_browser','relay_workspace'].includes(call.name))return receipt({code:'OPERATIONAL_NATIVE_NAMESPACE',error:'Native effects cannot be dispatched through a namespaced call.',actionDispatched:false},false);
      if(!safeCall(call))return raw(call,context);
      handlers.set(call.name,raw);
      const args=parseArgs(call);
      if(reads.has(args.action)){
        const result=await raw(call,context);
        if(args.action!=='run')try{await observeRead(raw,call,result,context);}catch(error){onEvent({type:'operation.receipt.warning',code:'OPERATIONAL_RECEIPT_UNCERTAIN',message:String(error.message).slice(0,500)});}
        return result;
      }
      const callDigest=digest({name:call.name,arguments:args}),callId=call.callId||randomUUID(),operationId=nativeReceiptOperationId(taskId,runId,nodeId,callId);
      if(pending.has(operationId)){const active=pending.get(operationId);if(active.callDigest!==callDigest)throw fail('OPERATIONAL_CALL_ID_REUSED','The same call ID has different arguments.');if(active.promise)return clone(await active.promise);if(active.durable){let saved;try{const row=await ledger.get(operationId);if(row?.callDigest===callDigest)saved=await storedResult(row);}catch{}if(saved)return clone(saved);throw fail('OPERATIONAL_RESULT_UNAVAILABLE','This exact call was already handled but its durable result is unavailable. It was not repeated.');}if(active.error)throw Object.assign(new Error(active.error.message),active.error);if(callCache.results.has(operationId))return clone(callCache.results.get(operationId));throw fail('OPERATIONAL_RESULT_UNAVAILABLE','This exact call was already handled but its result is no longer cached. It was not repeated.');}
      const execute=async()=>{
        let previous,journalError;try{previous=await ledger.get(operationId);}catch(error){journalError=error;}
        if(previous){if(previous.callDigest!==callDigest)throw fail('OPERATIONAL_CALL_ID_REUSED','The same call ID has different arguments.');const saved=await storedResult(previous);if(saved)return clone(saved);throw fail('OPERATIONAL_EFFECT_UNCERTAIN','This exact operation is retained but has no recoverable result. Inspect it; it was not repeated.');}
        if(raw.operationOwner&&(raw.operationOwner.taskId!==taskId||raw.operationOwner.nodeId!==nodeId))throw fail('OPERATIONAL_OWNER_MISMATCH','The native adapter belongs to another worker.');
        let descriptor;
        try{descriptor=await (typeof raw.describeOperation==='function' ? raw.describeOperation(call,context)
          : call.name==='relay_workspace'&&args.action==='run' ? describeHostOperation(call,{cwd})
          : Promise.reject(fail('OPERATION_DESCRIPTOR_UNAVAILABLE','The native operation descriptor is unavailable.')));}
        catch(error){
          // Browser descriptor resolution only observes, before raw can dispatch input.
          if(call.name==='relay_browser'&&error instanceof Error){
            const known=Object.assign(error,{actionDispatched:false});
            const refreshed=await raw.recoverStaleReference?.(call,known,context);
            if(refreshed)return refreshed;
            throw known;
          }
          throw error;
        }
        if(descriptor.effect==='observe'){
          const result=await raw(call,context);
          try{await observeRead(raw,call,result,context);}catch{}
          return result;
        }

        // Browser receipts describe effects; they do not decide which new actions are allowed.
        // Same-call replay protection above remains; no automatic retry is introduced.
        if(call.name==='relay_browser'){
          let reservation=null,result,thrown,dispatchAdmission;
          const warn=error=>onEvent({type:'operation.receipt.warning',code:'OPERATIONAL_RECEIPT_UNAVAILABLE',operationId,message:String(error.message).slice(0,500)});
          const browserContext={...context,operationId,operationDescriptor:descriptor,onOperationDispatch:current=>{
            dispatchAdmission=(async()=>{
              if(signal?.aborted||context.signal?.aborted)throw fail('OWNER_RECOVERY_CANCELLED','The run stopped before dispatch.');
              if(context.onOperationDispatch)await context.onOperationDispatch(current);
              if(relevant(current,call))try{
                if(journalError)throw journalError;
                reservation=await reserve(call,current,operationId,callDigest);
              }catch(error){
                warn(error);
                // Dispatch admission is a hard precondition: a missing journal
                // reservation must never become an untracked external effect.
                throw Object.assign(error,{actionDispatched:false});
              }
            })();
            return dispatchAdmission;
          }};
          try{result=await raw(call,browserContext);}catch(error){thrown=error;}
          if(dispatchAdmission)try{await dispatchAdmission;}catch(error){
            // Defend against an adapter that accidentally masks a rejected
            // pre-dispatch hook. Its successful return is not trustworthy.
            if(!thrown&&result?.success!==false)thrown=Object.assign(new Error('The browser adapter returned after denied receipt admission; inspect destination effects before any retry.'),{code:'OPERATIONAL_ADMISSION_UNCERTAIN',cause:error});
          }
          if(reservation){
            const body=bodyOf(result),absent=thrown?.actionDispatched===false||thrown?.inputDispatched===false||body.actionDispatched===false||body.inputDispatched===false;
            let state=absent?'absent':'unknown',evidence=[],interpretations=[];
            if(!absent&&result?.success===true){
              try{const observed=await nativeObservation(raw,call,result,descriptor,[reservation],context),proof=acceptedBrowserProofs(observed,reservation);state=proof.state;evidence=proof.evidence;interpretations=proof.interpretations;}
              catch{}
            }
            const note={type:'operational.effect',operationId,effect:descriptor.effect,state,source:reservation.application?'application':'generic',confirmation:'Tool return is not proof of external acceptance',enforcement:'observational-only'};
            const returned=result?{...result,contentItems:[...(result.contentItems||[]),{type:'inputText',text:JSON.stringify(note)}]}:undefined;
            try{const saved=await saveOutcome(operationId,{state,evidence,interpretations,deliveryState:absent?'cancelled-before-dispatch':thrown?'interrupted':'returned',result:returned,resultDigest:digest(result||{code:thrown?.code||null,message:thrown?.message||null})});note.state=saved.state;}
            catch(error){note.state='unknown';onEvent({type:'operation.receipt.warning',code:'OPERATIONAL_RECEIPT_UNCERTAIN',operationId,message:String(error.message).slice(0,500)});}
            onEvent(note);if(result)result={...result,contentItems:[...(result.contentItems||[]),{type:'inputText',text:JSON.stringify(note)}]};
          }
          if(thrown)throw thrown;
          return result;
        }
        const legacyCall={tool:call.name,action:args.action};
        let recovery=null,recoveryBinding=null;
        try { await assertNoRetainedEffectConflict(store,taskId,descriptor,legacyCall); }
        catch(error) {
          if(!ownerRecovery?.enabled||!error.recoveryClaims?.length||args.action==='run')
            return {...receipt({code:error.code,error:error.message,actionDispatched:false},false),code:error.code};
          try{
            if(call.name==='relay_workspace'&&['write','append','append_line','patch','undo_patch'].includes(args.action))
              recoveryBinding=await workspaceRecoveryBinding(descriptor);
            else if(call.name==='relay_browser'&&typeof raw.captureRecoveryBinding==='function'&&typeof raw.revalidateRecoveryBinding==='function')
              recoveryBinding=await raw.captureRecoveryBinding(call,context);
            else throw fail('OWNER_RECOVERY_UNAVAILABLE','This operation has no exact recoverable target. Ordinary inspection remains available.');
            onEvent({type:'operation.recovery.pending',operationId,message:'One exact action awaits native owner review; no action was dispatched.'});
            recovery=await ownerRecovery.request({taskId,runId,nodeId,operationId,signal:signal||context.signal,
              candidate:{tool:call.name,action:args.action,target:descriptorKeys(descriptor).join("\n"),summary:args.action+' on the exact retained target',
                parameters:clone(args),preconditions:clone(recoveryBinding),descriptor:clone(descriptor)},claims:error.recoveryClaims});
          }catch(recoveryError){return {...receipt({code:recoveryError.code,error:recoveryError.message,actionDispatched:false},false),code:recoveryError.code};}
        }
        // Opaque workspace commands are not new receipt authority, but they must
        // still respect historical uncertainty before their actual dispatch.
        let reservation=null,result,thrown,dispatchAdmission;
        const dispatchContext={...context,...(recovery?{recoveryBinding}:{}),operationId,operationDescriptor:descriptor,onOperationDispatch:current=>dispatchAdmission=store.enqueue('native-recovery-admission',async()=>{
          if(journalError)throw journalError;
          if(current.operationKey!==descriptor.operationKey)throw fail('OPERATION_DESCRIPTOR_CHANGED','The operation changed before dispatch.');
          if(signal?.aborted||context.signal?.aborted)throw fail('OWNER_RECOVERY_CANCELLED','The run stopped before dispatch.');
          if(recovery){
            if(call.name==='relay_workspace'){
              if(digest(await workspaceRecoveryBinding(current))!==digest(recoveryBinding))throw fail('OWNER_RECOVERY_PRECONDITION','The file changed while awaiting review.');
            }else await raw.revalidateRecoveryBinding(recoveryBinding,call,context);
          }
          await assertNoRetainedEffectConflict(store,taskId,current,legacyCall,{acceptedClaims:recovery?.claims||[]});
          if(relevant(current,call))reservation=await reserve(call,current,operationId,callDigest);
          if(context.onOperationDispatch)await context.onOperationDispatch(current);
          if(recovery){ownerRecovery.consumed(recovery.requestId);onEvent({type:'operation.recovery.authorized',operationId,requestId:recovery.requestId,binding:recovery.binding,claimDigests:recovery.claims.map(row=>row.digest),message:'Owner accepted retained uncertainty for this exact action only; old outcomes remain unchanged.'});}
        })};
        try{result=await raw(call,dispatchContext);}catch(error){thrown=error;}
        // Queue cancellation can return before an in-progress admission finishes.
        // Settle its eventual reservation before returning, without replaying input.
        if(dispatchAdmission)try{await dispatchAdmission;}catch{}
        if(recovery)ownerRecovery.abandon(recovery.requestId);
        if(reservation){
          const body=bodyOf(result),absent=thrown?.actionDispatched===false||thrown?.inputDispatched===false||body.actionDispatched===false||body.inputDispatched===false;
          let state=absent?'absent':'unknown',evidence=[],interpretations=[];
          if(!absent&&result?.success===true){
            try{const observed=await nativeObservation(raw,call,result,descriptor,[reservation],context),proof=acceptedBrowserProofs(observed,reservation);state=proof.state;evidence=proof.evidence;interpretations=proof.interpretations;
              if(call.name==='relay_workspace'&&await verifiedWorkspaceEffect(call,result,descriptor)){state='confirmed';evidence=[{kind:'observation',resourceKey:reservation.resources.find(key=>key.startsWith('path:')),digest:digest(body),validation:{adapter:'relay_workspace',source:'native-write-readback',operationId}}];}}
            catch{}
          }
          const note={type:'operational.effect',operationId,effect:descriptor.effect,state,source:reservation.application?'application':'generic',confirmation:'Tool return is not proof of external acceptance',deduplication:'One exact destination or resource; unrelated work can continue'};
          const returned=result?{...result,contentItems:[...(result.contentItems||[]),{type:'inputText',text:JSON.stringify(note)}]}:undefined;
          try{const saved=await saveOutcome(operationId,{state,evidence,interpretations,deliveryState:absent?'cancelled-before-dispatch':thrown?'interrupted':'returned',result:returned,resultDigest:digest(result||{code:thrown?.code||null,message:thrown?.message||null})});note.state=saved.state;}
          catch(error){note.state='unknown';onEvent({type:'operation.receipt.warning',code:'OPERATIONAL_RECEIPT_UNCERTAIN',operationId,message:String(error.message).slice(0,500)});}
          onEvent(note);if(result)result={...result,contentItems:[...(result.contentItems||[]),{type:'inputText',text:JSON.stringify(note)}]};
        }
        if(thrown)throw thrown;return result;
      };
      const promise=execute();pending.set(operationId,{callDigest,promise});
      let result,error;
      try{result=await promise;return clone(result);}catch(thrown){error=thrown;throw thrown;}
      finally{
        let durable=false;
        try{const row=await ledger.get(operationId);durable=!!(row&&row.callDigest===callDigest&&(row.result||row.resultRef||row.packedResult));}catch{}
        if(durable){pending.set(operationId,{callDigest,durable:true});callCache.results.delete(operationId);}
        else{
          pending.set(operationId,{callDigest,...(error?{error:{code:String(error.code||'OPERATIONAL_RESULT_UNAVAILABLE').slice(0,100),message:String(error.message||'Prior call failed').slice(0,500),...(error.actionDispatched===false?{actionDispatched:false}:{})}}:{})});
          if(!error&&Buffer.byteLength(JSON.stringify(result??null))<=65536){callCache.results.set(operationId,clone(result));while(callCache.results.size>32)callCache.results.delete(callCache.results.keys().next().value);}
        }
      }
    };
    wrapped.describeOperation=raw.describeOperation?.bind(raw);wrapped.normalizeOperationResult=raw.normalizeOperationResult?.bind(raw);wrapped.normalizeOperationalResult=raw.normalizeOperationalResult?.bind(raw);return wrapped;
  }
  async function handle(call,context={}){
    try{
      if(call.name!=='relay_effects'||call.namespace)throw fail('OPERATIONAL_TOOL_INVALID','Use the native operational receipt tool.');
      const args=parseArgs(call),allowed=['action','operationId','tabId','receiptBinding'];
      if(Object.keys(args).some(key=>!allowed.includes(key))||!['list','read','reconcile'].includes(args.action))throw fail('OPERATIONAL_TOOL_INVALID','Use list, read, or reconcile with supported fields.');
      if(args.action==='list'){
        if(Object.keys(args).length!==1)throw fail('OPERATIONAL_TOOL_INVALID','List takes only action.');
        const {total,rows}=await ledger.latest({taskId,nodeId,limit:100});
        return receipt({total,truncated:total>100,operations:rows.map(({operationId,adapter,action,state,deliveryState,at,settledAt,evidence,interpretations})=>({operationId,adapter,action,state,deliveryState,at,settledAt,evidenceCount:evidence?.length||0,interpretationCount:interpretations?.length||0}))});
      }
      if(typeof args.operationId!=='string')throw fail('OPERATIONAL_TOOL_INVALID','Select an exact retained operation ID.');
      const row=await ledger.get(args.operationId);
      if(!row||!owned(row,taskId,nodeId))throw fail('OPERATIONAL_RECEIPT_NOT_FOUND','This worker has no such retained operation.');
      const hydrated=row.resultRef||row.packedResult?{...row,result:await storedResult(row)}:row;
      if(args.action==='read'){if(args.tabId!==undefined||args.receiptBinding!==undefined)throw fail('OPERATIONAL_TOOL_INVALID','Read takes only the retained operation ID.');return receipt(hydrated);}
      if(row.state!=='unknown')return receipt(hydrated);
      const raw=handlers.get('relay_browser');
      if(row.adapter!=='relay_browser'||!row.descriptor?.commit||!raw||typeof args.tabId!=='string'||!args.tabId)throw fail('OPERATIONAL_RECONCILIATION_UNAVAILABLE','Use ordinary native reads for local files. This browser receipt requires its retained native POST and an available owned response page.');
      if(raw.operationOwner&&(raw.operationOwner.taskId!==taskId||raw.operationOwner.nodeId!==nodeId))throw fail('OPERATIONAL_OWNER_MISMATCH','The native browser belongs to another worker.');
      const binding=args.receiptBinding?normalizeOperationalReceiptBinding(args.receiptBinding):null;
      if(binding&&binding.outcomeFields.some(name=>(row.descriptor.commit.identityDigests||[]).filter(item=>item.name===name).length!==1))throw fail('OPERATIONAL_RECEIPT_BINDING_INVALID','Receipt identity must use actual submitted form-field names.');
      const observedCall={name:'relay_browser',callId:call.callId,arguments:{action:'read',browser:'relay',tabId:args.tabId}};
      const descriptor=await raw.describeOperation(observedCall,context),result=await raw(observedCall,{...context,operationDescriptor:descriptor});
      if(result?.success!==true)return result;
      const candidate={...row,receiptBindings:binding?[binding]:row.receiptBindings||[]};
      const observed=await nativeObservation(raw,observedCall,result,descriptor,[candidate],context),proof=acceptedBrowserProofs(observed,candidate);
      if(binding&&proof.evidence.some(item=>matchingCorrelation(item,row))){
        await serialized(async()=>ledger.transact(ops=>{const current=ops.get(row.operationId);if(!current||!owned(current,taskId,nodeId))throw fail('OPERATIONAL_RECEIPT_MISSING','The operation receipt changed.');
          if(current.receiptBindings?.length&&digest(current.receiptBindings)!==digest([binding]))throw fail('OPERATIONAL_RECEIPT_BINDING_CHANGED','The retained receipt mapping cannot be reinterpreted. Read it and preserve the original evidence.');
          current.receiptBindings=[binding];ops.update(current);return current;}));
      }
      if(proof.evidence.length)await saveOutcome(row.operationId,proof);
      return receipt({operation:await (async()=>{const updated=await ledger.get(row.operationId);return updated.resultRef||updated.packedResult?{...updated,result:await storedResult(updated)}:updated;})(),observation:result,outcomeAssurance:'Native request/response and observed text are retained. This adapter does not establish business acceptance or absence; unrelated work may continue.'});
    }catch(error){return receipt({code:error.code||'OPERATIONAL_RECEIPTS_UNAVAILABLE',error:String(error.message).slice(0,1000),actionDispatched:false},false);}
  }
  const attach=(name,raw)=>{if(typeof raw==='function')handlers.set(name,raw);};
  // Metadata only: callers such as stopped-tab adoption need receipt state,
  // not replay bodies. Only an exact replay or relay_effects read decodes one.
  const receiptMetadata=async()=> (await records()).map(({result,packedResult,...metadata})=>metadata);
  return{wrap,records:receiptMetadata,handle,attach,scopeId:storeKey};
}
