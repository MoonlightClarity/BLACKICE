import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {ConversationGoals,validateGoalInput,GOAL_TOOL} from '../lib/conversation-goals.mjs';

const objective='Research useful additional skills, add worthwhile capabilities, and report every addition for review.';
function fixture(t,{options={},status='active'}={}) {
  const engine=new EventEmitter(),states={root:{goalControlReceipts:[]}};
  let providerCalls=0;
  Object.assign(engine,{runs:new Map(),persist:async()=>{},markRunDirty:()=>{},
    runtime:{runAgent:async()=>{providerCalls++;throw Error('Completion must not start a separate judge.');}},
    cancelRun:id=>{const run=engine.runs.get(id);if(run){run.status='cancelled';run.settled=true;}}});
  const run={id:'turn',taskId:'root',status:'running',settled:false,finishedAt:null,goalEvidence:[],
    nodes:{agent:{status:'running'}},workflow:{nodes:[{id:'agent',type:'agent'}]}};
  const conversations={states,entries:new Map([['root',{}]]),
    async changeState(id,patch){states[id]={...states[id],...structuredClone(patch)};},
    async family(){return {rootId:'root',state:'active',runs:[run]};}};
  const goals=new ConversationGoals({engine,conversations,autoStart:false});
  goals.listener=()=>{};
  const goal={...goals.create({objective,...options}),id:'fixture-goal',status,currentRunId:run.id,turns:1,totalTurns:1};
  states.root.goal=goal;
  run.goal={id:goal.id,generation:goal.generation,objective,...(options.completionMode?{completionMode:options.completionMode}:{})};
  engine.runs.set(run.id,run);
  t.after(()=>goals.close());
  return {engine,states,goals,run,conversations,get providerCalls(){return providerCalls;},
    read(){return goals.modelRead(run).goal;},
    report(action,fields={}){return goals.handle(run,'agent',{name:'relay_goal',arguments:{
      action,goalId:goal.id,summary:'Recorded the observed result.',
      evidence:'The saved report records the checked result and its supporting source.',...fields}});},
    async settle(){Object.assign(run,{status:'completed',settled:true,finishedAt:new Date().toISOString()});
      run.nodes.agent.status='completed';await goals.settled('root',structuredClone(run));return states.root.goal;}
  };
}
const criteria=['Investigate useful additional capabilities, including candidates beyond the installed catalog.','Report every addition with its identifier and purpose.'];
const evidenceFor=f=>f.read().completionChecklist.map(row=>({criterionId:row.id,evidence:'The saved candidate comparison and addition report address: '+row.text}));
const scopeRationale='The requested finite investigation covered the relevant candidate capabilities and their existing overlaps; the report explains the rejected candidates and no meaningful requested next step remains.';

test('goal options keep completion settings independent of the objective and expose stable criterion IDs',t=>{
  const f=fixture(t,{options:{completionCriteria:criteria}});
  assert.equal(f.read().objective,objective);
  assert.deepEqual(f.read().completionCriteria,criteria);
  assert.equal(f.read().completionMode,'objective');
  assert.deepEqual(f.read().completionChecklist.map(row=>row.text),criteria);
  assert.equal(GOAL_TOOL.inputSchema.properties.criteriaEvidence.items.required.includes('criterionId'),true);
  assert.match(f.goals.instructions(f.run),/completionChecklist/);
  assert.match(f.goals.instructions(f.run),/Investigate useful additional capabilities/);
});

test('catalog-only completion cannot omit an explicit broader-research criterion',async t=>{
  const f=fixture(t,{options:{completionCriteria:criteria}});
  const onlyReport=evidenceFor(f).slice(1);
  const result=await f.report('complete',{summary:'Reviewed all 127 installed catalog entries.',criteriaEvidence:onlyReport});
  assert.equal(result.success,false);
  assert.equal(result.code,'GOAL_COMPLETION_CRITERIA_REQUIRED');
  assert.equal(f.run.goalCompletion,undefined);
  const settled=await f.settle();
  assert.equal(settled.status,'active');
  assert.equal(settled.completionEvidence,null);
  assert.equal(f.providerCalls,0);
});

test('complete criterion coverage is saved as an agent report and settles without another model',async t=>{
  const f=fixture(t,{options:{completionCriteria:criteria}});
  const reports=evidenceFor(f);
  const result=await f.report('complete',{criteriaEvidence:reports});
  assert.equal(result.success,true);
  assert.equal(JSON.parse(result.contentItems[0].text).completionPending,true);
  assert.equal(f.states.root.goal.status,'active');
  const settled=await f.settle();
  assert.equal(settled.status,'completed');
  assert.deepEqual(settled.completionEvidence.criteriaEvidence,reports);
  assert.equal(settled.completionEvidence.scopeRationale,null);
  assert.equal(settled.completionEvidence.completionPolicyVersion,1);
  assert.equal(settled.completionEvidence.outcomeReview,undefined);
  assert.equal(f.providerCalls,0);
});

test('delegated scope needs a rationale but never requires the user to fill in criteria',async t=>{
  const f=fixture(t);
  assert.deepEqual(f.read().completionCriteria,[]);
  assert.match(GOAL_TOOL.inputSchema.properties.scopeRationale.description,/Use progress if required work remains/);
  const rejected=await f.report('complete');
  assert.equal(rejected.code,'GOAL_COMPLETION_SCOPE_REQUIRED');
  assert.equal(f.run.goalCompletion,undefined);
  assert.equal((await f.report('progress',{nextAction:'Investigate another promising capability.'})).success,true);
  const accepted=await f.report('complete',{scopeRationale});
  assert.equal(accepted.success,true);
  const settled=await f.settle();
  assert.equal(settled.status,'completed');
  assert.equal(settled.completionEvidence.scopeRationale,scopeRationale);
  assert.equal(f.providerCalls,0);
});

test('ongoing mode refuses completion while preserving progress and normal settlement',async t=>{
  const f=fixture(t,{options:{completionMode:'manual',completionCriteria:criteria}});
  const result=await f.report('complete',{criteriaEvidence:evidenceFor(f),scopeRationale});
  assert.equal(result.code,'GOAL_COMPLETION_MANUAL');
  assert.equal(f.run.goalCompletion,undefined);
  assert.equal((await f.report('progress',{nextAction:'Research the next worthwhile candidate.'})).success,true);
  const settled=await f.settle();
  assert.equal(settled.status,'active');
  assert.equal(settled.lastEvidence.nextAction,'Research the next worthwhile candidate.');
  assert.equal(settled.completionEvidence,null);
});

test('ongoing mode also rejects a legacy pending completion during recovery',async t=>{
  const f=fixture(t,{options:{completionMode:'manual'}});
  f.run.goalCompletion={goalId:'fixture-goal',generation:1,runId:'turn',nodeId:'agent',
    at:new Date().toISOString(),summary:'An earlier batch was finished.',evidence:'Legacy saved report without a completion-policy binding.'};
  const settled=await f.settle();
  assert.equal(settled.status,'active');
  assert.equal(settled.completionEvidence,null);
  assert.equal(settled.lastSettlementAssessment.completionRejection.code,'GOAL_COMPLETION_MANUAL');
});

test('an unversioned pending completion needs a fresh scope report before settlement',async t=>{
  const f=fixture(t);
  delete f.states.root.goal.completionMode;
  delete f.states.root.goal.completionCriteria;
  const legacy={goalId:'fixture-goal',generation:1,runId:'turn',nodeId:'agent',
    at:new Date().toISOString(),summary:'The original finite task was completed.',evidence:'The durable legacy result was already inspected and recorded.'};
  f.run.goalCompletion=legacy;
  const settled=await f.settle();
  assert.equal(settled.status,'active');
  assert.equal(settled.completionEvidence,null);
  assert.deepEqual(f.run.goalCompletion,legacy);
  const rejection=settled.lastSettlementAssessment.completionRejection;
  assert.equal(rejection.code,'GOAL_COMPLETION_SCOPE_REQUIRED');
  assert.match(rejection.reason,/fresh completion report/i);
  assert.match(rejection.reason,/scope rationale/i);
  assert.equal(f.providerCalls,0);
});

for(const {label,options,code,detail} of [
  {label:'legacy defaults',options:{},code:'GOAL_COMPLETION_SCOPE_REQUIRED',detail:/scope rationale/i},
  {label:'saved criteria',options:{completionCriteria:criteria},code:'GOAL_COMPLETION_CRITERIA_REQUIRED',detail:/current saved criteria/i},
  {label:'ongoing mode',options:{completionMode:'manual'},code:'GOAL_COMPLETION_MANUAL',detail:/keeps working until stopped/i}
]) test('upgrade recovery preserves pending evidence without completing under '+label,async t=>{
  const f=fixture(t,{options});
  if(label==='legacy defaults') {
    delete f.states.root.goal.completionMode;
    delete f.states.root.goal.completionCriteria;
  }
  const legacy={goalId:'fixture-goal',generation:1,runId:'turn',nodeId:'agent',
    at:new Date().toISOString(),summary:'An earlier run claimed completion.',evidence:'The original saved result remains available for a fresh assessment.'};
  f.run.goalCompletion=legacy;
  Object.assign(f.run,{status:'completed',settled:true,finishedAt:new Date().toISOString()});
  f.run.nodes.agent.status='completed';
  await f.goals.init();
  const recovered=f.states.root.goal;
  assert.equal(recovered.status,'active');
  assert.equal(recovered.completionEvidence,null);
  assert.equal(recovered.lastSettledRunId,f.run.id);
  assert.deepEqual(f.run.goalCompletion,legacy);
  const rejection=recovered.lastSettlementAssessment.completionRejection;
  assert.equal(rejection.code,code);
  assert.match(rejection.reason,detail);
  if(options.completionMode!=='manual') assert.match(rejection.reason,/fresh completion report/i);
  assert.equal(f.providerCalls,0);
});

test('a policy change cannot borrow an earlier accepted completion report',async t=>{
  const f=fixture(t,{options:{completionCriteria:criteria}});
  assert.equal((await f.report('complete',{criteriaEvidence:evidenceFor(f)})).success,true);
  f.states.root.goal.completionCriteria=['Investigate a newly requested candidate.'];
  const settled=await f.settle();
  assert.equal(settled.status,'active');
  assert.equal(settled.lastSettlementAssessment.completionRejection.code,'GOAL_COMPLETION_CRITERIA_CHANGED');
});

test('editing criteria preserves omitted settings, clears explicitly, and invalidates the old generation',async t=>{
  const f=fixture(t,{options:{completionMode:'manual',completionCriteria:criteria},status:'paused'});
  Object.assign(f.run,{status:'completed',settled:true});
  const before=f.states.root.goal;
  const changed=await f.goals.control('root',{action:'update',objective:'Continue the same research with the later direction.',expectedRevision:before.revision,requestId:'edit-objective'});
  assert.deepEqual(changed.goal.completionCriteria,criteria);
  assert.equal(changed.goal.completionMode,'manual');
  assert.equal(changed.goal.status,'paused');
  assert.ok(changed.goal.generation>before.generation);
  const cleared=await f.goals.control('root',{action:'update',completionMode:'objective',completionCriteria:[],expectedRevision:changed.goal.revision,requestId:'clear-criteria'});
  assert.deepEqual(cleared.goal.completionCriteria,[]);
  assert.equal(cleared.goal.completionMode,'objective');
  assert.equal(cleared.goal.status,'paused');
  assert.equal(f.providerCalls,0);
});

test('old completed goals are not reopened when completion settings become available',async t=>{
  const f=fixture(t,{status:'completed'});
  const old={summary:'Already finished.',evidence:'Historical completed work.'};
  delete f.states.root.goal.completionMode;
  delete f.states.root.goal.completionCriteria;
  f.states.root.goal.completionEvidence=old;
  f.run.goalCompletion={...old,goalId:'fixture-goal',generation:1,runId:'turn',nodeId:'agent'};
  Object.assign(f.run,{status:'completed',settled:true});
  const historical=structuredClone(f.states.root.goal);
  await f.goals.init();
  await f.goals.settled('root',structuredClone(f.run));
  assert.equal(f.states.root.goal.status,'completed');
  assert.deepEqual(f.states.root.goal,historical);
  assert.deepEqual(f.states.root.goal.completionEvidence,old);
  assert.equal(f.read().completionMode,'objective');
  assert.equal(f.providerCalls,0);
});

test('strict goal input accepts completion policy and rejects invalid new values',()=>{
  const configured=validateGoalInput({objective,completionMode:'manual',completionCriteria:criteria});
  assert.equal(configured.completionMode,'manual');
  assert.deepEqual(configured.completionCriteria,criteria);
  assert.throws(()=>validateGoalInput({objective,completionMode:'automatic'}),{code:'GOAL_COMPLETION_INVALID'});
  assert.throws(()=>validateGoalInput({objective,completionCriteria:'one paragraph'}),{code:'GOAL_COMPLETION_INVALID'});
});
