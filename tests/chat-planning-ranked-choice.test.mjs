import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {CHAT_PLANNING_MODULES, createChatPlanningPass} from '../lib/chat-planning-pass.mjs';
import {createChatPlanningProviderInvoker, chatPlanningArtifactSchema} from '../lib/chat-planning-provider.mjs';
import {normalizeOutputSchema} from '../lib/response-profile.mjs';
import {compatibleWireOutputSchema} from '../lib/provider-output-schema.mjs';

const comparison = CHAT_PLANNING_MODULES.find(row=>row.artifact==='revised-choice');
const scope = {taskId:'fixture-task',runId:'fixture-run',nodeId:'fixture-node'};
const snapshot = {taskId:scope.taskId,revision:55,focus:'active',ready:['first','second','third','fourth'],receipts:[],
  actions:['active','first','second','third','fourth','finished'].map(id=>({id,objective:'Fixture '+id,
    dependsOn:[],state:id==='active'?'active':id==='finished'?'observed':'pending'}))};

async function assess(rankedChoices, extra={}) {
  const text=JSON.stringify({artifact:{status:'proposed',reason:'PRIVATE_COMPARISON_REASON',sourceRefs:[],rankedChoices,...extra}});
  const events=[],writes=[];let requests=0;
  const invoke=createChatPlanningProviderInvoker({...scope,model:'fixture',cwd:'fixture',assertAdmission:()=>{},
    runtime:{async runAgent() {requests++;return {output:text,usage:{inputTokens:10,outputTokens:20,totalTokens:30}};}}});
  const pass=createChatPlanningPass({mode:'on',...scope,assertAdmission:()=>{},read:()=>structuredClone(snapshot),
    invoke,emit:e=>events.push(e),commit:async change=>{writes.push(change);return {taskId:scope.taskId,revision:change.expectedRevision+1};}});
  const result=await pass.run(comparison.id);
  assert.equal(requests,1);
  const last=events.at(-1);
  assert.equal(last.providerDiagnostics.outputSha256,createHash('sha256').update(text).digest('hex'));
  assert.equal(last.providerDiagnostics.outputChars,text.length);
  assert.equal(last.providerDiagnostics.parseOutcome,'parsed');
  assert.equal(last.usage.totalTokens,30);
  assert.doesNotMatch(JSON.stringify(events),/PRIVATE_COMPARISON_REASON/);
  return {result,last,writes};
}

test('ranked choices preserve every explicitly compared eligible ID and choose the first even when it is not the current focus',async()=>{
  const {result,writes}=await assess(['third','active','first','second','fourth']);
  assert.equal(result.status,'completed');
  assert.equal(writes.length,1);
  assert.equal(writes[0].expectedRevision,55);
  assert.equal(writes[0].proposal.focus,'third');
  assert.deepEqual(writes[0].proposal.alternatives,['third','active','first','second','fourth']);
  const repeated=await assess(['third','active','third','first']);
  assert.deepEqual(repeated.writes[0].proposal.alternatives,['third','active','first']);
});

test('incomplete or foreign comparisons supply bounded diagnostics without a commit or extra provider turn',async()=>{
  for(const [ranked,extra,field] of [
    [undefined,{},'shape'], [['first'],{},'tooFew'], [['first','first'],{},'noDistinctComparator'],
    [['first','finished'],{},'outOfScope'], [['first','unrelated'],{},'outOfScope'],
    [['first','second'],{focus:'third'},'shape'], [['first','second'],{status:'needs-evidence'},'needsEvidence'],
    [['first','second','third','fourth','active','first'],{},'tooMany'],
  ]) {
    const {result,last,writes}=await assess(ranked,extra);
    assert.equal(result.code,'PLANNING_ARTIFACT_INVALID');
    assert.equal(last.validationField,'rankedChoices.'+field);
    assert.equal(writes.length,0);
  }
});

test('native comparison schema carries one eligible-ID enum as the candidate set grows',()=>{
  const [small, large] = [64, 2048].map(count => {
    const ids=Array.from({length:count},(_,i)=>'candidate_'+String(i).padStart(5,'0'));
    const current={...snapshot,focus:null,ready:ids,actions:ids.map(id=>({id,state:'pending',dependsOn:[]}))};
    const schema=compatibleWireOutputSchema(normalizeOutputSchema(chatPlanningArtifactSchema(comparison,current)));
    const encoded=JSON.stringify(schema),choices=schema.properties.artifact.anyOf[0].properties.rankedChoices;
    assert.deepEqual(choices.items.enum,ids);
    assert.equal(choices.maxItems,count);
    assert.equal(encoded.split(ids[0]).length-1,1);
    choices.items.enum = [];
    delete choices.maxItems;
    return schema;
  });
  assert.deepEqual(large, small, 'Only the eligible IDs and their count change the wire schema.');
});

test('valid large eligible sets use native-capacity fallback while the full ledger still rejects foreign choices',async()=>{
  const actions=Array.from({length:4096},(_,i)=>({id:'candidate_'+String(i).padStart(5,'0'),objective:'Choose an action',state:'pending',dependsOn:[]}));
  const ids=actions.map(row=>row.id),large={...snapshot,focus:null,ready:ids,actions};
  for(const module of CHAT_PLANNING_MODULES.filter(row=>['grounded-choice','revised-choice'].includes(row.artifact))) {
    for(const foreign of [false,true]) {
      const requested=foreign?'not-in-directory':ids.at(-1),events=[],writes=[];
      const choice=module.artifact==='revised-choice'?{rankedChoices:[requested,ids[0]]}:{focus:requested};
      const wire=JSON.stringify({artifact:{status:'proposed',reason:'Compare eligible steps.',sourceRefs:[],...choice}});
      const invoke=createChatPlanningProviderInvoker({...scope,cwd:'fixture',model:'fixture',assertAdmission:()=>{},
        runtime:{async runAgent(options) {
          const schema=compatibleWireOutputSchema(normalizeOutputSchema(options.outputSchema));
          const proposed=schema.properties.artifact.anyOf[0].properties;
          assert.equal((proposed.focus||proposed.rankedChoices.items).enum,undefined);
          assert.match(options.prompt, /host checks the full set/);
          assert.ok(options.prompt.includes(ids[0])&&options.prompt.includes(ids.at(-1)));
          return {output:wire};
        }}});
      const pass=createChatPlanningPass({mode:'on',...scope,assertAdmission:()=>{},read:()=>large,invoke,emit:e=>events.push(e),
        commit:async change=>{writes.push(change);return {taskId:scope.taskId,revision:change.expectedRevision+1};}});
      const result=await pass.run(module.id);
      assert.equal(events.at(-1).providerDiagnostics.choiceValidation,'host-eligible-actions');
      assert.equal(writes.length,foreign?0:1);
      if(foreign) assert.equal(result.status,'failed');
      else assert.equal(result.actionId,requested);
    }
  }
});
