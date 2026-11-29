import test from 'node:test';
import assert from 'node:assert/strict';
import {TaskActionDirectory} from '../lib/task-action-directory.mjs';

const scope={runId:'attempt',nodeId:'worker'};
async function fixture(){
 const directory=new TaskActionDirectory({taskId:'task',objective:'Produce and use the requested file'});
 const edit=args=>directory.handle({...args,revision:directory.read().revision},scope);
 await edit({action:'plan',actions:[
  {id:'deliver',objective:'Produce the requested file',dependsOn:[]},
  {id:'consume',objective:'Use the produced file',dependsOn:['deliver']},
 ]});
 await edit({action:'focus',id:'deliver'});
 const execute=(result,observationOnly=false)=>directory.execute(
  {name:'relay_workspace',arguments:{action:observationOnly?'read':'write',path:'result.txt'}},
  async()=>result,{...scope,observationOnly});
 return {directory,edit,execute};
}

test('a failing baseline can complete a diagnostic action without changing its returned failure',async()=>{
 const directory=new TaskActionDirectory({taskId:'diagnosis',objective:'Repair a test failure'});
 const edit=args=>directory.handle({...args,revision:directory.read().revision},scope);
 await edit({action:'plan',actions:[
  {id:'baseline',objective:'Record the test suite result before making changes',dependsOn:[]},
  {id:'repair',objective:'Repair the observed defect',dependsOn:['baseline']},
 ]});
 await edit({action:'focus',id:'baseline'});
 const result={success:false,exitCode:1,actionDispatched:true,stdout:'One assertion failed'};
 const attempt=await directory.execute({name:'relay_run_command',arguments:{command:'node --test'}},async()=>result,scope);
 const returnedBefore=structuredClone(directory.read().receipts[0]);
 await edit({action:'observe',id:'baseline',outcome:'objective-met',
  claim:'The baseline test failed with one assertion; the failure is available for diagnosis',
  receipts:[attempt.receiptId]});
 const state=directory.read();
 assert.equal(state.actions[0].state,'observed');
 assert(state.ready.includes('repair'));
 assert.deepEqual(state.receipts[0],returnedBefore);
 assert.equal(state.receipts[0].success,false);
 assert.equal(state.actions[0].observation.claim,'The baseline test failed with one assertion; the failure is available for diagnosis');
});

test('failed evidence remains recordable as a note and partial progress',async()=>{
 const {directory,edit,execute}=await fixture();
 const first=await execute({success:false,code:'EACCES',actionDispatched:false});
 await edit({action:'note',id:'deliver',claim:'First destination rejected the write',receipts:[first.receiptId]});
 const second=await execute({success:false,code:'ENOSPC',actionDispatched:false});
 await edit({action:'observe',id:'deliver',outcome:'partial',
  claim:'Second destination had no space; use the remaining route',receipts:[second.receiptId]});
 const state=directory.read();
 assert.equal(state.actions[0].state,'active');
 assert.equal(state.actions[0].notes.length,2);
 assert.deepEqual(state.receipts.map(r=>r.success),[false,false]);
 assert(!state.ready.includes('consume'));
});

test('a successful verification can support completion without deleting the failed attempt',async()=>{
 const {directory,edit,execute}=await fixture();
 const failed=await execute({success:false,code:'EACCES',actionDispatched:false});
 const verified=await execute({success:true,contentItems:[{type:'inputText',text:'The expected file content is present'}]},true);
 await edit({action:'observe',id:'deliver',outcome:'objective-met',
  claim:'The verified file contains the requested output',receipts:[failed.receiptId,verified.receiptId]});
 const state=directory.read();
 assert.equal(state.actions[0].state,'observed');
 assert.deepEqual(state.actions[0].observation.receipts,[failed.receiptId,verified.receiptId]);
 assert.deepEqual(state.receipts.map(r=>r.success),[false,true]);
 assert(state.ready.includes('consume'));
 assert.equal(state.focus,null);
});

test('successful ordinary evidence still closes its action',async()=>{
 const {directory,edit,execute}=await fixture();
 const written=await execute({success:true});
 await edit({action:'observe',id:'deliver',outcome:'objective-met',
  claim:'The write result supports this action',receipts:[written.receiptId]});
 assert.equal(directory.read().actions[0].state,'observed');
 assert(directory.read().ready.includes('consume'));
});
