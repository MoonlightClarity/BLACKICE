import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {promises as fs} from 'node:fs';
import {
  runQaWatchdogService,recordQaControllerFinish
} from '../lib/qa-handoff-watchdog-service.mjs';
import {
  appendWatchdogJournal,claimWatchdogEffect
} from '../lib/qa-handoff-watchdog.mjs';

const normalExe='C:\\Apps\\BLACKICE\\BLACKICE.exe';
const qaExe='C:\\Builds\\QA\\BLACKICE.exe';
const normalProfile='C:\\Users\\qa\\AppData\\Roaming\\Relay';
const qaProfile='C:\\Builds\\QA\\profile';
const normal={pid:1001,executable:normalExe,profileDir:normalProfile,startedAt:'2026-12-08T19:00:00Z'};
const qa={pid:2002,executable:qaExe,profileDir:qaProfile,startedAt:'2026-12-08T19:03:00Z'};
const snapshot=scene=>({primaries:scene==='qa'?[qa]:scene==='normal'?[normal]:scene==='duplicate'?[normal,qa]:[],
 visibleWindows:scene==='normal'?[{pid:normal.pid,title:'BLACKICE — Workspace'}]:[]});
const runtime={pid:normal.pid,version:'2.40.133',startedAt:normal.startedAt,executable:normalExe};
async function fixture(t,{initial='qa',ownerAliveUntil=0,armed=true}={}){
 const runDir=await fs.mkdtemp(path.join(os.tmpdir(),'blackice-qa-watchdog-run-'));
 t.after(()=>fs.rm(runDir,{recursive:true,force:true}));
 const config={version:1,runId:'watchdog-test-run-00001',runDir,controllerPid:4509,
  controllerStartedAt:'2026-12-08T19:00:00Z',createdAt:'2026-12-08T19:00:00Z',
  normalExecutable:normalExe,normalProfile,normalVersion:'2.40.133',
  qaExecutable:qaExe,qaProfile,qaVersion:'2.40.135'};
 if(armed)await appendWatchdogJournal(runDir,{event:'normal_quit_requested'});
 let scene=initial,checks=0,time=Date.now(),quit=0,forced=0,launch=0;
 const observers=[];
 const options={config,
  inspect:async()=>{const s=snapshot(scene);observers.push(s);return s;},
  readNormalRuntime:async()=>scene==='normal'?runtime:null,
  normalReady:async()=>scene==='normal',
  controllerAlive:async()=>++checks<=ownerAliveUntil,
  stopQa:async primary=>{assert.deepEqual(primary,qa);quit++;scene='empty';},
  forceStopQa:async primary=>{assert.deepEqual(primary,qa);forced++;scene='empty';},
  startNormal:async()=>{launch++;scene='normal';},
  clock:()=>time,sleepFn:async ms=>{time+=ms;},
  pollMs:30,recoveryBudgetMs:220000,onProgress:async()=>{}
 };
 return {options,config,observers,counts:()=>({scene,checks,time,quit,forced,launch}),setScene:value=>{scene=value;}};
}
test('independent recovery stops orphaned QA and restores the normal app exactly once',async t=>{
 const f=await fixture(t,{ownerAliveUntil:2});
 const r=await runQaWatchdogService(f.options);
 assert.equal(r.state,'recovered',JSON.stringify(r));
 assert.equal(f.counts().quit,1);
 assert.equal(f.counts().launch,1);
 assert.equal(f.counts().forced,0);
 assert.equal(r.lostController,true);
 assert.equal(JSON.parse(await fs.readFile(path.join(f.config.runDir,'watchdog-result.json'),'utf8')).state,'recovered');
});
test('crash before the durable quit phase never triggers any process effects',async t=>{
 const f=await fixture(t,{initial:'empty',armed:false});
 const r=await runQaWatchdogService(f.options);
 assert.equal(r.state,'no-effects');
 assert.equal(f.counts().launch,0);
 assert.equal(f.counts().quit,0);
});
test('an already healthy normal workspace is recognized without creating another window',async t=>{
 const f=await fixture(t,{initial:'normal'});
 const r=await runQaWatchdogService(f.options);
 assert.equal(r.state,'recovered');
 assert.equal(f.counts().launch,0);
});
test('completed controller is reverified and watchdog exits without reopening BLACKICE or waiting for HTTP',async t=>{
 const f=await fixture(t,{initial:'normal',ownerAliveUntil:100});
 await appendWatchdogJournal(f.config.runDir,{
   event:'normal_restored',pid:normal.pid,startedAt:normal.startedAt
 });
 await recordQaControllerFinish({config:f.config,state:'success',normalRestored:true});
 let readinessCalled=0;
 const result=await runQaWatchdogService({...f.options,
   normalReady:async()=>{readinessCalled++;throw Error('Slow HTTP session must not hold completed recovery.');}
 });
 assert.equal(result.state,'recovered',JSON.stringify(result));
 assert.equal(result.reason,'controller-finished-and-normal-native-identity-reverified');
 assert.equal(readinessCalled,0);
 assert.equal(f.counts().launch,0);
 assert.equal(f.counts().quit,0);
 assert.equal(result.lostController,false);
 assert.equal(JSON.parse(await fs.readFile(path.join(f.config.runDir,'watchdog-result.json'),'utf8')).state,'recovered');
});
test('forged completed controller with mismatched process creation time never claims recovery or launches',async t=>{
 const f=await fixture(t,{initial:'normal',ownerAliveUntil:100});
 await appendWatchdogJournal(f.config.runDir,{
   event:'normal_restored',pid:normal.pid,startedAt:'2026-12-08T12:00:00Z'
 });
 await recordQaControllerFinish({config:f.config,state:'success',normalRestored:true});
 const result=await runQaWatchdogService(f.options);
 assert.equal(result.state,'blocked');
 assert.equal(result.reason,'completed-controller-normal-identity-not-verified');
 assert.equal(f.counts().launch,0);
 assert.equal(f.counts().quit,0);
});

test('a second primary process fails closed with no stop, launch, or forced termination',async t=>{
 const f=await fixture(t,{initial:'duplicate'});
 const r=await runQaWatchdogService(f.options);
 assert.equal(r.state,'blocked');
 assert.equal(r.reason,'multiple-blackice-primaries');
 assert.equal(f.counts().launch,0);
 assert.equal(f.counts().quit,0);
});
test('a reserved normal launch never repeats after an uncertain crash',async t=>{
 const f=await fixture(t,{initial:'empty'});
 await claimWatchdogEffect(f.config.runDir,'launch-normal',{note:'claimed by original runner before crash'});
 const r=await runQaWatchdogService({...f.options,recoveryBudgetMs:130,pollMs:50});
 assert.equal(r.state,'blocked');
 assert.equal(f.counts().launch,0);
});
test('an earlier graceful stop claim permits exact forced termination only after its grace interval',async t=>{
 const f=await fixture(t,{initial:'qa'});
 const full=path.join(f.config.runDir,'claim-stop-qa.json');
 await fs.writeFile(full,JSON.stringify({name:'stop-qa',at:new Date(Date.now()-38000).toISOString()}));
 const r=await runQaWatchdogService(f.options);
 assert.equal(r.state,'recovered');
 assert.equal(f.counts().forced,1);
 assert.equal(f.counts().quit,0);
 assert.equal(f.counts().launch,1);
});
test('unreadable native inspection never becomes permission to start a second process',async t=>{
 const f=await fixture(t,{initial:'empty'});
 let probe=0;
 const r=await runQaWatchdogService({...f.options,inspect:async()=>{probe++;throw Error('probe unavailable');}});
 assert.equal(r.state,'blocked');
 assert.equal(f.counts().launch,0);
 assert.equal(probe,5);
});
test('final controller marker is durably stored for later reconciliation',async t=>{
 const f=await fixture(t,{initial:'normal'});
 await recordQaControllerFinish({config:f.config,state:'success',normalRestored:true});
 const marker=JSON.parse(await fs.readFile(path.join(f.config.runDir,'controller-finished.json'),'utf8'));
 assert.equal(marker.runId,f.config.runId);
 assert.equal(marker.normalRestored,true);
});
