import test from 'node:test';import assert from 'node:assert/strict';import {EventEmitter} from 'node:events';import {mkdtemp,rm} from 'node:fs/promises';import path from 'node:path';import {tmpdir} from 'node:os';import {HarnessEngine} from '../lib/engine.mjs';import {TaskActionDirectoryStore} from '../lib/task-action-directory-store.mjs';
const graph={name:'Actions',nodes:[{id:'i',type:'input'},{id:'a',type:'agent',name:'Agent',model:'fixture-model',prompt:'Do task'},{id:'o',type:'output'}],edges:[{source:'i',target:'a'},{source:'a',target:'o'}],settings:{maxParallel:1,planningMode:'off'}};
class Runtime extends EventEmitter{status(){return{connected:true,authenticated:true,models:[{id:'fixture-model',supportsTools:true}]};}async runAgent(options){return this.execute(options);}}
async function setup(t,execute,browser){const root=await mkdtemp(path.join(tmpdir(),'action-directory-'));const runtime=new Runtime();runtime.execute=execute;const engine=await new HarnessEngine({experimentalChatControllers:true,runtime,dataDir:root,defaultCwd:root,browser}).init();t.after(async()=>{await engine.close();await rm(root,{recursive:true,force:true});});return{root,engine};}
test('actual engine explicit Directory prevents zero-tool final from completing while Off remains ordinary Chat',async t=>{let options;const{engine}=await setup(t,async o=>{options=o;return{output:'All done'};});const on=engine.startRun({workflow:graph,input:{task:'Find three jobs',directoryActions:'on'}});await engine.executions.get(on.id);assert.equal(engine.getRun(on.id).status,'failed');assert.match(engine.getRun(on.id).error,/unfinished/);assert(options.dynamicTools.some(x=>x.name==='relay_directory_action'));assert.equal(options.hostOnlyTools,true);const off=engine.startRun({workflow:graph,input:{task:'Answer text',directoryActions:'off'}});await engine.executions.get(off.id);assert.equal(engine.getRun(off.id).status,'completed');assert(!options.dynamicTools.some(x=>x.name==='relay_directory_action'));});
test('a no-actions provider final tells the model to start the actual next step using the evidence already returned',async t=>{
 const {engine,root}=await setup(t,async o=>{
  const call=(name,args,id)=>o.onToolCall({name,arguments:args,callId:id});
  const dir=(action,data={})=>call('relay_directory_action',{action,...data},'directory-'+action);
  const inspected=await call('relay_workspace',{action:'list',path:root},'initial-read');
  assert.equal(inspected.success,true);
  const review=()=>o.onBeforeFinal({output:'I opened the input; the result has not been saved.',signal:o.signal});
  const continuation=await review();
  assert.equal(continuation.continue,true);
  assert.match(continuation.prompt,/^Directory has no actions/);
  assert.match(continuation.prompt,/use the evidence already returned/);
  assert.match(continuation.prompt,/one concrete next step and its observable result; focus that step and take the next tool action now/);
  assert.match(continuation.prompt,/Do not list or reopen sources already inspected/);
  assert.match(continuation.prompt,/check that exact prerequisite in the focused step and record the actual blocker with the returned receipt/);
  const empty=await dir('read');
  assert.deepEqual(JSON.parse(empty.contentItems[0].text).actions,[],'The host did not invent a step.');
  assert.equal((await dir('plan',{actions:[{id:'save',objective:'Save the verified output',dependsOn:[]}]})).success,true);
  assert.equal((await dir('focus',{id:'save'})).success,true);
  const saved=await call('relay_workspace',{action:'write',path:path.join(root,'result.txt'),text:'Verified output'},'save-output');
  assert.equal(saved.success,true);
  const [receipt]=saved.contentItems.at(-1).text.match(/receipt-[0-9]+/);
  assert.equal((await dir('observe',{outcome:'objective-met',id:'save',claim:'The output was saved.',receipts:[receipt]})).success,true);
  assert.equal(await o.onBeforeFinal({output:'Saved the result.',signal:o.signal}),undefined);
  return {output:'Saved the result.'};
 });
 const run=engine.startRun({workflow:graph,input:{task:'Inspect the inputs, then save the verified output',directoryActions:'on'}});
 await engine.executions.get(run.id);
 assert.equal(engine.getRun(run.id).status,'completed',engine.getRun(run.id).error);
});
test('capped-search completion review keeps work open until the live checks are all Yes',async t=>{
 const {engine,root}=await setup(t,async o=>{
  let seq=0;
  const call=(name,args)=>o.onToolCall({name,arguments:args,callId:'checklist-'+(++seq)});
  const dir=(action,rest={})=>call('relay_directory_action',{action,...rest});
  const checked=async name=>{
   const r=await call('relay_workspace',{action:'read',path:path.join(root,name+'.txt')});
   assert.equal(r.success,true);
   return r.contentItems.at(-1).text.match(/receipt-[0-9]+/)[0];
  };
  const output='Zero verified findings in the stated scope.';
  assert.equal((await dir('plan',{actions:[{id:'scope',objective:'Search the two named sources',dependsOn:[],doneChecks:[
   {id:'sources',check:'Was the planned scope checked?',requestQuote:'in the named local sources'},
   {id:'one',parentId:'sources',check:'Was source one checked?'},
   {id:'two',parentId:'sources',check:'Was source two checked?'},
  ]}]})).success,true);
  assert.equal((await dir('focus',{id:'scope'})).success,true);
  const one=await checked('one');
  const close=checkResults=>dir('observe',{id:'scope',outcome:'objective-met',claim:output,receipts:checkResults.filter(x=>x.yes).map(x=>x.receipt),checkResults});
  const first={id:'one',yes:true,receipt:one};
  const rejection=await close([first,{id:'two',yes:false}]);
  assert.equal(rejection.success,false);
  assert.match(JSON.stringify(rejection.contentItems),/DIRECTORY_DONE_CHECKLIST|still No or unreported/);
  const review=()=>o.onBeforeFinal({output,signal:o.signal});
  assert.equal((await review()).continue,true);
  const two=await checked('two');
  const done=await close([first,{id:'two',yes:true,receipt:two},{id:'sources',yes:true,receipt:two}]);
  assert.equal(done.success,true,JSON.stringify(done));
  assert.equal(JSON.parse(done.contentItems[0].text).actions[0].doneCheckStatus[0].yes,true);
  assert.equal(await review(),undefined);
  return{output};
 });
 const {writeFile}=await import('node:fs/promises');
 for(const name of ['one','two'])await writeFile(path.join(root,name+'.txt'),'No eligible material.');
 const run=engine.startRun({workflow:graph,input:{task:'Find up to two eligible findings in the named local sources.',directoryActions:'on'}});
 await engine.executions.get(run.id);
 assert.equal(engine.getRun(run.id).status,'completed',engine.getRun(run.id).error);
});
test('a closed outline with an explicitly incomplete result gets one read-only recovery, otherwise remains incomplete',async t=>{
 for(const scenario of ['recover','repeated','effect','complete']){
  await t.test(scenario,async t=>{
   const partial='The research remains incomplete. I did not check a second independent source.';
   const {engine,root}=await setup(t,async o=>{
    let seq=0;
    const call=(name,args)=>o.onToolCall({name,arguments:args,callId:'scope-'+(++seq)});
    const dir=async args=>{
     const r=await call('relay_directory_action',args);assert.equal(r.success,true,JSON.stringify(r));return JSON.parse(r.contentItems[0].text);
    };
    const observeSource=async (id,output)=>{
     const r=await call('relay_workspace',{action:'read',path:path.join(root,id+'.txt')});assert.equal(r.success,true);
     const [receipt]=r.contentItems.at(-1).text.match(/receipt-[0-9]+/);
     return dir({action:'observe',outcome:'objective-met',id,claim:output,receipts:[receipt]});
    };
    const review=output=>o.onBeforeFinal({output,signal:o.signal});
    await dir({action:'plan',actions:[{id:'first',objective:'Verify two sources',dependsOn:[]}]});
    await dir({action:'focus',id:'first'});
    if(scenario==='effect'){
     const saved=await call('relay_workspace',{action:'write',path:path.join(root,'saved.txt'),text:'A local result was saved.'});assert.equal(saved.success,true);
    }
    const recorded=await observeSource('first','Only one source verified.');
    assert.equal(recorded.actions[0].state,'observed');
    if(scenario==='complete'||scenario==='effect'){
     const output=scenario==='complete'?'Reported a completed result.':partial;
     assert.equal(await review(output),undefined);
     return{output};
    }
    const prompted=await review(partial);
    assert.equal(prompted.continue,true);assert.match(prompted.prompt,/Preserve the existing actions/);
    assert.match(prompted.prompt,/add and focus one new action and take that step now/);
    assert.deepEqual(await dir({action:'read'}),recorded,'The correction does not rewrite a recorded observation.');
    if(scenario==='repeated'){
     assert.equal(await review(partial),undefined,'No second correction on the same closed outline.');
     return{output:partial};
    }
    await dir({action:'plan',actions:[{id:'second',objective:'Verify the independent second source',dependsOn:['first']}]});
    await dir({action:'focus',id:'second'});
    await observeSource('second','Verified the other source.');
    assert.equal(await review('Verified both sources.'),undefined);
    return{output:'Verified both sources.'};
   });
   const {writeFile}=await import('node:fs/promises');
   for(const id of ['first','second'])await writeFile(path.join(root,id+'.txt'),'Independent source evidence.');
   const run=engine.startRun({workflow:graph,input:{task:'Check and report two independent sources',directoryActions:'on',directoryDiagnostics:'maximal'}});
   await engine.executions.get(run.id);
   const outcome=engine.getRun(run.id);
   assert.equal(outcome.status,'completed',outcome.error);
   assert.equal(outcome.nodes.a.directoryOutcome,['effect','repeated'].includes(scenario)?'incomplete':undefined);
   const trace=engine.runs.get(run.id).turnMachineTrace.head;
   assert.equal(trace.filter(e=>e.kind==='directory.final'&&e.metadata?.phase==='continue-after-reported-incomplete').length,['recover','repeated'].includes(scenario)?1:0);
  });
 }
});
test('typed partial observation retains live search evidence without closing or unblocking work',async t=>{
 for(const scenario of ['fulfilled','exhausted']){
  await t.test(scenario,async t=>{
   const {engine,root}=await setup(t,async o=>{
    let seq=0;const call=(name,args)=>o.onToolCall({name,arguments:args,callId:'outcome-'+(++seq)});
    const directory=o.dynamicTools.find(tool=>tool.name==='relay_directory_action');
    assert.deepEqual(directory.inputSchema.properties.outcome.enum,['objective-met','partial']);
    assert.match(directory.inputSchema.properties.outcome.description,/Required for observe/);
    const dir=async(action,args={})=>call('relay_directory_action',{action,...args});
    const accepted=async(action,args={})=>{const r=await dir(action,args);assert.equal(r.success,true,JSON.stringify(r));return JSON.parse(r.contentItems[0].text);};
    const read=async filename=>{
     const r=await call('relay_workspace',{action:'read',path:path.join(root,filename)});assert.equal(r.success,true);return r.contentItems.at(-1).text.match(/receipt-[0-9]+/)[0];
    };
    await accepted('plan',{actions:[{id:'find_two',objective:'Verify two distinct sources against all required conditions',qualifying:{minQualifyingCount:2,requiredChecks:['remote_us','valid_posting']},...(scenario==='exhausted'?{searchScope:['source-one.txt','source-two.txt'].map(filename=>({tool:'relay_workspace',locator:path.join(root,filename)}))}:{}),dependsOn:[]},{id:'report',objective:'Report both qualifying sources',dependsOn:['find_two']}]});
    await accepted('focus',{id:'find_two'});
    const first=await read('source-one.txt');
    const row=(id,sourceReceipt,region='verified')=>({id,sourceReceipt,checks:[{id:'remote_us',status:region},{id:'valid_posting',status:'verified'}]});
    const observation={id:'find_two',claim:'One qualifying lead and one ineligible candidate; still need a second qualifying lead.',receipts:[first]};
    const before=await accepted('read');
    for(const outcome of [undefined,'unrecognized']){
     const missing=await dir('observe',{...observation,...(outcome===undefined?{}:{outcome})});
     assert.equal(missing.success,false);assert.equal(missing.code,'DIRECTORY_TOOL_ARGUMENTS');
     assert.match(missing.contentItems[0].text,outcome===undefined?/Action observe requires field "outcome"\./:/Action observe\.outcome must be one of "objective-met", "partial"\./);
     assert.match(missing.contentItems[0].text,/No changes were made\./);
     assert.deepEqual(await accepted('read'),before);
    }
    assert.deepEqual(await accepted('read'),before);
    const partial=await accepted('observe',{...observation,outcome:'partial',candidateRows:[row('first',first)]});
    assert.equal(partial.focus,'find_two');
    assert.deepEqual(partial.actions.map(x=>x.state),['active','pending']);
    assert.equal(partial.actions[0].observation,undefined);
    assert.deepEqual(partial.actions[0].notes[0].receipts,[first]);
    assert.deepEqual(partial.ready,[]);
    const invalid=await dir('observe',{...observation,outcome:'objective-met'});
    assert.equal(invalid.code,'DIRECTORY_QUALIFICATION');
    assert.deepEqual(await accepted('read'),partial);
    assert.equal(partial.actions[0].notes[0].qualification.count,1);
    assert.equal((await dir('focus',{id:'report'})).code,'DIRECTORY_NOT_READY');
    if(scenario==='exhausted'){
     const block=(receipts,claim='The initial ten-minute window elapsed.')=>dir('block',{id:'find_two',blocker:'search-limit-reached',claim,receipts});
     const noReceipts=await block([]);
     assert.equal(noReceipts.success,false);assert.equal(noReceipts.code,'DIRECTORY_TOOL_ARGUMENTS');
     assert.match(noReceipts.contentItems[0].text,/Action block\.receipts needs at least 1 item\(s\)\./);
     assert.match(noReceipts.contentItems[0].text,/No changes were made\./);
     assert.deepEqual(await accepted('read'),partial);
     assert.equal((await block([first])).code,'DIRECTORY_SEARCH_SCOPE');
     const missing=await call('relay_workspace',{action:'read',path:path.join(root,'missing-source.txt')});
     assert.equal(missing.success,false);
     const failureReceipt=(await accepted('read')).receipts.at(-1);
     assert.equal(failureReceipt.success,false);
     assert.equal((await block([first,failureReceipt.id])).code,'DIRECTORY_SEARCH_SCOPE');
     const repeat=await read('source-one.txt');
     assert.equal((await block([first,repeat])).code,'DIRECTORY_SEARCH_SCOPE','Repeated successful reads of the same source do not cover the other source.');
     assert.equal((await accepted('read')).focus,'find_two');
     const premature=await o.onBeforeFinal({output:'I stopped after the first source.',signal:o.signal});
     assert.ok(premature,'The host requests continuation after the rejected stop.');
     const second=await read('source-two.txt');
     await accepted('observe',{...observation,outcome:'partial',receipts:[first,second],candidateRows:[row('first',first),row('second',second,'unmet')]});
     assert.equal((await block([first,second],'Both permitted sources were checked; one of two qualified.')).success,true);
     assert.equal(await o.onBeforeFinal({output:'One qualifying source verified; the agreed search limit was reached.',signal:o.signal}),undefined);
     return{output:'One qualifying source verified; the agreed search limit was reached.'};
    }
    assert.equal((await dir('block',{id:'find_two',blocker:'search-limit-reached',claim:'Estimated time elapsed.',receipts:[first]})).code,'DIRECTORY_SEARCH_SCOPE','A successful first read with no finite scope cannot prove exhaustion.');
    const second=await read('source-two.txt');
    const attempt=(ids,rows)=>dir('observe',{id:'find_two',outcome:'objective-met',claim:'Two qualifying current postings. Remaining: the second source is remote, but its US eligibility is not verified.',receipts:ids,candidateRows:rows});
    const prior=await accepted('read');
    const unknown=await attempt([first,second],[row('first',first),row('second',second,'unknown')]);
    assert.equal(unknown.code,'DIRECTORY_QUALIFICATION');assert.match(unknown.contentItems[0].text,/1 candidates.*2 needed/);
    const unmet=await attempt([first,second],[row('first',first),row('second',second,'unmet')]);
    assert.equal(unmet.code,'DIRECTORY_QUALIFICATION');
    assert.equal((await attempt([first,second],[row('first',first),row('FIRST',second)])).code,'DIRECTORY_QUALIFICATION');
    assert.equal((await attempt([first,second],[row('first',first),row('same_receipt',first)])).code,'DIRECTORY_QUALIFICATION');
    assert.deepEqual(await accepted('read'),prior,'Rejected qualified counts retain focus, notes, and receipts.');
    const reread=await read('source-one.txt');
    const duplicated=await attempt([first,reread],[row('first',first),row('same_source',reread)]);
    assert.equal(duplicated.code,'DIRECTORY_QUALIFICATION');assert.match(duplicated.contentItems[0].text,/repeating the same source/);
    const completed=await accepted('observe',{id:'find_two',outcome:'objective-met',claim:'Confirmed two distinct sources.',receipts:[first,second],candidateRows:[row('first',first),row('second',second)]});
    assert.equal(completed.actions[0].observation.qualification.count,2);
    assert.deepEqual(completed.ready,['report']);
    await accepted('focus',{id:'report'});
    const report=await read('source-two.txt');
    await accepted('observe',{id:'report',outcome:'objective-met',claim:'Both qualifying sources were retained for the report.',receipts:[report]});
    assert.equal(await o.onBeforeFinal({output:'Verified both sources.',signal:o.signal}),undefined);
    return{output:'Verified both sources.'};
   });
   const {writeFile}=await import('node:fs/promises');
   for(const filename of ['source-one.txt','source-two.txt'])await writeFile(path.join(root,filename),'Independent source evidence.');
   const run=engine.startRun({workflow:graph,input:{task:'Find and verify two independent sources',directoryActions:'on',directoryDiagnostics:'maximal'}});
   await engine.executions.get(run.id);
   const done=engine.getRun(run.id);
   assert.equal(done.status,'completed',done.error);
   assert.equal(done.nodes.a.directoryOutcome,scenario==='exhausted'?'incomplete':undefined);
   const trace=engine.runs.get(run.id).turnMachineTrace.head;
   assert(trace.some(e=>e.kind==='directory.mutation'&&e.metadata?.observeOutcome==='partial'&&e.metadata.qualifyingCount===1&&e.metadata.requiredQualifyingCount===2));
   if(scenario==='fulfilled'){
    assert(trace.some(e=>e.kind==='directory.mutation'&&e.metadata?.code==='DIRECTORY_QUALIFICATION'&&e.metadata.qualifyingCount===1&&e.metadata.requiredQualifyingCount===2));
    assert(trace.some(e=>e.kind==='directory.mutation'&&e.metadata?.observeOutcome==='objective-met'&&e.metadata.qualifyingCount===2&&e.metadata.requiredQualifyingCount===2));
   }
  });
 }
});
test('qualification diagnostics repair the exact field; exhausted Directory retries retain source notes without releasing candidate prose',async t=>{
 for(const scenario of ['safe','prior-effect','empty-final','provider-incomplete']){
  await t.test(scenario,async t=>{
   const {engine,root}=await setup(t,async o=>{
    let seq=0;const call=(name,args)=>o.onToolCall({name,arguments:args,callId:'qualify-repair-'+(++seq)});
    const dir=async(action,args={})=>call('relay_directory_action',{action,...args});
    const accepted=async(action,args={})=>{const r=await dir(action,args);assert.equal(r.success,true,JSON.stringify(r));return JSON.parse(r.contentItems[0].text);};
    const base={id:'find',objective:'Verify two qualifying candidates',dependsOn:[]};
    for(const [qualifying,description] of [
     [{minQualifyingCount:2,requiredChecks:'remote'},/Action plan\.actions\[0\]\.qualifying\.requiredChecks must be an array\./],
     [{minQualifyingCount:2,requiredChecks:['PRIVATE SECRET TOKEN']},/Action plan\.actions\[0\]\.qualifying\.requiredChecks\[0\] does not match its declared format\./],
     [{minQualifyingCount:'2',requiredChecks:['remote']},/Action plan\.actions\[0\]\.qualifying\.minQualifyingCount must be an integer\./],
     [{minQualifyingCount:2,requiredChecks:['remote','remote']},/Action plan\.actions\[0\]\.qualifying\.requiredChecks must not repeat items\./],
     [{minQualifyingCount:2,requiredChecks:['remote'],secret:'PRIVATE SECRET TOKEN'},/Action plan\.actions\[0\]\.qualifying does not accept field\(s\) "secret"\. Allowed: minQualifyingCount, requiredChecks\./]
    ]){
     const before=await accepted('read');
     const bad=await dir('plan',{actions:[{...base,qualifying}]});
     assert.equal(bad.success,false);assert.equal(bad.code,'DIRECTORY_TOOL_ARGUMENTS');assert.match(bad.contentItems[0].text,description);
     assert.match(bad.contentItems[0].text,/No changes were made\./);
     assert.doesNotMatch(bad.contentItems[0].text,/PRIVATE SECRET TOKEN/);
     assert.deepEqual(await accepted('read'),before);
    }
    assert.deepEqual((await accepted('read')).actions,[]);
    await accepted('plan',{actions:[{...base,qualifying:{minQualifyingCount:2,requiredChecks:['remote']}}]});
    await accepted('focus',{id:'find'});
    if(scenario==='prior-effect')assert.equal((await call('relay_workspace',{action:'write',path:path.join(root,'local.txt'),text:'One authorized fixture write.'})).success,true);
    const savePartial=async i=>{
     const result=await call('relay_workspace',{action:'read',path:path.join(root,'source-'+i+'.txt')});
     assert.equal(result.success,true);
     const [receipt]=result.contentItems.at(-1).text.match(/receipt-[0-9]+/);
     return accepted('observe',{id:'find',outcome:'partial',claim:'Agent-recorded partial check '+i+'.',receipts:[receipt]});
    };
    const review=(options={})=>o.onBeforeFinal({output:'UNVERIFIED FINAL CLAIM',signal:o.signal,...options});
    await savePartial(1);
    assert.equal((await review()).continue,true);
    await savePartial(2);
    assert.equal((await review()).continue,true);
    const latest=await savePartial(3);
    assert.equal(latest.actions[0].notes.length,3);
    return await review(scenario==='empty-final'?{output:''}:scenario==='provider-incomplete'?{incomplete:true}:{});
   });
   const {writeFile}=await import('node:fs/promises');
   for(let i=1;i<=3;i++)await writeFile(path.join(root,'source-'+i+'.txt'),'Fixture source '+i+'.');
   const run=engine.startRun({workflow:graph,input:{task:'Report two verified sources only',directoryActions:'on',directoryDiagnostics:'maximal'}});
   await engine.executions.get(run.id);
   const done=engine.getRun(run.id),trace=engine.runs.get(run.id).turnMachineTrace.head;
   assert.equal(done.status,'failed',done.error);assert.equal(done.errorCode,'DIRECTORY_ACTION_UNFINISHED');
   assert.equal(done.nodes.a.directoryCheckpoint,scenario==='safe'?'partial-source-notes':undefined);
   assert.equal(done.nodes.a.directoryOutcome,scenario==='safe'?'incomplete':undefined);
   assert.doesNotMatch(String(done.output),/UNVERIFIED FINAL CLAIM/);
   const ledger=await engine.actionDirectories.get(run.id,'Unchanged objective');
   assert.deepEqual(ledger.read().actions[0].notes.map(note=>note.claim),[1,2,3].map(i=>'Agent-recorded partial check '+i+'.'));
   assert.deepEqual(trace.filter(e=>e.kind==='directory.mutation'&&e.metadata?.operation==='plan'&&e.metadata.phase==='rejected').map(e=>e.metadata.code),Array(5).fill('DIRECTORY_TOOL_ARGUMENTS'));
   assert.doesNotMatch(JSON.stringify(trace),/PRIVATE SECRET TOKEN|UNVERIFIED FINAL CLAIM/);
  });
 }
});
test('a search-only receipt can preserve zero candidate partial progress and continue, but cannot close counted work',async t=>{
 const {engine,root}=await setup(t,async o=>{
  let seq=0;const call=(name,args)=>o.onToolCall({name,arguments:args,callId:'discovery-'+(++seq)});
  const directory=o.dynamicTools.find(tool=>tool.name==='relay_directory_action');
  assert.equal(directory.inputSchema.properties.candidateRows.minItems,0);
  const dir=(action,args={})=>call('relay_directory_action',{action,...args});
  const accepted=async(action,args={})=>{const r=await dir(action,args);assert.equal(r.success,true,JSON.stringify(r));return JSON.parse(r.contentItems[0].text);};
  const receipt=async(action,location)=>{
   const r=await call('relay_workspace',{action,path:location});assert.equal(r.success,true);return r.contentItems.at(-1).text.match(/receipt-[0-9]+/)[0];
  };
  const review=output=>o.onBeforeFinal({output,signal:o.signal});
  await accepted('plan',{actions:[{id:'find',objective:'Verify one qualifying source',qualifying:{minQualifyingCount:1,requiredChecks:['fit']},dependsOn:[]}]});
  await accepted('focus',{id:'find'});
  assert.equal((await review('No source checked yet.')).continue,true);
  for(const candidateRows of [[],undefined]){
   const found=await receipt('list',root);
   const args={id:'find',claim:'The index was checked; no individual source evaluated yet.',receipts:[found],...(candidateRows===undefined?{}:{candidateRows})};
   const before=await accepted('read');
   assert.equal((await dir('observe',{...args,outcome:'objective-met'})).code,'DIRECTORY_QUALIFICATION');
   const malformed=await dir('observe',{...args,outcome:'partial',candidateRows:null});
   assert.equal(malformed.success,false);assert.equal(malformed.code,'DIRECTORY_TOOL_ARGUMENTS');
   assert.match(malformed.contentItems[0].text,/Action observe\.candidateRows must be an array\./);
   assert.match(malformed.contentItems[0].text,/No changes were made\./);
   assert.deepEqual(await accepted('read'),before);
   const partial=await accepted('observe',{...args,outcome:'partial'});
   assert.equal(partial.focus,'find');assert.equal(partial.actions[0].state,'active');assert.deepEqual(partial.ready,[]);
   assert.deepEqual(partial.actions[0].notes.at(-1).qualification,{count:0,candidateRows:[]});
   assert.deepEqual(partial.actions[0].notes.at(-1).receipts,[found]);
   if(candidateRows!==undefined){
    const next=await review('I checked a result index, and no candidate is verified.');
    assert.equal(next.continue,true);assert.match(next.prompt,/new finding for the active action/);
   }
  }
  const checked=await receipt('read',path.join(root,'candidate.txt'));
  await accepted('observe',{id:'find',outcome:'objective-met',claim:'One actual qualifying source.',receipts:[checked],candidateRows:[{id:'candidate',sourceReceipt:checked,checks:[{id:'fit',status:'verified'}]}]});
  assert.equal(await review('One source verified.'),undefined);
  return{output:'One source verified.'};
 });
 const {writeFile}=await import('node:fs/promises');await writeFile(path.join(root,'candidate.txt'),'Independent candidate source.');
 const run=engine.startRun({workflow:graph,input:{task:'Find one verified candidate from available sources',directoryActions:'on',directoryDiagnostics:'maximal'}});
 await engine.executions.get(run.id);
 assert.equal(engine.getRun(run.id).status,'completed',engine.getRun(run.id).error);
 const trace=engine.runs.get(run.id).turnMachineTrace.head;
 assert.equal(trace.filter(e=>e.kind==='directory.mutation'&&e.metadata?.observeOutcome==='partial'&&e.metadata.qualifyingCount===0&&e.metadata.requiredQualifyingCount===1).length,2);
});
test('actual handler work drives action observation and durable same-task state without payload imports',async t=>{let state;const{engine,root}=await setup(t,async o=>{const call=async args=>{const r=await o.onToolCall({name:'relay_directory_action',arguments:args,callId:'directory'});assert.equal(r.success,true,JSON.stringify(r));return JSON.parse(r.contentItems[0].text);};state=await call({action:'read'});state=await call({action:'plan',revision:state.revision,actions:[{id:'inspect',objective:'List current directory',dependsOn:[]}]});state=await call({action:'focus',revision:state.revision,id:'inspect'});const r=await o.onToolCall({name:'relay_workspace',arguments:{action:'list',path:root},callId:'list'});assert.equal(r.success,true,JSON.stringify(r));state=await call({action:'read'});assert.equal(state.receipts.length,1);state=await call({action:'observe',outcome:'objective-met',revision:state.revision,id:'inspect',claim:'The folder listing returned',receipts:[state.receipts[0].id]});assert.equal(Boolean(await o.onBeforeFinal({signal:o.signal})),false);return{output:'Listed folder'};});const run=engine.startRun({workflow:graph,input:{task:'List current folder',directoryActions:'on'}});await engine.executions.get(run.id);assert.equal(engine.getRun(run.id).status,'completed',engine.getRun(run.id).error);assert.equal(engine.getRun(run.id).nodes.a.directoryContext,undefined,'Action Directory works with diagnostic capture off');const store=new TaskActionDirectoryStore(root);const reopened=await store.get(run.id,'Ignored new objective');assert.equal(reopened.read().actions[0].state,'observed');const other=await store.get('separate-task','Another objective');assert.equal(other.read().actions.length,0);assert.equal(other.read().objective,'Another objective');await store.close();});
test('same display group does not inherit action mode or action state',async t=>{const{engine}=await setup(t,async()=>({output:'No work'}));const first=engine.startRun({workflow:graph,input:{task:'First',directoryActions:'on'}});await engine.executions.get(first.id);const second=engine.startRun({workflow:graph,input:{task:'Second'}},{chatDisplayGroupId:first.id,sourceTaskId:first.id});await engine.executions.get(second.id);const run=engine.getRun(second.id);assert.equal(run.directoryActions,undefined);assert.equal(run.status,'completed');assert.notEqual(run.taskId||run.id,first.id);});
test('late Directory callback after cancellation cannot mutate durable state',async t=>{let options;const{engine}=await setup(t,async o=>{options=o;return{output:'No actions'};});const run=engine.startRun({workflow:graph,input:{task:'Do work',directoryActions:'on'}});await engine.executions.get(run.id);const ledger=await engine.actionDirectories.get(run.id,'Work');const before=ledger.read();const result=await options.onToolCall({name:'relay_directory_action',arguments:{action:'plan',revision:before.revision,actions:[{id:'late',objective:'Late',dependsOn:[]}]}});assert.equal(result.success,false);assert.equal(result.code,'ABORT_ERR');assert.deepEqual(ledger.read(),before);});
test('actual provider correction is bounded and read-only evidence remains available without focus',async t=>{const{engine}=await setup(t,async o=>{assert.equal((await o.onBeforeFinal({signal:o.signal})).continue,true);const read=await o.onToolCall({name:'relay_workspace',arguments:{action:'list',path:'.'},callId:'read'});assert.equal(read.success,true);await assert.rejects(o.onBeforeFinal({signal:o.signal}),{code:'DIRECTORY_ACTION_UNFINISHED'});return{output:'Not complete'};});const run=engine.startRun({workflow:graph,input:{task:'Find jobs',directoryActions:'on'}});await engine.executions.get(run.id);assert.equal(engine.getRun(run.id).status,'failed');});
test('real steerRun blocks prior focus durably before redirecting provider',async t=>{let ready,finish;const started=new Promise(r=>ready=r);const{engine}=await setup(t,async o=>{const call=async args=>JSON.parse((await o.onToolCall({name:'relay_directory_action',arguments:args})).contentItems[0].text);let s=await call({action:'plan',revision:0,actions:[{id:'old',objective:'Original',dependsOn:[]}]});await call({action:'focus',id:'old',revision:s.revision});o.onEvent({type:'thread',threadId:'fixture-thread',turnId:'turn'});ready();await new Promise(r=>finish=r);return{output:'Redirected'};});engine.runtime.steerAgent=async()=>({accepted:true});const run=engine.startRun({workflow:graph,input:{task:'Original',directoryActions:'on'}});await started;const before=(await engine.actionDirectories.get(run.id,'Original')).read();await engine.steerRun(run.id,{nodeId:'a',message:'Stop that approach; use a different source.'});const after=(await engine.actionDirectories.get(run.id,'Original')).read();assert(after.revision>before.revision);assert.equal(after.focus,null);assert.equal(after.actions[0].state,'blocked');assert.equal(after.steering.requiresReplan,true);finish();await engine.executions.get(run.id);assert.equal(engine.getRun(run.id).status,'failed');});
import {handleTaskActionDirectoryHttp} from '../lib/task-action-directory-http.mjs';
import {access,readFile} from 'node:fs/promises';
test('human HTTP redirect invalidates cached provider focus before its next effect',async t=>{let ready,finish,options;const started=new Promise(r=>ready=r);const{engine,root}=await setup(t,async o=>{options=o;const call=async args=>JSON.parse((await o.onToolCall({name:'relay_directory_action',arguments:args})).contentItems[0].text);let s=await call({action:'plan',revision:0,actions:[{id:'old',objective:'Old work',dependsOn:[]},{id:'new',objective:'New work',dependsOn:[]}]});await call({action:'focus',id:'old',revision:s.revision});ready();await new Promise(r=>finish=r);return{output:'Not finished'};});const run=engine.startRun({workflow:graph,input:{task:'Work',directoryActions:'on'}});await started;const ledger=await engine.actionDirectories.get(run.id,'Work');const edit=async payload=>handleTaskActionDirectoryHttp({req:{method:'POST',headers:{},url:'/api/conversations/'+run.id+'/action-directory?taskId='+run.id},pathname:'/api/conversations/'+run.id+'/action-directory',engine,conversations:{},res:{},body:async()=>payload,json:(_res,status)=>assert.equal(status,200)});await edit({action:'block',id:'old',claim:'Redirect to new action',revision:ledger.read().revision});await edit({action:'focus',id:'new',revision:ledger.read().revision});const result=await options.onToolCall({name:'relay_workspace',callId:'stale-write',arguments:{action:'write',path:path.join(root,'MUST-NOT-EXIST.txt'),text:'wrong action'}});assert.equal(result.success,false);assert.equal(result.code,'DIRECTORY_CHANGED');await assert.rejects(access(path.join(root,'MUST-NOT-EXIST.txt')));assert.equal(ledger.read().receipts.length,0);const refreshed=await options.onToolCall({name:'relay_directory_action',arguments:{action:'read'}});assert.equal(refreshed.success,true);const current=await options.onToolCall({name:'relay_workspace',callId:'current-write',arguments:{action:'write',path:path.join(root,'MUST-NOT-EXIST.txt'),text:'authorized current action'}});assert.equal(current.success,true,JSON.stringify(current));assert.equal(await readFile(path.join(root,'MUST-NOT-EXIST.txt'),'utf8'),'authorized current action');assert.equal(ledger.read().receipts.at(-1).actionId,'new');finish();await engine.executions.get(run.id);});
test('human edit during awaited handoff cannot become an unseen provider revision',async t=>{let calls=0,firstId;const{engine,root}=await setup(t,async o=>{if(++calls===1)return{output:'First ordinary turn'};assert.match(o.prompt,/"revision":0/);assert.doesNotMatch(o.prompt,/Unseen action/);const write=()=>o.onToolCall({name:'relay_workspace',callId:'handoff-write',arguments:{action:'write',path:path.join(root,'handoff.txt'),text:'current focus'}});const denied=await write();assert.equal(denied.success,false);assert.equal(denied.code,'DIRECTORY_CHANGED');await assert.rejects(access(path.join(root,'handoff.txt')));const observed=await o.onToolCall({name:'relay_directory_action',arguments:{action:'read'}});assert.equal(observed.success,true);const accepted=await write();assert.equal(accepted.success,true,JSON.stringify(accepted));assert.equal(await readFile(path.join(root,'handoff.txt'),'utf8'),'current focus');return{output:'Not complete'};});const first=engine.startRun({workflow:graph,input:'Initial ordinary turn'});firstId=first.id;await engine.executions.get(first.id);let held=false;engine.fitHandoff=async(_handoff,_node,_graph,prompt)=>{held=true;await new Promise(r=>setTimeout(r,1));const ledger=await engine.actionDirectories.get(firstId,'Initial ordinary turn');let s=await ledger.edit({action:'plan',revision:0,actions:[{id:'new',objective:'Unseen action',dependsOn:[]}]},{authority:'human'});await ledger.edit({action:'focus',id:'new',revision:s.revision},{authority:'human'});return{prompt,runtimeContinuity:undefined,continuity:{method:'none'}};};const next=engine.continueRun(first.id,{nodeId:'a',message:'Use Directory',directoryActions:'on'});await engine.executions.get(next.id);assert.equal(held,true);assert.equal(calls,2);assert.equal(engine.getRun(next.id).errorCode,'DIRECTORY_ACTION_UNFINISHED');});

test('blocked dependency replay permits an honest final after one recovery but does not record the dependent effect',async t=>{
 const{engine,root}=await setup(t,async o=>{
  const call=(args,i)=>o.onToolCall({name:'relay_directory_action',arguments:args,callId:'dir-'+i});
  assert.equal((await call({action:'plan',actions:[{id:'route',objective:'Verify route',dependsOn:[]},{id:'dependent',objective:'Run only after verification',dependsOn:['route']}]},1)).success,true);
  const outOfOrder=await call({action:'observe',outcome:'objective-met',id:'route',claim:'Candidate observed',receipts:['receipt-unissued']},2);assert.equal(outOfOrder.code,'DIRECTORY_OBSERVATION');assert.match(outOfOrder.contentItems[0].text,/not focused/);
  assert.equal((await o.onBeforeFinal({signal:o.signal})).continue,true);
  assert.equal((await call({action:'focus',id:'route'},3)).success,true);
  const missingReceipt=await call({action:'block',id:'route',blocker:'prerequisite-unavailable',claim:'No source was checked.'},4);
  assert.equal(missingReceipt.success,false);assert.equal(missingReceipt.code,'DIRECTORY_TOOL_ARGUMENTS');
  assert.match(missingReceipt.contentItems[0].text,/Action block requires field "receipts"\./);
  assert.match(missingReceipt.contentItems[0].text,/No changes were made\./);
  const missing=await o.onToolCall({name:'relay_workspace',arguments:{action:'list',path:path.join(root,'required-input')},callId:'verify-unavailable'});
  assert.equal(missing.success,false);
  assert.equal((await call({action:'block',id:'route',blocker:'prerequisite-unavailable',claim:'The required input directory does not exist.',receipts:['receipt-1']},5)).success,true);
  assert.equal(Boolean(await o.onBeforeFinal({signal:o.signal})),false);
  return{output:'Could not confirm the route. No dependent work was performed.'};
 });
 for(const mode of ['off','on','maximal']){
  const run=engine.startRun({workflow:graph,input:{task:'Check a candidate route',directoryActions:'on',directoryDiagnostics:mode}});
  await engine.executions.get(run.id);
  const result=engine.getRun(run.id);
  assert.equal(result.status,'completed',result.error);assert.equal(result.nodes.a.directoryOutcome,'incomplete');assert.match(result.output,/No dependent work/);
  const ledger=await engine.actionDirectories.get(run.id,'Check a candidate route');
  assert.deepEqual(ledger.finalStatus().dependencyBlocked,[{id:'dependent',blockedBy:['route']}]);
  assert.deepEqual(ledger.read().actions[0].observation.receipts,['receipt-1']);
  if(mode==='maximal'){
   const observed=engine.runs.get(run.id).turnMachineTrace.head;
   assert(observed.some(e=>e.metadata?.reason==='blocked-paths'&&e.metadata?.dependencyBlockedCount===1),JSON.stringify(observed.at(-1)));
  }
 }
});

test('focus-after-read live trace replay advances without repeating the successful workspace read',async t=>{
 const{engine}=await setup(t,async o=>{
  const dir=(action,args={})=>o.onToolCall({name:'relay_directory_action',callId:'dir-'+action,arguments:{action,...args}});
  const plan=await dir('plan',{actions:[{id:'find',objective:'Find local input',dependsOn:[]},{id:'use',objective:'Inspect another source',dependsOn:['find']}]});
  assert.equal(plan.success,true);
  const read=await o.onToolCall({name:'relay_workspace',callId:'first-list',arguments:{action:'list',path:'.'}});
  assert.equal(read.success,true,JSON.stringify(read));
  const note=read.contentItems.at(-1).text;
  assert.match(note,/cite this same-turn read/);
  const [receipt]=note.match(/receipt-[0-9]+/);
  const obs=()=>dir('observe',{outcome:'objective-met',id:'find',claim:'Read the local inputs',receipts:[receipt]});
  assert.equal((await obs()).code,'DIRECTORY_OBSERVATION');
  const stopped=await dir('block',{id:'find',blocker:'prerequisite-unavailable',claim:'I found the input but the work is incomplete.',receipts:[receipt]});
  assert.equal(stopped.code,'DIRECTORY_BLOCKER');
  assert.match(stopped.contentItems[0].text,/already found or read/);
  assert.equal((await dir('focus',{id:'find'})).success,true);
  const observed=await obs();assert.equal(observed.success,true,JSON.stringify(observed));
  const state=JSON.parse(observed.contentItems[0].text);assert.deepEqual(state.ready,['use']);
  assert.equal((await dir('focus',{id:'use'})).success,true);
  const missingSource=await o.onToolCall({name:'relay_workspace',callId:'missing-second-source',
     arguments:{action:'read',path:'does-not-exist-second-source.txt'}});
   assert.equal(missingSource.success,false,'The blocked route must be based on an actual failed source attempt.');
   const missingNote=missingSource.contentItems.at(-1).text;
   const [missingReceipt]=missingNote.match(/receipt-[0-9]+/);
   assert.equal((await dir('block',{id:'use',blocker:'no-viable-route',
     claim:'The specific requested second source was not found.',receipts:[missingReceipt]})).success,true);
  assert.equal(Boolean(await o.onBeforeFinal({signal:o.signal})),false);
  return{output:'Found the local input; no other source was contacted.'};
 });
 for(const mode of ['off','on','maximal']){
  const run=engine.startRun({workflow:graph,input:{task:'Inspect input and another source',directoryActions:'on',directoryDiagnostics:mode}});
  await engine.executions.get(run.id);const result=engine.getRun(run.id);assert.equal(result.status,'completed',result.error);
  const ledger=await engine.actionDirectories.get(run.id,'Inspect input and another source');
  assert.equal(ledger.read().receipts.length,2);
  assert.equal(ledger.read().receipts[0].linkedByActionId,'find');
  assert.equal(ledger.read().receipts[1].success,false,'The missing-source attempt stays recorded.');
  if(mode==='maximal')assert(engine.runs.get(run.id).turnMachineTrace.head.some(e=>e.kind==='directory.mutation'&&e.metadata.linkedReadCount===1));
 }
});

test('one completed discovery step cannot turn a rejected extension into a successful final',async t=>{
 const{engine}=await setup(t,async o=>{
  let index=0;
  const dir=(action,args={})=>o.onToolCall({name:'relay_directory_action',callId:'append-'+ ++index,arguments:{action,...args}});
  const first={id:'find_profile',objective:'Find application materials',dependsOn:[]};
  const after={id:'find_jobs',objective:'Check a local synthetic posting',dependsOn:['find_profile']};
  assert.equal((await dir('plan',{actions:[first]})).success,true);
  assert.equal((await dir('focus',{id:first.id})).success,true);
  const read=await o.onToolCall({name:'relay_workspace',callId:'profile-list',arguments:{action:'list',path:'.'}});
  const [id]=read.contentItems.at(-1).text.match(/receipt-[0-9]+/);
  assert.equal((await dir('observe',{outcome:'objective-met',id:first.id,claim:'Located material',receipts:[id]})).success,true);
  const rejected=await dir('plan',{actions:[{...first,objective:'Rewrite attempted step'},after]});
  assert.equal(rejected.code,'DIRECTORY_RECORDED_ACTION');
  const repair=await o.onBeforeFinal({signal:o.signal});assert.equal(repair.continue,true);assert.match(repair.prompt,/existing outline is partial/);
  const add=await dir('plan',{actions:[after]});assert.equal(add.success,true,JSON.stringify(add));
  const state=JSON.parse(add.contentItems[0].text);assert.deepEqual(state.ready,[after.id]);assert.equal(state.actions[0].objective,first.objective);
  assert.equal((await dir('focus',{id:after.id})).success,true);
  const job=await o.onToolCall({name:'relay_workspace',callId:'posting-list',arguments:{action:'list',path:'.'}});
  const [evidence]=job.contentItems.at(-1).text.match(/receipt-[0-9]+/);
  assert.equal((await dir('observe',{outcome:'objective-met',id:after.id,claim:'Checked the synthetic source',receipts:[evidence]})).success,true);
  assert.equal(Boolean(await o.onBeforeFinal({signal:o.signal})),false);
  return{output:'Checked a fixture; no external effect.'};
 });
 const run=engine.startRun({workflow:graph,input:{task:'Find material and check a source',directoryActions:'on',directoryDiagnostics:'maximal'}});
 await engine.executions.get(run.id);
 const result=engine.getRun(run.id);assert.equal(result.status,'completed',result.error);assert.match(result.output,/Checked a fixture/);
});

test('Directory reports closed work separately from unready dependencies and resumes at a ready action',async t=>{
 const {engine}=await setup(t,async o=>{
  let i=0;
  const dir=(action,args={})=>o.onToolCall({name:'relay_directory_action',callId:'focus-recovery-'+ ++i,arguments:{action,...args}});
  const read=()=>o.onToolCall({name:'relay_workspace',callId:'evidence-'+ ++i,arguments:{action:'list',path:'.'}});
  const receipt=async()=>{const r=await read();assert.equal(r.success,true);return r.contentItems.at(-1).text.match(/receipt-\d+/)[0];};
  assert.equal((await dir('plan',{actions:[{id:'find_input',objective:'Locate the fixture',dependsOn:[]},{id:'find_source',objective:'Inspect the next source',dependsOn:['find_input']},{id:'do_work',objective:'Use the next source',dependsOn:['find_source']}]})).success,true);
  assert.equal((await dir('focus',{id:'find_input'})).success,true);
  const first=await receipt();
  assert.equal((await dir('observe',{outcome:'objective-met',id:'find_input',claim:'Located input',receipts:[first]})).success,true);
  const unassigned=await receipt();
  const repeat=await dir('observe',{outcome:'objective-met',id:'find_input',claim:'Repeated observation',receipts:[unassigned]});
  assert.equal(repeat.code,'DIRECTORY_OBSERVATION');assert.match(repeat.contentItems[0].text,/already observed.*Ready next actions: find_source/);
  const closed=await dir('focus',{id:'find_input'});
  assert.equal(closed.code,'DIRECTORY_ACTION_CLOSED');assert.match(closed.contentItems[0].text,/already observed.*Ready next actions: find_source/);
  const waiting=await dir('focus',{id:'do_work'});
  assert.equal(waiting.code,'DIRECTORY_NOT_READY');assert.match(waiting.contentItems[0].text,/waiting on find_source.*Ready next actions: find_source/);
  assert.equal((await dir('focus',{id:'find_source'})).success,true);
  assert.equal((await dir('observe',{outcome:'objective-met',id:'find_source',claim:'Inspected source',receipts:[await receipt()]})).success,true);
  assert.equal((await dir('focus',{id:'do_work'})).success,true);
  assert.equal((await dir('observe',{outcome:'objective-met',id:'do_work',claim:'Checked input',receipts:[await receipt()]})).success,true);
  assert.equal(Boolean(await o.onBeforeFinal({signal:o.signal})),false);
  return {output:'Completed fixture'};
 });
 const run=engine.startRun({workflow:graph,input:{task:'Reproduce failed focus, then continue',directoryActions:'on',directoryDiagnostics:'maximal'}});
 await engine.executions.get(run.id);
 const result=engine.getRun(run.id);assert.equal(result.status,'completed',result.error);
 const outcomes=engine.runs.get(run.id).turnMachineTrace.head.filter(e=>e.kind==='directory.mutation'&&e.metadata.phase==='rejected').map(e=>e.metadata);
 assert.deepEqual(outcomes.map(x=>[x.code,x.actionState,x.unmetDependencyCount,x.readyActionCount]),[
  ['DIRECTORY_OBSERVATION','observed',0,1],['DIRECTORY_ACTION_CLOSED','observed',0,1],['DIRECTORY_NOT_READY','pending',1,1]
 ]);
});

test('one extra Directory continuation after a verified milestone, but not for opening a source alone',async t=>{
 let scenarios=0;
 const{engine,root}=await setup(t,async o=>{
  const scenario=++scenarios;
  let i=0;
  const call=async(name,args)=>{
   const result=await o.onToolCall({name,arguments:args,callId:'continuation-'+(++i)});
   assert.equal(result.success,true,JSON.stringify(result));
   return result;
  };
  const dir=async args=>JSON.parse((await call('relay_directory_action',args)).contentItems[0].text);
  const review=()=>o.onBeforeFinal({signal:o.signal});
  await dir({action:'plan',actions:[{id:'profile',objective:'Locate the supplied fixture profile',dependsOn:[]},{id:'posting',objective:'Inspect the fixture posting',dependsOn:['profile']}]});
  await dir({action:'focus',id:'profile'});
  await call('relay_workspace',{action:'list',path:root});
  const first=await review();assert.equal(first.continue,true);
  if(scenario===3){
   await call('relay_workspace',{action:'list',path:root});
   await assert.rejects(review(),{code:'DIRECTORY_ACTION_UNFINISHED'});throw Object.assign(Error('no actual completion'),{code:'DIRECTORY_ACTION_UNFINISHED'});
  }
  let snapshot=await dir({action:'read'});
  await dir({action:'observe',outcome:'objective-met',id:'profile',claim:'Located the fixture profile; discovery step resolved',receipts:[snapshot.receipts.at(-1).id]});
  await dir({action:'focus',id:'posting'});
  await call('relay_workspace',{action:'list',path:root});
  const next=await review();assert.equal(next.continue,true);assert.match(next.prompt,/Inspect the fixture posting/);assert.match(next.prompt,/opening a source is not inspecting it/);assert.match(next.prompt,/Never repeat a confirmed or unknown effect/);
  if(scenario===2){
   await assert.rejects(review(),{code:'DIRECTORY_ACTION_UNFINISHED'});throw Object.assign(Error('no further progress'),{code:'DIRECTORY_ACTION_UNFINISHED'});
  }
  snapshot=await dir({action:'read'});
  await dir({action:'observe',outcome:'objective-met',id:'posting',claim:'Recorded evidence for the current fixture step',receipts:[snapshot.receipts.at(-1).id]});
  assert.equal(await review(),undefined);
  return{output:'Completed from fixture evidence'};
 });
 for(const expected of ['completed','failed','failed']){
  const run=engine.startRun({workflow:graph,input:{task:'Verify a local fixture handoff',directoryActions:'on'}});
  await engine.executions.get(run.id);assert.equal(engine.getRun(run.id).status,expected,engine.getRun(run.id).error);
 }
});
test('later observed milestones keep the workflow moving without accepting final prose as evidence',async t=>{
 const {engine,root}=await setup(t,async o=>{
  const names=['Locate applicant profile','Read source qualifications','Locate role posting','Check requirements','Prepare fields','Verify the intended target','Submit the test application','Read the confirmation'];
  const actions=names.map((objective,i)=>({id:'step_'+i,objective,dependsOn:i?['step_'+(i-1)]:[]}));
  let sequence=0;
  const call=async(name,args)=>{
   const result=await o.onToolCall({name,arguments:args,callId:'milestone-'+(++sequence)});
   assert.equal(result.success,true,JSON.stringify(result));
   return result;
  };
  const dir=async args=>JSON.parse((await call('relay_directory_action',args)).contentItems[0].text);
  const review=()=>o.onBeforeFinal({output:'This final answer is not evidence.',signal:o.signal});
  await dir({action:'plan',actions});
  assert.equal((await review()).continue,true);
  for(let i=0;i<actions.length;i++){
   const {id}=actions[i];
   await dir({action:'focus',id});
   await call('relay_workspace',{action:'list',path:root});
   const state=await dir({action:'read'});
   const receipt=state.receipts.at(-1);
   await dir({action:'observe',outcome:'objective-met',id,claim:'Completed scripted fixture milestone '+id,receipts:[receipt.id]});
   if(i<actions.length-1){
    const next=await review();
    assert.equal(next.continue,true);
    assert.match(next.prompt,/Never repeat a confirmed or unknown effect/);
   }
  }
  assert.equal(await review(),undefined);
  return {output:'Completed all eight scripted fixture milestones'};
 });
 const run=engine.startRun({workflow:graph,input:{task:'Complete the staged fixture workflow',directoryActions:'on'}});
 await engine.executions.get(run.id);
 const result=engine.getRun(run.id);
 assert.equal(result.status,'completed',result.error);
 const ledger=await engine.actionDirectories.get(run.id,'Fixture workflow');
 assert.equal(ledger.read().actions.filter(a=>a.state==='observed').length,8);
});

test('a finished source read gets one bounded Directory reconciliation turn, without completion by prose',async t=>{
 let scenario=0;
 const {engine,root}=await setup(t,async o=>{
  const current=++scenario;
  let sequence=0;
  const call=(name,args)=>o.onToolCall({name,arguments:args,callId:'reconcile-'+(++sequence)});
  const dir=async args=>{
   const response=await call('relay_directory_action',args);
   assert.equal(response.success,true,JSON.stringify(response));
   return JSON.parse(response.contentItems[0].text);
  };
  const review=()=>o.onBeforeFinal({output:'I inspected the posting.',signal:o.signal});
  await dir({action:'plan',actions:[{id:'posting',objective:'Inspect a source before deciding',dependsOn:[]}]});
  await dir({action:'focus',id:'posting'});
  assert.equal((await review()).continue,true);
  assert.equal((await call('relay_workspace',{action:'read',path:path.join(root,'posting.txt')})).success,true);
  const next=await review();
  assert.equal(next.continue,true);
  assert.match(next.prompt,/receipt-1/);
  assert.match(next.prompt,/do not reopen or reread/i);
  assert.match(next.prompt,/result list or snippet, open a promising source and read the decisive conditions/);
  assert.match(next.prompt,/If only one option failed, use note with evidence and try the next option without closing the current action/);
  assert.match(next.prompt,/Save usable source locators and the facts needed by the next action/);
  const state=await dir({action:'read'});
  assert.equal(state.actions[0].state,'active','A successful read is not an observed milestone.');
  if(current===1){
   await dir({action:'observe',outcome:'objective-met',id:'posting',claim:'Read the source and determined the first condition.',receipts:['receipt-1']});
   assert.equal(await review(),undefined);
   return {output:'Read and recorded the source.'};
  }
  assert.equal((await call('relay_workspace',{action:'read',path:path.join(root,'posting.txt')})).success,true);
  await assert.rejects(review(),{code:'DIRECTORY_ACTION_UNFINISHED'});
  throw Object.assign(Error('No recorded disposition'),{code:'DIRECTORY_ACTION_UNFINISHED'});
 });
 const {writeFile}=await import('node:fs/promises');
 await writeFile(path.join(root,'posting.txt'),'Fixture data for a source check.');
 for(const expected of ['completed','failed']){
  const run=engine.startRun({workflow:graph,input:{task:'Inspect a source',directoryActions:'on'}});
  await engine.executions.get(run.id);
  assert.equal(engine.getRun(run.id).status,expected,engine.getRun(run.id).error);
 }
});

test('an unsuitable option is recorded without closing a shared prerequisite',async t=>{
 const {engine,root}=await setup(t,async o=>{
  const dir=(action,args={})=>o.onToolCall({name:'relay_directory_action',callId:'dir-'+action,arguments:{action,...args}});
  const state=r=>{assert.equal(r.success,true,JSON.stringify(r));return JSON.parse(r.contentItems[0].text);};
  state(await dir('plan',{actions:[{id:'source',objective:'Find a usable source',dependsOn:[]},{id:'use',objective:'Use it',dependsOn:['source']}]}));
  state(await dir('focus',{id:'source'}));
  assert.equal((await o.onBeforeFinal({signal:o.signal})).continue,true);
  const failed=await o.onToolCall({name:'relay_workspace',arguments:{action:'list',path:path.join(root,'missing')},callId:'missing-source'});
  assert.equal(failed.success,false);
  const withFailed=state(await dir('read'));
  const receipt=withFailed.receipts.at(-1).id;
  const malformed=await dir('block',{id:'source',claim:'First source is missing'});
  assert.equal(malformed.success,false);assert.equal(malformed.code,'DIRECTORY_TOOL_ARGUMENTS');
  assert.match(malformed.contentItems[0].text,/Action block requires field "blocker"\./);
  assert.match(malformed.contentItems[0].text,/No changes were made\./);
  assert.deepEqual(state(await dir('read')),withFailed);
  const noted=state(await dir('note',{id:'source',claim:'First source is missing; try the working folder',receipts:[receipt]}));
  assert.equal(noted.focus,'source');
  assert.deepEqual(noted.actions[0].notes[0].receipts,[receipt]);
  assert.deepEqual(noted.dependencyBlocked,[]);
  assert.equal((await dir('note',{id:'source',claim:'Same evidence',receipts:[receipt]})).code,'DIRECTORY_NOTE');
  const continuation=await o.onBeforeFinal({signal:o.signal});
  assert.equal(continuation.continue,true);
  assert.match(continuation.prompt,/recorded a new finding.*receipt-1/);
  await assert.rejects(()=>o.onBeforeFinal({signal:o.signal}),{code:'DIRECTORY_ACTION_UNFINISHED'});
  const valid=await o.onToolCall({name:'relay_workspace',arguments:{action:'list',path:root},callId:'alternate-source'});
  assert.equal(valid.success,true);
  const found=state(await dir('read')).receipts.at(-1).id;
  assert.deepEqual(state(await dir('observe',{outcome:'objective-met',id:'source',claim:'A usable source was located',receipts:[found]})).ready,['use']);
  state(await dir('focus',{id:'use'}));
  await o.onToolCall({name:'relay_workspace',arguments:{action:'list',path:root},callId:'use-source'});
  const used=state(await dir('read')).receipts.at(-1).id;
  state(await dir('observe',{outcome:'objective-met',id:'use',claim:'The alternative was used',receipts:[used]}));
  return{output:'Used the alternative source'};
 });
 const run=engine.startRun({workflow:graph,input:{task:'Find and use a source',directoryActions:'on'}});
 await engine.executions.get(run.id);
 const result=engine.getRun(run.id);
 assert.equal(result.status,'completed',result.error);
 assert.equal(result.nodes.a.directoryOutcome,undefined);
});

test('a verified dead route gets one chance to use another allowed option before final',async t=>{
 const {engine,root}=await setup(t,async o=>{
  let sequence=0;
  const call=(name,args)=>o.onToolCall({name,arguments:args,callId:'route-'+(++sequence)});
  const dir=(action,args)=>call('relay_directory_action',{action,...args});
  const state=r=>{assert.equal(r.success,true,JSON.stringify(r));return JSON.parse(r.contentItems[0].text);};
  state(await dir('plan',{actions:[{id:'first',objective:'Check first route',dependsOn:[]},{id:'deliver',objective:'Deliver the result',dependsOn:['first']}]}));
  state(await dir('focus',{id:'first'}));
  const unavailable=await call('relay_workspace',{action:'list',path:path.join(root,'not-present')});
  assert.equal(unavailable.success,false);
  state(await dir('block',{id:'first',blocker:'no-viable-route',claim:'This route is unavailable.',receipts:['receipt-1']}));
  const review=await o.onBeforeFinal({signal:o.signal});
  assert.equal(review.continue,true);
  assert.match(review.prompt,/another option/);
  assert.equal(await o.onBeforeFinal({signal:o.signal}),undefined,'No endless review once the blocked route has been checked');
  assert.equal(state(await dir('read')).actions.find(row=>row.id==='first').state,'blocked');
  state(await dir('plan',{actions:[{id:'alternate',objective:'Use another route',dependsOn:[]}]}));
  state(await dir('focus',{id:'alternate'}));
  assert.equal((await call('relay_workspace',{action:'list',path:root})).success,true);
  state(await dir('observe',{outcome:'objective-met',id:'alternate',claim:'The alternate source was available.',receipts:['receipt-2']}));
  assert.equal(await o.onBeforeFinal({signal:o.signal}),undefined);
  return {output:'Used the alternate source.'};
 });
 const run=engine.startRun({workflow:graph,input:{task:'Find a usable source',directoryActions:'on'}});
 await engine.executions.get(run.id);
 assert.equal(engine.getRun(run.id).status,'completed',engine.getRun(run.id).error);
});
test('Directory returns once for a newly delivered checked block while an independent action is ready',async t=>{
 for(const scenario of ['delivered','wire-no-success-flag','wire-explicit-failure','undelivered','projected','failed-evidence','no-independent','no-progress','exhausted']){
  await t.test(scenario,async subt=>{
   const {engine,root}=await setup(subt,async o=>{
    let n=0;
    const dir=async(args,{deliver=true,projected=false}={})=>{
     const call={name:'relay_directory_action',arguments:args,callId:'dir-block-'+(++n)};
     const result=await o.onToolCall(call);
     assert.equal(result.success,true,JSON.stringify(result));
     if(deliver){
      const delivered=projected?{...result,contentItems:[{type:'inputText',text:'projected'}]}:result;
      if(args.action==='block'&&scenario==='wire-no-success-flag')delete delivered.success;
      if(args.action==='block'&&scenario==='wire-explicit-failure')delivered.success=false;
      o.onToolResultDelivered({call,result:delivered});
     }
     return JSON.parse(result.contentItems[0].text);
    };
    const review=()=>o.onBeforeFinal({signal:o.signal});
    const actions=[{id:'primary',objective:'Check that the primary source exposes the needed record',dependsOn:[]},
     {id:'alternative',objective:'Check the alternative source',dependsOn:scenario==='no-independent'?['primary']:[]}];
    if(scenario==='exhausted')actions.push({id:'third',objective:'Check the third source',dependsOn:[]});
    await dir({action:'plan',actions});
    await dir({action:'focus',id:'primary'});
    assert.equal((await review()).continue,true);
    if(scenario==='no-progress')return review();
    const check=await o.onToolCall({name:'relay_workspace',arguments:{action:'list',path:scenario==='failed-evidence'?path.join(root,'missing'):root},callId:'source-check'});
    assert.equal(check.success,scenario!=='failed-evidence');
    const discovered=await dir({action:'read'});
    const blocked=await dir({action:'block',id:'primary',blocker:'prerequisite-unavailable',claim:'The checked source has no required record',receipts:[discovered.receipts.at(-1).id]},{deliver:scenario!=='undelivered',projected:scenario==='projected'});
    assert.equal(blocked.focus,null);
    if(scenario==='no-independent'){
     assert.deepEqual(blocked.ready,[]);
     assert.equal(await review(),undefined);
     return{output:'The primary source blocks the dependent work.'};
    }
    assert.deepEqual(blocked.ready,scenario==='exhausted'?['alternative','third']:['alternative']);
    if(['undelivered','projected','failed-evidence','wire-explicit-failure'].includes(scenario))return review();
    const next=await review();
    assert.equal(next.continue,true);
    assert.match(next.prompt,/independent ready action/);
    assert.match(next.prompt,/do not repeat the blocked action/i);
    await dir({action:'focus',id:'alternative'});
    assert.equal((await o.onToolCall({name:'relay_workspace',arguments:{action:'list',path:root},callId:'alternate-check'})).success,true);
    const alternative=await dir({action:'read'});
    if(scenario==='exhausted'){
     const checked=await dir({action:'block',id:'alternative',blocker:'prerequisite-unavailable',claim:'The alternative has no required record',receipts:[alternative.receipts.at(-1).id]});
     assert.deepEqual(checked.ready,['third']);
     return review();
    }
    await dir({action:'observe',outcome:'objective-met',id:'alternative',claim:'Verified the alternative source',receipts:[alternative.receipts.at(-1).id]});
    assert.equal(await review(),undefined);
    return{output:'The independently verified alternative was checked.'};
   });
   const run=engine.startRun({workflow:graph,input:{task:'Check both routes',directoryActions:'on',directoryDiagnostics:scenario==='delivered'?'maximal':'off'}});
   await engine.executions.get(run.id);
   const settled=engine.getRun(run.id);
   if(['no-progress','undelivered','projected','failed-evidence','exhausted','wire-explicit-failure'].includes(scenario)){
    assert.equal(settled.errorCode,'DIRECTORY_ACTION_UNFINISHED');
   }else{
    assert.equal(settled.status,'completed',settled.error);
    assert.equal(settled.nodes.a.directoryOutcome,'incomplete','Reporting a blocked history is not task completion');
    assert.equal(settled.events.filter(row=>row.data?.type==='directory.final'&&row.data?.phase==='continue-after-checked-block').length,scenario==='delivered'?1:0);
   }
  });
 }
});

test('Directory serializes parallel form preparation before receipt reservation without admitting submit',async t=>{
 for(const uncertain of [false,true])await t.test(uncertain?'unknown write blocks the next field':'settled writes permit the next field',async t=>{
  let tab,started,release,concurrencyChecked=false;const firstStarts=new Promise(r=>{started=r;}),holdFirst=new Promise(r=>{release=r;});
  const seen=[];const firstSignal=new AbortController();
  const browser={
   status:()=>({available:true,contained:true,tabs:tab?[tab]:[]}),
   async perform(args,{owner}){
    if(args.action==='open'){tab={tabId:'fixture-tab',documentId:'fixture-document',url:'https://example.test/form',owner};return tab;}
    if(args.action==='snapshot')return {...tab,frames:[{frameId:'main',elements:[{ref:'first',role:'textbox',name:'First'},{ref:'second',role:'combobox',name:'Second'}]}]};
     seen.push(args.action+':'+args.ref);
    if(args.ref==='first'){started();await holdFirst;if(uncertain)firstSignal.abort();}
    return tab;
   }
  };
  const {engine}=await setup(t,async o=>{
   const call=(name,args,context)=>o.onToolCall({name,arguments:args,callId:'queue-'+(args.ref||args.action)},context);
   const dir=(action,args={})=>call('relay_directory_action',{action,...args});
   assert.equal((await dir('plan',{actions:[{id:'prepare',objective:'Prepare the fixture form',dependsOn:[]}]})).success,true);
   assert.equal((await dir('focus',{id:'prepare'})).success,true);
   assert.equal((await call('relay_browser',{action:'open',url:'https://example.test/form'})).success,true);
   const args={tabId:'fixture-tab',expectedUrl:'https://example.test/form',expectedDocumentId:'fixture-document'};
   const first=call('relay_browser',{...args,action:'fill',ref:'first',text:'Fixture A'},{signal:firstSignal.signal}).catch(error=>error);
   await firstStarts;
   const second=call('relay_browser',{...args,action:'select',ref:'second',value:'Fixture B'});
   try{
    const submit=await call('relay_browser',{...args,action:'click',ref:'submit'});
    assert.equal(submit.code,'DIRECTORY_UNKNOWN');
    assert.deepEqual(seen,['fill:first']);
   }finally{release();}
   const [a,b]=await Promise.all([first,second]);
   if(uncertain){
    assert.notEqual(a.success,true);
    assert.equal(b.code,'DIRECTORY_UNKNOWN');
    assert.deepEqual(seen,['fill:first']);
   }else{
    assert.equal(a.success,true);
    assert.equal(b.success,false,'An in-flight same-tab fill cannot authorize a speculative select.');
    assert.ok(['BROWSER_REOBSERVE_REQUIRED','DIRECTORY_UNKNOWN'].includes(b.code),JSON.stringify(b));
    assert.equal(b.actionDispatched,false,'No speculative select reaches the browser.');
    const observed=await call('relay_browser',{action:'snapshot',tabId:'fixture-tab'});
    assert.equal(observed.success,true,JSON.stringify(observed));
    const token=JSON.parse(observed.contentItems[0].text).observationReceipt;
    assert.match(token,/^obs-[a-f0-9-]{36}$/);
    const corrected=await o.onToolCall({name:'relay_browser',arguments:{...args,action:'select',ref:'second',value:'Fixture B',observationReceipt:token},callId:'queue-second-fresh-observation'});
    assert.equal(corrected.success,true,JSON.stringify(corrected));
    assert.deepEqual(seen,['fill:first','select:second']);
    const receipts=[a,corrected].map(r=>r.contentItems.at(-1).text.match(/receipt-[0-9]+/)[0]);
    assert.equal((await dir('observe',{id:'prepare',outcome:'objective-met',claim:'Fixture fields prepared, not submitted.',receipts})).success,true);
   }
   concurrencyChecked=true;
   return {output:'Fixture only.'};
  },browser);
  const run=engine.startRun({workflow:graph,input:{task:'Prepare the fixture form, do not submit',directoryActions:'on'}});
  await engine.executions.get(run.id);
  const result=engine.getRun(run.id);
  assert.equal(concurrencyChecked,true,'The fixture reached and checked both queued browser outcomes. '+JSON.stringify({error:result.error,seen}));
  assert.equal(result.status,uncertain?'failed':'completed',result.error);
 });
});

test('Directory surfaces a nonexistent Agents action without asking for focus',async t=>{
 const {engine}=await setup(t,async o=>{
  const call=(name,action)=>o.onToolCall({name,arguments:{action},callId:name+'-'+action});
  const invalid=await call('relay_agents','read');
  assert.equal(invalid.success,false);
  assert.equal(invalid.code,'NATIVE_AGENT_ACTION_INVALID');
  assert.equal(invalid.actionDispatched,false);
  assert.match(invalid.contentItems[0].text,/list or get.*Workspace|list or get.*relay_workspace/);
  assert.equal((await call('relay_agents','list')).success,true,'a genuine observation needs no focus');
  const outline=JSON.parse((await call('relay_directory_action','read')).contentItems[0].text);
  assert.deepEqual(outline.actions,[]);
  assert.ok(outline.receipts.every(receipt=>receipt.tool==='relay_agents'),'only the genuine observation entered Directory');
  return{output:'Fixture completed its checks.'};
 });
 const run=engine.startRun({workflow:graph,input:{task:'Inspect available task state.',directoryActions:'on'}});
 await engine.executions.get(run.id);
 assert.match(engine.getRun(run.id).error,/unfinished/,'fixture intentionally neither planned nor completed an action');
});

test('a known undispatched stale click gets one further read-only recovery handback',async t=>{
 let tab,clickAttempts=0;
 const browser={
   status:()=>({available:true,contained:true,tabs:tab?[tab]:[]}),
   async perform(args,{owner}){
     if(args.action==='open')return tab={tabId:'fixture-tab',documentId:'fixture-document',url:'https://example.test/route',owner};
     if(args.action==='click'){clickAttempts++;throw Object.assign(Error('Stale control'),{code:'BROWSER_REF_STALE',actionDispatched:false});}
     if(args.action==='snapshot')return {...tab,frames:[]};
     throw Error('Unexpected browser operation');
   },
 };
 const {engine}=await setup(t,async o=>{
   let n=0;
   const call=(name,arguments_)=>o.onToolCall({name,arguments:arguments_,callId:'restart-check-'+(++n)});
   const dir=(action,rest={})=>call('relay_directory_action',{action,...rest});
   const review=()=>o.onBeforeFinal({output:'The work is incomplete.',signal:o.signal});
   assert.equal((await dir('plan',{actions:[{id:'source',objective:'Read the current source',dependsOn:[]}]})).success,true);
   assert.equal((await dir('focus',{id:'source'})).success,true);
   assert.equal((await review()).continue,true);
   assert.equal((await call('relay_browser',{action:'open',browser:'relay',url:'https://example.test/route'})).success,true);
   const failure=await call('relay_browser',{action:'click',browser:'relay',tabId:'fixture-tab',ref:'old-control',expectedDocumentId:'fixture-document',expectedUrl:'https://example.test/route'});
   assert.equal(failure.code,'BROWSER_REF_STALE');
   assert.equal(failure.actionDispatched,false);
   const continuation=await review();
   assert.equal(continuation.continue,true);
   assert.match(continuation.prompt,/Do not replay the click.*snapshot.*fixture-tab/);
   await assert.rejects(review(),{code:'DIRECTORY_ACTION_UNFINISHED'});
   assert.equal(clickAttempts,1,'the host did not replay page input');
   return {output:'Fixture only.'};
 },browser);
 const run=engine.startRun({workflow:graph,input:{task:'Read the fixture source.',directoryActions:'on'}});
 await engine.executions.get(run.id);
 assert.equal(clickAttempts,1);
 assert.match(engine.getRun(run.id).error,/unfinished/);
});

test('a diagnostic correction cannot resume a pending Directory task and a named resume restores tools',async t=>{
 const {createMissionWorkflow}=await import('../public/mission-model.mjs');
 const {chatDirectionScope}=await import('../lib/chat-direction-scope.mjs');
 assert.equal(chatDirectionScope('DO NOT JOB SEARCH. Stop. Look at your previous turns and tell me where you ran into tool issues.'),'diagnose');
 assert.equal(chatDirectionScope('no - I am not asking you to apply yet. I am asking about tool failures'),'diagnose');
 assert.equal(chatDirectionScope('Tell me what failed, then resume the search'),null);
 assert.equal(chatDirectionScope('Continue'),null);
 let calls=0,cleanDiagnosticId;
 const {engine,root}=await setup(t,async o=>{
  calls++;
  if(calls===1){
   o.onEvent({type:'thread',threadId:'fixture-codex-thread'});
   const plan=await o.onToolCall({name:'relay_directory_action',arguments:{action:'plan',actions:[{id:'search',objective:'Find openings',dependsOn:[]}]}});
   assert.equal(plan.success,true);
   o.onEvent({type:'tool.result',tool:'relay_browser',action:'click',code:'BROWSER_REF_STALE',success:false,actionDispatched:false,callId:'click-old'});
   return {output:'Still pending',threadId:'fixture-codex-thread'};
  }
  if(calls>=2&&calls<=5){
   assert.equal(o.hostOnlyTools,true);
   assert.deepEqual(o.dynamicTools??[],[]);
   assert.equal(o.onBeforeFinal,undefined);
   assert.match(o.prompt,/DO NOT JOB SEARCH/);
   if(calls>2){assert.match(o.prompt,/PRECEDING USER DIRECTION/);assert.match(o.developerInstructions,/preceding diagnostic request/);}
   assert.match(o.prompt,/HISTORICAL SAME-CONVERSATION RECEIPTS/);
   if(cleanDiagnosticId)assert.ok(!o.prompt.includes(cleanDiagnosticId));
   assert.match(o.prompt,/BROWSER_REF_STALE/);
   assert.match(o.prompt,/"actionDispatched":false/);
   assert.doesNotMatch(o.prompt,/CURRENT TASK ACTION DIRECTORY|completed work and take the next/);
   return{output:'The prior click was rejected.',threadId:'fixture-review-thread-'+calls};
  }
  assert.ok(o.dynamicTools.some(x=>x.name==='relay_directory_action'));
  assert.ok(o.onBeforeFinal);
  return{output:'The resumed work remains pending.',threadId:'fixture-resumed-thread'};
 });
 const workflow=createMissionWorkflow({id:'mission_chat_steering_fixture',task:'Find openings.',cwd:root,model:'fixture-model',planningMode:'off'});
 const first=engine.startRun({workflow,input:{task:'Find openings.',directoryActions:'on'}});
 await engine.executions.get(first.id);
 assert.equal(engine.getRun(first.id).errorCode??engine.getRun(first.id).nodes.agent.errorCode,'DIRECTORY_ACTION_UNFINISHED');
 const directory=await engine.actionDirectories.get(first.id,'Find openings.');
 const snapshot=directory.read();
 const follow=engine.continueRun(first.id,{nodeId:'agent',message:'DO NOT JOB SEARCH. Stop. Tell me what failed.',directoryActions:'on',chatPlanning:'on'});
 await engine.executions.get(follow.id);
 assert.equal(engine.getRun(follow.id).status,'completed',engine.getRun(follow.id).error);
 assert.equal(engine.getRun(follow.id).directoryActions,'on');
 assert.equal(engine.getRun(follow.id).chatPlanning,'on');
 assert.deepEqual(engine.getRun(follow.id).planningModuleReceipts??[],[]);
 assert.deepEqual(directory.read(),snapshot);
 // Pre-upgrade diagnostic turns were not marked. Classify the immediate
 // preceding user input, not the suspended task's original objective.
 delete engine.runs.get(follow.id).chatCorrectionScope;
 delete engine.runs.get(follow.id).nodes.agent.chatCorrectionScope;
 const more=engine.continueRun(follow.id,{nodeId:'agent',message:'contniue',directoryActions:'on',chatPlanning:'on'});
 await engine.executions.get(more.id);
 assert.equal(engine.getRun(more.id).status,'completed',engine.getRun(more.id).error);
 // Simulate the previously installed build: an old bare follow-up
 // did not persist its scope, and a later Continue must skip over it.
 delete engine.runs.get(more.id).chatCorrectionScope;
 delete engine.runs.get(more.id).chatCorrectionSourceRunId;
 delete engine.runs.get(more.id).nodes.agent.chatCorrectionScope;
 const repeat=engine.continueRun(more.id,{nodeId:'agent',message:'Continue',directoryActions:'on',chatPlanning:'on'});
 await engine.executions.get(repeat.id);
 assert.equal(engine.getRun(repeat.id).status,'completed',engine.getRun(repeat.id).error);
 assert.deepEqual(directory.read(),snapshot);
 cleanDiagnosticId=repeat.id;
 const next=engine.continueRun(repeat.id,{nodeId:'agent',message:'Continue',directoryActions:'on',chatPlanning:'on'});
 await engine.executions.get(next.id);
 assert.equal(engine.getRun(next.id).status,'completed',engine.getRun(next.id).error);
 const resume=engine.continueRun(next.id,{nodeId:'agent',message:'Continue the job search',directoryActions:'on',chatPlanning:'off'});
 await engine.executions.get(resume.id);
 assert.equal(calls,6);
 assert.equal(engine.getRun(resume.id).nodes.agent.errorCode,'DIRECTORY_ACTION_UNFINISHED');
});

test('a follow-up requesting a repair and an explanation can use the workspace after a historical report',async t=>{
 const {createMissionWorkflow}=await import('../public/mission-model.mjs');
 const {readFile}=await import('node:fs/promises');
 let turn=0;
 const {engine,root}=await setup(t,async options=>{
  turn++;
  if(turn===2)assert.deepEqual(options.dynamicTools??[],[]);
  if(turn===3){
   assert.ok(options.dynamicTools?.some(tool=>tool.name==='relay_workspace'));
   const saved=await options.onToolCall({name:'relay_workspace',arguments:{action:'write',path:path.join(root,'fixed.txt'),text:'corrected'},callId:'actual-repair'});
   assert.equal(saved.success,true);
  }
  return {output:turn===3?'Repaired the fixture.':'Reported.'};
 });
 const workflow=createMissionWorkflow({id:'mission_chat_mixed_followup',task:'Inspect a fixture.',cwd:root,model:'fixture-model',planningMode:'off'});
 const first=engine.startRun({workflow,input:{task:'Inspect a fixture.',directoryActions:'off'}});
 await engine.executions.get(first.id);
 const report=engine.continueRun(first.id,{nodeId:'agent',message:'Tell me what failed.'});
 await engine.executions.get(report.id);
 assert.equal(engine.getRun(report.id).chatCorrectionScope,'diagnose');
 const repair=engine.continueRun(report.id,{nodeId:'agent',message:'Fix the tool errors in the fixture and tell me what failed.'});
 await engine.executions.get(repair.id);
 assert.equal(engine.getRun(repair.id).status,'completed',engine.getRun(repair.id).error);
 assert.equal(engine.getRun(repair.id).chatCorrectionScope,undefined);
 assert.equal(await readFile(path.join(root,'fixed.txt'),'utf8'),'corrected');
});
