import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserWorkspace, createBrowserToolHandler} from '../lib/browser.mjs';
import {observeGoalToolOutcome, inFlightEffectSignature, detectUnknownEffectReplay} from '../lib/goal-recovery-policy.mjs';
import {describeHostOperation} from '../lib/operation-descriptors.mjs';

const call = (action, extra = {}) => ({name:'relay_browser',callId:'capture-policy-call',arguments:{action,browser:'relay',...extra}});
const text = result => JSON.parse(result.contentItems.find(item => item.type === 'inputText').text);
const failure = code => ({success:false,code,contentItems:[{type:'inputText',text:JSON.stringify({code,error:'Observed failure'})}]});
const tab = {tabId:'owned-tab',browser:'relay',contained:true,url:'https://example.test/form',documentId:'document-one'};
const driver = perform => ({status:()=>({available:true,contained:true,tabs:[tab],activeTab:tab.tabId}),perform});

test('failed local recording controls retain uncertainty without inventing a website submission', async () => {
  for (const operation of ['start','stop','delete']) {
    const value = call('recording',{operation,...(operation==='start'?{tabId:tab.tabId}:{recordingId:'recording-one'})});
    const observed = observeGoalToolOutcome(value,failure('BROWSER_RECORDING_STORAGE'));
    assert.equal(observed.success,false);
    assert.equal(observed.code,'BROWSER_RECORDING_STORAGE');
    assert.equal(observed.kind,'recoverable_no_input');
    assert.match(observed.guidance,/local capture or storage state may still have changed/);
    assert.ok(inFlightEffectSignature(value),'local capture controls still reserve their operation identity');
    assert.equal((await describeHostOperation(value)).effect,'control');
  }
  const click = call('click',{tabId:tab.tabId,ref:'button-submit'});
  const uncertain = observeGoalToolOutcome(click,failure('BROWSER_RESPONSE_LOST'));
  assert.equal(uncertain.kind,'uncertain_external_effect');
  assert.equal(detectUnknownEffectReplay([{...uncertain,at:'2026-12-01T00:00:00.000Z'}],click).code,'GOAL_EFFECT_UNRESOLVED');
});

test('ordinary recording failures return bounded capture identity and a status recovery call', async t => {
  const saved = {recordingId:'recording-one',tabId:tab.tabId,status:'failed',bytes:128,
    startedAt:'2026-12-01T00:00:00.000Z',error:{code:'ENCODER_STREAM_FAILED',message:'x'.repeat(2000)},
    unrelatedPayload:'must-not-leak'};
  const browser = new BrowserWorkspace({driver:driver(()=>{throw Error('Page driver must not run');}),
    recordings:{execute:async()=>{throw Object.assign(Error('Capture failed after creation'),{code:'ENCODER_STREAM_FAILED',data:{recording:saved}});}}});
  t.after(()=>browser.close());
  const result = await createBrowserToolHandler({browser})(call('recording',{operation:'start',tabId:tab.tabId}));
  assert.equal(result.success,false);
  assert.equal(result.code,'ENCODER_STREAM_FAILED');
  const body=text(result);
  assert.equal(body.recording.recordingId,'recording-one');
  assert.equal(body.recording.status,'failed');
  assert.equal(body.recording.error.message.length,1500);
  assert.equal(body.recording.unrelatedPayload,undefined);
  assert.deepEqual(body.recovery.nextCall,{action:'recording',operation:'status',browser:'relay',recordingId:'recording-one'});
  assert.equal(body.recovery.replayOriginal,false);
});

test('a completed input with failed result projection retains its error in the recording timeline', async t => {
  const events=[];
  const browser=new BrowserWorkspace({driver:driver(async()=>({tabId:'foreign-tab',actionDispatched:true,inputDispatched:true,success:true})),
    recordings:{execute:async()=>({}),recordEvent:async event=>{events.push(event);}}});
  t.after(()=>browser.close());
  const result=await createBrowserToolHandler({browser})(call('fill',{tabId:tab.tabId,ref:'name-field',text:'Example'}),{operationId:'operation-one',requestId:'request-one',jobId:'job-one'});
  const body=text(result);
  assert.equal(result.success,true,'verified input completion remains distinct from failed observation delivery');
  assert.equal(result.actionDispatched,true);
  assert.equal(result.inputDispatched,true);
  assert.equal(body.observation.code,'BROWSER_RESULT_TAB_CHANGED');
  const error=events.find(event=>event.phase==='error');
  assert.ok(error);
  assert.equal(error.code,'BROWSER_RESULT_TAB_CHANGED');
  assert.equal(error.success,true);
  assert.equal(error.actionDispatched,true);
  assert.equal(error.inputDispatched,true);
  assert.equal(error.operationId,'operation-one');
  assert.equal(error.requestId,'request-one');
  assert.equal(error.jobId,'job-one');
  assert.equal(error.text,undefined);
  assert.equal(error.ref,undefined);
});
