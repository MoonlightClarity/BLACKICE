import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createHash} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHarnessServer} from '../server.mjs';

class Runtime extends EventEmitter{
 constructor(){super();this.calls=0;}
 status(){return {connected:true,authenticated:true,defaultModel:'trace-fixture',activeTurns:0};}
 async start(){return this.status();}
 async runAgent(){this.calls++;throw Error('Trace export must not start a model.');}
 async close(){}
}
async function fixture(t){
 const directory=await mkdtemp(path.join(tmpdir(),'blackice-trace-http-')),runtime=new Runtime();
 const app=await createHarnessServer({runtime,port:0,dataDir:path.join(directory,'data'),defaultCwd:path.join(directory,'workspace'),remoteAccess:false});
 t.after(async()=>{await app.close();await rm(directory,{recursive:true,force:true});});
 const url=await app.listen(),home=await fetch(url),cookie=home.headers.get('set-cookie').split(';')[0];
 const runs=new Map([['run-enabled',{id:'run-enabled',taskId:'trace-task',debugTrace:true}],['run-off',{id:'run-off',taskId:'trace-task',debugTrace:false}]]);
 const selected=[],exported=[];
 app.conversations.get=async id=>{selected.push(id);if(!runs.has(id))throw Object.assign(Error('Run not found.'),{status:404});return runs.get(id);};
 const content='Full retained observation\nwith a second line.',sha256=createHash('sha256').update(content).digest('hex');
 const bundle={schema:'blackice.debug-trace.v1',runId:'run-enabled',coverage:{enabled:true,complete:false,gaps:[{reason:'private-input-redacted'}]},records:[{sequence:1,type:'browser.trace',phase:'driver-result',artifactId:'artifact-a'}],artifacts:[{id:'artifact-a',sha256,bytes:Buffer.byteLength(content),type:'text/plain',encoding:'utf8',content}]};
 app.engine.debugTraceExport=async(...args)=>{exported.push(args);return structuredClone(bundle);};
 return {app,runtime,runs,selected,exported,bundle,request:(route,authenticated=true)=>fetch(url+route,{headers:authenticated?{Cookie:cookie}:{}})};
}

test('native debug export downloads portable ordered NDJSON with exact retained artifact bytes',async t=>{
 const f=await fixture(t);
 assert.equal(typeof f.app.engine.debugTraceRunResolver,'function');
 assert.deepEqual(await f.app.engine.debugTraceRunResolver('run-enabled'),f.runs.get('run-enabled'));
 await assert.rejects(f.app.engine.debugTraceRunResolver('missing-run'),{status:404});
 const response=await f.request('/api/runs/run-enabled/debug-trace');
 assert.equal(response.status,200);
 assert.match(response.headers.get('content-type'),/^application\/x-ndjson(?:;|$)/);
 assert.equal(response.headers.get('content-disposition'),'attachment; filename="blackice-debug-trace-run-enabled.jsonl"');
 assert.equal(response.headers.get('cache-control'),'no-store');
 const text=await response.text();assert(text.endsWith('\n'));
 const records=text.trimEnd().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(records.map(x=>x.type),['manifest','event','artifact']);
 assert.equal(records[0].schema,f.bundle.schema);assert.equal(records[0].runId,'run-enabled');
 assert.deepEqual(records[0].coverage,f.bundle.coverage);
 assert.equal(records[0].recordCount,1);assert.equal(records[0].artifactCount,1);
 assert.deepEqual(records[1].record,f.bundle.records[0]);
 assert.deepEqual(records[2].artifact,f.bundle.artifacts[0]);
 assert.equal(createHash('sha256').update(records[2].artifact.content).digest('hex'),records[2].artifact.sha256);
 assert.deepEqual(f.exported,[['run-enabled']]);assert.equal(f.runtime.calls,0);
});

test('debug export requires local authentication and the exact existing enabled run',async t=>{
 const f=await fixture(t);
 assert.equal((await f.request('/api/runs/run-enabled/debug-trace',false)).status,401);
 assert.deepEqual(f.exported,[]);assert.deepEqual(f.selected,[]);
 const unknown=await f.request('/api/runs/missing-run/debug-trace');assert.equal(unknown.status,404);assert.equal(typeof(await unknown.json()).error,'string');
 const off=await f.request('/api/runs/run-off/debug-trace');assert.equal(off.status,409);assert.match((await off.json()).error,/not enabled/i);
 assert.deepEqual(f.exported,[]);
 const traversal=await f.request('/api/runs/%2e%2e%2fprivate/debug-trace');assert.equal(traversal.status,404);
 assert.deepEqual(f.exported,[]);
 const query=await f.request('/api/runs/run-enabled/debug-trace?path=outside%2Fsecret.txt');
 assert.equal(query.status,200);await query.text();assert.deepEqual(f.exported,[['run-enabled']]);assert.equal(f.runtime.calls,0);
});

test('enabled but unavailable or mismatched trace exports return honest JSON errors',async t=>{
 const f=await fixture(t);
 f.app.engine.debugTraceExport=async()=>{throw Object.assign(Error('No retained debug trace is available for this run.'),{status:404});};
 const missing=await f.request('/api/runs/run-enabled/debug-trace');assert.equal(missing.status,404);assert.match((await missing.json()).error,/No retained debug trace/);
 assert.match(missing.headers.get('content-type'),/application\/json/);assert.equal(missing.headers.get('content-disposition'),null);
 f.app.engine.debugTraceExport=async()=>({...f.bundle,runId:'different-run'});
 const mismatch=await f.request('/api/runs/run-enabled/debug-trace');assert.equal(mismatch.status,409);assert.match((await mismatch.json()).error,/matching.*trace|trace.*match/i);
 assert.equal(mismatch.headers.get('content-disposition'),null);assert.equal(f.runtime.calls,0);
});
