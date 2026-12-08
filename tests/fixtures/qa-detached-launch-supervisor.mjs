import {spawn} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import {launchDetachedNormal} from '../../lib/qa-detached-normal-launch.mjs';

const marker=process.argv[2];
if(!marker)throw Error('Marker path required');
const child=await launchDetachedNormal('C:\\Test\\Normal\\BLACKICE.exe',{
  spawnImpl:(exe,args,options)=>{
    if(exe!=='C:\\Test\\Normal\\BLACKICE.exe'||args[0]!=='--show-inactive'||options.detached!==true||options.stdio!=='ignore')
      throw Error('Supervisor received unsafe restoration launch arguments');
    return spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{...options,cwd:process.cwd()});
  }
});
await writeFile(marker,JSON.stringify({pid:child.pid,supervisorPid:process.pid,at:new Date().toISOString()}));
setInterval(()=>{},1000);
