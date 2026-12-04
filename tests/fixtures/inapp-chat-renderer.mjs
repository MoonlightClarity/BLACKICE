import {createConversationBrowserDock} from '/next/conversation-browser-panes.mjs';
import {createChatWorkspace} from '/next/chat/chat.mjs';
import {projectFamily} from '/next/chat/reader-model.mjs';
const run={id:'chat-A',taskId:'chat-A',input:'Fixture conversation',createdAt:'2026-12-03T01:00:00Z',status:'completed',settled:true,workflow:{nodes:[{id:'agent',type:'agent',model:'fixture'}]},nodes:{agent:{status:'completed',resolvedModel:'fixture',threadId:'thread-fixture',output:'Saved response'}}};
const item={...run,title:'Conversation A',runId:'chat-A',state:'active'};
const family=projectFamily({rootId:'chat-A',title:'Conversation A',state:'active',runs:[run],goal:null});
const runB={...run,id:'chat-B',taskId:'chat-B',input:'Second conversation',nodes:{agent:{status:'completed',resolvedModel:'fixture',threadId:'thread-B',output:'Other saved response'}}};
const itemB={...runB,title:'Conversation B',runId:'chat-B',state:'active'};
const familyB=projectFamily({rootId:'chat-B',title:'Conversation B',state:'active',runs:[runB],goal:null});
globalThis.Worker=class {
  handlers=new Map(); cancelled=new Set();
  addEventListener(type,handler){this.handlers.set(type,handler)}
  postMessage(message){
    if(message.type==='cancel'){this.cancelled.add(message.id);return}
    queueMicrotask(()=>{if(!this.cancelled.has(message.id))this.handlers.get('message')?.({data:{id:message.id,ok:true,family:message.runId==='chat-B'?familyB:family}})});
  }
  terminate(){}
};
localStorage.setItem('blackice.next.selected','chat-A');
const org={healthy:true,revision:1,autoEnabled:false,folders:[],assignments:[]};
const api=async(route,method='GET',body)=>{
 if(route.startsWith('/api/conversations?'))return {conversations:[item,itemB],folderOrganization:org};
 if(route.startsWith('/api/conversation-folders?'))return {folderOrganization:org};
 if(route==='/api/attachments')return [];
 if(route==='/api/conversations/chat-A/goal')return {id:'chat-A',goal:null};
 if(route==='/api/conversations/chat-B/goal')return {id:'chat-B',goal:null};
 throw Error('Unexpected fixture API: '+route+' '+method);
};
const status={connected:true,authenticated:true,cwd:'C:\\fixture',defaultModel:'fixture',defaultModelSelection:'fixture',models:[{id:'fixture',model:'fixture',available:true}]};
const workspace=createChatWorkspace({mount:document.querySelector('#chat-root'),api,events:{subscribe:()=>()=>{}},getStatus:()=>status});
window.integration={workspace,api};
workspace.enter();

window.inappDock=createConversationBrowserDock({mount:document.querySelector('#next-stage'),bridge:window.relayDesktop});window.inappReady=true;
