import test from 'node:test';
import assert from 'node:assert/strict';
import {createChatFrame} from '../public/next/chat/render.mjs';
import {recordDiagnosticAlarm,retainToolFailureHistory,projectToolFailureHistory} from '../public/next/chat/tool-failure.mjs';

test('tool failures stay in Receipts without an automatic chat notification',()=>{
  // The chat shell does not announce each tool.result failure as a live alarm.
  // The existing Receipts inspector remains the place to inspect those failures.
  const mount={innerHTML:'',querySelector:()=>({})};
  createChatFrame(mount);
  assert.doesNotMatch(mount.innerHTML,/next-chat-diagnostic-alarm|Diagnostic alarm/);
  assert.match(mount.innerHTML,/next-chat-timeline/);

  const entry={at:'2026-12-03T11:05:00.000Z',nodeId:'agent',
    data:{type:'tool.result',tool:'relay_browser',action:'click',success:false,
      code:'BROWSER_REF_STALE',callId:'call-1'}};
  const history=retainToolFailureHistory(undefined,entry);
  assert.equal(history.total,1);
  const receipt=projectToolFailureHistory(history).receipts[0];
  assert.equal(receipt.code,'BROWSER_REF_STALE');
  assert.equal(receipt.callId,'call-1');

  // Existing diagnostic metadata is still captured, just not announced.
  const diagnostic=recordDiagnosticAlarm(null,entry.data);
  assert.equal(diagnostic.rows[0].code,'BROWSER_REF_STALE');
});
