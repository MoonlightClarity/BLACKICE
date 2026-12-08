import test from 'node:test';
import assert from 'node:assert/strict';
import {updateGoalWorkItems,readGoalWorkItem,goalWorkSelection,workItemsForTarget,nextWorkAssignment,selectionForAssignment,collectionObjective,requestedGoalOutcomeCount,reportedGoalOutcomeCount} from '../lib/goal-work-items.mjs';

const binding={goalId:'goal',nodeId:'worker',scope:'scope',objective:'Process records',generation:1,at:'2026-01-01T10:00:00Z',runId:'run-a'};
const a='https://example.test/items/1', b='https://example.test/items/2';
const updates=(...rows)=>updateGoalWorkItems([],rows,binding);
const branchFor=target=>({source:'host-observed-branch-recovery',authority:'none',target,turns:3,attempts:4,methods:['fill'],
  obstacle:{code:'REPEATED_REFUSAL',requiresReconciliation:false},firstRunId:'prior',lastRunId:'run-a',lastAt:binding.at,stateDigest:'opaque-digest'});

test('explicit counted outcomes are recognized conservatively and completed target reports are distinct',()=>{
  for(const [objective,expected] of [
    ['Apply to 10 roles',10],
    ['Apply to 10 fully remote roles paying at least $80k',10],
    ['Process all 20 records',20],
    ['Submit at least 5 forms',5],
    ['Read 6 pages',6],
    ['Create exactly 3 files',3],
    ['Complete three stages',null],
    ['Check eight stages',null],
    ['Run 5 checkpoints',null],
    ['Apply to ten roles',10],
    ['Apply to 2 qualifying roles on the local fixture',2],
    ['Apply to 2 roles on a company website',2],
    ['Read 6 pages in the report',6],
    ['Fill 20 fields within one form',null],
    ['Select one of 10 roles',null],
    ['Inspect a single form containing five fields',null],
    ['Fill 20 fields in this form',null],
    ['Review this record with 20 fields',null],
    ['Inspect REQ-101',null],
    ['Set a threshold to 80 dollars',null]
  ]) assert.equal(requestedGoalOutcomeCount(objective),expected,objective);
  const rows=updates(
    {key:'one',status:'completed',targetUrl:a,reason:'Verified first target.'},
    {key:'alias',status:'completed',targetUrl:a,reason:'Same destination again.'},
    {key:'two',status:'completed',targetUrl:b,reason:'Verified second target.'},
    {key:'third',status:'pending'}
  );
  assert.equal(reportedGoalOutcomeCount(rows,binding),2);
  assert.equal(reportedGoalOutcomeCount(rows,{...binding,scope:'different'}),0);
});

test('counted and qualified plural goals keep distinct targets actionable without broadening fixed IDs',()=>{
  const rows=updates({key:'a',status:'active',targetUrl:a},{key:'b',status:'pending',targetUrl:b});
  const obstacle=branchFor(rows[0].target);
  for(const objective of [
    'Apply to 10 roles','Apply to suitable roles','Process all 20 records','Read 6 pages',
    'Inspect multiple pages','Review five new documents','Review the eligible records',
    'Apply to 10 fully remote roles paying at least $80k',
    'Apply to 10 remote jobs in the US','Apply to 10 W-2 remote roles',
    'Review 100 records and classify each'
  ]) {
    assert.equal(collectionObjective(objective),true,objective);
    assert.equal(goalWorkSelection(rows,{...binding,objective},obstacle).nextItem.key,'b',objective);
  }
  for(const objective of [
    'Review REQ-101','Monitor only this specific record until it changes',
    'Review this record with 20 fields','Inspect https://example.test/items/1',
    'Select one of 10 roles','Inspect a single form containing five fields'
  ]) assert.equal(collectionObjective(objective),false,objective);
});

test('new distinct URL targets can be reported without guessed keys when prior checkpoint was lost',()=>{
  const completed=updateGoalWorkItems([],[
    {targetUrl:a,status:'completed',reason:'Verified simulated receipt for first destination.'},
    {targetUrl:b,status:'completed',reason:'Verified simulated receipt for second destination.'}
  ],binding);
  assert.equal(completed.length,2);
  assert.ok(completed.every(item=>/^url-[a-f0-9]{40}$/.test(item.key)));
  assert.notEqual(completed[0].key,completed[1].key);
  assert.equal(reportedGoalOutcomeCount(completed,binding),2);
  const repeated=updateGoalWorkItems(completed,[{targetUrl:a,status:'completed'}],binding);
  assert.deepEqual(repeated,completed,'exact URL readdressing is idempotent');
  assert.throws(()=>updateGoalWorkItems([],[{targetUrl:a,status:'pending'},{targetUrl:a,status:'completed',reason:'duplicate'}],binding),/one disposition/);
  assert.throws(()=>updateGoalWorkItems(completed,[{targetUrl:'https://example.test/?token=private',status:'completed',reason:'unsafe'}],binding),/public targetUrl/);
});

test('work changes are exact, atomic and idempotent; held dispositions survive independent reporting',()=>{
  const data=updates({key:'a',status:'completed',targetUrl:a,reason:'The destination displayed its receipt.'},
    {key:'b',status:'deferred',targetUrl:b,reason:'Waiting for a new invitation.'},{key:'c',status:'pending',nextAction:'Inspect C.'});
  const entry=readGoalWorkItem(data,'a',binding);
  assert.equal(entry.status,'completed'); assert.equal(entry.authority,'none');
  assert.deepEqual(updateGoalWorkItems(data,[{key:'a',status:'completed'}],{...binding,runId:'later'}),data);
  assert.throws(()=>updateGoalWorkItems(data,[{key:'c',status:'active'},{key:'a',status:'pending'}],binding),/held disposition/);
  assert.equal(data[2].status,'pending');
  assert.throws(()=>updateGoalWorkItems(data,[{key:'a',targetUrl:b}],binding),/different items/);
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

test('newer active work wins over an older board lead and a released assignment',()=>{
  const older=updates({key:'old-completion',status:'completed',targetUrl:a,reason:'Receipt already recorded.'},
    {key:'board-lead',status:'active',targetUrl:'https://example.test/openings'},
    {key:'resolved-alternative',status:'completed',targetUrl:b,reason:'Receipt already recorded.'});
  const later={...binding,at:'2026-01-01T11:00:00Z',runId:'run-b'};
  const rows=updateGoalWorkItems(older,[{key:'in-progress',status:'active',targetUrl:'https://example.test/forms/3'}],later);
  const branch=branchFor(older[0].target);
  const released={...binding,id:'issued',state:'changed',decision:'continue-recorded-item',branch,
    originalTarget:branch.target,itemKey:'resolved-alternative'};
  const selected=selectionForAssignment(rows,binding,null,released);
  assert.equal(selected.nextItem.key,'in-progress');
  assert.equal(selected.assignment,undefined);
  assert.equal(readGoalWorkItem(rows,'board-lead',binding).status,'active');
});

test('a newer active item supersedes an older recovery assignment after a change to the queue',()=>{
  const rows=updates({key:'original',status:'active',targetUrl:a},{key:'alternative',status:'pending',targetUrl:b});
  const branch=branchFor(rows[0].target);
  const assigned=nextWorkAssignment(rows,binding,branch,null,{id:'run-a',events:[]},null);
  const later={...binding,at:'2026-01-01T11:00:00Z',runId:'run-b'};
  const live=updateGoalWorkItems(rows,[{key:'form',status:'active',targetUrl:'https://example.test/forms/3'}],later);
  const run={id:'run-b',events:[],goalDispatch:{workAssignmentId:assigned.id}};
  for (const state of ['pending','attempted']) {
    const prior={...assigned,state};
    assert.equal(selectionForAssignment(live,binding,null,prior).nextItem.key,'form');
    assert.equal(selectionForAssignment(live,binding,null,prior).assignment,undefined);
    const updated=nextWorkAssignment(live,binding,null,prior,run,{state:'unobserved'});
    assert.equal(updated.itemKey,'form');
    assert.equal(updated.state,'pending');
  }
  const unchanged=updateGoalWorkItems(live,[{key:'alternative',status:'pending'}],later);
  assert.deepEqual(unchanged,live);
});

test('a new stall at the assigned alternative selects an independent third item',()=>{
  const rows=updates({key:'first',status:'deferred',targetUrl:a,reason:'Awaiting response.'},
    {key:'second',status:'active',targetUrl:b},
    {key:'third',status:'pending',targetUrl:'https://example.test/forms/3'});
  const first=branchFor(rows[0].target);
  const assigned=nextWorkAssignment(rows,binding,first,null,{id:'run-a',events:[]},null);
  const second={...branchFor(rows[1].target),lastRunId:'run-b',lastAt:'2026-01-01T11:00:00Z'};
  const next=nextWorkAssignment(rows,binding,second,assigned,{id:'run-b',events:[],goalDispatch:{workAssignmentId:assigned.id}},{state:'unobserved'});
  assert.equal(next.itemKey,'third');
  assert.equal(next.originalTarget.urlKey,rows[1].target.urlKey);
  assert.notEqual(next.id,assigned.id);
});

test('a confirmed stall below a directory assignment releases it without crediting the detail page as that item',()=>{
  const board='https://work.example.test/careers', detail=board+'/post-319';
  const rows=updates({key:'original',status:'active',targetUrl:a},
    {key:'directory',status:'pending',targetUrl:board},
    {key:'unknown',status:'uncertain',targetUrl:b,reason:'An earlier submission has no receipt.'});
  const broad={...binding,objective:'apply to jobs'};
  const first=branchFor(rows[0].target);
  const issued=nextWorkAssignment(rows,broad,first,null,{id:'run-a',events:[]},null);
  assert.equal(issued.itemKey,'directory');
  const detailTarget=updates({key:'read',status:'pending',targetUrl:detail})[0].target;
  const changed={...branchFor(detailTarget),lastRunId:'run-c',lastAt:'2026-01-01T12:00:00Z'};
  const run={id:'run-c',events:[],goalDispatch:{workAssignmentId:issued.id}};
  const feedback={state:'unobserved'};
  const next=nextWorkAssignment(rows,broad,changed,issued,run,feedback);
  assert.notEqual(next.id,issued.id);
  assert.equal(next.decision,'discover-independent-work');
  assert.equal(next.itemKey,undefined);
  assert.equal(next.originalTarget.urlKey,detailTarget.urlKey);
  assert.deepEqual(rows.map(row=>row.status),['active','pending','uncertain']);
  const projected=selectionForAssignment(rows,broad,null,next);
  assert.equal(projected.nextItem,undefined);
  assert.equal(projected.assignment.id,next.id);
  assert.equal(projected.recentDispositions[0].status,'uncertain');

  const later={...broad,at:'2026-01-01T12:30:00Z',runId:'run-d'};
  const independent=updateGoalWorkItems(rows,[{key:'third',status:'pending',targetUrl:board+'/post-530'}],later);
  const withThird=nextWorkAssignment(independent,broad,changed,issued,run,feedback);
  assert.equal(withThird.itemKey,'third');
  assert.equal(selectionForAssignment(independent,broad,null,withThird).nextItem.key,'third');
  const newEvidence=updateGoalWorkItems(rows,[{key:'original',changeEvidence:'The previously missing prerequisite has arrived.'}],later);
  assert.equal(selectionForAssignment(newEvidence,broad,null,next).nextItem.key,'original');

  for (const alternate of [null,{...changed,lastRunId:'old-run'}, {...changed,source:'agent-report'},
      {...changed,target:updates({key:'other',status:'pending',targetUrl:'https://work.example.test/careers-fair/date'})[0].target},
      {...changed,target:updates({key:'other',status:'pending',targetUrl:'https://other.example.test/careers/post-319'})[0].target},
      {...changed,obstacle:{code:'GOAL_EFFECT_UNRESOLVED',requiresReconciliation:true}}]) {
    const kept=nextWorkAssignment(rows,broad,alternate,issued,run,feedback);
    assert.equal(kept.id,issued.id);
    assert.equal(kept.state,'pending');
  }
  const unbound=nextWorkAssignment(rows,broad,changed,issued,{...run,goalDispatch:{workAssignmentId:'other'}},feedback);
  assert.equal(unbound.id,issued.id);
  const fixed={...binding,objective:'Monitor only this specific posting.'};
  const narrow=nextWorkAssignment(rows,fixed,changed,issued,run,feedback);
  assert.equal(narrow.decision,'change-method-on-current-target');
  assert.equal(narrow.earlierStalls,undefined);
});

test('required work is distinct from optional leads and does not disappear at a checkpoint',async()=>{
 const {goalWorkLedger,requiredGoalWorkRemaining}=await import('../lib/goal-work-items.mjs');
 const original=updates(
  {key:'a',required:true,status:'pending',targetUrl:a},
  {key:'b',required:true,status:'active',targetUrl:b},
  {key:'c',required:true,status:'deferred',reason:'Waiting for the destination'},
  {key:'d',required:true,status:'uncertain',reason:'Receipt unavailable'},
  {key:'e',required:true,status:'excluded',reason:'Outside the requested scope'},
  {key:'f',required:true,status:'completed',reason:'Receipt confirmed'},
  {key:'alternative',status:'pending',reason:'Optional approach'});
 const next=updateGoalWorkItems(original,[{key:'a',status:'completed',reason:'Confirmed result'}],{...binding,runId:'later'});
 assert.deepEqual(requiredGoalWorkRemaining(next,binding).map(i=>i.key),['b','c','d']);
 assert.deepEqual(goalWorkLedger(next,binding).items.slice(0,3).map(i=>i.key),['b','c','d']);
 assert.equal(goalWorkLedger(next,binding).requiredRemaining,3);
 assert.equal(requiredGoalWorkRemaining(next,{...binding,scope:'changed'}).length,0);
 assert.equal(requiredGoalWorkRemaining(next,{...binding,nodeId:'peer'}).length,0);
 assert.throws(()=>updateGoalWorkItems(next,[{key:'b',required:false}],binding),/changeEvidence/);
 const corrected=updateGoalWorkItems(next,[{key:'b',required:false,changeEvidence:'This is a duplicate optional method, not another requested deliverable.'}],binding);
 assert.equal(requiredGoalWorkRemaining(corrected,binding).length,2);
 assert.equal(readGoalWorkItem(corrected,'b',binding).required,false);
});
test('work ledger pagination retains all item identities, rejects changed cursors and scopes',async()=>{
 const {goalWorkLedger}=await import('../lib/goal-work-items.mjs');
 let data=[];
 for(let group=0;group<4;group++){
  const changes=Array.from({length:10},(_,i)=>({key:'item-'+(group*10+i),required:true,status:'pending',label:'Item '+(group*10+i)}));
  data=updateGoalWorkItems(data,changes,binding);
 }
 let page=goalWorkLedger(data,binding);
 assert.equal(page.total,40);assert.equal(page.requiredRemaining,40);
 const cursor=page.nextCursor, keys=[];
 for(;;){keys.push(...page.items.map(i=>i.key));if(!page.nextCursor)break;page=goalWorkLedger(data,binding,{after:page.nextCursor});}
 assert.equal(keys.length,40);assert.equal(new Set(keys).size,40);
 const changed=updateGoalWorkItems(data,[{key:'item-1',status:'completed',reason:'Verified'}],binding);
 assert.throws(()=>goalWorkLedger(changed,binding,{after:cursor}),{code:'GOAL_WORK_LEDGER_CHANGED'});
 assert.throws(()=>goalWorkLedger(data,{...binding,scope:'new'},{after:cursor}),{code:'GOAL_WORK_LEDGER_CHANGED'});
 assert.equal(goalWorkLedger(changed,binding).requiredRemaining,39);
});

test('a shared concrete checkpoint supplies completion reasons without duplicating evidence',async()=>{
 const {goalWorkLedger}=await import('../lib/goal-work-items.mjs');
 const data=updates({key:'a',status:'pending',required:true},{key:'b',status:'pending',required:true});
 const changes=[{key:'a',status:'completed'},{key:'b',status:'completed'}];
 assert.throws(()=>updateGoalWorkItems(data,changes,binding),/workItems\[0\]\.reason is required/);
 const evidence='Read-back verification: A and B match the requested receipts.\nBoth source files were checked.';
 const next=updateGoalWorkItems(data,changes,binding,{checkpointEvidence:evidence});
 assert.equal(goalWorkLedger(next,binding).requiredRemaining,0);
 assert.ok(next.every(i=>i.status==='completed'&&i.reasonBasis==='checkpoint-evidence'));
 assert.ok(next.every(i=>i.reason.includes('Read-back verification: A and B')));
 assert.deepEqual(updateGoalWorkItems(next,changes,binding),next);
 const corrected=updateGoalWorkItems(next,[{key:'a',status:'completed',reason:'Exact receipt for A.'}],binding);
 assert.equal(corrected[0].reasonBasis,undefined);
 for(const status of ['excluded','deferred','uncertain']){
  assert.throws(()=>updateGoalWorkItems(data,[{key:'a',status}],binding,{checkpointEvidence:evidence}),/workItems\[0\]\.reason is required/);
 }
 assert.equal(data[0].status,'pending');
 assert.equal(updateGoalWorkItems(data,[{key:'a',status:'completed',changeEvidence:'Actual result for A'}],binding)[0].reasonBasis,'item-change-evidence');
});

test('an explicit finite address list is seeded before model reports, with original labels and group boundaries',async()=>{
 const {explicitGoalScope,seedExplicitGoalScope,goalWorkLedger,requiredGoalWorkRemaining}=await import('../lib/goal-work-items.mjs');
 const objective='Process every listed record. Apply the requested criteria and account for exclusions.\nGroup A:\nrecord-a: C:\\Records\\a.txt -> C:\\Receipts\\a.txt\nrecord-b: C:\\Records\\b.txt -> C:\\Receipts\\b.txt\nGroup B:\nhttps://example.test/records/3\nhttps://example.test/records/4';
 const entries=explicitGoalScope(objective);
 assert.equal(entries.length,4);
 assert.deepEqual(entries.slice(0,2).map(e=>e.key),['record-a','record-b']);
 assert.ok(entries.slice(2).every(e=>/^owner-scope-[a-f0-9]{24}-\d+$/.test(e.key)));
 const current={...binding,objective};
 const data=seedExplicitGoalScope([],entries,current);
 assert.equal(goalWorkLedger(data,current).requiredRemaining,4);
 assert.ok(data.every(i=>i.required&&i.status==='pending'&&i.ownerScope.source==='owner-explicit-list'));
 const updated=updateGoalWorkItems(data,[{key:'record-a',status:'completed',reason:'Observed the exact receipt.'},{key:'record-b',status:'excluded',reason:'Source does not qualify.'}],current);
 assert.deepEqual(seedExplicitGoalScope(updated,entries,{...current,generation:2,runId:'resumed'}),updated);
 assert.equal(requiredGoalWorkRemaining(updated,current).length,2);
 assert.throws(()=>updateGoalWorkItems(updated,[{key:entries[2].key,required:false,changeEvidence:'Not needed'}],current),/owner-enumerated item/);
 assert.equal(requiredGoalWorkRemaining(updated,{...current,nodeId:'other'}).length,2);
 assert.equal(goalWorkLedger(updated,{...current,nodeId:'other'}).requiredRemaining,2);
 const changed={...current,scope:'changed',generation:3,runId:'revised'};
 const reseeded=seedExplicitGoalScope(updated,entries,changed);
 assert.equal(goalWorkLedger(reseeded,changed).requiredRemaining,4);
 assert.equal(goalWorkLedger(reseeded,changed).items[0].previousDisposition.status,'completed');
});
test('ordinary references, ambiguous selection, examples, mixed prose, and private destinations do not seed obligations',async()=>{
 const {explicitGoalScope}=await import('../lib/goal-work-items.mjs');
 for(const objective of [
  'Find good candidates. Consider these sources:\nhttps://example.test/a\nhttps://example.test/b',
  'Choose one of the following sources:\nhttps://example.test/a\nhttps://example.test/b',
  'Do not process every listed record.\nhttps://example.test/a\nhttps://example.test/b',
  'Inspect all following examples:\nhttps://example.test/a\nhttps://example.test/b',
  'Process all listed files.\nC:\\Records\\a.txt\nC:\\Records\\b.txt\nOnly use the newer file.',
  'Process all listed records.\nhttps://example.test/a?token=private\nhttps://example.test/b',
  'Compare https://example.test/a with https://example.test/b.',
  'Process all listed records.\\nhttps://example.test/a\\nhttps://example.test/b',
  'Read all listed records.\nhttps://example.test/a',
  'Review all listed issues.\nSuggested sources:\nhttps://example.test/a\nhttps://example.test/b',
  'Review every listed record.\nhttps://example.test/a\nhttps://example.test/b\nOptional alternatives:\nhttps://example.test/c'
 ])assert.deepEqual(explicitGoalScope(objective),[],objective);
 const list=explicitGoalScope('Account for every listed resource.\n- https://example.test/a\n- https://example.test/b');
 assert.equal(list.length,2);
 assert.deepEqual(list.map(x=>x.sourceLine),[2,3]);
});

test('exact owner-listed URLs address existing items without guessing generated keys and preserve all sixteen results',async()=>{
 const {explicitGoalScope,seedExplicitGoalScope,goalWorkLedger}=await import('../lib/goal-work-items.mjs');
 const urls=Array.from({length:16},(_,i)=>'https://records.example.test/record/'+(i+1));
 const objective='Inspect every listed record.\nGroup A:\n'+urls.slice(0,8).join('\n')+'\nGroup B:\n'+urls.slice(8).join('\n');
 const current={...binding,objective};
 const scope=explicitGoalScope(objective);
 const seeded=seedExplicitGoalScope([],scope,current);
 assert.equal(seeded.length,16);
 assert.ok(scope.every(i=>/^owner-scope-[a-f0-9]{24}-\d+$/.test(i.key)));
 const changes=urls.map((targetUrl,i)=>({targetUrl,status:i%2?'completed':'excluded',reason:i%2?'Verified receipt for '+(i+1):'Observed criterion exclusion for '+(i+1)}));
 const next=updateGoalWorkItems(seeded,changes,current);
 assert.equal(next.length,16);assert.equal(goalWorkLedger(next,current).requiredRemaining,0);
 assert.deepEqual(next.map(row=>row.key),seeded.map(row=>row.key));
 for(let i=0;i<16;i++)assert.equal(next[i].status,changes[i].status);
 assert.throws(()=>updateGoalWorkItems(seeded,[{key:seeded[0].key,targetUrl:urls[1],status:'completed',reason:'Wrong mapping'}],current),/different items/);
 assert.throws(()=>updateGoalWorkItems(seeded,[{key:'alias',targetUrl:urls[0],status:'completed',reason:'Alias'}],current),/owner-enumerated identity/);
 assert.throws(()=>updateGoalWorkItems(seeded,[{targetUrl:'https://records.example.test/unknown',status:'pending'}],current),/matching exactly one/);
 assert.throws(()=>updateGoalWorkItems(seeded,[changes[0],{...changes[0],key:seeded[0].key}],current),/one disposition per identity/);
 assert.throws(()=>updateGoalWorkItems(next,[{targetUrl:urls[0],status:'completed',reason:'Receipt'}],current),/fromStatus and changeEvidence/);
 const correction=updateGoalWorkItems(next,[{targetUrl:urls[0],status:'completed',fromStatus:'excluded',changeEvidence:'The exact target was corrected after checking the original source.',reason:'Observed receipt.'}],current);
 assert.equal(correction[0].status,'completed');
 assert.equal(correction[0].previousDisposition.status,'excluded');
 assert.equal(seeded[0].status,'pending');
 const duplicateScope=explicitGoalScope('Review every listed record.\nA: '+urls[0]+'\nB: '+urls[0]);
 const ambiguous=seedExplicitGoalScope([],duplicateScope,current);
 assert.throws(()=>updateGoalWorkItems(ambiguous,[{targetUrl:urls[0],status:'completed',reason:'Receipt'}],current),/matching exactly one/);
 assert.equal(updateGoalWorkItems(ambiguous,[{key:'A',targetUrl:urls[0],status:'completed',reason:'Receipt'}],current)[0].status,'completed');
});
