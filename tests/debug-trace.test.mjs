import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {DebugTraceStore,debugTraceMode} from '../lib/debug-trace.mjs';
import {HarnessEngine} from '../lib/engine.mjs';

async function fixture(t,options={}){
  const dataDir=await fs.mkdtemp(path.join(tmpdir(),'blackice-debug-trace-'));
  t.after(()=>fs.rm(dataDir,{recursive:true,force:true}));
  return {dataDir,store:new DebugTraceStore({dataDir,...options})};
}
const run={id:'synthetic-run',taskId:'synthetic-task',debugTrace:true};
const payloadOf=(dump,row)=>row.payloadArtifact
  ?JSON.parse(dump.artifacts.find(a=>a.sha256===row.payloadArtifact.sha256).content)
  :row.payload;

test('debug trace is opt-in, validates Boolean input, and writes nothing when off',async t=>{
  const {dataDir,store}=await fixture(t);
  assert.equal(debugTraceMode(undefined),undefined);
  assert.equal(debugTraceMode(false),false);
  assert.equal(debugTraceMode(true),true);
  assert.throws(()=>debugTraceMode('true'),{code:'DEBUG_TRACE_INVALID'});
  store.record({...run,debugTrace:false},{type:'tool.request',arguments:{value:'off'}});
  await store.flush(run.id);
  assert.deepEqual(await fs.readdir(dataDir),[]);
  assert.equal(store.status(run.id).enabled,false);
});

test('durable trace correlates exact safe boundaries and exports full large safe artifacts after reload',async t=>{
  const {dataDir,store}=await fixture(t,{limits:{inlineBytes:256}});
  const large='Safe observation '.repeat(1000);
  store.record(run,{type:'tool.request',nodeId:'worker-1',callId:'call-1',tool:'relay_browser',arguments:{action:'read',tabId:'tab-1'}});
  store.record(run,{type:'browser.trace',phase:'admitted',layer:'handler',callId:'call-1',tabId:'tab-1',documentId:'document-1',ref:'e17',actionDispatched:false});
  store.record(run,{type:'tool.return',callId:'call-1',tool:'relay_browser',result:{success:true,contentItems:[{type:'inputText',text:large}]}});
  store.record(run,{type:'tool.result.delivered',callId:'call-1',resultTextSha256:'1'.repeat(64),delivery:'admitted'});
  await store.flush(run.id);
  const dump=await new DebugTraceStore({dataDir}).export(run.id);
  assert.equal(dump.schema,'blackice.debug-trace.v1');
  assert.equal(dump.coverage.retained,4);
  assert.equal(dump.coverage.dropped,0);
  assert.equal(dump.coverage.complete,true);
  assert.deepEqual(dump.records.map(r=>r.sequence),[1,2,3,4]);
  assert.ok(dump.records.every(r=>r.callId==='call-1'));
  assert.equal(payloadOf(dump,dump.records[0]).arguments.tabId,'tab-1');
  assert.equal(payloadOf(dump,dump.records[1]).documentId,'document-1');
  assert.equal(payloadOf(dump,dump.records[2]).result.contentItems[0].text,large);
  assert.ok(dump.artifacts.length>0);
  assert.ok(dump.artifacts.every(a=>typeof a.content==='string'&&a.encoding==='utf8'));
  assert.ok(!JSON.stringify(dump).includes(dataDir));
});

test('private input, raw CDP arguments, capability tokens and echoes are opaque while identities survive',async t=>{
  const {store}=await fixture(t);
  const secret='Synthetic-Password-DoNotPersist',receipt='opaque-capability-DoNotPersist';
  store.record(run,{type:'browser.trace',phase:'request',callId:'secret-call',request:{name:'relay_browser',arguments:JSON.stringify({action:'fill',tabId:'tab-2',ref:'e22',text:secret,observationReceipt:receipt})}});
  store.record(run,{type:'browser.trace',phase:'native-input-request',layer:'driver',callId:'secret-call',privateInput:true,params:{objectId:'object-2',arguments:[{value:secret}]},documentId:'doc-2',tabId:'tab-2'});
  store.record(run,{type:'tool.return',callId:'secret-call',result:{success:true,tabId:'tab-2',actionDispatched:true,contentItems:[{type:'inputText',text:'Page echoed '+secret},{type:'inputImage',imageUrl:'data:image/png;base64,'+Buffer.from(secret).toString('base64')}]}});
  store.record(run,{type:'tool.return',callId:'public-call',result:{authorization:'Bearer '+secret,observationReceipt:receipt,url:'https://example.test/?access_token='+secret,contextTokens:42}});
  const dump=await store.export(run.id),encoded=JSON.stringify(dump);
  assert.ok(!encoded.includes(secret));
  assert.ok(!encoded.includes(Buffer.from(secret).toString('base64')));
  assert.ok(!encoded.includes(receipt));
  assert.ok(encoded.includes('tab-2')&&encoded.includes('doc-2')&&encoded.includes('e22'));
  assert.ok(encoded.includes('redacted')&&encoded.includes('fingerprint'));
  assert.equal(payloadOf(dump,dump.records[2]).result.success,true);
  assert.equal(payloadOf(dump,dump.records[2]).result.actionDispatched,true);
  assert.equal(payloadOf(dump,dump.records[3]).result.contextTokens,42);
  assert.ok(dump.coverage.redactions>0);
});

test('quota and write failures are visible and never become execution failures',async t=>{
  const a=await fixture(t,{limits:{maxBytes:180,maxPendingBytes:10000}});
  assert.doesNotThrow(()=>a.store.record(run,{type:'tool.return',result:'x'.repeat(1000)}));
  const capped=await a.store.export(run.id);
  assert.equal(capped.coverage.complete,false);
  assert.equal(capped.coverage.dropped,1);
  assert.equal(capped.coverage.gaps[0].reason,'quota');
  const b=await fixture(t,{io:{appendFile:async()=>{throw Object.assign(Error('secret failure content'),{code:'ENOSPC'});}}});
  assert.doesNotThrow(()=>b.store.record(run,{type:'tool.request',callId:'failed-write'}));
  const failed=await b.store.export(run.id);
  assert.equal(failed.coverage.complete,false);
  assert.equal(failed.coverage.dropped,1);
  assert.equal(failed.coverage.ioErrors,1);
  assert.equal(failed.coverage.lastError.code,'ENOSPC');
  assert.ok(!JSON.stringify(failed).includes('secret failure content'));
});

test('engine records before event compaction, keeps trace host-only, and preserves callback results/errors',async t=>{
  const {dataDir}=await fixture(t);
  const engine=new HarnessEngine({runtime:{},dataDir,defaultCwd:dataDir});
  engine.schedulePersist=()=>{};
  const active={...run,nodes:{agent:{}},events:[],updatedAt:'',directoryDiagnostics:'off'};
  engine.runs.set(active.id,active);
  const raw='Safe full tool evidence '.repeat(3000);
  engine.notify('agent.event',active,'agent',{type:'item',stage:'completed',item:{type:'dynamicToolCall',id:'call-long',tool:'relay_workspace',status:'completed',contentItems:[{type:'inputText',text:raw}]}});
  const response={success:true,contentItems:[{type:'inputText',text:'unchanged'}]};
  const traced=engine.debugToolCallback(active,'agent',async()=>response);
  assert.equal(await traced({id:'call-good',name:'relay_workspace',arguments:{action:'read',path:'safe.txt'}},{}),response);
  const failure=Object.assign(Error('original failure'),{code:'SYNTHETIC_ERROR'});
  await assert.rejects(engine.debugToolCallback(active,'agent',async()=>{throw failure;})({id:'call-bad',name:'relay_workspace',arguments:{}},{}),error=>error===failure);
  const dump=await engine.debugTraceExport(active.id);
  assert.ok(JSON.stringify(dump).includes(raw)||dump.artifacts.some(a=>a.content.includes(raw)));
  assert.ok(!Object.hasOwn(active,'debugTraceRecords'));
  assert.ok(!Object.hasOwn(active,'debugTraceArtifacts'));
  assert.ok(!JSON.stringify(active.events).includes(raw));
  assert.ok(dump.records.some(r=>r.type==='tool.error'&&r.callId==='call-bad'));
  await assert.rejects(engine.debugTraceExport('../outside'),{code:'RUN_NOT_FOUND'});
});

test('wrapped native tool calls and opaque receipt aliases are redacted before dispatch registration',async t=>{
  const {store}=await fixture(t),secret='Wrapped-Private-Input-DoNotPersist',receipt='obs-0123456789-DoNotPersist';
  store.record(run,{type:'agent.event',data:{type:'item',stage:'started',item:{type:'dynamicToolCall',id:'wrapped-call',tool:'relay_browser',arguments:JSON.stringify({action:'fill',tabId:'wrapped-tab',ref:'e31',text:secret})}}});
  store.record(run,{type:'browser.trace',callId:'read-call',phase:'observation-admission',current:{receipt,documentId:'doc-31'},observationReceipt:receipt});
  const dump=await store.export(run.id),encoded=JSON.stringify(dump);
  assert.ok(!encoded.includes(secret),'Wrapped provider input is protected on its first event.');
  assert.ok(!encoded.includes(receipt),'Current receipt aliases are capabilities too.');
  const body=payloadOf(dump,dump.records[1]);
  assert.equal(body.current.receipt.fingerprint,body.observationReceipt.fingerprint,'Aliases of the same capability correlate opaquely.');
  assert.equal(body.current.documentId,'doc-31');
});

test('safe post-input observations and errors survive while typed values and generated credential echoes are scrubbed',async t=>{
  const {store}=await fixture(t),secret='Typed-Password-DoNotPersist',generated='Generated-Password-DoNotPersist';
  store.record(run,{type:'tool.request',callId:'typed',tool:'relay_browser',arguments:{action:'fill',tabId:'tab-4',ref:'e42',text:secret}});
  const safe='Observed safe page evidence. '.repeat(3000);
  store.record(run,{type:'tool.return',callId:'typed',result:{success:false,code:'BROWSER_STALE_TARGET',message:'Target changed after the input; observe the current document.',contentItems:[{type:'inputText',text:safe+' Echo: '+secret}],url:'https://example.test/form',documentId:'doc-4'}});
  store.record(run,{type:'tool.return',callId:'generated',tool:'relay_browser_credentials',action:'generate',
    result:{contentItems:[{type:'inputText',text:JSON.stringify({password:generated,credentialId:'credential-1'})},{type:'inputText',text:'Generated credential echo: '+generated}]}});
  const dump=await store.export(run.id),encoded=JSON.stringify(dump);
  assert.ok(!encoded.includes(secret)&&!encoded.includes(generated));
  const result=payloadOf(dump,dump.records[1]).result;
  assert.ok(typeof result.contentItems[0].text==='string'&&result.contentItems[0].text.startsWith(safe));
  assert.equal(result.message,'Target changed after the input; observe the current document.');
  assert.equal(result.url,'https://example.test/form');
  assert.equal(result.documentId,'doc-4');
  const credential=payloadOf(dump,dump.records[2]).result;
  assert.ok(credential.contentItems[1].text.startsWith('Generated credential echo: '));
});

test('recovery scans durable events without a manifest and reconciles stale byte accounting without duplicate sequence IDs',async t=>{
  const {dataDir,store}=await fixture(t,{limits:{inlineBytes:100}});
  store.record(run,{type:'tool.return',callId:'first',result:'Safe first evidence '.repeat(100)});
  await store.flush(run.id);
  const manifest=path.join(dataDir,'debug-traces',run.id,'manifest.json');
  const oldManifest=await fs.readFile(manifest,'utf8');
  store.record(run,{type:'tool.return',callId:'second',result:'Safe second evidence '.repeat(100)});
  await store.flush(run.id);
  await fs.writeFile(manifest,oldManifest);
  const reopened=new DebugTraceStore({dataDir,limits:{inlineBytes:100}});
  const stale=await reopened.export(run.id);
  assert.deepEqual(stale.records.map(row=>row.sequence),[1,2]);
  assert.ok(stale.coverage.artifactBytes>=stale.artifacts.reduce((sum,a)=>sum+a.bytes,0));
  const actualBytes=(await fs.stat(path.join(dataDir,'debug-traces',run.id,'events.jsonl'))).size;
  assert.equal(stale.coverage.retainedBytes,actualBytes);
  await fs.rm(manifest);
  const recovered=new DebugTraceStore({dataDir,limits:{inlineBytes:100}});
  recovered.record(run,{type:'tool.return',callId:'third',result:'Safe third evidence '.repeat(100)});
  const dump=await recovered.export(run.id);
  assert.deepEqual(dump.records.map(row=>row.sequence),[1,2,3]);
  assert.equal(dump.coverage.complete,false);
  assert.equal(dump.coverage.recoveryMetadataUnavailable,true);
  assert.equal(dump.coverage.dropped,0,'Missing metadata is uncertainty, not invented lost events.');
});

test('modal private input, raw screenshot envelopes and producer omissions have explicit privacy and coverage facts',async t=>{
  const {store}=await fixture(t),secret='Modal-Private-DoNotPersist';
  store.record(run,{type:'browser.trace',method:'Page.captureScreenshot',phase:'native-command-result',callId:'public-image',result:{data:Buffer.from('safe synthetic pixels').toString('base64')}});
  store.record(run,{type:'browser.trace',action:'interaction',privateInput:true,callId:'modal',arguments:{action:'interaction',promptText:secret}});
  store.record(run,{type:'browser.trace',method:'Input.dispatchKeyEvent',privateInput:true,callId:'key',params:{type:'keyDown',unmodifiedText:secret}});
  store.record(run,{type:'browser.trace',method:'Page.captureScreenshot',phase:'native-command-result',privateInput:true,callId:'image',result:{data:Buffer.from(secret).toString('base64')}});
  store.record(run,{type:'direct.execution',stage:'result',callId:'direct-private',privateInput:true,payloadOmitted:'private-browser-input',result:{success:true}});
  store.record(run,{type:'browser.trace',phase:'trace-capture-unavailable',captureUnavailable:true,reason:'payload-not-cloneable'});
  store.record(run,{type:'tool.return',callId:'later-direct-read',result:{text:'Unseen-Direct-Private-Value'}});
  const dump=await store.export(run.id),encoded=JSON.stringify(dump);
  assert.ok(!encoded.includes(secret)&&!encoded.includes(Buffer.from(secret).toString('base64')));
  assert.equal(payloadOf(dump,dump.records[3]).result.data.redacted,true);
  assert.equal(payloadOf(dump,dump.records[3]).result.data.reason,'image-may-contain-private-input');
  assert.equal(dump.coverage.imagesRetained,1);
  assert.equal(dump.coverage.imagesOmitted,1);
  assert.equal(dump.coverage.payloadOmissions,2);
  assert.ok(!encoded.includes('Unseen-Direct-Private-Value'));
  assert.equal(dump.coverage.privacyFallback,'producer-private-values-unavailable');
  assert.equal(dump.coverage.complete,false);
});

test('private values remain protected across in-process child runs and restart without writing a secret dictionary',async t=>{
  const {dataDir,store}=await fixture(t),secret='Prior-Turn-Private-DoNotPersist';
  store.record(run,{type:'tool.request',tool:'relay_browser',callId:'fill',arguments:{action:'fill',tabId:'private-tab',text:secret}});
  await store.flush(run.id);
  const child={id:'child-run',taskId:run.taskId,parentRunId:run.id,debugTrace:true};
  store.record(child,{type:'tool.return',callId:'child-read',result:{text:'Safe child context. Echo: '+secret}});
  const childDump=await store.export(child.id);
  assert.ok(!JSON.stringify(childDump).includes(secret));
  assert.ok(payloadOf(childDump,childDump.records[0]).result.text.startsWith('Safe child context.'));
  const reopened=new DebugTraceStore({dataDir});
  reopened.record({...child,id:'resumed-child',parentRunId:child.id},{type:'tool.return',callId:'reopened-read',result:{text:'Prior private echo: '+secret,imageUrl:'data:image/png;base64,'+Buffer.from(secret).toString('base64')}});
  const dump=await reopened.export('resumed-child');
  assert.ok(!JSON.stringify(dump).includes(secret));
  assert.ok(!JSON.stringify(dump).includes(Buffer.from(secret).toString('base64')));
  assert.equal(dump.coverage.privacyFallback,'recovered-private-values-not-retained');
  assert.equal(dump.coverage.complete,false);
  for(const id of [run.id,child.id,'resumed-child']){
    const manifest=await fs.readFile(path.join(dataDir,'debug-traces',id,'manifest.json'),'utf8');
    assert.ok(!manifest.includes(secret),'The restart marker contains no private value dictionary.');
  }
});

test('partial append failures leave later events recoverable and absent traces are not fabricated exports',async t=>{
  const {dataDir}=await fixture(t);
  let writes=0;
  const store=new DebugTraceStore({dataDir,io:{appendFile:async(file,line,options)=>{
    if(writes++===0){await fs.appendFile(file,'{"partial":',options);throw Object.assign(Error('Synthetic partial write.'),{code:'EIO'});}
    await fs.appendFile(file,line,options);
  }}});
  store.record(run,{type:'tool.request',callId:'lost'});
  store.record(run,{type:'tool.return',callId:'preserved',result:{success:true}});
  const dump=await store.export(run.id);
  assert.equal(dump.coverage.dropped,1);
  assert.equal(dump.coverage.complete,false);
  assert.equal(dump.records.length,1);
  assert.equal(dump.records[0].callId,'preserved');
  await assert.rejects(store.export('never-recorded'),{code:'DEBUG_TRACE_NOT_FOUND'});
});

test('privacy recovery remains conservative when the manifest is missing, corrupt, stale, or untrusted',async t=>{
  for(const mode of ['missing','corrupt','stale','untrusted'])await t.test(mode,async t=>{
    const {dataDir}=await fixture(t);
    const secret='Recovery-Private-'+mode+'-DoNotPersist';
    const io=mode==='missing'?{rename:async()=>{throw Object.assign(Error('Synthetic manifest write failure.'),{code:'EIO'});}}:{};
    const store=new DebugTraceStore({dataDir,io});
    const manifest=path.join(dataDir,'debug-traces',run.id,'manifest.json');
    let staleManifest;
    if(mode==='stale'){
      store.record(run,{type:'tool.return',callId:'earlier-public-read',result:{text:'Earlier public content.'}});
      await store.flush(run.id);staleManifest=await fs.readFile(manifest,'utf8');
    }
    store.record(run,{type:'tool.request',callId:'private-before-restart',tool:'relay_browser',arguments:{action:'fill',tabId:'private-tab',text:secret}});
    await store.flush(run.id);
    if(mode==='missing'){
      assert.equal(store.status(run.id).retained,1,'The append succeeded before the manifest failure.');
      assert.equal(store.status(run.id).ioErrors,1);
      await assert.rejects(fs.readFile(manifest,'utf8'),{code:'ENOENT'});
    }else if(mode==='corrupt')await fs.writeFile(manifest,'{"broken":');
    else if(mode==='stale')await fs.writeFile(manifest,staleManifest);
    else{
      const value=JSON.parse(await fs.readFile(manifest,'utf8'));
      value.runId='different-run';value.coverage.privateInputObserved=false;
      await fs.writeFile(manifest,JSON.stringify(value));
    }
    const reopened=new DebugTraceStore({dataDir});
    reopened.record({id:'earlier-public-run',taskId:run.taskId,debugTrace:true},{type:'tool.return',callId:'public',result:{text:'Public context.'}});
    reopened.record(run,{type:'tool.return',callId:'after-restart',result:{text:'Echo after restart: '+secret,imageUrl:'data:image/png;base64,'+Buffer.from(secret).toString('base64')}});
    await reopened.flush();
    const dump=await reopened.export(run.id),encoded=JSON.stringify(dump),latest=payloadOf(dump,dump.records.at(-1));
    assert.ok(!encoded.includes(secret),'Recovered metadata cannot authorize persisting an unknown private echo.');
    assert.ok(!encoded.includes(Buffer.from(secret).toString('base64')));
    assert.equal(latest.result.text.redacted,true);
    assert.equal(latest.result.imageUrl.redacted,true);
    assert.equal(dump.coverage.privacyFallback,'recovered-private-values-not-retained');
    assert.equal(dump.coverage.privateInputObserved,true);
    assert.equal(dump.coverage.complete,false);
    assert.ok(dump.coverage.imagesOmitted>=1);
  });
});
