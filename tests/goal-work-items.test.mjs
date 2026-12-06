import test from 'node:test';
import assert from 'node:assert/strict';
import {updateGoalWorkItems,readGoalWorkItem,goalWorkSelection,workItemsForTarget,nextWorkAssignment,selectionForAssignment} from '../lib/goal-work-items.mjs';

const binding={goalId:'goal',nodeId:'worker',scope:'scope',objective:'Process records',generation:1,at:'2026-01-01T10:00:00Z',runId:'run-a'};
const a='https://example.test/items/1', b='https://example.test/items/2';
const updates=(...rows)=>updateGoalWorkItems([],rows,binding);
const branchFor=target=>({source:'host-observed-branch-recovery',authority:'none',target,turns:3,attempts:4,methods:['fill'],
  obstacle:{code:'REPEATED_REFUSAL',requiresReconciliation:false},firstRunId:'prior',lastRunId:'run-a',lastAt:binding.at,stateDigest:'opaque-digest'});

test('work changes are exact, atomic and idempotent; held dispositions survive independent reporting',()=>{
  const data=updates({key:'a',status:'completed',targetUrl:a,reason:'The destination displayed its receipt.'},
    {key:'b',status:'deferred',targetUrl:b,reason:'Waiting for a new invitation.'},{key:'c',status:'pending',nextAction:'Inspect C.'});
  const entry=readGoalWorkItem(data,'a',binding);
  assert.equal(entry.status,'completed'); assert.equal(entry.authority,'none');
  assert.deepEqual(updateGoalWorkItems(data,[{key:'a',status:'completed'}],{...binding,runId:'later'}),data);
  assert.throws(()=>updateGoalWorkItems(data,[{key:'c',status:'active'},{key:'a',status:'pending'}],binding),/held disposition/);
  assert.equal(data[2].status,'pending');
  assert.throws(()=>updateGoalWorkItems(data,[{key:'a',targetUrl:b}],binding),/different target/);
  assert.throws(()=>updateGoalWorkItems(data,[{key:'a'},{key:'a'}],binding),/one disposition/);
  const later={...binding,generation:3,runId:'run-b',at:'2026-01-01T11:00:00Z'};
  const reopened=updateGoalWorkItems(data,[{key:'b',fromStatus:'deferred',status:'active',changeEvidence:'The new invitation arrived.',nextAction:'Review the invitation.'}],later);
  assert.equal(readGoalWorkItem(reopened,'b',later).previousDisposition.status,'deferred');
  assert.equal(goalWorkSelection(reopened,later).nextItem.key,'b');
  assert.equal(readGoalWorkItem(reopened,'b',{...binding,scope:'changed'}).currentScope,false);
  assert.equal(goalWorkSelection(reopened,{...binding,scope:'changed'}),null);
  for(const changed of [{goalId:'other'},{nodeId:'peer'}])assert.equal(readGoalWorkItem(data,'a',{...binding,...changed}),null);
});

test('exact arrivals and key reads retain omitted items; shared addresses remain contextual',()=>{
  let data=updates({key:'canada',status:'excluded',targetUrl:a,operation:'apply',reason:'The position requires residence in Canada.'});
  for(let i=0;i<18;i++)data=updateGoalWorkItems(data,[{key:'archive-'+i,status:'completed',reason:'Reviewed.'}],{...binding,at:'2026-01-02T09:00:00Z'});
  data=updateGoalWorkItems(data,[{key:'fresh-alias',status:'pending',targetUrl:a,operation:'apply'},
    {key:'other-use',status:'pending',targetUrl:a,operation:'read invoice'},
    {key:'other-url',status:'pending',targetUrl:b}],binding);
  const view=goalWorkSelection(data,binding);
  assert.equal(view.nextItem.key,'other-use');
  assert.equal(view.recentDispositions.some(row=>row.key==='canada'),false);
  assert.equal(workItemsForTarget(data,data[0].target,binding)[0].key,'canada');
  assert.deepEqual(workItemsForTarget(data,{...data[0].target,urlKey:'another'},binding),[]);
  assert.equal(readGoalWorkItem(data,'canada',binding).status,'excluded');
  const query=updates({key:'parameterized',status:'active',targetUrl:a+'?item=27'});
  assert.equal(query[0].target.addressIsDisplayOnly,true);assert.equal(query[0].target.address,a);
  assert.equal(JSON.stringify(query).includes('item=27'),false);
  assert.equal(JSON.stringify(view).includes('archive-17'),false);
});

test('host selection changes for persistent failure while preserving a fixed target and every uncertain operation',()=>{
  const rows=updates({key:'a',status:'active',targetUrl:a},{key:'b',status:'pending',targetUrl:b});
  const obstacle=branchFor(rows[0].target);
  assert.equal(goalWorkSelection(rows,binding).nextItem.key,'a');
  assert.equal(goalWorkSelection(rows,binding,obstacle).nextItem.key,'b');
  assert.equal(goalWorkSelection(rows,{...binding,objective:'Apply to multiple jobs. Only consider remote roles.'},obstacle).nextItem.key,'b');
  assert.equal(goalWorkSelection([],binding,obstacle).decision,'discover-independent-work');
  assert.equal(goalWorkSelection([],{...binding,objective:'Process records. Retain prior dispositions.'},obstacle).decision,'discover-independent-work');
  const fixed={...binding,objective:'Monitor only this specific record until it changes.'};
  assert.equal(goalWorkSelection(rows,fixed,obstacle).decision,'change-method-on-current-target');
  assert.equal(goalWorkSelection([],fixed,{...obstacle,obstacle:{requiresReconciliation:true}}).decision,'reconcile-current-target');
  assert.equal(goalWorkSelection(rows,fixed,obstacle).nextItem,undefined);
  const specific={...binding,objective:'Check the status of requisition REQ-101.'};
  const named=updates({key:'REQ-202',status:'active',targetUrl:b},{key:'REQ-101',status:'pending',targetUrl:a});
  assert.equal(goalWorkSelection(named,specific).nextItem.key,'REQ-101');
  assert.equal(goalWorkSelection(named,specific,obstacle).nextItem,undefined);
  assert.equal(goalWorkSelection([named[0]],specific).nextItem,undefined);
  for (const objective of ['Submit my application for requisition REQ-101. Use the other resume.',
      'Submit my application for requisition REQ-101 using the other resume.',
      'Submit my application for requisition REQ-101. It has several required fields.',
      'Submit to REQ-101. Do not apply to other jobs, including REQ-202.']) {
    const scope={...binding,objective};
    assert.equal(goalWorkSelection(named,scope).nextItem.key,'REQ-101');
    assert.equal(goalWorkSelection(named,scope,obstacle).nextItem,undefined);
  }
  assert.equal(goalWorkSelection(named,{...binding,objective:'Review REQ-101 and REQ-202.'},obstacle).nextItem.key,'REQ-202');
});

test('automatic assignment survives an unproductive next turn and records the observed attempt without marking work complete',()=>{
  const rows=updates({key:'a',status:'active',targetUrl:a},{key:'b',status:'pending',targetUrl:b});
  const branch=branchFor(rows[0].target);
  const initial=nextWorkAssignment(rows,binding,branch,null,{id:'run-a',events:[]},null);
  assert.equal(initial.itemKey,'b');assert.equal(initial.state,'pending');
  const continued={id:'run-b',events:[],goalDispatch:{workAssignmentId:initial.id}};
  const deviated=nextWorkAssignment(rows,binding,null,initial,continued,{state:'same-target',callId:'read-a'});
  assert.equal(deviated.deviations,1);assert.equal(selectionForAssignment(rows,binding,null,deviated).nextItem.key,'b');
  assert.deepEqual(nextWorkAssignment(rows,binding,null,deviated,continued,{state:'same-target'}),deviated);
  const attempted=nextWorkAssignment(rows,binding,null,deviated,{...continued,id:'run-c'},{state:'attempted',callId:'visit-b'});
  assert.equal(attempted.state,'attempted');assert.equal(attempted.lastObservation.callId,'visit-b');
  assert.equal(selectionForAssignment(rows,binding,null,attempted).nextItem.key,'b');
  assert.equal(readGoalWorkItem(rows,'b',binding).status,'pending');
  const correction={...continued,events:[{data:{type:'steer',accepted:true}}]};
  assert.equal(nextWorkAssignment(rows,binding,branch,initial,correction,null),null);
});
