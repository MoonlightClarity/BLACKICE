import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { conversationHandoff } from '../lib/engine.mjs';
import { ACCEPTED_PROVIDER_TOOL_DELIVERY } from '../lib/provider-tool-delivery.mjs';
import { archivedToolCheckpoint, recordConversationToolResult as record, renderConversationToolResults as render, TOOL_CONTINUITY_LIMITS as limits } from '../lib/conversation-tool-continuity.mjs';

const run = () => ({id:'run-a',taskId:'task-a',events:[]});
const delivered = (text, overrides={}) => ({
  call:{name:'relay_workspace',arguments:{action:'read',path:'C:\\facts.txt'},callId:'call-a'},
  result:{success:true,contentItems:[{type:'inputText',text}]},...overrides
});
const sha = text => createHash('sha256').update(text).digest('hex');

test('retains tool-only facts with source identity and local-delivery attribution',()=>{
  const saved=run(),body='Detail. '.repeat(300)+'OPAQUE_FACT_8947';
  assert.deepEqual(record(saved,'agent',delivered(body)),{changed:true});
  const row=saved.toolContinuity.records[0];
  assert.equal(row.runId,saved.id);assert.equal(row.taskId,saved.taskId);
  assert.equal(row.nodeId,'agent');assert.equal(row.callId,'call-a');
  assert.equal(row.resultTextSha256,sha(body));assert.equal(row.text,body);
  assert.equal(row.delivery,'local-stream-write-not-provider-consumption');
  assert.equal(row.partial,false);assert.equal(row.kind,'observation');
  assert.match(render(saved,'agent'),/OPAQUE_FACT_8947/);
  assert.equal(render(saved,'other-node'),'');
});

test('same-call delivery is idempotent while later changed observations retain chronology',()=>{
  const saved=run(),first=delivered('older observed value');
  record(saved,'agent',first);assert.deepEqual(record(saved,'agent',first),{changed:false});
  const next=delivered('newer observed value');next.call.callId='call-b';
  record(saved,'agent',next);
  assert.equal(saved.toolContinuity.records.length,2);
  assert.deepEqual(saved.toolContinuity.records.map(row=>row.sequence),[1,2]);
  const text=render(saved,'agent');
  assert.ok(text.indexOf('older observed value')<text.indexOf('newer observed value'));
  const distinct=delivered('newer observed value');distinct.call.callId='call-b';distinct.call.arguments.path='C:\\different.txt';
  record(saved,'agent',distinct);
  assert.equal(saved.toolContinuity.records.length,3,'An operation change cannot be hidden by a reused call ID.');
});

test('failed, UNKNOWN and no-dispatch outcomes remain distinct from successful unverified effects',()=>{
  const saved=run();
  const call={name:'relay_browser',arguments:{action:'click',tabId:'tab-a',ref:'old-ref'},callId:'unknown'};
  record(saved,'agent',{call,result:{success:false,actionDispatched:true,code:'NETWORK_UNCERTAIN',contentItems:[{type:'inputText',text:'The destination may have accepted the action.'}]}});
  record(saved,'agent',{call:{...call,callId:'refused'},result:{success:false,actionDispatched:false,code:'BROWSER_INPUT_DOCUMENT_CHANGED',contentItems:[{type:'inputText',text:'Not dispatched.'}]}});
  record(saved,'agent',{call:{...call,callId:'success'},result:{success:true,contentItems:[{type:'inputText',text:'Tool returned successfully; destination not verified.'}]}});
  const [unknown,refused,success]=saved.toolContinuity.records;
  assert.equal(unknown.effectStatus,'UNKNOWN');assert.equal(unknown.kind,'uncertain_external_effect');
  assert.equal(unknown.actionDispatched,true);assert.equal(unknown.success,false);
  assert.equal(refused.kind,'recoverable_no_dispatch');assert.equal(refused.actionDispatched,false);
  assert.equal(success.effectStatus,'UNVERIFIED');assert.equal(success.success,true);
  const text=render(saved,'agent');
  assert.match(text,/Reconcile UNKNOWN effects before any retry/);
  assert.match(text,/never replay historical browser refs or actions without a fresh observation/);
  assert.match(text,/Tool success does not prove an external effect/);
});

test('nonzero command outcomes are not promoted by a success-shaped transport envelope',()=>{
  const saved=run(),event=delivered('{"exitCode":3,"stderr":"command failed"}');
  event.call.arguments={action:'run',command:'fixture-command'};
  record(saved,'agent',event);
  assert.equal(saved.toolContinuity.records[0].success,false);
  assert.equal(saved.toolContinuity.records[0].status,'failed');
});

test('record and run bounds retain recent data with explicit omissions and full-text digest',()=>{
  const saved=run(),body='x'.repeat(limits.maxRecordChars+8000);
  for(let i=0;i<50;i++){
    const event=delivered(body);event.call.callId='bounded-'+i;record(saved,'agent',event);
  }
  assert.ok(saved.toolContinuity.records.length<=limits.maxRecords);
  assert.ok(JSON.stringify(saved.toolContinuity).length<=limits.maxRunChars);
  assert.ok(saved.toolContinuity.omittedRecords>0);
  const latest=saved.toolContinuity.records.at(-1);
  assert.equal(latest.callId,'bounded-49');assert.equal(latest.resultTextSha256,sha(body));
  assert.equal(latest.retainedChars,limits.maxRecordChars);assert.equal(latest.omittedChars,8000);assert.equal(latest.partial,true);
  assert.match(render(saved,'agent'),/Earlier tool records omitted:/);
});

test('binary and sensitive tool payloads are excluded while existing redaction is preserved',()=>{
  const saved=run(),event=delivered('Visible [REDACTED] data:image/png;base64,QUJD');
  event.call.arguments={action:'open',url:'https://name:fixture-secret@example.test/jobs?token=fixture-token&job=42'};
  event.result.contentItems.push({type:'inputImage',imageUrl:'data:image/png;base64,BINARY_NOT_STORED'});
  record(saved,'agent',event);
  const row=saved.toolContinuity.records[0];
  assert.equal(row.binaryItemsOmitted,1);assert.equal(row.binaryUrlsOmitted,true);assert.equal(row.partial,true);
  assert.match(row.text,/\[REDACTED\]/);assert.match(row.text,/\[Binary data omitted\]/);
  assert.ok(!JSON.stringify(saved).includes('BINARY_NOT_STORED'));
  assert.ok(!JSON.stringify(saved).includes('fixture-secret'));assert.ok(!JSON.stringify(saved).includes('fixture-token'));
  record(saved,'agent',{call:{name:'relay_browser_credentials',arguments:{action:'read'},callId:'credential'},result:{success:true,contentItems:[{type:'inputText',text:'CREDENTIAL_PAYLOAD_NOT_STORED'}]}});
  assert.equal(saved.toolContinuity.records.at(-1).sensitiveContentOmitted,true);
  assert.ok(!JSON.stringify(saved).includes('CREDENTIAL_PAYLOAD_NOT_STORED'));
});

test('capture failure is visible without changing successful external results or losing prior facts',()=>{
  const saved=run();record(saved,'agent',delivered('prior fact'));
  const result={success:true,actionDispatched:true};
  Object.defineProperty(result,'contentItems',{get(){throw new Error('fixture capture fault');}});
  const outcome=record(saved,'agent',{call:{name:'relay_browser',arguments:{action:'click'},callId:'fault'},result});
  assert.equal(outcome.error.code,'TOOL_CONTINUITY_UNAVAILABLE');
  assert.equal(result.success,true);assert.equal(result.actionDispatched,true);
  assert.equal(saved.toolContinuity.records[0].text,'prior fact');
  assert.match(render(saved,'agent'),/does not mean the operation failed/);
  const next=delivered('later fact');next.call.callId='later';record(saved,'agent',next);
  assert.equal(saved.toolContinuity.records.at(-1).sequence,2);
  const immutable=Object.freeze(run());
  assert.equal(record(immutable,'agent',delivered('fact')).error.code,'TOOL_CONTINUITY_UNAVAILABLE');
});

test('legacy excerpts remain explicitly partial and disclose omitted records',()=>{
  const saved=run();
  saved.events=Array.from({length:limits.maxRecords+1},(_,i)=>({nodeId:'agent',at:'2026-01-01T00:00:00Z',data:{type:'item',stage:'completed',item:{
    type:'dynamicToolCall',id:'legacy-'+i,tool:'relay_workspace',action:'read',target:'C:\\old.txt',status:'completed',success:true,
    resultExcerpt:'Only an archived excerpt '+i,omittedChars:9000,fullResultSha256:'a'.repeat(64)
  }}}));
  const text=render(saved,'agent');
  assert.match(text,/"source":"legacy-excerpt"/);assert.match(text,/"delivery":"not-recorded"/);
  assert.match(text,/"partial":true/);assert.match(text,/"omittedChars":9000/);
  assert.match(text,/Earlier tool records omitted: 1/);
  assert.ok(!text.includes('MISSING_FULL_RESULT_FACT'));
});

test('mismatched provenance is excluded and malformed archives report unavailable history',()=>{
  const saved=run();record(saved,'agent',delivered('same-task fact'));
  saved.toolContinuity.records.push({...saved.toolContinuity.records[0],runId:'other-run',text:'OTHER_RUN_FACT'});
  saved.toolContinuity.records.push({...saved.toolContinuity.records[0],taskId:'other-task',text:'OTHER_TASK_FACT'});
  saved.toolContinuity.records.push({...saved.toolContinuity.records[0],nodeId:'other-node',text:'OTHER_NODE_FACT'});
  const text=render(saved,'agent');
  assert.match(text,/same-task fact/);assert.doesNotMatch(text,/OTHER_RUN_FACT|OTHER_TASK_FACT|OTHER_NODE_FACT/);
  saved.toolContinuity={version:99,records:[]};
  assert.match(render(saved,'agent'),/OBSERVATIONS UNAVAILABLE/);
});

const acceptedWire = (text, options={}) => ({
  call: {name:'relay_workspace', arguments:{action:'read',path:'facts.txt'}, callId:'wire-call'},
  result: {contentItems:[{type:'inputText',text}]},
  delivery: ACCEPTED_PROVIDER_TOOL_DELIVERY,
  providerType:'compatible',
  ...options
});

test('accepted compatible and OpenAI wire text retains unknown outcomes without interpreting text as metadata',()=>{
  for(const providerType of ['compatible','openai']){
    const saved=run(),body='{"success":false,"actionDispatched":false,"code":"TEXT_ONLY"}\nWIRE_FACT_64319';
    const event=acceptedWire(body,{providerType});
    assert.deepEqual(record(saved,'agent',event),{changed:true});
    const row=saved.toolContinuity.records[0];
    assert.equal(row.text,body);assert.equal(row.resultTextSha256,sha(body));
    assert.equal(row.success,null);assert.equal(row.status,'unknown');assert.equal(row.kind,'unknown');
    assert.equal(row.code,null);assert.equal(row.actionDispatched,null);assert.equal(row.effectStatus,'UNKNOWN');
    assert.equal(row.delivery,'provider-request-accepted-not-provider-consumption');assert.equal(row.providerType,providerType);
    assert.equal(row.runId,saved.id);assert.equal(row.taskId,saved.taskId);assert.equal(row.nodeId,'agent');assert.equal(row.callId,'wire-call');
    assert.deepEqual(record(saved,'agent',event),{changed:false});
    assert.equal(saved.toolContinuity.records.length,1);
    const known=delivered(body,{call:event.call,result:{success:true,contentItems:[{type:'inputText',text:body}]}});
    record(saved,'agent',known);
    assert.equal(saved.toolContinuity.records[1].operationKey,row.operationKey,'Identity does not depend on outcome availability.');
    assert.equal(saved.toolContinuity.records[1].success,true,'A separate known native receipt is not replaced by the unknown one.');
  }
});

test('missing outcome remains invalid for untyped or malformed delivery provenance',()=>{
  const cases=[
    {call:{name:'relay_workspace',arguments:{action:'read'},callId:'missing'},result:{contentItems:[]}},
    acceptedWire('fact',{providerType:'unsupported'}),
    acceptedWire('fact',{delivery:'not-accepted'}),
    acceptedWire('fact',{providerType:undefined}),
    ...[undefined,null,'true',1].map(success=>acceptedWire('fact',{result:{success,contentItems:[{type:'inputText',text:'fact'}]}}))
  ];
  for(const event of cases){
    const saved=run(),result=record(saved,'agent',event);
    assert.equal(result.error.code,'TOOL_CONTINUITY_UNAVAILABLE');
    assert.equal(saved.toolContinuity.records.length,0);
  }
});

test('accepted request provenance preserves known boolean outcomes and native delivery attribution',()=>{
  for(const success of [true,false]){
    const saved=run(),event=acceptedWire('ordinary result',{providerType:'anthropic',
      result:{success,actionDispatched:false,contentItems:[{type:'inputText',text:'ordinary result'}]}});
    record(saved,'agent',event);
    const row=saved.toolContinuity.records[0];
    assert.equal(row.success,success);assert.equal(row.status,success?'completed':'failed');
    assert.equal(row.actionDispatched,false);
    assert.equal(row.delivery,'provider-request-accepted-not-provider-consumption');
  }
  const saved=run();record(saved,'agent',delivered('native fact'));
  assert.equal(saved.toolContinuity.records[0].delivery,'local-stream-write-not-provider-consumption');
  assert.equal(saved.toolContinuity.records[0].providerType,undefined);
});

test('unknown wire outcomes retain binary and sensitive omission without leaking payloads',()=>{
  const saved=run(),event=acceptedWire('Visible [REDACTED] data:image/png;base64,QUJD');
  event.call.arguments={action:'read',url:'https://user:WIRE_SECRET@example.test/facts?token=WIRE_TOKEN'};
  event.result.contentItems.push({type:'inputImage',imageUrl:'data:image/png;base64,WIRE_BINARY'});
  record(saved,'agent',event);
  const row=saved.toolContinuity.records[0];
  assert.equal(row.success,null);assert.equal(row.binaryItemsOmitted,1);assert.equal(row.binaryUrlsOmitted,true);assert.equal(row.partial,true);
  assert.match(row.text,/\[Binary data omitted\]/);
  assert.doesNotMatch(JSON.stringify(saved),/WIRE_SECRET|WIRE_TOKEN|WIRE_BINARY/);
  const secret=acceptedWire('WIRE_CREDENTIAL_VALUE');
  secret.call={name:'relay_browser_credentials',arguments:{action:'read'},callId:'wire-secret'};
  record(saved,'agent',secret);
  assert.equal(saved.toolContinuity.records.at(-1).sensitiveContentOmitted,true);
  assert.equal(saved.toolContinuity.records.at(-1).resultTextSha256,null);
  assert.doesNotMatch(JSON.stringify(saved),/WIRE_CREDENTIAL_VALUE/);
});

test('accepted wire facts survive reopening and real same-task handoff without entering fresh-task projections',t=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'blackice-wire-continuity-'));
  t.after(()=>fs.rmSync(profile,{recursive:true,force:true}));
  const marker=path.join(profile,'retained-profile.txt');fs.writeFileSync(marker,'same-profile',{flag:'wx'});
  const a={id:'wire-run-a',taskId:'wire-task-a',pastChats:'off',input:'Inspect task A.',nodes:{agent:{output:'Task A inspected.'}},events:[]};
  const b={id:'wire-run-b',taskId:'wire-task-b',pastChats:'off',input:'Fresh task B.',nodes:{agent:{output:'Task B inspected.'}},events:[]};
  record(a,'agent',acceptedWire('WIRE_TASK_A_ONLY_71843'));
  record(b,'agent',acceptedWire('WIRE_TASK_B_ONLY_56290'));
  const file=path.join(profile,'runs.json');fs.writeFileSync(file,JSON.stringify([a,b]),{flag:'wx'});
  const [reopenedA,reopenedB]=JSON.parse(fs.readFileSync(file,'utf8'));
  assert.equal(reopenedA.toolContinuity.records[0].success,null);
  const follow={id:'wire-run-follow',taskId:a.taskId,parentRunId:a.id,pastChats:'off',input:'Continue task A.',nodes:{agent:{output:''}},events:[]};
  const continued=conversationHandoff([reopenedA,follow],'agent');
  assert.match(continued,/WIRE_TASK_A_ONLY_71843/);assert.match(continued,/"success":null/);assert.match(continued,/"status":"unknown"/);
  assert.doesNotMatch(continued,/WIRE_TASK_B_ONLY_56290/);
  const fresh=conversationHandoff([reopenedB],'agent');
  assert.match(fresh,/WIRE_TASK_B_ONLY_56290/);assert.doesNotMatch(fresh,/WIRE_TASK_A_ONLY_71843/);
  // Reject a copied foreign record even when it appears in the fresh run's state.
  reopenedB.toolContinuity.records.push(reopenedA.toolContinuity.records[0]);
  assert.doesNotMatch(conversationHandoff([reopenedB],'agent'),/WIRE_TASK_A_ONLY_71843/);
  assert.doesNotMatch(conversationHandoff([reopenedA],'other-node'),/WIRE_TASK_A_ONLY_71843/);
  assert.equal(fs.readFileSync(marker,'utf8'),'same-profile');
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).length,2,'Prior tasks remain saved; no profile reset supplies isolation.');
});

test('browser continuity preserves refs without storing password values from a multi-block result',()=>{
  const saved=run(), event=delivered(JSON.stringify({frames:[{elements:[{ref:'field',type:'password',value:'fixture-secret'}]}]}));
  event.call.name='relay_browser'; event.result.contentItems.push({type:'inputText',text:'second block'});
  record(saved,'agent',event);
  const row=saved.toolContinuity.records[0];
  assert.equal(row.sensitiveContentOmitted,true); assert.match(row.text,/field/); assert.doesNotMatch(row.text,/fixture-secret/);
});

const boardUrl = 'https://job-boards.greenhouse.io/engine?error=true';
const selectedUrl = 'https://job-boards.greenhouse.io/engine/jobs/8160650003';
function boardPage(count) {
  const elements = Array.from({length:count},(_,index) => {
    const last = index === count - 1;
    return {dialogContext:{state:'outside-dialog'},disabled:false,
      href:last ? selectedUrl : 'https://job-boards.greenhouse.io/engine/jobs/'+(7000000000+index),
      name:last ? 'Manager, Member Support' : 'Example listing '+index,
      pointerObservation:{scope:'frame-local',state:'offscreen'},ref:'historical-ref-'+index,role:'link',tag:'a'};
  });
  return {tabId:'tab-a',documentId:'tab-a:56',url:boardUrl,title:'Jobs at Engine',
    frames:[{frame:'62-4',elements,text:'Current listings',truncated:false}]};
}
function observePage(saved,page,changes={}) {
  const text=JSON.stringify(page),event=delivered(text);
  event.call={name:'relay_browser',callId:'board-call',arguments:{action:'snapshot',tabId:'tab-a'}};
  record(saved,'agent',{...event,...changes});
  return saved.toolContinuity.records.at(-1);
}
const checkpointRows = rows => archivedToolCheckpoint([{records:rows,omitted:0,unavailable:false}])
  .split('\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));

test('earlier unknown effects remain visible when later dispatched actions fill the checkpoint',()=>{
  const saved=run();
  const click=(callId,result)=>record(saved,'agent',{
    call:{name:'relay_browser',callId,arguments:{action:'click',tabId:'task-page',ref:'submit'}},result,
  });
  click('unsettled-click',{success:false,code:'TIMEOUT',actionDispatched:true,
    contentItems:[{type:'inputText',text:JSON.stringify({code:'TIMEOUT',actionDispatched:true})}]});
  const uncertain=saved.toolContinuity.records[0];
  assert.equal(uncertain.effectStatus,'UNKNOWN');
  click('dispatched-click',{success:true,actionDispatched:true,
    contentItems:[{type:'inputText',text:JSON.stringify({actionDispatched:true})}]});
  const dispatched=saved.toolContinuity.records[1];
  assert.equal(dispatched.effectStatus,'UNVERIFIED');
  const history=[uncertain,...Array.from({length:120},(_,index)=>({...dispatched,callId:'later-'+index}))];
  const checkpoint=checkpointRows(history);
  const locator=checkpoint.find(row=>row.callId===uncertain.callId);
  assert.ok(locator);
  assert.equal(locator.runId,uncertain.runId);
  assert.equal(locator.resultTextSha256,uncertain.resultTextSha256);
  assert.equal(locator.effectStatus,'UNKNOWN');
  assert.ok(checkpoint.some(row=>row.callId==='later-119'));
  assert.ok(checkpoint.length<history.length);
});

test('a listing URL beyond the raw continuity prefix reaches a crowded checkpoint with attribution',()=>{
  const saved=run(),page=boardPage(67),wire=JSON.stringify(page);
  assert.ok(wire.indexOf(selectedUrl)>limits.maxRecordChars);
  const row=observePage(saved,page);
  assert.equal(row.resultTextSha256,sha(wire));assert.equal(row.text.length,limits.maxRecordChars);
  assert.ok(!row.text.includes(selectedUrl));
  assert.deepEqual(row.discovery.items.at(-1),{title:'Manager, Member Support',href:selectedUrl});
  assert.equal(row.discovery.pageUrl,boardUrl);
  assert.equal(row.discovery.totalItems,67);assert.equal(row.discovery.omittedItems,0);
  assert.doesNotMatch(JSON.stringify(row.discovery),/historical-ref|pointerObservation/);
  const repeated={...row,callId:'later-board-call'};
  const noise=Array.from({length:48},(_,i)=>({...row,discovery:undefined,tool:'relay_goal',action:'progress',
    callId:'progress-'+i,text:'Unrelated progress '.repeat(150)}));
  const kept=checkpointRows([row,repeated,...noise]).filter(v=>v.discovery);
  assert.equal(kept.length,1);
  assert.equal(kept[0].callId,'later-board-call');assert.equal(kept[0].runId,saved.id);
  assert.equal(kept[0].resultTextSha256,sha(wire));assert.equal(kept[0].effectStatus,row.effectStatus);
  assert.deepEqual(kept[0].discovery.items.at(-1),row.discovery.items.at(-1));
});

test('historical discovery exposes omissions and excludes credentials, invalid targets and unobserved links',()=>{
  const page=boardPage(130);page.frames[0].truncated=true;
  page.frames[0].elements[0].href='https://job-boards.greenhouse.io/engine/jobs/701?token=secret';
  page.frames[0].elements[1].href='https://user:secret@job-boards.greenhouse.io/engine/jobs/702';
  page.frames[0].elements[2].href='javascript:openSomething()';
  const row=observePage(run(),page),view=row.discovery;
  assert.ok(view.sourceTruncated&&view.omittedItems>0);
  assert.equal(view.totalItems,view.items.length+view.omittedItems);
  assert.ok(view.items.length<=100);
  assert.doesNotMatch(JSON.stringify(view),/secret|javascript|historical-ref/);
  const actual=new Set(page.frames[0].elements.map(item=>item.href));
  assert.ok(view.items.every(item=>actual.has(item.href)));
  for(const bad of [{protectedContent:true},{navigationUnsettled:true},{pendingInteraction:{id:'dialog'}}])
    assert.equal(observePage(run(),{...page,...bad}).discovery,undefined);
  const failed=observePage(run(),page,{result:{success:false,actionDispatched:true,
    code:'BROWSER_OBSERVATION_FAILED',contentItems:[{type:'inputText',text:JSON.stringify(page)}]}});
  assert.equal(failed.success,false);assert.equal(failed.actionDispatched,true);
  assert.equal(failed.discovery,undefined);
  const malformed=observePage(run(),{...page,frames:[{frame:'frame',elements:'changed'}]});
  assert.equal(malformed.discovery,undefined);assert.equal(malformed.success,true);
});

test('an archived feed projection preserves observed words and archive lookup independently of live handles',()=>{
  const reference='92929292-2929-4292-8292-292929292929',page={externalContext:true,reference,
    tabId:'tab-a',documentId:'tab-a:57',url:'https://example.test/feed',visibleTextExcerpt:'x'.repeat(1700),
    discoveryItems:{items:[{title:'An author',excerpt:'A reported finding',ref:'historical-ref-400'}],
      totalItems:8,omittedItems:7,sourceTruncated:true}};
  const row=observePage(run(),page);
  assert.deepEqual(row.discovery.items,[{title:'An author',excerpt:'A reported finding'}]);
  assert.equal(row.discovery.omittedItems,7);assert.equal(row.discovery.archiveReference,reference);
  assert.deepEqual(checkpointRows([row])[0].discovery,row.discovery);
  const old={...row};delete old.discovery;
  assert.deepEqual(checkpointRows([old])[0].discovery,row.discovery);
});

test('a later archive page retains observed listing evidence, digest and page identity through a busy checkpoint',()=>{
  const reference='32323232-3232-4232-8232-323232323232', saved=run();
  const page={reference,tool:'relay_browser',tabId:'tab-a',documentId:'tab-a:56',url:boardUrl,
    discoveryItems:{items:[{title:'Earlier on this page',excerpt:'Observed excerpt',ref:'stale-first'},
      {title:'Manager, Member Support',href:selectedUrl,ref:'stale-role',controlLabel:'Open result'},
      {title:'Later on this page',excerpt:'Other result'}],start:20,totalItems:27,omittedItems:4,nextStart:23,sourceTruncated:true}};
  const args={action:'discovery_items',reference,startItem:20};
  function observe(view,callArgs=args) {
    const event=delivered(JSON.stringify(view),{call:{name:'relay_context_page',arguments:callArgs,callId:'later-page'}});
    record(saved,'agent',event);return saved.toolContinuity.records.at(-1);
  }
  const row=observe(page);
  assert.equal(row.resultTextSha256,sha(JSON.stringify(page)));assert.equal(row.kind,'observation');
  assert.equal(row.discovery.archiveReference,reference);assert.equal(row.discovery.startItem,20);
  assert.equal(row.discovery.totalItems,27);assert.equal(row.discovery.omittedItems,24);
  assert.deepEqual(row.discovery.items[1],{title:'Manager, Member Support',href:selectedUrl});
  const noise=Array.from({length:40},(_,i)=>({...row,tool:'relay_goal',action:'progress',discovery:undefined,callId:'progress-'+i,text:'noise '.repeat(300)}));
  const kept=checkpointRows([row,...noise]).find(v=>v.discovery);
  assert.equal(kept.callId,'later-page');assert.deepEqual(kept.discovery,row.discovery);
  assert.doesNotMatch(JSON.stringify(kept.discovery),/stale-|Open result/);
  for(const bad of [{...page,reference:'41414141-4141-4141-8141-414141414141'},{...page,tool:'other'},
    {...page,documentId:''},{...page,discoveryItems:{...page.discoveryItems,start:19}},
    {...page,discoveryItems:{...page.discoveryItems,omittedItems:5}}]) assert.equal(observe(bad).discovery,undefined);
  assert.equal(observe({...page,reference:'invalid'},{...args,reference:'invalid'}).discovery,undefined);
});

test('old raw retained prefixes recover complete listing elements while leaving the missing tail unknown',()=>{
  const originalPage=boardPage(75),source=JSON.stringify(originalPage),row=observePage(run(),originalPage);
  delete row.discovery;
  assert.ok(row.omittedChars>0);assert.equal(source.slice(0,row.retainedChars),row.text);
  const view=checkpointRows([row])[0];
  assert.ok(view.discovery.sourceTruncated);assert.ok(view.discovery.totalItems<75);
  assert.ok(view.discovery.items.length>1);
  assert.equal(view.resultTextSha256,sha(source));
  const observed=originalPage.frames[0].elements.filter(item=>row.text.includes(JSON.stringify(item)));
  assert.deepEqual(view.discovery.items.map(item=>item.href),observed.map(item=>item.href));
  assert.ok(!view.discovery.items.some(item=>item.href===selectedUrl));
  assert.equal(row.discovery,undefined);
  for(const inconsistent of [{...row,source:'legacy-excerpt'},{...row,retainedChars:10},{...row,sensitiveContentOmitted:true},
    {...row,success:false},{...row,resultTextSha256:'bad'}]) assert.equal(checkpointRows([inconsistent])[0].discovery,undefined);
  const small=observePage(run(),boardPage(5));delete small.discovery;
  assert.equal(small.omittedChars,0);assert.equal(checkpointRows([small])[0].discovery.items.length,5);
  small.text=small.text.replace('Example listing','Changed listing');assert.equal(checkpointRows([small])[0].discovery,undefined);
});
