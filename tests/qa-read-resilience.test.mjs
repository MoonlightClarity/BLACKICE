import test from 'node:test';
import assert from 'node:assert/strict';
import {readQaEndpoint} from '../lib/qa-read-resilience.mjs';

const error=code=>Object.assign(new Error(code),{code});
const route='/api/conversations/fake-goal-id-123/goal';

test('temporary GET failure refreshes the QA connection without sending a second POST',async()=>{
 let attempts=0,connects=0,nativeChecks=0,delays=0;
 const initial=async()=>{attempts++;throw error('BROWSER_CLI_UNREACHABLE');};
 const recovered=async(path,value)=>{assert.equal(path,route);assert.equal(value,undefined);attempts++;return {goal:{status:'completed'}};};
 const result=await readQaEndpoint({
  route,request:initial,reconnect:async()=>{connects++;return recovered;},
  assertExclusiveQa:async options=>{nativeChecks++;assert.equal(options.requireSession,false);},
  delay:async()=>{delays++;},maxAttempts:4
 });
 assert.equal(result.goal.status,'completed');
 assert.equal(attempts,2);assert.equal(connects,1);assert.equal(nativeChecks,2);assert.equal(delays,1);
});

test('failed reconnects are bounded; no model run or application submission is retried',async()=>{
 let tries=0,checks=0;
 await assert.rejects(readQaEndpoint({
  route,request:async()=>{tries++;throw error('BROWSER_CLI_SESSION');},
  reconnect:async()=>{tries++;throw error('BROWSER_CLI_UNREACHABLE');},
  assertExclusiveQa:async()=>{checks++;},
  record:async()=>{},delay:async()=>{},maxAttempts:3
 }),{code:'QA_READ_RETRIES_EXHAUSTED'});
 assert.equal(tries,3);assert.equal(checks,3);
});

test('invalid routes and nonretryable errors stop without replay',async()=>{
 for(const candidate of [
  '/api/runs', '/api/runs/id/stop', '/api/conversations/123/send',
  'http://outside.example/post', '/api/queue'
 ])await assert.rejects(readQaEndpoint({
  route:candidate,request:async()=>{},reconnect:async()=>{},assertExclusiveQa:async()=>{}
 }),{code:'QA_READ_NOT_ALLOWED'});
 let calls=0;
 await assert.rejects(readQaEndpoint({
  route,request:async()=>{calls++;throw error('GOAL_WORK_LEDGER_CHANGED');},
  reconnect:async()=>{throw Error('No reconnect');},assertExclusiveQa:async()=>{}
 }),{code:'GOAL_WORK_LEDGER_CHANGED'});
 assert.equal(calls,1);
});

test('changed native process identity aborts GET immediately instead of treating the result as available',async()=>{
 let readCalls=0;
 await assert.rejects(readQaEndpoint({
  route,request:async()=>{readCalls++;return {goal:{status:'completed'}};},
  reconnect:async()=>{},assertExclusiveQa:async()=>{throw error('QA_HANDOFF_EXCLUSIVITY_LOST');}
 }),{code:'QA_HANDOFF_EXCLUSIVITY_LOST'});
 assert.equal(readCalls,0);
});
