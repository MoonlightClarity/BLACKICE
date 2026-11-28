import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {CodexRuntime} from '../lib/codex.mjs';

const cwd=fileURLToPath(new URL('..',import.meta.url));
const fixture=fileURLToPath(new URL('./fixtures/context-app-server.mjs',import.meta.url));
const model={id:'fixture',model:'fixture',contextWindowTokens:272000,runtimeDefaultContextWindowTokens:272000,
  maxContextWindowTokens:872000,effectiveContextWindowPercent:95,contextWindowSource:'runtime-reported',
  defaultReasoningEffort:'high'};
async function nativeFixture(t){
  const client=new CodexRuntime({command:process.execPath,args:[fixture],cwd,
    nativeModelMetadata:{enabled:true,resolve:async rows=>({models:rows.map(row=>({...row,...model})),candidates:[]})},
    requestTimeoutMs:3000,runTimeoutMs:5000});
  t.after(()=>client.close());
  await client.start();
  const wire=[],write=client.child.stdin.write.bind(client.child.stdin);
  client.child.stdin.write=(text,...args)=>{wire.push(JSON.parse(String(text)));return write(text,...args);};
  return {client,wire};
}
function transport(){
  const wire=[];
  const client=Object.create(CodexRuntime.prototype);
  Object.assign(client,{pending:new Map(),nextId:0,requestTimeoutMs:1000,
    child:{killed:false,stdin:{writable:true,write:text=>wire.push(JSON.parse(text))}}});
  return {client,wire};
}
const requestFor=(events,method)=>events.find(event=>event.phase==='request'&&event.nativeMethod===method);
const traceScope=(events,invocationId='fixture-scope')=>({onProviderTrace:event=>events.push(event),invocationId});

test('native default, explicit, extended and reset budgets trace the exact serialized configuration',async t=>{
  const {client,wire}=await nativeFixture(t);
  const scenarios=[
    {name:'default',context:{preset:'model'},expected:undefined},
    {name:'explicit256',context:{preset:'model',compactAtTokens:256},expected:256},
    {name:'extended',context:{preset:'extended'},expected:'positive'},
    {name:'custom',context:{preset:'custom',windowTokens:800000},expected:'positive'}
  ];
  let previous;
  for(const scenario of scenarios){
    const events=[],start=wire.length;
    const result=await client.runAgent({cwd,prompt:'Local native configuration fixture.',context:scenario.context,
      onProviderTrace:event=>events.push(event)});
    const sent=wire.slice(start).find(row=>row.method==='thread/start');
    const captured=requestFor(events,'thread/start');
    assert(captured,'Missing exact native request trace for '+scenario.name);
    assert.equal(captured.requestId,sent.id);
    assert.equal(captured.request.configPresent,Object.hasOwn(sent.params,'config'));
    assert.deepEqual(captured.request.config,sent.params.config);
    assert.equal(Object.hasOwn(captured.request,'developerInstructions'),false);
    if(scenario.expected===undefined)assert.equal(Object.hasOwn(captured.request.config,'model_auto_compact_token_limit'),false);
    else if(scenario.expected==='positive')assert(captured.request.config.model_auto_compact_token_limit>256);
    else assert.equal(captured.request.config.model_auto_compact_token_limit,scenario.expected);
    const ack=events.find(event=>event.phase==='response'&&event.requestId===sent.id);
    assert.equal(ack.result.thread.id,result.threadId);
    assert(events.some(event=>event.phase==='transport-write-returned'&&event.requestId===sent.id));
    assert.equal(JSON.parse(result.output).config.model_auto_compact_token_limit,sent.params.config.model_auto_compact_token_limit);
    previous=result;
  }
  const events=[],start=wire.length;
  await client.runAgent({cwd,prompt:'Reset native fixture defaults.',threadId:previous.threadId,
    context:{preset:'model'},onProviderTrace:event=>events.push(event)});
  const sent=wire.slice(start).find(row=>row.method==='thread/resume');
  const captured=requestFor(events,'thread/resume');
  assert(captured,'Missing native resume configuration trace');
  assert.equal(captured.request.threadId,previous.threadId);
  assert.deepEqual(captured.request.config,sent.params.config);
  assert.equal(captured.request.config.model_context_window,null);
  assert.equal(captured.request.config.model_auto_compact_token_limit,null);
});

test('existing config read traces only acknowledged budget fields and does not add requests',async t=>{
  const {client,wire}=await nativeFixture(t),events=[];
  await client.runAgent({cwd,prompt:'Inspect the local fixture.',onProviderTrace:event=>events.push(event)});
  const reads=wire.filter(row=>row.method==='config/read');
  assert.equal(reads.length,1);
  const requested=requestFor(events,'config/read');
  assert(requested,'The already-performed configuration read must be traceable.');
  assert.equal(requested.requestId,reads[0].id);
  const reply=events.find(event=>event.nativeMethod==='config/read'&&event.phase==='response');
  assert.deepEqual(reply.result.budgetConfiguration.model_auto_compact_token_limit,{present:false});
  assert.equal(reply.result.configurationAvailable,true);

  const local=transport(),selected=[];
  const pending=local.client._request('config/read',{cwd,includeLayers:false},1000,traceScope(selected));
  local.client._receive({id:local.wire[0].id,result:{config:{model_auto_compact_token_limit:256,
    model_context_window:null,api_key:'unrelated-secret',mcp_servers:{private:{env:{TOKEN:'unrelated-secret'}}}},
    origins:{model_auto_compact_token_limit:{path:'fixture.toml',secret:'unrelated-secret'}}}});
  await pending;
  const response=selected.find(event=>event.phase==='response');
  assert(response,'No native configuration acknowledgment was captured.');
  assert.deepEqual(response.result.budgetConfiguration.model_auto_compact_token_limit,{present:true,value:256});
  assert.deepEqual(response.result.budgetConfiguration.model_context_window,{present:true,value:null});
  assert(!JSON.stringify(selected).includes('unrelated-secret'));
  assert(!JSON.stringify(selected).includes('mcp_servers'));
});

test('native request correlation survives concurrent reverse-order replies and preserves absent versus null',async()=>{
  const {client,wire}=transport(),a=[],b=[];
  const first=client._request('thread/start',{cwd,config:{model_auto_compact_token_limit:null}},1000,traceScope(a,'invocation-a'));
  const second=client._request('thread/start',{cwd},1000,traceScope(b,'invocation-b'));
  assert.equal(a.some(e=>e.phase==='response'),false);
  assert.equal(b.some(e=>e.phase==='response'),false);
  client._receive({id:wire[1].id,result:{thread:{id:'thread-b'}}});
  client._receive({id:wire[0].id,result:{thread:{id:'thread-a'}}});
  assert.deepEqual(await first,{thread:{id:'thread-a'}});
  assert.deepEqual(await second,{thread:{id:'thread-b'}});
  assert.equal(requestFor(a,'thread/start')?.request.config.model_auto_compact_token_limit,null);
  assert.equal(requestFor(b,'thread/start')?.request.configPresent,false);
  assert(a.length>0&&b.length>0,'Both caller scopes must receive actual transport evidence.');
  assert(a.every(e=>e.invocationId==='invocation-a'&&e.requestId===wire[0].id));
  assert(b.every(e=>e.invocationId==='invocation-b'&&e.requestId===wire[1].id));
  assert.equal(a.find(e=>e.phase==='response').result.thread.id,'thread-a');
  assert.equal(b.find(e=>e.phase==='response').result.thread.id,'thread-b');
});

test('send failures, provider errors and timeouts remain distinct from acknowledgments',async()=>{
  const sentFailure=transport(),a=[],fault=Object.assign(Error('fixture write failed'),{code:'FIXTURE_WRITE'});
  sentFailure.client.child.stdin.write=()=>{throw fault;};
  await assert.rejects(sentFailure.client._request('thread/start',{config:{}},1000,traceScope(a)),error=>error===fault);
  assert(a.some(e=>e.phase==='send-error'&&e.error.code==='FIXTURE_WRITE'));
  assert(!a.some(e=>e.phase==='transport-write-returned'||e.phase==='response'));

  const rejected=transport(),b=[];
  const request=rejected.client._request('thread/resume',{threadId:'missing'},1000,traceScope(b));
  rejected.client._receive({id:rejected.wire[0].id,error:{code:-32602,message:'Fixture rejected the request.'}});
  await assert.rejects(request,{code:-32602});
  assert(b.some(e=>e.phase==='response-error'&&e.error.code===-32602));
  assert(!b.some(e=>e.phase==='response'));

  const timed=transport(),c=[];
  await assert.rejects(timed.client._request('thread/start',{},15,traceScope(c)),{code:'CODEX_TIMEOUT'});
  assert(c.some(e=>e.phase==='timeout'));
  const before=c.length;
  timed.client._receive({id:timed.wire[0].id,result:{thread:{id:'late'}}});
  assert.equal(c.length,before,'A retired pending request must not acquire a false acknowledgment.');
});

test('trace callback mutation, throws and rejected promises cannot change wire bytes or returned values',async()=>{
  for(const kind of ['absent','mutate','throw','reject']){
    const {client,wire}=transport(),events=[];
    const callback=kind==='absent'?undefined:event=>{
      events.push(structuredClone(event));
      if(kind==='mutate'){
        if(event.request?.config)event.request.config.model_auto_compact_token_limit=999;
        if(event.result?.thread)event.result.thread.id='observer-replaced';
      }
      if(kind==='throw')throw Error('diagnostic observer');
      if(kind==='reject')return Promise.reject(Error('diagnostic observer'));
    };
    const promise=client._request('thread/start',{config:{model_auto_compact_token_limit:256}},1000,
      callback?{onProviderTrace:callback,invocationId:'passive-'+kind}:undefined);
    assert.equal(wire.length,1);
    assert.equal(wire[0].params.config.model_auto_compact_token_limit,256);
    const answer={thread:{id:'actual-provider-thread'}};
    client._receive({id:wire[0].id,result:answer});
    assert.equal(await promise,answer);
    assert.equal(answer.thread.id,'actual-provider-thread');
    if(callback)assert(events.length>=3,'Enabled observers should receive detached request/write/response records.');
    else assert.equal(events.length,0);
  }
  await new Promise(resolve=>setImmediate(resolve));
});

test('persistent manual compaction retains its actual resume configuration with no change to compaction work',async t=>{
  const {client,wire}=await nativeFixture(t);
  const first=await client.runAgent({cwd,prompt:'Prepare a persistent local fixture.'});
  const events=[],start=wire.length;
  await client.compactThread(first.threadId,{context:{preset:'model',compactAtTokens:4096},
    onProviderTrace:event=>events.push(event)});
  const sent=wire.slice(start).find(row=>row.method==='thread/resume');
  assert(requestFor(events,'thread/resume'),'Manual native compaction must retain its real resume configuration.');
  assert.deepEqual(requestFor(events,'thread/resume').request.config,sent.params.config);
  assert.equal(sent.params.config.model_auto_compact_token_limit,4096);
  assert.equal(wire.slice(start).filter(row=>row.method==='thread/compact/start').length,1);
});
