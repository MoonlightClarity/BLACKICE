import test from 'node:test';
import assert from 'node:assert/strict';
import Ajv from 'ajv';
import { BrowserWorkspace, BROWSER_TOOL, createBrowserToolHandler } from '../lib/browser.mjs';
import { BROWSER_DEPENDENT_ACTIONS, browserActionInputSchema } from '../lib/browser-action-contract.mjs';

const validate=new Ajv({strict:false,allErrors:true}).compile(BROWSER_TOOL.inputSchema);
const owner={taskId:'lifecycle-task',runId:'lifecycle-run',nodeId:'agent'};
const url='https://example.test/form';
const token='obs-00000000-0000-4000-8000-000000000001';
const call=(action,extra={})=>({name:'relay_browser',arguments:{action,browser:'relay',tabId:'one',...extra}});
const parsed=result=>JSON.parse(result.contentItems[0].text);
function fixture(t,perform){
  const calls=[];
  const tabOne={tabId:'one',url,documentId:'one:1',contained:true,owner};
  const status=()=>({available:true,contained:true,activeTab:'one',tabs:[tabOne,
    {tabId:'two',url,documentId:'two:1',contained:true,owner}]});
  const driver={status,perform:async args=>{
    calls.push(args);
    if(args.action==='tabs')return status();
    if(perform)return perform(args,calls);
    return {tabId:args.tabId,url,documentId:args.tabId+':1',
      frames:[{frame:'main',observation:'content-observed',elements:[]}]};
  }};
  const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
  return {calls,browser,tabOne,handler:createBrowserToolHandler({browser,owner}),
    newHandler:()=>createBrowserToolHandler({browser,owner})};
}
function undispatched(result,code='BROWSER_VALIDATION'){
  assert.equal(result.success,false);assert.equal(result.code,code);
  assert.equal(result.actionDispatched,false);assert.equal(result.inputDispatched,false);
}

test('canonical schema accepts explicit destination navigation and rejects closed lifecycle contradictions',()=>{
  const navigation={action:'navigate',browser:'relay',tabId:'one',url};
  assert.equal(validate(navigation),true);
  for(const fields of [{observationReceipt:token},{observationReceipt:token,observationMode:'observed'},
    {observationMode:'initial'},{observationMode:'failed-navigation-recovery'}])
    assert.equal(validate({...navigation,...fields}),true,JSON.stringify(validate.errors));
  for(const fields of [{observationReceipt:''},{observationReceipt:'',observationMode:'observed'},{observationMode:'invented'},{observationMode:'observed'},
    {observationMode:'initial',observationReceipt:token},
    {observationMode:'failed-navigation-recovery',observationReceipt:token}])
    assert.equal(validate({...navigation,...fields}),false);
  assert.equal(validate({action:'click',tabId:'one',ref:'control',observationMode:'failed-navigation-recovery'}),false);
  assert.equal(validate({action:'read',tabId:'one',observationMode:'initial'}),false);
  assert.equal(validate({action:'navigate',url,observationMode:'initial'}),false,'Mutation needs an explicit tab.');
});

test('lifecycle schema retains field and keyboard contracts and direct schema remains backward compatible',()=>{
  const initial={browser:'relay',tabId:'one',observationMode:'initial'};
  assert.equal(validate({action:'fill',ref:'field',text:'',...initial}),true);
  assert.equal(validate({action:'fill',ref:'field',value:'legacy alias',...initial}),true);
  assert.equal(validate({action:'fill',ref:'field',text:'a',value:'b',...initial}),false);
  assert.equal(validate({action:'type',text:'a',...initial}),false);
  assert.equal(validate({action:'type',text:'a',expectedUrl:url,expectedDocumentId:'one:1',...initial}),true);
  assert.equal(validate({action:'press',key:'Ctrl+A',...initial}),true);
  assert.equal(validate({action:'press',key:'Ctrl+A',modifiers:['Shift'],...initial}),false);
  const {oneOf,properties,...rest}=BROWSER_TOOL.inputSchema;
  const {observationMode,...legacyFields}=properties;
  const legacy=new Ajv({strict:false}).compile(browserActionInputSchema({...rest,properties:legacyFields}));
  assert.equal(legacy({action:'navigate',tabId:'one',url}),true);
  assert.equal(legacy({action:'fill',text:''}),true);
  assert.equal(legacy({action:'type',text:'a'}),false,'Legacy keyboard identity checks remain enforced.');
});

test('explicit initial navigation succeeds once and current receipts remain single-use',async t=>{
  const f=fixture(t);
  const first=await f.handler(call('navigate',{url,observationMode:'initial'}));
  assert.equal(first.success,true);
  const observed=parsed(first).observationReceipt;assert.match(observed,/^obs-/);
  assert.equal(f.calls[0].observationMode,undefined);
  assert.equal(f.calls[0].observationReceipt,undefined);
  const before=f.calls.length;
  undispatched(await f.handler(call('navigate',{url,observationMode:'initial'})));
  assert.equal(f.calls.length,before);
  const next=await f.handler(call('navigate',{url,observationReceipt:observed,observationMode:'observed'}));
  assert.equal(next.success,true);
  undispatched(await f.handler(call('navigate',{url,observationReceipt:observed})), 'BROWSER_REOBSERVE_REQUIRED');
  assert.equal((await f.handler(call('navigate',{url}))).success,true,'A new explicit destination needs no old-page receipt.');
  assert(f.calls.every(args=>args.observationMode===undefined&&args.observationReceipt===undefined));
});

test('forged recovery and contradictory modes do not reserve or consume a valid observation',async t=>{
  const f=fixture(t);
  for(const fields of [{observationMode:'failed-navigation-recovery'},{observationMode:'observed',observationReceipt:token},
    {observationMode:'initial',observationReceipt:token},{observationMode:'invented'}])
    undispatched(await f.handler(call('navigate',{url,...fields})));
  assert.equal(f.calls.length,0);
  const first=parsed(await f.handler(call('click',{ref:'first',observationMode:'initial'})));
  const count=f.calls.length;
  undispatched(await f.handler(call('navigate',{url,observationMode:'failed-navigation-recovery'})));
  undispatched(await f.handler(call('click',{ref:'next',observationMode:'initial'})));
  assert.equal(f.calls.length,count);
  assert.equal((await f.handler(call('click',{ref:'next',observationReceipt:first.observationReceipt}))).success,true);
  assert.equal((await f.handler(call('click',{tabId:'two',ref:'independent',observationMode:'initial'}))).success,true);
});

test('failed navigation recovery is limited to an existing confirmed failure and does not bypass other inputs',async t=>{
  const f=fixture(t,async args=>{
    if(args.url==='https://example.test/fail')throw Object.assign(Error('navigation failed'),
      {code:'BROWSER_NAVIGATION_FAILED',actionDispatched:true,inputDispatched:true});
    return {tabId:args.tabId,url,documentId:args.tabId+':1',frames:[{frame:'main',observation:'content-observed',elements:[]}]};
  });
  const failed=await f.handler(call('navigate',{url:'https://example.test/fail',observationMode:'initial'}));
  assert.equal(failed.success,false);assert.equal(failed.code,'BROWSER_NAVIGATION_FAILED');
  const count=f.calls.length;
  undispatched(await f.handler(call('click',{ref:'x',observationMode:'failed-navigation-recovery'})));
  undispatched(await f.handler(call('navigate',{url,observationMode:'initial'})));
  assert.equal(f.calls.length,count);
  const recovered=await f.handler(call('navigate',{url,observationMode:'failed-navigation-recovery'}));
  assert.equal(recovered.success,true);
  assert.match(parsed(recovered).observationReceipt,/^obs-/);
  undispatched(await f.handler(call('navigate',{url,observationMode:'failed-navigation-recovery'})));
});

for(const recoveryMode of ['failed-navigation-recovery',undefined]) {
  test('supplied observation receipt cannot use '+(recoveryMode?'explicit':'legacy')+' failed-navigation recovery exception',async t=>{
    const f=fixture(t,async args=>{
      if(args.url==='https://example.test/fail')throw Object.assign(Error('navigation failed'),
        {code:'BROWSER_NAVIGATION_FAILED',actionDispatched:true,inputDispatched:true});
      return {tabId:args.tabId,url,documentId:args.tabId+':1',frames:[{frame:'main',observation:'content-observed',elements:[]}]};
    });
    const prior=parsed(await f.handler(call('navigate',{url,observationMode:'initial'})));
    const failed=await f.handler(call('navigate',{url:'https://example.test/fail',observationReceipt:prior.observationReceipt}));
    assert.equal(failed.code,'BROWSER_NAVIGATION_FAILED');
    const count=f.calls.length;
    for(const observationMode of ['observed',undefined]) {
      const observation=observationMode?{observationMode}:{};
      for(const observationReceipt of [token,prior.observationReceipt]) {
        const rejected=await f.handler(call('navigate',{url,...observation,observationReceipt}));
        undispatched(rejected,'BROWSER_REOBSERVE_REQUIRED');
        assert.equal(f.calls.length,count,'Invalid supplied receipt must not dispatch or consume the recovery state.');
      }
    }
    const recovery=recoveryMode?{observationMode:recoveryMode}:{};
    assert.equal((await f.handler(call('navigate',{url,...recovery}))).success,true);
    assert.equal(f.calls.length,count+1);
  });
}

test('receipt-free legacy initial and failed-navigation recovery keep their original host compatibility',async t=>{
  const f=fixture(t,async args=>{
    if(args.url==='https://example.test/fail')throw Object.assign(Error('navigation failed'),{code:'BROWSER_NAVIGATION_FAILED',actionDispatched:true});
    return {tabId:args.tabId,url,documentId:args.tabId+':1',frames:[{observation:'content-observed',elements:[]}]};
  });
  assert.equal((await f.handler(call('navigate',{url:'https://example.test/fail'}))).code,'BROWSER_NAVIGATION_FAILED');
  assert.equal((await f.handler(call('navigate',{url}))).success,true);
  assert.equal((await f.handler(call('navigate',{url}))).success,true);
});

test('pre-issued initial actions cannot pass a same-tab reservation while independent tabs remain available',async t=>{
  let release,entered;
  const held=new Promise(resolve=>{release=resolve;});
  const started=new Promise(resolve=>{entered=resolve;});
  t.after(()=>release());
  const f=fixture(t,async args=>{
    if(args.tabId==='one'){entered();await held;}
    return {tabId:args.tabId,url,documentId:args.tabId+':1',frames:[{observation:'content-observed',elements:[]}]};
  });
  const first=f.handler(call('navigate',{url,observationMode:'initial'}));await started;
  undispatched(await f.handler(call('navigate',{url,observationMode:'initial'})));
  assert.equal(f.calls.filter(args=>args.tabId==='one').length,1);
  const independent=f.handler(call('navigate',{tabId:'two',url,observationMode:'initial'}));
  release();assert.equal((await first).success,true);
  assert.equal((await independent).success,true);
});

test('tabs recovers the existing receipt only for the observed current tab across handler recreation',async t=>{
  const f=fixture(t);
  const before=parsed(await f.handler(call('tabs')));
  assert.equal(before.tabs.find(tab=>tab.tabId==='one').observationState,'initial');
  assert(before.tabs.every(tab=>tab.observationReceipt===undefined));
  const first=parsed(await f.handler(call('navigate',{url,observationMode:'initial'})));
  const nextHandler=f.newHandler(),tabs=parsed(await nextHandler(call('tabs')));
  const one=tabs.tabs.find(tab=>tab.tabId==='one'),two=tabs.tabs.find(tab=>tab.tabId==='two');
  assert.equal(one.observationState,'receipt-required');
  assert.match(first.observationReceipt,/^obs-/);
  assert.equal(one.observationReceipt,first.observationReceipt);
  assert.equal(two.observationState,'initial');
  assert.equal(two.observationReceipt,undefined);
  undispatched(await nextHandler(call('navigate',{url,observationMode:'initial'})));
  const snapshot=parsed(await nextHandler(call('snapshot')));
  assert.equal(snapshot.observationReceipt,first.observationReceipt);
  assert.equal((await nextHandler(call('navigate',{url,observationReceipt:snapshot.observationReceipt}))).success,true);
  for(const [key,value] of [['documentId','one:2'],['url',url+'/changed'],['protectedContent',true]]){
    const previous=f.tabOne[key];
    f.tabOne[key]=value;
    const changed=parsed(await nextHandler(call('tabs')));
    assert.equal(changed.tabs.find(tab=>tab.tabId==='one').observationReceipt,undefined,key);
    f.tabOne[key]=previous;
  }
});

test('unknown or protected post-action observations do not acquire a receipt through explicit modes',async t=>{
  const f=fixture(t,async args=>({tabId:args.tabId,url,documentId:args.tabId+':1',protectedContent:true,frames:[]}));
  const first=parsed(await f.handler(call('navigate',{url,observationMode:'initial'})));
  assert.equal(first.observationReceipt,undefined);
  undispatched(await f.handler(call('navigate',{url,observationMode:'initial'})));
  undispatched(await f.handler(call('navigate',{url,observationMode:'failed-navigation-recovery'})));
  undispatched(await f.handler(call('navigate',{url,observationReceipt:token})), 'BROWSER_REOBSERVE_REQUIRED');
  assert.deepEqual(new Set(BROWSER_DEPENDENT_ACTIONS),new Set(['click','fill','select','upload','type','press','interaction','hover','scroll','navigate','back','forward','reload','suspend']));
});

test('upload model contract requires exact target alternatives and only the necessary page binding',()=>{
  const upload={action:'upload',browser:'relay',tabId:'one',paths:['C:\\resume.pdf'],observationMode:'initial'};
  const identity={expectedUrl:url,expectedDocumentId:'one:1'};
  const chooserId='browser_input_00000000-0000-4000-8000-000000000001';
  for(const fields of [{ref:'file-input'},{ref:'file-input',...identity},{chooserId,...identity}])
    assert.equal(validate({...upload,...fields}),true,JSON.stringify(validate.errors));
  for(const fields of [{},{ref:''},{ref:'file-input',chooserId,...identity},{chooserId},
    {ref:'file-input',expectedUrl:url},{ref:'file-input',expectedDocumentId:'one:1'},
    {chooserId,expectedUrl:url},{ref:'file-input',paths:[]},{ref:'file-input',paths:''},
    {ref:'file-input',paths:['']},{ref:'file-input',paths:undefined},
    {ref:'file-input',observationMode:'failed-navigation-recovery'}])
    assert.equal(validate({...upload,...fields}),false,JSON.stringify(fields));
  const observed={...upload,ref:'file-input',observationReceipt:token};delete observed.observationMode;
  assert.equal(validate(observed),true);
});
