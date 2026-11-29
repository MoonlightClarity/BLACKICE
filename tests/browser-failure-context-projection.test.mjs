import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {TaskExternalContextStore} from '../lib/task-external-context.mjs';
import {toolResultEvent} from '../lib/tool-outcomes.mjs';

const tabId='07c8bebd-c5fa-42ec-98c1-9efc101fae51';
const call={name:'relay_browser',callId:'failed-native-call',arguments:{action:'click',tabId,ref:'button-0'}};
const decode=r=>JSON.parse(r.contentItems[0].text);
async function fixture(t){
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'browser-failed-projection-'));
  t.after(()=>rm(dataDir,{recursive:true,force:true}));
  return {dataDir,store:new TaskExternalContextStore({dataDir,taskId:'failure-task'})};
}
function page(extra={}){
  return {browser:'relay',tabId,documentId:tabId+':7',url:'https://example.test/form',
    observationReceipt:'obs-23c33c6e-8769-4b12-a54a-06d925c0a17c',
    frames:[{frame:'main',url:'https://example.test/form',readyState:'complete',
      text:'Form observation 世界😀 '.repeat(4500),
      forms:[{action:'https://example.test/save',method:'post',fields:Array.from({length:120},(_,i)=>({name:'saved-field-'+i,type:'text'}))}],
      elements:Array.from({length:100},(_,i)=>({ref:'button-'+i,name:'Observed field '+i,tag:i%4?'input':'button',
        role:i%4?'textbox':'button',type:i%4?'text':'button',value:'original value '+i,disabled:false}))}],
    tabs:Array.from({length:8},(_,i)=>({tabId:'other-'+i,title:'Existing page '.repeat(80)})),...extra};
}
function failure(body,extra={}){
  return {success:false,code:body.code,operationId:'native:actual-operation-id',...extra,
    contentItems:[{type:'inputText',text:JSON.stringify(body)}]};
}
async function complete(store,reference){
  let offset=0,text='';
  for(let i=0;i<200;i++){
    const r=await store.handle({arguments:{action:'read',reference,offset,maxBytes:8192}});
    assert.equal(r.success,true);const v=decode(r);text+=v.text;
    if(v.complete)return text;
    assert(v.nextOffset>offset);offset=v.nextOffset;
  }
  assert.fail('Failure archive cursor did not finish');
}

test('large nested recovery is bounded without changing failure, dispatch certainty or complete archive',async t=>{
  const {dataDir,store}=await fixture(t),observation=page();
  const body={code:'BROWSER_TARGET_COVERED',error:'Original native refusal',inputDispatched:false,
    pointerStage:'pre-pointer-identity',diagnostic:{known:true},nextAction:'Original native recovery guidance',
    recovery:{nextCall:{action:'snapshot',browser:'relay',tabId},refSource:'frames[].elements[].ref',observation}};
  const original=failure(body,{actionDispatched:false,inputDispatched:false}),before=structuredClone(original);
  const returned=await store.archiveResult(call,original),p=decode(returned);
  assert.equal(returned.success,false);assert.equal(returned.operationId,original.operationId);
  assert.equal(returned.code,body.code);assert.equal(returned.inputDispatched,false);
  assert(Buffer.byteLength(returned.contentItems[0].text)<=12000);
  for(const [key,value] of Object.entries(body))if(key!=='recovery')assert.deepEqual(p[key],value,key);
  assert.deepEqual(p.recovery.nextCall,body.recovery.nextCall);
  assert.equal(p.recovery.observation.documentId,observation.documentId);
  assert.equal(p.recovery.observation.observationReceipt,observation.observationReceipt);
  assert.equal(p.recovery.observation.observationProjection.partial,true);
  assert(p.recovery.observation.frames[0].elements.length>0);
  assert(p.recovery.observation.frames[0].elements.length<=24);
  assert.equal(p.reference,returned.failureArchive.reference);
  assert.equal(p.searchCallTemplate.arguments.reference,p.reference);
  assert.deepEqual(original,before);
  assert.equal(await readFile(store.file(p.reference,'.txt'),'utf8'),original.contentItems[0].text);
  const reopened=new TaskExternalContextStore({dataDir,taskId:'failure-task'});
  assert.equal(await complete(reopened,p.reference),original.contentItems[0].text);
  assert.equal((await reopened.handle({arguments:{action:'form_fields',reference:p.reference}})).success,false);
  const foreign=new TaskExternalContextStore({dataDir,taskId:'different-task'});
  assert.equal((await foreign.handle(p.searchCallTemplate)).success,false);
  assert.equal(toolResultEvent(call,returned).success,false);
  assert.equal(store.exposedBytes,Buffer.byteLength(returned.contentItems[0].text));
});

test('a dispatched failed edit keeps exact failed receipt and unknown effect',async t=>{
  const {store}=await fixture(t);
  const body=page({success:false,code:'BROWSER_FIELD_VALUE_DIFFERENT',error:'Control retained a different value.',
    actionDispatched:true,inputDispatched:true,fieldValueState:'different',receipt:{filled:false,characters:10,input:'browser'},
    effectStatus:'UNKNOWN',effectDiagnostic:{reason:'No external acceptance observed'}});
  const original=failure(body,{actionDispatched:true,inputDispatched:true});
  const returned=await store.archiveResult({...call,arguments:{action:'fill',tabId,ref:'button-1',text:'requested'}},original),p=decode(returned);
  assert.equal(returned.success,false);assert(Buffer.byteLength(returned.contentItems[0].text)<=12000);
  for(const key of ['success','code','error','actionDispatched','inputDispatched','fieldValueState','receipt','effectStatus','effectDiagnostic','documentId','observationReceipt'])
    assert.deepEqual(p[key],body[key],key);
  assert.equal(await complete(store,p.reference),original.contentItems[0].text);
});

test('nested recovery is redacted before projection while unrelated blocks stay intact',async t=>{
  const {store}=await fixture(t),observation=page();
  observation.frames[0].elements.unshift({ref:'password',name:'Password',tag:'input',type:'password',value:'secret-password'},
    {ref:'otp',name:'One time verification code',tag:'input',type:'text',value:'secret-otp'});
  const original=failure({code:'BROWSER_REF_STALE',error:'Exact original failure',recovery:{observation}});
  const footer={type:'inputText',text:'Original operation metadata: UNKNOWN'};
  const image={type:'inputImage',imageUrl:'data:image/png;base64,AA=='};
  original.contentItems.push(footer,image);
  const returned=await store.archiveResult(call,original),p=decode(returned);
  assert.equal(returned.success,false);
  assert.strictEqual(returned.contentItems[1],footer);assert.strictEqual(returned.contentItems[2],image);
  assert(!returned.contentItems[0].text.includes('secret-'));
  const saved=await complete(store,p.reference);
  assert(!saved.includes('secret-password'));assert(!saved.includes('secret-otp'));
  assert(saved.includes('original value 1'));assert(saved.endsWith(footer.text));
  assert(original.contentItems[0].text.includes('secret-password'));
});

test('an optional page excerpt yields to the exact native failure within the shared budget',async t=>{
  const {store}=await fixture(t);
  const body={code:'BROWSER_REF_STALE',error:'Original native diagnostic',recovery:{observation:page()}};
  const first=await store.archiveResult(call,failure(body)),p=decode(first);
  assert(p.recovery.observation.visibleTextExcerpt);
  body.error+='x'.repeat(12000-Buffer.byteLength(first.contentItems[0].text)+200);
  const original=failure(body),returned=await store.archiveResult(call,original),bounded=decode(returned);
  assert.equal(returned.success,false);assert(Buffer.byteLength(returned.contentItems[0].text)<=12000);
  assert.equal(bounded.error,body.error);assert.equal(bounded.code,body.code);
  assert(!Object.hasOwn(bounded.recovery.observation,'visibleTextExcerpt'));
  assert.equal(await complete(store,bounded.reference),original.contentItems[0].text);
});

test('unknown outcomes, protected or malformed observations and oversized authority are not projected',async t=>{
  const {store}=await fixture(t);
  for(const body of [
    {code:'BROWSER_REF_STALE',error:'Original failure',recovery:{observation:page({protectedContent:true})}},
    {code:'BROWSER_REF_STALE',error:'Original failure',recovery:{observation:page({frames:'not an observation'})}},
    {code:'BROWSER_REF_STALE',error:'Original failure',diagnostic:'essential '.repeat(3000),recovery:{observation:page()}},
  ]){
    const original=failure(body),returned=await store.archiveResult(call,original);
    assert.strictEqual(returned.contentItems,original.contentItems);
    assert.equal(returned.success,false);
  }
  const unknown=failure(page(),{success:null});
  assert.strictEqual(await store.archiveResult(call,unknown),unknown);
  const unbound=failure(page());
  assert.strictEqual((await store.archiveResult({...call,namespace:'foreign'},unbound)).contentItems,unbound.contentItems);
});

test('pending or unsettled recovery keeps its state and never promotes its controls',async t=>{
  const {store}=await fixture(t);
  for(const flags of [{navigationUnsettled:true},{pendingInteraction:{kind:'javascript_dialog',id:'observed-dialog'}}]){
    const observation=page(flags),body={code:'BROWSER_INPUT_DOCUMENT_CHANGED',error:'Page changed',recovery:{observation}};
    const returned=await store.archiveResult(call,failure(body)),p=decode(returned);
    assert.equal(returned.success,false);
    for(const [key,value]of Object.entries(flags))assert.deepEqual(p.recovery.observation[key],value);
    assert.equal(p.recovery.observation.frames[0].elements.length,0);
    assert.equal(await complete(store,p.reference),JSON.stringify(body));
  }
});

test('archive write failure preserves complete failed delivery and reports storage failure',async t=>{
  const {store}=await fixture(t),original=failure({code:'BROWSER_REF_STALE',error:'Original error',recovery:{observation:page()}});
  store.save=async()=>{throw Object.assign(Error('Storage unavailable'),{code:'EIO'});};
  const returned=await store.archiveResult(call,original);
  assert.strictEqual(returned.contentItems,original.contentItems);
  assert.equal(returned.success,false);assert.equal(returned.failureArchive.status,'unavailable');
  assert.equal(returned.failureArchive.code,'EIO');assert.equal(store.exposedReferences.size,0);
  assert.equal(store.exposedBytes,Buffer.byteLength(original.contentItems[0].text));
});
