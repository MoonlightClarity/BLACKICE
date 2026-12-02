import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';

const execute=promisify(execFile),win=process.platform==='win32';
const native=fileURLToPath(new URL('../desktop/idle-interruptions-native.ps1',import.meta.url));
const psQuote=value=>"'"+value.replaceAll("'","''")+"'";
async function powershell(body,input={}){
 const data=Buffer.from(JSON.stringify(input),'utf8').toString('base64');
 const source="$ErrorActionPreference='Stop'\n[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)\n. "+psQuote(native)
  +"\n$fixture=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+data+"'))|ConvertFrom-Json\n"+body;
 const exe=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const {stdout}=await execute(exe,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(source,'utf16le').toString('base64')],{windowsHide:true,shell:false,timeout:20000,maxBuffer:262144,encoding:'utf8'});
 return JSON.parse(stdout.replace(/^\uFEFF/,'').trim());
}
const policyPath='Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System\\InactivityTimeoutSecs';
const row=(overrides={})=>({Path:'MACHINE\\'+policyPath,Type:4,Data:'120',GPOID:'LocalGPO',...overrides});
async function policyCases(cases){
 return powershell(String.raw`
function Get-CimInstance {
 param($Namespace,$ClassName,$OperationTimeoutSec,$ErrorAction)
 if($ClassName -ne 'RSOP_RegistryValue'){throw 'Unexpected policy class.'}
 if($script:CurrentCase.denied){throw 'Fixture policy query denied.'}
 return $script:CurrentCase.rows
}
$results=@()
foreach($case in $fixture.cases){
 $script:CurrentCase=$case
 $result=Read-IdleInactivitySource @{exists=$true;kind='DWord';value=120} @{exists=$false} @{exists=$false}
 $results+=@{name=$case.name;source=$result}
}
$results|ConvertTo-Json -Depth 10 -Compress
`,{cases});
}

test('native RSoP reads documented security-value paths and matching decimal or hexadecimal DWORDs',{skip:!win},async()=>{
 const cases=[];
 for(const prefix of ['MACHINE','HKLM','HKEY_LOCAL_MACHINE'])for(const source of ['LocalGPO','Local Group Policy','{01234567-89ab-cdef-0123-456789abcdef}'])for(const data of ['120','0x78']){
  cases.push({name:prefix+'/'+source+'/'+data,rows:[row({Path:prefix+'\\'+policyPath,Data:data,GPOID:source})],external:source.startsWith('{')});
 }
 cases.push({name:'unrelated rows do not change the matching source',rows:[row(),row({Path:'MACHINE\\Software\\Unrelated\\OtherValue',Type:1,Data:'unrelated',GPOID:'foreign'})],external:false});
 const results=await policyCases(cases);assert.equal(results.length,cases.length);
 for(let i=0;i<cases.length;i++){assert.equal(results[i].name,cases[i].name);assert.equal(results[i].source.external,cases[i].external,cases[i].name);}
});

test('native RSoP absent, denied, malformed, stale and contradictory target rows stay unknown',{skip:!win},async()=>{
 const cases=[
  {name:'no rows',rows:[]},
  {name:'denied query',denied:true,rows:[]},
  {name:'wrong key',rows:[row({Path:'MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\SystemExtra\\InactivityTimeoutSecs'})]},
  {name:'wrong value',rows:[row({Path:'MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System\\OtherValue'})]},
  {name:'wrong registry type',rows:[row({Type:1})]},
  {name:'negative data',rows:[row({Data:'-1'})]},
  {name:'overflow data',rows:[row({Data:'4294967296'})]},
  {name:'malformed hex',rows:[row({Data:'0xGG'})]},
  {name:'trailing data',rows:[row({Data:'120 extra'})]},
  {name:'stale data',rows:[row({Data:'60'})]},
  {name:'empty source',rows:[row({GPOID:''})]},
  {name:'blank source',rows:[row({GPOID:'   '})]},
  {name:'missing source',rows:[row({GPOID:null})]},
  {name:'missing data',rows:[row({Data:null})]},
  {name:'contradictory target data',rows:[row(),row({Data:'60',GPOID:'external'})]},
  {name:'malformed competing target',rows:[row(),row({Type:1,GPOID:'external'})]}
 ];
 const results=await policyCases(cases);assert.equal(results.length,cases.length);
 for(let i=0;i<cases.length;i++){assert.equal(results[i].name,cases[i].name);assert.equal(results[i].source.external,null,cases[i].name);}
});

test('native restart inspection distinguishes absence from unreadable or malformed state',{skip:!win},async t=>{
 const directory=await fs.mkdtemp(path.join(tmpdir(),'blackice-idle-policy-restart-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const boot='2026-12-02T00:00:00.0000000Z',cases=[
  {name:'missing file',path:path.join(directory,'missing.json'),expected:false,boot},
  {name:'missing directory',path:path.join(directory,'missing','state.json'),expected:false,boot},
  {name:'directory is not readable state',path:directory,expected:null,boot}
 ];
 for(const [name,value,expected,currentBoot] of [
  ['invalid JSON','{invalid',null,boot],
  ['wrong schema',{schemaVersion:2,inactivityChangedAtBoot:boot},null,boot],
  ['missing boot',{schemaVersion:1},null,boot],
  ['empty boot',{schemaVersion:1,inactivityChangedAtBoot:''},null,boot],
  ['nonstring boot',{schemaVersion:1,inactivityChangedAtBoot:123},null,boot],
  ['invalid date boot',{schemaVersion:1,inactivityChangedAtBoot:'not-a-date'},null,boot],
  ['same boot',{schemaVersion:1,inactivityChangedAtBoot:boot},true,boot],
  ['later boot',{schemaVersion:1,inactivityChangedAtBoot:boot},false,'2026-12-03T00:00:00.0000000Z'],
  ['boot query unavailable',{schemaVersion:1,inactivityChangedAtBoot:boot},null,null]
 ]){
  const file=path.join(directory,name.replaceAll(' ','-')+'.json');
  await fs.writeFile(file,typeof value==='string'?value:JSON.stringify(value));
  cases.push({name,path:file,expected,boot:currentBoot});
 }
 const results=await powershell(String.raw`
function Read-IdleBootTime{return $script:FixtureBoot}
$results=@()
foreach($case in $fixture.cases){
 $script:FixtureBoot=$case.boot
 $results+=@{name=$case.name;restartRequired=(Read-IdleRestart $case.path @{exists=$false})}
}
$results|ConvertTo-Json -Depth 8 -Compress
`,{cases});
 assert.equal(results.length,cases.length);
 for(let i=0;i<cases.length;i++){assert.equal(results[i].name,cases[i].name);assert.equal(results[i].restartRequired,cases[i].expected,cases[i].name);}
});

const fixtureState=String.raw`
function New-IdlePolicyFixture {
 $powers=@{}
 foreach($name in $script:IdlePowerSettings.Keys){$powers[$name]=@{ac=0;dc=0;acPolicy=@{exists=$false};dcPolicy=@{exists=$false}}}
 $policies=@{};1..6|ForEach-Object{$policies[[string]$_]=@{exists=$false}}
 $state=@{schemaVersion=1;powerScheme='381b4222-f694-41f0-9685-ff5bb260df2e';power=$powers;lidPresent=$false;hibernationEnabled=$false;screenSaver=@{active=0;policies=$policies};dynamicLock=@{exists=$false};inactivity=@{exists=$false};inactivitySource=@{external=$false};mdmLock=@{exists=$false};mdmInactivity=@{exists=$false};presence=@{known=$true;lock=$false;dim=$false};presencePolicy=$false;restartRequired=$false}
 if($script:FixtureScenario -eq 'screen-policy-race'){
  $state.hibernationEnabled=!$script:HibernationDone;$state.screenSaver.active=1
  if($script:HibernationDone){$state.screenSaver.policies['1']=@{exists=$true;kind='String';value='1'}}
 }
 if($script:FixtureScenario -eq 'presence-policy-race'){
  $state.dynamicLock=@{exists=$true;kind='DWord';value=$(if($script:DynamicDone){0}else{1})}
  $state.presence.lock=$true;$state.presencePolicy=$script:DynamicDone
 }
 return $state
}
function Read-IdleState([string]$StatePath){return New-IdlePolicyFixture}
`;

test('native post-backup failure returns its existing backup and preserves the saved before-state',{skip:!win},async t=>{
 const directory=await fs.mkdtemp(path.join(tmpdir(),'blackice-idle-backup-receipt-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const value=await powershell(fixtureState+String.raw`
$script:FixtureScenario='off'
$script:OriginalSaveJson=(Get-Item Function:\Save-IdleJson).ScriptBlock
$script:AfterAttempted=$false
function Save-IdleJson([string]$Path,$Value){
 if([IO.Path]::GetFileName($Path) -eq 'after.json'){$script:AfterAttempted=$true;throw 'Fixture after-state write failure.'}
 & $script:OriginalSaveJson $Path $Value
}
$outcome=Invoke-IdleEnable $fixture.backupRoot $fixture.statePath
@{outcome=$outcome;afterAttempted=$script:AfterAttempted}|ConvertTo-Json -Depth 10 -Compress
`,{backupRoot:path.join(directory,'backups'),statePath:path.join(directory,'state.json')});
 assert.equal(value.afterAttempted,true);assert.equal(value.outcome.failed,true);
 assert.equal(typeof value.outcome.backupPath,'string');
 const relative=path.relative(directory,value.outcome.backupPath);
 assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative),'the returned backup belongs to this isolated fixture');
 const saved=JSON.parse(await fs.readFile(path.join(value.outcome.backupPath,'before.json'),'utf8'));
 assert.equal(saved.schemaVersion,1);assert.equal(saved.screenSaver.active,0);
});

test('native independent setters reread policy after earlier fake operations',{skip:!win},async()=>{
 const results=await powershell(fixtureState+String.raw`
Add-Type -TypeDefinition @'
public static class BlackiceIdleNative {
 public static int ScreenSaverCalls;
 public static string ActiveScheme(){return "381b4222-f694-41f0-9685-ff5bb260df2e";}
 public static uint Activate(string scheme){return 0;}
 public static bool DisableScreenSaver(){ScreenSaverCalls++;return true;}
}
'@ | Out-Null
function Save-IdleBackup([string]$BackupRoot,$Before){$script:Events.Add('backup');return 'C:\fixture\backup'}
function Save-IdleJson([string]$Path,$Value){$script:Events.Add('after')}
function Set-IdlePowerValue{throw 'Unexpected power mutation in fixture.'}
function Set-IdleHibernation{$script:Events.Add('hibernate');$script:HibernationDone=$true}
function Set-IdlePresence{$script:Events.Add('presence')}
function Write-IdleRegistry([string]$Hive,[string]$Key,[string]$Name,[int]$Value){
 if($Hive -ne 'CurrentUser' -or $Name -ne 'EnableGoodbye'){throw 'Unexpected registry mutation in fixture.'}
 $script:Events.Add('dynamic-lock');$script:DynamicDone=$true
}
$results=@()
foreach($case in @('screen-policy-race','presence-policy-race')){
 $script:FixtureScenario=$case;$script:HibernationDone=$false;$script:DynamicDone=$false
 $script:Events=[Collections.Generic.List[string]]::new();[BlackiceIdleNative]::ScreenSaverCalls=0
 $outcome=Invoke-IdleEnable 'C:\fixture' 'C:\fixture\state.json'
 $results+=@{name=$case;events=@($script:Events.ToArray());screenSaverCalls=[BlackiceIdleNative]::ScreenSaverCalls;outcome=$outcome}
}
$results|ConvertTo-Json -Depth 10 -Compress
`);
 assert.equal(results.length,2);
 assert.deepEqual(results[0].events,['backup','hibernate','after']);
 assert.equal(results[0].screenSaverCalls,0,'new managed screen-saver policy is preserved after hibernation operation');
 assert.deepEqual(results[1].events,['backup','dynamic-lock','after'],'new managed presence policy is preserved after Dynamic Lock operation');
});

test('native screen saver policy admits only absent or typed zero policies',{skip:!win},async()=>{
 const results=await powershell(fixtureState+String.raw`
Add-Type -TypeDefinition @'
public static class BlackiceIdleNative {
 public static int ScreenSaverCalls;
 public static bool DisableScreenSaver(){ScreenSaverCalls++;return true;}
}
'@ | Out-Null
function Read-IdleState([string]$StatePath){
 $state=New-IdlePolicyFixture
 $state.screenSaver.active=1
 $state.screenSaver.policies['1']=$script:Policy
 return $state
}
function Save-IdleBackup([string]$BackupRoot,$Before){return 'C:\fixture\backup'}
function Save-IdleJson([string]$Path,$Value){}
function Set-IdlePowerValue{throw 'Unexpected power mutation in fixture.'}
function Set-IdleHibernation{throw 'Unexpected hibernation mutation in fixture.'}
function Set-IdlePresence{throw 'Unexpected presence mutation in fixture.'}
function Write-IdleRegistry{throw 'Unexpected registry mutation in fixture.'}
$script:FixtureScenario='off'
$cases=@(
 @{name='absent';policy=@{exists=$false};expected=1},
 @{name='String zero';policy=@{exists=$true;kind='String';value='0'};expected=1},
 @{name='DWord zero';policy=@{exists=$true;kind='DWord';value=0};expected=1},
 @{name='String forced';policy=@{exists=$true;kind='String';value='1'};expected=0},
 @{name='DWord forced';policy=@{exists=$true;kind='DWord';value=1};expected=0},
 @{name='Binary byte zero';policy=@{exists=$true;kind='Binary';value=[byte[]]@(0)};expected=0},
 @{name='ExpandString zero';policy=@{exists=$true;kind='ExpandString';value='0'};expected=0},
 @{name='missing kind';policy=@{exists=$true;value='0'};expected=0},
 @{name='missing value';policy=@{exists=$true;kind='String'};expected=0},
 @{name='unreadable';policy=@{exists=$null;kind=$null;value=$null};expected=0}
)
$results=@()
foreach($case in $cases){
 $script:Policy=$case.policy
 [BlackiceIdleNative]::ScreenSaverCalls=0
 $outcome=Invoke-IdleEnable 'C:\fixture' 'C:\fixture\state.json'
 $results+=@{name=$case.name;expected=$case.expected;calls=[BlackiceIdleNative]::ScreenSaverCalls}
}
$results|ConvertTo-Json -Depth 10 -Compress
`);
 assert.equal(results.length,10);
 for(const result of results)assert.equal(result.calls,result.expected,result.name);
});
