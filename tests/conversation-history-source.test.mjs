import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import * as fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {ConversationArchive} from '../lib/conversations.mjs';
import {createConversationHistorySource} from '../lib/conversation-history-source.mjs';
import {createRetrievalToolHandler} from '../lib/retrieval-tools.mjs';

const saved = (id,cwd,extra={}) => ({id,taskId:id,cwd,input:'Saved conversation '+id,workflowName:'Saved conversation',createdAt:'2026-11-01T00:00:00.000Z',updatedAt:'2026-11-01T00:00:00.000Z',
  status:'completed',settled:true,workflow:{id:'saved-history-fixture',nodes:[{id:'agent',type:'agent',name:'Worker'}],edges:[]},
  output:'Saved assistant answer',nodes:{agent:{status:'completed',output:'Saved assistant answer'}},events:[],...extra});
const decode = result => JSON.parse(result.contentItems[0].text);
async function fixture(t) {
  const directory=await fs.mkdtemp(path.join(tmpdir(),'blackice-history-source-')),cwd=path.join(directory,'workspace');
  await fs.mkdir(cwd);
  const engine=new EventEmitter();engine.runs=new Map();
  engine.listRuns=()=>[...engine.runs.values()].map(run=>structuredClone(run));
  engine.getRun=id=>{const run=engine.runs.get(id);if(!run)throw Object.assign(Error('Run missing'),{status:404});return structuredClone(run);};
  const archive=await new ConversationArchive({dataDir:directory,engine}).init(),source=createConversationHistorySource(archive);
  t.after(async()=>{await archive.close();assert.match(path.basename(directory),/^blackice-history-source-/);await fs.rm(directory,{recursive:true,force:true});});
  const handler=createRetrievalToolHandler({cwd,runId:'current-run',getRuns:()=>source.list(),getRun:id=>source.read(id)});
  const call=async args=>decode(await handler({name:'relay_history',arguments:args}));
  return {directory,cwd,engine,archive,source,call};
}

test('saved chats beyond the recent 100 turns remain searchable and query-focused reads retrieve late assistant text',async t=>{
  const f=await fixture(t),marker='ARCHIVED_LATE_ANSWER_713',answer='Earlier unrelated details. '.repeat(1800)+marker+' is the saved answer.';
  const old=saved('old-archived-chat',f.cwd,{output:answer,nodes:{agent:{status:'completed',output:answer}}});
  await f.archive.capture(old);
  for(let i=0;i<105;i++){
    const run=saved('recent-'+i,f.cwd,{createdAt:new Date(Date.UTC(2026,11,1)+i*1000).toISOString()});
    await f.archive.capture(run);f.engine.runs.set(run.id,run);
  }
  while(f.engine.runs.size>100)f.engine.runs.delete(f.engine.runs.keys().next().value);
  assert.equal(f.engine.runs.has(old.id),false);
  const reads=[],io=f.archive.io;
  f.archive.io={...io,readFile:async(...args)=>{reads.push(args[0]);return io.readFile(...args);}};
  const found=await f.call({action:'search',query:marker});
  assert.equal(found.totalMatches,1);assert.equal(found.results[0].id,old.id);
  assert.equal(found.results[0].matchedMessage.role,'assistant');
  assert.equal(found.searchedRuns,106);assert.equal(found.historyWindowTruncated,false);
  assert.equal(found.historyCoverage.source,'saved-conversations-and-recent-runs');
  assert.equal(found.historyCoverage.availableRuns,106);
  assert.deepEqual(reads,[],'index discovery does not load all archived transcripts');
  const detail=await f.call({action:'read',id:old.id,query:marker});
  assert.equal(detail.run.id,old.id);assert.ok(detail.run.messages.some(row=>row.text.includes(marker)));
  assert.ok(detail.run.messages.some(row=>row.textOffset>24000));
  assert.equal(detail.run.historyCoverage.toolReceipts,'not-retained-in-chat-archive');
  assert.equal(detail.truncated,true);assert.ok(JSON.stringify(detail).length<=43000);
  assert.deepEqual(reads,[path.join(f.directory,'conversations',old.id+'.json')]);
});

test('history source preserves recent tool observations while using current catalog titles and visibility',async t=>{
  const f=await fixture(t),run=saved('recent-observation',f.cwd,{events:[{runId:'recent-observation',nodeId:'agent',at:'2026-12-01T00:00:00.000Z',data:{type:'tool.result',tool:'relay_browser',callId:'observed-713',success:true,text:'CURRENT_RECEIPT_713 returned from page'}}]});
  f.engine.runs.set(run.id,run);await f.archive.capture(run);
  f.archive.states[run.id]={state:'active',title:'Renamed conversation 713'};
  const found=await f.call({action:'search',query:'CURRENT_RECEIPT_713'});
  assert.equal(found.results[0].matchedReceipt.callId,'observed-713');
  assert.equal(found.results[0].workflowName,'Renamed conversation 713');
  assert.equal(found.results[0].historySource,'recent-execution-and-saved-messages');
  const read=await f.call({action:'read',id:run.id,query:'CURRENT_RECEIPT_713'});
  assert.equal(read.run.toolReceipts[0].callId,'observed-713');
  assert.match(JSON.stringify(read),/CURRENT_RECEIPT_713/);
  f.archive.states[run.id].state='deleted';
  assert.equal((await f.call({action:'search',query:'CURRENT_RECEIPT_713'})).totalMatches,0);
  await assert.rejects(f.call({action:'read',id:run.id}),error=>error.status===404);
  f.archive.states[run.id].state='archived';
  assert.equal((await f.call({action:'search',query:'CURRENT_RECEIPT_713'})).totalMatches,1);
});

test('history keeps current-run exclusion, workspace scope and same-conversation prior-turn reads',async t=>{
  const f=await fixture(t);
  const current=saved('current-run',f.cwd,{input:'SCOPE_MARKER_713'}),prior=saved('prior-same-chat',f.cwd,{taskId:'current-run',input:'SCOPE_MARKER_713 older same-chat note'});
  const elsewhere=saved('other-workspace',path.join(f.directory,'elsewhere'),{input:'SCOPE_MARKER_713 elsewhere'});
  for(const run of [current,prior,elsewhere])await f.archive.capture(run);
  assert.deepEqual((await f.call({action:'search',query:'SCOPE_MARKER_713'})).results.map(row=>row.id),[prior.id]);
  assert.equal((await f.call({action:'read',id:prior.id})).run.id,prior.id);
  await assert.rejects(f.call({action:'read',id:current.id}),error=>error.status===404);
  await assert.rejects(f.call({action:'read',id:elsewhere.id}),error=>error.status===404);
  assert.deepEqual(new Set((await f.call({action:'search',scope:'global',query:'SCOPE_MARKER_713'})).results.map(row=>row.id)),new Set([prior.id,elsewhere.id]));
  assert.equal((await f.call({action:'read',scope:'global',id:elsewhere.id})).run.id,elsewhere.id);
  await assert.rejects(f.call({action:'read',id:'missing-run'}),error=>error.status===404);
  await assert.rejects(f.call({action:'read',id:'invalid/path'}),error=>error.status===400);
});

test('incomplete archive coverage and damaged organization remain explicit',async t=>{
  const f=await fixture(t);await f.archive.capture(saved('coverage-record',f.cwd));
  f.archive.error='Fixture damaged archived turn';
  const result=await f.call({action:'search',query:'Saved'});
  assert.equal(result.historyWindowTruncated,true);assert.equal(result.historyCoverage.warning,'Fixture damaged archived turn');
  f.archive.stateRecoveryRequired=true;
  await assert.rejects(f.call({action:'search',query:'Saved'}),error=>error.code==='CONVERSATION_STATE_DAMAGED');
  await assert.rejects(f.source.read('coverage-record'),error=>error.code==='CONVERSATION_STATE_DAMAGED');
  f.archive.stateRecoveryRequired=false;
});

test('plain provided history lists are no longer silently limited to their first 100 turns',async()=>{
  const cwd=process.cwd(),rows=Array.from({length:100},(_,i)=>saved('new-'+i,cwd));
  rows.push(saved('older-target',cwd,{input:'OLDER_TARGET_713'}));
  const handler=createRetrievalToolHandler({cwd,runId:'current-run',getRuns:()=>rows});
  const result=decode(await handler({name:'relay_history',arguments:{action:'search',query:'OLDER_TARGET_713'}}));
  assert.equal(result.results[0].id,'older-target');assert.equal(result.searchedRuns,101);assert.equal(result.historyWindowTruncated,false);
});
