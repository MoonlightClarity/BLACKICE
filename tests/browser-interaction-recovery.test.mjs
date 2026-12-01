import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createBrowserToolHandler } from '../lib/browser.mjs';
import { toolResultEvent } from '../lib/tool-outcomes.mjs';
import { observeGoalToolOutcome, detectUnknownEffectReplay } from '../lib/goal-recovery-policy.mjs';

// Load the real resolver with Electron's import replaced. These tests exercise
// dispatch classification and serialization; they do not launch a native app.
let driverClass;
async function resolverClass() {
  if (driverClass) return driverClass;
  const sourceURL = new URL('../desktop/browser-driver.mjs', import.meta.url);
  let source = await readFile(sourceURL, 'utf8');
  source = source.replace("import { BrowserWindow, session } from 'electron';",
    "const BrowserWindow = class { constructor() { throw new Error('No native window may be created by this fixture.'); } }; const session = {};")
    .replace(/from '(\.\.?\/[^']+)'/g, (_all, relative) => `from '${new URL(relative, sourceURL).href}'`);
  ({ ElectronBrowserDriver: driverClass } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64')));
  return driverClass;
}

async function fixture({ status = 'blocked', nativeFailure } = {}) {
  const Driver = await resolverClass(), commands = [], preparation = [], events = [];
  const owner = { taskId:'interaction-recovery-task', runId:'interaction-recovery-run', nodeId:'agent' };
  const url = 'https://interaction.example.test/form';
  const tab = { id:'interaction-recovery-tab', revision:7, owner,
    window:{webContents:{getURL:() => url}} };
  tab.pendingInteraction = { id:'observed-dialog', kind:'javascript_dialog', dialogType:'confirm',
    status, tabId:tab.id, documentId:tab.id+':7', url };
  const driver = Object.assign(Object.create(Driver.prototype), {
    clearInteraction(value) { value.pendingInteraction = null; },
    emit(name) { events.push(name); },
    async ensureContained() { preparation.push('contained'); },
    async cdp(_tab, method, params) {
      commands.push({method,params});
      if (nativeFailure) throw nativeFailure;
      return {};
    },
  });
  const args = { action:'interaction',browser:'relay',tabId:tab.id,interactionId:'observed-dialog',
    expectedUrl:url,expectedDocumentId:tab.id+':7',decision:'accept' };
  const browser = {
    status:() => ({available:true,contained:true,activeTab:tab.id,tabs:[
      {tabId:tab.id,url,documentId:tab.id+':7',owner,contained:true},
    ]}),
    perform:request => driver.resolveInteraction(tab,request),
  };
  return { driver,tab,args,commands,preparation,events,
    handler:createBrowserToolHandler({browser,owner}) };
}

test('already closed interaction rejects decisions before preparation or input',async () => {
  for (const correction of [{decision:'accept'},{decision:'dismiss'},{decision:'acknowledge',promptText:'unexpected'}]) {
    const f=await fixture(),original=f.tab.pendingInteraction;
    await assert.rejects(f.driver.resolveInteraction(f.tab,{...f.args,...correction}),error => {
      assert.equal(error.code,'BROWSER_INTERACTION_STALE');
      assert.equal(error.actionDispatched,false);
      assert.equal(error.inputDispatched,false);
      assert.match(error.message,/already closed or cancelled/);
      assert.match(error.message,/acknowledge/i);
      return true;
    });
    assert.equal(f.tab.pendingInteraction,original);
    assert.deepEqual(f.preparation,[]);
    assert.deepEqual(f.commands,[]);
    assert.deepEqual(f.events,[]);
  }
});

test('native handler preserves stale interaction no-dispatch evidence through Goal recovery',async () => {
  const f=await fixture(),call={name:'relay_browser',callId:'closed-dialog-call',arguments:f.args};
  const result=await f.handler(call),body=JSON.parse(result.contentItems[0].text);
  assert.equal(result.success,false);
  for (const value of [result,body,toolResultEvent(call,result)]) {
    assert.equal(value.code,'BROWSER_INTERACTION_STALE');
    assert.equal(value.actionDispatched,false);
    assert.equal(value.inputDispatched,false);
  }
  const outcome=observeGoalToolOutcome(call,result);
  assert.equal(outcome.kind,'recoverable_no_dispatch');
  assert.equal(detectUnknownEffectReplay([outcome],call),null);
  assert.doesNotMatch(result.contentItems.map(item=>item.text||'').join('\n'),/uncertain_external_effect/);
  assert.deepEqual(f.preparation,[]);
  assert.deepEqual(f.commands,[]);
});

test('acknowledging a closed interaction clears only its local receipt',async () => {
  const f=await fixture(),result=await f.driver.resolveInteraction(f.tab,{...f.args,decision:'acknowledge'});
  assert.deepEqual(result.receipt,{interactionId:'observed-dialog',acknowledged:true,replayed:false});
  assert.equal(f.tab.pendingInteraction,null);
  assert.equal(result.tabId,f.tab.id);
  assert.equal(result.url,f.args.expectedUrl);
  assert.equal(result.documentId,f.args.expectedDocumentId);
  assert.deepEqual(f.commands,[]);
  assert.deepEqual(f.preparation,[]);
  assert.deepEqual(f.events,['changed']);
});

test('an actual dialog dispatch rejection retains uncertainty and its pending receipt',async () => {
  const originalError=new Error('Synthetic native command lost its acknowledgement');
  const f=await fixture({status:'pending',nativeFailure:originalError}),original=f.tab.pendingInteraction;
  const call={name:'relay_browser',callId:'dispatched-dialog-call',arguments:f.args};
  const result=await f.handler(call),body=JSON.parse(result.contentItems[0].text);
  assert.equal(result.success,false);
  assert.equal(result.code,'BROWSER_ACTION_FAILED');
  for (const value of [result,body]) {
    assert.notEqual(value.actionDispatched,false);
    assert.notEqual(value.inputDispatched,false);
  }
  assert.equal(observeGoalToolOutcome(call,result).kind,'uncertain_external_effect');
  assert.equal(f.tab.pendingInteraction,original);
  assert.deepEqual(f.commands,[{method:'Page.handleJavaScriptDialog',params:{accept:true}}]);
  assert.deepEqual(f.preparation,['contained']);
  assert.deepEqual(f.events,[]);
});

test('a pending dialog still dispatches once and records its explicit decision',async () => {
  const f=await fixture({status:'pending'});
  const result=await f.driver.resolveInteraction(f.tab,{...f.args,decision:'dismiss'});
  assert.deepEqual(f.commands,[{method:'Page.handleJavaScriptDialog',params:{accept:false}}]);
  assert.deepEqual(result.receipt,{interactionId:'observed-dialog',decision:'dismiss',replayed:false,inspectBeforeContinuing:true});
  assert.equal(f.tab.pendingInteraction,null);
});
