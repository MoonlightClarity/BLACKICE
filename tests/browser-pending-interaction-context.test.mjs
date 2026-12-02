import test from 'node:test';
import assert from 'node:assert/strict';
import Ajv from 'ajv';
import {BrowserWorkspace,BROWSER_TOOL,createBrowserToolHandler} from '../lib/browser.mjs';

const owner={taskId:'pending-interaction-task',runId:'pending-interaction-run',nodeId:'agent'};
const url='https://example.test/dialog',documentId='one:1';
const interactionId='browser_input_00000000-0000-4000-8000-000000000001';
const otherId='browser_input_00000000-0000-4000-8000-000000000002';
const call=(action,extra={})=>({name:'relay_browser',arguments:{action,browser:'relay',tabId:'one',...extra}});
const decision=(extra={})=>call('interaction',{interactionId,expectedUrl:url,expectedDocumentId:documentId,decision:'accept',...extra});
const parsed=result=>JSON.parse(result.contentItems[0].text);
const validate=new Ajv({strict:false}).compile(BROWSER_TOOL.inputSchema);

function fixture(t,{beforeInteraction,omitClickObservation=false}={}){
  let clicks=0,decisions=0;
  const tab={tabId:'one',url,documentId,contained:true,owner};
  const pending=(id=interactionId)=>({id,kind:'javascript_dialog',dialogType:'confirm',
    status:'pending',tabId:'one',url,documentId,message:'Confirm fixture'});
  const page=(includePending=true)=>({tabId:'one',url,documentId,
    ...(includePending&&tab.pendingInteraction?{pendingInteraction:{...tab.pendingInteraction}}:{}),
    frames:[{frame:'main',observation:'content-observed',elements:[]}]});
  const driver={status:()=>({available:true,contained:true,activeTab:'one',tabs:[tab]}),perform:async args=>{
    if(args.action==='click'){
      clicks++;tab.pendingInteraction=pending();return page(!omitClickObservation);
    }
    if(args.action==='interaction'){
      await beforeInteraction?.();
      const current=tab.pendingInteraction;
      if(current?.status!=='pending'||current.id!==args.interactionId||current.url!==args.expectedUrl||current.documentId!==args.expectedDocumentId)
        throw Object.assign(Error('The pending interaction changed'),{code:'BROWSER_INTERACTION_STALE',actionDispatched:false,inputDispatched:false});
      decisions++;tab.pendingInteraction=null;
    }
    return page();
  }};
  const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
  const handler=createBrowserToolHandler({browser,owner});
  return {handler,tab,pending,clicks:()=>clicks,decisions:()=>decisions,
    start:async()=>parsed(await handler(call('click',{ref:'start',observationMode:'initial'})))};
}
function refused(result,code='BROWSER_REOBSERVE_REQUIRED'){
  assert.equal(result.success,false);assert.equal(result.code,code);
  assert.equal(result.actionDispatched,false);assert.equal(result.inputDispatched,false);
}

test('native schema accepts exact pending dialog identity without a separate receipt',()=>{
  assert.equal(validate(decision().arguments),true,JSON.stringify(validate.errors));
  assert.equal(validate(decision({decision:'dismiss'}).arguments),true);
  for(const field of ['interactionId','expectedUrl','expectedDocumentId','tabId','browser']){
    const args={...decision().arguments};delete args[field];
    assert.equal(validate(args),false,field);
  }
  for(const extra of [{interactionId:'guessed-dialog'},{decision:'dismiss',promptText:'unexpected'},
    {observationMode:'observed'},{observationReceipt:''}])
    assert.equal(validate(decision(extra).arguments),false,JSON.stringify(extra));
});

test('a current observed pending interaction resolves once without replaying its originating click',async t=>{
  const f=fixture(t),observed=await f.start();
  assert.equal(observed.pendingInteraction.id,interactionId);
  assert.match(observed.observationReceipt,/^obs-/);
  assert.equal((await f.handler(decision())).success,true);
  assert.equal(f.clicks(),1);assert.equal(f.decisions(),1);
  refused(await f.handler(decision()));
  assert.equal(f.clicks(),1);assert.equal(f.decisions(),1);
});

test('pending identity does not replace missing observation or override explicit stale receipt and page guards',async t=>{
  const f=fixture(t,{omitClickObservation:true});await f.start();
  refused(await f.handler(decision()));
  await f.handler(call('snapshot'));
  for(const extra of [
    {interactionId:otherId},{expectedUrl:url+'/other'},{expectedDocumentId:'one:2'},
    {observationReceipt:'obs-00000000-0000-4000-8000-000000000001'},
  ])refused(await f.handler(decision(extra)));
  assert.equal(f.decisions(),0);
  f.tab.pendingInteraction=f.pending(otherId);
  refused(await f.handler(decision()));
  refused(await f.handler(decision({interactionId:otherId})));
  const observed=parsed(await f.handler(call('snapshot')));
  assert.equal(observed.pendingInteraction.id,otherId);
  assert.equal((await f.handler(decision({interactionId:otherId}))).success,true);
  assert.equal(f.clicks(),1);assert.equal(f.decisions(),1);
});

test('pending dialog decisions reserve the current generation and cannot overtake one another',async t=>{
  let start,finish;
  const started=new Promise(resolve=>{start=resolve}),pending=new Promise(resolve=>{finish=resolve});
  const f=fixture(t,{beforeInteraction:async()=>{start();await pending;}});await f.start();
  const first=f.handler(decision());await started;
  refused(await f.handler(decision({decision:'dismiss'})));
  finish();assert.equal((await first).success,true);
  assert.equal(f.clicks(),1);assert.equal(f.decisions(),1);
});

test('live pending state is still checked at dispatch after context admission',async t=>{
  let f;
  f=fixture(t,{beforeInteraction:async()=>{f.tab.pendingInteraction=f.pending(otherId);}});
  await f.start();
  refused(await f.handler(decision()),'BROWSER_INTERACTION_STALE');
  assert.equal(f.clicks(),1);assert.equal(f.decisions(),0);
});
