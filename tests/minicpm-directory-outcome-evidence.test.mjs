import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {EventEmitter} from 'node:events';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {HarnessEngine} from '../lib/engine.mjs';
import {ProviderRuntime} from '../lib/providers.mjs';
import {createMissionWorkflow} from '../public/mission-model.mjs';

class NoNative extends EventEmitter{
  status(){return {connected:false,authenticated:false,models:[]};}
  async close(){}
  async runAgent(){throw Error('Unexpected native/Codex fallback');}
}
const jsonResponse=(message,tools=false)=>({choices:[{index:0,finish_reason:tools?'tool_calls':'stop',message}],
  usage:{prompt_tokens:85,completion_tokens:30,total_tokens:115}});
const tool=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}});

async function exercise(t,{workerRetrieves=false}={}){
  const root=await mkdtemp(path.join(os.tmpdir(),'blackice-archive-review-'));
  const cwd=path.join(root,'workspace');await mkdir(cwd);
  const marker='MIDDLE_DIAGNOSIS_Q7M2';
  const source=path.join(cwd,'incident.log');
  const lines=Array.from({length:300},(_,i)=>
    String(i).padStart(4,'0')+' '+'z'.repeat(100)+(i===155?' '+marker:''));
  await writeFile(source,lines.join('\n')+'\n');
  const trace={worker:[],reviews:[],source,marker};
  let runtime,engine,server;
  server=http.createServer(async(req,res)=>{
    try{
      res.setHeader('Content-Type','application/json');
      if(req.method==='GET'){res.end(JSON.stringify({data:[{id:'fixture-mini'}]}));return;}
      let raw='';for await(const block of req)raw+=block;
      const body=JSON.parse(raw);
      const prompt=JSON.stringify(body.messages);
      if(prompt.includes('BLACKICE LOCAL OUTCOME REVIEW')){
        trace.reviews.push({invoked:true});
        throw Error('Retired automatic ordinary Chat reviewer was invoked.');
      }
      const stage=trace.worker.length, message=body.messages.at(-1);
      trace.worker.push({stage,tools:body.tools?.map(t=>t.function?.name),lastRole:message?.role,
        deliveries:body.messages.filter(row=>row.role==='tool').map(row=>({toolCallId:row.tool_call_id,text:String(row.content)}))});
      if(stage===0){res.end(JSON.stringify(jsonResponse({role:'assistant',content:null,
        tool_calls:[tool('large-read','relay_workspace',{action:'read',path:source,startLine:1,lineCount:300})]},true)));return;}
      if(workerRetrieves&&stage===1){
        let pointer;
        for(const row of body.messages){
          if(row.role!=='tool')continue;
          try{const value=JSON.parse(row.content);if(value.externalContext)pointer=value;}catch{}
        }
        if(!pointer?.reference)throw Error('Worker did not receive an external context reference');
        res.end(JSON.stringify(jsonResponse({role:'assistant',content:null,
          tool_calls:[tool('search-middle','relay_context_page',{action:'search',reference:pointer.reference,needle:marker})]},true)));return;
      }
      if(workerRetrieves&&stage===2){
        let offset;
        for(const row of body.messages){
          if(row.role!=='tool')continue;
          try{const value=JSON.parse(row.content);
            if(value.matches?.length)offset=value.matches[0].offset;
          }catch{}
        }
        if(!Number.isInteger(offset))throw Error('Search did not return a match position');
        let pointer;
        for(const row of body.messages){
          if(row.role!=='tool')continue;
          try{const value=JSON.parse(row.content);if(value.externalContext)pointer=value;}catch{}
        }
        res.end(JSON.stringify(jsonResponse({role:'assistant',content:null,
          tool_calls:[tool('read-middle','relay_context_page',{action:'read',reference:pointer.reference,offset,maxBytes:512})]},true)));return;
      }
      res.end(JSON.stringify(jsonResponse({role:'assistant',
        content:'The exact incident diagnosis is '+marker+'.'})));
    }catch(error){res.statusCode=500;res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({error:{message:error.message}}));}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await engine?.close();await runtime?.close();
    server.closeAllConnections();if(server.listening)await new Promise(r=>server.close(r));
    await rm(root,{recursive:true,force:true});
  });
  runtime=await new ProviderRuntime({codex:new NoNative(),dataDir:path.join(root,'provider'),
    modelLimitResolver:{enrich:async(_config,models)=>models}}).init();
  await runtime.saveProvider({id:'local_llamacpp',type:'compatible',
    baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',
    models:[{id:'fixture-mini',contextWindowTokens:65536,maxOutputTokens:2048}],maxSteps:workerRetrieves?4:2},
    {preserveDefault:true});
  engine=await new HarnessEngine({runtime,dataDir:path.join(root,'engine'),defaultCwd:cwd,contextPagingEnabled:true,contextPagingPolicy:'eager'}).init();
  const task='Read incident.log and report the exact diagnosis from the middle, supported by actual source evidence.';
  const workflow=createMissionWorkflow({task,model:'local_llamacpp::fixture-mini',
    cwd,id:'chatgpt_mission_'+randomUUID().replaceAll('-',''),planningMode:'off'});
  const run=engine.startRun({workflow,input:{task,cwd,directoryActions:'off',
    chatPlanning:'off',pastChats:'off',directoryMode:'off'}});
  await engine.executions.get(run.id);
  const final=engine.getRun(run.id);
  return {trace,run:final};
}
test('archived source preview preserves retrieval without inventing middle evidence or an automatic assessment',{timeout:30000},async t=>{
  const {trace,run}=await exercise(t);
  assert.equal(trace.reviews.length,0,'Ordinary Chat does not invoke the retired automatic reviewer.');
  assert.equal(trace.worker.length,2,'One source read and one final response use the scripted provider.');
  const delivered=trace.worker[1].deliveries.find(row=>row.toolCallId==='large-read');
  assert.ok(delivered,'The actual archived source result reached the worker.');
  const pointer=JSON.parse(delivered.text);
  assert.ok(pointer.externalContext);
  assert.equal(typeof pointer.reference,'string');
  assert.equal(delivered.text.includes(trace.marker),false,'The bounded source preview contains no uninspected middle diagnosis.');
  assert.equal(run.status,'completed',run.error);
  assert.equal(run.nodes.agent.outcomeAssessment,undefined,'A finished provider turn does not manufacture independent verification of its claim.');
});
test('worker-retrieved exact archive page reaches the provider without automatic outcome review',{timeout:30000},async t=>{
  const {trace,run}=await exercise(t,{workerRetrieves:true});
  assert.equal(trace.reviews.length,0);
  assert.equal(trace.worker.length,4);
  const delivery=trace.worker.at(-1).deliveries.find(row=>row.toolCallId==='read-middle');
  assert.ok(delivery,'The exact archive read must be delivered before the final response.');
  assert.ok(delivery.text.includes(trace.marker),'The worker receives the actual retrieved middle evidence.');
  assert.equal(run.status,'completed',run.error);
  assert.equal(run.nodes.agent.outcomeAssessment,undefined);
});
