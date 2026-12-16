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
const turn=(id,output=id)=>({id,taskId:'root-'+id,parentRunId:null,input:'Find '+id,status:'completed',
  settled:true,createdAt:'2026-01-01T12:00:00Z',updatedAt:'2026-01-01T12:00:00Z',workflow:{nodes:[{id:'agent'}]},
  nodes:{agent:{status:'completed',output}},events:[{at:'2026-01-01T12:00:01Z',data:{type:'message',text:'Hello '+id}}],output});
const waitFor=async(check,label='condition')=>{const deadline=Date.now()+5000;while(Date.now()<deadline){const value=await check();if(value)return value;await new Promise(resolve=>setTimeout(resolve,10));}assert.fail(label+' did not settle');};
async function setup(t){
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'blackice-cache-test-'));
  const engine=new Engine(),archive=await new ConversationArchive({engine,dataDir}).init();
  t.after(()=>fs.rm(dataDir,{recursive:true,force:true}));
  return{dataDir,engine,archive,file:id=>path.join(dataDir,'conversations',id+'.json')};
}
const countReads=(io,names)=>{const counts=new Map();const wrapped={...io,async readFile(name,...rest){
  if(names.has(name))counts.set(name,(counts.get(name)||0)+1);
  return fs.readFile(name,...rest);}};return{counts,io:wrapped};};

test('a second start adopts unchanged turns from the boot cache without reading their transcripts',async t=>{
  const {dataDir,engine,archive,file}=await setup(t);
  for(const id of ['one','two','three'])await archive.capture(turn(id));
  await archive.close();
  const first=await new ConversationArchive({engine,dataDir}).init();
  const listed=first.list('all').map(item=>({id:item.id,title:item.title,status:item.status,settled:item.settled}));
  const searched=await first.search({query:'Hello'});
  await first.close();
  const names=new Set(['one','two','three'].map(id=>file(id)));
  await waitFor(async()=>{try{return (await fs.stat(path.join(dataDir,'conversation-boot-cache-v1.json'))).size>0;}catch{return false;}},'boot cache written');
  const {counts,io}=countReads(fs,names);
  const second=await new ConversationArchive({engine,dataDir,io}).init();
  assert.equal([...counts.values()].reduce((sum,value)=>sum+value,0),0,'cached turns must not be read again');
  assert.deepEqual(second.list('all').map(item=>({id:item.id,title:item.title,status:item.status,settled:item.settled})),listed);
  const secondSearch=await second.search({query:'Hello'});
  assert.equal(secondSearch.total,searched.total);
  assert.deepEqual(secondSearch.items?.map?.(item=>item.id)||[],searched.items?.map?.(item=>item.id)||[]);
  await second.close();
});

test('a changed turn is read again and its saved bytes are adopted',async t=>{
  const {dataDir,engine,archive,file}=await setup(t);
  for(const id of ['one','two'])await archive.capture(turn(id));
  await archive.close();
  const first=await new ConversationArchive({engine,dataDir}).init();
  await first.close();
  await waitFor(async()=>{try{return (await fs.stat(path.join(dataDir,'conversation-boot-cache-v1.json'))).size>0;}catch{return false;}},'boot cache written');
  const changed=turn('two','changed output');changed.input='Find two, updated';
  await fs.writeFile(file('two'),JSON.stringify(changed));
  const names=new Set([file('two')]);
  const {counts,io}=countReads(fs,names);
  const second=await new ConversationArchive({engine,dataDir,io}).init();
  assert.equal(counts.get(file('two')),1,'a changed turn must be read again');
  const entry=second.list('all').find(item=>item.id==='two');
  assert.match(entry.title,/updated/);
  await second.close();
});

test('a damaged boot cache is ignored and every turn is read again',async t=>{
  const {dataDir,engine,archive,file}=await setup(t);
  for(const id of ['one','two'])await archive.capture(turn(id));
  await archive.close();
  await fs.writeFile(path.join(dataDir,'conversation-boot-cache-v1.json'),'{not json');
  const names=new Set(['one','two'].map(id=>file(id)));
  const {counts,io}=countReads(fs,names);
  const second=await new ConversationArchive({engine,dataDir,io}).init();
  assert.equal(counts.get(file('one')),1);
  assert.equal(counts.get(file('two')),1);
  assert.equal(second.list('all').length,2);
  await second.close();
});

test('a turn with a live owner is always read so its events are reconciled',async t=>{
  const {dataDir,engine,archive,file}=await setup(t);
  const run=turn('live');
  await archive.capture(run);
  await archive.close();
  const first=await new ConversationArchive({engine,dataDir}).init();
  await first.close();
  await waitFor(async()=>{try{return (await fs.stat(path.join(dataDir,'conversation-boot-cache-v1.json'))).size>0;}catch{return false;}},'boot cache written');
  const owned=engine.runs;owned.set('live',turn('live'));
  const names=new Set([file('live')]);
  const {counts,io}=countReads(fs,names);
  const second=await new ConversationArchive({engine,dataDir,io}).init();
  assert.ok((counts.get(file('live'))||0)>=1,'an owned turn must be read again');
  await second.close();
});
