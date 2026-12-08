#!/usr/bin/env node
/**
 * Read-only Windows acceptance gate. This tool cannot start, stop, or modify
 * a BLACKICE application or profile. Rejects extra windows and stale runtime
 * owners before any side-effecting QA controller may proceed.
 */
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {inspectWindowsBlackice,assessInitialPrimary} from '../lib/qa-single-instance-handoff.mjs';

function argumentsOf(argv){
 const input={};
 for(const arg of argv){
  const match=/^--(normal-profile|normal-exe|normal-version)=(.+)$/.exec(arg);
  if(!match||Object.hasOwn(input,match[1]))throw Error('Use --normal-profile=PATH --normal-exe=PATH --normal-version=VERSION once each.');
  input[match[1]]=match[2];
 }
 if(!['normal-profile','normal-exe','normal-version'].every(key=>typeof input[key]==='string'&&input[key].trim()))
  throw Error('Supply --normal-profile=PATH --normal-exe=PATH --normal-version=VERSION.');
 for(const key of ['normal-profile','normal-exe'])
  if(!path.win32.isAbsolute(input[key])||input[key].startsWith('\\\\'))
   throw Error('Use absolute local paths for '+key+'.');
 return input;
}
async function main(){
 const input=argumentsOf(process.argv.slice(2));
 const snapshot=await inspectWindowsBlackice({defaultProfile:input['normal-profile']});
 let runtime;
 try{runtime=JSON.parse(await readFile(path.join(input['normal-profile'],'desktop-runtime.json'),'utf8'));}
 catch(error){throw Error('The normal runtime record is unreadable: '+error.code);}
 const result=assessInitialPrimary({
  snapshot,normalRuntime:runtime,expectedExecutable:input['normal-exe'],
  expectedProfile:input['normal-profile'],expectedVersion:input['normal-version']
 });
 const report={
  kind:'blackice-qa-readonly-preflight',
  state:result.state,reason:result.reason,observedAt:snapshot.observedAt,
  normalPrimaryCount:snapshot.primaries.length,
  visibleWindowCount:snapshot.visibleWindows.length,
  primaries:snapshot.primaries.map(p=>({pid:p.pid,executable:p.executable,profileDir:p.profileDir,startedAt:p.startedAt})),
  visibleWindows:snapshot.visibleWindows.map(w=>({pid:w.pid,title:w.title})),
  runtime:{pid:runtime.pid,version:runtime.version,startedAt:runtime.startedAt}
 };
 process.stdout.write(JSON.stringify(report,null,2)+'\n');
 if(result.state!=='ready')process.exitCode=2;
}
main().catch(error=>{
 process.stderr.write(JSON.stringify({state:'unsafe',code:error.code||'QA_HANDOFF_PRECHECK_FAILED',error:String(error.message||error).slice(0,350)})+'\n');
 process.exitCode=2;
});
