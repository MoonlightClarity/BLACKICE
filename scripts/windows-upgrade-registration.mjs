import path from 'node:path';
import { promises as fs, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec=promisify(execFile);
const PRODUCT_GUID='d614cce4-27be-5cb2-b718-e6d9659f75c3';
const guidPattern=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const sha=async p=>{
 const hash=createHash('sha256');for await(const bytes of createReadStream(p))hash.update(bytes);return hash.digest('hex');
};
const command=String.raw`
$ErrorActionPreference='Stop'
$v=$env:BI_REGISTRATION_INPUT|ConvertFrom-Json
$keys=@(('HKCU\Software\'+$v.guid),('HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\'+$v.guid))
$links=if($v.shortcutDirectories){@($v.shortcutDirectories|ForEach-Object {Join-Path $_ 'BLACKICE.lnk'})}else{@((Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'BLACKICE.lnk'),(Join-Path ([Environment]::GetFolderPath('Programs')) 'BLACKICE.lnk'))}
$entries=@()
for($i=0;$i -lt $keys.Count;$i++){
 $key=$keys[$i];$regPath='Registry::'+$key.Replace('HKCU\','HKEY_CURRENT_USER\')
 $name='registry-'+$i+'.reg';$file=Join-Path $v.directory $name
 if($v.action -eq 'capture'){
   $exists=Test-Path -LiteralPath $regPath
   if($exists){& reg.exe export $key $file /y | Out-Null;if($LASTEXITCODE -ne 0){throw 'Registry export failed'}}
   $entries+=@{kind='registry';index=$i;exists=$exists;file=$name}
 }else{
   $row=$v.entries | Where-Object {$_.kind -eq 'registry' -and $_.index -eq $i}
   if(Test-Path -LiteralPath $regPath){Remove-Item -LiteralPath $regPath -Recurse -Force}
   if($row.exists){& reg.exe import $file|Out-Null;if($LASTEXITCODE -ne 0){throw 'Registry import failed'}}
   if((Test-Path -LiteralPath $regPath) -ne $row.exists){throw 'Registry restore readback failed'}
 }
}
for($i=0;$i -lt $links.Count;$i++){
 $link=$links[$i];$name='shortcut-'+$i+'.lnk';$file=Join-Path $v.directory $name
 if($v.action -eq 'capture'){
  $exists=Test-Path -LiteralPath $link -PathType Leaf
  if($exists){Copy-Item -LiteralPath $link -Destination $file}
  $entries+=@{kind='shortcut';index=$i;exists=$exists;file=$name;link=$link}
 }else{
  $row=$v.entries | Where-Object {$_.kind -eq 'shortcut' -and $_.index -eq $i}
  if($row.link -ine $link){throw 'Shortcut destination changed'}
  if($row.exists){Copy-Item -LiteralPath $file -Destination $link -Force}
  elseif(Test-Path -LiteralPath $link){Remove-Item -LiteralPath $link -Force}
  if((Test-Path -LiteralPath $link -PathType Leaf) -ne $row.exists){throw 'Shortcut restore readback failed'}
 }
}
@{entries=@($entries);restored=($v.action -eq 'restore')}|ConvertTo-Json -Depth 8 -Compress
`;
async function run(input){
 if(process.platform!=='win32')throw Error('Windows registration requires Windows.');
 const exe=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const {stdout}=await exec(exe,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{
  windowsHide:true,timeout:30000,maxBuffer:65536,env:{...process.env,BI_REGISTRATION_INPUT:JSON.stringify(input)}
 });
 return JSON.parse(stdout.trim());
}
function options(directory,{guid=PRODUCT_GUID,shortcutDirectories}={}){
 if(!path.isAbsolute(directory)||!guidPattern.test(guid))throw Error('Invalid registration snapshot identity.');
 if(shortcutDirectories!==undefined&&(!Array.isArray(shortcutDirectories)||shortcutDirectories.length!==2||shortcutDirectories.some(p=>!path.isAbsolute(p))))throw Error('Expected two absolute shortcut directories.');
 if(guid!==PRODUCT_GUID&&!shortcutDirectories)throw Error('A disposable registry identity requires disposable shortcut directories.');
 if(guid===PRODUCT_GUID&&shortcutDirectories)throw Error('Production registration must use actual Windows shortcut directories.');
 return {directory,guid,shortcutDirectories};
}
export async function captureWindowsRegistration(directory,opts){
 const input=options(directory,opts),result=await run({...input,action:'capture'});
 const entries=await Promise.all(result.entries.map(async row=>({...row,sha256:row.exists?await sha(path.join(directory,row.file)):null})));
 if(entries.length!==4)throw Error('Incomplete registration snapshot.');
 return {format:1,guid:input.guid,shortcutDirectories:input.shortcutDirectories??null,entries};
}
export async function restoreWindowsRegistration(snapshot,directory,opts){
 const input=options(directory,opts);
 if(snapshot?.format!==1||snapshot.guid!==input.guid||JSON.stringify(snapshot.shortcutDirectories)!==JSON.stringify(input.shortcutDirectories??null)||!Array.isArray(snapshot.entries)||snapshot.entries.length!==4)
  throw Error('Registration snapshot identity mismatch.');
 for(const kind of ['registry','shortcut'])for(const index of [0,1]){
  const rows=snapshot.entries.filter(r=>r.kind===kind&&r.index===index),row=rows[0];
  const expected=kind+'-'+index+(kind==='registry'?'.reg':'.lnk');
  if(rows.length!==1||row.file!==expected||typeof row.exists!=='boolean'||(row.exists&&await sha(path.join(directory,row.file))!==row.sha256))throw Error('Registration backup mismatch.');
 }
 const result=await run({...input,action:'restore',entries:snapshot.entries});
 if(!result.restored)throw Error('Registration restoration did not complete.');
}
