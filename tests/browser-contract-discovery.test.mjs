import test from 'node:test';
import assert from 'node:assert/strict';
import Ajv from 'ajv';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {BrowserWorkspace,BROWSER_TOOL,createBrowserToolHandler} from '../lib/browser.mjs';
import {describeBrowserActionContract} from '../lib/browser-action-contract.mjs';
import {TaskExternalContextStore} from '../lib/task-external-context.mjs';
import {readOnlyToolDenial} from '../lib/worker-permissions.mjs';
import {describeHostOperation} from '../lib/operation-descriptors.mjs';

const parse=result=>JSON.parse(result.contentItems[0].text);
const invoke=args=>({name:'relay_browser',arguments:args});
const ajv=new Ajv({strict:false,allErrors:true});
const attached=ajv.compile(BROWSER_TOOL.inputSchema);
const owner={taskId:'contract-discovery',runId:'contract-run',nodeId:'agent'};

test('describe exposes discriminated attached schemas and generated valid examples without a browser',async()=>{
  let dispatched=0,statusReads=0;
  const browser={status:()=>{statusReads++;return {available:false,contained:true};},perform:()=>{dispatched++;throw Error('No browser dispatch expected');}};
  const handler=createBrowserToolHandler({browser,owner});
  const prepared=await handler.describeOperation(invoke({action:'describe',query:'back'}));
  assert.equal(prepared.effect,'observe');
  const listed=await handler(invoke({action:'describe'}));
  assert.equal(listed.success,true);
  assert.deepEqual(parse(listed).actions,BROWSER_TOOL.inputSchema.properties.action.enum);
  for(const action of ['open','navigate','snapshot','read','click','hover','scroll','fill','select','upload','type','press','back','forward','reload','suspend','handoff']){
    const args={action:'describe',query:action};
    assert.equal(attached(args),true,JSON.stringify(attached.errors));
    const described=await handler(invoke(args));
    assert.equal(described.success,true,action);
    assert.equal(described.actionDispatched,false);
    const contract=parse(described),validate=ajv.compile(contract.inputSchema);
    assert.equal(contract.action,action);
    assert(contract.examples.length>0,action+' must have generated examples');
    if (action === 'scroll') {
      assert(contract.examples.some(example => example.ref && example.direction));
      assert(contract.examples.some(example => example.x >= 0 && example.deltaY > 0 && example.observationReceipt));
    }
    for(const example of contract.examples){
      assert.equal(validate(example),true,action+': '+JSON.stringify({example,errors:validate.errors}));
      assert.equal(attached(example),true,action+': '+JSON.stringify(attached.errors));
    }
  }
  assert.equal(statusReads,0,'Valid target-free schema discovery and operation preparation do not inspect the browser');
  for(const args of [{action:'describe',query:'invented'},{action:'describe',query:'back',tabId:'one'}]){
    const before=statusReads;
    assert.equal(attached(args),false);
    const rejected=await handler(invoke(args));
    assert.equal(rejected.success,false);
    assert.equal(rejected.code,'BROWSER_VALIDATION');
    assert.equal(rejected.actionDispatched,false);
    assert.equal(statusReads,before+(args.tabId?1:0),'Only an explicit target needs trusted reservation metadata');
  }
  assert.equal(dispatched,0);
  assert.equal(readOnlyToolDenial(invoke({action:'describe',query:'back'}),false),null);
  const operation=await describeHostOperation(invoke({action:'describe',query:'back'}));
  assert.equal(operation.effect,'observe');
});

test('describe rejects an explicit reserved tab before malformed arguments or operation preparation',async()=>{
  let dispatched=0,observed=0,statusReads=0;
  const privateTitle='Reserved conversation contents';
  const browser={
    status:()=>{statusReads++;return {available:false,tabs:[{tabId:'chat',purpose:'chat-mode',title:privateTitle}]};},
    perform:()=>{dispatched++;assert.fail('Describe cannot dispatch browser input');},
    observeOperation:()=>{observed++;assert.fail('Describe cannot inspect a page');},
  };
  const handler=createBrowserToolHandler({browser,owner});
  for(const args of [
    {action:'describe',tabId:'chat',query:'back'},
    {action:'describe',tabId:'chat',query:'invented',source:'user'},
  ]){
    const rejected=await handler(invoke(args));
    assert.equal(rejected.success,false);
    assert.equal(rejected.code,'BROWSER_HUMAN_CHAT_RESERVED');
    assert.equal(rejected.actionDispatched,false);
    assert.doesNotMatch(JSON.stringify(rejected),new RegExp(privateTitle));
    await assert.rejects(handler.describeOperation(invoke(args)),{
      code:'BROWSER_HUMAN_CHAT_RESERVED',actionDispatched:false,inputDispatched:false,
    });
  }
  assert.equal(statusReads,4);
  assert.equal(dispatched,0);
  assert.equal(observed,0);
});

test('snapshot alone advertises the structural view in the attached and discovered contracts',()=>{
  for(const action of ['snapshot','read','tabs','screenshot','back','click']){
    const contract=describeBrowserActionContract(BROWSER_TOOL.inputSchema,action);
    const validate=ajv.compile(contract.inputSchema);
    const args={action,browser:'relay',tabId:'one'};
    if(action==='back')args.observationReceipt='obs-current';
    if(action==='click')args.ref='current-control';
    assert.equal(validate(args),true,action);
    assert.equal(Object.hasOwn(contract.inputSchema.properties,'view'),action==='snapshot',action);
    for(const schema of [validate,attached]){
      assert.equal(schema({...args,view:'structure'}),action==='snapshot',action);
      assert.equal(schema({...args,view:'unknown'}),false,action);
    }
  }
});

test('published history navigation rejects unsupported identities while publishing a receipt route',()=>{
  for(const action of ['back','forward','reload','suspend']){
    const contract=describeBrowserActionContract(BROWSER_TOOL.inputSchema,action);
    const validate=ajv.compile(contract.inputSchema);
    const args={action,browser:'relay',tabId:'one',observationReceipt:'obs-00000000-0000-4000-8000-000000000001'};
    assert.equal(validate(args),true,JSON.stringify(validate.errors));
    assert.equal(attached(args),true,JSON.stringify(attached.errors));
    for(const field of ['expectedUrl','expectedDocumentId']){
      const invalid={...args,[field]:field==='expectedUrl'?'https://example.com/':'one:1'};
      assert.equal(validate(invalid),false,action+': '+field);
      assert.equal(attached(invalid),false,action+': '+field);
    }
  }
});

for(const archived of [false,true])test('published open, ref click, '+(archived?'archived':'inline')+' observation, back and close use one envelope',async t=>{
  const dataDir=await mkdtemp(path.join(tmpdir(),'blackice-browser-contract-'));
  t.after(()=>rm(dataDir,{recursive:true,force:true}));
  const store=new TaskExternalContextStore({dataDir,taskId:owner.taskId,thresholdBytes:1000});
  const calls=[];
  let alive=false,url='https://example.com/',documentId='one:1';
  const page=(large=false)=>({browser:'relay',tabId:'one',url,documentId,
    frames:[{frame:'main',observation:'content-observed',text:large?'Example domain text. '.repeat(1000):'Example domain',
      elements:[{ref:'link-current',role:'link',tag:'a',name:'Learn more'}]}]});
  const status=()=>({available:true,contained:true,activeTab:alive?'one':null,
    tabs:alive?[{tabId:'one',url,documentId,contained:true,owner}]:[]});
  const driver={status,perform:async args=>{
    calls.push(args);
    if(args.action==='tabs')return status();
    if(args.action==='open'){alive=true;return page();}
    if(args.action==='click'){url='https://www.iana.org/help/example-domains';documentId='one:2';return page();}
    if(args.action==='snapshot')return page(archived);
    if(args.action==='back'){url='https://example.com/';documentId='one:3';return page();}
    if(args.action==='close'){alive=false;return status();} // Native close returns savedStatus(), not a removed tab.
    throw Error('Unexpected action '+args.action);
  }};
  const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
  const handler=createBrowserToolHandler({browser,owner});
  const run=async args=>{
    assert.equal(attached(args),true,JSON.stringify({args,errors:attached.errors}));
    const result=await handler(invoke(args));
    assert.equal(result.success,true,JSON.stringify(result));
    return result;
  };
  const opened=parse(await run({action:'open',browser:'relay',url:'https://example.com/'}));
  await run({action:'click',browser:'relay',tabId:opened.tabId,ref:opened.frames[0].elements[0].ref});
  const snapshotArgs={action:'snapshot',browser:'relay',tabId:opened.tabId};
  const original=await run(snapshotArgs);
  const observation=parse(await store.archiveResult(invoke(snapshotArgs),original));
  assert.equal(observation.externalContext===true,archived);
  for(const key of ['tabId','url','documentId','observationReceipt'])assert.equal(observation[key],parse(original)[key],key);
  assert.match(observation.observationReceipt,/^obs-/);
  const count=calls.length;
  const rejected=await handler(invoke({action:'back',browser:'relay',tabId:observation.tabId,
    observationReceipt:observation.observationReceipt,expectedUrl:observation.url,expectedDocumentId:observation.documentId}));
  assert.equal(rejected.success,false);
  assert.equal(rejected.actionDispatched,false);
  assert.equal(calls.length,count,'Invalid history fields never dispatch and do not consume the usable receipt');
  const returned=parse(await run({action:'back',browser:'relay',tabId:observation.tabId,observationReceipt:observation.observationReceipt}));
  assert.equal(returned.url,'https://example.com/');
  assert.notEqual(returned.documentId,observation.documentId);
  await run({action:'close',browser:'relay',tabId:returned.tabId});
  assert.equal(parse(await run({action:'tabs',browser:'relay'})).tabs.length,0);
  assert.deepEqual(calls.map(x=>x.action),['open','click','snapshot','back','close','tabs']);
});

test('an archived observation without retained controls still preserves top-level identity and receipt',async t=>{
  const dataDir=await mkdtemp(path.join(tmpdir(),'blackice-browser-envelope-'));
  t.after(()=>rm(dataDir,{recursive:true,force:true}));
  const store=new TaskExternalContextStore({dataDir,taskId:'empty-controls',thresholdBytes:500});
  const page={browser:'relay',tabId:'one',documentId:'one:2',url:'https://example.com/',
    observationReceipt:'obs-00000000-0000-4000-8000-000000000001',
    frames:[{frame:'main',observation:'content-observed',text:'Plain document. '.repeat(1000),elements:[]}]};
  const result={success:true,contentItems:[{type:'inputText',text:JSON.stringify(page)}]};
  const view=parse(await store.archiveResult(invoke({action:'snapshot',browser:'relay',tabId:'one'}),result));
  assert.equal(view.externalContext,true);
  assert.equal(view.browserObservation,undefined,'No control projection is manufactured');
  for(const key of ['browser','tabId','url','documentId','observationReceipt'])assert.equal(view[key],page[key],key);
});

test('handoff publishes exact page identity, retains ownership and does not consume a mutation receipt',async t=>{
  let handoffs=0;
  const url='https://example.test/form',documentId='one:1';
  const page=()=>({browser:'relay',tabId:'one',url,documentId,
    frames:[{frame:'main',observation:'content-observed',elements:[{ref:'field',name:'Name',tag:'input'}]}]});
  const status=()=>({available:true,contained:true,activeTab:'one',tabs:[{tabId:'one',url,documentId,contained:true,owner}]});
  const driver={status,perform:async args=>{
    if(args.action==='handoff'){
      assert.equal(args.expectedUrl,url);
      assert.equal(args.expectedDocumentId,documentId);
      handoffs++;
      return {tabId:'one',url,documentId,handoff:{status:'attached',surface:'browser-workspace',
        windowVisible:true,ownershipRetained:true,returnTo:'Chat workspace'}};
    }
    return page();
  }};
  const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
  const handler=createBrowserToolHandler({browser,owner});
  const first=await handler(invoke({action:'fill',browser:'relay',tabId:'one',ref:'field',text:'Unsent work'}));
  assert.equal(first.success,true);
  const observationReceipt=parse(first).observationReceipt;
  assert.match(observationReceipt,/^obs-/);
  const args={action:'handoff',browser:'relay',tabId:'one',expectedUrl:url,expectedDocumentId:documentId};
  assert.equal(attached(args),true,JSON.stringify(attached.errors));
  for(const invalid of [
    {action:'handoff',tabId:'one'}, {...args,expectedUrl:undefined}, {...args,expectedDocumentId:undefined},
    {...args,observationReceipt}, {...args,query:'irrelevant'},
  ]){
    const compact=Object.fromEntries(Object.entries(invalid).filter(([,value])=>value!==undefined));
    assert.equal(attached(compact),false);
    const rejected=await handler(invoke(compact));
    assert.equal(rejected.success,false);
    assert.equal(rejected.actionDispatched,false);
  }
  assert.equal(handoffs,0,'Invalid handoffs never reach the display callback');
  const handed=await handler(invoke(args));
  assert.equal(handed.success,true,JSON.stringify(handed));
  assert.equal(parse(handed).handoff.status,'attached');
  assert.equal(parse(handed).documentId,documentId);
  assert.equal(handoffs,1);
  assert.deepEqual(status().tabs[0].owner,owner);
  const continued=await handler(invoke({action:'back',browser:'relay',tabId:'one',observationReceipt}));
  assert.equal(continued.success,true,'Showing the page did not consume the current mutation receipt');
  assert.equal(readOnlyToolDenial(invoke(args),false),null);
  assert.equal((await describeHostOperation(invoke(args))).effect,'control');
});

test('discovery limits snapshot and interaction to their accepted fields and demonstrates native dialog decisions',()=>{
  const snapshot=describeBrowserActionContract(BROWSER_TOOL.inputSchema,'snapshot');
  assert.deepEqual(Object.keys(snapshot.inputSchema.properties).sort(),['action','browser','expectedDocumentId','expectedUrl','locator','query','scope','tabId','url','view'].sort());
  const dialog=describeBrowserActionContract(BROWSER_TOOL.inputSchema,'interaction'),validate=ajv.compile(dialog.inputSchema);
  assert.equal(dialog.inputSchema.properties.recordingId,undefined);
  assert.equal(dialog.inputSchema.properties.destinationOwnerKey,undefined);
  assert.deepEqual(new Set(dialog.examples.map(example=>example.decision)),new Set(['accept','dismiss','acknowledge']));
  assert.ok(dialog.examples.some(example=>example.decision==='accept'&&example.promptText));
  for(const example of dialog.examples){
    assert.equal(validate(example),true,JSON.stringify(validate.errors));
    assert.equal(attached(example),true,JSON.stringify(attached.errors));
    const {interactionId:missing,...invalid}=example;assert.equal(validate(invalid),false);
    if(example.decision!=='accept')assert.equal(validate({...example,promptText:'ignored'}),false);
  }
});
