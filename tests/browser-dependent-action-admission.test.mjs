import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserWorkspace,createBrowserToolHandler} from '../lib/browser.mjs';
import {projectBrowserReferenceDiagnostic} from '../lib/browser-reference-diagnostic.mjs';
import {TaskExternalContextStore} from '../lib/task-external-context.mjs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject}};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const invoke=(tabId,action,extra={})=>({name:'relay_browser',arguments:{browser:'relay',tabId,action,...extra}});
const taskOwner={taskId:'test-task',runId:'test-run',nodeId:'agent'};
function fixture(t, perform){
 const calls=[];
 const driver={
  status:()=>({available:true,contained:true,activeTab:'one',tabs:[
   {tabId:'one',url:'https://example.test/form',contained:true,owner:taskOwner},
   {tabId:'two',url:'https://example.test/other',contained:true,owner:taskOwner}
  ]}),
  perform:async args=>{calls.push(args);return perform?perform(args,calls.length):{
   tabId:args.tabId,url:args.tabId==='one'?'https://example.test/form':'https://example.test/other',
   documentId:args.tabId+':1',frames:[{observation:'content-observed',elements:[]}]} }
 };
 const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
 return{handler:createBrowserToolHandler({browser,owner:taskOwner}),browser,calls};
}
const receipt=result=>JSON.parse(result.contentItems[0].text);

test('pure keyboard validation preserves the current observation for a corrected request', async t => {
  const f = fixture(t, async args => {
    if (args.action === 'press' && args.key === 'UnsupportedKey') {
      throw Object.assign(new Error('Unsupported key'), {
        code: 'BROWSER_VALIDATION', actionDispatched: false, inputDispatched: false,
      });
    }
    return {tabId: args.tabId, url: 'https://example.test/form', documentId: 'one:1',
      frames: [{observation: 'content-observed', elements: []}]};
  });
  const first = await f.handler(invoke('one', 'click', {ref: 'field'}));
  const token = receipt(first).observationReceipt;
  const rejected = await f.handler(invoke('one', 'press', {
    ref: 'field', key: 'UnsupportedKey', observationReceipt: token,
  }));
  assert.equal(rejected.code, 'BROWSER_VALIDATION');
  assert.equal(rejected.actionDispatched, false);
  assert.equal(rejected.inputDispatched, false);
  const corrected = await f.handler(invoke('one', 'press', {
    ref: 'field', key: 'Enter', observationReceipt: token,
  }));
  assert.equal(corrected.success, true, 'Pure validation must not consume the current observation');
  assert.equal(f.calls.some(call => call.key === 'UnsupportedKey'), false,
    'Unsupported key must be rejected before physical driver entry');
  assert.equal((await f.handler(invoke('one', 'press', {
    ref: 'field', key: 'Enter', observationReceipt: token,
  }))).code, 'BROWSER_REOBSERVE_REQUIRED', 'A dispatched corrected action still consumes its token');
});

test('dependent same-tab mutations require an explicit subsequent page observation; unrelated tabs are independent',async t=>{
 const f=fixture(t);
 const first=await f.handler(invoke('one','fill',{ref:'email',text:'private value'}));
 assert.equal(first.success,true);
 const blocked=await f.handler(invoke('one','select',{ref:'region',value:'remote'}));
 assert.equal(blocked.success,false);
 assert.equal(blocked.code,'BROWSER_REOBSERVE_REQUIRED');
 assert.equal(blocked.actionDispatched,false);assert.equal(blocked.inputDispatched,false);
 assert.equal(receipt(blocked).recovery.nextCall.tabId,'one');
 assert.equal(f.calls.length,1,'Second dependent input must not enter physical browser queue');
 assert.doesNotMatch(JSON.stringify(blocked),/private value|remote/);
 const other=await f.handler(invoke('two','click',{ref:'continue'}));
 assert.equal(other.success,true,'Independent other tab is not blocked');
 const fresh=await f.handler(invoke('one','snapshot'));
 assert.equal(fresh.success,true);
 const token=receipt(fresh).observationReceipt;
 assert.match(token,/^obs-[a-f0-9-]{36}$/);
 const next=await f.handler(invoke('one','select',{ref:'region',value:'remote',observationReceipt:token}));
 assert.equal(next.success,true);
 assert.equal(f.calls.at(-1).observationReceipt,undefined,'The causality receipt is stripped before native browser dispatch');
 assert.deepEqual(f.calls.map(c=>c.action),['fill','click','snapshot','select']);
});

test('a failed or unsettled read cannot clear a dependent same-tab input barrier',async t=>{
 let inspection=0;
 const f=fixture(t,async args=>{
  if(args.action==='read'){
   inspection++;
   if(inspection===1)throw Object.assign(new Error('capture unavailable'),{code:'BROWSER_READ_FAILED'});
   if(inspection===2)return{tabId:args.tabId,url:'https://example.test/form',documentId:'one:1',navigationUnsettled:true,frames:[{}]};
  }
  return{tabId:args.tabId,url:'https://example.test/form',documentId:'one:1',frames:[{observation:'content-observed',elements:[]}]};
 });
 assert.equal((await f.handler(invoke('one','click',{ref:'continue'}))).success,true);
 assert.equal((await f.handler(invoke('one','read'))).success,false);
 assert.equal((await f.handler(invoke('one','click',{ref:'next'}))).code,'BROWSER_REOBSERVE_REQUIRED');
 assert.equal((await f.handler(invoke('one','read'))).success,true);
 assert.equal((await f.handler(invoke('one','click',{ref:'next'}))).code,'BROWSER_REOBSERVE_REQUIRED');
 const observed=await f.handler(invoke('one','snapshot'));assert.equal(observed.success,true);
 assert.equal((await f.handler(invoke('one','click',{ref:'next',observationReceipt:receipt(observed).observationReceipt}))).success,true);
 assert.deepEqual(f.calls.map(c=>c.action),['click','read','read','snapshot','click']);
});

test('concurrent same-tab calls cannot bypass the admission guard while a previous action remains physically in flight',async t=>{
 const held=deferred(),entered=deferred();
 const f=fixture(t,async args=>{
  if(args.action==='fill'){entered.resolve();await held.promise;}
  return{tabId:args.tabId,url:'https://example.test/form',documentId:'one:1',frames:[{observation:'content-observed',elements:[]}]};
 });
 t.after(()=>held.resolve());
 const first=f.handler(invoke('one','fill',{ref:'first',text:'first'}));
 await entered.promise;
 const second=await f.handler(invoke('one','fill',{ref:'second',text:'second'}));
 assert.equal(second.code,'BROWSER_REOBSERVE_REQUIRED');assert.equal(f.calls.length,1);
 const observe=f.handler(invoke('one','snapshot'));
 const next=await f.handler(invoke('one','click',{ref:'continue'}));
 assert.equal(next.code,'BROWSER_REOBSERVE_REQUIRED','Concurrent observation has not yet returned to the model');
 held.resolve();await first;const observed=await observe;
 assert.equal((await f.handler(invoke('one','click',{ref:'continue',observationReceipt:receipt(observed).observationReceipt}))).success,true);
 assert.deepEqual(f.calls.map(x=>x.action),['fill','snapshot','click']);
});

test('unrelated inspection without usable frame data is not a fresh control observation',async t=>{
 const f=fixture(t,async args=>args.action==='read'?{tabId:args.tabId,url:'https://example.test/form',documentId:'one:1',frames:[]}:
 {tabId:args.tabId,url:'https://example.test/form',documentId:'one:1',frames:[{observation:'content-observed'}]});
 await f.handler(invoke('one','click',{ref:'button'}));
 const empty=await f.handler(invoke('one','read'));assert.equal(empty.success,true);
 assert.equal((await f.handler(invoke('one','click',{ref:'button2'}))).code,'BROWSER_REOBSERVE_REQUIRED');
});


test('fresh observation produced in a model batch must not authorize a dependent click unless the caller consumed its receipt',async t=>{
 const f=fixture(t);
 const first=await f.handler(invoke('one','fill',{ref:'first',text:'initial'}));
 assert.equal(first.success,true);
 const snapshot=await f.handler(invoke('one','snapshot'));
 assert.equal(snapshot.success,true);
 const staleBatchClick=await f.handler(invoke('one','click',{ref:'second'}));
 assert.equal(staleBatchClick.code,'BROWSER_REOBSERVE_REQUIRED','A model cannot legitimately select the next current target until it has seen the new observation receipt');
 assert.equal(f.calls.filter(call=>call.action==='click').length,0);
 const token=receipt(snapshot).observationReceipt;
 assert.match(token,/^obs-[a-f0-9-]{36}$/);
 const accepted=await f.handler(invoke('one','click',{ref:'second',observationReceipt:token}));
 assert.equal(accepted.success,true);
 assert.equal((await f.handler(invoke('one','click',{ref:'third',observationReceipt:token}))).code,'BROWSER_REOBSERVE_REQUIRED','The receipt is single-use');
});


test('causality state survives a new handler instance for the same trusted task and tab',async t=>{
 const f=fixture(t),freshHandler=createBrowserToolHandler({browser:f.browser,owner:taskOwner});
 assert.equal((await f.handler(invoke('one','fill',{ref:'first',text:'once'}))).success,true);
 const blocked=await freshHandler(invoke('one','click',{ref:'second'}));
 assert.equal(blocked.code,'BROWSER_REOBSERVE_REQUIRED');
 assert.equal(blocked.actionDispatched,false);assert.equal(f.calls.length,1);
 const observed=await freshHandler(invoke('one','read'));
 const token=receipt(observed).observationReceipt;assert.match(token,/^obs-[a-f0-9-]{36}$/);
 assert.equal((await f.handler(invoke('one','click',{ref:'second',observationReceipt:token}))).success,true);
 assert.deepEqual(f.calls.map(call=>call.action),['fill','read','click']);
});

test('covered-target recovery supplies a fresh receipt, not a second click',async t=>{
 const f=fixture(t,async (args,n)=>{
  if(n===1)throw Object.assign(new Error('covered'),{code:'BROWSER_TARGET_COVERED',inputDispatched:false,blocker:{modalPresent:true}});
  return {tabId:'one',url:'https://example.test/form',documentId:'one:1',frames:[{frame:'main',elements:[{ref:'close-dialog',name:'Close dialog',role:'button'}]}]};
 });
 const failed=await f.handler(invoke('one','click',{ref:'covered'}));
 assert.equal(failed.code,'BROWSER_TARGET_COVERED');
 assert.equal(failed.inputDispatched,false);
 assert.deepEqual(f.calls.map(x=>x.action),['click','snapshot']);
 const {recovery}=receipt(failed);
 assert.equal(recovery.inspectVisualCall.action,'screenshot');
 assert.match(recovery.observationReceipt,/^obs-/);
 assert.equal((await f.handler(invoke('one','click',{ref:'close-dialog',observationReceipt:recovery.observationReceipt}))).success,true);
 assert.deepEqual(f.calls.map(x=>x.action),['click','snapshot','click']);
});
test('snapshot uses the current owned tab when prior identity fields are carried into a read',async t=>{
 const f=fixture(t);
 const fresh=await f.handler(invoke('one','snapshot',{expectedUrl:'https://example.test/old',expectedDocumentId:'old-document'}));
 assert.equal(fresh.success,true);
 assert.equal(f.calls[0].expectedUrl,undefined);
 assert.equal(f.calls[0].expectedDocumentId,undefined);
 assert.equal(receipt(fresh).documentId,'one:1');
});

test('settled navigation and waits supply the observation required by the next action',async t=>{
 const f=fixture(t,async args=>({tabId:args.tabId,url:args.url||'https://example.test/a',documentId:'one:2',frames:[{}]}));
 const first=await f.handler(invoke('one','navigate',{url:'https://example.test/a'}));
 assert.match(receipt(first).observationReceipt,/^obs-/);
 const wait=await f.handler(invoke('one','wait',{text:'ready'}));
 assert.match(receipt(wait).observationReceipt,/^obs-/);
 const nav=await f.handler(invoke('one','navigate',{url:'https://example.test/b',observationReceipt:receipt(wait).observationReceipt}));
 assert.equal(nav.success,true);
 assert.equal((await f.handler(invoke('one','click',{ref:'control'}))).code,'BROWSER_REOBSERVE_REQUIRED');
 assert.deepEqual(f.calls.map(x=>x.action),['navigate','wait','navigate']);
});

test('a paged browser observation can drive the next owned action without reopening the archive',async t=>{
 const dataDir=await mkdtemp(path.join(tmpdir(),'blackice-browser-observation-'));
 t.after(()=>rm(dataDir,{recursive:true,force:true}));
 const archive=new TaskExternalContextStore({taskId:taskOwner.taskId,dataDir,thresholdBytes:500});
 const f=fixture(t,async args=>({tabId:args.tabId,url:'https://example.test/form',documentId:'one:3',
   frames:[{frame:'main',elements:[{ref:'next',name:'Next',role:'button'},...Array.from({length:150},(_,i)=>({ref:'ref'+i,name:'long control '+i,value:'x'.repeat(80),tag:'input'}))]}]}));
 assert.equal((await f.handler(invoke('one','click',{ref:'previous'}))).success,true);
 const request=invoke('one','snapshot');
 const observed=await f.handler(request);
 const paged=receipt(await archive.archiveResult({...request,callId:'large-observation'},observed));
 assert.equal(paged.externalContext,true);
 assert.equal(paged.browserObservation.observationReceipt,receipt(observed).observationReceipt);
 const current=paged.browserObservation.frames.flatMap(f=>f.elements).find(x=>x.role==='button');
 assert.equal(current?.ref,'next');
 const input=await f.handler(invoke('one','click',{ref:current.ref,observationReceipt:paged.browserObservation.observationReceipt}));
 assert.equal(input.success,true);
 assert.deepEqual(f.calls.map(x=>x.action),['click','snapshot','click']);
});

test('pointer hit verification diagnostics distinguish failure classes without raw page data',()=>{
 for(const pointerVerification of ['renderer-exception','hit-mismatch','identity-changed','control-disconnected','no-verification']){
  const result=projectBrowserReferenceDiagnostic({reason:'binding-mismatch',pointerCheck:'verify-hit',pointerVerification,
     observedRevision:2,currentRevision:2,rawPage:'secret',selector:'secret'});
  assert.deepEqual(result,{bindingReason:'binding-mismatch',pointerCheck:'verify-hit',pointerVerification,observedRevision:2,currentRevision:2});
 }
 assert.equal(projectBrowserReferenceDiagnostic({reason:'binding-mismatch',pointerCheck:'verify-hit',pointerVerification:'unknown raw text'}).pointerVerification,undefined);
});

test('equivalent observations keep one receipt until the next same-tab mutation consumes it', async t => {
  const f = fixture(t);
  await f.handler(invoke('one', 'click', { ref: 'first' }));
  const [snapshot, read] = await Promise.all([
    f.handler(invoke('one', 'snapshot')),
    f.handler(invoke('one', 'read')),
  ]);
  const observationReceipt = receipt(snapshot).observationReceipt;
  assert.match(observationReceipt, /^obs-/);
  assert.equal(receipt(read).observationReceipt, observationReceipt);
  assert.equal((await f.handler(invoke('one', 'click', { ref: 'second', observationReceipt }))).success, true);
  assert.equal((await f.handler(invoke('one', 'click', { ref: 'third', observationReceipt }))).code, 'BROWSER_REOBSERVE_REQUIRED');
});

for (const kind of ['file_chooser', 'javascript_dialog']) {
  test('pending '+kind+' carries the one-use receipt for its exact completion without DOM frames', async t => {
    const page = { tabId: 'one', url: 'https://example.test/form', documentId: 'one:1', frames: [] };
    const pendingInteraction = { ...page, kind, status: 'pending', id: 'browser_input_29fcb0a5-19b1-4ea1-be0f-e9c990988384' };
    const f = fixture(t, async args => ['click', 'snapshot'].includes(args.action) ? { ...page, pendingInteraction } : page);
    const click = receipt(await f.handler(invoke('one', 'click', { ref: 'open' })));
    const snapshot = receipt(await f.handler(invoke('one', 'snapshot')));
    assert.match(click.observationReceipt, /^obs-/);
    assert.equal(snapshot.observationReceipt, click.observationReceipt);
    const call = kind === 'file_chooser' ? click.chooserUpload.nextCall : click.resolveDialog.nextCall;
    assert.equal(call.observationReceipt, click.observationReceipt);
    assert.equal(call.expectedDocumentId, page.documentId);
    assert.equal(call.expectedUrl, page.url);
    const fields = kind === 'file_chooser' ? { paths: ['C:/fixture/resume.pdf'] } : { decision: 'dismiss' };
    assert.equal((await f.handler({ name: 'relay_browser', arguments: { ...call, ...fields } })).success, true);
    assert.equal(f.calls.at(-1).observationReceipt, undefined);
    assert.equal((await f.handler({ name: 'relay_browser', arguments: { ...call, ...fields } })).code, 'BROWSER_REOBSERVE_REQUIRED');
  });
}

test('settled post-input evidence can drive the next action directly', async t => {
  const page = { tabId: 'one', url: 'https://example.test/form', documentId: 'one:1', frames: [{ elements: [{ ref: 'next' }] }] };
  const f = fixture(t, async args => args.ref === 'unsettled' ? { ...page, navigationUnsettled: true } : page);
  const first = receipt(await f.handler(invoke('one', 'click', { ref: 'first' })));
  assert.match(first.observationReceipt, /^obs-/);
  const second = await f.handler(invoke('one', 'click', { ref: 'next', observationReceipt: first.observationReceipt }));
  assert.equal(second.success, true);
  const current = receipt(second).observationReceipt;
  const unsettled = receipt(await f.handler(invoke('one', 'click', { ref: 'unsettled', observationReceipt: current })));
  assert.equal(unsettled.observationReceipt, undefined);
  assert.equal((await f.handler(invoke('one', 'click', { ref: 'next', observationReceipt: current }))).code, 'BROWSER_REOBSERVE_REQUIRED');
});

test('current-page screenshots can recapture once across document turnover; guarded captures retain their binding', async t => {
  const f = fixture(t, (args, n) => {
    if (n === 1 || args.expectedDocumentId) throw Object.assign(new Error('document changed'), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' });
    return { tabId: args.tabId, url: 'https://example.test/form', documentId: 'one:2', imageUrl: 'data:image/png;base64,AA==' };
  });
  const observed = await f.handler(invoke('one', 'screenshot'));
  assert.equal(observed.success, true);
  assert.equal(receipt(observed).documentId, 'one:2');
  const guarded = await f.handler(invoke('one', 'screenshot', { expectedDocumentId: 'one:1', expectedUrl: 'https://example.test/form' }));
  assert.equal(guarded.code, 'BROWSER_INPUT_DOCUMENT_CHANGED');
  assert.deepEqual(f.calls.map(call => call.tabId), ['one', 'one', 'one']);
});

test('host field validation preserves the observation for a corrected suspend', async t => {
  const f = fixture(t);
  const initial = receipt(await f.handler(invoke('one', 'click', { ref: 'first' })));
  const invalid = await f.handler(invoke('one', 'suspend', {
    observationReceipt: initial.observationReceipt,
    expectedUrl: initial.url, expectedDocumentId: initial.documentId,
  }));
  assert.equal(invalid.code, 'BROWSER_VALIDATION');
  assert.equal(invalid.actionDispatched, false);
  assert.deepEqual(f.calls.map(call => call.action), ['click']);
  const corrected = await f.handler(invoke('one', 'suspend', { observationReceipt: initial.observationReceipt }));
  assert.equal(corrected.success, true, 'A pre-queue field rejection must not consume the observed generation');
  assert.deepEqual(f.calls.map(call => call.action), ['click', 'suspend']);
  const recovery = receipt(invalid).recovery;
  assert.equal(recovery.observationReceiptPreserved, true);
  assert.deepEqual(recovery.actionFields, ['action', 'browser', 'tabId', 'observationReceipt']);
  assert.deepEqual(recovery.omitFields, ['expectedUrl', 'expectedDocumentId']);
  assert.doesNotMatch(JSON.stringify(invalid), new RegExp(initial.observationReceipt));
});

test('an invalid first mutation does not invent a preceding browser mutation', async t => {
  const f = fixture(t);
  const invalid = await f.handler(invoke('one', 'suspend', {
    expectedUrl: 'https://example.test/form', expectedDocumentId: 'one:1',
  }));
  assert.equal(invalid.code, 'BROWSER_VALIDATION');
  assert.equal((await f.handler(invoke('one', 'suspend'))).success, true);
  assert.deepEqual(f.calls.map(call => call.action), ['suspend']);
});

test('re-observation rejections expose the bounded host receipt state without dispatch', async t => {
  const cases = [
    { state: 'missing-after-observation', observed: true },
    { state: 'superseded-or-invalid', observed: true, token: 'obs-00000000-0000-0000-0000-000000000000' },
    { state: 'new-observation-needed', observed: false },
  ];
  for (const entry of cases) await t.test(entry.state, async t => {
    const f = fixture(t, async args => ({
      tabId: args.tabId, url: 'https://example.test/form', documentId: 'one:1',
      ...(entry.observed ? { frames: [{ frame: 'main', observation: 'content-observed', elements: [] }] } : {}),
    }));
    const prior = receipt(await f.handler(invoke('one', 'click', { ref: 'first' })));
    const rejected = await f.handler(invoke('one', 'fill', {
      ref: 'field', text: 'private-reobserve-input-marker',
      ...(entry.token ? { observationReceipt: entry.token } : {}),
    }));
    assert.equal(rejected.code, 'BROWSER_REOBSERVE_REQUIRED');
    assert.equal(rejected.receiptState, entry.state, 'Host metadata must survive projections that omit page text');
    assert.equal(receipt(rejected).receiptState, entry.state);
    assert.equal(rejected.actionDispatched, false);
    assert.equal(rejected.inputDispatched, false);
    assert.deepEqual(f.calls.map(call => call.action), ['click'], 'The rejection must not dispatch input or a new observation');
    assert.doesNotMatch(JSON.stringify(rejected), /private-reobserve-input-marker/);
    if (prior.observationReceipt) assert.equal(JSON.stringify(rejected).includes(prior.observationReceipt), false);
    if (entry.token) assert.equal(JSON.stringify(rejected).includes(entry.token), false);
  });
});

test('missing observation receipt recovery uses already returned evidence and explains suspend fields', async t => {
  const f = fixture(t);
  const observed = receipt(await f.handler(invoke('one', 'click', { ref: 'first' })));
  const missing = await f.handler(invoke('one', 'suspend'));
  const details = receipt(missing);
  assert.equal(details.receiptState, 'missing-after-observation');
  assert.match(details.recovery.hint, /already returned/i);
  assert.match(details.recovery.hint, /only if.*unavailable/i);
  assert.match(details.recovery.hint, /omit expectedUrl and expectedDocumentId/i);
  assert.deepEqual(details.recovery.actionFields, ['action', 'browser', 'tabId', 'observationReceipt']);
  assert.doesNotMatch(JSON.stringify(missing), new RegExp(observed.observationReceipt));
  assert.equal((await f.handler(invoke('one', 'suspend', { observationReceipt: observed.observationReceipt }))).success, true);
  assert.deepEqual(f.calls.map(call => call.action), ['click', 'suspend'], 'Copying the delivered receipt needs no redundant snapshot');
});

test('driver validation errors do not restore a consumed observation generation', async t => {
  const f = fixture(t, async args => {
    if (args.action === 'suspend') throw Object.assign(new Error('driver validation after preparation'), {
      code: 'BROWSER_VALIDATION', actionDispatched: false,
    });
    return { tabId: 'one', url: 'https://example.test/form', documentId: 'one:1', frames: [{}] };
  });
  const observed = receipt(await f.handler(invoke('one', 'click', { ref: 'first' })));
  const failed = await f.handler(invoke('one', 'suspend', { observationReceipt: observed.observationReceipt }));
  assert.equal(failed.code, 'BROWSER_VALIDATION');
  assert.notEqual(receipt(failed).recovery?.observationReceiptPreserved, true);
  const next = await f.handler(invoke('one', 'click', { ref: 'next', observationReceipt: observed.observationReceipt }));
  assert.equal(next.code, 'BROWSER_REOBSERVE_REQUIRED');
  assert.equal(receipt(next).receiptState, 'new-observation-needed');
  assert.deepEqual(f.calls.map(call => call.action), ['click', 'suspend']);
});

test('queued admission validation errors cannot roll back the browser observation generation', async t => {
  const f = fixture(t);
  const observed = receipt(await f.handler(invoke('one', 'click', { ref: 'first' })));
  const handler = createBrowserToolHandler({
    browser: f.browser, owner: taskOwner,
    beforeDispatch: async () => { throw Object.assign(new Error('admission rejected'), { code: 'BROWSER_VALIDATION' }); },
  });
  const failed = await handler(invoke('one', 'suspend', { observationReceipt: observed.observationReceipt }));
  assert.equal(failed.code, 'BROWSER_VALIDATION');
  assert.equal(failed.actionDispatched, false);
  assert.equal((await f.handler(invoke('one', 'click', { ref: 'next', observationReceipt: observed.observationReceipt }))).code, 'BROWSER_REOBSERVE_REQUIRED');
  assert.deepEqual(f.calls.map(call => call.action), ['click']);
});

test('delayed suspend validation fences concurrent observations and restores only a reusable prior receipt', async t => {
  const f = fixture(t), rejected = deferred(), release = deferred();
  t.after(() => release.resolve());
  const perform = f.browser.perform.bind(f.browser);
  f.browser.perform = async (...args) => {
    try { return await perform(...args); }
    catch (error) {
      if (args[0].action !== 'suspend') throw error;
      rejected.resolve();
      await release.promise;
      throw error;
    }
  };
  const prior = receipt(await f.handler(invoke('one', 'click', { ref: 'first' })));
  const pending = f.handler(invoke('one', 'suspend', {
    observationReceipt: prior.observationReceipt,
    expectedUrl: prior.url, expectedDocumentId: prior.documentId,
  }));
  await rejected.promise;
  const current = receipt(await f.handler(invoke('one', 'snapshot')));
  assert.equal(current.frames[0].observation, 'content-observed');
  assert.equal(current.observationReceipt, undefined);
  const clickWith = observationReceipt => f.handler(invoke('one', 'click', {ref:'next', observationReceipt}));
  const blocked = await clickWith(prior.observationReceipt);
  assert.equal(blocked.code, 'BROWSER_REOBSERVE_REQUIRED');
  assert.equal(blocked.actionDispatched, false);
  assert.deepEqual(f.calls.map(call => call.action), ['click', 'snapshot']);
  release.resolve();
  const invalid = await pending;
  assert.equal(invalid.code, 'BROWSER_VALIDATION');
  assert.equal(invalid.actionDispatched, false);
  assert.equal(receipt(invalid).recovery.observationReceiptPreserved, true);
  const corrected = await clickWith(prior.observationReceipt);
  assert.equal(corrected.success, true);
  const successor = receipt(corrected).observationReceipt;
  assert.match(successor, /^obs-/);
  assert.notEqual(successor, prior.observationReceipt);
  assert.equal((await clickWith(prior.observationReceipt)).code, 'BROWSER_REOBSERVE_REQUIRED');
  assert.equal((await clickWith(successor)).success, true);
  assert.deepEqual(f.calls.map(call => call.action), ['click', 'snapshot', 'click', 'click']);
});

for (const captureStage of ['render-boundary', 'bitmap-copy']) {
  test('native browser failure retains the bounded capture stage ' + captureStage, async t => {
    const f = fixture(t, async () => { throw Object.assign(new Error('capture deadline'), {
      code: 'BROWSER_CAPTURE_TIMEOUT', captureStage, rawRenderer: 'PRIVATE_RENDERER_BODY',
    }); });
    const result = await f.handler(invoke('one', 'screenshot'));
    assert.equal(result.success, false);
    assert.equal(result.captureStage, captureStage);
    assert.equal(receipt(result).captureStage, captureStage);
    assert.equal(result.actionDispatched, undefined);
    assert.equal(result.inputDispatched, undefined);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_RENDERER_BODY/);
    assert.deepEqual(f.calls.map(call => call.action), ['screenshot']);
  });
}

test('native browser projection omits unknown capture stages and stages on unrelated errors', async t => {
  for (const errorFields of [
    { code: 'BROWSER_CAPTURE_TIMEOUT', captureStage: 'PRIVATE_RENDERER_STAGE' },
    { code: 'BROWSER_ACTION_FAILED', captureStage: 'render-boundary' },
  ]) {
    const f = fixture(t, async () => { throw Object.assign(new Error('failure'), errorFields); });
    const result = await f.handler(invoke('one', 'screenshot'));
    assert.equal(result.captureStage, undefined);
    assert.equal(receipt(result).captureStage, undefined);
    assert.equal(result.actionDispatched, undefined);
    assert.equal(result.inputDispatched, undefined);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_RENDERER_STAGE/);
  }
});

test('guarded reads recover an observed iframe URL only within the same current top-level document',async t=>{
  const top='https://careers.example.test/apply?id=87',child=top+'&in_iframe=1';
  const state={tabId:'one',url:top,documentId:'one:20',owner:taskOwner};
  const calls=[];
  const driver={
    status:()=>({available:true,contained:true,activeTab:'one',tabs:[state]}),
    perform:async args=>{
      calls.push(args);
      if(args.action==='read' && (args.expectedUrl!==state.url || args.expectedDocumentId!==state.documentId)){
        throw Object.assign(new Error('Guarded read mismatch.'),{code:'BROWSER_INPUT_DOCUMENT_CHANGED',
          browserReferenceDiagnostic:{reason:args.expectedUrl!==state.url?'input-url-mismatch':'input-document-mismatch'}});
      }
      return {...state,frames:[{frame:'main',url:state.url,observation:'content-observed',elements:[]},
        {frame:'child',url:child,observation:'content-observed',elements:[]}]};
    }
  };
  const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
  const handle=createBrowserToolHandler({browser,owner:taskOwner});
  const run=(action,extra={})=>handle(invoke('one',action,extra));
  assert.equal((await run('click',{ref:'open'})).success,true);
  const wrong={expectedUrl:child,expectedDocumentId:state.documentId,query:'Work history'};
  const correct={action:'read',browser:'relay',tabId:'one',...wrong,expectedUrl:top};
  const snapshot={action:'snapshot',browser:'relay',tabId:'one'};
  const before=calls.length;
  const failed=await run('read',wrong);
  assert.equal(failed.success,false);
  assert.equal(failed.code,'BROWSER_INPUT_DOCUMENT_CHANGED');
  assert.equal(calls.length,before+1,'no implicit recovery or page read');
  assert.deepEqual(receipt(failed).recovery.nextCall,correct);
  assert.equal((await handle({name:'relay_browser',arguments:correct})).success,true);
  const unrelated=await run('read',{...wrong,expectedUrl:top+'&somewhere=else'});
  assert.deepEqual(receipt(unrelated).recovery.nextCall,snapshot);
  const invalid=await run('read',{expectedDocumentId:state.documentId,query:'Work history'});
  assert.equal(invalid.success,false);
  assert.equal(invalid.code,'BROWSER_VALIDATION');
  state.documentId='one:21';
  const stale=await run('read',wrong);
  assert.deepEqual(receipt(stale).recovery.nextCall,snapshot);
  const stalePair=await handle({name:'relay_browser',arguments:correct});
  assert.equal(stalePair.success,false);
  assert.deepEqual(receipt(stalePair).recovery.nextCall,snapshot);
});
