import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {InAppConversationBrowser} from '../desktop/conversation-browser-panels.mjs';

function fixture(){
  const calls=[],contents=Object.assign(new EventEmitter(),{isDestroyed:()=>false,send:(type,payload)=>calls.push({type,payload})});
  const host={webContents:contents,isDestroyed:()=>false,isVisible:()=>true,show(){calls.push({type:'show-os'})},
    focus(){calls.push({type:'focus-main'})},getContentSize:()=>[1200,760]};
  const driver=new EventEmitter();
  driver.tabs=new Map();driver.ownerActiveTabs=new Map();driver.actions=[];
  driver.createConversationSurface=taskId=>{
    let current=null;
    return {
      status:()=>({attached:Boolean(current),tabId:current}),
      hide(){current=null},
      async perform(given,request){
        assert.equal(given,host,'Embedded browser surface must use the existing BLACKICE window');
        if(request.action==='hide'){current=null;return this.status()}
        if(request.action==='attach'){
          const tab=driver.tabs.get(request.tabId);
          assert.equal(tab.owner.taskId,taskId);
          current=tab.id;
        }
        return this.status();
      },
    };
  };
  driver.releaseConversationSurface=surface=>surface.hide();
  driver.status=()=>({tabs:[...driver.tabs.values()].map(tab=>({
    tabId:tab.id,owner:tab.owner,purpose:null,url:tab.url,title:tab.title,
    documentId:tab.id,canGoBack:false,canGoForward:false,loading:false,
  }))});
  let serial=0;
  driver.newTab=(url,{owner})=>{
    const tab={id:'native-'+(++serial),url,owner,title:'New tab',window:{homeHost:host}};
    driver.tabs.set(tab.id,tab);driver.emit('changed');return tab;
  };
  driver.perform=async(request,{source,owner})=>{
    assert.equal(source,'user');
    const tab=driver.tabs.get(request.tabId);
    assert.equal(owner.taskId,tab.owner.taskId);
    driver.actions.push(request);
    if(request.action==='close')driver.tabs.delete(tab.id);
    else if(request.action==='navigate')tab.url=request.url;
    driver.emit('changed');return driver.status();
  };
  return {host,driver,calls,manager:new InAppConversationBrowser({driver,host})};
}
const owner=id=>({taskId:id,conversationId:id,runId:id+'-run',nodeId:'conversation',label:'Conversation '+id});

test('in-app Chat browser opens two independent pane scopes without creating desktop windows',async()=>{
  const f=fixture();
  const a=await f.manager.showForConversation(owner('a'));
  const b=await f.manager.showForConversation(owner('b'));
  assert.equal(a.embedded,true);assert.equal(b.embedded,true);
  assert.notEqual(a.tabId,b.tabId);
  assert.equal(f.manager.byTask.size,2);
  assert.deepEqual(f.calls.filter(x=>x.type==='relay:conversation-pane-open').map(x=>x.payload.conversationId),['a','b']);
  assert.equal(f.calls.filter(x=>x.type==='focus-main').length,2);
  assert.equal(f.calls.filter(x=>x.type==='show-os').length,0);
  const aRec=f.manager.byTask.get('a'),bRec=f.manager.byTask.get('b');
  const bounds={x:500,y:200,width:300,height:400};
  await f.manager.perform(f.host.webContents,{action:'surface',operation:'attach',conversationId:'a',tabId:a.tabId,bounds});
  await f.manager.perform(f.host.webContents,{action:'surface',operation:'attach',conversationId:'b',tabId:b.tabId,bounds});
  assert.equal(aRec.surface.status().tabId,a.tabId);
  assert.equal(bRec.surface.status().tabId,b.tabId);
  const added=await f.manager.perform(f.host.webContents,{action:'new-tab',conversationId:'a',url:'about:blank'});
  assert.equal(added.tabs.length,2);
  assert.equal(f.manager.status(bRec).tabs.length,1);
  assert.equal(bRec.surface.status().tabId,b.tabId,'Opening A tab does not steal B native surface');
  const again=await f.manager.showForConversation(owner('a'));
  assert.equal(again.tabId,added.activeTab,'Reopening uses the saved conversation selection');
  assert.equal(f.driver.tabs.size,3,'Reopening never creates another Chromium tab');
  f.manager.closeAll();
});

test('embedded pane IPC enforces main-window sender, conversation ownership, and tab selection',async()=>{
  const f=fixture();
  const a=await f.manager.showForConversation(owner('a'),{foreground:false});
  const b=await f.manager.showForConversation(owner('b'),{foreground:false});
  const bounds={x:200,y:90,width:400,height:500};
  await assert.rejects(f.manager.perform({id:'foreign'}, {action:'status',conversationId:'a'}),{code:'BROWSER_PANE_UNTRUSTED'});
  await assert.rejects(f.manager.perform(f.host.webContents,{action:'select',conversationId:'a',tabId:b.tabId}),{code:'BROWSER_PANE_OWNERSHIP'});
  await assert.rejects(f.manager.perform(f.host.webContents,{action:'surface',operation:'attach',conversationId:'a',tabId:b.tabId,bounds}),{code:'BROWSER_PANE_OWNERSHIP'});
  await assert.rejects(f.manager.perform(f.host.webContents,{action:'new-tab',conversationId:'a',tabId:a.tabId}),{code:'BROWSER_PANE_INVALID'});
  const result=await f.manager.perform(f.host.webContents,{action:'navigate',conversationId:'a',tabId:a.tabId,url:'https://example.org'});
  assert.equal(result.tabs[0].url,'https://example.org/');
  assert.equal(f.manager.status(f.manager.byTask.get('b')).tabs[0].url,'about:blank');
  f.manager.closeAll();
});

test('window replacement retires the pane without dereferencing a destroyed host WebContents',async()=>{
  const f=fixture();
  await f.manager.showForConversation(owner('a'));
  const contents=f.host.webContents;
  assert.equal(contents.listenerCount('did-start-navigation'),1);
  assert.equal(contents.listenerCount('render-process-gone'),1);
  Object.defineProperty(f.host,'webContents',{get(){throw Error('The OS window has already destroyed its WebContents.')}});
  assert.doesNotThrow(()=>f.manager.closeAll());
  assert.equal(contents.listenerCount('did-start-navigation'),0);
  assert.equal(contents.listenerCount('render-process-gone'),0);
  assert.equal(f.driver.listenerCount('changed'),0);
  assert.equal(f.manager.byTask.size,0);
});

test('a headless conversation tab binds its existing Chromium page once on first visible opening',async()=>{
  const f=fixture(),a=await f.manager.showForConversation(owner('headless'));
  const tab=f.driver.tabs.get(a.tabId),webContents={identity:'unchanged live page'};
  let adopted=0;
  tab.window={homeHost:null,webContents,adoptHomeHost(host){
    assert.equal(host,f.host);adopted++;this.homeHost=host;return true;
  }};
  const request={action:'surface',operation:'attach',conversationId:'headless',
    tabId:a.tabId,bounds:{x:30,y:40,width:500,height:380}};
  await f.manager.perform(f.host.webContents,request);
  assert.equal(tab.window.webContents,webContents);
  assert.equal(tab.window.homeHost,f.host);
  assert.equal(adopted,1);
  await f.manager.perform(f.host.webContents,{action:'surface',operation:'hide',conversationId:'headless'});
  await f.manager.perform(f.host.webContents,request);
  assert.equal(adopted,1,'Subsequent pane activations cannot reparent Chromium again');
  f.manager.closeAll();
});

test('a suspended saved browser tab may materialize in the GUI host on first attach',async()=>{
  const f=fixture(),a=await f.manager.showForConversation(owner('restored'));
  const tab=f.driver.tabs.get(a.tabId);
  tab.window=null;
  const result=await f.manager.perform(f.host.webContents,{
    action:'surface',operation:'attach',conversationId:'restored',tabId:a.tabId,
    bounds:{x:24,y:38,width:400,height:350}});
  assert.equal(result.attached,true);
  assert.equal(result.tabId,a.tabId);
  f.manager.closeAll();
});

test('a page already hosted in a different desktop rejects unauthorized reparenting',async()=>{
  const f=fixture(),a=await f.manager.showForConversation(owner('foreign-home'));
  const tab=f.driver.tabs.get(a.tabId),foreignHost={};
  let called=0;
  tab.window={homeHost:foreignHost,adoptHomeHost(){called++;return false}};
  await assert.rejects(f.manager.perform(f.host.webContents,{
    action:'surface',operation:'attach',conversationId:'foreign-home',tabId:a.tabId,
    bounds:{x:24,y:38,width:400,height:350}}),{code:'BROWSER_PANE_HOME_MISMATCH'});
  assert.equal(called,1);
  assert.equal(tab.window.homeHost,foreignHost);
  f.manager.closeAll();
});
