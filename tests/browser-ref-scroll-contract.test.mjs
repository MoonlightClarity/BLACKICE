import test from 'node:test';
import assert from 'node:assert/strict';
import Ajv from 'ajv';
import {BrowserWorkspace,BROWSER_TOOL,createBrowserToolHandler} from '../lib/browser.mjs';

const owner={taskId:'ref-scroll-task',runId:'ref-scroll-run',nodeId:'agent'};
const url='https://example.test/scroll',documentId='one:1';
const call=(action,extra={})=>({name:'relay_browser',arguments:{action,browser:'relay',tabId:'one',...extra}});
const parse=result=>JSON.parse(result.contentItems[0].text);
const validate=new Ajv({strict:false}).compile(BROWSER_TOOL.inputSchema);
function fixture(t,{beforeScroll}={}){
  let generation=0,inputs=0;
  const tab={tabId:'one',url,documentId,contained:true,owner};
  const page=()=>({tabId:'one',url,documentId,frames:[{frame:'main',observation:'content-observed',
    elements:[{ref:'region-'+generation,tag:'div',role:'region',name:'Scroll region'}]}]});
  const driver={status:()=>({available:true,contained:true,activeTab:'one',tabs:[tab]}),perform:async args=>{
    if(args.action==='scroll'){
      if(args.expectedUrl!==undefined&&args.expectedUrl!==url||args.expectedDocumentId!==undefined&&args.expectedDocumentId!==documentId)
        throw Object.assign(Error('Observed page changed'),{code:'BROWSER_INPUT_DOCUMENT_CHANGED',actionDispatched:false,inputDispatched:false});
      await beforeScroll?.(args);
      inputs++;generation++;
    }else if(args.action==='click'){inputs++;generation++;}
    return page();
  }};
  const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
  const handler=createBrowserToolHandler({browser,owner});
  return {handler,page,inputs:()=>inputs,start:async()=>parse(await handler(call('click',{ref:'start',observationMode:'initial'})))};
}
function refused(result,code='BROWSER_REOBSERVE_REQUIRED'){
  assert.equal(result.success,false);
  assert.equal(result.code,code);
  assert.equal(result.actionDispatched,false);
  assert.equal(result.inputDispatched,false);
}

test('native schema accepts bound ref scroll while other scroll forms keep their receipt requirement',()=>{
  assert.equal(validate({action:'scroll',tabId:'one',ref:'region-1',direction:'down',amount:700}),true,JSON.stringify(validate.errors));
  assert.equal(validate({action:'scroll',tabId:'one',ref:'region-1',expectedUrl:url,expectedDocumentId:documentId,direction:'down'}),true);
  for(const args of [
    {action:'scroll',tabId:'one',direction:'down'},
    {action:'scroll',browser:'relay',tabId:'one',x:20,y:30,deltaX:0,deltaY:100,expectedUrl:url,expectedDocumentId:documentId},
    {action:'scroll',tabId:'one',ref:'region-1',x:20,y:30,deltaX:0,deltaY:100},
  ])assert.equal(validate(args),false,JSON.stringify(args));
});

test('fresh observed scroll ref dispatches once and the previous generation cannot be reused',async t=>{
  const f=fixture(t);await f.start();
  const observed=parse(await f.handler(call('snapshot')));
  const ref=observed.frames[0].elements[0].ref;
  const result=await f.handler(call('scroll',{ref,direction:'down',amount:700,expectedUrl:url,expectedDocumentId:documentId}));
  assert.equal(result.success,true);
  assert.equal(f.inputs(),2);
  const after=parse(result);assert.notEqual(after.observationReceipt,observed.observationReceipt);
  refused(await f.handler(call('scroll',{ref,direction:'down'})));
  assert.equal(f.inputs(),2);
});

test('unknown refs, explicit stale receipts, page scroll and wheel input do not borrow a current observation',async t=>{
  const f=fixture(t);await f.start();
  for(const args of [
    {ref:'unknown-region',direction:'down'},
    {ref:'region-1',direction:'down',observationReceipt:'obs-00000000-0000-4000-8000-000000000001'},
    {direction:'down',amount:700},
    {x:20,y:30,deltaX:0,deltaY:100,expectedUrl:url,expectedDocumentId:documentId},
  ])refused(await f.handler(call('scroll',args)));
  assert.equal(f.inputs(),1);
  assert.equal((await f.handler(call('scroll',{ref:'region-1',direction:'down'}))).success,true);
});

test('ref-based scroll preserves independent native page-identity rejection',async t=>{
  const f=fixture(t);await f.start();
  refused(await f.handler(call('scroll',{ref:'region-1',direction:'down',expectedUrl:url+'/other',expectedDocumentId:documentId})),'BROWSER_INPUT_DOCUMENT_CHANGED');
  assert.equal(f.inputs(),1);
});

test('fresh ref cannot overtake an unfinished scroll',async t=>{
  let start,finish;
  const started=new Promise(resolve=>{start=resolve}),pending=new Promise(resolve=>{finish=resolve});
  const f=fixture(t,{beforeScroll:async()=>{start();await pending;}});
  await f.start();
  const first=f.handler(call('scroll',{ref:'region-1',direction:'down'}));
  await started;
  refused(await f.handler(call('scroll',{ref:'region-1',direction:'down'})));
  finish();
  assert.equal((await first).success,true);
  assert.equal(f.inputs(),2);
});
