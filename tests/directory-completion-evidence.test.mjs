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

for(const [label,result] of [
 ['failed attempt',{success:false,code:'EACCES',actionDispatched:false}],
 ['indeterminate returned status',{contentItems:[{type:'inputText',text:'Handler returned without an outcome'}]}],
 ['uncertain external result',{success:false,code:'ABORT_ERR',actionDispatched:true}],
]){
 test(label+' cannot close an action or unlock its dependent',async()=>{
  const {directory,edit,execute}=await fixture();
  const attempt=await execute(result),before=directory.read();
  await assert.rejects(edit({action:'observe',id:'deliver',outcome:'objective-met',
   claim:'The requested file was produced',receipts:[attempt.receiptId]}),
   {code:'DIRECTORY_EVIDENCE',message:/no successful result/});
  assert.deepEqual(directory.read(),before);
  assert.equal(directory.read().focus,'deliver');
  assert.equal(directory.read().actions[0].state,'active');
  assert(!directory.read().ready.includes('consume'));
  assert.equal(directory.finalStatus().ready,false);
 });
}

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
