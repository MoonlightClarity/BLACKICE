import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {requestBrowserHandoff} from '../desktop/browser-handoff.mjs';

function fixture() {
  const driver=new EventEmitter(),contents=new EventEmitter(),host=new EventEmitter();
  Object.assign(contents,{isDestroyed:()=>false});
  Object.assign(host,{isDestroyed:()=>false,isVisible:()=>true,isMinimized:()=>false,
    focus(){assert.fail('Handoff must not take OS focus.');},show(){assert.fail('Handoff must not open an OS window.');}});
  const tab={id:'owned-tab',url:'https://fixture.test/form',documentId:'doc-1',
    owner:{taskId:'task',nodeId:'agent',runId:'run'},window:{liveSurface:true,webContents:contents,isDestroyed:()=>false}};
  let surface={attached:false,tabId:null},sent=[];
  Object.assign(driver,{tabs:new Map([[tab.id,tab]]),surface:{status:()=>surface},
    tabURL:page=>page.url,async savedStatus(){return surface;},
    assertInputDocument(page,args){if(page.url!==args.expectedUrl || page.documentId!==args.expectedDocumentId)
      throw Object.assign(new Error('Page identity changed.'),{code:'BROWSER_INPUT_DOCUMENT_CHANGED'});}});
  host.webContents={isDestroyed:()=>false,send(channel,id){sent.push({channel,id});}};
  const args={action:'handoff',tabId:tab.id,expectedUrl:tab.url,expectedDocumentId:tab.documentId};
  return {driver,host,tab,args,contents,sent,
    attach(id=tab.id){surface={attached:true,tabId:id};driver.emit('changed');},
    hide(){surface={attached:false,tabId:null};driver.emit('changed');},
    request(options={}){return requestBrowserHandoff({driver,host,tab,args,timeoutMs:100,...options});}};
}

test('handoff opens the exact existing view and preserves ownership without OS focus',async()=>{
  const f=fixture(),owner=structuredClone(f.tab.owner),state={unsaved:'draft',session:'synthetic'};
  f.contents.state=state;
  const pending=f.request();assert.deepEqual(f.sent,[{channel:'relay:browser-handoff',id:'owned-tab'}]);
  f.attach();const result=await pending;
  assert.equal(result.handoff.status,'attached');assert.equal(result.handoff.windowVisible,true);
  assert.equal(result.handoff.ownershipRetained,true);assert.equal(result.documentId,'doc-1');
  assert.equal(f.tab.window.webContents,f.contents);assert.deepEqual(f.tab.owner,owner);
  f.hide();assert.equal(f.contents.state,state);assert.equal(f.driver.listenerCount('changed'),0);
});
test('handoff waits for persistence and rechecks attachment rather than claiming an early change event',async()=>{
  const f=fixture();let finish;f.driver.savedStatus=()=>new Promise(resolve=>{finish=resolve;});
  let returned=false;const pending=f.request().then(value=>{returned=true;return value;});
  f.attach();await Promise.resolve();assert.equal(returned,false);finish();
  assert.equal((await pending).handoff.status,'attached');
});
test('handoff rejects unavailable or stale views before asking the renderer to change workspaces',async()=>{
  for(const change of [f=>{f.tab.pendingURL='https://fixture.test/other';},
    f=>{f.tab.window.liveSurface=false;},f=>{f.host.isDestroyed=()=>true;},
    f=>{f.args.expectedDocumentId='obsolete';}]) {
    const f=fixture();change(f);
    await assert.rejects(f.request(),e=>e.actionDispatched===false && e.inputDispatched===false);
    assert.deepEqual(f.sent,[]);
  }
});
test('handoff failure after dispatch remains explicit and never certifies website input',async()=>{
  const f=fixture();const pending=f.request({timeoutMs:15});
  f.attach('another-tab');
  await assert.rejects(pending,{code:'BROWSER_HANDOFF_NOT_CONFIRMED',actionDispatched:true,inputDispatched:false});
  assert.equal(f.driver.listenerCount('changed'),0);
  const g=fixture(),controller=new AbortController(),cancelled=g.request({signal:controller.signal});
  controller.abort();await assert.rejects(cancelled,{code:'ABORT_ERR',actionDispatched:true,inputDispatched:false});
});
test('a replaced document and a failed save cannot produce successful handoff receipts',async()=>{
  const f=fixture(),pending=f.request();f.tab.documentId='doc-2';f.attach();
  await assert.rejects(pending,{code:'BROWSER_INPUT_DOCUMENT_CHANGED',actionDispatched:true,inputDispatched:false});
  const g=fixture(),failure=new Error('Browser state could not be saved.');
  g.driver.savedStatus=async()=>{throw failure;};const saving=g.request();g.attach();
  await assert.rejects(saving,e=>e.code==='BROWSER_HANDOFF_FAILED' && e.cause===failure);
});
test('a newer handoff supersedes the older pending request and a hidden host is reported truthfully',async()=>{
  const f=fixture(),first=f.request();const rejected=assert.rejects(first,{code:'BROWSER_HANDOFF_SUPERSEDED'});
  f.host.isVisible=()=>false;const second=f.request();f.attach();await rejected;
  const result=await second;assert.equal(result.handoff.windowVisible,false);assert.equal(f.sent.length,2);
});
test('two different conversations can hand off simultaneously without superseding each other',async()=>{
  const first=fixture(),second=fixture();
  second.tab.id='linkedin-tab';second.tab.owner.taskId='linkedin';
  second.args.tabId='linkedin-tab';
  first.driver.tabs.set(second.tab.id,second.tab);
  const pendingFirst=first.request({timeoutMs:250});
  const pendingSecond=second.request({driver:first.driver,surface:second.driver.surface,timeoutMs:250});
  first.attach();
  second.attach();first.driver.emit('changed');
  const [one,two]=await Promise.all([pendingFirst,pendingSecond]);
  assert.equal(one.tabId,'owned-tab');
  assert.equal(two.tabId,'linkedin-tab');
  assert.equal(first.driver.listenerCount('changed'),0);
  assert.equal(first.sent.length,1);assert.equal(second.sent.length,1);
});
