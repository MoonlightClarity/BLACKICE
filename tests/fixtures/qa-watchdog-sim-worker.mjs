import {promises as fs} from 'node:fs';
import path from 'node:path';
import {runQaWatchdogService} from '../../lib/qa-handoff-watchdog-service.mjs';
const config=JSON.parse(await fs.readFile(process.argv[2],'utf8'));
const sceneFile=path.join(config.runDir,'sim-scene.json');
const readScene=async()=>JSON.parse(await fs.readFile(sceneFile,'utf8'));
const setScene=async value=>fs.writeFile(sceneFile,JSON.stringify(value));
const normal={pid:1001,startedAt:'2026-12-08T19:00:00.0000000Z',
  executable:config.normalExecutable,profileDir:config.normalProfile};
const qa={pid:2002,startedAt:'2026-12-08T19:04:00.0000000Z',
  executable:config.qaExecutable,profileDir:config.qaProfile};
const normalRuntime={pid:normal.pid,version:config.normalVersion,startedAt:normal.startedAt,executable:normal.executable};
const inspect=async()=>{
 const s=await readScene();
 return {primaries:s.mode==='qa'?[qa]:s.mode==='normal'?[normal]:s.mode==='duplicate'?[normal,qa]:[],
  visibleWindows:s.mode==='normal'?[{pid:normal.pid,title:'BLACKICE — Workspace'}]:[]};
};
const result=await runQaWatchdogService({
 config,inspect,
 readNormalRuntime:async()=>((await readScene()).mode==='normal'?normalRuntime:null),
 normalReady:async()=>(await readScene()).mode==='normal',
 controllerAlive:async()=>{try{process.kill(config.controllerPid,0);return true;}catch{return false;}},
 stopQa:async()=>{
  const scene=await readScene();
  await setScene({...scene,mode:'empty',qaStops:(scene.qaStops||0)+1});
 },
 forceStopQa:async()=>{
  const scene=await readScene();
  await setScene({...scene,mode:'empty',qaForceStops:(scene.qaForceStops||0)+1});
 },
 startNormal:async()=>{
  const scene=await readScene();
  await setScene({...scene,mode:'normal',normalStarts:(scene.normalStarts||0)+1});
 },
 recoveryBudgetMs:15000,pollMs:80
});
process.stdout.write(JSON.stringify({state:result.state,reason:result.reason})+'\n');
if(!['no-effects','recovered','blocked'].includes(result.state))process.exitCode=2;
