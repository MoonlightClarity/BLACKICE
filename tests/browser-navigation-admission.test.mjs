import test from 'node:test';
import assert from 'node:assert/strict';
import Ajv from 'ajv';
import {BrowserWorkspace,BROWSER_TOOL,createBrowserToolHandler} from '../lib/browser.mjs';
import {BROWSER_DEPENDENT_ACTIONS} from '../lib/browser-action-contract.mjs';

const owner={taskId:'navigation-task',runId:'navigation-run',nodeId:'agent'};
const startUrl='https://example.test/form',nextUrl='https://example.test/next';
const parsed=result=>JSON.parse(result.contentItems[0].text);
const args=(action,extra={})=>({action,browser:'relay',tabId:'one',...extra});
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve}};
function fixture(t,{unsettledNavigation=false,unsettledFill=false,holdFill=null}={}) {
  const calls=[];
  const tab={tabId:'one',url:startUrl,documentId:'one:1',contained:true,owner};
  const page=()=>({tabId:tab.tabId,url:tab.url,documentId:tab.documentId,
    frames:[{observation:'content-observed',elements:[{ref:'field',tag:'input'}]}]});
  const driver={
    status:()=>({available:true,contained:true,activeTab:'one',tabs:[tab]}),
    async perform(request) {
      calls.push({...request});
      if(request.action==='fill'&&holdFill){holdFill.entered.resolve();await holdFill.release.promise;}
      if(request.action==='navigate'){tab.url=request.url;tab.documentId='one:'+calls.length;}
      return {...page(),...(['fill','navigate','click','hover','press'].includes(request.action)
        ?{actionDispatched:true,inputDispatched:true}:{}),
        ...(request.action==='navigate'&&unsettledNavigation||request.action==='fill'&&unsettledFill
          ?{navigationUnsettled:true}:{}),
      };
    }
  };
  const browser=new BrowserWorkspace({driver});
  t.after(async()=>{holdFill?.release.resolve();await browser.close();});
  const handler=createBrowserToolHandler({browser,owner});
  return {calls,tab,browser,call:request=>handler({name:'relay_browser',arguments:request})};
}
const rejected=(result,code)=>{
  assert.equal(result.success,false);
  assert.equal(result.code,code);
  assert.equal(result.actionDispatched,false);
  assert.equal(result.inputDispatched,false);
};

test('canonical schema admits explicit destination navigation without a previous-page token',()=>{
  const validate=new Ajv({strict:false,allErrors:true}).compile(BROWSER_TOOL.inputSchema);
  assert.equal(validate(args('navigate',{url:nextUrl})),true,JSON.stringify(validate.errors));
  assert.equal(validate({action:'navigate',browser:'relay',url:nextUrl}),false);
  assert.equal(validate(args('navigate',{url:nextUrl,observationMode:'observed'})),false);
  assert.equal(validate(args('navigate',{url:nextUrl,observationMode:'initial',observationReceipt:'obs-stale'})),false);
  assert(BROWSER_DEPENDENT_ACTIONS.includes('navigate'),'navigation still reserves and invalidates same-tab observations');
});

test('explicit destination navigation after form input needs no redundant observation call',async t=>{
  const f=fixture(t);
  const first=await f.call(args('fill',{ref:'field',text:'value'}));
  const oldReceipt=parsed(first).observationReceipt;
  const result=await f.call(args('navigate',{url:nextUrl}));
  assert.equal(result.success,true);
  assert.equal(result.inputDispatched,true);
  assert.equal(parsed(result).url,nextUrl);
  assert.notEqual(parsed(result).observationReceipt,oldReceipt);
  assert.deepEqual(f.calls.map(call=>call.action),['fill','navigate']);
  rejected(await f.call(args('press',{key:'Enter',observationReceipt:oldReceipt})),'BROWSER_REOBSERVE_REQUIRED');
  assert.equal(f.calls.length,2,'the old document never authorizes input on the destination');
});

test('an unusable old observation cannot block an explicit independent destination',async t=>{
  const f=fixture(t,{unsettledFill:true});
  const first=await f.call(args('fill',{ref:'field',text:'value'}));
  assert.equal(parsed(first).observationReceipt,undefined);
  rejected(await f.call(args('click',{ref:'field'})),'BROWSER_REOBSERVE_REQUIRED');
  assert.equal((await f.call(args('navigate',{url:nextUrl}))).success,true);
  assert.deepEqual(f.calls.map(call=>call.action),['fill','navigate']);
});

test('an unsettled navigation result still blocks DOM input until a real fresh observation',async t=>{
  const f=fixture(t,{unsettledNavigation:true});
  await f.call(args('fill',{ref:'field',text:'value'}));
  const result=await f.call(args('navigate',{url:nextUrl}));
  assert.equal(result.success,true);
  assert.equal(parsed(result).observationReceipt,undefined);
  rejected(await f.call(args('click',{ref:'field'})),'BROWSER_REOBSERVE_REQUIRED');
  const fresh=await f.call(args('snapshot'));
  assert.match(parsed(fresh).observationReceipt,/^obs-/);
  assert.equal((await f.call(args('click',{ref:'field'}))).success,true);
  assert.deepEqual(f.calls.map(call=>call.action),['fill','navigate','snapshot','click']);
});

test('explicit navigation cannot overtake a physically pending same-tab input',async t=>{
  const holdFill={entered:deferred(),release:deferred()};
  const f=fixture(t,{holdFill});
  const first=f.call(args('fill',{ref:'field',text:'value'}));
  await holdFill.entered.promise;
  rejected(await f.call(args('navigate',{url:nextUrl})),'BROWSER_REOBSERVE_REQUIRED');
  assert.deepEqual(f.calls.map(call=>call.action),['fill']);
  holdFill.release.resolve();
  assert.equal((await first).success,true);
  assert.equal((await f.call(args('navigate',{url:nextUrl}))).success,true);
  assert.deepEqual(f.calls.map(call=>call.action),['fill','navigate']);
});

test('explicit stale receipts and false lifecycle claims remain refusals',async t=>{
  const f=fixture(t);
  await f.call(args('fill',{ref:'field',text:'value'}));
  rejected(await f.call(args('navigate',{url:nextUrl,observationReceipt:'obs-stale'})),'BROWSER_REOBSERVE_REQUIRED');
  rejected(await f.call(args('navigate',{url:nextUrl,observationMode:'initial'})),'BROWSER_VALIDATION');
  rejected(await f.call(args('navigate',{url:nextUrl,observationMode:'failed-navigation-recovery'})),'BROWSER_VALIDATION');
  assert.equal(f.calls.length,1);
});

test('destination navigation preserves task ownership admission',async t=>{
  const f=fixture(t);
  await f.call(args('fill',{ref:'field',text:'value'}));
  f.tab.owner={...owner,taskId:'another-task'};
  const result=await f.call(args('navigate',{url:nextUrl}));
  assert.equal(result.success,false);
  assert.equal(result.code,'BROWSER_TAB_OWNERSHIP');
  assert.equal(result.actionDispatched,false);
  assert.equal(f.calls.length,1);
});

for(const action of ['click','hover'])for(const ref of ['', ' ', null, 7]) {
  test(action+' malformed ref '+JSON.stringify(ref)+' fails pure validation without consuming observation',async t=>{
    const f=fixture(t);
    const first=await f.call(args('fill',{ref:'field',text:'value'}));
    const receipt=parsed(first).observationReceipt;
    rejected(await f.call(args(action,{ref})),'BROWSER_VALIDATION');
    assert.equal(f.calls.length,1);
    assert.equal((await f.call(args('press',{key:'Enter',observationReceipt:receipt}))).success,true);
    assert.equal(f.calls.length,2);
  });
}

test('missing pointer coordinates fail validation while a complete observed coordinate target remains usable',async t=>{
  const f=fixture(t);
  const first=await f.call(args('fill',{ref:'field',text:'value'}));
  const receipt=parsed(first).observationReceipt;
  rejected(await f.call(args('click')),'BROWSER_VALIDATION');
  assert.equal(f.calls.length,1);
  const click=await f.call(args('click',{x:12,y:24,expectedUrl:startUrl,
    expectedDocumentId:'one:1',observationReceipt:receipt}));
  assert.equal(click.success,true);
  assert.equal(f.calls.length,2);
});
