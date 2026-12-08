import {promises as fs} from 'node:fs';
import path from 'node:path';
import {
  validateWatchdogConfig,planWatchdogRecovery,claimWatchdogEffect,
  appendWatchdogJournal,readWatchdogJournal,writeWatchdogMarker,journalRecoveryState
} from './qa-handoff-watchdog.mjs';

const fail=(code,message)=>Object.assign(new Error(message),{code});
const exists=async(io,filename)=>io.stat(filename).then(()=>true,error=>{
  if(error.code==='ENOENT')return false;throw error;
});
async function readClaim(io,dir,name){
 const file=path.join(dir,'claim-'+name+'.json');
 let data;
 try{data=JSON.parse(await io.readFile(file,'utf8'));}
 catch(error){if(error.code==='ENOENT')return null;throw fail('QA_WATCHDOG_CLAIM_UNREADABLE','Could not read the existing one-time process-effect claim.');}
 if(!data||data.name!==name||!Number.isFinite(Date.parse(data.at)))
  throw fail('QA_WATCHDOG_CLAIM_INVALID','The saved one-time effect claim is invalid.');
 return data;
}
async function readNormalRunRecord(io,dir){
 const marker=path.join(dir,'controller-finished.json');
 try{return JSON.parse(await io.readFile(marker,'utf8'));}
 catch(error){if(error.code==='ENOENT')return null;throw error;}
}
/** A separate process can execute this even if the original test controller
 * disappears. Explicitly inject process inspection and native execution; this
 * module never starts an app without durable, one-time ownership claims.
 *
 * Normal restoration is permitted only when the controller had already durably
 * authorized the app shutdown and the controller is definitively gone.
 */
export async function runQaWatchdogService({
  config,inspect,readNormalRuntime,normalReady,controllerAlive,
  stopQa,forceStopQa,startNormal,io=fs,
  sleepFn=ms=>new Promise(resolve=>setTimeout(resolve,ms)),
  clock=()=>Date.now(),pollMs=1500,recoveryBudgetMs=900000,
  onProgress=async()=>{}
}={}){
 validateWatchdogConfig(config);
 for(const [name,fn] of Object.entries({inspect,readNormalRuntime,normalReady,controllerAlive,stopQa,forceStopQa,startNormal,sleepFn,clock,onProgress}))
  if(typeof fn!=='function')throw fail('QA_WATCHDOG_CONFIG','Missing required watchdog adapter: '+name);
 if(!Number.isFinite(pollMs)||pollMs<1||!Number.isFinite(recoveryBudgetMs)||recoveryBudgetMs<1)
  throw fail('QA_WATCHDOG_CONFIG','Recovery cadence and deadline must be positive.');
 const dir=config.runDir;
 const started=clock(),deadline=started+recoveryBudgetMs;
 let lostController=false,attempts=0,failedInspections=0,lastPlan=null;
 await writeWatchdogMarker(dir,'watchdog-ready',{pid:process.pid,runId:config.runId,controllerPid:config.controllerPid},io);
 async function log(event,data={}){
  const receipt={event,runId:config.runId,...data};
  await appendWatchdogJournal(dir,receipt,io);
  await onProgress(receipt);
 }
 async function finish(state,reason){
  await writeWatchdogMarker(dir,'watchdog-result',{state,reason,runId:config.runId,attempts,lostController},io);
  await log('watchdog_'+state,{reason,attempts});
  return {state,reason,attempts,lostController,lastPlan};
 }
 try{
  while(clock()<=deadline){
   attempts++;
   const finished=await readNormalRunRecord(io,dir);
   if(finished?.runId===config.runId&&finished.normalRestored===true&&
     ['success','failure'].includes(finished.state)){
     // A completed controller is not an orphan. It already saved a verified,
     // authenticated normal restoration before emitting controller-finished.
     // Reverify the native process/window owner without waiting on a second
     // potentially stalled local HTTP connection; never launch or stop again.
     const rows=await readWatchdogJournal(dir,io);
     const receipt=rows.findLast(row=>row.event==='normal_restored'&&
       Number.isSafeInteger(row.pid)&&typeof row.startedAt==='string');
     if(!receipt)return await finish('blocked','controller-reported-restoration-without-native-receipt');
     const snapshot=await inspect();
     const normalRuntime=await readNormalRuntime().catch(()=>null);
     const planned=planWatchdogRecovery({config,snapshot,normalRuntime,
       normalSessionReady:true,controllerAlive:false,recoveryArmed:true,
       normalLaunchClaimed:true,nowMs:clock()});
     const current=snapshot.primaries?.[0];
     if(planned.action==='complete'&&current?.pid===receipt.pid&&
       current?.startedAt===receipt.startedAt)
       return await finish('recovered','controller-finished-and-normal-native-identity-reverified');
     return await finish('blocked','completed-controller-normal-identity-not-verified');
   }
   const alive=await controllerAlive(config);
   if(alive){
    if(lostController)throw fail('QA_WATCHDOG_OWNER_REAPPEARED','The original controller identity reappeared after confirmed loss.');
    const finished=await readNormalRunRecord(io,dir);
    if(finished?.runId===config.runId&&finished.normalRestored===true){
      const snapshot=await inspect();
      const normalRuntime=await readNormalRuntime().catch(()=>null);
      const ready=await normalReady().catch(()=>false);
      const plan=planWatchdogRecovery({config,snapshot,normalRuntime,
        normalSessionReady:ready,controllerAlive:false,recoveryArmed:true,nowMs:clock()});
      if(plan.action==='complete')return await finish('recovered','controller-finished-with-verified-normal');
    }
    await sleepFn(pollMs);
    continue;
   }
   if(!lostController){
    lostController=true;
    await log('watchdog_controller_lost',{ownerPid:config.controllerPid});
   }
   let journal,plan,normalRuntime,sessionReady,normalClaim,qaStopClaim,qaForceClaim,fromJournal;
   try{
    journal=await readWatchdogJournal(dir,io);
    const phases=journalRecoveryState(journal);
    if(!phases.recoveryArmed){
      const primary=await inspect();
      const noEffects=planWatchdogRecovery({config,snapshot:primary,controllerAlive:false,recoveryArmed:false,nowMs:clock()});
      if(noEffects.action==='blocked')return await finish('blocked',noEffects.reason);
      return await finish('no-effects','No durable quit authorization; watchdog did not take any action.');
    }
    const snapshot=await inspect();
    normalRuntime=await readNormalRuntime().catch(()=>null);
    sessionReady=snapshot.primaries.length===1&&
      snapshot.primaries[0].executable?.toLowerCase()===config.normalExecutable.toLowerCase()
      ?await normalReady().catch(()=>false):false;
    normalClaim=await readClaim(io,dir,'launch-normal');
    qaStopClaim=await readClaim(io,dir,'stop-qa');
    qaForceClaim=await readClaim(io,dir,'force-stop-qa');
    fromJournal=phases.normalLaunchRequested;
    plan=planWatchdogRecovery({
      config,snapshot,normalRuntime,normalSessionReady:sessionReady,
      controllerAlive:false,recoveryArmed:true,
      normalLaunchClaimed:Boolean(normalClaim)||fromJournal,
      qaStopClaimed:Boolean(qaStopClaim),qaForceClaimed:Boolean(qaForceClaim),
      qaStopAgeMs:qaStopClaim?Math.max(0,clock()-Date.parse(qaStopClaim.at)):0,
      nowMs:clock()
    });
    failedInspections=0;
   }catch(error){
    if(['QA_WATCHDOG_CLAIM_INVALID','QA_WATCHDOG_CLAIM_UNREADABLE','QA_WATCHDOG_JOURNAL_CORRUPT','QA_WATCHDOG_JOURNAL_LARGE'].includes(error.code))
      return await finish('blocked',error.code);
    failedInspections++;
    await log('watchdog_inspection_error',{code:error.code||'INSPECTION_FAILED',failureCount:failedInspections});
    if(failedInspections>=5)return await finish('blocked','Repeated native inspections failed.');
    await sleepFn(pollMs);
    continue;
   }
   lastPlan=plan;
   if(['stop-qa-gracefully','force-stop-qa-exact','launch-normal-once'].includes(plan.action)){
     // The native desktop slot is checked twice, including immediately before
     // every side effect. A new QA/normal window invalidates the admission.
     const fresh=await inspect();
     const freshPlan=planWatchdogRecovery({
       config,snapshot:fresh,controllerAlive:false,recoveryArmed:true,
       normalRuntime,normalSessionReady:sessionReady,
       normalLaunchClaimed:Boolean(normalClaim)||fromJournal,
       qaStopClaimed:Boolean(qaStopClaim),qaForceClaimed:Boolean(qaForceClaim),
       qaStopAgeMs:qaStopClaim?Math.max(0,clock()-Date.parse(qaStopClaim.at)):0,
        nowMs:clock()
     });
     if(freshPlan.action!==plan.action||
       (plan.primary&&(freshPlan.primary?.pid!==plan.primary.pid||
        freshPlan.primary?.startedAt!==plan.primary.startedAt)))
       return await finish('blocked','native-desktop-slot-changed-before-effect');
   }
   if(plan.action==='complete')return await finish('recovered',plan.reason);
   if(plan.action==='blocked')return await finish('blocked',plan.reason);
   if(plan.action==='stop-qa-gracefully'){
    const claim=await claimWatchdogEffect(dir,'stop-qa',{pid:plan.primary.pid,startedAt:plan.primary.startedAt},io);
    if(claim.claimed){
      await log('watchdog_qa_graceful_stop_claimed',{pid:plan.primary.pid});
      await stopQa(plan.primary);
    }
   }else if(plan.action==='force-stop-qa-exact'){
    const claim=await claimWatchdogEffect(dir,'force-stop-qa',{pid:plan.primary.pid,startedAt:plan.primary.startedAt},io);
    if(claim.claimed){
      await log('watchdog_qa_exact_stop_claimed',{pid:plan.primary.pid});
      await forceStopQa(plan.primary);
    }
   }else if(plan.action==='launch-normal-once'){
    const claim=await claimWatchdogEffect(dir,'launch-normal',{executable:config.normalExecutable,profile:config.normalProfile},io);
    if(claim.claimed){
      await log('watchdog_normal_launch_claimed',{normalVersion:config.normalVersion});
      await startNormal();
    }
   }
   await sleepFn(pollMs);
  }
  return await finish('blocked','Recovery observation deadline expired; no duplicate process launch was attempted.');
 }catch(error){
  const message=String(error?.message||error).slice(0,500);
  try{await log('watchdog_failed',{code:error.code||'QA_WATCHDOG_UNEXPECTED',message});}
  catch{}
  return await finish('blocked',error.code||'QA_WATCHDOG_UNEXPECTED');
 }
}

/** A post-handoff controller may write this only after its normal restoration
 * was independently verified; it is not a command for the watchdog to start
 * or stop any app. */
export async function recordQaControllerFinish({config,state,normalRestored,io=fs}){
 validateWatchdogConfig(config);
 if(!['success','failure'].includes(state)||typeof normalRestored!=='boolean')throw fail('QA_WATCHDOG_FINISH_INVALID','A final result and restoration status are required.');
 return writeWatchdogMarker(config.runDir,'controller-finished',{state,normalRestored,runId:config.runId},io);
}
