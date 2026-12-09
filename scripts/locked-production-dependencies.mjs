#!/usr/bin/env node
/**
 * Copy the exact, lockfile-approved production dependency bytes from a
 * separate source-pinned npm-ci fixture job into a fresh release-checkout.
 * The installer verifier neither installs nor executes these dependencies:
 * it still compares the installed modules with their original source bytes.
 */
import {promises as fs,constants as constants} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {pathToFileURL} from 'node:url';
import {windowsProductionPackages,windowsProductionPackagePath} from './windows-release-inputs.mjs';
const run=promisify(execFile);
const hash=b=>createHash('sha256').update(b).digest('hex');
const error=(code,message)=>Object.assign(new Error(message),{code});
const sort=x=>[...x].sort((a,b)=>a.localeCompare(b,'en'));
const contains=(base,p)=>{const rel=path.relative(base,p);return rel&&rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel)};
const abs=(p)=>{if(!path.isAbsolute(p))throw error('PROD_SOURCE_PATH','Absolute paths required');return path.resolve(p)};
async function commitMatches(src,expected) {
  if(!/^[a-f0-9]{40}$/.test(expected))throw error('PROD_SOURCE_COMMIT','Full source SHA required');
  const result=await run('git',['-C',src,'rev-parse','HEAD'],{windowsHide:true,timeout:20000,maxBuffer:10000});
  if(result.stdout.trim()!==expected)throw error('PROD_SOURCE_COMMIT','Source does not match the expected commit');
}
async function graph(src) {
  // Git blob bytes are independent of checkout-local CRLF conversion on Windows.
  const {stdout}=await run('git',['-C',src,'show','HEAD:package-lock.json'],{
    encoding:'buffer',windowsHide:true,timeout:20000,maxBuffer:10000000
  });
  const bytes=Buffer.isBuffer(stdout)?stdout:Buffer.from(stdout);
  const locked=JSON.parse(bytes);
  const working=JSON.parse(await fs.readFile(path.join(src,'package-lock.json'),'utf8'));
  if(JSON.stringify(locked)!==JSON.stringify(working))
    throw error('PROD_SOURCE_LOCK_MODIFIED','Checkout production lockfile differs from committed dependency graph');
  const p=windowsProductionPackages(locked);
  if(!p.size)throw error('PROD_SOURCE_LOCK','No locked production dependency graph');
  const packages=sort([...p].map(([root,v])=>root+'@'+v));
  return {p,packages,lock:hash(bytes)};
}
async function walkPackage(root,rel,found) {
  for(const entry of sort(await fs.readdir(path.join(root,...rel.split('/'))))) {
    const current=rel+'/'+entry,full=path.join(root,...current.split('/'));
    const st=await fs.lstat(full);
    if(st.isSymbolicLink())throw error('PROD_SOURCE_SYMLINK','Symlink in production dependency');
    if(st.isDirectory())await walkPackage(root,current,found);
    else {
      if(!st.isFile())throw error('PROD_SOURCE_FILE','Special file in production dependency');
      const bytes=await fs.readFile(full);
      found.push({path:current,size:bytes.length,sha256:hash(bytes)});
    }
  }
}
async function productionInventory(src,p) {
  const entries=[];
  for(const root of sort(p.keys())){
    const st=await fs.lstat(path.join(src,...root.split('/')));
    if(!st.isDirectory()||st.isSymbolicLink())throw error('PROD_SOURCE_PACKAGE','Locked package must be a plain directory');
    await walkPackage(src,root,entries);
  }
  const map=new Map();
  for(const entry of entries){
    if(!windowsProductionPackagePath(entry.path,p))throw error('PROD_SOURCE_EXTRA','Unapproved nested production dependency');
    if(map.has(entry.path)&&JSON.stringify(map.get(entry.path))!==JSON.stringify(entry))throw error('PROD_SOURCE_CONFLICT','Conflicting reference package files');
    map.set(entry.path,entry);
  }
  return sort(map.keys()).map(k=>map.get(k));
}
async function referenceInventory(dir,p) {
  const root=path.join(dir,'node_modules');
  const st=await fs.lstat(root);
  if(!st.isDirectory()||st.isSymbolicLink())throw error('PROD_REFERENCE_PATH','Reference is not a regular node_modules directory');
  const found=[];
  await walkPackage(dir,'node_modules',found);
  for(const entry of found)if(!windowsProductionPackagePath(entry.path,p))throw error('PROD_REFERENCE_EXTRA','Unexpected file in dependency reference');
  return found.sort((a,b)=>a.path.localeCompare(b.path,'en'));
}
async function duplicateFiles(src,dst,files) {
  for(const item of files){
    const relative=item.path.split('/');
    const original=path.join(src,...relative);
    const copied=path.join(dst,...relative);
    await fs.mkdir(path.dirname(copied),{recursive:true});
    await fs.copyFile(original,copied,constants.COPYFILE_EXCL);
  }
}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export async function stageLockedProductionDependencies({sourceRoot,outputDir,sourceCommit}){
  const src=abs(sourceRoot),out=abs(outputDir);
  if(src===out||contains(src,out)||contains(out,src))throw error('PROD_SOURCE_DEST','Reference must be outside source');
  await commitMatches(src,sourceCommit);
  const {p,packages,lock}=await graph(src);
  const files=await productionInventory(src,p);
  if(!files.length)throw error('PROD_SOURCE_EMPTY','Locked production files missing');
  await fs.mkdir(out);
  try {
    await duplicateFiles(src,out,files);
    const copied=await referenceInventory(out,p);
    if(!same(copied,files))throw error('PROD_REFERENCE_MISMATCH','Reference copy differs from lockfile-provisioned source bytes');
    const m={format:1,kind:'blackice-locked-production-source-reference',sourceCommit,lockSha256:lock,
      packages,files,inventorySha256:hash(Buffer.from(JSON.stringify(files)))};
    await fs.writeFile(path.join(out,'manifest.json'),JSON.stringify(m,null,2)+'\n',{flag:'wx'});
    return {sourceCommit,files:files.length,inventorySha256:m.inventorySha256};
  }catch(e){await fs.rm(out,{recursive:true,force:true});throw e}
}
export async function restoreLockedProductionDependencies({sourceRoot,referenceDir,sourceCommit}){
  const src=abs(sourceRoot),ref=abs(referenceDir);
  if(src===ref||contains(src,ref)||contains(ref,src))throw error('PROD_SOURCE_REFERENCE','Reference must be outside source checkout');
  await commitMatches(src,sourceCommit);
  const {p,packages,lock}=await graph(src);
  const m=JSON.parse(await fs.readFile(path.join(ref,'manifest.json'),'utf8'));
  if(m.format!==1||m.kind!=='blackice-locked-production-source-reference'||
     m.sourceCommit!==sourceCommit||m.lockSha256!==lock||!same(m.packages,packages)||
     !Array.isArray(m.files)||!m.files.length||
     m.inventorySha256!==hash(Buffer.from(JSON.stringify(m.files))))
    throw error('PROD_REFERENCE_PROVENANCE','Reference is not bound to the exact source and production lockfile');
  if(!same(sort(m.files.map(x=>x.path)),m.files.map(x=>x.path))||new Set(m.files.map(x=>x.path)).size!==m.files.length)
    throw error('PROD_REFERENCE_ORDER','Reference inventory is not canonical');
  const actual=await referenceInventory(ref,p);
  if(!same(actual,m.files))throw error('PROD_REFERENCE_BYTES','Downloaded production dependency bytes differ from their pinned inventory');
  if(!same(sort(await fs.readdir(ref)),['manifest.json','node_modules']))
    throw error('PROD_REFERENCE_EXTRA','Reference contains unexpected top-level files');
  const destination=path.join(src,'node_modules');
  try{await fs.lstat(destination);throw error('PROD_REFERENCE_OVERWRITE','Refusing to overwrite existing source modules')}
  catch(e){if(e.code!=='ENOENT')throw e}
  await fs.mkdir(destination);
  try{
    await duplicateFiles(ref,src,m.files);
    if(!same(await referenceInventory(src,p),m.files))throw error('PROD_REFERENCE_RESTORE','Source dependency reference restoration differs from pinned files');
    return {sourceCommit,files:m.files.length,inventorySha256:m.inventorySha256};
  }catch(e){await fs.rm(destination,{recursive:true,force:true});throw e}
}
async function main(){
  const [mode,sourceRoot,other,sourceCommit]=process.argv.slice(2);
  if(process.argv.length!==6||!['stage','restore'].includes(mode))
    throw error('PROD_REFERENCE_ARGS','Use stage|restore SOURCE_ROOT REFERENCE_DIR EXACT_SHA');
  const result=mode==='stage'
    ? await stageLockedProductionDependencies({sourceRoot,outputDir:other,sourceCommit})
    : await restoreLockedProductionDependencies({sourceRoot,referenceDir:other,sourceCommit});
  process.stdout.write(JSON.stringify({mode,...result,passed:true})+'\n');
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)
  main().catch(e=>{process.stderr.write(JSON.stringify({code:e.code||'PROD_REFERENCE_FAILED',message:String(e.message).slice(0,180)})+'\n');process.exitCode=1});
