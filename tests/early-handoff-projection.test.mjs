import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {HarnessEngine} from '../lib/engine.mjs';
import {createWorkspaceToolHandler} from '../lib/workspace-tools.mjs';
import {prepareDirectoryContext} from '../lib/directory-context-receipt.mjs';
import {projectTurnReceipts} from '../lib/turn-receipts.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const source = 'USER: retain the source\n' + 'past tool observation\n'.repeat(5000);
const projected = 'USER: retain the source\n' + 'shortened observation\n'.repeat(50);
const workspace = [{name:'relay_workspace'}];

async function fixture(t, overrides={}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'blackice-early-handoff-'));
  t.after(() => rm(dataDir,{recursive:true,force:true}));
  const limits = {effectiveWindowTokens:200000,inputBudgetTokens:180000,compactAtTokens:150000,autoCompact:true,...overrides};
  const engine = Object.assign(Object.create(HarnessEngine.prototype),{
    runtime:{supportsContinuityCompaction:true},dataDir,handoffLimits:()=>limits,
  });
  const handoff = {context:source,projectedContext:projected,sourceRunId:'original',to:'codex'};
  return {dataDir,handoff,fit:(tools=workspace,options={})=>engine.fitHandoff(handoff,{}, {},'continue','',tools,options)};
}

test('material under-budget history uses retrievable archives, including on retry', async t=>{
  const {handoff,fit} = await fixture(t);
  const first = await fit();
  assert.equal(first.continuity.method,'archived-tool-projection');
  assert.equal(first.continuity.nativeCompactionAvoided,false);
  assert.equal(first.runtimeContinuity,undefined);
  assert(first.prompt.includes(projected) && first.prompt.includes(handoff.archivePath));
  assert.equal(await readFile(handoff.archivePath,'utf8'),source);
  assert.equal(await readFile(handoff.checkpointPath,'utf8'),projected);
  assert.equal(path.basename(handoff.archivePath),hash(source)+'.txt');
  assert.equal(path.basename(handoff.checkpointPath),hash(projected)+'.txt');
  assert.equal((await fit()).prompt,first.prompt);
});

test('under-budget projection stays optional without retrieval, opt-in or material savings', async t=>{
  for (const scenario of ['no-tool','disabled','small-saving']) {
    const {fit,handoff,dataDir} = await fixture(t,{autoCompact:scenario!=='disabled'});
    if (scenario==='small-saving') handoff.projectedContext=source.slice(0,-80);
    const value=await fit(scenario==='no-tool'?[]:workspace);
    assert.equal(value.continuity.method,'saved-messages',scenario);
    assert(value.prompt.includes(source));
    assert.equal(value.runtimeContinuity,undefined);
    assert.deepEqual(await readdir(dataDir),[]);
  }
});

test('archive I/O failure leaves an under-budget turn runnable with exact history', async t=>{
  for (const stage of ['transcript','projection']) {
    const {dataDir,fit} = await fixture(t);
    const archive=path.join(dataDir,'context-archives');
    if (stage==='transcript') await writeFile(archive,'occupied');
    else await mkdir(path.join(archive,hash(projected)+'.txt'),{recursive:true});
    const value=await fit();
    assert.equal(value.continuity.method,'saved-messages');
    assert.equal(value.continuity.projectionFallback,stage+'-archive-unavailable');
    assert(value.prompt.includes(source));
    assert.equal(value.runtimeContinuity,undefined);
  }
});

test('explicit manual and oversized handoffs retain native compaction',async t=>{
  for(const manual of [false,true]){
    const {fit}=await fixture(t,manual?{}:{inputBudgetTokens:10000,compactAtTokens:8000});
    const value=await fit(manual?workspace:[],{manual});
    assert.equal(value.continuity.method,'automatic-compaction');
    assert.equal(value.runtimeContinuity.text,source);
  }
});

function historicalRun(index,uncertain=false) {
  const id='turn-'+index, nodeId='agent';
  const records=Array.from({length:8},(_,j)=>({
    runId:id,taskId:'conversation',nodeId,callId:id+'-call-'+j,
    source:'delivered-text',delivery:'local-stream-write-not-provider-consumption',
    tool:'relay_workspace',action:'read',kind:'observation',success:true,
    text:'fact-'+index+'-'+j+' '+('observed data '.repeat(425)),resultTextSha256:hash(id+':'+j),
    ...(j===0&&uncertain?{action:'run',actionDispatched:true,kind:'uncertain_external_effect',effectStatus:'UNKNOWN',success:false}:{}),
  }));
  return {id,taskId:'conversation',input:'Owner supplied '+index,events:[
    {nodeId,data:{type:'steer',accepted:true,text:'Owner correction '+index}},
    {nodeId,data:{type:'message',text:'Assistant report '+index}},
  ],toolContinuity:{version:1,records,omittedRecords:1}};
}

test('all-turn checkpoint retains authored content and prioritizes uncertain and recent rows with exact archive retrieval',async t=>{
  const {dataDir}=await fixture(t);
  const engine=Object.assign(Object.create(HarnessEngine.prototype),{dataDir,runtime:{supportsContinuityCompaction:true},
    confirmedHandoffWindow:()=>({}),isolatedNativeHistory:()=>true,
    handoffLimits:()=>({effectiveWindowTokens:400000,inputBudgetTokens:350000,compactAtTokens:300000,autoCompact:true})});
  const runs=Array.from({length:16},(_,i)=>historicalRun(i,i===0));
  const legacy={id:'legacy',taskId:'conversation',input:'Legacy request',events:[{nodeId:'agent',at:'2020-01-01',
    data:{type:'item',stage:'completed',item:{id:'legacy-effect',type:'dynamicToolCall',tool:'relay_browser',
      action:'click',success:false,actionDispatched:true,status:'completed',resultExcerpt:'Old uncertain click'}}}]};
  Object.assign(runs[2].toolContinuity.records[1],{action:'click',effectStatus:'UNVERIFIED',kind:'tool_executed_unverified'});
  runs.unshift(legacy);
  runs.push({id:'unavailable',input:'Last instruction',events:[],toolContinuity:{version:2}});
  const node={id:'agent',model:'test'},save=()=>({...engine.savedHandoff(runs,node,{}),to:node.model,sourceRunId:'turn-15'});
  const handoff=save(), original=handoff.context, unchanged=JSON.stringify(runs);
  const fit=(h,tools)=>engine.fitHandoff(h,node,{},'Current request','',tools);
  const full=await fit(save(),[]);
  assert.equal(full.continuity.method,'saved-messages');
  assert(full.prompt.includes(original));
  const value=await fit(handoff,workspace);
  assert.equal(value.continuity.method,'archived-tool-projection');
  assert.equal(await readFile(handoff.archivePath,'utf8'),original);
  const checkpoint=await readFile(handoff.checkpointPath,'utf8');
  const section=checkpoint.slice(checkpoint.indexOf('HISTORICAL TOOL OBSERVATIONS'));
  assert(section.length<=33000 && checkpoint.length<original.length/5);
  for(let i=0;i<16;i++) {
    assert(checkpoint.includes('USER: Owner supplied '+i+'\n'));
    assert(checkpoint.includes('USER DIRECTION: Owner correction '+i+'\n'));
    assert(checkpoint.includes('ASSISTANT REPORT: Assistant report '+i));
  }
  assert(checkpoint.includes('USER: Legacy request')&&checkpoint.includes('USER: Last instruction'));
  for(const identity of ['turn-0-call-0','turn-2-call-1','legacy-effect','turn-15-call-7'])assert(checkpoint.includes(identity));
  assert(checkpoint.includes('"effectStatus":"UNKNOWN"')&&checkpoint.includes('"actionDispatched":true'));
  assert(checkpoint.includes('"unavailableRuns":1')&&checkpoint.includes('"omittedBeforeArchiving":16'));
  const rows=section.split('\n').slice(1).filter(Boolean).map(line=>JSON.parse(line));
  const missingCall=runs[2].toolContinuity.records.find(row=>!rows.some(shown=>shown.callId===row.callId));
  assert(missingCall);
  const idx=original.split('\n').findIndex(line=>line.includes('"callId":"'+missingCall.callId+'"'));
  const handler=createWorkspaceToolHandler({cwd:dataDir});
  const result=await handler({name:'relay_workspace',arguments:{action:'read',path:handoff.archivePath,startLine:idx+1,lineCount:1}});
  assert.equal(result.success,true);
  assert(JSON.parse(result.contentItems[0].text).content.includes(missingCall.resultTextSha256));
  assert.equal((await fit(handoff,workspace)).prompt,value.prompt);
  assert.equal(JSON.stringify(runs),unchanged);
});

test('over-budget uncertain history advertises unresolved rows available only in the archive',()=>{
  const runs=Array.from({length:80},(_,i)=>historicalRun(i,true));
  const engine=Object.assign(Object.create(HarnessEngine.prototype),{runtime:{supportsContinuityCompaction:true},
    confirmedHandoffWindow:()=>({}),isolatedNativeHistory:()=>true,handoffLimits:()=>({inputBudgetTokens:350000})});
  const {projectedContext,context}=engine.savedHandoff(runs,{id:'agent',model:'test'},{});
  const heading=projectedContext.split('\n').find(line=>line.startsWith('HISTORICAL TOOL OBSERVATIONS'));
  const counts=JSON.parse(heading.slice(heading.lastIndexOf('{')));
  assert(counts.unresolvedOrDispatchedInTranscriptOnly>0);
  assert.equal(counts.shown+counts.inTranscriptOnly,640);
  assert(projectedContext.includes('turn-79-call-7'));
  assert(context.includes('turn-0-call-0')&&context.includes('turn-79-call-7'));
});

test('an archive projection crossing the prompt threshold is itself compacted without reimporting old payloads',async t=>{
  const {dataDir}=await fixture(t);
  const limits={effectiveWindowTokens:400000,inputBudgetTokens:350000,compactAtTokens:300000,autoCompact:true};
  const engine=Object.assign(Object.create(HarnessEngine.prototype),{dataDir,runtime:{supportsContinuityCompaction:true},
    confirmedHandoffWindow:()=>({}),isolatedNativeHistory:()=>true,handoffLimits:()=>limits});
  const runs=Array.from({length:32},(_,i)=>historicalRun(i,i===0));
  runs[0].toolContinuity.records[0].text='EARLY_UNCERTAIN_EFFECT_DETAILS '+runs[0].toolContinuity.records[0].text;
  const unchanged=JSON.stringify(runs),node={id:'agent',model:'test'};
  const save=()=>({...engine.savedHandoff(runs,node,{}),to:node.model,sourceRunId:runs.at(-1).id});
  const original=save(),sourceText=original.context,selectedText=original.projectedContext;
  const fit=handoff=>engine.fitHandoff(handoff,node,{},'Continue the authorized task; inspect uncertainty before retry.','',workspace);
  const admitted=await fit(save());
  assert.equal(admitted.continuity.method,'archived-tool-projection');
  const projectionTokens=admitted.continuity.estimatedInputTokens;
  for(const boundary of ['projection-headroom','input-budget']){
    limits.compactAtTokens=Math.floor(projectionTokens/.9);
    limits.inputBudgetTokens=boundary==='input-budget'?projectionTokens-1:350000;
    if(boundary==='input-budget')limits.compactAtTokens=Math.floor(limits.inputBudgetTokens*.8);
    const handoff=save(),value=await fit(handoff),imported=value.runtimeContinuity?.text;
    assert.equal(value.continuity.method,'automatic-compaction',boundary);
    assert.equal(value.prompt,'Continue the authorized task; inspect uncertainty before retry.');
    assert(imported?.startsWith(selectedText),boundary+': native compaction must receive the selected attributed checkpoint');
    assert(imported.includes(handoff.archivePath),boundary+': the complete original remains discoverable');
    assert(imported.length<sourceText.length/5,boundary+': crossing a budget must not reintroduce all archived payloads');
    for(let i=0;i<runs.length;i++){
      assert(imported.includes('USER: Owner supplied '+i+'\n'));
      assert(imported.includes('USER DIRECTION: Owner correction '+i+'\n'));
      assert(imported.includes('ASSISTANT REPORT: Assistant report '+i));
    }
    assert(imported.includes('turn-0-call-0')&&imported.includes('"effectStatus":"UNKNOWN"'));
    assert.equal(await readFile(handoff.archivePath,'utf8'),sourceText);
    assert.equal(await readFile(handoff.checkpointPath,'utf8'),selectedText);
    assert.equal(path.basename(handoff.archivePath),hash(sourceText)+'.txt');
    assert.equal(value.continuity.sourceChars,sourceText.length);
    assert.equal(value.continuity.retainedChars,selectedText.length);
    assert.equal(value.continuity.omittedChars,sourceText.length-selectedText.length);
    assert.equal(value.continuity.truncated,true);
    assert.equal(value.continuity.estimatedInputTokens,projectionTokens);
    assert.equal(value.continuity.originalEstimatedInputTokens,admitted.continuity.originalEstimatedInputTokens);
    assert.equal(value.continuity.importedChars,imported.length);
    assert.equal(value.runtimeContinuity.inputBudgetTokens,limits.inputBudgetTokens);
    assert.equal((await fit(handoff)).runtimeContinuity.text,imported,'retry reads the verified checkpoint');
    const line=sourceText.split('\n').findIndex(row=>row.includes('EARLY_UNCERTAIN_EFFECT_DETAILS'));
    const read=await createWorkspaceToolHandler({cwd:dataDir})({name:'relay_workspace',arguments:{
      action:'read',path:handoff.archivePath,startLine:line+1,lineCount:1}});
    assert.equal(read.success,true);
    assert(JSON.parse(read.contentItems[0].text).content.includes('EARLY_UNCERTAIN_EFFECT_DETAILS'));
  }
  assert.equal(JSON.stringify(runs),unchanged,'projection must not rewrite saved source evidence');
});

test('compaction keeps the complete original when projection is absent, invalid, unwritable, or manually bypassed',async t=>{
  for(const scenario of ['missing','no-retrieval','invalid-checkpoint','checkpoint-write','manual']){
    const {dataDir,handoff,fit}=await fixture(t,{inputBudgetTokens:2000,compactAtTokens:800});
    if(scenario==='missing')delete handoff.projectedContext;
    if(scenario==='invalid-checkpoint'){
      const directory=path.join(dataDir,'context-archives');await mkdir(directory);
      handoff.checkpointPath=path.join(directory,hash(projected)+'.txt');
      await writeFile(handoff.checkpointPath,'Changed checkpoint');delete handoff.projectedContext;
    }
    if(scenario==='checkpoint-write')await mkdir(path.join(dataDir,'context-archives',hash(projected)+'.txt'),{recursive:true});
    const value=await fit(scenario==='no-retrieval'?[]:workspace,{manual:scenario==='manual'});
    assert.equal(value.runtimeContinuity.text,source,scenario);
    assert.equal(await readFile(value.runtimeContinuity.transcriptPath,'utf8'),source,scenario);
    assert.equal(value.continuity.sourceChars,source.length,scenario);
    assert.equal(value.continuity.retainedChars,source.length,scenario);
    assert.equal(value.continuity.truncated,false,scenario);
    if(scenario==='checkpoint-write')assert.equal(value.continuity.projectionFallback,'projection-archive-unavailable');
  }
});

test('public receipt names an archived projection and repairs only corroborated historical receipts',()=>{
  const run={id:'current',taskId:'conversation',nodes:{}},continuity={method:'archived-tool-projection',
    sourceRunId:'prior',retainedChars:2412,truncated:true,checkpointPath:'private-checkpoint'};
  const prepared=prepareDirectoryContext({run,nodeId:'agent',continuity});
  run.nodes.agent={directoryContext:prepared,continuity};
  const normalized={method:'archived-tool-projection',sourceRunId:'prior',retainedChars:2412,truncated:true};
  const projected=()=>projectTurnReceipts(run).receipts[0].context.continuity;
  assert.deepEqual(prepared.continuity,normalized);
  assert.deepEqual(projected(),normalized);
  prepared.continuity={method:'none',sourceRunId:null,retainedChars:null,truncated:false};
  assert.equal(projected().method,'none');
  run.modelHandoff={sourceRunId:'other',checkpointPath:'private-checkpoint'};
  assert.equal(projected().method,'none');
  run.modelHandoff.sourceRunId='prior';
  assert.deepEqual(projected(),normalized);
  assert.equal(prepared.continuity.method,'none');
  run.modelHandoff.checkpointPath='other';
  assert.equal(projected().method,'none');
  run.nodes.agent.reused=true;
  run.modelHandoff.checkpointPath='private-checkpoint';
  assert.equal(projected().method,'none');
});
