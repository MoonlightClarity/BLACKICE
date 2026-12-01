import test from 'node:test';
import assert from 'node:assert/strict';
import {planningDOM} from './fixture-planning-dom.mjs';
import {projectFamily} from '../public/next/chat/reader-model.mjs';
import {paintHistory} from '../public/next/chat/render.mjs';
import {createChatWorkspace} from '../public/next/chat/chat.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const until=async read=>{for(let i=0;i<100;i++){if(read())return;await tick();}throw Error('Chat fixture did not settle.');};
function chatDOM(t){
  const dom=planningDOM(t),prototype=Object.getPrototypeOf(dom.mount),append=prototype.append;
  Object.defineProperties(prototype,{childNodes:{get(){return this.children;}},lastChild:{get(){return this.children.at(-1)||null;}}});
  prototype.append=function(...items){for(const item of items)append.call(this,...(item.tagName==='#FRAGMENT'?[...item.children]:[item]));};
  prototype.replaceChildren=function(...items){for(const child of [...this.children])child.remove();this.rawText='';this.append(...items);};
  prototype.showModal=function(){this.open=true;};prototype.close=function(){this.open=false;};prototype.scrollIntoView=function(){};
  dom.document.createDocumentFragment=()=>dom.element('#fragment');
  return dom;
}
const artifact={id:'saved-report',title:'Saved report',fileName:'report.txt',contentType:'text/plain',size:24};
function savedRun(id,{files=false,plan=false}={}){
  return {id:'run-'+id,taskId:'task-'+id,createdAt:'2026-12-01T00:00:00Z',
    status:'running',settled:false,input:id+' request',
    events:[{type:'agent.event',runId:'run-'+id,nodeId:'agent',data:{type:'message',itemId:'initial',phase:'final_answer',text:id+' answer'}}],
    workflow:{nodes:[{id:'agent',type:'agent',model:'gpt-6-luna'}]},
    nodes:{agent:{status:'running',output:id+' answer'}},
    taskState:{taskId:'task-'+id,revision:1,
      steps:plan?[{id:'review',title:'Review saved result',status:'active'}]:[],
      artifacts:files?[artifact]:[]}};
}
function family(id,options){
  const run=savedRun(id,options);
  return {rootId:run.taskId,state:'active',title:id+' goal',
    goal:{id:'goal-'+id,revision:1,status:'active',objective:id+' objective',
      currentRunId:run.id,running:true,runStatus:'running',turns:1},runs:[run]};
}

test('saved task files render separately from plan details and retain exact artifact callbacks',async t=>{
  const dom=chatDOM(t),timeline=dom.element('main');dom.mount.append(timeline);
  const callbacks=[],saved=family('beta',{files:true,plan:true});
  const paint=()=>paintHistory({timeline},projectFamily(structuredClone(saved)).runs,{onArtifact:value=>callbacks.push(value)});
  assert.doesNotThrow(paint);
  assert.match(timeline.textContent,/beta answer/);
  const plan=timeline.querySelector('[data-disclosure-id="run-beta:details"]');
  const files=timeline.querySelector('[data-disclosure-id="run-beta:files"]');
  assert.ok(plan);assert.ok(files);assert.notEqual(plan,files);
  assert.equal(plan.querySelector('summary').textContent,'Plan');
  assert.equal(files.querySelector('summary').textContent,'Files · 1');
  assert.equal(files.querySelector('button'),null,'file content remains lazily mounted');
  files.open=true;await files.dispatch('toggle');
  assert.equal(files.querySelector('button').textContent,'Saved report');
  await files.querySelector('button').dispatch('click');
  assert.deepEqual(callbacks,[{taskId:'task-beta',artifactId:'saved-report'}]);
  paint();
  const refreshed=timeline.querySelector('[data-disclosure-id="run-beta:files"]');
  assert.equal(refreshed.open,true,'a live repaint preserves the open Files disclosure');
  await refreshed.querySelector('button').dispatch('click');
  assert.deepEqual(callbacks.at(-1),{taskId:'task-beta',artifactId:'saved-report'});
  assert.equal(timeline.querySelectorAll('.next-chat-saved-file').length,1);
  const reloaded=dom.element('main');dom.mount.append(reloaded);
  paintHistory({timeline:reloaded},projectFamily(structuredClone(saved)).runs);
  assert.match(reloaded.textContent,/beta answer/);
  assert.equal(reloaded.querySelector('[data-disclosure-id="run-beta:files"] summary').textContent,'Files · 1');
});

test('two running goals keep separate visible histories and drafts through live updates and saved reopen',async t=>{
  const dom=chatDOM(t),families=new Map([
    ['task-alpha',family('alpha')],['task-beta',family('beta',{files:true})],
  ]),storage=new Map(),listeners=new Set(),requests=[],reads=[];
  const previous=new Map(['Worker','localStorage'].map(key=>[key,{present:Object.hasOwn(globalThis,key),value:globalThis[key]}]));
  globalThis.localStorage={getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,String(value)),removeItem:key=>storage.delete(key)};
  globalThis.Worker=class{
    handlers=new Map();cancelled=new Set();
    addEventListener(type,handler){this.handlers.set(type,handler);}
    postMessage(message){
      if(message.type==='cancel'){this.cancelled.add(message.id);return;}
      reads.push(message.runId);
      queueMicrotask(()=>{
        if(this.cancelled.has(message.id))return;
        const saved=[...families.values()].find(value=>value.runs.some(run=>run.id===message.runId));
        this.handlers.get('message')?.({data:{id:message.id,ok:true,family:projectFamily(structuredClone(saved))}});
      });
    }
    terminate(){}
  };
  const status={connected:true,authenticated:true,cwd:'C:\\fixture',defaultModel:'gpt-6-luna',defaultModelSelection:'gpt-6-luna',
    runtimeSettings:{defaultContext:{preset:'model',autoCompact:true}},
    models:[{id:'gpt-6-luna',model:'gpt-6-luna',displayName:'GPT-6 Luna',available:true,contextWindowTokens:272000}]};
  const organization={healthy:true,revision:1,autoEnabled:false,folders:[]};
  const api=async(route,method='GET')=>{
    requests.push({route,method});
    assert.equal(method,'GET','viewing a running goal must not execute or change it');
    if(route.startsWith('/api/conversations?'))return{conversations:[...families.values()].map(value=>({
      id:value.runs[0].id,runId:value.runs[0].id,taskId:value.rootId,rootTitle:value.title,
      status:'running',settled:false,state:'active',goal:value.goal,
    })),folderOrganization:organization};
    if(route.startsWith('/api/conversation-folders?'))return{folderOrganization:organization};
    const goal=/^\/api\/conversations\/([^/]+)\/goal$/.exec(route);
    if(goal)return{goal:families.get(goal[1])?.goal??null};
    if(route==='/api/attachments')return[];
    if(route==='/api/status')return status;
    throw Error('Unexpected fixture read '+route);
  };
  let workspace;
  const build=()=>{
    workspace=createChatWorkspace({mount:dom.mount,api,
      events:{subscribe:listener=>{listeners.add(listener);return()=>listeners.delete(listener);}},
      getStatus:()=>status});
    workspace.enter();
  };
  t.after(()=>{
    workspace?.destroy();
    for(const[key,before]of previous)if(before.present)globalThis[key]=before.value;else delete globalThis[key];
  });
  build();await until(()=>workspace.getState().listing===2);
  const timeline=()=>dom.$('#next-chat-timeline');
  const open=async id=>{
    workspace.openConversationId('task-'+id);
    await until(()=>workspace.getState().selected==='task-'+id&&timeline().textContent.includes(id+' answer'));
    assert.doesNotMatch(timeline().textContent,/Loading saved conversation|Conversation history unavailable/);
  };
  await open('alpha');await dom.input('#next-chat-input','Unsent alpha draft');
  await open('beta');await dom.input('#next-chat-input','Unsent beta draft');
  assert.doesNotMatch(timeline().textContent,/alpha answer/);
  assert.equal(timeline().querySelector('[data-disclosure-id="run-beta:files"] summary').textContent,'Files · 1');
  const emit=event=>{for(const listener of listeners)listener(event);};
  emit({type:'goal.updated',data:{conversationId:'task-alpha',goal:{...families.get('task-alpha').goal,revision:2}}});
  assert.equal(workspace.getState().selected,'task-beta');
  assert.match(timeline().textContent,/beta answer/);
  const event={type:'agent.event',runId:'run-beta',nodeId:'agent',data:{type:'message',itemId:'continued',phase:'final_answer',text:'Beta continued while Alpha ran'}};
  families.get('task-beta').runs[0].events.push(event);
  assert.doesNotThrow(()=>emit(event));
  assert.match(timeline().textContent,/Beta continued while Alpha ran/);
  assert.equal(timeline().querySelectorAll('[data-disclosure-id="run-beta:files"]').length,1);
  await open('alpha');assert.equal(dom.$('#next-chat-input').value,'Unsent alpha draft');
  await open('beta');assert.equal(dom.$('#next-chat-input').value,'Unsent beta draft');
  workspace.destroy();workspace=null;build();
  await until(()=>workspace.getState().selected==='task-beta'&&timeline().textContent.includes('Beta continued while Alpha ran'));
  assert.match(timeline().textContent,/beta answer/);
  assert.equal(timeline().querySelector('[data-disclosure-id="run-beta:files"] summary').textContent,'Files · 1');
  assert.equal(dom.$('#next-chat-input').value,'Unsent beta draft');
  assert.equal(families.get('task-alpha').goal.status,'active');
  assert.equal(families.get('task-beta').goal.status,'active');
  assert.ok(reads.filter(id=>id==='run-beta').length>=3);
  assert.ok(requests.every(request=>request.method==='GET'));
});
