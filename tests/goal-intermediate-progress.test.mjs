import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {ConversationGoals} from '../lib/conversation-goals.mjs';
import {assessGoalProgress} from '../lib/goal-recovery-policy.mjs';

const objective = 'Update the requested form fields, then verify the remaining work.';
const reply = page => ({success:true,contentItems:[{type:'inputText',text:JSON.stringify(page)}]});
function page(value='',options={}) {
  const url=options.url||'https://fixture.test/form';
  return {tabId:'tab-1',url,documentId:options.documentId||'document-1',
    ...(options.protectedContent?{protectedContent:true}:{}),
    frames:[{url:options.frameUrl||url,elements:[{
      ref:options.ref||'field-1',name:options.name||'Fixture field',
      tag:options.tag||'input',type:options.type||'text',value,
    }]}]};
}
function fixture({milestones=[]}={}) {
  const engine=new EventEmitter();
  Object.assign(engine,{runs:new Map(),persist:async()=>{},markRunDirty:()=>{}});
  const states={root:{goal:{
    id:'goal',generation:1,revision:1,status:'active',objective,
    currentRunId:'turn',noProgressTurns:7,noVerifiedMilestoneTurns:7,
    milestones:[...milestones],lastToolEvidence:[],maxTurns:null,maxMinutes:null,deadlineAt:null,
  }}};
  const conversations={states,changeState:async(id,value)=>{states[id]={...states[id],...structuredClone(value)};}};
  const goals=new ConversationGoals({engine,conversations,autoStart:false});
  const run={id:'turn',taskId:'root',status:'running',settled:false,
    goal:{id:'goal',generation:1,objective},nodes:{agent:{status:'running'}}};
  engine.runs.set(run.id,run);
  let result;
  const wrapped=goals.wrapTools(run,'agent',async call=>call.name==='relay_goal'
    ? goals.handle(run,'agent',call) : result);
  return {engine,states,goals,run,
    async browser(args,next,extra={}) {
      result=next;return wrapped({name:'relay_browser',arguments:args,...extra});
    },
    async report(evidence='The fixture report preserves its own independently stated context.') {
      return wrapped({name:'relay_goal',arguments:{action:'progress',
        summary:'The form remains in progress.',evidence,nextAction:'Verify the remaining work.'}});
    },
    async settle() {
      Object.assign(run,{status:'completed',settled:true,finishedAt:new Date().toISOString()});
      run.nodes.agent.status='completed';
      // Real engine events contain snapshots; the native observations belong to the live run.
      await goals.settled('root',structuredClone(run));
      return states.root.goal;
    },
  };
}
async function change(env,{action='fill',before=page(),after=page('new value'),value='new value',extra={}}={}) {
  await env.browser({action:'snapshot',tabId:'tab-1'},reply(before),extra);
  return env.browser({action,tabId:'tab-1',ref:'field-1',
    ...(action==='fill'?{text:value}:{value})},reply(after),extra);
}
function unchangedReportState(env,goal) {
  assert.equal(env.run.goalProgress,undefined,'Host evidence must not invent a model report.');
  assert.equal(goal.lastEvidence,undefined);
  assert.equal(goal.lastMilestone,undefined);
  assert.equal(goal.completionEvidence,undefined);
  assert.equal(goal.status,'active','An intermediate field edit cannot finish the Goal.');
}

for(const action of ['fill','select'])test('native '+action+' delta advances settlement without an optional progress report',async()=>{
  const env=fixture(),options=action==='select'?{tag:'select',type:'select-one'}:{};
  const result=await change(env,{action,before:page('',options),after:page('new value',options)});
  assert.equal(result.success,true);
  const goal=await env.settle();
  assert.equal(goal.noProgressTurns,0);
  assert.equal(goal.noVerifiedMilestoneTurns,0);
  assert.equal(goal.lastProgressBasis,'host_observed_intermediate');
  assert.equal(goal.milestones.length,1);
  assert.match(goal.milestones[0],/^[a-f0-9]{64}$/);
  unchangedReportState(env,goal);
});

test('native field evidence does not require a later report to quote the field name or value',async()=>{
  const env=fixture();
  await change(env);
  assert.equal((await env.report()).success,true);
  const original=structuredClone(env.run.goalProgress);
  assert.equal(original.observedMilestone,undefined);
  const goal=await env.settle();
  assert.equal(goal.noProgressTurns,0);
  assert.equal(goal.lastProgressBasis,'host_observed_intermediate');
  assert.deepEqual(env.run.goalProgress,original,'Existing model report text remains original.');
  assert.equal(goal.lastEvidence.evidence,original.evidence);
  assert.equal(goal.status,'active');
  assert.equal(goal.completionEvidence,undefined);
});

test('an existing report naming an observed field remains compatible',async()=>{
  const env=fixture();
  await change(env);
  assert.equal((await env.report('Fixture field now reads new value.')).success,true);
  const original=structuredClone(env.run.goalProgress);
  assert.match(original.observedMilestone,/^[a-f0-9]{64}$/);
  const goal=await env.settle();
  assert.equal(goal.noProgressTurns,0);
  assert.deepEqual(goal.milestones,[original.observedMilestone]);
  assert.deepEqual(env.run.goalProgress,original);
});

test('all native field keys persist and cannot be credited again in a successor',async()=>{
  const env=fixture();
  await change(env);
  await change(env,{before:page('',{name:'Second field'}),after:page('new value',{name:'Second field'})});
  const first=await env.settle();
  assert.equal(first.milestones.length,2);
  assert.equal(new Set(first.milestones).size,2);
  const successor=fixture({milestones:first.milestones});
  await change(successor);
  await change(successor,{before:page('',{name:'Second field'}),after:page('new value',{name:'Second field'})});
  const repeated=await successor.settle();
  assert.equal(repeated.noProgressTurns,8);
  assert.equal(repeated.noVerifiedMilestoneTurns,8);
  assert.deepEqual(repeated.milestones,first.milestones);
});

const negatives=[
  ['unchanged value',{before:page('new value')}],
  ['returned value mismatch',{after:page('different value')}],
  ['document changed',{after:page('new value',{documentId:'document-2'})}],
  ['page URL changed',{after:page('new value',{url:'https://fixture.test/other'})}],
  ['frame URL changed',{after:page('new value',{frameUrl:'https://fixture.test/other-frame'})}],
  ['reference changed',{after:page('new value',{ref:'field-2'})}],
  ['field name changed',{after:page('new value',{name:'Other field'})}],
  ['password field',{before:page('',{type:'password'}),after:page('new value',{type:'password'})}],
  ['protected content',{after:page('new value',{protectedContent:true})}],
  ['blank requested value',{value:' ',after:page(' ')}],
  ['namespaced tool imitation',{extra:{namespace:'external-plugin'}}],
];
for(const [label,options] of negatives)test(label+' does not receive native intermediate credit',async()=>{
  const env=fixture();await change(env,options);
  const goal=await env.settle();
  assert.equal(goal.noProgressTurns,8);
  assert.equal(goal.noVerifiedMilestoneTurns,8);
  assert.deepEqual(goal.milestones,[]);
  unchangedReportState(env,goal);
});

test('a failed fill with a changed-looking payload remains uncertain and receives no field credit',async()=>{
  const env=fixture();
  await env.browser({action:'snapshot',tabId:'tab-1'},reply(page()));
  await env.browser({action:'fill',tabId:'tab-1',ref:'field-1',text:'new value'},
    {...reply(page('new value')),success:false,code:'BROWSER_ACTION_FAILED'});
  const receipts=structuredClone(env.states.root.goalUnresolvedEffects);
  assert.equal(receipts.length,1);
  assert.equal(receipts[0].kind,'uncertain_external_effect');
  const goal=await env.settle();
  assert.equal(goal.noProgressTurns,8);
  assert.deepEqual(goal.milestones,[]);
  assert.deepEqual(env.states.root.goalUnresolvedEffects,receipts);
});

test('new field progress preserves a separate unknown effect and its replay guard',async()=>{
  const env=fixture();
  const uncertain={action:'click',tabId:'tab-1',ref:'submit-1'};
  await env.browser(uncertain,{success:false,code:'BROWSER_ACTION_FAILED',
    contentItems:[{type:'inputText',text:'The browser connection ended before confirmation.'}]});
  const receipts=structuredClone(env.states.root.goalUnresolvedEffects);
  assert.equal(receipts.length,1);
  await change(env);
  const goal=await env.settle();
  assert.equal(goal.noProgressTurns,0);
  assert.equal(goal.status,'active');
  assert.equal(goal.completionEvidence,undefined);
  assert.deepEqual(env.states.root.goalUnresolvedEffects,receipts);
  const replay=await env.browser(uncertain,reply(page('new value')));
  assert.equal(replay.success,false);
  assert.equal(replay.code,'GOAL_EFFECT_UNRESOLVED');
  assert.equal(replay.actionDispatched,false);
});

test('a superseded Goal generation cannot claim its old native field delta',async()=>{
  const env=fixture();await change(env);
  env.states.root.goal.generation=2;
  const goal=await env.settle();
  assert.equal(goal.generation,2);
  assert.equal(goal.noProgressTurns,8);
  assert.deepEqual(goal.milestones,[]);
});

test('successful observation and model prose alone do not reset diagnostic counters',async()=>{
  const env=fixture();
  await env.browser({action:'snapshot',tabId:'tab-1'},reply(page('new value')));
  await env.report('Fixture field now reads new value, according to the proposed progress narrative.');
  const goal=await env.settle();
  assert.equal(goal.noProgressTurns,8);
  assert.deepEqual(goal.milestones,[]);
  assert.equal(goal.completionEvidence,undefined);
});

test('assessment accepts only fresh native intermediate keys and keeps commit precedence',()=>{
  const a='a'.repeat(64),b='b'.repeat(64),c='c'.repeat(64),goal={milestones:[a]};
  const result=assessGoalProgress(goal,{},undefined,[],[a,b,b,'untrusted',null,42]);
  assert.equal(result.progress,true);
  assert.equal(result.progressKind,'host_observed_intermediate');
  assert.deepEqual(result.observedIntermediateKeys,[b]);
  assert.equal(result.observedMilestone,b);
  const committed=assessGoalProgress(goal,{},undefined,[c],[b]);
  assert.equal(committed.progressKind,'host_confirmed_commit');
  assert.equal(committed.observedMilestone,c);
  assert.deepEqual(committed.verifiedCommitKeys,[c]);
  for(const malformed of [null,{},'not-an-array',[]]) {
    const absent=assessGoalProgress(goal,{},undefined,[],malformed);
    assert.equal(absent.progress,false);
    assert.deepEqual(absent.observedIntermediateKeys,[]);
  }
});
