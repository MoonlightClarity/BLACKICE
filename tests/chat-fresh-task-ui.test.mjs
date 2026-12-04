import test from 'node:test';
import assert from 'node:assert/strict';
import {planningDOM} from './fixture-planning-dom.mjs';
import {projectFamily} from '../public/next/chat/reader-model.mjs';
import {createChatWorkspace} from '../public/next/chat/chat.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const until=async read=>{for(let i=0;i<180;i++){if(read())return;await tick();}throw Error('Chat compatibility UI did not settle.');};
const org={healthy:true,revision:1,autoEnabled:false,folders:[],assignments:[]};
const status={connected:true,authenticated:true,cwd:'C:\\fixture',defaultModel:'fixture',defaultModelSelection:'fixture',models:[{id:'fixture',model:'fixture',available:true}]};
const goal={id:'goal-old',revision:1,status:'paused',objective:'Original Goal stays on the old chat',deadlineAt:'2099-02-04T06:00:00Z',deadlineTimeZone:'UTC'};
function record(id,title,state='active'){
  const run={id,taskId:id,input:title,createdAt:'2026-11-19T01:00:00Z',status:'completed',settled:true,
    workflow:{nodes:[{id:'agent',type:'agent',model:'fixture'}]},nodes:{agent:{status:'completed',resolvedModel:'fixture',threadId:'thread-'+id,output:'Output for '+title}}};
  const item={...run,title,runId:id,state,chatDisplayGroupId:id==='old'?undefined:'old'};
  return {run,item,family:{rootId:id,title,state,runs:[run],goal:id==='old'?goal:null}};
}

test('retired Tasks UI leaves saved grouped chats, drafts, Goals, Archive and Trash accessible through normal Chat',async t=>{
  const dom=planningDOM(t),prototype=Object.getPrototypeOf(dom.mount),append=prototype.append;
  Object.defineProperties(prototype,{childNodes:{get(){return this.children;}},lastChild:{get(){return this.children.at(-1)||null;}}});
  prototype.append=function(...items){for(const item of items)append.call(this,...(item.tagName==='#FRAGMENT'?[...item.children]:[item]));};
  prototype.showModal=function(){this.open=true;};prototype.close=function(){this.open=false;};prototype.scrollIntoView=function(){};
  dom.document.createDocumentFragment=()=>dom.element('#fragment');
  const tasks=new Map([['old',record('old','Original saved chat')],['fresh',record('fresh','Independent saved chat')],
    ['archived',record('archived','Archived sibling','archived')],['trash',record('trash','Trashed sibling','deleted')]]);
  const browserLaunches=[];
  globalThis.window.relayDesktop={browserConversation:async request=>{browserLaunches.push(request);return{opened:true};}};
  const calls=[],storage=new Map([['blackice.next.selected','old'],['blackice.next.drafts',JSON.stringify({old:'Unsent old reply'})],
    ['blackice.next.attachments',JSON.stringify({old:['file_old']})]]);
  const oldWorker=globalThis.Worker,oldStorage=globalThis.localStorage;
  globalThis.localStorage={getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,String(value)),removeItem:key=>storage.delete(key)};
  globalThis.Worker=class{
    handlers=new Map();cancelled=new Set();
    addEventListener(type,handler){this.handlers.set(type,handler);}
    postMessage(message){if(message.type==='cancel'){this.cancelled.add(message.id);return;}
      queueMicrotask(()=>{if(!this.cancelled.has(message.id))this.handlers.get('message')?.({data:{id:message.id,
        ok:true,family:projectFamily(structuredClone(tasks.get(message.runId).family))}});});}
    terminate(){}
  };
  const api=async(route,method='GET',body)=>{
    calls.push({route,method,body});
    if(route.startsWith('/api/conversations?'))return{conversations:[...tasks.values()].map(i=>i.item).filter(i=>i.state===new URL(route,'http://fixture').searchParams.get('state')),folderOrganization:org};
    if(route.startsWith('/api/conversation-folders?'))return{folderOrganization:org};
    if(route==='/api/attachments')return[];
    const match=/^\/api\/conversations\/([^/]+)\/goal$/.exec(route);
    if(match)return{id:match[1],goal:tasks.get(match[1]).family.goal};
    throw Error('Unexpected fixture call '+route);
  };
  const build=()=>createChatWorkspace({mount:dom.mount,api,events:{subscribe:()=>()=>{}},getStatus:()=>status});
  let workspace=build();
  t.after(()=>{workspace.destroy();if(oldWorker===undefined)delete globalThis.Worker;else globalThis.Worker=oldWorker;
    if(oldStorage===undefined)delete globalThis.localStorage;else globalThis.localStorage=oldStorage;});
  workspace.enter();
  await until(()=>workspace.getState().selected==='old'&&workspace.getState().runCount===1&&!dom.$('#next-chat-goal-card').hidden);
  assert.equal(dom.$('#next-chat-task-menu'),null);
  assert.equal(dom.$('#next-chat-task-dialog'),null);
  assert.match(dom.$('#next-chat-list').textContent,/Original saved chat/);
  assert.match(dom.$('#next-chat-list').textContent,/Independent saved chat/);
  assert.equal(dom.$('#next-chat-title').textContent,'Original saved chat');
  assert.equal(dom.$('#next-chat-input').value,'Unsent old reply');
  assert.equal(dom.$('#next-chat-browser').hidden,false);
  await dom.click('#next-chat-browser');
  assert.deepEqual(browserLaunches,[{action:'open',conversationId:'old'}]);
  assert.equal(dom.$('#next-chat-archive').textContent,'Archive');
  assert.equal(dom.$('#next-chat-delete').textContent,'Move to Trash');
  workspace.openConversationId('fresh');
  await until(()=>workspace.getState().selected==='fresh'&&workspace.getState().runCount===1);
  assert.equal(dom.$('#next-chat-title').textContent,'Independent saved chat');
  await dom.click('#next-chat-browser');
  assert.deepEqual(browserLaunches.at(-1),{action:'open',conversationId:'fresh'});
  assert.equal(dom.$('#next-chat-goal-card').hidden,true);
  assert.equal(dom.$('#next-chat-input').value,'');
  assert.doesNotMatch(dom.$('#next-chat-timeline').textContent,/Original saved chat/);
  workspace.destroy();workspace=build();workspace.enter();
  await until(()=>workspace.getState().selected==='fresh'&&workspace.getState().runCount===1);
  await dom.click('#next-chat-new');
  assert.equal(workspace.getState().selected,'new');
  assert.equal(dom.$('#next-chat-browser').hidden,true,'a draft without a saved conversation has no owner yet');
  assert.equal(dom.$('#next-chat-input').value,'');
  assert.equal(dom.$('#next-chat-goal-card').hidden,true);
  workspace.openConversationId('old');
  await until(()=>workspace.getState().selected==='old'&&workspace.getState().runCount===1&&!dom.$('#next-chat-goal-card').hidden);
  assert.equal(dom.$('#next-chat-goal-objective').textContent,goal.objective);
  assert.equal(dom.$('#next-chat-input').value,'Unsent old reply');
  await dom.click('#next-chat-goal-resume');
  await until(()=>calls.some(row=>row.route==='/api/conversations/old/goal'&&row.body?.action==='resume'));
  assert.equal(calls.some(row=>row.route==='/api/conversations/fresh/goal'&&row.method==='POST'),false);
  for(const [bucket,id,title] of [['archived','archived','Archived sibling'],['deleted','trash','Trashed sibling']]){
    dom.$('#next-chat-bucket').value=bucket;await dom.$('#next-chat-bucket').dispatch('change');
    await until(()=>workspace.getState().listing===1);
    assert.match(dom.$('#next-chat-list').textContent,new RegExp(title));
    workspace.openConversationId(id);await until(()=>workspace.getState().selected===id&&workspace.getState().runCount===1);
    assert.equal(dom.$('#next-chat-title').textContent,title);
    assert.equal(dom.$('#next-chat-browser').hidden,true,'retired conversations must be restored before launching tabs');
    assert.equal(dom.$('#next-chat-archive').textContent,'Restore');
  }
  assert.equal(calls.some(row=>/\/(display-group|fresh-task)$/.test(row.route)),false,'normal Chat never invokes retired task grouping UI routes');
  assert.equal(tasks.size,4,'no saved conversation was migrated or deleted');
});
