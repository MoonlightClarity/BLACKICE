import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {ConversationArchive} from '../lib/conversations.mjs';

class Engine extends EventEmitter {
  runs=new Map();
  snapshots=0;
  listRuns(){this.snapshots++;return [...this.runs.values()].map(v=>structuredClone(v));}
  getRun(id){return structuredClone(this.runs.get(id));}
}
function turn(id,output=id) {
  return {id,taskId:'root',parentRunId:id==='root'?null:'root',input:'Find '+id,status:'completed',
    settled:true,createdAt:'2026-01-01T12:00:00Z',workflow:{nodes:[{id:'agent'}]},
    nodes:{agent:{status:'completed',output}},events:[],output};
}
async function setup(t){
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'blackice-boot-test-'));
  const engine=new Engine(),archive=await new ConversationArchive({engine,dataDir}).init();
  t.after(()=>fs.rm(dataDir,{recursive:true,force:true}));
  const file=id=>path.join(dataDir,'conversations',id+'.json');
  return {dataDir,engine,archive,file};
}
test('boot reconciles only missing or different bytes and preserves update payloads for attached listeners',async t=>{
  const {dataDir,engine,archive,file}=await setup(t);
  for(const id of ['root','child','bytes','missing','lost-during-boot']){
    const run=turn(id,id==='bytes'?'\ufffd':id);engine.runs.set(id,run);await archive.capture(run);
  }
  await archive.close();
  const rootBytes=await fs.readFile(file('root'));
  const expectedBytes=await fs.readFile(file('bytes')),damaged=Buffer.from(expectedBytes);
  const replacement=damaged.indexOf(Buffer.from('\ufffd'));
  assert(replacement>=0);
  Buffer.from([0xf0,0x9f,0x98]).copy(damaged,replacement);
  assert.equal(damaged.toString('utf8'),expectedBytes.toString('utf8'));
  await fs.writeFile(file('bytes'),damaged);
  await fs.unlink(file('missing'));
  engine.runs.get('child').output='newer';
  engine.runs.get('child').nodes.agent.output='newer';
  // Simulate disappearance after the initial archive scan and before the
  // comparison. A missing file must still be recreated atomically.
  let checks=0;const writes=[];
  const io={...fs,async stat(name){
    if(name===file('lost-during-boot')&&++checks===2)await fs.unlink(name);
    return fs.stat(name);
  },async open(name,flags,...rest){if(flags==='wx')writes.push(path.basename(name).split('.json.')[0]);return fs.open(name,flags,...rest);}};
  const reopened=new ConversationArchive({dataDir,engine,io});const notifications=[];
  reopened.on('updated',status=>notifications.push(status));
  let listCalls=0;const list=reopened.list.bind(reopened);reopened.list=state=>{listCalls++;return list(state);};
  engine.snapshots=0;
  await reopened.init();
  assert.equal(engine.snapshots,1);assert.equal(listCalls,0);
  // Boot writes the conversation cache next to the archive, so it is one of the
  // files created atomically during startup. The conversation files are unchanged.
  assert.deepEqual(writes.sort(),['bytes','child','conversation-boot-cache-v1','lost-during-boot','missing']);
  assert.equal(notifications.length,5);assert.equal(notifications.at(-1).healthy,true);
  assert.equal(notifications.at(-1).conversations,reopened.list('all').length);
  assert.equal(notifications.at(-1).turns,5);
  assert.deepEqual(await fs.readFile(file('bytes')),expectedBytes);
  assert.deepEqual(await fs.readFile(file('root')),rootBytes);
  assert.equal(JSON.parse(await fs.readFile(file('child'))).output,'newer');
  assert.equal(JSON.parse(await fs.readFile(file('lost-during-boot'))).id,'lost-during-boot');
  await reopened.close();
});
test('bounded startup scan keeps damage order, builds no unobserved notification, and preserves unreadable input',async t=>{
  const {dataDir,engine,archive,file}=await setup(t);
  const ids=['bad-first','one','two','three','bad-last','owned'];
  for(const id of ids){if(id.startsWith('bad'))await fs.writeFile(file(id),'{invalid');else await archive.capture(turn(id));}
  const good=turn('owned');engine.runs.set(good.id,good);
  await archive.close();
  const names=new Set(ids.map(file));let inFlight=0,maxConcurrent=0;
  const io={...fs,readdir:async()=>ids.map(id=>id+'.json'),async readFile(filename,...args){
    if(!names.has(filename))return fs.readFile(filename,...args);
    inFlight++;maxConcurrent=Math.max(maxConcurrent,inFlight);
    try{await new Promise(r=>setTimeout(r,filename===file('bad-first')?16:5));return await fs.readFile(filename,...args);}
    finally{inFlight--;}
  }};
  const reopened=new ConversationArchive({dataDir,engine,io});
  const status=reopened.status.bind(reopened);let built=0;
  reopened.status=()=>{built++;return status();};
  await reopened.init();
  assert.equal(built,0);assert(maxConcurrent>1&&maxConcurrent<=4);
  assert.equal(reopened.status().healthy,false);assert.match(reopened.status().error,/bad-last\.json/);
  assert.equal(await fs.readFile(file('bad-first'),'utf8'),'{invalid');
  assert.equal(reopened.entries.size,4);
  await reopened.close();
});
