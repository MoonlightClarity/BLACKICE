import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareChatPlanning} from '../lib/chat-planning-engine.mjs';
import {TaskActionDirectory} from '../lib/task-action-directory.mjs';

const request='no - I mean planning mode in BLACKICE. BLACKICE has both planning and directory';
const response='For the job-search workflow, I’d use both.';
const message=(text,source={})=>({type:'agent.event',nodeId:'agent',data:{type:'message',text},...source});
const steer=(text,accepted)=>({type:'agent.event',nodeId:'agent',data:{type:'steer',text,accepted}});
const previous={id:'prev',taskId:'jobsearch',input:request,events:[message(response)]};
async function capture(parent, input='both are enabled') {
  const directory=new TaskActionDirectory({taskId:'jobsearch',objective:'apply to jobs'});
  await directory.edit({action:'plan',revision:0,actions:[{id:'inspect',objective:'Inspect sources',dependsOn:[]}]},{authority:'planning'});
  let prompt;
  const runtime={status:()=>({defaultModel:'fixture'}),runAgent:async args=>{
    prompt=args.prompt;
    return {output:JSON.stringify({artifact:{status:'proposed',focus:'inspect',reason:'Inspect evidence',sourceRefs:[]}})};
  }};
  const outcome=await prepareChatPlanning({run:{id:'followup',taskId:'jobsearch',parentRunId:'prev',input,
    directoryActions:'on',chatPlanning:'on'},previousRun:parent,node:{id:'agent',model:'fixture'},
    directory,runtime,assertAdmission(){},emit(){}});
  assert.equal(outcome.actionId,'inspect');
  const historical=prompt.split('PRECEDING CONVERSATION TURN (historical dialogue, in order):\n')[1]?.split('\nCURRENT DIRECTORY PROJECTION')[0];
  const snapshot=JSON.parse(prompt.split('CURRENT DIRECTORY PROJECTION (data):\n').at(-1));
  return {prompt,parent:historical&&JSON.parse(historical),snapshot};
}

test('the both-enabled follow-up gives the planner its actual referent distinct from the Directory objective',async()=>{
  const {prompt,parent,snapshot}=await capture(previous);
  assert(prompt.startsWith('CURRENT REQUEST (data): "both are enabled"'));
  assert.deepEqual(parent.input,{source:'user-request',text:request});
  assert.deepEqual(parent.messages,[{source:'assistant-report',text:response}]);
  assert.equal(snapshot.objective,'apply to jobs');
  assert.equal(snapshot.actions[0].authority,'planning');
});

test('accepted user steering stays between the actual assistant messages on the same node',async()=>{
  const {parent}=await capture({...previous,events:[message('Answer one'),steer('Unaccepted',false),
    message('Worker answer',{nodeId:'worker'}),steer('Accepted',true),message('Answer two')]});
  assert.deepEqual(parent.messages,[{source:'assistant-report',text:'Answer one'},
    {source:'accepted-user-direction',text:'Accepted'},{source:'assistant-report',text:'Answer two'}]);
});

test('unrelated or absent predecessor is excluded',async()=>{
  for(const p of [undefined,{...previous,taskId:'other'},{...previous,id:'other'}]){
    assert.equal((await capture(p)).parent,undefined);
  }
});

test('bounded exchange labels omissions, dispatch and retry sources, and preserves saved fallback separately',async()=>{
  const rows=Array.from({length:7},(_,i)=>message(String(i)));
  for(const [extra,source] of [[{goalDispatch:{}},'goal-dispatch'],[{autonomy:{automatic:true}},'autonomy-dispatch'],[{retryOf:'older'},'retried-input']]){
    const {parent}=await capture({...previous,...extra,input:'x'.repeat(3000),events:rows});
    assert.equal(parent.input.source,source);
    assert.equal(parent.input.omittedChars,600);
    assert.equal(parent.omittedEarlierMessages,3);
    assert.deepEqual(parent.messages.map(m=>m.text),['3','4','5','6']);
  }
  const {parent}=await capture({...previous,events:[steer('Accepted',true)],nodes:{agent:{output:'Only saved answer'}}});
  assert.equal(parent.savedAssistantOutput.text,'Only saved answer');
  assert.deepEqual(parent.messages,[{source:'accepted-user-direction',text:'Accepted'}]);
});
