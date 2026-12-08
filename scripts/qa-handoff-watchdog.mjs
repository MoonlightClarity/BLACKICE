#!/usr/bin/env node
/**
 * External BLACKICE QA safety watchdog. Launch only from the explicit QA
 * runner, detached from both desktop processes. Never creates a window.
 * All modifications are limited to the authorized disposable QA session and
 * the one-time normal-app restoration after verified controller loss.
 */
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {inspectWindowsBlackice} from '../lib/qa-single-instance-handoff.mjs';
import {terminateExactQaProcess} from '../lib/qa-handoff-native-stop.mjs';
import {runQaWatchdogService} from '../lib/qa-handoff-watchdog-service.mjs';
import {claimWatchdogEffect,validateWatchdogConfig} from '../lib/qa-handoff-watchdog.mjs';
import {connectBrowserCLI} from '../lib/browser-cli.mjs';

const execute=promisify(execFile);
const psSource="$ErrorActionPreference='Stop'\n$pidValue=[int]$env:BLACKICE_QA_CONTROLLER_PID\n$p=Get-CimInstance Win32_Process -Filter (\"ProcessId=\"+$pidValue)\nif(!$p){[pscustomobject]@{alive=$false}|ConvertTo-Json -Compress;return}\n[pscustomobject]@{\n alive=$true;pid=[int]$p.ProcessId;\n startedAt=([DateTime]$p.CreationDate).ToUniversalTime().ToString('o');\n executable=[string]$p.ExecutablePath\n}|ConvertTo-Json -Compress";
const err=(code,message)=>Object.assign(new Error(message),{code});
const same=(a,b)=>path.win32.normalize(String(a)).toLowerCase()===path.win32.normalize(String(b)).toLowerCase();
async function noSymlinkAncestors(target){
 let current=path.resolve(target);
 while(true){
  let stat;
  try{stat=await fs.lstat(current);}
  catch(error){throw err('QA_WATCHDOG_PATH_UNAVAILABLE','The existing watchdog directory is not accessible: '+error.code);}
  if(stat.isSymbolicLink()||(!stat.isDirectory()&&current===target))
    throw err('QA_WATCHDOG_UNSAFE_PATH','Watchdog records must be ordinary local directories, not redirected paths.');
  const parent=path.dirname(current);if(parent===current)break;current=parent;
 }
}
function parseArguments(args){
 if(args.length!==1||!args[0].startsWith('--config='))
  throw err('QA_WATCHDOG_ARGUMENTS','Use --config=ABSOLUTE_FILE from the verified QA runner.');
 const value=args[0].slice(9);
 if(!path.win32.isAbsolute(value)||value.startsWith('\\\\')||
   path.win32.basename(value).toLowerCase()!=='watchdog-config.json')
   throw err('QA_WATCHDOG_ARGUMENTS','Select an ordinary local watchdog-config.json.');
 return value;
}
async function readConfig(filename){
 const bytes=await fs.readFile(filename);
 if(bytes.length>20000)throw err('QA_WATCHDOG_CONFIG_TOO_LARGE','The watchdog authorization exceeds 20 KiB.');
 let value;
 try{value=JSON.parse(bytes.toString('utf8'));}
 catch{throw err('QA_WATCHDOG_INVALID_CONFIG','The watchdog configuration was not valid JSON.');}
 validateWatchdogConfig(value);
 if(!same(path.dirname(filename),value.runDir))throw err('QA_WATCHDOG_CONFIG_MISMATCH','The watchdog configuration belongs to another run directory.');
 if(!path.win32.isAbsolute(value.controllerExecutable||''))throw err('QA_WATCHDOG_CONFIG_MISMATCH','An exact controller executable is required.');
 await noSymlinkAncestors(value.runDir);
 return value;
}
async function ownerAlive(config){
 // PID existence alone is not enough: a recycled PID cannot seize authority.
 try{process.kill(config.controllerPid,0);}catch(error){if(error.code==='ESRCH')return false;throw err('QA_WATCHDOG_CONTROLLER_UNVERIFIED','Controller process presence could not be verified.');}
 const executable=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const encoded=Buffer.from(psSource,'utf16le').toString('base64');
 const {stdout}=await execute(executable,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',encoded],{
  windowsHide:true,timeout:10000,maxBuffer:20000,
  env:{...process.env,BLACKICE_QA_CONTROLLER_PID:String(config.controllerPid)}
 });
 let result;
 try{result=JSON.parse(stdout.trim());}
 catch{throw err('QA_WATCHDOG_CONTROLLER_UNVERIFIED','The controller process could not be inspected reliably.');}
 if(!result.alive)return false;
 if(!same(result.executable,config.controllerExecutable))return false;
 return result.startedAt===config.controllerStartedAt;
}
async function readRuntime(profile){
 try{return JSON.parse(await fs.readFile(path.join(profile,'desktop-runtime.json'),'utf8'));}
 catch(error){
  if(error.code==='ENOENT'||error instanceof SyntaxError)return null;
  throw error;
 }
}
async function normalSessionReady(config){
 try{
  const {request}=await connectBrowserCLI({'profile-dir':config.normalProfile},
   {expectedExecutable:config.normalExecutable,signal:AbortSignal.timeout(10000)});
  const state=await request('/api/status');
  return state.desktopApp===true&&state.version===config.normalVersion;
 }catch{return false;}
}
async function quitQa(config,primary){
 const check=await inspectWindowsBlackice({defaultProfile:config.normalProfile});
 if(check.primaries.length!==1||check.visibleWindows.length!==0||
    check.primaries[0].pid!==primary.pid||
    check.primaries[0].startedAt!==primary.startedAt||
    !same(check.primaries[0].profileDir,config.qaProfile)||
    !same(check.primaries[0].executable,config.qaExecutable))
    throw err('QA_WATCHDOG_QA_CHANGED','Disposable QA identity changed before graceful quit.');
 const child=spawn(config.qaExecutable,['--quit','--profile-dir',config.qaProfile],{
  windowsHide:true,stdio:'ignore'
 });
 await new Promise((resolve,reject)=>{
  child.once('spawn',resolve);child.once('error',reject);
 });
}
async function startNormal(config){
 const check=await inspectWindowsBlackice({defaultProfile:config.normalProfile});
 if(check.primaries.length||check.visibleWindows.length)
  throw err('QA_WATCHDOG_DESKTOP_OCCUPIED','A BLACKICE process or window reappeared before the one-time normal launch.');
 const child=spawn(config.normalExecutable,['--show-inactive'],{
  cwd:path.win32.dirname(config.normalExecutable),windowsHide:true,
  detached:true,stdio:'ignore'
 });
 await new Promise((resolve,reject)=>{
  child.once('spawn',resolve);child.once('error',reject);
 });
 child.unref();
}
async function main(){
 if(process.platform!=='win32')throw err('QA_WATCHDOG_WINDOWS_ONLY','A Windows desktop is required.');
 const file=parseArguments(process.argv.slice(2));
 const config=await readConfig(file);
 const lock=await claimWatchdogEffect(config.runDir,'watchdog-owner',{pid:process.pid,runId:config.runId});
 if(!lock.claimed)throw err('QA_WATCHDOG_ALREADY_RUNNING','A watchdog claim already exists. Do not start another watchdog.');
 const inspect=()=>inspectWindowsBlackice({defaultProfile:config.normalProfile});
 const result=await runQaWatchdogService({
  config,inspect,readNormalRuntime:()=>readRuntime(config.normalProfile),
  normalReady:()=>normalSessionReady(config),controllerAlive:()=>ownerAlive(config),
  stopQa:primary=>quitQa(config,primary),
  forceStopQa:primary=>terminateExactQaProcess({
   primary,qaExecutable:config.qaExecutable,qaProfile:config.qaProfile,inspect
  }),
  startNormal:()=>startNormal(config)
 });
 process.stdout.write(JSON.stringify(result)+'\n');
 if(result.state==='blocked')process.exitCode=2;
}
main().catch(error=>{
 process.stderr.write(JSON.stringify({code:error.code||'QA_WATCHDOG_FAILED',
  message:String(error.message||error).slice(0,430)})+'\n');
 process.exitCode=2;
});
