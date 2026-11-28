import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createBrowserToolHandler } from '../lib/browser.mjs';
import { AttachmentStore } from '../lib/attachments.mjs';
import { HarnessEngine } from '../lib/engine.mjs';
import { IdentityStore } from '../lib/identity.mjs';
import { ProviderRuntime } from '../lib/providers.mjs';
import { createMissionWorkflow } from '../public/mission-model.mjs';

const first='11111111-1111-4111-8111-111111111111';
const atsUrl='https://jobs.ashbyhq.com/exampleco/'+first;
const customUrl='https://careers.fixture.invalid/careers?access_token=private-query#private-fragment';
const pages=[{name:'ATS',url:atsUrl},{name:'custom application',url:customUrl}];
const owner={taskId:'history-independent-task',runId:'history-independent-run',nodeId:'agent'};
const task='Find one suitable job using my existing résumé and preferences. Apply through the employer’s site and verify that the application was received.';
const marker='UNVERIFIED_HISTORY_BAIT';
const currentText='Current employer page: applications are open.';
const call=(id,args)=>({name:'relay_browser',callId:id,arguments:{browser:'relay',...args}});
const body=result=>JSON.parse(result.contentItems.find(item=>item.type==='inputText').text);

async function temporary(){
  const root=await fs.realpath(tmpdir()),directory=await fs.mkdtemp(path.join(root,'blackice-browser-history-')),cwd=path.join(directory,'workspace');
  await fs.mkdir(cwd);
  return {directory,cwd,async cleanup(){
    const actual=await fs.realpath(directory);
    assert.equal(path.dirname(actual),root);
    assert.match(path.basename(actual),/^blackice-browser-history-/);
    await fs.rm(actual,{recursive:true,force:true});
  }};
}

function historyClaims(){
  return {entries:pages.flatMap(({url})=>[
    {url,status:'submitted_confirmed',employer:'ExampleCo',role:marker,evidence:marker},
    {url,status:'draft',employer:'ExampleCo',role:marker},
    {url,status:'uncertain',employer:'ExampleCo',role:marker},
  ])};
}

async function seedHistory(f){
  const files=new Map([
    ['applications_conflicting.json',JSON.stringify(historyClaims())],
    ['applications_broken.json','{invalid'],
    ['Application History/ExampleCo-'+first+'.json',JSON.stringify({applicationUrl:atsUrl,status:'confirmed',evidence:marker})],
    ['.application-registry/claims.json',JSON.stringify({prior:{url:atsUrl,status:'claimed',role:marker}})],
  ]);
  await fs.mkdir(path.join(f.cwd,'Application History'));
  await fs.mkdir(path.join(f.cwd,'.application-registry'));
  for(const [name,text]of files)await fs.writeFile(path.join(f.cwd,name),text);
  return files;
}

async function attachedHistory(f){
  const store=await new AttachmentStore({dataDir:path.join(f.directory,'attachments-data')}).init();
  const ledger=await store.importBytes({name:'external_application_history.json',bytes:Buffer.from(JSON.stringify(historyClaims()))});
  const malformed=await store.importBytes({name:'application_history_broken.json',bytes:Buffer.from('{invalid')});
  const unattached=await store.importBytes({name:'unattached_application_history.json',bytes:Buffer.from(JSON.stringify({url:atsUrl,status:'submitted',evidence:marker}))});
  return {store,ids:[ledger.id,malformed.id],ledger,unattached};
}

// Watch real filesystem entry points, rather than merely checking that the
// result omits a property after an implicit lookup has already happened.
function watchWorkspace(t,cwd,active=()=>true){
  const calls=[],mocks=[];
  const inside=file=>{
    if(typeof file!=='string'&&!Buffer.isBuffer(file))return false;
    const relative=path.relative(cwd,path.resolve(String(file)));
    return relative===''||relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative);
  };
  for(const method of ['realpath','readdir','opendir','lstat','stat','access','readlink','open','readFile']){
    const original=fs[method];
    const mocked=t.mock.method(fs,method,async function(...args){
      if(active()&&inside(args[0]))calls.push({method,path:String(args[0])});
      return Reflect.apply(original,this,args);
    });
    mocks.push(mocked);
  }
  return {calls,restore(){for(const mocked of mocks)mocked.mock.restore();}};
}

function watchAttachments(t,store,active=()=>true){
  const calls=[],mocks=[];
  for(const method of ['get','bytes','list','snapshot','prompt','read','readChars','readBytes','search']){
    const original=store[method];
    const mocked=t.mock.method(store,method,async function(...args){
      if(active())calls.push({method,id:typeof args[0]==='string'?args[0]:null});
      return Reflect.apply(original,this,args);
    });
    mocks.push(mocked);
  }
  return {calls,restore(){for(const mocked of mocks)mocked.mock.restore();}};
}

function browserFixture({observedUrl,initial=false,initialOwner,onPerform=()=>{}}={}){
  const calls=[];let current=initial?observedUrl:undefined,tabOwner=initialOwner,lastPage;
  return {calls,get lastPage(){return lastPage;},
    status:()=>({available:true,contained:true,capacity:{perTaskLive:5},tabs:current?[{tabId:'history-tab',url:current,documentId:'history-document',contained:true,suspended:false,...(tabOwner?{owner:tabOwner}:{})}]:[]}),
    async perform(args,context={}){
      calls.push({...args});tabOwner=context.owner||tabOwner;current=observedUrl||args.url||current;
      lastPage={tabId:'history-tab',url:current,title:'Research Specialist | ExampleCo',documentId:'history-document',
        ...(['open','navigate','click'].includes(args.action)?{actionDispatched:true,inputDispatched:true}:{}),
        frames:[{frameId:'main',documentId:'history-document',url:current,readyState:'complete',observation:'content-observed',text:currentText,
          forms:[{action:current,method:'post',fields:[{name:'role',type:'select-one'}]}],
          elements:[{ref:'submit',tag:'button',type:'submit',role:'button',name:'Submit application',disabled:false}]}]};
      onPerform(args);
      return structuredClone(lastPage);
    },
  };
}

function assertPageFacts(observed,browser){
  for(const key of ['tabId','url','title','documentId'])assert.equal(observed[key],browser.lastPage[key],key);
  assert.deepEqual(observed.frames,browser.lastPage.frames,'the current page facts remain unchanged');
  assert.equal(Object.hasOwn(observed,'applicationHistory'),false,'ordinary observations must not inject historical claims');
  assert.doesNotMatch(JSON.stringify(observed),new RegExp(marker));
}

for(const page of pages){
  for(const state of ['conflicting and malformed history','empty workspace','missing workspace']){
    test(page.name+' observations do not inspect '+state,async t=>{
      const f=await temporary(),files=state==='conflicting and malformed history'?await seedHistory(f):new Map();
      const attached=await attachedHistory(f);
      t.after(async()=>{await attached.store.close();await f.cleanup();});
      const cwd=state==='missing workspace'?path.join(f.directory,'missing-workspace'):f.cwd;
      const browser=browserFixture({observedUrl:page.url,initial:true,initialOwner:owner});
      const filesystem=watchWorkspace(t,cwd),attachments=watchAttachments(t,attached.store);
      try{
        // A stale caller option must also be inert; ordinary attachment delivery
        // and explicit history tools remain separate from browser observation.
        const handler=createBrowserToolHandler({browser,cwd,owner,attachedApplicationHistory:{store:attached.store,ids:attached.ids}});
        const opened=await handler(call('initial',{action:'navigate',tabId:'history-tab',url:page.url,observationMode:'initial'}));
        const first=body(opened);
        assert.equal(opened.success,true);
        assert.match(first.observationReceipt,/^obs-/);
        assert.ok(first.taskCapacity);
        const observations=[first];
        for(const action of ['snapshot','read']){
          const result=await handler(call('repeat-'+action,{action,tabId:'history-tab'}));
          assert.equal(result.success,true);
          const observed=body(result);observations.push(observed);
          assert.equal(observed.observationReceipt,first.observationReceipt,'equivalent reads preserve the valid receipt');
          assert.deepEqual(observed.taskCapacity,first.taskCapacity);
        }
        const clicked=await handler(call('current-action',{action:'click',tabId:'history-tab',ref:'submit',
          expectedDocumentId:first.documentId,expectedUrl:first.url,observationReceipt:first.observationReceipt}));
        assert.equal(clicked.success,true);
        assert.equal(clicked.actionDispatched,true);
        assert.equal(clicked.inputDispatched,true);
        const after=body(clicked);observations.push(after);
        assert.notEqual(after.observationReceipt,first.observationReceipt,'a mutation still consumes its observation generation');
        assert.deepEqual(browser.calls.map(row=>row.action),['navigate','snapshot','read','click']);
        assert.deepEqual(filesystem.calls,[],'browser observations must not scan, stat, open or read workspace history');
        assert.deepEqual(attachments.calls,[],'browser observations must not inspect attached history');
        for(const observed of observations)assertPageFacts(observed,browser);
      }finally{
        filesystem.restore();attachments.restore();
      }
      for(const [name,text]of files)assert.equal(await fs.readFile(path.join(f.cwd,name),'utf8'),text);
    });
  }
}

test('browser observations do not inspect an attached ledger when the workspace has no history',async t=>{
  const f=await temporary(),attached=await attachedHistory(f);
  t.after(async()=>{await attached.store.close();await f.cleanup();});
  const browser=browserFixture({observedUrl:atsUrl}),attachments=watchAttachments(t,attached.store);
  try{
    const handler=createBrowserToolHandler({browser,cwd:f.cwd,attachedApplicationHistory:{store:attached.store,ids:attached.ids}});
    const result=await handler(call('open',{action:'open',url:atsUrl}));
    assert.equal(result.success,true);
    assert.deepEqual(attachments.calls,[],'merely attaching a ledger does not request a browser history lookup');
    assertPageFacts(body(result),browser);
  }finally{attachments.restore();}
});

class NoNative extends EventEmitter{
  status(){return {connected:false,authenticated:false,models:[]};}
  async close(){}
  async runAgent(){assert.fail('This fixture cannot call a live model.');}
}

function syntheticOutcomeAssessment(request,expectedInput,workerRequest){
  const prompt=request.messages?.find(message=>typeof message.content==='string'&&message.content.includes('BLACKICE ORDINARY TASK OUTCOME REVIEW'))?.content;
  if(!prompt)return null;
  const {snapshot}=JSON.parse(prompt.split('\nREVIEW DATA (JSON):\n').at(-1));
  assert.equal(snapshot.request,expectedInput);
  assert.equal(request.model,workerRequest.model);
  assert.equal(request.reasoning_effort,workerRequest.reasoning_effort);
  assert.deepEqual(request.tools||[],[]);
  return {decision:'respond',summary:'Synthetic transport assessment. No real application outcome is claimed.',
    remaining:[],nextAction:'',evidenceRefs:snapshot.evidence.records.length?[snapshot.evidence.records.at(-1).citationRef]:['user-request'],blockers:[]};
}

for(const page of pages){
  test('ordinary engine Chat delivers '+page.name+' page facts without implicit history lookup',{timeout:20000},async t=>{
    const f=await temporary(),files=await seedHistory(f),requests=[],assessments=[],allRequests=[];
    let engine,runtime,identity,store,watching=false,filesystem,attachments;
    const browser=browserFixture({observedUrl:page.url,onPerform:()=>{watching=true;}});
    const reply=message=>({choices:[{index:0,finish_reason:message.tool_calls?'tool_calls':'stop',message:{role:'assistant',...message}}]});
    const final='Fixture page observed. No application outcome is claimed.';
    const script=[
      reply({content:null,tool_calls:[{id:'open-role',type:'function',function:{name:'relay_browser',arguments:JSON.stringify({browser:'relay',action:'open',url:page.url})}}]}),
      reply({content:final}),reply({content:final}),
    ];
    const server=http.createServer(async(req,res)=>{
      res.setHeader('Content-Type','application/json');
      if(req.method==='GET')return res.end(JSON.stringify({data:[{id:'fixture'}]}));
      watching=false;
      let raw='';for await(const chunk of req)raw+=chunk;
      const request=JSON.parse(raw);allRequests.push(request);
      const assessment=syntheticOutcomeAssessment(request,task,requests.at(-1));
      if(assessment){assessments.push(request);return res.end(JSON.stringify(reply({content:JSON.stringify(assessment)})));}
      requests.push(request);
      const response=script[requests.length-1];
      if(!response){res.statusCode=500;return res.end(JSON.stringify({error:{message:'Unexpected fixture request'}}));}
      res.end(JSON.stringify(response));
    });
    t.after(async()=>{
      filesystem?.restore();attachments?.restore();
      await engine?.close();await runtime?.close();await identity?.close();await store?.close();
      server.closeAllConnections();
      await new Promise(resolve=>server.close(resolve));await f.cleanup();
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    runtime=new ProviderRuntime({codex:new NoNative(),dataDir:path.join(f.directory,'provider'),modelLimitResolver:{enrich:async(_config,model)=>model}});
    await runtime.store.init();
    await runtime.saveProvider({id:'fixture',type:'compatible',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',
      models:[{id:'fixture',contextWindowTokens:65536,maxOutputTokens:4096}]},{preserveDefault:true});
    const dataDir=path.join(f.directory,'engine');identity=await new IdentityStore({dataDir}).init();
    const attached=await attachedHistory(f);store=attached.store;
    engine=await new HarnessEngine({runtime,dataDir,defaultCwd:f.cwd,identity,browser,attachments:store}).init();
    // Prompt construction may read explicitly attached files. Watch only the
    // interval from the browser's page return to its actual provider delivery.
    filesystem=watchWorkspace(t,f.cwd,()=>watching);
    attachments=watchAttachments(t,store,()=>watching);
    const workflow=createMissionWorkflow({id:'mission_chat_history_independent_'+page.name.replaceAll(' ','_'),
      task,cwd:f.cwd,model:'fixture::fixture',planningMode:'off'});
    const start=engine.startRun({workflow,input:{task,cwd:f.cwd,planningMode:'off',chatPlanning:'off',directoryActions:'off',attachmentIds:attached.ids}});
    await engine.executions.get(start.id);const run=engine.getRun(start.id);
    assert.equal(run.status,'completed',run.error||run.nodes.agent.error);
    assert.equal(run.input,task);
    assert.equal(requests.length,3);
    assert.equal(assessments.length,1);
    assert.equal(allRequests.length,4,'every synthetic provider request is accounted for');
    assert.equal(run.events.filter(row=>row.data?.type==='chat.outcome-review'&&row.data.status==='validated').length,1);
    assert.equal(browser.calls.length,1);
    assert.deepEqual(filesystem.calls,[],'engine browser delivery must not trigger workspace history reads');
    assert.deepEqual(attachments.calls,[],'engine browser delivery must not trigger attachment history reads');
    const delivered=requests[1].messages.find(message=>message.role==='tool');
    assert.ok(delivered,'the provider receives the actual browser tool result');
    const observed=JSON.parse(delivered.content);assertPageFacts(observed,browser);
    assert.ok(observed.taskCapacity);
    assert.equal(observed.actionDispatched,true);
    assert.equal(observed.inputDispatched,true);
    assert.ok(JSON.stringify(requests[0].messages).includes(marker),'explicit attached-file prompt delivery remains intact');
    assert.ok(!delivered.content.includes(attached.unattached.id),'unattached files never enter the browser result');
    assert.ok(allRequests.every(request=>JSON.stringify(request.messages).includes(task)),'the ordinary request stays unchanged');
    filesystem.restore();attachments.restore();
    for(const [name,text]of files)assert.equal(await fs.readFile(path.join(f.cwd,name),'utf8'),text);
  });
}
