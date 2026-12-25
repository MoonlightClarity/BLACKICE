import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {HarnessEngine} from '../lib/engine.mjs';
import {ConversationArchive} from '../lib/conversations.mjs';
import {ConversationGoals} from '../lib/conversation-goals.mjs';
import {normalizeGoalCompletionOptions} from '../lib/goal-completion-policy.mjs';
import {prepareChatPlanning} from '../lib/chat-planning-engine.mjs';
import {TaskActionDirectory} from '../lib/task-action-directory.mjs';
import {GOAL_DIALOG_HTML} from '../public/next/chat/render.mjs';
import {GOAL_OBJECTIVE_LIMIT, GOAL_CRITERION_LIMIT, GOAL_CRITERIA_TOTAL_LIMIT, goalCompletionOptions} from '../public/next/chat/goals.mjs';

const graph={id:'objective-length',name:'Objective length',nodes:[
  {id:'input',type:'input',name:'Input'},
  {id:'agent',type:'agent',name:'Worker',model:'fixture-model',prompt:'Complete the authorized objective and preserve prior receipts.'},
  {id:'output',type:'output',name:'Output'}],
  edges:[{source:'input',target:'agent'},{source:'agent',target:'output'}],settings:{planningMode:'off',maxParallel:1}};
const waitFor=async fn=>{
  const deadline=Date.now()+7000;
  while(Date.now()<deadline){const value=await fn();if(value)return value;await new Promise(resolve=>setTimeout(resolve,5));}
  assert.fail('The Goal did not reach the expected settled state.');
};
class Runtime extends EventEmitter {
  constructor(execute){super();this.execute=execute;this.calls=[];}
  status(){return {connected:true,authenticated:true,defaultModel:'fixture-model',models:[{id:'fixture-model',supportsTools:true}]};}
  async runAgent(options){this.calls.push(options);return this.execute(options,this.calls.length);}
}
async function fixture(t,execute){
  const cwd=await mkdtemp(path.join(tmpdir(),'blackice-goal-length-')),dataDir=path.join(cwd,'data');
  const runtime=new Runtime(execute),engine=await new HarnessEngine({runtime,dataDir,defaultCwd:cwd}).init();
  const conversations=await new ConversationArchive({dataDir,engine}).init();
  const goals=await new ConversationGoals({engine,conversations,continuationDelayMs:5}).init();
  t.after(async()=>{await goals.close();await engine.close();await conversations.close();await rm(cwd,{recursive:true,force:true});});
  return {cwd,runtime,engine,conversations,goals};
}
const COMPLETION_INSTRUCTION='call relay_goal complete once the whole objective is verified';

for(const length of [49000,49900,50000])test('a long Goal objective still delivers the completion instruction and the done-when contract: '+length,async t=>{
  const objective='O'.repeat(length);
  const prompts=[];
  const env=await fixture(t,async(options,index)=>{
    prompts.push(options);
    if(index===1)return {output:'First fixture turn',threadId:'length-thread'};
    assert.equal(index,2);
    return {output:'Second fixture turn',threadId:'length-thread'};
  });
  const started=env.engine.startRun({workflow:graph,input:{task:'Follow the saved objective.',goal:{objective,maxTurns:2}}});
  await waitFor(async()=>{
    const goal=await env.goals.get(started.id);
    return goal?.turns>=2?goal:null;
  });
  const successor=[...env.engine.runs.values()].filter(run=>run.taskId===started.taskId&&run.goalDispatch).at(-1);
  assert.ok(successor,'The Goal must dispatch a successor turn.');
  const message=successor.input;
  assert.ok(message.length<=50000,'The continuation message stays inside the 50,000-character envelope: '+message.length);
  assert.match(message,new RegExp(COMPLETION_INSTRUCTION),'A long objective must never drop the completion instruction.');
  assert.match(message,/Done-when contract:/,'A long objective must never drop the done-when contract.');
  assert.ok(message.includes('Resume autonomous execution for the saved conversation goal:'));
  if(length===50000){
    assert.match(message,/\[objective clipped after \d+ of 50000 characters; the complete objective is carried in the Goal contract\]/,
      'A clipped objective must be visibly marked instead of silently shortened.');
    assert.ok(!message.includes(objective),'The clipped objective does not pretend to be the whole objective.');
  }
  const contract=prompts.at(-1).developerInstructions;
  assert.ok(contract.includes(objective),'The full objective still reaches the agent through the Goal contract.');
});

test('the saved done-when contract names the criteria and stays inside the message envelope',async t=>{
  const objective='Deliver the requested report.';
  const env=await fixture(t,async(options,index)=>{
    if(index===1)return {output:'First fixture turn',threadId:'contract-thread'};
    return {output:'Second fixture turn',threadId:'contract-thread'};
  });
  const started=env.engine.startRun({workflow:graph,input:{task:'Follow the saved objective.',goal:{objective,maxTurns:2,
    completionMode:'objective',completionCriteria:['Report every finding with its source.']}}});
  await waitFor(async()=>{
    const goal=await env.goals.get(started.id);
    return goal?.turns>=2?goal:null;
  });
  const successor=[...env.engine.runs.values()].filter(run=>run.taskId===started.taskId&&run.goalDispatch).at(-1);
  assert.match(successor.input,/Done-when contract: finish only when the whole objective and all 1 saved completion criteria are met/);
  assert.match(successor.input,new RegExp(COMPLETION_INSTRUCTION));
});

test('a long done-when criterion is saved instead of stranding the Goal',()=>{
  const criterion='Record every verified outcome and its evidence. '.repeat(300).trim();
  assert.ok(criterion.length>2000,'The fixture criterion must exceed the old 2,000-character bound.');
  assert.ok(criterion.length<=20000,'The fixture criterion must stay inside the new per-criterion bound.');
  const normalized=normalizeGoalCompletionOptions({completionCriteria:[criterion]});
  assert.equal(normalized.completionCriteria[0].length,criterion.length);
  assert.throws(()=>normalizeGoalCompletionOptions({completionCriteria:[criterion+'x'.repeat(20001-criterion.length)]}),
    {code:'GOAL_COMPLETION_INVALID'});
  const maximum=['c'.repeat(20000),'d'.repeat(20000),'e'.repeat(10000)];
  assert.equal(normalizeGoalCompletionOptions({completionCriteria:maximum}).completionCriteria.length,3);
  assert.throws(()=>normalizeGoalCompletionOptions({completionCriteria:[...maximum,'f'.repeat(1)]}),
    {code:'GOAL_COMPLETION_INVALID'});
  assert.equal(normalizeGoalCompletionOptions({completionCriteria:Array.from({length:32},(_,index)=>'Requirement '+index)}).completionCriteria.length,32);
});

test('the editor accepts exactly what the server accepts and says so when one criterion is too long',()=>{
  assert.equal(GOAL_OBJECTIVE_LIMIT,50000);
  assert.equal(GOAL_CRITERION_LIMIT,20000);
  assert.equal(GOAL_CRITERIA_TOTAL_LIMIT,50000);
  assert.equal(goalCompletionOptions({completionCriteria:['x'.repeat(GOAL_CRITERION_LIMIT)]}).completionCriteria.length,1);
  assert.throws(()=>goalCompletionOptions({completionCriteria:['x'.repeat(GOAL_CRITERION_LIMIT+1)]}),
    /Completion criterion 1 is too long/);
  assert.throws(()=>goalCompletionOptions({completionCriteria:['x'.repeat(GOAL_CRITERION_LIMIT),'y'.repeat(20000),'z'.repeat(10001)]}),
    /50,000 characters in total/);
  assert.throws(()=>goalCompletionOptions({completionCriteria:Array.from({length:33},()=> 'Requirement')}),
    /at most 32 completion criteria/);
});

test('the Goal dialog accepts the full objective and the full done-when budget',()=>{
  const attributes=[...GOAL_DIALOG_HTML.matchAll(/maxlength="(\d+)"/g)].map(match=>Number(match[1]));
  assert.deepEqual(attributes,[50000,50000],'Both Goal textareas must accept the server limits.');
  assert.match(GOAL_DIALOG_HTML,/One completion criterion per line, up to 20,000 characters each and 50,000 characters in total/);
});

test('the planner receives the whole objective instead of a silent prefix',async ()=>{
  const directory=new TaskActionDirectory({taskId:'length-plan',objective:'Prior objective'});
  const admit=()=>{};
  const objective='L'.repeat(12000);
  const prompts=[];
  const runtime={status(){return {defaultModel:'fixture'};},async runAgent({prompt}){
    prompts.push(prompt);
    return {output:JSON.stringify({artifact:{status:'proposed',focus:'step',reason:'The bounded step is ready',sourceRefs:[],actions:[{id:'step',objective:'Execute the next bounded step',dependsOn:[]}]}})};
  }};
  const result=await prepareChatPlanning({run:{id:'plan-run',taskId:'length-plan',goalDispatch:{goalId:'g1',generation:1},
    input:'Resume the saved goal',createdAt:'2026-12-06T02:00:00Z',chatPlanning:'on',directoryActions:'off'},
    node:{id:'agent',model:'fixture'},signal:new AbortController().signal,directory,runtime,
    boundGoal:{id:'g1',generation:1,turns:1,noProgressTurns:0,objective},goalRecovery:{noProgressTurns:0},
    assertAdmission:admit,emit:()=>{}});
  assert.equal(result.actionId,'step');
  assert.equal(prompts.length,1);
  assert.ok(prompts[0].includes(objective),'The planner must see the complete objective.');
  assert.match(prompts[0],/Active objective \(data\)/);
});