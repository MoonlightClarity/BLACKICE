import test from 'node:test';
import assert from 'node:assert/strict';
import {runExclusiveQaHandoff} from '../lib/qa-handoff-controller.mjs';

const normalExecutable='C:\\Apps\\BLACKICE\\BLACKICE.exe';
const qaExecutable='C:\\Build\\QA\\BLACKICE.exe';
const normalProfile='C:\\Users\\test\\AppData\\Roaming\\Relay';
const qaProfile='C:\\Users\\test\\AppData\\Local\\Temp\\qa-profile';
const first={pid:1001,startedAt:'2026-12-08T15:00:00Z',executable:normalExecutable,profileDir:normalProfile};
const replacement={...first,pid:1002,startedAt:'2026-12-08T15:04:00Z'};
const qa={pid:2002,startedAt:'2026-12-08T15:02:00Z',executable:qaExecutable,profileDir:qaProfile};
const runtime=p=>({pid:p.pid,startedAt:p.startedAt,executable:p.executable,version:p===qa?'2.40.135':'2.40.133',lifecycle:{mode:p===qa?'headless':'window'}});
const window=p=>({pid:p.pid,title:'BLACKICE — Workspace'});

function scenario(options={}){
 let status='normal',time=0,polls=0,startQaCalls=0,startNormalCalls=0,quitCalls=0,stopQaCalls=0,qaReadyChecks=0,restoreProbeFailures=0,afterStopProbeFailures=0;
 const records=[];
 let restoring=false,realNormal=first,quitElapsed=0;
 const snapshot=()=>{
  polls++;
  if(status==='quit-pending' && (options.quitObservations??2)<=polls-2)status='empty';
  if(status==='restoring' && time>=(options.restoreReadyAt??0))status='restored';
  const primary=status==='normal'||status==='quit-pending'?first:status==='restored'?replacement:status==='qa'?qa:null;
  let visibleWindows=primary&&primary!==qa?[window(primary)]:[];
  if(options.extraWindows && status==='normal')visibleWindows.push(window(primary));
  if(options.qaWindow && status==='qa')visibleWindows=[window(qa)];
  return {primaries:primary?[primary]:[],visibleWindows};
 };
 return {
  records,
  counts:()=>({startQaCalls,startNormalCalls,quitCalls,stopQaCalls,polls,time,status}),
  config:{
   normalExecutable,normalProfile,normalVersion:'2.40.133',qaExecutable,qaProfile,qaVersion:'2.40.135',
   inspect:async()=>{
    if(status==='empty'&&stopQaCalls>0&&afterStopProbeFailures<(options.afterStopProbeFailures||0)){
      afterStopProbeFailures++;
      throw Object.assign(new Error('Transient QA stop native inspection failure'),{code:'QA_HANDOFF_INSPECTION_UNAVAILABLE'});
    }
    if((status==='restoring'||status==='restored')&&restoreProbeFailures<(options.restoreProbeFailures||0)){
      restoreProbeFailures++;
      throw Object.assign(new Error('Transient Win32 process observation failure'),{code:'QA_HANDOFF_INSPECTION_UNAVAILABLE'});
    }
    return snapshot();
   },
   readNormalRuntime:async()=>status==='restored'?runtime(replacement):runtime(first), // deliberately stale during exit
   readQaRuntime:async()=>status==='qa'?runtime(qa):null,
   normalReady:async()=>status==='normal'||status==='quit-pending'||status==='restored',
   qaReady:async()=>status==='qa'&&++qaReadyChecks>(options.qaReadyDelay??0),
   requestNormalQuit:async()=>{quitCalls++;if(!options.quitVeto)status='quit-pending';},
   startQa:async()=>{startQaCalls++;status='qa';},
   runQaTask:async({assertExclusiveQa})=>{await assertExclusiveQa();return {success:true,receipts:['QA-A','QA-B']};},
   stopQa:async()=>{stopQaCalls++;if(!options.qaStopVeto)status='empty';},
   startNormal:async()=>{startNormalCalls++;status='restoring';restoring=true;},
   record:async record=>{records.push(record);if(options.recordFails && record.event===options.recordFails)throw Error('Failed to persist record');},
   exitBudgetMs:options.exitBudgetMs??100000,
   qaStartupBudgetMs:100000,restoreBudgetMs:options.restoreBudgetMs??200000,
   clock:()=>time,sleepFn:async ms=>{time+=ms;}
  }
 };
}

test('QA can never reuse the normal profile, executable, or a nonlocal path',async()=>{
 const x=scenario();
 for(const replacement of [
  {qaProfile:normalProfile},{qaExecutable:normalExecutable},
  {normalProfile:'relative/profile'},{qaProfile:'\\\\remote\\share\\qa'}
 ]){
  await assert.rejects(runExclusiveQaHandoff({...x.config,...replacement}),{code:'QA_HANDOFF_CONFIG'});
 }
 assert.equal(x.counts().quitCalls,0);
 assert.equal(x.counts().startQaCalls,0);
});

test('the controller sequences quit, exclusive QA and exactly one normal restoration',async()=>{
 const x=scenario();
 const result=await runExclusiveQaHandoff(x.config);
 assert.equal(result.success,true,JSON.stringify(result));
 assert.equal(result.normalRestored,true);
 assert.equal(result.normalLaunchCount,1);
 assert.deepEqual(result.answer.receipts,['QA-A','QA-B']);
 assert.deepEqual(x.counts().startQaCalls,1);
 assert.deepEqual(x.counts().quitCalls,1);
 assert.deepEqual(x.counts().stopQaCalls,1);
 assert.deepEqual(x.records.map(x=>x.event),[
  'normal_preflight_verified','normal_quit_requested','normal_exited',
  'qa_launch_requested','qa_exclusive_ready','qa_task_settled',
  'qa_stop_requested','qa_stopped','normal_restart_requested_once','normal_restored'
 ]);
});

test('QA startup waits for the authenticated session rather than aborting after first runtime file',async()=>{
 const x=scenario({qaReadyDelay:4});
 const result=await runExclusiveQaHandoff(x.config);
 assert.equal(result.success,true,JSON.stringify(result));
 assert.equal(x.counts().startQaCalls,1);
});

test('a stale runtime file does not prevent QA once the old process has truly exited',async()=>{
 const x=scenario({quitObservations:9});
 const result=await runExclusiveQaHandoff(x.config);
 assert.equal(result.success,true,JSON.stringify(result));
 assert.equal(x.counts().startQaCalls,1);
 assert.ok(x.counts().time>8000);
});

test('a vetoed quit runs no QA and reattaches to the already-running normal window',async()=>{
 const x=scenario({quitVeto:true,exitBudgetMs:7200});
 const result=await runExclusiveQaHandoff(x.config);
 assert.equal(result.success,false);
 assert.equal(result.mainError.code,'QA_HANDOFF_OBSERVATION_TIMEOUT');
 assert.equal(result.normalRestored,true);
 assert.equal(result.normalLaunchCount,0);
 assert.equal(x.counts().startQaCalls,0);
 assert.equal(x.counts().startNormalCalls,0);
});

test('transient native inspection after QA shutdown retries without a second stop or restoration launch',async()=>{
 const x=scenario({afterStopProbeFailures:3});
 const result=await runExclusiveQaHandoff(x.config);
 assert.equal(result.success,true,JSON.stringify(result));
 assert.equal(x.counts().stopQaCalls,1);
 assert.equal(x.counts().startNormalCalls,1);
 assert.equal(x.records.filter(row=>row.event==='qa_stop_probe_retry').length,1);
});

test('transient native restoration probes retry without launching a duplicate normal app',async()=>{
 const x=scenario({restoreProbeFailures:3});
 const result=await runExclusiveQaHandoff(x.config);
 assert.equal(result.success,true,JSON.stringify(result));
 assert.equal(x.counts().startNormalCalls,1);
 assert.equal(x.records.filter(r=>r.event==='normal_restore_probe_retry').length,3);
});

test('persistently unavailable native restoration probes fail closed without another normal launch',async()=>{
 const x=scenario({restoreProbeFailures:15});
 const result=await runExclusiveQaHandoff(x.config);
 assert.equal(result.success,false);
 assert.equal(result.cleanupError.code,'QA_HANDOFF_RESTORE_PROBE_UNAVAILABLE');
 assert.equal(x.counts().startNormalCalls,1);
});

test('slow normal startup is observed without opening repeated windows or processes',async()=>{
 const x=scenario({restoreReadyAt:120000,restoreBudgetMs:260000});
 const result=await runExclusiveQaHandoff(x.config);
 assert.equal(result.success,true,JSON.stringify(result));
 assert.ok(x.counts().time>=120000);
 assert.equal(x.counts().startNormalCalls,1);
});

test('more than one visible workspace blocks the first side effect',async()=>{
 const x=scenario({extraWindows:true});
 const result=await runExclusiveQaHandoff(x.config);
 assert.equal(result.success,false);
 assert.equal(result.mainError.code,'QA_HANDOFF_PRECHECK_FAILED');
 assert.equal(x.counts().quitCalls,0);
 assert.equal(x.counts().startQaCalls,0);
 assert.equal(result.normalRestored,false,'no change was made to the normal app');
});

test('an accidentally visible QA window is detected and cleaned up before restoring normal',async()=>{
 const x=scenario({qaWindow:true});
 const result=await runExclusiveQaHandoff(x.config);
 assert.equal(result.success,false);
 assert.equal(result.mainError.code,'QA_HANDOFF_UNSAFE');
 assert.equal(result.normalRestored,true,'normal app restored after the visible QA was shut down');
 assert.equal(x.counts().stopQaCalls,1);
 assert.equal(x.counts().startNormalCalls,1);
});

test('if the disposable app cannot be stopped, never launch the normal app on top of it',async()=>{
 const x=scenario({qaStopVeto:true});
 const result=await runExclusiveQaHandoff(x.config);
 assert.equal(result.success,false);
 assert.equal(result.cleanupError.code,'QA_HANDOFF_OBSERVATION_TIMEOUT','a still-running QA process must fail closed without restoring the normal app');
 assert.equal(x.counts().startNormalCalls,0);
 assert.equal(result.normalRestored,false);
});

test('failed journal durability blocks quit and any QA launch',async()=>{
 const x=scenario({recordFails:'normal_preflight_verified'});
 const result=await runExclusiveQaHandoff(x.config);
 assert.equal(result.success,false);
 assert.equal(x.counts().quitCalls,0);
 assert.equal(x.counts().startQaCalls,0);
 assert.equal(result.normalRestored,false);
});
