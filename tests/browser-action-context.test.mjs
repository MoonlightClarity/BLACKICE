import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserWorkspace,BROWSER_TOOL,createBrowserToolHandler} from '../lib/browser.mjs';
import {validDirectArguments} from '../lib/direct-execution-api.mjs';

const owner={taskId:'context-task',runId:'context-run',nodeId:'agent'};
const url='https://example.test/form',documentId='one:1';
const invoke=(action,extra={},callId)=>({name:'relay_browser',callId,arguments:{action,browser:'relay',tabId:'one',...extra}});
const body=result=>JSON.parse(result.contentItems[0].text);
function fixture(t,perform){
 const calls=[],tab={tabId:'one',url,documentId,contained:true,owner};
 const foreign={tabId:'foreign',url:'https://private.test',documentId:'foreign:1',contained:true,owner:{taskId:'other',runId:'other',nodeId:'agent'}};
 const state={available:true,contained:true,activeTab:'one',tabs:[tab,foreign]};
 const driver={status:()=>state,perform:async args=>{
  calls.push(args);
  if(perform)return perform(args,tab,calls);
  if(args.action==='type'){
   if(args.expectedUrl!==tab.url||args.expectedDocumentId!==tab.documentId)
    throw Object.assign(new Error('Changed page'),{code:'BROWSER_INPUT_DOCUMENT_CHANGED',actionDispatched:false,inputDispatched:false});
   return {tabId:tab.tabId,url:tab.url,documentId:tab.documentId,receipt:{typed:true,characters:args.text.length}};
  }
  return {tabId:tab.tabId,url:tab.url,documentId:tab.documentId,
   frames:[{frame:'main',observation:'content-observed',elements:[{ref:'field',tag:'input',type:'text',name:'Name',disabled:false}]}]};
 }};
 const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
 return {browser,calls,tab,state,handler:createBrowserToolHandler({browser,owner}),
  next:()=>createBrowserToolHandler({browser,owner:{...owner,runId:'next-run'}})};
}
async function selected(f){return body(await f.handler(invoke('click',{ref:'field'}))).observationReceipt;}

test('click and hover schemas require a concrete nonempty ref or complete observed coordinates',()=>{
 for(const action of ['click','hover']){
  const base={action,browser:'relay',tabId:'one',observationMode:'initial'};
  for(const extra of [{},{ref:''},{ref:'   '},{x:12},{x:12,y:15},{ref:'',x:12,y:15,expectedUrl:url,expectedDocumentId:documentId}])
   assert.equal(validDirectArguments({...base,...extra},BROWSER_TOOL.inputSchema),false,JSON.stringify(extra));
  for(const extra of [{ref:'field'},{x:12,y:15,expectedUrl:url,expectedDocumentId:documentId}])
   assert.equal(validDirectArguments({...base,...extra},BROWSER_TOOL.inputSchema),true,JSON.stringify(extra));
 }
});

test('an exact current observation receipt supplies the same page identity for typing',async t=>{
 const f=fixture(t),token=await selected(f);
 const request=invoke('type',{text:'typed',observationReceipt:token});
 assert.equal(validDirectArguments(request.arguments,BROWSER_TOOL.inputSchema),true);
 const result=await f.handler(request);
 assert.equal(result.success,true);
 assert.equal(f.calls.at(-1).expectedUrl,url);assert.equal(f.calls.at(-1).expectedDocumentId,documentId);
 assert.equal(f.calls.at(-1).observationReceipt,undefined);
 assert.equal(body(result).receipt.typed,true);
});

test('receipt-bound typing retains one operation identity through dispatch reservation',async t=>{
 const f=fixture(t),token=await selected(f);
 const request=invoke('type',{text:'typed',observationReceipt:token},'described-type');
 const descriptor=await f.handler.describeOperation(request);
 let dispatches=0;
 const result=await f.handler(request,{operationDescriptor:descriptor,onOperationDispatch:()=>{dispatches++;}});
 assert.equal(result.success,true,JSON.stringify(result));assert.equal(dispatches,1);
 assert.equal(f.calls.at(-1).expectedUrl,url);assert.equal(f.calls.at(-1).expectedDocumentId,documentId);
});

test('receipt-bound input never replaces an explicit mismatching page identity',async t=>{
 const f=fixture(t),token=await selected(f);
 const rejected=await f.handler(invoke('type',{text:'typed',observationReceipt:token,expectedUrl:'https://other.test'}));
 assert.equal(rejected.success,false);assert.equal(f.calls.filter(x=>x.action==='type').length,0);
 assert.equal(body(rejected).recovery?.argumentPatch,undefined);
 assert.equal((await f.handler(invoke('type',{text:'typed',observationReceipt:token}))).success,true);
});

test('missing, foreign, reused, unsettled and changed-page receipts never supply typing identity',async t=>{
 for(const mode of ['missing','foreign','changed','loading','reused']){
  const f=fixture(t),token=await selected(f);
  if(mode==='changed')f.tab.documentId='one:2';
  if(mode==='loading')f.tab.loading=true;
  if(mode==='reused')await f.handler(invoke('type',{text:'first',observationReceipt:token}));
  const fields=mode==='missing'?{}:{observationReceipt:mode==='foreign'?'obs-foreign':token};
  const before=f.calls.length;
  const result=await f.handler(invoke('type',{text:'second',...fields}));
  assert.equal(result.success,false,mode);
  assert.equal(f.calls.length,before,mode+' must not reach native input');
 }
});

test('missing input metadata returns one coherent argument patch without reflecting payload',async t=>{
 const f=fixture(t),token=await selected(f);
 const failed=await f.handler(invoke('type',{text:'PRIVATE_INPUT_SENTINEL',url},'failed-identity'));
 assert.equal(failed.success,false);assert.equal(failed.actionDispatched,false);
 const recovery=body(failed).recovery;
 assert.deepEqual(recovery.argumentPatch,{browser:'relay',tabId:'one',expectedUrl:url,expectedDocumentId:documentId,observationReceipt:token});
 assert.deepEqual(recovery.retainFields,['action','text','url']);
 assert.equal(recovery.replayOriginal,false);
 assert.doesNotMatch(JSON.stringify(failed),/PRIVATE_INPUT_SENTINEL/);
 const corrected=await f.next()(invoke('type',{text:'PRIVATE_INPUT_SENTINEL',url,...recovery.argumentPatch},'corrected-identity'));
 assert.equal(corrected.success,true);
 assert.deepEqual(corrected.browserRecovery,{version:1,matchBasis:'host-bound-corrected-call',recoveredCallIds:['failed-identity']});
 assert.equal(body(corrected).browserRecovery,undefined,'Host-only proof is not page/tool text');
});

test('missing receipt repair uses the still-current observation and marks exact corrected success',async t=>{
 const f=fixture(t),token=await selected(f);
 const original={text:'same input',expectedUrl:url,expectedDocumentId:documentId};
 const failed=await f.handler(invoke('type',original,'failed-receipt'));
 assert.equal(failed.code,'BROWSER_REOBSERVE_REQUIRED');
 const recovery=body(failed).recovery;
 assert.equal(recovery.argumentPatch.observationReceipt,token);
 assert.equal(recovery.observationReceiptPreserved,true);
 const done=await f.handler(invoke('type',{...original,...recovery.argumentPatch},'fixed-receipt'));
 assert.equal(done.success,true);assert.deepEqual(done.browserRecovery.recoveredCallIds,['failed-receipt']);
});

test('corrected input recovery survives failed observation only with completed native input',async t=>{
 for(const mode of ['completed','unknown']){
  const f=fixture(t,async args=>{
   if(args.action==='type'){
    const result={tabId:'one',url,documentId,actionDispatched:true,
     ...(mode==='completed'?{inputDispatched:true}:{}),privatePage:'PRIVATE_COMPLETED_PAGE_SENTINEL'};
    result.circular=result;return result;
   }
   return {tabId:'one',url,documentId,frames:[{frame:'main',observation:'content-observed',elements:[{ref:'field'}]}]};
  });
  await selected(f);
  const original={text:'same intended input',expectedUrl:url,expectedDocumentId:documentId};
  const failed=await f.handler(invoke('type',original,'before-observation-'+mode));
  assert.equal(failed.code,'BROWSER_REOBSERVE_REQUIRED');
  const corrected=invoke('type',{...original,...body(failed).recovery.argumentPatch},'after-observation-'+mode);
  const result=await f.handler(corrected);
  assert.equal(result.success,mode==='completed');
  assert.deepEqual(result.observation,{status:'failed',stage:'post-action',code:'BROWSER_POST_ACTION_OBSERVATION_FAILED'});
  if(mode==='completed')assert.deepEqual(result.browserRecovery,{version:1,matchBasis:'host-bound-corrected-call',recoveredCallIds:['before-observation-completed']});
  else assert.equal(result.browserRecovery,undefined,'unknown input cannot prove recovery');
  assert.equal(body(result).browserRecovery,undefined);assert.equal(body(result).observationReceipt,undefined);
  assert.equal(body(result).recovery.replayOriginal,false);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE_COMPLETED_PAGE_SENTINEL/);
  assert.equal((await f.handler(corrected)).code,'BROWSER_REOBSERVE_REQUIRED');
  assert.equal(f.calls.filter(call=>call.action==='type').length,1,'failed observation never replays the corrected input');
 }
});

test('recovery proof does not match another payload, node, page, or intervening mutation',async t=>{
 for(const mode of ['payload','node','mutation','page']){
  const f=fixture(t),token=await selected(f);
  const failed=await f.handler(invoke('type',{text:'first',expectedUrl:url,expectedDocumentId:documentId},'original-'+mode));
  const patch=body(failed).recovery.argumentPatch;
  let handler=f.handler,receipt=token;
  if(mode==='node')handler=createBrowserToolHandler({browser:f.browser,owner:{...owner,nodeId:'other-agent'}});
  if(mode==='mutation')receipt=body(await f.handler(invoke('click',{ref:'field'}))).observationReceipt;
  if(mode==='page'){
   f.tab.documentId='one:2';
   receipt=body(await f.handler(invoke('snapshot'))).observationReceipt;
  }
  const result=await handler(invoke('type',{...patch,text:mode==='payload'?'different':'first',observationReceipt:receipt,
   ...(mode==='page'?{expectedDocumentId:'one:2'}:{})},'after-'+mode));
  assert.equal(result.browserRecovery,undefined,mode);
 }
});

test('in-flight input does not expose or consume a corrective context',async t=>{
 let release,entered;const enteredPromise=new Promise(r=>entered=r),held=new Promise(r=>release=r);
 const f=fixture(t,async(args,tab)=>{
  if(args.action==='fill'){entered();await held;}
  return {tabId:'one',url,documentId,frames:[{frame:'main',observation:'content-observed',elements:[{ref:'field'}]}]};
 });
 const token=await selected(f);
 const pending=f.handler(invoke('fill',{ref:'field',text:'first'}));
 await enteredPromise;
 const failed=await f.handler(invoke('type',{text:'second',expectedUrl:url,expectedDocumentId:documentId},'during-input'));
 assert.equal(failed.success,false);assert.equal(body(failed).recovery?.argumentPatch,undefined);
 release();await pending;
 assert.equal(f.calls.filter(x=>x.action==='type').length,0);
});

test('missing-tab recovery exposes current owned choices without choosing or replaying input',async t=>{
 const f=fixture(t);
 const failed=await f.handler({name:'relay_browser',callId:'gone',arguments:{action:'read',browser:'relay',tabId:'gone',query:'Name'}});
 assert.equal(failed.code,'BROWSER_TAB_NOT_FOUND');
 const recovery=body(failed).recovery;
 assert.equal(recovery.replayOriginal,false);
 assert.deepEqual(recovery.ownedTabs.map(x=>x.tabId),['one']);
 assert.deepEqual(recovery.ownedTabs[0].nextCall,{action:'snapshot',browser:'relay',tabId:'one'});
 assert.doesNotMatch(JSON.stringify(recovery),/foreign|private\.test/);
 assert.equal(f.calls.length,0);
});

test('a mistyped tab id names the closest current tab and still dispatches nothing',async t=>{
 const f=fixture(t),real='96bcda8b-8627-4b2a-8bc1-65411fa44f75',spliced='bb060556-8627-4b2a-8bc1-65411fa44f75';
 f.state.tabs.push({...f.tab,tabId:real,documentId:real+':1',url:'https://example.test/real',title:'Real page'});
 const failed=await f.handler({name:'relay_browser',callId:'typo',arguments:{action:'read',browser:'relay',tabId:spliced,query:'Name'}});
 assert.equal(failed.code,'BROWSER_TAB_NOT_FOUND');
 assert.equal(body(failed).recovery.likelyIntended.tabId,real);
 assert.match(body(failed).error,/looks mistyped.*closest current tab is 96bcda8b-8627-4b2a-8bc1-65411fa44f75 \(Real page\)/);
 assert.equal(f.calls.length,0);
 const unrelated=await f.handler({name:'relay_browser',callId:'other',arguments:{action:'read',browser:'relay',tabId:'ffffffff-0000-1111-2222-333333333333',query:'Name'}});
 assert.equal(body(unrelated).recovery.likelyIntended,undefined);
});

test('a large restored workspace retains exact page identities before detailed tab metadata',async t=>{
 const f=fixture(t,args=>args.action==='tabs' ? {tabs:f.state.tabs} : {});
 const extra=Array.from({length:18},(_,i)=>({...f.tab,tabId:'restored-'+i,
  documentId:'restored-'+i+':1',url:'https://example.test/posts/'+i,title:'Long page title '.repeat(65)}));
 f.state.tabs.push(...extra,{...f.tab,tabId:'reserved',purpose:'chat-mode',url:'https://reserved.test/'},
  {...f.tab,tabId:'key-setup',protectedContent:true,url:'https://secret.test/private/path'});
 const listed=body(await f.handler({name:'relay_browser',arguments:{action:'tabs',browser:'relay'}}));
 assert.equal(Object.keys(listed)[0],'tabIndex');
 assert.deepEqual(listed.tabIndex.at(-1),{tabId:'restored-17',url:'https://example.test/posts/17'});
 assert.doesNotMatch(JSON.stringify(listed.tabIndex),/reserved|secret|private|foreign|key-setup/);
 assert.equal(listed.tabs.find(tab=>tab.tabId==='restored-17').documentId,'restored-17:1');
 assert.ok(JSON.stringify(listed).slice(0,12000).includes('https://example.test/posts/17'));
 const before=f.calls.length;
 const call=fields=>f.handler({name:'relay_browser',arguments:{action:'snapshot',browser:'relay',tabId:'missing',...fields}});
 const unknown=body(await call({})).recovery;
 assert.deepEqual(unknown.nextCall,{action:'tabs',browser:'relay'});
 assert.equal(unknown.ownedTabs.length,12);
 assert.equal(unknown.tabCount,19);
 assert.deepEqual(unknown.tabIndex,listed.tabIndex);
 assert.doesNotMatch(JSON.stringify(unknown),/reserved|secret|private|foreign|key-setup/);
 const exactUrl='https://example.test/posts/17';
 const exact=body(await call({expectedUrl:exactUrl})).recovery;
 assert.deepEqual(exact.nextCall,{action:'snapshot',browser:'relay',url:exactUrl});
 assert.equal(exact.replayOriginal,false);
 assert.deepEqual(body(await call({url:exactUrl,expectedDocumentId:'old-document'})).recovery.nextCall,{action:'tabs',browser:'relay'});
 assert.deepEqual(body(await call({url:exactUrl,expectedUrl:url})).recovery.nextCall,{action:'tabs',browser:'relay'});
 assert.deepEqual(body(await call({url:exactUrl,expectedDocumentId:'restored-17:1'})).recovery.nextCall,
  {action:'snapshot',browser:'relay',url:exactUrl,expectedDocumentId:'restored-17:1'});
 f.state.tabs.push({...extra.at(-1),tabId:'another-copy'});
 assert.deepEqual(body(await call({url:exactUrl})).recovery.nextCall,{action:'tabs',browser:'relay'});
 assert.equal(f.calls.length,before);
});

test('possibly dispatched failures neither offer a corrected mutation nor create recovery proof',async t=>{
 const f=fixture(t,async(args)=>{
  if(args.action==='type')throw Object.assign(new Error('uncertain input'),{code:'BROWSER_VALIDATION',actionDispatched:true,inputDispatched:true});
  return {tabId:'one',url,documentId,frames:[{frame:'main',observation:'content-observed',elements:[{ref:'field'}]}]};
 });
 const token=await selected(f);
 const failed=await f.handler(invoke('type',{text:'typed',expectedUrl:url,expectedDocumentId:documentId,observationReceipt:token},'uncertain'));
 assert.equal(failed.success,false);assert.equal(failed.actionDispatched,true);
 assert.equal(body(failed).recovery?.argumentPatch,undefined);assert.equal(failed.browserRecovery,undefined);
});


for(const [name,action,input] of [
 ['coordinate click','click',{x:25,y:40}],
 ['coordinate hover','hover',{x:25,y:40}],
 ['coordinate wheel','scroll',{x:25,y:40,deltaX:0,deltaY:80}],
 ['directional scroll','scroll',{direction:'down',amount:80}],
 ['key press','press',{key:'Tab'}],
]){
 test(name+' gets an exact current receipt correction without dispatching or replaying input',async t=>{
  const f=fixture(t),token=await selected(f);
  const original={...input,expectedUrl:url,expectedDocumentId:documentId};
  const before=f.calls.filter(call=>call.action===action).length;
  const failed=await f.handler(invoke(action,original,'missing-'+name));
  assert.equal(failed.code,'BROWSER_REOBSERVE_REQUIRED');
  assert.equal(failed.actionDispatched,false);assert.equal(failed.inputDispatched,false);
  assert.equal(f.calls.filter(call=>call.action===action).length,before);
  const recovery=body(failed).recovery;
  assert.deepEqual(recovery.argumentPatch,{browser:'relay',tabId:'one',
   expectedUrl:url,expectedDocumentId:documentId,observationReceipt:token});
  assert.equal(recovery.observationReceiptPreserved,true);assert.equal(recovery.replayOriginal,false);
  const corrected=invoke(action,{...original,...recovery.argumentPatch},'corrected-'+name);
  assert.equal(validDirectArguments(corrected.arguments,BROWSER_TOOL.inputSchema),true);
  const result=await f.next()(corrected);
  assert.equal(result.success,true,JSON.stringify(result));
  assert.deepEqual(result.browserRecovery.recoveredCallIds,['missing-'+name]);
  assert.equal(f.calls.filter(call=>call.action===action).length,before+1);
  const replay=await f.handler(corrected);
  assert.equal(replay.success,false);assert.equal(body(replay).recovery?.argumentPatch,undefined);
  assert.equal(f.calls.filter(call=>call.action===action).length,before+1,'old receipt cannot repeat input');
 });
}

test('coordinate and key corrections never supply missing or mismatched caller page identity',async t=>{
 for(const [action,inputs] of [['click',{x:20,y:30}],['scroll',{x:20,y:30,deltaX:0,deltaY:80}],['press',{key:'Tab'}]]){
  for(const mode of ['missing','wrong-url','wrong-document','wrong-receipt','loading','changed-page']){
   const f=fixture(t);await selected(f);
   const guards=mode==='missing'?{}:{expectedUrl:url,expectedDocumentId:documentId};
   if(mode==='wrong-url')guards.expectedUrl='https://other.test';
   if(mode==='wrong-document')guards.expectedDocumentId='other:1';
   if(mode==='wrong-receipt')guards.observationReceipt='obs-foreign';
   if(mode==='loading')f.tab.loading=true;
   if(mode==='changed-page')f.tab.documentId='one:2';
   const before=f.calls.length;
   const failed=await f.handler(invoke(action,{...inputs,...guards},action+'-'+mode));
   assert.equal(failed.success,false,action+' '+mode);
   assert.equal(body(failed).recovery?.argumentPatch,undefined,action+' '+mode);
   assert.equal(f.calls.length,before,action+' '+mode);
  }
 }
});

test('coordinate wheel schema applies the zero-delta exclusion to the property values', () => {
  const request = {action:'scroll', browser:'relay', tabId:'one', x:25, y:40,
    expectedUrl:url, expectedDocumentId:documentId, observationReceipt:'obs-current'};
  for (const [deltaX, deltaY, accepted] of [[0,0,false], [0,80,true], [-50,0,true], [12,-5,true]]) {
    assert.equal(validDirectArguments({...request, deltaX, deltaY}, BROWSER_TOOL.inputSchema), accepted,
      'coordinate wheel ' + deltaX + ', ' + deltaY);
  }
});

test('receipt correction does not legitimize incomplete or contradictory wheel input',async t=>{
 for(const invalid of [{x:undefined},{y:undefined},{deltaX:undefined},{deltaY:undefined},{x:-1},
  {deltaX:0,deltaY:0},{ref:'field'},{direction:'down'},{amount:120}]){
  const f=fixture(t);await selected(f);const before=f.calls.length;
  const failed=await f.handler(invoke('scroll',{x:25,y:40,deltaX:0,deltaY:80,
   expectedUrl:url,expectedDocumentId:documentId,...invalid},'invalid-wheel'));
  assert.equal(failed.success,false);assert.equal(failed.actionDispatched,false);
  assert.equal(body(failed).recovery?.argumentPatch,undefined);
  assert.equal(f.calls.length,before);
 }
});


test('receipt correction never recommends a malformed directional scroll',async t=>{
 for(const invalid of [{direction:'diagonal'},{direction:null},{amount:'80'},{amount:null},{amount:Infinity}]){
  const f=fixture(t);await selected(f);const before=f.calls.length;
  const failed=await f.handler(invoke('scroll',{direction:'down',amount:80,
   expectedUrl:url,expectedDocumentId:documentId,...invalid},'invalid-directional-scroll'));
  assert.equal(failed.success,false);assert.equal(failed.actionDispatched,false);
  assert.equal(body(failed).recovery?.argumentPatch,undefined);
  assert.equal(f.calls.length,before);
 }
});
