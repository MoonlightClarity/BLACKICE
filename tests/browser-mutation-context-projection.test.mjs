import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TaskExternalContextStore } from '../lib/task-external-context.mjs';

const parse = result => JSON.parse(result.contentItems.find(item=>item.type==='inputText').text);
const result = (page, fields={}) => ({success:true,...fields,contentItems:[{type:'inputText',text:typeof page==='string'?page:JSON.stringify(page)}]});
async function fixture(t,options={}) {
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'blackice-browser-observation-'));
  t.after(()=>rm(dataDir,{recursive:true,force:true}));
  return new TaskExternalContextStore({dataDir,taskId:'browser-page-task',...options});
}
function page(extra={}) {
  return {
    tabId:'owned-tab',documentId:'owned-tab:641',url:'https://example.test/result',
    observationReceipt:'obs-00000000-0000-4000-8000-000000000001',
    title:'Observed page',receipt:{clicked:true,input:'browser'},effectStatus:'UNVERIFIED',
    frames:[{frame:'main',url:'https://example.test/result',readyState:'complete',
      text:'Exact original page text: 世界😀. '.repeat(1600),
      elements:Array.from({length:80},(_,i)=>({ref:'ref-'+i,name:'Control '+i,tag:i%5?'button':'input',
        role:i%5?'button':'textbox',type:i%5?'button':'text',disabled:false,value:'original value '+i}))}],
    tabs:Array.from({length:8},(_,i)=>({tabId:'tab-'+i,url:'https://example.test/'+i,uncertainEffects:i===2})),
    ...extra,
  };
}
async function completeArchive(store,reference) {
  let offset=0,text='';
  for(let n=0;n<100;n++){
    const response=await store.handle({arguments:{action:'read',reference,offset,maxBytes:8192}});
    assert.equal(response.success,true);
    const value=parse(response);text+=value.text;
    if(value.complete===true)return text;
    assert(value.nextOffset>offset);offset=value.nextOffset;
  }
  assert.fail('archive did not finish');
}

test('filtered observations keep all frames when only the tab inventory exceeds the result budget',async t=>{
  const store=await fixture(t);
  const original=page({frames:[{frame:'main',text:'Salary Description',elements:[],readyState:'complete',
    matchedPassage:{match:'Salary Description',followingText:'74,500 - 111,000',truncated:false}}],
    tabs:Array.from({length:60},(_,i)=>({tabId:'tab-'+i,title:'Tab '.repeat(80)}))});
  const args={action:'snapshot',tabId:'owned-tab',query:'Salary'};
  const response=parse(await store.archiveResult({name:'relay_browser',arguments:args},result(original)));
  assert.deepEqual(response.frames,original.frames);
  assert.equal(response.contextRead,undefined);
  assert.deepEqual(response.observationProjection.archivedFields,['tabs']);
  assert.equal(response.observationProjection.archivedTabCount,60);
  assert.deepEqual(JSON.parse(await completeArchive(store,response.reference)),original);
  assert(Buffer.byteLength(JSON.stringify(response))<=12000);
});

test('worker retains intentional query frame omissions in both filtered archive paths even with a matching control', async t => {
  for (const largeFrames of [false,true]) {
    const store = await fixture(t);
    const frameCoverage = {totalFrames:33, skippedByTimeLimit:27, skippedByFrameLimit:3};
    const original = page({frameCoverage,
      tabs:[{tabId:'owned-tab',title:'x'.repeat(16000)}]});
    if (!largeFrames) original.frames[0].text = 'Email';
    original.frames[0].elements = [{name:'Email',ref:'outer',role:'textbox',tag:'input'}];
    const args = {action:'snapshot',tabId:original.tabId,query:'Email'};
    const response = parse(await store.archiveResult({name:'relay_browser',arguments:args},result(original)));
    assert.deepEqual(response.filterRecovery.frameCoverage, frameCoverage);
    assert.equal(response.filterRecovery.reason, 'partial-frame-coverage');
    assert.equal(response.filterRecovery.nextCall.tabId, original.tabId);
    assert.equal(response.filterRecovery.nextCall.query, undefined);
    const frames = response.frames || response.browserObservation.frames;
    assert.equal(frames[0].elements[0].ref, 'outer');
    assert.equal(Boolean(response.observationProjection), !largeFrames);
    assert.deepEqual(JSON.parse(await completeArchive(store,response.reference)), original);
    assert(Buffer.byteLength(JSON.stringify(response)) <= 12000);
  }
});

test('oversize filtered frames still deliver the bounded observed passage on the first response',async t=>{
  const store=await fixture(t);
  const original=page();
  const frame=original.frames[0];
  frame.elements=[];
  frame.matchedPassage={match:'Salary Description',followingText:'74,500 - 111,000',truncated:false};
  const response=parse(await store.archiveResult({name:'relay_browser',arguments:{action:'snapshot',tabId:original.tabId,query:'Salary'}},result(original)));
  assert.deepEqual(response.matchedPassage,{frame:'main',...frame.matchedPassage});
  assert.equal(response.contextRead,undefined);
  assert(Buffer.byteLength(JSON.stringify(response))<=12000);
  assert.deepEqual(JSON.parse(await completeArchive(store,response.reference)),original);
});

test('archiving a filtered snapshot preserves its same-tab follow-up when the value is missing',async t=>{
  const store=await fixture(t);
  for(const [text,key,action] of [['Salary Description','contextRead','read'],['','filterRecovery','snapshot']]){
    const original=page({frames:[{frame:'main',text,elements:[],readyState:'complete'}],
      tabs:[{tabId:'long',title:'x'.repeat(16000)}]});
    const args={action:'snapshot',tabId:original.tabId,query:'Salary'};
    const response=parse(await store.archiveResult({name:'relay_browser',arguments:args},result(original)));
    assert.equal(response[key].nextCall.action,action);
    assert.equal(response[key].nextCall.tabId,original.tabId);
    assert.equal(response[key].nextCall.query,action==='read'?'Salary':undefined);
  }
});

test('large navigation observation is bounded while exact outcome and full archive survive',async t=>{
  const store=await fixture(t),originalPage=page({receipt:{navigated:true,url:'https://example.test/result'},
    actionDispatched:true,code:'BROWSER_NAVIGATION_COMPLETED',navigationDiagnostic:{redirects:2}});
  const raw=JSON.stringify(originalPage),original=result(raw,{operationId:'operation-1',effectStatus:'UNVERIFIED'});
  const before=structuredClone(original);
  const compact=await store.archiveResult({name:'relay_browser',arguments:{action:'navigate',tabId:'owned-tab',url:originalPage.url}},original);
  const value=parse(compact);
  assert.equal(compact.success,true);assert.equal(compact.operationId,original.operationId);assert.equal(compact.effectStatus,'UNVERIFIED');
  assert.equal(value.externalContext,true);
  assert(Buffer.byteLength(compact.contentItems[0].text,'utf8')<=12000);
  for(const [key,v] of Object.entries(originalPage))if(!['frames','tabs'].includes(key))assert.deepEqual(value[key],v,key);
  assert.equal(value.observationProjection.partial,true);
  assert.equal(value.observationProjection.originalControlCount,80);
  assert(value.observationProjection.returnedControlCount<=24);
  assert.equal(value.observationProjection.archivedTabCount,8);
  for(const frame of value.frames){
    const prior=originalPage.frames.find(f=>f.frame===frame.frame);
    assert.equal(frame.url,prior.url);assert.equal(frame.readyState,prior.readyState);
    for(const control of frame.elements)assert(prior.elements.some(e=>e.ref===control.ref&&e.name===control.name));
  }
  assert.equal(await readFile(store.file(value.reference,'.txt'),'utf8'),raw);
  assert.equal(await completeArchive(store,value.reference),raw);
  assert.deepEqual(original,before);
});

test('paged snapshots and navigation expose exact bounded primary-frame text',async t=>{
  for(const action of ['snapshot','navigate']){
    const store=await fixture(t),observed=page();
    const text='Remote job, $95,000. Applied today.\n'+'世界😀"\\'.repeat(11000);
    observed.frames[0].text=text;
    const response=parse(await store.archiveResult({name:'relay_browser',arguments:{action}},result(observed)));
    assert.equal(response.externalContext,true);
    const excerpt=response.visibleTextExcerpt;
    assert.equal(excerpt.frame,'main');
    assert.equal(excerpt.truncated,true);
    assert(text.startsWith(excerpt.text));
    assert(excerpt.text.includes('$95,000. Applied today.'));
    assert(Buffer.byteLength(JSON.stringify(excerpt.text))-2<=1800);
    assert.equal(JSON.parse(await completeArchive(store,response.reference)).frames[0].text,text);
  }
});

test('pending and unsettled browser results omit visible text excerpts',async t=>{
  const store=await fixture(t);
  for(const flags of [{pendingInteraction:{kind:'file_chooser'}},{navigationUnsettled:true}]){
    const response=parse(await store.archiveResult({name:'relay_browser',arguments:{action:'navigate'}},result(page(flags))));
    assert.equal(response.externalContext,true);
    assert.equal(response.visibleTextExcerpt,undefined);
  }
});

test('click and other page-producing actions share semantic projection without an action allowlist',async t=>{
  const store=await fixture(t);
  for(const action of ['click','press','scroll','fill','select','future-page-result']){
    const originalPage=page({receipt:{operation:action,dispatched:true},effectStatus:'UNKNOWN',
      effectDiagnostic:{cause:'provider-response-lost'},inputDispatched:true});
    const original=result(originalPage),before=structuredClone(original);
    const compact=await store.archiveResult({name:'relay_browser',arguments:{action,tabId:'owned-tab'}},original);
    const value=parse(compact);
    assert.equal(value.externalContext,true,action);
    assert.deepEqual(value.receipt,originalPage.receipt,action);
    assert.equal(value.effectStatus,'UNKNOWN',action);
    assert.deepEqual(value.effectDiagnostic,originalPage.effectDiagnostic,action);
    assert.equal(value.inputDispatched,true,action);
    assert.deepEqual(original,before,action);
  }
});

test('partial page, navigation error, pending interaction and frame diagnostics remain explicit',async t=>{
  const store=await fixture(t),originalPage=page({partial:true,navigationUnsettled:true,
    navigationError:{code:'ERR_ABORTED',message:'Original navigation result'},
    pendingInteraction:{id:'browser_input_00000000-0000-4000-8000-000000000001',kind:'file_chooser'},
    frameErrors:[{frame:'child',code:'FRAME_READ_FAILED',message:'Original diagnostic'}]});
  delete originalPage.observationReceipt;
  originalPage.frames[0].error={code:'PARTIAL_FRAME',message:'Exact frame diagnostic'};
  const value=parse(await store.archiveResult({name:'relay_browser',arguments:{action:'click'}},result(originalPage)));
  assert.equal(value.externalContext,true);
  for(const key of ['partial','navigationUnsettled','navigationError','pendingInteraction','frameErrors'])
    assert.deepEqual(value[key],originalPage[key],key);
  assert.deepEqual(value.frames[0].error,originalPage.frames[0].error);
  assert.equal(value.observationProjection.returnedControlCount,0);
  assert.equal(Object.hasOwn(value,'observationReceipt'),false);
});

test('failed wrappers retain exact full archives with bounded delivery while unknown outcomes remain unchanged',async t=>{
  const store=await fixture(t);
  for(const success of [false,null,undefined]){
    const original=result(page(),{success,code:'BROWSER_TARGET_COVERED',inputDispatched:false});
    const returned=await store.archiveResult({name:'relay_browser',arguments:{action:'click'}},original);
    if(success===false){
      assert(Buffer.byteLength(returned.contentItems[0].text)<=12000);
      assert.equal(returned.failureArchive.status,'retained');
      assert.equal(returned.success,false);
      assert.equal(returned.inputDispatched,false);
      const projected=parse(returned);
      assert.equal(projected.reference,returned.failureArchive.reference);
      assert.equal(await completeArchive(store,projected.reference),original.contentItems[0].text);
    }else assert.strictEqual(returned,original);
    assert.equal(returned.code,'BROWSER_TARGET_COVERED');
  }
});

test('redaction precedes mutation observation archival and projection without changing the original',async t=>{
  const store=await fixture(t),originalPage=page();
  originalPage.frames[0].elements.unshift(
    {ref:'password',name:'Password',tag:'input',role:'textbox',type:'password',value:'do-not-retain-password'},
    {ref:'otp',name:'Verification code',tag:'input',role:'textbox',type:'text',value:'do-not-retain-otp'});
  const raw=JSON.stringify(originalPage),original=result(raw);
  const compact=await store.archiveResult({name:'relay_browser',arguments:{action:'click'}},original);
  const value=parse(compact),archived=await completeArchive(store,value.reference),saved=JSON.parse(archived);
  assert(!compact.contentItems[0].text.includes('do-not-retain'));
  assert(!archived.includes('do-not-retain'));
  assert.equal(saved.frames[0].elements.find(e=>e.ref==='password').value,undefined);
  assert.equal(saved.frames[0].elements.find(e=>e.ref==='otp').value,undefined);
  assert.equal(saved.frames[0].elements.find(e=>e.ref==='ref-0').value,'original value 0');
  assert.equal(original.contentItems[0].text,raw);
});

test('protected, unsupported and oversized authoritative envelopes remain complete',async t=>{
  const store=await fixture(t),call={name:'relay_browser',arguments:{action:'click'}};
  for(const body of [
    page({protectedContent:true}),
    page({effectDiagnostic:{evidence:'essential '.repeat(3000)}}),
    page({frames:'not-a-page'}),
    page({frames:[...page().frames,{...page().frames[0],elements:[{ref:'other-frame-control',name:'Other',tag:'button'}]}]}),
    page({externalContext:true,reference:'existing-reference'}),
  ]){
    const original=result(body);
    assert.strictEqual(await store.archiveResult(call,original),original);
  }
  const namespaced=result(page());
  assert.strictEqual(await store.archiveResult({...call,namespace:'other'},namespaced),namespaced);
});

test('other content blocks and binary content are preserved when one page block is archived',async t=>{
  const store=await fixture(t),original=result(page(),{actionDispatched:true});
  original.contentItems.unshift({type:'inputText',text:'Original authoritative receipt footer'});
  original.contentItems.push({type:'inputImage',imageUrl:'data:image/png;base64,AA=='});
  const before=structuredClone(original);
  const compact=await store.archiveResult({name:'relay_browser',arguments:{action:'click'}},original);
  assert.equal(compact.success,true);assert.equal(compact.actionDispatched,true);
  assert.deepEqual(compact.contentItems[0],before.contentItems[0]);
  assert.equal(JSON.parse(compact.contentItems[1].text).externalContext,true);
  assert.deepEqual(compact.contentItems[2],before.contentItems[2]);
  assert.deepEqual(original,before);
});

test('archive write failure retains the full original operation result and publishes no pointer',async t=>{
  const store=await fixture(t);store.save=async()=>{throw Object.assign(Error('storage unavailable'),{code:'EIO'});};
  const original=result(page({effectStatus:'UNKNOWN',receipt:{dispatched:true}}));
  assert.strictEqual(await store.archiveResult({name:'relay_browser',arguments:{action:'click'}},original),original);
  assert.equal(store.exposedReferences.size,0);
});

test('all browser projections preserve exact pointer and dialog observations after secret redaction',async t=>{
  const store=await fixture(t,{compactFieldEdits:true});
  const pointerObservation={scope:'frame-local',state:'covered-at-sampled-points',
    points:[{x:40,y:50,hit:'other',coverer:0}],
    coverers:[{tag:'div',role:'dialog',name:'Sign in',dialogContext:{state:'within-dialog',tag:'div',role:'dialog',name:'Sign in',modal:true,modalSource:'aria'}}]};
  const dialogContext={state:'outside-dialog'};
  const control={ref:'otp',name:'Verification code',tag:'input',role:'textbox',type:'text',
    value:'secret-code',pointerObservation,dialogContext};
  for(const action of ['snapshot','read','navigate','click','fill']){
    const originalPage=page({receipt:action==='fill'?{filled:true,characters:6,input:'keyboard'}:{operation:action},
      frames:[{frame:'main',text:'Full original observation '.repeat(2000),elements:[control]}]});
    const original=result(originalPage);
    const compact=await store.archiveResult({name:'relay_browser',arguments:{action,tabId:originalPage.tabId,ref:'otp'}},original);
    const value=parse(compact),observation=value.browserObservation||value;
    assert.equal(value.externalContext,true,action);
    const retained=observation.frames.flatMap(frame=>frame.elements).find(field=>field.ref==='otp');
    assert(retained,action);
    assert.deepEqual(retained.pointerObservation,pointerObservation,action);
    assert.deepEqual(retained.dialogContext,dialogContext,action);
    assert.equal(retained.value,undefined,action);
    assert(!compact.contentItems[0].text.includes('secret-code'),action);
    assert(!(await completeArchive(store,value.reference)).includes('secret-code'),action);
    assert(original.contentItems[0].text.includes('secret-code'),action);
  }
});

test('frames with forms, semanticRecords, validation and adaptive budget still compact browser mutations', async t => {
  const store = await fixture(t, { visibleResultBudgetBytes: 96 * 1024, forcePageBytes: 64 * 1024 });
  const richPage = page({
    frames: [
      {
        ...page().frames[0],
        forms: [{ id: 'f1', fields: Array.from({ length: 40 }, (_, i) => ({ name: 'field-' + i, label: 'Label '.repeat(20) })) }],
        semanticRecords: Array.from({ length: 40 }, (_, i) => ({ id: 'sem-' + i, text: 'Semantic record '.repeat(15) })),
        validation: { messages: Array.from({ length: 20 }, (_, i) => 'Validation entry ' + i + ' '.repeat(60)) },
      },
      { frame: 'child-1', url: 'https://example.test/child', elements: [], text: '' },
    ],
  });
  const original = result(richPage);
  const compact = await store.archiveResult({ name: 'relay_browser', arguments: { action: 'click', tabId: richPage.tabId } }, original);
  const parsed = parse(compact);
  assert.equal(parsed.externalContext, true);
  assert.equal(parsed.observationProjection.partial, true);
  assert.ok(parsed.observationProjection.archivedFields.includes('frames[].forms'));
  assert.ok(parsed.observationProjection.archivedFields.includes('frames[].semanticRecords'));
  assert.ok(parsed.observationProjection.archivedFields.includes('frames[].validation'));
  assert(Buffer.byteLength(compact.contentItems[0].text, 'utf8') <= 12000);
});

test('oversized take_ownership tab inventories and relay_batch results compact while preserving archives', async t => {
  const store = await fixture(t, { visibleResultBudgetBytes: 96 * 1024, forcePageBytes: 64 * 1024 });
  const bigEffects = { uncertain: true, sources: [{ sourceOwner: { taskId: 'old' }, operations: Array.from({ length: 120 }, (_, i) => ({ operationId: 'op-' + i, action: 'click', state: 'unknown' })) }] };
  const ownershipPayload = {
    browser: 'relay',
    tabId: 'tab-1',
    tabs: Array.from({ length: 4 }, (_, i) => ({ tabId: 'tab-' + i, url: 'https://example.test/' + i, title: 'Tab ' + i, inheritedEffects: bigEffects })),
    ownershipReceipt: { action: 'take_ownership', tabId: 'tab-1', adoption: { eligible: true, inheritedEffects: bigEffects } },
  };
  const compactedOwner = await store.archiveResult({ name: 'relay_browser', arguments: { action: 'take_ownership', tabId: 'tab-1' } }, result(ownershipPayload));
  const ownerView = parse(compactedOwner);
  assert.equal(ownerView.externalContext, true);
  assert.equal(ownerView.observationProjection.archivedTabCount, 4);
  assert.equal(ownerView.tabs[0].inheritedEffects.operationCount, 120);
  assert.equal(ownerView.ownershipReceipt.adoption.inheritedEffects.operationCount, 120);
  assert(Buffer.byteLength(compactedOwner.contentItems[0].text, 'utf8') <= 12000);
  assert.deepEqual(JSON.parse(await completeArchive(store, ownerView.reference)), ownershipPayload);

  const batchPayload = {
    steps: [
      { id: 'c1', tool: 'relay_browser', action: 'click', callId: 'call-1', success: true, data: { text: 'big '.repeat(8000), ok: true } },
      { id: 's1', tool: 'relay_page', action: 'inspect', callId: 'call-2', success: true, data: { text: 'page '.repeat(8000), ok: true } },
    ],
    remaining: [],
    completed: true,
  };
  const compactedBatch = await store.archiveResult({ name: 'relay_batch', arguments: { steps: [] } }, result(batchPayload));
  const batchView = parse(compactedBatch);
  assert.equal(batchView.externalContext, true);
  assert.equal(batchView.steps.length, 2);
  assert.equal(batchView.steps[0].dataOmittedForContextBudget, true);
  assert(Buffer.byteLength(compactedBatch.contentItems[0].text, 'utf8') <= 12000);
  assert.deepEqual(JSON.parse(await completeArchive(store, batchView.reference)), batchPayload);
});
