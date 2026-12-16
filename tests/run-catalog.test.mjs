import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHarnessServer } from '../server.mjs';
import { projectRunCatalogEntry } from '../lib/run-catalog.mjs';

class Runtime extends EventEmitter {
  constructor(){super();this.closed=false;}
  status(){return{connected:true,authenticated:true,defaultModel:'fixture-model',models:[{model:'fixture-model'}]};}
  async start(){return this.status();}
  async runAgent(){return{output:'Fixture result.',threadId:'fixture-thread'};}
  async close(){this.closed=true;}
}
class NoDesktop extends EventEmitter {status(){return{available:false,enabled:false};}async setEnabled(){return this.status();}}
const graph=()=>({id:'run-catalog',name:'Catalog task',nodes:[{id:'input',type:'input'},{id:'agent',type:'agent',name:'Agent',prompt:'Answer.',model:'fixture-model'},{id:'output',type:'output'}],edges:[{source:'input',target:'agent'},{source:'agent',target:'output'}],settings:{maxParallel:1,planningMode:'off'}});
const waitFor=async(check,label='condition')=>{const deadline=Date.now()+5000;while(Date.now()<deadline){const value=check();if(value)return value;await new Promise(resolve=>setTimeout(resolve,5));}assert.fail(label+' did not settle');};
async function application(t){
  const directory=await mkdtemp(path.join(tmpdir(),'relay-run-catalog-')),dataDir=path.join(directory,'data'),cwd=path.join(directory,'workspace');
  const app=await createHarnessServer({port:0,dataDir,defaultCwd:cwd,runtime:new Runtime(),desktop:new NoDesktop()});
  t.after(async()=>{await app.close();await rm(directory,{recursive:true,force:true});});
  const url=await app.listen(),home=await fetch(url),cookie=home.headers.get('set-cookie').split(';',1)[0];await home.arrayBuffer();
  const request=async(route)=>{const response=await fetch(new URL(route,url),{headers:{Cookie:cookie}});return{status:response.status,data:await response.json()};};
  return{app,request};
}

test('the catalog keeps what the renderer reads and drops the heavy books',()=>{
  const run={id:'run-one',status:'completed',settled:true,taskId:'task-one',input:'Do the thing',output:'Done.',
    events:[{type:'delta'}],goalObservedTargets:[{id:'goal-target'}],goalEvidence:[{id:'evidence'}],goalRouteEvidence:[{id:'route'}],
    toolContinuity:{records:[{id:'tool'}]},turnMachineTrace:{local:true},
    nodes:{agent:{status:'completed',output:'Done.',threadId:'thread-one',toolSummary:{completed:1},
      instructionAudit:{sections:[{text:'x'.repeat(4096)}]}}},
    workflow:{id:'flow',nodes:[{id:'agent',name:'Agent'}]},taskState:{taskId:'task-one',revision:2},
    toolFailureHistory:{version:1,total:0,receipts:[]},progress:{total:1,completed:1}};
  const entry=projectRunCatalogEntry(run);
  assert.equal(entry.events,undefined);
  assert.equal(entry.goalObservedTargets,undefined);
  assert.equal(entry.goalEvidence,undefined);
  assert.equal(entry.goalRouteEvidence,undefined);
  assert.equal(entry.toolContinuity,undefined);
  assert.equal(entry.turnMachineTrace,undefined);
  assert.equal(entry.nodes.agent.instructionAudit,undefined);
  assert.equal(entry.id,'run-one');
  assert.equal(entry.status,'completed');
  assert.equal(entry.settled,true);
  assert.equal(entry.taskId,'task-one');
  assert.equal(entry.input,'Do the thing');
  assert.equal(entry.output,'Done.');
  assert.equal(entry.nodes.agent.status,'completed');
  assert.equal(entry.nodes.agent.threadId,'thread-one');
  assert.equal(entry.nodes.agent.toolSummary.completed,1);
  assert.equal(entry.workflow.id,'flow');
  assert.equal(entry.taskState.revision,2);
  assert.equal(entry.toolFailureHistory.total,0);
  // The saved turn itself is never changed by a catalog projection.
  assert.equal(run.events.length,1);
  assert.ok(run.nodes.agent.instructionAudit);
  assert.ok(run.toolContinuity);
});

test('the engine catalog never reads a saved turn history or its captured instructions',async t=>{
  const {app}=await application(t);
  const run={id:'catalog-run',status:'completed',settled:true,taskId:'catalog-task',input:'Task',output:'Result',
    workflow:{id:'flow',nodes:[{id:'agent',name:'Agent'}]},nodes:{}};
  Object.defineProperty(run,'events',{get(){throw Error('The catalog read a full event history.');}});
  Object.defineProperty(run,'goalObservedTargets',{get(){throw Error('The catalog read the goal book.');}});
  Object.defineProperty(run,'toolContinuity',{get(){throw Error('The catalog read the tool book.');}});
  const node={status:'completed',output:'Result'};
  Object.defineProperty(node,'instructionAudit',{get(){throw Error('The catalog read captured instructions.');}});
  run.nodes={agent:node};
  app.engine.runs.set(run.id,run);
  const catalog=app.engine.runCatalog();
  const entry=catalog.find(item=>item.id===run.id);
  assert.ok(entry);
  assert.equal(entry.nodes.agent.status,'completed');
  assert.equal(entry.nodes.agent.instructionAudit,undefined);
  assert.equal(entry.events,undefined);
  app.engine.runs.delete(run.id);
});

test('the HTTP catalog is bounded and the full turn read is unchanged',async t=>{
  const {app,request}=await application(t);
  const started=app.engine.startRun({workflow:graph(),input:'Answer the catalog question.'});
  await waitFor(()=>app.engine.getRun(started.id).settled,'settled run');
  const full=await request('/api/runs');
  assert.equal(full.status,200);
  assert.ok(Array.isArray(full.data));
  const fullEntry=full.data.find(item=>item.id===started.id);
  assert.ok(Array.isArray(fullEntry.events));
  assert.ok(fullEntry.nodes.agent);
  const catalog=await request('/api/runs?catalog=1');
  assert.equal(catalog.status,200);
  assert.ok(Array.isArray(catalog.data));
  const catalogEntry=catalog.data.find(item=>item.id===started.id);
  assert.equal(catalogEntry.events,undefined);
  assert.equal(catalogEntry.nodes.agent.instructionAudit,undefined);
  assert.equal(catalogEntry.id,started.id);
  assert.equal(catalogEntry.status,'completed');
  assert.ok(catalogEntry.nodes.agent.output);

  // A turn with a very large event history must not become a large catalog.
  const heavy={id:'heavy-run',status:'completed',settled:true,input:'Heavy',output:'Done',
    workflow:{id:'flow',nodes:[{id:'agent',name:'Agent'}]},nodes:{agent:{status:'completed',output:'Done'}},
    events:Array.from({length:6000},(_,index)=>({at:index,text:'x'.repeat(1000)}))};
  app.engine.runs.set(heavy.id,heavy);
  const bounded=await request('/api/runs?catalog=1');
  const fullHeavy=await request('/api/runs');
  const boundedBytes=Buffer.byteLength(JSON.stringify(bounded.data));
  const fullBytes=Buffer.byteLength(JSON.stringify(fullHeavy.data));
  assert.ok(fullBytes>4*1024*1024,'the full read still carries the event history');
  assert.ok(boundedBytes<256*1024,'the catalog must stay small: '+boundedBytes);
  app.engine.runs.delete(heavy.id);
});
