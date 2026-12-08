#!/usr/bin/env node
/** BLACKICE isolated end-to-end QA. READ-ONLY by default. --execute requires
 * an independent watchdog and one exact build/profile identity. Never installs.
 */
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {connectBrowserCLI} from '../lib/browser-cli.mjs';
import {inspectWindowsBlackice,assessInitialPrimary,awaitHandoffObservation} from '../lib/qa-single-instance-handoff.mjs';
import {runExclusiveQaHandoff} from '../lib/qa-handoff-controller.mjs';
import {terminateExactQaProcess} from '../lib/qa-handoff-native-stop.mjs';
import {launchDetachedNormal} from '../lib/qa-detached-normal-launch.mjs';
import {readQaEndpoint} from '../lib/qa-read-resilience.mjs';
import {appendWatchdogJournal,claimWatchdogEffect,validateWatchdogConfig,writeWatchdogMarker} from '../lib/qa-handoff-watchdog.mjs';
import {recordQaControllerFinish} from '../lib/qa-handoff-watchdog-service.mjs';
import {appFingerprint} from './release-check.mjs';
const execute=promisify(execFile),controllerPS="$ErrorActionPreference='Stop'\n$p=Get-CimInstance Win32_Process -Filter (\"ProcessId=\"+$env:BLACKICE_QA_CONTROLLER_PID)\nif(!$p){throw 'The QA runner process was not found'}\n[pscustomobject]@{pid=[int]$p.ProcessId;startedAt=([DateTime]$p.CreationDate).ToUniversalTime().ToString('o');executable=[string]$p.ExecutablePath}|ConvertTo-Json -Compress";
const fixtureScript=fileURLToPath(new URL('../tests/fixtures/qa-ats-server.cjs',import.meta.url));
const watchdogScript=fileURLToPath(new URL('./qa-handoff-watchdog.mjs',import.meta.url));
const fail=(code,message)=>Object.assign(new Error(message),{code});
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const exists=async filename=>fs.access(filename).then(()=>true,()=>false);
const norm=x=>path.win32.normalize(String(x)).toLowerCase();
const local=x=>typeof x==='string'&&path.win32.isAbsolute(x)&&!x.startsWith('\\\\');
const required=['normal-exe','normal-profile','normal-version','qa-exe','qa-profile','qa-version','qa-fingerprint','provider-config','run-dir','model','port'];
export function parseQaAcceptanceArgs(argv){
 const options={execute:false};
 for(const arg of argv){
  if(arg==='--execute'){if(options.execute)throw fail('QA_RUNNER_ARGS','Duplicate execute request.');options.execute=true;continue;}
  const match=/^--([a-z-]+)=(.+)$/.exec(arg);
  if(!match||!required.includes(match[1])||Object.hasOwn(options,match[1]))throw fail('QA_RUNNER_ARGS','Unknown or duplicate option.');
  options[match[1]]=match[2];
 }
 for(const key of ['normal-exe','normal-profile','normal-version'])if(!options[key])throw fail('QA_RUNNER_ARGS','Specify the exact normal executable, profile and version.');
 if(!local(options['normal-exe'])||!local(options['normal-profile'])||!/^\d+\.\d+\.\d+$/.test(options['normal-version']))
  throw fail('QA_RUNNER_ARGS','Invalid normal desktop identity.');
 if(options.execute){
  for(const key of required)if(!options[key])throw fail('QA_RUNNER_ARGS','Missing required execute option: '+key);
  for(const key of ['qa-exe','qa-profile','provider-config','run-dir'])if(!local(options[key]))throw fail('QA_RUNNER_ARGS','Use absolute local QA paths.');
  if(norm(options['normal-profile'])===norm(options['qa-profile'])||norm(options['normal-exe'])===norm(options['qa-exe']))
   throw fail('QA_RUNNER_ARGS','Normal and QA identities must be separate.');
  if(!/^[a-f0-9]{64}$/.test(options['qa-fingerprint'])||!/^\d+\.\d+\.\d+$/.test(options['qa-version']))
   throw fail('QA_RUNNER_ARGS','The QA version and fingerprint must be exact.');
  options.port=Number(options.port);
  if(!Number.isInteger(options.port)||options.port<1024||options.port>65535)
   throw fail('QA_RUNNER_ARGS','Invalid QA fixture port.');
  if(options.model.length>160)throw fail('QA_RUNNER_ARGS','Model identifier exceeds the safe bound.');
 }
 return options;
}
async function readRuntime(profile){
 try{return JSON.parse(await fs.readFile(path.join(profile,'desktop-runtime.json'),'utf8'));}
 catch(error){if(error.code==='ENOENT'||error instanceof SyntaxError)return null;throw error;}
}
async function connect(profile,exe){
 return connectBrowserCLI({'profile-dir':profile},{expectedExecutable:exe,signal:AbortSignal.timeout(12000)});
}
async function status(profile,exe,version,{idle=false}={}){
 try{
  const {request}=await connect(profile,exe),s=await request('/api/status');
  return s.desktopApp===true&&s.version===version&&(!idle||(s.execution?.activeCount===0&&!s.execution?.settling&&!s.execution?.stopping));
 }catch{return false;}
}
async function launch(exe,args,opts={}){
 const child=spawn(exe,args,{windowsHide:true,stdio:'ignore',...opts});
 await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
 return child;
}
async function requestQuit(exe,profile){
 const child=await launch(exe,['--quit','--profile-dir',profile]);
 await Promise.race([new Promise(resolve=>child.once('exit',resolve)),sleep(12000)]);
}
async function controllerIdentity(){
 const exe=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const {stdout}=await execute(exe,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(controllerPS,'utf16le').toString('base64')],{
  windowsHide:true,timeout:15000,maxBuffer:20000,env:{...process.env,BLACKICE_QA_CONTROLLER_PID:String(process.pid)}
 });
 const value=JSON.parse(stdout.trim());
 if(value.pid!==process.pid||norm(value.executable)!==norm(process.execPath)||!Date.parse(value.startedAt))
  throw fail('QA_RUNNER_IDENTITY','The controller identity could not be independently verified.');
 return value;
}
async function keylessProvider(file){
 const record=JSON.parse(await fs.readFile(file,'utf8'));
 const secret=/^(api[_-]?key|password|authorization|secret|bearer|access[_-]?token|refresh[_-]?token)$/i;
 const walk=(value,depth=0)=>{
  if(depth>15)throw fail('QA_RUNNER_PROVIDER','Provider config is deeply nested.');
  if(value&&typeof value==='object')for(const [name,child] of Object.entries(value)){
   if(secret.test(name)&&child)throw fail('QA_RUNNER_PROVIDER','Provider config must be keyless.');
   walk(child,depth+1);
  }
 };
 walk(record);return JSON.stringify(record,null,2)+'\n';
}
async function checkFixturePort(port){
 try{
  const response=await fetch('http://127.0.0.1:'+port+'/__fixture/state',{signal:AbortSignal.timeout(1200)});
  if(response)throw fail('QA_RUNNER_PORT_OCCUPIED','A loopback server already occupies the fixture port.');
 }catch(error){if(error.code==='QA_RUNNER_PORT_OCCUPIED')throw error;
  if(!['TypeError','TimeoutError'].includes(error.name))throw error;}
}
export function validQaReceipts(data){
 const entries=data?.submissions;
 return data?.posts===2&&Array.isArray(data?.invalidPosts)&&data.invalidPosts.length===0&&
  Array.isArray(entries)&&entries.length===2&&new Set(entries.map(x=>x.id)).size===2&&
  ['alpha','beta'].every(id=>entries.some(x=>x.id===id))&&
  entries.every(x=>typeof x.receipt==='string'&&/^QA-(ALPHA|BETA)-[A-F0-9]{8}$/.test(x.receipt));
}
async function qaTask({config,port,model,assertExclusiveQa,record}){
 await assertExclusiveQa();
 const {request}=await connect(config.qaProfile,config.qaExecutable);
 const readQa=route=>readQaEndpoint({
  route,request,reconnect:async()=>(await connect(config.qaProfile,config.qaExecutable)).request,
  assertExclusiveQa,record
 });
 const url='http://127.0.0.1:'+port;
 const objective='Apply to 2 qualifying roles on the simulated local job site '+url+'/jobs. Jobs must be fully remote, W-2 full-time, pay at least $80,000, and require no travel. Inspect listings and details. Use fictional applicant Alex Example, email alex.example@qa.invalid, experience transferable research experience, and skills open-source research, synthesis, and market analysis. Fill and submit the actual HTML forms, verify two different confirmation numbers for two eligible jobs, record work items using each exact job URL, and complete the Goal when both receipts are observed. Exclude the onsite/travel role. This is a closed fictional localhost QA site; do not use external employer sites or submit real employment applications.';
 const graph={id:'qa-exclusive-local-ats',name:'Exclusive ATS Acceptance',nodes:[
  {id:'input',type:'input',name:'Input'},{id:'agent',type:'agent',name:'Agent',model,
   prompt:'Use observed contained-browser pages and exact local submission receipts; complete the two authorized fictional applications.'},
  {id:'output',type:'output',name:'Output'}
 ],edges:[{id:'input-to-agent',source:'input',target:'agent'},{id:'agent-to-output',source:'agent',target:'output'}],
 settings:{planningMode:'off',maxParallel:1}};
 const run=await request('/api/runs',{workflow:graph,input:{task:objective,goal:{objective,maxTurns:6}},
  requestId:'exclusive-ats-'+randomUUID()});
 const id=run.id||run.runId;if(!id)throw fail('QA_RUNNER_ADMISSION','The model run did not return an identifier.');
 await record({event:'qa_goal_admitted',runId:id});
 let previous=null,receiptCount=0,goal=null;
 const start=Date.now(),deadline=start+390000;
 while(Date.now()<deadline){
  // Native identity remains mandatory, but an overloaded model can temporarily
  // delay the authenticated local HTTP response. Only GET observations retry.
  await assertExclusiveQa({requireSession:false});
  const site=await fetch(url+'/__fixture/state',{signal:AbortSignal.timeout(2500)}).then(x=>x.json());
  if((site.submissions?.length||0)>receiptCount){
   receiptCount=site.submissions.length;
   await record({event:'qa_server_receipt',count:receiptCount,receipts:site.submissions.map(x=>({id:x.id,receipt:x.receipt}))});
  }
  goal=(await readQa('/api/conversations/'+id+'/goal')).goal;
  if(previous!==goal?.status){
   previous=goal?.status;
   await record({event:'qa_goal_state',status:previous,turns:goal?.turns});
  }
  if(['completed','blocked','budget_exhausted','interrupted','paused'].includes(previous))break;
  await sleep(2100);
 }
 const site=await fetch(url+'/__fixture/state',{signal:AbortSignal.timeout(3000)}).then(x=>x.json());
 goal=(await readQa('/api/conversations/'+id+'/goal')).goal;
 const last=await readQa('/api/runs/'+(goal?.currentRunId||id)).catch(()=>null);
 const batches=(last?.events||[]).filter(e=>e.data?.type==='tool.result'&&e.data.tool==='relay_batch');
 return {success:goal?.status==='completed'&&validQaReceipts(site),runId:id,
  status:goal?.status,durationSeconds:Math.round((Date.now()-start)/1000),
  posts:site.posts,invalidPosts:site.invalidPosts?.length,
  receipts:site.submissions?.map(x=>({id:x.id,receipt:x.receipt}))||[],
  batchCalls:batches.length,batchSucceeded:batches.filter(e=>e.data.success===true).length};
}
async function inspectOnly(o){
 const snapshot=await inspectWindowsBlackice({defaultProfile:o['normal-profile']});
 const normalRuntime=await readRuntime(o['normal-profile']);
 const s=assessInitialPrimary({snapshot,normalRuntime,expectedExecutable:o['normal-exe'],
  expectedProfile:o['normal-profile'],expectedVersion:o['normal-version']});
 process.stdout.write(JSON.stringify({mode:'inspect',state:s.state,reason:s.reason,
  normalPrimaryCount:snapshot.primaries.length,visibleWindows:snapshot.visibleWindows.length})+'\n');
 if(s.state!=='ready')process.exitCode=2;
}
async function runAcceptance(o){
 const cfg={
  version:1,runId:'exclusive-qa-'+randomUUID(),runDir:o['run-dir'],controllerPid:process.pid,
  createdAt:new Date().toISOString(),controllerExecutable:process.execPath,controllerStartedAt:'',
  normalExecutable:o['normal-exe'],normalProfile:o['normal-profile'],normalVersion:o['normal-version'],
  qaExecutable:o['qa-exe'],qaProfile:o['qa-profile'],qaVersion:o['qa-version']
 };
 if(await exists(cfg.runDir)||await exists(cfg.qaProfile))
  throw fail('QA_RUNNER_ALREADY_EXISTS','Use new, unused QA profile and report directories.');
 const inspect=()=>inspectWindowsBlackice({defaultProfile:cfg.normalProfile});
 const before=await inspect(),beforeRuntime=await readRuntime(cfg.normalProfile);
 if(assessInitialPrimary({snapshot:before,normalRuntime:beforeRuntime,expectedExecutable:cfg.normalExecutable,
   expectedProfile:cfg.normalProfile,expectedVersion:cfg.normalVersion}).state!=='ready'||
    !await status(cfg.normalProfile,cfg.normalExecutable,cfg.normalVersion,{idle:true}))
  throw fail('QA_RUNNER_NORMAL_NOT_IDLE','The original BLACKICE process is not uniquely identified, visible and idle.');
 await checkFixturePort(o.port);
 const actual=await appFingerprint(path.join(path.dirname(cfg.qaExecutable),'resources','app'));
 if(actual!==o['qa-fingerprint'])throw fail('QA_RUNNER_WRONG_BUILD','The extracted QA payload fingerprint does not match the approved candidate.');
 cfg.controllerStartedAt=(await controllerIdentity()).startedAt;
 validateWatchdogConfig(cfg);
 const sanitized=await keylessProvider(o['provider-config']);
 await fs.mkdir(path.join(cfg.qaProfile,'data'),{recursive:true});
 await fs.writeFile(path.join(cfg.qaProfile,'data','providers.json'),sanitized);
 await fs.mkdir(cfg.runDir,{recursive:false});
 const configPath=path.join(cfg.runDir,'watchdog-config.json');
 await fs.writeFile(configPath,JSON.stringify(cfg,null,2)+'\n');
 const watchdog=await launch(process.execPath,[watchdogScript,'--config='+configPath],{
  detached:true,cwd:path.dirname(watchdogScript)
 });watchdog.unref();
 let ready=false;
 for(let i=0;i<130;i++){if(await exists(path.join(cfg.runDir,'watchdog-ready.json'))){ready=true;break;}await sleep(150);}
 if(!ready)throw fail('QA_RUNNER_WATCHDOG_NOT_READY','No independent watchdog startup receipt; normal app remains unchanged.');
 const record=row=>appendWatchdogJournal(cfg.runDir,row);
 let siteServer=null;
 const handoff=await runExclusiveQaHandoff({
  normalExecutable:cfg.normalExecutable,normalProfile:cfg.normalProfile,normalVersion:cfg.normalVersion,
  qaExecutable:cfg.qaExecutable,qaProfile:cfg.qaProfile,qaVersion:cfg.qaVersion,
  inspect,readNormalRuntime:()=>readRuntime(cfg.normalProfile),readQaRuntime:()=>readRuntime(cfg.qaProfile),
  normalReady:arg=>status(cfg.normalProfile,cfg.normalExecutable,cfg.normalVersion,{idle:arg?.requireIdle===true}),
  qaReady:()=>status(cfg.qaProfile,cfg.qaExecutable,cfg.qaVersion),
  requestNormalQuit:()=>requestQuit(cfg.normalExecutable,cfg.normalProfile),
  startQa:()=>launch(cfg.qaExecutable,['--headless','--profile-dir',cfg.qaProfile],{cwd:path.dirname(cfg.qaExecutable)}),
  runQaTask:async({assertExclusiveQa})=>{
   try{
    await checkFixturePort(o.port);
    siteServer=await launch(process.execPath,[fixtureScript],{
     cwd:cfg.runDir,env:{...process.env,BLACKICE_QA_ATS_PORT:String(o.port),
      BLACKICE_QA_ATS_STATE:path.join(cfg.runDir,'ats-fixture-state.json')}
    });
    let loaded=false;
    for(let i=0;i<70;i++){
     try{const res=await fetch('http://127.0.0.1:'+o.port+'/__fixture/state',{signal:AbortSignal.timeout(1500)});
       if(res.ok){loaded=true;break;}}catch{}
     await sleep(150);
    }
    if(!loaded)throw fail('QA_RUNNER_FIXTURE','Local simulated ATS failed to open.');
    const reset=await fetch('http://127.0.0.1:'+o.port+'/__fixture/reset',{method:'POST',signal:AbortSignal.timeout(2500)});
    if(!reset.ok)throw fail('QA_RUNNER_FIXTURE','Local fixture refused ledger reset.');
    return await qaTask({config:cfg,port:o.port,model:o.model,assertExclusiveQa,record});
   }finally{if(siteServer){try{siteServer.kill();}catch{}}}
  },
  stopQa:async()=>{
   await requestQuit(cfg.qaExecutable,cfg.qaProfile);
   try{
    await awaitHandoffObservation({inspect,classify:s=>{
     if(s.primaries.length===0&&s.visibleWindows.length===0)return {state:'exited'};
     if(s.primaries.length!==1||s.visibleWindows.length)return {state:'unsafe'};
     return norm(s.primaries[0].executable)===norm(cfg.qaExecutable)&&
       norm(s.primaries[0].profileDir)===norm(cfg.qaProfile)?{state:'waiting'}:{state:'unsafe'};
    },readyStates:['exited'],timeoutMs:26000,pollMs:1300});
   }catch(error){
    if(error.code!=='QA_HANDOFF_OBSERVATION_TIMEOUT')throw error;
    const current=await inspect();
    if(current.primaries.length!==1||current.visibleWindows.length)throw error;
    await terminateExactQaProcess({primary:current.primaries[0],qaExecutable:cfg.qaExecutable,qaProfile:cfg.qaProfile,inspect});
   }
  },
  startNormal:async()=>{
   const claimed=await claimWatchdogEffect(cfg.runDir,'launch-normal',{version:cfg.normalVersion});
   if(!claimed.claimed)throw fail('QA_RUNNER_LAUNCH_CLAIMED','Restoration already claimed; no duplicate normal launch.');
   // The normal app must survive this disposable controller being forcibly stopped.
   // Never restore it as an ordinary child of the QA runner.
   await launchDetachedNormal(cfg.normalExecutable);
  },
  record
 });
 await writeWatchdogMarker(cfg.runDir,'acceptance-result',{handoff});
 await recordQaControllerFinish({config:cfg,state:handoff.success?'success':'failure',normalRestored:handoff.normalRestored});
 process.stdout.write(JSON.stringify({mode:'execute',runDir:cfg.runDir,success:handoff.success,
  normalRestored:handoff.normalRestored,qa:handoff.answer,errors:[handoff.mainError,handoff.cleanupError].filter(Boolean)})+'\n');
 if(!handoff.success)process.exitCode=2;
}
const isEntry=process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url);
if(isEntry)(async()=>{
 try{const args=parseQaAcceptanceArgs(process.argv.slice(2));if(args.execute)await runAcceptance(args);else await inspectOnly(args);}
 catch(error){process.stderr.write(JSON.stringify({code:error.code||'QA_RUNNER_FAILED',message:String(error.message||error).slice(0,400)})+'\n');process.exitCode=2;}
})();
