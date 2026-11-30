import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserWorkspace, createBrowserToolHandler} from '../lib/browser.mjs';
import {toolResultEvent} from '../lib/tool-outcomes.mjs';

const owner = {taskId:'post-action-task',runId:'post-action-run',nodeId:'agent'};
const unpack = result => JSON.parse(result.contentItems[0].text);
const argsFor = action => ({action,browser:'relay',tabId:'one',ref:'field',
  ...(action === 'fill' ? {text:'test value'} : {}),
  ...(action === 'press' ? {key:'Enter'} : {})});
function fixture(t, {failureAt='workspace', action='click', mismatch=false, nativeError=false, abortAfter=false, inputFacts={actionDispatched:true,inputDispatched:true}}={}) {
  const state = {effects:0, statusFailure:false, changedOwner:false, lastValue:null};
  const controller = new AbortController();
  const page = () => ({tabId:'one',url:'https://example.test/form',documentId:'one:1',
    frames:[{observation:'content-observed',elements:[{ref:'field',tag:'input',disabled:false}],
      text:'PRIVATE_PAGE_BODY_MUST_NOT_ESCAPE'}]});
  const driver = {
    status() {
      if (state.statusFailure) throw Object.assign(new Error('PRIVATE_STATUS_DIAGNOSTIC'), {code:'BROWSER_STATUS_UNAVAILABLE'});
      return {available:true,contained:true,activeTab:'one',
        tabs:[{tabId:'one',url:'https://example.test/form',documentId:'one:1',contained:true,
          owner:state.changedOwner ? {...owner,taskId:'other-task'} : owner}]};
    },
    async perform(args) {
      if (args.action !== action) return page();
      if (inputFacts.inputDispatched === true) state.effects++;
      state.lastValue = args.text ?? args.key ?? 'clicked';
      if (nativeError) throw Object.assign(new Error('native operation failed after input'), {
        code:'BROWSER_CAPTURE_TIMEOUT',actionDispatched:true,inputDispatched:true});
      if (failureAt === 'workspace') state.statusFailure = true;
      if (failureAt === 'ownership') state.changedOwner = true;
      const result = {...page(),...inputFacts,
        ...(mismatch ? {success:false,code:'BROWSER_FIELD_VALUE_DIFFERENT',fieldValueState:'different'} : {})};
      if (failureAt === 'serialization') result.circular = result;
      return result;
    }
  };
  const browser = new BrowserWorkspace({driver});
  if (failureAt === 'handler' || abortAfter) {
    const perform = browser.perform.bind(browser);
    browser.perform = async (...args) => {
      const result = await perform(...args);
      if (args[0].action === action) {
        if (failureAt === 'handler') state.statusFailure = true;
        if (abortAfter) controller.abort();
      }
      return result;
    };
  }
  t.after(async () => {state.statusFailure=false;state.changedOwner=false;await browser.close();});
  const handler = createBrowserToolHandler({browser,owner,signal:controller.signal});
  const call = args => handler({name:'relay_browser',arguments:args});
  return {state,call,browser};
}

for (const action of ['click','fill','press']) {
  test(action+' completion survives workspace post-action observation failure without replay',async t => {
    const f=fixture(t,{action});
    const result=await f.call(argsFor(action));
    assert.equal(f.state.effects,1,'the fake native input really changed state exactly once');
    assert.equal(result.success,true,'a failed post-action observation must not relabel completed input');
    assert.equal(result.actionDispatched,true);
    assert.equal(result.inputDispatched,true);
    assert.deepEqual(result.observation,{status:'failed',stage:'post-action',code:'BROWSER_STATUS_UNAVAILABLE'});
    const event=toolResultEvent({name:'relay_browser',callId:'completed-'+action,arguments:argsFor(action)},result);
    const savedEvent=JSON.parse(JSON.stringify(event));
    assert.equal(savedEvent.success,true); assert.equal(savedEvent.status,'completed');
    assert.equal(savedEvent.actionDispatched,true); assert.equal(savedEvent.inputDispatched,true);
    assert.deepEqual(savedEvent.observation,result.observation,'saved events retain the separate inspection failure');
    assert.equal(savedEvent.code,undefined); assert.equal(savedEvent.outcome,undefined);
    assert.doesNotMatch(JSON.stringify(savedEvent),/PRIVATE_PAGE_BODY|PRIVATE_STATUS_DIAGNOSTIC/);
    const body=unpack(result);
    assert.equal(body.observationReceipt,undefined);
    assert.equal(body.frames,undefined);
    assert.equal(body.recovery.replayOriginal,false);
    assert.deepEqual(body.recovery.nextCall,{action:'snapshot',browser:'relay',tabId:'one'});
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE_PAGE_BODY|PRIVATE_STATUS_DIAGNOSTIC/);
    f.state.statusFailure=false;
    const repeated=await f.call(argsFor(action));
    assert.equal(repeated.code,'BROWSER_REOBSERVE_REQUIRED','no unseen observation unlocks another input');
    assert.equal(f.state.effects,1);
    const observed=await f.call({action:'snapshot',browser:'relay',tabId:'one'});
    assert.equal(observed.success,true);
    assert.match(unpack(observed).observationReceipt,/^obs-/);
    assert.equal(f.state.effects,1,'recovery observes without repeating the completed input');
    assert.deepEqual(savedEvent.observation,{status:'failed',stage:'post-action',code:'BROWSER_STATUS_UNAVAILABLE'},
      'later observation recovery does not erase the original diagnostic');
  });
}

test('handler post-perform status failure preserves completed native receipt',async t=>{
  const f=fixture(t,{failureAt:'handler'});
  const result=await f.call(argsFor('click'));
  assert.equal(f.state.effects,1);
  assert.equal(result.success,true);
  assert.equal(result.inputDispatched,true);
  assert.equal(result.observation.status,'failed');
  assert.equal(unpack(result).observationReceipt,undefined);
});

test('ownership projection failure preserves only input facts and no foreign page content',async t=>{
  const f=fixture(t,{failureAt:'ownership'});
  const result=await f.call(argsFor('click'));
  assert.equal(f.state.effects,1);
  assert.equal(result.success,true);
  assert.equal(result.inputDispatched,true);
  assert.equal(result.observation.code,'BROWSER_RESULT_TAB_CHANGED');
  assert.equal(unpack(result).frames,undefined);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE_PAGE_BODY|other-task/);
  assert.equal(unpack(result).recovery.replayOriginal,false);
});

test('a known native field mismatch remains failed when later observation also fails',async t=>{
  const f=fixture(t,{action:'fill',mismatch:true});
  const result=await f.call(argsFor('fill'));
  assert.equal(f.state.effects,1);
  assert.equal(result.success,false);
  assert.equal(result.code,'BROWSER_FIELD_VALUE_DIFFERENT');
  const event=toolResultEvent({name:'relay_browser',callId:'field-mismatch',arguments:argsFor('fill')},result);
  assert.equal(event.success,false); assert.equal(event.code,'BROWSER_FIELD_VALUE_DIFFERENT');
  assert.deepEqual(event.observation,result.observation,'both the native mismatch and later inspection failure remain visible');
  assert.equal(result.inputDispatched,true);
  assert.equal(result.observation.status,'failed');
  assert.equal(unpack(result).observationReceipt,undefined);
});

test('native operation rejection is not converted to success merely because input happened',async t=>{
  const f=fixture(t,{nativeError:true});
  const result=await f.call(argsFor('click'));
  assert.equal(f.state.effects,1);
  assert.equal(result.success,false);
  assert.equal(result.code,'BROWSER_CAPTURE_TIMEOUT');
  assert.equal(result.actionDispatched,true);
  assert.equal(result.inputDispatched,true);
});

test('pure input validation still fails before any native input',async t=>{
  const f=fixture(t,{action:'fill'});
  const result=await f.call({action:'fill',browser:'relay',tabId:'one',ref:'field'});
  assert.equal(result.success,false);
  assert.equal(result.code,'BROWSER_VALIDATION');
  assert.equal(result.actionDispatched,false);
  assert.equal(result.inputDispatched,false);
  assert.equal(result.observation,undefined);
  assert.equal(f.state.effects,0);
});

test('cancellation after completed input remains cancellation and preserves its dispatch facts',async t=>{
  const f=fixture(t,{failureAt:'none',abortAfter:true});
  await assert.rejects(f.call(argsFor('click')),error=>{
    assert.equal(error.code,'ABORT_ERR');
    assert.equal(error.actionDispatched,true);
    assert.equal(error.inputDispatched,true);
    return true;
  });
  assert.equal(f.state.effects,1);
});

test('response serialization failure revokes a freshly minted but undelivered observation',async t=>{
  const f=fixture(t,{failureAt:'serialization'});
  const result=await f.call(argsFor('click'));
  assert.equal(f.state.effects,1);
  assert.equal(result.success,true);
  assert.equal(result.inputDispatched,true);
  assert.equal(result.observation.code,'BROWSER_POST_ACTION_OBSERVATION_FAILED');
  assert.equal(unpack(result).observationReceipt,undefined);
  const repeated=await f.call(argsFor('click'));
  assert.equal(repeated.code,'BROWSER_REOBSERVE_REQUIRED');
  assert.equal(f.state.effects,1);
  const fresh=await f.call({action:'snapshot',browser:'relay',tabId:'one'});
  assert.match(unpack(fresh).observationReceipt,/^obs-/);
  assert.equal(f.state.effects,1);
});

test('an unavailable read result remains failed without inventing input completion',async t=>{
  const f=fixture(t,{action:'snapshot',inputFacts:{actionDispatched:false,inputDispatched:false}});
  const result=await f.call({action:'snapshot',browser:'relay',tabId:'one'});
  assert.equal(result.success,false);
  assert.equal(result.code,'BROWSER_STATUS_UNAVAILABLE');
  assert.equal(result.inputDispatched,false);
  assert.equal(result.observation.status,'failed');
  assert.equal(f.state.effects,0);
});

test('a returned result without input evidence never upgrades unknown dispatch to success',async t=>{
  const f=fixture(t,{inputFacts:{actionDispatched:true}});
  const result=await f.call(argsFor('click'));
  assert.equal(result.success,false);
  assert.equal(result.actionDispatched,true);
  assert.equal(result.inputDispatched,undefined);
  assert.equal(result.observation.status,'failed');
  assert.equal(unpack(result).recovery.replayOriginal,false);
  assert.equal(f.state.effects,0);
});
