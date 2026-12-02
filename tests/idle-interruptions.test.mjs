import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runIdlePowerShell, createDesktopIdleInterruptions } from '../desktop/idle-interruptions.mjs';
import { idleInterruptionState } from '../lib/idle-interruptions.mjs';

const execute=promisify(execFile);
const native=fileURLToPath(new URL('../desktop/idle-interruptions-native.ps1',import.meta.url));
const win=process.platform==='win32';
const psQuote=value=>"'"+value.replaceAll("'","''")+"'";
async function powershell(source){
 const exe=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const {stdout}=await execute(exe,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(source,'utf16le').toString('base64')],{windowsHide:true,shell:false,timeout:20000,maxBuffer:262144,encoding:'utf8'});
 return JSON.parse(stdout.replace(/^\uFEFF/,'').trim());
}

test('the shipped idle native entry returns real checks without creating inspection state', {skip:!win}, async t=>{
 const directory=await fs.mkdtemp(path.join(tmpdir(),'blackice-idle-read-')); t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const statePath=path.join(directory,'not-created','state.json');
 const raw=await runIdlePowerShell('Inspect',{statePath});
 assert.equal(raw.schemaVersion,1);
 assert.match(raw.powerScheme,/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i);
 assert.deepEqual(Object.keys(raw.power).sort(),['display','hibernate','lid','sleep','unattended','wake']);
 assert.equal(Object.keys(raw.screenSaver.policies).length,6);
 const state=idleInterruptionState(raw);
 assert.equal(state.available,true); assert.equal(state.checks.length,6);
 assert.equal(await fs.stat(path.dirname(statePath)).then(()=>true,()=>false),false,'Inspect did not create a directory or state file');
});

test('unknown native readings are not reported as ready and unsupported hosts never invoke Windows', async()=>{
 const manager=createDesktopIdleInterruptions({platform:'linux',runPowerShell:()=>{throw Error('unexpected native execution')}});
 assert.equal((await manager.snapshot()).available,false);
 await assert.rejects(manager.enable(),{code:'IDLE_INTERRUPTION_UNAVAILABLE'});
 const raw={schemaVersion:1,power:{},screenSaver:{active:null,policies:{}},dynamicLock:{exists:null},inactivity:{exists:null},mdmLock:{exists:null},mdmInactivity:{exists:null},presence:{known:false},presencePolicy:null,restartRequired:null};
 const state=idleInterruptionState(raw);
 assert.equal(state.ready,false);assert.equal(state.canEnable,false);assert.equal(state.state,'unknown');
});

test('native setup backs up first, preserves policies and unknown sources, and stops on plan changes', {skip:!win}, async()=>{
 const source="$ErrorActionPreference='Stop'\n. "+psQuote(native)+"\n"+String.raw`
Add-Type -TypeDefinition @'
public static class BlackiceIdleNative {
 public static string ActiveScheme(){return "381b4222-f694-41f0-9685-ff5bb260df2e";}
 public static uint Activate(string scheme){return 0;}
 public static bool DisableScreenSaver(){return true;}
}
'@ | Out-Null
function New-IdleFixture {
 $powers=@{}
 foreach($name in $script:IdlePowerSettings.Keys){$powers[$name]=@{ac=0;dc=0;acPolicy=@{exists=$false};dcPolicy=@{exists=$false}}}
 $policies=@{};1..6|ForEach-Object{$policies[[string]$_]=@{exists=$false}}
 $state=@{schemaVersion=1;powerScheme='381b4222-f694-41f0-9685-ff5bb260df2e';power=$powers;lidPresent=$true;hibernationEnabled=$false;screenSaver=@{active=0;policies=$policies};dynamicLock=@{exists=$false};inactivity=@{exists=$false};inactivitySource=@{external=$false};mdmLock=@{exists=$false};mdmInactivity=@{exists=$false};presence=@{known=$true;lock=$false;dim=$false};presencePolicy=$false;restartRequired=$false}
 if($script:scenario -in @('normal','managed','policy-race','unknown-policy','plan-changed','write-failed','backup-failed')){$state.power.sleep.ac=60}
 if($script:powerWritten){$state.power.sleep.ac=0}
 if($script:scenario -eq 'managed' -or ($script:scenario -eq 'policy-race' -and $script:reads -gt 1)){$state.power.sleep.acPolicy=@{exists=$true;kind='DWord';value=30}}
 if($script:scenario -eq 'unknown-policy'){$state.power.sleep.acPolicy=@{exists=$null}}
 if($script:scenario -eq 'plan-changed' -and $script:reads -gt 1){$state.powerScheme='8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'}
 if($script:scenario -in @('unknown-source','external-source','local-source')){
  $state.inactivity=@{exists=$true;kind='DWord';value=600}
  $state.inactivitySource=@{external=$(if($script:scenario -eq 'unknown-source'){$null}elseif($script:scenario -eq 'external-source'){$true}else{$false})}
 }
 return $state
}
function Read-IdleState([string]$StatePath){$script:reads++;return New-IdleFixture}
function Save-IdleBackup([string]$BackupRoot,$Before){if($script:scenario -eq 'backup-failed'){throw 'fixture backup failure'};$script:events.Add('backup');return 'C:\fixture\backup'}
function Save-IdleJson([string]$Path,$Value){$script:events.Add($(if($Path -match 'after.json$'){'after'}else{'restart-state'}))}
function Set-IdlePowerValue([string]$Scheme,[string]$Name,[string]$Mode){$script:events.Add('power:'+ $Name +':'+$Mode);if($script:scenario -eq 'write-failed'){throw 'fixture denied'};$script:powerWritten=$true}
function Set-IdleHibernation{throw 'unexpected hibernation mutation'}
function Set-IdlePresence{throw 'unexpected presence mutation'}
function Read-IdleBootTime{return 'fixture-boot'}
function Write-IdleRegistry([string]$Hive,[string]$Key,[string]$Name,[int]$Value){$script:events.Add('registry:'+ $Name)}
$results=@()
foreach($case in @('normal','managed','policy-race','unknown-policy','plan-changed','write-failed','backup-failed','unknown-source','external-source','local-source')){
 $script:scenario=$case;$script:reads=0;$script:powerWritten=$false;$script:events=[Collections.Generic.List[string]]::new()
 try{$outcome=Invoke-IdleEnable 'C:\fixture' 'C:\fixture\state.json'}catch{$outcome=@{thrown=$true}}
 $results+=@{case=$case;outcome=$outcome;events=@($script:events.ToArray())}
}
$results|ConvertTo-Json -Depth 20 -Compress
`;
 const results=await powershell(source), cases=Object.fromEntries(results.map(x=>[x.case,x]));
 assert.deepEqual(cases.normal.events,['backup','power:sleep:ac','after']);
 assert.equal(cases.normal.outcome.failed,false);
 for(const name of ['managed','unknown-policy'])assert.deepEqual(cases[name].events,['backup','after']);
 assert.deepEqual(cases['policy-race'].events,['backup','after']);
 assert.equal(cases['policy-race'].outcome.failed,true);
 assert.deepEqual(cases['plan-changed'].events,['backup','after']);
 assert.equal(cases['plan-changed'].outcome.planChanged,true);
 assert.equal(cases['write-failed'].outcome.failed,true);
 assert.deepEqual(cases['backup-failed'].events,[]);
 assert.equal(cases['backup-failed'].outcome.thrown,true);
 assert.equal(cases['unknown-source'].outcome.sourceUnknown,true);
 assert.deepEqual(cases['unknown-source'].events,['backup','after']);
 assert.equal(cases['external-source'].outcome.externalManaged,true);
 assert.deepEqual(cases['external-source'].events,['backup','after']);
 assert.deepEqual(cases['local-source'].events,['backup','restart-state','registry:InactivityTimeoutSecs','after']);
});

test('native absent and failed registry reads remain distinct, including unknown management source', {skip:!win}, async()=>{
 const value=await powershell("$ErrorActionPreference='Stop'\n. "+psQuote(native)+"\n"+String.raw`
$missing=Read-IdleRegistry 'CurrentUser' 'Software\BLACKICE-idle-nonexistent-fixture' 'Absent'
$failed=Read-IdleRegistry 'NotARegistryHive' 'Software' 'Absent'
$inactivity=@{exists=$true;kind='DWord';value=600}
$source=Read-IdleInactivitySource $inactivity @{exists=$null} @{exists=$false}
@{missing=$missing;failed=$failed;unknownPermitted=(Test-IdleNoPolicy $failed);source=$source}|ConvertTo-Json -Depth 10 -Compress
`);
 assert.equal(value.missing.exists,false);assert.equal(value.failed.exists,null);
 assert.equal(value.unknownPermitted,false);assert.equal(value.source.external,null);
});

test('presence inspection requires observed Boolean settings across supported API variants', {skip:!win}, async()=>{
 const results=await powershell("$ErrorActionPreference='Stop'\n. "+psQuote(native)+"\n"+String.raw`
$cases=@(
 [pscustomobject]@{},
 [pscustomobject]@{IsLockOnLeaveEnabled=$false},
 [pscustomobject]@{IsLockOnLeaveEnabled=$false;IsAdaptiveDimmingEnabled=$null},
 [pscustomobject]@{IsLockOnLeaveEnabled='false';IsAdaptiveDimmingEnabled=$false},
 [pscustomobject]@{IsLockOnLeaveEnabled=$false;IsAdaptiveDimmingEnabled=$false},
 [pscustomobject]@{IsLockOnLeaveEnabled=$true;IsAttentionAwareDimmingEnabled=$true}
)
@($cases|ForEach-Object{ConvertTo-IdlePresenceState $_})|ConvertTo-Json -Depth 5 -Compress
`);
 for(const state of results.slice(0,4))assert.deepEqual(state,{known:false,lock:null,dim:null});
 assert.deepEqual(results[4],{known:true,lock:false,dim:false});
 assert.deepEqual(results[5],{known:true,lock:true,dim:true});
});
