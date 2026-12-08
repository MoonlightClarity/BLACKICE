import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {terminateExactQaProcess} from '../lib/qa-handoff-native-stop.mjs';

const execute=promisify(execFile);
const qaExecutable='C:\\Temp\\QA\\BLACKICE.exe',qaProfile='C:\\Temp\\QA\\profile';
const primary={pid:4567,startedAt:'2026-12-08T14:00:01.1234560Z',executable:qaExecutable,profileDir:qaProfile};
const snapshot=(p=primary)=>({primaries:[p],visibleWindows:[]});

test('rejects ambiguous windows, changed identity and mismatched profile without executing PowerShell',async()=>{
 let executions=0;
 const execFileImpl=async()=>{executions++;return {stdout:'{"state":"terminated","pid":4567}'};};
 for(const options of [
  {qaProfile:'C:\\Users\\user\\AppData\\Roaming\\Relay'},
  {inspect:async()=>({primaries:[primary],visibleWindows:[{pid:4567,title:'QA window'}]})},
  {inspect:async()=>snapshot({...primary,startedAt:'2026-12-08T14:10:00Z'})},
  {inspect:async()=>({primaries:[primary,primary],visibleWindows:[]})},
 ]){
  await assert.rejects(terminateExactQaProcess({
   primary,qaExecutable,qaProfile,inspect:async()=>snapshot(),
   platform:'win32',execFileImpl,...options
  }),{code:/^QA_EXACT_STOP_/});
 }
 assert.equal(executions,0);
});

test('native stop requires a matching process receipt from the same PID',async()=>{
 const inputs=[];
 const receipt=await terminateExactQaProcess({
  primary,qaExecutable,qaProfile,inspect:async()=>snapshot(),platform:'win32',
  execFileImpl:async(exe,args,options)=>{
   inputs.push({exe,args,options});
   return {stdout:'{"state":"terminated","pid":4567}'};
  }
 });
 assert.equal(receipt.state,'terminated');
 assert.equal(inputs.length,1);
 assert.match(inputs[0].exe,/powershell\.exe$/i);
 assert.equal(inputs[0].args[3],'-EncodedCommand');
 assert.equal(JSON.parse(inputs[0].options.env.BLACKICE_QA_EXACT_STOP_INPUT).startedAt,primary.startedAt);
 await assert.rejects(terminateExactQaProcess({
  primary,qaExecutable,qaProfile,inspect:async()=>snapshot(),platform:'win32',
  execFileImpl:async()=>({stdout:'{"state":"terminated","pid":999}'})
 }),{code:'QA_EXACT_STOP_UNCERTAIN'});
});

test('Windows exact termination rejects an old creation stamp and then stops only its owned test child', {skip:process.platform!=='win32',timeout:30000},async t=>{
 const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});
 t.after(()=>{try{child.kill();}catch{}});
 await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
 const shell=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 let stamp=null;
 for(let i=0;i<12;i++){
  const s=await execute(shell,['-NoProfile','-NonInteractive','-Command',
   '$p=Get-CimInstance Win32_Process -Filter "ProcessId='+child.pid+'";if($p){([DateTime]$p.CreationDate).ToUniversalTime().ToString("o")}'],{timeout:6000});
  stamp=s.stdout.trim();
  if(stamp)break;
 }
 assert.ok(stamp);
 const dir=await mkdtemp(path.join(os.tmpdir(),'blackice-qa-native-stop-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const owned={pid:child.pid,startedAt:stamp,executable:process.execPath,profileDir:dir};
 const inspect=async()=>snapshot(owned);
 await assert.rejects(terminateExactQaProcess({
  primary:{...owned,startedAt:'2026-12-08T00:00:00.0000000Z'},
  qaExecutable:process.execPath,qaProfile:dir,
  inspect:async()=>snapshot({...owned,startedAt:'2026-12-08T00:00:00.0000000Z'}),
  platform:'win32'
 }),{code:'QA_EXACT_STOP_UNCERTAIN'});
 assert.equal(child.exitCode,null,'wrong creation stamp must not terminate the test child');
 const outcome=await terminateExactQaProcess({
  primary:owned,qaExecutable:process.execPath,qaProfile:dir,inspect,platform:'win32'
 });
 assert.equal(outcome.pid,child.pid);
 assert.equal(outcome.state,'terminated');
});
