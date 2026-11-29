import test from 'node:test';
import assert from 'node:assert/strict';
import {chatDirectionScope} from '../lib/chat-direction-scope.mjs';

test('operational follow-ups retain tools when an explanation is requested too',()=>{
  for(const request of [
    'Fix the tool errors in check.mjs and tell me what failed.',
    'Look at the tool failures. Repair the underlying cause.',
    'Tell me what went wrong with the tool. Please check the actual source.',
    'Look at the code for the tool failures and tell me what went wrong.',
    'Tell me what failed, then resume the search.',
    'Show me the tool failures and rerun the failed check.',
    'Could you fix the tool failures and explain the cause?',
    'Tell me what failed, then actually fix it.',
    'Tell me what failed, then use the existing browser to resume the application.',
    'Do not just tell me what failed, fix the underlying cause.',
    'Explain the tool failures and how to repair the checker, then repair it.',
    'Tell me what failed. I need you to edit the checker.'
  ]) assert.equal(chatDirectionScope(request,{currentTask:'Reconcile the inventory'}),null,request);
});

test('historical reports, quoted directions, and prohibitions stay response-only',()=>{
  for(const request of [
    'Tell me what failed, then do not resume the search.',
    'Explain the tool failures and how to fix them.',
    'Tell me what failed. Do not fix anything.',
    'Do not send, update, or submit anything. Tell me what failed.',
    'Please don’t edit, restart, or rerun anything. Just tell me what failed.',
    'Tell me what failed. Fix nothing.',
    'Tell me what failed. Do not fix and rerun anything.',
    'Explain the tool failures and how to fix and test it.',
    'Tell me what failed. The previous request was "Fix the bug and rerun the check."',
    'Tell me what failed.\n> Fix the bug.',
    'Stop. Look at your previous turns and tell me where you ran into tool issues.',
    'No, I am not asking you to apply yet. I am asking about tool failures.',
    'Tell me what failed, then show me where it failed.',
    'Look at the tool failures and give me a diagnosis.'
  ]) assert.equal(chatDirectionScope(request,{currentTask:'Reconcile the inventory'}),'diagnose',request);
});
