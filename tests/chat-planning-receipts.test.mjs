import test from 'node:test';
import assert from 'node:assert/strict';
import {CHAT_PLANNING_MODULES,createChatPlanningPass,planningChoiceIds} from '../lib/chat-planning-pass.mjs';
import {chatPlanningArtifactSchema} from '../lib/chat-planning-provider.mjs';
import {compatibleWireOutputSchema} from '../lib/provider-output-schema.mjs';
import {normalizeOutputSchema} from '../lib/response-profile.mjs';

const [decompose,ground] = CHAT_PLANNING_MODULES;
const scope = {taskId:'large-task',runId:'current-run',nodeId:'agent'};
const returned = id => ({id:'receipt-'+id,taskId:scope.taskId,runId:'old-run',nodeId:'old-node',
  state:'returned',actionId:null,tool:'relay_browser',success:true,observationOnly:true});
const proposal = ref => ({status:'proposed',focus:'next',reason:'Use the observed evidence',
  sourceRefs:[ref],actions:[{id:'next',objective:'Inspect the selected next step',dependsOn:[]}]});

function history() {
  const receipts = Array.from({length:8193},(_,i)=>returned(i+1));
  Object.assign(receipts[1],{actionId:'active',state:'unknown',observationOnly:false,success:undefined});
  Object.assign(receipts[2],{actionId:'active',success:false,code:'READ_FAILED'});
  Object.assign(receipts[3],{state:'unknown',observationOnly:false,canLinkRead:true});
  Object.assign(receipts[4],{linkedByActionId:'active',success:true});
  const actions = [
    {id:'parent',objective:'Handle application',state:'decomposed',dependsOn:[]},
    {id:'old',objective:'Inspect earlier path',state:'blocked',parentId:'parent',dependsOn:[],
      observation:{receipts:['receipt-6'],qualification:{candidateRows:[{sourceReceipt:'receipt-7'}]}}},
    {id:'active',objective:'Attempt current application',state:'active',authority:'human',dependsOn:[],
      parentId:'parent',replaces:['old'],sourceRefs:['receipt-1','receipt-5'],notes:[{receipts:['receipt-8'],checkResults:[{receipt:'receipt-9'}]}]},
    {id:'next',objective:'Inspect the selected next step',state:'pending',dependsOn:[]}
  ];
  return {taskId:scope.taskId,revision:16900,focus:'active',ready:['next'],actions,
    receipts:[...receipts,{...returned(8194),taskId:'foreign-task'}],
    planningChoice:{focus:'active',sourceRefs:['receipt-10']}};
}

async function run(snapshot, response, {decision='Use receipt-11', module=decompose}={}) {
  let offered,committed;
  const pass=createChatPlanningPass({mode:'on',...scope,read:async()=>snapshot,assertAdmission:()=>{},
    invoke:async input=>{offered=input.snapshot;return{transport:'completed',output:response(offered)};},
    commit:async call=>{committed=call.proposal;return{taskId:scope.taskId,revision:snapshot.revision+1};}});
  const outcome=await pass.run(module.id,{decision});
  return {offered,committed,outcome};
}

test('long histories preserve old cited, unresolved, failed and recent planning evidence and exact recursive action identity',async()=>{
  const full=history(), before=structuredClone(full);
  const {offered,committed,outcome}=await run(full,()=>proposal('receipt-3'));
  assert.equal(outcome.status,'completed');
  assert.equal(committed.sourceRefs[0],'receipt-3','A returned failure can support an advisory choice.');
  assert.deepEqual(full,before);
  assert.deepEqual(offered,(await run(full,()=>proposal('receipt-3'))).offered);
  assert.deepEqual(offered.receiptCoverage,{total:8193,included:32,omitted:8161,
    omittedCited:0,omittedUnresolvedEffects:0,omittedFailedReturns:0,
    source:'bounded-planning-view',history:'The full Directory retains the omitted receipts.'});
  const ids=offered.receipts.map(row=>row.id);
  for(const n of [1,2,3,5,6,7,8,9,10,11,8193]) assert(ids.includes('receipt-'+n),'missing receipt-'+n);
  assert(!ids.includes('receipt-8194'));
  assert.deepEqual(offered.receipts.find(row=>row.id==='receipt-5').linkedByActionId,'active');
  const active=offered.actions.find(action=>action.id==='active');
  assert.equal(active.parentId,'parent');assert.deepEqual(active.replaces,['old']);assert.deepEqual(active.sourceRefs,['receipt-1','receipt-5']);
  assert.deepEqual(planningChoiceIds(offered),planningChoiceIds(full));
  assert(!planningChoiceIds(offered).includes('active'));

  assert.throws(()=>normalizeOutputSchema(chatPlanningArtifactSchema(decompose,full)),{code:'INVALID_OUTPUT_SCHEMA'},
    'Sending the full historical enum would exceed the native schema limit before the turn starts.');
  const wire=compatibleWireOutputSchema(normalizeOutputSchema(chatPlanningArtifactSchema(decompose,offered)));
  for(const branch of wire.properties.artifact.anyOf) {
    const allowed=branch.properties.sourceRefs.items.enum;
    assert.deepEqual(allowed,offered.receipts.filter(row=>row.state==='returned').map(row=>row.id));
    assert(!allowed.includes('receipt-2'));assert(!allowed.includes('receipt-8194'));
  }
  assert(Buffer.byteLength(JSON.stringify(wire))<4000);
});

test('fallback output cannot cite a deferred, foreign, unresolved or injected ID; all canonical receipts remain available',async()=>{
  const full=history();
  for(const ref of ['receipt-423','receipt-8194','receipt-2','injected']) {
    const {outcome,committed}=await run(full,view=>{
      view.receipts.push({...returned(423),id:ref});
      return proposal(ref);
    });
    assert.equal(outcome.code,'PLANNING_RECEIPT_SCOPE');assert.equal(committed,undefined);
  }
  const {outcome}=await run(full,()=>proposal('receipt-423'),{decision:'Inspect receipt-423 explicitly.'});
  assert.equal(outcome.status,'completed');
  assert.equal(full.receipts.length,8194);
});

test('a same-revision grounding citation survives analysis after its explicit mention leaves the decision',async()=>{
  const full=history(), seen=[];
  // An interrupted observational read is not an unresolved external effect.
  full.receipts[1].observationOnly=true;
  const pass=createChatPlanningPass({mode:'on',...scope,read:async()=>({...full}),assertAdmission:()=>{},
    invoke:async ({snapshot,module})=>{
      seen.push(snapshot);
      const answer={status:'proposed',focus:'next',reason:'Use current evidence',sourceRefs:['receipt-423'],
        ...(module.artifact==='revised-choice'?{alternatives:['active','next']}:{})};
      return {transport:'completed',output:answer};
    },commit:async()=>({taskId:scope.taskId,revision:++full.revision})});
  assert.equal((await pass.run(ground.id,{decision:'Inspect receipt-423'})).status,'completed');
  assert.equal((await pass.run('builtin-structured-analysis',{decision:'Compare both ready actions.'})).status,'completed');
  assert.deepEqual(seen[1].advisoryGroundingChoice.sourceRefs,['receipt-423']);
  assert(seen[1].receipts.some(row=>row.id==='receipt-423'));
  assert(planningChoiceIds(seen[1]).includes('active'));
});

test('oversubscribed citations and uncertainty report exact deferrals and never authorize active focus',async()=>{
  const full=history(),focus=full.actions.find(a=>a.id==='active');
  focus.sourceRefs=Array.from({length:100},(_,i)=>'receipt-'+(i+101));
  for(let i=600;i<680;i++) Object.assign(full.receipts[i],{actionId:'active',state:'unknown',success:undefined,observationOnly:false});
  for(let i=680;i<730;i++) Object.assign(full.receipts[i],{state:'returned',success:false});
  const {offered,outcome}=await run(full,()=>({status:'proposed',reason:'Work',focus:'active',sourceRefs:[]}),{module:ground});
  assert.equal(outcome.code,'PLANNING_ACTION_NOT_PENDING');
  const visible=new Set(offered.receipts.map(row=>row.id)), deferred=full.receipts.filter(row=>row.taskId===scope.taskId&&!visible.has(row.id));
  const active=offered.actions.find(a=>a.id==='active');
  assert.equal(active.deferredSourceRefCount,100-active.sourceRefs.length);
  assert(active.sourceRefs.every(id=>visible.has(id)));
  assert(offered.receiptCoverage.omittedCited>=active.deferredSourceRefCount);
  assert.equal(offered.receiptCoverage.omittedUnresolvedEffects,deferred.filter(r=>r.state==='unknown'&&!r.observationOnly&&!r.canLinkRead).length);
  assert.equal(offered.receiptCoverage.omittedFailedReturns,deferred.filter(r=>r.state==='returned'&&r.success===false).length);
  assert.deepEqual(planningChoiceIds(offered),planningChoiceIds(full));
  assert.equal(offered.receipts.length,32);
});
