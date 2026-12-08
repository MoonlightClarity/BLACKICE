import path from 'node:path';
import {spawn} from 'node:child_process';

const fail=(code,message)=>Object.assign(new Error(message),{code});
const safeLocalExecutable=value=>typeof value==='string'&&path.win32.isAbsolute(value)&&
  !value.startsWith('\\\\')&&path.win32.basename(value).toLowerCase().endsWith('.exe');

/** A verified, one-shot normal-app restoration must outlive its disposable QA
 * controller. Detached process group, ignored stdio and unref ensure no
 * controller-owned child handle keeps the QA runner alive. The caller still
 * owns native profile/process admission, one-time launch claims and restoration
 * confirmation. Never use this to spawn a second app when a primary exists. */
export async function launchDetachedNormal(executable,{spawnImpl=spawn,args=['--show-inactive']}={}){
 if(!safeLocalExecutable(executable)||!Array.isArray(args)||args.length!==1||args[0]!=='--show-inactive')
  throw fail('QA_NORMAL_LAUNCH_INVALID','Select the exact local BLACKICE executable and inactive restoration mode.');
 const child=spawnImpl(executable,args,{
  cwd:path.win32.dirname(executable),
  windowsHide:true,
  stdio:'ignore',
  detached:true,
  shell:false
 });
 if(!child||typeof child.once!=='function'||typeof child.unref!=='function')
  throw fail('QA_NORMAL_LAUNCH_FAILED','The process launcher did not return a child process.');
 await new Promise((resolve,reject)=>{
  child.once('spawn',resolve);
  child.once('error',reject);
 });
 if(!Number.isSafeInteger(child.pid)||child.pid<1)
  throw fail('QA_NORMAL_LAUNCH_FAILED','The normal desktop process did not provide a valid PID.');
 child.unref();
 return {pid:child.pid,detached:true};
}
