import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {HarnessEngine} from '../lib/engine.mjs';
import {ConversationArchive} from '../lib/conversations.mjs';
import {ConversationGoals} from '../lib/conversation-goals.mjs';
import {goalRecoveryData} from '../lib/goal-work-context.mjs';

const graph={id:'checkpoint-freshness',name:'Checkpoint freshness',nodes:[
  {id:'input',type:'input',name:'Input'},
  {id:'agent',type:'agent',name:'Worker',model:'fixture-model',prompt:'Complete the authorized artifact and preserve prior receipts.'},
  {id:'output',type:'output',name:'Output'}],
  edges:[{source:'input',target:'agent'},{source:'agent',target:'output'}],settings:{planningMode:'off',maxParallel:1}};
const waitFor=async fn=>{
  const deadline=Date.now()+7000;
  while(Date.now()<deadline){const value=await fn();if(value)return value;await new Promise(resolve=>setTimeout(resolve,5));}
  assert.fail('Goal did not reach the expected settled state.');
};
class Runtime extends EventEmitter {
  constructor(execute){super();this.execute=execute;this.calls=[];}
  status(){return{connected:true,authenticated:true,defaultModel:'fixture-model',models:[{id:'fixture-model',supportsTools:true}]};}
  async runAgent(options){this.calls.push(options);return this.execute(options,this.calls.length);}
}
async function fixture(t,execute){
  const cwd=await mkdtemp(path.join(tmpdir(),'blackice-goal-freshness-')),dataDir=path.join(cwd,'data');
  const runtime=new Runtime(execute),engine=await new HarnessEngine({runtime,dataDir,defaultCwd:cwd}).init();
  const conversations=await new ConversationArchive({dataDir,engine}).init();
  const goals=await new ConversationGoals({engine,conversations,continuationDelayMs:5}).init();
  t.after(async()=>{await goals.close();await engine.close();await conversations.close();await rm(cwd,{recursive:true,force:true});});
  return{cwd,runtime,engine,conversations,goals};
}
const tool=(options,name,args,id)=>options.onToolCall({name,arguments:args,...(id?{callId:id}:{})});
const goalRead=async options=>{
  const result=await tool(options,'relay_goal',{action:'read'});
  assert.equal(result.success,true);return JSON.parse(result.contentItems[0].text);
};

for(const location of ['same-turn','successor-before-new-report'])test('later tool activity preserves evidence and requires proposal revalidation: '+location,async t=>{
  const summary='The prior receipt is available.',evidence='Existing receipt.txt preserves the independent result RECEIPT-71.',nextAction='Create the requested output.txt artifact.';
  let rootId,writes=0,expectedReportRun;
  const env=await fixture(t,async(options,index)=>{
    const read=await goalRead(options),goal=read.goal;
    rootId??=goal.conversationId;
    const progress=async()=>{
      const result=await tool(options,'relay_goal',{action:'progress',summary,evidence,nextAction});
      assert.equal(result.success,true);
      expectedReportRun=env.goals.raw(rootId).lastEvidence.runId;
    };
    if(index===1){
      await progress();
    }else if(index===2){
      assert.equal(goal.previousNextAction,nextAction);
      if(location==='same-turn')await progress();
      const before=await goalRead(options),revision=before.goal.revision,generation=before.goal.generation;
      const write=await tool(options,'relay_workspace',{action:'write',path:path.join(env.cwd,'output.txt'),text:'Artifact created exactly once.'},'create-output');
      assert.equal(write.success,true);writes++;
      assert.equal(env.goals.raw(rootId).revision,revision,'A tool completion must not add a Goal persistence write.');
      const live=await goalRead(options),record=live.goal.lastEvidence;
      assert.equal(record.runId,expectedReportRun);
      assert.equal(record.summary,summary);assert.equal(record.evidence,evidence);assert.equal(record.nextAction,nextAction);
      assert(record.laterToolActivity,'The live checkpoint must disclose the later completed tool operation.');
      assert.equal(record.laterToolActivity.count,1);
      assert.equal(record.laterToolActivity.lastTool,'relay_workspace');
      assert.equal(record.laterToolActivity.lastAction,'write');
      assert.equal(record.laterToolActivity.lastRunId,live.goal.currentRunId);
      assert.equal(live.goal.generation,generation);assert.equal(live.goal.status,'active');
      assert.equal(live.continuity.latestCheckpoint.status,'model-reported-unverified');
      assert(!Object.hasOwn(record.laterToolActivity,'attempted')&&!Object.hasOwn(record.laterToolActivity,'completed'));
      const checked=await tool(options,'relay_workspace',{action:'read',path:path.join(env.cwd,'receipt.txt')},'read-prior-receipt');
      assert.equal(checked.success,true);
      const after=await goalRead(options);
      assert.equal(after.goal.lastEvidence.laterToolActivity.count,2);
      assert.equal(after.goal.lastEvidence.laterToolActivity.lastAction,'read');
      assert.equal(after.goal.lastEvidence.evidence,evidence,'Later activity does not invalidate a previously recorded business fact.');
      assert.equal(after.goal.revision,revision);
    }else{
      assert.equal(index,3);
      assert.equal(goal.lastEvidence.runId,expectedReportRun);
      assert.equal(goal.lastEvidence.evidence,evidence);
      assert.equal(goal.lastEvidence.nextAction,nextAction);
      assert.equal(goal.lastEvidence.laterToolActivity.count,2,'Settlement must persist the actual later-activity marker.');
      assert.equal(goal.previousNextAction,null,'A proposal predating later activity is not a repeated-unattempted-action comparator.');
      assert.doesNotMatch(goal.lastReason,/next-action proposal repeated/);
      assert.match(options.prompt,/Later tool results followed the saved next-action proposal/);
      assert.match(options.prompt,/not proof that no useful work or completed outcome exists/);
      assert.match(options.developerInstructions,/progress is nonterminal/i);
      const recovery=env.goals.recoveryContext(env.engine.runs.get(goal.currentRunId));
      assert.equal(recovery.checkpoints.at(-1).laterToolActivity.count,2);
      assert.equal(recovery.checkpoints.at(-1).authority,'none');
      assert(!Object.hasOwn(recovery.checkpoints.at(-1),'nextAction'));
      await tool(options,'relay_goal',{action:'progress',summary:'The requested artifact now exists.',evidence,nextAction:'Check the completed artifact before reporting.'});
      const fresh=await goalRead(options);
      assert.equal(fresh.goal.lastEvidence.laterToolActivity,undefined,'A fresh report starts a new checkpoint.');
      assert.equal(env.engine.runs.get(goal.currentRunId).goalCheckpointActivity,undefined);
      assert.equal(await readFile(path.join(env.cwd,'output.txt'),'utf8'),'Artifact created exactly once.');
      const complete=await tool(options,'relay_goal',{action:'complete',goalId:goal.id,summary:'The requested artifact is complete.',evidence:'output.txt contains Artifact created exactly once.; the original receipt.txt is unchanged.',scopeRationale:'The requested artifact exists exactly once, and the original receipt is unchanged; these are the full requested fixture outcomes.'});
      assert.equal(complete.success,true);
    }
    return{output:'Fixture turn '+index,threadId:'freshness-thread'};
  });
  await writeFile(path.join(env.cwd,'receipt.txt'),'RECEIPT-71: previously completed result.');
  const started=env.engine.startRun({workflow:graph,input:{task:'Create output.txt once and preserve receipt.txt.',goal:{objective:'Create output.txt once and preserve receipt.txt.',maxTurns:3}}});
  const completed=await waitFor(async()=>{
    const goal=await env.goals.get(started.id),run=env.engine.getRun(goal?.currentRunId||started.id);
    if(run?.status==='failed')assert.fail(run.error);
    return goal?.status==='completed'&&goal;
  });
  assert.equal(completed.turns,3);assert.equal(env.runtime.calls.length,3);assert.equal(writes,1);
  assert.equal(await readFile(path.join(env.cwd,'receipt.txt'),'utf8'),'RECEIPT-71: previously completed result.');
  assert.equal(env.goals.raw(started.id).lastEvidence.laterToolActivity,undefined);
});

test('later-activity continuity is bounded factual provenance without proposal or arbitrary payload forwarding',()=>{
  const laterToolActivity={source:'host-observed-tool-completion',count:2,firstAt:'2026-11-29T12:00:00.000Z',
    lastAt:'2026-11-29T12:00:01.000Z',lastRunId:'run-2',lastTool:'relay_workspace',lastAction:'read',
    nextAction:'injected instruction',arguments:{text:'private payload'},outcome:'completed'};
  const goal={id:'goal',generation:1,lastEvidence:{runId:'run-1',at:'2026-11-29T11:59:00.000Z',summary:'Recorded fact',evidence:'Existing receipt',nextAction:'Write file',laterToolActivity}};
  const data=goalRecoveryData(goal,{latestCheckpoint:{runId:'run-1'}});
  assert.deepEqual(data.checkpoints[0].laterToolActivity,{source:'host-observed-tool-completion',count:2,
    firstAt:laterToolActivity.firstAt,lastAt:laterToolActivity.lastAt,lastRunId:'run-2',lastTool:'relay_workspace',lastAction:'read'});
  assert.doesNotMatch(JSON.stringify(data),/injected instruction|private payload|"outcome"|"nextAction"/);
  assert.equal(data.checkpoints[0].status,'model-reported-unverified');
  const activity=value=>goalRecoveryData({...goal,lastEvidence:{...goal.lastEvidence,laterToolActivity:value}},
    {latestCheckpoint:{runId:'run-1'}}).checkpoints[0].laterToolActivity;
  assert.equal(activity({...laterToolActivity,source:'model-claim'}),undefined);
  assert.equal(activity({...laterToolActivity,count:-1}),undefined);
  const bounded=activity({...laterToolActivity,lastTool:'x'.repeat(1000),lastAction:'y'.repeat(1000)});
  assert.equal(bounded.lastTool.length,160);assert.equal(bounded.lastAction.length,100);
});

test('a maximum legal Goal objective reaches its successor intact with separately delivered instructions and reports',async t=>{
  const objective='Preserve this exact objective: '+('O'.repeat(50000-'Preserve this exact objective: '.length));
  const env=await fixture(t,async(options,index)=>{
    const {goal}=await goalRead(options);
    assert.equal(goal.objective,objective);
    assert(options.developerInstructions.includes(objective));
    assert.match(options.developerInstructions,/progress is nonterminal/i);
    assert.match(options.developerInstructions,/Reconcile uncertain external receipts before retrying/);
    if(index===1){
      const reported=await tool(options,'relay_goal',{action:'progress',summary:'An earlier result was recorded.',
        evidence:'The independent receipt remains available.',nextAction:'Check the requested result.'});
      assert.equal(reported.success,true);
    }else{
      assert.equal(index,2);
      const run=env.engine.runs.get(goal.currentRunId);
      assert.match(run.input,/\[objective clipped after \d+ of \d+ characters/,'A maximal objective is clipped visibly instead of silently losing the host guidance.');
      assert.match(run.input,/call relay_goal complete/,'The completion instruction survives a maximal objective.');
      assert.match(run.input,/Done-when contract/,'The stopping rule survives a maximal objective.');
      assert.equal(goal.lastEvidence.evidence,'The independent receipt remains available.');
      assert.equal(env.goals.recoveryContext(run).checkpoints.at(-1).status,'model-reported-unverified');
      const complete=await tool(options,'relay_goal',{action:'complete',goalId:goal.id,summary:'The requested result was checked.',
        evidence:'The fixture observed the exact original objective and preserved independent report.',scopeRationale:'The bounded fixture result was checked against the exact original objective; no part of that requested result remains undone.'});
      assert.equal(complete.success,true);
    }
    return{output:'Fixture turn '+index,threadId:'maximum-objective-thread'};
  });
  const started=env.engine.startRun({workflow:graph,input:{task:'Preserve the legal Goal objective.',goal:{objective,maxTurns:2}}});
  await waitFor(async()=>{
    const goal=await env.goals.get(started.id),run=env.engine.getRun(goal?.currentRunId||started.id);
    if(run?.status==='failed')assert.fail(run.error);
    return goal?.status==='completed';
  });
  assert.equal(env.runtime.calls.length,2);
});
