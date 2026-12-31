import { createApi } from './core/api.mjs';
import { createEventBus } from './core/events.mjs';
import { updateWorkspaceTabs } from './core/workspace-navigation.mjs';

const stage=document.getElementById('next-stage');
const tabs=[...document.querySelectorAll('.next-tab[data-space]')];
const health=document.getElementById('next-health');
const toast=document.getElementById('next-toast');
const api=createApi();
let status=null,current=null,revision=0;
const spaces=new Map(), notifications=new Set();
const modules={
  chat:()=>import('./chat/chat.mjs').then(m=>m.createChatWorkspace),
  planning:()=>import('./workspaces/planning-current.mjs').then(m=>m.createPlanningWorkspace),
  'schedule-history':()=>import('./workspaces/schedule-history.mjs').then(m=>m.createScheduleHistoryWorkspace),
  workflows:()=>import('./workspaces/workflow-execution.mjs').then(m=>m.createWorkflowWorkspace),
  analysis:()=>import('./workspaces/analysis.mjs').then(m=>m.createAnalysisWorkspace),
  draw:()=>import('./workspaces/draw.mjs').then(m=>m.createDrawWorkspace),
  browser:()=>import('./workspaces/browser.mjs').then(m=>m.createBrowserWorkspace),
  runtime:()=>import('./workspaces/runtime.mjs').then(m=>m.createRuntimeWorkspace),
  settings:()=>import('./workspaces/settings.mjs').then(m=>m.createSettingsWorkspace),
};
const notify=(message,error=false)=>{
  const element=document.createElement('p');
  element.textContent=String(message||'BLACKICE');
  element.dataset.error=String(error);
  toast.append(element);
  while(toast.children.length>3)toast.firstElementChild.remove();
  const handle=setTimeout(()=>{element.remove();notifications.delete(handle);},6000);
  notifications.add(handle);
};
const connection=(state)=>{
  health.textContent=state==='connected'?'Connected':state==='reconnecting'?'Reconnecting…':'Connecting…';
  health.dataset.status=state==='connected'?'ready':'error';
};
const events=createEventBus({onConnection:connection});
events.subscribe(receipt=>{
  if(receipt.type==='runtime.settings'&&receipt.data){
    status={...status,runtimeSettings:receipt.data};
    spaces.get(current)?.instance?.updateStatus?.(status);
    return;
  }
  if(receipt.type!=='runtime.status'||!receipt.data)return;
  status=receipt.data;
  health.textContent=status.connected===false?'Model unavailable':'Connected';
  health.dataset.status=status.connected===false?'error':'ready';
  spaces.get(current)?.instance?.updateStatus?.(status);
});
function updateTabs(name){updateWorkspaceTabs(tabs,name);}
function openWorkspaceTarget(space){
  const {conversationId,requestId,nodeId,modelProviderId,knowledgeId,settingsSection,browserTabId,draftText,analysis,analysisWorkspaceId}=space?.navigation||{};
  if(draftText){space?.instance?.startWithDraft?.(draftText,{analysis});return;}
  if(analysisWorkspaceId){space?.instance?.openWorkspaceId?.(analysisWorkspaceId);return;}
  if(browserTabId){space?.instance?.openTabId?.(browserTabId);return;}
  if(settingsSection){space?.instance?.openSection?.(settingsSection);return;}
  if(knowledgeId!==undefined){space?.instance?.openSkillId?.(knowledgeId);return;}
  if(modelProviderId)return space?.instance?.openModelProvider?.(modelProviderId);
  if(requestId)space?.instance?.openRequestId?.(requestId,{nodeId});
  else if(conversationId)space?.instance?.openConversationId?.(conversationId);
}
async function show(name,{conversationId,requestId,nodeId,modelProviderId,knowledgeId,settingsSection,browserTabId,draftText,analysis,analysisWorkspaceId}={}){
  // Retired scheduling links retain access to the saved records.
  if(name==='activity'||name==='tasks'||name==='cronjobs'){name='schedule-history';try{history.replaceState(null,'','#schedule-history');}catch{}}
  // Old Skills bookmarks and deep links resolve to the single Runtime editor.
  if(name==='skills'){name='runtime';try{history.replaceState(null,'','#runtime');}catch{}}
  if(!modules[name])return;
  const previous=current;const target=++revision;
  const navigation={conversationId,requestId,nodeId,modelProviderId,knowledgeId,settingsSection,browserTabId,draftText,analysis,analysisWorkspaceId};
  const openProviderTarget=async space=>{
    await space.loading;
    if(current!==name||target!==revision)return false;
    if(space.loadError)throw space.loadError;
    return openWorkspaceTarget(space);
  };
  if(previous===name){const space=spaces.get(name);if(space){space.navigation=navigation;if(modelProviderId)return openProviderTarget(space);openWorkspaceTarget(space);}return;}
  if(previous && spaces.has(previous)){
    const item=spaces.get(previous);
    for(const dialog of item.mount.querySelectorAll('dialog[open]'))dialog.close();
    item.instance?.leave?.();item.mount.hidden=true;
  }
  current=name;
  // The bootstrap placeholder is never a workspace. Remove it as soon as
  // the replacement shell activates its first independently owned view.
  stage.querySelector(':scope > .next-loading')?.remove();
  updateTabs(name);
  let space=spaces.get(name);
  if(space?.loadError){spaces.delete(name);space.mount.remove();space=null;}
  if(!space){
    const mount=document.createElement('section');
    mount.className='next-space';
    mount.dataset.workspace=name;
    mount.setAttribute('aria-label',name.charAt(0).toUpperCase()+name.slice(1));
    stage.append(mount);
    space={mount,instance:null,loading:null,navigation};spaces.set(name,space);
    mount.innerHTML='<div class="next-loading"><h1>'+name.charAt(0).toUpperCase()+name.slice(1)+'</h1><p>Opening workspace…</p></div>';
    space.loading=modules[name]().then(factory=>{
      if(!spaces.has(name))return;
      const instance=factory({mount,api,events,notify,getStatus:()=>status,onNavigate:show});
      space.instance=instance;
      if(current===name){instance.enter?.();instance.updateStatus?.(status);if(!space.navigation.modelProviderId)openWorkspaceTarget(space);}
      else mount.hidden=true;
    }).catch(error=>{
      space.loadError=error;
      mount.textContent='';
      const wrapper=document.createElement('div');wrapper.className='next-panel next-empty';
      const heading=document.createElement('h2');heading.textContent='This workspace could not open.';
      const note=document.createElement('p');note.textContent=String(error?.message||error);
      const retry=document.createElement('button');retry.type='button';retry.textContent='Retry';
      retry.addEventListener?.('click',()=>{if(spaces.get(name)===space){spaces.delete(name);space.mount.remove();}void show(name,space.navigation);});
      wrapper.append(heading,note,retry);mount.append(wrapper);notify(note.textContent,true);
    });
  }
  space.navigation=navigation;
  space.mount.hidden=false;
  if(space.instance){space.instance.enter?.();space.instance.updateStatus?.(status);if(!modelProviderId)openWorkspaceTarget(space);}
  try{history.replaceState(null,'','#'+name);}catch{}
  if(modelProviderId)return openProviderTarget(space);
}
for(const tab of tabs){
  tab.addEventListener('click',()=>void show(tab.dataset.space));
  tab.addEventListener('keydown',event=>{
    const index=tabs.indexOf(tab);let next=index;
    if(event.key==='ArrowRight')next=(index+1)%tabs.length;
    else if(event.key==='ArrowLeft')next=(index+tabs.length-1)%tabs.length;
    else if(event.key==='Home')next=0;
    else if(event.key==='End')next=tabs.length-1;
    else return;
    event.preventDefault();tabs[next].focus();void show(tabs[next].dataset.space);
  });
}
const stopBrowserHandoff=window.relayDesktop?.onBrowserHandoff?.(tabId=>{void show('browser',{browserTabId:tabId});});
window.addEventListener('hashchange',()=>{
  const name=location.hash.slice(1);
  if(name==='activity'||name==='tasks'||name==='cronjobs'||name==='skills'||(modules[name]&&current!==name))void show(name);
});
// Tear down only after navigation is accepted; a dirty editor can veto beforeunload.
window.addEventListener('pagehide',()=>{
  stopBrowserHandoff?.();
  for(const {instance} of spaces.values())instance?.leave?.();
  for(const timer of notifications)clearTimeout(timer);
  events.close();
});
// Painting the shell never waits for a full history parse or an external provider.
globalThis.blackiceNextGuard?.ready();
events.start();
const requested=location.hash.slice(1);
const first=requested==='activity'||requested==='tasks'||requested==='cronjobs'?'schedule-history':requested==='skills'?'runtime':modules[requested]?requested:'chat';
void show(first);
void api('/api/status','GET',undefined,{deadlineMs:60000}).then(info=>{
  status=info;spaces.get(current)?.instance?.updateStatus?.(status);
}).catch(error=>{notify('Some runtime settings could not be loaded. '+error.message,true);});
events.subscribe(receipt=>{
  if(receipt.type!=='connection.reconnected')return;
  void api('/api/status','GET',undefined,{deadlineMs:60000}).then(info=>{
    status=info;spaces.get(current)?.instance?.updateStatus?.(status);
  }).catch(()=>{});
});
// Power-user command palette (Ctrl+K / Cmd+K) kept outside navigation test slice.
(() => {
  const palette=document.createElement('dialog');
  palette.id='next-command-palette';palette.className='next-command-palette';
  palette.setAttribute('aria-label','Command palette');
  palette.innerHTML='<input class="next-field next-command-input" type="search" placeholder="Jump to workspace or command…" aria-label="Filter commands"><div class="next-command-list" role="listbox"></div>';
  document.body.append(palette);
  const input=palette.querySelector('.next-command-input'),list=palette.querySelector('.next-command-list');
  let selected=0,visible=[];
  const commands=()=>[
    {label:'Workspace: Chat',run:()=>void show('chat')},
    {label:'Workspace: Browser',run:()=>void show('browser')},
    {label:'Workspace: Analysis',run:()=>void show('analysis')},
    {label:'Workspace: Draw',run:()=>void show('draw')},
    {label:'Workspace: Runtime',run:()=>void show('runtime')},
    {label:'Workspace: Config',run:()=>void show('settings')},
    {label:'Chat: New conversation',run:()=>{void show('chat').then(()=>document.getElementById('next-chat-new')?.click());}},
    ...(typeof window.relayDesktop?.pickFolder==='function'?[{label:'Workspace: Set working folder…',run:async()=>{
      const chosen=await window.relayDesktop.pickFolder();if(!chosen)return;
      const {cwd}=await api('/api/runtime/working-folder','POST',{cwd:chosen});
      try{localStorage.setItem('blackice.next.cwd',cwd);}catch{}
      if(status)status={...status,cwd};
      spaces.get(current)?.instance?.updateStatus?.(status);
      notify('Working folder updated: '+cwd);
    }}]:[]),
    {label:'App: Reload interface',run:()=>location.reload()},
  ];
  const paint=()=>{
    const query=input.value.trim().toLowerCase();
    visible=commands().filter(item=>!query||item.label.toLowerCase().includes(query));
    selected=Math.max(0,Math.min(selected,Math.max(0,visible.length-1)));
    list.replaceChildren(...visible.map((item,index)=>{
      const btn=document.createElement('button');btn.type='button';btn.className='next-command-item';
      btn.setAttribute('role','option');btn.setAttribute('aria-selected',String(index===selected));
      btn.textContent=item.label;
      btn.addEventListener('click',()=>{palette.close();void Promise.resolve(item.run()).catch(error=>notify(error.message,true));});
      return btn;
    }));
  };
  input.addEventListener('input',()=>{selected=0;paint();});
  palette.addEventListener('keydown',event=>{
    if(event.key==='ArrowDown'){event.preventDefault();if(visible.length)selected=(selected+1)%visible.length;paint();}
    else if(event.key==='ArrowUp'){event.preventDefault();if(visible.length)selected=(selected-1+visible.length)%visible.length;paint();}
    else if(event.key==='Enter'){event.preventDefault();const item=visible[selected];if(item){palette.close();void Promise.resolve(item.run()).catch(error=>notify(error.message,true));}}
  });
  document.addEventListener('keydown',event=>{
    if((event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='k'){
      event.preventDefault();
      if(palette.open){palette.close();return;}
      input.value='';selected=0;paint();palette.showModal();input.focus();
    }
  });
})();
