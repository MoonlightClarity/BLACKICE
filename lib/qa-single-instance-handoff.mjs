import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execute=promisify(execFile);
const fail=(code,message)=>Object.assign(new Error(message),{code});
const normalized=p=>typeof p==='string'&&p.trim()?path.win32.normalize(p).replace(/[\\\/]+$/,'').toLowerCase():null;
const equalPath=(a,b)=>normalized(a)!==null&&normalized(a)===normalized(b);
const validPid=p=>Number.isSafeInteger(p)&&p>0;
const validStartedAt=s=>typeof s==='string'&&!Number.isNaN(Date.parse(s));
const identityValid=p=>p&&validPid(p.pid)&&validStartedAt(p.startedAt)&&normalized(p.executable)!==null&&normalized(p.profileDir)!==null;
const identityEqual=(a,b)=>identityValid(a)&&identityValid(b)&&a.pid===b.pid&&a.startedAt===b.startedAt&&equalPath(a.executable,b.executable)&&equalPath(a.profileDir,b.profileDir);
const runtimeMatches=(runtime,primary,expectedExecutable,expectedVersion)=>runtime?.pid===primary.pid&&equalPath(runtime.executable,expectedExecutable)&&runtime.version===expectedVersion&&validStartedAt(runtime.startedAt)&&Math.abs(Date.parse(runtime.startedAt)-Date.parse(primary.startedAt))<=30000;
const outcome=(state,reason,extra={})=>({state,reason,...extra});
const snapshotValid=s=>s&&Array.isArray(s.primaries)&&Array.isArray(s.visibleWindows)&&s.primaries.every(identityValid)&&s.visibleWindows.every(w=>validPid(w.pid)&&typeof w.title==='string');
function validated(snapshot){
  if(!snapshotValid(snapshot))throw fail('QA_HANDOFF_INSPECTION_UNAVAILABLE','A complete native process and visible-window observation is required. Do not launch a second BLACKICE instance.');
  const ids=new Set();
  for(const p of snapshot.primaries){if(ids.has(p.pid))throw fail('QA_HANDOFF_PROCESS_AMBIGUOUS','The native process observation contains repeated primary process IDs.');ids.add(p.pid);}
  return snapshot;
}
function wrongProcess(p,executable,profileDir){return !equalPath(p.executable,executable)||!equalPath(p.profileDir,profileDir);}
function unusualWindows(snapshot,expectedCount){
  if(snapshot.visibleWindows.length>expectedCount)return outcome('unsafe','multiple-visible-windows',{windows:snapshot.visibleWindows.length});
  const primaries=new Set(snapshot.primaries.map(p=>p.pid));
  if(snapshot.visibleWindows.some(w=>!primaries.has(w.pid)))return outcome('unsafe','unmatched-visible-window');
  return null;
}

/** A complete independent native observation is mandatory. Do not infer a
 * window count from the process list or process exit from a runtime marker. */
export function assessInitialPrimary({snapshot,normalRuntime,expectedExecutable,expectedProfile,expectedVersion}){
  validated(snapshot);
  if(snapshot.primaries.length!==1)return outcome('unsafe','expected-one-primary',{primaries:snapshot.primaries.length});
  const process=snapshot.primaries[0];
  if(wrongProcess(process,expectedExecutable,expectedProfile))return outcome('unsafe','wrong-primary-profile-or-executable');
  const windows=unusualWindows(snapshot,1);
  if(windows)return windows;
  if(snapshot.visibleWindows.length!==1)return outcome('unsafe','normal-window-not-visible');
  if(snapshot.visibleWindows[0].pid!==process.pid)return outcome('unsafe','normal-window-owner-mismatch');
  if(!runtimeMatches(normalRuntime,process,expectedExecutable,expectedVersion))return outcome('unsafe','normal-runtime-identity-mismatch');
  return outcome('ready','normal-primary-confirmed',{primary:process});
}

/** A QA instance must own the entire desktop slot, use a disposable profile,
 * and run without creating a visible workspace or extra Electron window. */
export function assessQaPrimary({snapshot,qaRuntime,expectedExecutable,expectedProfile,expectedVersion}){
  validated(snapshot);
  if(snapshot.primaries.length!==1)return outcome('unsafe','expected-one-qa-primary',{primaries:snapshot.primaries.length});
  const primary=snapshot.primaries[0];
  if(wrongProcess(primary,expectedExecutable,expectedProfile))return outcome('unsafe','wrong-qa-profile-or-executable');
  if(snapshot.visibleWindows.length)return outcome('unsafe','qa-window-visible',{windows:snapshot.visibleWindows.length});
  if(!runtimeMatches(qaRuntime,primary,expectedExecutable,expectedVersion))
    return outcome('waiting','qa-startup-or-stale-runtime');
  if(qaRuntime?.lifecycle?.mode!=='headless')return outcome('unsafe','qa-is-not-headless');
  return outcome('ready','exclusive-qa-primary-confirmed',{primary});
}

/** The original process must have exited, and no alternate primary or window
 * may exist. A stale runtime file is not a live-process observation. */
export function assessNormalExit({snapshot,original}){
  validated(snapshot);
  if(!identityValid(original))throw fail('QA_HANDOFF_INVALID_ORIGINAL','Original primary identity was not captured before shutdown.');
  if(snapshot.primaries.some(p=>p.pid===original.pid&&!identityEqual(p,original)))
    return outcome('unsafe','original-pid-reused');
  if(snapshot.primaries.some(p=>identityEqual(p,original)))
    return outcome('waiting','original-primary-still-running');
  if(snapshot.primaries.length)return outcome('unsafe','another-primary-running',{primaries:snapshot.primaries.length});
  if(snapshot.visibleWindows.length)return outcome('unsafe','visible-blackice-window-remains',{windows:snapshot.visibleWindows.length});
  return outcome('exited','all-primary-processes-exited');
}

/** Restore at most once. If a normal primary already exists, attach to it
 * until its runtime and authenticated local session are both ready. */
export function assessNormalRestoration({snapshot,normalRuntime,expectedExecutable,expectedProfile,expectedVersion,sessionReady=false,launchRequested=false,normalStartupAgeMs=Infinity}){
  validated(snapshot);
  if(snapshot.primaries.length>1)return outcome('unsafe','multiple-primary-processes',{primaries:snapshot.primaries.length});
  if(snapshot.primaries.length===0){
    if(snapshot.visibleWindows.length)return outcome('unsafe','window-without-primary');
    return outcome(launchRequested?'waiting':'launch-once',launchRequested?'previous-launch-not-yet-visible':'no-primary-observed');
  }
  const primary=snapshot.primaries[0];
  if(wrongProcess(primary,expectedExecutable,expectedProfile))return outcome('unsafe','qa-or-foreign-primary-still-running');
  if(snapshot.visibleWindows.some(w=>w.pid!==primary.pid))
    return outcome('unsafe','wrong-window-owner');
  if(snapshot.visibleWindows.length>1){
    // Electron can briefly expose a startup indicator and workspace together.
    // Only one verified normal primary may own both; never accept this as ready.
    // Persistent overlap is unsafe, even if both windows share a PID.
    if(!Number.isFinite(normalStartupAgeMs)||normalStartupAgeMs<0||normalStartupAgeMs>90000)
      return outcome('unsafe','multiple-visible-windows');
    return outcome('waiting','normal-startup-window-overlap');
  }
  if(!runtimeMatches(normalRuntime,primary,expectedExecutable,expectedVersion))return outcome('waiting','normal-startup-or-stale-runtime');
  if(!sessionReady)return outcome('waiting','normal-local-session-not-ready');
  if(snapshot.visibleWindows.length!==1)return outcome('waiting','normal-workspace-window-not-visible');
  return outcome('restored','verified-normal-runtime-and-local-session',{primary});
}

/** Probe errors abort; they are never interpreted as proof that an app is
 * gone. The upper bound is a safety limit, not a startup performance claim. */
export async function awaitHandoffObservation({inspect,classify,readyStates,timeoutMs,pollMs=1500,clock=()=>Date.now(),sleepFn=ms=>new Promise(resolve=>setTimeout(resolve,ms)),onPoll}){
  if(typeof inspect!=='function'||typeof classify!=='function'||!Array.isArray(readyStates)||readyStates.length===0||
    !Number.isFinite(timeoutMs)||timeoutMs<1||!Number.isFinite(pollMs)||pollMs<1)
    throw fail('QA_HANDOFF_ARGUMENTS','Provide a valid observation function, classification function, terminal states and positive timeout.');
  const deadline=clock()+timeoutMs;
  let attempts=0,last=null;
  do {
    const snapshot=await inspect();
    last=classify(snapshot);
    attempts++;
    await onPoll?.({...last,attempts});
    if(last.state==='unsafe')throw fail('QA_HANDOFF_UNSAFE','Unsafe handoff: '+last.reason+'. Do not start another instance.');
    if(readyStates.includes(last.state))return {...last,attempts};
    if(clock()>=deadline)break;
    await sleepFn(Math.min(pollMs,Math.max(1,deadline-clock())));
  }while(clock()<=deadline);
  throw fail('QA_HANDOFF_OBSERVATION_TIMEOUT','No verified handoff before the observation budget expired ('+(last?.reason||'no observations')+'). Do not infer a successful stop or restart.');
}

const windowsProbe="$ErrorActionPreference='Stop'\n$all=@(Get-CimInstance Win32_Process -Filter \"Name='BLACKICE.exe'\")\n$byPid=@{};foreach($p in $all){$byPid[[uint32]$p.ProcessId]=$p}\nAdd-Type -TypeDefinition @'\nusing System;using System.Text;using System.Runtime.InteropServices;\npublic static class BlackiceQaWindowProbe {\n public delegate bool Callback(IntPtr hwnd,IntPtr state);\n [DllImport(\"user32.dll\")] public static extern bool EnumWindows(Callback cb,IntPtr state);\n [DllImport(\"user32.dll\")] public static extern bool IsWindowVisible(IntPtr hwnd);\n [DllImport(\"user32.dll\",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd,StringBuilder output,int length);\n [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);\n}\n'@\n$windows=New-Object 'System.Collections.Generic.List[object]'\n$callback=[BlackiceQaWindowProbe+Callback]{\n param([IntPtr]$h,[IntPtr]$state)\n [uint32]$id=0\n [void][BlackiceQaWindowProbe]::GetWindowThreadProcessId($h,[ref]$id)\n if($byPid.ContainsKey($id) -and [BlackiceQaWindowProbe]::IsWindowVisible($h)){\n  $caption=New-Object System.Text.StringBuilder 512\n  [void][BlackiceQaWindowProbe]::GetWindowText($h,$caption,$caption.Capacity)\n  $windows.Add([pscustomobject]@{pid=[int]$id;title=$caption.ToString()})\n }\n return $true\n}\n[void][BlackiceQaWindowProbe]::EnumWindows($callback,[IntPtr]::Zero)\n$primaries=@(foreach($p in $all){\n $line=[string]$p.CommandLine\n if($line -match '(?i)(?:^|\\s)--type=' -or $line -match '(?i)\\.mjs(?:\\s|$)' -or\n    $line -match '(?i)(?:^|\\s)--(?:quit|restart-status|cancel-restart)(?:\\s|$)'){continue}\n $profile=$env:BLACKICE_QA_DEFAULT_PROFILE\n $m=[regex]::Match($line,'(?i)(?:^|\\s)--(?:profile-dir|profile)(?:=(?:\"([^\"]+)\"|(\\S+))|\\s+(?:\"([^\"]+)\"|(\\S+)))')\n if($m.Success){foreach($i in @(1,2,3,4)){if($m.Groups[$i].Success){$profile=$m.Groups[$i].Value;break}}}\n [pscustomobject]@{\n  pid=[int]$p.ProcessId;\n  startedAt=([DateTime]$p.CreationDate).ToUniversalTime().ToString('o');\n  executable=[string]$p.ExecutablePath;\n  profileDir=[string]$profile\n }\n})\n[pscustomobject]@{primaries=@($primaries);visibleWindows=$windows.ToArray();observedAt=[DateTime]::UtcNow.ToString('o')}|ConvertTo-Json -Depth 5 -Compress";
export async function inspectWindowsBlackice({defaultProfile,execFileImpl=execute,platform=process.platform}={}){
  if(platform!=='win32')throw fail('QA_HANDOFF_WINDOWS_ONLY','The BLACKICE native window probe is Windows-only.');
  if(!normalized(defaultProfile))throw fail('QA_HANDOFF_ARGUMENTS','An absolute normal profile is required.');
  const executable=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const encoded=Buffer.from(windowsProbe,'utf16le').toString('base64');
  const {stdout}=await execFileImpl(executable,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',encoded],{
    windowsHide:true,timeout:20000,maxBuffer:1000000,env:{...process.env,BLACKICE_QA_DEFAULT_PROFILE:defaultProfile}
  });
  let snapshot;
  try{snapshot=JSON.parse(stdout.trim());}
  catch{throw fail('QA_HANDOFF_INSPECTION_UNAVAILABLE','The native process-window probe returned invalid JSON.');}
  validated(snapshot);
  return snapshot;
}
