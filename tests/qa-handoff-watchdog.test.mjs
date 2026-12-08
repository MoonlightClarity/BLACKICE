import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {promises as fs} from 'node:fs';
import {
  validateWatchdogConfig,planWatchdogRecovery,claimWatchdogEffect,
  appendWatchdogJournal,readWatchdogJournal,writeWatchdogMarker,journalRecoveryState
} from '../lib/qa-handoff-watchdog.mjs';

const normalExecutable='C:\\Users\\qa\\Apps\\BLACKICE\\BLACKICE.exe';
const qaExecutable='C:\\Temp\\BlackiceQA\\BLACKICE.exe';
const normalProfile='C:\\Users\\qa\\AppData\\Roaming\\Relay';
const qaProfile='C:\\Temp\\BlackiceQA\\profile';
const config={
 version:1,runId:'single-instance-qa-run-001',normalExecutable,qaExecutable,
 normalProfile,qaProfile,normalVersion:'2.40.133',qaVersion:'2.40.135',
 runDir:'C:\\Temp\\BlackiceQA\\journal',controllerPid:9345,
 controllerStartedAt:'2026-12-08T15:00:00Z',createdAt:'2026-12-08T15:00:00Z'
};
const normal={pid:1001,startedAt:'2026-12-08T15:00:00Z',executable:normalExecutable,profileDir:normalProfile};
const qa={pid:2002,startedAt:'2026-12-08T15:05:00Z',executable:qaExecutable,profileDir:qaProfile};
const win=p=>({pid:p.pid,title:'BLACKICE — Workspace'});
const snap=(primaries=[],visibleWindows=[])=>({primaries,visibleWindows});
const args=(snapshot,more={})=>({
 config,snapshot,controllerAlive:false,recoveryArmed:true,...more
});

test('watchdog rejects profile reuse, executable reuse, nonlocal paths and invalid run metadata',()=>{
 assert.equal(validateWatchdogConfig({...config}).runId,config.runId);
 for(const override of [
  {qaExecutable:normalExecutable},{qaProfile:normalProfile},
  {qaProfile:normalProfile+'\\qa'},{runDir:normalProfile+'\\test-logs'},
  {runDir:qaProfile+'\\watchdog'},
  {qaProfile:'relative'}, {normalExecutable:'\\\\remote\\share\\BLACKICE.exe'},
  {runDir:normalProfile},{controllerPid:0},{controllerStartedAt:'invalid'},
  {qaVersion:'latest'}, {runId:'a/b'}
 ])assert.throws(()=>validateWatchdogConfig({...config,...override}),{code:'QA_WATCHDOG_INVALID_CONFIG'});
});

test('does not touch anything while the owning runner is still alive',()=>{
 for(const snapshot of [snap(),snap([normal],[win(normal)]),snap([qa])]){
   assert.equal(planWatchdogRecovery(args(snapshot,{controllerAlive:true})).action,'monitor');
 }
});

test('cannot restore without the durable quit authorization',()=>{
 assert.equal(planWatchdogRecovery(args(snap(),{recoveryArmed:false})).action,'complete-without-effects');
 assert.equal(planWatchdogRecovery(args(snap([qa]),{recoveryArmed:false})).action,'complete-without-effects');
});

test('orphaned headless QA is shut down; never start default BLACKICE while QA exists',()=>{
 assert.equal(planWatchdogRecovery(args(snap([qa]))).action,'stop-qa-gracefully');
 assert.equal(planWatchdogRecovery(args(snap([qa]),{qaStopClaimed:true,qaStopAgeMs:2000})).action,'monitor');
 assert.equal(planWatchdogRecovery(args(snap([qa]),{qaStopClaimed:true,qaStopAgeMs:32000})).action,'force-stop-qa-exact');
 assert.equal(planWatchdogRecovery(args(snap([qa]),{qaStopClaimed:true,qaStopAgeMs:32000,qaForceClaimed:true})).action,'blocked');
 assert.equal(planWatchdogRecovery(args(snap([qa],[win(qa)]))).action,'blocked');
});

test('normal startup may briefly expose two windows only under one normal PID',()=>{
 const initial=Date.parse(normal.startedAt);
 const two=[win(normal),{pid:normal.pid,title:'Startup indicator'}];
 const safe=planWatchdogRecovery(args(snap([normal],two),{nowMs:initial+20000}));
 assert.deepEqual(safe,{action:'monitor',reason:'normal-startup-window-overlap'});
 const expired=planWatchdogRecovery(args(snap([normal],two),{nowMs:initial+92000}));
 assert.equal(expired.action,'blocked');
 const foreign=planWatchdogRecovery(args(snap([normal],[win(normal),{pid:qa.pid,title:'Foreign QA'}]),{nowMs:initial+20000}));
 assert.equal(foreign.action,'blocked');
});

test('no duplicate normal launch even after a crash between claim and spawn',()=>{
 assert.equal(planWatchdogRecovery(args(snap())).action,'launch-normal-once');
 assert.equal(planWatchdogRecovery(args(snap(),{normalLaunchClaimed:true})).action,'monitor');
});

test('a recovering normal primary is monitored until its exact runtime and session are ready',()=>{
 const stale={pid:1001,version:'2.40.133',executable:normalExecutable,startedAt:'2026-12-08T14:10:00Z'};
 const exact={pid:1001,version:'2.40.133',executable:normalExecutable,startedAt:'2026-12-08T15:00:00Z'};
 assert.equal(planWatchdogRecovery(args(snap([normal],[win(normal)]),{normalRuntime:stale,normalSessionReady:true})).action,'monitor');
 assert.equal(planWatchdogRecovery(args(snap([normal],[win(normal)]),{normalRuntime:exact,normalSessionReady:false})).action,'monitor');
 assert.equal(planWatchdogRecovery(args(snap([normal],[win(normal)]),{normalRuntime:exact,normalSessionReady:true})).action,'complete');
});

test('foreign, duplicate and visible-window-without-primary states block all actions',()=>{
 for(const snapshot of [
  snap([qa,normal]),snap([{...qa,profileDir:normalProfile}]),
  snap([normal],[win(normal),{...win(normal),title:'QA duplicate'}]),
  snap([], [win(normal)]), {primaries:null,visibleWindows:[]}
 ])assert.equal(planWatchdogRecovery(args(snapshot)).action,'blocked');
});

test('durable claims are exactly-once even when two asynchronous requests race',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'blackice-watchdog-claims-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const attempts=await Promise.all(Array.from({length:12},(_,i)=>claimWatchdogEffect(dir,'launch-normal',{attempt:i})));
 assert.equal(attempts.filter(x=>x.claimed).length,1);
 assert.equal(attempts.filter(x=>!x.claimed).length,11);
 const row=JSON.parse(await fs.readFile(path.join(dir,'claim-launch-normal.json'),'utf8'));
 assert.equal(row.name,'launch-normal');
});

test('phase journal, marker and recovery authorization persist on disk',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'blackice-watchdog-journal-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 assert.deepEqual(await readWatchdogJournal(dir),[]);
 await appendWatchdogJournal(dir,{event:'normal_preflight_verified'});
 assert.equal(journalRecoveryState(await readWatchdogJournal(dir)).recoveryArmed,false);
 await appendWatchdogJournal(dir,{event:'normal_quit_requested',pid:1001});
 await appendWatchdogJournal(dir,{event:'qa_launch_requested'});
 assert.deepEqual(journalRecoveryState(await readWatchdogJournal(dir)),{
  recoveryArmed:true,completed:false,qaLaunchRequested:true,normalLaunchRequested:false
 });
 const marker=await writeWatchdogMarker(dir,'ready',{version:1});
 assert.deepEqual(JSON.parse(await fs.readFile(marker,'utf8')).version,1);
 await appendWatchdogJournal(dir,{event:'normal_restored'});
 assert.equal(journalRecoveryState(await readWatchdogJournal(dir)).completed,true);
});

test('malformed or corrupted journal fails rather than granting untracked restoration',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'blackice-watchdog-corrupt-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 await fs.writeFile(path.join(dir,'journal.jsonl'),'{"event":"normal_quit_requested"}\n{not-json}\n');
 await assert.rejects(readWatchdogJournal(dir),{code:'QA_WATCHDOG_JOURNAL_CORRUPT'});
 await assert.rejects(appendWatchdogJournal(dir,{wrong:'event'}),{code:'QA_WATCHDOG_INVALID_EVENT'});
});
