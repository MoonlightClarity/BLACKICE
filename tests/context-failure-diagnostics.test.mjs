import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {TaskExternalContextStore} from '../lib/task-external-context.mjs';
import {createIdentityToolHandler} from '../lib/identity.mjs';
import * as outcomes from '../lib/tool-outcomes.mjs';
import {retainToolFailureHistory,projectToolFailureHistory,failureFingerprint} from '../public/next/chat/tool-failure.mjs';
import {ConversationArchive} from '../lib/conversations.mjs';

const foreign='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const privateText='PRIVATE_CONTEXT_NEEDLE_OR_FILENAME';
const call=args=>({name:'relay_context_page',arguments:args,callId:'context-diagnostic-fixture'});
async function fixture(t,text='archive text '.repeat(1000)){
 const dataDir=await mkdtemp(path.join(tmpdir(),'blackice-context-diagnostic-'));
 t.after(()=>rm(dataDir,{recursive:true,force:true}));
 const store=new TaskExternalContextStore({dataDir,taskId:'context-diagnostic-task',thresholdBytes:16});
 const source={name:'relay_workspace',arguments:{action:'read',path:'fixture.txt'}};
 const result=await store.archiveResult(source,{success:true,contentItems:[{type:'inputText',text}]});
 const reference=JSON.parse(result.contentItems[0].text).reference;
 return {dataDir,store,reference,text,metadataPath:store.file(reference,'.json'),textPath:store.file(reference,'.txt')};
}
test('invalid page sizes preserve the actual failed numeric or type condition without private values',async t=>{
 const {store,reference}=await fixture(t);
 for(const [maxBytes,reason,numericKind] of [[0,'below-minimum','finite-integer'],[3,'below-minimum','finite-integer'],
  [-1,'below-minimum','finite-integer'],[512.5,'non-integer','finite-fraction'],[NaN,'non-integer','nan'],
  [Infinity,'non-integer','infinite'],[Number.MAX_SAFE_INTEGER+1,'non-integer','unsafe-integer'],
  [privateText,'invalid-type',undefined]]){
  const result=await store.handle(call({action:'read',reference,maxBytes}));
  assert.equal(result.code,'CONTEXT_ARCHIVE_INVALID');
  const d=result.contextDiagnostic;assert.ok(d,'a rejected page size needs a typed diagnostic');
  assert.equal(d.action,'read');assert.equal(d.stage,'argument-validation');assert.equal(d.field,'maxBytes');assert.equal(d.reason,reason);
  assert.equal(d.numericKind,numericKind);assert.equal(d.providedType,typeof maxBytes);
  assert.equal(d.referenceSource,'explicit');assert.equal(d.referenceExposed,true);
  assert.equal(d.archiveReference,reference);
  assert.ok(!JSON.stringify(d).includes(privateText));
  if(!Number.isFinite(maxBytes)||Math.abs(maxBytes)>1e9||typeof maxBytes!=='number')assert.equal(Object.hasOwn(d,'requestedMaxBytes'),false);
 }
 const bounded=await store.handle(call({action:'read',reference,maxBytes:90000}));
 const page=JSON.parse(bounded.contentItems[0].text);assert.equal(bounded.success,true);assert.equal(page.limitAdjusted,true);
 assert.equal(page.requestedMaxBytes,90000);assert.equal(page.effectiveMaxBytes,8192);
});
test('reference diagnostics distinguish exact syntax, current exposure and unique-reference inference',async t=>{
 const {store,reference,metadataPath,dataDir}=await fixture(t);
 const invalid=await store.handle(call({action:'search',reference:privateText,needle:privateText}));
 assert.equal(invalid.code,'CONTEXT_ARCHIVE_INVALID');assert.equal(invalid.contextDiagnostic.reason,'invalid-reference');
 assert.equal(invalid.contextDiagnostic.referenceFormat,'invalid');assert.equal(Object.hasOwn(invalid.contextDiagnostic,'archiveReference'),false);
 assert.ok(!JSON.stringify(invalid.contextDiagnostic).includes(privateText));
 const missing=await store.handle(call({action:'search',reference:foreign,needle:privateText}));
 assert.equal(missing.code,'CONTEXT_ARCHIVE_NOT_FOUND');
 assert.deepEqual(missing.contextDiagnostic,{action:'search',stage:'metadata-read',reason:'reference-not-found',referenceSource:'explicit',
  referenceFormat:'uuid',ioCode:'ENOENT',referenceExposed:false,exposedCount:1,archiveReference:foreign});
 const fresh=new TaskExternalContextStore({dataDir,taskId:store.taskId});
 const absent=await fresh.handle(call({action:'read'}));
 assert.equal(absent.contextDiagnostic.reason,'reference-required');assert.equal(absent.contextDiagnostic.referenceSource,'absent');
 assert.equal((await fresh.handle(call({action:'read',reference}))).success,true,'exposure is diagnostic, not a new read permission');
 store.exposedReferences.add(foreign);
 const ambiguous=await store.handle(call({action:'read'}));
 assert.equal(ambiguous.contextDiagnostic.reason,'ambiguous-reference');assert.equal(ambiguous.contextDiagnostic.exposedCount,2);
 store.exposedReferences.delete(foreign);await rm(metadataPath);
 const inferred=await store.handle(call({action:'read',maxBytes:90000}));
 assert.equal(inferred.code,'CONTEXT_ARCHIVE_NOT_FOUND');assert.equal(inferred.contextDiagnostic.referenceSource,'unique-exposed');
 assert.equal(inferred.contextDiagnostic.archiveReference,reference);assert.equal(inferred.contextDiagnostic.referenceExposed,true);
 assert.equal(inferred.contextDiagnostic.requestedMaxBytes,90000);assert.equal(inferred.contextDiagnostic.effectiveMaxBytes,8192);
});
test('invalid archive recovery supplies executable identity reads and preserves local-file and attachment boundaries',async t=>{
 const {store,reference,text}=await fixture(t);
 const first=await store.handle(call({action:'read',reference,maxBytes:128}));
 const firstPage=JSON.parse(first.contentItems[0].text);
 assert.equal(first.success,true);assert.equal(firstPage.complete,false);
 const identityReads=[];
 const identity=createIdentityToolHandler({store:{async readForContext(kind){
  identityReads.push(kind);return {kind,text:'Fixture identity document.'};
 }}});
 for(const target of ['USER.md','SOUL.md',foreign]){
  const failed=await store.handle(call({action:'read',reference:target}));
  assert.equal(failed.success,false);
  assert.equal(failed.code,target===foreign?'CONTEXT_ARCHIVE_NOT_FOUND':'CONTEXT_ARCHIVE_INVALID');
  assert.equal(failed.contextDiagnostic.reason,target===foreign?'reference-not-found':'invalid-reference');
  assert.equal(failed.contextDiagnostic.stage,target===foreign?'metadata-read':'reference-resolution');
  const guidance=failed.contentItems[0].text;
  assert.match(guidance,/This unsuccessful lookup is NOT evidence of absence/);
  assert.match(guidance,/relay_context_page with \{"action":"list"\}/);
  const user=JSON.parse(guidance.match(/USER\.md using relay_identity with (\{[^}]+\})/)[1]);
  const soul=JSON.parse(guidance.match(/SOUL\.md with (\{[^}]+\})/)[1]);
  assert.deepEqual(user,{action:'read',kind:'user'});
  assert.deepEqual(soul,{action:'read',kind:'soul'});
  for(const args of [user,soul]){
   const result=await identity({name:'relay_identity',arguments:args});
   assert.equal(result.success,true);
   assert.equal(JSON.parse(result.contentItems[0].text).kind,args.kind);
  }
  assert.match(guidance,/observed local file with relay_workspace, action:"read", and its exact path/);
  assert.match(guidance,/attachment tools and IDs actually supplied in this run/);
  assert.match(guidance,/do not treat an attachment ID as a filesystem path or an archive reference/);
  assert.doesNotMatch(guidance,/relay_files/);
 }
 assert.deepEqual(identityReads,['user','soul','user','soul','user','soul']);
 const same=await store.handle(call({action:'read',reference,maxBytes:128}));
 assert.deepEqual(same,first,'Invalid lookups must not change successful archive paging.');
 const continuation=await store.handle(call({action:'read',reference,offset:firstPage.nextOffset,maxBytes:128}));
 assert.equal(continuation.success,true);
 const second=JSON.parse(continuation.contentItems[0].text);
 assert.equal(firstPage.text+second.text,text.slice(0,second.nextOffset));
});

test('archive failures identify metadata, text and integrity checks while keeping original codes',async t=>{
 const {store,reference,metadataPath,textPath,text}=await fixture(t,'🌕'+('unchanged archive '.repeat(100)));
 const metadata=await readFile(metadataPath,'utf8');
 await writeFile(metadataPath,'{invalid json');
 const parse=await store.handle(call({action:'read',reference}));
 assert.equal(parse.code,'CONTEXT_ARCHIVE_UNAVAILABLE');assert.equal(parse.contextDiagnostic.stage,'metadata-parse');assert.equal(parse.contextDiagnostic.reason,'invalid-json');
 await writeFile(metadataPath,JSON.stringify({...JSON.parse(metadata),taskId:'different-task'}));
 const ownership=await store.handle(call({action:'read',reference}));
 assert.equal(ownership.code,'CONTEXT_ARCHIVE_CORRUPT');assert.equal(ownership.contextDiagnostic.reason,'invalid-metadata');
 assert.equal(ownership.contextDiagnostic.metadataChecks.taskMatches,false);assert.equal(ownership.contextDiagnostic.metadataChecks.referenceMatches,true);
 assert.ok(!JSON.stringify(ownership.contextDiagnostic).includes('different-task'));
 await writeFile(metadataPath,metadata);await rm(textPath);
 const absent=await store.handle(call({action:'read',reference}));assert.equal(absent.code,'ENOENT');
 assert.equal(absent.contextDiagnostic.stage,'text-open');assert.equal(absent.contextDiagnostic.ioCode,'ENOENT');
 await writeFile(textPath,text+'x');
 const size=await store.handle(call({action:'read',reference}));assert.equal(size.code,'CONTEXT_ARCHIVE_CORRUPT');
 assert.equal(size.contextDiagnostic.reason,'size-changed');assert.equal(size.contextDiagnostic.actualBytes,size.contextDiagnostic.expectedBytes+1);
 await writeFile(textPath,text.replace('unchanged','different'));
 const digest=await store.handle(call({action:'read',reference}));assert.equal(digest.code,'CONTEXT_ARCHIVE_CORRUPT');
 assert.equal(digest.contextDiagnostic.stage,'text-integrity');assert.equal(digest.contextDiagnostic.reason,'digest-mismatch');
 await writeFile(textPath,text);
 const boundary=await store.handle(call({action:'read',reference,offset:1}));
 assert.equal(boundary.code,'CONTEXT_ARCHIVE_INVALID');assert.equal(boundary.contextDiagnostic.reason,'utf8-boundary');assert.equal(boundary.contextDiagnostic.requestedOffset,1);
 const beyond=await store.handle(call({action:'read',reference,offset:Buffer.byteLength(text)+1}));
 assert.equal(beyond.contextDiagnostic.field,'offset');assert.equal(beyond.contextDiagnostic.reason,'above-maximum');
});
test('closed context arguments retain precise allowed field and validation stage only',async t=>{
 const {store,reference}=await fixture(t);
 const cases=[
  [{action:'read',reference,needle:privateText},'needle','unexpected-field'],
  [{action:'search',reference,needle:privateText,offset:0},'offset','unexpected-field'],
  [{action:'read',reference,[privateText]:1},'other','unexpected-field'],
  [{action:'search',reference},'needle','missing-field'],
  [{action:'search',reference,needle:''},'needle','empty-string'],
  [{action:'search',reference,needle:[privateText]},'needle','invalid-type'],
 ];
 for(const [args,field,reason] of cases){
  const result=await store.handle(call(args));assert.equal(result.code,'CONTEXT_ARCHIVE_INVALID');
  assert.equal(result.contextDiagnostic.field,field);assert.equal(result.contextDiagnostic.reason,reason);
  assert.ok(!JSON.stringify(result.contextDiagnostic).includes(privateText));
 }
 const invalidJson=await store.handle(call('{'+privateText));
 assert.equal(invalidJson.contextDiagnostic.stage,'argument-parse');assert.equal(invalidJson.contextDiagnostic.reason,'invalid-json');
 assert.ok(!JSON.stringify(invalidJson.contextDiagnostic).includes(privateText));
});
test('context projector rejects untrusted fields and cannot infer dispatch from error text',()=>{
 const project=outcomes.projectContextFailureDiagnostic;
 assert.equal(typeof project,'function');
 const projected=project({code:'CONTEXT_ARCHIVE_INVALID',actionDispatched:false,message:privateText,contextDiagnostic:{
  action:'read',stage:'argument-validation',field:'maxBytes',reason:'below-minimum',providedType:'number',numericKind:'finite-integer',
  requestedMaxBytes:-5,archiveReference:foreign,referenceSource:'explicit',referenceFormat:'uuid',referenceExposed:false,exposedCount:0,
  needle:privateText,message:privateText,path:privateText,actualBytes:Infinity,requestedOffset:1e14,
  metadataChecks:{taskMatches:false,taskId:privateText}
 }});
 assert.equal(projected.contextDiagnostic.requestedMaxBytes,-5);assert.deepEqual(projected.contextDiagnostic.metadataChecks,{taskMatches:false});
 assert.equal(Object.hasOwn(projected,'actionDispatched'),false);assert.ok(!JSON.stringify(projected).includes(privateText));
 assert.equal(Object.hasOwn(projected.contextDiagnostic,'actualBytes'),false);assert.equal(Object.hasOwn(projected.contextDiagnostic,'requestedOffset'),false);
 assert.deepEqual(project({code:'BROWSER_VALIDATION',contextDiagnostic:projected.contextDiagnostic}),{});
 assert.deepEqual(project({code:'CONTEXT_ARCHIVE_INVALID',contextDiagnostic:{stage:privateText,reason:privateText,archiveReference:privateText}}),{});
 const hostile={code:'CONTEXT_ARCHIVE_INVALID'};Object.defineProperty(hostile,'contextDiagnostic',{get(){throw new Error(privateText)}});
 assert.doesNotThrow(()=>project(hostile));assert.deepEqual(project(hostile),{});
});
test('context facts survive actual handler, event, archive and saved history without changing failure identity rules',async t=>{
 const {store,reference,dataDir}=await fixture(t);
 const args={action:'read',reference,maxBytes:-5};
 const result=await store.handle(call(args)),original=structuredClone(result);
 const originalKeys=Reflect.ownKeys(result),originalDescriptors=Object.getOwnPropertyDescriptors(result);
 const returned=await store.archiveResult(call(args),result),{failureArchive,...envelope}=returned;
 assert.notStrictEqual(returned,result);
 assert.deepEqual(Reflect.ownKeys(result),originalKeys);
 assert.deepEqual(Object.getOwnPropertyDescriptors(result),originalDescriptors);
 assert.deepEqual(JSON.parse(JSON.stringify(returned)).failureArchive,failureArchive);
 assert.deepEqual(envelope,original,'archive metadata must be the only change to the original diagnostic envelope');
 for(const key of Object.keys(result))assert.strictEqual(returned[key],result[key],key+' must retain its original value or reference');
 assert.deepEqual(result,original,'archiving must not mutate the source failure');
 assert.equal(returned.success,false);assert.equal(returned.code,'CONTEXT_ARCHIVE_INVALID');
 assert.match(failureArchive.reference,/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i);
 const text=result.contentItems.filter(item=>typeof item.text==='string').map(item=>item.text).join('\n');
 assert.deepEqual(failureArchive,{version:1,status:'retained',source:'task-external-context',
  taskId:store.taskId,reference:failureArchive.reference,bytes:Buffer.byteLength(text),contentProjection:'redacted-text-only'});
 const recovered=await store.handle(call({action:'read',reference:failureArchive.reference}));
 assert.equal(recovered.success,true);assert.equal(JSON.parse(recovered.contentItems[0].text).text,text);
 const event={at:'2026-11-28T00:00:00.000Z',nodeId:'agent',runId:'context-failure-run',data:outcomes.toolResultEvent(call(args),returned)};
 assert.deepEqual(event.data.evidence.failureArchive,failureArchive);
 assert.equal(event.data.evidence.contextDiagnostic.field,'maxBytes');
 let history=retainToolFailureHistory(undefined,event);
 const shown=projectToolFailureHistory(history);assert.deepEqual(shown.receipts[0].evidence.contextDiagnostic,result.contextDiagnostic);
 assert.deepEqual(shown.receipts[0].evidence.failureArchive,failureArchive);
 const similar=await store.handle(call({...args,maxBytes:-10}));
 const similarEvent=outcomes.toolResultEvent(call({...args,maxBytes:-10}),similar);
 assert.equal(failureFingerprint({...shown.receipts[0],evidence:similarEvent.evidence}),failureFingerprint(shown.receipts[0]),'numeric sample values must not split one mechanism');
 const missing=await store.handle(call({action:'read',reference:foreign}));
 const different=outcomes.toolResultEvent(call({action:'read',reference:foreign}),missing);
 assert.notEqual(failureFingerprint({...shown.receipts[0],code:different.code,evidence:different.evidence}),failureFingerprint(shown.receipts[0]));
 class Fake extends EventEmitter{runs=new Map();listRuns(){return [...this.runs.values()]}getRun(id){return structuredClone(this.runs.get(id))}}
 const engine=new Fake(),archive=await new ConversationArchive({dataDir,engine}).init();
 try {
 const run={id:'context-failure-run',taskId:'context-failure-run',createdAt:event.at,input:'Test',status:'completed',settled:true,output:'Observed failure',
  workflow:{name:'Chat',nodes:[{id:'agent',type:'agent'}]},nodes:{agent:{status:'completed'}},events:[event],toolFailureHistory:history};
 engine.runs.set(run.id,run);await archive.capture(run);
 const raw=await readFile(path.join(dataDir,'conversations',run.id+'.json'),'utf8');
 const saved=JSON.parse(raw);assert.deepEqual(saved.toolFailureHistory.receipts[0].evidence.contextDiagnostic,result.contextDiagnostic);
 assert.deepEqual(saved.toolFailureHistory.receipts[0].evidence.failureArchive,failureArchive);
 assert.ok(!raw.includes(privateText));assert.ok(!raw.includes('"tool.result"'));
 } finally { await archive.close(); }
});
