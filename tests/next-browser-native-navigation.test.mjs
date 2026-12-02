import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createNativeBrowserWorkspace } from '../public/next/workspaces/browser-native.mjs';
import { planningDOM } from './fixture-planning-dom.mjs';

async function until(read) {
  for (let attempt = 0; attempt < 200; attempt++) { if (read()) return; await sleep(5); }
  throw Error('Native browser workspace did not settle.');
}

async function fixture(t,{closeReceipt,interactionResponse}={}) {
  const dom = planningDOM(t), win = globalThis.window, subscribers = new Set(), surfaceCalls = [];
  dom.document.defaultView = win;
  Object.assign(win, {
    innerWidth: 1000, innerHeight: 800,
    setTimeout, clearTimeout,
    requestAnimationFrame: callback => setTimeout(callback, 0),
    cancelAnimationFrame: id => clearTimeout(id),
    relayDesktop: { async browserSurface(request) {
      surfaceCalls.push(request);
      return { attached: request.action === 'attach' || request.action === 'bounds', tabId: request.tabId || 'search' };
    } },
  });
  const prototype = Object.getPrototypeOf(dom.mount), type = Object.getOwnPropertyDescriptor(prototype, 'type');
  Object.defineProperty(prototype, 'type', { get: type.get, set(value) { this.setAttribute('type', value); } });
  prototype.replaceChildren = function(...children) {
    for (const child of this.children) child.parentElement = null;
    this.children = []; this.rawText = ''; this.markup = ''; this.append(...children);
  };
  const state = { tabs: [
    { tabId: 'search', browser: 'relay', contained: true, visible: true, url: 'https://www.google.com/search?q=mistral', title: 'Search results' },
    { tabId: 'other', browser: 'relay', contained: true, visible: false, url: 'https://chat.mistral.ai/work', title: 'Vibe Work' },
  ], activeTab: 'search' };
  let reads = 0,closes=0;const notifications=[],actions=[];
  const workspace = createNativeBrowserWorkspace({ mount: dom.mount, notify(message) {notifications.push(message);},
    events: { subscribe(handler) { subscribers.add(handler); return () => subscribers.delete(handler); } },
    api: async (route, method = 'GET', body) => {
      if (route.startsWith('/api/browser/status')) { reads++; return structuredClone(state); }
      if(route==='/api/browser/close-all'&&closeReceipt){
        assert.equal(method,'POST');assert.deepEqual(body,{});
        closes++;state.tabs=state.tabs.filter(tab=>closeReceipt.remainingTabIds.includes(tab.tabId));state.activeTab=state.tabs[0]?.tabId||null;
        return closeReceipt;
      }
      assert.equal(route, '/api/browser/action'); assert.equal(method, 'POST');
      actions.push(structuredClone(body));
      const tab = state.tabs.find(value => value.tabId === body.tabId); assert.ok(tab);
      if (body.action === 'navigate') { tab.url = body.url; tab.title = 'Navigated page'; }
      if (body.action === 'interaction') {
        await interactionResponse?.(body);
        if (tab.pendingInteraction?.id === body.interactionId) delete tab.pendingInteraction;
      }
      return structuredClone(tab);
    },
  });
  t.after(() => workspace.destroy()); workspace.enter();
  await until(() => dom.$('#next-browser-url').value === state.tabs[0].url && surfaceCalls.some(call => call.action === 'attach'));
  return { ...dom, state, workspace,surfaceCalls,notifications,actions,get closes(){return closes;},
    async refresh() {
      const previous = reads;
      for (const handler of subscribers) handler({ type: 'browser.status' });
      await until(() => reads > previous); await sleep(0);
    },
  };
}

test('native bulk close is a visible text control outside collapsed Tools and uses one confirmed request',async t=>{
 const receipt={closed:2,failedTabs:[],skippedInUseIds:[],remainingTabIds:[]};
 const f=await fixture(t,{closeReceipt:receipt}),button=f.$('#next-browser-close-all');
 assert.equal(f.$('#next-browser-tools').hidden,true,'Tools starts collapsed.');
 assert.equal(f.mount.querySelectorAll('#next-browser-close-all').length,1);
 assert.equal(button.textContent.trim(),'Close all unused tabs');
 assert.equal(button.getAttribute('aria-label')??button.textContent.trim(),'Close all unused tabs');
 assert.ok(button.closest('.next-browser-navigation'),'Bulk close stays in visible browser navigation.');
 assert.equal(button.closest('#next-browser-tools'),null,'Bulk close never requires opening Tools.');
 for(let ancestor=button;ancestor;ancestor=ancestor.parentElement)assert.equal(ancestor.hidden,false,'Bulk close has no hidden ancestor.');
 window.confirm=()=>false;await f.click(button);await sleep(0);assert.equal(f.closes,0);
 window.confirm=()=>true;await f.click(button);
 await until(()=>f.closes===1&&f.notifications.length>0);
 assert.equal(f.closes,1);assert.deepEqual(f.state.tabs,[]);
});

test('native bulk close warns about eligible leftovers even if no close operation failed',async t=>{
 const receipt={closed:1,failedTabs:[],skippedInUseIds:[],remainingTabIds:['other']};
 const f=await fixture(t,{closeReceipt:receipt});
 window.confirm=()=>true;
 await f.click('#next-browser-close-all');
 await until(()=>f.$('#next-browser-status').textContent.includes('Some unused tabs remain'));
 assert.equal(f.closes,1);assert.equal(f.$('#next-browser-status').dataset.error,'true');
 assert.match(f.notifications[0],/Some unused tabs remain/);
});
test('native bulk close reports marked tabs staying open without an incomplete warning',async t=>{
 const receipt={closed:1,failedTabs:[],skippedInUseIds:['other'],remainingTabIds:['other']};
 const f=await fixture(t,{closeReceipt:receipt});
 f.state.tabs[1].inUse=true;await f.refresh();
 window.confirm=()=>true;await f.click('#next-browser-close-all');
 await until(()=>f.notifications.some(message=>message.includes('Tabs marked in use stayed open')));
 assert.equal(f.closes,1);assert.equal(f.$('#next-browser-status').dataset.error,'false');
});
for (const dialogType of ['prompt', 'confirm']) test('native '+dialogType+' form only displays the selected tab and its current document', async t => {
  const f=await fixture(t), selected=f.state.tabs[0], other=f.state.tabs[1];
  selected.documentId='search:1';other.documentId='other:1';
  const dialog={id:dialogType+'-other',kind:'javascript_dialog',dialogType,status:'pending',message:'Other page',
    tabId:other.tabId,documentId:other.documentId,url:other.url};
  other.pendingInteraction=dialog;
  await f.refresh();
  assert.equal(f.$('#next-browser-prompt').hidden,true);
  const current={...dialog,id:dialogType+'-selected',tabId:selected.tabId,url:selected.url,documentId:selected.documentId};
  for (const invalid of [
    {...current,tabId:other.tabId}, {...current,url:other.url}, {...current,documentId:other.documentId},
    {...current,id:''}, {...current,documentId:undefined}, {...current,status:'blocked'}, {...current,automatic:true},
  ]) {
    selected.pendingInteraction=invalid;
    await f.refresh();
    assert.equal(f.$('#next-browser-prompt').hidden,true);
    await f.$('#next-browser-prompt').dispatch('submit');
    await f.click('#next-browser-prompt-cancel');
    assert.equal(f.actions.length,0,'An unbound or retired dialog cannot send a decision.');
  }
  selected.pendingInteraction=current;
  await f.refresh();
  assert.equal(f.$('#next-browser-prompt').hidden,false);
  assert.equal(f.$('#next-browser-prompt-response').hidden,dialogType!=='prompt');
  const attached=f.surfaceCalls.filter(call=>call.action==='attach').length;
  f.workspace.leave();f.workspace.enter();
  await until(()=>f.$('#next-browser-prompt').hidden===false && f.surfaceCalls.filter(call=>call.action==='attach').length>attached);
  assert.equal(f.actions.length,0,'Displaying or attaching a pending dialog sends no decision.');
});

for (const decision of ['accept', 'dismiss']) test('native confirmation '+decision+' sends one exact decision without prompt text', async t => {
  let release;const response=new Promise(resolve=>{release=resolve;});
  const f=await fixture(t,{interactionResponse:()=>response}),selected=f.state.tabs[0];
  t.after(()=>release());
  selected.documentId='search:1';
  const dialog={id:'confirm-'+decision,kind:'javascript_dialog',dialogType:'confirm',status:'pending',
    message:'<b>Proceed?</b>',tabId:selected.tabId,url:selected.url,documentId:selected.documentId};
  selected.pendingInteraction=dialog;
  await f.refresh();
  assert.equal(f.$('#next-browser-prompt').hidden,false);
  assert.equal(f.$('#next-browser-prompt-title').textContent,'Website confirmation');
  assert.equal(f.$('#next-browser-prompt-message').textContent,'<b>Proceed?</b>');
  assert.equal(f.$('#next-browser-prompt-response').hidden,true);
  assert.equal(f.$('#next-browser-prompt-text').disabled,true);
  f.$('#next-browser-prompt-text').value='Stale prompt draft';
  assert.equal(f.actions.length,0);
  if(decision==='accept')await f.$('#next-browser-prompt').dispatch('submit');
  else await f.click('#next-browser-prompt-cancel');
  await until(()=>f.actions.length===1);
  assert.deepEqual(f.actions[0],{action:'interaction',browser:'relay',tabId:selected.tabId,interactionId:dialog.id,
    expectedUrl:dialog.url,expectedDocumentId:dialog.documentId,decision});
  assert.equal(f.$('#next-browser-prompt-accept').disabled,true);
  assert.equal(f.$('#next-browser-prompt-cancel').disabled,true);
  await f.$('#next-browser-prompt').dispatch('submit');
  await f.click('#next-browser-prompt-cancel');
  assert.equal(f.actions.length,1,'Repeated input cannot decide the same pending dialog twice.');
  release();
  await until(()=>f.$('#next-browser-prompt').hidden);
  assert.equal(f.actions.length,1);
});

test('native page navigation updates the URL even when shell focus remains on the address input', async t => {
  const f = await fixture(t), address = f.$('#next-browser-url');
  address.focus();
  assert.equal(f.document.activeElement, address);
  f.state.tabs[0].url = 'https://mistral.ai/products/vibe/';
  f.state.tabs[0].title = 'Mistral Vibe';
  await f.refresh();
  assert.equal(f.document.activeElement, address, 'Native page focus need not clear the shell document activeElement.');
  assert.equal(address.value, f.state.tabs[0].url, 'The address must follow the observed page after a link or redirect.');
  f.state.tabs[0].url += '#features';
  await f.refresh();
  assert.equal(address.value, f.state.tabs[0].url, 'Same-document navigation also updates the visible address.');
});

test('native status refresh preserves an unsent address draft and leaves an unchanged selected value alone', async t => {
  const f = await fixture(t), address = f.$('#next-browser-url');
  address.focus(); address.setSelectionRange(8, 18);
  const value = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(address), 'value');
  let writes = 0;
  Object.defineProperty(address, 'value', {
    get() { return value.get.call(this); },
    set(next) { writes++; value.set.call(this, next); this.setSelectionRange(0, 0); },
  });
  await f.refresh();
  assert.equal(writes, 0, 'An unchanged URL must not reset selection or caret.');
  assert.deepEqual([address.selectionStart, address.selectionEnd], [8, 18]);
  await f.input('#next-browser-url', 'An address still being typed');
  address.setSelectionRange(3, 11);
  const draftWrites = writes;
  f.state.tabs[0].url = 'https://mistral.ai/products/vibe/';
  await f.refresh();
  assert.equal(address.value, 'An address still being typed');
  assert.equal(writes, draftWrites, 'Refreshing a draft must not replace its unchanged input value.');
  assert.deepEqual([address.selectionStart, address.selectionEnd], [3, 11]);
  await f.$('#next-browser-form').dispatch('submit');
  await until(() => !f.$('#next-browser-go').disabled);
  assert.equal(address.value, 'An address still being typed', 'An invalid submission retains the draft.');
});

test('Move tab modal hides native page until dismissal and restores selected page without navigation',async t=>{
 const f=await fixture(t),before=f.surfaceCalls.length;await f.click('.next-browser-tab-move');
 assert.equal(f.$('.next-browser-move-dialog').open,true);assert.ok(f.surfaceCalls.slice(before).some(call=>call.action==='hide'));
 const hiddenAt=f.surfaceCalls.length;await f.refresh();await sleep(20);
 assert.equal(f.surfaceCalls.slice(hiddenAt).some(call=>call.action==='attach'),false);
 await f.$('.next-browser-folder-editor').dispatch('keydown',{key:'Escape'});
 await until(()=>f.surfaceCalls.slice(hiddenAt).some(call=>call.action==='attach'&&call.tabId==='search'));
 assert.equal(f.$('.next-browser-move-dialog'),null);
});

test('explicit browser handoff selects its exact existing tab without navigation or focus changes',async t=>{
  const f=await fixture(t),address=f.$('#next-browser-url'),tabs=structuredClone(f.state.tabs);
  address.focus();const focused=f.document.activeElement;
  f.workspace.openTabId('other');
  await until(()=>f.$('#next-browser-url').value===f.state.tabs[1].url && f.surfaceCalls.some(call=>call.action==='attach'&&call.tabId==='other'));
  assert.deepEqual(f.state.tabs,tabs,'Handoff must not reload, create or replace a tab.');
  assert.equal(f.document.activeElement,focused);
  f.workspace.leave();await sleep(0);
  assert.equal(f.surfaceCalls.at(-1).action,'hide');
  assert.deepEqual(f.state.tabs,tabs,'Returning to Chat only parks the existing page.');
});
