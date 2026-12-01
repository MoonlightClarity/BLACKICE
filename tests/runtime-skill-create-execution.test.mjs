import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHarnessServer} from '../server.mjs';
import {createSkillsCatalog} from '../lib/skills-catalog.mjs';
import {createRetrievalToolHandler} from '../lib/retrieval-tools.mjs';
import {readOnlyToolDenial} from '../lib/worker-permissions.mjs';
import {createChatExecutionReview} from '../lib/chat-execution-review.mjs';
import {readRuntimeSkillPages} from '../public/next/workspaces/runtime.mjs';

const decode = result => {
  assert.equal(result.success, true, JSON.stringify(result));
  return JSON.parse(result.contentItems[0].text);
};
const call = (action, values = {}, callId = 'skill-' + action) =>
  ({name:'relay_skills',callId,arguments:{action,...values}});
const graph = sandbox => ({
  name:'Runtime skill creation fixture',
  nodes:[{id:'input',type:'input'}, {id:'agent',type:'agent',name:'Agent',
    model:'fixture-model',sandbox,prompt:'Complete the requested Runtime skill task.'},
    {id:'output',type:'output'}],
  edges:[{source:'input',target:'agent'},{source:'agent',target:'output'}],
  settings:{maxParallel:1,planningMode:'off'},
});
class Runtime extends EventEmitter {
  constructor(execute) { super(); this.execute=execute; this.calls=[]; }
  status() { return {connected:true,authenticated:true,defaultModel:'fixture-model',
    models:[{id:'fixture-model',supportsTools:true}]}; }
  async start() { return this.status(); }
  async close() {}
  async runAgent(options) {
    this.calls.push(options);
    options.onEvent?.({type:'thread',threadId:'runtime-skill-fixture-'+this.calls.length});
    await options.onPromptAccepted?.(options.prompt);
    return this.execute(options);
  }
}
async function application(t, execute) {
  const root=await mkdtemp(path.join(tmpdir(),'blackice-runtime-create-'));
  const dataDir=path.join(root,'data'),cwd=path.join(root,'workspace');
  await mkdir(dataDir,{recursive:true});await mkdir(cwd,{recursive:true});
  const legacyFile=path.join(dataDir,'knowledge.json'),legacy='Retired knowledge is not a skill destination.';
  await writeFile(legacyFile,legacy);
  const runtime=new Runtime(execute),catalogs=[];
  let app,base,cookie;
  const open=async()=>{
    app=await createHarnessServer({runtime,dataDir,defaultCwd:cwd,port:0,remoteAccess:false});
    base=await app.listen();
    cookie=(await fetch(base)).headers.get('set-cookie').split(';')[0];
  };
  t.after(async()=>{
    await app?.close();
    for(const catalog of catalogs)await catalog.close();
    await rm(root,{recursive:true,force:true,maxRetries:12,retryDelay:100});
  });
  await open();
  const request=(route,method='GET',body)=>fetch(new URL(route,base),{
    method,headers:{Cookie:cookie,'Content-Type':'application/json'},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {root,dataDir,cwd,runtime,legacyFile,legacy,
    get app(){return app;}, request,
    catalog(){const catalog=createSkillsCatalog({dataDir});catalogs.push(catalog);return catalog;},
    async reopen(){await app.close();app=undefined;await open();},
    async run(input,sandbox='danger-full-access'){
      const response=await request('/api/runs','POST',{workflow:graph(sandbox),input});
      assert.equal(response.status,201);
      const {id}=await response.json();
      await app.engine.executions.get(id);
      return app.engine.getRun(id);
    },
  };
}

test('native model callback creates an exact Runtime skill discoverable after server reopen', async t => {
  const content='---\r\nname: runtime-fixture\r\ndescription: Capture a reusable Unicode procedure.\r\n---\r\n'
    +'# Runtime Persistence Fixture\r\n\r\nInspect → register → read back. 日本語 · café · 🙂\r\n';
  let created;
  const f=await application(t,async options=>{
    const tool=options.dynamicTools.find(row=>row.name==='relay_skills');
    assert.deepEqual(tool.inputSchema.properties.action.enum,['search','read','create','save']);
    assert.match(options.developerInstructions,/Use create with content.*new Runtime skill/);
    created=decode(await options.onToolCall(call('create',{content},'native-create-fixture'))).entry;
    assert.match(created.id,/^user-[0-9a-f-]{36}$/);
    assert.equal(created.revision,2);assert.equal(created.content,content);
    const found=decode(await options.onToolCall(call('search',{query:'Runtime Persistence Fixture'})));
    assert.deepEqual(found.entries.filter(row=>row.id===created.id).map(row=>row.id),[created.id]);
    assert.deepEqual(decode(await options.onToolCall(call('read',{id:created.id}))).entry,created);
    return {output:'Fixture Runtime skill created and read back.',threadId:'runtime-skill-fixture-1'};
  });
  const cachedCatalog=f.catalog();
  assert.equal((await cachedCatalog.taskMetadata()).some(row=>row.title==='Runtime Persistence Fixture'),false);
  const done=await f.run('Create a reusable Runtime Persistence Fixture skill with the supplied document.');
  assert.equal(done.status,'completed',done.error||done.nodes.agent.error);
  assert.equal(f.runtime.calls.length,1);
  assert.ok(done.events.some(event=>event.data?.type==='knowledge'&&event.data.action==='create'
    &&event.data.status==='completed'&&event.data.id===created.id));
  const metadata=(await cachedCatalog.taskMetadata()).find(row=>row.id===created.id);
  assert.equal(metadata.title,created.title);
  assert.equal(metadata.ownerCreated,true);
  assert.equal(metadata.source,'user');
  const current=await (await f.request('/api/skills?source=user')).json();
  assert.deepEqual(current.entries.map(row=>row.id),[created.id]);
  await f.reopen();
  assert.equal(f.runtime.calls.length,1,'opening Runtime must not start another model');
  assert.deepEqual(await (await f.request('/api/skills/'+created.id)).json(),created);
  const runtimePage=await readRuntimeSkillPages(async(route,method)=>{
    const response=await f.request(route,method);assert.equal(response.status,200);return response.json();
  },{source:'user'});
  assert.deepEqual(runtimePage.entries.map(row=>row.id),[created.id]);
  const reopenedCatalog=f.catalog();
  const freshHandler=createRetrievalToolHandler({cwd:f.cwd,skillsCatalog:reopenedCatalog});
  assert.equal(decode(await freshHandler(call('read',{id:created.id}))).entry.content,content);
  assert.ok((await reopenedCatalog.taskMetadata()).some(row=>row.id===created.id));
  assert.equal(await readFile(f.legacyFile,'utf8'),f.legacy,'legacy knowledge remains untouched');
});

test('read-only native execution advertises lookup only and rejects a stale create before persistence', async t => {
  let rejected;
  const f=await application(t,async options=>{
    assert.equal(options.sandbox,'read-only','the host scope must reach provider execution');
    const tool=options.dynamicTools.find(row=>row.name==='relay_skills');
    assert.deepEqual(tool.inputSchema.properties.action.enum,['search','read']);
    assert.equal(Object.hasOwn(tool.inputSchema.properties,'content'),false);
    assert.doesNotMatch(tool.description,/\bcreate\b|\bsave\b/i);
    assert.doesNotMatch(options.developerInstructions,/Use create with content|Use save with the existing skill ID/);
    rejected=await options.onToolCall(call('create',{content:'# Forbidden read-only skill'},'readonly-stale-create'));
    assert.equal(rejected.success,false);
    assert.ok(['TASK_PLAN_READ_ONLY','RUNTIME_TOOL_ACTION_UNAVAILABLE'].includes(rejected.code),JSON.stringify(rejected));
    return {output:'Stale skill creation was denied.',threadId:'runtime-skill-fixture-1'};
  });
  // Normal workflow input intentionally normalizes legacy sandbox flags. Declare
  // this isolated host scope at dispatch, as the native planning fixtures do.
  const execute=f.app.engine.execute.bind(f.app.engine);
  f.app.engine.execute=(run,controller)=>{
    run.workflow.nodes.find(node=>node.id==='agent').sandbox='read-only';
    return execute(run,controller);
  };
  const done=await f.run('Inspect the Runtime skill catalog.','read-only');
  assert.equal(done.status,'completed',done.error||done.nodes.agent.error);
  assert.equal(f.runtime.calls.length,1);
  assert.deepEqual((await (await f.request('/api/skills?source=user')).json()).entries,[]);
  assert.equal(await readFile(f.legacyFile,'utf8'),f.legacy);
});

test('skill creation remains an effect and a committed-but-interrupted result is reconciled without replay', async t => {
  const root=await mkdtemp(path.join(tmpdir(),'blackice-skill-create-interrupted-'));
  let catalog=createSkillsCatalog({dataDir:root});
  t.after(async()=>{await catalog.close();await rm(root,{recursive:true,force:true,maxRetries:12,retryDelay:100});});
  const content='# Interrupted Runtime Skill\n\nRetain this exact persisted document.';
  const createCall=call('create',{content},'committed-create');
  assert.equal(readOnlyToolDenial(createCall,false).code,'TASK_PLAN_READ_ONLY');
  assert.equal(readOnlyToolDenial(call('search'),false),null);
  const traces=[];
  const review=createChatExecutionReview({input:'Create this Runtime skill.',onTrace:event=>traces.push(event)});
  review.started(createCall);
  assert.ok(traces.some(event=>event.phase==='call-classified'&&event.mayAffect===true),
    'create is a mutation even though search/read in the same tool are observations');
  const abort=new AbortController(),events=[];
  let dispatches=0,committed;
  const handler=createRetrievalToolHandler({cwd:root,signal:abort.signal,onEvent:event=>events.push(event),
    skillsCatalog:{create:async request=>{
      dispatches++;
      committed=await catalog.create(request);
      abort.abort();
      return committed;
    }}});
  await assert.rejects(handler(createCall),error=>{
    assert.equal(error.name,'AbortError');
    assert.notEqual(error.actionDispatched,false,'late cancellation cannot claim the durable create was never dispatched');
    return true;
  });
  assert.equal(dispatches,1);
  assert.equal(events.some(event=>event.status==='completed'),false,'the interrupted return is not reported as delivered success');
  await catalog.close();catalog=createSkillsCatalog({dataDir:root});
  const observer=createRetrievalToolHandler({cwd:root,skillsCatalog:catalog});
  const found=decode(await observer(call('search',{query:'Interrupted Runtime Skill'})));
  assert.deepEqual(found.entries.map(row=>row.id),[committed.id]);
  assert.equal(decode(await observer(call('read',{id:committed.id}))).entry.content,content);
  assert.equal((await catalog.list({source:'user'})).entries.length,1);
  assert.equal(dispatches,1,'reconciliation must not invoke create a second time');
});

test('already-cancelled skill creation reaches no catalog mutation', async () => {
  const abort=new AbortController();abort.abort();
  let dispatches=0;
  const handler=createRetrievalToolHandler({cwd:process.cwd(),signal:abort.signal,
    skillsCatalog:{create:async()=>{dispatches++;throw Error('Must not dispatch');}}});
  await assert.rejects(handler(call('create',{content:'# Cancelled'})),{name:'AbortError'});
  assert.equal(dispatches,0);
});
