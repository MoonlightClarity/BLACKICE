import {
  assessInitialPrimary,assessNormalExit,assessQaPrimary,
  assessNormalRestoration,awaitHandoffObservation
} from './qa-single-instance-handoff.mjs';
import path from 'node:path';

const fail=(code,message)=>Object.assign(new Error(message),{code});
const basic=(f,name)=>{if(typeof f!=='function')throw fail('QA_HANDOFF_CONFIG','Missing function '+name);return f;};

/** An opt-in, dependency-injected QA lifecycle coordinator. It has no
 * automatic process launching, file mutations or profile creation of its own.
 * The caller owns the exact executable/profile admission and durable reports.
 * Each effect is preceded by a persisted record through record().
 *
 * This controller is not an external crash watchdog: an executable acceptance
 * harness must still provide one before tests that stop a user profile.
 */
export async function runExclusiveQaHandoff(options={}){
  const {
    normalExecutable,normalProfile,normalVersion,
    qaExecutable,qaProfile,qaVersion,
    inspect,readNormalRuntime,readQaRuntime,
    normalReady,qaReady,
    requestNormalQuit,startQa,runQaTask,stopQa,startNormal,
    record=async()=>{},clock=()=>Date.now(),
    sleepFn=ms=>new Promise(resolve=>setTimeout(resolve,ms)),
    exitBudgetMs=300000,qaStartupBudgetMs=360000,restoreBudgetMs=360000
  }=options;
  for(const [name,fn] of Object.entries({
    inspect,readNormalRuntime,readQaRuntime,normalReady,qaReady,
    requestNormalQuit,startQa,runQaTask,stopQa,startNormal,record,clock,sleepFn
  }))basic(fn,name);
  if(![normalExecutable,normalProfile,normalVersion,qaExecutable,qaProfile,qaVersion].every(x=>typeof x==='string'&&x.trim()))
    throw fail('QA_HANDOFF_CONFIG','Both executable, profile and version identities are required.');
  const validLocal=p=>path.win32.isAbsolute(p)&&!p.startsWith('\\\\');
  if(![normalExecutable,normalProfile,qaExecutable,qaProfile].every(validLocal)||
      path.win32.normalize(normalExecutable).toLowerCase()===path.win32.normalize(qaExecutable).toLowerCase()||
      path.win32.normalize(normalProfile).toLowerCase()===path.win32.normalize(qaProfile).toLowerCase())
    throw fail('QA_HANDOFF_CONFIG','Use distinct normal and QA executables and separate absolute local profiles.');
  const journal=[],emit=async(event,data={})=>{
    const receipt={event,...data};
    await record(receipt); // failure blocks side effects; the caller owns durability
    journal.push(receipt);
  };
  const observeNormal=async()=>{
    const snapshot=await inspect(),normalRuntime=await readNormalRuntime();
    return {snapshot,normalRuntime};
  };
  const observeQa=async()=>{
    const snapshot=await inspect(),qaRuntime=await readQaRuntime();
    return {snapshot,qaRuntime};
  };
  let original=null,qaDispatched=false,qaPrimary=null,normalQuitRequested=false;
  let normalRestartDispatched=false,restored=false,answer=null,mainError=null,cleanupError=null;
  const waitOptions={clock,sleepFn,pollMs:1800};
  const assertExclusiveQa=async({requireSession=true}={})=>{
    const o=await observeQa();
    const result=assessQaPrimary({
      ...o,expectedExecutable:qaExecutable,expectedProfile:qaProfile,expectedVersion:qaVersion
    });
    if(result.state!=='ready')throw fail('QA_HANDOFF_EXCLUSIVITY_LOST','QA no longer has an exclusive, headless desktop slot ('+result.reason+').');
    if(requireSession&&!await qaReady())throw fail('QA_HANDOFF_SESSION_LOST','The QA local session is not ready.');
    return result.primary;
  };
  try{
    const preflight=await observeNormal();
    const initial=assessInitialPrimary({
      ...preflight,expectedExecutable:normalExecutable,expectedProfile:normalProfile,expectedVersion:normalVersion
    });
    if(initial.state!=='ready')throw fail('QA_HANDOFF_PRECHECK_FAILED','Normal process or window preflight failed: '+initial.reason);
    if(!await normalReady({phase:'preflight',requireIdle:true}))throw fail('QA_HANDOFF_PRECHECK_FAILED','Normal BLACKICE is not idle and ready.');
    original=initial.primary;
    await emit('normal_preflight_verified',{pid:original.pid,startedAt:original.startedAt});
    // A fresh observation immediately precedes the quit effect.
    const fresh=await observeNormal();
    if(assessInitialPrimary({
      ...fresh,expectedExecutable:normalExecutable,expectedProfile:normalProfile,expectedVersion:normalVersion
    }).state!=='ready')throw fail('QA_HANDOFF_CHANGED','Normal instance changed after preflight.');
    await emit('normal_quit_requested',{pid:original.pid});
    normalQuitRequested=true;
    await requestNormalQuit(original);
    const exit=await awaitHandoffObservation({
      inspect, classify:snapshot=>assessNormalExit({snapshot,original}),
      readyStates:['exited'],timeoutMs:exitBudgetMs,...waitOptions
    });
    await emit('normal_exited',{observations:exit.attempts});
    // Two independent observations of an empty desktop slot protect the race
    // between last poll and the actual QA launch.
    const finalExit=assessNormalExit({snapshot:await inspect(),original});
    if(finalExit.state!=='exited')throw fail('QA_HANDOFF_RACE','A BLACKICE process or window reappeared before the QA launch.');
    await emit('qa_launch_requested',{version:qaVersion});
    qaDispatched=true;
    await startQa();
    const started=await awaitHandoffObservation({
      inspect:async()=>({...await observeQa(),sessionReady:await qaReady().catch(()=>false)}),
      classify:({snapshot,qaRuntime,sessionReady})=>{
        const state=assessQaPrimary({snapshot,qaRuntime,expectedExecutable:qaExecutable,expectedProfile:qaProfile,expectedVersion:qaVersion});
        return state.state==='ready'&&!sessionReady?{state:'waiting',reason:'qa-local-session-not-ready'}:state;
      },
      readyStates:['ready'],timeoutMs:qaStartupBudgetMs,...waitOptions
    });
    qaPrimary=started.primary;
    if(!await qaReady())throw fail('QA_HANDOFF_QA_NOT_READY','The isolated app is not authenticated and ready.');
    await emit('qa_exclusive_ready',{pid:qaPrimary.pid,startedAt:qaPrimary.startedAt});
    answer=await runQaTask({assertExclusiveQa,qaPrimary});
    await assertExclusiveQa();
    await emit('qa_task_settled',{success:answer?.success===true});
  }catch(error){
    mainError=error;
    try{await emit('qa_handoff_error',{code:error.code||'QA_HANDOFF_FAILED',message:String(error.message||error).slice(0,500)});}
    catch(recordError){mainError=fail('QA_HANDOFF_REPORT_FAILED','Could not persist the failure record: '+recordError.message);}
  }finally{
    try{
      if(qaDispatched){
        await emit('qa_stop_requested',{pid:qaPrimary?.pid??null});
        await stopQa({qaPrimary,inspect,readQaRuntime});
        // Brief Win32 probe failures after Electron shutdown are not proof of
        // QA process absence. Retry observations, never any stop or launch.
        await awaitHandoffObservation({
          inspect:async()=>{
            try{return await inspect();}
            catch(error){return {inspectionError:error.code||'INSPECTION_FAILED'};}
          },
          classify:snapshot=>{
            if(snapshot?.inspectionError)return {state:'waiting',reason:'qa-stop-inspection-unavailable'};
            if(!Array.isArray(snapshot?.primaries)||!Array.isArray(snapshot?.visibleWindows))
              return {state:'waiting',reason:'qa-stop-inspection-invalid'};
            if(snapshot.primaries.some(p=>typeof p.executable==='string'&&path.win32.normalize(p.executable).toLowerCase()===path.win32.normalize(qaExecutable).toLowerCase()))
              return {state:'waiting',reason:'qa-primary-still-running'};
            return {state:'qa-absent',reason:'no-qa-primary-observed'};
          },
          readyStates:['qa-absent'],timeoutMs:45000,pollMs:1600,clock,sleepFn,
          onPoll:state=>state.state==='waiting'&&state.attempts%5===1?
            emit('qa_stop_probe_retry',{attempt:state.attempts,reason:state.reason}):undefined
        });
        await emit('qa_stopped',{pid:qaPrimary?.pid??null});
      }
      if(normalQuitRequested){
        const end=clock()+restoreBudgetMs;
        let consecutiveProbeFailures=0;
        while(clock()<=end){
          let o;
          try{
            o=await observeNormal();
            consecutiveProbeFailures=0;
          }catch(error){
            // Temporary native probe failures during Electron startup cannot
            // be interpreted as permission to launch another process.
            consecutiveProbeFailures++;
            await emit('normal_restore_probe_retry',{attempt:consecutiveProbeFailures,code:error.code||'INSPECTION_FAILED'});
            if(consecutiveProbeFailures>=12)throw fail('QA_HANDOFF_RESTORE_PROBE_UNAVAILABLE','Normal recovery could not be independently inspected after repeated attempts.');
            if(clock()>=end)break;
            await sleepFn(Math.min(1800,Math.max(1,end-clock())));
            continue;
          }
          let sessionReady=false;
          if(o.snapshot.primaries.length===1&&o.normalRuntime?.pid===o.snapshot.primaries[0].pid){
            try{sessionReady=await normalReady({phase:'restoration',requireIdle:false});}catch{sessionReady=false;}
          }
          const state=assessNormalRestoration({
            ...o,expectedExecutable:normalExecutable,expectedProfile:normalProfile,
            expectedVersion:normalVersion,sessionReady,launchRequested:normalRestartDispatched,
            normalStartupAgeMs:o.snapshot.primaries.length===1?
              clock()-Date.parse(o.snapshot.primaries[0].startedAt):Infinity
          });
          if(state.state==='unsafe')throw fail('QA_HANDOFF_RESTORE_UNSAFE','Unsafe normal restoration observation: '+state.reason);
          if(state.state==='restored'){
            restored=true;
            await emit('normal_restored',{pid:state.primary.pid,startedAt:state.primary.startedAt});
            break;
          }
          if(state.state==='launch-once'){
            await emit('normal_restart_requested_once',{version:normalVersion});
            normalRestartDispatched=true; // never repeated after uncertain launch effect
            await startNormal();
          }
          if(clock()>=end)break;
          await sleepFn(Math.min(1800,Math.max(1,end-clock())));
        }
        if(!restored)throw fail('QA_HANDOFF_RESTORE_TIMEOUT','Normal app restoration could not be verified. Do not launch further instances automatically.');
      }
    }catch(error){
      cleanupError=error;
      try{await emit('qa_cleanup_error',{code:error.code||'QA_HANDOFF_CLEANUP_FAILED',message:String(error.message||error).slice(0,500)});}
      catch{}
    }
  }
  return {
    success:!mainError&&!cleanupError&&restored&&answer?.success===true,
    mainError:mainError?{code:mainError.code||'QA_HANDOFF_FAILED',message:mainError.message}:null,
    cleanupError:cleanupError?{code:cleanupError.code||'QA_HANDOFF_CLEANUP_FAILED',message:cleanupError.message}:null,
    normalRestored:restored,normalLaunchCount:normalRestartDispatched?1:0,
    qaWasDispatched:qaDispatched,answer,journal
  };
}
