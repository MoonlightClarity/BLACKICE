import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assessInitialPrimary, assessQaPrimary, assessNormalExit, assessNormalRestoration,
  awaitHandoffObservation, inspectWindowsBlackice
} from '../lib/qa-single-instance-handoff.mjs';

const exe='C:\\Users\\user\\AppData\\Local\\Programs\\BLACKICE\\BLACKICE.exe';
const profile='C:\\Users\\user\\AppData\\Roaming\\Relay';
const qaExe='C:\\Users\\user\\AppData\\Local\\Temp\\QA\\BLACKICE.exe';
const qaProfile='C:\\Users\\user\\AppData\\Local\\Temp\\QA\\profile';
const process={pid:3456,startedAt:'2026-12-08T14:00:01.000Z',executable:exe,profileDir:profile};
const qa={pid:7890,startedAt:'2026-12-08T14:05:01.000Z',executable:qaExe,profileDir:qaProfile};
const runtime={pid:process.pid,version:'2.40.133',executable:exe,startedAt:'2026-12-08T14:00:01.030Z'};
const window={pid:process.pid,title:'BLACKICE — Workspace'};
const snapshot=(primaries=[process],visibleWindows=[window])=>({primaries,visibleWindows});
const startArgs=s=>({snapshot:s,normalRuntime:runtime,expectedExecutable:exe,expectedProfile:profile,expectedVersion:'2.40.133'});
const restoreArgs=(s,overrides={})=>({
  snapshot:s,normalRuntime:runtime,expectedExecutable:exe,expectedProfile:profile,expectedVersion:'2.40.133',
  sessionReady:true,...overrides
});

test('initial admission requires one exact default-profile process and one visible workspace, never just a PID',()=>{
  const r=assessInitialPrimary(startArgs(snapshot()));
  assert.equal(r.state,'ready');
  assert.deepEqual(r.primary,process);
  for(const seen of [
    snapshot([process],[window,{...window,title:'Extra QA window'}]),
    snapshot([process,qa],[window,{pid:qa.pid,title:'QA'}]),
    snapshot([qa],[{pid:qa.pid,title:'QA'}]),
    snapshot([process],[]),
    snapshot([process],[{pid:99,title:'Unknown'}]),
  ])assert.equal(assessInitialPrimary(startArgs(seen)).state,'unsafe');
  assert.equal(assessInitialPrimary({...startArgs(snapshot()),normalRuntime:{...runtime,pid:99}}).state,'unsafe');
  assert.equal(assessInitialPrimary({...startArgs(snapshot()),normalRuntime:{...runtime,startedAt:'2026-12-08T14:30:00Z'}}).state,'unsafe','recycled PID with old runtime file must be rejected');
});

test('the isolated QA process is exclusive and really headless, not just labeled as a test',()=>{
  const qaRuntime={pid:qa.pid,version:'2.40.135',executable:qaExe,startedAt:qa.startedAt,lifecycle:{mode:'headless'}};
  const args=s=>({snapshot:s,qaRuntime,expectedExecutable:qaExe,expectedProfile:qaProfile,expectedVersion:'2.40.135'});
  assert.equal(assessQaPrimary(args(snapshot([qa],[]))).state,'ready');
  assert.equal(assessQaPrimary(args(snapshot([qa],[{pid:qa.pid,title:'Unwanted harness window'}]))).reason,'qa-window-visible');
  assert.equal(assessQaPrimary(args(snapshot([qa,process],[]))).state,'unsafe');
  assert.equal(assessQaPrimary(args(snapshot([process],[]))).state,'unsafe');
  assert.equal(assessQaPrimary({...args(snapshot([qa],[])),qaRuntime:{...qaRuntime,lifecycle:{mode:'window'}}}).reason,'qa-is-not-headless');
  assert.equal(assessQaPrimary({...args(snapshot([qa],[])),qaRuntime:{...qaRuntime,pid:123}}).state,'waiting');
});

test('shutdown confirms original process absence even if a stale runtime file has not been removed',()=>{
  // Prior failed handoff required missing desktop-runtime.json, which can lag actual exit.
  assert.equal(assessNormalExit({original:process,snapshot:snapshot()}).state,'waiting');
  const after=snapshot([],[]);
  after.normalRuntime=runtime; // stale but not authoritative
  assert.deepEqual(assessNormalExit({original:process,snapshot:after}),{state:'exited',reason:'all-primary-processes-exited'});
  assert.equal(assessNormalExit({original:process,snapshot:snapshot([qa],[])}).state,'unsafe');
  assert.equal(assessNormalExit({original:process,snapshot:snapshot([],[window])}).state,'unsafe');
  assert.equal(assessNormalExit({original:process,snapshot:snapshot([{...process,startedAt:'2026-12-08T14:10:01Z'}],[])}).reason,'original-pid-reused');
});

test('restoration attaches to a recovering normal app rather than launching another copy',()=>{
  assert.equal(assessNormalRestoration(restoreArgs(snapshot([],[]))).state,'launch-once');
  assert.equal(assessNormalRestoration(restoreArgs(snapshot([],[]),{launchRequested:true})).state,'waiting');
  assert.equal(assessNormalRestoration(restoreArgs(snapshot([qa],[]))).state,'unsafe');
  assert.equal(assessNormalRestoration(restoreArgs(snapshot([process,qa],[window]))).state,'unsafe');
  assert.equal(assessNormalRestoration(restoreArgs(snapshot(),{normalRuntime:null})).state,'waiting');
  assert.equal(assessNormalRestoration(restoreArgs(snapshot(),{normalRuntime:{...runtime,pid:99}})).state,'waiting');
  assert.equal(assessNormalRestoration(restoreArgs(snapshot(),{sessionReady:false})).state,'waiting');
  assert.equal(assessNormalRestoration(restoreArgs(snapshot([process],[]))).state,'waiting');
  assert.equal(assessNormalRestoration(restoreArgs(snapshot())).state,'restored');
  assert.equal(assessNormalRestoration(restoreArgs(snapshot([process],[window,{pid:process.pid,title:'QA duplicate'}]))).reason,'multiple-visible-windows');
  assert.equal(assessNormalRestoration(restoreArgs(snapshot([process],[window,{...window,title:'Startup indicator'}]),{normalStartupAgeMs:3000})).state,'waiting');
  assert.equal(assessNormalRestoration(restoreArgs(snapshot([process],[window,{...window,title:'Startup indicator'}]),{normalStartupAgeMs:91000})).state,'unsafe');
  assert.equal(assessNormalRestoration(restoreArgs(snapshot([process],[window,{pid:qa.pid,title:'Unknown'}]),{normalStartupAgeMs:3000})).state,'unsafe');
});

test('a simulated slow startup does not turn a waiting primary into a duplicate process launch',async()=>{
  let current=0,starts=0,polls=0;
  const results=[
    snapshot([],[]), // once only: spawn
    snapshot([],[]),
    snapshot([process],[]),
    snapshot([process],[window]), // runtime still absent
    snapshot([process],[window]),
  ];
  const readyResults=results.map((s,i)=>assessNormalRestoration(restoreArgs(s,{
    normalRuntime:i>=4?runtime:null,
    sessionReady:i>=4,
    launchRequested:starts>0
  })));
  assert.equal(readyResults.at(-1).state,'restored');
  const observed=await awaitHandoffObservation({
    inspect:async()=>results[Math.min(polls++,results.length-1)],
    classify:s=>{
      const index=Math.min(polls-1,results.length-1);
      const result=assessNormalRestoration(restoreArgs(s,{
        normalRuntime:index>=4?runtime:null,sessionReady:index>=4,launchRequested:starts>0
      }));
      if(result.state==='launch-once')starts++;
      return result.state==='launch-once'?{state:'waiting',reason:'spawn dispatched once'}:result;
    },
    readyStates:['restored'],timeoutMs:360000,pollMs:45000,clock:()=>current,
    sleepFn:async ms=>{current+=ms;}
  });
  assert.equal(observed.state,'restored');
  assert.equal(starts,1,'no duplicate launch even while startup takes longer than 70 seconds');
  assert.equal(observed.attempts,5);
});

test('missing, malformed, or ambiguous process observations fail closed; never infer exit on probe errors',async()=>{
  for(const bad of [null,{},snapshot([{pid:1}],[]),snapshot([process,process],[])]){
    assert.throws(()=>assessNormalExit({original:process,snapshot:bad}),{code:/QA_HANDOFF/});
  }
  await assert.rejects(()=>awaitHandoffObservation({
    inspect:async()=>{throw Error('Native inspection unavailable');},
    classify:s=>assessNormalExit({snapshot:s,original:process}),
    readyStates:['exited'],timeoutMs:100,sleepFn:async()=>{}
  }),/Native inspection unavailable/);
  let current=0;
  await assert.rejects(()=>awaitHandoffObservation({
    inspect:async()=>snapshot(),
    classify:s=>assessNormalExit({snapshot:s,original:process}),
    readyStates:['exited'],timeoutMs:120,pollMs:40,
    clock:()=>current,sleepFn:async ms=>{current+=ms;}
  }),{code:'QA_HANDOFF_OBSERVATION_TIMEOUT'});
  await assert.rejects(()=>awaitHandoffObservation({
    inspect:async()=>snapshot([qa],[]),
    classify:s=>assessNormalExit({snapshot:s,original:process}),
    readyStates:['exited'],timeoutMs:120
  }),{code:'QA_HANDOFF_UNSAFE'});
});

test('Windows-native inspection yields no secrets and checks the complete snapshot shape',async()=>{
  const windowsShape={primaries:[process],visibleWindows:[window],observedAt:'2026-12-08T14:00:00Z'};
  let commandCalled=0;
  const result=await inspectWindowsBlackice({
    defaultProfile:profile,platform:'win32',
    execFileImpl:async(executable,args,options)=>{
      commandCalled++;
      assert.match(executable,/powershell\.exe$/i);
      assert.equal(args[3],'-EncodedCommand');
      assert.equal(options.env.BLACKICE_QA_DEFAULT_PROFILE,profile);
      return {stdout:JSON.stringify(windowsShape)};
    }
  });
  assert.equal(result.primaries.length,1);
  assert.equal(commandCalled,1);
});
