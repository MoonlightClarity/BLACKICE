import assert from 'node:assert/strict';
import test from 'node:test';
import {createChatPlanningPass} from '../lib/chat-planning-pass.mjs';

const grounding = 'builtin-task-grounding';
const analysis = 'builtin-structured-analysis';
const recommendation = {moduleId:grounding,focus:'beta',reason:'Second option has recent evidence',sourceRefs:['seen']};

function fixture({failCommit=false}={}) {
  const ledger = {
    taskId:'task',revision:1,focus:'alpha',ready:['alpha','beta'],
    actions:['alpha','beta'].map(id=>({id,objective:id,state:'pending',dependsOn:[]})),
    receipts:[{id:'seen',state:'returned',taskId:'task'}],
  };
  const requests = [];
  function forRun(runId) {
    return createChatPlanningPass({mode:'on',taskId:ledger.taskId,runId,nodeId:'agent',
      read:()=>structuredClone(ledger),assertAdmission(){},
      invoke:async input=>{
        requests.push(input);
        const {focus,reason,sourceRefs}=recommendation;
        const output=input.module.id===analysis
          ? {status:'proposed',focus:'alpha',reason:'Reconsidered after comparing alternatives',sourceRefs:[],alternatives:['alpha','beta']}
          : {status:'proposed',focus,reason,sourceRefs};
        return {transport:'completed',output};
      },
      commit:async ({expectedRevision,proposal})=>{
        if (failCommit && proposal.moduleId===grounding) throw new Error('commit failed');
        assert.equal(expectedRevision,ledger.revision);
        ledger.revision++;
        ledger.planningChoice=structuredClone(proposal);
        return {taskId:ledger.taskId,revision:ledger.revision};
      },
    });
  }
  return {ledger,requests,forRun};
}

test('structured analysis sees its committed grounding recommendation alongside the original execution focus',async()=>{
  const {forRun,requests}=fixture(), pass=forRun('turn1');
  assert.equal((await pass.run(grounding)).status,'completed');
  assert.equal((await pass.run(analysis)).actionId,'alpha');
  assert.equal(requests[0].snapshot.advisoryGroundingChoice,undefined);
  assert.equal(requests[1].snapshot.focus,'alpha');
  assert.equal(requests[1].snapshot.revision,2);
  assert.deepEqual(requests[1].snapshot.advisoryGroundingChoice,recommendation);
});

test('intervening directory revision or another run cannot supply grounding advice',async()=>{
  for(const interveningRevision of [true,false]){
    const {forRun,ledger,requests}=fixture(), pass=forRun('turn1');
    assert.equal((await pass.run(grounding)).status,'completed');
    if(interveningRevision)ledger.revision++;
    const current=interveningRevision?pass:forRun('turn2');
    assert.equal((await current.run(analysis)).status,'completed');
    assert.equal(Object.hasOwn(requests.at(-1).snapshot,'advisoryGroundingChoice'),false);
  }
});

test('a failed grounding commit leaves analysis without a recommendation',async()=>{
  const {forRun,requests}=fixture({failCommit:true}), pass=forRun('turn1');
  assert.equal((await pass.run(grounding)).status,'failed');
  assert.equal((await pass.run(analysis)).status,'completed');
  assert.equal(Object.hasOwn(requests.at(-1).snapshot,'advisoryGroundingChoice'),false);
});
