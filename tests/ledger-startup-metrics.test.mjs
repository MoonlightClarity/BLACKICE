import test from 'node:test';import assert from 'node:assert/strict';import {promises as fs} from 'node:fs';import os from 'node:os';import path from 'node:path';import {DirectExecutionJobs} from '../lib/direct-execution-jobs.mjs';import {DiagnosticsStore} from '../lib/diagnostics.mjs';
async function fixture(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'sqlite-metrics-')),stores=[];t.after(async()=>{for(const s of stores)await s.close();await fs.rm(dir,{recursive:true,force:true});});return {dir,make:options=>{const s=new DirectExecutionJobs({dataDir:dir,...options});stores.push(s);return s;}};}
const input={ownerId:'PRIVATE_OWNER',requestId:'private-request',tool:'tool',arguments:{path:'PRIVATE_PATH'},requiredScopes:[],client:{id:'PRIVATE_OWNER',scopes:[]},mutating:false};
test('real SQLite startup metrics persist without receipt details or invented scan counters',async t=>{
 const {dir,make}=await fixture(t),a=make();await a.admit(input);await a.close();const events=[],b=make({onStartupDiagnostics:e=>events.push(e)});await b.init();assert.equal(events.length,1);const event=events[0];assert.equal(event.storage,'sqlite');assert.equal(event.recovered,1);assert.equal(event.historicalPayloadsRead,0);assert.equal(event.outcome,'ready');assert.ok(Number.isSafeInteger(event.durationMs));assert.doesNotMatch(JSON.stringify(event),/PRIVATE_|private-request/);
 const d=new DiagnosticsStore({dataDir:dir,version:'test'});t.after(()=>d.close());assert.equal(await d.record({...event,path:'PRIVATE_PATH',extra:'PRIVATE_TEXT'}),true);assert.doesNotMatch(JSON.stringify(d.events),/PRIVATE_/);assert.equal(d.events[0].storage,'sqlite');assert.equal(await d.record({...event,durationMs:NaN}),false);assert.equal(await d.record({...event,storage:'PRIVATE_PATH'}),false);
});
test('damaged pending payload is isolated with visible receipt failure and redacted ready metrics',async t=>{
 const {make}=await fixture(t),a=make(),job=(await a.admit(input)).job;
 const original=a.db.prepare('SELECT metadata FROM jobs WHERE id=?').get(job.id).metadata;
 a.db.prepare('UPDATE payloads SET body=? WHERE id=?').run('PRIVATE_INVALID_JSON',job.id);await a.close();
 const events=[],b=make({onStartupDiagnostics:e=>events.push(e)});await b.init();
 assert.equal(b.startup.phase,'ready');assert.equal(events.length,1);
 assert.equal(events[0].outcome,'ready');assert.equal(events[0].recovered,1);assert.equal(events[0].historicalPayloadsRead,0);
 assert.equal(events[0].storage,'sqlite');assert.ok(Number.isSafeInteger(events[0].durationMs)&&events[0].durationMs>=0);
 assert.doesNotMatch(JSON.stringify(events),/PRIVATE_|private-request/);
 const listed=await b.listMetadata({ownerId:input.ownerId});assert.equal(listed.total,1);
 const summary=listed.jobs[0];assert.equal(summary.id,job.id);assert.equal(summary.status,'interrupted');
 assert.equal(summary.error.code,'DIRECT_JOB_RECEIPT_DAMAGED');assert.deepEqual(summary.effects,{possible:true,confirmed:false});
 await assert.rejects(b.get(job.id),{code:'DIRECT_JOB_STORAGE',invalidReceiptPayload:true});
 assert.equal(b.db.prepare('SELECT body FROM payloads WHERE id=?').get(job.id).body,'PRIVATE_INVALID_JSON');
 assert.equal(b.db.prepare('SELECT metadata FROM damaged_job_metadata WHERE id=?').get(job.id).metadata,original);
});
test('unrecoverable pending receipt index emits bounded failure without leaking its content',async t=>{
 const {make}=await fixture(t),a=make(),job=(await a.admit(input)).job;
 a.db.prepare('UPDATE payloads SET body=? WHERE id=?').run('PRIVATE_INVALID_JSON',job.id);
 const index=JSON.parse(a.db.prepare('SELECT metadata FROM jobs WHERE id=?').get(job.id).metadata);
 a.db.prepare('UPDATE jobs SET metadata=? WHERE id=?').run(JSON.stringify({...index,revision:'PRIVATE_INVALID_REVISION'}),job.id);
 await a.close();const events=[],b=make({onStartupDiagnostics:e=>events.push(e)});
 await assert.rejects(b.init(),{code:'DIRECT_JOB_STORAGE'});
 assert.equal(b.startup.phase,'failed');assert.equal(events.length,1);assert.equal(events[0].outcome,'failed');
 assert.equal(events[0].recovered,0);assert.equal(events[0].historicalPayloadsRead,0);assert.equal(events[0].storage,'sqlite');
 assert.ok(Number.isSafeInteger(events[0].durationMs)&&events[0].durationMs>=0);
 assert.doesNotMatch(JSON.stringify(events),/PRIVATE_|private-request/);
});
test('throwing and rejected diagnostics cannot change readiness or trigger unhandled rejection',async t=>{
 const {make}=await fixture(t);for(const callback of [()=>{throw Error('PRIVATE_SYNC');},async()=>{throw Error('PRIVATE_ASYNC');}]){const s=make({onStartupDiagnostics:callback});await s.init();await new Promise(r=>setImmediate(r));assert.equal(s.startup.phase,'ready');await s.close();}
});
