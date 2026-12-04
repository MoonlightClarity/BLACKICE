import test from 'node:test';
import assert from 'node:assert/strict';
import {ConversationBrowserNavigation} from '../desktop/conversation-browser-navigation.mjs';
import {browserOwnerKey} from '../lib/browser-tab-selection.mjs';
import {conversationBrowserNode} from '../lib/browser-conversations.mjs';

const owner=(id,label=id)=>({taskId:id,conversationId:id,runId:id+'-run',
  nodeId:conversationBrowserNode,label});
function fixture(){
  const messages=[],webContents={isDestroyed:()=>false,send:(event,id)=>messages.push({event,id})};
  const host={isDestroyed:()=>false,webContents};
  const driver={tabs:new Map(),ownerActiveTabs:new Map(),activeTab:'personal',created:0};
  driver.newTab=(url,{owner:identity,humanCreated})=>{
    assert.equal(humanCreated,true);
    const tab={id:'new-'+(++driver.created),owner:identity,purpose:null,url,
      webContentsId:'original-'+driver.created};
    driver.tabs.set(tab.id,tab);
    return tab;
  };
  const make=(id,conversationId)=>{const tab={id,purpose:null,
    url:'https://example.test/'+id,owner:owner(conversationId),
    webContentsId:'original-'+id};
    driver.tabs.set(tab.id,tab);return tab;};
  const controller=new ConversationBrowserNavigation({driver,getHost:()=>host});
  return {driver,controller,make,host,messages};
}
test('Chat opens its existing conversation page in the original Browser workspace, never a new pane or window',()=>{
  const f=fixture(),tab=f.make('job-1','job');
  const result=f.controller.open(owner('job','Job'));
  assert.equal(result.opened,true);
  assert.equal(result.insideExistingBrowser,true);
  assert.equal(result.created,false);
  assert.equal(result.tabId,tab.id);
  assert.deepEqual(f.messages,[{event:'relay:browser-handoff',id:tab.id}]);
  assert.equal(f.driver.activeTab,'personal','Navigation does not steal the global agent tab.');
  assert.equal(f.driver.tabs.size,1,'No duplicate WebContents or tab may be created.');
  assert.equal(f.driver.tabs.get(tab.id).webContentsId,tab.webContentsId);
});
test('a saved conversation with no pages opens one blank tab and reuses it on later Chat clicks',()=>{
  const f=fixture();
  const first=f.controller.open(owner('fresh'));
  assert.equal(first.created,true);
  assert.equal(f.driver.tabs.get(first.tabId).url,'about:blank');
  assert.equal(f.driver.tabs.get(first.tabId).owner.taskId,'fresh');
  const second=f.controller.open(owner('fresh'));
  assert.equal(second.tabId,first.tabId);
  assert.equal(second.created,false);
  assert.equal(f.driver.tabs.size,1);
  assert.equal(f.driver.created,1);
});
test('Browser New Tab stays in the current conversation without changing another conversation or creating a surface',()=>{
  const f=fixture(),a=f.make('a-1','a'),b=f.make('b-1','b');
  const first=f.controller.open(owner('a'),{newTab:true});
  assert.notEqual(first.tabId,a.id);
  assert.equal(f.driver.tabs.get(first.tabId).owner.taskId,'a');
  assert.equal(f.driver.tabs.get(b.id).webContentsId,'original-b-1');
  assert.equal(f.controller.open(owner('b')).tabId,b.id);
  assert.equal(f.controller.open(owner('a')).tabId,first.tabId);
  assert.equal(f.driver.created,1);
  assert.equal(f.messages.length,3);
});
test('explicitly selected conversation tab wins over later unrelated background work',()=>{
  const f=fixture(),a=f.make('a-1','a'),b=f.make('a-2','a'),f3=f.make('other','other');
  f.driver.ownerActiveTabs.set(browserOwnerKey({taskId:'a',nodeId:conversationBrowserNode}),a.id);
  assert.equal(f.controller.open(owner('a')).tabId,a.id);
  assert.equal(f.driver.tabs.get(b.id).webContentsId,'original-a-2');
  assert.equal(f.driver.tabs.get(f3.id).owner.taskId,'other');
});
test('invalid ownership and unavailable native host reject before allocating a browser page',()=>{
  const f=fixture();
  assert.throws(()=>f.controller.open({taskId:'a',conversationId:'b'}),{code:'BROWSER_CONVERSATION_OWNERSHIP'});
  assert.throws(()=>f.controller.open({taskId:'',conversationId:''}),{code:'BROWSER_CONVERSATION_OWNERSHIP'});
  f.host.isDestroyed=()=>true;
  assert.throws(()=>f.controller.open(owner('a')),{code:'BROWSER_WORKSPACE_UNAVAILABLE'});
  assert.equal(f.driver.created,0);
  assert.deepEqual(f.messages,[]);
});
