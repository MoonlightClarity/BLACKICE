import assert from 'node:assert/strict';
import test from 'node:test';
import {CodexRuntime} from '../lib/codex.mjs';
import {prepareChatPlanning} from '../lib/chat-planning-engine.mjs';
import {TaskActionDirectory} from '../lib/task-action-directory.mjs';

const nativeLimit='Incomplete response returned, reason: max_output_tokens';

function nativeFailure({error,status='failed',earlier,usage},onEvent=()=>{}) {
  // Exercise real app-server notification routing independently of network inference.
  const client=Object.create(CodexRuntime.prototype);
  const threadId='thread-1',turnId='turn-2';
  const state={threadId,turnId,messages:new Map()};
  let failure;
  client.threads=new Map([[threadId,state]]);
  client._context=()=>{};
  client._emitRun=(state,event)=>onEvent({...event,threadId:state.threadId,turnId:state.turnId});
  client._finish=(state,error)=>{failure=error;};
  if (usage) client._notification('thread/tokenUsage/updated',{threadId,turnId,tokenUsage:{total:usage}});
  if (earlier) client._notification('error',{threadId,turnId,...earlier});
  client._notification('turn/completed',{threadId,turn:{id:turnId,status,error}});
  return failure;
}

async function prepare(options) {
  const events=[];
  const run={id:'r',taskId:'task',input:'Inspect current state',chatPlanning:'on',directoryActions:'on'};
  const directory=new TaskActionDirectory({taskId:'task',objective:run.input});
  const runtime={status:()=>({defaultModel:'fixture'}),runAgent:async({onEvent})=>{
    throw nativeFailure(options,onEvent);
  }};
  const result=await prepareChatPlanning({run,node:{id:'agent',model:'fixture'},runtime,directory,
    assertAdmission(){},emit:event=>events.push(event)});
  assert.equal(result,null);
  assert.equal(directory.read().revision,0);
  assert.equal(events.length,2);
  assert.equal(events[1].phase,'failed');
  return events[1];
}

test('an explicit native output limit survives the planning failure and no unreported usage is fabricated',async()=>{
  const receipt=await prepare({error:{message:nativeLimit}});
  assert.equal(receipt.code,'PLANNING_OUTPUT_LIMIT');
  assert.deepEqual(receipt.providerDiagnostics,{failureStage:'provider-execution',providerErrorCode:'CODEX_TURN_FAILED',
    incompleteReason:'max_output_tokens',threadId:'thread-1',turnId:'turn-2'});
  assert.equal(receipt.usage.samples,0);
  assert.equal(receipt.usage.totalTokens,null);
  assert.equal(JSON.stringify(receipt).includes(nativeLimit),false);
});

test('reported usage and only its measured fields survive a terminal structured reason',async()=>{
  const receipt=await prepare({error:{message:'Incomplete',incomplete_details:{reason:'max_output_tokens'}},
    usage:{totalTokens:317,inputTokens:300,outputTokens:17}});
  assert.equal(receipt.code,'PLANNING_OUTPUT_LIMIT');
  assert.equal(receipt.usage.samples,1);
  assert.equal(receipt.usage.totalTokens,317);
  assert.equal(receipt.usage.reasoningOutputTokens,null);
});

test('retryable warnings, unrelated free text, context overflow and interruption keep their previous meanings',async()=>{
  assert.equal(nativeFailure({error:{message:nativeLimit}}).code,'CODEX_TURN_FAILED');
  assert.equal(nativeFailure({earlier:{error:{message:nativeLimit},willRetry:false}}).incompleteReason,'max_output_tokens');
  for(const options of [
    {earlier:{error:{message:nativeLimit},willRetry:true}},
    {earlier:{error:{message:nativeLimit},willRetry:false},error:{message:'A different final error'}},
    {error:{message:'Configuration mentioned max_output_tokens'}},
    {status:'interrupted',error:{message:nativeLimit}},
    {error:{message:nativeLimit,codexErrorInfo:'contextWindowExceeded'}},
  ])assert.equal(nativeFailure(options).incompleteReason,undefined);
  assert.equal(nativeFailure({status:'interrupted',error:{message:nativeLimit}}).code,'ABORT_ERR');
  assert.equal(nativeFailure({error:{message:nativeLimit,codexErrorInfo:'contextWindowExceeded'}}).code,'CODEX_CONTEXT_OVERFLOW');
  const receipt=await prepare({error:{message:'private provider detail'}});
  assert.equal(receipt.code,'PLANNING_ATTEMPT_FAILED');
  assert.equal(receipt.providerDiagnostics.providerErrorCode,'CODEX_TURN_FAILED');
  assert.equal(JSON.stringify(receipt).includes('private provider detail'),false);
});
