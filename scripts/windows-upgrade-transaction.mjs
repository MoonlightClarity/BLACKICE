import path from 'node:path';
import { promises as fs, createReadStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { captureWindowsRegistration, restoreWindowsRegistration } from './windows-upgrade-registration.mjs';

const exec=promisify(execFile);
const fail=(code,message)=>Object.assign(new Error(message),{code});
const digest=async file=>{
 const hash=createHash('sha256');
 for await(const chunk of createReadStream(file))hash.update(chunk);
 return hash.digest('hex');
};
function canonical(root){
 if(typeof root!=='string'||!root||!path.isAbsolute(root))throw fail('UPGRADE_INVALID_ROOT','An absolute local install directory is required.');
 const p=path.resolve(root);
 if(p===path.parse(p).root)throw fail('UPGRADE_INVALID_ROOT','Cannot use a volume root.');
 return p;
}
function localWindowsRoot(root){
 const p=path.win32.normalize(root);
 if(!/^[A-Za-z]:\\[^\\]/.test(p)||p.includes('/')||/[\"\r\n]/.test(p))
  throw fail('UPGRADE_INVALID_ROOT','NSIS requires a drive-absolute Windows destination.');
 return p.replace(/\\+$/,'');
}
export function nsisInstallArguments(root){
 return '/S /currentuser /D='+localWindowsRoot(root);
}
export async function invokeWindowsSetup(setup,root,{execImpl=exec,timeout=360000}={}){
 if(process.platform!=='win32'&&execImpl===exec)throw fail('UPGRADE_WINDOWS_ONLY','Windows Setup requires Windows.');
 const args=nsisInstallArguments(root);
 // Start-Process waits for the installer process tree, including its old
 // uninstaller. Pass the argument string through the environment, not a shell.
 const command='$ErrorActionPreference="Stop";$p=Start-Process -FilePath $env:BI_SETUP -ArgumentList $env:BI_SETUP_ARGS -PassThru -Wait; exit $p.ExitCode';
 return execImpl('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{
  env:{...process.env,BI_SETUP:setup,BI_SETUP_ARGS:args},windowsHide:true,timeout,maxBuffer:30000
 });
}
async function inventory(root){
 const info=await fs.lstat(root);
 if(!info.isDirectory()||info.isSymbolicLink())throw fail('UPGRADE_INVALID_TREE','Application root must be an ordinary directory.');
 const rows=[];
 async function visit(rel){
  const dir=path.join(root,rel);
  for(const name of (await fs.readdir(dir)).sort()){
   const p=path.join(rel,name),loc=path.join(root,p),st=await fs.lstat(loc);
   if(st.isSymbolicLink())throw fail('UPGRADE_INVALID_TREE','Application tree contains a symbolic link.');
   if(st.isDirectory()){rows.push([p,'directory']);await visit(p);}
   else if(st.isFile())rows.push([p,'file',st.size,await digest(loc)]);
   else throw fail('UPGRADE_INVALID_TREE','Application tree contains a nonregular file.');
  }
 }
 await visit('');
 return rows;
}
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
async function save(file,data){
 const tmp=file+'.'+randomUUID()+'.tmp';
 await fs.writeFile(tmp,JSON.stringify(data,null,2)+'\n',{flag:'wx'});
 await fs.rename(tmp,file);
}
/** A sibling rollback directory survives the old uninstaller and contains only
 * application bytes, never the Relay profile. The caller must stop the exact
 * installation's processes before snapshotting or restoring. */
export async function beginWindowsUpgrade({installRoot,stop,verifyOld,captureRegistration}){
 const root=canonical(installRoot);
 if(typeof stop!=='function'||typeof verifyOld!=='function'||typeof captureRegistration!=='function')
  throw fail('UPGRADE_INVALID_CALLBACKS','Stop, old-version verification and registration capture are required.');
 await stop();
 await verifyOld(root);
 const dir=await fs.mkdtemp(root+'-rollback-'),backup=path.join(dir,'application'),journal=path.join(dir,'transaction.json');
 const receipt={format:1,installRoot:root,stage:'preparing',createdAt:new Date().toISOString()};
 await save(journal,receipt);
 const original=await inventory(root);
 await fs.cp(root,backup,{recursive:true,errorOnExist:true,force:false,preserveTimestamps:true});
 if(!equal(original,await inventory(backup))||!equal(original,await inventory(root)))
  throw fail('UPGRADE_BACKUP_MISMATCH','Rollback application snapshot did not match the stopped installation.');
 const registration=await captureRegistration(dir);
 await save(path.join(dir,'files.json'),original);
 await save(path.join(dir,'registration.json'),registration);
 receipt.stage='prepared';
 await save(journal,receipt);
 return {directory:dir,root,backup,journal,receipt};
}
/** Restore through a staged sibling rename, not through the old installer.
 * Keep failed payload and verified snapshot for diagnostics. */
export async function rollbackWindowsUpgrade(tx,{stop,verifyOld,restoreRegistration}){
 const {root,backup,directory,journal,receipt}=tx;
 if(typeof stop!=='function'||typeof verifyOld!=='function'||typeof restoreRegistration!=='function')
  throw fail('UPGRADE_INVALID_CALLBACKS','Rollback requires stop, old verification and registration restoration.');
 const original=JSON.parse(await fs.readFile(path.join(directory,'files.json'),'utf8'));
 if(!equal(original,await inventory(backup)))throw fail('UPGRADE_BACKUP_MISMATCH','Rollback copy was modified.');
 await stop();
 const stage=path.join(directory,'restore-'+randomUUID());
 await fs.cp(backup,stage,{recursive:true,errorOnExist:true,force:false,preserveTimestamps:true});
 if(!equal(original,await inventory(stage)))throw fail('UPGRADE_BACKUP_MISMATCH','Staged restore copy did not match the original.');
 receipt.stage='restoring';await save(journal,receipt);
 const failed=root+'-failed-'+randomUUID();
 let moved=false;
 try{await fs.rename(root,failed);moved=true;}catch(e){if(e.code!=='ENOENT')throw e;}
 try{await fs.rename(stage,root);}catch(e){if(moved)await fs.rename(failed,root);throw e;}
 if(!equal(original,await inventory(root)))throw fail('UPGRADE_RESTORE_MISMATCH','Restored application bytes did not match.');
 // The old verifier may also require the old Windows registration and links.
 // Validate the restored tree before importing registration, then validate the
 // entire restored installation only after both state components are restored.
 await restoreRegistration(JSON.parse(await fs.readFile(path.join(directory,'registration.json'),'utf8')),directory);
 await verifyOld(root);
 receipt.stage='rolled-back';receipt.failedPayload=moved?failed:null;receipt.restoredAt=new Date().toISOString();
 await save(journal,receipt);
 return {restored:true,failedPayload:receipt.failedPayload,directory};
}
/** Do not call rollback if process-tree completion is uncertain. In that
 * case retain the journal and backup; a late installer must not race restore. */
export async function executeWindowsUpgrade({installRoot,stop,verifyOld,captureRegistration=captureWindowsRegistration,install,verifyNew,restoreRegistration=restoreWindowsRegistration}){
 const tx=await beginWindowsUpgrade({installRoot,stop,verifyOld,captureRegistration});
 try{
  tx.receipt.stage='installing';await save(tx.journal,tx.receipt);
  await install();
  await verifyNew(tx.root);
  tx.receipt.stage='committed';tx.receipt.completedAt=new Date().toISOString();
  await save(tx.journal,tx.receipt);
  return {installed:true,backupDirectory:tx.directory};
 }catch(error){
  tx.receipt.error=String(error.code||error.message||error);
  tx.receipt.stage='failed';await save(tx.journal,tx.receipt);
  if(error.killed||error.signal||error.code==='ETIMEDOUT'||error.code==='UPGRADE_INSTALLER_UNSETTLED'){
   tx.receipt.stage='installer-unsettled';await save(tx.journal,tx.receipt);
   error.backupDirectory=tx.directory;throw error;
  }
  try{error.rollback=await rollbackWindowsUpgrade(tx,{stop,verifyOld,restoreRegistration});}
  catch(cause){
   error.rollback={restored:false,directory:tx.directory,error:String(cause.message||cause),code:cause.code||null};
   tx.receipt.stage='rollback-failed';tx.receipt.rollbackError=error.rollback.error;
   await save(tx.journal,tx.receipt).catch(()=>{});
  }
  throw error;
 }
}
