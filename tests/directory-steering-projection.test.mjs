import test from 'node:test';
import assert from 'node:assert/strict';
import {TaskActionDirectory} from '../lib/task-action-directory.mjs';

test('bounded worker prompt carries the accepted steer through a revision-bound top-level replan', async () => {
  const ledger = new TaskActionDirectory({taskId:'steer-prompt',objective:'Investigate the issue'});
  const issue = args => ledger.handleModelTool(args, {expectedActionRevision:ledger.read().actionRevision});
  const stage = id => ({id,objective:'Inspect '+id,dependsOn:[]});
  assert.equal(Object.hasOwn(ledger.promptView(),'steeringRepair'),false);
  await issue({action:'plan',actions:[stage('old'),stage('unstarted')]});
  await issue({action:'focus',id:'old'});
  await ledger.execute({name:'relay_workspace',arguments:{action:'read'}},async()=>({success:true}),
    {runId:'initial-run',nodeId:'agent'});
  const previous = ledger.promptView();
  await ledger.steer({runId:'initial-run'});
  const before = ledger.read(), view = ledger.promptView();
  assert.deepEqual(view.steering,before.steering);
  assert.equal(view.steering.runId,'initial-run');
  assert.equal(view.steering.requiresReplan,true);
  assert.equal(view.revision,before.revision);
  assert.equal(view.actionRevision,before.actionRevision);
  assert.equal(view.steeringRepair.tool,'relay_directory_action');
  assert.equal(view.steeringRepair.action,'plan');
  assert.match(view.steeringRepair.instruction,/accepted user direction/);
  assert.equal(ledger.finalStatus().reason,'replan-required');
  const repair = {action:view.steeringRepair.action,actions:[stage('new')]};
  await assert.rejects(ledger.handleModelTool(repair,{expectedActionRevision:previous.actionRevision}),{code:'DIRECTORY_CHANGED'});
  assert.deepEqual(ledger.read(),before);
  await ledger.handleModelTool(repair,{expectedActionRevision:view.actionRevision});
  const after = ledger.read(), projected = ledger.promptView();
  assert.equal(projected.steering.requiresReplan,false);
  assert.equal(Object.hasOwn(projected,'steeringRepair'),false);
  assert.equal(projected.steering.runId,'initial-run');
  assert.deepEqual(after.receipts,before.receipts);
  assert.deepEqual(after.actions.find(a=>a.id==='old'),before.actions.find(a=>a.id==='old'));
  assert.deepEqual(after.ready,['new']);
  assert.equal(after.actions.some(a=>a.id==='unstarted'),false);
});
