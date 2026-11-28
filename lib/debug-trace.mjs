import fs, {promises as defaultIO} from 'node:fs';
import path from 'node:path';
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto';

export const DEBUG_TRACE_SCHEMA='blackice.debug-trace.v1';
const DEFAULT_LIMITS=Object.freeze({inlineBytes:32*1024,maxBytes:512*1024*1024,maxPendingBytes:64*1024*1024,maxGapRanges:256,maxSensitiveBytes:4*1024*1024,maxSensitiveValues:8192});
const privateActions=new Set(['fill','type','select','press','interaction']);
const secretKey=/^(?:(?:generated|new|current)?password|passwd|passphrase|secret|secrets|client[_-]?secret|api[_-]?key|authorization|proxy[_-]?authorization|cookie|cookies|set[_-]?cookie|access[_-]?token|refresh[_-]?token|id[_-]?token|session[_-]?token|csrf[_-]?token|token|observationReceipt|taskContext|private[_-]?key|credential(?:s|Value)?|oneTimeCode|otp)$/i;
const identityKey=/^(?:type|phase|stage|layer|action|tool|namespace|id|callId|operationId|requestId|runId|taskId|nodeId|tabId|sourceTabId|documentId|documentToken|documentEpoch|navigationId|frameId|loaderId|backendNodeId|objectId|ref|sourceRef|code|status|commandId|method|representation|delivery|schema|at)$/;
const digest=value=>createHash('sha256').update(value).digest('hex');
const bytes=value=>Buffer.byteLength(value);
const parse=value=>{if(typeof value!=='string')return value;try{return JSON.parse(value);}catch{return value;}};
const validId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,160}$/.test(id);
const cleanCode=error=>typeof error?.code==='string'&&/^[A-Z0-9_]{1,80}$/.test(error.code)?error.code:'DEBUG_TRACE_IO';
export function debugTraceMode(value){
  if(value===undefined||typeof value==='boolean')return value;
  throw Object.assign(Error('Debug trace must be a Boolean.'),{status:400,code:'DEBUG_TRACE_INVALID'});
}
function emptyCoverage(){
  return {enabled:true,seen:0,retained:0,dropped:0,retainedBytes:0,artifactBytes:0,redactions:0,imagesRetained:0,ioErrors:0,gaps:[],gapRangesOmitted:0,complete:true};
}
function callIdentity(event){
  return event?.callId??event?.call?.callId??event?.call?.id??event?.request?.callId??event?.request?.id??event?.item?.id??event?.data?.callId??event?.data?.item?.id??event?.event?.callId??event?.event?.item?.id;
}
function eventAction(event){
  for(const value of [event,event?.arguments,event?.call?.arguments,event?.request?.arguments,event?.request,event?.data,event?.data?.arguments,event?.item?.arguments,event?.data?.item?.arguments,event?.event?.arguments,event?.event?.item?.arguments,event?.args,event?.normalized]){
    const item=parse(value);if(item&&typeof item==='object'&&typeof item.action==='string')return item.action;
  }
}
function assertNotLink(file){
  try{if(fs.lstatSync(file).isSymbolicLink())throw Object.assign(Error('Debug trace symbolic links are not read or written.'),{code:'DEBUG_TRACE_PATH'});}
  catch(error){if(error.code!=='ENOENT')throw error;}
}

/** Host-only opt-in trace. No payload is placed on a run or returned to a model.
 * Writes are ordered before the ordinary event is compacted, then drained by
 * flush/export/close. Pending, dropped and failed writes are separate facts.
 */
export class DebugTraceStore{
  constructor({dataDir,limits={},io={},redact=value=>value}){
    this.root=path.join(dataDir,'debug-traces');
    this.limits={...DEFAULT_LIMITS,...limits};
    for(const [key,value]of Object.entries(this.limits))if(!Number.isSafeInteger(value)||value<1)throw Error('Invalid debug trace limit: '+key);
    this.io={...defaultIO,...io};this.redact=redact;this.states=new Map();this.privacyScopes=new Map();
  }
  state(runId){
    if(!validId(runId))throw Object.assign(Error('Invalid local trace run.'),{code:'DEBUG_TRACE_RUN'});
    if(this.states.has(runId))return this.states.get(runId);
    const directory=path.join(this.root,runId),manifest=path.join(directory,'manifest.json'),file=path.join(directory,'events.jsonl');
    const state={runId,directory,manifest,file,coverage:emptyCoverage(),sequence:0,pending:0,pendingBytes:0,queue:Promise.resolve(),
      key:randomBytes(32),epoch:randomUUID(),privateCalls:new Set(),artifacts:new Set(),knownSecrets:new Map(),sensitiveBytes:0,scrubPattern:null,imagePrivacy:false,opaqueCalls:new Set(),privateFallback:null,initialized:false};
    let saved,privacyMetadataTrusted=false;
    try{
      for(const target of [this.root,directory,manifest,file])assertNotLink(target);
      saved=JSON.parse(fs.readFileSync(manifest,'utf8'));
      if(saved.schema!==DEBUG_TRACE_SCHEMA||saved.runId!==runId||!saved.coverage||typeof saved.coverage!=='object'||Array.isArray(saved.coverage)||!Number.isSafeInteger(saved.sequence)||saved.sequence<0||(saved.coverage.privateInputObserved!==undefined&&typeof saved.coverage.privateInputObserved!=='boolean'))throw Object.assign(Error('Invalid trace manifest.'),{code:'DEBUG_TRACE_MANIFEST'});
      privacyMetadataTrusted=true;
      state.coverage={...emptyCoverage(),...saved.coverage};
      if(state.coverage.privateInputObserved){state.imagePrivacy=true;state.privateFallback='recovered-private-values-not-retained';state.coverage.privacyFallback=state.privateFallback;state.coverage.complete=false;}
      state.sequence=Number.isSafeInteger(saved.sequence)?saved.sequence:state.coverage.seen;
    }catch(error){if(error.code!=='ENOENT'){this.ioFailure(state,error,'recover-manifest');}}
    try{
      for(const target of [this.root,directory,file])assertNotLink(target);
      const content=fs.readFileSync(file,'utf8'),lines=content.split('\n').filter(Boolean);
      let latest=0,retained=0,artifactBytes=0,recoveredPrivateInput=false;
      const sequences=new Set();
      for(const line of lines){
        try{
          const row=JSON.parse(line);
          if(row.schema!==DEBUG_TRACE_SCHEMA||row.runId!==runId||!Number.isSafeInteger(row.sequence)||sequences.has(row.sequence))throw Object.assign(Error('Invalid trace record.'),{code:'DEBUG_TRACE_RECORD'});
          sequences.add(row.sequence);retained++;latest=Math.max(latest,row.sequence);
          if(row.privateInput===true)recoveredPrivateInput=true;
          if(row.payloadArtifact?.sha256&&!state.artifacts.has(row.payloadArtifact.sha256)){state.artifacts.add(row.payloadArtifact.sha256);artifactBytes+=row.payloadArtifact.bytes||0;}
        }catch(error){this.ioFailure(state,error,'recover-record');}
      }
      state.sequence=Math.max(state.sequence,latest);state.coverage.seen=Math.max(state.coverage.seen,state.sequence);
      state.coverage.retained=retained;state.coverage.retainedBytes=bytes(content);
      state.coverage.artifactBytes=Math.max(state.coverage.artifactBytes,artifactBytes);
      const privacyMetadataUncertain=!privacyMetadataTrusted||saved.sequence<latest;
      if(privacyMetadataUncertain){state.coverage.complete=false;state.coverage.recoveryMetadataUnavailable=true;}
      // Appends are durable independently of the manifest. The redaction
      // dictionary is intentionally not persisted, so recovered private rows
      // or unavailable privacy metadata must preserve the conservative guard.
      if(recoveredPrivateInput||(privacyMetadataUncertain&&content.length>0)){
        state.imagePrivacy=true;state.privateFallback='recovered-private-values-not-retained';
        state.coverage.privateInputObserved=true;state.coverage.privacyFallback=state.privateFallback;state.coverage.complete=false;
      }
      const missing=Math.max(0,state.coverage.seen-retained-state.coverage.dropped);
      if(missing){state.coverage.complete=false;state.coverage.recoveryUnconfirmedRecords=missing;}
    }catch(error){if(error.code!=='ENOENT')this.ioFailure(state,error,'recover-events');else if(state.coverage.retained){state.coverage.complete=false;state.coverage.storageRecordMismatch={expected:state.coverage.retained,actual:0};}}
    try{
      const directory=path.join(state.directory,'artifacts');assertNotLink(directory);
      let actualBytes=0;
      for(const name of fs.readdirSync(directory)){
        if(!/^[a-f0-9]{64}\.json$/.test(name))continue;
        const file=path.join(directory,name);assertNotLink(file);
        actualBytes+=fs.statSync(file).size;state.artifacts.add(name.slice(0,-5));
      }
      state.coverage.artifactBytes=actualBytes;
    }catch(error){if(error.code!=='ENOENT')this.ioFailure(state,error,'recover-artifacts');}
    this.states.set(runId,state);return state;
  }
  sharePrivacy(state,run){
    const scope=String(run.taskId||run.id);
    if(!state.privacyScope){
      let shared=this.privacyScopes.get(scope);
      if(!shared){
        const parentId=run.parentRunId||run.retryOf||run.continuedFrom?.runId;
        const parent=validId(parentId)?this.state(parentId):null;
        const source=parent||state;
        shared=Object.fromEntries(['key','epoch','knownSecrets','sensitiveBytes','scrubPattern','imagePrivacy','privateFallback'].map(key=>[key,source[key]]));
        this.privacyScopes.set(scope,shared);
      }
      if(state.imagePrivacy)shared.imagePrivacy=true;
      if(state.privateFallback)shared.privateFallback=state.privateFallback;
      for(const key of ['key','epoch','knownSecrets','sensitiveBytes','scrubPattern','imagePrivacy','privateFallback'])
        Object.defineProperty(state,key,{get:()=>shared[key],set:value=>{shared[key]=value;},configurable:true});
      state.privacyScope=scope;
    }
    if(state.imagePrivacy)state.coverage.privateInputObserved=true;
    if(state.privateFallback){state.coverage.privacyFallback=state.privateFallback;state.coverage.complete=false;}
  }
  opaque(state,value,reason){
    let encoded;try{encoded=JSON.stringify(value)??String(value);}catch{encoded='[unserializable]';}
    state.coverage.redactions++;
    return {redacted:true,reason,bytes:bytes(encoded),fingerprint:createHmac('sha256',state.key).update(encoded).digest('hex'),fingerprintEpoch:state.epoch};
  }
  rememberSensitive(state,value,{imageRisk=true}={}){
    if(value===null||value===undefined)return;
    if(typeof value==='object'){for(const entry of Object.values(value))this.rememberSensitive(state,entry,{imageRisk});return;}
    if(typeof value!=='string'&&typeof value!=='number')return;
    const raw=String(value);if(!raw)return;
    if(imageRisk){state.imagePrivacy=true;state.coverage.privateInputObserved=true;}
    let uri;try{uri=encodeURIComponent(raw);}catch{uri=raw;}
    const variants=new Set([raw,JSON.stringify(raw).slice(1,-1),uri,Buffer.from(raw).toString('base64'),
      raw.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;')]);
    const bearer=raw.match(/^(?:Bearer|Basic)\s+(.+)$/i);if(bearer)variants.add(bearer[1]);
    for(const entry of variants){
      if(!entry||state.knownSecrets.has(entry))continue;
      const size=bytes(entry);
      if(state.sensitiveBytes+size>this.limits.maxSensitiveBytes||state.knownSecrets.size>=this.limits.maxSensitiveValues){
        state.coverage.complete=false;state.privateFallback='sensitive-value-budget-exceeded';state.coverage.privacyFallback=state.privateFallback;continue;
      }
      state.knownSecrets.set(entry,'[redacted:'+createHmac('sha256',state.key).update(entry).digest('hex').slice(0,24)+']');
      state.sensitiveBytes+=size;state.scrubPattern=null;
    }
  }
  scrub(state,value){
    let safe=this.redact(value);if(typeof safe!=='string')safe=String(safe);
    if(state.knownSecrets.size){
      if(!state.scrubPattern){
        try{
          const entries=[...state.knownSecrets.keys()].sort((a,b)=>b.length-a.length).map(value=>value.replace(/[.*+?^$()|[\]{}\\]/g,'\\$&'));
          state.scrubPattern=new RegExp(entries.join('|'),'g');
        }catch{state.coverage.complete=false;state.privateFallback='sensitive-pattern-unavailable';state.coverage.privacyFallback=state.privateFallback;}
      }
      if(state.scrubPattern)safe=safe.replace(state.scrubPattern,match=>{state.coverage.redactions++;return state.knownSecrets.get(match);});
    }
    safe=safe.replace(/\bobs-[A-Za-z0-9_-]{8,}\b/g,match=>'[redacted-capability:'+this.opaque(state,match,'capability').fingerprint.slice(0,24)+']')
      .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]+/gi,'$1 [redacted]')
      .replace(/([?&](?:access_token|refresh_token|token|api_key|key|password|secret|code)=)[^&#\s]+/gi,'$1[redacted]')
      .replace(/(https?:\/\/)[^/\s:@]+:[^/@\s]+@/gi,'$1[redacted]@')
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,'[redacted:private-key]');
    if(safe!==value)state.coverage.redactions++;
    return safe;
  }
  sanitize(state,event){
    const callId=callIdentity(event),action=eventAction(event);
    const privateInput=event.privateInput===true||privateActions.has(action)||state.privateCalls.has(callId);
    if(privateInput&&callId)state.privateCalls.add(callId);
    const inputField=(key,trail)=>privateInput&&['text','value','values','key','keys','character','characters','promptText','unmodifiedText'].includes(key)
      &&trail.some(field=>['arguments','args','params','request','normalized','input'].includes(field));
    const capability=value=>typeof value==='string'&&/^obs-[A-Za-z0-9_-]{8,}$/.test(value);
    const screenshot=event.method==='Page.captureScreenshot'||event.command==='Page.captureScreenshot';
    const traversed=new WeakSet();
    // Discover secrets before projecting any sibling text, including generated
    // credential JSON followed by a plain-text echo in the same result.
    const collect=(value,key='',trail=[],depth=0)=>{
      if(depth>80)return;
      if(secretKey.test(key)||capability(value)||inputField(key,trail)){
        this.rememberSensitive(state,value,{imageRisk:!['observationReceipt','taskContext'].includes(key)&&!capability(value)});
      }
      if(typeof value==='string'){
        const parsed=/^\s*[\[{]/.test(value)?parse(value):value;
        if(parsed!==value)collect(parsed,key,trail,depth+1);
        else if(key==='arguments'&&privateInput&&callId)state.opaqueCalls.add(callId);
      }else if(value&&typeof value==='object'&&!traversed.has(value)){
        traversed.add(value);
        for(const [field,entry]of Object.entries(value))collect(entry,field,[...trail,key],depth+1);
      }
    };
    collect(event);
    const seen=new WeakSet();
    const walk=(value,key='',trail=[],depth=0)=>{
      if(depth>80){state.coverage.complete=false;return this.opaque(state,value,'depth-limit');}
      if(secretKey.test(key)||capability(value))return this.opaque(state,value,'secret-or-capability');
      if(inputField(key,trail))return this.opaque(state,value,'private-input');
      if(typeof value==='string'){
        const image=/^data:image\/[^;]+;base64,/.test(value)||(screenshot&&key==='data');
        if(image&&(state.imagePrivacy||privateInput)){state.coverage.imagesOmitted=(state.coverage.imagesOmitted||0)+1;return this.opaque(state,value,'image-may-contain-private-input');}
        const parsed=/^\s*[\[{]/.test(value)?parse(value):value;
        if(parsed!==value)return JSON.stringify(walk(parsed,key,trail,depth+1));
        if(key==='arguments')return this.opaque(state,value,'unparsed-tool-arguments');
        if((state.privateFallback||state.coverage.privacyFallback||state.opaqueCalls.has(callId))&&!identityKey.test(key))
          return this.opaque(state,value,state.privateFallback||state.coverage.privacyFallback||'unparsed-private-input-echo');
        const safe=this.scrub(state,value);
        if(image)state.coverage.imagesRetained++;
        return safe;
      }
      if(value===null||typeof value==='boolean'||typeof value==='number')return value;
      if(value===undefined)return null;
      if(typeof value==='bigint')return String(value);
      if(typeof value!=='object')return this.opaque(state,String(value),'unsupported-type');
      if(seen.has(value))return this.opaque(state,'[circular]','circular-reference');
      seen.add(value);
      if(value instanceof Error){const result={name:value.name,code:value.code,message:value.message};return walk(result,key,trail,depth+1);}
      if(Buffer.isBuffer(value)||ArrayBuffer.isView(value))return state.imagePrivacy||privateInput?this.opaque(state,Buffer.from(value).toString('base64'),'private-binary'): {encoding:'base64',content:Buffer.from(value).toString('base64')};
      if(Array.isArray(value)){const result=value.map(entry=>walk(entry,key,trail,depth+1));seen.delete(value);return result;}
      const result={};for(const [field,entry]of Object.entries(value))result[field]=walk(entry,field,[...trail,key],depth+1);
      seen.delete(value);return result;
    };
    return {payload:walk(event),callId,action,privateInput};
  }
  gap(state,sequence,reason,detail={}){
    state.coverage.dropped++;state.coverage.complete=false;
    const gaps=state.coverage.gaps,last=gaps.at(-1);
    if(last&&last.reason===reason&&last.end===sequence-1){last.end=sequence;last.count++;}
    else if(gaps.length<this.limits.maxGapRanges)gaps.push({start:sequence,end:sequence,count:1,reason,...detail});
    else state.coverage.gapRangesOmitted++;
  }
  ioFailure(state,error,stage){
    state.coverage.complete=false;state.coverage.ioErrors++;
    state.coverage.lastError={code:cleanCode(error),stage,at:new Date().toISOString()};
  }
  async initialize(state){
    if(state.initialized)return;
    for(const target of [this.root,state.directory,state.file,state.manifest])assertNotLink(target);
    await this.io.mkdir(path.join(state.directory,'artifacts'),{recursive:true,mode:0o700});
    assertNotLink(path.join(state.directory,'artifacts'));state.initialized=true;
  }
  async manifest(state){
    await this.initialize(state);
    const temp=state.manifest+'.'+randomUUID()+'.tmp';
    const coverage=this.coverage(state);
    try{
      await this.io.writeFile(temp,JSON.stringify({schema:DEBUG_TRACE_SCHEMA,runId:state.runId,sequence:state.sequence,coverage}),{mode:0o600});
      await this.io.rename(temp,state.manifest);
    }finally{await this.io.rm(temp,{force:true}).catch(()=>{});}
  }
  coverage(state){
    return {...structuredClone(state.coverage),pending:state.pending,pendingBytes:state.pendingBytes,
      complete:state.coverage.complete&&state.pending===0,
      privacy:{privateInput:'opaque-with-keyed-fingerprint',echoes:'known-values-and-common-encodings-scrubbed',capabilities:'redacted',fingerprints:'session-keyed-key-not-exported',images:'omitted-after-private-input-because-pixels-cannot-be-scrubbed',modelContext:'excluded'},
      limits:{...this.limits}};
  }
  record(run,event){
    if(run?.debugTrace!==true)return false;
    let state,sequence;
    try{
      state=this.state(run.id);this.sharePrivacy(state,run);sequence=++state.sequence;state.coverage.seen++;
      if(event?.captureUnavailable===true||event?.payloadOmitted){state.coverage.complete=false;state.coverage.payloadOmissions=(state.coverage.payloadOmissions||0)+1;state.coverage.lastPayloadOmission={sequence,reason:event.captureUnavailable===true?'producer-capture-unavailable':'producer-private-payload-omitted'};}
      if(event?.privateInput===true&&event?.payloadOmitted){state.imagePrivacy=true;state.coverage.privateInputObserved=true;state.privateFallback='producer-private-values-unavailable';state.coverage.privacyFallback=state.privateFallback;}
      const safe=this.sanitize(state,event),encoded=JSON.stringify(safe.payload),size=bytes(encoded);
      const row={schema:DEBUG_TRACE_SCHEMA,sequence,at:new Date().toISOString(),runId:run.id,
        ...(typeof event?.nodeId==='string'?{nodeId:event.nodeId}:{}),
        ...(typeof safe.callId==='string'?{callId:safe.callId}:{}),
        type:typeof event?.type==='string'?event.type:'unknown',
        ...(typeof event?.phase==='string'?{phase:event.phase}:{}),
        privateInput:safe.privateInput};
      const artifact=size>this.limits.inlineBytes?{sha256:digest(encoded),bytes:size,contentType:'application/json',encoding:'utf8'}:null;
      if(artifact)row.payloadArtifact=artifact;else row.payload=safe.payload;
      const line='\n'+JSON.stringify(row)+'\n',cost=bytes(line)+(artifact&&!state.artifacts.has(artifact.sha256)?size:0);
      const reason=state.coverage.retainedBytes+state.coverage.artifactBytes+state.pendingBytes+cost>this.limits.maxBytes?'quota'
        :state.pendingBytes+cost>this.limits.maxPendingBytes?'pending-quota':null;
      if(reason){
        this.gap(state,sequence,reason,{safePayloadBytes:size,safePayloadSha256:digest(encoded)});
        state.queue=state.queue.then(()=>this.manifest(state)).catch(error=>this.ioFailure(state,error,'manifest'));
        return false;
      }
      state.pending++;state.pendingBytes+=cost;
      state.queue=state.queue.then(async()=>{
        let appended=false;
        try{
          await this.initialize(state);
          if(artifact&&!state.artifacts.has(artifact.sha256)){
            const file=path.join(state.directory,'artifacts',artifact.sha256+'.json');assertNotLink(file);
            await this.io.writeFile(file,encoded,{mode:0o600,flag:'wx'}).catch(error=>{if(error.code!=='EEXIST')throw error;});
            state.artifacts.add(artifact.sha256);state.coverage.artifactBytes+=size;
          }
          assertNotLink(state.file);
          await this.io.appendFile(state.file,line,{mode:0o600});
          appended=true;state.coverage.retained++;state.coverage.retainedBytes+=bytes(line);
        }catch(error){this.ioFailure(state,error,'append');if(!appended)this.gap(state,sequence,'io');}
        finally{
          state.pending--;state.pendingBytes-=cost;
          try{await this.manifest(state);}catch(error){this.ioFailure(state,error,'manifest');}
        }
      }).catch(error=>{this.ioFailure(state,error,'queue');});
      return true;
    }catch(error){if(state){this.ioFailure(state,error,'capture');if(sequence)this.gap(state,sequence,'capture');}return false;}
  }
  status(runId){
    const state=this.states.get(runId);
    if(!state)return {enabled:false,seen:0,retained:0,dropped:0,pending:0,complete:false};
    const value=this.coverage(state);
    // A run gets only this bounded operational status, never trace payloads.
    return {enabled:true,seen:value.seen,retained:value.retained,dropped:value.dropped,pending:value.pending,
      retainedBytes:value.retainedBytes,artifactBytes:value.artifactBytes,redactions:value.redactions,imagesRetained:value.imagesRetained,
      ioErrors:value.ioErrors,payloadOmissions:value.payloadOmissions||0,imagesOmitted:value.imagesOmitted||0,complete:value.complete,...(value.privacyFallback?{privacyFallback:value.privacyFallback}:{}),...(value.lastError?{lastError:value.lastError}:{})};
  }
  async flush(runId){
    if(runId!==undefined){await this.states.get(runId)?.queue;return;}
    await Promise.all([...this.states.values()].map(state=>state.queue));
  }
  async export(runId){
    const state=this.state(runId);await this.flush(runId);
    if(state.coverage.seen===0&&state.coverage.retained===0&&state.coverage.ioErrors===0)throw Object.assign(Error('No debug trace was retained for this run.'),{status:404,code:'DEBUG_TRACE_NOT_FOUND'});
    const records=[],artifacts=[];let content='';
    try{for(const target of [this.root,state.directory,state.file])assertNotLink(target);content=await this.io.readFile(state.file,'utf8');}
    catch(error){if(error.code!=='ENOENT')this.ioFailure(state,error,'export-events');}
    for(const line of content.split('\n').filter(Boolean)){
      try{const record=JSON.parse(line);if(record.schema!==DEBUG_TRACE_SCHEMA||record.runId!==runId)throw Error('Invalid trace record.');records.push(record);}
      catch(error){this.ioFailure(state,Object.assign(error,{code:'DEBUG_TRACE_RECORD'}),'export-record');}
    }
    const wanted=new Map(records.filter(row=>row.payloadArtifact).map(row=>[row.payloadArtifact.sha256,row.payloadArtifact]));
    for(const hash of state.artifacts)if(!wanted.has(hash))wanted.set(hash,{sha256:hash,contentType:'application/json',encoding:'utf8',orphaned:true});
    for(const [hash,descriptor]of wanted){
      try{
        if(!/^[a-f0-9]{64}$/.test(hash))throw Error('Invalid artifact hash.');
        const file=path.join(state.directory,'artifacts',hash+'.json');assertNotLink(file);
        const value=await this.io.readFile(file,'utf8');
        if(digest(value)!==hash||(descriptor.bytes!==undefined&&bytes(value)!==descriptor.bytes))throw Error('Artifact content did not match its receipt.');
        artifacts.push({...descriptor,bytes:bytes(value),content:value});
      }catch(error){this.ioFailure(state,Object.assign(error,{code:'DEBUG_TRACE_ARTIFACT'}),'export-artifact');artifacts.push({...descriptor,missing:true});}
    }
    if(records.length!==state.coverage.retained){state.coverage.complete=false;state.coverage.storageRecordMismatch={expected:state.coverage.retained,actual:records.length};}
    return {schema:DEBUG_TRACE_SCHEMA,runId,coverage:this.coverage(state),records,artifacts};
  }
}
