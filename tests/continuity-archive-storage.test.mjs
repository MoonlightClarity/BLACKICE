import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { archiveManifestParts, continuityArchivePath, readContinuityArchive, writeContinuityArchive } from '../lib/continuity-archive.mjs';
import { HarnessEngine } from '../lib/engine.mjs';
import { createConversationHistorySource } from '../lib/conversation-history-source.mjs';
import { createWorkspaceToolHandler } from '../lib/workspace-tools.mjs';

async function fixture(t) {
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'blackice-archive-parts-'));
  t.after(()=>rm(dataDir,{recursive:true,force:true}));
  return {dataDir,directory:path.join(dataDir,'context-archives')};
}

function turn(i) {
  return 'TURN run-'+i+' (task task)\nUSER: instruction '+i+'\nASSISTANT REPORT: '+
    Array.from({length:450},(_,j)=>'Observation '+i+'/'+j+' '+createHash('sha256').update(i+':'+j).digest('hex')+' 🌍').join('\n');
}

test('growing histories keep exact content and reuse parts after edits and insertions',async t=>{
  const {directory}=await fixture(t);
  const turns=Array.from({length:10},(_,i)=>turn(i));
  let fullSnapshots=0, finalBytes;
  for(let i=10;i<42;i++){
    if(i===20)turns.unshift(turn(1001));
    if(i===30)turns[3]+='\nUSER DIRECTION: amended earlier instruction';
    turns.push(turn(i));
    const source=turns.join('\n\n'), file=continuityArchivePath(directory,source,true);
    await writeContinuityArchive(directory,file,source);
    assert.equal(await readContinuityArchive(directory,file),source);
    finalBytes=Buffer.byteLength(source);fullSnapshots+=finalBytes;
  }
  const names=await readdir(directory);
  const total=(await Promise.all(names.map(async n=>(await stat(path.join(directory,n))).size))).reduce((a,b)=>a+b,0);
  t.diagnostic(JSON.stringify({snapshots:32,flatBytes:fullSnapshots,sharedBytes:total,finalBytes,files:names.length}));
  assert(total<fullSnapshots/8);
  assert(total<finalBytes*2);
});


test('many short turns share files and compact indexes, including after an earlier insertion',async t=>{
  const {directory}=await fixture(t);
  const turns=Array.from({length:8000},(_,i)=>'TURN s'+i+' (task tiny)\nUSER: clarification '+i+'\nASSISTANT REPORT: recorded.');
  let totalFlat=0;
  for(const source of [turns.join('\n\n'),['TURN inserted (task tiny)\nUSER: before',...turns].join('\n\n')]){
    totalFlat+=Buffer.byteLength(source);
    const file=continuityArchivePath(directory,source,true);
    await writeContinuityArchive(directory,file,source);
    assert.equal(await readContinuityArchive(directory,file),source);
    const manifest=JSON.parse(await readFile(file,'utf8'));
    assert(manifest.parts.length<48);
  }
  const all=await readdir(directory);
  const actual=(await Promise.all(all.map(async n=>(await stat(path.join(directory,n))).size))).reduce((x,y)=>x+y,0);
  assert(all.length<60);
  assert(actual<totalFlat*0.6);
  t.diagnostic(JSON.stringify({shortTurns:turns.length,flatBytes:totalFlat,sharedBytes:actual,files:all.length}));
});

test('reused immutable indexes retain old part boundaries and can repair a missing part',async t=>{
  const {directory}=await fixture(t);await mkdir(directory);
  const pieces=['x'.repeat(180000),'y'.repeat(120000)];
  const digest=text=>createHash('sha256').update(text).digest('hex');
  const text=pieces.join(''), file=continuityArchivePath(directory,text,true);
  const parts=pieces.map(part=>({file:digest(part)+'.txt',bytes:part.length}));
  const original=JSON.stringify({format:'blackice-continuity-v1',sha256:digest(text),bytes:text.length,parts});
  await writeFile(file,original);
  await writeFile(path.join(directory,parts[0].file),pieces[0]);
  await writeContinuityArchive(directory,file,text);
  assert.equal(await readFile(file,'utf8'),original);
  assert.equal(await readContinuityArchive(directory,file),text);
});

test('native handoff supplies a workspace-readable index and verifies all historical bytes',async t=>{
  const {dataDir,directory}=await fixture(t);
  const node={id:'agent',model:'test'}, graph={},workspace=[{name:'relay_workspace'}];
  const limits={effectiveWindowTokens:1000000,inputBudgetTokens:800000,compactAtTokens:700000,autoCompact:true};
  const engine=Object.assign(Object.create(HarnessEngine.prototype),{dataDir,runtime:{supportsContinuityCompaction:true},handoffLimits:()=>limits,
    isolatedNativeHistory:()=>true,confirmedHandoffWindow:()=>({})});
  const previous={id:'prior',input:turn(1),nodes:{agent:{continuity:{transcriptPath:'previous'}}}};
  assert.equal(engine.savedHandoff([previous],node,graph).shareArchive,true);
  const source=Array.from({length:9},(_,i)=>turn(i)).join('\n\n');
  const h={shareArchive:true,context:source,projectedContext:'saved evidence',to:'test',sourceRunId:'prior'};
  const fit=()=>engine.fitHandoff(h,node,graph,'reply','',workspace);
  const [first,parallel]=await Promise.all([fit(),engine.fitHandoff({...h},node,graph,'reply','',workspace)]);
  assert.equal(parallel.prompt,first.prompt);
  assert.match(first.prompt,/readable sibling UTF-8 text parts/);
  assert.equal(first.continuity.transcriptPath,h.archivePath);
  const handler=createWorkspaceToolHandler({cwd:dataDir});
  const read=async(file,startLine=1,lineCount=60)=>{
    const answer=await handler({name:'relay_workspace',arguments:{action:'read',path:file,startLine,lineCount}});
    assert.equal(answer.success,true);return JSON.parse(answer.contentItems[0].text).content;
  };
  assert((await read(h.archivePath)).includes('blackice-continuity-v1'));
  const manifest=JSON.parse(await readFile(h.archivePath,'utf8'));
  const names=archiveManifestParts(manifest,h.archivePath);
  assert((await read(path.join(directory,names[0]),1,3)).includes('instruction 0'));
  assert.equal((await fit()).prompt,first.prompt);
  await writeFile(path.join(directory,names[0]),'tampered');
  await assert.rejects(fit,{code:'CONTEXT_ARCHIVE_INVALID'});
  assert.throws(()=>archiveManifestParts({...manifest,parts:[{file:'../foreign.txt',bytes:manifest.bytes}]},h.archivePath),{code:'CONTEXT_ARCHIVE_INVALID'});
});

test('a deleted legacy archive recovers through the source turn, within the original task',async t=>{
  const {dataDir,directory}=await fixture(t);
  const runs=[{id:'a',taskId:'root',input:'first'},{id:'b',taskId:'root',input:'second'},{id:'c',taskId:'root',input:'future'}];
  const historySource=createConversationHistorySource({family:async()=>({taskId:'root',runs})});
  assert.deepEqual(await historySource.handoffRuns('b','foreign'),[]);
  const engine=Object.assign(Object.create(HarnessEngine.prototype),{dataDir,historySource,runtime:{supportsContinuityCompaction:false},
    handoffLimits:()=>({effectiveWindowTokens:50000,inputBudgetTokens:36000}),confirmedHandoffWindow:()=>({})});
  const node={id:'agent',model:'test'},graph={};
  const source=engine.savedHandoff(runs.slice(0,2),node,graph).context;
  const archivePath=continuityArchivePath(directory,source,false);
  const h={archivePath,checkpointPath:archivePath,sourceRunId:'b',to:'test'};
  await assert.rejects(()=>engine.fitHandoff({...h},node,graph,'retry','',[],{taskId:'foreign'}),{code:'CONTEXT_ARCHIVE_NOT_FOUND'});
  const restored=await engine.fitHandoff(h,node,graph,'retry','',[],{taskId:'root'});
  assert.equal(restored.continuity.archiveRecovery.exact,true);
  assert(restored.prompt.includes(source));
  assert(!restored.prompt.includes('USER: future'));
  assert.equal(h.archivePath,undefined);
  const old={archivePath:path.join(directory,'0'.repeat(64)+'.txt'),sourceRunId:'b',to:'test'};
  const changed=await engine.fitHandoff(old,node,graph,'retry','',[],{taskId:'root'});
  assert.equal(changed.continuity.archiveRecovery.exact,false);
  assert(changed.prompt.includes('rebuilt from the saved conversation turns'));
});
