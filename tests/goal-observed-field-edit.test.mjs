import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserWorkspace, createBrowserToolHandler} from '../lib/browser.mjs';
import {browserFieldEditOutcome} from '../lib/browser-field-edit-outcome.mjs';
import {ConversationGoals} from '../lib/conversation-goals.mjs';
import {observeGoalToolOutcome, detectUnknownEffectReplay, inFlightEffectSignature} from '../lib/goal-recovery-policy.mjs';

const url = 'https://fixture.example.test/form', tabId = 'fixture-tab';
const ref = 'location-field', documentId = tabId+':1';
const owner = {taskId:'fixture-task',runId:'first-turn',nodeId:'agent'};
const fill = {action:'fill',browser:'relay',tabId,ref,text:'Requested city'};
const call = args => ({name:'relay_browser',arguments:args});
const code = 'BROWSER_FIELD_VALUE_DIFFERENT';
const document = (tag='input') => ({tabId,documentId,url,browser:'relay',
  frames:[{frame:'main',url,readyState:'complete',observation:'content-observed',
    elements:[{ref,tag,type:tag==='select'?'select-one':'text',role:'combobox'}]}]});
function mismatch(args=fill) {
  const select=args.action==='select', page=document(select?'select':'input');
  const receipt=select?{selected:''}:{filled:true,characters:args.text.length,input:'browser'};
  return {...page,receipt,observationReceipt:'obs-4f4d0243-6d12-464a-86ea-6dbba92494f0',
    ...browserFieldEditOutcome(args.action,args.text??args.value,
      {value:'',length:0,type:select?'select-one':'text'},receipt)};
}
const deliver = (body,overrides={}) => ({success:false,code,actionDispatched:true,inputDispatched:true,
  contentItems:[{type:'inputText',text:JSON.stringify(body)}],...overrides});

test('native settled field readback distinguishes both fill and select from a submission',()=>{
  for(const args of [fill,{action:'select',tabId,ref,value:'WA'}]){
    const actual=observeGoalToolOutcome(call(args),deliver(mismatch(args)));
    assert.equal(actual.kind,'observed_field_value_different');
    assert.equal(actual.success,false);
    assert.equal(actual.inputDispatched,true);
    assert.equal(actual.actionDispatched,true);
    assert.match(actual.guidance,/Inspect its validation and available options/);
    assert.equal(detectUnknownEffectReplay([actual],call(args)),null);
  }
  for (const args of [{...fill,text:undefined,value:fill.text},{...fill,tabId:undefined,expectedDocumentId:documentId,expectedUrl:url}])
    assert.equal(observeGoalToolOutcome(call(args),deliver(mismatch())).kind,'observed_field_value_different');
});

test('missing, conflicting and foreign observations retain uncertain-effect recovery',()=>{
  const cases=[
    [fill,{tabId:'foreign'}], [fill,{documentId:'foreign:1'}],
    [{...fill,expectedUrl:url+'/other'},{}], [{...fill,expectedDocumentId:tabId+':0'},{}],
    [{...fill,ref:'other'},{}], [{...fill,tabId:undefined},{}], [fill,{frames:[]}],
    [fill,{frames:[{elements:[{ref,tag:'input',type:'submit',role:'button'}]}]}],
    [fill,{frames:[...document().frames,...document().frames]}],
    [fill,{protectedContent:true}], [fill,{navigationUnsettled:true}], [fill,{pendingInteraction:{}}],
    [fill,{fieldValueState:'unobserved'}], [fill,{observationReceipt:undefined}],
    [fill,{receipt:{filled:false,characters:999,input:'browser'}}],
    [fill,{observation:{status:'failed',stage:'post-action'}}], [fill,{inputDispatched:undefined}],
    [fill,{code:'BROWSER_CAPTURE_TIMEOUT'}], [fill,{success:undefined}],
    [fill,{}, {actionDispatched:false}], [fill,{}, {inputDispatched:undefined}],
    [{...fill,action:'click'},{}], [{action:'press',tabId,ref,key:'Enter'},{}],
  ];
  for(const [args,override,wire] of cases){
    const attempted=call(args), result=deliver({...mismatch(),...override},wire);
    const observed=observeGoalToolOutcome(attempted,result);
    assert.equal(observed.kind,'uncertain_external_effect',JSON.stringify([args,override,wire]));
    assert.equal(detectUnknownEffectReplay([observed],attempted)?.code,'GOAL_EFFECT_UNRESOLVED');
  }
  assert.equal(observeGoalToolOutcome({...call(fill),namespace:'foreign'},deliver(mismatch())).kind,'uncertain_external_effect');
});

test('the native browser through the Goal guard permits a corrected edit and preserves separate uncertain submissions',async t=>{
  let edits=0, submits=0, fixed=false;
  const driver={status:()=>({available:true,contained:true,activeTab:tabId,tabs:[{tabId,documentId,url,owner,contained:true}]}),
    async perform(args){
      const page=document();
      page.frames[0].elements.push({ref:'submit',tag:'button',type:'submit',role:'button'});
      if (args.action==='fill'){
        edits++;
        const receipt={filled:true,characters:args.text.length,input:'browser'};
        const value=fixed?args.text:'';
        page.frames[0].elements[0].value=value;
        return {...page,receipt,actionDispatched:true,inputDispatched:true,
          ...browserFieldEditOutcome('fill',args.text,{value,length:value.length,type:'text'},receipt)};
      }
      if(args.action==='click'){
        submits++;
        throw Object.assign(Error('Delivery interrupted after dispatch'),{code:'BROWSER_CAPTURE_TIMEOUT',actionDispatched:true,inputDispatched:true});
      }
      return page;
    }};
  const browser=new BrowserWorkspace({driver});
  t.after(()=>browser.close());
  const native=createBrowserToolHandler({browser,owner,signal:new AbortController().signal});
  const states={[owner.taskId]:{}};
  const conversations={states,async changeState(id,patch){Object.assign(states[id],patch);}};
  const manager=new ConversationGoals({conversations,engine:{runs:new Map()},autoStart:false});
  const run={id:owner.runId,taskId:owner.taskId,goal:{id:'goal',generation:1},goalEvidence:[]};
  const guarded=manager.wrapTools(run,owner.nodeId,native);
  const edit=call(fill), snapshot=call({action:'snapshot',tabId,browser:'relay'});
  assert.equal((await guarded(snapshot)).success,true);
  const different=await guarded(edit);
  assert.equal(different.code,code);
  assert.equal(run.goalEvidence.at(-1).kind,'observed_field_value_different');
  assert.deepEqual(states[owner.taskId].goalUnresolvedEffects||[],[]);
  fixed=true;
  assert.equal((await guarded(snapshot)).success,true);
  assert.equal((await guarded(edit)).success,true);
  assert.equal(edits,2);
  const refreshed=await guarded(snapshot);
  const submit=call({action:'click',browser:'relay',tabId,ref:'submit',observationReceipt:JSON.parse(refreshed.contentItems[0].text).observationReceipt});
  assert.equal((await guarded(submit)).success,false);
  assert.equal(states[owner.taskId].goalUnresolvedEffects.length,1);
  assert.equal((await guarded(submit)).code,'GOAL_EFFECT_UNRESOLVED');
  assert.equal(submits,1);
  states[owner.taskId].goalUnresolvedEffects.push({kind:'uncertain_external_effect',signature:inFlightEffectSignature(edit),code});
  assert.equal((await guarded(edit)).code,'GOAL_EFFECT_UNRESOLVED','An archived hold is never silently cleared.');
  assert.equal(edits,2);
});
