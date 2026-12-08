import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {appendWatchdogJournal} from '../lib/qa-handoff-watchdog.mjs';

const workerFile=fileURLToPath(new URL('./fixtures/qa-watchdog-sim-worker.mjs',import.meta.url));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const exists=async file=>fs.access(file).then(()=>true,()=>false);
async function until(fn,timeoutMs=14000){
 const start=Date.now();
 while(Date.now()-start<timeoutMs){const x=await fn();if(x)return x;await wait(80);}
 throw Error('Timed out waiting for independent watchdog receipt.');
}
async function testScenario(t,{mode,armed=true}){
 const runDir=await fs.mkdtemp(path.join(os.tmpdir(),'blackice-external-watchdog-'));
 const controller=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});
 await new Promise((resolve,reject)=>{controller.once('spawn',resolve);controller.once('error',reject);});
 const config={
  version:1,runId:'external-qa-recovery-'+mode,runDir,controllerPid:controller.pid,
  controllerStartedAt:'2026-12-08T19:00:00Z',createdAt:new Date().toISOString(),
  normalExecutable:'C:\\Sim\\Normal\\BLACKICE.exe',normalProfile:'C:\\Sim\\Normal\\profile',normalVersion:'2.40.133',
  qaExecutable:'C:\\Sim\\QA\\BLACKICE.exe',qaProfile:'C:\\Sim\\QA\\profile',qaVersion:'2.40.135'
 };
 await fs.writeFile(path.join(runDir,'watchdog-config.json'),JSON.stringify(config));
 await fs.writeFile(path.join(runDir,'sim-scene.json'),JSON.stringify({mode,qaStops:0,normalStarts:0}));
 if(armed)await appendWatchdogJournal(runDir,{event:'normal_quit_requested'});
 const worker=spawn(process.execPath,[workerFile,
  path.join(runDir,'watchdog-config.json')],{stdio:['ignore','pipe','pipe'],windowsHide:true});
 let stdout='',stderr='';
 worker.stdout.setEncoding('utf8');worker.stdout.on('data',s=>stdout+=s);
 worker.stderr.setEncoding('utf8');worker.stderr.on('data',s=>stderr+=s);
 t.after(async()=>{
  try{controller.kill();}catch{}
  try{worker.kill();}catch{}
  await wait(120);
  await fs.rm(runDir,{force:true,recursive:true}).catch(()=>{});
 });
 await until(()=>exists(path.join(runDir,'watchdog-ready.json')));
 assert.equal((JSON.parse(await fs.readFile(path.join(runDir,'sim-scene.json'),'utf8'))).mode,mode,
  'independent watchdog must not modify the QA session while controller is alive');
 controller.kill();
 const output=await until(async()=>{
  if(!await exists(path.join(runDir,'watchdog-result.json')))return null;
  return JSON.parse(await fs.readFile(path.join(runDir,'watchdog-result.json'),'utf8'));
 });
 const state=JSON.parse(await fs.readFile(path.join(runDir,'sim-scene.json'),'utf8'));
 return {output,state,stdout,stderr};
}
test('a separate watchdog survives parent termination, stops orphaned QA and launches one replacement', {timeout:28000},async t=>{
 const {output,state,stderr}=await testScenario(t,{mode:'qa'});
 assert.equal(output.state,'recovered',stderr);
 assert.equal(state.mode,'normal');
 assert.equal(state.qaStops,1);
 assert.equal(state.normalStarts,1);
});
test('an independent watchdog rejects multiple primaries after controller crashes',{timeout:28000},async t=>{
 const {output,state,stderr}=await testScenario(t,{mode:'duplicate'});
 assert.equal(output.state,'blocked',stderr);
 assert.equal(state.mode,'duplicate');
 assert.equal(state.normalStarts,0);
 assert.equal(state.qaStops,0);
});
test('a controller crash before durable quit authorization causes zero recovery effects',{timeout:28000},async t=>{
 const {output,state,stderr}=await testScenario(t,{mode:'empty',armed:false});
 assert.equal(output.state,'no-effects',stderr);
 assert.equal(state.mode,'empty');
 assert.equal(state.normalStarts,0);
});
