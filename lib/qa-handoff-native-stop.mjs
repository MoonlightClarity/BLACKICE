import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';

const execute=promisify(execFile);
const fail=(code,message)=>Object.assign(new Error(message),{code});
const nativeSource="$ErrorActionPreference='Stop'\nAdd-Type -TypeDefinition @'\nusing System;using System.Text;using System.Runtime.InteropServices;\npublic static class BlackiceQaExactProcess {\n [DllImport(\"kernel32.dll\",SetLastError=true)] public static extern IntPtr OpenProcess(uint access,bool inherit,int pid);\n [DllImport(\"kernel32.dll\",SetLastError=true)] public static extern bool GetProcessTimes(IntPtr h,out long created,out long exit,out long kernel,out long user);\n [DllImport(\"kernel32.dll\",CharSet=CharSet.Unicode,SetLastError=true)] public static extern bool QueryFullProcessImageName(IntPtr h,int flags,StringBuilder result,ref int size);\n [DllImport(\"kernel32.dll\",SetLastError=true)] public static extern bool TerminateProcess(IntPtr h,uint exitCode);\n [DllImport(\"kernel32.dll\",SetLastError=true)] public static extern uint WaitForSingleObject(IntPtr h,uint milliseconds);\n [DllImport(\"kernel32.dll\",SetLastError=true)] public static extern bool CloseHandle(IntPtr h);\n}\n'@\n$v=$env:BLACKICE_QA_EXACT_STOP_INPUT|ConvertFrom-Json\n$h=[BlackiceQaExactProcess]::OpenProcess(0x00101001,$false,[int]$v.pid)\nif($h -eq [IntPtr]::Zero){throw 'The exact QA process handle could not be opened.'}\ntry{\n [long]$created=0;[long]$exited=0;[long]$kernel=0;[long]$user=0\n if(![BlackiceQaExactProcess]::GetProcessTimes($h,[ref]$created,[ref]$exited,[ref]$kernel,[ref]$user)){throw 'The QA process creation identity could not be read.'}\n $timestamp=[DateTime]::FromFileTimeUtc($created).ToString('o')\n $name=New-Object System.Text.StringBuilder 32768\n [int]$size=$name.Capacity\n if(![BlackiceQaExactProcess]::QueryFullProcessImageName($h,0,$name,[ref]$size)){throw 'The QA executable image path could not be read.'}\n # CIM rounds creation time to microseconds; native GetProcessTimes retains\n # 100-nanosecond ticks. Permit at most one microsecond of rounding.\n $expected=[DateTimeOffset]::Parse([string]$v.startedAt,[Globalization.CultureInfo]::InvariantCulture).UtcDateTime\n $delta=[Math]::Abs(([DateTime]::FromFileTimeUtc($created).Ticks)-$expected.Ticks)\n if($delta -gt 10 -or\n    ![string]::Equals([IO.Path]::GetFullPath($name.ToString()),[IO.Path]::GetFullPath([string]$v.executable),[StringComparison]::OrdinalIgnoreCase)){\n   throw 'Refusing to terminate a process with a different native creation time or image.'\n }\n if([BlackiceQaExactProcess]::WaitForSingleObject($h,0) -ne 258){[pscustomobject]@{state='already-exited';pid=$v.pid}|ConvertTo-Json -Compress;return}\n if(![BlackiceQaExactProcess]::TerminateProcess($h,1)){throw 'Exact QA process termination was rejected.'}\n if([BlackiceQaExactProcess]::WaitForSingleObject($h,15000) -ne 0){throw 'QA process termination could not be confirmed.'}\n [pscustomobject]@{state='terminated';pid=$v.pid;startedAt=$timestamp}|ConvertTo-Json -Compress\n}finally{[void][BlackiceQaExactProcess]::CloseHandle($h)}";
const norm=value=>typeof value==='string'?path.win32.normalize(value).toLowerCase():null;
const matches=(a,b)=>norm(a)!==null&&norm(a)===norm(b);

/** Native handle termination for only a verified disposable QA process.
 * The native handle's creation time and image must match the immediately
 * preceding process/window observation; no PID-only process-tree kill. */
export async function terminateExactQaProcess({
 primary,qaExecutable,qaProfile,inspect,
 platform=process.platform,execFileImpl=execute
}={}){
 if(platform!=='win32')throw fail('QA_EXACT_STOP_PLATFORM','Exact QA termination is Windows-only.');
 if(!primary||!Number.isSafeInteger(primary.pid)||primary.pid<1||
   typeof primary.startedAt!=='string'||!Number.isFinite(Date.parse(primary.startedAt))||
   !matches(primary.executable,qaExecutable)||!matches(primary.profileDir,qaProfile)||
   !path.win32.isAbsolute(qaExecutable)||!path.win32.isAbsolute(qaProfile)||
   typeof inspect!=='function')
   throw fail('QA_EXACT_STOP_ARGUMENTS','A verified disposable QA identity, executable, profile, and native inspector are required.');
 const current=await inspect();
 if(!current||!Array.isArray(current.primaries)||current.primaries.length!==1||
   !Array.isArray(current.visibleWindows)||current.visibleWindows.length!==0)
   throw fail('QA_EXACT_STOP_AMBIGUOUS','A disposable QA process must be the only BLACKICE primary and have no visible windows.');
 const now=current.primaries[0];
 if(now.pid!==primary.pid||now.startedAt!==primary.startedAt||
   !matches(now.executable,qaExecutable)||!matches(now.profileDir,qaProfile))
   throw fail('QA_EXACT_STOP_CHANGED','The QA process identity changed before native termination; no process was stopped.');
 const exe=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const input=JSON.stringify({pid:primary.pid,startedAt:primary.startedAt,executable:qaExecutable});
 const script=Buffer.from(nativeSource,'utf16le').toString('base64');
 let output;
 try{
  output=await execFileImpl(exe,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',script],{
   windowsHide:true,timeout:30000,maxBuffer:32768,
   env:{...process.env,BLACKICE_QA_EXACT_STOP_INPUT:input}
  });
 }catch(error){
  throw fail('QA_EXACT_STOP_UNCERTAIN','Native exact QA termination could not be confirmed: '+String(error.stderr||error.message).replace(/\s+/g,' ').slice(0,1000));
 }
 let receipt;
 try{receipt=JSON.parse(output.stdout.trim());}
 catch{throw fail('QA_EXACT_STOP_UNCERTAIN','Native stop returned no usable termination receipt.');}
 if(!['terminated','already-exited'].includes(receipt.state)||receipt.pid!==primary.pid)
   throw fail('QA_EXACT_STOP_UNCERTAIN','Native stop returned a different process identity.');
 return receipt;
}
