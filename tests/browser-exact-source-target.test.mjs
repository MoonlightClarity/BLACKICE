import test from 'node:test';
import assert from 'node:assert/strict';
import {BROWSER_TOOL, BrowserWorkspace, createBrowserToolHandler} from '../lib/browser.mjs';
import {validDirectArguments} from '../lib/direct-execution-api.mjs';

const owner = {taskId:'stations',runId:'run-1',nodeId:'agent'};
const address = 'https://catalog.example.test/record';
const tab = (tabId,url,other={}) => ({tabId,url,owner,contained:true,documentId:tabId+':1',...other});

function fixture(t) {
  const tabs = [tab('vale',address+'?station=Vale#published'),tab('marsh',address+'?station=Marsh#published')];
  const state = {available:true,contained:true,activeTab:'marsh',ownerActiveTabs:{'stations\u0000agent':'marsh'},tabs};
  const calls = [];
  const driver = {
    status:()=>state,
    async perform(args) {
      calls.push(args);
      const current = state.tabs.find(item=>item.tabId===args.tabId);
      return {tabId:current.tabId,url:current.url,documentId:current.documentId,frames:[
        {frame:'main',url:current.url,observation:'content-observed',elements:[{ref:'draft',tag:'input',type:'text',name:'Draft'}]}]};
    }
  };
  const workspace = new BrowserWorkspace({driver});
  t.after(()=>workspace.close());
  const handler = createBrowserToolHandler({browser:workspace,owner});
  const call = (action,fields) => handler({name:'relay_browser',arguments:{action,browser:'relay',...fields}});
  return {call,handler,workspace,driver,calls,tabs,state};
}

for (const action of ['read','snapshot']) test(action+' selects the unique exact observed URL and returns its canonical tab identity',async t=>{
  const f = fixture(t), vale = f.tabs[0], fields = {url:vale.url};
  assert.equal(validDirectArguments({action,browser:'relay',...fields},BROWSER_TOOL.inputSchema),true);
  const result = await f.call(action,fields);
  assert.equal(result.success,true);
  const page = JSON.parse(result.contentItems[0].text);
  assert.deepEqual([page.tabId,page.url,page.documentId],[vale.tabId,vale.url,vale.documentId]);
  assert.equal(f.calls[0].expectedUrl,vale.url);
  assert.equal(f.calls[0].expectedDocumentId,vale.documentId);
  // The ordinary form operation still receives the canonical identity from the read.
  const fill = await f.call('fill',{tabId:page.tabId,ref:'draft',text:'First draft'});
  assert.equal(fill.success,true);
  assert.equal(f.calls[1].tabId,vale.tabId);
});

test('exact addresses distinguish fragments and queries, and cannot bypass ownership or explicit identity',async t=>{
  const f = fixture(t), vale = f.tabs[0];
  f.tabs.push(tab('personal',vale.url.replace('Vale','Secret'),{owner:null}),tab('human',vale.url.replace('Vale','Human'),{purpose:'chat-mode'}),
    tab('private',vale.url.replace('Vale','Private'),{protectedContent:true}),tab('sibling',vale.url,{owner:{...owner,nodeId:'worker'}}));
  for (const fields of [{url:address},{url:vale.url.replace('#published','#draft')},{url:vale.url.replace('?station=Vale','?station=vale')},
    {url:f.tabs[2].url},{url:f.tabs[3].url},{url:f.tabs[4].url},{url:vale.url,tabId:'marsh'},{url:vale.url,tabId:'mixed'}]) {
    const result = await f.call('read',fields);
    assert.equal(result.success,false,JSON.stringify(fields));
    assert.equal(result.actionDispatched,false);
  }
  assert.equal(f.calls.length,0);
  const valid = await f.call('read',{url:vale.url});
  assert.equal(valid.success,true);
  f.tabs.push(tab('second-vale',vale.url));
  const duplicate = await f.call('snapshot',{url:vale.url});
  assert.equal(duplicate.code,'BROWSER_TAB_URL_AMBIGUOUS');
  assert.equal(duplicate.actionDispatched,false);
  assert.equal((await f.call('read',{url:vale.url,tabId:vale.tabId})).success,true);
  assert.equal(f.calls.length,2);
});

test('a queued URL read never follows the address to a different tab',async t=>{
  const f=fixture(t), selected=f.tabs[0], url=selected.url;
  let release,entered;
  const ready=new Promise(done=>{entered=done;}), hold=new Promise(done=>{release=done;});
  const perform=f.driver.perform.bind(f.driver);
  f.driver.perform=async args=>{
    if(args.tabId==='marsh'){entered();await hold;}
    return perform(args);
  };
  const first=f.call('snapshot',{tabId:'marsh'});
  await ready;
  const later=f.call('read',{url});
  selected.url=address+'?station=Retired';
  f.tabs.push(tab('replacement',url));
  release();
  assert.equal((await first).success,true);
  const result=await later;
  assert.equal(result.success,false);
  assert.equal(result.actionDispatched,false);
  assert.deepEqual(f.calls.map(args=>args.tabId),['marsh']);
});

for (const action of ['read','snapshot']) test(action+' never returns another document captured after admission',async t=>{
  const f=fixture(t), selected=f.tabs[0], perform=f.driver.perform.bind(f.driver);
  f.driver.perform=async args=>{
    const page=await perform(args);
    return {...page,documentId:selected.tabId+':2',frames:[{frame:'main',text:'OTHER_DOCUMENT_TEXT'}]};
  };
  const result=await f.call(action,{url:selected.url});
  assert.equal(result.success,false);
  assert.equal(result.code,'BROWSER_READ_TARGET_CHANGED');
  assert.doesNotMatch(JSON.stringify(result),/OTHER_DOCUMENT_TEXT/);
});

for (const action of ['read','snapshot']) test(action+' observes again when only the revision of the same address moved',async t=>{
  const f=fixture(t), selected=f.tabs[0], perform=f.driver.perform.bind(f.driver);
  let attempts=0;
  // An embedded frame finishes loading while the first observation is taken.
  f.driver.perform=async args=>{
    const page=await perform(args);
    if(++attempts===1)selected.documentId=selected.tabId+':2';
    return page;
  };
  const result=await f.call(action,{url:selected.url});
  assert.equal(result.success,true);
  assert.equal(JSON.parse(result.contentItems[0].text).documentId,selected.tabId+':2');
  assert.equal(attempts,2);
});

for (const action of ['read','snapshot']) test(action+' that pins an older revision of the same page reads the page as it is now',async t=>{
  const f=fixture(t), selected=f.tabs[0];
  const pinned=selected.documentId;
  // An embedded frame finished loading after the caller's last observation.
  selected.documentId=selected.tabId+':'+(Number(pinned.split(':').at(-1))+5);
  const result=await f.call(action,{url:selected.url,expectedUrl:selected.url,expectedDocumentId:pinned});
  assert.equal(result.success,true);
  assert.equal(JSON.parse(result.contentItems[0].text).documentId,selected.documentId);
});

test('a URL read that pins a document is observed again when only the revision moved during the read',async t=>{
  const f=fixture(t), selected=f.tabs[0], perform=f.driver.perform.bind(f.driver);
  const pinned=selected.documentId;
  let attempts=0;
  f.driver.perform=async args=>{
    const page=await perform(args);
    if(++attempts===1)selected.documentId=selected.tabId+':2';
    return page;
  };
  const result=await f.call('read',{url:selected.url,expectedDocumentId:pinned});
  assert.equal(result.success,true);
  assert.equal(attempts,2);
});

test('a URL read that pins another page is still refused',async t=>{
  const f=fixture(t), selected=f.tabs[0];
  const result=await f.call('read',{url:selected.url,expectedDocumentId:'other-tab:1'});
  assert.equal(result.code,'BROWSER_READ_TARGET_CHANGED');
  assert.equal(f.calls.length,0);
});
