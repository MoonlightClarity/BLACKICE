import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { CONTROL_TOOL, CONTROL_INSTRUCTIONS, createControlToolHandler } from '../lib/control-tools.mjs';
import { ChatGPTSchedulesAPI } from '../lib/chatgpt-schedules.mjs';
import { ChatGPTConnector } from '../lib/chatgpt-connector.mjs';

const retiredActions = ['schedule_preview','operations_pause','operations_resume','job_retry','deployment_save','deployment_update','deployment_run'];
const retiredTools = ['blackice_preview_schedule','blackice_edit_schedule','blackice_run_schedule'];
const historyTools = ['blackice_list_schedules','blackice_get_schedule','blackice_list_schedule_results'];
const reader = { id:'history-reader', scopes:['read'] };
const editor = { id:'history-editor', scopes:['read','commands:run'] };
const unpack = result => JSON.parse(result.contentItems.find(item => item.type === 'inputText').text);

function fixture() {
  const calls = [];
  const schedule = {id:'saved-schedule',name:'Saved search',revision:2,input:'Find roles',enabled:false,savedEnabled:true,
    nextAt:null,savedNextAt:123,retired:true,historical:true,executable:false,trigger:{type:'interval',everySeconds:60},
    workflow:{nodes:[{type:'agent',model:'fixture-model'}]}};
  const job = {id:'saved-job',deploymentId:schedule.id,status:'running',historical:true,retired:true,executionActive:false,
    attempts:[{number:1,status:'running',runId:'exact-saved-run'}],
    delivery:{destination:'local-inbox',state:'available',sourceRunId:'exact-saved-run',preview:'Saved local result'}};
  const status = {retired:true,readOnly:true,enabled:0,queued:0,running:0,historical:{enabled:1,running:1}};
  const operations = {retired:true,status:()=>structuredClone(status),list:()=>[structuredClone(schedule)],
    removedDeployments:()=>[],getDeployment:()=>structuredClone(schedule),getJob:()=>structuredClone(job),
    snapshot:()=>({retired:true,readOnly:true,status:structuredClone(status),deployments:[structuredClone(schedule)],jobs:[structuredClone(job)]})};
  for (const name of ['previewSchedule','resume','pause','retryJob','create','update','trigger']) {
    operations[name] = (...args) => {calls.push({name,args}); throw Error('Retired executor must not be reached.');};
  }
  return {operations,calls,api:new ChatGPTSchedulesAPI({operations}),job};
}

test('native tool discovery exposes saved history and directs ongoing work to Goals without cron creation fields', async () => {
  const allowed = CONTROL_TOOL.inputSchema.properties.action.enum;
  for (const action of retiredActions) assert.equal(allowed.includes(action),false,action);
  for (const field of ['deployment','trigger','count','input','idempotencyKey','resumeInbox','reason']) assert.equal(Object.hasOwn(CONTROL_TOOL.inputSchema.properties,field),false,field);
  assert.ok(allowed.includes('operations_list')); assert.ok(allowed.includes('job_get'));
  assert.match(CONTROL_TOOL.description,/read-only history/);
  assert.match(CONTROL_INSTRUCTIONS,/Goal/);
  assert.doesNotMatch(CONTROL_INSTRUCTIONS,/schedule_preview|Deployment limits govern/);
  const f=fixture(),handler=createControlToolHandler({engine:{listWorkflows:()=>[],runtime:{status:()=>({})}},getOperations:()=>f.operations,run:{id:'native-history'},nodeId:'agent'});
  const description=unpack(await handler({name:'relay_control',arguments:{action:'describe'}}));
  assert.equal(Object.hasOwn(description,'deployment'),false);
  assert.match(description.notes.join(' '),/retired.*Goal/);
});

test('all native stale cron actions fail explicitly before any executor or validation side effect', async () => {
  for (const managedBy of [undefined,'operations','goal']) {
    const f=fixture(),handler=createControlToolHandler({engine:{},getOperations:()=>f.operations,run:{id:'stale',metadata:{managedBy}},nodeId:'agent'});
    for (const action of retiredActions) {
      const result=await handler({name:'relay_control',arguments:{action,id:'saved',deployment:{cwd:'nonexistent'},resumeInbox:true}});
      assert.equal(result.success,false);
      const value=unpack(result);assert.equal(value.code,'CRONJOBS_RETIRED',action);
      assert.equal(value.actionDispatched,false);assert.match(value.error,/Goal/);
    }
    const saved=unpack(await handler({name:'relay_control',arguments:{action:'job_get',id:'saved-job'}}));
    assert.equal(saved.status,'running');assert.equal(saved.executionActive,false);
    assert.deepEqual(f.calls,[]);
  }
});

test('connector schedule history keeps saved status and exact run links while removing execution tools', async () => {
  const f=fixture();
  assert.deepEqual(f.api.tools().map(tool=>tool.name),historyTools);
  assert.deepEqual(f.api.tools(editor).map(tool=>tool.name),historyTools);
  for (const tool of f.api.tools()) assert.match(tool.description,/saved|history/i);
  const list=await f.api.call('blackice_list_schedules',{},reader);
  assert.equal(list.scheduler.retired,true);assert.equal(list.schedules[0].savedEnabled,true);
  assert.equal(list.schedules[0].enabled,false);assert.equal(list.schedules[0].executable,false);
  const detail=await f.api.call('blackice_get_schedule',{scheduleId:'saved-schedule'},reader);
  const job=detail.jobHistory.jobs[0];assert.equal(job.status,'running');assert.equal(job.executionActive,false);
  assert.equal(job.attempts[0].runId,'exact-saved-run');
  const results=await f.api.call('blackice_list_schedule_results',{},reader);
  assert.equal(results.retired,true);assert.equal(results.readOnly,true);
  assert.equal(results.results[0].delivery.sourceRunId,'exact-saved-run');
  for (const name of retiredTools) {
    await assert.rejects(f.api.call(name,{},editor),error=>error.code==='CRONJOBS_RETIRED'&&error.status===410&&error.actionDispatched===false);
  }
  await assert.rejects(f.api.call('blackice_run_schedule',{},reader),error=>error.status===403);
  assert.deepEqual(f.calls,[]);
});

class Response {
  headers={};body='';statusCode=0;destroyed=false;
  setHeader(key,value){this.headers[key.toLowerCase()]=value;}
  writeHead(status,headers={}){this.statusCode=status;for(const [key,value] of Object.entries(headers))this.setHeader(key,value);}
  end(value=''){this.body+=value;}
  json(){return JSON.parse(this.body);}
}
async function post(connector,method,params={}) {
  const req=Readable.from([Buffer.from(JSON.stringify({jsonrpc:'2.0',id:'history-request',method,params}))]);
  Object.assign(req,{method:'POST',url:'/mcp/chatgpt',headers:{accept:'application/json, text/event-stream','content-type':'application/json'}});
  const res=new Response();await connector.handle(req,res);return res;
}

test('actual MCP discovery includes history and authenticated stale tool calls return retirement without dispatch',async t=>{
  const f=fixture(),directory=await fs.mkdtemp(path.join(os.tmpdir(),'blackice-cron-retirement-tools-'));
  let client=editor;
  const empty={tools:()=>[],status:async()=>({direct:true,providerTurns:false}),call:async()=>assert.fail('No unrelated tool should execute.'),close:async()=>{}};
  const oauth={setOrigin(){},matches:()=>false,status:()=>({grants:[]}),authenticateRequest:async()=>client,
    challenge:scopes=>'Bearer scope="'+scopes.join(' ')+'"',close:async()=>{}};
  const connector=await new ChatGPTConnector({dataDir:directory,execution:empty,planning:empty,schedules:f.api,oauth,version:'fixture'}).init();
  t.after(async()=>{await connector.close();await fs.rm(directory,{recursive:true,force:true});});
  connector.setOrigin('https://owned.example');await connector.setEnabled(true);
  const discovery=(await post(connector,'tools/list')).json();
  assert.deepEqual(discovery.result.tools.map(tool=>tool.name),historyTools);
  for(const name of retiredTools){
    const response=await post(connector,'tools/call',{name,arguments:{}});
    assert.equal(response.statusCode,200);
    const value=response.json().result;assert.equal(value.isError,true,name);
    assert.match(JSON.stringify(value),/CRONJOBS_RETIRED/);
  }
  client=reader;
  const denied=await post(connector,'tools/call',{name:'blackice_run_schedule',arguments:{}});
  assert.match(JSON.stringify(denied.json()),/commands:run/);
  client=null;
  assert.equal((await post(connector,'tools/call',{name:'blackice_run_schedule',arguments:{}})).statusCode,401);
  assert.deepEqual(f.calls,[]);
});
