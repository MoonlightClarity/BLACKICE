import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHarnessServer } from '../server.mjs';

async function fixture(t,{corrupt=false}={}) {
  const directory=await mkdtemp(path.join(tmpdir(),'blackice-cron-retired-http-'));
  const dataDir=path.join(directory,'data'),cwd=path.join(directory,'workspace');
  await mkdir(dataDir);await mkdir(cwd);
  if(corrupt)await writeFile(path.join(dataDir,'operations.json'),'{ damaged saved schedule history');
  let calls=0;
  class Runtime extends EventEmitter {
    status(){return{connected:true,authenticated:true,defaultModel:'fixture',models:[{model:'fixture'}]};}
    async start(){return this.status();}
    async close(){}
    async runAgent(){calls++;throw Error('Retired schedules must not start a model.');}
  }
  const app=await createHarnessServer({port:0,dataDir,defaultCwd:cwd,runtime:new Runtime()});
  t.after(async()=>{await app.close();await rm(directory,{recursive:true,force:true});});
  const url=await app.listen(),home=await fetch(url),cookie=home.headers.get('set-cookie').split(';',1)[0];
  await home.arrayBuffer();
  const request=async(route,{method='GET',body,authenticated=true}={})=>{
    const response=await fetch(new URL(route,url),{method,headers:{
      ...(authenticated?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    return{status:response.status,data:await response.json()};
  };
  const asset=async route=>{const response=await fetch(new URL(route,url),{headers:{Cookie:cookie}});return{status:response.status,type:response.headers.get('content-type'),text:await response.text()};};
  return{app,dataDir,request,asset,get calls(){return calls;}};
}

test('production has a read-only schedule archive and every retired write path returns an explicit error',async t=>{
  const f=await fixture(t),status=(await f.request('/api/status')).data;
  assert.equal(status.operations.retired,true);
  assert.equal(status.operations.enabled,0);assert.equal(status.operations.running,0);
  const history=await f.request('/api/operations');
  assert.equal(history.status,200);assert.equal(history.data.retired,true);
  assert.deepEqual(history.data.jobs,[]);
  const module=await f.asset('/next/workspaces/schedule-history.mjs');
  assert.equal(module.status,200);assert.match(module.type,/javascript/);
  assert.match(module.text,/export function createScheduleHistoryWorkspace/);
  for(const [method,route] of [
    ['POST','/api/operations/deployments'],['PUT','/api/operations/deployments/saved'],
    ['DELETE','/api/operations/deployments/saved'],['POST','/api/operations/deployments/saved/trigger'],
    ['POST','/api/operations/deployments/saved/rotate'],['GET','/api/operations/deployments/saved/webhook'],
    ['POST','/api/operations/folders'],['POST','/api/operations/schedule-preview'],
    ['POST','/api/operations/pause'],['POST','/api/operations/resume'],
    ['POST','/api/operations/jobs/saved/retry'],['POST','/api/operations/jobs/saved/outbound/retry'],
    ['POST','/api/operations/jobs/saved/acknowledge'],
    ['POST','/hooks/saved'],
  ]){
    const result=await f.request(route,{method,...(method==='GET'?{}:{body:{}}),authenticated:!route.startsWith('/hooks/')});
    assert.equal(result.status,410,method+' '+route+' '+JSON.stringify(result.data));
    assert.equal(result.data.code,'CRONJOBS_RETIRED');
    assert.match(result.data.error,/Goal/i);
  }
  assert.equal(f.calls,0);
  await assert.rejects(readFile(path.join(f.dataDir,'operations.json')),error=>error.code==='ENOENT');
});

test('corrupt saved schedule history stays unchanged and reports an unavailable archive without blocking Goals',async t=>{
  const f=await fixture(t,{corrupt:true});
  const status=await f.request('/api/status');
  assert.equal(status.status,200);assert.equal(status.data.operations.retired,true);
  assert.equal(status.data.operations.healthy,false);
  assert.match(status.data.operations.error,/history/i);
  const history=await f.request('/api/operations');
  assert.equal(history.status,503);assert.equal(history.data.code,'CRON_HISTORY_UNAVAILABLE');
  assert.equal(await readFile(path.join(f.dataDir,'operations.json'),'utf8'),'{ damaged saved schedule history');
  assert.equal(f.calls,0);
});
