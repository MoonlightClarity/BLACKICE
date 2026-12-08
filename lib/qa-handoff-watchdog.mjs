import {promises as fs} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {assessNormalRestoration} from './qa-single-instance-handoff.mjs';

const fail=(code,message)=>Object.assign(new Error(message),{code});
const norm=value=>typeof value==='string'&&value.trim()?path.win32.normalize(value).replace(/[\\/]+$/,'').toLowerCase():null;
const same=(a,b)=>norm(a)!==null&&norm(a)===norm(b);
const within=(root,target)=>{
 const a=norm(root),b=norm(target);
 if(!a||!b)return false;
 const relative=path.win32.relative(a,b);
 return relative===''||relative!=='..'&&!relative.startsWith('..\\')&&!path.win32.isAbsolute(relative);
};
const processId=value=>Number.isSafeInteger(value)&&value>0;
const absoluteLocal=value=>norm(value)!==null&&path.win32.isAbsolute(value)&&!value.startsWith('\\\\');
const allowedRun=/^[A-Za-z0-9][A-Za-z0-9_-]{7,100}$/;

/** Immutable authorization describing one disposable QA run. Path and process
 * strings are data, never a shell command. The watchdog may not select a
 * different profile, build, executable or run ID. */
export function validateWatchdogConfig(config){
  if(!config||typeof config!=='object'||Array.isArray(config)||config.version!==1||
    typeof config.runId!=='string'||!allowedRun.test(config.runId))
    throw fail('QA_WATCHDOG_INVALID_CONFIG','A unique version-one QA recovery authorization is required.');
  for(const key of ['normalExecutable','normalProfile','qaExecutable','qaProfile','runDir']){
    if(!absoluteLocal(config[key]))throw fail('QA_WATCHDOG_INVALID_CONFIG',key+' must be an absolute local Windows path.');
  }
  for(const key of ['normalVersion','qaVersion'])
    if(typeof config[key]!=='string'||!/^\d+\.\d+\.\d+$/.test(config[key]))throw fail('QA_WATCHDOG_INVALID_CONFIG','Both exact application versions are required.');
  if(same(config.normalExecutable,config.qaExecutable)||
    within(config.normalProfile,config.qaProfile)||within(config.qaProfile,config.normalProfile)||
    within(config.normalProfile,config.runDir)||within(config.runDir,config.normalProfile)||
    within(config.qaProfile,config.runDir)||within(config.runDir,config.qaProfile))
    throw fail('QA_WATCHDOG_INVALID_CONFIG','QA, normal and watchdog resources must be distinct and must not be nested inside each other.');
  if(!processId(config.controllerPid)||typeof config.createdAt!=='string'||!Number.isFinite(Date.parse(config.createdAt)))
    throw fail('QA_WATCHDOG_INVALID_CONFIG','The owning controller PID and creation time are required.');
  if(typeof config.controllerStartedAt!=='string'||!Number.isFinite(Date.parse(config.controllerStartedAt)))
    throw fail('QA_WATCHDOG_INVALID_CONFIG','The controller start identity must be recorded.');
  return config;
}
const validSnapshot=s=>s&&Array.isArray(s.primaries)&&Array.isArray(s.visibleWindows)&&
  s.primaries.every(p=>processId(p.pid)&&typeof p.startedAt==='string'&&Number.isFinite(Date.parse(p.startedAt))&&norm(p.executable)&&norm(p.profileDir))&&
  s.visibleWindows.every(w=>processId(w.pid)&&typeof w.title==='string');

/** Plans only, never executes. In particular no amount of stale runtime data
 * can turn a live QA process into permission to start the normal executable. */
export function planWatchdogRecovery({
  config,snapshot,normalRuntime=null,
  normalSessionReady=false,controllerAlive=true,
  recoveryArmed=false,normalLaunchClaimed=false,
  qaStopClaimed=false,qaForceClaimed=false,
  qaStopAgeMs=0,nowMs=Date.now()
}={}){
  validateWatchdogConfig(config);
  if(!validSnapshot(snapshot))return {action:'blocked',reason:'native-process-or-window-observation-unavailable'};
  if(snapshot.primaries.length>1)return {action:'blocked',reason:'multiple-blackice-primaries'};
  const primary=snapshot.primaries[0]||null;
  if(snapshot.visibleWindows.length>1){
    const ageMs=primary?nowMs-Date.parse(primary.startedAt):Infinity;
    if(!controllerAlive&&recoveryArmed&&primary&&same(primary.executable,config.normalExecutable)&&
      same(primary.profileDir,config.normalProfile)&&
      snapshot.visibleWindows.every(w=>w.pid===primary.pid)&&ageMs>=0&&ageMs<=90000)
      return {action:'monitor',reason:'normal-startup-window-overlap'};
    return {action:'blocked',reason:'multiple-visible-blackice-windows'};
  }
  if(snapshot.visibleWindows.some(w=>!primary||w.pid!==primary.pid))
    return {action:'blocked',reason:'visible-window-without-owning-primary'};
  if(controllerAlive)return {action:'monitor',reason:'controller-is-still-alive'};
  if(!recoveryArmed)return {action:'complete-without-effects',reason:'no-durable-quit-authorization'};
  if(primary&&same(primary.executable,config.qaExecutable)&&same(primary.profileDir,config.qaProfile)){
    if(snapshot.visibleWindows.length)return {action:'blocked',reason:'qa-window-unexpectedly-visible'};
    if(qaStopClaimed&&qaForceClaimed)return {action:'blocked',reason:'qa-termination-attempt-unresolved'};
    if(qaStopClaimed&&qaStopAgeMs>=30000)return {action:'force-stop-qa-exact',reason:'qa-graceful-stop-not-confirmed',primary};
    if(qaStopClaimed)return {action:'monitor',reason:'qa-graceful-shutdown-pending'};
    return {action:'stop-qa-gracefully',reason:'orphaned-headless-qa',primary};
  }
  if(primary){
    if(!same(primary.executable,config.normalExecutable)||!same(primary.profileDir,config.normalProfile))
      return {action:'blocked',reason:'unexpected-primary-profile-or-executable'};
    const state=assessNormalRestoration({
      snapshot,normalRuntime,expectedExecutable:config.normalExecutable,
      expectedProfile:config.normalProfile,expectedVersion:config.normalVersion,
      sessionReady:normalSessionReady,launchRequested:normalLaunchClaimed
    });
    if(state.state==='restored')return {action:'complete',reason:'normal-instance-fully-restored',primary};
    if(state.state==='unsafe')return {action:'blocked',reason:state.reason};
    return {action:'monitor',reason:state.reason};
  }
  if(normalLaunchClaimed)return {action:'monitor',reason:'one-time-normal-launch-already-dispatched'};
  return {action:'launch-normal-once',reason:'normal-and-qa-processes-absent'};
}

/** Reserve an effect before dispatch. A second watchdog must not repeat any
 * process launch even when the first process crashes after writing the claim. */
export async function claimWatchdogEffect(dir,name,value={},io=fs){
  if(typeof name!=='string'||!/^([a-z][a-z0-9-]{1,60})$/.test(name))
    throw fail('QA_WATCHDOG_INVALID_CLAIM','Use a stable, alphanumeric effect identifier.');
  const full=path.join(dir,'claim-'+name+'.json');
  const content=JSON.stringify({name,at:new Date().toISOString(),...value})+'\n';
  let handle;
  try{handle=await io.open(full,'wx',0o600);}
  catch(error){
    if(error.code==='EEXIST')return {claimed:false,path:full};
    throw error;
  }
  try{await handle.writeFile(content,'utf8');await handle.sync();}
  finally{await handle.close();}
  return {claimed:true,path:full};
}

/** Every phase is fsynced before the corresponding effect. The runner and
 * watchdog share a path but never need a writable app or browser profile. */
export async function appendWatchdogJournal(dir,row,io=fs){
  if(!row||typeof row!=='object'||Array.isArray(row)||typeof row.event!=='string'||row.event.length>100)
    throw fail('QA_WATCHDOG_INVALID_EVENT','A named QA phase is required.');
  const full=path.join(dir,'journal.jsonl');
  const handle=await io.open(full,'a',0o600);
  try{await handle.writeFile(JSON.stringify({at:new Date().toISOString(),...row})+'\n','utf8');await handle.sync();}
  finally{await handle.close();}
  return full;
}

export async function readWatchdogJournal(dir,io=fs){
  let raw;
  try{raw=await io.readFile(path.join(dir,'journal.jsonl'),'utf8');}
  catch(error){if(error.code==='ENOENT')return [];throw error;}
  if(raw.length>512000)throw fail('QA_WATCHDOG_JOURNAL_LARGE','The QA journal exceeds the bounded read limit.');
  const lines=raw.split('\n').filter(Boolean);
  return lines.map(line=>{
    let row;
    try{row=JSON.parse(line);}catch{throw fail('QA_WATCHDOG_JOURNAL_CORRUPT','The durable phase log contains a malformed record.');}
    if(!row||typeof row.event!=='string')throw fail('QA_WATCHDOG_JOURNAL_CORRUPT','An invalid phase was recorded.');
    return row;
  });
}

export async function writeWatchdogMarker(dir,name,data,io=fs){
  if(!/^([a-z][a-z0-9-]{1,60})$/.test(name))throw fail('QA_WATCHDOG_INVALID_MARKER','Unsupported marker name.');
  const final=path.join(dir,name+'.json'),tmp=path.join(dir,'.'+name+'.'+randomUUID()+'.tmp');
  let handle;
  try{
    handle=await io.open(tmp,'wx',0o600);
    await handle.writeFile(JSON.stringify({at:new Date().toISOString(),...data})+'\n','utf8');
    await handle.sync();
    await handle.close();handle=null;
    await io.rename(tmp,final);
  }finally{if(handle)await handle.close().catch(()=>{});await io.rm(tmp,{force:true}).catch(()=>{});}
  return final;
}

/** The quit intent is the last durable journal entry the owner writes before
 * touching its normal desktop. A mere test-directory creation cannot arm
 * unsolicited recovery. */
export function journalRecoveryState(rows){
  const events=new Set(rows.map(row=>row.event));
  return {
    recoveryArmed:events.has('normal_quit_requested'),
    completed:events.has('normal_restored')||events.has('watchdog_normal_restored'),
    qaLaunchRequested:events.has('qa_launch_requested'),
    normalLaunchRequested:events.has('normal_restart_requested_once')||events.has('watchdog_normal_launch_claimed')
  };
}
