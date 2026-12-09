// Disposable hosted Windows upgrade fixture for the existing installer verifier.
import assert from 'node:assert/strict';
import path from 'node:path';
import { promises as fs, createReadStream, createWriteStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { appFingerprint } from './release-check.mjs';
import { executeWindowsUpgrade, invokeWindowsSetup } from './windows-upgrade-transaction.mjs';
const exec=promisify(execFile);
const [setup,version,sha256,fingerprint,evidence,sentinel,baselineVersion='']=process.argv.slice(2);
const semver=/^\d+\.\d+\.\d+$/,hex=/^[a-f0-9]{64}$/;
const same=(a,b)=>path.win32.normalize(a).toLowerCase()===path.win32.normalize(b).toLowerCase();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const hash=async f=>{const h=createHash('sha256');for await(const c of createReadStream(f))h.update(c);return h.digest('hex');};
const exists=async f=>fs.stat(f).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;});
assert.equal(process.platform,'win32');
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
assert.equal(process.env.GITHUB_REPOSITORY,'MoonlightClarity/BLACKICE');
assert.ok(semver.test(version)&&hex.test(sha256)&&hex.test(fingerprint));
assert.ok(!baselineVersion||semver.test(baselineVersion));
assert.ok(path.resolve(evidence).toLowerCase().startsWith(path.resolve(process.env.RUNNER_TEMP).toLowerCase()+path.sep));
const root=path.join(process.env.LOCALAPPDATA,'Programs','BLACKICE'),profile=path.join(process.env.APPDATA,'Relay');
const exe=path.join(root,'BLACKICE.exe'),app=path.join(root,'resources','app'),uninstaller=path.join(root,'Uninstall BLACKICE.exe');
assert.ok(same(sentinel,path.join(profile,'BLACKICE-RELEASE-VALIDATION-SENTINEL.txt')));
const sentinelHash=await hash(sentinel);
assert.equal(await hash(setup),sha256);
const report={format:1,product:'BLACKICE',classification:'existing-install-upgrade-regression',version,artifactSha256:sha256,appFingerprint:fingerprint,sourceCommit:process.env.GITHUB_SHA,passed:false,stage:'preflight',checks:{}};
const output=path.join(evidence,'blackice-existing-upgrade-validation.json');
const work=await fs.mkdtemp(path.join(process.env.RUNNER_TEMP,'blackice-upgrade-probe-'));
const ps=async(code,env={},timeout=30000)=>(await exec('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from("$ErrorActionPreference='Stop'\n"+code,'utf16le').toString('base64')],{windowsHide:true,timeout,maxBuffer:65536,env:{...process.env,...env}})).stdout.trim();
async function registration(){
 return JSON.parse(await ps(String.raw`
$guid='d614cce4-27be-5cb2-b718-e6d9659f75c3'
$i=Get-ItemProperty ('HKCU:\Software\'+$guid) -ErrorAction SilentlyContinue
$u=Get-ItemProperty ('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\'+$guid) -ErrorAction SilentlyContinue
$w=New-Object -ComObject WScript.Shell
$links=@(foreach($dir in @([Environment]::GetFolderPath('DesktopDirectory'),[Environment]::GetFolderPath('Programs'))){
 $f=Join-Path $dir 'BLACKICE.lnk'
 if(Test-Path -LiteralPath $f){$s=$w.CreateShortcut($f);@{target=$s.TargetPath;icon=$s.IconLocation}}
})
@{install=if($i){$i.InstallLocation}else{$null};version=if($u){$u.DisplayVersion}else{$null};uninstall=if($u){$u.UninstallString}else{$null};links=$links}|ConvertTo-Json -Depth 5 -Compress`));
}
async function owned(){
 return JSON.parse(await ps(String.raw`
$root=$env:BI_ROOT+'\'
$rows=@(Get-CimInstance Win32_Process -Filter "Name='BLACKICE.exe'"|Where-Object {$_.ExecutablePath -and $_.ExecutablePath.StartsWith($root,[StringComparison]::OrdinalIgnoreCase)}|Select-Object ProcessId)
ConvertTo-Json -InputObject $rows -Compress`,{BI_ROOT:root}));
}
async function check(v,fp){
 assert.equal(JSON.parse(await fs.readFile(path.join(app,'package.json'),'utf8')).version,v);
 assert.equal(await appFingerprint(app),fp,'Installed application fingerprint mismatch');
 const binary=await ps('(Get-Item -LiteralPath $env:BI_EXE).VersionInfo.ProductVersion',{BI_EXE:exe});
 assert.ok(binary===v||binary===v+'.0','Executable version mismatch');
 const r=await registration();
 assert.ok(r.install&&same(r.install,root),'Registered installation location mismatch');
 assert.equal(r.version,v);assert.ok(await exists(uninstaller));
 assert.equal(r.uninstall,'"'+uninstaller+'" /currentuser');
 assert.equal(r.links.length,2);
 for(const link of r.links)assert.ok(same(link.target,exe),'Shortcut target mismatch');
 assert.equal(await hash(sentinel),sentinelHash,'Installer altered profile sentinel');
}
async function stop(){
 await exec('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.resolve('desktop','upgrade-preflight.ps1'),'-InstallRoot',root],{windowsHide:true,timeout:110000,maxBuffer:65536});
 assert.equal((await owned()).length,0);
}
async function download(url,dest){
 const response=await fetch(url,{redirect:'follow',signal:AbortSignal.timeout(240000)});
 assert.equal(response.ok,true,'Published baseline download failed: '+response.status);
 await pipeline(response.body,createWriteStream(dest,{flags:'wx'}));
}
async function launchReady(v){
 const {ProviderStore}=await import(pathToFileURL(path.join(app,'lib','provider-store.mjs')));
 await fs.mkdir(path.join(profile,'data'),{recursive:true});
 const store=new ProviderStore({dataDir:path.join(profile,'data')});
 await store.init();
 await store.save({id:'release-upgrade-fixture',name:'Offline upgrade fixture',type:'compatible',baseUrl:'http://127.0.0.1:1/v1',models:['offline'],enabled:false});
 await store.setDefaultModel('release-upgrade-fixture::offline');
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;delete env.NODE_OPTIONS;delete env.BLACKICE_RESTART_ORIGIN;
 const child=spawn(exe,['--headless'],{cwd:root,windowsHide:true,stdio:'ignore',env,shell:false});
 let exited=false,error=null;child.once('exit',()=>{exited=true;});child.once('error',e=>{error=e;});
 const deadline=Date.now()+120000;
 while(Date.now()<deadline){
  if(error)throw error;if(exited)throw Error('Desktop exited before runtime readiness');
  try{
   const record=JSON.parse(await fs.readFile(path.join(profile,'desktop-runtime.json'),'utf8'));
   if(record.pid===child.pid&&record.version===v&&same(record.executable,exe)){
    const u=new URL(record.url);
    if(u.hostname==='127.0.0.1'&&u.protocol==='http:'){
     const response=await fetch(u,{signal:AbortSignal.timeout(3000)});
     if(response.ok)return child.pid;
    }
   }
  }catch{}
  await sleep(750);
 }
 throw Error('Desktop did not reach a live runtime.');
}
let installationAttempted=false,success=false;
try{
 assert.equal(await exists(root),false,'Existing program directory on runner');
 const before=await registration();assert.equal(before.install,null);assert.equal(before.version,null);assert.equal(before.links.length,0);
 assert.equal((await owned()).length,0);
 report.stage='baseline-download';
 const base='https://github.com/MoonlightClarity/BLACKICE/releases/';
 const manifest=path.join(work,'baseline.json');
 await download(base+(baselineVersion?'download/v'+baselineVersion+'/':'latest/download/')+'blackice-public-release.json',manifest);
 const old=JSON.parse(await fs.readFile(manifest,'utf8'));
 assert.equal(old.format,1);assert.equal(old.product,'BLACKICE');
 assert.ok(semver.test(old.version)&&(!baselineVersion||old.version===baselineVersion));
 const cmp=(a,b)=>{const x=a.split('.').map(Number),y=b.split('.').map(Number);for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]-y[i];return 0;};
 assert.ok(cmp(old.version,version)<0,'Baseline must be a prior published version');
 assert.ok(hex.test(old.artifact.sha256)&&hex.test(old.appFingerprint));
 assert.equal(old.artifact.name,'Blackice-'+old.version+'-Setup.exe');
 const oldSetup=path.join(work,old.artifact.name);
 await download(base+'download/v'+old.version+'/'+old.artifact.name,oldSetup);
 assert.equal((await fs.stat(oldSetup)).size,old.artifact.size);
 assert.equal(await hash(oldSetup),old.artifact.sha256);
 report.baseline={version:old.version,installerSha256:old.artifact.sha256,appFingerprint:old.appFingerprint};
 report.stage='baseline-install';installationAttempted=true;
 await invokeWindowsSetup(oldSetup,root);
 const verifyOld=()=>check(old.version,old.appFingerprint),verifyNew=()=>check(version,fingerprint);
 await verifyOld();report.checks.publishedBaselineInstalled=true;
 report.stage='malformed-destination';
 let rejected=null;
 try{await ps('$p=Start-Process -FilePath $env:BI_SETUP -ArgumentList $env:BI_ARGS -PassThru -Wait;exit $p.ExitCode',{BI_SETUP:setup,BI_ARGS:'/S /currentuser /D='+root.replace(/\\/g,'/')},360000);}catch(e){rejected=e;}
 assert.equal(rejected?.code,1,'Malformed destination must return nonzero before uninstall');
 await verifyOld();report.checks.malformedDestinationRejectedWithoutUninstall=true;
 report.stage='transaction-rollback';
 const injected='FIXTURE_POST_INSTALL_VERIFICATION_FAILURE';
 let error=null;
 try{await executeWindowsUpgrade({installRoot:root,stop,verifyOld,install:()=>invokeWindowsSetup(setup,root),verifyNew:async()=>{await verifyNew();throw Object.assign(Error(injected),{code:injected});}});}catch(e){error=e;}
 report.rollbackDiagnostic={injectedFailureObserved:error?.code===injected,restored:error?.rollback?.restored===true,
   rollbackCode:error?.rollback?.code??null,rollbackError:error?.rollback?.error?String(error.rollback.error).slice(0,500):null};
 assert.equal(error?.code,injected,'Expected deliberate failure after actual new installer completed');
 assert.equal(error?.rollback?.restored,true,'Rollback did not restore application and registry: '+(error?.rollback?.error||'no rollback detail'));
 await verifyOld();report.checks.realInstallerFailureRollback=true;
 report.stage='running-baseline';
 await launchReady(old.version);report.checks.baselineRuntimeStarted=true;
 report.stage='native-upgrade';
 await invokeWindowsSetup(setup,root);
 await verifyNew();assert.equal((await owned()).length,0,'Old processes remain');
 report.checks.runningBaselineUpgrade=true;
 report.stage='upgraded-startup';
 await launchReady(version);report.checks.upgradedRuntimeStarted=true;
 await stop();assert.equal(await hash(sentinel),sentinelHash);
 report.checks.profilePreserved=true;success=true;
}catch(error){
 report.failure={code:typeof error.code==='string'?error.code:'UPGRADE_PROBE_FAILED',message:String(error.message||error).slice(0,500)};
 console.error(report.stage+': '+String(error.message||error));
}finally{
 try{
  if(installationAttempted){
   if(await exists(exe))await stop();
   assert.ok(await exists(uninstaller),'No installed uninstaller available');
   await ps('$p=Start-Process -FilePath $env:BI_UNINSTALL -ArgumentList "/S /currentuser" -PassThru -Wait;exit $p.ExitCode',{BI_UNINSTALL:uninstaller},360000);
   for(let i=0;i<40&&await exists(root);i++)await sleep(250);
   assert.equal(await exists(root),false);
   const r=await registration();assert.equal(r.install,null);assert.equal(r.version,null);assert.equal(r.links.length,0);
   assert.equal((await owned()).length,0);assert.equal(await hash(sentinel),sentinelHash);
  }
  report.checks.uninstalledWithoutProfileLoss=true;
 }catch(error){report.cleanupFailure=String(error.message||error).slice(0,500);success=false;}
 report.passed=success;if(success)report.stage='completed';
 await fs.writeFile(output,JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify(report));if(!success)process.exitCode=1;
}
