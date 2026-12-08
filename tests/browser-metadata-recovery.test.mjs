import test from 'node:test';
import assert from 'node:assert/strict';
import {executeBrowserMetadataRecovery,correctedBrowserArguments} from '../lib/browser-metadata-recovery.mjs';
import {BrowserWorkspace,createBrowserToolHandler} from '../lib/browser.mjs';

const url='https://fixture.test/form',tabId='one',documentId='one:1';
const original={name:'relay_browser',callId:'parent',arguments:{action:'type',browser:'relay',tabId,text:'a requested value',expectedUrl:url,expectedDocumentId:documentId}};
const patch={browser:'relay',tabId,expectedUrl:url,expectedDocumentId:documentId,observationReceipt:'obs-current'};
const refused=(extra={},detail={})=>({success:false,code:'BROWSER_REOBSERVE_REQUIRED',actionDispatched:false,inputDispatched:false,...extra,
 contentItems:[{type:'inputText',text:JSON.stringify({code:'BROWSER_REOBSERVE_REQUIRED',actionDispatched:false,inputDispatched:false,
 recovery:{argumentPatch:patch,observationReceiptPreserved:true,replayOriginal:false},...detail})}]});
test('metadata recovery reenters the real guarded handler exactly once, retaining the original failed child',async t=>{
 const owner={taskId:'task',runId:'run',nodeId:'agent'},tab={tabId,url,documentId,contained:true,owner};
 const native=[];
 const browser=new BrowserWorkspace({driver:{status:()=>({available:true,contained:true,activeTab:tabId,tabs:[tab]}),
  perform:async a=>{native.push(a);return {tabId,url,documentId,frames:[{frame:'main',observation:'content-observed',
   elements:[{ref:'name',tag:'input',type:'text',name:'Name'}]}],
   ...(a.action==='type'?{actionDispatched:true,inputDispatched:true,receipt:{typed:true,characters:a.text.length}}:{})}}}});
 t.after(()=>browser.close());
 const dispatch=createBrowserToolHandler({browser,owner});
 const selected=await dispatch({name:'relay_browser',callId:'selected',arguments:{action:'click',browser:'relay',tabId,ref:'name'}});
 assert.equal(selected.success,true);
 const receipts=[];
 const output=await executeBrowserMetadataRecovery(original,{dispatch,onAttempt:(call,result)=>receipts.push({call,result})});
 assert.equal(output.success,true,JSON.stringify(output));
 assert.equal(native.filter(a=>a.action==='type').length,1);
 assert.equal(receipts.length,2);
 assert.equal(receipts[0].result.success,false);
 assert.equal(receipts[0].result.inputDispatched,false);
 assert.deepEqual(receipts[1].result.browserRecovery?.recoveredCallIds,[receipts[0].call.callId]);
 assert.equal(receipts[1].call.arguments.text,original.arguments.text);
 assert.equal(output.automaticRecovery.attemptCallId,receipts[0].call.callId);
 assert.equal(output.browserRecovery,undefined);
});
test('only identical, host-certified, pre-dispatch metadata repairs are accepted',()=>{
 assert.deepEqual(correctedBrowserArguments(original,refused()),{...original.arguments,...patch});
 for(const output of [
  refused({actionDispatched:true}),refused({inputDispatched:true}),refused({}, {inputDispatched:true}),
  refused({}, {recovery:{argumentPatch:{...patch,expectedDocumentId:'one:2'},observationReceiptPreserved:true,replayOriginal:false}}),
  refused({}, {recovery:{argumentPatch:{...patch,text:'different'},observationReceiptPreserved:true,replayOriginal:false}}),
  refused({}, {recovery:{argumentPatch:patch,observationReceiptPreserved:false,replayOriginal:false}}),
 ])assert.equal(correctedBrowserArguments(original,output),null);
});
test('cancellation and deadline prevent the automatic second operation; another refusal is not replayed',async()=>{
 for(const mode of ['cancel','deadline','second-refusal','unknown']){
  const ac=new AbortController(),calls=[];
  const outcome=await executeBrowserMetadataRecovery(original,{signal:ac.signal,
   admit:()=>{if(mode==='deadline')throw Object.assign(Error('Deadline'),{code:'GOAL_DEADLINE_EXPIRED'})},
   dispatch:async call=>{calls.push(call);if(mode==='cancel')ac.abort();return mode==='unknown'?refused({inputDispatched:undefined}):refused();}});
  assert.equal(outcome.success,false);
  assert.equal(calls.length,mode==='second-refusal'?2:1);
 }
});
