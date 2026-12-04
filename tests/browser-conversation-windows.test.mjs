import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { BrowserSurfaceHost } from '../desktop/browser-surface.mjs';
import { ConversationBrowserWindows } from '../desktop/conversation-browser-windows.mjs';

const bounds = { x: 0, y: 120, width: 700, height: 500 };
let nextContentsId = 1;
class TestWindow extends EventEmitter {
  constructor(options) {
    super();this.options=options;this.destroyed=false;this.visible=false;this.focused=false;
    const contents=this.webContents=new EventEmitter();
    contents.id=nextContentsId++;contents.url='';contents.getURL=()=>contents.url;
    contents.isDestroyed=()=>this.destroyed;contents.sent=[];
    contents.send=(channel,...args)=>contents.sent.push([channel,...args]);
    contents.setWindowOpenHandler=handler=>{contents.openHandler=handler;};
  }
  removeMenu(){}
  loadURL(url){this.webContents.url=url;return Promise.resolve();}
  isDestroyed(){return this.destroyed;}
  isVisible(){return this.visible;}
  getContentSize(){return [1180,800];}
  show(){this.visible=true;}
  focus(){this.focused=true;}
  destroy(){this.emit('close');this.destroyed=true;this.webContents=null;this.emit('closed');}
}
function createFixture(){
  const driver=new EventEmitter();driver.tabs=new Map();driver.ownerActiveTabs=new Map();
  driver.folders=new Map([['job',{kind:'task',taskId:'job',name:'Job Search'}],['linked',{kind:'task',taskId:'linked',name:'LinkedIn'}]]);
  driver.activeTab='personal';driver.surfaces=new Set();driver.actions=[];driver.persist=()=>{};
  const make=(id,taskId)=>{
    const tab={id,owner:{taskId,runId:taskId+'-run',nodeId:'conversation',conversationId:taskId},
      title:taskId+' tab',url:'https://example.test/'+id,window:{
        isDestroyed:()=>false,liveSurface:true,
        attach:()=>{},hide:()=>{},focus:()=>{},position:()=>{},
      }};
    driver.tabs.set(id,tab);return tab;
  };
  make('job-1','job');make('linked-1','linked');
  driver.status=()=>({ tabs:[...driver.tabs.values()].map(tab=>({
    tabId:tab.id,owner:tab.owner,title:tab.title,url:tab.url,
    documentId:'doc-'+tab.id,canGoBack:false,canGoForward:false,suspended:false,
  })) });
  driver.tab=id=>{const tab=driver.tabs.get(id);if(!tab)throw Error('Missing tab');return tab;};
  driver.setHumanSurface=async()=>{};driver.activate=async()=>{};driver.savedStatus=async()=>driver.status();
  driver.claimSurface=(tab,claimant)=>{
    for(const surface of driver.surfaces)if(surface!==claimant&&(surface.current===tab||surface.pending===tab))surface.hide();
  };
  driver.createConversationSurface=taskId=>{
    const surface=new BrowserSurfaceHost(driver,{ownerTaskId:taskId});
    driver.surfaces.add(surface);return surface;
  };
  driver.releaseConversationSurface=surface=>{surface.hide();driver.surfaces.delete(surface);};
  driver.newTab=(url,{owner})=>{
    const tab=make('new-'+(driver.tabs.size+1),owner.taskId);tab.url=url;tab.owner={...owner};
    driver.emit('changed');return tab;
  };
  driver.perform=async(args,{owner})=>{
    const tab=driver.tab(args.tabId);
    assert.equal(tab.owner.taskId,owner.taskId);
    driver.actions.push([args.action,args.tabId]);
    if(args.action==='close')driver.tabs.delete(tab.id);
    else if(args.action==='navigate')tab.url=args.url;
    driver.emit('changed');
    return driver.status();
  };
  const manager=new ConversationBrowserWindows({
    driver,BrowserWindow:TestWindow,origin:'http://127.0.0.1:53151',
    preload:'fake-preload.cjs',
  });
  return {driver,manager};
}
test('a saved chat with zero browser pages opens in one click and reuses its window and tab',async()=>{
  const {driver,manager}=createFixture();
  driver.tabs.delete('job-1');
  const owner={taskId:'job',conversationId:'job',runId:'job-run',nodeId:'conversation',label:'Job Search'};
  assert.equal(manager.byTask.size,0);
  const first=await manager.showForConversation(owner);
  const record=manager.byTask.get('job');
  assert.equal(first.opened,true);
  assert.equal(first.windowCount,1);
  assert.equal(record.title,'Job Search');
  assert.equal(record.window.visible,true);
  assert.equal(record.window.focused,true);
  assert.equal(driver.tabs.get(first.tabId).url,'about:blank');
  assert.equal(driver.tabs.get(first.tabId).owner.taskId,'job');
  assert.equal(manager.status(record).activeTab,first.tabId);
  assert.equal(driver.activeTab,'personal');
  const second=await manager.showForConversation(owner);
  assert.equal(second.tabId,first.tabId);
  assert.equal(driver.tabs.size,2,'reopening a chat does not create a second blank tab');
  const other=await manager.showForConversation({taskId:'linked',conversationId:'linked',runId:'linked-run',nodeId:'conversation',label:'LinkedIn'});
  assert.equal(other.windowCount,2);
  assert.notEqual(manager.byTask.get('job').window,manager.byTask.get('linked').window);
  assert.equal(manager.status(record).activeTab,first.tabId);
  manager.closeAll();
});

test('independent conversation windows retain separate tabs and native page attachments',async()=>{
  const {driver,manager}=createFixture();
  const job=await manager.showForTab('job-1'),linked=await manager.showForTab('linked-1');
  assert.equal(job.windowCount,1);assert.equal(linked.windowCount,2);
  const a=manager.byTask.get('job'),b=manager.byTask.get('linked');
  assert.notEqual(a.window,b.window);
  assert.notEqual(a.surface,b.surface);
  assert.equal(a.window.visible,true);assert.equal(b.window.visible,true);
  assert.equal(driver.activeTab,'personal');
  await manager.perform(a.window.webContents,{action:'surface',operation:'attach',tabId:'job-1',bounds});
  await manager.perform(b.window.webContents,{action:'surface',operation:'attach',tabId:'linked-1',bounds});
  assert.deepEqual([a.surface.status().tabId,b.surface.status().tabId],['job-1','linked-1']);
  assert.equal(driver.activeTab,'personal','Neither conversation changes the global active tab.');
  assert.equal(driver.ownerActiveTabs.get('job\u0000conversation'),'job-1');
  assert.equal(driver.ownerActiveTabs.get('linked\u0000conversation'),'linked-1');
  await manager.perform(a.window.webContents,{action:'navigate',tabId:'job-1',url:'https://example.test/apply'});
  assert.equal(manager.status(a).tabs[0].url,'https://example.test/apply');
  assert.equal(b.surface.status().attached,true);
  assert.equal(manager.status(b).tabs[0].url,'https://example.test/linked-1');
  assert.equal(manager.byTask.size,2);
  manager.closeAll();
});
test('a conversation window cannot select, navigate, or attach another owner’s tab',async()=>{
  const {driver,manager}=createFixture();
  await manager.showForTab('job-1');await manager.showForTab('linked-1');
  const a=manager.byTask.get('job'),b=manager.byTask.get('linked');
  await manager.perform(b.window.webContents,{action:'surface',operation:'attach',tabId:'linked-1',bounds});
  for(const input of [
    {action:'select',tabId:'linked-1'},
    {action:'navigate',tabId:'linked-1',url:'https://example.test/hijack'},
    {action:'surface',operation:'attach',tabId:'linked-1',bounds},
  ])await assert.rejects(manager.perform(a.window.webContents,input),{code:'BROWSER_WINDOW_OWNERSHIP'});
  assert.equal(b.surface.status().attached,true);
  assert.equal(driver.actions.length,0);
  assert.equal(driver.tabs.get('linked-1').url,'https://example.test/linked-1');
  assert.equal(manager.status(a).activeTab,'job-1');
  manager.closeAll();
});
test('only the requested page is reparented; unrelated conversation stays visible',async()=>{
  const {driver,manager}=createFixture();
  await manager.showForTab('job-1');await manager.showForTab('linked-1');
  const a=manager.byTask.get('job'),b=manager.byTask.get('linked');
  await manager.perform(a.window.webContents,{action:'surface',operation:'attach',tabId:'job-1',bounds});
  await manager.perform(b.window.webContents,{action:'surface',operation:'attach',tabId:'linked-1',bounds});
  const main=new BrowserSurfaceHost(driver);driver.surfaces.add(main);
  const mainWindow=new TestWindow({});
  await main.perform(mainWindow,{action:'attach',tabId:'job-1',bounds});
  assert.equal(a.surface.status().attached,false);
  assert.equal(b.surface.status().tabId,'linked-1');
  assert.equal(main.status().tabId,'job-1');
  assert.equal(driver.tabs.size,2);
  manager.closeAll();
});
test('independent windows do not create tabs for background status updates, and closing a window parks its page',async()=>{
  const {driver,manager}=createFixture();
  driver.emit('changed');assert.equal(manager.byTask.size,0);
  await manager.showForTab('job-1');
  const a=manager.byTask.get('job');
  await manager.perform(a.window.webContents,{action:'surface',operation:'attach',tabId:'job-1',bounds});
  a.window.destroy();
  assert.equal(driver.tabs.has('job-1'),true);
  assert.equal(driver.surfaces.size,0);
  assert.equal(manager.byTask.size,0);
  await manager.showForTab('job-1');
  assert.equal(manager.byTask.size,1);
  manager.closeAll();
});
test('new tabs belong only to the selecting conversation and preserve other windows',async()=>{
  const {driver,manager}=createFixture();
  await manager.showForTab('job-1');await manager.showForTab('linked-1');
  const a=manager.byTask.get('job'),b=manager.byTask.get('linked');
  const result=await manager.perform(a.window.webContents,{action:'new-tab',url:'https://example.test/next'});
  assert.equal(result.tabs.length,2);
  assert.equal(driver.tabs.get(result.activeTab).owner.taskId,'job');
  assert.equal(manager.status(b).tabs.length,1);
  assert.equal(manager.status(b).activeTab,'linked-1');
  manager.closeAll();
});


test('closed Electron window retires captured WebContents ID before synchronous driver notifications',async()=>{
  const {driver,manager}=createFixture();
  await manager.showForTab('job-1');await manager.showForTab('linked-1');
  const closed=manager.byTask.get('job');
  const survivor=manager.byTask.get('linked');
  const contentsId=closed.window.webContents.id;
  await manager.perform(closed.window.webContents,{action:'surface',operation:'attach',tabId:'job-1',bounds});
  await manager.perform(survivor.window.webContents,{action:'surface',operation:'attach',tabId:'linked-1',bounds});
  assert.equal(manager.byContents.has(contentsId),true);
  // Electron destroys WebContents before it emits the BrowserWindow closed event.
  assert.doesNotThrow(()=>closed.window.destroy());
  assert.equal(closed.window.webContents,null);
  assert.equal(manager.byContents.has(contentsId),false);
  assert.equal(manager.byTask.has('job'),false);
  assert.equal(driver.tabs.has('job-1'),true,'Close does not erase the saved conversation tab.');
  assert.equal(survivor.surface.status().attached,true,'The other conversation retains its page.');
  assert.doesNotThrow(()=>driver.emit('changed'),'No destroyed renderer may receive window status.');
  manager.closeAll();
});
